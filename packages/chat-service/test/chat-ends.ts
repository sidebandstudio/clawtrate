// Both ends of Slack and Discord together (#4187): the channel service with its listener, and an
// engine on a scripted agent, over real sockets on loopback. Slack and Discord are stand-ins. It is
// here because neither package may depend on the other. A test types and presses as a person does,
// and reads what then stands on that person's screen.
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, writeFileSync } from "node:fs";
import { connect, createServer as createRelay, type AddressInfo, type Socket } from "node:net";
import { join } from "node:path";
import { expect, onTestFinished, vi } from "vitest";
import { HOLD_MS } from "../src/room.ts";
import { createJournal, last } from "./journal.ts";
import { ME } from "./listener/gateway-stand-in.ts";
import {
  BEA,
  CHANNEL as SERVER_CHANNEL,
  createServer,
  DIRECT as BEAS,
  idAt,
  OTHER_CHANNEL,
} from "./listener/server.ts";
import { BOT } from "./stand-ins.ts";
import { ANA } from "./world.ts";
import { tempDir } from "../../../test/temp-dir.ts";
import { ChatOut } from "../../engine/src/chat/service-out.ts";
import { EngineRecord } from "../../engine/src/index.ts";
import {
  chatEngine,
  soon,
  steppedClock,
  type ChatStandIn,
  type Said,
} from "../../engine/test/chat-service-stand-in.ts";

type Engine = Awaited<ReturnType<typeof chatEngine>>;
/** The person's own conversation with the app, a channel, or another one. */
export type Where = "own" | "channel" | "other";
export type FileIn = { name: string; size: number };

interface Line {
  id: string;
  channel: string;
  thread: string | null;
  text: string;
  mine: boolean;
  buttons: { label: string; id: string; value: string }[];
}
/** A line as a person reads it: whether only they see it, its words, and its buttons. */
const read = ({ mine, text, buttons }: Line): string =>
  [mine ? "(only you)" : "", text, ...buttons.map(({ label }) => `[${label}]`)]
    .filter(Boolean)
    .join(" ");

/** One person at one service, with the way they talk to the app there. */
export interface Person {
  service: "slack" | "discord";
  /** Allows the app and, for a channel, uses it there: up to the step Clawtrate confirms. */
  allows(where: Where): Promise<{ request: string; placeId: string }>;
  /** Allows the app on the service's page at `url`, and gives the code the browser brings back. */
  opens?(url: string): Promise<string>;
  /** Uses the app in a place while a link is being made, and reads what it says. */
  chooses(where: Where): Promise<void>;
  /**
   * Types to the app, and gives the thread that is in. `again`: the service sends it twice.
   * `late`: it comes so long after it was typed.
   */
  types(
    text: string,
    where?: Where,
    more?: { thread?: string; file?: FileIn; again?: boolean; late?: number },
  ): Promise<string>;
  /** Everything that stands in the place now, their own messages left out. */
  sees(where?: Where): string[];
  /** Presses the newest button of that name. */
  presses(label: string, where?: Where): Promise<void>;
  /** Deletes what they typed last, where the service tells the app. */
  deletes?(where?: Where): Promise<void>;
  /** Stop, where the service offers one. */
  stops?(thread: string, where?: Where): Promise<void>;
  /** The files that came out, by name. */
  files(): string[];
  /** Keeps the next file a person sent from arriving. */
  holdsFiles(): () => void;
}

