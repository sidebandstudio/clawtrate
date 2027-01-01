// Which calls of the Google tools put a card to the person when their bot asks before changes
// (#4249): through the engine's own tool endpoint, with a stand-in for Google. A read the owner
// switched on has none, and a call the bot has no access for is refused before one.
import { randomUUID } from "node:crypto";
import { chmodSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { expect, it, onTestFinished, vi } from "vitest";
import { signInGoogle } from "../../../apps/desktop/src/host/google.ts";
import { tempDir } from "../../../test/temp-dir.ts";
import { googleAccounts } from "../src/connections/accounts.ts";
import { freezeBrief } from "../src/briefs/state.ts";
import { localPerson } from "../src/connections/record.ts";
import { briefOf } from "../src/devices/brief.ts";
import { createToolEndpoint, ENGINE_PROTOCOL, TOOLS } from "../src/index.ts";
import { ACCESS_ENDED, CHANGED } from "../src/tools/asking.ts";
import { ACCESS_CARD, ranWithout } from "../src/tools/google-send.ts";
import { googleTools } from "../src/tools/google.ts";
import type { ToolContext } from "../src/tools/tool.ts";
import { taskHandoff } from "../src/turns/handoff.ts";
import { missesAccounts, type From } from "../src/turns/speaker.ts";
import { googleServer } from "./google-server.ts";
import {
  addDevice,
  addPerson,
  botFolders,
  createTask,
  recordPath,
  taskIdOf,
  testRecord,
} from "./helpers.ts";
import { leavingFor, MOVE_NO_LIMITS, MOVED_LIMITS, ownBots } from "../src/move.ts";
import { moveTo, otherComputer } from "./moved.ts";
import { connect, owner, serve, SECRET, type Frame, type Peer } from "./socket.ts";

const DESK = "desk@example.com";
const CLUB = "club@example.com";
const NOBODY = "nobody@example.com";
const BOT = "bot-1";
const OWNERS: From = { allowed: "owner", owner: true };
/** Someone not known to be the person who connected the accounts. */
const UNKNOWN: From = { allowed: "manage", owner: false };
/** Someone else's of the team, once `addPerson` made one. */
const SAMS: From = { allowed: "operate", owner: false, person: "sam" };
/** A bot that moved here goes on to work here, asking before changes. */
const HERE =
  "UPDATE bots SET works_on = NULL, subscription_chosen = 1, permissions = 'ask' WHERE id = ?";
const DRAFT = { to: ["ferry@example.com"], subject: "Plans", body: "Hello" };

const READS = [
  { tool: "read_calendar", capability: "calendar-read", what: "read Calendar" },
  { tool: "read_gmail", capability: "read", what: "read Gmail" },
] as const;
const ALL = [
  ...READS.map((each) => ({ ...each, input: {} })),
  { tool: "save_gmail_draft", capability: "draft", what: "save Gmail drafts", input: DRAFT },
  { tool: "send_gmail", capability: "send", what: "send Gmail", input: DRAFT },
] as const;

/** Every message comes from one app, of an iPhone or a computer. */
const writingFrom = ({ phone }: { phone: boolean }) =>
  ({
    computers: { cameFrom: () => "app" },
    appSettings: { device: () => ({ name: "Studio", phone, open: true }) },
  }) as unknown as Partial<Parameters<typeof createToolEndpoint>[0]>;

/** Google's own id for the account at `address`, the same each time it signs in. */
const subjectOf = (address: string) => {
  const part = address === DESK ? "1" : "2";
  return `${part}-0-0-0-0` as const;
};

/** A bot that asks before changes, the owner's desk and club accounts, and no access at first. */
async function setup(apps: Partial<Parameters<typeof createToolEndpoint>[0]> = {}) {
  const remote = await googleServer();
  onTestFinished(remote.close);
  const path = recordPath();
  const record = testRecord(path);
  const db = new DatabaseSync(path);
  onTestFinished(() => db.close());
  db.exec("UPDATE bots SET permissions = 'ask'");
  db.exec(`INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status)
    VALUES ('bot-2', 'Other', 'null', 'codex', 'ask', 0, 'ready')`);
  const accounts = googleAccounts(record, remote.google);
  onTestFinished(accounts.close);
  const server = await serve(record, { callers: accounts.callers });
  const me = await owner(server.port);
  const engine = {
    async call(kind: string, payload: Frame) {
      const id = randomUUID();
      me.send({ t: "call", kind, payload, id });
      for (;;) {
        const answer = await me.next();
        if (answer.id === id) return answer.value;
      }
    },
  };
  const idOf = (address: string) =>
    record.shell().connections!.find((each) => each.address === address)!.id;
  /** Connects the account, or `connectionId`, that same account, again. */
  const signIn = async (address: string, connectionId?: string) => {
    remote.fake.address = address;
    remote.fake.subject = subjectOf(address);
    const groups = ["mail" as const, "calendar" as const];
    await signInGoogle(
      engine,
      connectionId === undefined
        ? { kind: "connection.connect", groups }
        : { kind: "connection.reconnect", connectionId, groups },
      { remote: false },
      new AbortController().signal,
      remote.browser,
    );
  };
  for (const address of [DESK, CLUB]) await signIn(address);
  let at = 5000;
  const commit = (kind: string, payload: Frame, from?: From) => {
    const id = randomUUID();
    const result = record.commit({ id, kind, payload, at: ++at, ...(from && { from }) });
    expect(result.receipt.status, `${kind}: ${result.receipt.error}`).toBe("accepted");
    return result;
  };
  const grant = (capability: string, mode = "allow", address = DESK, botId = BOT) =>
    commit("grant.set", {
      connectionId: idOf(address),
      botId,
      capability,
      mode,
      reviewed: record.shell().sequence,
    });
  remote.fake.events = [{ id: "ev1", summary: "Harbour lunch" }];
  remote.fake.messages = [{ id: "m1", snippet: "Harbour lunch", payload: { headers: [] } }];
  remote.fake.api.length = 0;

  const home = botFolders([BOT, "bot-2"], tempDir("google-asks-"));
  const endpoint = createToolEndpoint({
    record,
    botsRoot: home,
    home,
    google: accounts.use!,
    ...apps,
  });
  onTestFinished(() => endpoint.close());
  const http = createServer((request, response) => endpoint.handle(request, response));
  await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
  onTestFinished(() => new Promise<void>((resolve) => http.close(() => resolve())));
  const url = `http://127.0.0.1:${(http.address() as AddressInfo).port}/mcp`;
  endpoint.listening(url);

  const send = (taskId: string, from: From = OWNERS) =>
    commit("message.send", { taskId, text: "Hello" }, from).receipt.made[0]!;
  const begin = (turnId: string) =>
    commit("turn.begin", { turnId, subscriptionId: "codex", canSteer: true });
  /** The chat's running turn, with its session's tools. */
  const session = async (taskId: string, asks = true) => {
    const turnId = record.view((state) => state.runningTurn(taskId))!.id;
    const { botId } = record.view((state) => state.task(taskId))!;
    const granted = endpoint.grant(botId, taskId, { asks, asksChanges: asks })!;
    const mcp = new Client({ name: "test", version: "1" });
    const headers = { Authorization: `Bearer ${granted.toolServer.bearerToken}` };
    await mcp.connect(
      new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } }),
    );
    onTestFinished(() => mcp.close());
    const call = async (name: string, input: Frame = {}, account = DESK) => {
      const result = await mcp.callTool({ name, arguments: { account, ...input } });
      const text = (result.content as { text: string }[])[0]!.text;
      return { text, refused: result.isError === true };
    };
    const cards = () => record.snapshot(taskId).requests;
    /** The card the task puts up next. */
    const card = () =>
      new Promise<string>((resolve) => {
        const stop = record.subscribe((event) => {
          const { status, requestId } = event.payload as Frame;
          if (event.kind !== "request.changed" || event.taskId !== taskId || status !== "open")
            return;
          stop();
          resolve(String(requestId));
        });
      });
    /** `digest`: that of the email the owner saw. */
    const answer = (requestId: string, optionId: string, digest?: string) => {
      const given = { turnId, requestId, answer: { optionId }, ...(digest && { digest }) };
      commit("request.answer", given, OWNERS);
      endpoint.answer(turnId, requestId, { optionId });
    };
    /** Whether a call there puts up a card, which the owner then allows. */
    const asksTo = async (name: string, input: Frame = {}) => {
      const opened = card();
      const reply = call(name, input);
      const requestId = await Promise.race([opened, reply.then(() => undefined)]);
      if (requestId !== undefined) answer(requestId, "allow_once");
      expect(await reply).toMatchObject({ refused: false });
      return requestId !== undefined;
    };
    const asksToRead = () => asksTo("read_calendar");
    /** The answer a socket took, passed on as the engine does. */
    const passOn = (requestId: string, optionId: string) =>
      endpoint.answer(turnId, requestId, { optionId });
    return { taskId, turnId, call, cards, card, answer, passOn, asksTo, asksToRead };
  };
  /** The turn `messageId` starts, running. */
  const started = (messageId: string, asks = true) => {
    const turn = record.view((state) => state.turnOfMessage(messageId))!;
    begin(turn.id);
    return session(turn.taskId, asks);
  };
  /** A chat of bot-1's whose turn runs, from one message. */
  const chat = async (from: From = OWNERS, asks = true) =>
    started(send(taskIdOf(commit("task.create", { botId: BOT, title: "" }, from)), from), asks);
  const end = (turnId: string, more: Frame = { status: "finished" }) =>
    commit("turn.end", { turnId, ...more });
  /** A message that joins the chat's running turn, and is given to it. */
  const join = (taskId: string, by: From = OWNERS) =>
    commit("message.hand", { messageId: send(taskId, by) });
  /** The owner's next message in the chat, once its turn is over. */
  const next = ({ taskId, turnId }: { taskId: string; turnId: string }, asks = true) => {
    end(turnId);
    return started(send(taskId), asks);
  };
  /** The turn the message a command sent for a bot starts. */
  const from = ({ events }: ReturnType<typeof commit>) => {
    const sent = events.find(({ kind }) => kind === "message.sent")!;
    return started(String(sent.payload.messageId));
  };
  /** The bot no longer asks before changes. */
  const fullAccess = () => db.prepare("UPDATE bots SET permissions = 'full' WHERE id = ?").run(BOT);
  /** What the bot asks another, or starts itself, in its turn. */
  const start = (
    { taskId, turnId }: { taskId: string; turnId: string },
    botId = "bot-2",
    replyBack = false,
  ) => {
    const tool = botId === BOT ? "start_task" : "message_bot";
    const startedBy = { botId: BOT, taskId, turnId, tool };
    const task = { botId, text: "Plan", startedBy, ...(replyBack && { replyBack }) };
    return from(commit("task.start", task));
  };
  /** Each attempt on the account, oldest first. */
  const history = (address = DESK) => {
    const read = record.readers()["connection.log"]!({ connectionId: idOf(address) }) as {
      value: { entries: { capability: string; outcome: string }[] };
    };
    return read.value.entries.map(({ capability, outcome }) => [capability, outcome]).reverse();
  };
  /** Each try on an account that isn't connected, oldest first. */
  const guesses = () => {
    const read = record.readers()["connection.log"]!({}) as {
      value: { entries: { botId: string; capability: string; outcome: string }[] };
    };
    return read.value.entries
      .map(({ botId, capability, outcome }) => [botId, capability, outcome])
      .reverse();
  };
  return {
    ...{ ...remote, engine, record, db, commit, grant, idOf, history, guesses, use: accounts.use! },
    botsRoot: home,
    ...{ signIn, send, join, session, begin, end, chat, next, from, start, started, fullAccess },
  };
}

it.each(READS)(
  "#4249: a bot that asks before changes uses $tool with no card once its switch is on, and Activity lists it",
  async ({ tool, capability }) => {
    const s = await setup();
    s.grant(capability);
    const { call, cards } = await s.chat();
    const read = await call(tool);
    expect(read).toMatchObject({ refused: false });
    expect(read.text).toContain("Harbour lunch");
    expect(cards()).toEqual([]);
    expect(s.history()).toEqual([[capability, "ok"]]);
  },
);

it("#4249: a switch that is on covers only its bot, its account and its kind of access", async () => {
  const s = await setup();
  s.grant("calendar-read");
  s.grant("calendar-read", "allow", CLUB, "bot-2");
  const { call, cards } = await s.chat();
  // The other kind of access on that account, and that kind on the account another bot may read.
  expect((await call("read_gmail")).refused).toBe(true);
  expect((await call("read_calendar", {}, CLUB)).refused).toBe(true);
  expect(cards()).toEqual([]);
  expect(s.fake.api).toEqual([]);
  expect(s.history()).toEqual([["read", "blocked"]]);
  expect(s.history(CLUB)).toEqual([["calendar-read", "blocked"]]);
});

it("#4249: saving a draft still asks each time with its switch on, and saves nothing before the yes", async () => {
  const s = await setup();
  s.grant("draft");
  const { call, card, answer } = await s.chat();
  let opened = card();
  let reply = call("save_gmail_draft", DRAFT);
  answer(await opened, "decline");
  expect((await reply).refused).toBe(true);
  expect(s.fake.drafts).toHaveLength(0);
  opened = card();
  reply = call("save_gmail_draft", DRAFT);
  const requestId = await opened;
  expect(s.fake.drafts).toHaveLength(0);
  answer(requestId, "allow_once");
  expect(await reply).toMatchObject({ refused: false });
  expect(s.fake.drafts).toHaveLength(1);
});

it("#4249: sending still puts up its own card with an email's exact words", async () => {
  const s = await setup();
  s.grant("send", "ask");
  const { call, card, cards, answer } = await s.chat();
  const opened = card();
  const reply = call("send_gmail", DRAFT);
  const requestId = await opened;
  expect(cards()).toMatchObject([{ action: { mail: { from: DESK, ...DRAFT } } }]);
  answer(requestId, "decline");
  await reply;
  expect(s.fake.sent).toHaveLength(0);
});

it.each(READS)(
  "#4249: $tool asks where its switch doesn't cover the call",
  async ({ tool, capability }) => {
    const s = await setup();
    s.grant(capability);
    const { call, card, answer } = await s.chat(UNKNOWN);
    const opened = card();
    const reply = call(tool);
    const requestId = await opened;
    expect(s.fake.api).toEqual([]);
    answer(requestId, "allow_once");
    expect(await reply).toMatchObject({ refused: false });
    expect(s.history()).toEqual([[capability, "ok"]]);
  },
);

