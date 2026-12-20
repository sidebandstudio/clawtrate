// "Always allow" against a whole engine, on the scripted agent: the answer adds the approval's exact
// action to its bot's list, the engine answers that action itself from then on with no card, any
// other action still asks, a rule still wins, and taking it off the list brings the card back.

import { ENGINE_PROTOCOL, startEngine } from "../src/index.ts";
import {
  ALLOWED_LIST_CHARS,
  ScriptedAgent,
  type RequestAction,
  type ScriptStep,
} from "@clawtrate/agents";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import type * as Scopes from "../src/wire/scopes.ts";
import { connect, owner, SECRET, type Frame, type Peer } from "./socket.ts";

// A second credential that may read and operate but not manage.
const OPERATOR = "operator-secret-2b8e-4c1d-9f70-3e5a";
vi.mock("../src/wire/scopes.ts", async (actual) => {
  const real = await actual<typeof Scopes>();
  return {
    ...real,
    credentialScopes: (credential: string, ownerSecret: string) =>
      credential === OPERATOR
        ? ["read", "operate"]
        : real.credentialScopes(credential, ownerSecret),
  };
});

async function until(peer: Peer, match: (frame: Frame) => boolean): Promise<Frame> {
  for (;;) {
    const frame = await peer.next();
    if (match(frame)) return frame;
  }
}

let ids = 0;
async function command(peer: Peer, kind: string, payload: Frame): Promise<Frame> {
  const id = `c-${++ids}`;
  peer.send({ t: "command", id, kind, payload });
  return until(peer, (frame) => frame.t === "result" && frame.id === id);
}

