// What a bot may do on the Mac its engine runs on (#4657): View and control, or View only. A whole
// engine, its socket and its tools; the agent program and the Mac are stand-ins.
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { ScriptedAgent, type AgentAdapter, type OpenSessionInput } from "@clawtrate/agents";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { MAC_LEVEL_WORDS as W } from "../src/bots/mac-level.ts";
import type { ComputerHost, ComputerResult } from "../src/computer.ts";
import { ENGINE_PROTOCOL, startEngine } from "../src/index.ts";
import { settingNotTheOwner } from "../src/setting-changes.ts";
import { CHANGED } from "../src/tools/asking.ts";
import { input, VIEW_ONLY_ACTIONS } from "../src/tools/computer-actions.ts";
import { computerWords } from "../src/tools/computer-words.ts";
import type * as Scopes from "../src/wire/scopes.ts";
import { addDevice, addPerson, taskIdOf, testRecord } from "./helpers.ts";
import { connect, owner, SECRET, type Frame, type Peer } from "./socket.ts";
import { heldBackMac } from "./held-back-mac.ts";
import { standInMac } from "./stand-in-mac.ts";

// A second credential that may read and operate but not manage.
const OPERATOR = "operator-secret-4657-7b2e-4a19-c6d0";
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

const NAME = "studio";
const COMPUTER = { host: NAME, os: "macOS 15.6", arch: "arm64" };
const { viewOnly } = computerWords(NAME);
const STOPPED = "Computer use stopped.";
const PICTURE: ComputerResult = { status: "picture", width: 160, height: 90, png: "iVBORw0KGgoB" };
const LONG = "The garden opens at nine, and the gate stays open until six. ".repeat(4);
const LOOK = { action: "screenshot" };
const CLICK = { action: "click", x: 120, y: 40 };
/** Room for the engine to ask the Mac again, which it does about once a second, on any machine. */
const MAC_ASKED_AGAIN = 20_000;
/** Room for what comes at once too, as a busy machine can stop for a second: a wait ends with it. */
const waitFor = <T>(there: () => T | Promise<T>) => vi.waitFor(there, 10_000);
/** One call of every action the tool takes. An action added later fails to compile here. */
const CALLS: Record<(typeof input.action.options)[number], Frame> = {
  screenshot: {},
  click: { x: 120, y: 40 },
  double_click: { x: 120, y: 40 },
  right_click: { x: 120, y: 40 },
  move: { x: 120, y: 40 },
  drag: { x: 120, y: 40, to_x: 130, to_y: 50 },
  scroll: { x: 120, y: 40, direction: "down", amount: 3 },
  key: { keys: "enter" },
  type: { text: "Hello" },
};

async function until(peer: Peer, match: (frame: Frame) => boolean): Promise<Frame> {
  for (;;) {
    const frame = await peer.next();
    if (match(frame)) return frame;
  }
}

let ids = 0;
async function send(peer: Peer, t: "command" | "call", kind: string, payload: Frame = {}) {
  const id = `s-${++ids}`;
  peer.send({ t, id, kind, payload });
  return until(peer, (frame) => frame.id === id && (frame.t === "result" || frame.t === "answer"));
}

/** A stand-in for the Mac that answers at once: a picture, or that the input went in. */
function mac<More extends Omit<Partial<ComputerHost>, "perform" | "close">>(more?: More) {
  const perform = vi.fn<ComputerHost["perform"]>(async ({ action }) =>
    action === "screenshot" ? PICTURE : { status: action === "check" ? "ready" : "sent" },
  );
  return { ...(more as More), perform, close: vi.fn() } satisfies ComputerHost;
}

/** The app is on the Mac, so the card settles with `computer.confirm`. */
const installed = (inspect = async () => "ready" as const) => ({
  installation: { inspect, install: vi.fn(async () => {}) },
});

/** An engine on that Mac, with the bots Ada and Bo, whose turns run until they are stopped. */
async function engineOn(host: ComputerHost | null, home = tempDir("ml-")) {
  const opened: OpenSessionInput[] = [];
  const agent = new ScriptedAgent({
    turns: Array.from({ length: 20 }, () => [{ type: "pause", ms: 1 }] as const),
    clock: { sleep: () => new Promise(() => {}) },
  });
  const adapter: AgentAdapter = {
    kind: agent.kind,
    capabilities: () => agent.capabilities(),
    openSession: (given) => (opened.push(given), agent.openSession(given)),
  };
  const engine = await startEngine({
    home,
    ownerSecret: SECRET,
    agents: new Map([["codex", adapter]]),
    env: {},
    ...(host && { computerHost: host }),
    control: { platform: "darwin" },
    computer: COMPUTER,
  });
  let closed: Promise<void> | undefined;
  const close = () => (closed ??= engine.close());
  onTestFinished(close);
  const me = await owner(engine.port);
  const shell = async (peer = me) => {
    peer.send({ t: "follow", stream: "shell" });
    const frame = await until(peer, (each) => each.t === "shell");
    peer.send({ t: "unfollow", stream: "shell" });
    return frame;
  };
  const bot = async (name = "Ada", peer = me) =>
    ((await shell(peer)).bots as Frame[]).find((each) => each.name === name)!;
  // A record opened again has them.
  if ((await bot()) === undefined)
    for (const name of ["Ada", "Bo"])
      await send(me, "command", "bot.create", {
        name,
        job: "",
        agent: "codex",
        permissions: "full",
      });
  for (const name of ["Ada", "Bo"])
    await vi.waitFor(async () => expect((await bot(name))?.status).toBe("ready"));
  const botId = String((await bot()).id);

  const shown = async (taskId: string, peer = me) => {
    peer.send({ t: "follow", stream: "task", taskId });
    const frame = await until(peer, (each) => each.t === "task.snapshot" && each.taskId === taskId);
    peer.send({ t: "unfollow", stream: "task", taskId });
    return frame;
  };
  const cards = async (taskId: string) => (await shown(taskId)).requests as Frame[];
  /** The task's open card, once there is one that isn't `last`. */
  const card = (taskId: string, last?: Frame) =>
    waitFor(async () => {
      const open = (await cards(taskId)).find((each) => each.status === "open");
      expect(open).toBeDefined();
      expect(open!.id).not.toBe(last?.id);
      return open!;
    });
  const status = async (taskId: string, request: Frame) =>
    (await cards(taskId)).find((each) => each.id === request.id)?.status;
  const answer = (request: Frame, optionId: string, from = me) =>
    send(from, "command", "request.answer", {
      turnId: request.turnId,
      requestId: request.id,
      answer: { optionId },
    });

  /** The Mac's card has no button for no: the person skips it. */
  const skip = (request: Frame) =>
    send(me, "command", "request.skip", { turnId: request.turnId, requestId: request.id });

  /** The next session's tools, once its turn runs. */
  const session = async (index: number) => {
    await waitFor(() => expect(opened.length).toBeGreaterThan(index));
    const { url, bearerToken } = opened[index]!.toolServer!;
    const mcp = new Client({ name: "test", version: "1" });
    const headers = { Authorization: `Bearer ${bearerToken}` };
    await mcp.connect(
      new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } }),
    );
    onTestFinished(() => mcp.close());
    const call = async (name: string, args: Frame) => {
      const result = await mcp.callTool({ name, arguments: args });
      const [first] = result.content as { type: string; text?: string }[];
      return { said: first?.text ?? first?.type, error: result.isError === true };
    };
    return { call, use: (args: Frame) => call("computer", args), mcp };
  };
  /** A task of the person's with the bot, with a turn running on what they wrote. */
  const working = async (of = botId, by = me) => {
    const index = opened.length;
    const made = await send(by, "command", "task.create", { botId: of, title: "Plan" });
    const taskId = String((made.made as string[])[0]);
    await send(by, "command", "message.send", { taskId, text: "Hello" });
    const tools = await session(index);
    await waitFor(async () =>
      expect((await shown(taskId)).turns).toMatchObject([{ status: "running" }]),
    );
    return { taskId, ...tools };
  };
  /** A run of a routine of the owner's, in the task it has for itself. */
  const routine = async () => {
    const index = opened.length;
    const tasks = async () => ((await shell()).tasks as Frame[]).map(({ id }) => String(id));
    const before = await tasks();
    const made = await send(me, "command", "checkin.create", {
      botId,
      name: "Morning",
      text: "Look at the Mac.",
      schedule: { kind: "once", at: Date.now() + 86_400_000 },
    });
    expect(made).toMatchObject({ ok: true });
    const checkInId = String((made.made as string[])[0]);
    expect(await send(me, "command", "checkin.run", { checkInId })).toMatchObject({ ok: true });
    const tools = await session(index);
    const taskId = (await tasks()).find((each) => !before.includes(each))!;
    return { taskId, ...tools };
  };
  /** Stops the task's run, and waits until it ended. */
  const stop = async (taskId: string) => {
    const turn = ((await shown(taskId)).turns as Frame[]).find((each) => each.status === "running");
    await send(me, "command", "turn.stop", { turnId: turn!.id });
    await waitFor(async () =>
      expect(((await shown(taskId)).turns as Frame[]).map((each) => each.status)).not.toContain(
        "running",
      ),
    );
  };
  const level = async (to: string, peer = me, of = botId) =>
    send(peer, "call", "computer.level", { botId: of, level: to });
  const set = (on: boolean) => send(me, "call", "computer.set", { botId, on });
  /** The bot's two settings for this Mac: its standing yes, and its level. */
  const now = async () => {
    const { canUseMac, macLevel } = await bot();
    return [canUseMac, macLevel];
  };
  /** The person's part: the bot's call waits on a card, which gets `optionId`. */
  const allowed = async (
    work: Awaited<ReturnType<typeof working>>,
    args: Frame,
    option: string,
  ) => {
    const calling = work.use(args);
    await answer(await card(work.taskId), option);
    return calling;
  };
  const phone = async () => {
    const made = await send(me, "call", "device.code.create");
    const peer = await connect(engine.port);
    const { code } = made.value as { code: string };
    peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, pair: { code, name: "Desk" } });
    expect(await peer.next()).toMatchObject({ t: "welcome" });
    return peer;
  };
  const operator = async () => {
    const peer = await connect(engine.port);
    peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: OPERATOR });
    expect(await peer.next()).toMatchObject({ t: "welcome", scopes: ["read", "operate"] });
    return peer;
  };
  return {
    engine,
    routine,
    stop,
    home,
    close,
    me,
    botId,
    bot,
    shell,
    shown,
    cards,
    card,
    status,
    answer,
    skip,
    working,
    session,
    opened,
    level,
    set,
    now,
    allowed,
    phone,
    operator,
  };
}

/** `engineOn` with a team, and a device of Kit's, a Manager, and of Noor's, a second Owner. */
async function teamOn(host: ComputerHost) {
  const home = tempDir("ml-");
  const path = join(home, "record.sqlite");
  const record = testRecord(path);
  const db = new DatabaseSync(path);
  const scopes = ["read", "operate", "manage"] as const;
  const [kit, noor] = [
    addDevice(record, db, "kit", [...scopes]),
    addDevice(record, db, "noor", [...scopes]),
  ];
  addPerson(db, "kit", "manager");
  addPerson(db, "noor", "owner");
  db.close();
  record.close();
  const e = await engineOn(host, home);
  const device = async (credential: string) => {
    const peer = await connect(e.engine.port);
    peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential });
    expect(await peer.next()).toMatchObject({ t: "welcome" });
    return peer;
  };
  return { e, kit: await device(kit), noor: await device(noor) };
}

const OK = { ok: true, value: null };
const performed = (host: Pick<ReturnType<typeof mac>, "perform">) =>
  host.perform.mock.calls.map(([{ action }]) => action).filter((action) => action !== "check");

