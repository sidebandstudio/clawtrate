// More kinds of file a bot hands over, for the Work pane's view of each (work-pane.md, section 13;
// #1370): a table, JSON laid out, JSON that doesn't parse, JSON nested too deep, an SVG that
// carries a script and outside references, a recording and a video, and a table larger than the
// pane draws. Everything is made here: the clip is two seconds of a square crossing a plain
// ground, made for this fixture; the recording is a tone written below. OpenClaw 2026.10.6 and
// 2026.11.12 hand over no SVG (\`resolveManagedMediaKind\` has no kind for \`image/svg+xml\`): the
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
  '  <image href="https://pictures.example/outside.png" x="0" y="0" width="320" height="200"/>',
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

/** The two-second clip, a WebM (VP8) of a square crossing a plain ground. */
export const RIDGE_CLIP_WEBM =
  "GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAAS5EU2bdLpNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHWTbuMU6uEElTDZ1OsggEzTbuMU6uEHFO7a1OsggSj7AEAAAAAAABZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmsCrXsYMPQkBNgIxMYXZmNjMuMS4xMDFXQYxMYXZmNjMuMS4xMDFEiYhAn0AAAAAAABZUrmvYrgEAAAAAAABP14EBc8WIFDWSzsPZrQicgQAitZyDdW5kiIEAhoVWX1ZQOIOBASPjg4QF9eEA4JGwggFAuoG0moECVbCEVbmBAVXugQDsAQAAAAAAAAIAABJUw2f6c3OfY8CAZ8iZRaOHRU5DT0RFUkSHjExhdmY2My4xLjEwMXNz1WPAi2PFiBQ1ks7D2a0IZ8igRaOHRU5DT0RFUkSHk0xhdmM2My4xLjEwMSBsaWJ2cHhnyKFFo4hEVVJBVElPTkSHkzAwOjAwOjAyLjAwMDAwMDAwMAAfQ7Z1QuvngQCjQJqBAACAEA8AnQEqQAG0AABHCIWFiIWEiAICAnTyOjrUYeyc4eyc4eyc4eyc4eyc4eyc4eyc4eyc4eyc4eyc4eyc4eyc4eyc4eyc4eyc4eyc4eyc4eyc4eyc4eyc4eyc4eyc4eyc4eyc4eyc4eyc4eyc4eyc4eyc4eyc4eyc4eyc4eyc4eybIP7+Zp9RRR//9Tj//qcf/9Tj+soAo52BAGQAsQIAARAQABgAGFgv9AAIgAQzX61yT5WAAKOdgQDIALECAAEQEAAYABhYL/QACIAEM1+tck+VgACjnYEBLACxAgABEBAAGAAYWC/0AAiABDNfrXJPlYAAo52BAZAAsQIAARAQABgAGFgv9AAIgAQzX61yT5WAAKOdgQH0ALECAAEQEAAYABhYL/QACIAEM1+tck+VgACjnYECWACxAgABEBAAGAAYWC/0AAiABDNfrXJPlYAAo5yBArwAkQIAARAQFGAAYWC/0AAiABDNfrXJPlYAo52BAyAAsQIAARAQABgAGFgv9AAIgAQzX61yT5WAAKOdgQOEALECAAEQEAAYABhYL/QACIAEM1+tck+VgACjnYED6ACxAgABEBAAGAAYWC/0AAiABDNfrXJPlYAAo52BBEwAsQIAARAQABgAGFgv9AAIgAQzX61yT5WAAKOdgQSwALECAAEQEAAYABhYL/QACIAEM1+tck+VgACjnYEFFACxAgABEBAAGAAYWC/0AAiABDNfrXJPlYAAo52BBXgAsQIAARAQABgAGFgv9AAIgAQzX61yT5WAAKOdgQXcALECAAEQEAAYABhYL/QACIAEM1+tck+VgACjnYEGQACxAgABEBAAGAAYWC/0AAiABDNfrXJPlYAAo52BBqQAsQIAARAQABgAGFgv9AAIgAQzX61yT5WAAKOcgQcIAJECAAEQEBRgAGFgv9AAIgAQzX61yT5WAKOdgQdsALECAAEQEAAYABhYL/QACIAEM1+tck+VgAAcU7trkbuPs4EAt4r3gQHxggGy8IED";
