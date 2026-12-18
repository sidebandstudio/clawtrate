// A picture a bot made, in the conversation (F-535). The history is written in
// the gateway's own shapes, as a development gateway with the stand-in image
// provider recorded them: the bot's `image_generate` call starts a background
// task, and the gateway's own turn in the same task carries the picture as an
// `image` block. It goes through the engine (`mapHistory`, `runsFromHistory`).
// The picture is the stand-in's own (tools/dev-gateway/src/scripted-images.ts).

import {
  mapHistory,
  RawTable,
  runsFromHistory,
  type ChatPictureRead,
  type PicturePiece,
  type SentPictureRead,
  type ClawtrateState,
  type EngineContext,
} from "@clawtrate/core";
import {
  bigPicture,
  BIG_PICTURE_SIZES,
} from "../../../../packages/core/test/big-picture-fixture.ts";
import { OPEN_TASK } from "./data.ts";
import { DRAWN_TABLE_HEIGHT, DRAWN_TABLE_WIDTH, drawnTable } from "./drawn-table.ts";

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
const PROMPT = "A sun over a green hill, in flat solid colours";
const TASK = "tool:image_generate:9b21401e-321f-48bb-a101-c2db7c0d78e9";
const SECOND = 1000;

/** The task's history: the ask, the call that starts the picture, and the gateway's turn with it. */
function rows(start: number) {
  const run = "508fda46-2d35-4b8c-becf-d4d3e61bbe7f";
  const meta = (id: string, runId: string | null, seq: number) => ({
    id,
    seq,
    ...(runId ? { runId } : {}),
  });
  return [
    {
      role: "user",
      content: "Draw the sun over a green hill for the newsletter.",
      timestamp: start,
      __openclaw: meta("row-1", null, 1),
    },
    {
      role: "assistant",
      content: [
        { type: "thinking", thinking: "I will ask the image tool for a picture." },
        {
          type: "toolCall",
          id: "call_pic_1",
          name: "image_generate",
          arguments: { prompt: PROMPT },
        },
      ],
      timestamp: start + SECOND,
      model: "scripted/dev-1",
      __openclaw: meta("row-2", run, 2),
    },
    {
      role: "toolResult",
      toolCallId: "call_pic_1",
      toolName: "image_generate",
      content: [
        {
          type: "text",
          text: `Background task started for image generation (${TASK}). Do not call image_generate again for this request.`,
        },
      ],
      details: { async: true, status: "started", taskId: TASK },
      isError: false,
      timestamp: start + 2 * SECOND,
      __openclaw: meta("row-3", run, 3),
    },
    {
      role: "assistant",
      content: [
        {
          type: "text",
          text: "I asked for the picture. It will arrive in this task when it is ready.",
        },
      ],
      timestamp: start + 3 * SECOND,
      model: "scripted/dev-1",
      __openclaw: meta("row-4", run, 4),
    },
    {
      role: "assistant",
      content: [
        { type: "text", text: "Here is the picture you asked for." },
        {
          type: "image",
          artifactId: "artifact_managed_image_2de197ca-510c-4299-bd7a-ded7fe92de0c",
          // Never loaded: the picture comes only through the download the gateway issues.
          url: "/api/chat/media/outgoing/agent%3Aotto%3Adisk-space/2de197ca/full",
          alt: "image-1.png",
          mimeType: "image/png",
          width: 256,
          height: 256,
          sizeBytes: PICTURE_BYTES,
        },
      ],
      timestamp: start + 10 * SECOND,
      model: "scripted/dev-1",
      __openclaw: meta("row-6", `image_generate:${TASK}:ok:agent-loop`, 6),
    },
  ];
}

/**
 * `pictures-message`: the bot sends the picture with its message tool. The gateway
 * runs the send as its reply in the task, a row of its own in the same run
 * (`delivery-mirror`) with the text and the picture, and the bot then says one more line.
 */
