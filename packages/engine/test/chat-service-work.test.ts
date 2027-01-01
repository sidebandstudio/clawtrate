// Real work from a person's own private chat, through the channel service (#4187): the switch as
// the app sets it, and the offer of a new chat once one is closed to the person's accounts. A whole
// engine before stand-ins of the service and of Google. No account, agent program or model.
import type { ChatServiceFile } from "@clawtrate/core/chat-service";
import type { AgentCapabilities, ScriptStep } from "@clawtrate/agents";
import { cpSync } from "node:fs";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { signInGoogle } from "../../../apps/desktop/src/host/google.ts";
import { tempDir } from "../../../test/temp-dir.ts";
import { CLOSED } from "../src/chat/work.ts";
import type { ServiceWaiting } from "../src/wire/frames.ts";
import { CALL_SCOPES, commandScope } from "../src/wire/scopes.ts";
import {
  CHANNEL,
  chatEngine,
  chatService,
  discord,
  DISCORD_DIRECT,
  soon,
} from "./chat-service-stand-in.ts";
import { googleServer } from "./google-server.ts";
import type { Frame } from "./socket.ts";

const DESK = "desk@example.com";
const calendar: ScriptStep = {
  type: "tool",
  id: "calendar",
  tool: "read_calendar",
  input: { account: DESK },
};
const page: ScriptStep[] = [
  { type: "work", id: "page", kind: "tool_call", title: "WebFetch" },
  {
    type: "ask",
    id: "card-page",
    kind: "approval",
    prompt: "https://example.com",
    options: [
      { id: "allow_once", label: "Allow" },
      { id: "decline", label: "Decline" },
    ],
    action: { kind: "tool", tool: "WebFetch" },
    itemId: "page",
  },
  { type: "work", id: "page", kind: "tool_call", title: "WebFetch", status: "completed" },
];
const say = (text: string): ScriptStep => ({ type: "say", pieces: [text] });

/** The person's private Slack conversation at work, with a bot that may read their Calendar. */
async function atWork() {
  const remote = await googleServer();
  onTestFinished(remote.close);
  Object.assign(remote.fake, { address: DESK, events: [{ id: "ev1", summary: "Harbour lunch" }] });
  const service = await chatService();
  /** What each turn does, in the order they start, and what each was given. */
  const turns: ScriptStep[][] = [];
  const seen: string[] = [];
  const engine = await chatEngine(service, {
    google: remote.google,
    answer: (given) => (seen.push(given), turns.shift() ?? [say(`Answer ${seen.length}.`)]),
  });
  const { ask, shell, snapshot, tasks } = engine;
  const call = async (kind: string, payload: Frame): Promise<unknown> => {
    const answered = await ask("call", kind, payload);
    if (answered.ok !== true) throw new Error(String(answered.reason));
    return answered.value;
  };
  await signInGoogle(
    { call },
    { kind: "connection.connect", groups: ["mail", "calendar"] },
    { remote: false },
    new AbortController().signal,
    remote.browser,
  );
  const desk = await soon(() => {
    const { connections } = shell() as { connections?: { id: string }[] };
    expect(connections).toHaveLength(1);
    return connections![0]!.id;
  });
  const granted = await ask("command", "grant.set", {
    connectionId: desk,
    botId: "maple",
    capability: "calendar-read",
    mode: "allow",
    reviewed: shell().sequence,
  });
  expect(granted.ok).toBe(true);
  const linkId = await engine.link();
  await engine.call("use", { linkId, on: true });
  await soon(() => expect(engine.links()?.links[0]?.use).toBe("on"));

  /** A message in a thread there, whose turn does `steps`. */
  const write = (
    threadId: string,
    text: string,
    steps: ScriptStep[],
    files: ChatServiceFile[] = [],
  ) => {
    turns.push(steps);
    return service.deliver(linkId, { threadId, text, files } as never);
  };
  /** The one open card of any task, once it is up. */
  const card = () =>
    soon(async () => {
      const open: { turnId: string; id: string }[] = [];
      for (const { id } of tasks()) {
        const { requests } = (await snapshot(id)) as unknown as {
          requests: { turnId: string; id: string; status: string }[];
        };
        open.push(...requests.filter((each) => each.status === "open"));
      }
      expect(open).toHaveLength(1);
      return open[0]!;
    });
  const answer = async (optionId: string) => {
    const { turnId, id: requestId } = await card();
    const payload = { turnId, requestId, answer: { optionId } };
    expect(await ask("command", "request.answer", payload)).toMatchObject({ ok: true });
  };
  const offers = () => service.posted.filter(({ what }) => what.as === "offer");
  /** A thread that read a web page and then wanted the calendar, and the button it was given. */
  const closed = async (threadId: string, text: string) => {
    const had = offers().length;
    write(threadId, text, [...page, calendar, say("I can't look.")]);
    await answer("allow_once");
    await soon(() => expect(offers()).toHaveLength(had + 1));
    await soon(() => expect(service.texts()).toContain("I can't look."));
    const { threadId: where, what } = offers().at(-1)!;
    return { card: (what as { card: string }).card, where, what };
  };
  const press = (threadId: string, button: string, over: object = {}) =>
    service.deliver(linkId, {
      kind: "press",
      press: "new-chat",
      card: button,
      threadId,
      ...over,
    } as never);
  const reads = () => remote.fake.api.length;
  return {
    ...{ answer, card, closed, engine, linkId, offers, press, reads, seen, service },
    ...{ turns, write },
  };
}

