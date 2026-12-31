// One question asked of a person's own agent outside any bot or task, from the app's side, against
// a real engine in this process whose Codex is a scripted agent.
import type { AgentLook, AgentModel, AskOnceAnswer, AskOnceInput } from "@clawtrate/agents";
import { parseBridgeCommand, type ClawtrateState } from "@clawtrate/core";
import { describe, expect, it, vi } from "vitest";
import { OWN_HOME } from "../../../test/temp-dir.ts";
import { createEngineSession } from "../src/index.ts";
import { engine, peer, until } from "./engine.ts";

const MODELS: AgentModel[] = [
  {
    id: "gpt-a",
    name: "GPT A",
    isDefault: true,
    efforts: ["low"],
    defaultEffort: "low",
    fast: false,
  },
];
const look = async (): Promise<AgentLook> => ({ found: true, signedIn: true, models: MODELS });

const SHAPE = {
  type: "object",
  properties: { accent: { type: "string" } },
  required: ["accent"],
  additionalProperties: false,
};

const listed = (state: ClawtrateState) =>
  state.accounts.models.some((each) => each.provider === "codex" && each.id === "gpt-a");

/** An engine whose Codex answers questions by `askOnce`, and a viewer once its models are listed. */
async function asking(askOnce: (input: AskOnceInput) => Promise<AskOnceAnswer>) {
  const { address } = await engine([], { agent: { askOnce }, look });
  const me = await peer(address);
  await until(me.client, listed);
  return me;
}

const question = { type: "askAgent", subscription: "codex", model: "gpt-a" } as const;

