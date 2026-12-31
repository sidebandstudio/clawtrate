// Files a bot handed over that aren't pictures, in the conversation (F-115).
// The conversation is the engine's record: the bot's turn writes its reply with
// the first file it hands over (`send_file`), and each other file is a message
// of its own. A later answer is only a file. A scene opened on a gateway
// (`gateway=on`) has the same conversation in the gateway's own shapes
// (`gatewayHistory`). This host has a save of its own, as the desktop app does,
// so "Saved" shows once it has saved.

import {
  mapHistory,
  MAX_CHAT_FILE_BYTES,
  RawTable,
  runsFromHistory,
  toBase64,
  type ChatFileRead,
  type ClawtrateState,
  type EngineContext,
  type HandedFilesSaveResult,
  type HandedSaveResult,
  type SavedPlace,
  type SaveResult,
  type Transcript,
  type WorkFilePlace,
} from "@clawtrate/core";
import type { TaskFile } from "@clawtrate/engine/wire";
import { reviewsDraftPdf } from "../../../../tools/scripted-files.ts";
import {
  KINDS_BROKEN_JSON,
  KINDS_DEEP_JSON,
  KINDS_JSON,
  KINDS_LARGE_TABLE,
  KINDS_SVG,
  KINDS_TABLE,
  RIDGE_CLIP_WEBM,
  toneWav,
} from "./bot-kinds.ts";
import { fieldGuidePdf, sketchPdf } from "./bot-guide.ts";
import { turnedPdf } from "./bot-turned.ts";
import { compareAnswer, compareRows, longAnswer, longRows } from "./bot-compare.ts";
import { outlineAnswer, outlineRows } from "./bot-outline.ts";
import { cacheScreenshot } from "./bot-screenshot.ts";
import {
  citedRows,
  rotaAnswer,
  rotaRows,
  tableAnswer,
  tableRows,
  waterAnswer,
  waterRows,
} from "./bot-tables.ts";
import {
  bookletDocx,
  borderedTablesDocx,
  essayDocx,
  layoutReportDocx,
  letterDocx,
  longEssayDocx,
  numberedListDocx,
  noticeDocx,
  reportDocx,
  reviewedDocx,
  siteNotesDocx,
  styledEssayDocx,
} from "../../../../packages/ui/test/docx-fixtures.ts";
import { budgetXlsx, longXlsx } from "../../../../packages/ui/test/xlsx-fixtures.ts";
import {
  inheritedPptx,
  launchPptx,
  longPptx,
  picturesPptx,
  talkPptx,
} from "../../../../packages/ui/test/pptx-fixtures.ts";
import { OPEN_TASK } from "./data.ts";
import { exchanged, type Exchange } from "./engine-task.ts";
import { chartPicture, crewMark } from "./files.ts";

// `artifact-pane` adds a later answer with a Markdown report, a script, a file kept at an
// address outside the gateway and one the gateway lists without its content, for the Work
// pane's view of each (work-pane.md, section 13). Only a gateway answers those two so.
// `artifact-table` instead adds an answer with a table to sort and filter (`bot-tables.ts`).
// `artifact-cited` is `artifact-table` with a question that quotes the table and an answer that
// names its row 5, which it offers to open there (`bot-tables.ts`, #3880); `artifact-cited-older`
// is the same with the conversation's older messages not loaded.
// `artifact-tsv` instead adds an answer with a tab-separated table (`bot-tables.ts`, #1514).
// `artifact-chart` instead adds an answer with a table of no numbers, for the chart's "nothing to
// chart" (`bot-tables.ts`, F-640).
// `artifact-limits` instead adds an answer with a PDF of more pages, and a text of more lines,
// than the pane draws, for the sentence that says what it shows of each.
// `artifact-kinds` instead adds an answer with a table, JSON, an SVG, a recording and a video, and
// the states of each (`bot-kinds.ts`).
// `artifact-guide` instead adds an answer with a field guide of 40 pages (`bot-guide.ts`), for the
// PDF viewer's zoom, page indicator and pages drawn near the view.
// `artifact-read` instead adds an answer with a long script, a text of long lines, a report, a
// picture and a page, for Find and Wrap lines in the reader (F-629, F-630).
// `artifact-outline` instead adds an answer with Markdown reports for the outline (`bot-outline.ts`).
// `artifact-deck` instead adds an answer with presentations: a talk of bullets with notes, a report
// with a picture, a two-column slide and a table, a briefing that leans on its layout and master,
// and one that isn't a deck (F-652).
// `artifact-diagram` instead adds an answer with a sequence diagram in its text, a deploy report
// with a sequence diagram, a pie chart (a kind not drawn) and one that doesn't read, and a report of
// three flowcharts of rising difficulty (F-639).
// `artifact-sheet` instead adds an answer with spreadsheets: a budget of two sheets (and a hidden
// one) with dates, percentages, formulas and a chart, a log longer than a sheet draws, and one that
// isn't a workbook (F-651).
// `artifact-word` instead adds an answer with Word documents: a report, one with tracked changes, a
// comment, a text box and a chart, one that isn't a document (F-650), and site notes whose first
// paragraph has no heading over it, under a long heading a table (#1370).
// `artifact-word-pages` instead adds an answer with two Word documents set as their files set them,
// drawn as their pages: an essay (a centred title, double spacing, first-line indents, references
// after a page break with hanging indents), a survey on A4 and then a landscape page, and a
// four-page essay with no break of its own, once with where Word last broke its pages and once
// without.
// `artifact-word-frames` instead adds an answer with Word documents that draw headers and footers:
// the four-page essay with a running head and a page number, with and without where Word last broke
// its pages, and again with "Page n of m" in its footer; a letter whose first page has its own, its
// letterhead in a heading style; a booklet whose even pages have their own; and a notice with a
// picture in its header and a text box the preview doesn't draw.
// `artifact-word-styles` instead adds an answer with Word documents styled as their files style
// them: an essay whose bold and italic come from its styles, lists at their numbering's indents,
// tables with their own borders, and the crew rota, which still has what the preview leaves out.
// `artifact-compare-long` instead adds two one-line logs at the comparison's bound (F-638).
// `artifact-compare` instead adds answers with the same-named notes three times, a packing list
// and a long camp log (`bot-compare.ts`), for "Compare with…" in the reader (F-638).
// `artifact-turned` instead adds an answer with a PDF of turned pages and a page of two-point
// units (`bot-turned.ts`), for a page's text laid over the page as it is drawn.
// `artifact-picture` instead adds an answer with a screenshot whose text is too small to read at
// fit, for zoom and pan (F-117; `bot-screenshot.ts`).
// `artifact-earlier` sends the first files two days ago and those of `artifact-kinds` today, so the
// Library shows "Today" over the earlier files folded under "N earlier files".
// `artifact-document` sends the first files and a guide in PDF and Word two days ago, then today a
// trail report in PDF and Word and a crew rota in Word alone. The engine recorded each guide's and
// report's formats as one document (`ChatFile.document`); the rota, and the guide's and report's
// names, say nothing of it.
// `artifact-word-document` is `artifact-document` with a creek survey sent today in Word and
// Markdown, whose one cover is its Word file's first page (#3063).
export const BOT_FILE_SCENES = [
  "bot-files",
  "artifact-table",
  "artifact-cited",
  "artifact-cited-older",
  "artifact-tsv",
  "artifact-chart",
  "artifact-pane",
  "artifact-limits",
  "artifact-kinds",
  "artifact-guide",
  "artifact-read",
  "artifact-outline",
  "artifact-word",
  "artifact-word-pages",
  "artifact-word-styles",
  "artifact-word-frames",
  "artifact-sheet",
  "artifact-deck",
  "artifact-diagram",
  "artifact-picture",
  "artifact-turned",
  "artifact-compare",
  "artifact-compare-long",
  "artifact-earlier",
  "artifact-document",
  "artifact-word-document",
] as const;
export type BotFileScene = (typeof BOT_FILE_SCENES)[number];

