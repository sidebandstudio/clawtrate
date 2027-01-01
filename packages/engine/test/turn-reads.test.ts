// With a team, one turn reads a chat with someone else's words or uses the owner's connected
// accounts (#3617): through the engine's own tool endpoint, with a stand-in for Google. People are
// stand-ins written into the record, and a call that must be under way is held by the stand-in.
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join, relative } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { signInGoogle } from "../../../apps/desktop/src/host/google.ts";
import { tempDir } from "../../../test/temp-dir.ts";
import { readLine } from "../src/briefs/commands.ts";
import { freezeBrief } from "../src/briefs/state.ts";
import { googleAccounts } from "../src/connections/accounts.ts";
import { localPerson } from "../src/connections/record.ts";
import { createToolEndpoint, ENGINE_PROTOCOL, type StoredEvent } from "../src/index.ts";
import { viewEvent } from "../src/older-view.ts";
import type * as Whose from "../src/devices/whose.ts";
import type * as Writes from "../src/devices/writes.ts";
import { settingNotTheOwner } from "../src/setting-changes.ts";
import { OWNERS_CHANGES } from "../src/tools/server.ts";
import {
  accountsLeftOut,
  carriedFrom,
  SEVERAL,
  chatMayUseProfile,
  ownersTurn,
  ownWords,
  turnAsks,
  wordsMayManage,
  wordsMayUse,
  wordsMayUseProfile,
  type From,
} from "../src/turns/speaker.ts";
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
import { connect, markOwn, owner, serve, type Frame, type Peer } from "./socket.ts";

/**
 * Whose chat it is, which `who-writes.test.ts` checks, left aside while `on`: for what someone's
 * words do in a chat once they are there.
 */
const anyChat = vi.hoisted(() => ({ on: false }));
vi.mock("../src/devices/writes.ts", async (original) => {
  const real = await original<typeof Writes>();
  const writesIn: typeof Writes.writesIn = (...given) => anyChat.on || real.writesIn(...given);
  return { ...real, writesIn };
});
vi.mock("../src/devices/whose.ts", async (original) => {
  const real = await original<typeof Whose>();
  const notWritten: typeof Whose.notWritten = (...given) =>
    anyChat.on ? undefined : real.notWritten(...given);
  return { ...real, notWritten };
});

const DESK = "desk@example.com";
const BOT = "bot-1";
const OWNERS: From = { allowed: "owner", owner: true };
const PHONES: From = { allowed: "manage", owner: false };
const SAMS: From = { allowed: "operate", owner: false, person: "sam" };
const KITS: From = { allowed: "manage", owner: false, person: "kit" };

const readBy = (who: string) =>
  `This run read a chat ${who} wrote in, so it can't use the owner's connected accounts. The next message can.`;
const USED =
  "This run used the owner's connected accounts, so it can't read a chat someone else wrote in. The next message can.";
const NOT_ABOUT =
  "Not everything said in this task is known to be from the person the profile is about, so you may not use it here.";
const READ_OTHERS =
  "This run read a chat someone else wrote in, so it can't make this change. Ask again in a new message.";
const LEFT_OUT = " Say in your reply what you left out.";

const unasked = (
  who: string,
  then = "The person can ask you in that chat or turn on Ask before changes.",
) => `This run changes things without asking, so it can't read a chat ${who} wrote in. ${then}`;

/** What an engine leaves for the next one on its home. */
interface Before {
  remote: Awaited<ReturnType<typeof googleServer>>;
  path: string;
  home: string;
  at: number;
}

/**
 * A bot that may read the owner's Calendar, and its tools called as its sessions call them. It asks
 * before changes, unless `asks` is false. `before`: opened again on that home. `reached`: with this
 * Mac and T3 Code there, so their tools are offered too.
 */
async function engine({
  asks = true,
  before,
  reached = false,
}: { asks?: boolean; before?: Before; reached?: boolean } = {}) {
  const remote = before?.remote ?? (await googleServer());
  if (before === undefined) onTestFinished(remote.close);
  const path = before?.path ?? recordPath();
  const record = testRecord(path, before && { newId: randomUUID });
  const db = new DatabaseSync(path);
  onTestFinished(() => void (db.isOpen && db.close()));
  const setAsks = (on: boolean) =>
    db.exec(`UPDATE bots SET permissions = '${on ? "ask" : "full"}'`);
  if (before === undefined) setAsks(asks);
  const accounts = googleAccounts(record, remote.google);
  onTestFinished(accounts.close);
  const server = await serve(record, { callers: accounts.callers });
  const me = await owner(server.port);
  remote.fake.address = DESK;
  const signIn = () =>
    signInGoogle(
      {
        async call(kind: string, payload: Frame) {
          const id = randomUUID();
          me.send({ t: "call", kind, payload, id });
          for (;;) {
            const answer = await me.next();
            if (answer.id === id) return answer.value;
          }
        },
      },
      { kind: "connection.connect", groups: ["mail", "calendar"] },
      { remote: false },
      new AbortController().signal,
      remote.browser,
    );
  if (before === undefined) await signIn();
  const desk = record.shell().connections![0]!.id;
  let at = before?.at ?? 5000;
  const commit = (kind: string, payload: Frame, from?: From) => {
    const id = randomUUID();
    const result = record.commit({ id, kind, payload, at: ++at, ...(from && { from }) });
    expect(result.receipt.status, `${kind}: ${result.receipt.error}`).toBe("accepted");
    return result;
  };
  const reviewed = record.shell().sequence;
  const grant = { connectionId: desk, botId: BOT, capability: "calendar-read", mode: "allow" };
  if (before === undefined) commit("grant.set", { ...grant, reviewed });
  else commit("turns.recover", {});
  remote.fake.events = [{ id: "ev1", summary: "Harbour lunch" }];

  const home = before?.home ?? botFolders([BOT, "bot-2"], tempDir("turn-reads-"));
  const endpoint = createToolEndpoint({
    record,
    botsRoot: home,
    home,
    google: accounts.use!,
    ...(reached && {
      computerHost: { perform: async () => ({ status: "ready" }), close: () => {} },
      t3Code: { find: async () => undefined, env: {} },
    }),
  });
  onTestFinished(() => endpoint.close());
  const http = createServer((request, response) => endpoint.handle(request, response));
  await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
  onTestFinished(() => new Promise<void>((resolve) => http.close(() => resolve())));
  const url = `http://127.0.0.1:${(http.address() as AddressInfo).port}/mcp`;
  endpoint.listening(url);
  /** The chat of each card a calendar read put up, as each does with a team. The owner allows it. */
  const asked: string[] = [];
  onTestFinished(
    record.subscribe(({ kind, taskId, payload }) => {
      const { turnId, requestId, prompt, status } = payload as Frame;
      if (kind !== "request.changed" || status !== "open") return;
      if (!String(prompt).startsWith("Read calendar")) return;
      asked.push(String(taskId));
      const answer = { optionId: "allow_once" };
      queueMicrotask(() => {
        commit("request.answer", { turnId, requestId, answer }, OWNERS);
        // As the runner hands it to the call that waits.
        endpoint.answer(String(turnId), String(requestId), answer);
      });
    }),
  );

  const chat = () => taskIdOf(createTask(record, randomUUID(), ++at));
  const send = (taskId: string, from: From) =>
    commit("message.send", { taskId, text: "Hello" }, from).receipt.made[0]!;
  const begin = (messageId: string) => {
    const turnId = record.view((state) => state.turnOfMessage(messageId))!.id;
    commit("turn.begin", { turnId, subscriptionId: "codex", canSteer: true });
    return turnId;
  };
  const end = (turnId: string, more: Frame = { status: "finished" }) =>
    commit("turn.end", { turnId, ...more });
  /** A chat whose turn from `from` is over. */
  const wrote = (from: From) => {
    const taskId = chat();
    end(begin(send(taskId, from)));
    return taskId;
  };
  /** A message the owner sent from Slack or Discord, in its link's chat, or a new one. */
  const service = (via: "slack" | "discord", taskId?: string, more: Frame = {}) => {
    const person = localPerson(db);
    const payload = {
      botId: BOT,
      taskId,
      person,
      text: "Hello",
      via,
      waits: false,
      ...more,
    };
    const { events } = commit("chat.message", payload);
    const sent = events.find((event) => event.kind === "message.sent")!;
    return { taskId: String(sent.taskId), messageId: String(sent.payload.messageId) };
  };
  /** Such a chat, whose turn is over. */
  const linked = (via: "slack" | "discord" = "slack") => {
    const { taskId, messageId } = service(via);
    end(begin(messageId));
    return taskId;
  };
  /** The chat's session: its tools, each answered with its text and whether it was refused. */
  const session = async (taskId: string, botId = BOT) => {
    // Opened as its turn asks now, as the runner opens it.
    const asksChanges = record.view((state) =>
      turnAsks(state, botId, state.runningTurn(taskId)?.id),
    );
    const calls = { asksChanges, ...(reached && { receipts: true as const }) };
    const { bearerToken } = endpoint.grant(botId, taskId, calls)!.toolServer;
    const mcp = new Client({ name: "test", version: "1" });
    const headers = { Authorization: `Bearer ${bearerToken}` };
    await mcp.connect(
      new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } }),
    );
    onTestFinished(() => mcp.close());
    const call = async (name: string, args: Frame) => {
      const result = await mcp.callTool({ name, arguments: args });
      const text = (result.content as { text: string }[])[0]!.text;
      return { text, refused: result.isError === true };
    };
    return {
      call,
      calendar: () => call("read_calendar", { account: DESK }),
      read: (of?: string) => call("read_task", of === undefined ? {} : { task_id: of }),
      tasks: () => call("list_tasks", {}),
      brief: () => call("start_brief", {}),
      remember: (scope: string) => call("remember", { scope, text: "Sails on Sundays" }),
      rename: () => call("rename_bot", { name: "Lark" }),
      job: () => call("set_job", { job: "Plans the crossing." }),
    };
  };
  /** The owner's turn in a new chat, running. */
  const mine = async (from: From = OWNERS) => {
    const taskId = chat();
    const turnId = begin(send(taskId, from));
    return { taskId, turnId, ...(await session(taskId)) };
  };
  /** The files the engine keeps with `text` in them. */
  const files = (text: string) =>
    readdirSync(home, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name))
      .filter((file) => readFileSync(file, "utf8").includes(text))
      .map((file) => relative(home, file));
  const log = () => {
    const read = record.readers()["connection.log"]!({ connectionId: desk }) as {
      value: { entries: { outcome: string }[] };
    };
    return read.value.entries.map((each) => each.outcome).reverse();
  };
  /** What the engine tells `peer` of the chat, as its app follows it. */
  const shown = async (peer: Peer, taskId: string) => {
    peer.send({ t: "follow", stream: "task", taskId });
    for (;;) {
      const frame = await peer.next();
      if (frame.t !== "task.snapshot" || frame.taskId !== taskId) continue;
      peer.send({ t: "unfollow", stream: "task", taskId });
      return frame as Frame & Record<"requests" | "messages", Frame[]>;
    }
  };
  /** A question put up in the turn. */
  const question = (turnId: string, options: Frame[] = []) => {
    const requestId = randomUUID();
    const card = { kind: "question", prompt: "Which day?", options, status: "open" };
    commit("turn.request", { turnId, requestId, ...card });
    return requestId;
  };
  /** The engine closes, and another opens on its home. */
  const restart = async () => {
    endpoint.close();
    http.closeAllConnections();
    accounts.close();
    await server.close();
    db.close();
    record.close();
    return engine({ before: { remote, path, home, at } });
  };
  return {
    ...remote,
    restart,
    record,
    db,
    me,
    desk,
    setAsks,
    commit,
    send,
    begin,
    end,
    wrote,
    asked,
    service,
    linked,
    mine,
    session,
    log,
    shown,
    question,
    endpoint,
    files,
    server,
  };
}

const OK = { refused: false };

/** The lines these events put in a chat about the owner's accounts, each with its chat. */
const ending = ({ events }: { events: { kind: string; taskId?: unknown; payload: Frame }[] }) =>
  events
    .filter(({ payload }) => (payload.line as Frame | undefined)?.kind === "accounts-ended")
    .map(({ taskId, payload }) => ({ taskId, text: payload.text, line: payload.line }));
const wroteHere = (taskId: string, name?: string) => ({
  taskId,
  text: `${name ?? "Someone else"} wrote here, so this chat can't use the owner's connected accounts any more. A new chat can.`,
  line: { kind: "accounts-ended", ...(name !== undefined && { name }) },
});
const refused = (text: string) => ({ refused: true, text });