it("#4249: a read asks first when not every word is known to be from the person who connected the account", async () => {
  const s = await setup();
  s.grant("read");
  const { taskId, call, cards, card, answer } = await s.chat();
  // After the search's answer, before the request for the message it found.
  s.fake.beforeApi = async () => {
    s.fake.beforeApi = async () => {};
    s.send(taskId, UNKNOWN);
  };
  const read = await call("read_gmail");
  expect(read).toEqual({
    refused: true,
    text: "A message came while this ran, so the person decides whether you read Gmail here. Clawtrate held back the result. Try again, and it asks them.",
  });
  expect(s.fake.api).toHaveLength(1);
  expect(cards()).toEqual([]);
  expect(s.history()).toEqual([["read", "blocked"]]);
  const opened = card();
  const again = call("read_gmail");
  answer(await opened, "allow_once");
  expect((await again).text).toContain("Harbour lunch");
});

type Setup = Awaited<ReturnType<typeof setup>>;
/** What a chat can hold beside the owner's own words, and whether its reads ask from then on. */
const HEARD: [string, boolean, (s: Setup, there: { taskId: string; turnId: string }) => unknown][] =
  [
    ["only the owner's messages", false, (s, { taskId }) => s.join(taskId)],
    ["a message not known to be the person's", true, (s, { taskId }) => s.join(taskId, UNKNOWN)],
    [
      "an option not known to be the person's choice",
      true,
      (s, { turnId }) => {
        const options = [{ id: "a", label: "Sunday" }];
        const card = { kind: "question", prompt: "Which day?", options, status: "open" };
        s.commit("turn.request", { turnId, requestId: "q1", ...card });
        s.commit("request.answer", { turnId, requestId: "q1", answer: { optionId: "a" } }, UNKNOWN);
      },
    ],
  ];

it.each(HEARD)(
  "#4249: once a chat holds %s, a read asks in each later turn, and in what the bot starts there: %s",
  async (_, asks, hear) => {
    const s = await setup();
    s.grant("calendar-read");
    s.grant("calendar-read", "allow", DESK, "bot-2");
    const first = await s.chat();
    hear(s, first);
    expect(await first.asksToRead()).toBe(asks);
    let there = await s.next(first);
    there = await s.next(there);
    expect(await there.asksToRead()).toBe(asks);
    // Another bot it messages, and what that one starts, a task of its own and a routine it makes.
    const other = await s.start(there);
    expect(await other.asksToRead()).toBe(asks);
    expect(await (await s.next(other)).asksToRead()).toBe(asks);
    expect(await (await s.start(there, BOT)).asksToRead()).toBe(asks);
    const { taskId, turnId } = there;
    const routine = { name: "Tide", text: "Look", schedule: { kind: "every", ms: 3_600_000 } };
    const made = { botId: BOT, taskId, turnId, ...routine, target: "new-task" };
    const checkInId = s.commit("checkin.schedule", made).receipt.made[0]!;
    const run = () => s.commit("checkin.run", { checkInId }, OWNERS);
    const ran = await s.from(run());
    expect(await ran.asksToRead()).toBe(asks);
    s.end(ran.turnId);
    // The owner's own words for it are the owner's.
    s.commit("checkin.update", { checkInId, name: "Mine", text: "Look at the tide" }, OWNERS);
    expect(await (await s.from(run())).asksToRead()).toBe(false);
  },
);

it("#4249: an answer from a bot whose chat holds words not known to be that person's makes later reads ask", async () => {
  const s = await setup();
  s.grant("calendar-read");
  for (const unknown of [false, true]) {
    const mine = await s.chat();
    const other = await s.start(mine, "bot-2", true);
    if (unknown) s.join(other.taskId, UNKNOWN);
    s.commit("turn.message", {
      turnId: other.turnId,
      messageId: randomUUID(),
      text: "Here.",
      whole: true,
    });
    s.end(mine.turnId);
    s.end(other.turnId);
    const back = s.record.view((state) => state.activeTurns(mine.taskId))[0]!;
    s.begin(back.id);
    const there = await s.session(mine.taskId);
    expect(await there.asksToRead()).toBe(unknown);
    expect(await (await s.next(there)).asksToRead()).toBe(unknown);
  }
});

it("#4249: once a run read a chat with words not known to be that person's, its own chat's reads ask, and those of a chat that didn't have no card", async () => {
  const s = await setup();
  s.grant("calendar-read");
  const [mine, unknown] = [await s.chat(), await s.chat(UNKNOWN)];
  for (const [of, asks] of [
    [mine, false],
    [unknown, true],
  ] as const) {
    const there = await s.chat();
    expect(await there.call("read_task", { task_id: of.taskId })).toMatchObject({ refused: false });
    expect(await there.asksToRead()).toBe(asks);
    const later = await s.next(there);
    expect(await later.asksToRead()).toBe(asks);
    expect(await (await s.start(later, BOT)).asksToRead()).toBe(asks);
  }
});

/** A routine of the bot's that `from` makes, which runs in a task of its own. */
const routineOf = (s: Setup, from: From, name = "Tide") => {
  const schedule = { kind: "every", ms: 3_600_000, anchor: 0 };
  const routine = { botId: BOT, name, text: "Look", schedule, target: "new-task" };
  return s.commit("checkin.create", routine, from).receipt.made[0]!;
};

it.each([
  ["the owner's alone", OWNERS, false],
  ["one not known to be the owner's", UNKNOWN, true],
])(
  "#4249: once a bot listed its routines, %s, its chat's reads ask from then on: %s",
  async (_, maker, asks) => {
    const s = await setup();
    s.grant("calendar-read");
    routineOf(s, OWNERS);
    routineOf(s, maker, "Harbour");
    const there = await s.chat();
    expect((await there.call("list_routines")).text).toContain("Harbour");
    expect(await there.asksToRead()).toBe(asks);
    expect(await (await s.next(there)).asksToRead()).toBe(asks);
  },
);

/** Who last gave a chat of the owner's its name, and whether listing that name makes reads ask. */
const NAMED: [string, boolean, (s: Setup, taskId: string) => unknown][] = [
  ["the owner's first message", false, () => {}],
  ["the owner", false, (s, taskId) => s.commit("task.rename", { taskId, title: "Tide" }, OWNERS)],
  ["its bot", false, (s, taskId) => s.commit("task.named", { taskId, title: "Tide" })],
  [
    "someone not known to be the owner",
    true,
    (s, taskId) => s.commit("task.rename", { taskId, title: "Tide" }, UNKNOWN),
  ],
  [
    "someone, before that was kept",
    true,
    (s, taskId) => {
      s.commit("task.rename", { taskId, title: "Tide" }, OWNERS);
      s.db.prepare("UPDATE tasks SET title_person = NULL WHERE id = ?").run(taskId);
    },
  ],
];

it.each(NAMED)(
  "#4249: once a bot listed a chat of the owner's named by %s, its own chat's reads ask: %s",
  async (_, asks, name) => {
    const s = await setup();
    s.grant("calendar-read");
    const named = await s.chat();
    name(s, named.taskId);
    const there = await s.chat();
    expect((await there.call("list_tasks")).text).toContain(named.taskId);
    expect(await there.asksToRead()).toBe(asks);
    expect(await (await s.next(there)).asksToRead()).toBe(asks);
  },
);

it("#4249: a name the owner gave someone else's chat is the owner's, and one its first message gave it isn't", async () => {
  const s = await setup();
  s.grant("calendar-read");
  const theirs = await s.chat(UNKNOWN);
  s.commit("task.rename", { taskId: theirs.taskId, title: "Tide" }, OWNERS);
  const first = await s.chat();
  await first.call("list_tasks");
  expect(await first.asksToRead()).toBe(false);
  await s.chat(UNKNOWN);
  const second = await s.next(first);
  await second.call("list_tasks");
  expect(await second.asksToRead()).toBe(true);
});

it("#4249: a chat someone else renamed asks before a read, also once the owner named it again after a run was told", async () => {
  const s = await setup();
  s.grant("calendar-read");
  const { taskId, turnId } = await s.chat();
  s.commit("task.rename", { taskId, title: "Harbour" }, UNKNOWN);
  // No run was told that name yet.
  s.commit("task.rename", { taskId, title: "Tide" }, OWNERS);
  const there = await s.next({ taskId, turnId });
  s.commit("turn.hand", { turnId: there.turnId });
  expect(await there.asksToRead()).toBe(false);
  s.commit("task.rename", { taskId, title: "Harbour" }, UNKNOWN);
  expect(await there.asksToRead()).toBe(true);
  const later = await s.next(there);
  s.commit("turn.hand", { turnId: later.turnId });
  s.commit("task.rename", { taskId, title: "Tide" }, OWNERS);
  expect(await later.asksToRead()).toBe(true);
});

it("#4249: a routine is known to be the owner's only when its name and its message both are", async () => {
  const s = await setup();
  s.grant("calendar-read");
  const ran = async (checkInId: string) => {
    const run = await s.from(s.commit("checkin.run", { checkInId }, OWNERS));
    const asks = await run.asksToRead();
    s.end(run.turnId);
    return asks;
  };
  const change = (checkInId: string, words: Frame, from: From) =>
    s.commit("checkin.update", { checkInId, ...words }, from);
  const mine = routineOf(s, OWNERS);
  expect(await ran(mine)).toBe(false);
  change(mine, { name: "Morning tide" }, OWNERS);
  expect(await ran(mine)).toBe(false);
  // Someone else's name for it, though its message stays the owner's.
  change(mine, { name: "Harbour" }, UNKNOWN);
  expect(await ran(mine)).toBe(true);
  // New words for the message leave that name, and a new name leaves someone else's message.
  change(mine, { text: "Look at the tide" }, OWNERS);
  expect(await ran(mine)).toBe(true);
  const theirs = routineOf(s, UNKNOWN);
  change(theirs, { name: "Tide" }, OWNERS);
  expect(await ran(theirs)).toBe(true);
  for (const each of [mine, theirs]) {
    change(each, { name: "My tide", text: "Look at the tide again" }, OWNERS);
    expect(await ran(each)).toBe(false);
  }
});

it("#4249: a bot that paused a routine someone else named was given that name, so its chat's reads ask", async () => {
  const s = await setup();
  s.grant("calendar-read");
  const [mine, theirs] = [routineOf(s, OWNERS), routineOf(s, UNKNOWN, "Harbour")];
  const there = await s.chat();
  for (const [routine_id, asks] of [
    [mine, false],
    [theirs, true],
  ] as const) {
    await there.asksTo("pause_routine", { routine_id });
    expect(await there.asksToRead()).toBe(asks);
  }
});

/** What a bot puts in a routine's place, and the line in its chat that says so. */
const changedByBot = (s: Setup, { taskId }: { taskId: string }, checkInId: string) => {
  const change = { botId: BOT, taskId, checkInId, change: "message", text: "Look west" };
  const { events } = s.commit("checkin.bot.change", change);
  return String(events.find(({ kind }) => kind === "message.sent")!.payload.messageId);
};

it("#4249: Undo of a bot's change of a routine puts back whether its words were known to be the owner's", async () => {
  const s = await setup();
  s.grant("calendar-read");
  const there = await s.chat();
  const { taskId, turnId } = await s.chat(UNKNOWN);
  const schedule = { kind: "every", ms: 3_600_000, anchor: 0 };
  const bots = { botId: BOT, name: "Harbour", text: "Look", schedule, target: "new-task" };
  const theirs = s.commit("checkin.schedule", { ...bots, taskId, turnId }).receipt.made[0]!;
  // From the owner, though someone else's words are behind it.
  s.db
    .prepare("UPDATE check_ins SET person_id = ?, unproven = 1 WHERE id = ?")
    .run(localPerson(s.db), theirs);
  for (const [checkInId, asks] of [
    [routineOf(s, OWNERS), false],
    [theirs, true],
  ] as const) {
    s.commit("checkin.line.undo", { messageId: changedByBot(s, there, checkInId) }, OWNERS);
    const ran = await s.from(s.commit("checkin.run", { checkInId }, OWNERS));
    expect(await ran.asksToRead()).toBe(asks);
    s.end(ran.turnId);
  }
});

it("#4249: Undo of a bot's change from before the update leaves a routine whose words aren't known to be the owner's", async () => {
  const s = await setup();
  s.grant("calendar-read");
  const there = await s.chat();
  const checkInId = routineOf(s, OWNERS);
  const messageId = changedByBot(s, there, checkInId);
  const kept = s.db.prepare("SELECT undo_json FROM check_ins WHERE id = ?").get(checkInId)!;
  const undo = JSON.parse(String(kept.undo_json));
  expect(undo.speaker).toMatchObject({ owner: true, unproven: false });
  delete undo.speaker.unproven;
  s.db
    .prepare("UPDATE check_ins SET undo_json = ? WHERE id = ?")
    .run(JSON.stringify(undo), checkInId);
  s.commit("checkin.line.undo", { messageId }, OWNERS);
  const ran = await s.from(s.commit("checkin.run", { checkInId }, OWNERS));
  expect(await ran.asksToRead()).toBe(true);
});

/** A routine of the other bot's, not known to be the owner's, which `there` reads the name of. */
const readsOthers = async (s: Setup, there: Awaited<ReturnType<Setup["chat"]>>, botId = BOT) => {
  const schedule = { kind: "every", ms: 3_600_000, anchor: 0 };
  const routine = { botId, name: "Harbour", text: "Look", schedule, target: "new-task" };
  s.commit("checkin.create", routine, UNKNOWN);
  expect((await there.call("list_routines")).text).toContain("Harbour");
};

it.each([
  ["holds the owner's words alone", false, () => {}],
  [
    "holds a message not known to be the owner's",
    true,
    (s: Setup, { taskId }: { taskId: string }) => s.join(taskId, UNKNOWN),
  ],
  [
    "read words not known to be the owner's",
    true,
    (s: Setup, other: Awaited<ReturnType<Setup["chat"]>>) => readsOthers(s, other, "bot-2"),
  ],
] as const)(
  "#4249: a reply a call waited for, from a bot whose chat %s, makes that chat's reads ask: %s",
  async (_, asks, hear) => {
    const s = await setup();
    s.grant("calendar-read");
    const there = await s.chat();
    const other = await s.start(there, "bot-2");
    await hear(s, other);
    const reply = { messageId: randomUUID(), text: "Here.", whole: true };
    s.commit("turn.message", { turnId: other.turnId, ...reply });
    s.end(other.turnId);
    s.commit("handoff.replied", { taskId: other.taskId });
    expect(await there.asksToRead()).toBe(asks);
    expect(await (await s.next(there)).asksToRead()).toBe(asks);
  },
);