describe("#4657: every action of the tool at both levels", () => {
  it("#4657: each action is one a View only bot may do or one it may not, and a new one is refused until it is put on the list", () => {
    const control = [
      "click",
      "double_click",
      "right_click",
      "move",
      "drag",
      "scroll",
      "key",
      "type",
    ];
    expect([...VIEW_ONLY_ACTIONS]).toEqual(["screenshot"]);
    expect([...input.action.options].sort()).toEqual([...VIEW_ONLY_ACTIONS, ...control].sort());
  });

  it("#4657: a bot on View and control does every action, and one on View only takes screenshots alone", async () => {
    const host = mac();
    const e = await engineOn(host);
    await e.set(true);
    const { use } = await e.working();
    await use(LOOK);
    for (const [action, args] of Object.entries(CALLS)) {
      host.perform.mockClear();
      expect(await use({ action, ...args }), action).toMatchObject({ error: false });
      expect(performed(host)).toEqual([action]);
    }
    expect(await e.level("view")).toMatchObject(OK);
    for (const [action, args] of Object.entries(CALLS)) {
      host.perform.mockClear();
      const looks = VIEW_ONLY_ACTIONS.has(action);
      const result = await use({ action, ...args });
      if (looks) expect(result).toMatchObject({ error: false });
      else expect(result, action).toEqual({ said: viewOnly, error: true });
      expect(performed(host)).toEqual(looks ? [action] : []);
    }
  });
});

describe("#4657: the engine's rules for View only", () => {
  it("#4657: what a View only bot may not do is refused before anything happens: no card, no look for the app, nothing on the Mac", async () => {
    const inspect = vi.fn(async () => "ready" as const);
    const host = mac({ ...installed(inspect), activity: vi.fn(), prepareCapture: vi.fn() });
    const e = await engineOn(host);
    await e.level("view");
    const { use, taskId } = await e.working();
    host.close.mockClear();
    expect(await use(CLICK)).toEqual({ said: viewOnly, error: true });
    expect(viewOnly).toBe(
      "You can only look at studio. To click or type, ask the person to choose View and control " +
        "for you in Settings, under Computer use. Don't try another way.",
    );
    expect(await e.cards(taskId)).toEqual([]);
    for (const touched of [inspect, host.perform, host.activity, host.prepareCapture, host.close])
      expect(touched).not.toHaveBeenCalled();
  });

  it("#4657: to View only in the middle of a long text, the rest is never typed, and the bot may still look without a card", async () => {
    const stand = standInMac("iVBORw0KGgoB");
    stand.mac.focus = "TextEdit";
    const e = await engineOn(stand.host);
    await e.set(true);
    const { use, taskId } = await e.working();
    expect(await use(LOOK)).toMatchObject({ error: false });
    let changed: Promise<Frame> | undefined;
    stand.mac.typing = (count) => {
      if (count !== 2) return;
      changed = e.level("view");
      // The check before the third piece takes until the press has reached the engine.
      Object.assign(stand.mac, { check: changed.then(() => "ready") });
    };
    const typing = await use({ action: "type", text: LONG });
    expect(await changed).toMatchObject(OK);
    expect(typing.error).toBe(true);
    expect(typing.said).toContain(viewOnly);
    const typed = stand.landed.length;
    expect(typed).toBeLessThan(LONG.length / 32);
    expect(await use(LOOK)).toMatchObject({ error: false });
    expect(await use(CLICK)).toEqual({ said: viewOnly, error: true });
    expect(stand.landed).toHaveLength(typed);
    expect(await e.cards(taskId)).toEqual([]);
  });

  it("#7296: the bot is told in plain words that an app isn't in front, and that nobody can say where a press went", async () => {
    const stand = standInMac("iVBORw0KGgoB");
    stand.mac.focus = "TextEdit";
    const e = await engineOn(stand.host);
    await e.set(true);
    const { use } = await e.working();
    expect(await use(LOOK)).toMatchObject({ error: false });
    // Clawtrate's own window, where the pointer only moves to.
    expect(await use({ action: "move", x: 40, y: 40 })).toEqual({
      said:
        "The app there isn't the one in front on studio, so this wasn't sent. Bring it to the " +
        "front with cmd+tab or cmd+space, then take a fresh screenshot.",
      error: true,
    });
    expect(stand.landed).toEqual([]);
    stand.mac.over = { id: 9, x: 100 };
    expect(await use(LOOK)).toMatchObject({ error: false });
    stand.mac.pressing = () => delete stand.mac.over;
    expect(await use(CLICK)).toEqual({
      said:
        "This was sent, but Clawtrate couldn't tell where it landed on studio. The window may have " +
        "moved, closed or been covered. Take a fresh screenshot, and don't repeat the action " +
        "before you have looked.",
      error: true,
    });
    const typing = await use({ action: "type", text: "hello" });
    expect(typing.said).toContain("so this wasn't sent");
    expect(stand.landed).toHaveLength(1);
  });

  it("#3348: the bot hears that System Settings was slow, not that access is missing, and goes on", async () => {
    const stand = standInMac("iVBORw0KGgoB");
    stand.mac.focus = "TextEdit";
    const e = await engineOn(stand.host);
    await e.set(true);
    const { use } = await e.working();
    expect(await use(LOOK)).toMatchObject({ error: false });
    const perform = vi.spyOn(stand.host, "perform");
    const again = "Wait a moment, take a fresh screenshot and try again.";
    perform.mockResolvedValueOnce({ status: "slow" });
    expect(await use(CLICK)).toEqual({
      said: `System Settings didn't answer in time, so nothing was sent. ${again}`,
      error: true,
    });
    perform.mockResolvedValueOnce({ status: "slow", typed: { count: 16 } });
    const typing = await use({ action: "type", text: LONG });
    expect(typing.error).toBe(true);
    expect(typing.said).toMatch(/^Typed the first 16 of /);
    expect(typing.said).toContain(
      `System Settings didn't answer in time, so the rest wasn't sent. ${again}`,
    );
    expect(typing.said).not.toMatch(/nothing was sent|Accessibility/);
    // The turn keeps the Mac.
    expect(await use(LOOK)).toMatchObject({ error: false });
    expect(await use(CLICK)).toMatchObject({ error: false });
  });

  it("#4657: to View and control clears the standing yes and every Allow for this task, so the next use asks once", async () => {
    const e = await engineOn(mac());
    const one = await e.working();
    const two = await e.working();
    // One task has its own yes, and then the bot gets one for all of them.
    expect(await e.allowed(one, LOOK, "allow_once")).toMatchObject({ error: false });
    await e.level("view");
    expect(await one.use(LOOK)).toMatchObject({ error: false });
    await e.level("control");
    expect(await e.allowed(one, LOOK, "always_allow")).toMatchObject({ error: false });
    expect(await e.now()).toEqual([true, "control"]);
    await e.level("view");
    expect(await e.now()).toEqual([true, "view"]);
    await e.level("control");
    expect(await e.now()).toEqual([false, "control"]);
    expect(await e.allowed(one, LOOK, "allow_once")).toMatchObject({ error: false });
    expect(await one.use(CLICK)).toMatchObject({ error: false });
    // One bot's run has the Mac at a time, so the other task's comes once this one's ends.
    await send(e.me, "command", "task.archive", { taskId: one.taskId, stop: true });
    await vi.waitFor(async () =>
      expect((await e.shown(one.taskId)).turns).toMatchObject([{ status: "stopped" }]),
    );
    expect(await e.allowed(two, LOOK, "allow_once")).toMatchObject({ error: false });
  });

  it("#4657: the level a bot has already is no change: its yes stays", async () => {
    const e = await engineOn(mac());
    await e.set(true);
    expect(await e.level("control")).toMatchObject(OK);
    expect(await e.now()).toEqual([true, "control"]);
    expect(await e.level("look")).toMatchObject({ ok: false });
    expect(await e.now()).toEqual([true, "control"]);
  });

  it.each(["allow_once", "always_allow"])(
    "#4657: a View only bot's card asks to see, and its yes (%s) lets it look and nothing else",
    async (option) => {
      const host = mac();
      const e = await engineOn(host);
      await e.level("view");
      const work = await e.working();
      const calling = work.use(LOOK);
      const card = await e.card(work.taskId);
      expect(card).toMatchObject({
        prompt: "Ada wants to see this Mac",
        action: { computer: "consent", macLevel: "view" },
        options: [{ id: "allow_run" }, { id: "allow_once" }, { id: "always_allow" }],
      });
      await e.answer(card, option);
      expect(await calling).toMatchObject({ error: false });
      expect(await work.use(CLICK)).toEqual({ said: viewOnly, error: true });
      expect(performed(host)).toEqual(["screenshot"]);
      // The yes was for looking, so control asks for its own.
      await e.level("control");
      expect(await e.now()).toEqual([false, "control"]);
      expect(await e.allowed(work, CLICK, "allow_once")).toMatchObject({ error: false });
    },
  );

  // The two ways a yes is written: once the app is confirmed, and at once where there is none.
  describe.each([
    ["with the app to confirm", true],
    ["with no app to confirm", false],
  ] as const)("#4657: a card is open, %s", (_, app) => {
    const start = async (inspect?: () => Promise<"ready">) => {
      const host = mac(app ? installed(inspect) : {});
      const e = await engineOn(host);
      return { host, e };
    };

    it("#4657: the level goes up: the card closes, a late yes to it gives nothing, and a new one asks to use the Mac", async () => {
      const { host, e } = await start();
      await e.level("view");
      const work = await e.working();
      const calling = work.use(LOOK);
      const first = await e.card(work.taskId);
      expect(first.prompt).toBe("Ada wants to see this Mac");
      expect(await e.level("control")).toMatchObject(OK);
      const second = await e.card(work.taskId, first);
      expect(second.prompt).toBe("Ada wants to use this Mac");
      expect((second.action as Frame).macLevel).toBeUndefined();
      expect(await e.answer(first, "always_allow")).toMatchObject({ ok: false });
      expect(await e.status(work.taskId, first)).not.toBe("open");
      expect(await e.now()).toEqual([false, "control"]);
      expect(performed(host)).toEqual([]);
      await e.answer(second, "always_allow");
      expect(await calling).toMatchObject({ error: false });
      expect(await e.now()).toEqual([true, "control"]);
      expect(await work.use(CLICK)).toMatchObject({ error: false });
    });

    it("#4657: the level goes down while a picture is asked for: a new card asks to see the Mac", async () => {
      const { e } = await start();
      const work = await e.working();
      const calling = work.use(LOOK);
      const first = await e.card(work.taskId);
      await e.level("view");
      const second = await e.card(work.taskId, first);
      expect(second.prompt).toBe("Ada wants to see this Mac");
      await e.answer(second, "allow_once");
      expect(await calling).toMatchObject({ error: false });
      expect(await work.use(CLICK)).toEqual({ said: viewOnly, error: true });
    });

    it("#4657: the level goes down while a click is asked for: the card closes and the click is refused", async () => {
      const { host, e } = await start();
      const work = await e.working();
      const calling = work.use(CLICK);
      const card = await e.card(work.taskId);
      await e.level("view");
      expect(await calling).toEqual({ said: viewOnly, error: true });
      expect(await e.status(work.taskId, card)).not.toBe("open");
      expect(await e.now()).toEqual([false, "view"]);
      expect(performed(host)).toEqual([]);
    });

    it("#4657: down and up again behind an open card, the old card is closed and a new one asks", async () => {
      const { e } = await start();
      const work = await e.working();
      const calling = work.use(LOOK);
      const first = await e.card(work.taskId);
      await e.level("view");
      await e.level("control");
      const last = await vi.waitFor(async () => {
        const open = await e.card(work.taskId, first);
        expect(open.prompt).toBe("Ada wants to use this Mac");
        return open;
      });
      await e.answer(last, "allow_once");
      expect(await calling).toMatchObject({ error: false });
    });
  });

  it("#4657: a yes to look that is still being confirmed as the level goes up gives nothing: the bot asks again", async () => {
    const held = Promise.withResolvers<void>();
    const confirming = Promise.withResolvers<void>();
    let answered = false;
    const inspect = async () => {
      if (answered) {
        confirming.resolve();
        await held.promise;
      }
      return "ready" as const;
    };
    const host = mac(installed(inspect));
    const e = await engineOn(host);
    await e.level("view");
    const work = await e.working();
    const calling = work.use(LOOK);
    const first = await e.card(work.taskId);
    answered = true;
    await e.answer(first, "always_allow");
    await confirming.promise;
    await e.level("control");
    held.resolve();
    const second = await e.card(work.taskId, first);
    expect(second.prompt).toBe("Ada wants to use this Mac");
    expect(await e.status(work.taskId, first)).toBe("closed");
    expect(await e.now()).toEqual([false, "control"]);
    expect(performed(host)).toEqual([]);
    await e.skip(second);
    expect(await calling).toMatchObject({ error: true });
    expect(await e.now()).toEqual([false, "control"]);
  });

  it("#4657: a View only bot still needs both of the Mac's permissions", async () => {
    let state: "accessibility" | "recording" | "ready" = "accessibility";
    const host = mac();
    host.perform.mockImplementation(async ({ action }) =>
      state === "ready" && action === "screenshot" ? PICTURE : { status: state },
    );
    const e = await engineOn(host);
    await e.set(true);
    await e.level("view");
    const { use, taskId } = await e.working();
    const calling = use(LOOK);
    const first = await e.card(taskId);
    expect(first).toMatchObject({ action: { computer: "accessibility" } });
    state = "recording";
    const second = await vi.waitFor(() => e.card(taskId, first), MAC_ASKED_AGAIN);
    expect(second).toMatchObject({ action: { computer: "recording" } });
    // The level goes up as the bot waits: once the Mac is ready, its yes for looking isn't enough.
    await e.level("control");
    state = "ready";
    const third = await vi.waitFor(() => e.card(taskId, second), MAC_ASKED_AGAIN);
    expect(third.prompt).toBe("Ada wants to use this Mac");
    await e.answer(third, "allow_once");
    expect(await calling).toMatchObject({ error: false });
  }, 60_000);

  it("#6668: a View only bot gets its picture only once Accessibility is on, and typing is refused before and after", async () => {
    let on = false;
    const host = mac();
    host.perform.mockImplementation(async ({ action }) => {
      if (!on) return { status: "accessibility" };
      return action === "screenshot" ? PICTURE : { status: action === "check" ? "ready" : "sent" };
    });
    const e = await engineOn(host);
    await e.level("view");
    await e.set(true);
    const { use, taskId } = await e.working();
    const TYPE = { action: "type", text: "Hello" };
    const refused = await use(TYPE);
    expect(refused).toMatchObject({ error: true });
    expect(refused.said).toContain("You can only look at studio.");
    let pictures = 0;
    const calling = use(LOOK).finally(() => (pictures += 1));
    const card = await e.card(taskId);
    expect(card).toMatchObject({ action: { kind: "access", computer: "accessibility" } });
    // Back from System Settings with it still off: the same card waits, and there is no picture.
    await e.answer(card, "allow_once");
    await waitFor(() =>
      expect(
        host.perform.mock.calls.filter(([{ action }]) => action === "check").length,
      ).toBeGreaterThan(1),
    );
    expect(pictures).toBe(0);
    expect(await e.status(taskId, card)).toBe("open");
    on = true;
    expect(await calling).toMatchObject({ error: false });
    expect(await use(TYPE)).toEqual(refused);
    expect(host.perform.mock.calls.some(([{ action }]) => action === "type")).toBe(false);
    expect(await e.now()).toEqual([true, "view"]);
  }, 60_000);

  it("#4657: the person's own hands stay on the Mac through both changes, and the bot's waiting click is not sent", async () => {
    const mine = vi.fn<ComputerHost["perform"]>(async ({ action }) =>
      action === "screenshot" ? PICTURE : { status: "sent" },
    );
    const session = { perform: mine, close: vi.fn() };
    const host = mac({
      controller: () => session,
      preview: async () => ({ status: "frame", jpeg: "screen" }),
    });
    const e = await engineOn(host);
    await e.set(true);
    const { use, taskId } = await e.working();
    await use(LOOK);
    const desk = await e.phone();
    const place = { taskId, view: "desk" };
    const see = async () =>
      (await send(desk, "call", "computer.view", { ...place, full: true })).value as Frame;
    await see();
    expect(await send(desk, "call", "computer.control", { ...place, take: true })).toMatchObject({
      ok: true,
      value: true,
    });
    const waiting = use(CLICK);
    await vi.waitFor(async () => expect(await see()).toMatchObject({ control: true }));
    for (const to of ["view", "control"]) {
      expect(await e.level(to)).toMatchObject(OK);
      const seen = await see();
      expect(seen).toMatchObject({ control: true });
      mine.mockClear();
      const press = { ...place, frameId: seen.frameId, input: { action: "click", x: 0.3, y: 0.9 } };
      expect(await send(desk, "call", "computer.input", press)).toMatchObject({ value: true });
      expect(mine).toHaveBeenCalledOnce();
      expect(session.close).not.toHaveBeenCalled();
    }
    expect(await waiting).toMatchObject({ error: true });
    expect(performed(host)).toEqual(["screenshot"]);
  });

  it("#4657: to View only while the bot waits for the person at the Mac, its click never goes in", async () => {
    const host = mac();
    host.perform.mockImplementation(async ({ action }) =>
      action === "screenshot" ? PICTURE : { status: action === "check" ? "ready" : "person" },
    );
    const e = await engineOn(host);
    await e.set(true);
    const { use } = await e.working();
    await use(LOOK);
    const waiting = use(CLICK);
    await vi.waitFor(() => expect(performed(host)).toContain("quiet"), MAC_ASKED_AGAIN);
    await e.level("view");
    expect(await waiting).toEqual({ said: viewOnly, error: true });
    const before = performed(host).length;
    expect(await use(LOOK)).toMatchObject({ error: false });
    expect(performed(host).slice(before)).toEqual(["screenshot"]);
  }, 60_000);

  it("#4657: a run the person stopped stays stopped when the level changes", async () => {
    const activity = vi.fn<NonNullable<ComputerHost["activity"]>>();
    const e = await engineOn(mac({ activity }));
    await e.set(true);
    const { use } = await e.working();
    await use(LOOK);
    activity.mock.calls.findLast(([current]) => current !== null)![0]!.stop();
    await e.level("view");
    expect(await use(LOOK)).toEqual({ said: STOPPED, error: true });
    await e.level("control");
    expect(await use(LOOK)).toEqual({ said: STOPPED, error: true });
  });

  it("#4657: the level outlives the engine, and each bot has its own", async () => {
    const first = await engineOn(mac());
    await first.set(true);
    await first.level("view");
    await first.close();
    const host = mac();
    const e = await engineOn(host, first.home);
    expect(await e.now()).toEqual([true, "view"]);
    expect((await e.bot("Bo")).macLevel).toBe("control");
    const { use } = await e.working();
    expect(await use(LOOK)).toMatchObject({ error: false });
    expect(await use(CLICK)).toEqual({ said: viewOnly, error: true });
    expect(performed(host)).toEqual(["screenshot"]);
  });

  it("#4657: only a device that may change a bot's Mac access may change its level, and no app writes it itself", async () => {
    const e = await engineOn(mac());
    const other = await e.operator();
    for (const [kind, more] of [
      ["computer.level", { level: "view" }],
      ["computer.level.undo", { changeId: "x" }],
      ["computer.set", { on: true }],
      ["computer.task.end", { taskId: "x" }],
    ] as const)
      expect(await send(other, "call", kind, { botId: e.botId, ...more })).toMatchObject({
        ok: false,
        reason: "not allowed",
      });
    // No app commits the engine's own writes.
    for (const kind of ["computer.level", "computer.level.own", "computer.level.given"])
      expect(await send(e.me, "command", kind, { botId: e.botId, level: "view" })).toMatchObject({
        ok: false,
      });
    expect(await e.now()).toEqual([false, "control"]);
  });
});