it("#3617: a turn that read a chat someone else wrote in can't use the owner's accounts, and the next message can", async () => {
  const e = await engine();
  addPerson(e.db);
  addPerson(e.db, "kit", "manager");
  const sams = e.wrote(SAMS);
  const mine = await e.mine();
  expect(await mine.read(sams)).toMatchObject(OK);
  expect(await mine.calendar()).toEqual(refused(readBy("sam")));
  // Nothing reached Google, and the account's history has the attempt.
  expect(e.fake.api).toEqual([]);
  expect(e.log()).toEqual(["blocked"]);
  // Still so once it read another's.
  expect(await mine.read(e.wrote(KITS))).toMatchObject(OK);
  expect(await mine.calendar()).toEqual(refused(readBy("sam")));
  // A read that is refused asks nobody.
  expect(e.asked).toEqual([]);

  e.end(mine.turnId);
  e.begin(e.send(mine.taskId, OWNERS));
  expect(await mine.calendar()).toMatchObject(OK);
  expect(e.asked).toEqual([mine.taskId]);
});

it("#3617: a turn that used the owner's accounts can't read a chat someone else wrote in, and the next message can", async () => {
  const e = await engine();
  addPerson(e.db);
  const [sams, owners] = [e.wrote(SAMS), e.wrote(OWNERS)];
  const mine = await e.mine();
  expect(await mine.calendar()).toMatchObject(OK);
  expect(await mine.read(sams)).toEqual(refused(USED));
  // The owner's own chats, this one among them, are read as ever.
  for (const taskId of [undefined, owners]) expect(await mine.read(taskId)).toMatchObject(OK);
  expect(await mine.calendar()).toMatchObject(OK);

  e.end(mine.turnId);
  e.begin(e.send(mine.taskId, OWNERS));
  expect(await mine.read(sams)).toMatchObject(OK);
});

it("#3617: a use of an account still under way counts, and one that was refused doesn't", async () => {
  const e = await engine();
  addPerson(e.db);
  const sams = e.wrote(SAMS);
  const mine = await e.mine();
  let answer = () => {};
  const held = new Promise<void>((resolve) => (answer = resolve));
  let reached = () => {};
  const under = new Promise<void>((resolve) => (reached = resolve));
  e.fake.beforeApi = async () => {
    reached();
    await held;
  };
  e.fake.apiStatus = 500;
  const use = mine.calendar();
  await under;
  expect(await mine.read(sams)).toEqual(refused(USED));
  answer();
  expect(await use).toMatchObject({ refused: true });
  expect(await mine.read(sams)).toMatchObject(OK);
});

it("#3617: whose words a turn read is said by name only for one known person", async () => {
  const e = await engine();
  addPerson(e.db);
  addPerson(e.db, "kit", "manager");
  const both = e.wrote(SAMS);
  e.end(e.begin(e.send(both, KITS)));
  for (const taskId of [both, e.wrote(PHONES)]) {
    const mine = await e.mine();
    expect(await mine.read(taskId)).toMatchObject(OK);
    expect(await mine.calendar()).toEqual(refused(readBy("someone else")));
  }
});

it("#3617: a run that read a chat a Member wrote in changes no bot settings and no memory but its task's notes, and the next message can", async () => {
  const e = await engine();
  addPerson(e.db);
  const mine = await e.mine();
  expect(await mine.read(e.wrote(OWNERS))).toMatchObject(OK);
  expect(await mine.remember("bot")).toMatchObject(OK);
  expect(await mine.read(e.wrote(SAMS))).toMatchObject(OK);
  expect(await mine.job()).toEqual(
    refused(
      "Someone whose words you were given can't change bot settings, so you can't make this change here.",
    ),
  );
  expect(await mine.remember("bot")).toEqual(
    refused(
      "Not everything said in this task is known to be from someone who can change your memory, so you may not change it here. Notes for this task alone still work: use the scope task.",
    ),
  );
  expect(await mine.remember("personal")).toEqual(refused(NOT_ABOUT));
  expect(await mine.remember("task")).toMatchObject(OK);

  e.end(mine.turnId);
  e.begin(e.send(mine.taskId, OWNERS));
  expect(await mine.remember("personal")).toMatchObject(OK);
  expect(await mine.job()).toMatchObject(OK);
});

it("#3617: a run that read a chat a Manager wrote in leaves the owner's profile as it is, and changes what a Manager may", async () => {
  const e = await engine();
  addPerson(e.db);
  addPerson(e.db, "kit", "manager");
  const mine = await e.mine();
  expect(await mine.read(e.wrote(KITS))).toMatchObject(OK);
  expect(await mine.remember("personal")).toEqual(refused(NOT_ABOUT));
  expect(e.files("Sails on Sundays")).toEqual([]);
  expect(await mine.remember("bot")).toMatchObject(OK);
  expect(await mine.job()).toMatchObject(OK);
});

/** A call of each tool that changes what is the owner's alone to ask for. */
const OWNERS_CALLS: Record<string, Frame> = {
  set_mac_access: { without_asking: false },
  set_mac_level: { level: "view_only" },
  set_messages_from: { on: false },
  set_reads_about_you: { on: false },
  ask_again: { action: "Bash(ls)" },
  ask_before_each_use: { name: "message_bot" },
  copy_bot: { bot: BOT },
  delete_bot: { bot: "Wren" },
  add_subscription: { agent: "claude", name: "Work" },
  install_agent: { agent: "claude" },
  sign_in_agent: { agent: "codex" },
  set_new_bots_start: { agent: "codex", subscription: "codex" },
  rename_subscription: { subscription: "codex", name: "Client" },
  remove_subscription: { subscription: "codex" },
  set_run_time_limit: { minutes: 20 },
  update_clawtrate: { when: "idle" },
  cancel_update: {},
  connect_computer_again: { computer: "Studio" },
  rename_computer: { computer: "Studio", name: "Desk" },
  add_computer: { computer: "Studio" },
  remove_computer: { computer: "Studio" },
  rename_device: { device: "Phone", name: "Work phone" },
  remove_device: { device: "Phone" },
  turn_sharing_off: {},
  send_to_t3_thread: { thread: "thread-1", message: "Go on." },
  start_t3_thread: { project: "/work/site", message: "Go on." },
  make_widget: { design: {}, values: {} },
  update_widget: { widget: "one", values: {} },
};

it("#3617: a run that read a chat anyone else wrote in changes nothing that is the owner's alone to ask for, still reads all of it, and the next message can change it", async () => {
  expect(Object.keys(OWNERS_CALLS).sort()).toEqual(
    [...OWNERS_CHANGES].map((tool) => tool.name).sort(),
  );
  const e = await engine({ reached: true });
  addPerson(e.db);
  addPerson(e.db, "kit", "manager");
  for (const from of [KITS, SAMS]) {
    const mine = await e.mine();
    expect(await mine.read(e.wrote(from))).toMatchObject(OK);
    for (const [name, args] of Object.entries(OWNERS_CALLS))
      expect(await mine.call(name, args), name).toEqual(refused(READ_OTHERS));
    for (const [name, args] of Object.entries({
      list_computers: {},
      check_for_update: {},
      list_t3_threads: {},
      read_t3_thread: { thread: "thread-1" },
    }))
      expect((await mine.call(name, args)).text, name).not.toBe(READ_OTHERS);
    expect(e.record.view((state) => state.bot(BOT)?.usesProfile)).toBe(true);
    e.end(mine.turnId);
  }
  const mine = await e.mine();
  expect(await mine.call("set_reads_about_you", { on: false })).toMatchObject(OK);
  expect(e.record.view((state) => state.bot(BOT)?.usesProfile)).toBe(false);
});

it("#3617: a card the owner allows changes nothing once its run read a chat someone else wrote in while it was up", async () => {
  const e = await engine();
  addPerson(e.db);
  addPerson(e.db, "kit", "manager");
  const limit = () => e.record.view((state) => state.settings().turnLimitMinutes);
  const before = limit();
  const mine = await e.mine();
  const up = new Promise<Frame>((resolve) => {
    onTestFinished(
      e.record.subscribe(({ kind, payload }) => {
        if (kind === "request.changed" && payload.status === "open") resolve(payload);
      }),
    );
  });
  const changed = mine.call("set_run_time_limit", { minutes: 20 });
  const { turnId, requestId } = await up;
  expect(await mine.read(e.wrote(KITS))).toMatchObject(OK);
  const answer = { optionId: "allow_once" };
  e.commit("request.answer", { turnId, requestId, answer }, OWNERS);
  // As the runner hands it to the call that waits.
  expect(e.endpoint.answer(String(turnId), String(requestId), answer)).toBe(true);
  expect(await changed).toEqual(refused(READ_OTHERS));
  expect(limit()).toBe(before);
});

it("#3617: with no team, a run that read any chat changes what the owner may ask for", async () => {
  const e = await engine();
  const mine = await e.mine();
  for (const from of [PHONES, SAMS]) expect(await mine.read(e.wrote(from))).toMatchObject(OK);
  expect(await mine.call("set_reads_about_you", { on: false })).toMatchObject(OK);
});

it("#3617: with no team, a run that read any chat changes its bot's settings, its memory and the profile", async () => {
  const e = await engine();
  const mine = await e.mine();
  for (const from of [PHONES, SAMS]) expect(await mine.read(e.wrote(from))).toMatchObject(OK);
  for (const scope of ["personal", "bot", "task"])
    expect(await mine.remember(scope)).toMatchObject(OK);
  expect(await mine.job()).toMatchObject(OK);
});

it("#3617: with no team, a turn reads any chat of its bot's and uses the owner's accounts", async () => {
  const e = await engine();
  const phones = e.wrote(PHONES);
  const mine = await e.mine();
  for (const _ of [1, 2]) {
    expect(await mine.read(phones)).toMatchObject(OK);
    expect(await mine.calendar()).toMatchObject(OK);
    expect(await mine.brief()).toMatchObject(OK);
  }
});

it("#3617: the chats a brief is written from count as read, and it isn't started after the owner's accounts were used", async () => {
  const e = await engine();
  addPerson(e.db);
  const first = await e.mine();
  // Only the owner's own work is on the list.
  e.wrote(OWNERS);
  expect(await first.brief()).toMatchObject(OK);
  expect(await first.calendar()).toMatchObject(OK);
  e.end(first.turnId);

  e.wrote(SAMS);
  const reads = await e.mine();
  expect(await reads.brief()).toMatchObject(OK);
  expect(await reads.calendar()).toEqual(refused(readBy("sam")));
  const uses = await e.mine();
  expect(await uses.calendar()).toMatchObject(OK);
  expect(await uses.brief()).toEqual(refused(USED));
});

it("#3617: a routine's run is held the same way, by the list it was handed too, and is told to say what it left out", async () => {
  const e = await engine();
  addPerson(e.db);
  const sams = e.wrote(SAMS);
  const schedule = { kind: "once", at: 86_400_000 };
  /** The routine run now, its turn running, and its session. */
  const run = async (more: Frame) => {
    const routine = { botId: BOT, name: "Morning", text: "Plan", target: "new-task", schedule };
    const checkInId = e.commit("checkin.create", { ...routine, ...more }, OWNERS).receipt.made[0]!;
    const { events } = e.commit("checkin.run", { checkInId }, OWNERS);
    const { taskId, payload } = events.find((event) => event.kind === "message.sent")!;
    const turnId = e.begin(String(payload.messageId));
    const ids = { botId: BOT, taskId: String(taskId), turnId, asksChanges: true };
    freezeBrief(e.record, ids, (given) => e.commit("brief.hand", given));
    return e.session(String(taskId));
  };
  const plain = await run({});
  expect(await plain.read(sams)).toMatchObject(OK);
  expect(await plain.calendar()).toEqual(refused(readBy("sam") + LEFT_OUT));
  const uses = await run({ name: "Noon" });
  expect(await uses.calendar()).toMatchObject(OK);
  expect(await uses.read(sams)).toEqual(refused(USED + LEFT_OUT));
  const brief = await run({
    name: "Brief",
    purpose: "brief",
    reads: [{ kind: "overnight" }],
    deliver: { chat: true, phone: false },
  });
  expect(await brief.calendar()).toEqual(refused(readBy("sam") + LEFT_OUT));
});