export const isBotFileScene = (value: string): value is BotFileScene =>
  (BOT_FILE_SCENES as readonly string[]).includes(value);

const SECOND = 1000;
const PDF = "artifact_managed_media_470797d5-f45d-444a-901d-21a6bd2c2f96";
const NOTES = "artifact_managed_media_dcdee85c-5f62-4293-9cc5-68c53084eba3";
const PHOTOS = "artifact_managed_media_5b1f0c2e-8d4a-4f6e-9a3b-2c7d1e0f4a59";
const MEMO = "artifact_managed_media_918577ee-2ad0-4853-a314-7e97363a6b6d";
const ROUTE = "artifact_managed_media_8a3f8f11-0ea3-4b24-8c4d-4635cfe72160";
const REPORT = "artifact_managed_media_2f6c1d0a-7b3e-4c59-8e21-5a9d0b7c3e14";
const SCRIPT = "artifact_managed_media_c41e8b27-93d6-4f0a-b5a8-1d2e3f4a5b6c";
const FAQ = "artifact_managed_media_7d9e0f1a-2b3c-4d5e-8f60-718293a4b5c6";
const LOG = "artifact_managed_media_0a1b2c3d-4e5f-4a6b-9c7d-8e9f0a1b2c3d";
const SCANS = "artifact_managed_media_5e6f7a8b-9c0d-4e1f-a2b3-c4d5e6f7a8b9";
const NOTES_LONG = "artifact_managed_media_6f7a8b9c-0d1e-4f2a-b3c4-d5e6f7a8b9c0";
const TABLE = "artifact_managed_media_1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f";
const GUIDE = "artifact_managed_media_9e0f1a2b-3c4d-4e5f-a6b7-c8d9e0f1a2b3";
const SKETCH = "artifact_managed_media_0f1a2b3c-4d5e-4f6a-b7c8-d9e0f1a2b3c4";
const TURNED = "artifact_managed_media_e2f3a4b5-c6d7-4e8f-9a0b-1c2d3e4f5a6b";
const PLAN = "artifact_managed_media_2d3e4f5a-6b7c-4d8e-9f0a-1b2c3d4e5f6a";
const BROKEN = "artifact_managed_media_3e4f5a6b-7c8d-4e9f-a0b1-2c3d4e5f6a7b";
const DEEP = "artifact_managed_media_4f5a6b7c-8d9e-4fa0-b1c2-3d4e5f6a7b8c";
const MAP = "artifact_managed_media_5a6b7c8d-9e0f-4a1b-c2d3-4e5f6a7b8c9d";
const TONE = "artifact_managed_media_6b7c8d9e-0f1a-4b2c-d3e4-5f6a7b8c9d0e";
const CLIP = "artifact_managed_media_7c8d9e0f-1a2b-4c3d-e4f5-6a7b8c9d0e1f";
const READINGS = "artifact_managed_media_8d9e0f1a-2b3c-4d4e-f5a6-7b8c9d0e1f2a";
const STATS = "artifact_managed_media_9e0f1a2b-3c4d-4e5f-a6b7-8c9d0e1f2a3b";
const TRIP = "artifact_managed_media_0f1a2b3c-4d5e-4f6a-b7c8-9d0e1f2a3b4c";
const TRIP_REPORT = "artifact_managed_media_1a2b3c4d-5e6f-4a7b-c8d9-0e1f2a3b4c5d";
const RIDGE_PICTURE = "artifact_managed_media_2b3c4d5e-6f7a-4b8c-d9e0-1f2a3b4c5d6e";
const RIDGE_PAGE = "artifact_managed_media_3c4d5e6f-7a8b-4c9d-e0f1-2a3b4c5d6e7f";
const WORD_REPORT = "artifact_managed_media_d0c50a11-1b2c-4d3e-8f40-5a6b7c8d9e01";
const WORD_ROTA = "artifact_managed_media_d0c50a12-1b2c-4d3e-8f40-5a6b7c8d9e02";
const WORD_BROKEN = "artifact_managed_media_d0c50a13-1b2c-4d3e-8f40-5a6b7c8d9e03";
const WORD_NOTES = "artifact_managed_media_d0c50a14-1b2c-4d3e-8f40-5a6b7c8d9e04";
const WORD_ESSAY = "artifact_managed_media_d0c50a15-1b2c-4d3e-8f40-5a6b7c8d9e05";
const WORD_SURVEY = "artifact_managed_media_d0c50a16-1b2c-4d3e-8f40-5a6b7c8d9e06";
const WORD_RAVINE = "artifact_managed_media_d0c50a17-1b2c-4d3e-8f40-5a6b7c8d9e07";
const WORD_RAVINE_UNMARKED = "artifact_managed_media_d0c50a18-1b2c-4d3e-8f40-5a6b7c8d9e08";
const WORD_STYLED = "artifact_managed_media_d0c50a21-1b2c-4d3e-8f40-5a6b7c8d9e21";
const WORD_LISTS = "artifact_managed_media_d0c50a22-1b2c-4d3e-8f40-5a6b7c8d9e22";
const WORD_TABLES = "artifact_managed_media_d0c50a23-1b2c-4d3e-8f40-5a6b7c8d9e23";
const WORD_HEADED = "artifact_managed_media_d0c50a19-1b2c-4d3e-8f40-5a6b7c8d9e09";
const WORD_HEADED_UNMARKED = "artifact_managed_media_d0c50a1a-1b2c-4d3e-8f40-5a6b7c8d9e0a";
const WORD_LETTER = "artifact_managed_media_d0c50a1b-1b2c-4d3e-8f40-5a6b7c8d9e0b";
const WORD_BOOKLET = "artifact_managed_media_d0c50a1c-1b2c-4d3e-8f40-5a6b7c8d9e0c";
const WORD_NOTICE = "artifact_managed_media_d0c50a1d-1b2c-4d3e-8f40-5a6b7c8d9e0d";
const WORD_COUNTED = "artifact_managed_media_d0c50a1e-1b2c-4d3e-8f40-5a6b7c8d9e0e";
const SHEET_BUDGET = "artifact_managed_media_5eed0a21-1b2c-4d3e-8f40-5a6b7c8d9e11";
const SHEET_LOG = "artifact_managed_media_5eed0a22-1b2c-4d3e-8f40-5a6b7c8d9e12";
const SHEET_BROKEN = "artifact_managed_media_5eed0a23-1b2c-4d3e-8f40-5a6b7c8d9e13";
const DECK_TALK = "artifact_managed_media_dec0a001-1b2c-4d3e-8f40-5a6b7c8d9e21";
const DECK_PICTURES = "artifact_managed_media_dec0a002-1b2c-4d3e-8f40-5a6b7c8d9e22";
const DECK_INHERITED = "artifact_managed_media_dec0a003-1b2c-4d3e-8f40-5a6b7c8d9e23";
const DECK_BROKEN = "artifact_managed_media_dec0a004-1b2c-4d3e-8f40-5a6b7c8d9e24";
const DECK_LAUNCH = "artifact_managed_media_dec0a005-1b2c-4d3e-8f40-5a6b7c8d9e25";
const DECK_LONG = "artifact_managed_media_dec0a006-1b2c-4d3e-8f40-5a6b7c8d9e26";
const PPTX_TYPE = "application/vnd.openxmlformats-officedocument.presentationml.presentation";
const DIAGRAM_REPORT = "artifact_managed_media_d1a90001-1b2c-4d3e-8f40-5a6b7c8d9e31";
const FLOW_REPORT = "artifact_managed_media_d1a90002-1b2c-4d3e-8f40-5a6b7c8d9e32";

