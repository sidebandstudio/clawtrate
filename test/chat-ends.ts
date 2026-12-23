// Both ends of Slack and Discord together (#4187): the channel service with its listener, and an
// engine on a scripted agent, over real sockets on loopback. Slack and Discord are stand-ins. It is
// here because neither package may depend on the other. A test types and presses as a person does,
// and reads what then stands on that person's screen.
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { connect, createServer as createRelay, type AddressInfo, type Socket } from "node:net";
import { join } from "node:path";
import { expect, onTestFinished, vi } from "vitest";
import { ME } from "../packages/chat-service/test/listener/gateway-stand-in.ts";
import {
  BEA,
  CHANNEL as SERVER_CHANNEL,
  createServer,
  DIRECT as BEAS,
  OTHER_CHANNEL,
} from "../packages/chat-service/test/listener/server.ts";
import { BOT } from "../packages/chat-service/test/stand-ins.ts";
import { ANA } from "../packages/chat-service/test/world.ts";
import { EngineRecord } from "../packages/engine/src/index.ts";
import {
  chatEngine,
  soon,
  type ChatStandIn,
} from "../packages/engine/test/chat-service-stand-in.ts";
import type { ScriptStep } from "../packages/agents/src/index.ts";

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
  /** Uses the app in a place while a link is being made, and reads what it says. */
  chooses(where: Where): Promise<void>;
  /** Types to the app, and gives the thread that is in. `again`: the service sends it twice. */
  types(
    text: string,
    where?: Where,
    more?: { thread?: string; file?: FileIn; again?: boolean },
  ): Promise<string>;
  /** Everything that stands in the place now, their own messages left out. */
  sees(where?: Where): string[];
  /** Presses the newest button of that name. */
  presses(label: string, where?: Where): Promise<void>;
  /** Stop, where the service offers one. */
  stops?(thread: string, where?: Where): Promise<void>;
  /** The files that came out, by name. */
  files(): string[];
  /** Keeps the next file a person sent from arriving. */
  holdsFiles(): () => void;
}

