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
  options: {
    reject?: string;
    notify?: { at: string; method: string; once?: boolean };
    rechecked?: unknown;
    thread?: Record<string, unknown>;
    auth?: Record<string, unknown>;
    turn?: Record<string, unknown>;
    launchFailure?: boolean;
    listFailure?: boolean;
  } = {},
) {
  const issues: string[] = [];
  let reads = 0;
  let notified = false;
  const sent: Record<string, unknown>[] = [];
  let receive!: (frame: unknown) => void;
  const launches: CodexLaunch[] = [];
  const stop = vi.fn();
  const turn = Promise.withResolvers<void>();
  const adapter = new CodexAdapter({
    version: "1",
    startProgram: () => ({
      ended: Promise.resolve({
        code: options.listFailure ? 1 : 0,
        stdout: '[{"name":"tools","enabled":true}]',
      }),
      stop() {},
    }),
    start(launch) {
      if (options.launchFailure) throw Error("private program text");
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
            if (options.reject && options.reject === frame.method) {
              receive({
                id: frame.id,
                error: {
                  code: -32601,
                  message: "private error",
                  data: { "private key": "private value" },
                },
              });
              return;
            }
            if (
              options.notify &&
              options.notify.at === frame.method &&
              (!notified || !options.notify.once)
            ) {
              notified = true;
              receive({
                method: options.notify.method,
                params: {
                  authMode: "private",
                  planType: "private",
                  "private key": "private value",
                },
              });
            }
            const result =
              frame.method === "account/read"
                ? {
                    account: ++reads > 1 && "rechecked" in options ? options.rechecked : account,
                    requiresOpenaiAuth: true,
                    ...options.auth,
                  }
                : frame.method === "thread/start"
                  ? {
                      modelProvider: provider,
                      model: "model",
                      thread: { id: "one" },
                      approvalPolicy: "never",
                      sandbox: { type: "readOnly", networkAccess: false },
                      ...options.thread,
                    }
                  : frame.method === "turn/start"
                    ? { turn: { id: "turn", ...options.turn } }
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
    onIllustrationIssue: (reason) => issues.push(reason),
    model: "model",
    images: [data],
    signal: controller.signal,
  });
  return { sent, launches, stop, result, controller, turn, issues };
}

it("uses the selected plan and one isolated turn, taking only an inline image", async () => {
  const job = setup();
  expect(await job.result).toEqual({ photo: "data:image/png;base64," + data });
  expect(job.issues).toEqual([]);
  expect(job.launches[0]?.env).toEqual({ PATH: "bin", CODEX_HOME: "subscription" });
  expect(job.launches[0]?.args).toEqual(
    expect.arrayContaining([
      "features.shell_tool=false",
      "mcp_servers.tools.enabled=false",
      "features.hooks=false",
      "features.image_generation=true",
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

it.each(["initialize", "account/read", "thread/start", "turn/start"])(
  "names a missing %s capability without the RPC error text",
  async (reject) => {
    const job = setup(current, complete, "openai", "completed", { reject });
    expect(await job.result).toEqual({ kind: "image-setup" });
    expect(job.issues).toEqual([reject + " method unavailable"]);
  },
);

it("reports a launch or tool discovery failure without the thrown message", async () => {
  for (const [options, issue] of [
    [{ launchFailure: true }, "program launch"],
    [{ listFailure: true }, "tool server discovery"],
  ] as const) {
    const job = setup(current, complete, "openai", "completed", options);
    expect(await job.result).toEqual({ kind: "image-setup" });
    expect(job.issues).toEqual([issue]);
  }
});

it("distinguishes authentication, sign-in kind and plan using only known field names", async () => {
  for (const [account, reason] of [
    [null, "authentication, requiresOpenaiAuth present, account present"],
    [{ type: "private kind", "private key": "private text" }, "sign-in kind, type present"],
    [{ type: "chatgpt" }, "plan, planType missing"],
    [{ type: "chatgpt", planType: "private plan" }, "plan, planType present"],
  ] as const) {
    const job = setup(account);
    expect(await job.result).toHaveProperty("kind");
    expect(job.issues).toEqual(["account/read " + reason]);
  }
  const job = setup(current, complete, "openai", "completed", {
    auth: { requiresOpenaiAuth: false },
  });
  expect(await job.result).toEqual({ kind: "image-setup" });
  expect(job.issues).toEqual([
    "account/read authentication, requiresOpenaiAuth present, account present",
  ]);
});

it("names the thread check that refused the request and sends no brief", async () => {
  for (const [thread, reason] of [
    [{ modelProvider: "other" }, "provider, modelProvider present"],
    [{ model: "other" }, "model, model present"],
    [{ approvalPolicy: "other" }, "approval, approvalPolicy present"],
    [{ sandbox: { type: "other" } }, "sandbox, type present"],
    [
      { sandbox: { type: "readOnly", "private key": "private value" } },
      "network access, networkAccess missing",
    ],
    [{ thread: {} }, "thread identity, id missing"],
  ] as const) {
    const job = setup(current, complete, "openai", "completed", { thread });
    expect(await job.result).toEqual({ kind: "image-setup" });
    expect(job.issues).toEqual(["thread/start " + reason]);
    expect(job.sent.some((x) => x.method === "turn/start")).toBe(false);
  }
});

it("distinguishes a missing image tool, a failed tool and a result without inline pixels", async () => {
  for (const [item, reason] of [
    [
      { type: "agentMessage", text: "private" },
      "image tool, status present, error missing, items missing",
    ],
    [
      { ...complete, status: "failed", failure: { type: "private" } },
      "image status, status present, failure present",
    ],
    [
      {
        type: "imageGeneration",
        status: "completed",
        savedPath: "private",
        fileId: "private",
        "private key": "private",
      },
      "result format, result missing, fileId present, savedPath present",
    ],
    [
      { ...complete, result: "private" },
      "result format, result present, fileId missing, savedPath missing",
    ],
  ] as const) {
    const job = setup(current, item);
    expect(await job.result).toEqual({ kind: "image-empty" });
    expect(job.issues).toHaveLength(1);
    const step = item.type === "imageGeneration" ? "item/completed" : "turn/completed";
    expect(job.issues[0]).toBe(step + " " + reason);
  }
});

it("names an account change or a reroute without its contents", async () => {
  for (const method of ["account/updated", "model/rerouted"]) {
    const job = setup(current, complete, "openai", "completed", {
      notify: { at: "thread/start", method },
    });
    expect(await job.result).toEqual({ kind: "image-setup" });
    expect(job.issues).toEqual(["thread/start " + method]);
  }
});

it("checks again after a startup notification races the first account read, then sends the brief once", async () => {
  const notify = { at: "account/read", method: "account/updated", once: true };
  const path = vi.fn(() => "private");
  const item = {
    ...complete,
    failure: null,
    get savedPath() {
      return path();
    },
  };
  const job = setup(current, item, "openai", "completed", { notify });
  expect(await job.result).toEqual({ photo: "data:image/png;base64," + data });
  expect(job.sent.map((x) => x.method)).toEqual([
    "initialize",
    "initialized",
    "account/read",
    "account/read",
    "thread/start",
    "turn/start",
  ]);
  expect(job.issues).toEqual([]);
  expect(path).not.toHaveBeenCalled();
});

it("never sends the brief if the second account read is ineligible or cannot settle", async () => {
  const notify = { at: "account/read", method: "account/updated", once: true };
  for (const [options, kind] of [
    [{ notify, rechecked: null }, "signed-out"],
    [{ notify, rechecked: { type: "apiKey" } }, "image-access"],
    [{ notify, rechecked: { type: "chatgpt", planType: "free" } }, "image-access"],
    [{ notify: { ...notify, once: false } }, "image-setup"],
  ] as const) {
    const job = setup(current, complete, "openai", "completed", options);
    expect(await job.result).toEqual({ kind });
    expect(job.sent.map((x) => x.method)).toEqual([
      "initialize",
      "initialized",
      "account/read",
      "account/read",
    ]);
    expect(job.issues).toHaveLength(1);
  }
});

it("verifies an account announcement during initialization with the first read", async () => {
  const job = setup(current, complete, "openai", "completed", {
    notify: { at: "initialized", method: "account/updated" },
  });
  expect(await job.result).toHaveProperty("photo");
  expect(job.sent.filter((x) => x.method === "account/read")).toHaveLength(1);
});

it("reports the turn check that rejected otherwise usable inline artwork", async () => {
  const different = setup(current, complete, "openai", "completed", { turn: { id: "other" } });
  expect(await different.result).toEqual({ kind: "image-empty" });
  expect(different.issues).toEqual(["turn/completed turn identity, id present"]);
  const failed = setup(current, complete, "openai", "failed");
  expect(await failed.result).toEqual({ kind: "image-empty" });
  expect(failed.issues).toEqual([
    "turn/completed turn completion, id present, status present, error missing",
  ]);
});