/** `reads`: the service lets a bot read its linked Slack channel. */
export async function bothEnds({ reads }: { reads?: true } = {}) {
  const journal = createJournal();
  let port = (): number => 0;
  const open = new Set<Socket>();
  /** The engine's computer has no network. */
  let offline = false;
  /** What is stuck on its way out of the engine's computer, or into it. Both ends see a whole line. */
  let stuck: { way: "out" | "in"; bytes: (() => void)[]; words: string } | null = null;
  // The service has a new port after each start. Its address stays, as a real one's does.
  const relay = createRelay((from) => {
    if (offline) return void from.destroy();
    const to = connect(port(), "127.0.0.1");
    const name = `connection ${from.remotePort}`;
    journal.note(`${name} opens`);
    from.on("close", () => journal.note(`${name} is closed`));
    for (const [one, other, way] of [
      [from, to, "out"],
      [to, from, "in"],
    ] as const) {
      open.add(one);
      one.on("error", () => other.destroy());
      one.on("close", () => {
        open.delete(one);
        other.destroy();
      });
      one.on("data", (bytes) => {
        const pass = () => void other.write(bytes);
        if (stuck?.way !== way) return pass();
        stuck.bytes.push(pass);
        stuck.words += String(bytes);
      });
      one.on("end", () => other.end());
    }
  });
  await new Promise<void>((resolve) => relay.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(relay.address() as AddressInfo).port}`;
  const server = await createServer({ origin, ...(reads && { reads }) });
  const { world } = server;
  port = () => world.host.port;
  journal.also(() => [
    ...world.slack.calls.map(({ at, method }) => ({ at, what: `Slack ${method}` })),
    ...world.discord.calls.map(({ at, call }) => ({ at, what: `Discord ${call}` })),
    ...world.lines.map((line) => last(`the service logged: ${line}`)),
  ]);
  onTestFinished(async () => {
    await server.close();
    for (const one of open) one.destroy();
    await new Promise((resolve) => relay.close(resolve));
  });

  let engine: Engine;
  const ends = {
    server,
    world,
    journal,
    get engine() {
      return engine;
    },
    /** What each run was given, and what it says. */
    given: [] as string[],
    answer: (_given: string): Said | Promise<Said> => "The light is on.",
    /** From now on it says this once the function given is called, however long a test takes. */
    holds(said: Said) {
      const { promise, resolve } = Promise.withResolvers<Said>();
      ends.answer = () => promise;
      const release = () => resolve(said);
      onTestFinished(release);
      return release;
    },
    /** Files the bot hands over in its next runs. */
    hands: {} as Record<string, string>,
    /** The engine starts, or starts again over the same home, with its clock `later` than it was. */
    async start(home?: string, later = 0) {
      offline = false;
      const clock = steppedClock();
      if (home !== undefined) clock.advance(engine.clock.now() - clock.now() + later);
      const subscribed = vi.spyOn(EngineRecord.prototype, "subscribe");
      engine = await chatEngine({ origin } as ChatStandIn, {
        ...(home !== undefined && { home }),
        clock,
        config: { origin, discordKey: world.discord.publicKey, work: true },
        answer: (given) => {
          ends.given.push(given);
          return ends.answer(given);
        },
      });
      const record = subscribed.mock.contexts.at(-1) as EngineRecord;
      subscribed.mockRestore();
      onTestFinished(async ({ task }) => {
        if (task.result?.state !== "fail") return;
        const quiet = new Promise((resolve) => setTimeout(resolve, 1_000, "no word"));
        const waits = await Promise.race([engine.waiting(), quiet]).catch(String);
        journal.note(`the engine's messages: ${JSON.stringify(waits)}`);
        journal.note(`the service's runs: ${JSON.stringify(world.host.running())}`);
      });
      record.subscribe(({ kind, taskId }) => {
        journal.note(`the engine recorded ${kind}`);
        if (kind === "turn.began") setImmediate(() => hand(record, taskId!));
      });
      // It connects once there is a link, or one is being made.
      if (home !== undefined) await soon(() => expect(engine.links()?.reachable).toBe(true));
    },
    async away() {
      await engine.close();
    },
    /** Its computer can't be reached, and what ran there goes on. */
    async offline() {
      offline = true;
      for (const one of open) one.destroy();
      await soon(() => expect(engine.links()?.reachable).toBe(false));
      // Each end hears of it by itself. For the service it is gone from then on, so no time may pass
      // before that.
      await soon(() => expect(world.host.lines()).toBe(0));
      await world.host.settled();
    },
    /** From now on nothing gets through one way, until the function given is called or a new line. */
    sticks(way: "out" | "in") {
      const bytes: (() => void)[] = [];
      stuck = { way, bytes, words: "" };
      return () => {
        stuck = null;
        for (const pass of bytes) pass();
      };
    },
    /** What is stuck, as far as it can be read: only the service's own words can. */
    stuck: () => stuck?.words ?? "",
    /** What is stuck is lost, and what comes from now on gets through. */
    unsticks() {
      stuck = null;
    },
    async online() {
      offline = false;
      // No line goes on without what it lost.
      if (stuck) for (const one of open) one.destroy();
      stuck = null;
      await engine.call("retry");
    },
    /** The engine is there and has said the last of everything that ran. */
    async quiet() {
      await soon(() => expect(engine.links()?.reachable).toBe(true));
      await soon(() => expect(world.host.running()).toEqual([]));
      await world.host.settled();
    },
    /** The line is cut and there again, with whatever was stuck on it lost. */
    async blinks() {
      for (const one of open) one.destroy();
      stuck = null;
      await soon(() => expect(engine.links()?.reachable).toBe(false));
      await engine.call("retry");
      await soon(() => expect(engine.links()?.reachable).toBe(true));
    },
    /** The service hears Discord, also after it started again. */
    listens: () => server.ready(listener),
    /** So many questions wait at the service for their computer. */
    async waits(count: number) {
      await soon(() => expect(world.waiting()).toHaveLength(count));
      await world.host.settled();
    },
    /** Time passes for the service, while there is no engine. */
    async alone(ms: number) {
      world.pass(ms);
      await world.host.tick();
      await world.host.settled();
    },
    /** Time passes for both ends, and the service does what it planned for it. */
    async passes(ms: number) {
      world.pass(ms);
      engine.clock.advance(ms);
      // The engine ends a socket that says nothing from one ping to the next. The second answer
      // comes after the pong to a ping sent just now, however soon time passes again.
      await engine.waiting();
      await engine.waiting();
      await world.host.tick();
      await world.host.settled();
    },
    /** It ends with no warning: what is on the disk at that moment is all the next one has. */
    async cutOff() {
      const home = join(tempDir("chat-cut-off-"), "home");
      cpSync(engine.home, home, { recursive: true });
      await engine.close();
      return home;
    },
    async link(person: Person, where: Where, botId = "maple", replaces: string | null = null) {
      const { request, placeId } = await person.allows(where);
      const was = engine.links()?.links.find(({ id }) => id === replaces)?.botId ?? null;
      const { linkId } = await engine.call<{ linkId: string }>("confirm", {
        request,
        placeId,
        botId,
        replaces,
        was,
      });
      await soon(() => expect(engine.links()?.linking).toMatchObject({ step: "linked", linkId }));
      if (person.service === "slack" && where === "own")
        await world.greeted(`${botId[0]!.toUpperCase()}${botId.slice(1)}`);
      // Nobody asks within a blink of that, and each look moves the service's clock on a little.
      await ends.passes(3_000);
      return linkId;
    },
    /** What a person wrote and what the bot said, of each chat the engine has. */
    chats: async () => {
      const all = await Promise.all(engine.tasks().map(({ id }) => engine.snapshot(id)));
      return all.map(({ messages }) => messages.map(({ role, text }) => `${role}: ${text}`));
    },
  };
  let sent = 0;
  const hand = (record: EngineRecord, taskId: string) => {
    for (const [name, held] of Object.entries(ends.hands)) {
      const hash = createHash("sha256").update(name).digest("hex");
      mkdirSync(join(engine.home, "files"), { recursive: true });
      writeFileSync(join(engine.home, "files", hash), held);
      record.commit({
        id: `test:${(sent += 1)}`,
        kind: "file.send",
        at: Date.now(),
        payload: { taskId, name, type: "text/plain", size: Buffer.byteLength(held), hash },
      });
    }
  };
  const listener = server.listen();
  await Promise.all([ends.start(), server.ready(listener)]);
  return journal.follow(ends);
}
export type Ends = Awaited<ReturnType<typeof bothEnds>>;

