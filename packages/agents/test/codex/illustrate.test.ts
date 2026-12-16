import { expect, it, vi } from "vitest";
import { CodexAdapter } from "../../src/index.ts";
import type { CodexLaunch } from "../../src/codex/launch.ts";

const data =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const current = { type: "chatgpt", planType: "plus" };
const complete = { type: "imageGeneration", status: "completed", result: data };
function setup(
  account: unknown = current,
  item: unknown = complete,
  provider = "openai",
  status = "completed",
) {
  const sent: Record<string, unknown>[] = [];
  let receive!: (frame: unknown) => void;
  const launches: CodexLaunch[] = [];
  const stop = vi.fn();
  const turn = Promise.withResolvers<void>();
  const adapter = new CodexAdapter({
    version: "1",
    startProgram: () => ({
      ended: Promise.resolve({ code: 0, stdout: '[{"name":"tools","enabled":true}]' }),
      stop() {},
    }),
    start(launch) {
      launches.push(launch);
      return {
        stop,
        transport: {
          onFrame(listener) {
            receive = listener;
            return () => {};
          },
          onExit() {
            return () => {};
          },
          send(value) {
            const frame = value as Record<string, unknown>;
            sent.push(frame);
            const result =
              frame.method === "account/read"
                ? { account, requiresOpenaiAuth: true }
                : frame.method === "thread/start"
                  ? {
                      modelProvider: provider,
                      model: "model",
                      thread: { id: "one" },
                      approvalPolicy: "never",
                      sandbox: { type: "readOnly", networkAccess: false },
                    }
                  : frame.method === "turn/start"
                    ? { turn: { id: "turn" } }
                    : {};
            if (frame.id) receive({ id: frame.id, result });
            if (frame.method === "turn/start") {
              turn.resolve();
              if (item === null) return;
              receive({
                method: "item/completed",
                params: { threadId: "one", turnId: "turn", item },
              });
              receive({
                method: "turn/completed",
                params: { threadId: "one", turn: { id: "turn", status } },
              });
            }
          },
        },
      };
    },
  });
  const controller = new AbortController();
  const result = adapter.illustrate({
    env: {
      PATH: "bin",
      OPENAI_API_KEY: "unused",
      OPENAI_BASE_URL: "unused",
      CODEX_API_KEY: "unused",
    },
    cwd: "empty",
    home: "subscription",
    prompt: "river",
    model: "model",
    images: [data],
    signal: controller.signal,
  });
  return { sent, launches, stop, result, controller, turn };
}

it("uses the selected plan and one isolated turn, taking only an inline image", async () => {
  const job = setup();
  expect(await job.result).toEqual({ photo: "data:image/png;base64," + data });
  expect(job.launches[0]?.env).toEqual({ PATH: "bin", CODEX_HOME: "subscription" });
  expect(job.launches[0]?.args).toEqual(
    expect.arrayContaining([
      "features.shell_tool=false",
      "mcp_servers.tools.enabled=false",
      "features.hooks=false",
    ]),
  );
  expect(job.sent.map((x) => x.method)).toEqual([
    "initialize",
    "initialized",
    "account/read",
    "thread/start",
    "turn/start",
  ]);
  expect(job.sent[3]?.params).toMatchObject({
    ephemeral: true,
    approvalPolicy: "never",
    sandbox: "read-only",
    modelProvider: "openai",
    model: "model",
  });
  expect(job.sent[4]?.params).toMatchObject({
    input: [
      { type: "text", text: JSON.stringify({ brief: "river" }) },
      { type: "image", url: "data:image/png;base64," + data },
    ],
  });
  expect(job.stop).toHaveBeenCalledOnce();
});

it("sends no prompt or image when the account, plan or provider is wrong", async () => {
  for (const account of [
    null,
    { type: "apiKey" },
    { type: "chatgpt", planType: "unknown" },
    { type: "chatgpt", planType: "free" },
    current,
  ]) {
    const job = setup(account, complete, account === current ? "other" : "openai");
    expect(await job.result).toHaveProperty("kind");
    expect(job.sent.some((x) => x.method === "turn/start")).toBe(false);
    expect(job.stop).toHaveBeenCalledOnce();
  }
});

it("never treats an output path, file id, message or partial turn as a picture", async () => {
  for (const item of [
    { type: "agentMessage", text: data },
    { type: "imageGeneration", status: "completed", fileId: "id", savedPath: "ignored" },
    { ...complete, result: "data:image/png;base64," + data },
    { ...complete, status: "failed" },
  ]) {
    expect(await setup(current, item).result).toEqual({ kind: "image-empty" });
  }
  expect(await setup(current, complete, "openai", "failed").result).toEqual({
    kind: "image-empty",
  });
  expect(
    await setup(current, { ...complete, failure: { type: "usageLimitExceeded" } }).result,
  ).toEqual({ kind: "image-limit" });
});

it("stops the image process with its question", async () => {
  const job = setup(current, null);
  await job.turn.promise;
  job.controller.abort();
  await job.result.catch(() => {});
  expect(job.stop).toHaveBeenCalledOnce();
});
