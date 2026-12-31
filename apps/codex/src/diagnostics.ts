import type { FailureReason } from "@hunter/data/log";
import type { RunResult } from "@openai/codex-sdk";

// SDK exceptions can contain the full CLI stderr. Only return fixed categories.
export function sessionFailure(error: unknown): FailureReason {
  const message = error instanceof Error ? error.message : "";
  if (message === "Codex ChatGPT login required") return "CODEX_LOGIN";
  if (message === "Server Codex required" || message === "Absolute CODEX_HOME required" ||
      /^(EACCES|ENOENT|ENOSPC|EROFS):/.test(message)) return "CODEX_SETUP";
  if (/MCP (?:server|client).*failed to start|MCP startup failed/i.test(message)) return "MCP_START_FAILED";
  if (/\b(usage_limit_reached|rate_limit_exceeded|too many requests|usage limit)\b|status\s*:?\s*429\b/i.test(message))
    return "RATE_LIMIT";
  if (/\b(invalid_api_key|token_expired|unauthorized)\b|status\s*:?\s*(401|403)\b/i.test(message))
    return "AUTH_REJECTED";
  if (/\b(ECONNRESET|ECONNREFUSED|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|stream disconnected|error sending request)\b/i.test(message))
    return "NETWORK_ERROR";
  return "TURN_FAILED";
}

// A turn may finish normally without publishing every document. Use the last
// document tool call per index, never the model's final text or tool payload.
export function unfinishedReasons(count: number, turn: RunResult): FailureReason[] {
  const reasons = Array<FailureReason>(count).fill(turn.usage ? "NOT_PUBLISHED" : "TURN_INCOMPLETE");
  for (const item of turn.items) {
    if (item.type !== "mcp_tool_call" || item.server !== "documents" ||
        (item.tool !== "read_document" && item.tool !== "finish_document")) continue;
    const args = item.arguments;
    if (!args || typeof args !== "object" || !("index" in args)) continue;
    const { index } = args;
    if (typeof index !== "number" || !Number.isInteger(index) || index < 0 || index >= count) continue;
    if (item.status === "failed") {
      // The CLI can refuse the call before it reaches the document MCP.
      if (item.error?.message === "MCP tool call requires approval, but approval policy is never") {
        reasons[index] = "MCP_APPROVAL_REQUIRED";
      } else {
        reasons[index] = item.tool === "read_document" ? "READ_FAILED" : "PUBLISH_FAILED";
      }
    } else if (item.status === "completed") {
      reasons[index] = turn.usage ? "NOT_PUBLISHED" : "TURN_INCOMPLETE";
    }
  }
  return reasons;
}