it("#4249: a file that comes back from a task whose run read words not known to be the owner's makes reads ask", async () => {
  const s = await setup();
  s.grant("calendar-read");
  for (const unknown of [false, true]) {
    const there = await s.chat();
    const startedBy = { botId: BOT, taskId: there.taskId, turnId: there.turnId };
    const task = { botId: BOT, text: "Plan", handoff: "here" };
    const start = { ...task, startedBy: { ...startedBy, tool: "start_task" } };
    const other = await s.from(s.commit("task.start", start));
    if (unknown) await readsOthers(s, other);
    const file = { name: "plan.txt", type: "text/plain", size: 4, hash: "0".repeat(64) };
    s.commit("file.send", { taskId: other.taskId, ...file });
    s.end(other.turnId);
    const back = s.record.snapshot(there.taskId).messages.filter(({ file: sent }) => sent);
    expect(back).toHaveLength(1);
    expect(await there.asksToRead()).toBe(unknown);
  }
});

it("#4249: a brief routine's run handed a list with words not known to be the owner's asks before a read", async () => {
  for (const [from, asks] of [
    [OWNERS, false],
    [UNKNOWN, true],
  ] as const) {
    const s = await setup();
    s.grant("calendar-read");
    const work = await s.chat(from);
    s.end(work.turnId);
    const schedule = { kind: "once", at: 86_400_000 };
    const routine = { botId: BOT, name: "Morning", text: "Plan", target: "new-task", schedule };
    const checkInId = s.commit("checkin.create", routine, OWNERS).receipt.made[0]!;
    const brief = { purpose: "brief", reads: [{ kind: "overnight" }] };
    const deliver = { chat: true, phone: false };
    s.commit("checkin.update", { checkInId, ...brief, name: "Day", text: "Go", deliver }, OWNERS);
    const ran = await s.from(s.commit("checkin.run", { checkInId }, OWNERS));
    const ids = { botId: BOT, taskId: ran.taskId, turnId: ran.turnId, asksChanges: true };
    freezeBrief(s.record, ids, (given) => s.commit("brief.hand", given));
    const handed = s.record.view((state) => state.briefHandoff(ran.turnId));
    expect(JSON.stringify(handed?.sources)).toContain(work.taskId);
    expect(await ran.asksToRead()).toBe(asks);
  }
});

it("#4249: a read asks where nobody this engine knows connected the account", async () => {
  const s = await setup();
  s.grant("calendar-read");
  s.db.exec("UPDATE connections SET connected_by = 'else'");
  expect(await (await s.chat(UNKNOWN)).asksToRead()).toBe(true);
  expect(await (await s.chat()).asksToRead()).toBe(true);
});

/** A chat of the bot's with a message from Slack. */
const slackChat = (s: Setup) => {
  const message = { botId: BOT, person: localPerson(s.db), text: "Hello", via: "slack" };
  const { events } = s.commit("chat.message", { ...message, waits: false });
  return String(events.find(({ kind }) => kind === "message.sent")!.taskId);
};

it("#4249: a chat with words from Slack is not the owner's alone, and an account is refused there with no card", async () => {
  const s = await setup();
  s.grant("calendar-read");
  const taskId = slackChat(s);
  const allFrom = (id: string) => s.record.view((state) => state.allFrom(id, state.ownerPerson()!));
  expect(allFrom(taskId)).toBe(false);
  expect(allFrom((await s.chat()).taskId)).toBe(true);
  s.begin(s.record.view((state) => state.activeTurns(taskId))[0]!.id);
  const { call, cards } = await s.session(taskId);
  expect((await call("read_calendar")).refused).toBe(true);
  expect(cards()).toEqual([]);
});

it("#5717: a read asks in a chat brought over whose old messages nobody is known to have written", async () => {
  const s = await setup();
  s.grant("calendar-read");
  expect(await (await s.chat()).asksToRead()).toBe(false);
  const taskId = taskIdOf(s.commit("task.create", { botId: BOT, title: "" }, OWNERS));
  const bring = s.db.prepare(`INSERT INTO messages (id, task_id, role, text, status, created_at,
    ordinal, source, line_json) VALUES (?, ?, ?, ?, 'whole', 0, ?, ?, ?)`);
  bring.run("old-1", taskId, "person", "What's on today?", -3, "openclaw:pebble:m1", null);
  bring.run("old-2", taskId, "bot", "Two meetings.", -2, "openclaw:pebble:m2", null);
  const line = JSON.stringify({ kind: "fresh-start", product: "openclaw", at: 0, goesOn: true });
  bring.run("line", taskId, "system", "Brought over", -1, "import-line:openclaw:i1", line);
  const messageId = s.send(taskId);
  // The bot isn't given the old words with the first message, but can read them.
  const given = { taskId, before: messageId, timeZone: "UTC", readTask: true };
  expect(taskHandoff(s.record, given)).toBeUndefined();
  const first = await s.started(messageId);
  expect(await first.asksToRead()).toBe(true);
  expect(await (await s.next(first)).asksToRead()).toBe(true);
});

it("#2531: a moved chat still knows who wrote each message once its bot works here", async () => {
  const s = await setup();
  const there = await otherComputer();
  for (const [title, set] of [
    ["mine"],
    ["slack", "via = 'slack'"],
    ["someone", "person_id = 'several'"],
    ["routine", "check_in_id = 'gone', by_client = 0"],
    ["others", "from_bot = 'gone', by_client = 0, person_id = 'several'"],
  ] as const)
    there.say(there.chat(title), "Hello", set);
  const { botId, chatOf } = await moveTo(s, there);
  s.db.prepare(HERE).run(botId);
  s.grant("calendar-read", "allow", DESK, botId);
  const reads: Frame = {};
  for (const title of ["mine", "slack", "someone", "routine", "others"]) {
    const { call, card, answer } = await s.started(s.send(chatOf(title)));
    const opened = card();
    const reply = call("read_calendar");
    const requestId = await Promise.race([opened, reply.then(() => undefined)]);
    if (requestId !== undefined) answer(requestId, "allow_once");
    reads[title] = (await reply).refused ? "refused" : requestId ? "asked" : "read";
  }
  const asked = { mine: "asked", routine: "asked" };
  expect(reads).toEqual({ ...asked, slack: "refused", someone: "refused", others: "refused" });
});

it("#2531: a moved chat whose computer doesn't say who wrote it keeps that it isn't known", async () => {
  const s = await setup();
  const there = await otherComputer();
  there.say(there.chat("mine"));
  const { botId, chatOf } = await moveTo(s, there, "MacBook", (body) => {
    for (const entry of (body.entries as Frame[] | undefined) ?? []) delete entry.by;
  });
  s.db.prepare(HERE).run(botId);
  s.grant("calendar-read", "allow", DESK, botId);
  const { call, cards } = await s.started(s.send(chatOf("mine")));
  expect(await call("read_calendar")).toEqual({
    refused: true,
    text: "Not everything said in this task is known to be from the person who connected the Google accounts you have access to, so you may not read Calendar here. They can ask you in a new chat with you.",
  });
  expect(cards()).toEqual([]);
  const other = taskIdOf(s.commit("task.create", { botId, title: "" }, OWNERS));
  expect(await (await s.started(s.send(other))).asksToRead()).toBe(false);
});

it("#4249: a chat whose run read words from Slack before the update asks before a read", async () => {
  const s = await setup();
  s.grant("calendar-read");
  const there = await s.chat();
  s.db.prepare("UPDATE turns SET read_service = 1 WHERE id = ?").run(there.turnId);
  expect(await (await s.next(there)).asksToRead()).toBe(true);
});

/** What a call can hand over once its turn is over, by its tool and input. */
const LATE: [string, (s: Setup) => Promise<Frame> | Frame][] = [
  ["read_task", async (s) => ({ task_id: (await s.chat(UNKNOWN)).taskId })],
  [
    "list_tasks",
    async (s) => {
      const { taskId } = await s.chat();
      s.commit("task.rename", { taskId, title: "Harbour" }, UNKNOWN);
      return {};
    },
  ],
  ["list_routines", (s) => (routineOf(s, UNKNOWN, "Harbour"), {})],
];

it.each(LATE)(
  "#4249: what %s gives once its turn is over counts in the chat's next runs",
  async (tool, prepare) => {
    const s = await setup();
    s.grant("calendar-read");
    const input = await prepare(s);
    const there = await s.chat();
    s.end(there.turnId);
    expect(await there.call(tool, input)).toMatchObject({ refused: false });
    expect(await (await s.next(there)).asksToRead()).toBe(true);
  },
);

it("#4249: words from Slack are not given to a call once its turn is over, so its chat's next run reads with no card", async () => {
  const s = await setup();
  s.grant("calendar-read");
  const there = await s.chat();
  s.end(there.turnId);
  const read = await there.call("read_task", { task_id: slackChat(s) });
  expect(read).toMatchObject({ refused: true });
  expect(await (await s.next(there)).asksToRead()).toBe(false);
});

it("#4249: each tool is known to hand over names or words of the record, or not to", () => {
  const routines = ["pause", "resume", "remove"].map((what) => `${what}_routine`);
  const changes = ["change_routine_schedule", "change_routine_message"];
  // Each keeps whose they are with the turn (`TurnReads`).
  const kept = ["read_task", "list_tasks", "list_routines", "start_brief", ...routines, ...changes];
  // What comes back to these is a message, a reply or an answer, kept with who it is from.
  const answered = ["ask_question", "message_bot", "start_task"];
  const none = [
    ...["rename_bot", "set_bot_picture", "send_file", "preview_page", "render_page"],
    ...["message_task", "schedule_check_in", "make_bot", "publish_brief", "propose_brief"],
    ...["remember", "forget", "replace_memory", "set_job", "set_instructions", "set_asking"],
    "remove_skill",
    ...["set_effort", "set_fast_mode", "set_run_limit", "set_week_limit"],
    ...["set_messages_from", "set_reads_about_you", "ask_again", "ask_before_each_use"],
    ...["check_bot", "list_subscriptions", "set_bot_model", "read_usage"],
    ...["add_subscription", "refresh_models", "install_agent", "sign_in_agent"],
    ...["set_new_bots_start", "rename_subscription", "remove_subscription", "set_run_time_limit"],
    "copy_bot",
    "delete_bot",
    "put_back_bot",
    ...["list_devices", "rename_device", "remove_device", "turn_sharing_off", "invite_someone"],
    ...["check_for_update", "update_clawtrate", "cancel_update"],
    ...["list_computers", "connect_computer_again", "rename_computer", "add_computer"],
    "remove_computer",
    ...["read_app_settings", "change_app_setting", "check_app_update", "open_voice_settings"],
    // An app's entries only as far as they are of whoever asks (`tools/apps.ts`).
    ...["list_apps", "read_app", "read_app_records", "change_app_records"],
    ...["make_app", "revise_app"],
    ...["widget_guide", "make_widget", "update_widget"],
    // Of bots and bot teams it gives what they are set to, as a bot's own instructions are.
    ...["list_bot_teams", "propose_bot_team"],
  ];
  expect(TOOLS.map(({ name }) => name).sort()).toEqual([...kept, ...answered, ...none].sort());
});

it.each([
  ["the owner's words alone", false],
  ["words not known to be the person's too", true],
])("#4249: a run tried again whose chat holds %s asks before a read: %s", async (_, asks) => {
  const s = await setup();
  s.grant("calendar-read");
  const { taskId, turnId } = await s.chat();
  if (asks) s.join(taskId, UNKNOWN);
  s.end(turnId, { status: "failed", failureKind: "usage-limit", resetsAt: 9_000 });
  s.commit("turn.retry.schedule", { turnId }, OWNERS);
  s.commit("turn.retry", { turnId });
  const again = s.record.view((state) => state.activeTurns(taskId)).find((each) => each.retryOf)!;
  expect(again.retryOf).toBe(turnId);
  s.begin(again.id);
  expect(await (await s.session(taskId)).asksToRead()).toBe(asks);
});

it("#4249: the owner's own routine reads with no card", async () => {
  const s = await setup();
  s.grant("calendar-read");
  const schedule = { kind: "once", at: 86_400_000 };
  const routine = { botId: BOT, name: "Morning", text: "Plan the day", schedule };
  const checkInId = s.commit("checkin.create", routine, OWNERS).receipt.made[0]!;
  const ran = await s.from(s.commit("checkin.run", { checkInId }, OWNERS));
  expect(await ran.asksToRead()).toBe(false);
});

it("#4249: a read whose account is connected again meanwhile gives nothing of the first, and the next has no card", async () => {
  const s = await setup();
  s.grant("read");
  const { call, cards } = await s.chat();
  s.fake.beforeApi = async () => {
    s.fake.beforeApi = async () => {};
    await s.signIn(DESK, s.idOf(DESK));
  };
  const read = await call("read_gmail");
  expect(read).toEqual({
    refused: true,
    text: `${DESK} was connected again while this ran, so Clawtrate held back the result. Try again.`,
  });
  expect((await call("read_gmail")).text).toContain("Harbour lunch");
  expect(cards()).toEqual([]);
});

/** How a bot is set, and whether its session asks before changes. */
const EITHER_WAY = [
  ["asks before changes", true],
  ["has Full access", false],
] as const;

it.each(EITHER_WAY)(
  "#4249: once a second person joined the engine, each read of a bot that %s asks and the account says so, until they are removed",
  async (_, asks) => {
    const s = await setup();
    if (!asks) s.fullAccess();
    s.grant("calendar-read");
    s.grant("read");
    const saysSo = () => s.record.shell().connections!.map(({ readsAsk }) => readsAsk === true);
    let there = await s.chat(OWNERS, asks);
    expect(await there.asksToRead()).toBe(false);
    expect(saysSo()).toEqual([false, false]);
    addPerson(s.db);
    expect(await there.asksToRead()).toBe(true);
    expect(await there.asksToRead()).toBe(true);
    expect(await there.asksTo("read_gmail")).toBe(true);
    expect(saysSo()).toEqual([true, true]);
    there = await s.next(there, asks);
    expect(await there.asksToRead()).toBe(true);
    s.db.exec("UPDATE people SET removed_at = 1");
    expect(await there.asksToRead()).toBe(false);
    expect(saysSo()).toEqual([false, false]);
  },
);

