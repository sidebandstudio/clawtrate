// What Codex is sent for a turn's model, effort and speed, and what its model list becomes. A
// stand-in app-server answers every request; no recording and no program is involved.
import { EventEmitter } from "node:events";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import {
  CodexAdapter,
  COULD_NOT_LOOK,
  MODELS_READ_MS,
  type Clock,
  type AgentEvent,
  type AgentSession,
  type AgentTransport,
  type TurnChoice,
} from "../../src/index.ts";
import { codexModel } from "../../src/codex/models.ts";
import type { Model } from "../../src/codex/protocol/v2/Model.ts";

type Frame = { id?: number; method?: string; params?: Record<string, unknown> };

/** A file named `codex` that nothing runs: a look only finds it. */
const folder = mkdtempSync(join(tmpdir(), "codex-choice-test-"));
const CODEX = join(folder, "codex");
writeFileSync(CODEX, "#!/bin/sh\nexit 1\n");
chmodSync(CODEX, 0o755);
afterAll(() => rmSync(folder, { recursive: true, force: true }));

const model = (id: string, more: Partial<Model> = {}): Model => ({
  id,
  model: id,
  upgrade: null,
  upgradeInfo: null,
  availabilityNux: null,
  displayName: `${id} name`,
  description: "",
  modelSpecialty: null,
  hidden: false,
  supportedReasoningEfforts: [
    { reasoningEffort: "low", description: "" },
    { reasoningEffort: "high", description: "" },
  ],
  defaultReasoningEffort: "high",
  inputModalities: ["text"],
  supportsPersonality: false,
  multiAgentVersion: null,
  additionalSpeedTiers: [],
  serviceTiers: [],
  defaultServiceTier: null,
  availableAccessPrograms: null,
  isDefault: false,
  ...more,
});

/**
 * A stand-in `codex app-server`: the handshake, a conversation, the account and the pages of the
 * model list as the test gives them, and each turn ended at once: finished, failed with
 * `failWith`, or its start refused when `refuse` says so.
 */
function standIn(
  options: {
    pages?: Model[][];
    refuse?: { code: number; message: string };
    failWith?: unknown;
    /** Types of the items each turn reports, started and completed, before it ends. */
    items?: string[];
    /** `model/list` is never answered. */
    slowModels?: boolean;
    /** What `account/read` answers; "exit" ends the program with an error instead. */
    account?: unknown;
    /** What `thread/start` answers beside the conversation. */
    started?: Record<string, unknown>;
    clock?: Clock;
    /** What it calls itself in its answer to `initialize`. */
    userAgent?: string;
  } = {},
) {
  const sent: Frame[] = [];
  let turns = 0;
  const start = () => {
    const frames = new EventEmitter();
    const exits = new EventEmitter();
    const emit = (frame: unknown) => queueMicrotask(() => frames.emit("frame", frame));
    const transport: AgentTransport = {
      send(frame) {
        const { id, method, params = {} } = frame as Frame;
        sent.push(frame as Frame);
        if (id === undefined) return;
        if (method === "initialize") return emit({ id, result: { userAgent: options.userAgent } });
        if (method === "thread/start") {
          return emit({ id, result: { thread: { id: "thread-1" }, ...options.started } });
        }
        if (method === "account/read" && options.account === "exit") {
          return queueMicrotask(() => exits.emit("exit", { status: "error" }));
        }
        if (method === "account/read" && options.account !== undefined) {
          return emit({ id, result: options.account });
        }
        if (method === "account/read") {
          const account = { type: "chatgpt", email: null, planType: "plus" };
          return emit({ id, result: { account, requiresOpenaiAuth: true } });
        }
        if (method === "account/rateLimits/read") return emit({ id, result: { rateLimits: null } });
        if (method === "model/list") {
          if (options.slowModels) return;
          const pages = options.pages ?? [];
          if (pages.length === 0) return emit({ id, error: { code: -32601, message: "unknown" } });
          const at = typeof params.cursor === "string" ? Number(params.cursor) : 0;
          const nextCursor = at + 1 < pages.length ? String(at + 1) : null;
          return emit({ id, result: { data: pages[at], nextCursor } });
        }
        if (method === "turn/start") {
          if (options.refuse) return emit({ id, error: options.refuse });
          const turn = `codex-turn-${++turns}`;
          emit({
            id,
            result: { turn: { id: turn, items: [], status: "inProgress", error: null } },
          });
          emit({ method: "turn/started", params: { threadId: "thread-1", turn: { id: turn } } });
          for (const type of options.items ?? []) {
            const item = { type, id: `item-${type}` };
            const params = { threadId: "thread-1", turnId: turn, item };
            emit({ method: "item/started", params });
            emit({ method: "item/completed", params });
          }
          const ending =
            options.failWith === undefined
              ? { status: "completed", error: null }
              : { status: "failed", error: options.failWith };
          emit({
            method: "turn/completed",
            params: { threadId: "thread-1", turn: { id: turn, items: [], ...ending } },
          });
        }
      },
      onFrame(listener) {
        frames.on("frame", listener);
        return () => frames.off("frame", listener);
      },
      onExit(listener) {
        exits.on("exit", listener);
        return () => exits.off("exit", listener);
      },
    };
    return { transport, stop() {} };
  };
  const adapter = new CodexAdapter({
    version: "0.0.0",
    start,
    codexPath: CODEX,
    ...(options.clock ? { clock: options.clock } : {}),
  });
  const turnStarts = () =>
    sent.filter((frame) => frame.method === "turn/start").map(({ params }) => params ?? {});
  const open = (more = {}) => adapter.openSession({ cwd: "/", instructions: "", env: {}, ...more });
  return { adapter, sent, turnStarts, open };
}