/**
 * The next thing the engine wants said is lost, with the line cut right after all it sent before.
 * The function given waits for that. The line stays cut.
 */
export function losesNext(ends: Ends): () => Promise<void> {
  const cut = Promise.withResolvers<void>();
  const send = vi.spyOn(ChatOut.prototype, "send").mockImplementationOnce(async () => {
    await cut.promise;
    return { outcome: "uncertain" };
  });
  onTestFinished(() => (cut.resolve(), send.mockRestore()));
  return async () => {
    await soon(() => expect(send).toHaveBeenCalled());
    await ends.waits(0);
    await ends.offline();
    cut.resolve();
  };
}

/** The steps both services share, from Clawtrate's own button to the one-use code it gets back. */
async function signsIn(
  { engine }: Ends,
  service: Person["service"],
  allow: (url: string) => Promise<string>,
): Promise<string> {
  const { request, url } = await engine.call<{ request: string; url: string }>("start", {
    service,
  });
  await engine.call("finish", { request, code: await allow(url) });
  return request;
}
/** Clawtrate asks about the place: their own conversation at first, then the channel they chose. */
export async function chosen({ engine }: Ends, request: string, placeId: string) {
  const step = { step: "confirm", request, placeId };
  await soon(() => expect(engine.links()?.linking).toMatchObject(step));
  return { request, placeId };
}

