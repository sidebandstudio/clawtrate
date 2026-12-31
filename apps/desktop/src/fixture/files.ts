// The Work pane's files on fixed data, for the fixture and the visual checks:
// Otto's disk task, its workspace, each file's content and every state the
// gateway's limits produce. Everything is invented, and the picture is drawn
// here. The address picks the state:
//
//   &files=loaded|loading|empty|error|stale|writing|commands|many|repo|tools|kinds
//                        (tools: a script, notes and a long report too, for the reader's tools)
//                        (kinds: a `data` folder in the workspace of tables, JSON, a drawing, a page)
//                        (save: an `out` folder in the workspace with a file no view draws, sent whole)
//                        (covers: PDFs sent whole on this Mac's engine (`wifi=`), as it sends them:
//                        one that draws, one that isn't a PDF, one that won't parse, one past the
//                        engine's limit; on a gateway, none is sent)
//                        (word-covers: covers' PDFs, and Word files sent whole on this Mac's engine:
//                        one that draws, one named a Word file that can't be read)
//                        (error: the first fetch fails; stale: every fetch after the first)
//   &checkout=1          the task works in a git checkout
//   &fileload=failed     the first opening of a file fails; Try again succeeds
//   window.fileReadsHeld while true, every opening of a file waits (its loading state)
//   window.fileListsHeld while true, every fetch of the task's list waits (its loading state)
//   window.fileReadsSeen when set to a list, every path read is added to it
//   window.ledgerChanged when true, report/ledger.pdf (files=covers) reads as a new version,
//                        changed a minute later, in its reads and in the lists fetched after

import {
  newRun,
  sha256Hex,
  toBase64,
  utf8Bytes,
  type BridgeCommand,
  type CheckoutDiff,
  type FileLimit,
  type FileRead,
  type Run,
  type Step,
  type TaskFile,
  type TaskFileList,
  type Transcript,
  type WorkspaceEntry,
  type WorkspacePage,
} from "@clawtrate/core";
import { OPEN_TASK } from "./data.ts";
import { KINDS_FILES } from "./files-kinds.ts";
import { TOOLS_NOTES, TOOLS_REPORT, TOOLS_SCRIPT } from "./files-tools.ts";
import { layoutReportDocx } from "../../../../packages/ui/test/docx-fixtures.ts";

const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

export const FILE_STATES = [
  "loaded",
  "loading",
  "empty",
  "error",
  "stale",
  "writing",
  "commands",
  "many",
  "repo",
  "tools",
  "kinds",
  "save",
  "covers",
  "word-covers",
] as const;
export type FileState = (typeof FILE_STATES)[number];

const MINUTE = 60_000;

/** The bytes of `out/archive.bin` in the save scene: not text, so no view draws them. */
const ARCHIVE = Uint8Array.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0x01, 0xfe, 0xff, 0x00, 0x2a]);

export type FileParams = {
  state: FileState | null;
  checkout: boolean;
  failFirstOpen: boolean;
  /** The app is on this Mac's engine (`?wifi=`), which sends a PDF whole; a gateway never does. */
  engine?: boolean;
};

export function fileParams(params: URLSearchParams): FileParams {
  const state = params.get("files");
  return {
    state: (FILE_STATES as readonly string[]).includes(state ?? "") ? (state as FileState) : null,
    checkout: params.get("checkout") === "1",
    failFirstOpen: params.get("fileload") === "failed",
    engine: params.has("wifi"),
  };
}

const NOTE_BEFORE =
  "# Disk on the media box, Nov 16\n\n- Disk was 94% full at 5:31 PM.\n- Largest: /var/lib/transcode-cache, about 180 GB.\n- Then: container images, about 40 GB; rotated logs, about 6 GB.\n";
const NOTE =
  "# Disk on the media box, Nov 16\n\n- Disk was 94% full at 5:31 PM; 61% after the move.\n- Largest: /var/lib/transcode-cache, about 180 GB.\n- Then: container images, about 40 GB; rotated logs, about 6 GB.\n\n## Changed\n\n- Moved the transcode cache to `transcode-cache.old`.\n- To undo, move it back.\n";
/** The note once the writing scene's edit has landed: what a read after it returns. */
const NOTE_WRITTEN = `${NOTE}- Checked again at 5:39 PM: still 61%.\n`;
const MEDIA_BOX = "Watch disk use. Report above 90%.\n";
const AGENTS =
  "# Otto\n\nYou are Otto, the operator for a small home server.\n\n- Check before you change. Read logs and configs first.\n- Report in this order: what you found, what you changed, what is left.\n";
