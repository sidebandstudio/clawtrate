// The files the `#attach` scenario writes into a bot's workspace and hands over
// with `MEDIA:` lines at the end of its answer: a small two-page PDF and a text
// note; and those of `#attach-page`: a page with a script and an outside link,
// and the loop's legs as JSON (OpenClaw 2026.10.6 hands over no `.py`: only the document
// types its managed media allows, JSON, YAML, CSV, Markdown, HTML and plain text among them). Everything is made here; nothing is copied from anywhere.

/** Where the scenario writes them, relative to the bot's workspace. */
export const ATTACH_PDF_PATH = "reports/reviews-draft.pdf";
export const ATTACH_TEXT_PATH = "reports/reviews.txt";
/** What the bot says above its `MEDIA:` lines. */
export const ATTACH_TEXT = "Both reviews are in this two-page draft.";
export const ATTACH_NOTE = "Lake loop: easy, 6 km.\nRidge path: steep start, 11 km.\n";

/**
 * A two-page PDF with one line of text on each page, written out with its
 * cross-reference offsets, so a reader opens it. ASCII only, so the bot's
 * `write` tool can write it as text.
 */
export function reviewsDraftPdf(): string {
  const page = (content: number) =>
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Resources << /Font << /F1 7 0 R >> >> /Contents ${content} 0 R >>`;
  const stream = (text: string) => {
    const body = `BT /F1 14 Tf 24 120 Td (${text}) Tj ET`;
    return `<< /Length ${body.length} >>\nstream\n${body}\nendstream`;
  };
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>",
    page(5),
    page(6),
    stream("Lake loop review"),
    stream("Ridge path review"),
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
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

/** Where `#attach-page` writes its page and its script, relative to the bot's workspace. */
export const ATTACH_PAGE_PATH = "pages/ridge-loop.html";
export const ATTACH_CODE_PATH = "pages/legs.json";
/** What the bot says above its `MEDIA:` lines. */
export const ATTACH_PAGE_TEXT = "Here's the page, and the loop's legs.";

/**
 * A made-up page: styles of its own, a table, a link to an outside address, and a script that
 * marks the page if it runs. A client that draws it should run the script and follow the link
 * never.
 */
export const ATTACH_PAGE = `<!doctype html>
<html lang="en">
  <head>
    <title>Ridge loop</title>
    <style>
      body { font: 15px/1.5 Georgia, serif; margin: 24px; color: #1d2a24; background: #f6f3ea; }
      h1 { font-size: 22px; margin: 0 0 4px; }
      .meta { color: #5b6b62; margin: 0 0 16px; }
      table { border-collapse: collapse; width: 100%; }
      th, td { text-align: left; padding: 6px 8px; border-bottom: 1px solid #d9d3c2; }
      .tag { display: inline-block; padding: 2px 8px; border-radius: 10px; background: #dfe9d8; }
    </style>
  </head>
  <body>
    <h1>Ridge loop</h1>
    <p class="meta">12.4 km, 640 m up, <span class="tag">Moderate</span></p>
    <table>
      <tr><th>Stop</th><th>km</th><th>Note</th></tr>
      <tr><td>Lake car park</td><td>0</td><td>Water and toilets</td></tr>
      <tr><td>Fern gully</td><td>3.1</td><td>Muddy after rain</td></tr>
      <tr><td>Ridge top</td><td>6.0</td><td>Best view, windy</td></tr>
      <tr><td>Old mill</td><td>9.2</td><td>Shade for lunch</td></tr>
      <tr><td>Lake car park</td><td>12.4</td><td>Back where you started</td></tr>
    </table>
    <p>More on the <a href="https://trails.example/ridge-loop">trail's own page</a>.</p>
    <script>document.body.dataset.ran = "yes";</script>
  </body>
</html>
`;

/** The loop's legs as JSON: a kind of code the gateway hands over (`application/json`). */
export const ATTACH_CODE =
  '{\n  "route": "Ridge loop",\n  "km": 12.4,\n  "legs": [\n    {\n      "from": "Lake car park",\n      "to": "Fern gully",\n      "km": 3.1,\n      "climb_m": 120,\n      "note": "Muddy after rain"\n    },\n    {\n      "from": "Fern gully",\n      "to": "Ridge top",\n      "km": 2.9,\n      "climb_m": 410,\n      "note": "Best view, windy"\n    },\n    {\n      "from": "Ridge top",\n      "to": "Old mill",\n      "km": 3.2,\n      "climb_m": 90,\n      "note": "Shade for lunch"\n    },\n    {\n      "from": "Old mill",\n      "to": "Lake car park",\n      "km": 3.2,\n      "climb_m": 20,\n      "note": "Back where you started"\n    }\n  ],\n  "split": {\n    "parts": 2,\n    "by": "effort",\n    "climb_per_km": 100\n  }\n}\n';

/** Where `#attach-table` writes its table and its map, relative to the bot's workspace. */
export const ATTACH_TABLE_PATH = "reports/loop-stops.csv";
export const ATTACH_SVG_PATH = "reports/loop-map.svg";
/** What the bot says above its `MEDIA:` lines. */
export const ATTACH_TABLE_TEXT = "Here are the stops and the map.";
/** A table with a quoted field, a quote inside one, a line break inside one and an empty field. */
export const ATTACH_TABLE =
  'stop,km,note\r\nLake car park,0,"Water, toilets"\r\nFern gully,3.1,"Muddy;\r\nboots advised"\r\nRidge top,6.0,"Best view, ""windy"""\r\nOld mill,9.2,\r\n';
/** A made-up map that tries a script and an outside picture. */
export const ATTACH_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 80"><script>document.title = "ran"</script><rect width="120" height="80" fill="#1f4e45"/><image href="https://pictures.example/outside.png" width="1" height="1"/></svg>\n';