it("#4187: the app turns real work on and off, for a private conversation of the person's own", async () => {
  const service = await chatService();
  const engine = await chatEngine(service);
  const linkId = await engine.link();
  const shared = await engine.link(CHANNEL.placeId);
  const uses = () =>
    Object.fromEntries((engine.links()?.links ?? []).map(({ id, use }) => [id, use]));
  await soon(() => expect(uses()).toEqual({ [linkId]: "off", [shared]: null }));
  await engine.call("use", { linkId, on: true });
  await soon(() => expect(uses()[linkId]).toBe("on"));
  service.deliver(linkId, { threadId: "100.1", text: "What is on today?" });
  await soon(() => expect(service.texts()).toEqual(["The light is on."]));
  expect(engine.opened.at(-1)).toMatchObject({ asksEveryTime: true, ownFolderOnly: true });

  await expect(engine.call("use", { linkId: shared, on: true })).rejects.toThrow(
    "This is only possible in your own private conversation.",
  );
  await expect(engine.call("use", { linkId, on: "yes" })).rejects.toThrow("has changed");
  // A phone nobody said is theirs can't.
  const phone = await engine.device();
  const tried = await phone.ask("call", "serviceLinks.use", { linkId, on: false });
  expect(tried.ok).not.toBe(true);
  expect(uses()[linkId]).toBe("on");

  await engine.call("use", { linkId, on: false });
  await soon(() => expect(uses()[linkId]).toBe("off"));
  service.deliver(linkId, { threadId: "100.1", text: "And tomorrow?" });
  await soon(() => expect(service.texts()).toHaveLength(2));
  expect(engine.opened.at(-1)).toMatchObject({ answersOnly: true });
});

it("#5338: runs that the service told won't run are stopped before their places hear another word", async () => {
  const f = await atWork();
  const says = () =>
    f.service.sends.flatMap(({ what }) => (what.as === "status" ? what.status : []));
  const goesOn = f.write("100.2", "And that", [...page, { type: "pause", ms: 60_000 }]);
  const { turnId, id: requestId } = await f.card();
  const waits = f.write("100.1", "Read it", [...page, say("Done.")]);
  await soon(() => expect(says()).toEqual(["waiting", "waiting"]));
  f.service.away = true;
  f.service.cut();
  await soon(() => expect(f.engine.links()?.reachable).toBe(false));
  const yes = { turnId, requestId, answer: { optionId: "allow_once" } };
  expect(await f.engine.ask("command", "request.answer", yes)).toMatchObject({ ok: true });
  // As the first of them ends, the second one has something new to say.
  f.service.ready = { late: [waits, goesOn].map((eventId) => ({ linkId: f.linkId, eventId })) };
  f.service.away = false;
  await f.engine.call("retry");
  await soon(() => expect(says()).toEqual(["waiting", "waiting", "done", "done"]));
  const chats = await Promise.all(f.engine.tasks().map(({ id }) => f.engine.snapshot(id)));
  expect(chats.map(({ turns }) => turns[0]!.status)).toEqual(["stopped", "stopped"]);
  expect(f.service.texts()).toEqual([]);
});