describe("a question asked of a subscription's agent, from the app", () => {
  it("gets one answer, as text or as the JSON value of the shape asked for", async () => {
    const asked: AskOnceInput[] = [];
    const answers = ["Amber on charcoal.", '{"accent":"#d08a2c"}'];
    const me = await asking(async (input) => {
      asked.push(input);
      return { answer: answers.shift()! };
    });
    expect(await me.apply({ ...question, prompt: "A warm theme?" })).toEqual({
      answer: "Amber on charcoal.",
    });
    expect(await me.apply({ ...question, prompt: "As JSON?", schema: SHAPE })).toEqual({
      answer: { accent: "#d08a2c" },
    });
    expect(asked.map((input) => [input.prompt, input.model, input.schema])).toEqual([
      ["A warm theme?", "gpt-a", undefined],
      ["As JSON?", "gpt-a", SHAPE],
    ]);
    expect(
      me.sockets[0]!.sent.filter((frame) => frame.kind === "agent.ask").map(
        (frame) => frame.payload,
      ),
    ).toEqual([
      { subscription: "codex", model: "gpt-a", prompt: "A warm theme?" },
      { subscription: "codex", model: "gpt-a", prompt: "As JSON?", schema: SHAPE },
    ]);
    // Nothing of it is kept: no task was made.
    expect(Object.values(me.client.state.tasksByBot).flat()).toEqual([]);
  });

  it("F-787: gets the engine's plain words when there is no answer", async () => {
    const me = await asking(async () => ({ answer: '{"accent":7}' }));
    expect(await me.apply({ ...question, prompt: "As JSON?", schema: SHAPE })).toEqual({
      kind: "wrong-shape",
      refused: "The answer wasn't in the shape asked for.",
    });
    expect(await me.apply({ ...question, model: "gpt-z", prompt: "Hi?" })).toEqual({
      kind: "model-not-offered",
      refused: "Codex doesn't offer that model.",
    });
  });

  it("F-787: keeps the program's ending beside the engine's sentence", async () => {
    const answers: AskOnceAnswer[] = [
      { failure: { kind: "declined", answerChars: 3 } },
      { failure: { kind: "incomplete" } },
      { failure: { kind: "program_limit" } },
      { failure: { kind: "output_cut" } },
    ];
    const me = await asking(async () => answers.shift()!);
    const ask = () => me.apply({ ...question, prompt: "A warm theme?", schema: SHAPE });
    expect(await ask()).toEqual({
      kind: "declined",
      refused: "The answer wasn't in the shape asked for.",
    });
    for (const kind of ["incomplete", "program-limit", "answer-too-long"]) {
      expect(await ask()).toEqual({ kind, refused: "Codex gave no answer." });
    }
  });

  it("F-787: reads both new refusal codes on the question's answer frame", async () => {
    const me = await asking(async () => ({ answer: "Amber" }));
    const ask = (extra: Record<string, unknown>) =>
      me.client.call("agent.ask", {
        subscription: "codex",
        model: "gpt-a",
        prompt: "Hi?",
        ...extra,
      });
    await expect(ask({ effort: "high" })).rejects.toMatchObject({
      kind: "effort-not-offered",
      reason: "That model doesn't offer this quality level. Choose another level.",
    });
    await expect(ask({ future: true })).rejects.toMatchObject({
      kind: "unsupported",
      reason: "Update the engine to use this.",
    });
  });

  it("F-787: receives the engine-wide refusal with its sentence on a fourth connection", async () => {
    const answer = Promise.withResolvers<AskOnceAnswer>();
    let started = 0;
    const { address } = await engine([], {
      look,
      agent: {
        askOnce: () => {
          started++;
          return answer.promise;
        },
      },
    });
    const callers = await Promise.all(Array.from({ length: 4 }, () => peer(address)));
    await Promise.all(callers.map((caller) => until(caller.client, listed)));
    const ask = (caller: (typeof callers)[number]) =>
      caller.apply({ ...question, prompt: "A warm theme?" });
    const pending = callers.slice(0, 3).map(ask);
    try {
      await expect.poll(() => started).toBe(3);
      expect(await ask(callers[3]!)).toEqual({
        kind: "engine-busy",
        refused: "The engine is busy with 3 other requests. Try again when one finishes.",
      });
      expect(started).toBe(3);
    } finally {
      answer.resolve({ answer: "Amber" });
      await Promise.all(pending);
    }
  });

  it("F-787: stops a question it asked", async () => {
    let started = false;
    const me = await asking(
      (input) =>
        new Promise((_resolve, reject) => {
          started = true;
          input.signal?.addEventListener("abort", () => reject(new Error("stopped")));
        }),
    );
    const answered = me.apply({ ...question, prompt: "A warm theme?" });
    await expect.poll(() => started).toBe(true);
    await me.apply({ type: "stopAskingAgent" });
    expect(await answered).toEqual({ refused: "The question was stopped.", kind: "stopped" });
  });

  it("F-787: reads the stated limits and passes only the requested wait over the socket", async () => {
    const { address, agent } = await engine([], {
      look,
      agent: { askOnce: async () => ({ answer: "Amber" }) },
    });
    Object.assign(agent, { reportsFirstOutput: true });
    const me = await peer(address);
    await until(me.client, listed);
    expect(await me.apply({ type: "listAskableSubscriptions" })).toEqual({
      subscriptions: ["codex"],
      asks: { codex: { effort: true, long: { firstReplyMs: 600_000, totalMs: 3_600_000 } } },
    });
    await me.apply({ ...question, prompt: "Hi?", wait: "long" });
    expect(me.sockets[0]!.sent.find((frame) => frame.kind === "agent.ask")?.payload).toEqual({
      subscription: "codex",
      model: "gpt-a",
      prompt: "Hi?",
      wait: "long",
    });
  });

  it("F-787: ignores malformed offers one agent at a time, including invalid or reversed clocks", async () => {
    const me = await asking(async () => ({ answer: "Amber" }));
    const call = vi.spyOn(me.client, "call");
    const valid = { effort: true, long: { firstReplyMs: 60_000, totalMs: 7_200_000 } };
    for (const bad of [
      null,
      [],
      {},
      { effort: false, long: valid.long },
      { effort: true, long: null },
      ...[
        [59_999, 70_000],
        [60_000, 7_200_001],
        [60_000.5, 70_000],
        [60_000, 70_000.5],
        [70_000, 60_000],
        ["60000", 70_000],
        [60_000, undefined],
        [NaN, Infinity],
      ].map(([firstReplyMs, totalMs]) => ({ effort: true, long: { firstReplyMs, totalMs } })),
    ]) {
      call.mockResolvedValueOnce({
        subscriptions: ["codex", "claude"],
        asks: { codex: bad, claude: valid },
      });
      expect(await me.apply({ type: "listAskableSubscriptions" })).toEqual({
        subscriptions: ["codex", "claude"],
        asks: { claude: valid },
      });
    }
    for (const asks of [null, undefined, [], false, { codex: { effort: true, long: {} } }]) {
      call.mockResolvedValueOnce({ subscriptions: ["codex"], asks });
      expect(await me.apply({ type: "listAskableSubscriptions" })).toEqual({
        subscriptions: ["codex"],
      });
    }
    call.mockRestore();
  });

  it("passes the quality level chosen over the socket, and only when one was", async () => {
    const asked: AskOnceInput[] = [];
    const me = await asking(async (input) => {
      asked.push(input);
      return { answer: "Amber" };
    });
    await me.apply({ ...question, prompt: "Hi?", effort: "low" });
    await me.apply({ ...question, prompt: "Hi?" });
    expect(
      me.sockets[0]!.sent.filter((frame) => frame.kind === "agent.ask").map(
        (frame) => frame.payload,
      ),
    ).toEqual([
      { subscription: "codex", model: "gpt-a", effort: "low", prompt: "Hi?" },
      { subscription: "codex", model: "gpt-a", prompt: "Hi?" },
    ]);
    expect(asked.map((input) => input.effort)).toEqual(["low", undefined]);
  });

  it("F-787: identifies a connection lost after the question went out", async () => {
    const me = await asking(() => new Promise<never>(() => {}));
    me.cut.after = (frame) => frame.kind === "agent.ask";
    expect(await me.apply({ ...question, prompt: "Hi?" })).toMatchObject({
      kind: "connection-lost",
    });
  });

  it("lists the subscriptions that can answer", async () => {
    const me = await asking(async () => ({ answer: "Hi." }));
    expect(await me.apply({ type: "listAskableSubscriptions" })).toEqual({
      subscriptions: ["codex"],
      asks: { codex: { effort: true } },
    });
    const { address } = await engine([], { look });
    const other = await peer(address);
    await until(other.client, listed);
    expect(await other.apply({ type: "listAskableSubscriptions" })).toEqual({ subscriptions: [] });
  });

  it("takes only a bounded question and a plain object for a shape from a window", () => {
    const valid = { ...question, prompt: "Hi?", schema: SHAPE };
    expect(parseBridgeCommand(valid)).toEqual(valid);
    for (const wait of ["short", "long"])
      expect(parseBridgeCommand({ ...valid, wait })).toEqual({ ...valid, wait });
    expect(() => parseBridgeCommand({ ...valid, wait: "forever" })).toThrow("invalid wait");
    expect(() => parseBridgeCommand({ ...valid, schema: [] })).toThrow("invalid shape");
    expect(() => parseBridgeCommand({ ...valid, prompt: "a".repeat(32_001) })).toThrow(
      "invalid question",
    );
    expect(() => parseBridgeCommand({ ...valid, model: "" })).toThrow("invalid model");
    expect(parseBridgeCommand({ ...valid, effort: "high" })).toEqual({ ...valid, effort: "high" });
    for (const effort of ["", 7, "a".repeat(513), "hi\n"])
      expect(() => parseBridgeCommand({ ...valid, effort })).toThrow("invalid effort");
    expect(parseBridgeCommand({ type: "stopAskingAgent", extra: 1 })).toEqual({
      type: "stopAskingAgent",
    });
  });
});