describe("#6665: View only, chosen while the bot's card for control is open", () => {
  /** A picture asked for, its card for control, and the one that takes its place on View only. */
  const narrowed = async () => {
    const host = mac();
    const e = await engineOn(host);
    const work = await e.working();
    const calling = work.use(LOOK);
    const first = await e.card(work.taskId);
    expect(first.prompt).toBe("Ada wants to use this Mac");
    expect(await e.level("view")).toMatchObject(OK);
    const second = await e.card(work.taskId, first);
    expect(second).toMatchObject({
      turnId: first.turnId,
      prompt: "Ada wants to see this Mac",
      action: { computer: "consent", macLevel: "view" },
    });
    // Nothing was allowed by choosing it, and nothing was looked at.
    expect(await e.now()).toEqual([false, "view"]);
    expect(performed(host)).toEqual([]);
    return { host, e, work, calling, first, second };
  };

  it.each([
    ["allow_run", false, true],
    ["allow_once", false, false],
    ["always_allow", true, false],
  ] as const)(
    "#6665: the same request goes on, and its yes (%s) lets the bot look for that long and never click or type",
    async (option, always, asksNext) => {
      const { host, e, work, calling, second } = await narrowed();
      await e.answer(second, option);
      expect(await calling).toMatchObject({ error: false });
      for (const act of [CLICK, { action: "type", text: "Hello" }])
        expect(await work.use(act)).toEqual({ said: viewOnly, error: true });
      expect(performed(host)).toEqual(["screenshot"]);
      expect(await e.now()).toEqual([always, "view"]);
      // The task's next run.
      await e.stop(work.taskId);
      const index = e.opened.length;
      await send(e.me, "command", "message.send", { taskId: work.taskId, text: "Again" });
      const next = e.opened.length > index ? await e.session(index) : work;
      await waitFor(async () =>
        expect((await e.shown(work.taskId)).turns).toContainEqual(
          expect.objectContaining({ status: "running" }),
        ),
      );
      const again = next.use(LOOK);
      if (asksNext) {
        const third = await e.card(work.taskId, second);
        expect(third.prompt).toBe("Ada wants to see this Mac");
        await e.skip(third);
        expect(await again).toMatchObject({ error: true });
      } else expect(await again).toMatchObject({ error: false });
      // A yes to look is none to control.
      await e.level("control");
      expect(await e.now()).toEqual([false, "control"]);
    },
  );

  it("#6665: a no to it gives nothing, and the bot stays on View only", async () => {
    const { host, e, work, calling, second } = await narrowed();
    await e.skip(second);
    expect(await calling).toMatchObject({ error: true });
    expect(await work.use(LOOK)).toMatchObject({ error: true });
    expect(performed(host)).toEqual([]);
    expect(await e.now()).toEqual([false, "view"]);
  });

  it.each(["allow_run", "allow_once", "always_allow"])(
    "#6665: a late yes (%s) to the card for control is refused, and the open one still waits",
    async (option) => {
      const { host, e, work, calling, first, second } = await narrowed();
      expect(await e.answer(first, option)).toMatchObject({ ok: false });
      expect(await e.status(work.taskId, second)).toBe("open");
      expect(await e.now()).toEqual([false, "view"]);
      expect(performed(host)).toEqual([]);
      await e.skip(second);
      expect(await calling).toMatchObject({ error: true });
    },
  );

  it("#6665: View only pressed on a card that another device just allowed still takes clicking and typing away", async () => {
    const host = mac();
    const e = await engineOn(host);
    const work = await e.working();
    expect(await e.allowed(work, LOOK, "always_allow")).toMatchObject({ error: false });
    expect(await e.level("view")).toMatchObject(OK);
    expect(await work.use(CLICK)).toEqual({ said: viewOnly, error: true });
    expect(performed(host)).toEqual(["screenshot"]);
  });
});