/** Runs one turn on `session`, with `choice` when given, and resolves with its end. */
async function turn(session: AgentSession, turnId: string, choice?: TurnChoice) {
  const ended = new Promise<AgentEvent>((resolve) =>
    session.subscribe((event) => {
      if (event.type === "turn_ended" && event.turnId === turnId) resolve(event);
    }),
  );
  await session.startTurn({ turnId, text: "hi", files: [], ...(choice ? { choice } : {}) });
  return ended;
}

const choiceOf = (params: Record<string, unknown>) => ({
  model: params.model,
  effort: params.effort,
  serviceTier: params.serviceTier,
});

describe("a turn's model, effort and speed, as Codex is sent them", () => {
  it("sends standard speed unless fast is asked, and a model or effort only when chosen", async () => {
    const { turnStarts, open } = standIn();
    const session = await open();
    await turn(session, "t1");
    await turn(session, "t2", { fast: false });
    await turn(session, "t3", { model: "gpt-a", fast: false });
    await turn(session, "t4", { model: "gpt-a", effort: "high", fast: false });
    await turn(session, "t5", { model: "gpt-a", effort: "high", fast: true, fastTier: "priority" });
    await turn(session, "t6", { model: "gpt-b", effort: "low", fast: false });
    expect(turnStarts().map(choiceOf)).toEqual([
      { model: undefined, effort: undefined, serviceTier: "default" },
      { model: undefined, effort: undefined, serviceTier: "default" },
      { model: "gpt-a", effort: undefined, serviceTier: "default" },
      { model: "gpt-a", effort: "high", serviceTier: "default" },
      { model: "gpt-a", effort: "high", serviceTier: "priority" },
      { model: "gpt-b", effort: "low", serviceTier: "default" },
    ]);
    // A change between turns goes with the turn: one conversation throughout.
    expect(turnStarts().map((params) => params.threadId)).toEqual(Array(6).fill("thread-1"));
    await session.close();
  });

  it("takes what the session was opened with when a turn names nothing", async () => {
    const { turnStarts, open } = standIn();
    const session = await open({ model: "gpt-a", effort: "low", fast: true });
    await turn(session, "t1");
    expect(turnStarts().map(choiceOf)).toEqual([
      { model: "gpt-a", effort: "low", serviceTier: "fast" },
    ]);
    await session.close();
  });

  it("says with the session the model, effort and tier Codex started it on, and none it did not say", async () => {
    const said = { model: "gpt-6-luna", reasoningEffort: "low", serviceTier: "default" };
    const session = await standIn({ started: said }).open();
    const ready = new Promise<AgentEvent>((resolve) => session.subscribe(resolve));
    expect(await ready).toEqual({
      type: "session",
      status: "ready",
      agentSessionId: "thread-1",
      model: "gpt-6-luna",
      effort: "low",
      tier: "default",
    });
    await session.close();

    const unsaid = { model: "", reasoningEffort: null, serviceTier: null };
    const other = await standIn({ started: unsaid }).open();
    const plain = new Promise<AgentEvent>((resolve) => other.subscribe(resolve));
    expect(await plain).toEqual({ type: "session", status: "ready", agentSessionId: "thread-1" });
    await other.close();
  });

  it("says the model was refused, with Codex's own words, when Codex refuses it", async () => {
    const said = "model 'gpt-z' is not supported; see /srv/person/codex/config.toml";
    const refusing = standIn({ refuse: { code: -32600, message: said } });
    const session = await refusing.open();
    expect(await turn(session, "t1", { model: "gpt-z", fast: false })).toEqual({
      type: "turn_ended",
      turnId: "t1",
      outcome: "failed",
      failure: { kind: "model_refused", message: said },
    });
    await session.close();

    const notFound = standIn({ failWith: { message: said, codexErrorInfo: "modelNotFound" } });
    const other = await notFound.open();
    expect(await turn(other, "t1", { model: "gpt-z", fast: false })).toEqual({
      type: "turn_ended",
      turnId: "t1",
      outcome: "failed",
      failure: { kind: "model_refused", message: said },
    });
    await other.close();
  });
});

