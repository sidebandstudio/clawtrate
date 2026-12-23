// A picture a bot made, in the conversation (F-535), and your pictures (#451, #469). Each scene is
// the task's events as the engine stores them, folded as the app folds them (`applyEvents`,
// `transcriptOf`). The looked-at scenes (F-682) are the gateway's history: only the gateway marks a
// picture the bot only looked at, so they go through core's gateway mapping and open on it.

import {
  mapHistory,
  RawTable,
  runsFromHistory,
  type ChatPictureRead,
  type PicturePiece,
  type SentPictureRead,
  type ClawtrateState,
  type EngineContext,
  type Transcript,
} from "@clawtrate/core";
import { applyEvents, fromSnapshot, transcriptOf } from "@clawtrate/engine-client/fold";
import type { TaskFile } from "@clawtrate/engine/wire";
import {
  bigPicture,
  BIG_PICTURE_SIZES,
} from "../../../../packages/core/test/big-picture-fixture.ts";
import { OPEN_TASK } from "./data.ts";
import { drawnTable } from "./drawn-table.ts";

export const PICTURE_SCENES = [
  "pictures",
  "pictures-failed",
  "pictures-message",
  "pictures-sent",
  "pictures-sent-back",
  "pictures-looked",
  "pictures-looked-odd",
  "pictures-drawn",
  "pictures-big",
  "pictures-huge",
] as const;
export type PictureScene = (typeof PICTURE_SCENES)[number];

export const isPictureScene = (value: string): value is PictureScene =>
  (PICTURE_SCENES as readonly string[]).includes(value);

/** The stand-in image provider's 256 × 256 PNG. */
const PICTURE =
  "iVBORw0KGgoAAAANSUhEUgAAAQAAAAEACAIAAADTED8xAAADPklEQVR42u3dQQ3CQABFwXWCAByQJhxxQQVUDHbQhQJOXAkcSMm+SZ6Bdv8c2x2H0yplG16BAJAAkACQAJAAkACQAJAAkACQAJAAkACQAJAAkACQAJAAkACQAJAAkACQAJAAkACQAJAAkACQAJAAkACQAJAAkACQAJAAkACQAJAAkACQAJAAkACQAJAAkACQANC7Hvfl8wBQcfezSgDA9JeyBABMP80AANNPGwDA+tMMADD9tAEArD9tAADrTxsAwPrTBgCw/rQBAKw/bQAAANIGALB+AGT9VQMAAJA2AID1AyAAqgYAsH4ABAAAAiBoAADrB0AAACAAggYAAAAAWT8AAgAAAQCAAABAAAAgAAAQAAAIAAAEAAACAAABAIAYAEAAACAAfA8gAAAQAwAIAH+FEAMACAC/RhQAAKhu4D9fGgAMACAA3BAjBlySJwYAEAPuCRYAbooXAzOvHwAM0usHgIH0+gFgoDt9ADCorx8ABrrTB4CE9PQB0JrdPQD6GsOUTw2A0gEgACQAJAAkACQAJAAkACQAJAAkACQAJAAkACQAJAAkACQAJAAkACQA9u18236U9QAQmjsSAFg8DwAYPQwA2D0MABg9CQCYPgkA2D0GANg9CQCYPgYAmD4GAJg+BgCYPgYAmD4GaQAmi0EXgKViEAVgnQxEARglBl0AtshAFIAJYtAFYHkMRAEYHAZdAHbGQBeAhTEQBWBYGHQB2BMDXQCWxEAXgA0x0AVgPRh0ARgNA1EAtsJAF4CVMNAFYB8MdAFYBgNdADbBQBeANTAAgBhIAjACBroAHL+6AJy9ggaG9atsYFi/ygaGk1bZAABKGwBAAEhVAwAobQAApQ0AIACkqgEAlDYAgACQqgYAUNoAAAJAqhoAQGkDAAgAqWoAAAEgVQ0AIACkqgEABIBUNQCAAJCqBgAQAFLVAAACQAJAChoAQABIVQMACAApC+B4vUjZABAAEgASABIAEgASABIAEgASABIAEgASABIAEgASABIAEgASABIAEgASABIAEgASABIAEgASABIAEgASABIAEgASABIAEgASABIAEgASABIAEgASABIAEgASABIAEgASABIA0qsn3zGYR7Xdo9MAAAAASUVORK5CYII=";