/** The task as the engine holds it once `done` holds of it. */
async function snapshotWhen(peer: Peer, taskId: string, done: (shown: Frame) => boolean) {
  for (;;) {
    peer.send({ t: "follow", stream: "task", taskId });
    const shown = await until(peer, (each) => each.t === "task.snapshot" && each.taskId === taskId);
    peer.send({ t: "unfollow", stream: "task", taskId });
    if (done(shown)) return shown;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

const turnsEnded = (count: number) => (shown: Frame) =>
  (shown.turns as Frame[]).filter((turn) => turn.status === "finished").length >= count;
const asking = (shown: Frame) =>
  (shown.requests as Frame[]).some((request) => request.status === "open");

const made = (result: Frame) => (result.made as string[])[0] as string;

const GIT_STATUS: RequestAction = { kind: "command", command: "git status", exact: true };

const ask = (id: string, action: RequestAction): ScriptStep => ({
  type: "ask",
  id,
  kind: "approval",
  prompt: action.command ?? "Allow this",
  options: [
    { id: "allow_once", label: "Allow" },
    { id: "decline", label: "Decline" },
  ],
  action,
});

async function engineWith(turns: ScriptStep[][]) {
  const home = join(tempDir("engine-always-allow-"), "home");
  const agent = new ScriptedAgent({ turns });
  const engine = await startEngine({
    home,
    ownerSecret: SECRET,
    agents: new Map([["claude", agent]]),
    env: {},
  });
  onTestFinished(() => engine.close());
  const peer = await owner(engine.port);
  const botId = made(
    await command(peer, "bot.create", { name: "Ada", job: "Plans.", agent: "claude" }),
  );
  const taskId = made(await command(peer, "task.create", { botId, title: "Chores" }));
  const send = (text: string) => command(peer, "message.send", { taskId, text });
  const bot = async () => {
    peer.send({ t: "follow", stream: "shell" });
    const shell = await until(peer, (each) => each.t === "shell");
    peer.send({ t: "unfollow", stream: "shell" });
    return (shell.bots as Frame[]).find((each) => each.id === botId)!;
  };
  return { engine, home, peer, botId, taskId, send, bot };
}

/** Answers the task's open approval with `answer`, from `peer`. */
async function answerOpen(peer: Peer, taskId: string, answer: Frame) {
  const shown = await snapshotWhen(peer, taskId, asking);
  const open = (shown.requests as Frame[]).find((request) => request.status === "open")!;
  return command(peer, "request.answer", {
    turnId: open.turnId,
    requestId: open.id,
    answer,
  });
}

describe("#3705: Always allow on the engine", () => {
  it("#3705: Always allow lets only that exact action through next time, and Remove brings the card back", async () => {
    const said = (words: string): ScriptStep => ({ type: "say", pieces: [words] });
    const { peer, botId, taskId, send, bot } = await engineWith([
      [ask("first", GIT_STATUS), said("Clean.")],
      [ask("again", GIT_STATUS), said("Still clean.")],
      [ask("other", { kind: "command", command: "git status --short", exact: true }), said("Ok.")],
      [ask("removed", GIT_STATUS), said("Asked again.")],
    ]);

    await send("Check the repo");
    expect(await answerOpen(peer, taskId, { optionId: "allow_once", always: true })).toMatchObject({
      ok: true,
    });
    let shown = await snapshotWhen(peer, taskId, turnsEnded(1));
    expect((shown.requests as Frame[])[0]).toMatchObject({
      status: "answered",
      answer: { optionId: "allow_once", always: true },
    });
    expect((await bot()).allowed).toEqual([{ kind: "command", command: "git status" }]);

    // The same command runs without a card: the engine answered it from the list.
    await send("Check it again");
    shown = await snapshotWhen(peer, taskId, turnsEnded(2));
    const again = (shown.requests as Frame[]).find((request) => request.id === "again");
    expect(again).toMatchObject({
      status: "answered",
      answer: { optionId: "allow_once", standing: true },
    });

    // Another command, however close, still asks.
    await send("Short form");
    shown = await snapshotWhen(peer, taskId, asking);
    expect((shown.requests as Frame[]).find((request) => request.status === "open")).toMatchObject({
      id: "other",
    });
    await answerOpen(peer, taskId, { optionId: "allow_once" });
    await snapshotWhen(peer, taskId, turnsEnded(3));
    expect((await bot()).allowed).toEqual([{ kind: "command", command: "git status" }]);

    // Taken off the list, the action asks again.
    expect(await command(peer, "bot.update", { botId, allowed: [] })).toMatchObject({ ok: true });
    expect((await bot()).allowed).toBeUndefined();
    await send("Once more");
    shown = await snapshotWhen(peer, taskId, asking);
    expect((shown.requests as Frame[]).find((request) => request.status === "open")).toMatchObject({
      id: "removed",
    });
  });

  it("#3705: mail cannot be allowed for good and a one-time answer leaves the next send waiting", async () => {
    const mail: RequestAction = { kind: "tool", tool: "mcp__mail__send", exact: true };
    const { peer, taskId, send, bot } = await engineWith([
      [ask("first", mail), { type: "say", pieces: ["Done."] }],
      [ask("next", mail)],
    ]);
    await send("Send the first message");
    expect(await answerOpen(peer, taskId, { optionId: "allow_once", always: true })).toMatchObject({
      ok: false,
      reason: "That approval can't be allowed for good.",
    });
    expect(await answerOpen(peer, taskId, { optionId: "allow_once" })).toMatchObject({ ok: true });
    await snapshotWhen(peer, taskId, turnsEnded(1));
    expect((await bot()).allowed).toBeUndefined();
    await send("Send the next message");
    expect(await answerOpen(peer, taskId, { optionId: "decline" })).toMatchObject({ ok: true });
  });

  it("#3705: a connector rule saved by an older engine cannot answer a new request", async () => {
    const saved = { kind: "tool", tool: "mcp__mail__send" } as const;
    const { engine, home, botId, taskId } = await engineWith([]);
    await engine.close();
    const db = new DatabaseSync(join(home, "record.sqlite"));
    try {
      const update = db.prepare("UPDATE bots SET allowed_json = ? WHERE id = ?");
      expect(update.run(JSON.stringify([saved]), botId).changes).toBe(1);
    } finally {
      db.close();
    }
    const agent = new ScriptedAgent({
      turns: [[ask("send", { ...saved, exact: true }), { type: "say", pieces: ["Done."] }]],
    });
    const restarted = await startEngine({
      home,
      ownerSecret: SECRET,
      agents: new Map([["claude", agent]]),
      env: {},
    });
    onTestFinished(() => restarted.close());
    const peer = await owner(restarted.port);
    await command(peer, "message.send", { taskId, text: "Send a new message" });
    const shown = await snapshotWhen(peer, taskId, (s) => asking(s) || turnsEnded(1)(s));
    expect(shown.requests).toMatchObject([{ id: "send", status: "open" }]);
    expect(await answerOpen(peer, taskId, { optionId: "decline" })).toMatchObject({ ok: true });
  });

  it("#3705: a rule still wins over an allowed action, and the list is never added to by bot.update", async () => {
    const { peer, botId, taskId, send, bot } = await engineWith([
      [ask("first", GIT_STATUS), { type: "say", pieces: ["Done."] }],
    ]);
    await send("Check the repo");
    await answerOpen(peer, taskId, { optionId: "allow_once", always: true });
    await snapshotWhen(peer, taskId, turnsEnded(1));

    // The bot.update list only takes what is on it already.
    const wider = [{ kind: "command", command: "rm -rf /" }];
    expect(await command(peer, "bot.update", { botId, allowed: wider })).toMatchObject({
      ok: false,
    });
    expect((await bot()).allowed).toEqual([{ kind: "command", command: "git status" }]);

    // With the shell denied, the allowed command is not answered by the engine. New rules open a
    // new session, whose script starts again from its first ask.
    expect(await command(peer, "bot.update", { botId, rules: { deny: ["shell"] } })).toMatchObject({
      ok: true,
    });
    await send("Check it again");
    const shown = await snapshotWhen(peer, taskId, asking);
    expect((shown.requests as Frame[]).find((request) => request.status === "open")).toMatchObject({
      action: GIT_STATUS,
    });
  });

  it("#3705: a list as long as an app keeps refuses one more Always allow until a person removes one", async () => {
    const long = (n: number): RequestAction => ({
      kind: "command",
      command: `echo ${String(n).repeat(4_085)}`,
      exact: true,
    });
    const { peer, botId, taskId, send, bot } = await engineWith(
      [1, 2, 3, 4].map((n) => [ask(`long-${n}`, long(n)), { type: "say", pieces: ["Ok."] }]),
    );
    for (const n of [1, 2, 3]) {
      await send(`Run ${n}`);
      expect(
        await answerOpen(peer, taskId, { optionId: "allow_once", always: true }),
      ).toMatchObject({ ok: true });
      await snapshotWhen(peer, taskId, turnsEnded(n));
    }
    await send("Run 4");
    expect(await answerOpen(peer, taskId, { optionId: "allow_once", always: true })).toMatchObject({
      ok: false,
      reason: "Ada's list of what it does without asking is full. Remove one in Rules first.",
    });
    const kept = (await bot()).allowed as Frame[];
    expect(kept).toHaveLength(3);
    expect(JSON.stringify(kept).length).toBeLessThanOrEqual(ALLOWED_LIST_CHARS);
    expect(await command(peer, "bot.update", { botId, allowed: kept.slice(1) })).toMatchObject({
      ok: true,
    });
    expect(await answerOpen(peer, taskId, { optionId: "allow_once", always: true })).toMatchObject({
      ok: true,
    });
  });

  it("#3705: Always allow is refused for an action that isn't exact, an answer that declines, and a caller without manage", async () => {
    const { engine, peer, taskId, send, bot } = await engineWith([
      [ask("loose", { kind: "command", command: "ls -la" }), { type: "say", pieces: ["Ok."] }],
      [ask("exact", GIT_STATUS), { type: "say", pieces: ["Ok."] }],
    ]);
    await send("List it");
    expect(await answerOpen(peer, taskId, { optionId: "allow_once", always: true })).toMatchObject({
      ok: false,
      reason: "That approval can't be allowed for good.",
    });
    await answerOpen(peer, taskId, { optionId: "allow_once" });
    await snapshotWhen(peer, taskId, turnsEnded(1));

    await send("Check the repo");
    expect(await answerOpen(peer, taskId, { optionId: "decline", always: true })).toMatchObject({
      ok: false,
    });
    const operator = await connect(engine.port);
    operator.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: OPERATOR });
    expect(await operator.next()).toMatchObject({ t: "welcome", scopes: ["read", "operate"] });
    const shown = await snapshotWhen(peer, taskId, asking);
    const open = (shown.requests as Frame[]).find((request) => request.status === "open")!;
    expect(
      await command(operator, "request.answer", {
        turnId: open.turnId,
        requestId: open.id,
        answer: { optionId: "allow_once", always: true },
      }),
    ).toMatchObject({ ok: false, reason: "not allowed" });
    expect((await bot()).allowed).toBeUndefined();
  });
});