it("#5338: a late message its person started goes on though it was told won't run, and its place hears no more of it than its end", async () => {
  const f = await atWork();
  f.service.ahead += 20 * 60_000;
  f.engine.clock.advance(20 * 60_000);
  await soon(() => expect(f.service.signedIn).toHaveLength(2));
  await soon(() => expect(f.engine.links()?.reachable).toBe(true));
  const sentAt = f.engine.clock.now() - 15 * 60_000;
  const [started, left] = ["Read it", "And that"].map((text) =>
    f.service.deliver(f.linkId, { sentAt, text, threadId: "100.1" }),
  ) as [string, string];
  const waits = () => f.engine.shell().serviceLinks as { waiting?: { seq: number }[] };
  await soon(() => expect(waits().waiting).toHaveLength(2));
  const again = page.map((step) => ({ ...step, id: "again" }) as ScriptStep);
  f.turns.push([...page, ...again, calendar, say("Done.")]);
  await f.engine.call("run", { seq: waits().waiting![0]!.seq });
  await f.card();
  await soon(() => expect(f.service.sends.at(-1)?.what).toMatchObject({ status: "waiting" }));
  for (const eventId of [started, left]) f.service.frame({ t: "late", linkId: f.linkId, eventId });
  await soon(() => expect(waits().waiting).toEqual([]));
  const before = f.service.sends.length;
  await f.answer("allow_once");
  await soon(async () => expect((await f.card()).id).toBe("again"));
  await f.answer("allow_once");
  await soon(async () => {
    const { messages } = await f.engine.snapshot(f.engine.tasks()[0]!.id);
    expect(JSON.stringify(messages)).toContain("Done.");
    expect(JSON.stringify(messages)).not.toContain("And that");
  });
  await soon(() => expect(f.service.texts()).toEqual(["Done."]));
  await soon(() => expect(f.service.sends.at(-1)?.what).toMatchObject({ status: "done" }));
  // Each names the question, so that the service refuses it.
  for (const { eventId } of f.service.sends.slice(before))
    expect([started, left]).toContain(eventId);
  expect(f.service.sends.filter(({ what }) => what.as === "offer")).toHaveLength(1);
});

it("#4187: no bot, no device of someone else's and none that may only use the bots turns real work on", async () => {
  const service = await chatService();
  let input: Frame = {};
  const engine = await chatEngine(service, {
    answer: () => [{ type: "tool", id: "use", tool: "serviceLinks.use", input }, say("Done.")],
  });
  const linkId = await engine.link();
  input = { linkId, on: true };
  const use = () => engine.links()?.links[0]?.use;
  await soon(() => expect(use()).toBe("off"));

  // Only a device that may change settings gets as far as being asked whose it is.
  expect(CALL_SCOPES["serviceLinks.use"]).toBe("manage");
  expect(commandScope("serviceLinks.use")).toBeUndefined();
  const phone = await engine.device();
  for (const as of ["call", "command"] as const) {
    const tried = await phone.ask(as, "serviceLinks.use", input);
    expect(tried.ok, as).not.toBe(true);
  }
  // The bot, in a chat of Clawtrate's own.
  const chats = engine.shell().tasks as { id: string; botId: string }[];
  const { id: taskId } = chats.find(({ botId }) => botId === "maple")!;
  await engine.ask("command", "message.send", { taskId, text: "Turn it on" });
  await soon(() => expect(engine.opened).toHaveLength(1));
  await soon(async () => expect(JSON.stringify(await engine.snapshot(taskId))).toContain("Done."));
  expect(use()).toBe("off");
  await engine.call("use", { linkId, on: true });
  await soon(() => expect(use()).toBe("on"));
});

it("#4187: after a restart the first message there does real work, before anything looked at the agent's program", async () => {
  const service = await chatService();
  let asksEveryTime: NonNullable<AgentCapabilities["asksEveryTime"]> = true;
  const can = () => ({ asksEveryTime });
  const engine = await chatEngine(service, { can });
  const linkId = await engine.link();
  await engine.call("use", { linkId, on: true });
  await soon(() => expect(engine.links()?.links[0]?.use).toBe("on"));
  await engine.close();

  asksEveryTime = "unknown";
  const again = await chatEngine(service, { home: engine.home, clock: engine.clock, can });
  await soon(() => expect(again.links()?.reachable).toBe(true));
  expect(again.links()?.links[0]).toMatchObject({ use: "on" });
  expect(again.links()?.links[0]).not.toHaveProperty("needsUpdate");
  service.deliver(linkId, { threadId: "100.1", text: "What is on today?" });
  await soon(() => expect(service.texts()).toEqual(["The light is on."]));
  expect(again.opened).toMatchObject([{ asksEveryTime: true, ownFolderOnly: true }]);
});