it("#3617: a turn run again after a usage limit keeps what it read before", async () => {
  const e = await engine();
  addPerson(e.db);
  const sams = e.wrote(SAMS);
  const mine = await e.mine();
  expect(await mine.read(sams)).toMatchObject(OK);
  e.end(mine.turnId, { status: "failed", failureKind: "usage-limit", resetsAt: 9_000 });
  e.commit("turn.retry.schedule", { turnId: mine.turnId }, OWNERS);
  const { events } = e.commit("turn.retry", { turnId: mine.turnId });
  const queued = events.find((event) => event.kind === "turn.queued")!;
  // Another chat's turn ends while it waits.
  e.wrote(OWNERS);
  e.commit("turn.begin", {
    turnId: queued.payload.turnId,
    subscriptionId: "codex",
    canSteer: true,
  });
  expect(await mine.calendar()).toEqual(refused(readBy("sam")));
});

it("#3617: a run that makes changes without asking can't read a chat with a Member's words, also once its bot is set to ask, and one that asks can until its bot is set not to", async () => {
  const e = await engine({ asks: false });
  const sams = e.wrote(SAMS);
  const alone = await e.mine();
  expect(await alone.read(sams)).toMatchObject(OK);
  addPerson(e.db);
  addPerson(e.db, "kit", "manager");
  const mine = await e.mine();
  expect(await mine.read(sams)).toEqual(refused(unasked("sam")));
  // A Manager's words are no reason, and a refused read is none against the accounts.
  expect(await mine.calendar()).toMatchObject(OK);
  const other = await e.mine();
  expect(await other.read(e.wrote(KITS))).toMatchObject(OK);
  // Its own chat is what it was given already, and a Member's own turn asks.
  const theirs = await e.mine(SAMS);
  expect(await theirs.read()).toMatchObject(OK);
  expect(await theirs.read(sams)).toMatchObject(OK);
  // Its program goes on as it was opened: refused stays refused, and the next message can.
  e.setAsks(true);
  for (const run of [mine, other])
    expect(await run.read(sams)).toEqual(refused(unasked("sam", "The next message can.")));
  const next = await e.mine();
  expect(await next.read(sams)).toMatchObject(OK);
  // One that began asking can't once its bot is set not to, and can again once it is set back.
  e.setAsks(false);
  expect(await next.read(sams)).toEqual(refused(unasked("sam")));
  e.setAsks(true);
  expect(await next.read(sams)).toMatchObject(OK);
});

it("#3617: a brief on a bot that doesn't ask leaves out the chats with a Member's words, and says so in one line", async () => {
  const e = await engine({ asks: false });
  addPerson(e.db);
  addPerson(e.db, "kit", "manager");
  const [owners, kits, sams] = [e.wrote(OWNERS), e.wrote(KITS), e.wrote(SAMS)];
  // One of Sam's with a question open counts once.
  e.question(e.begin(e.send(sams, SAMS)));
  const handed = async (since?: boolean) => {
    const mine = await e.mine();
    if (since !== undefined) e.setAsks(since);
    const { text, refused: no } = await mine.brief();
    expect(no).toBe(false);
    const { read } = e.record.view((state) => state.briefHandoff(mine.turnId))!;
    e.end(mine.turnId);
    return { ids: [owners, kits, sams].map((id) => text.includes(id)), read };
  };
  const without = await handed();
  expect(without.ids).toEqual([true, true, false]);
  expect(without.read).toMatchObject({ overnight: { handed: 2, total: 2 }, leftOut: 1 });
  expect(readLine(without.read)).toBe(
    "Read 1 bot's work since the last brief: 2 tasks. Left out 1 chat a Member wrote in, as this bot changes things without asking.",
  );
  // Set to ask in the middle of the run, it still leaves them out, and the next one has them.
  const { ids, read } = await handed(true);
  expect(ids).toEqual(without.ids);
  expect(read).toMatchObject({ leftOut: 1 });
  const whole = await handed();
  expect(whole.ids).toEqual([true, true, true]);
  expect(whole.read).not.toHaveProperty("leftOut");
  // Set not to ask in the middle of one that began asking, it leaves them out from then on.
  const off = await handed(false);
  expect(off.ids).toEqual(without.ids);
  expect(off.read).toMatchObject({ leftOut: 1 });
});

it.each([
  ["what they wrote there", false],
  ["a bot's reply from their words", true],
])(
  "#3617: once a Manager becomes a Member, a run that doesn't ask can't read a chat from before with %s, and its brief leaves it out",
  async (_, reply) => {
    const e = await engine({ asks: false });
    addPerson(e.db, "kit", "manager");
    const taskId = e.wrote(reply ? OWNERS : KITS);
    if (reply) {
      const turnId = e.begin(e.send(taskId, OWNERS));
      const startedBy = { botId: BOT, taskId, turnId, tool: "message_bot" };
      const started = e.commit("task.start", { botId: BOT, text: "Plan", startedBy });
      const child = started.events.find(({ kind }) => kind === "message.sent")!.taskId;
      e.end(turnId);
      // Given to the call that waited for it, from words of Kit's alone.
      e.db
        .prepare(
          "UPDATE handoffs SET reply_back = 4, person_id = 'kit', allowed = 'manage', given_at = 1 WHERE task_id = ?",
        )
        .run(String(child));
    }
    const leftOut = async () => {
      const mine = await e.mine();
      expect(await mine.brief()).toMatchObject(OK);
      const { read } = e.record.view((state) => state.briefHandoff(mine.turnId))!;
      e.end(mine.turnId);
      return (read as { leftOut?: number }).leftOut ?? 0;
    };
    expect(await (await e.mine()).read(taskId)).toMatchObject(OK);
    expect(await leftOut()).toBe(0);
    e.commit("person.role.set", { personId: "kit", role: "member" }, OWNERS);
    expect(await (await e.mine()).read(taskId)).toEqual(refused(unasked("kit")));
    expect(await leftOut()).toBe(1);
    // It goes by their role now.
    e.commit("person.role.set", { personId: "kit", role: "manager" }, OWNERS);
    expect(await (await e.mine()).read(taskId)).toMatchObject(OK);
  },
);

it("#3617: someone else's typed answer in the owner's chat ends its use of their accounts, said once in the chat after", async () => {
  const e = await engine();
  const tokens = ["kit", "sam"].map((person) =>
    addDevice(e.record, e.db, person, ["read", "operate", "manage"]),
  );
  const { port } = await serve(e.record);
  const [kit, sam] = await Promise.all(
    tokens.map(async (credential) => {
      const peer = await connect(port);
      peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential });
      return peer;
    }),
  );
  const before = async (peer: Peer, taskId: string, id: string) =>
    (await e.shown(peer, taskId)).requests.find((each) => each.id === id)?.endsAccountsOf;
  const lines = async (taskId: string) =>
    (await e.shown(e.me, taskId)).messages
      .filter((each) => (each.line as Frame | null)?.kind === "accounts-ended")
      .map(({ text, line }) => ({ text, line }));
  const answers = (turnId: string, requestId: string, answer: Frame, from: From) =>
    e.commit("request.answer", { turnId, requestId, answer }, from);

  const alone = await e.mine();
  const early = e.question(alone.turnId);
  expect(await before(kit!, alone.taskId, early)).toBeUndefined();
  answers(alone.turnId, early, { text: "Friday" }, PHONES);
  expect(await lines(alone.taskId)).toEqual([]);

  addPerson(e.db);
  addPerson(e.db, "kit", "manager");
  e.commit("owner.name.set", { name: "Theo" }, OWNERS);
  const mine = await e.mine();
  const options = [{ id: "1", label: "Friday" }];
  const [first, second, third] = [1, 2, 3].map(() => e.question(mine.turnId, options));
  // Not said before: only the person whose chat it is answers there.
  for (const peer of [e.me, kit!, sam!])
    expect(await before(peer, mine.taskId, first!)).toBeUndefined();

  // Choosing one of the bot's own options types nothing: only the rest of the turn does without.
  answers(mine.turnId, first!, { optionId: "1" }, KITS);
  expect(await mine.calendar()).toMatchObject({ refused: true });
  expect(await lines(mine.taskId)).toEqual([]);
  e.end(mine.turnId);
  const next = e.begin(e.send(mine.taskId, OWNERS));
  expect(await mine.calendar()).toMatchObject(OK);

  const asked = e.question(next);
  answers(next, asked, { text: "Friday" }, KITS);
  const text =
    "kit answered here, so this chat can't use the owner's connected accounts any more. A new chat can.";
  const said = [{ text, line: { kind: "accounts-ended", name: "kit", answered: true } }];
  expect(await lines(mine.taskId)).toEqual(said);
  // Closed already: nothing more is said, before or after.
  const again = e.question(next);
  expect(await before(kit!, mine.taskId, again)).toBeUndefined();
  answers(next, again, { text: "Saturday" }, KITS);
  answers(next, e.question(next), { text: "Sunday" }, PHONES);
  expect(await lines(mine.taskId)).toEqual(said);
  e.end(next);
  e.begin(e.send(mine.taskId, OWNERS));
  expect(await mine.calendar()).toMatchObject({ refused: true });
  void [second, third];
});

it("#3617: an answer typed once the turn is over ends it too, and one on a device nobody was given names nobody", async () => {
  const e = await engine();
  addPerson(e.db);
  const mine = await e.mine();
  const requestId = e.question(mine.turnId);
  e.end(mine.turnId);
  const answer = { text: "Friday" };
  const { events } = e.commit("request.answer", { turnId: mine.turnId, requestId, answer }, PHONES);
  const sent = events.filter((event) => event.kind === "message.sent");
  expect(sent.map(({ payload }) => payload.line)).toEqual([
    undefined,
    { kind: "accounts-ended", answered: true },
  ]);
  expect(sent[1]!.payload.text).toMatch(/^Someone else answered here, /);
  expect(sent[1]!.payload.ordinal).toBe((sent[0]!.payload.ordinal as number) + 1);
  // Taken back while it waits, the line goes too and the question is open as before.
  e.commit("queued.cancel", { messageId: sent[0]!.payload.messageId }, PHONES);
  const { messages, requests } = e.record.snapshot(mine.taskId);
  expect(messages.map(({ line }) => line?.kind)).not.toContain("accounts-ended");
  expect(requests).toMatchObject([{ id: requestId, status: "open" }]);
});

it("#3617: someone else's first message in the owner's chat ends its use of their accounts too, said once, also for one that waits", async () => {
  const e = await engine();
  const early = e.wrote(OWNERS);
  // Before a team nothing is said, and nothing ends.
  expect(ending(e.commit("message.send", { taskId: early, text: "Hi" }, PHONES))).toEqual([]);
  addPerson(e.db);
  addPerson(e.db, "kit", "manager");
  const say = (taskId: string, from: From) =>
    ending(e.commit("message.send", { taskId, text: "Hi" }, from));

  const owners = e.wrote(OWNERS);
  expect(say(owners, OWNERS)).toEqual([]);
  expect(say(owners, KITS)).toEqual([wroteHere(owners, "kit")]);
  for (const from of [KITS, SAMS, OWNERS]) expect(say(owners, from)).toEqual([]);
  const nobodys = e.wrote(OWNERS);
  expect(say(nobodys, PHONES)).toEqual([wroteHere(nobodys)]);

  // One that waits for its own turn is told of as it comes, after the message.
  const chat = e.wrote(OWNERS);
  const messageId = e.send(chat, OWNERS);
  const turnId = e.record.view((state) => state.turnOfMessage(messageId))!.id;
  e.commit("turn.begin", { turnId, subscriptionId: "codex", canSteer: false });
  const waits = e.commit("message.send", { taskId: chat, text: "Next" }, KITS);
  expect(ending(waits)).toEqual([wroteHere(chat, "kit")]);
  const [message, line] = waits.events.filter(({ kind }) => kind === "message.sent");
  expect(message!.payload.startsTurn).toEqual(expect.any(String));
  expect(line!.payload.ordinal).toBe((message!.payload.ordinal as number) + 1);
  // Taken back while it waits, its line goes with it, and is said again with the next.
  const kept = () => e.record.snapshot(chat).messages.filter((each) => each.line !== null);
  const [first, second] = [waits, e.commit("message.send", { taskId: chat, text: "Then" }, SAMS)];
  expect(ending(second)).toEqual([]);
  const back = e.commit("queued.cancel", { messageId: first.receipt.made[0]! }, KITS);
  // Sam's words are still there, so it says Sam's name now.
  expect(ending(back)).toEqual([wroteHere(chat, "sam")]);
  expect(kept()).toHaveLength(1);
  const last = e.commit("queued.cancel", { messageId: second.receipt.made[0]! }, SAMS);
  expect(last.events.map(({ kind }) => kind)).toEqual(["turn.cancelled", "turn.cancelled"]);
  expect(kept()).toEqual([]);
  const again = e.commit("message.send", { taskId: chat, text: "Next" }, KITS);
  expect(ending(again)).toEqual([wroteHere(chat, "kit")]);
  e.end(turnId);
  e.begin(again.receipt.made[0]!);
  expect(await (await e.session(chat)).calendar()).toMatchObject({ refused: true });
});

