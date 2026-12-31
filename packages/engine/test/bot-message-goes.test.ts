// What goes to another bot with a message a bot asks to send it (#6674): the card lists the message,
// each file and how much of a bot team's open chat, and a yes sends that and nothing else. Whole
// engines with a scripted agent: what the helper is given is what its program was handed.
import { mkdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { type AgentAdapter, ScriptedAgent, type ScriptStep } from "@clawtrate/agents";
import { describe, expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { startEngine } from "../src/index.ts";
import { HANDOFF_MESSAGE_CHARS } from "../src/turns/handoff.ts";
import { owner, SECRET, type Frame } from "./socket.ts";

const REFERENCE = "ORDER-7731";
const QUESTION = `Count the shortage. Our reference is ${REFERENCE}.`;
const MESSAGE = "Kiwi: 23 in stock, 93 needed. How many are missing?";
const FILE = "stock.csv";

/**
 * The team Homes, led by Pip, who asks before changes, with June and Otto; Kai isn't in it. In its
 * chat, after what was said `before`, Pip messages `to`. With `first`, Pip messages that bot before
 * it, whose run answers with that only once `release` is called.
 */
async function team(
  route: "open" | "lead",
  {
    to = "June",
    files = [] as string[],
    before = [] as string[],
    first = undefined as { bot: string; answers: string } | undefined,
    /** An app from before a card listed its files is sent them, and all else, in the prompt. */
    older = false,
  } = {},
) {
  const home = join(tempDir("engine-goes-"), "home");
  /** Everything each bot's program was handed with its turns. */
  const given: Record<string, string[]> = {};
  const call: ScriptStep = {
    ...{ type: "tool", id: "one", tool: "message_bot" },
    input: { bot: to, message: MESSAGE, ...(files.length > 0 && { files }) },
  };
  const ahead: ScriptStep[] = first
    ? [
        {
          ...{ type: "tool", id: "zero", tool: "message_bot" },
          input: { bot: first.bot, message: "Look" },
        },
      ]
    : [];
  const scripts: Record<string, ScriptStep[][]> = {
    pip: [...before.map((): ScriptStep[] => []), [...ahead, call]],
    ...(first && { [first.bot.toLowerCase()]: [[{ type: "say", pieces: [first.answers] }]] }),
  };
  const held = Promise.withResolvers<void>();
  const adapter: AgentAdapter = {
    kind: "scripted",
    capabilities: () => new ScriptedAgent({ turns: [] }).capabilities(),
    async openSession(input) {
      const bot = basename(input.cwd);
      const turns: ScriptStep[][] = [];
      const session = await new ScriptedAgent({ turns }).openSession(input);
      return {
        subscribe: (listener) => session.subscribe(listener),
        startTurn: async (turn) => {
          if (bot === first?.bot.toLowerCase()) await held.promise;
          (given[bot] ??= []).push(`${turn.context ?? ""}\n${turn.text}`);
          turns.push(scripts[bot]?.shift() ?? []);
          return session.startTurn(turn);
        },
        steerTurn: (steer) => session.steerTurn(steer),
        interruptTurn: () => session.interruptTurn(),
        respond: (request) => session.respond(request),
        close: () => session.close(),
      };
    },
  };
  const engine = await startEngine({
    ...{ home, ownerSecret: SECRET, env: {} },
    agents: new Map([["codex", adapter]]),
  });
  onTestFinished(() => engine.close());
  const peer = await owner(engine.port);
  const frames: Frame[] = [];
  const until = async (match: (frame: Frame) => boolean): Promise<Frame> => {
    for (;;) {
      const known = frames.find(match);
      if (known !== undefined) return known;
      frames.push(await peer.next());
    }
  };
  let ids = 0;
  /** What the command made first; nothing for one that makes nothing. */
  const command = async (kind: string, payload: Frame): Promise<string> => {
    const id = `c-${++ids}`;
    peer.send({ t: "command", id, kind, payload });
    const answer = await until((frame) => frame.t === "result" && frame.id === id);
    expect(answer, kind).toMatchObject({ ok: true });
    return ((answer.made ?? []) as string[])[0] ?? "";
  };
  const happened = async (kind: string, match: (payload: Frame) => boolean = () => true) => {
    const has = (event: Frame) => event.kind === kind && match(event.payload as Frame);
    const frame = await until(
      (each) => each.t === "task.events" && (each.events as Frame[]).some(has),
    );
    return (frame.events as Frame[]).find(has)!.payload as Frame;
  };
  if (!older)
    peer.send({ t: "call", id: "u", kind: "connection.understands", payload: { files: true } });
  peer.send({ t: "follow", stream: "shell" });
  for (const name of ["Pip", "June", "Otto", "Kai"]) {
    const permissions = name === "Pip" ? "ask" : "full";
    const botId = await command("bot.create", { name, job: "", agent: "codex", permissions });
    await until(
      (frame) =>
        frame.t === "shell" &&
        (frame.bots as Frame[]).some((each) => each.id === botId && each.status === "ready"),
    );
  }
  mkdirSync(join(home, "bots", "pip"), { recursive: true });
  for (const name of files) writeFileSync(join(home, "bots", "pip", name), "item,stock\nkiwi,23\n");
  const teamId = await command("botTeam.create", {
    ...{ name: "Homes", goal: null, leadBotId: "pip", route },
    members: ["pip", "june", "otto"].map((botId) => ({ botId, role: "" })),
  });
  const chat = await command("botTeam.chat", { teamId });
  peer.send({ t: "follow", stream: "task", taskId: chat });
  const says = async (text: string) => {
    const messageId = await command("message.send", { taskId: chat, text });
    return happened("message.sent", (each) => each.messageId === messageId);
  };
  for (const text of before) {
    const sent = await says(text);
    await happened("turn.ended", (each) => each.turnId === sent.startsTurn);
  }
  const asked = await says(QUESTION);
  const open = (last?: Frame) =>
    happened(
      "request.changed",
      (each) => each.status === "open" && each.requestId !== last?.requestId,
    );
  const reply = ({ turnId, requestId }: Frame, optionId: string) =>
    command("request.answer", { turnId, requestId, answer: { optionId } });
  let card = await open();
  if (first) {
    await reply(card, "allow_once");
    card = await open(card);
  }
  const answer = async (optionId: string) => {
    await reply(card, optionId);
    await happened("turn.ended", (each) => each.turnId === asked.startsTurn);
  };
  /** What the chat says in Clawtrate's own words, as far as it was read. */
  const notes = () =>
    frames
      .filter((frame) => frame.t === "task.events")
      .flatMap((frame) => frame.events as Frame[])
      .filter(
        ({ kind, payload }) => kind === "message.sent" && (payload as Frame).role === "system",
      )
      .map(({ payload }) => (payload as Frame).text);
  /** What the helper's program was handed, once its run began. */
  const got = async (bot = to.toLowerCase()) => {
    await expect.poll(() => given[bot]?.length ?? 0, { timeout: 10_000 }).toBe(1);
    return given[bot]![0]!;
  };
  return { card, given, happened, release: held.resolve, answer, got, notes };
}

/** More than goes with one message. */
const LONG = Array.from({ length: 8 }, (_, n) => `Note ${n}. `.padEnd(HANDOFF_MESSAGE_CHARS, "x"));

const FILES = [
  ["no file", []],
  ["a file", [FILE]],
] as const;

describe("#6674: before a bot's message goes to another bot, the card lists all that goes with it", () => {
  it.each(FILES)(
    "#6674: from a team's open chat with %s, it says the conversation goes too, and the helper gets it",
    async (_, files) => {
      const e = await team("open", { files: [...files] });
      expect(e.card).toMatchObject({
        prompt: files.length
          ? `Message June with 1 file and the conversation so far: ${MESSAGE}`
          : `Message June with the conversation so far: ${MESSAGE}`,
        toBot: { chat: { messages: 1 } },
      });
      expect((e.card.toBot as Frame).chat).not.toHaveProperty("part");
      expect(e.card.files ?? []).toMatchObject(files.map((name) => ({ name })));
      // Nothing goes before the yes.
      expect(e.given.june).toBeUndefined();
      await e.answer("allow_once");
      const got = await e.got();
      expect(got).toContain(MESSAGE);
      expect(got).toContain(REFERENCE);
      for (const name of files) expect(got).toContain(name);
    },
  );

  it.each(FILES)(
    "#6674: through the lead with %s, no conversation is listed and none goes",
    async (_, files) => {
      const e = await team("lead", { files: [...files] });
      expect(e.card.prompt).toBe(`Message June${files.length ? " with 1 file" : ""}: ${MESSAGE}`);
      expect(e.card.toBot).toEqual({});
      await e.answer("allow_once");
      const got = await e.got();
      expect(got).toContain(MESSAGE);
      expect(got).not.toContain(REFERENCE);
    },
  );

  it("#6674: an app from before the list is told of the file and the conversation in the card's words", async () => {
    const e = await team("open", { files: [FILE], older: true });
    expect(e.card.prompt).toBe(
      `Files to send: "${FILE}" (1 KB). Message June with 1 file and the conversation so far: ${MESSAGE}`,
    );
    expect(e.card.options).toMatchObject([{ id: "allow_once" }, { id: "decline" }]);
  });

  it("#6674: a bot outside the team is given none of the open chat, the card lists none and the chat says why", async () => {
    const e = await team("open", { to: "Kai" });
    expect(e.card).toMatchObject({ prompt: `Message Kai: ${MESSAGE}`, toBot: {} });
    await e.answer("allow_once");
    expect(await e.got()).not.toContain(REFERENCE);
    expect(e.notes()).toEqual([
      "Kai wasn't given what was said here: Kai isn't one of the bots this chat began with.",
    ]);
  });

  it.each(["open", "lead"] as const)(
    "#6674: a no delivers nothing, neither the message, the file nor the chat (%s)",
    async (route) => {
      const e = await team(route, { files: [FILE] });
      await e.answer("decline");
      expect(e.given.june).toBeUndefined();
    },
  );

  it("#6674: what is said while the card waits doesn't go with the yes to it", async () => {
    // Otto answers in the chat once the card for June is up: the person hasn't seen that listed.
    const e = await team("open", { first: { bot: "Otto", answers: "LATE-4410 is reserved." } });
    expect(e.card.toBot).toEqual({ chat: { messages: 1 } });
    e.release();
    await e.happened("message.sent", (each) => String(each.text).includes("LATE-4410"));
    await e.answer("allow_once");
    const got = await e.got();
    expect(got).toContain(REFERENCE);
    expect(got).not.toContain("LATE-4410");
    expect(got).toContain("What you have of the chat here stops at what they were shown.");
  });

  it("#6674: with a message too long to go whole, the conversation is said to go in part", async () => {
    // Each of its lines is quoted, which takes room too: it is cut though it fits as it was typed.
    const long = `${"Note 0. ".padEnd(HANDOFF_MESSAGE_CHARS - 13, "x")}\nGate END-9`;
    expect(long.length).toBeLessThan(HANDOFF_MESSAGE_CHARS);
    const e = await team("open", { before: [long] });
    expect(e.card.toBot).toEqual({ chat: { messages: 2, part: true } });
    await e.answer("allow_once");
    const got = await e.got();
    expect(got).toContain("> Note 0.");
    expect(got).not.toContain("END-9");
  });

  it("#6674: a chat too long to go whole is said to go in part, on the card and to the helper", async () => {
    const e = await team("open", { before: LONG });
    const { messages, part } = (e.card.toBot as Frame).chat as Frame;
    expect(part).toBe(true);
    expect(e.card.prompt).toBe(`Message June with part of the conversation so far: ${MESSAGE}`);
    await e.answer("allow_once");
    const got = await e.got();
    expect(got.match(/^> (?:Note \d|Count)/gmu)).toHaveLength(Number(messages));
    expect(got).not.toContain("Note 0.");
    // The question is the ninth.
    expect(got).toContain(`${9 - Number(messages)} earlier messages are left out here.`);
  });

  it("#6674: what is said while the card waits isn't among the messages the helper is told are left out", async () => {
    const first = { bot: "Otto", answers: "LATE-4410 is reserved." };
    const e = await team("open", { before: LONG, first });
    const { messages } = (e.card.toBot as Frame).chat as Frame;
    e.release();
    await e.happened("message.sent", (each) => String(each.text).includes("LATE-4410"));
    await e.answer("allow_once");
    const got = await e.got();
    expect(got).not.toContain("LATE-4410");
    expect(got.match(/^> (?:Note \d|Count)/gmu)).toHaveLength(Number(messages));
    expect(got).toContain(`${9 - Number(messages)} earlier messages are left out here.`);
  });
});