export async function bothEnds() {
  let port = (): number => 0;
  const open = new Set<Socket>();
  // The service has a new port after each start. Its address stays, as a real one's does.
  const relay = createRelay((from) => {
    const to = connect(port(), "127.0.0.1");
    for (const [one, other] of [
      [from, to],
      [to, from],
    ] as const) {
      open.add(one);
      one.on("error", () => other.destroy());
      one.on("close", () => {
        open.delete(one);
        other.destroy();
      });
      one.pipe(other);
    }
  });
  await new Promise<void>((resolve) => relay.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(relay.address() as AddressInfo).port}`;
  const server = await createServer({ origin });
  const { world } = server;
  port = () => world.host.port;
  onTestFinished(async () => {
    await server.close();
    for (const one of open) one.destroy();
    await new Promise((resolve) => relay.close(resolve));
  });

  let engine: Engine;
  const ends = {
    server,
    world,
    get engine() {
      return engine;
    },
    /** What each run was given, and what it says. */
    given: [] as string[],
    answer: (_given: string): string | readonly ScriptStep[] => "The light is on.",
    /** Files the bot hands over in its next runs. */
    hands: {} as Record<string, string>,
    /** The engine starts, or starts again over the same home. */
    async start(home?: string) {
      const subscribed = vi.spyOn(EngineRecord.prototype, "subscribe");
      engine = await chatEngine({ origin } as ChatStandIn, {
        ...(home !== undefined && { home }),
        config: { origin, discordKey: world.discord.publicKey },
        answer: (given) => {
          ends.given.push(given);
          return ends.answer(given);
        },
      });
      const record = subscribed.mock.contexts.at(-1) as EngineRecord;
      subscribed.mockRestore();
      record.subscribe(({ kind, taskId }) => {
        if (kind === "turn.began") setImmediate(() => hand(record, taskId!));
      });
      // It connects once there is a link, or one is being made.
      if (home !== undefined) await soon(() => expect(engine.links()?.reachable).toBe(true));
    },
    async away() {
      await engine.close();
    },
    async link(person: Person, where: Where, botId = "maple", replaces: string | null = null) {
      const { request, placeId } = await person.allows(where);
      const { linkId } = await engine.call<{ linkId: string }>("confirm", {
        request,
        placeId,
        botId,
        replaces,
      });
      await soon(() => expect(engine.links()?.linking).toMatchObject({ step: "linked", linkId }));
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
  await Promise.all([ends.start(), server.ready(server.listen())]);
  return ends;
}
export type Ends = Awaited<ReturnType<typeof bothEnds>>;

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
async function chosen({ engine }: Ends, request: string, placeId: string) {
  const step = { step: "confirm", request, placeId };
  await soon(() => expect(engine.links()?.linking).toMatchObject(step));
  return { request, placeId };
}

export function atSlack(ends: Ends): Person {
  const { world } = ends;
  const { slack } = world;
  const CHANNELS = { own: "D0ANA", channel: "C0GENERAL", other: "C0OTHER" };
  /** Which line an address answers for: Slack gives one with each press. */
  const pressed = new Map<string, Line>();
  let count = 0;
  const stamp = () => `${(world.now() / 1000).toFixed(3)}${String((count += 1)).padStart(3, "0")}`;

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
    return event as typeof event & { thread_ts?: string };
  };

  const person: Person = {
    service: "slack",
    async allows(where) {
      const request = await signsIn(ends, "slack", async (url) => {
        const { there, cookie } = await world.open(url);
        const state = there!.searchParams.get("state")!;
        return (await world.comeBack(state, cookie, world.approve())).code!;
      });
      if (where !== "own") await person.chooses(where);
      return chosen(ends, request, where === "own" ? ANA : CHANNELS[where]);
    },
    async chooses(where) {
      await say(where, "here", {});
      await world.host.settled();
    },
    async types(text, where = "own", { thread, file, again } = {}) {
      const files = file && [
        { id: "F0IN", name: file.name, mimetype: "text/plain", size: file.size },
      ];
      const { ts } = await say(
        where,
        text,
        { ...(thread && { thread_ts: thread }), ...(files && { subtype: "file_share", files }) },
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
  return person;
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
      String(body.content ?? ""),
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

  const person: Person = {
    service: "discord",
    async allows(where) {
      const request = await signsIn(ends, "discord", async (url) => {
        const { there, cookie } = await world.open(url);
        const code = `code-${(count += 1)}`;
        discord.people.set(code, { id: BEA, global_name: "Bea" });
        const state = there!.searchParams.get("state")!;
        const back = await world.get(`/discord/return?${new URLSearchParams({ code, state })}`, {
          cookie,
        });
        return /code=([A-Za-z0-9_-]+)"/.exec(await back.text())![1]!;
      });
      if (where !== "own") await person.chooses(where);
      return chosen(ends, request, where === "own" ? BEA : CHANNELS[where]);
    },
    async chooses(where) {
      const data = { type: 1, name: "clawtrate", options: [{ type: 1, name: "link" }] };
      await interact(CHANNELS[where], { type: 2, data });
    },
    async types(text, where = "own", { thread, file, again } = {}) {
      const channel = CHANNELS[where];
      if (way === "command") {
        const options = [
          { type: 3, name: "question", value: text },
          ...(file ? [{ type: 11, name: "file", value: fileOf(file).id }] : []),
        ];
        const resolved = file && { attachments: { [fileOf(file).id]: fileOf(file) } };
        const data = { type: 1, name: "ask", options, ...(resolved && { resolved }) };
        return interact(channel, { type: 2, data }, undefined, again);
      }
      const attachments = file ? [fileOf(file)] : [];
      const message =
        where === "own"
          ? server.direct(text, { attachments })
          : server.message({
              content: `<@${ME}> ${text}`,
              channel_id: thread ?? channel,
              attachments,
            });
      const one = gateway.happen("MESSAGE_CREATE", message);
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
  return person;
}
