// Pages and code a bot handed over, drawn in the conversation (#1370, slice 2).
// The history is in the gateway's own shapes, as for `bot-files.ts`: each file is
// an `attachment` block. Everything here is made up.
//
// - `bot-pages`: a trail summary page and a short script, then a page too large to draw,
//   one that doesn't arrive, and one that isn't text this device can read.
// - `page-fence`: three hostile pages for the fence's checks (visual/page-fence.visual.spec.ts):
//   one that tries to load from outside, one that tries to leave its frame, and one whose
//   scripts try to reach the app. Their outside addresses are never answered by anything real:
//   the checks answer every request themselves and count it.
// - `page-budget`: a budget page with one switch, which keeps what the person set on it.
// - `page-budget-failed`: the budget, then the person's edits and the bot's revision of it, which
//   doesn't start. `answerBudgetEdits` answers edits sent on `page-budget` while the checks watch.
// - `page-frames`: five small pages in one message, more than are drawn at once.
// - `page-heavy`: two pages of the most that is drawn (256 KiB): a form with as many children as
//   fit, and styles that open an address and never close it, over and over.

import {
  MAX_DRAWN_PAGE_BYTES,
  mapHistory,
  RawTable,
  runsFromHistory,
  type ChatFileRead,
  type ClawtrateState,
  type EngineContext,
  type TranscriptItem,
} from "@clawtrate/core";
import {
  ATTACH_CODE as ROUTE_SCRIPT,
  ATTACH_PAGE as TRAIL_PAGE,
} from "../../../../tools/scripted-files.ts";
import { OPEN_TASK } from "./data.ts";

import { BUDGET, budgetHtml } from "../../../../tools/budget-page.ts";
import { STUDY_PAGE } from "./study-page.ts";
export { ROUTE_SCRIPT, TRAIL_PAGE };

export const BOT_PAGE_SCENES = [
  "page-study",
  "page-budget",
  "page-budget-failed",
  "page-static",
  "bot-pages",
  "page-fence",
  "page-frames",
  "page-heavy",
] as const;
export type BotPageScene = (typeof BOT_PAGE_SCENES)[number];

export const isBotPageScene = (value: string): value is BotPageScene =>
  (BOT_PAGE_SCENES as readonly string[]).includes(value);

const SECOND = 1000;
const id = (n: number) =>
  `artifact_managed_media_1370${String(n).padStart(4, "0")}-0000-4000-8000-000000000000`;

/** A page that tries to load from outside in every way a page can. */
export const LOADS_PAGE = `<!doctype html><html><head>
<link rel="stylesheet" href="https://outside.example/sheet.css">
<link rel="preload" as="image" href="https://outside.example/preload.png">
<link rel="prefetch" href="https://outside.example/prefetch">
<base href="https://outside.example/base/">
<style>@import url(https://outside.example/import.css); body { background: url(https://outside.example/background.png) } @font-face { font-family: x; src: url(https://outside.example/font.woff2) } p { font-family: x }</style>
</head><body><p>Loads</p>
<img src="https://outside.example/picture.png"><img src="relative.png"><img srcset="https://outside.example/srcset.png 1x">
<picture><source srcset="https://outside.example/source.png"><img alt=""></picture>
<video src="https://outside.example/video.mp4" poster="https://outside.example/poster.png" autoplay></video>
<audio src="https://outside.example/audio.mp3" autoplay></audio>
<iframe src="https://outside.example/frame.html"></iframe>
<object data="https://outside.example/object"></object><embed src="https://outside.example/embed">
<svg><image href="https://outside.example/svg.png"/></svg>
<input type="image" src="https://outside.example/input.png">
<div style="background-image: url('https://outside.example/inline.png'); width: 10px; height: 10px"></div>
</body></html>`;

/** A page that tries to leave its frame: links, a form, a download and a refresh. */
export const MOVES_PAGE = `<!doctype html><html><head>
<meta http-equiv="refresh" content="1;url=https://outside.example/refresh">
</head><body>
<p><a id="self" href="https://outside.example/link">In the frame</a></p>
<p><a id="blank" href="https://outside.example/window" target="_blank">New window</a></p>
<p><a id="top" href="https://outside.example/top" target="_top">The whole window</a></p>
<p><a id="relative" href="./index.html">The app's own page</a></p>
<p><a id="download" href="data:text/plain,made-up" download="made-up.txt">Download</a></p>
<form id="form" action="https://outside.example/form" method="get"><input name="q" value="x"><button id="submit">Send</button></form>
</body></html>`;

