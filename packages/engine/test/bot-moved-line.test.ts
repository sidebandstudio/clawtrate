// What a bot's main chat says once it has moved here from another computer (#2531): one line, from
// what its home recorded of it. Every name is made up.
import { DatabaseSync } from "node:sqlite";
import { expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { ENGINE_PROTOCOL } from "../src/index.ts";
import type { Message, Scope } from "../src/wire/frames.ts";
import { leavingFor, moveSaid, ownBots } from "../src/move.ts";
import { addDevice, addPerson, recordPath, testRecord } from "./helpers.ts";
import { moveTo, otherComputer } from "./moved.ts";
import { connect, owner, serve, type Frame, type Peer } from "./socket.ts";

type From = Awaited<ReturnType<typeof otherComputer>>;

/** The lines the main chat of the bot has at its new home, once `set` was done to it here. */
async function moved(set: (from: From) => void, computer?: string | null) {
  const from = await otherComputer();
  set(from);
  const home = { record: testRecord(recordPath()), botsRoot: tempDir("moved-home-") };
  const { botId } = await moveTo(home, from, computer);
  const main = home.record.shell().tasks.find((task) => task.botId === botId && task.isMain)!;
  const lines = home.record
    .snapshot(main.id)
    .messages.filter(({ role }) => role === "system")
    .map(({ text, line }) => ({ text, line }));
  return { botId, lines };
}

const routine = ({ commit, botId }: From, name: string) =>
  commit("checkin.create", {
    botId,
    name,
    text: "Plan the day.",
    schedule: { kind: "cron", expression: "30 7 * * *", timeZone: "UTC" },
  }).receipt.made[0]!;

it("#6513: a move keeps a skipped slot when the destination clock is behind", async () => {
  const from = await otherComputer();
  const checkInId = routine(from, "Morning");
  const slot = from.record.view((state) => state.checkIn(checkInId)!.nextRunAt)!;
  from.commit("checkin.skip", { checkInId, slot, ifChange: checkInId });
  const record = testRecord(recordPath());
  const home = { record, botsRoot: tempDir("moved-home-"), now: () => slot - 1 };
  const { botId } = await moveTo(home, from);
  const bot = record.shell().bots.find((each) => each.id === botId);
  expect(bot?.nextCheckInAt).toBe(slot + 86_400_000);
});

it("#6513: a move keeps a skipped spring run that shifted into the next hour", async () => {
  const from = await otherComputer();
  const slot = Date.UTC(2026, 2, 8, 7, 30);
  const schedule = { kind: "cron", expression: "30 2 * * *", timeZone: "America/New_York" };
  const payload = { botId: from.botId, name: "Morning", text: "Plan the day.", schedule };
  const [checkInId] = from.record.commit({
    id: "spring",
    kind: "checkin.create",
    payload,
    at: slot - 3_600_000,
  }).receipt.made;
  from.commit("checkin.skip", { checkInId, slot, ifChange: checkInId });
  const record = testRecord(recordPath());
  const home = { record, botsRoot: tempDir("moved-home-"), now: () => slot - 3_600_000 };
  const { botId } = await moveTo(home, from);
  const bot = record.shell().bots.find((each) => each.id === botId);
  expect(bot?.nextCheckInAt).toBe(Date.UTC(2026, 2, 9, 6, 30));
});

it("#6513: a move waits for a skipped time even if the routine is paused", async () => {
  const from = await otherComputer();
  const checkInId = routine(from, "Morning");
  const slot = from.record.view((state) => state.checkIn(checkInId)!.nextRunAt)!;
  let at = slot - 1;
  const own = ownBots({ ...from, closeBot: async () => {}, now: () => at });
  from.commit("checkin.skip", { checkInId, slot, ifChange: checkInId });
  expect(own.read(from.botId)).toMatch(/Undo the skip/);
  from.commit("checkin.disable", { checkInId });
  expect(own.read(from.botId)).toMatch(/Undo the skip/);
  at = slot;
  expect(own.read(from.botId)).toBeTypeOf("object");
  await expect(leavingFor(own, from.botsRoot, "join", from.botId)).rejects.toThrow(
    /keep the skipped run/,
  );
});

it("#2531: a bot that asks, has rules and has two routines on says so once in its main chat as it arrives", async () => {
  const { botId, lines } = await moved((from) => {
    const update = { botId: from.botId, permissions: "ask", rules: { deny: ["mcp__mail"] } };
    from.commit("bot.update", update);
    routine(from, "Morning");
    routine(from, "Evening");
    from.commit("checkin.disable", { checkInId: routine(from, "Weekly") });
  });
  expect(lines).toEqual([
    {
      text: "Fern moved here from another computer, and keeps working there. It asks before changes, has rules of its own, and 2 of its routines are on.",
      line: {
        kind: "bot-moved",
        botId,
        from: "MacBook",
        permissions: "ask",
        rules: true,
        routines: 2,
      },
    },
  ]);
});

it("#2531: a list of what to ask about first counts as rules of its own, and no routine is named when none is on", async () => {
  const { lines } = await moved(({ commit, botId }) =>
    commit("bot.update", {
      botId,
      permissions: "full",
      askFirst: ["mcp__clawtrate__message_bot"],
    }),
  );
  expect(lines.map(({ text }) => text)).toEqual([
    "Fern moved here from another computer, and keeps working there. It works without asking and has rules of its own.",
  ]);
});

it("#2531: a bot from a computer with no known name says only that it moved here, and how it works", async () => {
  const { botId, lines } = await moved(
    ({ commit, botId }) => commit("bot.update", { botId, permissions: "ask" }),
    null,
  );
  expect(lines).toEqual([
    {
      text: "Fern moved here. It asks before changes.",
      line: { kind: "bot-moved", botId, permissions: "ask", routines: 0 },
    },
  ]);
});

/** What the peer is sent of the chat: as it opens it, as one more line comes, of a page and a search. */
async function told(peer: Peer, taskId: string, says: () => void) {
  const next = async (match: (frame: Frame) => boolean) => {
    for (;;) {
      const frame = await peer.next();
      if (match(frame)) return frame;
    }
  };
  peer.send({ t: "follow", stream: "task", taskId });
  const snapshot = await next(({ t }) => t === "task.snapshot");
  says();
  const live = await next((frame) => JSON.stringify(frame).includes("bot-moved"));
  peer.send({ t: "unfollow", stream: "task", taskId });
  const read = async (kind: string, payload: Frame) => {
    peer.send({ t: "read", id: kind, kind, payload });
    return next(({ id }) => id === kind);
  };
  const last = (live.events as Frame[]).at(-1)!.payload as Frame;
  const page = await read("task.history", { taskId, before: last.messageId });
  const found = await read("messages.search", { text: "MacBook", limit: 50 });
  return { snapshot, live, page, found };
}

it.each([
  { who: "the owner's app", scopes: null, person: null, name: "MacBook" },
  { who: "a Manager", scopes: ["read", "operate", "manage"], person: "manager", name: "MacBook" },
  { who: "a Member", scopes: ["read", "operate", "manage"], person: "member" },
  { who: "a device that may only write, with no team", scopes: ["read", "operate"], person: null },
] as { who: string; scopes: Scope[] | null; person: string | null; name?: string }[])(
  "#2531: $who is told the computer a bot moved here from as the engine's computers are shown to them",
  async ({ scopes, person, name = "another computer" }) => {
    const path = recordPath();
    const record = testRecord(path);
    const db = new DatabaseSync(path);
    onTestFinished(() => db.close());
    const { botId } = await moveTo(
      { record, botsRoot: tempDir("told-home-") },
      await otherComputer(),
    );
    if (person !== null) addPerson(db, "Sam", person, Date.now());
    const token = scopes && addDevice(record, db, person && "Sam", scopes);
    const { port } = await serve(record);
    const peer = token === null ? await owner(port) : await connect(port);
    if (token !== null) peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: token });
    const main = record.shell().tasks.find((task) => task.botId === botId && task.isMain)!.id;
    const all = await told(peer, main, () => {
      const said = { kind: "move.said", payload: { botId, from: "MacBook" } };
      expect(record.commit({ id: "said", at: Date.now(), ...said }).receipt.status).toBe(
        "accepted",
      );
    });

    const lines = (all.snapshot.messages as Message[]).flatMap(({ line }) => line ?? []);
    expect(lines).toMatchObject([{ kind: "bot-moved", from: name }]);
    expect(JSON.stringify(all.live)).toContain(`"from":"${name}"`);
    expect(JSON.stringify(all.page)).toContain(`"from":"${name}"`);
    if (name !== "MacBook") expect(JSON.stringify(all)).not.toContain("MacBook");
  },
);

