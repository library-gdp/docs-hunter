import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { afterEach, expect, it, vi } from "vitest";
import { createGatewayProvider } from "../../worker/src/gateway";
import { gateway } from "../src/server";

const document = () => ({ id: crypto.randomUUID(), rawRef: "project/normal-document/raw/a.txt" });
const batch = () => ({ documents: [document(), document()], timeoutMs: 3600000, maxAttempts: 3 });
const servers: ReturnType<typeof gateway>[] = [];
afterEach(() => {
  for (const instance of servers.splice(0)) {
    instance.shutdown();
    instance.server.closeAllConnections();
  }
});

async function fixture() {
  const run = vi.fn(async (_batch: unknown, signal: AbortSignal) => {
    await new Promise(resolve => signal.addEventListener("abort", resolve));
  });
  const cleanup = vi.fn(async () => {});
  const instance = gateway({ run, cleanup, async ready() { return true; } });
  servers.push(instance);
  instance.server.listen(0, "127.0.0.1");
  await once(instance.server, "listening");
  const base = "http://127.0.0.1:" + (instance.server.address() as AddressInfo).port;
  const client = createGatewayProvider(base);
  const post = (body: object) => fetch(base + "/v1/renders", {
    method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json" },
  });
  return { client, post, run, cleanup };
}

it("acknowledges before completion, allows concurrent sessions and targets cancellation", async () => {
  const { client, post, run, cleanup } = await fixture();
  const input = batch();
  await client.dispatch(input);
  expect((await post(input)).status).toBe(409);
  await client.dispatch(batch());
  expect(run).toHaveBeenCalledTimes(2);
  expect(await client.ready()).toBe(true);
  expect(cleanup).not.toHaveBeenCalled();
  await client.cleanup(input.documents[1].id);
  expect(run.mock.calls[0][1].aborted).toBe(true);
  expect(run.mock.calls[1][1].aborted).toBe(false);
  expect(cleanup).toHaveBeenCalledWith(input.documents[0].id);
  expect((await post(input)).status).toBe(409);
});

it("rejects invalid batches and a submission overtaken by cancellation", async () => {
  const { client, post, run } = await fixture();
  const input = batch();
  for (const body of [
    { ...input, rawDocument: "secret" }, { ...input, documents: [] },
    { ...input, timeoutMs: 3600001 },
    { ...input, documents: Array.from({ length: 11 }, document) },
    { ...input, documents: [input.documents[0], input.documents[0]] },
  ]) expect((await post(body)).status).toBe(400);
  await client.cleanup(input.documents[0].id);
  expect((await post(input)).status).toBe(409);
  expect(run).not.toHaveBeenCalled();
});

it("expires independently after acknowledgement", async () => {
  const { client, cleanup } = await fixture();
  await client.dispatch({ ...batch(), timeoutMs: 50 });
  await vi.waitFor(() => expect(cleanup).toHaveBeenCalledOnce());
});

it("accepts eight concurrent batches and reports backpressure before another claim", async () => {
  const { client, run } = await fixture();
  for (let i = 0; i < 8; i++) await client.dispatch(batch());
  expect(await client.ready()).toBe(false);
  expect(await client.dispatch(batch())).toBe("busy");
  expect(run).toHaveBeenCalledTimes(8);
});
