// What waits for the person from Slack and Discord in a chat (#4187): `waits=<scene>` makes the open
// task one that such messages came to, and answers the cards' commands as an engine would, with no
// service behind them. No channel, message or file here is real, and nothing is posted anywhere.
//   reply      an answer waits for a yes in #desk: one file goes with it, and one can't
//   workspace  the same with no file, on a computer that says which workspace #desk is in
//   unnamed    an answer waits, in a Discord channel with no name to say
//   long       a long answer waits
//   first      an answer in the person's own direct messages waits, as an earlier request asked
//   closed     the same, where that request's account can't be allowed any more
//   read       an answer for #desk waits that was written after reading the channel
//   late       a message that got here late waits for a start
//   several    a late message, and two answers: all wait
//   posting    an answer is on its way to #desk
//   posted     it was posted
//   ended      it wasn't, as the person chose
//   expired    Discord stopped waiting for it
//   partly     the same, with only the start of it there
//   uncertain  Slack never said whether it is there
//   failed     #desk is gone, so it isn't there
//   again      Slack was too busy, and it can go again
//   part       only the start of a long one is there, and the rest can go again
//   accounts   nothing waits: the person's own message from Clawtrate, their own from Slack, and one
//              from a Slack account nobody knows
// `clawtrateWaits(step)` in the page has something else happen meanwhile: `posted` from Slack's own
// card, the answer `changed`, or its link `unlinked`. After `refuse`, no press goes through; after
// `hold`, a post is taken and never confirmed.

import {
  openServiceWaits,
  type BridgeCommand,
  type ClawtrateState,
  type PersonShown,
  type ServiceWaitCard,
  type TaskServiceWait,
} from "@clawtrate/core";
import { OPEN_BOT, OPEN_TASK } from "./data.ts";
import { folded, message, turn, type TaskRows } from "./engine-task.ts";
import { ANSWERS, DESK, servicesScene } from "./service-links.ts";

const SCENES = [
  "reply",
  "workspace",
  "unnamed",
  "long",
  "first",
  "closed",
  "read",
  "late",
  "several",
  "posting",
  "posted",
  "ended",
  "expired",
  "partly",
  "uncertain",
  "failed",
  "again",
  "part",
  "accounts",
] as const;
export type WaitsScene = (typeof SCENES)[number];
export const isWaitsScene = (value: string | null): value is WaitsScene =>
  SCENES.some((scene) => scene === value);

const MINUTE = 60_000;
const ASK = "How full are the disks on the rack?";
const ANSWER =
  "The disks on the rack are at 71% after Tuesday's cleanup.\n\nThe next check is on Monday.";
const LONG = [
  "Each disk on the rack, the fullest first:",
  ...Array.from({ length: 24 }, (_, at) => `- Disk ${at + 1}: ${88 - at * 2}% full`),
  "The next check is on Monday.",
].join("\n");
const FILES = [
  { id: "file-1", name: "disks.csv", stays: false },
  { id: "file-2", name: "rack-plan.key", stays: true },
];

type Reply = NonNullable<ServiceWaitCard["reply"]>;
/** One message of the chat, asked `ago` minutes before now, and what waits or became of it. */
type Row = Partial<
  Pick<ServiceWaitCard, "stands" | "service" | "place" | "workspace" | "read" | "readFirst">
> & {
  ask?: string;
  ago?: number;
  reply?: Partial<Reply>;
  /** With a team, who sent it: only the message and its answer, and nothing waits. */
  from?: PersonShown;
  /** It was sent from Clawtrate. */
  here?: true;
};

const ROWS: Record<WaitsScene, Row[]> = {
  reply: [{ reply: { files: FILES } }],
  workspace: [{ workspace: "Harbour Press" }],
  unnamed: [{ service: "discord", place: null }],
  long: [{ reply: { text: LONG } }],
  first: [{ place: null, readFirst: { accounts: ["desk@example.com"], canAllow: true } }],
  closed: [{ place: null, readFirst: { accounts: ["desk@example.com"], canAllow: false } }],
  read: [{ read: "channel" }],
  late: [{ stands: "start", ago: 210 }],
  several: [
    { stands: "start", ago: 210, ask: "Is the cleanup done?" },
    { ago: 20 },
    { ask: "When is the next check?", reply: { text: "On Monday." } },
  ],
  posting: [{ stands: "posting" }],
  posted: [{ stands: "posted" }],
  ended: [{ stands: "ended" }],
  expired: [{ stands: "expired", service: "discord", place: null }],
  partly: [{ stands: "expired", service: "discord", reply: { part: true } }],
  uncertain: [{ stands: "uncertain" }],
  failed: [{ stands: "failed", reply: { why: "place-gone" } }],
  again: [{ stands: "failed", reply: { why: "slow-down", again: true } }],
  part: [{ stands: "failed", reply: { text: LONG, why: "slow-down", again: true, part: true } }],
  accounts: [
    { ago: 12, from: { owner: true, you: true }, here: true },
    {
      ago: 8,
      from: { owner: true, you: true },
      ask: "When is the next check?",
      reply: { text: "On Monday." },
    },
    {
      from: { unknown: true },
      ask: "Who looks after the rack?",
      reply: { text: "The desk does." },
    },
  ],
};

let cards: ServiceWaitCard[] = [];
let presses: "taken" | "refused" | "held" = "taken";

const told = (): TaskServiceWait[] =>
  cards.flatMap(({ at, channel, place, seq, service, stands, workspace }) =>
    stands === "start" || stands === "post" || stands === "posting"
      ? [
          {
            ...{ seq, stands, service, place, at },
            ...(workspace && { workspace }),
            ...(channel && { channel }),
          },
        ]
      : [],
  );