it("never sends a preview until this engine offers images for this subscription", async () => {
  const me = await asking(async () => ({ answer: "Amber" }));
  const png =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
  const request = { ...question, prompt: "Colors", images: [png] };
  expect(parseBridgeCommand(request)).toEqual(request);
  for (const images of [
    [],
    [png, png, png, png, png],
    ["https://example.invalid"],
    [png.repeat(3000), png, png, png],
  ]) {
    expect(() => parseBridgeCommand({ ...request, images })).toThrow();
  }
  expect(await me.apply(request)).toMatchObject({ kind: "unsupported" });
  await me.apply({ type: "listAskableSubscriptions" });
  expect(await me.apply(request)).toMatchObject({ kind: "unsupported" });
  expect(me.sockets[0]!.sent.some((frame) => frame.kind === "agent.ask")).toBe(false);
});

it("needs an explicit illustration offer on the current connection, even for a text-only brief", async () => {
  const ordinary = vi.fn(async () => ({ answer: "no" }));
  const { address, agent } = await engine([], { agent: { askOnce: ordinary }, look });
  const photo = "data:image/jpeg;base64,/9j/AA==";
  Object.assign(agent, { reportsFirstOutput: true, acceptsAskImages: true });
  const me = await peer(address);
  await until(me.client, listed);
  const req = { ...question, illustration: true, prompt: "River", wait: "long" } as const;
  expect(parseBridgeCommand(req)).toEqual(req);
  for (const bad of [
    { illustration: 1 },
    { schema: SHAPE },
    { wait: "short" },
    { prompt: "a".repeat(4801) },
  ])
    expect(() => parseBridgeCommand({ ...req, ...bad })).toThrow();
  await me.apply({ type: "listAskableSubscriptions" });
  expect(await me.apply(req)).toMatchObject({ kind: "unsupported" });
  expect(me.sockets[0]!.sent.some((frame) => frame.kind === "agent.ask")).toBe(false);
  const call = vi.spyOn(me.client, "call");
  for (const offer of [
    { effort: true, images: true, illustration: true },
    { effort: true, illustration: true, long: { firstReplyMs: 600000, totalMs: 3600000 } },
    {
      effort: true,
      images: true,
      illustration: "yes",
      long: { firstReplyMs: 600000, totalMs: 3600000 },
    },
  ]) {
    call.mockResolvedValueOnce({ subscriptions: ["codex"], asks: { codex: offer } });
    await me.apply({ type: "listAskableSubscriptions" });
    expect(await me.apply(req)).toMatchObject({ kind: "unsupported" });
    expect(me.sockets[0]!.sent.some((frame) => frame.kind === "agent.ask")).toBe(false);
  }
  call.mockRestore();
  Object.assign(agent, { illustrate: async () => ({ photo }) });
  await me.apply({ type: "listAskableSubscriptions" });
  expect(await me.apply(req)).toEqual({ answer: { route: "chatgpt", model: "gpt-image", photo } });
  expect(ordinary).not.toHaveBeenCalled();
});