describe("#4657: a bot changes its own level", () => {
  const down = { level: "view_only" };
  const up = { level: "view_and_control" };
  const lineOf = (shown: Frame) =>
    (shown.messages as Frame[]).findLast(({ line }) => (line as Frame)?.kind === "mac-view-only");
  const undo = (e: Awaited<ReturnType<typeof engineOn>>, changeId: unknown) =>
    send(e.me, "call", "computer.level.undo", { botId: e.botId, changeId });

  it("#4657: to View only holds at once with a line, and Undo puts back exactly what was, the standing yes included", async () => {
    const e = await engineOn(mac());
    await e.set(true);
    const { call, use, taskId } = await e.working();
    await use(LOOK);
    expect(await call("set_mac_level", down)).toMatchObject({ error: false });
    expect(await e.now()).toEqual([true, "view"]);
    expect(await use(CLICK)).toEqual({ said: viewOnly, error: true });
    const said = lineOf(await e.shown(taskId))!;
    expect(said).toMatchObject({
      role: "system",
      text: "Ada changed itself to View only in Computer use.",
      line: { botId: e.botId, undone: false },
    });
    // Asked again it is no second change.
    expect(await call("set_mac_level", down)).toEqual({
      said: "You are already on View only.",
      error: false,
    });
    const { changeId } = said.line as Frame;
    expect(await undo(e, changeId)).toMatchObject(OK);
    expect(await e.now()).toEqual([true, "control"]);
    expect(lineOf(await e.shown(taskId))?.line).toMatchObject({ undone: true });
    expect(await use(LOOK)).toMatchObject({ error: false });
    expect(await use(CLICK)).toMatchObject({ error: false });
    expect(await undo(e, changeId)).toMatchObject({ ok: false });
    expect(await e.now()).toEqual([true, "control"]);
  });

  it("#4657: Undo gives no yes that wasn't there: not one given for looking since, nor one taken back", async () => {
    const e = await engineOn(mac());
    const work = await e.working();
    await work.call("set_mac_level", down);
    expect(await e.allowed(work, LOOK, "always_allow")).toMatchObject({ error: false });
    expect(await e.now()).toEqual([true, "view"]);
    await undo(e, (lineOf(await e.shown(work.taskId))!.line as Frame).changeId);
    expect(await e.now()).toEqual([false, "control"]);
    await e.set(true);
    await work.call("set_mac_level", down);
    await e.set(false);
    await undo(e, (lineOf(await e.shown(work.taskId))!.line as Frame).changeId);
    expect(await e.now()).toEqual([false, "control"]);
  });

  it("#4657: Undo is refused once the person changed the level themself", async () => {
    const e = await engineOn(mac());
    const { call, taskId } = await e.working();
    await call("set_mac_level", down);
    await e.level("control");
    await e.level("view");
    const { changeId } = lineOf(await e.shown(taskId))!.line as Frame;
    expect(await undo(e, changeId)).toMatchObject({ ok: false });
    expect(await e.now()).toEqual([false, "view"]);
    expect(lineOf(await e.shown(taskId))?.line).toMatchObject({ undone: false });
  });

  it("#4657: to View and control asks the person on a card, and after their yes its next use of the Mac asks once", async () => {
    const e = await engineOn(mac());
    await e.set(true);
    await e.level("view");
    const work = await e.working();
    const calling = work.call("set_mac_level", up);
    const card = await e.card(work.taskId);
    expect(card).toMatchObject({
      kind: "approval",
      prompt:
        "Let Ada control this Mac? Ada could click and type on it, not only look. It asks before " +
        "it uses this Mac again.",
      options: [
        { id: "give_control", label: "Allow" },
        { id: "decline", label: "Don't allow" },
      ],
      action: { macControl: "asked" },
    });
    expect(await e.now()).toEqual([true, "view"]);
    await e.answer(card, "give_control");
    expect(await calling).toEqual({ said: W.given, error: false });
    expect(await e.now()).toEqual([false, "control"]);
    expect((await e.cards(work.taskId)).at(-1)?.action).toMatchObject({ macControl: "given" });
    expect(await work.call("set_mac_level", up)).toEqual({
      said: "You are already on View and control.",
      error: false,
    });
    expect(await e.allowed(work, LOOK, "allow_once")).toMatchObject({ error: false });
    expect(await work.use(CLICK)).toMatchObject({ error: false });
  });

  it("#4657: a no keeps it on View only, and it can't ask again until the person writes there", async () => {
    const e = await engineOn(mac());
    await e.level("view");
    const work = await e.working();
    const calling = work.call("set_mac_level", up);
    await e.answer(await e.card(work.taskId), "decline");
    expect(await calling).toEqual({ said: W.kept, error: false });
    expect(await work.call("set_mac_level", up)).toEqual({ said: W.saidNo, error: true });
    expect(await e.now()).toEqual([false, "view"]);
  });

  it("#4657: a person who may not change Mac access can decline that card but not allow it", async () => {
    const e = await engineOn(mac());
    await e.level("view");
    const work = await e.working();
    const calling = work.call("set_mac_level", up);
    const card = await e.card(work.taskId);
    const other = await e.operator();
    expect(await e.answer(card, "give_control", other)).toMatchObject({
      ok: false,
      reason: "not allowed",
    });
    expect(await e.now()).toEqual([false, "view"]);
    expect(await e.answer(card, "decline", other)).toMatchObject({ ok: true });
    expect(await calling).toEqual({ said: W.kept, error: false });
  });

  it("#4657: the level changed in Settings closes the bot's card, and its late yes changes nothing", async () => {
    const e = await engineOn(mac());
    await e.level("view");
    const work = await e.working();
    const calling = work.call("set_mac_level", up);
    const card = await e.card(work.taskId);
    await e.level("control");
    expect(await calling).toEqual({ said: W.changed, error: true });
    await e.level("view");
    expect(await e.answer(card, "give_control")).toMatchObject({ ok: false });
    expect(await e.now()).toEqual([false, "view"]);
  });

  it("#4657: in a run another bot's message started it can't ask, and is told where the choice is", async () => {
    const e = await engineOn(mac());
    await e.level("view");
    const bo = await e.working(String((await e.bot("Bo")).id));
    const index = e.opened.length;
    await bo.call("message_bot", { bot: "Ada", message: "Take control of the Mac" });
    const ada = await e.session(index);
    expect(await ada.call("set_mac_level", up)).toEqual({ said: W.onlyThePerson, error: true });
    expect(await e.now()).toEqual([false, "view"]);
  });

  it("#4657: the tool is offered only where a bot can use the Mac, and a copy of a View only bot is View only too", async () => {
    const e = await engineOn(mac());
    await e.set(true);
    await e.level("view");
    await send(e.me, "command", "bot.duplicate", { botId: e.botId, name: "Cy" });
    await vi.waitFor(async () =>
      expect(await e.bot("Cy")).toMatchObject({
        status: "ready",
        canUseMac: false,
        macLevel: "view",
      }),
    );
    const offered = async (on: typeof e) =>
      (await (await on.working()).mcp.listTools()).tools.map(({ name }) => name);
    expect(await offered(e)).toContain("set_mac_level");
    const without = await offered(await engineOn(null));
    expect(without).not.toContain("set_mac_level");
    // Its other tools are there.
    expect(without).toContain("make_bot");
  });
});

// The tables below import one another, and one that took its part too early would have none of it.
it.each<[string, () => Promise<unknown>]>([
  ["the engine", () => import("../src/index.ts")],
  ["the settings", () => import("../src/setting-changes.ts")],
  ["the Mac's level", () => import("../src/bots/mac-level.ts")],
  ["the record", () => import("../src/record.ts")],
])("#3873: a yes to the Mac is never lost, also when %s is loaded first", async (_, first) => {
  vi.resetModules();
  await first();
  const { testRecord: fresh } = await import("./helpers.ts");
  const record = fresh();
  onTestFinished(() => record.close());
  const ok = (kind: string, payload: Frame) => {
    const { receipt } = record.commit({ id: `order-${++ids}`, kind, payload, at: 1 });
    expect(receipt, kind).toMatchObject({ status: "accepted" });
    return receipt;
  };
  const botId = "bot-1";
  const taskId = String(ok("task.create", { botId, title: "Plan" }).made[0]);
  const yes = () => record.view((state) => state.macYes(botId));
  ok("computer.permission", { botId, taskId, on: true });
  ok("computer.permission", { botId, on: true });
  const both = { bot: 1, chats: { [taskId]: 1 } };
  expect(yes()).toEqual(both);
  // The bot asks again, and Undo gives back every yes.
  ok("message.send", { taskId, text: "Stop using my Mac." });
  const turnId = record.snapshot(taskId).turns.at(-1)!.id;
  ok("turn.begin", { turnId });
  const none = { bot: 0, chats: {} };
  ok("setting.change.bot", { botId, taskId, turnId, setting: "uses-mac", of: botId, to: none });
  expect(yes()).toEqual(none);
  const { change } = record.snapshot(taskId).messages.at(-1)!;
  ok("setting.undo", { changeId: change!.changeId });
  expect(yes()).toEqual(both);
});

