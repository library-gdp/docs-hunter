import type { McpToolCallItem, RunResult } from "@openai/codex-sdk";
import { expect, it } from "vitest";
import { sessionFailure, unfinishedReasons } from "../src/diagnostics";

it.each([
  ["Codex ChatGPT login required", "CODEX_LOGIN"],
  ["ENOENT: /private/file", "CODEX_SETUP"],
  ["unexpected status 401, private", "AUTH_REJECTED"],
  ["status: 429 private", "RATE_LIMIT"],
  ["usage_limit_reached", "RATE_LIMIT"],
  ["stream disconnected before completion", "NETWORK_ERROR"],
  ["MCP client for documents failed to start", "MCP_START_FAILED"],
  ["unknown upstream error: postgres://private/429", "TURN_FAILED"],
])("categorizes %s without returning the exception", (message, expected) => {
  expect(sessionFailure(new Error(message))).toBe(expected);
});

it("attributes document tool failures only to their index and discards superseded errors", () => {
  const call = (index: unknown, tool: string, status: McpToolCallItem["status"] = "failed"): McpToolCallItem => ({
    id: "private", type: "mcp_tool_call", server: "documents", tool, arguments: { index, html: "private" },
    status, error: { message: "private" },
  });
  const turn: RunResult = {
    items: [
      call(0, "read_document"), call(1, "finish_document"),
      call(2, "read_document"), call(2, "read_document", "completed"),
      call("2", "read_document"), call(100, "finish_document"),
      { ...call(2, "finish_document"), server: "other" },
    ],
    finalResponse: "private",
    usage: { input_tokens: 1, output_tokens: 1, cached_input_tokens: 0, cache_write_input_tokens: 0, reasoning_output_tokens: 0 },
  };
  expect(unfinishedReasons(3, turn)).toEqual(["READ_FAILED", "PUBLISH_FAILED", "NOT_PUBLISHED"]);
  expect(unfinishedReasons(1, { ...turn, usage: null, items: [] })).toEqual(["TURN_INCOMPLETE"]);
});

it.each(["read_document", "finish_document"])("distinguishes a blocked %s call from a server failure", tool => {
  const item: McpToolCallItem = {
    id: "private", type: "mcp_tool_call", server: "documents", tool, arguments: { index: 1 },
    status: "failed", error: { message: "MCP tool call requires approval, but approval policy is never" },
  };
  const turn = { items: [item], finalResponse: "private", usage: null };
  expect(unfinishedReasons(2, turn)).toEqual(["TURN_INCOMPLETE", "MCP_APPROVAL_REQUIRED"]);
});