it("#5882: the service's address alone offers no work from direct messages, and nothing turns it on", async () => {
  const service = await chatService();
  const engine = await chatEngine(service, { config: { origin: service.origin } });
  const linkId = await engine.link();
  await soon(() => expect(engine.links()?.links).toMatchObject([{ direct: true }]));
  expect(engine.links()?.links).toMatchObject([{ offers: [], use: null }]);
  await expect(engine.call("use", { linkId, on: true })).rejects.toThrow("isn't yours to change");
  service.deliver(linkId, { threadId: "100.1", text: "What is on today?" });
  await soon(() => expect(service.texts()).toEqual(["The light is on."]));
  expect(engine.opened).toMatchObject([{ answersOnly: true }]);
});

it("#5882: work allowed before is off in a build that offers none, and stays off in one that does", async () => {
  const service = await chatService();
  const first = await chatEngine(service);
  const linkId = await first.link();
  await first.call("use", { linkId, on: true });
  await soon(() => expect(first.links()?.links[0]?.use).toBe("on"));
  service.deliver(linkId, { threadId: "100.1", text: "What is on today?" });
  await soon(() => expect(service.texts()).toHaveLength(1));
  expect(first.opened).toMatchObject([{ asksEveryTime: true }]);
  await first.close();

  const { clock, home } = first;
  const without = await chatEngine(service, { home, clock, config: { origin: service.origin } });
  await soon(() => expect(without.links()?.reachable).toBe(true));
  expect(without.links()?.links).toMatchObject([{ id: linkId, offers: [], use: null }]);
  service.deliver(linkId, { threadId: "100.1", text: "And tomorrow?" });
  await soon(() => expect(service.texts()).toHaveLength(2));
  expect(without.opened).toMatchObject([{ answersOnly: true }]);
  // Not in the chat that had the bot's tools.
  expect(without.tasks()).toHaveLength(2);
  await without.close();

  const again = await chatEngine(service, { home, clock });
  await soon(() => expect(again.links()?.reachable).toBe(true));
  expect(again.links()?.links).toMatchObject([{ offers: ["use"], use: "off" }]);
});