it("#94: an engine without protected questions gets no sample, even from a newer form", async () => {
  const me = await asking(async () => ({ answer: "Unexpected" }));
  const sample = { ...question, sampleId: "sample", prompt: "What would happen?" };
  expect(parseBridgeCommand(sample)).toEqual(sample);
  expect(await me.apply(sample)).toMatchObject({ kind: "unsupported" });
  expect(me.sockets[0]!.sent.some((frame) => frame.kind === "agent.ask")).toBe(false);
});

it("#94: two viewers sharing a socket can stop only their own question", async () => {
  const started = Promise.withResolvers<AskOnceInput>();
  const { address } = await engine([], {
    env: { ...OWN_HOME, CLAWTRATE_SKILL_SAMPLES: "1" },
    look,
    agent: {
      askOnce: (input) =>
        new Promise((_resolve, reject) => {
          started.resolve(input);
          input.signal?.addEventListener("abort", () => reject(new Error("stopped")));
        }),
    },
  });
  const me = await peer(address);
  await until(me.client, listed);
  expect(me.client.state.connection.skillSamples).toBe(true);
  const other = createEngineSession(me.client);
  const sample = { ...question, sampleId: "sample", prompt: "What would happen?" };
  const answer = me.apply(sample);
  const input = await started.promise;
  expect(input.skillSample).toBe(true);
  const busy = other.apply(sample);
  const cancel = { type: "stopAskingAgent", sampleId: "sample" } as const;
  expect(parseBridgeCommand(cancel)).toEqual(cancel);
  await other.apply(cancel);
  expect(await busy).toMatchObject({ kind: "busy" });
  await me.apply({ type: "stopAskingAgent" });
  await me.apply({ ...cancel, sampleId: "another" });
  expect(await me.client.call("agent.ask.stop", {})).toEqual({ result: "none" });
  expect(input.signal?.aborted).toBe(false);
  await me.apply(cancel);
  expect(await answer).toMatchObject({ kind: "stopped" });
  other.dispose();
});

it("#94: a Member cannot send a protected question directly to the engine", async () => {
  const askOnce = vi.fn(async () => ({ answer: "Unexpected" }));
  const { address } = await engine([], {
    people: true,
    env: { ...OWN_HOME, CLAWTRATE_SKILL_SAMPLES: "1" },
    look,
    agent: { askOnce },
  });
  const owner = await peer(address, { people: true });
  await until(owner.client, listed);
  const { code } = (await owner.client.call("person.invite", { name: "Sam", role: "member" })) as {
    code: string;
  };
  const member = await peer(address, { people: true, pair: { code, name: "Phone" } });
  await until(member.client, (state) => state.connection.status === "connected");
  expect(member.client.state.connection.skillSamples).toBe(false);
  await expect(
    member.client.call("agent.ask", {
      skillSample: true,
      questionId: "1",
      subscription: "codex",
      model: "gpt-a",
      prompt: "Sample",
    }),
  ).rejects.toThrow("not allowed");
  expect(askOnce).not.toHaveBeenCalled();
});
