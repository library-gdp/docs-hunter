import { expect, it, vi } from "vitest";
import {
  createRenderer,
  validateHtml,
  type AgentProvider,
  type Session,
  instructions,
} from "../src/index";
import { configure } from "../src/service";
const attempt = {
  id: crypto.randomUUID(),
  number: 1,
  jobId: "job",
  provider: "codex",
};
const version = {
  format: "text",
  content: "secret",
  renderPrompt: "table",
} as const;

function fake(overrides: Partial<Session> = {}) {
  const session: Session = {
    runTurn: vi.fn(async () => ({ html: "<p>ok</p>" })),
    close: vi.fn(async () => {}),
    cancel: vi.fn(async () => {}),
    ...overrides,
  };
  const provider: AgentProvider = {
    name: "fake",
    open: vi.fn(async () => session),
    cleanup: vi.fn(async () => {}),
  };
  return { provider, session };
}
it("checks provider and positive limits before polling", () => {
  const providers = new Map([["fake", fake().provider]]);
  const yaml =
    "web: {}\nrenderer: {provider: fake, timeout_seconds: 3, max_attempts: 2}";
  expect(configure(yaml, providers).maxAttempts).toBe(2);
  for (const change of ["fake", "3", "2"])
    expect(() => configure(yaml.replace(change, "0"), providers)).toThrow();
});

it("uses one deadline for open and runTurn, and closes after final output", async () => {
  const { provider, session } = fake();
  const result = await createRenderer(provider, 1000).render(attempt, version);
  expect(result).toEqual({ html: "<p>ok</p>" });
  const deadline = vi.mocked(provider.open).mock.calls[0][1];
  expect(session.runTurn).toHaveBeenCalledExactlyOnceWith(
    instructions,
    "table",
    { content: "secret", format: "text" },
    deadline,
  );
  expect(session.close).toHaveBeenCalledAfter(vi.mocked(session.runTurn));
  expect(session.cancel).not.toHaveBeenCalled();
});

it("bounds a stalled open and reclaims without starting a turn", async () => {
  const { provider, session } = fake();
  provider.open = () => new Promise(() => {});
  expect(await createRenderer(provider, 15).render(attempt, version)).toEqual({
    stage: "open",
    code: "RENDER_TIMEOUT",
  });
  expect(provider.cleanup).toHaveBeenCalledExactlyOnceWith(attempt.id);
  expect(session.runTurn).not.toHaveBeenCalled();
});

it("retains primary timeout when cancel rejects, still closes", async () => {
  const { provider, session } = fake({
    runTurn: () => new Promise(() => {}),
    cancel: vi.fn(async () => {
      throw Error();
    }),
  });
  vi.useFakeTimers();
  try {
    const result = createRenderer(provider, 15).render(attempt, version);
    await vi.advanceTimersByTimeAsync(15);
    expect(await result).toEqual({
      stage: "runTurn",
      code: "RENDER_TIMEOUT",
      cleanupError: "CLEANUP_FAILED",
    });
  } finally {
    vi.useRealTimers();
  }
  expect(session.close).toHaveBeenCalledAfter(vi.mocked(session.cancel));
});

it("distinguishes caller cancellation and invalid output", async () => {
  const stop = new AbortController();
  const { provider, session } = fake({
    async runTurn() {
      stop.abort();
      return { html: "<p>late</p>" };
    },
  });
  expect(
    await createRenderer(provider, 1000).render(attempt, version, stop.signal),
  ).toEqual({ stage: "runTurn", code: "CANCELLED" });
  expect(session.cancel).toHaveBeenCalledOnce();
  const blank = fake({
    async runTurn() {
      return { html: "  " };
    },
  });
  expect(
    await createRenderer(blank.provider, 1000).render(attempt, version),
  ).toEqual({ stage: "runTurn", code: "INVALID_OUTPUT" });
});

it("rejects non-static or discarded tags including handlers on body", () => {
  for (const html of [
    "<p>ok</p><script>alert(1)</script>",
    "<p onClick=foo>hi</p>",
    "<img src=x>",
    "<body onload=foo><p>ok</p>",
    "<svg><script/></svg>",
    "<p style='background:url(x)'>hi</p>",
    "<template><p>hi</p></template>",
    "<p>hi</p></script>",
    "not html",
  ])
    expect(validateHtml(html)).toBeNull();
  expect(
    validateHtml("<h1>Title</h1><table><tr><td>&lt;code&gt;</td></tr></table>"),
  ).toContain("<td>&lt;code&gt;</td>");
});