/** Each step of the person's, and what they saw last, in the journal. */
function told({ journal }: Ends, person: Person): Person {
  const places = ["own", "channel", "other"] as const;
  journal.also(() => places.map((where) => last(`${where}: ${person.sees(where).join(" / ")}`)));
  return journal.follow(person);
}

export function atSlack(ends: Ends): Person {
  const { world } = ends;
  const { slack } = world;
  const CHANNELS = { own: "D0ANA", channel: "C0GENERAL", other: "C0OTHER" };
  /** Which line an address answers for: Slack gives one with each press. */
  const pressed = new Map<string, Line>();
  let count = 0;
  let last = { channel: "", ts: "" };
  const stamp = (late = 0) =>
    `${((world.now() - late) / 1000).toFixed(3)}${String((count += 1)).padStart(3, "0")}`;

  /** What Slack makes of all it was asked for. */
  const lines = (): Line[] => {
    const shown = new Map<string, Line>();
    const working = new Set<string>();
    for (const { method, body, answer, address } of slack.calls) {
      if (answer?.ok !== true) continue;
      const channel = String(answer.channel ?? body.channel ?? body.channel_id);
      const thread = (body.thread_ts as string | undefined) ?? null;
      const id = String(answer.ts ?? answer.message_ts ?? body.ts ?? `respond-${shown.size}`);
      const words = { text: String(body.text ?? ""), ...inside(body.attachments) };
      if (method === "agents.sessions.setStatus")
        if (body.status === "processing") working.add(`${channel} ${thread}`);
        else working.delete(`${channel} ${thread}`);
      else if (method === "chat.postMessage") {
        // Slack ends its own working line with the app's next message in that thread.
        working.delete(`${channel} ${thread}`);
        shown.set(id, { id, channel, thread, mine: false, ...words });
      } else if (method === "chat.postEphemeral")
        shown.set(id, { id, channel, thread, mine: true, ...words });
      else if (method === "chat.delete") shown.delete(id);
      else if (method === "chat.update") shown.set(id, { ...shown.get(id)!, ...words });
      else if (method === "respond") {
        const on = pressed.get(address!)!;
        if (body.delete_original) shown.delete(on.id);
        else if (body.replace_original) shown.set(on.id, { ...on, ...words });
        else shown.set(`${address} ${shown.size}`, { ...on, id: address!, mine: true, ...words });
      }
    }
    for (const one of working) {
      const [channel, thread] = one.split(" ") as [string, string];
      shown.set(one, {
        id: one,
        channel,
        thread,
        mine: false,
        text: "(working)",
        buttons: [],
      });
    }
    return [...shown.values()];
  };
  const inside = (attachments: unknown): Pick<Line, "buttons"> => {
    const blocks = ((attachments ?? []) as { blocks: Block[] }[]).flatMap(({ blocks }) => blocks);
    return {
      buttons: blocks.flatMap(({ type, elements }) =>
        type === "actions"
          ? elements.map(({ action_id, value, text }) => ({
              label: (text as { text: string }).text,
              id: action_id!,
              value: value!,
            }))
          : elements.map(({ text }) => ({ label: String(text), id: "", value: "" })),
      ),
    };
  };
  const say = async (where: Where, text: string, more: object, again = false) => {
    const channel = CHANNELS[where];
    slack.joined.add(channel);
    const event = {
      ...(where === "own"
        ? { type: "message", channel_type: "im", text }
        : { type: "app_mention", text: `<@${BOT}> ${text}` }),
      channel,
      user: ANA,
      ts: stamp(),
      ...more,
    };
    const request = world.event(event);
    for (const one of again ? [request, request] : [request])
      expect((await world.post(one)).status).toBe(200);
    last = event;
    return event as typeof event & { thread_ts?: string };
  };

  const person: Person = {
    service: "slack",
    async allows(where) {
      const request = await signsIn(ends, "slack", person.opens!);
      if (where !== "own") await person.chooses(where);
      return chosen(ends, request, where === "own" ? ANA : CHANNELS[where]);
    },
    async opens(url) {
      const { there, cookie } = await world.open(url);
      const state = there!.searchParams.get("state")!;
      const code = world.approve();
      // They allow all of what is asked for.
      slack.codes.get(code)!.scope = there!.searchParams.get("scope")!;
      return (await world.comeBack(state, cookie, code)).code!;
    },
    async chooses(where) {
      await say(where, "here", {});
      await world.host.settled();
    },
    async types(text, where = "own", { thread, file, again, late } = {}) {
      const files = file && [
        { id: "F0IN", user: ANA, name: file.name, mimetype: "text/plain", size: file.size },
      ];
      const { ts } = await say(
        where,
        text,
        {
          ...(thread && { thread_ts: thread }),
          ...(files && { subtype: "file_share", files }),
          ...(late && { ts: stamp(late) }),
        },
        again,
      );
      return thread ?? ts;
    },
    sees: (where = "own") =>
      lines()
        .filter(({ channel }) => channel === CHANNELS[where])
        .map(read),
    async presses(label, where = "own") {
      const line = lines().findLast(
        ({ channel, buttons }) =>
          channel === CHANNELS[where] && buttons.some((one) => one.label === label),
      )!;
      const { id, value } = line.buttons.find((one) => one.label === label)!;
      const address = `https://hooks.slack.com/actions/T0/1/${(count += 1)}`;
      pressed.set(address, line);
      const payload = {
        type: "block_actions",
        channel: { id: line.channel },
        response_url: address,
        container: { message_ts: line.id, ...(line.thread && { thread_ts: line.thread }) },
        actions: [{ action_id: id, value, action_ts: stamp() }],
      };
      expect((await world.post(world.slackAction(payload))).status).toBe(200);
    },
    async deletes() {
      const { channel, ts } = last;
      const event = { type: "message", subtype: "message_deleted", channel_type: "im", channel };
      const previous_message = { user: ANA, ts };
      await world.post(world.event({ ...event, deleted_ts: ts, previous_message }));
    },
    async stops(thread, where = "own") {
      const event = { type: "agent_session_stopped", channel: CHANNELS[where], user: ANA };
      await world.post(world.event({ ...event, thread_ts: thread }));
    },
    // The stand-in names a file by its id, so its name is the one it was handed over with.
    files: () => slack.of("files.getUploadURLExternal").map(({ body }) => String(body.filename)),
    holdsFiles() {
      let release = () => {};
      const held = new Promise<void>((resolve) => (release = resolve));
      slack.served.set("GET", () => slow(held));
      return () => {
        slack.served.delete("GET");
        release();
      };
    },
  };
  return told(ends, person);
}
interface Block {
  type: string;
  elements: { action_id?: string; value?: string; text: unknown }[];
}
/** The usual five bytes, of which the last ones come once `held` is over. */
const slow = (held: Promise<void>): Response =>
  new Response(
    new ReadableStream({
      async start(body) {
        body.enqueue(new TextEncoder().encode("he"));
        await held;
        body.enqueue(new TextEncoder().encode("llo"));
        body.close();
      },
    }),
  );