it("#3617: the line goes by whose words ended the use, so a new name leaves it as it is, and one with nothing left to end isn't said", async () => {
  const e = await engine();
  addPerson(e.db);
  addPerson(e.db, "kit", "manager");
  const write = (taskId: string, from: From) =>
    e.commit("message.send", { taskId, text: "Next" }, from).receipt.made[0]!;
  const back = (messageId: string, from: From) => e.commit("queued.cancel", { messageId }, from);
  const lines = (taskId: string) =>
    e.record
      .snapshot(taskId)
      .messages.filter(({ line }) => line !== null)
      .map(({ id, line }) => ({ id, line }));

  // Answered once the turn is over, so the answer waits, behind one that runs.
  const { taskId, turnId } = await e.mine();
  const requestId = e.question(turnId);
  e.end(turnId);
  const next = e.send(taskId, OWNERS);
  const running = e.record.view((state) => state.turnOfMessage(next))!.id;
  e.commit("turn.begin", { turnId: running, subscriptionId: "codex", canSteer: false });
  e.commit("request.answer", { turnId, requestId, answer: { text: "Friday" } }, KITS);
  const said = lines(taskId);
  expect(said).toMatchObject([{ line: { name: "kit", answered: true } }]);
  const kits = write(taskId, KITS);
  write(taskId, SAMS);
  e.db.exec("UPDATE people SET name = 'Noor' WHERE id = 'kit'");
  expect(back(kits, KITS).events.map(({ kind }) => kind)).toEqual(["turn.cancelled"]);
  expect(lines(taskId)).toEqual(said);

  // With no account left to the bot, the line goes and none about Sam's words takes its place.
  const off = { connectionId: e.desk, botId: BOT, capability: "calendar-read", mode: "off" };
  e.commit("grant.set", { ...off, reviewed: e.record.shell().sequence });
  const answer = e.record.snapshot(taskId).messages.find(({ answers }) => answers !== undefined)!;
  expect(ending(back(answer.id, KITS))).toEqual([]);
  expect(lines(taskId)).toEqual([]);
  expect(e.record.view((state) => state.peopleIn(taskId))).toContain("sam");
});

it("#3617: nothing is said of the owner's accounts where someone else's words take none away", async () => {
  const e = await engine();
  addPerson(e.db);
  addPerson(e.db, "kit", "manager");
  // A chat of their own never used them.
  const made = e.commit("task.create", { botId: BOT }, KITS);
  const kits = String(made.events[0]!.taskId);
  expect(ending(e.commit("message.send", { taskId: kits, text: "Hi" }, KITS))).toEqual([]);
  // Nor could a bot that no account is allowed to.
  const owners = e.wrote(OWNERS);
  const off = { connectionId: e.desk, botId: BOT, capability: "calendar-read", mode: "off" };
  e.commit("grant.set", { ...off, reviewed: e.record.shell().sequence });
  expect(ending(e.commit("message.send", { taskId: owners, text: "Hi" }, KITS))).toEqual([]);
});

it("#3617: what a bot brings into the owner's chat from someone else's words ends it too, and says so", async () => {
  const e = await engine();
  addPerson(e.db);
  addPerson(e.db, "kit", "manager");
  /** A chat another one's running turn starts, and that turn. */
  const started = async (tool: string, replyBack = true) => {
    const { taskId, turnId } = await e.mine();
    const startedBy = { botId: BOT, taskId, turnId, tool };
    const task = { botId: BOT, text: "Plan", replyBack, startedBy };
    const { events } = e.commit("task.start", task);
    const sent = events.find(({ kind }) => kind === "message.sent")!;
    return { source: taskId, taskId: String(sent.taskId), first: String(sent.payload.messageId) };
  };
  // A chat it starts for them is new, so nothing is taken away there.
  const from = await e.mine(KITS).then(({ taskId, turnId }) => ({ taskId, turnId }));
  const startedBy = { botId: BOT, ...from, tool: "start_task" };
  expect(ending(e.commit("task.start", { botId: BOT, text: "Plan", startedBy }))).toEqual([]);

  // What comes back to the owner's chat from one where someone else wrote since.
  const asked = await started("message_bot");
  const turnId = e.begin(asked.first);
  e.commit("message.send", { taskId: asked.taskId, text: "Me too" }, KITS);
  const reply = { turnId, messageId: randomUUID(), text: "Here.", whole: true };
  e.commit("turn.message", reply);
  const back = e.commit("turn.end", { turnId, status: "finished" });
  expect(ending(back)).toEqual([wroteHere(asked.source)]);

  // The same given to the call that waited for it.
  const waited = await started("message_bot", false);
  const first = e.begin(waited.first);
  e.commit("message.send", { taskId: waited.taskId, text: "Me too" }, KITS);
  e.end(first);
  const given = e.commit("handoff.replied", { taskId: waited.taskId });
  expect(ending(given)).toEqual([wroteHere(waited.source)]);
});

it("#3617: a message someone else sends from the owner's chat to another bot ends it there, and a run that reads that chat can't use them", async () => {
  const e = await engine();
  addPerson(e.db);
  addPerson(e.db, "kit", "manager");
  e.db.exec(`INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status)
             VALUES ('bo', 'Bo', 'null', 'codex', 'full', 0, 'ready')`);
  const handTo = (taskId: string, from: From) =>
    e.commit("task.handTo", { taskId, botId: "bo", text: "Plan this" }, from);
  const owners = e.wrote(OWNERS);
  expect(ending(handTo(owners, OWNERS))).toEqual([]);
  expect(ending(handTo(owners, KITS))).toEqual([wroteHere(owners, "kit")]);
  const mine = await e.mine();
  expect(await mine.read(owners)).toMatchObject(OK);
  expect(await mine.calendar()).toEqual(refused(readBy("kit")));
});

it("#3617: the owner's routine with words someone else changed runs in a new chat, and the one it kept goes on using their accounts", async () => {
  const e = await engine();
  addPerson(e.db);
  addPerson(e.db, "kit", "manager");
  const schedule = { kind: "once", at: 86_400_000 };
  const routine = { botId: BOT, name: "Morning", text: "Plan", target: "one-task", schedule };
  const checkInId = e.commit("checkin.create", routine, OWNERS).receipt.made[0]!;
  const run = () => {
    const ran = e.commit("checkin.run", { checkInId }, OWNERS);
    const { taskId, payload } = ran.events.find(({ kind }) => kind === "message.sent")!;
    e.end(e.begin(String(payload.messageId)));
    return { taskId: String(taskId), said: ending(ran) };
  };
  const { taskId, said } = run();
  expect(said).toEqual([]);
  e.commit("checkin.update", { checkInId, text: "Plan my day" }, KITS);
  const next = run();
  expect(next.taskId).not.toBe(taskId);
  expect(next.said).toEqual([]);
  expect(run()).toEqual(next);
  e.begin(e.send(taskId, OWNERS));
  expect(await (await e.session(taskId)).calendar()).toMatchObject(OK);
});

it("#3617: a press by someone else on a card keeps the owner's accounts out of the rest of its turn alone", async () => {
  const e = await engine();
  addPerson(e.db);
  addPerson(e.db, "kit", "manager");
  const mine = await e.mine();
  const card = (turnId: string, from: From, optionId: string) => {
    const requestId = randomUUID();
    const options = ["allow_once", "decline"].map((id) => ({ id, label: id }));
    const asks = { kind: "approval", prompt: "Run it?", options, status: "open" };
    e.commit("turn.request", { turnId, requestId, ...asks });
    e.commit("request.answer", { turnId, requestId, answer: { optionId } }, from);
  };
  card(mine.turnId, OWNERS, "allow_once");
  expect(await mine.calendar()).toMatchObject(OK);
  card(mine.turnId, KITS, "decline");
  expect(await mine.calendar()).toMatchObject({ refused: true });
  e.end(mine.turnId);
  e.begin(e.send(mine.taskId, OWNERS));
  expect(await mine.calendar()).toMatchObject(OK);
});

it("#3617: a routine runs with the owner's accounts while its words are theirs, and an edit of its time or its switch keeps them", async () => {
  const e = await engine();
  addPerson(e.db);
  addPerson(e.db, "kit", "manager");
  const token = addDevice(e.record, e.db, "kit", ["read", "operate", "manage"]);
  const { port } = await serve(e.record, { readers: e.record.readers() });
  const kit = await connect(port);
  kit.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: token });
  const ask = async (peer: Peer, kind: string, payload: Frame) => {
    const id = randomUUID();
    peer.send({ t: "read", id, kind, payload });
    for (;;) {
      const frame = await peer.next();
      if (frame.id === id) return frame.value as Frame;
    }
  };
  const schedule = { kind: "once", at: 86_400_000 };
  const routine = { botId: BOT, name: "Morning", text: "Plan", target: "new-task", schedule };
  const checkInId = e.commit("checkin.create", routine, OWNERS).receipt.made[0]!;
  const told = async (peer: Peer) => {
    const one = await ask(peer, "checkin.get", { checkInId });
    const { checkIns } = (await ask(peer, "checkins.list", { botId: BOT })) as {
      checkIns: Frame[];
    };
    expect(checkIns[0]!.cantReword).toBe(one.cantReword);
    return one.cantReword;
  };
  const run = async () => {
    const { events } = e.commit("checkin.run", { checkInId }, KITS);
    const { taskId, payload } = events.find((event) => event.kind === "message.sent")!;
    const turnId = e.begin(String(payload.messageId));
    const { refused: no } = await (await e.session(String(taskId))).calendar();
    e.end(turnId);
    return no;
  };
  expect([await told(kit), await told(e.me)]).toEqual([true, undefined]);
  expect(await run()).toBe(false);
  e.commit("checkin.update", { checkInId, schedule: { kind: "once", at: 90_000_000 } }, KITS);
  e.commit("checkin.disable", { checkInId }, KITS);
  e.commit("checkin.enable", { checkInId }, KITS);
  expect(await told(kit)).toBe(true);
  expect(await run()).toBe(false);
  e.commit("checkin.update", { checkInId, text: "Plan it all" }, KITS);
  expect(await told(kit)).toBeUndefined();
  expect(await run()).toBe(true);
});

it("#3617: a routine of the owner's that keeps one chat is told what it can't use there once someone else wrote in it", async () => {
  const e = await engine();
  const schedule = { kind: "once", at: 86_400_000 };
  const routine = { botId: BOT, name: "Morning", text: "Plan", target: "one-task", schedule };
  const make = (from: From) => e.commit("checkin.create", routine, from).receipt.made[0]!;
  const [mine, kits] = [make(OWNERS), make(KITS)];
  // Its first run makes the chat it keeps.
  const { events } = e.commit("checkin.run", { checkInId: mine }, OWNERS);
  const first = events.find((event) => event.kind === "message.sent")!;
  const taskId = String(first.taskId);
  e.end(e.begin(String(first.payload.messageId)));
  const told = (id: string) => e.record.view((state) => accountsLeftOut(state, id, taskId));
  addPerson(e.db);
  addPerson(e.db, "kit", "manager");
  expect(told(mine)).toBeUndefined();
  e.end(e.begin(e.send(taskId, KITS)));
  expect(told(mine)).toBe(
    "This chat can't use the owner's connected accounts any more, because kit wrote in it. If this routine needs them, say in your reply what you left out, and that a new chat brings it back.",
  );
  // Another person's routine never had them, and neither has a bot with none of the owner's.
  expect(told(kits)).toBeUndefined();
  const { sequence: reviewed } = e.record.shell();
  const grant = { connectionId: e.desk, botId: BOT, capability: "calendar-read", mode: "off" };
  e.commit("grant.set", { ...grant, reviewed });
  expect(told(mine)).toBeUndefined();
});

const NOT_THEIRS = "Not everything said in this task is known to be from the person who connected";

it("#4187: with no team and nothing from Slack or Discord, a call made after its turn ended is as ever", async () => {
  const e = await engine();
  const mine = await e.mine();
  e.commit("task.rename", { taskId: e.wrote(OWNERS), title: "Ferry times" }, OWNERS);
  e.end(mine.turnId);
  expect((await mine.tasks()).text).toContain("Ferry times");
  // First, as what is read of an account stays out of the profile (#5570).
  expect(await mine.remember("personal")).toMatchObject(OK);
  expect(await mine.calendar()).toMatchObject(OK);
  expect(e.files("Sails on Sundays")).toEqual([join("profile", "USER.md")]);
});

