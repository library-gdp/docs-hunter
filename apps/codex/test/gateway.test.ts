import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { afterEach, expect, it, vi } from "vitest";
import { createRenderer, type AgentProvider, type Session } from "@hunter/renderer";
import { createGatewayProvider } from "../../worker/src/gateway";
import { gateway } from "../src/server";

const attempt = { id: "first", jobId: "j", number: 1, provider: "codex" };
const version = { format: "text", content: "raw" } as const;
const input = { attemptId: attempt.id, rawDocument: version, remainingTimeoutMs: 3000 };
const servers: ReturnType<typeof gateway>[] = [];
afterEach(() => {
  for (const instance of servers.splice(0)) {
    instance.shutdown();
    instance.server.closeAllConnections();
  }
});

async function fixture(overrides: Partial<Session> = {}, adapter: Partial<AgentProvider> = {}) {
  const session: Session = {
    runTurn: vi.fn(async () => ({ html: "<p>ok</p>" })),
    cancel: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
    ...overrides,
  };
  const provider: AgentProvider = {
    name: "codex",
    open: vi.fn(async () => session),
    cleanup: vi.fn(async () => {}),
    ...adapter,
  };
  const instance = gateway(provider, async () => true);
  servers.push(instance);
  instance.server.listen(0, "127.0.0.1");
  await once(instance.server, "listening");
  const base = "http://127.0.0.1:" + (instance.server.address() as AddressInfo).port;
  const client = createGatewayProvider(base);
  function post(body: object, signal?: AbortSignal) {
    return fetch(base + "/v1/renders", {
      method: "POST", body: JSON.stringify(body), signal,
      headers: { "Content-Type": "application/json" },
    });
  }
  return { client, post, provider, session, server: instance.server };
}

it.each([
  [1_800_000, 1_800_000],
  [3_600_000, 3_600_000],
  [7_200_000, 3_600_000],
])("limits %i ms of remaining render time to %i ms", async (remainingTimeoutMs, expected) => {
  const { post, provider } = await fixture();
  const start = performance.now();
  const response = await post({ ...input, remainingTimeoutMs });
  await response.text();
  const deadline = vi.mocked(provider.open).mock.calls[0][1];
  expect(deadline.at).toBeGreaterThanOrEqual(start + expected);
  expect(deadline.at).toBeLessThanOrEqual(performance.now() + expected);
});

it("streams the result before cleanup and preserves its independent error", async () => {
  const gate = Promise.withResolvers<void>();
  const { client, post, session } = await fixture({
    async close() { await gate.promise; return "CLEANUP_FAILED"; },
  });
  const deadline = { at: performance.now() + 3000, signal: new AbortController().signal };
  const opened = await client.open(attempt.id, deadline);
  if ("code" in opened) throw Error();
  expect(await opened.runTurn("override", "table", version, deadline)).toEqual({ html: "<p>ok</p>" });
  gate.resolve();
  expect(await opened.close()).toBe("CLEANUP_FAILED");
  expect((await post(input)).status).toBe(409);
  expect(session.runTurn).toHaveBeenCalledExactlyOnceWith(
    expect.not.stringContaining("override"), "table", version, expect.anything(),
  );
});

it("retains remote open errors and reports cleanup separately", async () => {
  const { client } = await fixture({}, {
    async open() { return { code: "PROVIDER_REJECTED" }; },
    async cleanup() { return "CLEANUP_TIMEOUT"; },
  });
  expect(await createRenderer(client, 3000).render(attempt, version)).toEqual({
    code: "PROVIDER_REJECTED", stage: "open", cleanupError: "CLEANUP_TIMEOUT",
  });
});

it("rejects extra controls, invalid documents, and a POST overtaken by DELETE", async () => {
  const { post, client, provider } = await fixture();
  for (const body of [
    { ...input, instructions: "override" },
    { ...input, rawDocument: { ...version, content: "가".repeat(350000) } },
    { ...input, renderPrompt: "x".repeat(4097) },
    { ...input, attemptId: "../x" },
  ]) expect((await post(body)).status).toBe(400);
  await client.cleanup(attempt.id);
  expect((await post(input)).status).toBe(409);
  expect(provider.open).not.toHaveBeenCalled();
});

it("allows probes and targeted cancellation during a single active turn", async () => {
  const started = Promise.withResolvers<void>();
  const { post, client, session } = await fixture({
    runTurn() { started.resolve(); return new Promise(() => {}); },
  });
  const pending = post(input);
  await started.promise;
  expect(await client.ready?.()).toBe(true);
  expect((await post(input)).status).toBe(409);
  expect((await post({ ...input, attemptId: "second" })).status).toBe(503);
  await client.cleanup("other");
  expect(session.cancel).not.toHaveBeenCalled();
  await client.cleanup(attempt.id);
  expect(await (await pending).text()).toContain("CANCELLED");
  expect(session.close).toHaveBeenCalledOnce();
});

it("reclaims a disconnected request without replaying it", async () => {
  const started = Promise.withResolvers<void>();
  const { server, client, provider, session } = await fixture({
    runTurn() { started.resolve(); return new Promise(() => {}); },
  });
  const pending = createRenderer(client, 3000).render(attempt, version);
  await started.promise;
  server.closeAllConnections();
  expect(await pending).toMatchObject({ code: "PROVIDER_UNAVAILABLE" });
  expect(provider.open).toHaveBeenCalledOnce();
  expect(session.cancel).toHaveBeenCalledOnce();
  expect(session.close).toHaveBeenCalledOnce();
});

it("enforces a gateway deadline without a worker timer", async () => {
  const { post, session } = await fixture({ runTurn: () => new Promise(() => {}) });
  const response = await post({ ...input, remainingTimeoutMs: 50 });
  expect(await response.text()).toContain("RENDER_TIMEOUT");
  expect(session.close).toHaveBeenCalledOnce();
});

it("keeps the first result and requests cleanup if the second line is lost", async () => {
  const gate = Promise.withResolvers<void>();
  const { client, server, provider } = await fixture({ close: () => gate.promise });
  const deadline = { at: performance.now() + 3000, signal: new AbortController().signal };
  const opened = await client.open(attempt.id, deadline);
  if ("code" in opened) throw Error();
  expect(await opened.runTurn("", undefined, version, deadline)).toEqual({ html: "<p>ok</p>" });
  server.closeAllConnections();
  gate.resolve();
  expect(await opened.close()).toBeUndefined();
  expect(provider.cleanup).toHaveBeenCalledWith(attempt.id);
});

it("cancels an active turn when the worker loses its lease", async () => {
  const started = Promise.withResolvers<void>();
  const { client, session } = await fixture({
    runTurn() { started.resolve(); return new Promise(() => {}); },
  });
  const lease = new AbortController();
  const pending = createRenderer(client, 3000).render(attempt, version, lease.signal);
  await started.promise;
  lease.abort();
  expect(await pending).toEqual({ code: "CANCELLED", stage: "runTurn" });
  expect(session.cancel).toHaveBeenCalledOnce();
  expect(session.close).toHaveBeenCalledOnce();
});