it("a Member is told whom to ask where a bot that moved here doesn't run yet, and a Manager what to do", async () => {
  const path = recordPath();
  const deciders = {
    "move.said": moveSaid(
      () => true,
      () => "limited",
    ),
  };
  const record = testRecord(path, { deciders });
  const db = new DatabaseSync(path);
  onTestFinished(() => db.close());
  const home = { record, botsRoot: tempDir("told-home-") };
  const { botId } = await moveTo(home, await otherComputer());
  const main = record.shell().tasks.find((task) => task.botId === botId && task.isMain)!.id;
  const devices = ["manager", "member"].map((role) => {
    addPerson(db, role, role, Date.now());
    return { role, credential: addDevice(record, db, role, ["read", "operate", "manage"]) };
  });
  const { port } = await serve(record);
  for (const { role, credential } of devices) {
    const peer = await connect(port);
    peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential });
    const said = { id: role, kind: "move.said", payload: { botId }, at: Date.now() };
    const { live, snapshot } = await told(peer, main, () => record.commit(said));
    const line = (live.events as Frame[]).at(-1)!.payload as { line: Frame };
    expect(line.line).toMatchObject({ kind: "bot-moved", limited: true });
    expect(line.line.notYet).toBeDefined();
    expect(line.line.others).toBe(role === "member" ? true : undefined);
    // The line the bot arrived with, which names a computer too.
    const [first] = (snapshot.messages as Message[]).flatMap((each) => each.line ?? []);
    expect(first).toMatchObject({ limited: true });
    expect((first as Frame).others).toBe(role === "member" ? true : undefined);
  }
});