/** Three flowcharts of rising difficulty: a decision, a pipeline in subgraphs, workers in a loop. */
const FLOW_TEXT = [
  "# How the disk is kept",
  "",
  "When the disk fills:",
  "",
  "```mermaid",
  "flowchart TD",
  "    A[Disk almost full] --> B{Over 90%?}",
  "    B -->|Yes| C[Rotate the logs]",
  "    B -->|No| D[Wait an hour]",
  "    C --> E([Done])",
  "    D --> E",
  "```",
  "",
  "How a release reaches the server:",
  "",
  "```mermaid",
  "flowchart LR",
  "    subgraph Build",
  "        S[Source] --> T[Tests] --> I[(Image)]",
  "    end",
  "    subgraph Deploy",
  "        R[Registry] --> H[Server]",
  "    end",
  "    I --> R",
  "    H -.->|ping| M((Monitor))",
  "```",
  "",
  "How the workers share the queue:",
  "",
  "```mermaid",
  "flowchart TD",
  "    Q[Queue] --> W1[Worker 1] & W2[Worker 2]",
  "    W1 --> D{Done?}",
  "    W2 --> D",
  "    D -->|No| Q",
  "    D ==>|Yes| S[[Store result]]",
  "    S --> N>Notify]",
  "    S --- L[/Log/]",
  "    N --x X{{Alert}}",
  "```",
  "",
].join("\n");

/** How a sign-in reaches the gateway: a loop and an alternative, as a bot writes one. */
const SIGN_IN_DIAGRAM = [
  "```mermaid",
  "sequenceDiagram",
  "    actor P as Person",
  "    participant A as App",
  "    participant G as Gateway",
  "    P->>A: Open the task",
  "    A->>+G: Ask for the task",
  "    loop Every 30 seconds",
  "        A->>G: Keep the session alive",
  "    end",
  "    alt Signed in",
  "        G-->>A: The task and its files",
  "    else Signed out",
  "        G--xA: Sign in again",
  "        A-->>P: Ask to sign in",
  "    end",
  "    G-->>-A: Done",
  "```",
].join("\n");

/** The deploy report: a drawn diagram, a kind not drawn yet, and one that doesn't read. */
const DIAGRAM_TEXT = [
  "# Deploy report",
  "",
  "How the nightly deploy runs, step by step.",
  "",
  "```mermaid",
  "sequenceDiagram",
  "    autonumber",
  "    participant CI as Build server",
  "    participant R as Registry",
  "    participant H as Home server",
  "    CI->>R: Push the image",
  "    R-->>CI: Stored",
  "    CI->>+H: Deploy the new image",
  "    Note right of H: Old one kept<br/>for a rollback",
  "    opt Health check fails",
  "        H->>H: Roll back",
  "    end",
  "    H-->>-CI: Running",
  "```",
  "",
  "Where the disk goes:",
  "",
  "```mermaid",
  "pie title Disk use",
  '    "Logs" : 40',
  '    "Images" : 35',
  "```",
  "",
  "And by folder:",
  "",
  "```mermaid",
  "pie showData",
  "    title Where the space goes on the archive server, by folder and year",
  '    "Photos from the family archive, sorted by year" : 212',
  '    "Old system backups kept for a rollback" : 148',
  '    "Downloads" : 61',
  '    "Videos recorded on the doorbell camera" : 57.5',
  '    "Logs" : 40',
  '    "Music" : 23',
  '    "Mail attachments saved over the last three years" : 9',
  '    "Scratch" : 0.5',
  "```",
  "",
  "The services it touches:",
  "",
  "```mermaid",
  "classDiagram",
  "    Registry <|-- HomeServer",
  "```",
  "",
  "A draft that was never finished:",
  "",
  "```mermaid",
  "sequenceDiagram",
  "    CI->>R: Push",
  "    CI=>H: Deploy",
  "```",
  "",
].join("\n");

function diagramRows(start: number) {
  return later(
    start,
    "How does signing in reach the gateway? And send the deploy report.",
    `Like this:\n\n${SIGN_IN_DIAGRAM}\n\nAnd the report:`,
    [
      file(DIAGRAM_REPORT, "deploy-report.md", "text/markdown", DIAGRAM_TEXT.length),
      file(FLOW_REPORT, "disk-flowcharts.md", "text/markdown", FLOW_TEXT.length),
    ],
  );
}

/** The diagram scene's read: the deploy report's text. */
function diagramAnswer(artifactId: string): ChatFileRead | null {
  const text =
    artifactId === DIAGRAM_REPORT ? DIAGRAM_TEXT : artifactId === FLOW_REPORT ? FLOW_TEXT : null;
  if (text === null) return null;
  return {
    status: "content",
    mimeType: "text/markdown",
    bytes: text.length,
    transfer: { id: null, chunks: 1, data: btoa(text) },
  };
}

/** The presentation scene's decks, made once; the fourth is not a zip at all. */
let deckFilesMade: Record<string, Uint8Array> | null = null;
const deckFile = (id: string) => {
  deckFilesMade ??= {
    [DECK_TALK]: talkPptx(),
    [DECK_PICTURES]: picturesPptx(chartPicture()),
    [DECK_INHERITED]: inheritedPptx(),
    [DECK_LAUNCH]: launchPptx(chartPicture()),
    [DECK_LONG]: longPptx(210),
    [DECK_BROKEN]: new TextEncoder().encode("PK\u0003\u0004 this talk was never saved whole"),
  };
  return deckFilesMade[id] ?? null;
};

/** The presentation scene's later answer: six decks. */
function deckRows(start: number) {
  const deck = (id: string, name: string) => file(id, name, PPTX_TYPE, deckFile(id)!.length);
  return later(
    start,
    "Send the crew talk, the repairs report, the rota briefing, the launch deck, the readings and the old slides.",
    "Here they are.",
    [
      deck(DECK_TALK, "crew-talk.pptx"),
      deck(DECK_PICTURES, "repairs-report.pptx"),
      deck(DECK_INHERITED, "rota-briefing.pptx"),
      deck(DECK_LAUNCH, "volunteers-launch.pptx"),
      deck(DECK_LONG, "gauge-readings.pptx"),
      deck(DECK_BROKEN, "old-slides.pptx"),
    ],
  );
}

/** The presentation scene's reads: each deck's bytes as the host hands them over. */
function deckAnswer(artifactId: string): ChatFileRead | null {
  const data = deckFile(artifactId);
  return data
    ? {
        status: "content",
        mimeType: PPTX_TYPE,
        bytes: data.length,
        transfer: { id: null, chunks: 1, data: toBase64(data) },
      }
    : null;
}

const XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

/** The spreadsheet scene's workbooks, made once; the third is not a zip at all. */
let sheetFiles: Record<string, Uint8Array> | null = null;
const sheetFile = (id: string) => {
  sheetFiles ??= {
    [SHEET_BUDGET]: budgetXlsx(),
    [SHEET_LOG]: longXlsx(640, 5),
    [SHEET_BROKEN]: new TextEncoder().encode("PK\u0003\u0004 this rota was never saved whole"),
  };
  return sheetFiles[id] ?? null;
};
const DOCX_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