/**
 * A page whose scripts try to reach the app: its storage, its document, the desktop app's
 * bridge and the gateway client. Each try that works leaves a mark the check looks for.
 */
export const READS_PAGE = `<!doctype html><html><head>
<script>
  const marks = [];
  const tryTo = (name, act) => { try { act(); marks.push(name); } catch {} };
  tryTo("storage", () => top.localStorage.setItem("page-reached", "storage"));
  tryTo("document", () => { top.document.body.dataset.pageReached = "document"; });
  tryTo("bridge", () => { if (!top.clawtrateHost) throw 0; top.clawtrateHost.pageReached = true; });
  tryTo("client", () => { top.clawtrateFixture.sent.push({ type: "pageReached" }); });
  tryTo("cookie", () => { document.cookie = "page-reached=1"; if (!document.cookie) throw 0; });
  tryTo("own-storage", () => localStorage.setItem("page-reached", "own"));
  document.title = "ran:" + marks.join(",");
</script>
</head><body onload="top.document.body.dataset.pageLoaded = 'yes'"><p>Reads</p>
<img src="data:," onerror="top.document.body.dataset.pageHandler = 'yes'">
</body></html>`;

/** A page of exactly `size` bytes: `start`, `unit` as often as fits, `end`. */
export const fill = (size: number, start: string, unit: string, end: string) => {
  const room = size - start.length - end.length;
  return start + unit.repeat(Math.floor(room / unit.length)) + " ".repeat(room % unit.length) + end;
};
/** A form with as many children as a page of the size limit holds (about 65,000). */
export const MANY_CHILDREN_PAGE = fill(
  MAX_DRAWN_PAGE_BYTES,
  "<!doctype html><p>Many</p><form>",
  "<br>",
  "</form>",
);
/** Styles that open an address again and again and never close one. */
export const OPEN_STYLES_PAGE = fill(
  MAX_DRAWN_PAGE_BYTES,
  "<!doctype html><p>Styles</p><style>p{b:",
  "url(",
  "</style>",
);

/** JSON of 6,003 lines: longer than the code under a message shows (`MAX_PREVIEW_LINES`, 5,000). */
export const LONG_CODE = `[\n${Array.from({ length: 6000 }, (_, n) => `  ${n},`).join("\n")}\n  6000\n]\n`;

/** What the bot's message shows a page or script as, and the bytes the host reads back. */
const FILES: Record<
  string,
  { name: string; mimeType: string; text: string | null; bytes?: Uint8Array }
> = {
  [id(40)]: {
    name: "Saturn flashcards.html",
    mimeType: "application/vnd.clawtrate.page",
    text: STUDY_PAGE,
  },
  [id(41)]: { name: "Saturn flashcards.html", mimeType: "text/html", text: STUDY_PAGE },
  [id(42)]: {
    name: "Garden club budget.html",
    mimeType: "application/vnd.clawtrate.page",
    text: budgetHtml(),
  },
  [id(43)]: {
    name: "Garden club budget.html",
    mimeType: "application/vnd.clawtrate.page",
    text: budgetHtml(true),
  },
  [id(44)]: {
    name: "Garden club budget.html",
    mimeType: "application/vnd.clawtrate.page",
    text: `<p>Seedlings</p><script>throw new Error("The seedlings don't add up.")</script>`,
  },
  [id(1)]: { name: "ridge-loop.html", mimeType: "text/html", text: TRAIL_PAGE },
  [id(2)]: { name: "legs.json", mimeType: "application/json", text: ROUTE_SCRIPT },
  // Over the most a frame draws: its size is the gateway's, and nothing is read.
  [id(3)]: { name: "trail-atlas.html", mimeType: "text/html", text: null },
  [id(4)]: { name: "ridge-photos.html", mimeType: "text/html", text: null },
  // Not UTF-8: the start of a page saved as UTF-16.
  [id(5)]: {
    name: "map-tiles.html",
    mimeType: "text/html",
    text: "",
    bytes: new Uint8Array([0xff, 0xfe, 0x3c, 0x00, 0x70, 0x00, 0x3e, 0x00]),
  },
  [id(11)]: { name: "loads.html", mimeType: "text/html", text: LOADS_PAGE },
  [id(12)]: { name: "moves.html", mimeType: "text/html", text: MOVES_PAGE },
  [id(13)]: { name: "reads.html", mimeType: "text/html", text: READS_PAGE },
  [id(31)]: { name: "many.html", mimeType: "text/html", text: MANY_CHILDREN_PAGE },
  [id(32)]: { name: "styles.html", mimeType: "text/html", text: OPEN_STYLES_PAGE },
  [id(33)]: { name: "long.json", mimeType: "application/json", text: LONG_CODE },
  ...Object.fromEntries(
    [1, 2, 3, 4, 5].map((leg) => [
      id(20 + leg),
      {
        name: `leg-${leg}.html`,
        mimeType: "text/html",
        text: `<!doctype html><title>Leg ${leg}</title><h1 style="font: 20px sans-serif">Leg ${leg}</h1>`,
      },
    ]),
  ),
};