/** The task list as the engine would tell it now. */
const withWaits = (state: ClawtrateState): ClawtrateState => {
  const serviceWaits = told();
  return {
    ...state,
    tasksByBot: {
      ...state.tasksByBot,
      [OPEN_BOT]: state.tasksByBot[OPEN_BOT]!.map((task) => {
        if (task.key !== OPEN_TASK) return task;
        const { serviceWaits: _before, ...rest } = task;
        return serviceWaits.length > 0 ? { ...rest, serviceWaits } : rest;
      }),
    },
  };
};

export function waitsScene(scene: WaitsScene, state: ClawtrateState, now: number): ClawtrateState {
  const messages: NonNullable<TaskRows["messages"]> = [];
  const turns: NonNullable<TaskRows["turns"]> = [];
  const source =
    scene === "unnamed" || scene === "expired"
      ? ANSWERS.rota
      : scene === "first" || scene === "closed"
        ? ANSWERS.slack
        : DESK;
  const link = { ...source, botId: OPEN_BOT };
  cards = ROWS[scene].flatMap((row, index): ServiceWaitCard[] => {
    const { ago = 5, ask = ASK, place = "#desk", reply, service = "slack", stands = "post" } = row;
    const { from, here, read, readFirst, workspace } = row;
    const seq = index + 1;
    const [messageId, turnId] = [`asked-${seq}`, `turn-${seq}`];
    const sentAt = now - ago * MINUTE;
    const text = reply?.text ?? ANSWER;
    const ordinal = messages.length + 1;
    messages.push(
      message({
        id: messageId,
        role: "person",
        text: ask,
        createdAt: sentAt,
        ordinal,
        ...(!here && { via: service }),
        ...(from && { from }),
      }),
    );
    if (stands !== "start") {
      const [createdAt, endedAt] = [sentAt, sentAt + MINUTE];
      turns.push(
        turn({ id: turnId, messageId, createdAt, status: "finished", canSteer: false, endedAt }),
      );
      messages.push(
        message({
          id: `answer-${seq}`,
          role: "bot",
          text,
          turnId,
          createdAt: endedAt,
          ordinal: ordinal + 1,
        }),
      );
    }
    if (from) return [];
    const card = {
      seq,
      stands,
      service,
      place,
      ...(workspace && { workspace }),
      at: stands === "start" ? sentAt + 21 * MINUTE : sentAt,
      sentAt,
      messageId,
      turnId: stands === "start" ? null : turnId,
      ...(stands === "post" && !link.direct && { link, channel: { linkedAt: link.linkedAt } }),
      ...(readFirst && { direct: true as const, readFirst }),
      ...(read && { read }),
      ...(stands !== "start" && {
        reply: {
          files: [],
          digest: `digest-${seq}`,
          part: false,
          why: null,
          again: false,
          ...reply,
          text,
        },
      }),
    };
    return [card];
  });
  const linked = servicesScene("answers", state);
  return withWaits({
    ...linked,
    serviceLinks: { ...linked.serviceLinks!, links: [link] },
    transcripts: {
      ...state.transcripts,
      [OPEN_TASK]: {
        ...state.transcripts[OPEN_TASK]!,
        ...folded(OPEN_TASK, OPEN_BOT, { messages, turns }, now),
      },
    },
  });
}

const change = (seq: number, stands: ServiceWaitCard["stands"], reply: Partial<Reply> = {}) => {
  cards = cards.map((card) =>
    card.seq === seq
      ? { ...card, stands, ...(card.reply && { reply: { ...card.reply, ...reply } }) }
      : card,
  );
};

/** What happens without a press in this window. */
export function waitsStep(
  step: "posted" | "changed" | "unlinked" | "refuse" | "hold",
  state: ClawtrateState,
): ClawtrateState {
  const first = cards[0];
  if (step === "refuse" || step === "hold") presses = step === "refuse" ? "refused" : "held";
  if (step === "posted" && first) change(first.seq, "posted");
  if (step === "changed" && first)
    change(first.seq, "post", { text: "The disks on the rack are at 74%.", digest: "digest-new" });
  if (step === "unlinked") cards = [];
  const { serviceLinks } = state;
  return withWaits(
    step === "unlinked" && serviceLinks
      ? { ...state, serviceLinks: { ...serviceLinks, links: [] } }
      : state,
  );
}

/** The cards' commands, answered as the engine does: one post for one yes to these very words. */
export function waitsCommand(
  command: BridgeCommand,
  get: () => ClawtrateState,
  set: (state: ClawtrateState) => void,
): Promise<unknown> | undefined {
  if (command.type === "readServiceWaits")
    return Promise.resolve(command.key === OPEN_TASK ? cards : []);
  if (command.type !== "decideServiceWait") return undefined;
  const { decision, digest, seq } = command;
  const card = cards.find((each) => each.seq === seq);
  const open = openServiceWaits({ serviceWaits: told() }).some((each) => each.seq === seq);
  if (!card || presses === "refused" || !(open || (decision === "again" && card.reply?.again)))
    return Promise.reject(new Error("This was already settled."));
  if (decision === "post" && digest !== card.reply?.digest)
    return Promise.reject(new Error("The answer has changed. Look at it again."));
  if (decision === "answer" || (decision === "dismiss" && card.stands === "start"))
    cards = cards.filter((each) => each !== card);
  else if (decision === "dismiss") change(seq, "ended");
  else change(seq, presses === "held" ? "posting" : "posted", { again: false });
  set(withWaits(get()));
  return Promise.resolve();
}