for (const team of [false, true]) {
  const engineWith = async (settings: { asks?: boolean } = {}) => {
    const e = await engine(settings);
    if (team) addPerson(e.db);
    return e;
  };
  const when = team ? "with a team" : "with no team";

  it(`#4187: ${when}, words from Slack or Discord keep the owner's accounts and profile out of every run in their chat`, async () => {
    const e = await engineWith();
    for (const via of ["slack", "discord"] as const) {
      const { taskId, messageId } = e.service(via);
      const profile = (turnId: string) =>
        e.record.view((state) => [
          wordsMayUseProfile(state, turnId),
          chatMayUseProfile(state, taskId),
        ]);
      const first = e.begin(messageId);
      expect(await (await e.session(taskId)).calendar()).toMatchObject({ refused: true });
      expect(profile(first)).toEqual([false, false]);
      // Nor is it the owner's word for what only the owner may do.
      expect(e.record.view((state) => ownersTurn(state, first))).toBe(false);
      e.end(first);
      // The owner goes on there in Clawtrate: their words come after the others.
      const here = e.begin(e.send(taskId, OWNERS));
      const { text, refused: no } = await (await e.session(taskId)).calendar();
      expect([no, text]).toEqual([true, expect.stringContaining(NOT_THEIRS)]);
      expect(profile(here)).toEqual([false, false]);
    }
    expect(e.fake.api).toEqual([]);
    // The owner's own chats are as ever.
    const mine = await e.mine();
    expect(await mine.calendar()).toMatchObject(OK);
    expect(e.record.view((state) => chatMayUseProfile(state, mine.taskId))).toBe(true);
    expect(e.record.view((state) => ownersTurn(state, mine.turnId))).toBe(true);
  });

  it(`#3873: ${when}, words from Slack or Discord in the chat, or read in another, count beside a person's own message`, async () => {
    const e = await engineWith();
    const own = (turnId: string) => e.record.view((state) => ownWords(state, turnId));
    const chats = (["slack", "discord"] as const).map((via) => e.linked(via));
    for (const taskId of chats) {
      const here = e.begin(e.send(taskId, OWNERS));
      expect(own(here)).toEqual({ ids: [expect.any(String)], others: "here" });
      e.end(here);
    }
    for (const taskId of chats) {
      const mine = await e.mine();
      expect(own(mine.turnId)).toEqual({ ids: [expect.any(String)] });
      expect(await mine.read(taskId)).toMatchObject(OK);
      expect(own(mine.turnId)).toMatchObject({ others: "read" });
      e.end(mine.turnId);
    }
  });

  it(`#5129: ${when}, a message from Slack or Discord never sets what the bot asks about first`, async () => {
    const e = await engineWith();
    const list = () => e.record.view((state) => state.bot(BOT)?.askFirst);
    const set = { name: "message_bot" };
    const text = "Ask me before Message bot";
    for (const via of ["slack", "discord"] as const) {
      const { taskId, messageId } = e.service(via, undefined, { text });
      const turnId = e.begin(messageId);
      const { call } = await e.session(taskId);
      expect(await call("ask_before_each_use", set)).toEqual(
        refused(settingNotTheOwner("the bot's settings")),
      );
      expect(list()).toEqual([]);
      // Nothing is asked and no line is written: the chat has that message alone.
      const { requests, messages } = await e.shown(e.me, taskId);
      expect([requests, messages.map(({ id }) => id)]).toEqual([[], [messageId]]);
      e.end(turnId);
    }
    // Asked for in a chat of the owner's own, it is set.
    const mine = await e.mine();
    expect(await mine.call("ask_before_each_use", set)).toMatchObject(OK);
    expect(list()).toEqual(["mcp__clawtrate__message_bot"]);
  });

  it(`#4187: ${when}, a routine of the owner's is told that words from Slack ended the use of their accounts in its chat`, async () => {
    const e = await engineWith();
    const schedule = { kind: "once", at: 86_400_000 };
    const routine = { botId: BOT, name: "Morning", text: "Plan", target: "one-task", schedule };
    const checkInId = e.commit("checkin.create", routine, OWNERS).receipt.made[0]!;
    const { events } = e.commit("checkin.run", { checkInId }, OWNERS);
    const { taskId, payload } = events.find((event) => event.kind === "message.sent")!;
    e.end(e.begin(String(payload.messageId)));
    const told = () => e.record.view((state) => accountsLeftOut(state, checkInId, String(taskId)));
    expect(told()).toBeUndefined();
    e.service("slack", String(taskId));
    expect(told()).toContain("because someone in Slack wrote in it");
  });

  it(`#4187: ${when}, a call made after its turn ended has no account, profile, memory or settings once a message came from Slack`, async () => {
    const e = await engineWith();
    const { taskId, messageId } = e.service("slack");
    e.end(e.begin(messageId));
    // The owner goes on there, and in a chat of their own reads what came from Slack.
    const here = { taskId, turnId: e.begin(e.send(taskId, OWNERS)), ...(await e.session(taskId)) };
    const reads = await e.mine();
    expect(await reads.read(taskId)).toMatchObject(OK);
    const noTurn = expect.stringContaining("This task has no turn running");
    for (const chat of [here, reads]) {
      expect(await chat.calendar()).toMatchObject({ refused: true });
      e.end(chat.turnId);
      expect(await chat.calendar()).toMatchObject({ refused: true });
      for (const scope of ["personal", "bot", "task"])
        expect(await chat.remember(scope)).toEqual({ refused: true, text: noTurn });
      expect(await chat.rename()).toEqual({ refused: true, text: noTurn });
    }
    // The titles of the bot's other chats are the owner's too.
    e.commit("task.rename", { taskId: e.wrote(OWNERS), title: "Ferry times" }, OWNERS);
    expect((await reads.tasks()).text).not.toContain("Ferry times");
    // Deleting the chat takes back nothing a session has read of it.
    e.commit("task.delete", { taskId }, OWNERS);
    expect(await reads.calendar()).toMatchObject({ refused: true });
    expect(await reads.remember("personal")).toEqual({ refused: true, text: noTurn });
    expect(await reads.rename()).toEqual({ refused: true, text: noTurn });
    expect(e.fake.api).toEqual([]);
    expect(e.files("Sails on Sundays")).toEqual([]);
  });

  it(`#4187: ${when}, read_task never has a message from Slack that waits for Start, there or elsewhere`, async () => {
    const e = await engineWith();
    const { taskId: slack, messageId } = e.service("slack");
    const answered = e.begin(messageId);
    e.commit("turn.hand", { turnId: answered, told: [] });
    e.end(answered);
    e.service("slack", slack, { text: "Sink the ferry", waits: true });
    e.begin(e.send(slack, OWNERS));
    const [there, elsewhere] = [await e.session(slack), await e.mine()];
    for (const { text, refused: no } of [await there.read(), await elsewhere.read(slack)]) {
      expect([no, text.includes("Hello")]).toEqual([false, true]);
      expect(text).not.toContain("Sink the ferry");
    }
  });

  it(`#4187: ${when}, what a bot brings into another chat from one with words from Slack keeps them out there too, also once the first chat is deleted`, async () => {
    const e = await engineWith();
    const slack = e.linked();
    const running = e.begin(e.send(slack, OWNERS));
    const startedBy = { botId: BOT, taskId: slack, turnId: running, tool: "start_task" };
    const { events } = e.commit("task.start", { botId: BOT, text: "Plan", startedBy });
    const sent = events.find(({ kind }) => kind === "message.sent")!;
    const taskId = String(sent.taskId);
    e.end(e.begin(String(sent.payload.messageId)));
    const turnId = e.begin(e.send(taskId, OWNERS));
    const there = await e.session(taskId);
    for (const deleted of [false, true]) {
      if (deleted) {
        e.end(running);
        e.commit("task.delete", { taskId: slack }, OWNERS);
      }
      expect(await there.calendar()).toMatchObject({ refused: true });
      expect(await there.remember("personal")).toMatchObject({ refused: true });
      expect(e.record.view((state) => chatMayUseProfile(state, taskId))).toBe(false);
      expect(e.record.view((state) => wordsMayUseProfile(state, turnId))).toBe(false);
    }
  });

  it(`#4187: ${when}, a turn elsewhere reads a chat with words from Slack or uses the owner's accounts, never both`, async () => {
    const e = await engineWith();
    const slack = e.linked();
    const reads = await e.mine();
    expect(await reads.read(slack)).toMatchObject(OK);
    expect(await reads.calendar()).toEqual(refused(readBy("someone in Slack")));
    const uses = await e.mine();
    expect(await uses.calendar()).toMatchObject(OK);
    expect(await uses.read(slack)).toEqual(refused(USED));
    expect(await uses.brief()).toEqual(refused(USED));
  });

  /** A bot team led by the bot, its chat, and the other bot in it: `ask` has `from`'s run ask it. */
  const inTeam = async () => {
    const e = await engineWith();
    e.db.exec(`INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status)
      VALUES ('bot-2', 'June', 'null', 'codex', 'ask', 0, 'ready')`);
    const members = [BOT, "bot-2"].map((botId) => ({ botId, role: "" }));
    const homes = { name: "Homes", goal: null, leadBotId: BOT, members };
    const teamId = e.commit("botTeam.create", homes, OWNERS).receipt.made[0]!;
    return onTeam(e, teamId);
  };
  const onTeam = (e: Awaited<ReturnType<typeof engine>>, teamId: string) => {
    const lead = async () => {
      const taskId = e.commit("botTeam.chat", { teamId }, OWNERS).receipt.made[0]!;
      const turnId = e.begin(e.send(taskId, OWNERS));
      return { taskId, turnId, ...(await e.session(taskId)) };
    };
    const ask = (from: { taskId: string; turnId: string }, replyBack = true) => {
      const { taskId, turnId } = from;
      const startedBy = { botId: BOT, taskId, turnId, tool: "message_bot" };
      const task = { botId: "bot-2", text: "Plan", replyBack, startedBy };
      const { events } = e.commit("task.start", task);
      const sent = events.find(({ kind }) => kind === "message.sent")!;
      return { taskId: String(sent.taskId), turnId: e.begin(String(sent.payload.messageId)) };
    };
    /** Whether the run's words may use the owner's accounts, their profile, change settings, and are theirs. */
    const may = ({ taskId, turnId }: { taskId: string; turnId: string }) =>
      e.record.view((state) => [
        wordsMayUse(state, turnId, state.ownerPerson()),
        wordsMayUseProfile(state, turnId) && chatMayUseProfile(state, taskId),
        wordsMayManage(state, turnId),
        ownersTurn(state, turnId),
      ]);
    /** The run stops at its plan's limit, the engine starts again on its home, and it is tried again. */
    const limited = async ({ taskId, turnId }: { taskId: string; turnId: string }) => {
      e.end(turnId, { status: "failed", failureKind: "usage-limit", resetsAt: 9_000 });
      e.commit("turn.retry.schedule", { turnId }, OWNERS);
      const next = onTeam(await e.restart(), teamId);
      next.commit("turn.retry", { turnId });
      const again = next.record.view((state) => state.activeTurns(taskId))[0]!;
      expect(again.retryOf).toBe(turnId);
      next.commit("turn.begin", { turnId: again.id, subscriptionId: "codex", canSteer: true });
      return { e: next, run: { taskId, turnId: again.id } };
    };
    /** The turns the record keeps as given words from there. */
    const marked = () =>
      e.db
        .prepare("SELECT id FROM turns WHERE read_service = 1")
        .all()
        .map(({ id }) => id);
    return { ...e, lead, ask, may, limited, marked };
  };
  const OWNS = [true, true, true, true];
  const NOTHING = [false, false, false, false];

  it(`#4187: ${when}, what the lead of a bot team hands on once it read words from Slack is not taken as the owner's`, async () => {
    const e = await inTeam();
    const slack = e.linked();
    e.service("slack", slack, { text: "Sink the ferry", waits: true });
    const lead = await e.lead();
    // Until it reads them, and in a run that doesn't, what it asks is the owner's as ever.
    expect(e.may(e.ask(lead))).toEqual(OWNS);
    const { text, refused: no } = await lead.read(slack);
    expect([no, text.includes("Sink the ferry")]).toEqual([false, false]);
    const asked = e.ask(lead);
    expect(e.may(asked)).toEqual(NOTHING);
    expect(e.may(e.ask(await e.lead()))).toEqual(OWNS);
    // What that bot starts in its turn, and what comes back from it, no more so.
    const answer = { turnId: asked.turnId, messageId: randomUUID(), text: "Here.", whole: true };
    e.commit("turn.message", answer);
    e.end(lead.turnId);
    e.end(asked.turnId);
    const back = e.record.view((state) => state.activeTurns(lead.taskId))[0]!;
    e.begin(back.messageId);
    expect(e.may({ taskId: lead.taskId, turnId: back.id })).toEqual(NOTHING);
    expect(await lead.calendar()).toMatchObject({ refused: true });
    expect(e.fake.api).toEqual([]);
  });

  for (const waits of [false, true])
    it(`#4187: ${when}, an answer a bot gives a team's chat ${waits ? "whose call waited for it " : ""}once it read words from Slack is not taken as the owner's there`, async () => {
      const e = await inTeam();
      const slack = e.service("slack", undefined, { botId: "bot-2" });
      e.end(e.begin(slack.messageId));
      const lead = await e.lead();
      expect(await lead.calendar()).toMatchObject(OK);
      const asked = e.ask(lead, !waits);
      expect(await (await e.session(asked.taskId, "bot-2")).read(slack.taskId)).toMatchObject(OK);
      const answer = { turnId: asked.turnId, messageId: randomUUID(), text: "Here.", whole: true };
      e.commit("turn.message", answer);
      if (!waits) e.end(lead.turnId);
      e.end(asked.turnId);
      let { turnId } = lead;
      if (waits) e.commit("handoff.replied", { taskId: asked.taskId });
      else {
        const back = e.record.view((state) => state.activeTurns(lead.taskId))[0]!;
        turnId = e.begin(back.messageId);
      }
      expect(e.may({ taskId: lead.taskId, turnId })).toEqual(NOTHING);
      expect(await lead.calendar()).toMatchObject({ refused: true });
    });

  it(`#4187: ${when}, a run started again after a plan's limit, and one handed a brief, hand on the words from Slack they read as not the owner's`, async () => {
    const e = await inTeam();
    const slack = e.linked();
    const lead = await e.lead();
    expect(await lead.read(slack)).toMatchObject(OK);
    const limit = { failureKind: "usage-limit", resetsAt: 9_000 };
    e.end(lead.turnId, { status: "failed", ...limit });
    e.commit("turn.retry.schedule", { turnId: lead.turnId }, OWNERS);
    e.commit("turn.retry", { turnId: lead.turnId });
    const again = e.record.view((state) => state.activeTurns(lead.taskId))[0]!;
    e.commit("turn.begin", { turnId: again.id, subscriptionId: "codex", canSteer: true });
    expect(e.may(e.ask({ taskId: lead.taskId, turnId: again.id }))).toEqual(NOTHING);

    const routine = {
      ...{ botId: BOT, name: "Brief", text: "Plan", target: "new-task", purpose: "brief" },
      schedule: { kind: "once", at: 86_400_000 },
      reads: [{ kind: "overnight" }],
      deliver: { chat: true, phone: false },
    };
    const checkInId = e.commit("checkin.create", routine, OWNERS).receipt.made[0]!;
    const { events } = e.commit("checkin.run", { checkInId }, OWNERS);
    const sent = events.find((event) => event.kind === "message.sent")!;
    const [taskId, turnId] = [String(sent.taskId), e.begin(String(sent.payload.messageId))];
    const ids = { botId: BOT, taskId, turnId, asksChanges: true };
    let handed: StoredEvent | undefined;
    freezeBrief(e.record, ids, (given) => {
      [handed] = e.commit("brief.hand", given).events;
    });
    // It is the engine's own to know: no app is sent it.
    const view = {
      retries: true,
      recovery: true,
      quotes: true,
      mail: true,
      files: true,
      mailFiles: true,
      t3Code: true,
      drafts: true,
    };
    expect(handed!.payload.readService).toBe(true);
    expect(viewEvent(handed!, { ...view, progress: true }).payload).not.toHaveProperty(
      "readService",
    );
    const { sources } = e.record.view((state) => state.briefHandoff(turnId))!;
    expect(sources).toContainEqual(expect.objectContaining({ kind: "task", id: slack }));
    expect(e.may(e.ask({ taskId, turnId }))).toEqual(NOTHING);
    // Also once the chat it was made from is gone.
    e.commit("task.delete", { taskId: slack }, OWNERS);
    expect(e.may(e.ask({ taskId, turnId }))).toEqual(NOTHING);
    expect(await (await e.session(taskId)).calendar()).toMatchObject({ refused: true });
  });

  it(`#4187: ${when}, a run tried again after a restart hands on the words from Slack its first try read as not the owner's, and can't use their accounts`, async () => {
    const before = await inTeam();
    const slack = before.linked();
    const lead = await before.lead();
    expect(await lead.read(slack)).toMatchObject(OK);
    const { e, run } = await before.limited(lead);
    const several = { several: true, allowed: "operate" };
    expect(e.record.view((state) => carriedFrom(state, run.turnId))).toEqual(several);
    expect(e.may(e.ask(run))).toEqual(NOTHING);
    expect(await (await e.session(run.taskId)).calendar()).toEqual(
      refused(readBy("someone in Slack or Discord")),
    );
    expect(e.fake.api).toEqual([]);
    const routine = {
      ...{ botId: BOT, taskId: run.taskId, turnId: run.turnId, name: "Tide", text: "Look" },
      schedule: { kind: "every", ms: 3_600_000 },
    };
    const made = e.commit("checkin.schedule", routine).receipt.made[0]!;
    expect(e.record.view((state) => state.checkInSpeaker(made))).toEqual({
      person: SEVERAL,
      allowed: "operate",
    });
  });

  it(`#4187: ${when}, an answer to a team's chat from a run tried again after a restart is not the owner's once its first try read words from Slack`, async () => {
    const before = await inTeam();
    const slack = before.service("slack", undefined, { botId: "bot-2" });
    before.end(before.begin(slack.messageId));
    const lead = await before.lead();
    const asked = before.ask(lead);
    before.end(lead.turnId);
    const june = await before.session(asked.taskId, "bot-2");
    expect(await june.read(slack.taskId)).toMatchObject(OK);
    const { e, run } = await before.limited(asked);
    const answer = { turnId: run.turnId, messageId: randomUUID(), text: "Here.", whole: true };
    e.commit("turn.message", answer);
    const { events } = e.commit("turn.end", { turnId: run.turnId, status: "finished" });
    const back = events.find(({ kind }) => kind === "message.sent")!;
    expect([back.taskId, back.payload.text]).toEqual([lead.taskId, "Here."]);
    const said = e.record.view((state) => state.speakerOf(String(back.payload.messageId)));
    expect(said).toEqual({ person: SEVERAL, allowed: "operate" });
  });

  it(`#4187: ${when}, a run tried again after a restart that read nothing from Slack goes by its own words as ever`, async () => {
    const before = await inTeam();
    before.linked();
    const lead = await before.lead();
    expect(await lead.read(before.wrote(OWNERS))).toMatchObject(OK);
    const { e, run } = await before.limited(lead);
    expect(e.may(e.ask(run))).toEqual(OWNS);
    expect(await (await e.session(run.taskId)).calendar()).toMatchObject(OK);
    expect(e.marked()).toEqual([]);
  });

  it(`#4187: ${when}, a run tried again after a restart can't read words from Slack once its first try used the owner's accounts, and one that didn't can`, async () => {
    for (const uses of [true, false]) {
      const before = await inTeam();
      const slack = before.linked();
      const lead = await before.lead();
      if (uses) expect(await lead.calendar()).toMatchObject(OK);
      const { e, run } = await before.limited(lead);
      const again = await e.session(run.taskId);
      const read = await again.read(slack);
      const brief = await again.brief();
      if (uses) {
        expect([read, brief]).toEqual([refused(USED), refused(USED)]);
        expect(e.marked()).toEqual([]);
        // The next message can.
        e.end(run.turnId);
        e.begin(e.send(run.taskId, OWNERS));
        expect(await again.read(slack)).toMatchObject(OK);
      } else expect([read, brief]).toMatchObject([OK, OK]);
    }
  });

  it(`#4187: ${when}, an account is not used when that can't be kept with the run`, async () => {
    const e = await inTeam();
    const slack = e.linked();
    const lead = await e.lead();
    e.db.exec(`CREATE TRIGGER full BEFORE UPDATE OF used_account ON turns
      BEGIN SELECT RAISE(ABORT, 'full'); END`);
    expect(await lead.calendar()).toEqual({ refused: true, text: "The tool failed." });
    expect(e.fake.api).toEqual([]);
    expect(await lead.read(slack)).toMatchObject(OK);
  });

  it(`#4187: ${when}, of two uses of an account at once, one that fails takes back nothing of the other`, async () => {
    const e = await inTeam();
    const slack = e.linked();
    const lead = await e.lead();
    const held: ((status: number) => void)[] = [];
    let reached = () => {};
    e.fake.beforeApi = () =>
      new Promise((resolve) => {
        held.push((status) => {
          e.fake.apiStatus = status;
          resolve();
        });
        if (held.length === 2) reached();
      });
    const both = async () => {
      held.length = 0;
      const under = new Promise<void>((resolve) => (reached = resolve));
      const calls = [lead.calendar(), lead.calendar()];
      // A call that ends before both are held is never held: its answer fails the test at once.
      expect(await Promise.race([under, ...calls])).toBeUndefined();
      return calls;
    };
    // One fails while the other is under way, and then that one too: neither was made.
    const fail = await both();
    held[0]!(500);
    expect(await Promise.race(fail)).toMatchObject({ refused: true });
    expect(await lead.read(slack)).toEqual(refused(USED));
    held[1]!(500);
    await Promise.all(fail);
    const used = () => e.record.view((state) => state.usedAccount(lead.turnId));
    expect(used()).toBe(false);
    // One is made, then the other fails.
    const one = await both();
    held[0]!(200);
    expect(await Promise.race(one)).toMatchObject(OK);
    held[1]!(500);
    expect((await Promise.all(one)).filter((each) => each.refused).length).toBe(1);
    expect(used()).toBe(true);
    expect(await lead.read(slack)).toEqual(refused(USED));
  });

  it(`#4187: ${when}, a routine's run that used the owner's accounts is handed no brief made from words from Slack`, async () => {
    for (const [uses, service] of [
      [true, true],
      [true, false],
      [false, true],
    ]) {
      const e = await inTeam();
      if (service) e.linked();
      else e.wrote(OWNERS);
      const schedule = { kind: "once", at: 86_400_000 };
      const plain = { botId: BOT, name: "Morning", text: "Plan", target: "new-task", schedule };
      const checkInId = e.commit("checkin.create", plain, OWNERS).receipt.made[0]!;
      const { events } = e.commit("checkin.run", { checkInId }, OWNERS);
      const sent = events.find((event) => event.kind === "message.sent")!;
      const [taskId, turnId] = [String(sent.taskId), e.begin(String(sent.payload.messageId))];
      if (uses) expect(await (await e.session(taskId)).calendar()).toMatchObject(OK);
      // Made a brief's while its run is on, which a restart then starts again as one.
      const brief = { purpose: "brief", reads: [{ kind: "overnight" }] };
      const deliver = { chat: true, phone: false };
      e.commit("checkin.update", { checkInId, ...brief, deliver }, OWNERS);
      const ids = { botId: BOT, taskId, turnId, asksChanges: true };
      freezeBrief(e.record, ids, (given) => e.commit("brief.hand", given));
      const handed = e.record.view((state) => state.briefHandoff(turnId));
      expect(handed === undefined, `${uses} ${service}`).toBe(uses && service);
    }
  });

  it(`#4187: ${when}, that a run read words from Slack is kept until its own task is deleted, and nothing of it after`, async () => {
    const e = await inTeam();
    const slack = e.linked();
    const lead = await e.lead();
    expect(await lead.read(slack)).toMatchObject(OK);
    e.commit("task.delete", { taskId: slack }, OWNERS);
    expect(e.marked()).toEqual([lead.turnId]);
    expect(e.may(e.ask(lead))).toEqual(NOTHING);
    e.end(lead.turnId);
    expect(e.marked()).toEqual([lead.turnId]);
    e.commit("task.delete", { taskId: lead.taskId }, OWNERS);
    expect(e.marked()).toEqual([]);
  });

  it(`#4187: ${when}, a run is given no words from Slack when that can't be kept with it`, async () => {
    const e = await inTeam();
    const slack = e.linked();
    const lead = await e.lead();
    e.db.exec(`CREATE TRIGGER full BEFORE UPDATE OF read_service ON turns
      BEGIN SELECT RAISE(ABORT, 'full'); END`);
    const failed = { refused: true, text: "The tool failed." };
    expect(await lead.read(slack)).toEqual(failed);
    expect(await lead.brief()).toEqual(failed);
    expect(e.record.view((state) => state.briefHandoff(lead.turnId))).toBeUndefined();
    // It read nothing, so it is held to nothing.
    expect(e.may(e.ask(lead))).toEqual(OWNS);
    expect(await lead.calendar()).toMatchObject(OK);
    e.db.exec("DROP TRIGGER full");
    const next = await e.lead();
    expect(await next.read(slack)).toMatchObject(OK);
    expect(e.marked()).toEqual([next.turnId]);
  });

  if (team) {
    it("#3617: what a run hands on once it read a chat someone else wrote in isn't taken as the owner's, nor said with more than those words were", async () => {
      const e = await inTeam();
      addPerson(e.db, "kit", "manager");
      for (const [from, allowed] of [
        [SAMS, "operate"],
        [KITS, "manage"],
      ] as const) {
        const lead = await e.lead();
        expect(e.may(e.ask(lead))).toEqual(OWNS);
        expect(await lead.read(e.wrote(OWNERS))).toMatchObject(OK);
        expect(e.may(e.ask(lead))).toEqual(OWNS);
        const theirs = e.wrote(from);
        expect(await lead.read(theirs)).toMatchObject(OK);
        const hands = () => e.record.view((state) => carriedFrom(state, lead.turnId));
        expect(hands()).toEqual({ several: true, allowed });
        expect(e.may(e.ask(lead))).toEqual([false, false, from === KITS, false]);
        // Also once that chat is gone; the next message starts clean.
        e.commit("task.delete", { taskId: theirs }, OWNERS);
        expect(hands()).toEqual({ several: true, allowed });
        e.end(lead.turnId);
        const next = e.begin(e.send(lead.taskId, OWNERS));
        expect(e.may(e.ask({ taskId: lead.taskId, turnId: next }))).toEqual(OWNS);
      }
    });

    for (const how of ["read", "brief"] as const)
      it(`#3617: a run tried again after a restart can't use the owner's accounts once its first try was given someone else's chat by ${how === "read" ? "read_task" : "a brief"}, also when that chat is deleted`, async () => {
        const before = await inTeam();
        const sams = before.wrote(SAMS);
        const lead = await before.lead();
        expect(await (how === "read" ? lead.read(sams) : lead.brief())).toMatchObject(OK);
        const { e, run } = await before.limited(lead);
        e.commit("task.delete", { taskId: sams }, OWNERS);
        const again = await e.session(run.taskId);
        expect(await again.calendar()).toEqual(refused(readBy("someone else")));
        expect(e.may(e.ask(run))).toEqual(NOTHING);
        expect(e.fake.api).toEqual([]);
        // It can go on reading.
        expect(await again.read(e.wrote(SAMS))).toMatchObject(OK);
      });

    it("#3617: a routine's run that used the owner's accounts is handed no brief made from someone else's chat", async () => {
      for (const from of [SAMS, OWNERS]) {
        const e = await inTeam();
        e.wrote(from);
        const schedule = { kind: "once", at: 86_400_000 };
        const plain = { botId: BOT, name: "Morning", text: "Plan", target: "new-task", schedule };
        const checkInId = e.commit("checkin.create", plain, OWNERS).receipt.made[0]!;
        const { events } = e.commit("checkin.run", { checkInId }, OWNERS);
        const sent = events.find((event) => event.kind === "message.sent")!;
        const [taskId, turnId] = [String(sent.taskId), e.begin(String(sent.payload.messageId))];
        expect(await (await e.session(taskId)).calendar()).toMatchObject(OK);
        // Made a brief's while its run is on, which a restart then starts again as one.
        const brief = { purpose: "brief", reads: [{ kind: "overnight" }] };
        const deliver = { chat: true, phone: false };
        e.commit("checkin.update", { checkInId, ...brief, deliver }, OWNERS);
        const ids = { botId: BOT, taskId, turnId, asksChanges: true };
        freezeBrief(e.record, ids, (given) => e.commit("brief.hand", given));
        const handed = e.record.view((state) => state.briefHandoff(turnId));
        expect(handed === undefined).toBe(from === SAMS);
      }
    });
  }

  if (!team)
    it("#4187: with no team, a chat a phone with fewer rights wrote in is read as ever once a message came from Slack", async () => {
      const e = await engineWith({ asks: false });
      e.linked();
      const mine = await e.mine();
      expect(await mine.read(e.wrote({ ...PHONES, allowed: "operate" }))).toMatchObject(OK);
    });

  it(`#4187: ${when}, a run that changes things without asking can't read a chat with words from Slack, and its brief leaves it out and says so`, async () => {
    const e = await engineWith({ asks: false });
    const [owners, slack] = [e.wrote(OWNERS), e.linked()];
    if (team) e.wrote(SAMS);
    const mine = await e.mine();
    expect(await mine.read(slack)).toEqual(refused(unasked("someone in Slack")));
    const { text } = await mine.brief();
    expect([text.includes(owners), text.includes(slack)]).toEqual([true, false]);
    const { read } = e.record.view((state) => state.briefHandoff(mine.turnId))!;
    expect(readLine(read)).toBe(
      `Read 1 bot's work since the last brief: 1 task. Left out ${team ? "1 chat a Member wrote in and " : ""}1 chat with messages from Slack or Discord, as this bot changes things without asking.`,
    );
  });
}

