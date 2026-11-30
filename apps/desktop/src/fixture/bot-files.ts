// Files a bot handed over that aren't pictures, in the conversation (F-115).
// The history is written in the gateway's own shapes, as a development gateway
// recorded them (OpenClaw 2026.10.6, the `#attach` scenario): the bot's answer
// ends with `MEDIA:` lines, and the gateway's history gives its row an
// `attachment` block for each document, an `audio` block for a recording, and
// an `attachment_error` block for a file it couldn't hand over. A later answer
// is only a file. This host has a save of its own, as the desktop app does, so
// "Saved" shows once it has saved.

import {
  mapHistory,
  RawTable,
  runsFromHistory,
  type ChatFileRead,
  type ClawtrateState,
  type EngineContext,
  type SaveResult,
} from "@clawtrate/core";
import { reviewsDraftPdf } from "../../../../tools/dev-gateway/src/scripted-files.ts";
import { OPEN_TASK } from "./data.ts";

// `artifact-pane` adds a later answer with a Markdown report, a script, a file kept at an
// address outside the gateway and one the gateway lists without its content, for the Work
// pane's view of each (work-pane.md, section 13).
// `artifact-limits` instead adds an answer with a PDF of more pages, and a text of more lines,
// than the pane draws, for the sentence that says what it shows of each.
export const BOT_FILE_SCENES = ["bot-files", "artifact-pane", "artifact-limits"] as const;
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

/** The address a block names: never loaded, only the download the gateway issues is. */
const outgoing = (artifactId: string) =>
  `/api/chat/media/outgoing/${encodeURIComponent(OPEN_TASK)}/${artifactId.slice(-36)}/full`;
const attachment = (artifactId: string, label: string, mimeType: string, sizeBytes: number) => ({
  type: "attachment",
  attachment: {
    artifactId,
    url: outgoing(artifactId),
    kind: "document",
    label,
    mimeType,
    sizeBytes,
  },
});

function rows(start: number) {
  const meta = (id: string, runId: string | null, seq: number) => ({
    id,
    seq,
    ...(runId ? { runId } : {}),
  });
  const pdf = reviewsDraftPdf();
  return [
    {
      role: "user",
      content: "Put both trail reviews in one PDF and attach it.",
      timestamp: start,
      __openclaw: meta("row-1", null, 1),
    },
    {
      role: "assistant",
      content: [
        {
          type: "toolCall",
          id: "call_write_1",
          name: "write",
          arguments: { path: "reports/reviews-draft.pdf", content: pdf },
        },
      ],
      timestamp: start + SECOND,
      model: "scripted/dev-1",
      __openclaw: meta("row-2", "run-files-1", 2),
    },
    {
      role: "toolResult",
      toolCallId: "call_write_1",
      toolName: "write",
      content: [{ type: "text", text: `Successfully wrote ${pdf.length} bytes` }],
      isError: false,
      timestamp: start + 2 * SECOND,
      __openclaw: meta("row-3", "run-files-1", 3),
    },
    {
      role: "assistant",
      content: [
        { type: "text", text: "Both reviews are in this two-page draft." },
        attachment(PDF, "reviews-draft.pdf", "application/pdf", pdf.length),
        attachment(NOTES, "reviews.txt", "text/plain", 55),
        attachment(PHOTOS, "trail-photos.zip", "application/zip", 6_291_456),
        {
          type: "audio",
          artifactId: MEMO,
          url: outgoing(MEMO),
          openUrl: outgoing(MEMO),
          fileName: "voice-note.wav",
          mimeType: "audio/wav",
          playback: "native",
          sizeBytes: 182_444,
        },
        {
          type: "attachment_error",
          attachment: {
            code: "delivery-failed",
            kind: "document",
            label: "gps-track.bin",
            mimeType: "application/octet-stream",
          },
        },
      ],
      timestamp: start + 3 * SECOND,
      model: "scripted/dev-1",
      __openclaw: meta("row-4", "run-files-1", 4),
    },
    {
      role: "user",
      content: "And the route as a spreadsheet?",
      timestamp: start + 60 * SECOND,
      __openclaw: meta("row-5", null, 5),
    },
    {
      role: "assistant",
      content: [attachment(ROUTE, "route.csv", "text/csv", 1_204)],
      timestamp: start + 62 * SECOND,
      model: "scripted/dev-1",
      __openclaw: meta("row-6", "run-files-2", 6),
    },
  ];
}

/** The pane scene's later answer: a report, a script, a file elsewhere and one with no content. */
function paneRows(start: number) {
  return [
    {
      role: "user",
      content: "Write up the disk report, and the script you used.",
      timestamp: start + 120 * SECOND,
      __openclaw: { id: "row-7", seq: 7 },
    },
    {
      role: "assistant",
      content: [
        { type: "text", text: "Here are the report and the script." },
        attachment(REPORT, "disk-report.md", "text/markdown", PANE_REPORT.length),
        attachment(SCRIPT, "disk_sizes.py", "text/x-python", PANE_SCRIPT.length),
        attachment(FAQ, "lending-faq.pdf", "application/pdf", 48_213),
        attachment(LOG, "cleanup.log", "text/plain", 2_048),
      ],
      timestamp: start + 122 * SECOND,
      model: "scripted/dev-1",
      __openclaw: { id: "row-8", seq: 8, runId: "run-files-3" },
    },
  ];
}

/** The limits scene's later answer: a PDF of 120 pages and a text of 6,000 lines. */
function limitRows(start: number) {
  return [
    {
      role: "user",
      content: "Attach the survey scans and the field log.",
      timestamp: start + 120 * SECOND,
      __openclaw: { id: "row-7", seq: 7 },
    },
    {
      role: "assistant",
      content: [
        { type: "text", text: "Here are the scans and the log." },
        attachment(
          SCANS,
          "survey-scans.pdf",
          "application/pdf",
          manyPagesPdf(LIMITS_PDF_PAGES).length,
        ),
        attachment(NOTES_LONG, "field-log.txt", "text/plain", LIMITS_NOTES.length),
      ],
      timestamp: start + 122 * SECOND,
      model: "scripted/dev-1",
      __openclaw: { id: "row-8", seq: 8, runId: "run-files-3" },
    },
  ];
}

export function botFileScene(
  base: ClawtrateState,
  now: number,
  scene: BotFileScene = "bot-files",
): ClawtrateState {
  const start = now - 20 * 60 * SECOND;
  const history = [
    ...rows(start),
    ...(scene === "artifact-pane" ? paneRows(start) : []),
    ...(scene === "artifact-limits" ? limitRows(start) : []),
  ];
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

/** The host's read of a file: the PDF's bytes and the route's; the notes the gateway no longer has. */
export function botFileAnswer(command: { artifactId: string }): ChatFileRead {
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
  if (command.artifactId === LOG)
    return { status: "unsupported", message: "The gateway lists this file, but not its content." };
  const pane =
    command.artifactId === SCANS
      ? { text: manyPagesPdf(LIMITS_PDF_PAGES), mimeType: "application/pdf" }
      : command.artifactId === NOTES_LONG
        ? { text: LIMITS_NOTES, mimeType: "text/plain" }
        : command.artifactId === REPORT
          ? { text: PANE_REPORT, mimeType: "text/markdown" }
          : command.artifactId === SCRIPT
            ? { text: PANE_SCRIPT, mimeType: "text/x-python" }
            : null;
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

/** What this host saved, by name, as base64: a check reads it back. */
export type SavedFile = { name: string; data: string };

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
        resolve({ status: "saved", name: file.name });
      }),
    );
}
