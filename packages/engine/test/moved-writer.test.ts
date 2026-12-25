// Who wrote each message of a chat moved here from another computer (#2531): what every reader and
// the bot are told, on a home of one person and on one several share.
import { DatabaseSync } from "node:sqlite";
import { expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { movedFor } from "../src/devices/whose.ts";
import { readTask } from "../src/tools/read-task.ts";
import type { ToolContext } from "../src/tools/tool.ts";
import { taskHandoff } from "../src/turns/handoff.ts";
import { memberIn } from "../src/turns/speaker.ts";
import type { Payload } from "../src/types.ts";
import type { Message, Scope } from "../src/wire/frames.ts";
import { addDevice, addPerson, recordPath, testRecord } from "./helpers.ts";
import { moveTo, otherComputer } from "./moved.ts";
import { connect, owner, serve, type Frame, type Peer } from "./socket.ts";
import { ENGINE_PROTOCOL } from "../src/index.ts";

function home() {
  const path = recordPath();
  const record = testRecord(path);
  const db = new DatabaseSync(path);
  onTestFinished(() => db.close());
  return { record, db, botsRoot: tempDir("moved-here-") };
}

/** Another computer's chat "All", with a message of each kind of writer, by its text. */
async function all() {
  const there = await otherComputer();
  addPerson(there.db, "Ana");
  const taskId = there.chat("All");
  const schedule = { kind: "every", ms: 3_600_000, anchor: 1000 };
  const news = { botId: there.botId, name: "Morning news", text: "News.", schedule };
  const checkInId = String(there.commit("checkin.create", news).receipt.made[0]);
  const sent = {
    mine: undefined,
    slack: "via = 'slack'",
    "ana-slack": "via = 'slack', person_id = 'Ana'",
    discord: "via = 'discord', person_id = 'gone'",
    ana: "person_id = 'Ana'",
    nobody: "person_id = NULL",
    routine: `check_in_id = '${checkInId}', from_bot = '${there.botId}', by_client = 0`,
    "old-routine": "check_in_id = 'gone', by_client = 0",
    fern: `from_bot = '${there.botId}', by_client = 0`,
    "old-bot": "from_bot = 'gone', by_client = 0",
    t3: `from_bot = 'gone', by_client = 0, line_json = '{"kind":"t3-thread"}'`,
  };
  for (const [text, set] of Object.entries(sent)) there.say(taskId, text, set);
  return there;
}

const snapshot = async (peer: Peer, taskId: string) => {
  peer.send({ t: "follow", stream: "task", taskId });
  for (;;) {
    const frame = await peer.next();
    if (frame.t === "task.snapshot" && frame.taskId === taskId) {
      peer.send({ t: "unfollow", stream: "task", taskId });
      return frame.messages as Message[];
    }
  }
};
const read = async (peer: Peer, kind: string, payload: Frame) => {
  peer.send({ t: "read", id: "read", kind, payload });
  for (;;) {
    const frame = await peer.next();
    if (frame.t === "answer" && frame.id === "read") return frame.value as Frame;
  }
};
/** Who each message is said to be from, by its text. */
const from = (messages: readonly Message[]) =>
  Object.fromEntries(messages.map((message) => [message.text, message.from]));
const named = (labels: Record<string, string>) =>
  Object.fromEntries(Object.entries(labels).map(([text, name]) => [text, { name }]));

const OTHERS = {
  "ana-slack": "Ana's Slack account, on MacBook",
  discord: "A Discord account, on MacBook",
  ana: "Ana, on MacBook",
  nobody: "Someone else, on MacBook",
  routine: "Routine Morning news, on MacBook",
  "old-routine": "A routine, on MacBook",
  fern: "Fern, on MacBook",
  "old-bot": "A bot, on MacBook",
  t3: "T3 Code, on MacBook",
};
/** The same to whoever isn't told the computer's name: a bot, and an app that may not see computers. */
const UNNAMED = Object.fromEntries(
  Object.entries(OTHERS).map(([text, label]) => [
    text,
    label.replace("MacBook", "another computer"),
  ]),
);

it("#2531: a moved chat says who wrote each message, and the owner's own have no label", async () => {
  const here = home();
  const { chatOf } = await moveTo(here, await all());
  const me = await owner((await serve(here.record)).port);
  const messages = await snapshot(me, chatOf("All"));
  const labels = named({ ...OTHERS, slack: "Your Slack account, on MacBook" });
  expect(from(messages)).toEqual({ ...labels, mine: undefined });
  expect(messages.every(({ line }) => line === null)).toBe(true);

  const { hits } = (await read(me, "messages.search", { text: "a", limit: 50 })) as {
    hits: { excerpt: string; from?: unknown }[];
  };
  expect(hits.find(({ excerpt }) => excerpt === "ana")?.from).toEqual({ name: OTHERS.ana });
  expect(
    ((await read(me, "messages.search", { text: "mine", limit: 50 })).hits as Frame[])[0],
  ).not.toHaveProperty("from");
});

it("#2531: people invited after a chat moved here see its owner's messages as the owner's", async () => {
  const here = home();
  const { chatOf } = await moveTo(here, await all());
  addPerson(here.db, "Sam", "manager", Date.now());
  const token = addDevice(here.record, here.db, "Sam", ["read", "operate", "manage"]);
  const { port } = await serve(here.record);
  const sam = await connect(port);
  sam.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: token });
  const theirs = from(await snapshot(sam, chatOf("All")));
  expect(theirs).toEqual({
    ...named({ ...OTHERS, slack: "The owner's Slack account, on MacBook" }),
    mine: { owner: true },
  });
  const mine = from(await snapshot(await owner(port), chatOf("All")));
  expect(mine).toEqual({
    ...named({ ...OTHERS, slack: "Your Slack account, on MacBook" }),
    mine: { owner: true, you: true },
  });
});