const INVENTORY =
  "# Inventory\n\n| Machine | Role | Disk |\n|---|---|---|\n| media-box | media server, transcoding | 2 TB |\n| rack-1 | backups | 8 TB |\n| rack-2 | containers | 1 TB |\n\nTranscodes go to /var/lib/transcode-cache and are regenerated on demand.\n";

/** A patch as a write or edit tool's result carries it. */
const PATCH_NOTE =
  "--- notes/disk-2026-11-16.md\n+++ notes/disk-2026-11-16.md\n@@ -1,5 +1,10 @@\n # Disk on the media box, Nov 16\n \n-- Disk was 94% full at 5:31 PM.\n+- Disk was 94% full at 5:31 PM; 61% after the move.\n - Largest: /var/lib/transcode-cache, about 180 GB.\n - Then: container images, about 40 GB; rotated logs, about 6 GB.\n+\n+## Changed\n+\n+- Moved the transcode cache to `transcode-cache.old`.\n+- To undo, move it back.\n";
const PATCH_NOTE_CREATED = `--- notes/disk-2026-11-16.md\n+++ notes/disk-2026-11-16.md\n@@ -0,0 +1,5 @@\n${NOTE_BEFORE.replace(
  /\n$/,
  "",
)
  .split("\n")
  .map((line) => `+${line}`)
  .join("\n")}\n`;
const PATCH_MEDIA_BOX =
  "--- notes/media-box.md\n+++ notes/media-box.md\n@@ -0,0 +1,1 @@\n+Watch disk use. Report above 90%.\n";

// A picture drawn here: a bar chart, as an uncompressed PNG ------------------