it.each([
  // The service takes back the message that waited behind the run. Without one its own run fails.
  ["with the service", (origin: string) => ({ origin }), ["stopped"]],
  ["with no service", () => null, ["failed", "stopped"]],
])(
  "#5882: work that ran, waited or was to start doesn't go on in a build that offers none, %s, nor after it",
  async (_name, config, ended) => {
    const service = await chatService();
    const first = await chatEngine(service, {
      answer: () => [say("Looking."), { type: "pause", ms: 60_000 }],
    });
    const linkId = await first.link();
    await first.call("use", { linkId, on: true });
    service.ahead += 20 * 60_000;
    first.clock.advance(20 * 60_000);
    await soon(() => expect(service.signedIn).toHaveLength(2));
    await soon(() => expect(first.links()?.reachable).toBe(true));

    // Two came late, each with a file. The person starts one, and its file is on its way.
    let release = (): void => {};
    const held = new Promise<undefined>((resolve) => (release = () => resolve(undefined)));
    const asked: string[] = [];
    service.filing = (method) => (asked.push(method), held);
    const sentAt = first.clock.now() - 15 * 60_000;
    for (const id of ["F1", "F2"]) {
      service.files.set(id, "Nine boats.");
      const files = [{ id, name: "plan.txt", type: "text/plain", size: 11 }];
      const late = { files, sentAt, threadId: `200.${id.slice(1)}` };
      await service.got(service.deliver(linkId, late));
    }
    await soon(() => expect(first.links()?.waiting).toHaveLength(2));
    const late = first.links()!.waiting!;
    expect(late).toMatchObject([{ stands: "start" }, { stands: "start" }]);
    await first.call("run", { seq: late[0]!.seq });
    await soon(() => expect(asked).toEqual(["GET"]));
    // One runs, and one waits behind it.
    service.deliver(linkId, { threadId: "100.1", sentAt: first.clock.now() });
    await soon(() => expect(first.opened).toMatchObject([{ asksEveryTime: true }]));
    service.deliver(linkId, { threadId: "100.1", sentAt: first.clock.now() });
    const chats = (engine: typeof first) =>
      Promise.all(engine.tasks().map(({ id }) => engine.snapshot(id)));
    const turns = async (engine: typeof first) =>
      (await chats(engine)).flatMap((chat) => chat.turns.map(({ status }) => status)).toSorted();
    await soon(async () => expect(await turns(first)).toEqual(["queued", "running"]));
    await soon(async () => {
      const said = (await chats(first)).flatMap(({ messages }) => messages.map(({ text }) => text));
      expect(said).toContain("Looking.");
    });

    // The engine ends with no warning, and the next one is a build that offers no work.
    const home = join(tempDir("chat-work-"), "home");
    cpSync(first.home, home, { recursive: true });
    await first.close();
    release();
    asked.length = 0;
    const { clock } = first;
    const without = await chatEngine(service, { home, clock, config: config(service.origin) });
    await soon(async () => expect(await turns(without)).toEqual(ended));
    for (const { seq } of late) await expect(without.call("run", { seq })).rejects.toThrow();
    expect(without.opened).toEqual([]);
    await without.close();

    const again = await chatEngine(service, { home, clock });
    await soon(() => expect(again.links()?.reachable).toBe(true));
    expect(again.links()).toMatchObject({ links: [{ use: "off" }], waiting: [] });
    for (const { seq } of late)
      await expect(again.call("run", { seq })).rejects.toThrow("already settled");
    service.deliver(linkId, { threadId: "100.1", sentAt: clock.now() });
    await soon(() => expect(service.texts()).toEqual(["The light is on."]));
    expect(again.opened).toMatchObject([{ answersOnly: true }]);
    expect(asked).toEqual([]);
  },
);

it("#4187: the app is told that the agent's program needs an update first, and can't turn it on before", async () => {
  const service = await chatService();
  let asksEveryTime: NonNullable<AgentCapabilities["asksEveryTime"]> = "needs-update";
  const engine = await chatEngine(service, { can: () => ({ asksEveryTime }) });
  const linkId = await engine.link();
  await soon(() =>
    expect(engine.links()?.links[0]).toMatchObject({
      use: "off",
      offers: ["use"],
      needsUpdate: true,
    }),
  );
  await expect(engine.call("use", { linkId, on: true })).rejects.toThrow(
    "Claude Code on this bot's computer needs an update first.",
  );
  // Updated since, and not looked at yet.
  asksEveryTime = "unknown";
  await engine.call("use", { linkId, on: true });
  await soon(() => expect(engine.links()?.links[0]?.use).toBe("on"));
  expect(engine.links()?.links[0]).not.toHaveProperty("needsUpdate");
});

it("#4187: in Slack only what was sent in the person's own direct messages does real work", async () => {
  const service = await chatService();
  const engine = await chatEngine(service);
  const linkId = await engine.link();
  await engine.call("use", { linkId, on: true });
  await soon(() => expect(engine.links()?.links[0]?.use).toBe("on"));
  const ask = { kind: "ask", question: "", text: "Boats leave at nine." };
  let sent = 0;
  const does = async (over: object) => {
    const threadId = `200.${++sent}`;
    expect(await service.got(service.deliver(linkId, { threadId, ...over } as never))).toBe(
      "running",
    );
    await soon(() => expect(service.texts()).toHaveLength(sent));
    return engine.opened.at(-1)!.answersOnly === true ? "answers" : "works";
  };
  // "Ask my bot" on a message of their own, and on someone else's: in a channel, then there.
  for (const own of [true, false]) {
    expect(await does({ ...ask, own })).toBe("answers");
    expect(await does({ ...ask, own, direct: true })).toBe("works");
  }
  expect(await does({ text: "And tomorrow?" })).toBe("works");
  // One the service says nothing of was sent elsewhere.
  expect(await does({ text: "And tomorrow?", direct: undefined })).toBe("answers");
  expect(await does({ text: "And tomorrow?", direct: "yes" })).toBe("answers");
});