it("#4332: a turn Codex ends as too long for its model ends so marked, with Codex's own words", async () => {
  const message = "Codex ran out of room in the model's context window.";
  const codex = standIn({ failWith: { message, codexErrorInfo: "contextWindowExceeded" } });
  const session = await codex.open();
  expect(await turn(session, "t1")).toEqual({
    type: "turn_ended",
    turnId: "t1",
    outcome: "failed",
    failure: { kind: "other", tooLong: true, message },
  });
  await session.close();
});

/** The failure of a turn that reported items of these types, then no longer fit its model. */
async function tooLongAfter(...items: string[]) {
  const codexErrorInfo = "contextWindowExceeded";
  const codex = standIn({ items, failWith: { message: "Out of room.", codexErrorInfo } });
  const session = await codex.open();
  const end = await turn(session, "t1");
  await session.close();
  return end.type === "turn_ended" && end.outcome === "failed" ? end.failure : undefined;
}

it.each(["collabAgentToolCall", "subAgentActivity", "imageGeneration", "aTypeNewerThanThisApp"])(
  "#4332: a turn too long after Codex reported %s, which shows nothing, says it acted",
  async (type) => {
    expect(await tooLongAfter("userMessage", type)).toEqual({
      kind: "other",
      tooLong: true,
      acted: true,
      message: "Out of room.",
    });
  },
);

it("#4332: a turn too long after only its own input and Codex's shortening does not say it acted", async () => {
  for (const items of [["contextCompaction"], ["userMessage", "hookPrompt", "contextCompaction"]]) {
    expect(await tooLongAfter(...items)).toEqual({
      kind: "other",
      tooLong: true,
      message: "Out of room.",
    });
  }
});

