// Where a settled approval or question stands beside a message that waited (#6307): its card stays
// where it was asked, above a message told to the run after it. A real engine in this process with a
// scripted agent, its transcript through the client, and the cards through `placeCards`.
import type { ScriptStep } from "@clawtrate/agents";
import type { Transcript } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { bot, connected, engine, peer, until, type Peer } from "../../engine-client/test/engine.ts";
import { RETRY_MAX_MS } from "../../engine-client/src/index.ts";
import { placeCards } from "../src/cards/placement.ts";

const say = (text: string): ScriptStep => ({ type: "say", pieces: [text] });

/** The chat's rows as they are drawn: each item's words, and each card where it stands. */
function rows(transcript: Transcript): string[] {
  const { runs, approvals, questions, items, interSession } = transcript;
  const { afterItem, trailing } = placeCards(
    { runs, approvals, questions, items, interSession },
    { botMessages: [], mcpCalls: [], incoming: [] },
    [],
    [],
    { inTime: true },
  );
  return [
    ...items.flatMap((item) => [
      item.blocks.flatMap((block) => (block.kind === "text" ? [block.text] : [])).join(),
      ...(afterItem.get(item.id) ?? []).map(({ kind }) => `[${kind}]`),
    ]),
    ...trailing.map(({ kind }) => `[${kind}] at the end`),
  ];
}

const chatOf = ({ client }: Peer, key: string, is: (transcript: Transcript) => boolean) =>
  until(client, ({ transcripts }) => {
    const transcript = transcripts[key];
    return transcript?.status === "ready" && is(transcript) && transcript;
  });
const has = (text: string) => (transcript: Transcript) => rows(transcript).includes(text);
const over = (transcript: Transcript) =>
  transcript.outbox.length === 0 && transcript.runs.every((run) => run.state === "completed");

async function opened(address: string, key: string, afresh = false): Promise<Peer> {
  const device = await peer(address, {
    // As after too long away: the engine answers with a snapshot, not with what happened since.
    rewrite: (frame) => void (afresh && frame.t === "follow" && delete frame.after),
  });
  await connected(device.client);
  await device.apply({ type: "openSession", key });
  return device;
}

type Kind = "approval" | "question";
const asks = (kind: Kind): ScriptStep => ({
  type: "ask",
  id: "ask",
  kind,
  prompt: "Which bed?",
  options:
    kind === "question"
      ? [{ id: "north", label: "North" }]
      : [
          { id: "approved", label: "Allow" },
          { id: "denied", label: "Decline" },
        ],
});

/** Settles the open card once it is there, `later` than it was asked. */
async function settle(me: Peer, key: string, kind: Kind, later: () => void) {
  const open = ({ approvals, questions }: Transcript) =>
    [...approvals, ...questions].some(({ status }) => status === "pending");
  const { approvals, questions } = await chatOf(me, key, open);
  later();
  if (kind === "approval")
    await me.apply({
      type: "resolveApproval",
      key,
      approvalId: approvals[0]!.id,
      decision: "allow-once",
      expiresInDays: null,
    });
  else {
    await me.apply({
      type: "answerQuestion",
      key,
      questionId: questions[0]!.id,
      answers: { answer: [{ option: 0 }] },
    });
  }
  await chatOf(me, key, (transcript) => !open(transcript));
}

type Scene = {
  /** What the bot does once One waits, up to the tell, and what it does after it. */
  before: ScriptStep[];
  after: ScriptStep[];
  /** The rows from there on, `card` the card with its answer. */
  rows: (card: string[]) => string[];
  /** The bot says nothing before One waits, so nothing in the run stands below it. */
  silent?: true;
};
const HEED: ScriptStep = { type: "heed", saying: "Told: " };
const scenes = (kind: Kind): [string, Scene][] => [
  [
    "settled just before it, stands above it",
    { before: [asks(kind)], after: [HEED], rows: (card) => [...card, "One", "Told: One"] },
  ],
  [
    "settled before words that came before it, stands above both",
    {
      before: [asks(kind), say("Digging")],
      after: [HEED],
      rows: (card) => [...card, "Digging", "One", "Told: One"],
    },
  ],
  [
    "settled in a run that had said nothing, stands above it",
    {
      before: [asks(kind)],
      after: [HEED],
      rows: (card) => [...card, "One", "Told: One"],
      silent: true,
    },
  ],
  [
    "asked after it, stands between it and its answer",
    { before: [], after: [asks(kind), HEED], rows: (card) => ["One", ...card, "Told: One"] },
  ],
  [
    "asked after its answer, stands below that",
    { before: [], after: [HEED, asks(kind)], rows: (card) => ["One", "Told: One", ...card] },
  ],
];