it("#4249: on an engine several people use, a read of a bot with Full access reaches Google only after the yes", async () => {
  const s = await setup();
  s.fullAccess();
  addPerson(s.db);
  s.grant("calendar-read");
  const { call, card, answer } = await s.chat(OWNERS, false);
  for (const option of ["decline", "allow_once"]) {
    const opened = card();
    const read = call("read_calendar");
    const requestId = await opened;
    expect(s.fake.api).toEqual([]);
    answer(requestId, option);
    expect((await read).refused).toBe(option === "decline");
  }
  expect(s.fake.api).toHaveLength(1);
});

it.each(EITHER_WAY)(
  "#4249: a read under way when a second person joins the engine gives nothing, and the next asks, for a bot that %s",
  async (_, asks) => {
    const s = await setup();
    if (!asks) s.fullAccess();
    s.grant("calendar-read");
    const { call, cards, asksToRead } = await s.chat(OWNERS, asks);
    s.fake.beforeApi = async () => {
      s.fake.beforeApi = async () => {};
      addPerson(s.db);
    };
    expect(await call("read_calendar")).toEqual({
      refused: true,
      text: "Several people use this engine now, so the person decides whether you read Calendar here. Clawtrate held back the result. Try again, and it asks them.",
    });
    expect(cards()).toEqual([]);
    expect(s.history()).toEqual([["calendar-read", "blocked"]]);
    expect(await asksToRead()).toBe(true);
  },
);

it.each(EITHER_WAY.flatMap(([how, asks]) => READS.map((read) => ({ ...read, how, asks }))))(
  "#4249: $tool of a bot that $how sends Google nothing once a second person joined before its request",
  async ({ tool, capability, asks }) => {
    const s = await setup();
    if (!asks) s.fullAccess();
    s.grant(capability);
    const { call, cards, asksTo } = await s.chat(OWNERS, asks);
    const { get } = s.google.keychain;
    s.google.keychain.get = async (id) => {
      s.google.keychain.get = get;
      addPerson(s.db);
      return get(id);
    };
    expect((await call(tool)).refused).toBe(true);
    expect(s.google.keychain.get).toBe(get);
    expect(s.fake.api).toEqual([]);
    expect(cards()).toEqual([]);
    expect(s.history()).toEqual([[capability, "blocked"]]);
    expect(await asksTo(tool)).toBe(true);
  },
);

it("#4249: with a team, a read is refused with no card once someone else wrote in the chat", async () => {
  const s = await setup();
  addPerson(s.db);
  s.grant("calendar-read");
  const { taskId, call, cards, asksToRead } = await s.chat();
  expect(await asksToRead()).toBe(true);
  s.send(taskId, SAMS);
  expect(await call("read_calendar")).toEqual({
    refused: true,
    text: "Not everything said in this task is known to be from the person who connected the Google accounts you have access to, so you may not read Calendar here. They can ask you in a new chat with you.",
  });
  expect(cards()).toHaveLength(1);
  expect(s.history()).toEqual([
    ["calendar-read", "ok"],
    ["calendar-read", "blocked"],
  ]);
});

it("#4249: with a team, a run that read someone else's chat is refused a draft with no card", async () => {
  const s = await setup();
  addPerson(s.db);
  s.grant("draft");
  const sams = taskIdOf(createTask(s.record, randomUUID(), 4000));
  s.send(sams, SAMS);
  const { call, cards } = await s.chat();
  expect(await call("read_task", { task_id: sams })).toMatchObject({ refused: false });
  expect(await call("save_gmail_draft", DRAFT)).toEqual({
    refused: true,
    text: "This run read a chat sam wrote in, so it can't use the owner's connected accounts. The next message can.",
  });
  expect(cards()).toEqual([]);
  expect(s.history()).toEqual([["draft", "blocked"]]);
});

it("#4249: a switch turned off after the read began stops the next request to Google", async () => {
  const s = await setup();
  s.grant("read");
  const { call, cards } = await s.chat();
  s.fake.beforeApi = async () => {
    s.fake.beforeApi = async () => {};
    s.grant("read", "off");
  };
  const read = await call("read_gmail");
  expect(read.refused).toBe(true);
  expect(read.text).not.toContain("Harbour lunch");
  expect(s.fake.api).toHaveLength(1);
  expect(cards()).toEqual([]);
  expect(s.history()).toEqual([["read", "blocked"]]);
});

it("#4249: a bot's rule against a Google tool wins over a switch that is on", async () => {
  const s = await setup();
  s.grant("calendar-read");
  s.commit("bot.update", { botId: BOT, rules: { deny: ["mcp__clawtrate__read_calendar"] } });
  s.db.exec("UPDATE bots SET pending = 0, bot_sequence = 0, grant_since = 0");
  const { call, cards } = await s.chat();
  expect(await call("read_calendar")).toEqual({
    refused: true,
    text: "Not allowed for this bot: using clawtrate's read_calendar.",
  });
  expect(cards()).toEqual([]);
  expect(s.fake.api).toEqual([]);
  expect(s.history()).toEqual([["calendar-read", "blocked"]]);
});

it.each(ALL)(
  "#8650: $tool without access leaves one bot card and no approval or Google call",
  async ({ tool, input }) => {
    const s = await setup();
    const { taskId, call, cards } = await s.chat();
    for (const address of [NOBODY, DESK])
      expect((await call(tool, input, address)).refused).toBe(true);
    const notices = s.record
      .snapshot(taskId)
      .messages.filter((m) => m.line?.kind === "google-access");
    expect(notices.map((m) => m.line)).toEqual([
      {
        kind: "google-access",
        botId: BOT,
        botSequence: s.record.view((state) => state.bot(BOT)!.botSequence),
      },
    ]);
    expect(notices[0]!.text).not.toContain("@");
    expect(cards()).toEqual([]);
    expect(s.fake.api).toEqual([]);
  },
);

it("#9106: a bot asked to connect Google shows the card to choose an account, and gives itself nothing", async () => {
  const s = await setup(writingFrom({ phone: false }));
  const chat = await s.chat();
  const accessCards = (taskId: string) =>
    s.record.snapshot(taskId).messages.filter((m) => m.line?.kind === "google-access");
  const shown = await chat.call("connect_google");
  expect(shown.refused).toBe(false);
  expect(shown.text).toContain("press Choose account there");
  expect(shown.text).toContain("You may use no Google account now.");
  // Asked again in the run, and a read that is refused after it, leave the one card.
  expect((await chat.call("connect_google")).refused).toBe(false);
  const read = await chat.call("read_calendar");
  expect(read.refused).toBe(true);
  expect(read.text).toContain("press Choose account there");
  expect(accessCards(chat.taskId)).toHaveLength(1);
  expect(chat.cards()).toEqual([]);
  expect(s.fake.api).toEqual([]);

  // With some access already, it says what the bot may do, never where.
  s.grant("calendar-read");
  const more = await (await s.next(chat)).call("connect_google");
  expect(more.text).toContain("You may already read Calendar.");
  expect(more.text).not.toContain("@");
  expect(accessCards(chat.taskId)).toHaveLength(2);
});

it("#9106: on an iPhone, and where the engine can't tell the app, the bot says the account is chosen on the Mac", async () => {
  for (const [apps, words] of [
    [writingFrom({ phone: true }), ACCESS_CARD.phone],
    [{}, ACCESS_CARD.unknown],
  ] as const) {
    const s = await setup(apps);
    const { call } = await s.chat();
    const shown = await call("connect_google");
    expect(shown.text).toMatch(/in Clawtrate on their Mac/);
    expect(shown.text).toContain(words);
    expect(shown.text).not.toContain("they press");
    expect((await call("read_gmail")).text).toContain(words);
  }
});

it("#9106: asked by anyone but the owner, the bot says that the owner gives this, and names no button", async () => {
  const [team, alone] = [
    await setup(writingFrom({ phone: false })),
    await setup(writingFrom({ phone: false })),
  ];
  addPerson(team.db);
  const joined = await alone.chat();
  alone.join(joined.taskId, UNKNOWN);
  for (const { call } of [await team.chat(SAMS), await team.chat(UNKNOWN), joined]) {
    const shown = await call("connect_google");
    expect(shown).toEqual({
      refused: false,
      text: "Only the owner can give this, on their own device. Say so in one sentence. Nothing is connected or changed.",
    });
    const read = await call("read_gmail");
    expect(read.refused).toBe(true);
    expect(read.text).not.toContain("Choose account");
  }
});

it("#9106: a run no person began shows no Google card, and the bot is told what to say", async () => {
  const s = await setup();
  const own = await s.start(await s.chat());
  const none = await own.call("connect_google");
  expect(none.refused).toBe(true);
  expect(none.text).toContain("Nothing was shown.");
  expect((await own.call("read_gmail")).text).not.toContain("Choose account");
  expect(
    s.record.snapshot(own.taskId).messages.filter((m) => m.line?.kind === "google-access"),
  ).toEqual([]);
});

it.each(ALL)(
  "#4249: $tool with no access is refused with no card, and says only where the bot may use it",
  async ({ tool, capability, what, input }) => {
    const s = await setup();
    const { call, cards } = await s.chat();
    // Nowhere yet, whether the address it names is connected or a guess.
    for (const address of [DESK, NOBODY]) {
      const none = await call(tool, input, address);
      expect(none.refused).toBe(true);
      expect(none.text).toContain(`No Google account lets you ${what}.`);
      expect(none.text).toContain("Only the owner can");
      for (const each of [DESK, CLUB, NOBODY]) expect(none.text).not.toContain(each);
    }
    s.grant(capability, capability === "send" ? "ask" : "allow", CLUB);
    for (const address of [DESK, NOBODY]) {
      const elsewhere = await call(tool, input, address);
      expect(elsewhere.refused).toBe(true);
      expect(elsewhere.text).toContain(CLUB);
      for (const each of [DESK, NOBODY]) expect(elsewhere.text).not.toContain(each);
    }
    expect(cards()).toEqual([]);
    expect(s.fake.api).toEqual([]);
    // The same refused again is one line.
    expect(s.history()).toEqual([[capability, "blocked"]]);
    // Each guess is listed too, and what the bot guessed is kept nowhere.
    expect(s.guesses()).toEqual([
      [BOT, capability, "blocked"],
      [BOT, capability, "blocked"],
    ]);
    expect(JSON.stringify(s.db.prepare("SELECT * FROM unknown_account_log").all())).not.toContain(
      NOBODY,
    );
  },
);

it.each(ALL)(
  "#8634: $tool names the permission boundary without sending the person to Settings",
  async ({ tool, input, capability }) => {
    const s = await setup();
    const { call, cards } = await s.chat();
    const result = await call(tool, input, DESK);
    expect(result.refused).toBe(true);
    expect(result.text).toContain(
      capability === "send"
        ? "Only the owner can let this bot ask to send. Each email needs approval."
        : "Only the owner can give this bot access.",
    );
    expect(result.text).not.toContain("Settings");
    expect(cards()).toEqual([]);
    expect(s.fake.api).toEqual([]);
  },
);

/** A call that leaves the account out. */
const UNNAMED = { account: undefined };
const modeOf = (capability: string) => (capability === "send" ? "ask" : "allow");

it.each(ALL)(
  "#5135: $tool that names no account uses the one open to the bot, and its card and Activity name it",
  async ({ tool, capability, input }) => {
    const s = await setup();
    s.grant(capability, modeOf(capability), CLUB);
    // The stand-in answers for the account that signed in last: club.
    const { call, card, cards, answer } = await s.chat();
    const asks = capability === "draft" || capability === "send";
    const opened = asks ? card() : undefined;
    const reply = call(tool, { ...input, ...UNNAMED });
    if (opened !== undefined) {
      const requestId = await opened;
      const { prompt, action } = cards()[0]!;
      if (capability === "send") {
        expect(action).toMatchObject({ mail: { from: CLUB, ...DRAFT } });
        // Sent only for whoever the engine saw approve it, as over the owner's own socket.
        s.record.pendingMail.get(requestId)!.approvedBy = "owner";
        answer(requestId, "send", action!.mail!.digest);
      } else {
        expect(prompt).toBe(`Save gmail draft: ${CLUB}`);
        answer(requestId, "allow_once");
      }
    }
    const done = await reply;
    expect(done.refused).toBe(false);
    expect(done.text).toContain(CLUB);
    expect(s.fake.sent).toHaveLength(capability === "send" ? 1 : 0);
    expect(cards()).toHaveLength(asks ? 1 : 0);
    expect(s.history(CLUB)).toEqual([[capability, "ok"]]);
    expect(s.history()).toEqual([]);
    expect(s.guesses()).toEqual([]);
  },
);

it.each(ALL)(
  "#5135: $tool that names no account is told which to name when several are open, and uses none of them",
  async ({ tool, capability, input }) => {
    const s = await setup();
    for (const address of [DESK, CLUB]) s.grant(capability, modeOf(capability), address);
    const { call, cards } = await s.chat();
    const which = await call(tool, { ...input, ...UNNAMED });
    expect(which.refused).toBe(true);
    expect(which.text).toMatch(/^Name the Google account by its address\./);
    for (const each of [DESK, CLUB]) expect(which.text).toContain(each);
    expect(cards()).toEqual([]);
    expect(s.fake.api).toEqual([]);
    expect(s.fake.sent).toHaveLength(0);
    // It was asked which, and refused neither.
    expect([s.history(), s.history(CLUB), s.guesses()]).toEqual([[], [], []]);
  },
);

it.each(READS)(
  "#5135: $tool that names one of several accounts open to the bot uses that one",
  async ({ tool, capability }) => {
    const s = await setup();
    for (const address of [DESK, CLUB]) s.grant(capability, "allow", address);
    const { call } = await s.chat();
    // The stand-in answers for the account that signed in last: club.
    expect(await call(tool, {}, CLUB)).toMatchObject({ refused: false });
    expect([s.history(), s.history(CLUB)]).toEqual([[], [[capability, "ok"]]]);
  },
);

it.each(ALL)(
  "#5135: $tool that names no account, with none open to the bot, is told only that, and Activity lists it",
  async ({ tool, capability, what, input }) => {
    const s = await setup();
    // Another bot's access is nothing to this one.
    s.grant(capability, modeOf(capability), DESK, "bot-2");
    const { call, cards } = await s.chat();
    const none = await call(tool, { ...input, ...UNNAMED });
    expect(none).toEqual({
      refused: true,
      text: expect.stringMatching(new RegExp(`^No Google account lets you ${what}\\.`)),
    });
    for (const each of [DESK, CLUB]) expect(none.text).not.toContain(each);
    expect(cards()).toEqual([]);
    expect(s.fake.api).toEqual([]);
    for (const each of [DESK, CLUB]) expect(s.history(each)).toEqual([[capability, "blocked"]]);
    // With no account connected, it is a try on one that isn't.
    s.db.exec("UPDATE connections SET state = 'disconnected'");
    expect((await call(tool, { ...input, ...UNNAMED })).refused).toBe(true);
    expect(s.guesses()).toEqual([[BOT, capability, "blocked"]]);
  },
);