function crc32(bytes: Uint8Array): number {
  let crc = ~0;
  for (const byte of bytes) {
    crc ^= byte;
    for (let k = 0; k < 8; k += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return ~crc >>> 0;
}

function png(
  width: number,
  height: number,
  pixel: (x: number, y: number) => [number, number, number],
): Uint8Array {
  const raw = new Uint8Array((width * 3 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (width * 3 + 1)] = 0;
    for (let x = 0; x < width; x += 1) {
      const at = y * (width * 3 + 1) + 1 + x * 3;
      const [r, g, b] = pixel(x, y);
      raw[at] = r;
      raw[at + 1] = g;
      raw[at + 2] = b;
    }
  }
  // zlib with stored blocks: no compression, so nothing but this file is needed.
  const blocks: number[] = [0x78, 0x01];
  for (let at = 0; at < raw.length; at += 65_535) {
    const size = Math.min(65_535, raw.length - at);
    blocks.push(
      at + size >= raw.length ? 1 : 0,
      size & 255,
      size >> 8,
      ~size & 255,
      (~size >> 8) & 255,
    );
    for (let i = 0; i < size; i += 1) blocks.push(raw[at + i]!);
  }
  let a = 1;
  let b = 0;
  for (const byte of raw) {
    a = (a + byte) % 65_521;
    b = (b + a) % 65_521;
  }
  blocks.push(b >> 8, b & 255, a >> 8, a & 255);
  const chunk = (type: string, data: Uint8Array) => {
    const body = new Uint8Array(4 + data.length);
    body.set([...type].map((c) => c.charCodeAt(0)));
    body.set(data, 4);
    const out = new Uint8Array(12 + data.length);
    const view = new DataView(out.buffer);
    view.setUint32(0, data.length);
    out.set(body, 4);
    view.setUint32(8 + data.length, crc32(body));
    return out;
  };
  const header = new Uint8Array(13);
  const hv = new DataView(header.buffer);
  hv.setUint32(0, width);
  hv.setUint32(4, height);
  header.set([8, 2, 0, 0, 0], 8);
  const parts = [
    Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header),
    chunk("IDAT", Uint8Array.from(blocks)),
    chunk("IEND", new Uint8Array()),
  ];
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/** Disk use before and after, by folder: four pairs of bars on a light ground. */
export function chartPicture(): Uint8Array {
  const bars = [
    [180, 0],
    [40, 40],
    [6, 6],
    [200, 200],
  ];
  return png(320, 180, (x, y) => {
    const row = Math.floor((y - 24) / 38);
    const inRow = (y - 24) % 38;
    if (row >= 0 && row < 4 && x >= 24) {
      const [before, after] = bars[row]!;
      const width = (value: number) => Math.max(2, Math.round((value / 200) * 270));
      if (inRow >= 2 && inRow < 14 && x < 24 + width(before!)) return [91, 141, 255];
      if (inRow >= 16 && inRow < 28 && x < 24 + width(after!)) return [69, 189, 245];
    }
    return [251, 251, 250];
  });
}

/** A crew's mark: a white peak on a green disc, on white, 48 pixels square. */
export function crewMark(): Uint8Array {
  return png(48, 48, (x, y) => {
    const [dx, dy] = [x - 23.5, y - 23.5];
    if (dx * dx + dy * dy > 23 * 23) return [255, 255, 255];
    // The peak: a triangle from the disc's lower third up to its middle's top.
    if (y >= 12 && y <= 34 && Math.abs(dx) <= (y - 12) * 0.75) return [255, 255, 255];
    return [10, 110, 92];
  });
}

/** Half a second of a 440 Hz tone, as 8 kHz mono 16-bit WAV. */
export function toneRecording(): Uint8Array {
  const rate = 8000;
  const samples = rate / 2;
  const out = new Uint8Array(44 + samples * 2);
  const view = new DataView(out.buffer);
  const text = (at: number, value: string) =>
    [...value].forEach((char, i) => view.setUint8(at + i, char.charCodeAt(0)));
  text(0, "RIFF");
  view.setUint32(4, 36 + samples * 2, true);
  text(8, "WAVE");
  text(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, "data");
  view.setUint32(40, samples * 2, true);
  for (let i = 0; i < samples; i += 1)
    view.setInt16(44 + i * 2, Math.round(Math.sin((2 * Math.PI * 440 * i) / rate) * 8000), true);
  return out;
}

/** A one-page PDF made for this fixture: a blue band, a title and a red block on a white page. */
export function coverPdf(): Uint8Array {
  const content =
    "0.13 0.35 0.65 rg 56 690 500 70 re f\nBT /F1 28 Tf 56 630 Td (Quarterly disk report) Tj ET\n0.75 0.2 0.2 rg 56 260 240 320 re f";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
  ];
  let pdf = "%PDF-1.7\n";
  const offsets = objects.map((body, index) => {
    const at = pdf.length;
    pdf += `${index + 1} 0 obj\n${body}\nendobj\n`;
    return at;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const at of offsets) pdf += `${String(at).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return utf8Bytes(pdf);
}

/** A PDF made for this fixture of `count` pages, each titled with `title` and its number. */
export function pagesPdf(title: string, count: number): Uint8Array {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${Array.from({ length: count }, (_, i) => `${4 + i * 2} 0 R`).join(" ")}] /Count ${count} >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  for (let page = 1; page <= count; page += 1) {
    const content = `BT /F1 28 Tf 56 700 Td (${title}, page ${page}) Tj ET`;
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + (page - 1) * 2} 0 R >>`,
      `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    );
  }
  let pdf = "%PDF-1.7\n";
  const offsets = objects.map((body, index) => {
    const at = pdf.length;
    pdf += `${index + 1} 0 obj\n${body}\nendobj\n`;
    return at;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const at of offsets) pdf += `${String(at).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return utf8Bytes(pdf);
}

/** One second of a solid blue 64 x 36 frame, VP8 in WebM, made for this fixture with ffmpeg's colour source. */
const CLIP_WEBM =
  "GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAAKwEU2bdLpNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHGTbuMU6uEElTDZ1OsggEiTbuMU6uEHFO7a1OsggKa7AEAAAAAAABZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmoCrXsYMPQkBNgIRMYXZmV0GETGF2ZkSJiECPQAAAAAAAFlSua9euAQAAAAAAAE7XgQFzxYgAAAAAAAAAAZyBACK1nIN1bmSIgQCGhVZfVlA4g4EBI+ODhAX14QDgkLCBQLqBJJqBAlWwhFW5gQFV7oEA7AEAAAAAAAACAAASVMNn0HNzzWPAi2PFiAAAAAAAAAABZ8iYRaOHRU5DT0RFUkSHi0xhdmMgbGlidnB4Z8ihRaOIRFVSQVRJT05Eh5MwMDowMDowMS4wMDAwMDAwMDAAH0O2dUEd54EAo8GBAACAkAMAnQEqQAAkAABHCIWFiIWEiAICAnWqA/gD+gIHO3nizzMeXgD+99Sf/5lzWg97/zLz/9uQ8vwqf/tsIKOWgQBkANEBAAEQEAAYABhYL/QACIwAAKOWgQDIANEBAAEQEAAYABhYL/QACIwAAKOWgQEsANEBAAEQEAAYABhYL/QACIwAAKOWgQGQANEBAAEQEAAYABhYL/QACIwAAKOWgQH0ANEBAAEQEAAYABhYL/QACIwAAKOWgQJYANEBAAEQEAAYABhYL/QACIwAAKOVgQK8ALEBAAEQEBRgAGFgv9AAIjAAo5aBAyAA0QEAARAQABgAGFgv9AAIjAAAo5aBA4QA0QEAARAQABgAGFgv9AAIjAAAHFO7a5G7j7OBALeK94EB8YIBd/CBAw==";

export function blueClip(): Uint8Array {
  return Uint8Array.from(atob(CLIP_WEBM), (char) => char.charCodeAt(0));
}

// The task's files and the workspace ----------------------------------------

type FixtureFile = {
  path: string;
  kind: "modified" | "read";
  ago: number;
  content?: Uint8Array;
  text?: string;
  mimeType?: string;
  size?: number;
  /** What the readers say instead of content. */
  limit?: FileLimit;
  missing?: boolean;
};

function taskFiles(now: number, params: FileParams): FixtureFile[] {
  const picture = chartPicture();
  const files: FixtureFile[] = [
    {
      path: "notes/disk-2026-11-16.md",
      kind: "modified",
      ago: 4,
      text: NOTE,
      mimeType: "text/markdown",
    },
    {
      path: "notes/media-box.md",
      kind: "modified",
      ago: 26 * 60,
      text: MEDIA_BOX,
      mimeType: "text/markdown",
    },
    { path: "charts/usage.png", kind: "modified", ago: 3, content: picture, mimeType: "image/png" },
    { path: "AGENTS.md", kind: "read", ago: 60 * 24 * 3, text: AGENTS, mimeType: "text/markdown" },
    {
      path: "notes/voice-memo.wav",
      kind: "read",
      ago: 40,
      content: toneRecording(),
      mimeType: "audio/wav",
    },
    {
      path: "notes/rack-clip.webm",
      kind: "read",
      ago: 45,
      content: blueClip(),
      mimeType: "video/webm",
    },
    // A picture the reader sends that this device cannot draw: bytes that are not a picture.
    {
      path: "charts/scan.heic",
      kind: "read",
      ago: 50,
      content: Uint8Array.from({ length: 2048 }, (_, i) => (i * 7) & 255),
      mimeType: "image/heic",
    },
    {
      path: "inventory.md",
      kind: "read",
      ago: 60 * 24 * 7,
      text: INVENTORY,
      mimeType: "text/markdown",
    },
    {
      path: "logs/transcode.log",
      kind: "read",
      ago: 11,
      size: 3_565_158,
      limit: { code: "text-too-large", size: 3_565_158, limit: 262_144 },
    },
    {
      path: "notes/receipts.pdf",
      kind: "read",
      ago: 60 * 24 * 2,
      size: 48_213,
      mimeType: "application/pdf",
      limit: { code: "not-text-or-media", mimeType: "application/pdf" },
    },
    params.state === "repo"
      ? {
          path: "notes/cache-walkthrough.mp4",
          kind: "read",
          ago: 30,
          size: 412_000,
          limit: { code: "media-in-repository", media: "video" },
        }
      : {
          path: "notes/cache-walkthrough.mp4",
          kind: "read",
          ago: 30,
          size: 14_680_064,
          limit: { code: "media-too-large", size: 14_680_064, limit: 1_048_576, media: "video" },
        },
  ];
  if (params.state === "many") {
    for (let i = 1; i <= 33; i += 1)
      files.push({
        path: `logs/rotate-${String(i).padStart(2, "0")}.log`,
        kind: "read",
        ago: 60 + i,
        text: `rotated ${i}\n`,
      });
  }
  if (params.state === "tools")
    files.push(
      {
        path: "notes/cleanup-report.md",
        kind: "modified",
        ago: 2,
        text: TOOLS_REPORT,
        mimeType: "text/markdown",
      },
      {
        path: "free_space.py",
        kind: "read",
        ago: 5,
        text: TOOLS_SCRIPT,
        mimeType: "text/x-python",
      },
      {
        path: "notes/cleanup.txt",
        kind: "read",
        ago: 6,
        text: TOOLS_NOTES,
        mimeType: "text/plain",
      },
    );
  if (params.state === "word-covers")
    files.push(
      {
        path: "report/survey.docx",
        kind: "modified",
        ago: 1,
        content: layoutReportDocx(),
        mimeType: DOCX,
      },
      // Named a Word file, with a zip's start, but no document: its row keeps its icon.
      {
        path: "report/old-minutes.docx",
        kind: "modified",
        ago: 1,
        content: utf8Bytes("PK\u0003\u0004 these minutes were never saved whole"),
        mimeType: DOCX,
      },
    );
  if (params.state === "covers" || params.state === "word-covers")
    files.push(
      // Not a PDF, though named one: its row keeps its icon.
      {
        path: "report/scan.pdf",
        kind: "modified",
        ago: 1,
        content: Uint8Array.from({ length: 2048 }, (_, i) => (i * 13) & 255),
        mimeType: "application/pdf",
      },
      {
        path: "report/quarterly.pdf",
        kind: "modified",
        ago: 2,
        content: coverPdf(),
        mimeType: "application/pdf",
      },
      // A PDF's start, then bytes no PDF reader can read.
      {
        path: "report/draft.pdf",
        kind: "read",
        ago: 2,
        content: utf8Bytes(`%PDF-1.7\n${"no objects here\n".repeat(64)}`),
        mimeType: "application/pdf",
      },
      // PDFs of several pages, to read at a page and a zoom.
      {
        path: "report/ledger.pdf",
        kind: "read",
        ago: 2,
        content: pagesPdf("Ledger", 6),
        mimeType: "application/pdf",
      },
      {
        path: "report/minutes.pdf",
        kind: "read",
        ago: 2,
        content: pagesPdf("Minutes", 4),
        mimeType: "application/pdf",
      },
      // Past the rows' cap: never read for a cover. Past what the reader shows too: only Save gets it.
      {
        path: "report/archive.pdf",
        kind: "read",
        ago: 3,
        size: 6_291_456,
        mimeType: "application/pdf",
        limit: { code: "text-too-large", size: 6_291_456, limit: 5_242_880, savable: true },
      },
    );
  void now;
  return files;
}

/** The ledger's new version, when a check asked for it (`window.ledgerChanged`), is a minute newer. */
const ledgerChanged = (path: string) =>
  path === "report/ledger.pdf" &&
  (globalThis as { ledgerChanged?: boolean }).ledgerChanged === true;
const changedAt = (file: FixtureFile, now: number) =>
  now - file.ago * MINUTE + (ledgerChanged(file.path) ? MINUTE : 0);

function toTaskFile(file: FixtureFile, now: number): TaskFile {
  const bytes = file.content ?? (file.text !== undefined ? utf8Bytes(file.text) : null);
  return {
    path: file.path,
    workspacePath: file.path,
    name: file.path.split("/").pop()!,
    kind: file.kind,
    missing: file.missing === true,
    size: file.size ?? bytes?.length ?? null,
    updatedAt: changedAt(file, now),
  };
}

const WORKSPACE: Record<
  string,
  Array<{ name: string; kind: "file" | "directory"; ago: number; size?: number }>
> = {
  "": [
    { name: "charts", kind: "directory", ago: 3 },
    { name: "logs", kind: "directory", ago: 11 },
    { name: "notes", kind: "directory", ago: 4 },
    { name: "AGENTS.md", kind: "file", ago: 60 * 24 * 3, size: 220 },
    { name: "inventory.md", kind: "file", ago: 60 * 24 * 7, size: 352 },
  ],
  notes: [
    { name: "disk-2026-11-16.md", kind: "file", ago: 4, size: 361 },
    { name: "media-box.md", kind: "file", ago: 26 * 60, size: 34 },
    { name: "receipts.pdf", kind: "file", ago: 60 * 24 * 2, size: 48_213 },
    { name: "cache-walkthrough.mp4", kind: "file", ago: 30, size: 14_680_064 },
  ],
  charts: [{ name: "usage.png", kind: "file", ago: 3, size: 0 }],
  logs: Array.from({ length: 300 }, (_, i) => ({
    name: i === 0 ? "transcode.log" : `service-${String(i).padStart(3, "0")}.log`,
    kind: "file" as const,
    ago: 11 + i,
    size: i === 0 ? 3_565_158 : 2_048 + i,
  })),
};

// The runs that touched them, as the engine keeps them ----------------------

function fileStep(
  callId: string,
  toolName: string,
  path: string,
  at: number,
  status: Step["status"],
  patch: string | null,
  created: boolean | null,
): Step {
  return {
    id: `tool:${callId}`,
    kind: "tool",
    title: toolName === "read" ? `Read from ${path}` : `Write to ${path}`,
    toolName,
    toolCallId: callId,
    status,
    startedAt: at,
    endedAt: status === "running" ? null : at + 400,
    argsText: null,
    output: null,
    result: null,
    error: null,
    approvalId: null,
    failureKind: null,
    truncated: false,
    replaceable: false,
    correction: 0,
    continuation: null,
    raw:
      status === "running"
        ? null
        : {
            source: "history",
            runId: "fixture-files",
            call: null,
            result: { role: "toolResult", details: patch ? { patch, created, changed: true } : {} },
          },
    rawSize: null,
    // What the engine keeps of those details for the reading: the change they report.
    ...(status === "running" || !patch ? {} : { details: { changed: true, created } }),
    files: {
      paths: [path],
      changed: status === "done" && toolName !== "read" ? true : null,
      created,
    },
  };
}

/** A command's step: it names no file. */
function commandStep(step: Step): Step {
  const { files: _files, ...rest } = step;
  void _files;
  return { ...rest, title: "Run a command" };
}

/** Runs of the disk task with its file steps, by the same call ids its history shows. */
export function fileRuns(now: number, params: FileParams): Run[] {
  const yesterday = now - 24 * 60 * MINUTE - 3 * 60 * MINUTE;
  const earlier = newRun(
    "fixture-files-1",
    { state: "completed", origin: "history", bound: true },
    yesterday,
  );
  earlier.steps = [
    fileStep(
      "c3",
      "write",
      "notes/media-box.md",
      yesterday + 4 * MINUTE,
      "done",
      PATCH_MEDIA_BOX,
      true,
    ),
  ];
  const today = newRun(
    "fixture-files-2",
    { state: "completed", origin: "history", bound: true },
    now - 9 * MINUTE,
  );
  today.steps = [
    fileStep("c5", "read", "AGENTS.md", now - 8 * MINUTE, "done", null, null),
    fileStep(
      "c8",
      "write",
      "notes/disk-2026-11-16.md",
      now - 6 * MINUTE,
      "done",
      PATCH_NOTE_CREATED,
      true,
    ),
    fileStep(
      "c6",
      "write",
      "notes/disk-2026-11-16.md",
      now - 4 * MINUTE,
      "done",
      PATCH_NOTE,
      false,
    ),
  ];
  const runs = [earlier, today];
  if (params.state === "writing" || params.state === "commands") {
    const active = newRun(
      "fixture-files-3",
      { state: "running", origin: "gateway", bound: true },
      now - MINUTE,
    );
    active.steps =
      params.state === "writing"
        ? [
            fileStep("c9", "edit", "notes/disk-2026-11-16.md", now - 30_000, "running", null, null),
            fileStep("c10", "write", "notes/cleanup-plan.md", now - 20_000, "running", null, null),
          ]
        : [commandStep(fileStep("c11", "exec", "", now - 20_000, "done", null, null))];
    runs.push(active);
  }
  return runs;
}

/** The disk task's transcript with its file runs, for the Files scenes. */
export function withFileRuns(
  transcripts: Record<string, Transcript>,
  now: number,
  params: FileParams,
) {
  if (params.state === null) return transcripts;
  const disk = transcripts[OPEN_TASK];
  if (!disk) return transcripts;
  const runs = fileRuns(now, params);
  const active = runs.find((run) => run.state === "running");
  return {
    ...transcripts,
    [OPEN_TASK]: {
      ...disk,
      // A scene's own turns keep their runs: the engine keeps a turn's work in its run.
      runs: [...disk.runs, ...runs],
      live: active ? { runId: active.id, text: "" } : disk.live,
    },
  };
}

// The answers ----------------------------------------------------------------

const forever = new Promise<never>(() => {});

export function fileAnswers(now: number, params: FileParams) {
  const files = taskFiles(now, params);
  let lists = 0;
  let opens = 0;
  let noteReads = 0;
  const checkedAt = now - 4 * MINUTE;
  const list = (key: string): TaskFileList => ({
    key,
    root: "/srv/otto",
    folder:
      params.state === "repo"
        ? { kind: "repository", sameAsWorkspace: false }
        : { kind: "workspace", sameAsWorkspace: true },
    gitCheckout: params.checkout,
    // Scenes that are not about files show a task that has touched none. In the commands
    // scene, a refresh finds what the command did to a listed file: it removed it. As on the
    // gateway, a file only the command created does not join the task's list.
    files:
      params.state === "empty" || params.state === null
        ? []
        : params.state === "commands" && lists > 1
          ? files.map((file) =>
              file.path === "notes/media-box.md"
                ? { ...toTaskFile(file, now), missing: true }
                : toTaskFile(file, now),
            )
          : files.map((file) => toTaskFile(file, now)),
    // A list longer than the viewer's channel: the gateway listed more than this answer carries.
    omitted: params.state === "many" ? 7 : 0,
    checkedAt: params.state === "commands" && lists > 1 ? Date.now() : checkedAt,
  });
  // The workspace's `data` folder, in the kinds scene only: read from the workspace, never a task's.
  const kinds: FixtureFile[] =
    params.state === "kinds"
      ? KINDS_FILES.map(({ name, ...file }) => ({ ...file, path: `data/${name}`, kind: "read" }))
      : [];
  const folders: typeof WORKSPACE =
    params.state === "kinds"
      ? {
          ...WORKSPACE,
          "": [{ name: "data", kind: "directory", ago: 5 }, ...WORKSPACE[""]!],
          data: KINDS_FILES.map(({ name, text, ago, size }) => ({
            name,
            kind: "file",
            ago,
            size: size ?? utf8Bytes(text).length,
          })),
        }
      : params.state === "save"
        ? {
            ...WORKSPACE,
            "": [{ name: "out", kind: "directory", ago: 2 }, ...WORKSPACE[""]!],
            out: [{ name: "archive.bin", kind: "file", ago: 2, size: ARCHIVE.length }],
          }
        : WORKSPACE;
  const read = (path: string, workspace: boolean): FileRead => {
    // As the engine answers a file no view draws: its facts, its limit and its whole bytes.
    if (params.state === "save" && workspace && path === "out/archive.bin")
      return {
        status: "cannot-show",
        facts: {
          name: "archive.bin",
          path,
          size: ARCHIVE.length,
          updatedAt: now - 2 * MINUTE,
          mimeType: "application/octet-stream",
        },
        limit: { code: "not-text-or-media", mimeType: null },
        file: { bytes: ARCHIVE.length, transfer: { id: null, chunks: 1, data: toBase64(ARCHIVE) } },
      };
    const file =
      files.find((each) => each.path === path) ??
      (workspace ? kinds.find((each) => each.path === path) : undefined) ??
      null;
    if (!file) {
      const listed = WORKSPACE[
        path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : ""
      ]?.find((entry) => entry.name === path.split("/").pop());
      if (listed?.name.endsWith(".mp4"))
        return {
          status: "cannot-show",
          facts: {
            name: listed.name,
            path,
            size: listed.size ?? null,
            updatedAt: now - listed.ago * MINUTE,
            mimeType: null,
          },
          limit: { code: "media-outside-task", media: "video" },
        };
      return { status: "missing", facts: null };
    }
    const facts = {
      name: file.path.split("/").pop()!,
      path,
      size: toTaskFile(file, now).size,
      updatedAt: changedAt(file, now),
      mimeType: file.mimeType ?? null,
    };
    // A gateway's readers send no PDF or Word file at all.
    const whole = file.mimeType === "application/pdf" || file.mimeType === DOCX;
    if (whole && !params.engine)
      return {
        status: "cannot-show",
        facts,
        limit: { code: "not-text-or-media", mimeType: file.mimeType ?? null },
      };
    if (file.limit) return { status: "cannot-show", facts, limit: file.limit };
    // A PDF or Word file, as the engine sends one: no view of the reader's draws it, so its whole
    // bytes. `window.ledgerChanged`: a check sets it to have the ledger read as a new version.
    if (whole && file.content) {
      const content = ledgerChanged(path) ? pagesPdf("Ledger, revised", 6) : file.content;
      return {
        status: "cannot-show",
        facts,
        limit: { code: "not-text-or-media", mimeType: null },
        file: {
          bytes: content.length,
          transfer: { id: null, chunks: 1, data: toBase64(content) },
        },
      };
    }
    // In the writing scene, the note is read again once its edit lands, and has changed.
    if (params.state === "writing" && path === "notes/disk-2026-11-16.md") noteReads += 1;
    const written =
      params.state === "writing" && noteReads > 1 && path === "notes/disk-2026-11-16.md";
    const bytes = file.content ?? utf8Bytes(written ? NOTE_WRITTEN : (file.text ?? ""));
    // An SVG is text to the readers: no picture list of theirs has it.
    const media = file.mimeType === "image/svg+xml" ? "text" : file.mimeType?.split("/")[0];
    const kind = media === "image" || media === "audio" || media === "video" ? media : "text";
    return {
      status: "content",
      facts,
      // Recordings and videos come only from the task's asset reader.
      reader:
        kind === "audio" || kind === "video"
          ? "sessions.files.assets"
          : workspace
            ? "agents.workspace.get"
            : "sessions.files.get",
      kind,
      mimeType: file.mimeType ?? "text/plain",
      bytes: bytes.length,
      hash: sha256Hex(bytes),
      transfer: { id: null, chunks: 1, data: toBase64(bytes) },
    };
  };
  const diff: CheckoutDiff = {
    status: "ok",
    baseRef: "main",
    branch: "otto/disk-cleanup",
    mergeBase: { sha: "4f2a9c1", subject: "Start the notes" },
    file: {
      path: "notes/disk-2026-11-16.md",
      status: "added",
      additions: 10,
      deletions: 0,
      untracked: true,
      binary: false,
      patch: `@@ -0,0 +1,10 @@\n${NOTE.replace(/\n$/, "")
        .split("\n")
        .map((line) => `+${line}`)
        .join("\n")}\n`,
      truncated: false,
      cutByClient: false,
    },
  };

  return async (command: BridgeCommand): Promise<unknown> => {
    switch (command.type) {
      case "listTaskFiles": {
        lists += 1;
        if (params.state === "loading") return forever;
        const held = globalThis as { fileListsHeld?: boolean };
        while (held.fileListsHeld === true) await new Promise((wait) => setTimeout(wait, 20));
        // The first fetch fails; Try again succeeds.
        if (params.state === "error" && lists === 1)
          throw new Error("The gateway did not answer in time.");
        if (params.state === "stale" && lists > 1)
          throw new Error("The gateway did not answer in time.");
        return list(command.key);
      }
      case "readTaskFile":
      case "readWorkspaceFile": {
        // A picture's or a PDF's row reads it for its small picture: only a file opened counts as
        // an opening.
        if (!/\.(png|jpe?g|gif|webp|avif|bmp|pdf)$/i.test(command.path)) opens += 1;
        // `window.fileReadsSeen`: when a check sets it, every path read is added to it.
        (globalThis as { fileReadsSeen?: string[] }).fileReadsSeen?.push(command.path);
        // `window.fileReadsHeld`: a check holds every read of a file until it lets them go.
        const held = globalThis as { fileReadsHeld?: boolean };
        while (held.fileReadsHeld === true) await new Promise((wait) => setTimeout(wait, 20));
        if (params.failFirstOpen && opens === 1)
          return { status: "failed", message: "The gateway did not answer in time." };
        return read(command.path, command.type === "readWorkspaceFile");
      }
      case "listWorkspace": {
        const entries: WorkspaceEntry[] = (folders[command.path] ?? []).map((entry) => ({
          path: command.path ? `${command.path}/${entry.name}` : entry.name,
          name: entry.name,
          kind: entry.kind,
          size: entry.kind === "directory" ? null : (entry.size ?? null),
          updatedAt: now - entry.ago * MINUTE,
        }));
        const page = entries.slice(command.offset, command.offset + 250);
        const answer: WorkspacePage = {
          botId: command.botId,
          path: command.path,
          entries: page,
          totalEntries: entries.length,
          offset: command.offset,
          nextOffset: command.offset + page.length,
          checkedAt: now - MINUTE,
          missing: !(command.path in folders),
        };
        return answer;
      }
      case "readCheckoutDiff":
        return command.path === diff.file?.path ? diff : { ...diff, file: null };
      case "readFileChunk":
        throw new Error("No such transfer.");
      case "releaseFile":
        return;
      default:
        return undefined;
    }
  };
}

export const FILE_COMMANDS = new Set([
  "listTaskFiles",
  "readTaskFile",
  "readWorkspaceFile",
  "listWorkspace",
  "readCheckoutDiff",
  "readFileChunk",
  "releaseFile",
]);