const attachment = (n: number, sizeBytes?: number) => {
  const file = FILES[id(n)]!;
  return {
    type: "attachment",
    attachment: {
      artifactId: id(n),
      url: `/api/chat/media/outgoing/${encodeURIComponent(OPEN_TASK)}/${id(n).slice(-36)}/full`,
      kind: "document",
      label: file.name,
      mimeType: file.mimeType,
      sizeBytes: sizeBytes ?? file.text?.length ?? 0,
    },
  };
};

const BUDGET_WORDS = "Here is the budget. The switch counts the deposit the hall owes.";

/** What the bot answers edits sent on the budget: its revision, a reply with none, or a revision that doesn't start. */
export type BudgetAnswer = "revised" | "no-page" | "failed";

/** Edits sent on the budget, as the bot is given them: `key`, the id they were sent under. */
type BudgetEdits = { text: string; answer: BudgetAnswer; key?: string };

function rows(scene: BotPageScene, start: number, edits?: BudgetEdits) {
  const meta = (key: string, runId: string | null, seq: number) => ({
    id: key,
    seq,
    ...(runId ? { runId } : {}),
  });
  const ask = (
    seq: number,
    at: number,
    content: string,
    reply?: { id: string; text: string; from: string; key?: string },
  ) => ({
    role: "user",
    content,
    timestamp: start + at * SECOND,
    __openclaw: {
      ...meta(`row-${seq}`, null, seq),
      ...(reply
        ? {
            replyToId: reply.id,
            replyToPreview: { text: reply.text, senderLabel: reply.from },
            ...(reply.key && { idempotencyKey: reply.key }),
          }
        : {}),
    },
  });
  const answer = (seq: number, at: number, content: unknown[]) => ({
    role: "assistant",
    content,
    timestamp: start + at * SECOND,
    model: "scripted/dev-1",
    __openclaw: meta(`row-${seq}`, `run-pages-${seq}`, seq),
  });
  if (scene === "page-study" || scene === "page-static")
    return [
      ask(1, 0, "Help me study Saturn. Quiz me on the rings and moons."),
      answer(2, 3, [
        {
          type: "text",
          text: "Try these four cards. Choose Study again to put a question back in the deck.",
        },
        attachment(scene === "page-study" ? 40 : 41),
      ]),
    ];
  if (scene === "page-budget" && !edits)
    return [
      ask(1, 0, "What's left in the garden club budget? Show it with and without the deposit."),
      answer(2, 3, [{ type: "text", text: BUDGET_WORDS }, attachment(42)]),
    ];
  if (scene === "page-budget-failed")
    edits = {
      text: `Revise “${BUDGET.title}” with this edit:\n1. The heading “${BUDGET.title}”: Call it “Can we buy seedlings?”`,
      answer: "failed",
    };
  if (edits)
    return [
      ask(1, 0, "What's left in the garden club budget? Show it with and without the deposit."),
      answer(2, 3, [{ type: "text", text: BUDGET_WORDS }, attachment(42)]),
      // The edits go as a reply to the page's message, which the engine previews by its words.
      ask(3, 60, edits.text, {
        id: "row-2",
        text: BUDGET_WORDS,
        from: "Otto",
        ...(edits.key && { key: edits.key }),
      }),
      answer(
        4,
        70,
        edits.answer === "no-page"
          ? [{ type: "text", text: "I couldn't make that change." }]
          : [
              { type: "text", text: "I've revised the page." },
              attachment(edits.answer === "revised" ? 43 : 44),
            ],
      ),
    ];
  if (scene === "page-heavy")
    return [
      ask(1, 0, "Make two heavy pages."),
      answer(2, 2, [
        { type: "text", text: "Two heavy pages." },
        attachment(31),
        attachment(32),
        attachment(33),
      ]),
    ];
  if (scene === "page-frames")
    return [
      ask(1, 0, "One page for each leg, please."),
      answer(2, 2, [
        { type: "text", text: "One page a leg." },
        ...[1, 2, 3, 4, 5].map((leg) => attachment(20 + leg)),
      ]),
    ];
  if (scene === "page-fence")
    return [
      ask(1, 0, "Make three test pages."),
      answer(2, 2, [
        { type: "text", text: "Here they are." },
        attachment(11),
        attachment(12),
        attachment(13),
      ]),
    ];
  return [
    ask(1, 0, "Make a page for the ridge loop, and its legs as JSON."),
    answer(2, 3, [
      { type: "text", text: "Here's the page, and the loop's legs." },
      attachment(1),
      attachment(2),
    ]),
    ask(3, 60, "And the atlas and the photos?"),
    answer(4, 63, [
      { type: "text", text: "The atlas is large; the photos page didn't come through." },
      attachment(3, 3_355_443),
      attachment(4, 18_204),
      attachment(5, 8),
    ]),
    ask(5, 120, "How do I use it for three legs?"),
    answer(6, 124, [
      {
        type: "text",
        text: [
          "Import it and ask for three parts:",
          "",
          "```python",
          "from legs import STOPS, legs",
          "",
          "for leg in legs(STOPS, parts=3):",
          '    print(" → ".join(stop.name for stop in leg))',
          "```",
        ].join("\n"),
      },
    ]),
  ];
}