it.each(READS)(
  "#5135: $tool that names no account uses the one open to the bot, beside one whose access no longer counts",
  async ({ tool, capability }) => {
    const s = await setup();
    s.grant(capability);
    const { call } = await s.chat();
    // The bot was set up again since.
    s.db.exec("UPDATE bots SET grant_since = (SELECT MAX(since) + 1 FROM connection_grants)");
    s.grant(capability, "allow", CLUB);
    expect(await call(tool, UNNAMED)).toMatchObject({ refused: false });
    expect([s.history(), s.history(CLUB)]).toEqual([[], [[capability, "ok"]]]);
  },
);

it("#5135: a draft that names no account is for the one with drafts on, beside one with only Send on", async () => {
  const s = await setup();
  s.grant("send", "ask", DESK);
  s.grant("draft", "allow", CLUB);
  const { call, card, cards, answer } = await s.chat();
  const opened = card();
  const reply = call("save_gmail_draft", { ...DRAFT, ...UNNAMED });
  answer(await opened, "allow_once");
  expect(await reply).toMatchObject({ refused: false });
  expect(cards()[0]).toMatchObject({ prompt: `Save gmail draft: ${CLUB}` });
  // One a rule refuses was a try there alone too.
  s.commit("bot.update", { botId: BOT, rules: { deny: ["mcp__clawtrate__save_gmail_draft"] } });
  s.db.exec("UPDATE bots SET pending = 0, bot_sequence = 0, grant_since = 0");
  expect((await call("save_gmail_draft", { ...DRAFT, ...UNNAMED })).refused).toBe(true);
  expect(s.history()).toEqual([]);
  expect(s.history(CLUB)).toEqual([
    ["draft", "ok"],
    ["draft", "blocked"],
  ]);
});

it("#5135: a call that names no account and that a rule refuses, with none open, is in Activity only where the bot has access", async () => {
  const s = await setup();
  s.grant("calendar-read");
  s.commit("bot.update", { botId: BOT, rules: { deny: ["mcp__clawtrate__read_calendar"] } });
  const { call } = await s.chat();
  // The bot was set up again since, so what it had on desk no longer counts.
  s.db.exec("UPDATE bots SET grant_since = (SELECT MAX(since) + 1 FROM connection_grants)");
  expect((await call("read_calendar", UNNAMED)).text).toMatch(/^Not allowed for this bot/);
  expect(s.history()).toEqual([["calendar-read", "blocked"]]);
  expect([s.history(CLUB), s.guesses()]).toEqual([[], []]);
});

it("#5135: with a team, a run that was only told which account to name can still read someone else's chat", async () => {
  const s = await setup();
  addPerson(s.db);
  for (const address of [DESK, CLUB]) s.grant("calendar-read", "allow", address);
  const sams = taskIdOf(createTask(s.record, randomUUID(), 4000));
  s.send(sams, SAMS);
  const { call } = await s.chat();
  expect((await call("read_calendar", UNNAMED)).text).toContain(DESK);
  expect(await call("read_task", { task_id: sams })).toMatchObject({ refused: false });
});

it("#5135: with a team, a run that read someone else's chat is told no address, whether it names no account or a wrong one", async () => {
  const s = await setup();
  addPerson(s.db);
  for (const address of [DESK, CLUB]) s.grant("calendar-read", "allow", address);
  const sams = taskIdOf(createTask(s.record, randomUUID(), 4000));
  s.send(sams, SAMS);
  const { call } = await s.chat();
  expect(await call("read_task", { task_id: sams })).toMatchObject({ refused: false });
  const refused = {
    refused: true,
    text: "This run read a chat sam wrote in, so it can't use the owner's connected accounts. The next message can.",
  };
  expect(await call("read_calendar", UNNAMED)).toEqual(refused);
  for (const address of [DESK, CLUB])
    expect(s.history(address)).toEqual([["calendar-read", "blocked"]]);
  expect(await call("read_calendar", {}, NOBODY)).toEqual(refused);
  expect(s.guesses()).toEqual([[BOT, "calendar-read", "blocked"]]);
});

it("#5135: a named account the bot may not use is refused, and the one open to it isn't used in its place", async () => {
  const s = await setup();
  s.grant("calendar-read", "allow", CLUB);
  const { call } = await s.chat();
  for (const address of [DESK, NOBODY])
    expect((await call("read_calendar", {}, address)).refused).toBe(true);
  expect(s.fake.api).toEqual([]);
  expect(s.history(CLUB)).toEqual([]);
});

it("#5135: a call that names no account keeps the one its card showed, whatever is open once the person answers", async () => {
  const s = await setup();
  s.grant("draft", "allow", CLUB);
  const { call, card, cards, answer } = await s.chat();
  let opened = card();
  let reply = call("save_gmail_draft", { ...DRAFT, ...UNNAMED });
  let requestId = await opened;
  // Another opens beside it: the draft still goes to the one on the card.
  s.grant("draft", "allow", DESK);
  answer(requestId, "allow_once");
  expect(await reply).toMatchObject({ refused: false, text: expect.stringContaining(CLUB) });
  expect(s.fake.drafts).toHaveLength(1);
  // The one on the card is closed, and another is the only one open: nothing moves there.
  s.grant("draft", "off", DESK);
  opened = card();
  reply = call("save_gmail_draft", { ...DRAFT, subject: "Later", ...UNNAMED });
  requestId = await opened;
  expect(cards().at(-1)).toMatchObject({ prompt: `Save gmail draft: ${CLUB}` });
  s.grant("draft", "off", CLUB);
  s.grant("draft", "allow", DESK);
  expect((await reply).refused).toBe(true);
  expect(cards().at(-1)).toMatchObject({
    id: requestId,
    status: "closed",
    action: { accessEnded: true, draft: { from: CLUB } },
  });
  expect(s.fake.drafts).toHaveLength(1);
  expect(s.history()).toEqual([]);
  expect(s.history(CLUB)).toEqual([
    ["draft", "ok"],
    ["draft", "blocked"],
  ]);
});

it("#5135: a call that names no account is told no address where the chat's words may not use one", async () => {
  const s = await setup();
  s.grant("calendar-read");
  addPerson(s.db, "sam");
  const { call, cards } = await s.chat(SAMS);
  const refused = await call("read_calendar", UNNAMED);
  expect(refused).toEqual({
    refused: true,
    text: expect.stringMatching(/^Not everything said in this task is known to be from the person/),
  });
  expect(refused.text).not.toContain(DESK);
  expect(cards()).toEqual([]);
  expect(s.fake.api).toEqual([]);
  expect(s.history()).toEqual([["calendar-read", "blocked"]]);
});

it("#5135: a call that names no account and that a rule refuses is in Activity under the account it was for", async () => {
  const s = await setup();
  s.grant("calendar-read", "allow", CLUB);
  s.commit("bot.update", { botId: BOT, rules: { deny: ["mcp__clawtrate__read_calendar"] } });
  s.db.exec("UPDATE bots SET pending = 0, bot_sequence = 0, grant_since = 0");
  const { call } = await s.chat();
  expect((await call("read_calendar", UNNAMED)).text).toMatch(/^Not allowed for this bot/);
  expect(s.history(CLUB)).toEqual([["calendar-read", "blocked"]]);
  expect([s.history(), s.guesses()]).toEqual([[], []]);
});

it.each(ALL)(
  "#4249: $tool called once the bot's turn is over is refused with no card, and Activity lists it",
  async ({ tool, capability, input }) => {
    const s = await setup();
    s.grant(capability, capability === "send" ? "ask" : "allow");
    const { turnId, call, cards } = await s.chat();
    s.end(turnId);
    expect((await call(tool, input)).refused).toBe(true);
    expect((await call(tool, input, NOBODY)).refused).toBe(true);
    expect(cards()).toEqual([]);
    expect(s.history()).toEqual([[capability, "blocked"]]);
    expect(s.guesses()).toEqual([[BOT, capability, "blocked"]]);
    expect(s.fake.api).toEqual([]);
  },
);

it("#4249: a draft asked for by a run that handed off its work is listed as refused", async () => {
  const s = await setup();
  s.grant("draft");
  const { call, cards } = await s.chat();
  const handed = await call("start_task", { message: "Plan the day", handoff: "here" });
  expect(handed).toMatchObject({ refused: false });
  expect((await call("save_gmail_draft", DRAFT)).text).toBe("This turn handed off its work.");
  expect(s.history()).toEqual([["draft", "blocked"]]);
  expect(cards()).toEqual([]);
});

it("#4249: a draft whose switch went off between the yes and the save is refused, once in Activity, and its card keeps the yes", async () => {
  const s = await setup();
  s.grant("draft");
  const { turnId, call, card, cards, passOn } = await s.chat();
  const opened = card();
  const reply = call("save_gmail_draft", DRAFT);
  const requestId = await opened;
  s.commit("request.answer", { turnId, requestId, answer: { optionId: "allow_once" } }, OWNERS);
  s.grant("draft", "off");
  passOn(requestId, "allow_once");
  expect((await reply).refused).toBe(true);
  expect(cards()).toMatchObject([{ status: "answered", answer: { optionId: "allow_once" } }]);
  expect(cards()[0]!.action).not.toHaveProperty("accessEnded");
  expect(s.fake.drafts).toHaveLength(0);
  expect(s.history()).toEqual([["draft", "blocked"]]);
});

/** Each way a bot's access to save drafts on desk ends while a card waits. */
const ENDS: Record<string, (s: Awaited<ReturnType<typeof setup>>) => unknown> = {
  "Save drafts is turned off": (s) => s.grant("draft", "off"),
  "Save drafts is set to Ask, which allows none": (s) => s.grant("draft", "ask"),
  "the bot's access to the account is removed": (s) =>
    s.commit("grant.remove", {
      connectionId: s.idOf(DESK),
      botId: BOT,
      reviewed: s.record.shell().sequence,
    }),
  "the account is disconnected": async (s) => {
    const asked = {
      connectionId: s.idOf(DESK),
      reviewed: s.record.shell().sequence,
      action: "disconnect",
    };
    const { confirmation } = (await s.engine.call("connection.disconnect.ask", asked)) as Frame;
    const { action: _action, ...confirmed } = { ...asked, confirmation, confirmed: true };
    await s.engine.call("connection.disconnect", confirmed);
  },
  "Google ends the account's sign-in": async (s) => {
    s.grant("read", "allow", DESK, "bot-2");
    const other = await s.start(await s.chat());
    s.fake.apiStatus = 401;
    s.fake.refreshStatus = 400;
    expect((await other.call("read_gmail")).refused).toBe(true);
  },
  "the bot changes to another agent": (s) =>
    s.commit("bot.update", { botId: BOT, agent: "claude" }),
};

it.each(Object.entries(ENDS))(
  "#6664: a waiting draft's card closes as %s, says so, and takes no yes again",
  async (_how, end) => {
    const s = await setup();
    s.grant("draft");
    const { taskId, turnId, call, card, cards } = await s.chat();
    const opened = card();
    const reply = call("save_gmail_draft", WHOLE);
    const requestId = await opened;
    await end(s);
    // In the record at once, before the call hears of it: nothing waits for the person any more.
    expect(cards()).toMatchObject([
      { status: "closed", answer: null, action: { accessEnded: true, draft: { from: DESK } } },
    ]);
    expect(s.record.view((state) => state.openRequests(taskId))).toEqual([]);
    expect(await reply).toEqual({ refused: true, text: ACCESS_ENDED });
    expect(ACCESS_ENDED).toContain("This call saved nothing. Only the owner can restore access.");
    const late = () =>
      s.record.commit({
        id: randomUUID(),
        kind: "request.answer",
        at: 9000,
        payload: { turnId, requestId, answer: { optionId: "allow_once" } },
        from: OWNERS,
      }).receipt;
    expect(late()).toMatchObject({ status: "refused", error: "That question is no longer open." });
    expect(cards()).toMatchObject([{ status: "closed", answer: null }]);
    expect(s.fake.drafts).toEqual([]);
    expect(s.fake.api.filter((each) => each.startsWith("POST"))).toEqual([]);
    expect(s.history().filter(([what]) => what === "draft")).toEqual([["draft", "blocked"]]);
  },
);

it("#6664: once access is back an old card still saves nothing, and a new one saves once", async () => {
  const s = await setup();
  s.grant("draft");
  const { turnId, call, card, cards, answer } = await s.chat();
  const opened = card();
  const reply = call("save_gmail_draft", WHOLE);
  const old = await opened;
  s.grant("draft", "off");
  await reply;
  s.grant("draft");
  const pressed = { turnId, requestId: old, answer: { optionId: "allow_once" } };
  const late = { id: randomUUID(), kind: "request.answer", at: 9000, payload: pressed };
  expect(s.record.commit({ ...late, from: OWNERS }).receipt.status).toBe("refused");
  expect(s.fake.api).toEqual([]);
  const again = card();
  const fresh = call("save_gmail_draft", WHOLE);
  const requestId = await again;
  expect(requestId).not.toBe(old);
  answer(requestId, "allow_once");
  expect(await fresh).toMatchObject({ refused: false });
  expect(s.fake.api).toEqual(["POST /gmail/v1/users/me/drafts"]);
  expect(s.fake.drafts).toHaveLength(1);
  expect(cards().map(({ status }) => status)).toEqual(["closed", "answered"]);
});

it("#6664: only the bot and account whose access ended lose their card, and other access ending closes none", async () => {
  const s = await setup();
  for (const [address, bot] of [
    [DESK, BOT],
    [CLUB, BOT],
    [DESK, "bot-2"],
  ])
    for (const capability of ["draft", "read", "calendar-read"])
      s.grant(capability, "allow", address, bot);
  s.grant("send", "ask");
  const [mine, elsewhere, there] = [await s.chat(), await s.chat(), await s.chat()];
  const others = await s.start(there);
  const waits = async (
    { call, card }: Awaited<ReturnType<typeof s.chat>>,
    subject: string,
    address = DESK,
  ) => {
    const opened = card();
    const reply = call("save_gmail_draft", { ...DRAFT, subject }, address);
    return { requestId: await opened, reply };
  };
  const ended = await waits(mine, "Mine");
  const club = await waits(elsewhere, "Club", CLUB);
  const other = await waits(others, "Other");
  for (const capability of ["send", "read", "calendar-read"]) s.grant(capability, "off");
  expect(mine.cards()).toMatchObject([{ status: "open" }]);
  s.grant("draft", "off");
  expect(await ended.reply).toEqual({ refused: true, text: ACCESS_ENDED });
  for (const [chat, { requestId, reply }] of [
    [elsewhere, club],
    [others, other],
  ] as const) {
    expect(chat.cards()).toMatchObject([{ status: "open" }]);
    chat.answer(requestId, "allow_once");
    expect(await reply).toMatchObject({ refused: false });
  }
  expect(s.fake.drafts).toHaveLength(2);
  expect(s.fake.sent).toEqual([]);
});