it("#4187: in Discord only what was sent in the app's own direct messages does real work, by Discord's own word", async () => {
  const at = discord();
  const service = await chatService();
  const engine = await chatEngine(service, {
    config: { origin: service.origin, discordKey: at.key, work: true },
  });
  const linkId = await engine.link(DISCORD_DIRECT.placeId);
  await engine.call("use", { linkId, on: true });
  await soon(() => expect(engine.links()?.links[0]?.use).toBe("on"));
  const user = { id: DISCORD_DIRECT.senderId };
  const about = (author: string) => ({
    data: {
      type: 3,
      name: "Ask my bot",
      target_id: "400000000000000004",
      resolved: {
        messages: {
          "400000000000000004": { content: "Boats leave at nine.", author: { id: author } },
        },
      },
    },
  });
  const places = {
    server: { context: 0 },
    group: { context: 2, guild_id: undefined, member: undefined, user },
    // From a build of Discord that names no place.
    unnamed: { guild_id: undefined, member: undefined, user },
    direct: { context: 1, guild_id: undefined, member: undefined, user },
  };
  let sent = 0;
  const did = async () => {
    sent += 1;
    await soon(() => expect(service.texts()).toHaveLength(sent));
    return engine.opened.at(-1)!.answersOnly === true ? "answers" : "works";
  };
  const asked = [
    ["/ask", {}, { kind: "message" }],
    ["their own", about(user.id), { kind: "ask", own: true, question: "" }],
    ["a stranger's", about("100000000000000009"), { kind: "ask", own: false, question: "" }],
  ] as const;
  for (const [what, says, over] of asked)
    for (const [where, place] of Object.entries(places)) {
      const signed = at.interaction({ ...place, ...says });
      // Whatever the service says of it.
      const said = { ...signed, ...over, direct: true, unsigned: "direct" };
      expect(await service.got(service.deliver(linkId, said as never))).toBe("running");
      expect(await did(), `${what}, ${where}`).toBe(where === "direct" ? "works" : "answers");
    }
  // A plain message there, which Discord signs for nobody.
  const id = String((BigInt(Date.now() - 1_420_070_400_000) << 22n) + 9n);
  const plain = { eventId: id, threadId: "500000000000000005", unsigned: "direct" } as const;
  service.deliver(linkId, plain);
  expect(await did()).toBe("works");
});

it("#4187: a chat that read a web page is offered a new one, where the same request can use the calendar once it is allowed", async () => {
  const f = await atWork();
  const { card, what, where } = await f.closed("100.1", "What is on today?");
  expect(what).toEqual({ as: "offer", card, text: CLOSED.page });
  expect(where).toBe("100.1");
  expect(f.reads()).toBe(0);

  f.turns.push([calendar, say("Harbour lunch.")]);
  const [one, two] = [f.press("100.1", card), f.press("100.1", card)];
  expect(await f.service.got(one)).toBe("running");
  expect(await f.service.got(two)).toBe("duplicate");
  // A new chat allows nothing by itself.
  await f.card();
  expect(f.reads()).toBe(0);
  await f.answer("allow_request");
  await soon(() => expect(f.service.texts()).toContain("Harbour lunch."));
  expect(f.reads()).toBeGreaterThan(0);
  expect(f.seen).toHaveLength(2);
  expect(f.seen[1]).toContain("What is on today?");
  expect(f.seen[1]).not.toContain("I can't look.");
  expect(f.engine.tasks()).toHaveLength(2);
});

it("#4187: the button of a closed chat does nothing for another person, nor once the bot is unlinked", async () => {
  const f = await atWork();
  const { card } = await f.closed("100.1", "What is on today?");
  expect(await f.service.got(f.press("100.1", card, { senderId: "U9" }))).toBe("refused");
  // Another link keeps the connection open.
  await f.engine.link(CHANNEL.placeId);
  await f.engine.call("unlink", { linkId: f.linkId });
  expect(await f.service.got(f.press("100.1", card))).toBe("gone");
  expect(f.seen).toHaveLength(1);
  expect(f.reads()).toBe(0);
});