/** The Word scene's documents, made once; the third is not a zip at all. */
let wordFiles: Record<string, Uint8Array> | null = null;
const wordFile = (id: string) => {
  wordFiles ??= {
    [WORD_REPORT]: reportDocx(chartPicture()),
    [WORD_ROTA]: reviewedDocx(),
    [WORD_BROKEN]: new TextEncoder().encode("PK\u0003\u0004 these minutes were never saved whole"),
    [WORD_NOTES]: siteNotesDocx(),
    [WORD_ESSAY]: essayDocx(),
    [WORD_SURVEY]: layoutReportDocx(),
    [WORD_RAVINE]: longEssayDocx(true),
    [WORD_RAVINE_UNMARKED]: longEssayDocx(false),
    [WORD_STYLED]: styledEssayDocx(),
    [WORD_LISTS]: numberedListDocx(),
    [WORD_TABLES]: borderedTablesDocx(),
    [WORD_HEADED]: longEssayDocx(true, undefined, "course"),
    [WORD_HEADED_UNMARKED]: longEssayDocx(false, undefined, "course"),
    [WORD_COUNTED]: longEssayDocx(true, undefined, "count"),
    [WORD_LETTER]: letterDocx(),
    [WORD_BOOKLET]: bookletDocx(),
    [WORD_NOTICE]: noticeDocx(crewMark()),
  };
  return wordFiles[id] ?? null;
};
const SHOT = "artifact_managed_media_c0ffee12-5a7b-4c3d-9e8f-1a2b3c4d5e60";
const DOC_REPORT_PDF = "artifact_managed_media_d0c0a001-1b2c-4d3e-8f40-5a6b7c8d9e41";
const DOC_REPORT_WORD = "artifact_managed_media_d0c0a002-1b2c-4d3e-8f40-5a6b7c8d9e42";
const DOC_ROTA = "artifact_managed_media_d0c0a003-1b2c-4d3e-8f40-5a6b7c8d9e43";
const DOC_GUIDE_PDF = "artifact_managed_media_d0c0a004-1b2c-4d3e-8f40-5a6b7c8d9e44";
const DOC_GUIDE_WORD = "artifact_managed_media_d0c0a005-1b2c-4d3e-8f40-5a6b7c8d9e45";
const DOC_SURVEY_WORD = "artifact_managed_media_d0c0a006-1b2c-4d3e-8f40-5a6b7c8d9e46";
const DOC_SURVEY_NOTES = "artifact_managed_media_d0c0a007-1b2c-4d3e-8f40-5a6b7c8d9e47";