function messageRows(start: number) {
  const run = "r7-1";
  const meta = (id: string, seq: number) => ({ id, seq, runId: run });
  return [
    {
      role: "user",
      content: "Send me the picture for the newsletter.",
      timestamp: start,
      __openclaw: { id: "row-1", seq: 1 },
    },
    {
      role: "assistant",
      content: [
        {
          type: "toolCall",
          id: "call_send_1",
          name: "message",
          arguments: { action: "send", message: "Here is the picture.", media: "pictures/sun.png" },
        },
      ],
      timestamp: start + SECOND,
      model: "scripted/dev-1",
      __openclaw: meta("row-2", 2),
    },
    {
      role: "assistant",
      content: [
        { type: "text", text: "Here is the picture." },
        {
          type: "image",
          artifactId: "artifact_managed_image_fbabd0fe-ab39-4db6-88ba-6bb4bb348ea3",
          // Never loaded: the picture comes only through the download the gateway issues.
          url: "/api/chat/media/outgoing/agent%3Aotto%3Adisk-space/fbabd0fe/full",
          alt: "sun.png",
          mimeType: "image/png",
          width: 256,
          height: 256,
          sizeBytes: PICTURE_BYTES,
        },
      ],
      timestamp: start + 2 * SECOND,
      model: "delivery-mirror",
      __openclaw: meta("row-3", 3),
    },
    {
      role: "toolResult",
      toolCallId: "call_send_1",
      toolName: "message",
      content: [
        {
          type: "text",
          text: "Sent visible reply to the current source conversation via internal-ui.",
        },
      ],
      isError: false,
      timestamp: start + 2 * SECOND,
      __openclaw: meta("row-4", 4),
    },
    {
      role: "assistant",
      content: [{ type: "text", text: "It fits the top of the newsletter." }],
      timestamp: start + 3 * SECOND,
      model: "scripted/dev-1",
      __openclaw: meta("row-5", 5),
    },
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

/**
 * `pictures-drawn`: a table the bot drew with code as a PNG, as the guide says, and handed over
 * with a last line `MEDIA:./table.png`. The gateway takes the line out of the text and writes an
 * `image` block for the file into the row, named after it.
 */
function drawnRows(start: number) {
  return [
    {
      role: "user",
      content: "That table is confusing. Can you make it an image or something?",
      timestamp: start,
      __openclaw: { id: "row-1", seq: 1 },
    },
    {
      role: "assistant",
      content: [
        { type: "text", text: "Here it is as a picture." },
        {
          type: "image",
          artifactId: "artifact_managed_image_7c1d2e3f-4a5b-4c6d-8e9f-0a1b2c3d4e5f",
          // Never loaded: the picture comes only through the download the gateway issues.
          url: "/api/chat/media/outgoing/agent%3Aotto%3Adisk-space/7c1d2e3f/full",
          alt: "table.png",
          mimeType: "image/png",
          width: DRAWN_TABLE_WIDTH,
          height: DRAWN_TABLE_HEIGHT,
        },
      ],
      timestamp: start + 30 * SECOND,
      __openclaw: { id: "row-2", seq: 2, runId: "drawn-1" },
    },
  ];
}

/** A picture the fixture's person sent (#451): made here, 240 × 160. */
const SENT_PICTURE =
  "iVBORw0KGgoAAAANSUhEUgAAAPAAAACgCAIAAAC9uXYyAAACNklEQVR42u3csQ2EMBBFQRdGQFnU5DacuAiKcOKcAoi9wstIP3/SMtJd5HJet1maFScwoM2ANgPaDGgD2gxoM6DNgDYD2oA2A9oMaDOgzYA2oM2ANgPaDGgzoA1oM6DNgDYD2gxoA9oMaDOgzYA2A9qANtsAdO/NLM2Atoyg5xzB09VdMaB1gXZoXaB9YF2gdXWB1gXaoXWBdmhdoH1gXaB1dYHWBdqhdYF2aF2gfWBdoHV1gdYF2qF1gXZoXaB1dYHW1QVaF2iH1gXaoXWB1tUFWlcXaF2gHVoXaIfWBVpXF2hd3TdoM+9Dm3kf+hs/haMeYfOXw39ooIEGGmiggQYaaKCBBhpooIEGGmiggQYaaKCBBhpooIEGGmiggQYaaKCBBhpooIEGGmiggQYaaKCBBhpooIEGGmiggQYaaKCBBhpooIEGGmiggQYaaKCBBhpooIEGGmiggQYaaO9Dm3kf2sz70Lr+Qzu0LtAOrQu0ri7QurpA6wLt0LpAO7Qu0Lq6QOsC7dC6QDu0LtA+sC7QurpA6wLt0LpAO7Qu0D6wLtC6ukDrAu3QukA7tC7QurpA6+oCrQu0Q+sC7dC6QOvqAq2rC7Tun0CbeR/azPvQfoJ1/YfW1QVaF2iH1gXaoXWB9oF1gdbVBVoXaIfWBdqhdYHW1QVaVxdoXaAdWhdoh9YFWlcXaF1doHWBdmhdoB1aF2hdXaB1dYHWBdqhdYF2aF2gdXWB1tUFWhdoh9YF2qF1g/YAenFpZ9y1lUgAAAAASUVORK5CYII=";
const SENT_PICTURE_BYTES = 623;

/**
 * Your messages with files (#451), as the gateway keeps them (`__openclaw.media`): one with a
 * picture this app sent and still holds, one with a text file, and one sent from another device,
 * whose picture this app has no copy of and can't load back over the fixture's loopback address.
 */
function sentRows(start: number) {
  const user = (id: string, text: string, media: unknown[], seq: number) => ({
    role: "user",
    content: text,
    timestamp: start + seq * SECOND,
    idempotencyKey: `${id}:user`,
    __openclaw: { id: `row-${seq}`, seq, idempotencyKey: `${id}:user`, media },
  });
  const bot = (text: string, runId: string, seq: number) => ({
    role: "assistant",
    content: [{ type: "text", text }],
    timestamp: start + seq * SECOND,
    model: "scripted/dev-1",
    __openclaw: { id: `row-${seq}`, seq, runId },
  });
  const media = (name: string, contentType: string, sizeBytes: number) => ({
    // The host's alone: what it reads a picture back by (#469). The page never has it.
    url: `media://inbound/${name.replace(/\.[^.]+$/, "")}---7d0e1a3c-5b2f-4c9e-8a61-0f3b2d4c6e81${name.slice(name.lastIndexOf("."))}`,
    contentType,
    kind: contentType.startsWith("image/") ? "image" : "document",
    fileName: name,
    sizeBytes,
  });
  return [
    user(
      "sent-1",
      "can u add this to my calendar?",
      [media("calendar.png", "image/png", SENT_PICTURE_BYTES)],
      1,
    ),
    bot("Added: Thursday, 4 pm, dentist.", "sent-1", 2),
    user(
      "sent-2",
      "here are my notes",
      // scan.png is named as a picture, but the app found its bytes aren't one.
      [media("notes.txt", "text/plain", 2_310), media("scan.png", "image/png", 3_072)],
      3,
    ),
    bot("Got them. Milk, eggs and bread are on the list.", "sent-2", 4),
    user(
      "elsewhere-1",
      "and this one, from my phone",
      [media("receipt.jpg", "image/jpeg", 48_211)],
      5,
    ),
    bot("I can see you sent a picture.", "elsewhere-1", 6),
  ];
}

/**
 * Your messages on another device of yours (#469), whose pictures the host reads back from the
 * gateway: one it shows, one the gateway no longer keeps, one whose first read fails and whose
 * Try again shows it, and one still on its way.
 */
function sentBackRows(start: number): unknown[] {
  const user = (id: string, text: string, name: string, seq: number) => {
    const media = [
      {
        url: `media://inbound/${name.replace(/\.png$/, "")}---2c9e8a61-0f3b-4d4c-9e81-7d0e1a3c5b2f.png`,
        contentType: "image/png",
        kind: "image",
        fileName: name,
        sizeBytes: SENT_PICTURE_BYTES,
      },
    ];
    return {
      role: "user",
      content: text,
      timestamp: start + seq * SECOND,
      idempotencyKey: `${id}:user`,
      __openclaw: { id: `row-${seq}`, seq, idempotencyKey: `${id}:user`, media },
    };
  };
  return [
    user("back-1", "the calendar from this morning", "calendar.png", 1),
    user("gone-1", "the flyer from last month", "flyer.png", 2),
    user("failed-1", "my boarding pass", "pass.png", 3),
    user("late-1", "and the map", "map.png", 4),
  ];
}

/** The bot's picture in `pictures-big`, over what the host hands a viewer whole. */
const BIG_ARTIFACT = "artifact_managed_image_5b8e0c1d-2f3a-4b6c-9d7e-8f0a1b2c3d4e";

/**
 * `pictures-big`: your message with a 6.1 MiB picture, and the bot's reply with a 5.5 MiB one, each
 * over what the host hands a viewer whole, so each is drawn from a copy the viewer makes.
 */
function bigRows(start: number) {
  return [
    {
      role: "user",
      content: "here's the view from the hike, can you make a banner from it?",
      timestamp: start,
      idempotencyKey: "big-1:user",
      __openclaw: {
        id: "row-1",
        seq: 1,
        idempotencyKey: "big-1:user",
        media: [
          {
            url: "media://inbound/hike---4c9e8a61-0f3b-4d2c-9e81-7d0e1a3c5b2f.png",
            contentType: "image/png",
            kind: "image",
            fileName: "hike.png",
            sizeBytes: BIG_PICTURE_SIZES.large,
          },
        ],
      },
    },
    {
      role: "assistant",
      content: [
        { type: "text", text: "Here's the banner, cropped wide." },
        {
          type: "image",
          artifactId: BIG_ARTIFACT,
          // Never loaded: the picture comes only through the download the gateway issues.
          url: "/api/chat/media/outgoing/agent%3Aotto%3Adisk-space/5b8e0c1d/full",
          alt: "banner.png",
          mimeType: "image/png",
          width: 2400,
          height: 800,
          sizeBytes: BIG_PICTURE_SIZES.small,
        },
      ],
      timestamp: start + 30 * SECOND,
      model: "scripted/dev-1",
      __openclaw: { id: "row-2", seq: 2, runId: "big-1" },
    },
  ];
}

/**
 * `pictures-huge`: three of your messages, each with a 30 MiB picture, the bot answering each: a
 * conversation to scroll through while each picture is read and reduced.
 */
function hugeRows(start: number) {
  return [1, 2, 3].flatMap((n) => [
    {
      role: "user",
      content: `photo ${n} of 3 from the ridge`,
      timestamp: start + (n * 2 - 1) * SECOND,
      idempotencyKey: `huge-${n}:user`,
      __openclaw: {
        id: `row-${n * 2 - 1}`,
        seq: n * 2 - 1,
        idempotencyKey: `huge-${n}:user`,
        media: [
          {
            url: `media://inbound/ridge-${n}---4c9e8a61-0f3b-4d2c-9e81-7d0e1a3c5b2${n}.png`,
            contentType: "image/png",
            kind: "image",
            fileName: `ridge-${n}.png`,
            sizeBytes: BIG_PICTURE_SIZES.huge,
          },
        ],
      },
    },
    {
      role: "assistant",
      content: [
        {
          type: "text",
          text: `Got photo ${n}. ${"The light on the far hills is soft, and the near slope is in shade. ".repeat(6)}`,
        },
      ],
      timestamp: start + n * 2 * SECOND,
      model: "scripted/dev-1",
      __openclaw: { id: `row-${n * 2}`, seq: n * 2, runId: `huge-${n}` },
    },
  ]);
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
  const history =
    name === "pictures-message"
      ? messageRows(start)
      : name === "pictures-sent"
        ? sentRows(start)
        : name === "pictures-sent-back"
          ? sentBackRows(start)
          : name === "pictures-looked" || name === "pictures-looked-odd"
            ? lookedRows(start, name === "pictures-looked-odd")
            : name === "pictures-drawn"
              ? drawnRows(start)
              : name === "pictures-big"
                ? bigRows(start)
                : name === "pictures-huge"
                  ? hugeRows(start)
                  : rows(start);
  // Made now, before anything is drawn: the fixture's page makes it, not a host.
  if (name === "pictures-huge") bigPicture("huge");
  const ctx: EngineContext = { sessionKey: OPEN_TASK, now, raw: new RawTable() };
  const transcript = base.transcripts[OPEN_TASK]!;
  return {
    ...base,
    transcripts: {
      ...base.transcripts,
      [OPEN_TASK]: {
        ...transcript,
        items: mapHistory(history),
        runs: runsFromHistory(history, null, ctx),
        outbox: [],
        approvals: [],
        questions: [],
      },
    },
  };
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
 * and no other, since the fixture's address is loopback. In `pictures-sent-back`: read back from
 * the gateway, gone from it, failed once and then shown, and one that never arrives.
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
    if (command.messageKey === "sent-2:user" && command.index === 1)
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