describe.each<Kind>(["approval", "question"])(
  "the card of a settled %s beside a told message",
  (kind) => {
    it.each(scenes(kind))(
      "#6307: %s, live, on a device that comes back and opened again",
      async (_, scene) => {
        const gates = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
        let slept = 0;
        const pause: ScriptStep = { type: "pause", ms: 1 };
        const looking = scene.silent ? [] : [say("Looking")];
        const e = await engine([[...looking, pause, ...scene.before, pause, ...scene.after]], {
          agent: {
            capabilities: { canSteer: true },
            clock: { sleep: () => gates[slept++]!.promise },
          },
        });
        const later = () => e.clock.advance(1_000);
        const me = await peer(e.address);
        const botId = await bot(me);
        const { key } = await me.apply({ type: "createTask", botId, text: "Start", label: "Plan" });
        await chatOf(
          me,
          key,
          scene.silent ? ({ runs }) => runs[0]?.state === "running" : has("Looking"),
        );
        later();
        const sent = await me.client.command("message.send", {
          taskId: key,
          text: "One",
          queue: true,
        });
        const away = [await opened(e.address, key), await opened(e.address, key, true)];
        for (const device of away) await chatOf(device, key, ({ outbox }) => outbox.length === 1);
        later();

        gates[0]!.resolve();
        const asked = scene.before.length > 0;
        if (asked) await settle(me, key, kind, later);
        if (scene.before.length > 1) await chatOf(me, key, has("Digging"));
        later();
        for (const { client, sockets } of away) {
          sockets.at(-1)!.socket.terminate();
          await until(client, ({ connection }) => connection.status === "reconnecting");
        }
        await me.apply({ type: "sendQueuedNow", key, messageId: sent.made[0]! });
        await chatOf(me, key, ({ items }) =>
          items.some((item) => item.steered && !item.steerWaiting),
        );
        later();
        gates[1]!.resolve();
        if (!asked) await settle(me, key, kind, later);

        const whole = (transcript: Transcript) => over(transcript) && has("Told: One")(transcript);
        const card = [`[${kind}]`, ...(kind === "question" ? ["North"] : [])];
        const order = ["Start", ...(scene.silent ? [] : ["Looking"]), ...scene.rows(card)];
        const live = await chatOf(me, key, whole);
        expect(rows(live)).toEqual(order);
        // It shows when it was written, and stands where the bot was given it.
        const one = live.items.find(({ steered }) => steered)!;
        if (asked) expect(one.wentAt).toBeGreaterThan(one.timestamp!);
        for (const device of away) {
          device.clock.advance(RETRY_MAX_MS);
          expect(rows(await chatOf(device, key, whole))).toEqual(order);
        }
        const again = await chatOf(await opened(e.address, key), key, whole);
        expect(rows(again)).toEqual(order);
        expect(again.items).toEqual(live.items);
      },
    );
  },
);

it("#6307: while the bot hasn't been given the told message, the settled card stays above it", async () => {
  const gate = Promise.withResolvers<void>();
  const steer = Promise.withResolvers<void>();
  const e = await engine(
    [[say("Looking"), asks("approval"), say("Digging"), { type: "pause", ms: 1 }, HEED]],
    {
      agent: { capabilities: { canSteer: true }, clock: { sleep: () => gate.promise } },
    },
  );
  const me = await peer(e.address);
  const botId = await bot(me);
  const { key } = await me.apply({ type: "createTask", botId, text: "Start", label: "Plan" });
  await chatOf(me, key, has("Looking"));
  const sent = await me.client.command("message.send", { taskId: key, text: "One", queue: true });
  await settle(me, key, "approval", () => e.clock.advance(1_000));
  await chatOf(me, key, has("Digging"));
  e.clock.advance(1_000);
  // Told, and the word that the bot has it is still on its way.
  const isHanded = (frame: Record<string, unknown>) =>
    frame.t === "task.events" &&
    (frame.events as { kind: string }[]).some(({ kind }) => kind === "message.handed");
  me.hold.when = isHanded;
  me.hold.onHeld = steer.resolve;
  await me.apply({ type: "sendQueuedNow", key, messageId: sent.made[0]! });
  await steer.promise;
  const waits = await chatOf(me, key, ({ items }) =>
    items.some(({ steerWaiting }) => steerWaiting),
  );
  expect(rows(waits)).toEqual(["Start", "Looking", "[approval]", "Digging", "One"]);
  // As the engine sends it to a device that opens the chat by then: it doesn't say when it was told.
  const opens = await peer(e.address, {
    reshape(frame) {
      if (frame.t !== "task.snapshot") return;
      for (const message of frame.messages as Record<string, unknown>[]) {
        if (message.status !== "steered") continue;
        message.handed = false;
        delete message.handedAt;
      }
    },
  });
  await connected(opens.client);
  await opens.apply({ type: "openSession", key });
  expect(rows(await chatOf(opens, key, has("One")))).toEqual(rows(waits));
  me.hold.when = null;
  for (const { deliver } of me.hold.frames) deliver();
  gate.resolve();
  const whole = (transcript: Transcript) => over(transcript) && has("Told: One")(transcript);
  expect(rows(await chatOf(me, key, whole))).toEqual([
    "Start",
    "Looking",
    "[approval]",
    "Digging",
    "One",
    "Told: One",
  ]);
});
