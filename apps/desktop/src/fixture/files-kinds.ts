// Files in Otto's workspace that a bot could also hand over (F-637), in the `files=kinds` state
// (`files.ts`): a table, JSON laid out, JSON that doesn't parse, JSON nested too deep, a table
// larger than a preview draws, an SVG that tries what a picture must not do, and a page. They sit
// in the workspace's `data` folder only, with a table over what the workspace reader sends.
// Everything is made up here.

import type { FileLimit } from "@clawtrate/core";

/** Disk use by folder, with quoted fields, a quote written twice, a line break and an empty field. */
export const KINDS_DISK_TABLE =
  'folder,before_gb,after_gb,note\r\ntranscode cache,180,0,"Moved to transcode-cache.old"\r\ncontainer images,40,40,"In use, kept"\r\nrotated logs,6,6,"Weekly, ""keep 4"""\r\nmedia library,1210,1210,\r\nbackups,24,24,"Two copies;\r\none on rack-1"\r\n';

/** The cleanup plan as JSON on one line: the reader lays it out. */
export const KINDS_PLAN_JSON = JSON.stringify({
  machine: "media-box",
  disk_percent: { before: 94, after: 61 },
  steps: [
    { do: "measure", folder: "transcode cache", gb: 180 },
    { do: "move", folder: "transcode cache", to: "transcode-cache.old" },
    { do: "check", wait_minutes: 10 },
  ],
  keep: ["container images", "rotated logs"],
  undo_possible: true,
  owner: null,
});

/** The plan cut off before its end: it shows as text, and nothing says it is broken. */
export const KINDS_DRAFT_JSON = '{\n  "machine": "media-box",\n  "steps": [\n    { "do": "measure"';

/** JSON nested deeper than the reader lays out. */
export const KINDS_NESTED_JSON = `${"[".repeat(70)}"bottom"${"]".repeat(70)}`;

/** A table of 600 rows and 56 columns: more of each than a preview draws. */
export const KINDS_READINGS = Array.from({ length: 600 }, (_, row) =>
  Array.from({ length: 56 }, (_, column) =>
    row === 0 ? `reading ${column + 1}` : String(((row * 5 + column * 3) % 89) + 1),
  ).join(","),
).join("\n");

/**
 * Disk use before and after as a drawing, which also tries what a picture must not do: a script,
 * a handler, an outside picture, an outside stylesheet and an import. Drawn through an `<img>`,
 * none of them runs or loads.
 */
export const KINDS_USAGE_SVG = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<?xml-stylesheet href="https://styles.example/outside.css"?>',
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180" width="320" height="180">',
  '  <style>@import url("https://styles.example/import.css"); text { font-family: sans-serif; font-size: 12px; fill: #e6e9ef; }</style>',
  '  <script>document.title = "ran"; new Image().src = "https://pictures.example/ran.png";</script>',
  '  <rect width="320" height="180" rx="10" fill="#22303f"/>',
  '  <text x="16" y="26">Disk use</text>',
  '  <rect x="16" y="44" width="250" height="22" rx="4" fill="#e07a5f" onload="document.title = \'ran\'"/>',
  '  <text x="274" y="60">94%</text>',
  '  <rect x="16" y="78" width="163" height="22" rx="4" fill="#5b8dff"/>',
  '  <text x="187" y="94">61%</text>',
  // Just outside the drawing's box: the mark of a picture that didn't load is not drawn.
  '  <image href="https://pictures.example/outside.png" x="-1" y="-1" width="1" height="1"/>',
  '  <text x="16" y="132">Before and after the move</text>',
  "</svg>",
  "",
].join("\n");

/** A page with a script and an outside picture: drawn in its fence, neither runs nor loads. */
export const KINDS_STATUS_PAGE = [
  "<!doctype html>",
  '<html><head><meta charset="utf-8"><title>Media box</title>',
  "<style>body { font: 15px/1.5 sans-serif; margin: 24px; color: #1d2430; } h1 { font-size: 22px; } td { padding: 4px 12px 4px 0; }</style>",
  "</head><body>",
  "<h1>Media box</h1>",
  "<p>Disk at 61%, down from 94%.</p>",
  "<table><tr><td>Transcode cache</td><td>moved</td></tr><tr><td>Container images</td><td>kept</td></tr></table>",
  '<img src="https://pictures.example/outside.png" alt="">',
  '<script>document.title = "ran";</script>',
  "</body></html>",
  "",
].join("\n");

/** The `data` folder: each file's name, media type and text, or the limit its reader met. */
export const KINDS_FILES: Array<{
  name: string;
  mimeType: string;
  text: string;
  ago: number;
  size?: number;
  limit?: FileLimit;
}> = [
  { name: "disk-by-folder.csv", mimeType: "text/csv", text: KINDS_DISK_TABLE, ago: 5 },
  { name: "cleanup-plan.json", mimeType: "application/json", text: KINDS_PLAN_JSON, ago: 6 },
  { name: "draft-plan.json", mimeType: "application/json", text: KINDS_DRAFT_JSON, ago: 7 },
  { name: "nested.json", mimeType: "application/json", text: KINDS_NESTED_JSON, ago: 8 },
  { name: "readings.csv", mimeType: "text/csv", text: KINDS_READINGS, ago: 9 },
  // The workspace reader sends an SVG as the UTF-8 text it is: it is not on its list of pictures.
  { name: "usage.svg", mimeType: "image/svg+xml", text: KINDS_USAGE_SVG, ago: 10 },
  { name: "status.html", mimeType: "text/html", text: KINDS_STATUS_PAGE, ago: 11 },
  // Over what the workspace reader sends: its limit, as on any text file.
  {
    name: "export.csv",
    mimeType: "text/csv",
    text: "",
    ago: 12,
    size: 3_565_158,
    limit: { code: "text-too-large", size: 3_565_158, limit: 262_144 },
  },
];