it("#6664: a draft already on its way to Gmail as access ends keeps its yes and is never said to be unsaved", async () => {
  const s = await setup();
  s.grant("draft");
  const { call, card, cards, answer } = await s.chat();
  const reached = Promise.withResolvers<void>();
  const held = Promise.withResolvers<void>();
  s.fake.beforeApi = async () => {
    reached.resolve();
    await held.promise;
  };
  const opened = card();
  const reply = call("save_gmail_draft", WHOLE);
  answer(await opened, "allow_once");
  await reached.promise;
  s.grant("draft", "off");
  expect(cards()).toMatchObject([{ status: "answered", answer: { optionId: "allow_once" } }]);
  expect(cards()[0]!.action).not.toHaveProperty("accessEnded");
  held.resolve();
  const { refused, text } = await reply;
  expect(refused).toBe(true);
  expect(text).toContain("A draft may already be saved there");
  expect(s.fake.drafts).toHaveLength(1);
});

it.each(ALL)(
  "#4249: $tool on an account that isn't connected is listed once for each try, also for a bot that doesn't ask, and when a rule refuses it",
  async ({ tool, capability, input }) => {
    const s = await setup();
    const { call } = await s.chat(OWNERS, false);
    expect((await call(tool, input, NOBODY)).refused).toBe(true);
    expect(s.guesses()).toEqual([[BOT, capability, "blocked"]]);
    s.commit("bot.update", { botId: BOT, rules: { deny: [`mcp__clawtrate__${tool}`] } });
    expect((await call(tool, input, NOBODY)).text).toMatch(/^Not allowed for this bot/);
    expect(s.guesses()).toEqual([
      [BOT, capability, "blocked"],
      [BOT, capability, "blocked"],
    ]);
    expect(s.history()).toEqual([]);
    expect(s.fake.api).toEqual([]);
  },
);

/** What an account can be like while a bot has no access to it. */
const STATES = {
  "signed out": "UPDATE connections SET state = 'needs-reconnect'",
  "connected with half its permissions": "UPDATE connections SET scopes_json = '[]'",
  "of no confirmed identity": "UPDATE connections SET subject_key = NULL",
  "connected and ready": "SELECT 1",
} as const;
/** An email or a draft nobody could be sent: refused for its own words. */
const BAD = { ...DRAFT, to: ["not an address"] };
/** An email with a file the bot doesn't have: refused for the file. */
const NO_FILE = { ...DRAFT, files: ["out/report.pdf"] };

for (const [state, sql] of Object.entries(STATES))
  it.each(ALL)(
    `#4249: a bot with no access hears of an account that is ${state} what it hears of a guess, from $tool`,
    async ({ tool, capability, input }) => {
      const s = await setup();
      addPerson(s.db);
      const sams = taskIdOf(createTask(s.record, randomUUID(), 4000));
      s.send(sams, SAMS);
      const mode = capability === "send" ? "ask" : "allow";
      for (const elsewhere of [false, true]) {
        if (elsewhere) s.grant(capability, mode, CLUB);
        s.db.exec(`${sql} ${sql.startsWith("UPDATE") ? `WHERE address = '${DESK}'` : ""}`);
        // Asking first or not, in the owner's chat, one that read someone else's, and someone else's.
        for (const asks of [true, false]) {
          const mine = await s.chat(OWNERS, asks);
          const reader = await s.chat(OWNERS, asks);
          if (asks) await reader.call("read_task", { task_id: sams });
          const theirs = await s.chat(OWNERS, asks);
          s.send(theirs.taskId, SAMS);
          for (const { call, cards } of [mine, reader, theirs]) {
            const refused = [
              ...("to" in input ? [BAD] : []),
              ...(tool === "send_gmail" ? [NO_FILE] : []),
            ];
            for (const words of [input, ...refused]) {
              const real = await call(tool, words);
              for (const address of [NOBODY, ` ${DESK} `, ` ${NOBODY} `])
                expect(await call(tool, words, address)).toEqual(real);
              expect(real.refused).toBe(true);
              for (const each of [DESK, NOBODY]) expect(real.text).not.toContain(each);
            }
            expect(cards()).toEqual([]);
          }
        }
      }
      expect(s.fake.api).toEqual([]);
    },
  );

it.each(READS)(
  "#5239: where someone else wrote, $tool is refused with the way out, also in a chat the bot starts from there, and a new chat may use it",
  async ({ tool, capability, what }) => {
    const s = await setup();
    addPerson(s.db);
    s.grant(capability);
    const there = await s.chat();
    s.send(there.taskId, SAMS);
    const text = `Not everything said in this task is known to be from the person who connected the Google accounts you have access to, so you may not ${what} here. They can ask you in a new chat with you.`;
    expect(await there.call(tool)).toEqual({ refused: true, text });
    const started = await s.start(there, BOT);
    expect(started.taskId).not.toBe(there.taskId);
    expect(await started.call(tool)).toEqual({ refused: true, text });
    expect(started.cards()).toEqual([]);
    expect(s.fake.api).toEqual([]);
    expect(await (await s.chat()).asksTo(tool)).toBe(true);
  },
);

it.each(ALL)(
  "#4249: where someone else wrote, $tool answers alike for an account the bot may use and for a guess",
  async ({ tool, capability, what, input }) => {
    const s = await setup();
    addPerson(s.db);
    s.grant(capability, capability === "send" ? "ask" : "allow");
    const { taskId, call, cards } = await s.chat();
    s.send(taskId, SAMS);
    const text = `Not everything said in this task is known to be from the person who connected the Google accounts you have access to, so you may not ${what} here. They can ask you in a new chat with you.`;
    for (const address of [DESK, CLUB, NOBODY])
      expect(await call(tool, input, address)).toEqual({ refused: true, text });
    expect(cards()).toEqual([]);
    expect(s.fake.api).toEqual([]);
  },
);

it("#4249: a bot hears which account lost its sign-in only for a call it began with access", async () => {
  const s = await setup();
  s.grant("read");
  const { call } = await s.chat();
  s.fake.apiStatus = 401;
  s.fake.refreshStatus = 400;
  expect((await call("read_gmail")).text).toBe(`${DESK} is not connected. ${ACCESS_CARD.unknown}`);
  // Its access went with the sign-in.
  expect((await call("read_gmail")).text).toBe(
    `No Google account lets you read Gmail. Only the owner can give this bot access. ${ACCESS_CARD.unknown}`,
  );
});

const WHOLE = {
  to: ["ferry@example.com", "harbour.office@example.com"],
  cc: ["dock@example.com"],
  subject: "Berths for Monday",
  body: "Hello,\n\nThe quay is free from nine.\n\nOtto",
};
/** Words only the draft holds. */
const DRAFT_WORDS = ["harbour.office@", "dock@", "Berths for Monday", "The quay is free"];

it("#5153: the card of a draft holds the whole draft and the account it is for, also when the call named none", async () => {
  const s = await setup();
  s.grant("draft");
  const { call, card, cards, answer } = await s.chat();
  const { cc: _cc, ...uncopied } = WHOLE;
  for (const [account, draft, cc] of [
    [DESK, WHOLE, WHOLE.cc],
    [` ${DESK.toUpperCase()} `, WHOLE, WHOLE.cc],
    [undefined, uncopied, []],
  ] as const) {
    const opened = card();
    const reply = call("save_gmail_draft", { ...draft, account });
    const requestId = await opened;
    expect(cards().at(-1)!.action).toEqual({ kind: "access", draft: { from: DESK, ...draft, cc } });
    answer(requestId, "decline");
    expect((await reply).refused).toBe(true);
  }
  expect(s.fake.drafts).toEqual([]);
});

it("#5153: the card of a draft shows each field the tool takes, so a new one can't be left off it", async () => {
  const s = await setup();
  s.grant("draft");
  const { call, card, cards, answer } = await s.chat();
  const opened = card();
  const reply = call("save_gmail_draft", WHOLE);
  const requestId = await opened;
  const { from: _from, ...shown } = cards()[0]!.action!.draft!;
  const { input } = googleTools(s.use).find(({ name }) => name === "save_gmail_draft")!;
  // `account` is the card's `from`.
  expect(["account", ...Object.keys(shown)].sort()).toEqual(Object.keys(input).sort());
  answer(requestId, "decline");
  await reply;
});

/** The draft Gmail was given, read back from its message. */
function savedDraft(raw: string) {
  const message = Buffer.from(raw, "base64url").toString();
  const at = message.indexOf("\r\n\r\n");
  const fields = message
    .slice(0, at)
    .replaceAll("\r\n ", " ")
    .split("\r\n")
    .map((line) => line.split(/: (.*)/s).slice(0, 2) as [string, string]);
  const of = (name: string) => fields.find(([each]) => each === name)?.[1];
  const words = [...(of("Subject") ?? "").matchAll(/=\?UTF-8\?B\?([^?]+)\?=/g)];
  return {
    names: fields.map(([name]) => name),
    to: of("To")!.split(", "),
    cc: of("Cc")?.split(", ") ?? [],
    subject: words.length
      ? words.map(([, word]) => Buffer.from(word!, "base64").toString()).join("")
      : of("Subject"),
    body: Buffer.from(message.slice(at + 4), "base64").toString(),
  };
}

it("#5153: what is saved is what the card showed, to the character, with nothing in it that is never drawn", async () => {
  const s = await setup();
  s.grant("draft");
  const { call, card, cards, answer } = await s.chat();
  const written = {
    ...WHOLE,
    // A direction override and a zero-width space, as escapes: neither is ever drawn.
    subject: "Prix d\u2019\u00e9t\u00e9 \u202e\ud83c\udf0a\nMonday",
    body: "Hello\u200b,\r\n\r\n\tNine  to five.  \nIt\u2019s \u20ac40 \ud83c\udf0a\u202e.\n",
  };
  const opened = card();
  const reply = call("save_gmail_draft", written);
  const requestId = await opened;
  const { from, ...shown } = cards()[0]!.action!.draft!;
  expect(from).toBe(DESK);
  expect(shown).toEqual({
    ...WHOLE,
    subject: "Prix d\u2019\u00e9t\u00e9 \ud83c\udf0a Monday",
    body: "Hello,\n\n\tNine  to five.  \nIt\u2019s \u20ac40 \ud83c\udf0a.\n",
  });
  answer(requestId, "allow_once");
  expect(await reply).toMatchObject({ refused: false });
  expect(s.fake.drafts).toHaveLength(1);
  expect(savedDraft(s.fake.drafts[0]!)).toEqual({
    ...shown,
    // An email's lines end in CRLF.
    body: shown.body.replaceAll("\n", "\r\n"),
    names: ["To", "Cc", "Subject", "MIME-Version", "Content-Type", "Content-Transfer-Encoding"],
  });
});

it("#5153: a bot with Full access saves a draft with no card", async () => {
  const s = await setup();
  s.grant("draft");
  const { call, cards } = await s.chat(OWNERS, false);
  expect(await call("save_gmail_draft", WHOLE)).toMatchObject({ refused: false });
  expect(cards()).toEqual([]);
  expect(savedDraft(s.fake.drafts[0]!)).toMatchObject({
    to: WHOLE.to,
    cc: WHOLE.cc,
    subject: WHOLE.subject,
  });
});

it("#6667: with Save drafts alone on, one approved draft is saved, mail isn't read, nothing is sent and another bot gets nothing", async () => {
  const s = await setup();
  s.grant("draft");
  const { call, card, cards, answer } = await s.chat();
  const opened = card();
  const reply = call("save_gmail_draft", WHOLE);
  answer(await opened, "allow_once");
  expect(await reply).toMatchObject({ refused: false });
  expect(s.fake.api).toEqual(["POST /gmail/v1/users/me/drafts"]);
  expect(savedDraft(s.fake.drafts[0]!)).toMatchObject({ to: WHOLE.to, subject: WHOLE.subject });
  // The same chat can't read or send, and is refused with no card.
  expect((await call("read_gmail")).refused).toBe(true);
  expect((await call("send_gmail", DRAFT)).refused).toBe(true);
  expect(cards()).toHaveLength(1);
  expect(s.fake.api).toHaveLength(1);
  expect(s.fake.sent).toEqual([]);
  expect(s.record.shell().connections!.find(({ address }) => address === DESK)!.grants).toEqual([
    expect.objectContaining({ botId: BOT, capability: "draft", mode: "allow" }),
  ]);
});

it.each([
  { what: "something that is no plain address", cc: ["Dock <dock@example.com>"] },
  {
    what: "more people than Gmail is given at once",
    cc: Array.from({ length: 20 }, (_, n) => `berth${n}@example.com`),
  },
])("#5153: a draft to $what is refused with no card, and Activity lists it", async ({ cc }) => {
  const s = await setup();
  s.grant("draft");
  const { call, cards } = await s.chat();
  expect(await call("save_gmail_draft", { ...WHOLE, cc })).toEqual({
    refused: true,
    text: "Each address must be a plain address, such as name@example.com, with at most 20 in To and Cc together.",
  });
  expect(cards()).toEqual([]);
  expect(s.fake.drafts).toEqual([]);
  expect(s.history()).toEqual([["draft", "blocked"]]);
});

it("#5153: a skipped card saves nothing", async () => {
  const s = await setup();
  s.grant("draft");
  const { turnId, call, card, cards, passOn } = await s.chat();
  const opened = card();
  const reply = call("save_gmail_draft", WHOLE);
  const requestId = await opened;
  s.commit("request.skip", { turnId, requestId }, OWNERS);
  passOn(requestId, "decline");
  expect((await reply).refused).toBe(true);
  expect(cards()[0]!.status).not.toBe("open");
  expect(s.fake.drafts).toEqual([]);
});

