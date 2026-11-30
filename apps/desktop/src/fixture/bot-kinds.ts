// More kinds of file a bot hands over, for the Work pane's view of each (work-pane.md, section 13;
// #1370): a table, JSON laid out, JSON that doesn't parse, JSON nested too deep, an SVG that
// carries a script and outside references, a recording and a video, and a table larger than the
// pane draws. Everything is made here: the clip is two seconds of a square and a stripe on a
// plain ground, made for this fixture; the recording is a tone written below. OpenClaw 2026.10.6 and
// 2026.11.12 hand over no SVG (`resolveManagedMediaKind` has no kind for `image/svg+xml`): the
// map here is a gateway that lists one.

/** A table with quoted fields, a quote inside one, a line break inside one and an empty field. */
export const KINDS_TABLE =
  'stop,km,climb_m,note\r\nLake car park,0,0,"Water, toilets"\r\nFern gully,3.1,120,"Muddy after rain;\r\nboots advised"\r\nRidge top,6.0,410,"Best view, ""windy"""\r\nOld mill,9.2,90,\r\nLake car park,12.4,20,Back where you started\r\n';

/** The loop's plan as JSON on one line: the pane lays it out. */
export const KINDS_JSON = JSON.stringify({
  route: "Ridge loop",
  km: 12.4,
  start: "07:30",
  legs: [
    { from: "Lake car park", to: "Fern gully", km: 3.1, climb_m: 120 },
    { from: "Fern gully", to: "Ridge top", km: 2.9, climb_m: 410 },
    { from: "Ridge top", to: "Old mill", km: 3.2, climb_m: 90 },
  ],
  bring: ["water", "map", "rain shell"],
  dog_friendly: true,
  permit: null,
});

/** JSON cut off before its end: it shows as text, and nothing says it is broken. */
export const KINDS_BROKEN_JSON =
  '{\n  "route": "Ridge loop",\n  "km": 12.4,\n  "legs": [\n    { "from": "Lake car park"';

/** JSON nested deeper than the pane lays out. */
export const KINDS_DEEP_JSON = `${"[".repeat(70)}"bottom"${"]".repeat(70)}`;

/**
 * A map of the loop as an SVG that also tries what a picture must not do: a script, a handler, an
 * outside picture, an outside stylesheet and an import. Drawn through an `<img>`, none of them runs
 * or loads.
 */
export const KINDS_SVG = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<?xml-stylesheet href="https://styles.example/outside.css"?>',
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 200" width="320" height="200">',
  '  <style>@import url("https://styles.example/import.css"); .path { fill: none; stroke: #e8d9a8; stroke-width: 5; stroke-linecap: round; }</style>',
  '  <script>document.title = "ran"; new Image().src = "https://pictures.example/ran.png";</script>',
  '  <rect width="320" height="200" fill="#1f4e45"/>',
  '  <ellipse cx="70" cy="150" rx="46" ry="22" fill="#3e8fb0"/>',
  '  <path class="path" d="M70 150 C 110 90, 150 60, 200 50 S 280 90, 250 150 S 120 180, 70 150"/>',
  '  <circle cx="200" cy="50" r="9" fill="#f3f0e6" onload="document.title = \'ran\'"/>',
  '  <image href="https://pictures.example/outside.png" x="0" y="0" width="1" height="1"/>',
  '  <text x="210" y="40" fill="#f3f0e6" font-family="sans-serif" font-size="14">Ridge top</text>',
  "</svg>",
  "",
].join("\n");

/** A table of 600 rows and 56 columns: more of each than the pane draws. */
export const KINDS_LARGE_TABLE = Array.from({ length: 600 }, (_, row) =>
  Array.from({ length: 56 }, (_, column) =>
    row === 0 ? `reading ${column + 1}` : String(((row * 7 + column * 3) % 97) + 1),
  ).join(","),
).join("\n");

/** A made-up recording: 1.5 s of a soft 440 Hz tone, 8 kHz, 8-bit mono WAV. */
export function toneWav(): Uint8Array {
  const rate = 8000;
  const samples = Math.round(rate * 1.5);
  const out = new Uint8Array(44 + samples);
  const view = new DataView(out.buffer);
  const text = (at: number, value: string) =>
    [...value].forEach((char, index) => view.setUint8(at + index, char.charCodeAt(0)));
  text(0, "RIFF");
  view.setUint32(4, 36 + samples, true);
  text(8, "WAVE");
  text(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate, true);
  view.setUint16(32, 1, true);
  view.setUint16(34, 8, true);
  text(36, "data");
  view.setUint32(40, samples, true);
  for (let at = 0; at < samples; at += 1)
    out[44 + at] = 128 + Math.round(40 * Math.sin((2 * Math.PI * 440 * at) / rate));
  return out;
}

/** The two-second clip, a WebM (VP8) of a square and a stripe on a plain ground. */
export const RIDGE_CLIP_WEBM =
  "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";