it("#4187: a page read in one thread leaves the accounts of another as they were", async () => {
  const f = await atWork();
  await f.closed("100.1", "What is on today?");
  f.write("100.2", "And tomorrow?", [calendar, say("Harbour lunch.")]);
  await f.answer("allow_request");
  await soon(() => expect(f.service.texts()).toContain("Harbour lunch."));
  expect(f.offers()).toHaveLength(1);
});

it('#4187: "new chat" while a request works stops nothing, and the next message starts with the accounts open', async () => {
  const f = await atWork();
  f.write("100.1", "Read the page", [...page, say("Read.")]);
  await f.card();
  f.service.deliver(f.linkId, { threadId: "100.1", text: "new chat" });
  await soon(() => expect(f.service.texts()).toContain("New chat. What should Maple do?"));
  await f.answer("allow_once");
  await soon(() => expect(f.service.texts()).toContain("Read."));
  f.write("100.1", "What is on today?", [calendar, say("Harbour lunch.")]);
  await f.answer("allow_request");
  await soon(() => expect(f.service.texts()).toContain("Harbour lunch."));
  expect(f.offers()).toEqual([]);
});

it("#4187: while a request waits in Clawtrate its thread says so, once for all that is asked at once, and then that it goes on", async () => {
  const f = await atWork();
  const said = () =>
    f.service.posted.flatMap(({ eventId, threadId, what }) =>
      what.as === "status" ? [{ eventId, threadId, status: what.status }] : [],
    );
  const asked = f.write("100.1", "What is on today?", [...page, say("Read.")]);
  await f.card();
  const waiting = { eventId: undefined, threadId: "100.1", status: "waiting" };
  await soon(() => expect(said()).toEqual([waiting]));
  // It still runs there: a computer that can't be reached is told of, and Stop ends it.
  expect(f.service.running.has(asked)).toBe(true);

  // Out of reach meanwhile, the line there may be another one: it says again what waits.
  f.service.cut();
  await soon(() => expect(said()).toEqual([waiting, waiting]));

  await f.answer("allow_once");
  await soon(() => expect(said().slice(2, 3)).toEqual([{ ...waiting, status: "working" }]));
  await soon(() => expect(said().at(-1)).toMatchObject({ status: "done" }));
  expect(said()).toHaveLength(4);
});

it("#4187: an answer to be read first waits in Clawtrate for its person alone, and its thread says so until they post it", async () => {
  const f = await atWork();
  const text = `Harbour lunch.\n\nClawtrate couldn't get "notes.txt" from Slack.`;
  f.write(
    "100.1",
    "What is on today?",
    [calendar, say("Harbour lunch.")],
    [{ id: "F1", name: "notes.txt", type: "", size: 0, unreadable: true }],
  );
  await f.answer("answer_first");
  const [one] = await soon(async () => {
    const waiting = await f.engine.waiting();
    expect(waiting).toHaveLength(1);
    return waiting;
  });
  expect(one).toMatchObject({
    linkId: f.linkId,
    stands: "post",
    place: null,
    reply: { text },
  });
  await soon(() =>
    expect(f.service.posted.at(-1)?.what).toEqual({ as: "status", status: "waiting" }),
  );
  // No card of it goes there: the card is in Clawtrate, for the person whose link it is.
  expect(f.service.posted.some(({ what }) => what.as === "card")).toBe(false);
  expect(f.service.texts()).toEqual([]);
  expect(f.engine.links()?.waiting).toMatchObject([{ seq: one!.seq, stands: "post" }]);

  const { digest } = one!.reply!;
  await f.engine.call("post", { seq: one!.seq, digest });
  await soon(() => expect(f.service.texts()).toEqual([text]));
  await soon(() =>
    expect(f.service.posted.at(-1)?.what).toMatchObject({ as: "status", status: "done" }),
  );
});

it("#5721: that an answer waits to be read first is said again as the same once its line was cut", async () => {
  const f = await atWork();
  const said = () =>
    f.service.sends.filter(
      ({ eventId, what }) =>
        eventId !== undefined && what.as === "status" && what.status === "waiting",
    );
  f.service.sending = () => (said().length === 1 ? "silent" : { outcome: "posted" });
  f.write("100.1", "What is on today?", [calendar, say("Harbour lunch.")]);
  await f.answer("answer_first");
  await soon(() => expect(said()).toHaveLength(1));
  f.service.cut();
  await soon(() => expect(f.engine.links()?.reachable).toBe(false));
  f.engine.clock.advance(60_000);
  await soon(() => expect(said()).toHaveLength(2));
  const [first, again] = said();
  expect(again!.sendId).toBe(first!.sendId);
  expect(again!.at).toBe(first!.at);
});