const PICTURE_BYTES = 887;
const TASK = "tool:image_generate:9b21401e-321f-48bb-a101-c2db7c0d78e9";
const SECOND = 1000;

/** One of the task's events as the engine stores it: its kind, when it happened, and what it says. */
type TaskEvent = [kind: string, at: number, payload: Record<string, unknown>];

const asked = (
  id: string,
  at: number,
  ordinal: number,
  text: string,
  turn: string | null,
  files: TaskFile[] = [],
): TaskEvent => [
  "message.sent",
  at,
  { messageId: id, role: "person", text, ordinal, files, ...(turn && { startsTurn: turn }) },
];
const began = (turn: string, at: number): TaskEvent => [
  "turn.began",
  at,
  { turnId: turn, canSteer: false },
];
const ended = (turn: string, at: number): TaskEvent => [
  "turn.ended",
  at,
  { turnId: turn, status: "finished" },
];
const said = (turn: string, id: string, at: number, ordinal: number, text: string): TaskEvent => [
  "bot.message",
  at,
  { messageId: id, turnId: turn, text, status: "whole", ordinal },
];
const handed = (
  turn: string,
  id: string,
  at: number,
  ordinal: number,
  text: string,
  file: TaskFile,
): TaskEvent => ["file.sent", at, { messageId: id, turnId: turn, text, ordinal, file }];
const worked = (
  turn: string,
  id: string,
  at: number,
  kind: string,
  title: string,
  detail: string,
): TaskEvent => [
  "item.changed",
  at,
  { turnId: turn, itemId: id, kind, status: "completed", title, detail },
];
/** A person's message and the turn it started, which said `reply`. */
const exchange = (
  turn: string,
  at: number,
  ordinal: number,
  ask: { id: string; text: string; files?: TaskFile[] },
  reply: string,
  repliedAt: number,
): TaskEvent[] => [
  asked(ask.id, at, ordinal, ask.text, turn, ask.files),
  began(turn, at),
  said(turn, `${turn}-reply`, repliedAt, ordinal + 1, reply),
  ended(turn, repliedAt),
];
const png = (id: string, name: string, size: number): TaskFile => ({
  id,
  name,
  type: "image/png",
  size,
});

/** The fixture's open task, its events folded on the engine's snapshot of it before any. */
function engineTranscript(events: TaskEvent[], start: number, now: number): Transcript {
  const empty = fromSnapshot({
    t: "task.snapshot",
    taskId: OPEN_TASK,
    sequence: 0,
    task: {
      id: OPEN_TASK,
      botId: "otto",
      title: "Disk almost full on the media box",
      status: "idle",
      waitingFor: null,
      agentSessionId: null,
      agentSubscription: null,
      titleSource: "first-message",
      pinned: false,
      unread: false,
      archivedAt: null,
      startedBy: null,
      isMain: false,
      model: null,
      effort: null,
      fast: null,
      fastUnavailable: false,
      createdAt: start,
      updatedAt: start,
      lastSequence: 0,
    },
    messages: [],
    turns: [],
    items: [],
    requests: [],
    earlier: false,
  });
  const stored = events.map(([kind, occurredAt, payload], i) => ({
    sequence: i + 1,
    eventId: `e${i + 1}`,
    commandId: `c${i + 1}`,
    taskId: OPEN_TASK,
    kind,
    occurredAt,
    payload,
  }));
  return transcriptOf(OPEN_TASK, applyEvents(empty, stored), now);
}

/** The ask, the call to the picture tool, and the picture the bot handed over with its words. */
function madeEvents(start: number): TaskEvent[] {
  return [
    asked("m1", start, 1, "Draw the sun over a green hill for the newsletter.", "u1"),
    began("u1", start),
    worked(
      "u1",
      "i1",
      start + SECOND,
      "thinking",
      "Thinking",
      "I will ask the image tool for a picture.",
    ),
    worked(
      "u1",
      "call_pic_1",
      start + 2 * SECOND,
      "tool_call",
      "image_generate",
      `Background task started for image generation (${TASK}). Do not call image_generate again for this request.`,
    ),
    said(
      "u1",
      "b1",
      start + 3 * SECOND,
      2,
      "I asked for the picture. It will arrive in this task when it is ready.",
    ),
    handed(
      "u1",
      "b2",
      start + 10 * SECOND,
      3,
      "Here is the picture you asked for.",
      png(
        "artifact_managed_image_2de197ca-510c-4299-bd7a-ded7fe92de0c",
        "image-1.png",
        PICTURE_BYTES,
      ),
    ),
    ended("u1", start + 10 * SECOND),
  ];
}