it.each([
  { who: "a Member", person: "Sam", scopes: ["read", "operate", "manage"] },
  { who: "a device that may only write, with no team", person: null, scopes: ["read", "operate"] },
] as { who: string; person: string | null; scopes: Scope[] }[])(
  "#2531: $who reads who wrote each message of a moved chat, and no computer's name",
  async ({ person, scopes }) => {
    const here = home();
    const { chatOf } = await moveTo(here, await all());
    if (person !== null) addPerson(here.db, person, "member", Date.now());
    const token = addDevice(here.record, here.db, person, scopes);
    const { port } = await serve(here.record);
    const peer = await connect(port);
    peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: token });
    const messages = await snapshot(peer, chatOf("All"));
    expect(from(messages)).toMatchObject(named(UNNAMED));
    const found = await read(peer, "messages.search", { text: "routine", limit: 50 });
    expect((found.hits as Message[]).map((hit) => hit.from)).toContainEqual({
      name: UNNAMED.routine,
    });
    expect(JSON.stringify([messages, found])).not.toContain("MacBook");
  },
);

it("#2531: on an engine several people share, the owner's messages of a moved chat name the computer they are from", async () => {
  const here = home();
  addPerson(here.db, "Sam", "manager");
  const { chatOf } = await moveTo(here, await all());
  const { port } = await serve(here.record);
  const labels = { ...OTHERS, mine: "From MacBook", slack: "A Slack account, on MacBook" };
  expect(from(await snapshot(await owner(port), chatOf("All")))).toEqual(named(labels));
});

it.each([false, true])(
  "#2531: a Member's message is still a Member's once its chat moved here, as is any but the owner's; several people here: %s",
  async (several) => {
    const there = await otherComputer();
    addPerson(there.db, "Ana", "member");
    const chats = { ana: "person_id = 'Ana', allowed = 'operate'", slack: "via = 'slack'" };
    for (const [title, set] of Object.entries(chats)) there.say(there.chat(title), "Hello", set);
    there.say(there.chat("mine"));
    const here = home();
    if (several) addPerson(here.db, "Sam", "manager");
    const { chatOf } = await moveTo(here, there);
    const member = (title: string) =>
      here.record.view((state) => memberIn(state, [chatOf(title)])) !== undefined;
    expect([member("ana"), member("slack"), member("mine")]).toEqual([true, true, several]);
  },
);

it("#2531: a message of a moved chat that doesn't say who wrote it, or says what isn't known here, says so", async () => {
  const here = home();
  const there = await otherComputer();
  const taskId = there.chat("Odd");
  const said: Record<string, unknown> = {
    none: undefined,
    text: "owner",
    kind: { who: "robot", name: "Ana", owners: true },
    service: { who: "owner", via: "fax", owners: true },
    inherited: { who: "owner", via: "toString", owners: true },
    unproven: { who: "owner" },
    long: { who: "person", name: `Ana\n\u202e${"a".repeat(500)}`, owners: true },
    blank: { who: "bot", name: " \n " },
  };
  for (const text of Object.keys(said)) there.say(taskId, text);
  const { chatOf } = await moveTo(here, there, "Mac\nBook", (body) => {
    for (const entry of (body.entries as Frame[] | undefined) ?? [])
      if (String(entry.text) in said) entry.by = said[String(entry.text)];
  });
  const me = await owner((await serve(here.record)).port);
  const messages = await snapshot(me, chatOf("Odd"));
  const { long, ...labels } = from(messages);
  const unknown = "Mac Book didn't keep the name";
  expect(labels).toEqual(
    named({
      ...{ none: unknown, text: unknown, kind: unknown, service: unknown, inherited: unknown },
      ...{ unproven: "From Mac Book", blank: "A bot, on Mac Book" },
    }),
  );
  expect(long!.name).toMatch(/^Ana a{76}, on Mac Book$/);
  const nameless = messages.filter((each) => each.writerUnknown).map(({ text }) => text);
  expect(nameless).toEqual(["none", "text", "kind", "service", "inherited"]);
  expect(messages.some((each) => each.broughtOver)).toBe(false);
  const kept = here.db.prepare("SELECT DISTINCT person_id FROM messages WHERE role = 'person'");
  expect(kept.all()).toEqual([{ person_id: "several" }]);
});