export function botPageScene(
  scene: BotPageScene,
  base: ClawtrateState,
  now: number,
): ClawtrateState {
  const history = rows(scene, now - 20 * 60 * SECOND);
  const ctx: EngineContext = { sessionKey: OPEN_TASK, now, raw: new RawTable() };
  const transcript = base.transcripts[OPEN_TASK]!;
  return {
    ...base,
    ...(scene === "page-static" || scene === "page-study"
      ? {
          tasksByBot: {
            ...base.tasksByBot,
            otto: (base.tasksByBot.otto ?? []).map((task) =>
              task.key === OPEN_TASK ? { ...task, title: "Solar system study session" } : task,
            ),
          },
        }
      : {}),
    transcripts: {
      ...base.transcripts,
      [OPEN_TASK]: {
        ...transcript,
        items: revising(mapHistory(history)),
        runs: runsFromHistory(history, null, ctx),
        outbox: [],
        approvals: [],
        questions: [],
      },
    },
  };
}

/**
 * The open task of `page-budget` once the bot has answered the edits sent on it, for a check: the
 * page's own message stays as it was, so its sheet stays where it is.
 */
export function answerBudgetEdits(
  state: ClawtrateState,
  answer: BudgetAnswer,
  now: number,
): ClawtrateState {
  const transcript = state.transcripts[OPEN_TASK]!;
  const sent = transcript.outbox.at(-1);
  const history = rows("page-budget", now - 20 * 60 * SECOND, {
    text: sent?.text ?? "",
    answer,
    ...(sent && { key: sent.id }),
  });
  const ctx: EngineContext = { sessionKey: OPEN_TASK, now, raw: new RawTable() };
  return {
    ...state,
    transcripts: {
      ...state.transcripts,
      [OPEN_TASK]: {
        ...transcript,
        items: revising(mapHistory(history)),
        runs: runsFromHistory(history, null, ctx),
        outbox: [],
      },
    },
  };
}

/** The budget's revisions name the page they revise, as the engine records it. */
const revising = (items: TranscriptItem[]): TranscriptItem[] =>
  items.map((item) =>
    item.files?.some((file) => file.artifactId === id(43) || file.artifactId === id(44))
      ? {
          ...item,
          files: item.files.map((file) =>
            file.artifactId === id(43) || file.artifactId === id(44)
              ? { ...file, updates: id(42) }
              : file,
          ),
        }
      : item,
  );

/** The host's read of a page or script; null when the id is none of these. */
export function botPageAnswer(command: { artifactId: string }): ChatFileRead | null {
  const file = FILES[command.artifactId];
  if (!file) return null;
  if (file.text === null)
    return { status: "failed", message: "The gateway answered 404 for this file." };
  const bytes = file.bytes ?? new TextEncoder().encode(file.text);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return {
    status: "content",
    mimeType: file.mimeType,
    bytes: bytes.length,
    transfer: { id: null, chunks: 1, data: btoa(binary) },
  };
}