it.each([["the owner first"], ["the Member first"]])(
  "#2531: with the chat open on several devices, each is told the computer as it may see them, %s",
  async (order) => {
    const path = recordPath();
    const record = testRecord(path);
    const db = new DatabaseSync(path);
    onTestFinished(() => db.close());
    const home = { record, botsRoot: tempDir("told-home-") };
    const { botId } = await moveTo(home, await otherComputer());
    const main = record.shell().tasks.find((task) => task.botId === botId && task.isMain)!.id;
    const tokens = ["manager", "member"].map((role) => {
      addPerson(db, role, role, Date.now());
      return addDevice(record, db, role, ["read", "operate", "manage"]);
    });
    const { port } = await serve(record);
    const open = async (token?: string) => {
      const peer = token === undefined ? await owner(port) : await connect(port);
      if (token !== undefined)
        peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: token });
      peer.send({ t: "follow", stream: "task", taskId: main });
      while ((await peer.next()).t !== "task.snapshot");
      return peer;
    };
    const readers = [
      { token: undefined, name: "MacBook" },
      { token: tokens[0], name: "MacBook" },
      { token: tokens[1], name: "another computer" },
    ];
    if (order === "the Member first") readers.reverse();
    const peers = [];
    // One by one: the engine sends in the order they connected.
    for (const { token, name } of readers) peers.push({ peer: await open(token), name });
    const said = { kind: "move.said", payload: { botId, from: "MacBook" } };
    record.commit({ id: "said", at: Date.now(), ...said });
    for (const { peer, name } of peers) {
      let frame = await peer.next();
      while (frame.t !== "task.events") frame = await peer.next();
      expect((frame.events as Frame[])[0]!.payload).toMatchObject({ line: { from: name } });
    }
  },
);