describe("#3873: a bot changes whether it uses the Mac without asking", () => {
  const asks = { without_asking: false };
  const free = { without_asking: true };
  const UNDO = "The task shows a line saying so, and the person can undo it.";
  type Engine = Awaited<ReturnType<typeof engineOn>>;
  /** The task's last line of a changed setting, as an app has it. */
  const lineOf = async (e: Engine, taskId: string) => {
    const messages = (await e.shown(taskId)).messages as (Frame & { change?: Frame })[];
    const { text, change } = messages.findLast((each) => each.change !== undefined)!;
    return { text, change: change! };
  };
  const undo = async (e: Engine, taskId: string, from = e.me) =>
    send(from, "command", "setting.undo", { changeId: (await lineOf(e, taskId)).change.changeId });
  /** The chats with a yes of their own, as the owner's app is told. */
  const chats = async (e: Engine) =>
    ((await e.shell()).tasks as Frame[]).filter((task) => task.mayUseMac).map((task) => task.id);

  it("#3873: asking again holds at once and ends its use of the Mac, with a line, and Undo gives the standing yes back", async () => {
    const e = await engineOn(mac());
    await e.set(true);
    const { call, use, taskId } = await e.working();
    expect(await use(LOOK)).toMatchObject({ error: false });
    expect(await call("set_mac_access", asks)).toEqual({
      said:
        `From now on Ada asks before it uses this Mac. ${UNDO} ` +
        "Don't use this Mac, or ask to, until the person writes to you here again.",
      error: false,
    });
    expect(await e.now()).toEqual([false, "control"]);
    expect(await use(LOOK)).toEqual({ said: STOPPED, error: true });
    expect(await e.cards(taskId)).toEqual([]);
    const said = await lineOf(e, taskId);
    expect(said.text).toBe("From now on Ada asks before it uses this Mac.");
    expect(said.change).toMatchObject({ setting: `uses-mac:${e.botId}`, undone: false });
    // Asked again it is no second change.
    expect(await call("set_mac_access", asks)).toMatchObject({
      said: expect.stringContaining("You ask before each use of this Mac already."),
      error: false,
    });
    expect(await undo(e, taskId)).toMatchObject({ ok: true });
    expect(await e.now()).toEqual([true, "control"]);
    expect((await lineOf(e, taskId)).change).toMatchObject({
      undone: true,
      undoneText: "Ada may use this Mac without asking, as before.",
    });
    expect(await undo(e, taskId)).toMatchObject({ ok: false });
  });

  it("#3873: with the switch off it still takes back what single chats were allowed, and Undo gives those back and no more", async () => {
    const e = await engineOn(mac());
    const [first, second, third] = [await e.working(), await e.working(), await e.working()];
    for (const work of [first, second]) {
      expect(await e.allowed(work, LOOK, "allow_once")).toMatchObject({ error: false });
      // One chat at a time has the Mac.
      const [turn] = (await e.shown(work.taskId)).turns as Frame[];
      await send(e.me, "command", "turn.stop", { turnId: turn!.id });
      await vi.waitFor(async () =>
        expect((await e.shown(work.taskId)).turns).not.toMatchObject([{ status: "running" }]),
      );
    }
    expect((await chats(e)).sort()).toEqual([first.taskId, second.taskId].sort());
    expect(await e.now()).toEqual([false, "control"]);
    expect(await third.call("set_mac_access", asks)).toMatchObject({ error: false });
    expect(await chats(e)).toEqual([]);
    expect(await undo(e, third.taskId)).toMatchObject({ ok: true });
    expect((await chats(e)).sort()).toEqual([first.taskId, second.taskId].sort());
    // The switch turned back would have let it in everywhere.
    expect(await e.now()).toEqual([false, "control"]);
    expect((await lineOf(e, third.taskId)).change.undoneText).toBe(
      "Ada may use this Mac in the 2 chats you allowed, as before.",
    );
  });

  it("#3873: not asking is always the person's press on a card, and Undo takes it back and ends its use", async () => {
    const e = await engineOn(mac());
    const work = await e.working();
    const calling = work.call("set_mac_access", free);
    const card = await e.card(work.taskId);
    expect(card).toMatchObject({
      kind: "approval",
      prompt:
        "Let Ada use this Mac without asking?\nIn all its chats and routines, until you turn it off.",
      options: [
        { id: "allow_once", label: "Allow" },
        { id: "decline", label: "Don't allow" },
      ],
    });
    // The list has it in the same two lines, for Needs you.
    const listed = ((await e.shell()).tasks as Frame[]).find(({ id }) => id === work.taskId)!;
    expect((listed.asking as Frame).prompt).toBe(card.prompt);
    expect(await e.now()).toEqual([false, "control"]);
    await e.answer(card, "allow_once");
    expect(await calling).toEqual({
      said: `Ada may use this Mac without asking. ${UNDO}`,
      error: false,
    });
    expect(await e.now()).toEqual([true, "control"]);
    expect(await work.use(LOOK)).toMatchObject({ error: false });
    expect(await work.call("set_mac_access", free)).toEqual({
      said: "You may use this Mac without asking already. Nothing was changed.",
      error: false,
    });
    expect(await undo(e, work.taskId)).toMatchObject({ ok: true });
    expect(await e.now()).toEqual([false, "control"]);
    expect((await lineOf(e, work.taskId)).change.undoneText).toBe(
      "Ada asks before it uses this Mac, as before.",
    );
    expect(await work.use(LOOK)).toEqual({ said: STOPPED, error: true });
  });

  it("#3873: asking again from one chat ends its use of the Mac in another at once, in the middle of a text", async () => {
    const stand = standInMac("iVBORw0KGgoB");
    stand.mac.focus = "TextEdit";
    const e = await engineOn(stand.host);
    await e.set(true);
    const [first, second] = [await e.working(), await e.working()];
    expect(await first.use(LOOK)).toMatchObject({ error: false });
    let told: Promise<{ error: boolean }> | undefined;
    stand.mac.typing = (count) => {
      if (count !== 2) return;
      told = second.call("set_mac_access", asks);
      // The check before the third piece takes until the change has been made.
      Object.assign(stand.mac, { check: told.then(() => "ready") });
    };
    const typing = await first.use({ action: "type", text: LONG });
    expect(await told).toMatchObject({ error: false });
    expect(typing.error).toBe(true);
    expect(typing.said).toContain(STOPPED);
    const typed = stand.landed.length;
    expect(typed).toBeLessThan(LONG.length / 32);
    expect(await first.use(CLICK)).toEqual({ said: STOPPED, error: true });
    expect(stand.landed).toHaveLength(typed);
    // The chat it was asked in has the line, and the other no card.
    expect((await lineOf(e, second.taskId)).text).toBe(
      "From now on Ada asks before it uses this Mac.",
    );
    expect(await e.cards(first.taskId)).toEqual([]);
  });

  it("#3873: a yes to its card holds in its other chats and in a routine's run, as the card says, until the switch is off", async () => {
    const e = await engineOn(mac());
    const work = await e.working();
    const calling = work.call("set_mac_access", free);
    await e.answer(await e.card(work.taskId), "allow_once");
    expect(await calling).toMatchObject({ error: false });
    const routine = await e.routine();
    expect(await routine.use(LOOK)).toMatchObject({ error: false });
    expect(await e.cards(routine.taskId)).toEqual([]);
    await e.stop(routine.taskId);
    const other = await e.working();
    expect(await other.use(LOOK)).toMatchObject({ error: false });
    expect(await e.cards(other.taskId)).toEqual([]);
    await e.set(false);
    expect(await other.use(LOOK)).toEqual({ said: STOPPED, error: true });
  });

  it("#3873: a routine of the owner's puts up the card each way, and nothing changes until they answer", async () => {
    const e = await engineOn(mac());
    const { call, taskId } = await e.routine();
    for (const [args, asked, on] of [
      [free, "Let Ada use this Mac without asking?", true],
      [asks, "Make Ada ask before it uses this Mac?", false],
    ] as const) {
      const calling = call("set_mac_access", args);
      const card = await e.card(taskId);
      expect(String(card.prompt).split("\n")[0]).toBe(asked);
      expect(await e.now()).toEqual([!on, "control"]);
      await e.answer(card, "allow_once");
      expect(await calling).toMatchObject({ error: false });
      expect(await e.now()).toEqual([on, "control"]);
    }
  });

  it("#3873: with a team the card says how far its yes goes there, and only the owner allows it", async () => {
    const { e, kit, noor } = await teamOn(mac());
    const work = await e.working();
    const calling = work.call("set_mac_access", free);
    const card = await e.card(work.taskId);
    expect(card).toMatchObject({
      prompt:
        "Let Ada use this Mac without asking?\n" +
        "In all its chats and routines when only you asked, until you turn it off.",
      ownerOnly: true,
    });
    for (const peer of [kit, noor])
      expect(await e.answer(card, "allow_once", peer)).toMatchObject({ ok: false });
    expect(await e.now()).toEqual([false, "control"]);
    await e.answer(card, "allow_once");
    expect(await calling).toMatchObject({ error: false });
    expect(await e.now()).toEqual([true, "control"]);
    expect(await work.use(LOOK)).toMatchObject({ error: false });
    await e.stop(work.taskId);
    // As the card says: not where someone else asked.
    const theirs = await e.working(e.botId, kit);
    const looking = theirs.use(LOOK);
    await e.answer(await e.card(theirs.taskId), "decline");
    expect(await looking).toEqual({ said: STOPPED, error: true });
  });

  it.each(["kit", "noor"] as const)(
    "#3873: with a team another person's words (%s) change it neither way, and get no card",
    async (who) => {
      const team = await teamOn(mac());
      const { e } = team;
      const refused = { said: settingNotTheOwner("the bot's settings"), error: true };
      const { call, taskId } = await e.working(e.botId, team[who]);
      expect(await call("set_mac_access", free)).toEqual(refused);
      await e.set(true);
      expect(await call("set_mac_access", asks)).toEqual(refused);
      expect(await e.now()).toEqual([true, "control"]);
      expect(await e.cards(taskId)).toEqual([]);
    },
  );

  it("#3873: a no leaves everything as it was, with no line", async () => {
    const e = await engineOn(mac());
    const work = await e.working();
    const calling = work.call("set_mac_access", free);
    await e.answer(await e.card(work.taskId), "decline");
    expect(await calling).toMatchObject({ error: true });
    expect(await e.now()).toEqual([false, "control"]);
    const { messages } = await e.shown(work.taskId);
    expect((messages as Frame[]).filter((each) => each.change)).toEqual([]);
  });

  it("#3873: on View only the card and the yes are for looking alone, and going up to control ends it and the Undo", async () => {
    const host = mac();
    const e = await engineOn(host);
    await e.level("view");
    const work = await e.working();
    const calling = work.call("set_mac_access", free);
    const card = await e.card(work.taskId);
    expect(card.prompt).toBe(
      "Let Ada see this Mac without asking?\nIn all its chats and routines, until you turn it off.",
    );
    await e.answer(card, "allow_once");
    expect(await calling).toMatchObject({
      said: expect.stringContaining("Ada may see this Mac without asking."),
    });
    expect(await work.use(LOOK)).toMatchObject({ error: false });
    expect(await work.use(CLICK)).toEqual({ said: viewOnly, error: true });
    expect(performed(host)).toEqual(["screenshot"]);
    await e.level("control");
    expect(await e.now()).toEqual([false, "control"]);
    expect((await lineOf(e, work.taskId)).change.replacedBy).toEqual(expect.any(String));
    expect(await undo(e, work.taskId)).toMatchObject({ ok: false });
    expect(await e.now()).toEqual([false, "control"]);
  });

  it.each([
    ["view", "control", "see"],
    ["control", "view", "use"],
  ])(
    "#3873: a yes to its card gives nothing once its level went from %s to %s meanwhile, and the next use asks",
    async (before, after, does) => {
      const host = mac();
      const e = await engineOn(host);
      await e.level(before);
      const work = await e.working();
      const calling = work.call("set_mac_access", free);
      const card = await e.card(work.taskId);
      expect(String(card.prompt).split("\n")[0]).toBe(`Let Ada ${does} this Mac without asking?`);
      await e.level(after);
      await e.answer(card, "allow_once");
      expect(await calling).toEqual({ said: CHANGED, error: true });
      expect(await e.now()).toEqual([false, after]);
      expect(((await e.shown(work.taskId)).messages as Frame[]).filter((m) => m.change)).toEqual(
        [],
      );
      const looking = work.use(LOOK);
      const asked = await e.card(work.taskId, card);
      expect(performed(host)).toEqual([]);
      await e.skip(asked);
      expect(await looking).toMatchObject({ error: true });
    },
  );

  it.each([
    ["view", 1],
    ["control", 2],
  ])(
    "#3873: the record itself refuses a yes that isn't to the level the bot has, which is %s",
    (level, bot) => {
      const record = testRecord();
      onTestFinished(() => record.close());
      const [botId, chats] = ["bot-1", {}];
      const commit = (kind: string, payload: Frame) =>
        record.commit({ id: `level-${++ids}`, kind, payload, at: 1 }).receipt;
      const taskId = String(commit("task.create", { botId, title: "Plan" }).made[0]);
      commit("computer.level", { botId, level });
      commit("message.send", { taskId, text: "You don't have to ask before you use my Mac." });
      const turnId = record.snapshot(taskId).turns.at(-1)!.id;
      commit("turn.begin", { turnId });
      const change = { botId, taskId, turnId, setting: "uses-mac", of: botId };
      expect(commit("setting.change.bot", { ...change, to: { bot, chats } })).toMatchObject({
        status: "refused",
        error: "That bot's level changed.",
      });
      expect(record.view((state) => state.macYes(botId))).toEqual({ bot: 0, chats });
      const right = { ...change, to: { bot: 3 - bot, chats } };
      expect(commit("setting.change.bot", right)).toMatchObject({ status: "accepted" });
    },
  );

  it("#3873: two cards at once, one to see the Mac and one to control it, never add up to control without asking", async () => {
    const host = mac();
    const e = await engineOn(host);
    await e.level("view");
    const [first, second] = [await e.working(), await e.working()];
    const seeing = first.call("set_mac_access", free);
    const sees = await e.card(first.taskId);
    const rising = second.call("set_mac_level", { level: "view_and_control" });
    await e.answer(await e.card(second.taskId), "give_control");
    expect(await rising).toMatchObject({ error: false });
    await e.answer(sees, "allow_once");
    expect(await seeing).toEqual({ said: CHANGED, error: true });
    expect(await e.now()).toEqual([false, "control"]);
    // As the card for control says: it asks before it uses the Mac again.
    const clicking = first.use(CLICK);
    await e.skip(await e.card(first.taskId, sees));
    expect(await clicking).toMatchObject({ error: true });
    expect(performed(host)).toEqual([]);
  });

  it("#3873: Undo takes a yes back, and gives one back, also once another chat it held in is deleted", async () => {
    const e = await engineOn(mac());
    const gone = async () => {
      const work = await e.working();
      expect(await e.allowed(work, LOOK, "allow_once")).toMatchObject({ error: false });
      await e.stop(work.taskId);
      return () => send(e.me, "command", "task.delete", { taskId: work.taskId });
    };
    const removeFirst = await gone();
    const work = await e.working();
    const calling = work.call("set_mac_access", free);
    await e.answer(await e.card(work.taskId), "allow_once");
    expect(await calling).toMatchObject({ error: false });
    expect(await removeFirst()).toMatchObject({ ok: true });
    expect(await undo(e, work.taskId)).toMatchObject({ ok: true });
    expect(await e.now()).toEqual([false, "control"]);
    expect(await chats(e)).toEqual([]);

    // Asking again took one chat's yes, and that chat is gone: there is none to say it is back.
    const removeSecond = await gone();
    const last = await e.working();
    expect(await last.call("set_mac_access", asks)).toMatchObject({ error: false });
    expect(await removeSecond()).toMatchObject({ ok: true });
    expect(await undo(e, last.taskId)).toMatchObject({ ok: true });
    expect((await lineOf(e, last.taskId)).change.undoneText).toBe(
      "Ada asks before it uses this Mac, as before.",
    );
    expect([await e.now(), await chats(e)]).toEqual([[false, "control"], []]);
  });

  it("#3873: Undo on View only says it may see the Mac, also with a yes from before that was for control", async () => {
    const e = await engineOn(mac());
    await e.set(true);
    await e.level("view");
    const { call, taskId } = await e.working();
    await call("set_mac_access", asks);
    expect(await undo(e, taskId)).toMatchObject({ ok: true });
    expect(await e.now()).toEqual([true, "view"]);
    expect((await lineOf(e, taskId)).change.undoneText).toBe(
      "Ada may see this Mac without asking, as before.",
    );
  });

  it("#3873: with a team, the owner's words end a use going on in another's chat on a yes for that run, and nobody else's do", async () => {
    const { e, kit } = await teamOn(mac());
    const theirs = await e.working(e.botId, kit);
    expect(await e.allowed(theirs, LOOK, "allow_once")).toMatchObject({ error: false });
    const already = "You ask before each use of this Mac already. Nothing was changed.";
    const other = await e.working(e.botId, kit);
    // Nor are they told how it is set.
    const refused = { said: settingNotTheOwner("the bot's settings"), error: true };
    expect(await other.call("set_mac_access", asks)).toEqual(refused);
    expect(await theirs.use(LOOK)).toMatchObject({ error: false });
    const mine = await e.working();
    expect((await mine.call("set_mac_access", asks)).said).toContain(
      "You ask before each use of this Mac already. What you were doing on it has ended.",
    );
    expect(await theirs.use(LOOK)).toEqual({ said: STOPPED, error: true });
    expect(await e.cards(mine.taskId)).toEqual([]);
    expect((await mine.call("set_mac_access", asks)).said).toContain(already);
  });

  it("#3873: told to ask when it does already, it leaves a card that waits in another chat open", async () => {
    const e = await engineOn(mac());
    const [first, second] = [await e.working(), await e.working()];
    const looking = first.use(LOOK);
    const card = await e.card(first.taskId);
    expect((await second.call("set_mac_access", asks)).said).toContain(
      "You ask before each use of this Mac already. Nothing was changed.",
    );
    expect(await e.status(first.taskId, card)).toBe("open");
    await e.answer(card, "allow_once");
    expect(await looking).toMatchObject({ error: false });
  });

  it.each<[string, (e: Engine) => Promise<unknown>, [boolean, string]]>([
    ["the person's switch", (e) => e.set(true), [true, "control"]],
    [
      "a yes in one chat",
      async (e) => e.allowed(await e.working(), LOOK, "allow_once"),
      [false, "control"],
    ],
    ["its level", (e) => e.level("view"), [false, "view"]],
  ])(
    "#3873: Undo is refused once %s came after, and changes nothing",
    async (_, change, stands) => {
      const e = await engineOn(mac());
      await e.set(true);
      const { call, taskId } = await e.working();
      await call("set_mac_access", asks);
      await change(e);
      const before = await chats(e);
      expect(await undo(e, taskId)).toMatchObject({ ok: false });
      expect(await e.now()).toEqual(stands);
      expect(await chats(e)).toEqual(before);
      // Its app offers no Undo either: the line says a newer change stands.
      expect((await lineOf(e, taskId)).change).toMatchObject({
        undone: false,
        replacedBy: expect.any(String),
      });
    },
  );

  it("#3873: a yes to the card of the app on this Mac takes an older line's Undo too", async () => {
    const e = await engineOn(mac(installed()));
    await e.set(true);
    const first = await e.working();
    await first.call("set_mac_access", asks);
    const second = await e.working();
    expect(await e.allowed(second, LOOK, "allow_once")).toMatchObject({ error: false });
    expect((await lineOf(e, first.taskId)).change.replacedBy).toEqual(expect.any(String));
    expect(await undo(e, first.taskId)).toMatchObject({ ok: false });
    expect(await e.now()).toEqual([false, "control"]);
  });

  it("#3873: only a device that may turn the switch allows the card or undoes the line", async () => {
    const e = await engineOn(mac());
    const work = await e.working();
    const other = await e.operator();
    const calling = work.call("set_mac_access", free);
    const card = await e.card(work.taskId);
    expect(await e.answer(card, "allow_once", other)).toMatchObject({ ok: false });
    expect(await e.now()).toEqual([false, "control"]);
    await e.answer(card, "allow_once");
    expect(await calling).toMatchObject({ error: false });
    expect(await undo(e, work.taskId, other)).toMatchObject({ ok: false });
    expect(await e.now()).toEqual([true, "control"]);
  });

  it("#3873: a paired device that may turn the switch allows the card and undoes the line", async () => {
    const e = await engineOn(mac(installed()));
    const desk = await e.phone();
    const work = await e.working();
    const calling = work.call("set_mac_access", free);
    expect(await e.answer(await e.card(work.taskId), "allow_once", desk)).toMatchObject({
      ok: true,
    });
    expect(await calling).toMatchObject({ error: false });
    expect(await e.now()).toEqual([true, "control"]);
    expect(await undo(e, work.taskId, desk)).toMatchObject({ ok: true });
    expect(await e.now()).toEqual([false, "control"]);
  });

  it("#3873: another bot's message changes neither way, and gets no card", async () => {
    const e = await engineOn(mac());
    await e.set(true);
    const bo = await e.working(String((await e.bot("Bo")).id));
    const index = e.opened.length;
    await bo.call("message_bot", { bot: "Ada", message: "Stop using the Mac" });
    const ada = await e.session(index);
    const refused = {
      said: "You can change this only when the person asks you to in the chat. Nothing was changed.",
      error: true,
    };
    expect(await ada.call("set_mac_access", asks)).toEqual(refused);
    expect(await e.now()).toEqual([true, "control"]);
    await e.set(false);
    expect(await ada.call("set_mac_access", free)).toEqual(refused);
    expect(await e.now()).toEqual([false, "control"]);
  });

  it("#3873: it is offered only where a bot can use the Mac, and changes the calling bot alone", async () => {
    const e = await engineOn(mac());
    await e.set(true);
    const bo = await e.working(String((await e.bot("Bo")).id));
    expect(await bo.call("set_mac_access", asks)).toMatchObject({ error: false });
    expect(await e.now()).toEqual([true, "control"]);
    const offered = async (on: Engine) =>
      (await (await on.working()).mcp.listTools()).tools.map(({ name }) => name);
    expect(await offered(e)).toContain("set_mac_access");
    expect(await offered(await engineOn(null))).not.toContain("set_mac_access");
  });
});