it("#5153: a yes saves nothing once the address on the card is another account's", async () => {
  const s = await setup();
  for (const address of [DESK, CLUB]) s.grant("draft", "allow", address);
  const [desk, club] = [s.idOf(DESK), s.idOf(CLUB)];
  const { call, card, answer } = await s.chat();
  const opened = card();
  const reply = call("save_gmail_draft", WHOLE);
  const requestId = await opened;
  const rename = s.db.prepare("UPDATE connections SET address = ? WHERE id = ?");
  rename.run(NOBODY, desk);
  rename.run(DESK, club);
  s.fake.api.length = 0;
  answer(requestId, "allow_once");
  expect(await reply).toEqual({ refused: true, text: CHANGED });
  expect(s.fake.api).toEqual([]);
});

/** An app that says it shows `shows`, following the chat. */
async function following(port: number, credential: string, taskId: string, shows: Frame) {
  const peer = await connect(port);
  peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential });
  expect(await peer.call("connection.understands", shows)).toMatchObject({
    ok: true,
    value: shows,
  });
  peer.send({ t: "follow", stream: "task", taskId });
  return peer;
}
/** The request as `peer` is sent it, in a snapshot or in an event. */
async function sentOf(peer: Peer, requestId: string): Promise<Frame> {
  for (;;) {
    const frame = await peer.next();
    const { requests = [], events = [] } = frame as {
      requests?: Frame[];
      events?: { kind: string; payload: Frame }[];
    };
    const found =
      requests.find(({ id }) => id === requestId) ??
      events.find(
        ({ kind, payload }) => kind === "request.changed" && payload.requestId === requestId,
      )?.payload;
    if (found !== undefined) return found;
  }
}

const BOTH = { mail: true, drafts: true };

it("#5153: a draft's words go where an email's do: to each app of their person in the chat that shows both, as the card opens and in a later snapshot, and to no other", async () => {
  const s = await setup();
  s.grant("draft");
  const marked = addDevice(s.record, s.db, null, ["read", "operate", "manage"], true);
  const { port } = await serve(s.record);
  const { taskId, call, card, cards, answer } = await s.chat();
  const join = async () => ({
    seeing: [
      await following(port, SECRET, taskId, BOTH),
      await following(port, marked, taskId, BOTH),
    ],
    older: [
      await following(port, SECRET, taskId, {}),
      await following(port, marked, taskId, { mail: true }),
      await following(port, marked, taskId, { drafts: true }),
      await following(port, marked, taskId, { mail: false, drafts: true }),
    ],
  });
  const before = await join();
  for (const peer of [...before.seeing, ...before.older])
    while ((await peer.next()).t !== "task.snapshot");
  const opened = card();
  const reply = call("save_gmail_draft", WHOLE);
  const requestId = await opened;
  const action = { kind: "access", draft: { from: DESK, ...WHOLE } };
  const { prompt } = cards()[0]!;
  expect(prompt).toBe(`Save gmail draft: ${DESK}`);
  for (const { seeing, older } of [before, await join()]) {
    for (const peer of seeing)
      expect(await sentOf(peer, requestId)).toMatchObject({ prompt, action });
    for (const peer of older) {
      // As before drafts had a card of their own: the same words, with Allow and Decline.
      const told = await sentOf(peer, requestId);
      expect(told).toMatchObject({
        prompt,
        status: "open",
        options: [
          { id: "allow_once", label: "Allow" },
          { id: "decline", label: "Decline" },
        ],
      });
      expect(told).not.toHaveProperty("action");
      for (const words of DRAFT_WORDS) expect(peer.texts.join("\n")).not.toContain(words);
    }
  }
  // Nor is a draft in the list of chats, which every app has.
  const listed = JSON.stringify(s.record.shell());
  expect(listed).toContain(requestId);
  for (const words of [...DRAFT_WORDS, '"kind":"access"']) expect(listed).not.toContain(words);
  answer(requestId, "decline");
  await reply;
});

it("#5153: an app that isn't sent the draft can still allow it", async () => {
  const s = await setup();
  s.grant("draft");
  const { port } = await serve(s.record);
  const { taskId, turnId, call, card, passOn } = await s.chat();
  const older = await following(port, SECRET, taskId, {});
  const opened = card();
  const reply = call("save_gmail_draft", WHOLE);
  const requestId = await opened;
  older.send({
    t: "command",
    id: randomUUID(),
    kind: "request.answer",
    payload: { turnId, requestId, answer: { optionId: "allow_once" } },
  });
  let taken: Frame;
  do taken = await older.next();
  while (taken.t !== "result");
  expect(taken).toMatchObject({ ok: true });
  passOn(requestId, "allow_once");
  expect(await reply).toMatchObject({ refused: false });
  expect(s.fake.drafts).toHaveLength(1);
});

it("#5153: a push about a draft says none of its words", async () => {
  const s = await setup();
  s.grant("draft");
  const { call, card, cards, answer } = await s.chat();
  const heard: string[] = [];
  const stop = s.record.subscribe((event) => {
    if (event.kind === "request.changed" && (event.payload as Frame).status === "open")
      heard.push(String(s.record.view((state) => briefOf(event, state, "approval"))));
  });
  onTestFinished(stop);
  const opened = card();
  const reply = call("save_gmail_draft", WHOLE);
  const requestId = await opened;
  expect(cards()).toHaveLength(1);
  expect(heard).toEqual(["Needs your approval."]);
  answer(requestId, "decline");
  await reply;
});

it("#5392: a calendar read the person says no to never reaches Google and isn't counted", async () => {
  const s = await setup();
  s.grant("calendar-read");
  // Several people use the engine, so each read asks.
  addPerson(s.db);
  const { call, card, answer, asksToRead } = await s.chat();
  const counted = () =>
    s.db.prepare("SELECT value FROM meta WHERE key = ?").get(`calendar_reads:${s.idOf(DESK)}`);
  const opened = card();
  const reply = call("read_calendar");
  answer(await opened, "decline");
  expect(await reply).toMatchObject({ refused: true });
  expect(s.fake.api).toEqual([]);
  expect(counted()).toBeUndefined();
  expect(await asksToRead()).toBe(true);
  expect(JSON.parse(String(counted()!.value))).toMatchObject({ 1: 1 });
});

/** Sets the clock alone, on a computer in New York: timers and the network go on. */
const inNewYork = (time = "2026-12-28T15:30:20.700Z") => {
  vi.stubEnv("TZ", "America/New_York");
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(time) });
  onTestFinished(() => void (vi.useRealTimers(), vi.unstubAllEnvs()));
};
/** The day the clocks change there, 25 hours long. */
const SUNDAY = { from: "2026-11-01T00:00:00-04:00", to: "2026-11-02T00:00:00-05:00" };
const MONDAY = { from: "2026-12-28T00:00:00-05:00", to: "2026-12-29T00:00:00-05:00" };
const monday = { startTime: "2026-12-28T05:00:00+00:00", endTime: "2026-12-29T05:00:00+00:00" };

it.each([
  {
    of: "a day",
    input: MONDAY,
    says: "Events from Dec 28 at 12:00 AM to Dec 29 at 12:00 AM, New York time.",
    sent: monday,
  },
  {
    of: "a day the clocks change",
    input: SUNDAY,
    says: "Events from Nov 1 at 12:00 AM EDT to Nov 2 at 12:00 AM EST, New York time.",
    sent: { startTime: "2026-11-01T04:00:00+00:00", endTime: "2026-11-02T05:00:00+00:00" },
  },
  {
    of: "the hour that comes twice",
    input: { from: "2026-11-01T01:30:00-04:00", to: "2026-11-01T01:30:00-05:00" },
    says: "Events from Nov 1 at 1:30 AM EDT to Nov 1 at 1:30 AM EST, New York time.",
    sent: { startTime: "2026-11-01T05:30:00+00:00", endTime: "2026-11-01T06:30:00+00:00" },
  },
  {
    of: "twenty minutes that come twice, the first time",
    input: { from: "2026-11-01T01:10:00-04:00", to: "2026-11-01T01:30:00-04:00" },
    says: "Events from Nov 1 at 1:10 AM EDT to Nov 1 at 1:30 AM EDT, New York time.",
    sent: { startTime: "2026-11-01T05:10:00+00:00", endTime: "2026-11-01T05:30:00+00:00" },
  },
  {
    of: "twenty minutes that come twice, the second time",
    input: { from: "2026-11-01T01:10:00-05:00", to: "2026-11-01T01:30:00-05:00" },
    says: "Events from Nov 1 at 1:10 AM EST to Nov 1 at 1:30 AM EST, New York time.",
    sent: { startTime: "2026-11-01T06:10:00+00:00", endTime: "2026-11-01T06:30:00+00:00" },
  },
  {
    of: "times that aren't whole minutes",
    input: { from: "2026-12-28T09:59:59-05:00", to: "2026-12-28T23:59:59.500-05:00" },
    says: "Events from Dec 28 at 9:59 AM to Dec 29 at 12:00 AM, New York time.",
    sent: { startTime: "2026-12-28T14:59:00+00:00", endTime: "2026-12-29T05:00:00+00:00" },
  },
  {
    of: "the events a search finds",
    input: { ...MONDAY, query: "dentist" },
    says: "Events from Dec 28 at 12:00 AM to Dec 29 at 12:00 AM, New York time. Only those that match a search.",
    sent: { ...monday, fullText: "dentist" },
  },
  {
    of: "the next 7 days",
    input: {},
    says: "Events from Dec 28 at 10:30 AM to Jan 4, 2027 at 10:30 AM, New York time.",
    sent: { startTime: "2026-12-28T15:30:00+00:00", endTime: "2027-01-04T15:30:00+00:00" },
  },
  {
    of: "one event",
    input: { event_id: "ev1", from: "whenever", query: "dentist" },
    says: "One event, with its description and guests.",
    sent: { eventId: "ev1" },
  },
])(
  "#5924: the card for a calendar read of $of says what the yes covers, and that is what is read",
  async ({ input, says, sent }) => {
    inNewYork();
    const s = await setup();
    // Several people use the engine, so each read asks.
    addPerson(s.db);
    s.grant("calendar-read");
    const { call, card, cards, answer } = await s.chat();
    const opened = card();
    const reply = call("read_calendar", input, " DESK@example.com ");
    const requestId = await opened;
    expect(cards()[0]!.prompt).toBe(`Read calendar: ${DESK}. ${says}`);
    // The words it looks for and the event's id are the bot's own.
    expect(JSON.stringify(cards())).not.toMatch(/dentist|ev1|whenever/);
    expect(s.fake.api).toEqual([]);
    // Into the next year, which the card would name its days by.
    vi.setSystemTime(new Date("2027-01-02T19:00:00Z"));
    answer(requestId, "allow_once");
    expect(await reply).toMatchObject({ refused: false });
    expect(s.fake.calendarInputs).toEqual([expect.objectContaining(sent)]);
    expect("fullText" in s.fake.calendarInputs[0]!).toBe("fullText" in sent);
  },
);

it("#5924: the card names the whole address, where two accounts' begin alike", async () => {
  const s = await setup();
  addPerson(s.db);
  const long = `${"a".repeat(60)}@${"b".repeat(60)}`;
  const rename = s.db.prepare("UPDATE connections SET address = ? WHERE id = ?");
  for (const [address, to] of [
    [DESK, `${long}.one.example`],
    [CLUB, `${long}.two.example`],
  ] as const) {
    s.grant("calendar-read", "allow", address);
    rename.run(to, s.idOf(address));
    const { call, card, cards, answer } = await s.chat();
    const opened = card();
    const reply = call("read_calendar", { event_id: "ev1" }, to);
    const requestId = await opened;
    const { prompt, ...rest } = cards()[0]!;
    expect(prompt).toBe(`Read calendar: ${to}. One event, with its description and guests.`);
    expect(JSON.stringify(rest)).not.toContain(long);
    answer(requestId, "decline");
    expect(await reply).toMatchObject({ refused: true });
  }
});

it.each([
  ["a date alone", { from: "2026-11-01", to: "2026-11-02" }],
  ["no offset at the start", { ...SUNDAY, from: "2026-11-01T00:00:00" }],
  ["no offset at the end", { ...SUNDAY, to: "2026-11-02T00:00:00" }],
  ["a day that doesn't exist", { from: "2026-02-30T00:00:00Z" }],
  ["the end first", { from: SUNDAY.to, to: SUNDAY.from }],
  ["the same time twice", { from: SUNDAY.from, to: "2026-11-01T04:00:00Z" }],
])("#5924: a calendar read with %s is refused with no card", async (_, input) => {
  const s = await setup();
  addPerson(s.db);
  s.grant("calendar-read");
  const { call, cards } = await s.chat();
  expect(await call("read_calendar", input)).toEqual({
    refused: true,
    text: "Give from and to as ISO 8601 times with Z or an offset from UTC, with from before to.",
  });
  expect(cards()).toEqual([]);
  expect(s.fake.api).toEqual([]);
  expect(s.history()).toEqual([["calendar-read", "blocked"]]);
});

/** Whose the address on a card is once it is answered, and the access that account has. */
const MOVES = [
  { now: "its own", other: "allow" },
  { now: "nobody's", other: "allow" },
  { now: "another account's", other: "allow" },
  { now: "another account's", other: "off" },
];

it.each(
  ALL.filter(({ tool }) => tool !== "send_gmail").flatMap(({ tool, capability, input }) =>
    MOVES.flatMap((move) =>
      (move.now === "its own" ? ["decline"] : ["decline", "allow_once"]).map((option) => ({
        ...move,
        tool,
        capability,
        input,
        option,
      })),
    ),
  ),
)(
  "#5924: $tool answered $option while the address on its card is $now ($other there) is in the history of the account named",
  async ({ tool, capability, input, option, now, other }) => {
    const s = await setup();
    addPerson(s.db);
    s.grant(capability);
    if (other !== "off") s.grant(capability, other, CLUB);
    const { call, card, answer } = await s.chat();
    const opened = card();
    const reply = call(tool, input);
    const requestId = await opened;
    const [desk, club] = [s.idOf(DESK), s.idOf(CLUB)];
    const rename = s.db.prepare("UPDATE connections SET address = ? WHERE id = ?");
    if (now !== "its own") rename.run(NOBODY, desk);
    if (now === "another account's") rename.run(DESK, club);
    answer(requestId, option);
    expect(await reply).toMatchObject({
      refused: true,
      text: expect.stringMatching(option === "decline" ? /^The person declined/ : /changed while/),
    });
    expect(s.fake.api).toEqual([]);
    expect(s.history(now === "its own" ? DESK : NOBODY)).toEqual([[capability, "blocked"]]);
    if (now !== "nobody's") expect(s.history(now === "its own" ? CLUB : DESK)).toEqual([]);
    expect(s.guesses()).toEqual([]);
  },
);