/** The trail report as one Letter page, in the words of its Word copy (`reportDocx`). ASCII only. */
function trailReportPdf(): string {
  const lines = [
    "Prepared for the volunteer crew after the spring walk of the ridge loop.",
    "Two bridges need work before summer, and one sign is missing.",
    "",
    "What we found",
    "Fern gully bridge: two boards cracked. The left rail is loose.",
    "Ridge top: the trail sign is gone.",
    "Old mill: the path is clear.",
    "",
    "Work, in order",
    "1. Replace the cracked boards.",
    "2. Put up a new sign at the ridge top.",
  ];
  const body = [
    "0.16 0.35 0.29 rg 0 652 612 140 re f",
    "BT /F2 28 Tf 1 1 1 rg 56 712 Td (Trail maintenance report) Tj ET",
    "BT /F1 12 Tf 1 1 1 rg 56 680 Td (Ridge loop, spring walk) Tj ET",
    ...lines.map((line, index) =>
      line ? `BT /F1 12 Tf 0.1 0.1 0.1 rg 56 ${600 - index * 22} Td (${line}) Tj ET` : "",
    ),
  ]
    .filter(Boolean)
    .join("\n");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R /F2 6 0 R >> >> /Contents 4 0 R >>",
    `<< /Length ${body.length} >>\nstream\n${body}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>",
  ];
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((each, index) => {
    offsets.push(out.length);
    out += `${index + 1} 0 obj\n${each}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) out += `${String(offset).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return out;
}

/** The document scene's files, made once. */
let documentFiles: Record<string, { data: Uint8Array; type: string }> | null = null;
const documentFile = (id: string) => {
  const pdf = (text: string) => ({
    data: new TextEncoder().encode(text),
    type: "application/pdf",
  });
  documentFiles ??= {
    [DOC_REPORT_PDF]: pdf(trailReportPdf()),
    [DOC_REPORT_WORD]: { data: reportDocx(chartPicture()), type: DOCX_TYPE },
    [DOC_ROTA]: { data: reviewedDocx(), type: DOCX_TYPE },
    [DOC_GUIDE_PDF]: pdf(fieldGuidePdf()),
    [DOC_GUIDE_WORD]: { data: essayDocx(), type: DOCX_TYPE },
    [DOC_SURVEY_WORD]: { data: layoutReportDocx(), type: DOCX_TYPE },
    [DOC_SURVEY_NOTES]: {
      data: new TextEncoder().encode(
        "# Alder Creek water survey\n\nReadings from the footbridge, the orchard bend and the culvert, first week of July.\n",
      ),
      type: "text/markdown",
    },
  };
  return documentFiles[id] ?? null;
};

/** Which document each of the scene's files is a format of, as the engine recorded it: by a UUID. */
const DOCUMENTS: Record<string, { id: string; name: string }> = {
  [DOC_REPORT_PDF]: { id: "d0c0e001-1b2c-4d3e-8f40-5a6b7c8d9e51", name: "Trail report" },
  [DOC_REPORT_WORD]: { id: "d0c0e001-1b2c-4d3e-8f40-5a6b7c8d9e51", name: "Trail report" },
  [DOC_GUIDE_PDF]: { id: "d0c0e002-1b2c-4d3e-8f40-5a6b7c8d9e52", name: "Ridge loop guide" },
  [DOC_GUIDE_WORD]: { id: "d0c0e002-1b2c-4d3e-8f40-5a6b7c8d9e52", name: "Ridge loop guide" },
  [DOC_SURVEY_WORD]: { id: "d0c0e003-1b2c-4d3e-8f40-5a6b7c8d9e53", name: "Creek survey" },
  [DOC_SURVEY_NOTES]: { id: "d0c0e003-1b2c-4d3e-8f40-5a6b7c8d9e53", name: "Creek survey" },
};

/** A made-up PDF of `count` small pages, each with one line naming it. */
export function manyPagesPdf(count: number): string {
  // 1 the catalog, 2 the page tree, 3 the font; then each page and its content, from 4.
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  const kids: string[] = [];
  for (let page = 1; page <= count; page += 1) {
    const id = objects.length + 1;
    const body = `BT /F1 14 Tf 24 120 Td (Survey sheet ${page}) Tj ET`;
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Resources << /Font << /F1 3 0 R >> >> /Contents ${id + 1} 0 R >>`,
      `<< /Length ${body.length} >>\nstream\n${body}\nendstream`,
    );
    kids.push(`${id} 0 R`);
  }
  objects[1] = `<< /Type /Pages /Kids [${kids.join(" ")}] /Count ${count} >>`;
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((body, index) => {
    offsets.push(out.length);
    out += `${index + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) out += `${String(offset).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return out;
}

/** The pane scene's long PDF and long text: more than the pane draws of each. */
export const LIMITS_PDF_PAGES = 120;
export const LIMITS_NOTES = Array.from(
  { length: 6_000 },
  (_, index) =>
    `${String(index + 1).padStart(4, "0")} lake loop: water level ${(index % 9) + 1} cm`,
).join("\n");

/** The made-up report and script the pane scene's bot hands over. */
export const PANE_REPORT =
  "# Disk report\n\nThe volume is **82% full**. The largest folders:\n\n- `cache/` 41 GB\n- `logs/` 12 GB\n\nClearing the cache frees most of it.\n";
export const PANE_SCRIPT =
  '# Free space by folder, largest first.\nimport shutil\nfrom pathlib import Path\n\n\ndef sizes(root: Path) -> list[tuple[str, int]]:\n    """Each folder under root and its size in bytes."""\n    out = []\n    for folder in root.iterdir():\n        if folder.is_dir():\n            out.append((folder.name, sum(f.stat().st_size for f in folder.rglob("*"))))\n    return sorted(out, key=lambda pair: pair[1], reverse=True)\n\n\nprint(shutil.disk_usage("/").free // 1_000_000_000, "GB free")\n';

/** The read scene's script: long, with "elevation" through it and one line past the pane. */
export const READ_SCRIPT = [
  "# Totals for each leg of the ridge loop, from the logger's readings.",
  "from dataclasses import dataclass",
  "from statistics import mean",
  "",
  "",
  "@dataclass",
  "class Reading:",
  "    km: float",
  "    elevation: float",
  "    minutes: float",
  "",
  "",
  ...Array.from({ length: 12 }, (_, leg) => [
    `def leg_${leg + 1}(readings: list[Reading]) -> dict[str, float]:`,
    `    """Leg ${leg + 1}: distance, climb and pace."""`,
    "    climb = sum(",
    "        max(0.0, b.elevation - a.elevation) for a, b in zip(readings, readings[1:])",
    "    )",
    "    return {",
    '        "km": readings[-1].km - readings[0].km,',
    '        "climb_m": climb,',
    `        "pace": mean(r.minutes for r in readings) * ${leg + 2},`,
    "    }",
    "",
    "",
  ]).flat(),
  'LEGS = ["Lake", "Pine gap", "Ridge", "Saddle", "Summit", "Scree", "Long descent", "Creek", "Meadow", "Old road", "Car park", "Lake again"]  # every stop on the loop, in order',
  "",
  'print("Done:", len(LEGS), "legs")',
  "",
].join("\n");

/** The read scene's notes: a few long lines, each a paragraph. */
export const READ_NOTES = [
  "Trip notes, ridge loop, second weekend.",
  "",
  "Saturday: we left the lake car park at seven and took the pine gap path, which is steeper than the map suggests for the first two kilometres, then levels out along the old fire road until the ridge turn-off by the water tank.",
  "The ridge itself is wide and easy for most of its length, but the last section before the saddle is loose scree, so poles help, and it is worth waiting for the morning cloud to lift before crossing it.",
  "Sunday: the long descent to the creek took longer than planned because of the mud below the meadow; the creek was low enough to cross on the stones, and the old road back to the car park was dry.",
  "",
  "Next time: start earlier, carry two litres each, and check the forecast for wind on the ridge.",
  "",
].join("\n");

/** The read scene's report: headings, a list and a fenced block, with "ridge" through it. */
export const READ_REPORT = [
  "# Ridge loop report",
  "",
  "Two days, **31 km**, and 1,420 m of climb. The ridge was the best part.",
  "",
  "## Legs",
  "",
  "- Lake to pine gap: 6 km, steady climb",
  "- Pine gap to the ridge: 9 km along the old fire road",
  "- Ridge to the saddle: 4 km, loose at the end",
  "- Saddle back to the lake: 12 km, mostly downhill",
  "",
  "## Totals",
  "",
  "```python",
  'print("ridge", 31, "km")',
  "```",
  "",
  "Next time we would camp on the ridge and see the sunrise.",
  "",
].join("\n");

/** A made-up picture of a ridge, 96 by 64 pixels. */
const RIDGE_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAGAAAABACAIAAABqVuVZAAAAoElEQVR42u3Q0QmAIBQAQDcpGqTdW6Y5+i5CQrL0eXATXJrmhYykQJAgQYIECRIkCEGCBAkSJEiQIAQJEiRIkCBBghB0su7bRdKRl3QMGlTWETborY4gQfU6ugz6sqODoH87mgtqrePnoPY7Pg3qsaNiUIyO14KidhQGjdPxKGjkjpsgBYIECRIkSJAgQQgSJEiQIEGCBCFIkCBBggRFcACzp29HtLfWcQAAAABJRU5ErkJggg==";
const RIDGE_HTML =
  "<!doctype html><html><body><h1>Ridge day</h1><p>The ridge was the best part of the loop.</p></body></html>";

const file = (id: string, name: string, type: string, size: number): TaskFile => ({
  id,
  name,
  type,
  size,
});

/** A later answer, two minutes after the first: the person's ask, the bot's reply and its files. */
const later = (start: number, ask: string, reply: string, files: TaskFile[]): Exchange[] => [
  {
    ask,
    at: start + 120 * SECOND,
    turn: "run-files-3",
    reply,
    repliedAt: start + 122 * SECOND,
    files,
  },
];

function rows(start: number): Exchange[] {
  const pdf = reviewsDraftPdf();
  return [
    {
      ask: "Put both trail reviews in one PDF and attach it.",
      at: start,
      turn: "run-files-1",
      work: [
        {
          id: "call_write_1",
          kind: "file_change",
          title: "reports/reviews-draft.pdf",
          changes: [{ path: "reports/reviews-draft.pdf", kind: "made" }],
        },
      ],
      reply: "Both reviews are in this two-page draft.",
      repliedAt: start + 3 * SECOND,
      files: [
        file(PDF, "reviews-draft.pdf", "application/pdf", pdf.length),
        file(NOTES, "reviews.txt", "text/plain", 55),
        file(PHOTOS, "trail-photos.zip", "application/zip", 6_291_456),
        file(MEMO, "voice-note.wav", "audio/wav", 182_444),
      ],
    },
    {
      ask: "And the route as a spreadsheet?",
      at: start + 60 * SECOND,
      turn: "run-files-2",
      reply: "",
      repliedAt: start + 62 * SECOND,
      files: [file(ROUTE, "route.csv", "text/csv", 1_204)],
    },
  ];
}

/** The pane scene's later answer: a report, a script, a file elsewhere and one with no content. */
function paneRows(start: number) {
  return later(
    start,
    "Write up the disk report, and the script you used.",
    "Here are the report and the script.",
    [
      file(REPORT, "disk-report.md", "text/markdown", PANE_REPORT.length),
      file(SCRIPT, "disk_sizes.py", "text/x-python", PANE_SCRIPT.length),
      file(FAQ, "lending-faq.pdf", "application/pdf", 48_213),
      file(LOG, "cleanup.log", "text/plain", 2_048),
    ],
  );
}

/** The kinds scene's later answer: a table, JSON three ways, an SVG, a recording and a video. */
function kindRows(start: number) {
  return later(
    start,
    "Send the loop as a table, the plan, the map and the recordings.",
    "Here they are.",
    [
      file(TABLE, "loop-stops.csv", "text/csv", KINDS_TABLE.length),
      file(PLAN, "plan.json", "application/json", KINDS_JSON.length),
      file(BROKEN, "draft-plan.json", "application/json", KINDS_BROKEN_JSON.length),
      file(DEEP, "nested.json", "application/json", KINDS_DEEP_JSON.length),
      file(MAP, "loop-map.svg", "image/svg+xml", KINDS_SVG.length),
      file(TONE, "trail-tone.wav", "audio/wav", toneWav().length),
      file(CLIP, "ridge-clip.webm", "video/webm", 2_201),
      file(READINGS, "readings.csv", "text/csv", KINDS_LARGE_TABLE.length),
    ],
  );
}

/** The guide scene's later answer: a field guide of 40 pages. */
function guideRows(start: number) {
  return later(
    start,
    "Put the whole field guide in one PDF.",
    "Here is the guide, all forty pages.",
    [
      file(GUIDE, "lake-and-ridge-field-guide.pdf", "application/pdf", fieldGuidePdf().length),
      file(SKETCH, "loop-sketch.pdf", "application/pdf", sketchPdf().length),
    ],
  );
}

/** The read scene's later answer: a script, notes, a report, a picture and a page. */
function readRows(start: number) {
  return later(
    start,
    "Send the leg script, your notes and the report, with the ridge picture and page.",
    "Here they are.",
    [
      file(STATS, "trail_stats.py", "text/x-python", READ_SCRIPT.length),
      file(TRIP, "trip-notes.txt", "text/plain", READ_NOTES.length),
      file(TRIP_REPORT, "trip-report.md", "text/markdown", READ_REPORT.length),
      file(RIDGE_PICTURE, "ridge.png", "image/png", 217),
      file(RIDGE_PAGE, "ridge-day.html", "text/html", RIDGE_HTML.length),
    ],
  );
}

/** The read scene's reads: each file's bytes as the host hands them over. */
function readAnswer(artifactId: string): ChatFileRead | null {
  const content = (data: string, mimeType: string, bytes: number): ChatFileRead => ({
    status: "content",
    mimeType,
    bytes,
    transfer: { id: null, chunks: 1, data },
  });
  const text = (value: string, mimeType: string) => content(btoa(value), mimeType, value.length);
  switch (artifactId) {
    case STATS:
      return text(READ_SCRIPT, "text/x-python");
    case TRIP:
      return text(READ_NOTES, "text/plain");
    case TRIP_REPORT:
      return text(READ_REPORT, "text/markdown");
    case RIDGE_PICTURE:
      return content(RIDGE_PNG, "image/png", 217);
    case RIDGE_PAGE:
      return text(RIDGE_HTML, "text/html");
    default:
      return null;
  }
}

/** The Word scene's later answer: three documents. */
function wordRows(start: number) {
  const word = (id: string, name: string) => file(id, name, DOCX_TYPE, wordFile(id)!.length);
  return later(
    start,
    "Send the trail report, the crew rota, last month's minutes and the site notes.",
    "Here they are.",
    [
      word(WORD_REPORT, "trail-report.docx"),
      word(WORD_ROTA, "crew-rota.docx"),
      word(WORD_BROKEN, "old-minutes.docx"),
      word(WORD_NOTES, "site-notes.docx"),
    ],
  );
}

/** The picture scene's later answer: a screenshot as a file. */
function pictureRows(start: number) {
  return later(start, "Send me a screenshot of the cache report.", "Here it is.", [
    file(SHOT, "cache-report.png", "image/png", cacheScreenshot().length),
  ]);
}

/** The turned scene's later answer: a PDF of turned pages. */
function turnedRows(start: number) {
  return later(start, "Send the map notes as a PDF.", "Here they are, laid out as the map is.", [
    file(TURNED, "map-notes.pdf", "application/pdf", turnedPdf().length),
  ]);
}

/** The spreadsheet scene's later answer: three workbooks. */
function sheetRows(start: number) {
  const sheet = (id: string, name: string) => file(id, name, XLSX_TYPE, sheetFile(id)!.length);
  return later(start, "Send the trail budget, the gauge log and the old rota.", "Here they are.", [
    sheet(SHEET_BUDGET, "trail-budget.xlsx"),
    sheet(SHEET_LOG, "gauge-log.xlsx"),
    sheet(SHEET_BROKEN, "old-rota.xlsx"),
  ]);
}

/** The spreadsheet scene's reads: each workbook's bytes as the host hands them over. */
function sheetAnswer(artifactId: string): ChatFileRead | null {
  const data = sheetFile(artifactId);
  return data
    ? {
        status: "content",
        mimeType: XLSX_TYPE,
        bytes: data.length,
        transfer: { id: null, chunks: 1, data: toBase64(data) },
      }
    : null;
}

/** The Word pages scene's answer: an essay and a survey, each set as its file sets it. */
function wordPageRows(start: number) {
  const word = (id: string, name: string) => file(id, name, DOCX_TYPE, wordFile(id)!.length);
  return later(
    start,
    "Send the fern essay, the creek survey and both copies of the ravine essay.",
    "Here they are.",
    [
      word(WORD_ESSAY, "fern-essay.docx"),
      word(WORD_SURVEY, "creek-survey.docx"),
      word(WORD_RAVINE, "ravine-essay.docx"),
      word(WORD_RAVINE_UNMARKED, "ravine-essay-unmarked.docx"),
    ],
  );
}

/** The Word frames scene's answer: documents that draw headers and footers. */
function wordFrameRows(start: number) {
  const word = (id: string, name: string) => file(id, name, DOCX_TYPE, wordFile(id)!.length);
  return later(
    start,
    "Send the essay with its running head, the autumn letter, the booklet and the notice.",
    "Here they are.",
    [
      word(WORD_HEADED, "ravine-essay-headed.docx"),
      word(WORD_HEADED_UNMARKED, "ravine-essay-headed-unmarked.docx"),
      word(WORD_COUNTED, "ravine-essay-counted.docx"),
      word(WORD_LETTER, "autumn-letter.docx"),
      word(WORD_BOOKLET, "ridge-booklet.docx"),
      word(WORD_NOTICE, "crew-notice.docx"),
    ],
  );
}

/** The Word styles scene's answer: an essay styled, lists at their indents, tables with borders. */
function wordStyleRows(start: number) {
  const word = (id: string, name: string) => file(id, name, DOCX_TYPE, wordFile(id)!.length);
  return later(
    start,
    "Send the moss essay, the work list, the readings tables and the crew rota.",
    "Here they are.",
    [
      word(WORD_STYLED, "moss-essay.docx"),
      word(WORD_LISTS, "work-list.docx"),
      word(WORD_TABLES, "readings-tables.docx"),
      word(WORD_ROTA, "crew-rota.docx"),
    ],
  );
}

/** The Word scene's reads: each document's bytes as the host hands them over. */
function wordAnswer(artifactId: string): ChatFileRead | null {
  const data = wordFile(artifactId);
  return data
    ? {
        status: "content",
        mimeType: DOCX_TYPE,
        bytes: data.length,
        transfer: { id: null, chunks: 1, data: toBase64(data) },
      }
    : null;
}

/** The kinds scene's reads: each file's bytes as the host hands them over. */
function kindAnswer(artifactId: string): ChatFileRead | null {
  const text = (value: string, mimeType: string) =>
    bytes(new TextEncoder().encode(value), mimeType);
  const bytes = (data: Uint8Array, mimeType: string): ChatFileRead => ({
    status: "content",
    mimeType,
    bytes: data.length,
    transfer: { id: null, chunks: 1, data: toBase64(data) },
  });
  switch (artifactId) {
    case TABLE:
      return text(KINDS_TABLE, "text/csv");
    case PLAN:
      return text(KINDS_JSON, "application/json");
    case BROKEN:
      return text(KINDS_BROKEN_JSON, "application/json");
    case DEEP:
      return text(KINDS_DEEP_JSON, "application/json");
    case MAP:
      return text(KINDS_SVG, "image/svg+xml");
    case TONE:
      return bytes(toneWav(), "audio/wav");
    case CLIP:
      return {
        status: "content",
        mimeType: "video/webm",
        bytes: 2_201,
        transfer: { id: null, chunks: 1, data: RIDGE_CLIP_WEBM },
      };
    case READINGS:
      return text(KINDS_LARGE_TABLE, "text/csv");
    case SHOT:
      return bytes(cacheScreenshot(), "image/png");
    case GUIDE:
      return text(fieldGuidePdf(), "application/pdf");
    case SKETCH:
      return text(sketchPdf(), "application/pdf");
    case TURNED:
      return text(turnedPdf(), "application/pdf");
    default:
      return null;
  }
}

/** The limits scene's later answer: a PDF of 120 pages and a text of 6,000 lines. */
function limitRows(start: number) {
  return later(
    start,
    "Attach the survey scans and the field log.",
    "Here are the scans and the log.",
    [
      file(SCANS, "survey-scans.pdf", "application/pdf", manyPagesPdf(LIMITS_PDF_PAGES).length),
      file(NOTES_LONG, "field-log.txt", "text/plain", LIMITS_NOTES.length),
    ],
  );
}

/** The document scene's answers: a guide earlier, then today a report in two formats and a rota. */
/** A file of the document scenes, with the document it is one format of when it is one. */
const sent = (id: string, name: string): TaskFile => ({
  ...file(id, name, documentFile(id)!.type, documentFile(id)!.data.length),
  ...(DOCUMENTS[id] && { document: DOCUMENTS[id] }),
});

function documentRows(earlier: number, start: number): Exchange[] {
  return [
    ...later(
      earlier,
      "Make me a guide to the ridge loop I can print and edit.",
      "Here is the guide, to print and to edit.",
      [sent(DOC_GUIDE_PDF, "ridge-guide.pdf"), sent(DOC_GUIDE_WORD, "ridge-guide.docx")],
    ),
    {
      ask: "Finish the trail report and send an editable copy too, with the crew rota.",
      at: start + 120 * SECOND,
      turn: "run-files-4",
      reply: "Here is the report as a PDF and in Word, and the rota.",
      repliedAt: start + 122 * SECOND,
      files: [
        sent(DOC_REPORT_PDF, "trail-report.pdf"),
        sent(DOC_REPORT_WORD, "trail-report.docx"),
        sent(DOC_ROTA, "crew-rota.docx"),
      ],
    },
  ];
}

/** The Word document scene's answer: a survey in Word and Markdown, so its cover is its Word file's. */
function wordDocumentRows(start: number): Exchange[] {
  return [
    {
      ask: "Send the creek survey to edit, and its notes.",
      at: start + 180 * SECOND,
      turn: "run-files-5",
      reply: "Here is the survey in Word, with its notes.",
      repliedAt: start + 182 * SECOND,
      files: [
        sent(DOC_SURVEY_WORD, "creek-survey.docx"),
        sent(DOC_SURVEY_NOTES, "creek-survey.md"),
      ],
    },
  ];
}

/** The document scene's reads: each file's bytes as the host hands them over. */
function documentAnswer(artifactId: string, chat?: Transcript): ChatFileRead | null {
  const file = documentFile(artifactId);
  if (!file) return null;
  // A scene can grow a document in the chat without making a multi-megabyte sample.
  // Like the engine client, decide whether it fits before returning any bytes.
  const large = chat?.items.some((item) =>
    item.files?.some(
      (each) => each.artifactId === artifactId && (each.sizeBytes ?? 0) > MAX_CHAT_FILE_BYTES,
    ),
  );
  if (large) return { status: "too-large", limit: MAX_CHAT_FILE_BYTES };
  return {
    status: "content",
    mimeType: file.type,
    bytes: file.data.length,
    transfer: { id: null, chunks: 1, data: toBase64(file.data) },
  };
}

/**
 * The conversation as a gateway's history gives it, for a scene opened on one (`gateway=on`): each
 * reply is one row, with an `attachment` block for each file it handed over, a picture among them,
 * and the first ends with the file the gateway couldn't hand over (an `attachment_error` block).
 * The engine draws a picture as one and records no file it didn't hand over.
 */
function gatewayHistory(exchanges: readonly Exchange[]) {
  let seq = 0;
  const meta = (runId?: string) => ({ id: `row-${++seq}`, seq, ...(runId && { runId }) });
  return exchanges.flatMap(({ ask, at, turn, work = [], reply, repliedAt, files = [] }, n) => [
    { role: "user", content: ask, timestamp: at, __openclaw: meta() },
    ...work.flatMap(({ id, title }) => [
      {
        role: "assistant",
        content: [{ type: "toolCall", id, name: "write", arguments: { path: title } }],
        timestamp: at,
        model: "scripted/dev-1",
        __openclaw: meta(turn),
      },
      {
        role: "toolResult",
        toolCallId: id,
        toolName: "write",
        content: [{ type: "text", text: `Successfully wrote ${title}` }],
        isError: false,
        timestamp: at,
        __openclaw: meta(turn),
      },
    ]),
    {
      role: "assistant",
      content: [
        ...(reply ? [{ type: "text", text: reply }] : []),
        ...files.map(({ id, name, type, size }) => ({
          type: "attachment",
          attachment: {
            artifactId: id,
            kind: "document",
            label: name,
            mimeType: type,
            sizeBytes: size,
          },
        })),
        ...(n === 0
          ? [
              {
                type: "attachment_error",
                attachment: {
                  code: "delivery-failed",
                  kind: "document",
                  label: "gps-track.bin",
                  mimeType: "application/octet-stream",
                },
              },
            ]
          : []),
      ],
      timestamp: repliedAt,
      model: "scripted/dev-1",
      __openclaw: meta(turn),
    },
  ]);
}

export function botFileScene(
  base: ClawtrateState,
  now: number,
  scene: BotFileScene = "bot-files",
): ClawtrateState {
  const start = now - 20 * 60 * SECOND;
  const earlier = now - 2 * 24 * 60 * 60 * SECOND;
  const cited = scene === "artifact-cited" || scene === "artifact-cited-older";
  const exchanges = [
    ...rows(
      scene === "artifact-earlier" ||
        scene === "artifact-document" ||
        scene === "artifact-word-document"
        ? earlier
        : start,
    ),
    ...(scene === "artifact-document" || scene === "artifact-word-document"
      ? documentRows(earlier, start)
      : []),
    ...(scene === "artifact-word-document" ? wordDocumentRows(start) : []),
    ...(scene === "artifact-table" || cited ? tableRows(start) : []),
    ...(cited ? citedRows(start) : []),
    ...(scene === "artifact-tsv" ? waterRows(start) : []),
    ...(scene === "artifact-chart" ? rotaRows(start) : []),
    ...(scene === "artifact-pane" ? paneRows(start) : []),
    ...(scene === "artifact-limits" ? limitRows(start) : []),
    ...(scene === "artifact-kinds" || scene === "artifact-earlier" ? kindRows(start) : []),
    ...(scene === "artifact-guide" ? guideRows(start) : []),
    ...(scene === "artifact-read" ? readRows(start) : []),
    ...(scene === "artifact-outline" ? outlineRows(start) : []),
    ...(scene === "artifact-word" ? wordRows(start) : []),
    ...(scene === "artifact-word-pages" ? wordPageRows(start) : []),
    ...(scene === "artifact-word-styles" ? wordStyleRows(start) : []),
    ...(scene === "artifact-word-frames" ? wordFrameRows(start) : []),
    ...(scene === "artifact-sheet" ? sheetRows(start) : []),
    ...(scene === "artifact-deck" ? deckRows(start) : []),
    ...(scene === "artifact-diagram" ? diagramRows(start) : []),
    ...(scene === "artifact-picture" ? pictureRows(start) : []),
    ...(scene === "artifact-turned" ? turnedRows(start) : []),
    ...(scene === "artifact-compare" ? compareRows(start) : []),
    ...(scene === "artifact-compare-long" ? longRows(start) : []),
  ];
  const history = base.connection.engine ? null : gatewayHistory(exchanges);
  const ctx: EngineContext = { sessionKey: OPEN_TASK, now, raw: new RawTable() };
  return {
    ...base,
    transcripts: {
      ...base.transcripts,
      [OPEN_TASK]: history
        ? {
            ...base.transcripts[OPEN_TASK]!,
            items: mapHistory(history),
            runs: runsFromHistory(history, null, ctx),
            outbox: [],
            approvals: [],
            questions: [],
          }
        : {
            ...exchanged(OPEN_TASK, "otto", exchanges, now),
            ...(scene === "artifact-cited-older" && { hasMore: true }),
          },
    },
  };
}

/**
 * The made-up files of an email a bot asks to send (visual/mail-card-engine.visual.spec.ts), by the
 * id the engine gives its own copy of each: their bytes as the host reads them.
 */
export const MAIL_FILE_TEXTS: Readonly<Record<string, { text: string; mimeType: string }>> = {
  "mail-file-racks": {
    text: "rack,used,free\nOne,71%,290 GB\nTwo,64%,360 GB\nThree,58%,420 GB\nFour,77%,230 GB\n",
    mimeType: "text/csv",
  },
  "mail-file-notes": {
    text: "Tuesday's cleanup\n\nOld logs on rack one were moved to the archive.\nRack four is next.\n",
    mimeType: "text/plain",
  },
  "mail-file-photos": { text: "PK not a real archive", mimeType: "application/zip" },
};

/** The host's read of a file: the PDF's bytes and the route's; the notes the gateway no longer has. */
export function botFileAnswer(command: { artifactId: string }, chat?: Transcript): ChatFileRead {
  const kind =
    documentAnswer(command.artifactId, chat) ??
    kindAnswer(command.artifactId) ??
    compareAnswer(command.artifactId) ??
    longAnswer(command.artifactId) ??
    readAnswer(command.artifactId) ??
    outlineAnswer(command.artifactId) ??
    wordAnswer(command.artifactId) ??
    sheetAnswer(command.artifactId) ??
    deckAnswer(command.artifactId) ??
    diagramAnswer(command.artifactId);
  if (kind) return kind;
  const table =
    tableAnswer(command.artifactId) ??
    rotaAnswer(command.artifactId) ??
    waterAnswer(command.artifactId);
  if (table) return table;
  if (command.artifactId === FAQ)
    return {
      status: "elsewhere",
      url: "https://help.library.example/files/lending-faq.pdf",
      host: "help.library.example",
      message: "This file is at help.library.example, outside the gateway.",
    };
  // A recording whose bytes aren't one: this device can't play it.
  if (command.artifactId === MEMO)
    return {
      status: "content",
      mimeType: "audio/wav",
      bytes: 16,
      transfer: { id: null, chunks: 1, data: btoa("RIFF not a wave.") },
    };
  if (command.artifactId === PHOTOS) return { status: "too-large", limit: MAX_CHAT_FILE_BYTES };
  if (command.artifactId === LOG)
    return { status: "unsupported", message: "The gateway lists this file, but not its content." };
  const pane =
    MAIL_FILE_TEXTS[command.artifactId] ??
    (command.artifactId === SCANS
      ? { text: manyPagesPdf(LIMITS_PDF_PAGES), mimeType: "application/pdf" }
      : command.artifactId === NOTES_LONG
        ? { text: LIMITS_NOTES, mimeType: "text/plain" }
        : command.artifactId === REPORT
          ? { text: PANE_REPORT, mimeType: "text/markdown" }
          : command.artifactId === SCRIPT
            ? { text: PANE_SCRIPT, mimeType: "text/x-python" }
            : null);
  if (pane)
    return {
      status: "content",
      mimeType: pane.mimeType,
      bytes: pane.text.length,
      transfer: { id: null, chunks: 1, data: btoa(pane.text) },
    };
  const text =
    command.artifactId === PDF
      ? reviewsDraftPdf()
      : command.artifactId === ROUTE
        ? "stop,km\nLake,0\nRidge,6\n"
        : null;
  if (text === null)
    return { status: "failed", message: "The gateway answered 404 for this file." };
  return {
    status: "content",
    mimeType: command.artifactId === PDF ? "application/pdf" : "text/csv",
    bytes: text.length,
    transfer: { id: null, chunks: 1, data: btoa(text) },
  };
}

/**
 * What this host saved, by name, as base64: a check reads it back. A file saved by its ids has its
 * id and no bytes; one of a bot's folder, by where it is.
 */
export type SavedFile = { name: string; data: string; fileId?: string; file?: WorkFilePlace };

/** Where every save of the fixture's host says its file is. */
export const SAVED_PLACE: SavedPlace = { id: "saved", showLabel: "Show in Finder" };

/** The host's save: it says "saved" only once it has the bytes, and waits while answers are held. */
export function botFileSave(
  saved: SavedFile[],
  later: (run: () => void) => void,
): (file: { name: string; data: ArrayBuffer }) => Promise<SaveResult> {
  return (file) =>
    new Promise((resolve) =>
      later(() => {
        let binary = "";
        for (const byte of new Uint8Array(file.data)) binary += String.fromCharCode(byte);
        saved.push({ name: file.name, data: btoa(binary) });
        resolve({ status: "saved", name: file.name, place: SAVED_PLACE });
      }),
    );
}

/** The host's save of a handed file by its ids, as the desktop app's on the engine: no bytes read. */
export function botFileSaveHanded(
  saved: SavedFile[],
  later: (run: () => void) => void,
): (file: { fileId: string; name: string }) => Promise<HandedSaveResult> {
  return (file) =>
    new Promise((resolve) =>
      later(() => {
        saved.push({ name: file.name, data: "", fileId: file.fileId });
        resolve({ status: "saved", name: file.name, place: SAVED_PLACE });
      }),
    );
}

/** The host's save of a file of a bot's folder, named by where it is: no bytes read. */
export function botFileSaveWork(
  saved: SavedFile[],
  later: (run: () => void) => void,
): (asked: { file: WorkFilePlace; name: string }) => Promise<HandedSaveResult> {
  return ({ file, name }) =>
    new Promise((resolve) =>
      later(() => {
        saved.push({ name, data: "", file });
        resolve({ status: "saved", name, place: SAVED_PLACE });
      }),
    );
}

/** The host's save of several of them into one folder, each named here by its id: no bytes read. */
export function botFilesSaveHanded(
  saved: SavedFile[],
  later: (run: () => void) => void,
): (files: { fileIds: string[] }) => Promise<HandedFilesSaveResult> {
  return ({ fileIds }) =>
    new Promise((resolve) =>
      later(() => {
        for (const fileId of fileIds) saved.push({ name: fileId, data: "", fileId });
        resolve({
          status: "done",
          files: fileIds.map((fileId) => ({ status: "saved", name: fileId })),
          place: SAVED_PLACE,
        });
      }),
    );
}