describe("#4657: the session that uses the Mac", () => {
  const preview = async () => ({ status: "frame", jpeg: "screen" }) as const;
  /** Its bot goes ahead without asking, and has looked once. */
  async function using(host: ComputerHost) {
    const e = await engineOn(host);
    await e.set(true);
    const work = await e.working();
    /** The chats said to have the Mac, by what a device that connects now is sent. */
    const said = async (peer?: Peer) => {
      const frame = await e.shell(peer);
      return (frame.tasks as Frame[]).filter((task) => "usesMac" in task).map((task) => task.id);
    };
    return { e, said, ...work, stop: (taskId: string) => stop(e.me, taskId) };
  }
  const stop = (peer: Peer, taskId: string) => send(peer, "call", "computer.stop", { taskId });

  it("#4657: names the chat from the bot's first use to the end of its run, between uses too, and never while its card is open", async () => {
    const e = await engineOn(mac({ preview }));
    const said = async () =>
      ((await e.shell()).tasks as Frame[]).filter((task) => task.usesMac).map((task) => task.id);
    const work = await e.working();
    const calling = work.use(LOOK);
    const card = await e.card(work.taskId);
    expect(await said()).toEqual([]);
    await e.answer(card, "allow_once");
    expect(await calling).toMatchObject({ error: false });
    expect(await said()).toEqual([work.taskId]);
    // A device already following hears it end.
    e.me.send({ t: "follow", stream: "shell" });
    const turn = ((await e.shown(work.taskId)).turns as Frame[])[0]!;
    await send(e.me, "command", "turn.stop", { turnId: turn.id });
    await vi.waitFor(async () => expect(await said()).toEqual([]));
  });

  it("#4657: only a device that may watch is told, the others not even that nothing runs", async () => {
    const { said, use, e, taskId } = await using(mac({ preview }));
    const [desk, other] = [await e.phone(), await e.operator()];
    await use(LOOK);
    expect(await said()).toEqual([taskId]);
    // A paired manager may watch this Mac, so it is told; one that may only write isn't.
    expect(await said(desk)).toEqual([taskId]);
    expect(await said(other)).toEqual([]);
    expect(JSON.stringify(await e.shell(other))).not.toContain("usesMac");
    // The engine's record has nothing of it.
    expect(JSON.stringify(await e.shown(taskId))).not.toContain("usesMac");
  });

  it("#4657: a Mac whose screen can't be watched names no chat to anyone", async () => {
    const { said, use } = await using(mac());
    expect(await use(LOOK)).toMatchObject({ error: false });
    expect(await said()).toEqual([]);
  });

  it.each(["with", "without"])(
    "#4657: Stop does what the Mac's own Stop does (%s its menu bar): the bot is stopped for that run alone",
    async (menu) => {
      const activity = vi.fn<NonNullable<ComputerHost["activity"]>>();
      const host = mac({ preview, ...(menu === "with" && { activity }) });
      const { said, use, stop, taskId, e } = await using(host);
      await use(LOOK);
      expect(await stop(taskId)).toMatchObject({ ...OK, value: true });
      expect(await said()).toEqual([]);
      expect(host.close).toHaveBeenCalled();
      if (menu === "with") expect(activity).toHaveBeenLastCalledWith(null);
      expect(await use(LOOK)).toEqual({ said: STOPPED, error: true });
      // What the bot may do stays as it was, and a second press is nothing.
      expect(await e.now()).toEqual([true, "control"]);
      expect(await stop(taskId)).toMatchObject({ ...OK, value: false });
    },
  );

  it("#4657: Stop pressed for a chat whose bot no longer has the Mac stops no other bot", async () => {
    const { said, use, stop, taskId, e } = await using(mac({ preview }));
    await use(LOOK);
    const turn = ((await e.shown(taskId)).turns as Frame[])[0]!;
    await send(e.me, "command", "turn.stop", { turnId: turn.id });
    await vi.waitFor(async () => expect(await said()).toEqual([]));
    const next = await e.working(String((await e.bot("Bo")).id));
    await e.allowed(next, LOOK, "allow_once");
    expect(await said()).toEqual([next.taskId]);
    expect(await stop(taskId)).toMatchObject({ ...OK, value: false });
    expect(await said()).toEqual([next.taskId]);
    expect(await next.use(LOOK)).toMatchObject({ error: false });
  });

  it("#4657: only the owner may stop it: not a paired manager who may watch, nor one who may write", async () => {
    const { said, use, taskId, e } = await using(mac({ preview }));
    await use(LOOK);
    for (const peer of [await e.phone(), await e.operator()])
      expect(await stop(peer, taskId)).toMatchObject({ ok: false, reason: "not allowed" });
    expect(await said()).toEqual([taskId]);
  });

  it("#4657: gone once its access is turned off, once its app is lost, and after a restart", async () => {
    const off = await using(mac({ preview }));
    await off.use(LOOK);
    expect(await off.said()).toEqual([off.taskId]);
    await off.e.set(false);
    expect(await off.said()).toEqual([]);

    const activity = vi.fn<NonNullable<ComputerHost["activity"]>>();
    const lost = await using(mac({ preview, activity }));
    await lost.use(LOOK);
    expect(await lost.said()).toEqual([lost.taskId]);
    // As a host does once the app it was connected to is gone.
    activity.mock.calls.findLast(([current]) => current !== null)![0]!.stop();
    expect(await lost.said()).toEqual([]);

    const first = await using(mac({ preview }));
    await first.use(LOOK);
    expect(await first.said()).toEqual([first.taskId]);
    await first.e.close();
    const again = await engineOn(mac({ preview }), first.e.home);
    expect(JSON.stringify(await again.shell())).not.toContain("usesMac");
  });

  it("#4657: while the bot waits for the person at the Mac, its chat says both", async () => {
    const host = mac({ preview });
    const { e, use, taskId, stop } = await using(host);
    await use(LOOK);
    host.perform.mockImplementation(async ({ action }) => ({
      status: action === "check" ? "ready" : "person",
    }));
    const waiting = use(CLICK);
    await vi.waitFor(async () =>
      expect(((await e.shell()).tasks as Frame[]).find((task) => task.id === taskId)).toMatchObject(
        { usesMac: true, personAtMac: true },
      ),
    );
    await stop(taskId);
    expect(await waiting).toEqual({ said: STOPPED, error: true });
  });
});