it("#8156: after a service read the source and both new runs in a branch can read with approval", async () => {
  const s = await setup();
  s.grant("calendar-read");
  const { taskId, turnId } = await s.chat();
  s.commit("turn.hand", { turnId, told: [] });
  s.record.viewMarking((_, keep) => keep(turnId, "read_service"));
  const messageId = randomUUID();
  s.commit("turn.message", { turnId, messageId, text: "A plan", whole: true });
  s.end(turnId);
  const next = s.commit("task.branch", { taskId, messageId }, OWNERS).receipt.made[0]!;
  expect(await (await s.started(s.send(taskId))).asksToRead()).toBe(true);
  const first = await s.started(s.send(next));
  expect(await first.asksToRead()).toBe(true);
  expect(await (await s.next(first)).asksToRead()).toBe(true);
});

it.each([
  { person: true, read: true },
  { person: false, read: true },
  { person: false, read: false },
])(
  "#8156: moving a branch after deleting both sources preserves approval (person message $person, service read $read)",
  async ({ person, read }) => {
    const s = await setup();
    const there = await otherComputer();
    const { commit, record } = there;
    const taskId = there.chat("Source");
    const sent = commit("message.send", { taskId, text: "Plan" });
    const turnId = String(sent.events[0]!.payload.startsTurn);
    commit("turn.begin", { turnId, subscriptionId: "codex" });
    commit("turn.hand", { turnId, told: [] });
    // A routine's request, for instance, stays behind while the reply travels.
    if (!person)
      there.db.prepare("UPDATE messages SET check_in_id = 'routine' WHERE task_id = ?").run(taskId);
    if (read) record.viewMarking((_, keep) => keep(turnId, "read_service"));
    const messageId = randomUUID();
    commit("turn.message", { turnId, messageId, text: "A plan", whole: true });
    commit("turn.end", { turnId, status: "finished" });
    const first = commit("task.branch", { taskId, messageId }).receipt.made[0]!;
    commit("task.delete", { taskId });
    const reply = record.snapshot(first).messages.find((m) => m.role === "bot")!;
    const next = commit("task.branch", { taskId: first, messageId: reply.id }).receipt.made[0]!;
    commit("task.delete", { taskId: first });
    commit("task.rename", { taskId: next, title: "Branch" });
    expect(record.view((state) => state.allFrom(next, state.ownerPerson()!))).toBe(!read);
    const leave = leavingFor(
      ownBots({ ...there, closeBot: async () => {} }),
      ...([there.botsRoot, "join", there.botId, true, true, MOVED_LIMITS] as const),
    );
    // An older home ignores the mark, so the bot stays until that computer is updated.
    if (!person && read) await expect(leave).rejects.toThrow(MOVE_NO_LIMITS);
    else await leave;
    const { botId, chatOf } = await moveTo(s, there);
    s.db.prepare(HERE).run(botId);
    s.grant("calendar-read", "allow", DESK, botId);
    const moved = chatOf("Branch");
    expect(s.record.snapshot(moved).messages.map((m) => m.text)).toEqual(
      person ? ["Plan", "A plan"] : ["A plan"],
    );
    expect(await (await s.started(s.send(moved))).asksToRead()).toBe(read);
  },
);

/** The bot's settings file can't be opened, or can be again, and nothing has looked yet. */
const shut = (s: { botsRoot: string }, held: boolean) =>
  chmodSync(join(s.botsRoot, BOT, "bot.json"), held ? 0 : 0o600);
/** The same once another run has looked. */
const hold = (s: Awaited<ReturnType<typeof setup>>, held: boolean) => {
  shut(s, held);
  s.commit("bot.folder", { botId: BOT, held });
};
const CLOSED = "can't be opened";
const OPEN_AGAIN = "can be opened again";
const LOST = ["is gone", "is another bot's"];
/** Something becomes of the bot's folder, and nothing has looked yet. */
function becomes(s: Awaited<ReturnType<typeof setup>>, what: string) {
  const folder = join(s.botsRoot, BOT);
  const file = join(folder, "bot.json");
  if (what === "is gone") return renameSync(folder, join(tempDir("away-"), BOT));
  if (what !== "is another bot's") return shut(s, what === CLOSED);
  const bot = JSON.parse(readFileSync(file, "utf8")) as object;
  writeFileSync(file, JSON.stringify({ ...bot, createdAt: 7 }));
}
const given = (s: Awaited<ReturnType<typeof setup>>) =>
  s.record.shell().connections!.find(({ address }) => address === DESK)!.grants;
const HELD =
  "Clawtrate couldn't open your settings file, so this run has no connected accounts. What the owner allowed is kept, and a later run can use it once the file opens.";

it.each(ALL)(
  "#8612: $tool is refused with no card while the bot's settings file can't be opened, and works again after",
  async ({ tool, capability, input }) => {
    const s = await setup();
    s.grant(capability, capability === "send" ? "ask" : "allow");
    const { call, cards, card, answer } = await s.chat(OWNERS, false);
    hold(s, true);
    // With the account named, left out, and one the bot has no access to.
    expect(await call(tool, input)).toEqual({ refused: true, text: HELD });
    expect(await call(tool, { ...input, account: undefined })).toEqual({
      refused: true,
      text: HELD,
    });
    expect(await call(tool, input, NOBODY)).toEqual({ refused: true, text: HELD });
    expect(cards()).toEqual([]);
    expect(s.fake.api).toEqual([]);
    expect(s.history()).toEqual([[capability, "blocked"]]);
    hold(s, false);
    const opened = card();
    const reply = call(tool, input);
    if (capability === "send") {
      answer(await opened, "decline");
      expect((await reply).text).not.toBe(HELD);
    } else expect(await reply).toMatchObject({ refused: false });
  },
);

it("#8612: a run that began while the settings file couldn't be opened gets no account later either", async () => {
  const s = await setup();
  s.grant("calendar-read");
  s.grant("send", "ask");
  const taskId = taskIdOf(s.commit("task.create", { botId: BOT, title: "" }, OWNERS));
  s.commit("message.send", { taskId, text: "Hello" }, OWNERS);
  const { id: turnId } = s.record.snapshot(taskId).turns[0]!;
  s.commit("turn.begin", { turnId, subscriptionId: "codex", canSteer: true, folderHeld: true });
  const chat = await s.session(taskId);
  for (const account of [DESK, NOBODY])
    expect(await chat.call("read_calendar", {}, account)).toEqual({ refused: true, text: HELD });
  const asked = chat.card();
  const email = chat.call("send_gmail", DRAFT);
  expect(await Promise.race([email, asked])).toEqual({ refused: true, text: HELD });
  // A call that names no run is of the one that works.
  expect(ranWithout({ record: s.record, taskId: chat.taskId } as ToolContext)).toBe(true);
  expect([chat.cards(), s.fake.api]).toEqual([[], []]);
  // The chat's next run is another.
  const later = await s.next(chat);
  expect(await later.call("read_calendar")).toMatchObject({ refused: false });
  // A call of the first can go on after its run, and stays without.
  const { record } = s;
  const without = ({ taskId, turnId }: typeof chat) =>
    ranWithout({ record, taskId, turnId } as ToolContext);
  expect([without(chat), without(later)]).toEqual([true, false]);
});

it.each(["before the yes", "as it goes out"])(
  "#8612: an email isn't sent when the settings file can't be opened %s, and the bot hears why",
  async (when) => {
    const s = await setup();
    if (when === "as it goes out") {
      // The yes then has to wait for a new sign-in, the last wait before the email.
      s.fake.expires = 1;
      await s.signIn(DESK, s.idOf(DESK));
      s.fake.beforeRefresh = async () => shut(s, true);
    }
    s.grant("send", "ask");
    const { call, card, cards, answer } = await s.chat();
    const opened = card();
    const reply = call("send_gmail", DRAFT);
    const requestId = await opened;
    if (when === "before the yes") shut(s, true);
    const digest = (cards()[0]!.action as { mail: { digest: string } }).mail.digest;
    // The engine's socket would note whose yes it is.
    s.record.pendingMail.get(requestId)!.approvedBy = "owner";
    answer(requestId, "send", digest);
    expect(await reply).toEqual({ refused: true, text: HELD });
    expect(s.fake.refreshes).toBe(when === "as it goes out" ? 1 : 0);
    expect(s.fake.sent).toHaveLength(0);
    expect(cards()).toMatchObject([{ action: { mail: { state: "refused" } } }]);
  },
);

it("#8612: a draft that waits for a yes stays while the settings file can't be opened, and a yes then saves nothing", async () => {
  const s = await setup();
  s.grant("draft");
  const { call, card, cards, answer } = await s.chat();
  const asked = async () => {
    const opened = card();
    const reply = call("save_gmail_draft", DRAFT);
    const requestId = await opened;
    hold(s, true);
    expect(cards().at(-1)).toMatchObject({ id: requestId, status: "open" });
    return { reply, yes: () => answer(requestId, "allow_once") };
  };
  const first = await asked();
  first.yes();
  expect(await first.reply).toEqual({ refused: true, text: HELD });
  expect(s.fake.drafts).toHaveLength(0);
  hold(s, false);
  // One answered once the file can be opened again is saved.
  const second = await asked();
  hold(s, false);
  second.yes();
  expect(await second.reply).toMatchObject({ refused: false });
  expect(s.fake.drafts).toHaveLength(1);
});

it.each(
  ALL.slice(2).flatMap((each) => [...LOST, CLOSED, OPEN_AGAIN].map((what) => ({ ...each, what }))),
)(
  "#8612: a yes to $tool goes by the bot's folder as it is then: it $what",
  async ({ tool, capability, input, what }) => {
    const s = await setup();
    s.grant(capability, modeOf(capability));
    const before = given(s);
    const { call, card, cards, answer } = await s.chat();
    const opened = card();
    const reply = call(tool, input);
    const requestId = await opened;
    if (what === OPEN_AGAIN) hold(s, true);
    becomes(s, what);
    const { mail } = cards()[0]!.action!;
    // The engine's socket would note whose yes it is.
    if (mail) s.record.pendingMail.get(requestId)!.approvedBy = "owner";
    answer(requestId, mail ? "send" : "allow_once", mail?.digest);
    const { text, refused } = await reply;
    expect(refused).toBe(what !== OPEN_AGAIN);
    if (what === CLOSED) expect(text).toBe(HELD);
    expect(s.fake.sent.length + s.fake.drafts.length).toBe(what === OPEN_AGAIN ? 1 : 0);
    expect(given(s)).toEqual(LOST.includes(what) ? [] : before);
  },
);

it.each(ALL.slice(2))(
  "#8612: a yes to $tool isn't taken while the settings file can't be opened, and its card takes one after",
  async ({ tool, capability, input }) => {
    const s = await setup();
    s.grant(capability, modeOf(capability));
    const app = await owner((await serve(s.record)).port);
    const ask = async (t: string, kind: string, payload: Frame) => {
      const id = randomUUID();
      app.send({ t, id, kind, payload });
      for (;;) {
        const frame = await app.next();
        if (frame.id === id) return frame;
      }
    };
    await ask("call", "connection.understands", { mail: true });
    const { turnId, call, card, cards, passOn } = await s.chat();
    const opened = card();
    const reply = call(tool, input);
    const requestId = await opened;
    const { mail } = cards()[0]!.action!;
    const optionId = mail ? "send" : "allow_once";
    const yes = { turnId, requestId, answer: { optionId }, ...(mail && { digest: mail.digest }) };
    shut(s, true);
    const what = mail ? "the email was not sent" : "no draft was saved";
    expect(await ask("command", "request.answer", yes)).toMatchObject({
      ok: false,
      reason: `Clawtrate couldn't open this bot's settings file, so ${what}. Close any program using it, then try again.`,
    });
    expect(cards()).toMatchObject([{ status: "open" }]);
    expect(s.fake.api).toEqual([]);
    shut(s, false);
    expect(await ask("command", "request.answer", yes)).toMatchObject({ ok: true });
    passOn(requestId, optionId);
    expect(await reply).toMatchObject({ refused: false });
    expect(s.fake.sent.length + s.fake.drafts.length).toBe(1);
  },
);

it.each([...LOST, CLOSED])(
  "#8612: what a read got is held back when the bot's folder %s by then",
  async (what) => {
    const s = await setup();
    s.grant("calendar-read");
    const before = given(s);
    const { call } = await s.chat();
    s.fake.beforeApi = async () => becomes(s, what);
    const { text, refused } = await call("read_calendar");
    expect(refused).toBe(true);
    expect(text).not.toContain("Harbour lunch");
    if (what === CLOSED) expect(text).toBe(HELD);
    expect(s.fake.api).toHaveLength(1);
    expect(given(s)).toEqual(LOST.includes(what) ? [] : before);
  },
);

it("#8612: a draft that Gmail took as the settings file closed is said to be there, perhaps", async () => {
  const s = await setup();
  s.grant("draft");
  const { call, card, answer } = await s.chat();
  s.fake.beforeApi = async () => shut(s, true);
  const opened = card();
  const reply = call("save_gmail_draft", DRAFT);
  answer(await opened, "allow_once");
  expect(await reply).toEqual({
    refused: true,
    text: `Clawtrate couldn't open your settings file while this ran, so this run can't use your connected accounts now. A draft may already be saved on ${DESK}, so the owner should check Gmail before you try again.`,
  });
  expect(s.fake.drafts).toHaveLength(1);
});

it("#8612: a run counts as without accounts only when its words could have used one", async () => {
  const s = await setup();
  const misses = (turnId: string, botId = BOT) =>
    s.record.view((state) => missesAccounts(state, botId, turnId));
  const mine = await s.chat();
  hold(s, true);
  expect(misses(mine.turnId)).toBe(false);
  s.grant("calendar-read");
  expect(misses(mine.turnId)).toBe(true);
  expect(misses(mine.turnId, "bot-2")).toBe(false);
  addPerson(s.db, "sam");
  const sams = await s.chat(SAMS);
  expect(misses(sams.turnId)).toBe(false);
  // Nor is its bot told of an account that they couldn't use.
  expect((await sams.call("read_calendar", {}, NOBODY)).text).not.toBe(HELD);
  hold(s, false);
  expect(misses(mine.turnId)).toBe(false);
});

it("#8612: a bot that reads the chat isn't given the line that a run went without accounts", async () => {
  const s = await setup();
  const { taskId } = await s.chat();
  s.commit("turn.notice", { taskId, accountsOff: true });
  expect(JSON.stringify(s.record.snapshot(taskId))).toContain("settings file");
  expect(JSON.stringify(s.record.givenMessages(taskId, 10))).not.toContain("settings file");
});