it("a message's label names the computer that didn't keep its writer's name, or says the other computer didn't", async () => {
  for (const [computer, label] of [
    ["MacBook", "MacBook didn't keep the name"],
    ["", "The other computer didn't keep the name"],
  ] as const) {
    const here = home();
    const there = await otherComputer();
    there.say(there.chat("Odd"), "Hello");
    const { chatOf } = await moveTo(here, there, computer, (body) => {
      for (const entry of (body.entries as Frame[] | undefined) ?? []) delete entry.by;
    });
    const taskId = chatOf("Odd");
    expect(here.record.snapshot(taskId).messages).toMatchObject([
      { from: { name: label }, writerUnknown: true },
    ]);
    const given = { taskId, before: "none", timeZone: "UTC", readTask: true };
    // The bot is told no computer's name.
    expect(taskHandoff(here.record, given)).toContain(
      "[Someone (The other computer didn't keep the name), ",
    );
  }
});

it("#2531: a bot of a moved chat is told who wrote each message, in its history and when it reads the chat", async () => {
  const here = home();
  const { botId, chatOf } = await moveTo(here, await all());
  const taskId = chatOf("All");
  const history = taskHandoff(here.record, {
    ...{ taskId, before: "none", timeZone: "UTC", readTask: true },
  })!;
  for (const label of Object.values(UNNAMED)) expect(history).toContain(label);
  expect(history).toContain("The person's Slack account, on another computer");
  expect(history).not.toContain("Your Slack account");
  const context = { botId, taskId, record: here.record } as ToolContext;
  const { text } = (await readTask.run({ task_id: taskId }, context)) as { text: string };
  const told = (JSON.parse(text).messages as { text: string; from?: string }[]).map((each) => [
    each.text,
    each.from,
  ]);
  const slack = "The person's Slack account, on another computer";
  expect(Object.fromEntries(told)).toEqual({ ...UNNAMED, slack, mine: undefined });
});

it("#2531: a moved chat still says who wrote each message once it moves on to another engine", async () => {
  const middle = await otherComputer();
  const first = await moveTo({ ...middle, working: true }, await all());
  middle.db.prepare("UPDATE bots SET works_on = NULL, subscription_chosen = 1").run();
  const here = home();
  const { chatOf } = await moveTo(here, { ...middle, botId: first.botId }, "Studio");
  const me = await owner((await serve(here.record)).port);
  const labels = { ...OTHERS, slack: "Your Slack account, on MacBook" };
  const onStudio = Object.entries(labels).map(([text, label]) => [
    text,
    label.replace("MacBook", "Studio"),
  ]);
  const messages = await snapshot(me, chatOf("All"));
  expect(from(messages)).toEqual({ ...named(Object.fromEntries(onStudio)), mine: undefined });
});

it.each([["the owner first"], ["the Member first"]])(
  "#2531: with a moved chat open on several devices as its messages land, each is told what they may change and see, %s",
  async (order) => {
    const here = home();
    addPerson(here.db, "Sam", "member", Date.now());
    const token = addDevice(here.record, here.db, "Sam", ["read", "operate", "manage"]);
    const { port } = await serve(here.record);
    let peers: { member: boolean; peer: Peer }[] | undefined;
    await moveTo(here, await all(), undefined, async (body) => {
      if (body.entries === undefined || peers !== undefined) return;
      // The chat is there, and none of its messages is.
      const taskId = here.record.shell().tasks.find(({ title }) => title === "All")!.id;
      peers = [];
      // One by one: the engine sends in the order they connected.
      for (const member of order === "the owner first" ? [false, true] : [true, false]) {
        const peer = member ? await connect(port) : await owner(port);
        if (member) peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: token });
        peer.send({ t: "follow", stream: "task", taskId });
        while ((await peer.next()).t !== "task.snapshot");
        peers.push({ member, peer });
      }
    });
    for (const { member, peer } of peers!) {
      let page: Frame | undefined;
      while (page === undefined) {
        const events = ((await peer.next()).events ?? []) as Frame[];
        page = events.find(({ kind }) => kind === "import.messages");
      }
      const said = (page.payload as Frame).messages as Message[];
      expect(said.length).toBeGreaterThan(5);
      for (const { cantChange = false } of said) expect(cantChange).toBe(member);
      expect(from(said).ana).toEqual({
        name: `Ana, on ${member ? "another computer" : "MacBook"}`,
      });
    }
  },
);

it("#2531: a page of a moved chat as it lands says who wrote each message, as the chat does once it is opened", async () => {
  const here = home();
  const pages: Payload[] = [];
  here.record.subscribe((event) => {
    if (event.kind === "import.messages") pages.push(event.payload);
  });
  await moveTo(here, await all());
  const viewer = { owner: true, person: null, standing: "owner", scopes: ["manage"] } as never;
  const page = here.record.view((state) => movedFor(state, pages[0]!, viewer));
  expect(from(page.messages as Message[])).toMatchObject(named(OTHERS));
  expect(JSON.stringify(page)).not.toMatch(/"writer"|"others"/);
});