/** At Discord a person asks with a command, or writes to the app: a mention, or a direct message. */
export function atDiscord(ends: Ends, way: "command" | "written"): Person {
  const { server, world } = ends;
  const { discord } = world;
  const { gateway } = server;
  // As long as a file says it is.
  discord.at.served = () => new Response("hello");
  const CHANNELS = { own: BEAS, channel: SERVER_CHANNEL, other: OTHER_CHANNEL };
  /** What stands for this person alone, and what a command's answer put in a place for all. */
  const shown = new Map<string, Line>();
  /** The message each interaction's own first answer is, and where it was. */
  const first = new Map<string, { line: string; channel: string }>();
  let taken = 0;
  let count = 0;

  const buttonsOf = (body: Record<string, unknown>) =>
    ((body.components ?? []) as { components: { label: string; custom_id: string }[] }[]).flatMap(
      ({ components }) =>
        components.map(({ label, custom_id }) => ({ label, id: custom_id, value: "" })),
    );
  const wordsOf = (body: Record<string, unknown>) => ({
    text: [
      // Less what stands over an answer in a channel, which has checks of its own.
      String(body.content ?? "").replace(/^\*\*(?:Maple|Cedar)\*\*\n(?:> .*\n)?\n/, ""),
      ...((body.attachments ?? []) as { filename: string }[]).map(
        ({ filename }) => `(${filename})`,
      ),
    ]
      .filter(Boolean)
      .join(" "),
    buttons: buttonsOf(body),
  });
  const THINKING = "(thinking)";
  /** What Discord makes of the answers so far. */
  const settle = () => {
    for (const { call, token, body } of discord.calls.slice(taken)) {
      taken += 1;
      const at = token !== undefined && first.get(token);
      if (!at) continue;
      const line = shown.get(at.line);
      if (call.startsWith("DELETE")) shown.delete(at.line);
      else if (call.startsWith("PATCH")) {
        if (line) shown.set(at.line, { ...line, ...wordsOf(body) });
      } else if (line?.text === THINKING) shown.set(at.line, { ...line, ...wordsOf(body) });
      else {
        const id = `follow-${(count += 1)}`;
        const mine = (Number(body.flags ?? 0) & 64) !== 0;
        shown.set(id, { id, channel: at.channel, thread: null, mine, ...wordsOf(body) });
      }
    }
  };
  const interact = async (channel: string, more: object, line?: Line, again = false) => {
    const token = `press-${(count += 1)}`;
    const own = channel === BEAS;
    const asked = {
      token,
      channel_id: channel,
      ...(own && { guild_id: undefined, member: undefined, user: { id: BEA } }),
      ...more,
    };
    const request = server.interaction(asked);
    const answered = await world.post(request);
    if (again) await world.post(request);
    expect(answered.status).toBe(200);
    const { type, data } = (await answered.json()) as {
      type: number;
      data?: Record<string, unknown>;
    };
    if (type === 6) first.set(token, { line: line!.id, channel });
    else {
      const id = `first-${token}`;
      const words = type === 5 ? { text: THINKING, buttons: [] } : wordsOf(data!);
      shown.set(id, { id, channel, thread: null, mine: true, ...words });
      first.set(token, { line: id, channel });
    }
    return (JSON.parse(String(request.init.body)) as { id: string }).id;
  };
  let last = { id: "", channel_id: "" };
  /** A thread belongs to the channel it was opened in. */
  const placeOf = new Map<string, string>();
  const lines = (where: Where): Line[] => {
    settle();
    const inside = (channel: string) =>
      channel === CHANNELS[where] || placeOf.get(channel) === CHANNELS[where];
    const posted = [...gateway.shown.values()].map(({ id, channel, body }) => ({
      id,
      channel,
      thread: null,
      mine: false,
      ...wordsOf(body),
    }));
    const files = gateway.files.map(({ channel, name }, n) => ({
      id: `file-${n}`,
      channel,
      thread: null,
      mine: false,
      text: `(${name})`,
      buttons: [],
    }));
    return [...posted, ...files, ...shown.values()].filter(({ channel }) => inside(channel));
  };
  const fileOf = ({ name, size }: FileIn) => ({
    id: "990000000000000001",
    filename: name,
    content_type: "text/plain",
    size,
    url: `https://cdn.discordapp.com/attachments/1/2/${name}?ex=1`,
  });

  const opens = async (url: string) => {
    const { there, cookie } = await world.open(url);
    const code = `code-${(count += 1)}`;
    discord.people.set(code, { id: BEA, global_name: "Bea" });
    const state = there!.searchParams.get("state")!;
    const back = await world.get(`/discord/return?${new URLSearchParams({ code, state })}`, {
      cookie,
    });
    return /code=([A-Za-z0-9_-]+)"/.exec(await back.text())![1]!;
  };
  const person: Person = {
    service: "discord",
    opens,
    async allows(where) {
      const request = await signsIn(ends, "discord", opens);
      if (where !== "own") await person.chooses(where);
      return chosen(ends, request, where === "own" ? BEA : CHANNELS[where]);
    },
    async chooses(where) {
      const data = { type: 1, name: "clawtrate", options: [{ type: 1, name: "link" }] };
      await interact(CHANNELS[where], { type: 2, data });
    },
    async types(text, where = "own", { thread, file, again, late = 0 } = {}) {
      const channel = CHANNELS[where];
      const old = late >= HOLD_MS;
      const id = late > 0 && { id: idAt(world.now() - late) };
      if (way === "command") {
        const options = [
          { type: 3, name: "question", value: text },
          ...(file ? [{ type: 11, name: "file", value: fileOf(file).id }] : []),
        ];
        const resolved = file && { attachments: { [fileOf(file).id]: fileOf(file) } };
        const data = { type: 1, name: "ask", options, ...(resolved && { resolved }) };
        return interact(channel, { type: 2, data, ...id }, undefined, again);
      }
      // The listener lets go of one that is so old. So it is late for the engine alone, whose clock
      // was moved on with the service's and stays where it is.
      if (old) world.pass(-late);
      const own = !old && id;
      const attachments = file ? [fileOf(file)] : [];
      const message =
        where === "own"
          ? server.direct(text, { attachments, ...own })
          : server.message({
              content: `<@${ME}> ${text}`,
              channel_id: thread ?? channel,
              attachments,
              ...own,
            });
      const one = gateway.happen("MESSAGE_CREATE", message);
      last = message;
      if (again) gateway.repeat(one);
      if (where === "own") return channel;
      placeOf.set(thread ?? message.id, channel);
      return thread ?? message.id;
    },
    sees: (where = "own") => lines(where).map(read),
    async presses(label, where = "own") {
      const line = lines(where).findLast(({ buttons }) =>
        buttons.some((one) => one.label === label),
      )!;
      const { id: custom_id } = line.buttons.find((one) => one.label === label)!;
      const parent = placeOf.get(line.channel);
      await interact(
        line.channel,
        {
          type: 3,
          ...(parent && { channel: { id: line.channel, parent_id: parent } }),
          message: { id: line.mine ? "1" : line.id, flags: line.mine ? 64 : 4 },
          data: { component_type: 2, custom_id },
        },
        line,
      );
    },
    ...(way === "written" && {
      deletes: async () => {
        gateway.happen("MESSAGE_DELETE", { id: last.id, channel_id: last.channel_id });
      },
      stops: async (_: string, where: Where = "own") => person.presses("Stop", where),
    }),
    files: () => [...gateway.files, ...discord.files].map(({ name }) => name),
    holdsFiles() {
      let release = () => {};
      const held = new Promise<void>((resolve) => (release = resolve));
      discord.at.served = () => slow(held);
      return () => {
        discord.at.served = () => new Response("hello");
        release();
      };
    },
  };
  return told(ends, person);
}