describe("#6666: what the session that uses the Mac has seen, and what it waits for", () => {
  const preview = async () => ({ status: "frame", jpeg: "screen" }) as const;
  type MacState = "ready" | "accessibility" | "recording";
  /** A Mac that says `now` until it is ready, and only then gives a picture. */
  function setUpLater(now: MacState) {
    const host = mac({ preview });
    const state = { now };
    host.perform.mockImplementation(async ({ action }) =>
      state.now === "ready" && action === "screenshot" ? PICTURE : { status: state.now },
    );
    return { host, state };
  }
  /** Its bot goes ahead without asking, at `level`. */
  async function using(host: ComputerHost, level = "control") {
    const e = await engineOn(host);
    await e.level(level);
    await e.set(true);
    const work = await e.working();
    const session = (shell: Frame) => {
      const task = (shell.tasks as Frame[]).find(({ id }) => id === work.taskId)!;
      const { usesMac, sawMac, macNeeds } = task;
      return { usesMac, sawMac, macNeeds };
    };
    /** What a device that connects now is sent of the task's session, so no earlier frame of it. */
    const said = async (peer?: Peer) =>
      session(await e.shell(peer ?? (await owner(e.engine.port))));
    /** A device that follows from now on: resolves once it is told exactly `match`. */
    const follower = async () => {
      const peer = await owner(e.engine.port);
      peer.send({ t: "follow", stream: "shell" });
      return (match: Frame) =>
        until(peer, (frame) => frame.t === "shell" && isDeepStrictEqual(session(frame), match));
    };
    return { e, said, follower, ...work };
  }
  const NONE = { usesMac: undefined, sawMac: undefined, macNeeds: undefined };
  const HAS = { ...NONE, usesMac: true };

  it.each(["view", "control"])(
    "#6666: names each permission macOS still withholds, and has seen the Mac only once a picture came (%s)",
    async (level) => {
      const { host, state } = setUpLater("accessibility");
      const { said, follower, use } = await using(host, level);
      const told = await follower();
      const looking = use(LOOK);
      await told({ ...HAS, macNeeds: "accessibility" });
      expect(await said()).toEqual({ ...HAS, macNeeds: "accessibility" });
      state.now = "recording";
      await told({ ...HAS, macNeeds: "recording" });
      expect(await said()).toEqual({ ...HAS, macNeeds: "recording" });
      state.now = "ready";
      await told({ ...HAS, sawMac: true });
      expect(await looking).toMatchObject({ error: false });
      expect(await said()).toEqual({ ...HAS, sawMac: true });
    },
  );

  it("#6666: the discarded frame of a new permission is no picture, nor is one still on its way", async () => {
    let arrive = (_: ComputerResult) => {};
    const prepareCapture = vi.fn(async () => ({ status: "ready" }) as const);
    const { host, state } = setUpLater("recording");
    const { said, use } = await using({ ...host, prepareCapture });
    const looking = use(LOOK);
    await waitFor(async () => expect(await said()).toEqual({ ...HAS, macNeeds: "recording" }));
    host.perform.mockImplementation(async ({ action }) =>
      action === "screenshot"
        ? new Promise<ComputerResult>((resolve) => (arrive = resolve))
        : { status: "ready" },
    );
    // The look macOS refused was one too.
    host.perform.mockClear();
    state.now = "ready";
    await waitFor(() => expect(performed(host)).toEqual(["screenshot"]));
    expect(prepareCapture).toHaveBeenCalledOnce();
    expect(await said()).toEqual(HAS);
    arrive(PICTURE);
    expect(await looking).toMatchObject({ error: false });
    expect(await said()).toEqual({ ...HAS, sawMac: true });
  });

  it("#6666: a first picture that failed is none, and the next one that comes is", async () => {
    const host = mac({ preview });
    const { said, use } = await using(host);
    host.perform.mockResolvedValue({ status: "failed" });
    expect(await use(LOOK)).toMatchObject({ error: true });
    expect(await said()).toEqual(HAS);
    host.perform.mockResolvedValue(PICTURE);
    expect(await use(LOOK)).toMatchObject({ error: false });
    expect(await said()).toEqual({ ...HAS, sawMac: true });
  });

  it("#6666: a first picture macOS refused ends the session", async () => {
    const host = mac({ preview });
    const { said, use } = await using(host);
    host.perform.mockResolvedValue({ status: "capture-failed" });
    await use(LOOK);
    expect(await said()).toEqual(NONE);
  });

  it("#6666: Stop while it waits ends it, and the permission given afterwards does nothing", async () => {
    const { host, state } = setUpLater("recording");
    const { e, said, use, taskId } = await using(host);
    const looking = use(LOOK);
    await waitFor(async () => expect(await said()).toEqual({ ...HAS, macNeeds: "recording" }));
    expect(await send(e.me, "call", "computer.stop", { taskId })).toMatchObject({ value: true });
    expect(await said()).toEqual(NONE);
    host.perform.mockClear();
    state.now = "ready";
    expect(await looking).toEqual({ said: STOPPED, error: true });
    expect(await use(LOOK)).toEqual({ said: STOPPED, error: true });
    expect(performed(host)).toEqual([]);
    expect(await said()).toEqual(NONE);
  });

  it("#6666: Stop as the first picture is on its way leaves nothing seen", async () => {
    let arrive = (_: ComputerResult) => {};
    const host = mac({ preview });
    const { e, said, use, taskId } = await using(host);
    host.perform.mockImplementation(async ({ action }) =>
      action === "screenshot"
        ? new Promise<ComputerResult>((resolve) => (arrive = resolve))
        : { status: "ready" },
    );
    const looking = use(LOOK);
    await waitFor(() => expect(performed(host)).toEqual(["screenshot"]));
    await send(e.me, "call", "computer.stop", { taskId });
    arrive(PICTURE);
    expect(await looking).toEqual({ said: STOPPED, error: true });
    expect(await said()).toEqual(NONE);
  });

  it("#6666: the next run in the same chat starts with nothing seen", async () => {
    const { host, state } = setUpLater("ready");
    const { e, said, use, taskId } = await using(host);
    await use(LOOK);
    expect(await said()).toEqual({ ...HAS, sawMac: true });
    await e.stop(taskId);
    expect(await said()).toEqual(NONE);
    state.now = "recording";
    const index = e.opened.length;
    await send(e.me, "command", "message.send", { taskId, text: "Look again" });
    // The chat's session may go on: its tools then stay the ones it has.
    await waitFor(async () =>
      expect((await e.shown(taskId)).turns).toContainEqual(
        expect.objectContaining({ status: "running" }),
      ),
    );
    const again = e.opened.length > index ? (await e.session(index)).use : use;
    const looking = again(LOOK);
    await waitFor(async () => expect(await said()).toEqual({ ...HAS, macNeeds: "recording" }));
    state.now = "ready";
    expect(await looking).toMatchObject({ error: false });
    expect(await said()).toEqual({ ...HAS, sawMac: true });
  });

  it("#6666: a permission taken away after a picture is named again, to who may watch alone", async () => {
    const { host, state } = setUpLater("ready");
    const { e, said, use } = await using(host);
    const other = await e.operator();
    await use(LOOK);
    state.now = "recording";
    const looking = use(LOOK);
    await waitFor(async () =>
      expect(await said()).toEqual({ usesMac: true, sawMac: true, macNeeds: "recording" }),
    );
    expect(await said(other)).toEqual(NONE);
    state.now = "ready";
    expect(await looking).toMatchObject({ error: false });
  });

  /** Ada on View only, allowed to look, on a Mac whose pictures come once `arrive` is called. */
  async function looking() {
    const host = mac({ preview: async () => ({ status: "frame", jpeg: "screen" }) as const });
    const state = { now: "ready" as "ready" | "recording", arrive: () => {} };
    host.perform.mockImplementation(async ({ action }) => {
      if (state.now !== "ready" || action !== "screenshot") return { status: state.now };
      await new Promise<void>((resolve) => (state.arrive = resolve));
      return PICTURE;
    });
    const work = await using(host, "view");
    const told = await work.follower();
    /** The Mac is asked for a picture, which then comes. */
    const arrives = async (before: number) => {
      await waitFor(() => expect(performed(host).length).toBeGreaterThan(before));
      state.arrive();
    };
    return { ...work, host, state, told, arrives };
  }

  it.each(["allow_run", "allow_once", "always_allow"])(
    "#6666: once Screen Recording is given, nothing is said while the new card waits, and all of it again after %s",
    async (yes) => {
      const { e, host, state, said, told, arrives, use, taskId } = await looking();
      state.now = "recording";
      const calling = use(LOOK);
      await told({ ...HAS, macNeeds: "recording" });
      const settings = await e.card(taskId);
      await e.level("control");
      // It still waits for macOS, and Stop is there for that.
      expect(await said()).toEqual({ ...HAS, macNeeds: "recording" });
      host.perform.mockClear();
      state.now = "ready";
      const consent = await e.card(taskId, settings);
      expect(consent.action).toMatchObject({ computer: "consent" });
      await told(NONE);
      expect(await said()).toEqual(NONE);
      expect(performed(host)).toEqual([]);
      await e.answer(consent, yes);
      await told(HAS);
      expect(await said()).toEqual(HAS);
      await arrives(0);
      expect(await calling).toMatchObject({ error: false });
      await told({ ...HAS, sawMac: true });
    },
  );

  it.each(["skipped", "stopped"])(
    "#6666: nothing is said after the new card was %s",
    async (how) => {
      const { e, state, said, told, use, taskId } = await looking();
      state.now = "recording";
      const calling = use(LOOK);
      await told({ ...HAS, macNeeds: "recording" });
      const settings = await e.card(taskId);
      await e.level("control");
      state.now = "ready";
      const consent = await e.card(taskId, settings);
      // A page drawn just before may still send its Stop.
      if (how === "stopped")
        expect(await send(e.me, "call", "computer.stop", { taskId })).toMatchObject({
          value: true,
        });
      else await e.skip(consent);
      expect(await calling).toMatchObject({ error: true });
      expect(await said()).toEqual(NONE);
    },
  );

  it("#6666: a level that goes up between two uses ends what is said, until the next use is allowed", async () => {
    const { e, host, said, told, arrives, use, taskId } = await looking();
    const first = use(LOOK);
    await arrives(0);
    expect(await first).toMatchObject({ error: false });
    await told({ ...HAS, sawMac: true });
    await e.level("control");
    await told(NONE);
    const next = use(LOOK);
    const consent = await e.card(taskId);
    expect(await said()).toEqual(NONE);
    const before = performed(host).length;
    await e.answer(consent, "allow_run");
    await arrives(before);
    expect(await next).toMatchObject({ error: false });
    expect(await said()).toEqual({ ...HAS, sawMac: true });
  });
});