describe("#3617: a phone nobody marked", () => {
  /**
   * The engine, the phone's own connection and its command's answer; with a team, unless `alone`,
   * and with a second such phone for `two`.
   */
  async function onPhone({ alone = false, two = false } = {}) {
    anyChat.on = !alone;
    onTestFinished(() => {
      anyChat.on = false;
    });
    const e = await engine();
    if (!alone) {
      addPerson(e.db);
      addPerson(e.db, "kit", "manager");
    }
    const [unmarked, kits] = [null, "kit"].map((person) =>
      addDevice(e.record, e.db, person, ["read", "operate", "manage"]),
    );
    const second = two ? addDevice(e.record, e.db, null, ["read", "operate"]) : undefined;
    e.db.prepare("UPDATE devices SET name = 'Tablet' WHERE rowid > 2").run();
    const server = await serve(e.record);
    const { port } = server;
    const me = await owner(port);
    const join = async (credential: string, at = port) => {
      const peer = await connect(at);
      peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential });
      return peer;
    };
    const phone = await join(unmarked!);
    const kit = () => join(kits!);
    const other = () => join(second!);
    const command = async (peer: Peer, kind: string, payload: Frame) => {
      const id = randomUUID();
      peer.send({ t: "command", id, kind, payload });
      for (;;) {
        const frame = await peer.next();
        if (frame.t !== "result" || frame.id !== id) continue;
        expect(frame, String(frame.reason)).toMatchObject({ ok: true });
        return frame.made as string[];
      }
    };
    /** Each way its person's words come into a chat whose turn runs. */
    const words = {
      message: ({ taskId }: { taskId: string }, queue = false) =>
        command(phone, "message.send", { taskId, text: "Friday", ...(queue && { queue }) }),
      "written answer": ({ turnId }: { turnId: string }) => {
        const answer = { turnId, requestId: e.question(turnId), answer: { text: "Friday" } };
        return command(phone, "request.answer", answer);
      },
    };
    const linesOf = (messages: Frame[]) =>
      messages.flatMap(({ line }) => (line === null ? [] : [line as Frame]));
    const lines = async (peer: Peer, taskId: string) =>
      linesOf((await e.shown(peer, taskId)).messages);
    /** The chat open in another window of the owner's: its next lines, as it is sent anew. */
    const opened = async (taskId: string) => {
      const window = await owner(port);
      window.send({ t: "follow", stream: "task", taskId });
      const next = async () => {
        for (;;) {
          const frame = await window.next();
          if (frame.t === "task.snapshot") return linesOf(frame.messages as Frame[]);
        }
      };
      await next();
      return next;
    };
    /** A new chat with its first message, as its app starts one, and its tools once it runs. */
    const start = async () => {
      const [taskId] = await command(phone, "task.create", { botId: BOT, text: "Plan" });
      const { turns } = e.record.snapshot(taskId!);
      e.commit("turn.begin", { turnId: turns[0]!.id, subscriptionId: "codex", canSteer: true });
      return { taskId: taskId!, turnId: turns[0]!.id, ...(await e.session(taskId!)) };
    };
    /** Another bot, which may read the owner's Calendar too. */
    const secondBot = () => {
      e.db.exec(
        `INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status, subscription)
         VALUES ('bot-2', 'Bo', 'null', 'codex', 'ask', 0, 'ready', 'codex')`,
      );
      const grant = { connectionId: e.desk, botId: "bot-2", capability: "calendar-read" };
      e.commit("grant.set", { ...grant, mode: "allow", reviewed: e.record.shell().sequence });
      return "bot-2";
    };
    /** Something only the owner's app may ask, on its own connection. */
    const ask = async (kind: string, payload: Frame) => {
      const id = randomUUID();
      me.send({ t: "call", id, kind, payload });
      for (;;) if ((await me.next()).id === id) return;
    };
    const unmarkedId = () =>
      String(
        e.db.prepare("SELECT id FROM devices WHERE person_id IS NULL AND name = 'Phone'").get()!.id,
      );
    /** Everything closed, as the engine ends. */
    const stop = async () => {
      await Promise.all([server, e.server].map((each) => each.close()));
      e.record.close();
    };
    const said = { command, words, lines, opened, start, ask };
    return { ...e, me, phone, kit, other, ...said, secondBot, unmarkedId, unmarked, join, stop };
  }

  it.each(["message", "written answer"] as const)(
    "#3617: with no team, a %s from it leaves the owner's accounts to the bot",
    async (how) => {
      const e = await onPhone({ alone: true });
      const mine = await e.mine();
      await e.words[how](mine);
      expect(await mine.calendar()).toMatchObject(OK);
      expect(await e.lines(e.me, mine.taskId)).toEqual([]);
    },
  );

  it.each(["Phone", "iPhone"])(
    "#3617: on an engine that only one person uses, none of this appears and nothing changes, also not for their iPhone (%s)",
    async (name) => {
      const e = await onPhone({ alone: true });
      const deviceId = e.unmarkedId();
      await e.ask("device.rename", { deviceId, name });
      const mine = await e.mine();
      const second = e.secondBot();
      const chats = [mine.taskId];
      const same = async (tools: { calendar: () => Promise<Frame> }) => {
        expect(await tools.calendar()).toMatchObject(OK);
        for (const taskId of chats)
          for (const peer of [e.me, e.phone]) expect(await e.lines(peer, taskId)).toEqual([]);
      };
      await e.words["written answer"](mine);
      await same(mine);
      // One the running turn takes, and two that wait.
      await e.words.message(mine);
      await same(mine);
      const [first] = await e.words.message(mine, true);
      const [waits] = await e.words.message(mine, true);
      await e.command(e.phone, "queued.cancel", { messageId: first });
      await same(mine);
      await e.command(e.phone, "queued.cancel", { messageId: waits });
      const handed = { taskId: mine.taskId, botId: second, text: "Plan Friday" };
      const [kept] = await e.command(e.phone, "task.handTo", handed);
      const { messages } = e.record.snapshot(mine.taskId);
      chats.push(String(messages.find(({ id }) => id === kept)!.handedTo!.taskId));
      await same(mine);
      const started = await e.start();
      chats.push(started.taskId);
      await same(started);
      // Marked, renamed and removed, it changes nothing there either.
      await markOwn(e.me, e.phone, deviceId);
      await markOwn(e.me, e.phone, deviceId, false);
      await e.ask("device.rename", { deviceId, name: "Pocket" });
      await same(started);
      await e.ask("device.revoke", { deviceId });
      expect(await started.calendar()).toMatchObject(OK);
      for (const taskId of chats) expect(await e.lines(e.me, taskId)).toEqual([]);
    },
  );

  it.each(["message", "written answer"] as const)(
    "#3617: with a team, a %s from it ends the use of the owner's accounts, and the chat names the phone to all but the others",
    async (how) => {
      const e = await onPhone({ two: true });
      const mine = await e.mine();
      expect(await mine.calendar()).toMatchObject(OK);
      const live = await e.kit();
      live.send({ t: "follow", stream: "task", taskId: mine.taskId });
      await e.words[how](mine);
      expect(await mine.calendar()).toMatchObject({ refused: true });
      const rest = how === "message" ? {} : { answered: true };
      const line = { kind: "accounts-ended", device: "Phone", mark: "can", ...rest };
      for (const peer of [e.me, e.phone]) expect(await e.lines(peer, mine.taskId)).toEqual([line]);
      for (const peer of [await e.kit(), await e.other()])
        expect(await e.lines(peer, mine.taskId)).toEqual([{ kind: "accounts-ended", ...rest }]);
      // The same as it is told live.
      for (;;) {
        const { events } = (await live.next()) as { events?: { payload: Frame }[] };
        const told = events?.map(({ payload }) => payload.line).find((each) => each != null);
        if (told === undefined) continue;
        expect(told).toEqual({ kind: "accounts-ended", ...rest });
        break;
      }
    },
  );

  it("#3617: marked as the owner's, its chats from before stay without their accounts and say only that, and a new one has them", async () => {
    const e = await onPhone();
    const before = await e.start();
    const line = { kind: "accounts-ended", device: "Phone", mark: "can" };
    expect(await e.lines(e.me, before.taskId)).toEqual([line]);
    expect(await before.calendar()).toMatchObject({ refused: true });

    // A chat that is open says so at once.
    e.phone.send({ t: "follow", stream: "task", taskId: before.taskId });
    await markOwn(e.me, e.phone, e.unmarkedId());
    const marked = { ...line, mark: "done" };
    for (;;) {
      const { t, messages } = (await e.phone.next()) as { t: string; messages?: Frame[] };
      const told = t === "task.snapshot" && messages!.find((each) => each.line !== null)?.line;
      if (told && (told as Frame).mark === "done") {
        expect(told).toEqual(marked);
        break;
      }
    }
    expect(await e.lines(e.me, before.taskId)).toEqual([marked]);
    expect(await e.lines(await e.kit(), before.taskId)).toEqual([{ kind: "accounts-ended" }]);

    // What it says now is the owner's, and what it said before stays nobody's.
    e.end(before.turnId);
    const [next] = await e.command(e.phone, "message.send", {
      taskId: before.taskId,
      text: "Now?",
    });
    e.begin(next!);
    expect(await before.calendar()).toMatchObject({ refused: true });
    expect(await e.lines(e.me, before.taskId)).toEqual([marked]);
    const after = await e.start();
    expect(await after.calendar()).toMatchObject(OK);
    expect(await e.lines(e.me, after.taskId)).toEqual([]);
  });

  it("#3617: a message it hands to another bot ends the accounts in the chat it left and the new one, each naming the phone", async () => {
    const e = await onPhone();
    const { taskId } = await e.mine();
    const payload = { taskId, botId: e.secondBot(), text: "Plan Friday" };
    const [kept] = await e.command(e.phone, "task.handTo", payload);
    const { messages } = e.record.snapshot(taskId);
    const handed = String(messages.find(({ id }) => id === kept)!.handedTo!.taskId);
    const line = { kind: "accounts-ended", device: "Phone", mark: "can" };
    expect(await e.lines(e.me, handed)).toEqual([line]);
    expect(await e.lines(e.me, taskId)).toEqual([line]);
  });

  it("#3617: a routine whose words it changed names no device, though it pressed Run", async () => {
    const e = await onPhone();
    const schedule = { kind: "once", at: 86_400_000 };
    const routine = { botId: BOT, name: "Morning", text: "Plan", target: "one-task", schedule };
    const checkInId = e.commit("checkin.create", routine, OWNERS).receipt.made[0]!;
    const ran = e.commit("checkin.run", { checkInId }, OWNERS);
    const sent = ran.events.find(({ kind }) => kind === "message.sent")!;
    e.end(e.begin(String(sent.payload.messageId)));
    const taskId = String(sent.taskId);
    expect(await e.lines(e.me, taskId)).toEqual([]);
    await e.command(e.phone, "checkin.update", { checkInId, text: "Plan my day" });
    await e.command(e.phone, "checkin.run", { checkInId });
    expect(await e.lines(e.me, taskId)).toEqual([{ kind: "accounts-ended" }]);
  });

  const named = { kind: "accounts-ended", device: "Phone", mark: "can" };

  it.each([
    ["someone else", "kit", { name: "kit" }],
    ["another such device", "other", { device: "Tablet", mark: "can" }],
  ] as const)(
    "#3617: taken back while %s wrote there too, its words leave no line that names it",
    async (_, who, after) => {
      const e = await onPhone({ two: who === "other" });
      const { taskId } = await e.mine();
      const theirs = await e[who]();
      const send = async (peer: Peer) =>
        (await e.command(peer, "message.send", { taskId, text: "Friday" }))[0]!;
      const back = (peer: Peer, messageId: string) =>
        e.command(peer, "queued.cancel", { messageId });
      const phones = await send(e.phone);
      const first = await send(theirs);
      expect(await e.lines(e.me, taskId)).toEqual([named]);
      // Theirs taken back, the phone's words are the only ones left.
      await back(theirs, first);
      expect(await e.lines(e.me, taskId)).toEqual([named]);
      await send(theirs);
      await back(e.phone, phones);
      expect(await e.lines(e.me, taskId)).toEqual([{ kind: "accounts-ended", ...after }]);
    },
  );

  it("#3617: a line that names it goes once a take-back leaves someone else's words beside its own", async () => {
    const e = await onPhone();
    const mine = await e.mine();
    await e.words.message(mine);
    const kits = await e.kit();
    const send = () => e.command(kits, "message.send", { taskId: mine.taskId, text: "Friday" });
    const [[first]] = [await send(), await send()];
    await e.command(kits, "queued.cancel", { messageId: first });
    expect(await e.lines(e.me, mine.taskId)).toEqual([{ kind: "accounts-ended" }]);
  });

  it("#3617: one of its two waiting messages taken back leaves the line as it is, and the last takes it along", async () => {
    const e = await onPhone();
    const mine = await e.mine();
    const [first] = await e.words.message(mine);
    const [second] = await e.words.message(mine);
    await e.command(e.phone, "queued.cancel", { messageId: first });
    expect(await e.lines(e.me, mine.taskId)).toEqual([named]);
    await e.command(e.phone, "queued.cancel", { messageId: second });
    expect(await e.lines(e.me, mine.taskId)).toEqual([]);
  });

  it("#3617: its answer that moves to a turn of its own keeps the line that names it", async () => {
    const e = await onPhone();
    const { taskId, turnId } = await e.mine();
    const requestId = e.question(turnId);
    const answer = { turnId, requestId, answer: { text: "Friday" } };
    await e.command(e.phone, "request.answer", answer);
    e.end(turnId);
    e.commit("request.forward", { turnId, requestId });
    const [waits] = await e.words.message({ taskId });
    await e.command(e.phone, "queued.cancel", { messageId: waits });
    expect(await e.lines(e.me, taskId)).toEqual([{ ...named, answered: true }]);
  });

  it("#3617: its line goes by its name now, and says it can be marked only where it can be", async () => {
    const e = await onPhone();
    const mine = await e.mine();
    await e.words.message(mine);
    const rename = (name: string) => e.ask("device.rename", { deviceId: e.unmarkedId(), name });
    // This iPhone's app hasn't said it can show the code. In an open chat the name changes at once.
    const next = await e.opened(mine.taskId);
    await rename("iPhone 17");
    const line = { kind: "accounts-ended", device: "iPhone 17", works: "here" };
    expect(await next()).toEqual([line]);
    expect(await e.lines(e.me, mine.taskId)).toEqual([line]);
  });

  it("#9081: the accounts line goes by the device that started the chat even on a marked device", async () => {
    const e = await onPhone();
    const { taskId } = await e.mine();
    await e.words.message({ taskId });
    const marked = addDevice(e.record, e.db, null, ["read", "operate"], true);
    const { port, close } = await serve(e.record, { platform: "linux" });
    const line = { kind: "accounts-ended", device: "Phone" };
    expect(await e.lines(await e.join(e.unmarked!, port), taskId)).toEqual([
      { ...line, works: "marked" },
    ]);
    expect(await e.lines(await e.join(marked, port), taskId)).toEqual([{ ...line, works: "here" }]);
    await close();
  });

  it("#3617: while it can't be marked, each app is told whether a new chat there has the owner's accounts, and else whether one on a marked device does", async () => {
    const e = await onPhone();
    const { taskId } = await e.mine();
    await e.words.message({ taskId });
    await e.ask("device.rename", { deviceId: e.unmarkedId(), name: "iPhone" });
    const line = { kind: "accounts-ended", device: "iPhone" };
    expect(await e.lines(e.me, taskId)).toEqual([{ ...line, works: "here" }]);
    // Nothing is marked yet.
    expect(await e.lines(e.phone, taskId)).toEqual([line]);
    const macbook = addDevice(e.record, e.db, null, ["read", "operate"], true);
    // An engine reads its devices as it starts.
    const { port, close } = await serve(e.record);
    const phone = await e.join(e.unmarked!, port);
    expect(await e.lines(phone, taskId)).toEqual([{ ...line, works: "marked" }]);
    expect(await e.lines(await e.join(macbook, port), taskId)).toEqual([
      { ...line, works: "here" },
    ]);
    await close();
  });

  it("#4146: an iPhone whose app can show the code is said to be one the owner can mark, in an open chat at once", async () => {
    const e = await onPhone();
    const { taskId } = await e.mine();
    await e.words.message({ taskId });
    await e.ask("device.rename", { deviceId: e.unmarkedId(), name: "iPhone" });
    const line = { kind: "accounts-ended", device: "iPhone" };
    const says = async (markCode: boolean) => {
      const id = randomUUID();
      e.phone.send({ t: "call", id, kind: "connection.understands", payload: { markCode } });
      let frame = await e.phone.next();
      while (frame.id !== id) frame = await e.phone.next();
      expect(frame).toMatchObject({ ok: true });
    };
    const next = await e.opened(taskId);
    await says(true);
    const can = [{ ...line, mark: "can" }];
    expect(await next()).toEqual(can);
    expect(await e.lines(e.phone, taskId)).toEqual(can);
    // An older app on it can't show one: there is no way again.
    await says(false);
    expect(await next()).toEqual([{ ...line, works: "here" }]);
    expect(await e.lines(e.phone, taskId)).toEqual([line]);
  });

  it("#5913: a refresh cannot keep an old device name above a short opening page", async () => {
    const e = await onPhone();
    const mine = await e.mine();
    const { taskId } = mine;
    await e.words.message(mine);
    e.commit("turn.end", { turnId: mine.turnId, status: "finished" });
    await e.command(e.phone, "message.send", { taskId, text: "Next" });
    const turnId = e.record.snapshot(taskId).turns.at(-1)!.id;
    e.commit("turn.begin", { turnId, subscriptionId: "codex" });
    e.commit("turn.item", {
      turnId,
      itemId: "check",
      kind: "command",
      title: "check",
      status: "completed",
      detail: "x".repeat(512 * 1024),
    });
    e.phone.send({ t: "follow", stream: "task", taskId });
    const next = async () => {
      for (;;) {
        const frame = await e.phone.next();
        if (frame.t === "task.snapshot") return frame;
      }
    };
    expect(await next()).toMatchObject({ earlier: true, messages: [{ text: "Next" }] });
    await e.ask("device.rename", { deviceId: e.unmarkedId(), name: "Pocket" });
    expect(await next()).not.toHaveProperty("upToDate");
  });

  it("#3617: once it is removed, its line says someone else wrote there, as it can't be marked", async () => {
    const e = await onPhone();
    const mine = await e.mine();
    await e.words.message(mine);
    expect(await e.lines(e.me, mine.taskId)).toEqual([named]);
    // In a chat that is open too, at once.
    const next = await e.opened(mine.taskId);
    await e.ask("device.revoke", { deviceId: e.unmarkedId() });
    const gone = { kind: "accounts-ended" };
    expect(await next()).toEqual([gone]);
    expect(await e.lines(e.me, mine.taskId)).toEqual([gone]);
  });

  it("#3617: its line is the same after a restart, and goes as its words are taken back then", async () => {
    const e = await onPhone();
    const { taskId } = await e.mine();
    const [phones] = await e.words.message({ taskId });
    e.commit("message.send", { taskId, text: "Friday" }, KITS);
    const path = e.db.location()!;
    await e.stop();
    const record = testRecord(path, { newId: randomUUID });
    const me = await owner((await serve(record)).port);
    expect(await e.lines(me, taskId)).toEqual([named]);
    const command = { id: randomUUID(), kind: "queued.cancel", payload: { messageId: phones } };
    expect(record.commit({ ...command, at: 9000 }).receipt.status).toBe("accepted");
    expect(await e.lines(me, taskId)).toEqual([{ kind: "accounts-ended", name: "kit" }]);
  });
});