describe("Codex's models, as a look reports them", () => {
  const look = (adapter: CodexAdapter) =>
    adapter.look({ env: {}, cwd: "/", signal: new AbortController().signal });

  it("reads every page of model/list on the look's own app-server", async () => {
    const fast = model("gpt-a", {
      isDefault: true,
      serviceTiers: [{ id: "priority", name: "Fast", description: "" }],
    });
    const { adapter, sent } = standIn({ pages: [[fast], [model("gpt-b")]] });
    expect(await look(adapter)).toEqual({
      found: true,
      signedIn: true,
      plan: "plus",
      models: [
        {
          id: "gpt-a",
          name: "gpt-a name",
          isDefault: true,
          efforts: ["low", "high"],
          defaultEffort: "high",
          fast: true,
          fastTier: "priority",
        },
        {
          id: "gpt-b",
          name: "gpt-b name",
          isDefault: false,
          efforts: ["low", "high"],
          defaultEffort: "high",
          fast: false,
        },
      ],
    });
    const listed = sent.filter((frame) => frame.method === "model/list");
    expect(listed.map((frame) => frame.params)).toEqual([{}, { cursor: "1" }]);
  });

  it("stops waiting for a slow list at its own limit, and still says signed in", async () => {
    const waits: { ms: number; wake: () => void }[] = [];
    const clock: Clock = { sleep: (ms) => new Promise((wake) => waits.push({ ms, wake })) };
    const looking = look(standIn({ slowModels: true, clock }).adapter);
    await vi.waitFor(() => expect(waits.some((each) => each.ms === MODELS_READ_MS)).toBe(true));
    for (const each of waits.filter((wait) => wait.ms === MODELS_READ_MS)) each.wake();
    expect(await looking).toEqual({ found: true, signedIn: true, plan: "plus" });
  });

  it("could not look when Codex did not start, ended, or answered what it does not document; signed out only when it says so", async () => {
    const throwing = new CodexAdapter({
      version: "0.0.0",
      codexPath: CODEX,
      start: () => {
        throw new Error("spawn failed");
      },
    });
    expect(await look(throwing)).toEqual(COULD_NOT_LOOK);
    expect(await look(standIn({ account: "exit" }).adapter)).toEqual(COULD_NOT_LOOK);
    for (const account of [{}, { account: {}, requiresOpenaiAuth: true }, { account: null }]) {
      expect(await look(standIn({ account }).adapter), JSON.stringify(account)).toEqual(
        COULD_NOT_LOOK,
      );
    }
    const signedOut = { account: null, requiresOpenaiAuth: true };
    expect(await look(standIn({ account: signedOut }).adapter)).toEqual({
      found: true,
      signedIn: false,
    });
  });

  it.each([
    ["0.172.4", true],
    ["0.173.0-alpha.2", true],
    ["0.173.0", false],
    ["0.180.0", false],
    ["1.0.0", false],
  ])("#5741: Codex %s, too old for a bot that asks before changes: %s", async (version, old) => {
    const userAgent = `Clawtrate/${version} (Mac OS 15.6.0; arm64)`;
    const needs = old ? { version, needs: "asks", tooOld: version } : { version };
    const usable = { found: true, signedIn: true, plan: "plus" };
    expect(await look(standIn({ userAgent }).adapter)).toEqual({ ...usable, ...needs });
    const signedOut = { account: null, requiresOpenaiAuth: true };
    expect(await look(standIn({ userAgent, account: signedOut }).adapter)).toEqual({
      ...{ found: true, signedIn: false },
      ...needs,
    });
  });

  it("#5741: a Codex that names no version is not called too old", async () => {
    for (const userAgent of ["Codex", "Codex/0.bad", undefined])
      expect(
        await look(standIn({ ...(userAgent !== undefined && { userAgent }) }).adapter),
      ).toEqual({ found: true, signedIn: true, plan: "plus" });
  });

  it("gives no list when Codex answers none", async () => {
    const looked = await look(standIn().adapter);
    expect(looked).toEqual({ found: true, signedIn: true, plan: "plus" });
  });

  it("names a model by its id when it has no name, and keeps no default effort it does not list", () => {
    const bare = model("gpt-c", {
      displayName: "",
      supportedReasoningEfforts: [],
      defaultReasoningEffort: "medium",
      additionalSpeedTiers: ["fast"],
    });
    expect(codexModel(bare)).toEqual({
      id: "gpt-c",
      name: "gpt-c",
      isDefault: false,
      efforts: [],
      fast: true,
      fastTier: "fast",
    });
  });

  it("is fast only with Codex's fast tier, whatever other tiers it lists, and names that model's id for it", () => {
    const tier = (id: string) => ({ id, name: id, description: "" });
    const fastOf = (more: Partial<Model>) => {
      const { fast, fastTier } = codexModel(model("m", more));
      return { fast, fastTier };
    };
    expect(fastOf({ serviceTiers: [tier("flex")] })).toEqual({ fast: false, fastTier: undefined });
    expect(fastOf({ additionalSpeedTiers: ["flex", "ultraslow"] })).toEqual({
      fast: false,
      fastTier: undefined,
    });
    expect(fastOf({ serviceTiers: [tier("flex"), tier("priority")] })).toEqual({
      fast: true,
      fastTier: "priority",
    });
    expect(fastOf({ additionalSpeedTiers: ["fast"] })).toEqual({ fast: true, fastTier: "fast" });
  });
});