describe("#6835: the bot's chat says that someone has control of the Mac", () => {
  const preview = async () => ({ status: "frame", jpeg: "screen" }) as const;
  async function using(host: ComputerHost = mac({ preview })) {
    const e = await engineOn(host);
    await e.set(true);
    const work = await e.working();
    const { taskId } = work;
    await work.use(LOOK);
    const row = (frame: Frame) => (frame.tasks as Frame[]).find(({ id }) => id === taskId)!;
    /** What a device that connects now is told in the chat, and what the computer view tells it. */
    const both = async () => {
      const peer = await owner(e.engine.port);
      const { value } = await send(peer, "call", "computer.view", { taskId, full: false });
      return [row(await e.shell(peer)).macPaused, (value as Frame).control];
    };
    const control = (take: boolean) => send(e.me, "call", "computer.control", { take });
    return { e, host, row, both, control, ...work };
  }
  const PAUSED = [true, true];
  const GOES_ON = [undefined, false];

  it("#6835: the chat and the computer view say the same in both directions, also to a device that connects later", async () => {
    const { e, row, both, control, use } = await using();
    const open = await owner(e.engine.port);
    open.send({ t: "follow", stream: "shell" });
    const told = (paused: true | undefined) =>
      until(open, (frame) => frame.t === "shell" && row(frame).macPaused === paused);
    await told(undefined);
    expect(await both()).toEqual(GOES_ON);
    await control(true);
    await told(true);
    expect(await both()).toEqual(PAUSED);
    // Pressed again it stays as it is.
    expect(await control(true)).toMatchObject({ value: true });
    expect(await both()).toEqual(PAUSED);
    const waiting = use(CLICK);
    await control(false);
    await told(undefined);
    expect(await both()).toEqual(GOES_ON);
    expect(await waiting).toMatchObject({ error: true });
  });

  it("#6835: the bot is said to wait only while its use of the Mac does, not while it is at other work", async () => {
    const { e, row, control, use, taskId } = await using();
    const waits = async () => {
      const { macPaused, macWaits } = row(await e.shell(await owner(e.engine.port)));
      return [macPaused, macWaits];
    };
    expect(await waits()).toEqual([undefined, undefined]);
    await control(true);
    // It may still think, write or use another tool.
    expect(await waits()).toEqual([true, undefined]);
    const waiting = use(CLICK);
    await waitFor(async () => expect(await waits()).toEqual([true, true]));
    await control(false);
    expect(await waiting).toMatchObject({ error: true });
    expect(await waits()).toEqual([undefined, undefined]);
    // Stopped while it waits, it waits no more.
    await control(true);
    const stopped = use(LOOK);
    await waitFor(async () => expect(await waits()).toEqual([true, true]));
    await e.stop(taskId);
    expect(await stopped).toMatchObject({ error: true });
    expect(await waits()).toEqual([undefined, undefined]);
  });

  it("#6835: a chat whose bot doesn't have the Mac never says it, nor does a device that can't watch hear of it", async () => {
    const { e, row, control, taskId } = await using();
    await control(true);
    const other = await e.operator();
    expect(JSON.stringify(await e.shell(other))).not.toContain("macPaused");
    expect(JSON.stringify(await e.shown(taskId))).not.toContain("macPaused");
    const said = ((await e.shell()).tasks as Frame[]).filter((task) => "macPaused" in task);
    expect(said.map(({ id }) => id)).toEqual([taskId]);
    await e.stop(taskId);
    expect(row(await e.shell())).not.toHaveProperty("macPaused");
  });

  describe.each(["linked", "this Mac"] as const)("over a slow way to the Mac (%s)", (way) => {
    /** Its bot has looked, with the keyboard in TextEdit. `press` takes control. */
    async function slow() {
      const stand = standInMac("iVBORw0KGgoB");
      stand.mac.focus = "TextEdit";
      const activity = vi.fn<NonNullable<ComputerHost["activity"]>>();
      const { mac: host, hold, release } = heldBackMac(way, { ...stand.host, activity });
      const e = await using(host);
      // On its own connection: the press waits for its answer on the other.
      const reader = await owner(e.e.engine.port);
      const paused = async () => e.row(await e.e.shell(reader)).macPaused;
      let answer: Frame | undefined;
      /** Resolves once the stop has left the engine. It hasn't arrived at the Mac then. */
      const press = () => {
        const left = hold();
        void e.control(true).then((frame) => (answer = frame));
        return left;
      };
      const { landed } = stand;
      return {
        ...e,
        mac: stand.mac,
        landed,
        activity,
        press,
        release,
        paused,
        answered: () => answer,
      };
    }

    it.each([
      ["text", { action: "type", text: LONG }],
      ["click", CLICK],
      ["scroll", { action: "scroll", x: 120, y: 40, direction: "down", amount: 3 }],
      ["drag", { action: "drag", x: 120, y: 40, to_x: 130, to_y: 50 }],
    ])(
      "#6835: %s that goes on because the stop is late: control is taken only once the Mac has stopped",
      async (kind, action) => {
        const { mac, landed, use, press, release, paused, answered, control } = await slow();
        // In the middle of the text, or between the Mac's last checks and the input itself.
        let checks = 0;
        if (kind === "text")
          mac.typing = (count) => {
            if (count === 2) return press();
            return new Promise((resolve) => setTimeout(resolve, 30));
          };
        else mac.checking = () => (++checks === 2 ? press() : undefined);
        const calling = use(action);
        const more = kind === "text" ? 3 : 1;
        await waitFor(() => expect(landed.length).toBeGreaterThanOrEqual(more));
        // The Mac went on after the press, so nobody is told yet that they have control.
        expect(answered()).toBeUndefined();
        expect(await paused()).toBeUndefined();
        release();
        await waitFor(() => expect(answered()).toMatchObject({ ...OK, value: true }));
        const before = landed.length;
        expect(before).toBeLessThan(10);
        expect(await paused()).toBe(true);
        await new Promise((resolve) => setTimeout(resolve, 100));
        expect(landed).toHaveLength(before);
        await control(false);
        const { said, error } = await calling;
        expect(error).toBe(true);
        expect(said).toMatch(
          kind === "text"
            ? /^Part of the text may have been typed already\..*Control returned\./
            : /^Your last input may not have arrived\. Control returned\./,
        );
        expect(landed).toHaveLength(before);
      },
    );

    it("#6835: a Mac that never says it stopped loses the bot's session after a few seconds, and nobody is told they have control", async () => {
      const { mac, landed, use, press, release, paused, answered, activity } = await slow();
      mac.typing = (count) => {
        if (count === 2) press();
        return new Promise((resolve) => setTimeout(resolve, 30));
      };
      const from = performance.now();
      const calling = use({ action: "type", text: LONG.repeat(16) });
      await waitFor(() => expect(answered()).toBeDefined());
      expect(performance.now() - from).toBeLessThan(6000);
      expect(answered()).toMatchObject({ ok: false });
      expect(await calling).toEqual({ said: STOPPED, error: true });
      expect(await paused()).toBeUndefined();
      expect(await use(LOOK)).toEqual({ said: STOPPED, error: true });
      // Its stream is closed. The app's own port still has the end of the session on its way.
      if (way === "this Mac") release();
      await waitFor(() => expect(activity).toHaveBeenLastCalledWith(null));
      const before = landed.length;
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(landed).toHaveLength(before);
    });
  });

  it("#6835: after a restart neither says it", async () => {
    const first = await using();
    await first.control(true);
    expect(await first.both()).toEqual(PAUSED);
    await first.e.close();
    const again = await engineOn(mac({ preview }), first.e.home);
    expect(JSON.stringify(await again.shell())).not.toContain("macPaused");
    expect(
      await send(again.me, "call", "computer.view", { taskId: first.taskId, full: false }),
    ).toMatchObject({ value: { control: false } });
  });
});

describe("#4657: a chat's own yes to the Mac", () => {
  type Engine = Awaited<ReturnType<typeof engineOn>>;
  const allowedIn = (frame: Frame) =>
    (frame.tasks as Frame[]).filter((task) => "mayUseMac" in task);
  /** The chats said to have one, by what a device that connects now is sent. */
  const said = async (e: Engine, peer?: Peer) =>
    allowedIn(await e.shell(peer)).map((task) => [task.id, task.mayUseMac]);
  /** Ada at `level`, with “Allow for this task” pressed in one of its two chats. */
  async function allowedOnce(level: "control" | "view", host: ComputerHost = mac()) {
    const e = await engineOn(host);
    await e.level(level);
    await send(e.me, "command", "task.create", { botId: e.botId, title: "Another" });
    const work = await e.working();
    expect(await e.allowed(work, LOOK, "allow_once")).toMatchObject({ error: false });
    return { e, taskId: work.taskId, yes: [[work.taskId, true]] };
  }

  it.each(["control", "view"] as const)(
    "#4657: once allowed for this task at %s, that chat alone says so, and not while its card is open",
    async (level) => {
      const e = await engineOn(mac());
      await e.level(level);
      await send(e.me, "command", "task.create", { botId: e.botId, title: "Another" });
      const work = await e.working();
      const calling = work.use(LOOK);
      const card = await e.card(work.taskId);
      expect(await said(e)).toEqual([]);
      await e.answer(card, "allow_once");
      expect(await calling).toMatchObject({ error: false });
      expect(await said(e)).toEqual([[work.taskId, true]]);
      expect(await e.now()).toEqual([false, level]);
    },
  );

  it("#4657: “Always allow” is the bot's, not the chat's", async () => {
    const e = await engineOn(mac());
    await e.allowed(await e.working(), LOOK, "always_allow");
    expect(await e.now()).toEqual([true, "control"]);
    expect(await said(e)).toEqual([]);
  });

  it.each(["control", "view"] as const)(
    "#4657: a yes given at %s goes as the access is turned off, on a device already following too",
    async (level) => {
      const { e, yes } = await allowedOnce(level);
      expect(await said(e)).toEqual(yes);
      e.me.send({ t: "follow", stream: "shell" });
      await until(e.me, (frame) => frame.t === "shell" && allowedIn(frame).length === 1);
      e.me.send({
        t: "call",
        id: "off",
        kind: "computer.set",
        payload: { botId: e.botId, on: false },
      });
      await until(e.me, (frame) => frame.t === "shell" && allowedIn(frame).length === 0);
      expect(await said(e)).toEqual([]);
    },
  );

  it("#4657: a yes for looking goes as the level goes up", async () => {
    const { e, yes } = await allowedOnce("view");
    expect(await said(e)).toEqual(yes);
    await e.level("control");
    expect(await said(e)).toEqual([]);
  });

  it("#4657: a yes for control stays through View only, and goes as the level goes up again", async () => {
    const { e, yes } = await allowedOnce("control");
    await e.level("view");
    expect(await said(e)).toEqual(yes);
    await e.level("control");
    expect(await said(e)).toEqual([]);
  });

  it.each(["control", "view"] as const)(
    "#4657: a yes given at %s is still said after a restart, and not by an engine that then has no Mac to use",
    async (level) => {
      const { e, yes } = await allowedOnce(level);
      await e.close();
      const again = await engineOn(mac(), e.home);
      expect(await said(again)).toEqual(yes);
      await again.close();
      expect(await said(await engineOn(null, e.home))).toEqual([]);
    },
  );

  it.each(["control", "view"] as const)(
    "#4657: a bot at %s that works on another computer has none, and has its own again back here",
    (level) => {
      const record = testRecord();
      const commit = (kind: string, payload: Frame) => {
        const result = record.commit({ id: `${kind}-${++ids}`, kind, payload, at: ids });
        expect(result.receipt).toMatchObject({ status: "accepted" });
        return result;
      };
      const taskId = taskIdOf(commit("task.create", { botId: "bot-1" }));
      const said = () => record.shell(1, true).tasks.map((task) => [task.id, task.mayUseMac]);
      if (level === "view") commit("computer.level", { botId: "bot-1", level });
      commit("computer.permission", { botId: "bot-1", taskId, on: true });
      expect(said()).toEqual([[taskId, true]]);
      const there = { known: true, runs: true, connected: true, reported: true, ready: ["codex"] };
      const to = (worksOn: string | null) =>
        commit("bot.relocate", { botId: "bot-1", worksOn, subscription: "codex", there });
      to("machine-1");
      expect(said()).toEqual([[taskId, undefined]]);
      to(null);
      expect(said()).toEqual([[taskId, true]]);
    },
  );

  // Who may send `computer.set`: a paired manager only where the Mac's engine takes it from one.
  it.each([
    ["whose screen can be watched", { preview: async () => ({ status: "failed" }) as const }, true],
    ["that takes a paired manager's yes alone", installed(), true],
    ["that only its owner may change", {}, false],
  ])(
    "#4657: on a Mac %s, only a device that may change Mac access is told",
    async (_which, more, manager) => {
      const { e, yes } = await allowedOnce("control", mac(more));
      const [desk, other] = [await e.phone(), await e.operator()];
      for (const [peer, told] of [
        [e.me, true],
        [desk, manager],
        [other, false],
      ] as const) {
        expect(await said(e, peer)).toEqual(told ? yes : []);
        // As the engine's rule for the change itself has it.
        const change = { botId: e.botId, on: "?" };
        const refused = (await send(peer, "call", "computer.set", change)).reason === "not allowed";
        expect(refused).toBe(!told);
      }
    },
  );
});