/**
 * `pictures-message`: the bot sends the picture with its message tool, handed over as its own
 * message with the text and the picture, and the bot then says one more line.
 */
function messageEvents(start: number): TaskEvent[] {
  return [
    asked("m1", start, 1, "Send me the picture for the newsletter.", "r7-1"),
    began("r7-1", start),
    handed(
      "r7-1",
      "b1",
      start + 2 * SECOND,
      2,
      "Here is the picture.",
      png("artifact_managed_image_fbabd0fe-ab39-4db6-88ba-6bb4bb348ea3", "sun.png", PICTURE_BYTES),
    ),
    worked(
      "r7-1",
      "call_send_1",
      start + 2 * SECOND,
      "tool_call",
      "message",
      "Sent visible reply to the current source conversation via internal-ui.",
    ),
    said("r7-1", "b2", start + 3 * SECOND, 3, "It fits the top of the newsletter."),
    ended("r7-1", start + 3 * SECOND),
  ];
}

/**
 * `pictures-looked` (F-682): two replies of a bot on Codex, as OpenClaw's Codex plugin and the
 * gateway record them. The first carries four pictures the bot only looked at (its tool's
 * `codex-tool-output-image-…` files); the second, a picture Codex made
 * (`codex-image-generation-…`) and one more it looked at.
 */
function lookedRows(start: number, odd = false) {
  // `pictures-looked-odd`: the first reply's looked-at pictures very tall, very wide, and two
  // square, the third of which can't be read (`pictureAnswers`).
  const sizes: Record<number, [number, number]> = odd ? { 1: [100, 1000], 2: [1000, 100] } : {};
  const picture = (n: number, alt: string) => ({
    type: "image",
    artifactId: `artifact_managed_image_5a0c1e2d-7b3f-4c8a-9d6e-0f1b2c3d4e${String(n).padStart(2, "0")}`,
    // Never loaded: the picture comes only through the download the gateway issues.
    url: `/api/chat/media/outgoing/agent%3Aotto%3Adisk-space/5a0c1e2d${n}/full`,
    alt,
    mimeType: "image/png",
    width: sizes[n]?.[0] ?? 256,
    height: sizes[n]?.[1] ?? 256,
    sizeBytes: PICTURE_BYTES,
  });
  const looked = (n: number) => picture(n, `codex-tool-output-image-${n}---0f3b2d4c.png`);
  return [
    {
      role: "user",
      content: "Pull four frames from the clip and tell me where the cut is.",
      timestamp: start,
      __openclaw: { id: "row-1", seq: 1 },
    },
    {
      role: "assistant",
      content: [
        { type: "text", text: "The cut is between the second and third frame." },
        looked(1),
        looked(2),
        looked(3),
        looked(4),
      ],
      timestamp: start + 30 * SECOND,
      model: "codex/gpt-6.2",
      __openclaw: { id: "row-2", seq: 2, runId: "looked-1" },
    },
    {
      role: "user",
      content: "Make a title card for it.",
      timestamp: start + 60 * SECOND,
      __openclaw: { id: "row-3", seq: 3 },
    },
    {
      role: "assistant",
      content: [
        { type: "text", text: "Here is the title card, in the clip's colours." },
        picture(5, "codex-image-generation-1---7d0e1a3c.png"),
        looked(6),
      ],
      timestamp: start + 90 * SECOND,
      model: "codex/gpt-6.2",
      __openclaw: { id: "row-4", seq: 4, runId: "looked-2" },
    },
  ];
}