it("#4187: the app is told why a later answer in the chat waits too", async () => {
  const f = await atWork();
  f.write("100.1", "What is on today?", [calendar, say("Harbour lunch.")]);
  await f.answer("answer_first");
  await soon(async () => expect(await f.engine.waiting()).toHaveLength(1));
  f.write("100.1", "And tomorrow?", [say("Nothing.")]);
  const [first, second] = await soon(async () => {
    const waiting = await f.engine.waiting();
    expect(waiting).toHaveLength(2);
    return waiting;
  });
  expect(first).not.toHaveProperty("readFirst");
  expect(second).toMatchObject({
    reply: { text: "Nothing." },
    readFirst: { accounts: [DESK], canAllow: true },
  });
});

it("#4187: an answer to be read first whose post nobody confirmed is told as that, and never goes again", async () => {
  const f = await atWork();
  f.write("100.1", "What is on today?", [calendar, say("Harbour lunch.")]);
  await f.answer("answer_first");
  await soon(async () => expect(await f.engine.waiting()).toHaveLength(1));
  const [{ reply, seq }] = (await f.engine.waiting()) as [ServiceWaiting];
  f.service.sending = ({ what }) => (what.as === "post" ? "unknown" : { outcome: "posted" });
  const post = { seq, digest: reply!.digest };
  expect(await f.engine.call("post", post)).toEqual({ outcome: "uncertain" });
  await expect(f.engine.call("again", { seq })).rejects.toThrow("already settled");
  expect(f.service.texts()).toEqual(["Harbour lunch."]);
});

it("#4187: a file the person attached themselves leaves the accounts open, and one of someone else's or a message of theirs closes them", async () => {
  const f = await atWork();
  const notes = { id: "F1", name: "notes.txt", type: "text/plain", size: 11 };
  f.service.files.set("F1", "Nine boats.");
  const offered = async (threadId: string, over: object) => {
    f.turns.push([calendar, say(`Answer in ${threadId}.`)]);
    f.service.deliver(f.linkId, { threadId, text: "What is on today?", ...over } as never);
    if (!("own" in over) && !("theirs" in over)) await f.answer("allow_request");
    await soon(() => expect(f.service.texts()).toContain(`Answer in ${threadId}.`));
    return f.offers().filter((each) => each.threadId === threadId).length;
  };
  expect(await offered("100.1", { files: [notes] })).toBe(0);
  const reads = f.reads();
  expect(reads).toBeGreaterThan(0);
  // One on a message that theirs quotes, which is never fetched, and a message someone else wrote.
  const quoted = { ...notes, id: "F2", others: true, unreadable: true };
  expect(await offered("100.2", { files: [quoted], theirs: true })).toBe(1);
  const theirs = { kind: "ask", own: false, question: "When is it?", direct: true };
  expect(await offered("100.3", theirs)).toBe(1);
  expect(f.offers().map(({ what }) => (what as { text: string }).text)).toEqual([
    CLOSED.words,
    CLOSED.words,
  ]);
  expect(f.reads()).toBe(reads);
});

it("#4187: Stop in the thread, or its link gone, ends a request that waits in Clawtrate", async () => {
  for (const end of ["stop", "unlink"] as const) {
    const f = await atWork();
    f.write("100.1", "What is on today?", [calendar, say("Harbour lunch.")]);
    const { turnId, id: requestId } = await f.card();
    if (end === "stop") f.service.deliver(f.linkId, { kind: "stop", threadId: "100.1" } as never);
    else await f.engine.call("unlink", { linkId: f.linkId });
    await soon(async () => {
      const [task] = f.engine.tasks();
      expect((await f.engine.snapshot(task!.id)).turns.map(({ status }) => status)).toEqual([
        "stopped",
      ]);
    });
    const late = { turnId, requestId, answer: { optionId: "allow_request" } };
    expect((await f.engine.ask("command", "request.answer", late)).ok).not.toBe(true);
    expect([f.reads(), f.service.texts()]).toEqual([0, []]);
  }
});