/** `pictures-drawn`: a table the bot drew with code as a PNG, as the guide says, and handed over. */
function drawnEvents(start: number): TaskEvent[] {
  return [
    asked(
      "m1",
      start,
      1,
      "That table is confusing. Can you make it an image or something?",
      "drawn-1",
    ),
    began("drawn-1", start),
    handed(
      "drawn-1",
      "b1",
      start + 30 * SECOND,
      2,
      "Here it is as a picture.",
      png(
        "artifact_managed_image_7c1d2e3f-4a5b-4c6d-8e9f-0a1b2c3d4e5f",
        "table.png",
        drawnTable().bytes,
      ),
    ),
    ended("drawn-1", start + 30 * SECOND),
  ];
}

/** A picture the fixture's person sent (#451): made here, 240 × 160. */
const SENT_PICTURE =
  "iVBORw0KGgoAAAANSUhEUgAAAPAAAACgCAIAAAC9uXYyAAACNklEQVR42u3csQ2EMBBFQRdGQFnU5DacuAiKcOKcAoi9wstIP3/SMtJd5HJet1maFScwoM2ANgPaDGgD2gxoM6DNgDYD2oA2A9oMaDOgzYA2oM2ANgPaDGgzoA1oM6DNgDYD2gxoA9oMaDOgzYA2A9qANtsAdO/NLM2Atoyg5xzB09VdMaB1gXZoXaB9YF2gdXWB1gXaoXWBdmhdoH1gXaB1dYHWBdqhdYF2aF2gfWBdoHV1gdYF2qF1gXZoXaB1dYHW1QVaF2iH1gXaoXWB1tUFWlcXaF2gHVoXaIfWBVpXF2hd3TdoM+9Dm3kf+hs/haMeYfOXw39ooIEGGmiggQYaaKCBBhpooIEGGmiggQYaaKCBBhpooIEGGmiggQYaaKCBBhpooIEGGmiggQYaaKCBBhpooIEGGmiggQYaaKCBBhpooIEGGmiggQYaaKCBBhpooIEGGmiggQYaaO9Dm3kf2sz70Lr+Qzu0LtAOrQu0ri7QurpA6wLt0LpAO7Qu0Lq6QOsC7dC6QDu0LtA+sC7QurpA6wLt0LpAO7Qu0D6wLtC6ukDrAu3QukA7tC7QurpA6+oCrQu0Q+sC7dC6QOvqAq2rC7Tun0CbeR/azPvQfoJ1/YfW1QVaF2iH1gXaoXWB9oF1gdbVBVoXaIfWBdqhdYHW1QVaVxdoXaAdWhdoh9YFWlcXaF1doHWBdmhdoB1aF2hdXaB1dYHWBdqhdYF2aF2gdXWB1tUFWhdoh9YF2qF1g/YAenFpZ9y1lUgAAAAASUVORK5CYII=";
const SENT_PICTURE_BYTES = 623;

/** A file a person sent, its id made from its name. */
const sentFile = (name: string, type: string, size: number): TaskFile => ({
  id: `sent-${name}`,
  name,
  type,
  size,
});

/**
 * Your messages with files (#451): one with a picture this app sent and still holds, one with a
 * video, a PDF and other files in the order chosen, and one sent from another device, whose
 * picture this app has no copy of and can't load back over the fixture's loopback address. Each
 * message's id is the key its pictures are read back by.
 */
function sentEvents(start: number): TaskEvent[] {
  const at = (n: number) => start + n * SECOND;
  return [
    ...exchange(
      "sent-1",
      at(1),
      1,
      {
        id: "sent-1:user",
        text: "can u add this to my calendar?",
        files: [sentFile("calendar.png", "image/png", SENT_PICTURE_BYTES)],
      },
      "Added: Thursday, 4 pm, dentist.",
      at(2),
    ),
    ...exchange(
      "sent-2",
      at(3),
      3,
      {
        id: "sent-2:user",
        text: "here are my notes, with the recording and the report",
        // scan.png is named as a picture, but the app found its bytes aren't one.
        files: [
          sentFile("recording.mp4", "video/mp4", 4_718_592),
          sentFile("report.pdf", "application/pdf", 88_064),
          sentFile("notes.txt", "text/plain", 2_310),
          sentFile("scan.png", "image/png", 3_072),
        ],
      },
      "Got them. Milk, eggs and bread are on the list.",
      at(4),
    ),
    ...exchange(
      "elsewhere-1",
      at(5),
      5,
      {
        id: "elsewhere-1:user",
        text: "and this one, from my phone",
        files: [sentFile("receipt.jpg", "image/jpeg", 48_211)],
      },
      "I can see you sent a picture.",
      at(6),
    ),
  ];
}

/**
 * Your messages on another device of yours (#469), whose pictures the host reads back: one it
 * shows, one no longer kept, one whose first read fails and whose Try again shows it, and one
 * still on its way.
 */
function sentBackEvents(start: number): TaskEvent[] {
  const sent = (id: string, text: string, name: string, n: number) =>
    asked(id, start + n * SECOND, n, text, null, [sentFile(name, "image/png", SENT_PICTURE_BYTES)]);
  return [
    sent("back-1:user", "the calendar from this morning", "calendar.png", 1),
    sent("gone-1:user", "the flyer from last month", "flyer.png", 2),
    sent("failed-1:user", "my boarding pass", "pass.png", 3),
    sent("late-1:user", "and the map", "map.png", 4),
  ];
}

/** The bot's picture in `pictures-big`, over what the host hands a viewer whole. */
const BIG_ARTIFACT = "artifact_managed_image_5b8e0c1d-2f3a-4b6c-9d7e-8f0a1b2c3d4e";

/**
 * `pictures-big`: your message with a 6.1 MiB picture, and the bot's reply with a 5.5 MiB one, each
 * over what the host hands a viewer whole, so each is drawn from a copy the viewer makes.
 */
function bigEvents(start: number): TaskEvent[] {
  return [
    asked(
      "big-1:user",
      start,
      1,
      "here's the view from the hike, can you make a banner from it?",
      "big-1",
      [sentFile("hike.png", "image/png", BIG_PICTURE_SIZES.large)],
    ),
    began("big-1", start),
    handed(
      "big-1",
      "big-1-reply",
      start + 30 * SECOND,
      2,
      "Here's the banner, cropped wide.",
      png(BIG_ARTIFACT, "banner.png", BIG_PICTURE_SIZES.small),
    ),
    ended("big-1", start + 30 * SECOND),
  ];
}

/**
 * `pictures-huge`: three of your messages, each with a 30 MiB picture, the bot answering each: a
 * conversation to scroll through while each picture is read and reduced.
 */
function hugeEvents(start: number): TaskEvent[] {
  return [1, 2, 3].flatMap((n) =>
    exchange(
      `huge-${n}`,
      start + (n * 2 - 1) * SECOND,
      n * 2 - 1,
      {
        id: `huge-${n}:user`,
        text: `photo ${n} of 3 from the ridge`,
        files: [sentFile(`ridge-${n}.png`, "image/png", BIG_PICTURE_SIZES.huge)],
      },
      `Got photo ${n}. ${"The light on the far hills is soft, and the near slope is in shade. ".repeat(6)}`,
      start + n * 2 * SECOND,
    ),
  );
}

/** The fixture's pieces: as large as the engine's own reads give. */
const BIG_PIECE_BYTES = 512 * 1024;

/** A piece of one of the big pictures, from `offset`, as the host answers one. */
function bigPiece(which: keyof typeof BIG_PICTURE_SIZES, offset = 0): PicturePiece {
  const bytes = bigPicture(which);
  const piece = bytes.subarray(offset, offset + BIG_PIECE_BYTES);
  let data = "";
  for (let at = 0; at < piece.length; at += 0x8000)
    data += String.fromCharCode(...piece.subarray(at, at + 0x8000));
  return {
    status: "piece",
    mimeType: "image/png",
    bytes: bytes.length,
    offset,
    data: btoa(data),
    done: offset + piece.length >= bytes.length,
  };
}

export function pictureScene(base: ClawtrateState, now: number, name: string): ClawtrateState {
  const start = now - 20 * 60 * SECOND;
  // Made now, before anything is drawn: the fixture's page makes it, not a host.
  if (name === "pictures-huge") bigPicture("huge");
  const transcript = base.transcripts[OPEN_TASK]!;
  return {
    ...base,
    transcripts: {
      ...base.transcripts,
      [OPEN_TASK]: { ...transcript, ...sceneTranscript(name, start, now) },
    },
  };
}

function sceneTranscript(name: string, start: number, now: number): Partial<Transcript> {
  if (name === "pictures-looked" || name === "pictures-looked-odd") {
    const history = lookedRows(start, name === "pictures-looked-odd");
    const ctx: EngineContext = { sessionKey: OPEN_TASK, now, raw: new RawTable() };
    return {
      items: mapHistory(history),
      runs: runsFromHistory(history, null, ctx),
      outbox: [],
      approvals: [],
      questions: [],
    };
  }
  const events =
    name === "pictures-message"
      ? messageEvents(start)
      : name === "pictures-sent"
        ? sentEvents(start)
        : name === "pictures-sent-back"
          ? sentBackEvents(start)
          : name === "pictures-drawn"
            ? drawnEvents(start)
            : name === "pictures-big"
              ? bigEvents(start)
              : name === "pictures-huge"
                ? hugeEvents(start)
                : madeEvents(start);
  return engineTranscript(events, start, now);
}

const LANDSCAPE: ChatPictureRead = {
  status: "content",
  kind: "image",
  mimeType: "image/png",
  bytes: PICTURE_BYTES,
  transfer: { id: null, chunks: 1, data: PICTURE },
};

const SENT_CONTENT: SentPictureRead = {
  status: "content",
  kind: "image",
  mimeType: "image/png",
  bytes: SENT_PICTURE_BYTES,
  transfer: { id: null, chunks: 1, data: SENT_PICTURE },
};

/**
 * The host's answers for a picture you sent. In `pictures-sent`: the one this app sent and holds,
 * and no other, since the fixture's address is loopback. In `pictures-sent-back`: read back, no
 * longer kept, failed once and then shown, and one that never arrives.
 */
export function sentPictureAnswers(name: string) {
  let failedReads = 0;
  return (command: {
    messageKey: string;
    index: number;
    offset?: number;
  }): SentPictureRead | Promise<SentPictureRead> => {
    if (name === "pictures-big") {
      return command.messageKey === "big-1:user" && command.index === 0
        ? bigPiece("large", command.offset)
        : { status: "cannot-load" };
    }
    if (name === "pictures-huge") {
      return /^huge-[123]:user$/.test(command.messageKey) && command.index === 0
        ? bigPiece("huge", command.offset)
        : { status: "cannot-load" };
    }
    if (name === "pictures-sent-back") {
      // A second picture in the same message is the landscape, distinct from the calendar.
      if (command.messageKey === "caption:user" && command.index === 1) return LANDSCAPE;
      if (command.messageKey === "gone-1:user") return { status: "gone" };
      if (command.messageKey === "late-1:user") return new Promise(() => {});
      if (command.messageKey === "failed-1:user" && (failedReads += 1) === 1)
        return { status: "failed", message: "The gateway couldn't be reached for this picture." };
      return SENT_CONTENT;
    }
    if (command.messageKey === "sent-2:user" && command.index === 3)
      return { status: "not-a-picture" };
    if (command.messageKey !== "sent-1:user" || command.index !== 0)
      return { status: "cannot-load" };
    return SENT_CONTENT;
  };
}

/** The host's answer for the picture: in `pictures-failed`, the first read fails and Try again works. */
export function pictureAnswers(name: string) {
  let reads = 0;
  let oddFailed = false;
  return (artifactId?: string, offset?: number): ChatPictureRead => {
    reads += 1;
    if (name === "pictures-big" && artifactId === BIG_ARTIFACT) return bigPiece("small", offset);
    if (name === "pictures-drawn") {
      const table = drawnTable();
      return {
        status: "content",
        kind: "image",
        mimeType: "image/png",
        bytes: table.bytes,
        transfer: { id: null, chunks: 1, data: table.data },
      };
    }
    if (name === "pictures-failed" && reads === 1)
      return { status: "failed", message: "The gateway refused this picture's download ticket." };
    // The third looked-at picture's first read times out (F-682).
    if (name === "pictures-looked-odd" && artifactId?.endsWith("4e03") && !oddFailed) {
      oddFailed = true;
      return {
        status: "failed",
        message: "The gateway timed out before the picture could be downloaded.",
      };
    }
    return LANDSCAPE;
  };
}
