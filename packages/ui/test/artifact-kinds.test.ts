// More kinds of file a bot hands over, open in the Work pane (work-pane.md, section 13; #1370,
// F-307, F-117): a table file as a table, JSON laid out and coloured, an SVG as a picture through
// an `<img>`, and a recording and a video in a player with its speed. Made-up content only.

import {
  MAX_JSON_NESTING,
  MAX_PREVIEW_CHARS,
  MAX_PREVIEW_LINES,
  MAX_TABLE_COLUMNS,
  MAX_TABLE_ROWS,
  type ChatFile,
  type ChatFileRead,
  type ClawtrateBridge,
} from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  ArtifactView,
  contentPhase,
  rowsOf,
  firstPhase,
  readArtifact,
  undrawnPhase,
  type ArtifactPhase,
} from "../src/work/ArtifactReader.tsx";
import {
  ARTIFACT_WORDS,
  bodyOf,
  bytesAddress,
  looksLikeSvg,
  playedType,
  typeWords,
} from "../src/work/artifact.ts";
import { formatJson } from "../src/work/json.ts";
import { SPEEDS, speedEntries, speedWords } from "../src/work/MediaPlayer.tsx";
import { cellsQuote } from "../src/work/cells-quote.ts";
import { collect } from "../src/work/content.ts";
import { rangeText } from "../src/work/table-copy.ts";
import { tableOf } from "../src/work/table.ts";

const bytes = (text: string) => new TextEncoder().encode(text);
const file = (name: string, mimeType: string | null, sizeBytes: number | null = 861): ChatFile => ({
  artifactId: `artifact_managed_media_${name}`,
  name,
  mimeType,
  sizeBytes,
});

function render(phase: ArtifactPhase, f: ChatFile, view: "preview" | "source" = "preview") {
  return renderToStaticMarkup(
    createElement(ArtifactView, {
      file: f,
      bot: "Pip",
      sender: "Pip",
      sentAt: null,
      phase,
      view,
      onView: () => {},
      wide: false,
      backLabel: "Back to files",
      actionNote: null,
      onBack: () => {},
      onWide: () => {},
      onDownload: () => {},
      onCopy: () => {},
      onRetry: () => {},
      onShowInChat: () => {},
      onCannotDraw: () => {},
    }),
  );
}

/** The text a person reads in `html`, tags gone and entities read. */
const words = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();

const content = (phase: ArtifactPhase) => {
  if (phase.status !== "content") throw new Error(`not content: ${phase.status}`);
  return phase;
};

describe("#1370: a table file is read as RFC 4180 reads it", () => {
  it("#1370: quoted fields, a quote written twice, a line break inside quotes and an empty field", () => {
    const text =
      'trail,miles,note\r\n"Ridge, north",4.5,"said ""steep"""\r\nCreek,,"two\r\nlines"\r\n';
    expect(tableOf(text, ",")).toEqual({
      rows: [
        ["trail", "miles", "note"],
        ["Ridge, north", "4.5", 'said "steep"'],
        ["Creek", "", "two\r\nlines"],
      ],
      columns: 3,
      totalRows: 3,
      widest: 3,
    });
  });

  it("#1370: a line end that ends the text starts no row; an empty line is a row of one empty field; a delimiter at the end ends one more empty field", () => {
    expect(tableOf("a,b\n", ",").rows).toEqual([["a", "b"]]);
    expect(tableOf("a\n\nb", ",").rows).toEqual([["a"], [""], ["b"]]);
    expect(tableOf("a,", ",").rows).toEqual([["a", ""]]);
    expect(tableOf("a\rb\nc", ",").rows).toEqual([["a"], ["b"], ["c"]]);
    expect(tableOf("", ",").rows).toEqual([]);
  });

  it("#1370: what breaks the form is read as written: a stray quote, text after a closing quote, a quote never closed", () => {
    expect(tableOf('5" pipe,x', ",").rows).toEqual([['5" pipe', "x"]]);
    expect(tableOf('"a"b,c', ",").rows).toEqual([["ab", "c"]]);
    expect(tableOf('a,"open\nstill', ",").rows).toEqual([["a", "open\nstill"]]);
  });

  it("#1370: a TSV is split at tabs, with the same quoting; a short row is padded to the widest", () => {
    expect(tableOf('name\tnote\n"Pip\tB"\n', "\t").rows).toEqual([
      ["name", "note"],
      ["Pip\tB", ""],
    ]);
  });

  it("#1370: rows and columns past the bounds are counted, never kept, and one sentence says so", () => {
    const wide = Array.from({ length: MAX_TABLE_COLUMNS + 30 }, (_, at) => `c${at}`).join(",");
    const text = Array.from({ length: MAX_TABLE_ROWS + 100 }, () => wide).join("\n");
    const table = tableOf(text, ",");
    expect(table.rows).toHaveLength(MAX_TABLE_ROWS);
    expect(table.rows.every((row) => row.length === MAX_TABLE_COLUMNS)).toBe(true);
    expect(table.totalRows).toBe(MAX_TABLE_ROWS + 100);
    expect(table.widest).toBe(MAX_TABLE_COLUMNS + 30);
    expect(ARTIFACT_WORDS.tableCut(table, null)).toBe(
      "This preview shows the first 499 of 599 rows and 50 of 80 columns, the most it shows; Save and Copy give the whole file.",
    );
    expect(ARTIFACT_WORDS.tableCut(tableOf("a,b\n1,2", ","), null)).toBeNull();
  });
});

describe("#1370: a table file in the pane", () => {
  const csv = file("trail-log.csv", "text/csv");

  it("#8421: a semicolon CSV shows, copies and quotes the same cells, including decimal commas", () => {
    const text = 'Name;Cost;Note\r\n"Paris; France";12,50;"a,b"\r\n';
    const phase = content(contentPhase(csv, "text/plain", bytes("\ufeff" + text)));
    const [head, ...rows] = phase.table!.rows;
    expect(head).toEqual(["Name", "Cost", "Note"]);
    expect(rows).toEqual([["Paris; France", "12,50", "a,b"]]);
    expect(phase.text).toBe(text);
    const range = { anchor: { row: 0, column: 0 }, focus: { row: 0, column: 2 } };
    expect(rangeText(rows, range)).toBe("Paris; France\t12,50\ta,b");
    expect(
      cellsQuote({ title: csv.name, head: head!, rows, range, filtered: false, sorted: false })
        ?.text,
    ).toBe("Name\tCost\tNote\nParis; France\t12,50\ta,b");
  });

  it("#9427: the line that names a file's separator for Excel is no row of its table", () => {
    const rows = (text: string) => content(contentPhase(csv, null, bytes(text))).table!.rows;
    const table = [
      ["Item", "Cost"],
      ["Rope", "1;2"],
    ];
    expect(rows("sep=,\r\nItem,Cost\r\nRope,1;2\r\n")).toEqual(table);
    expect(rows("sep=\t\r\nItem\tCost\r\nRope\t1;2\r\n")).toEqual(table);
  });

  it("#8421: only consistent semicolons outside quotes or an Excel separator override commas", () => {
    const rows = (text: string) => content(contentPhase(csv, null, bytes(text))).table!.rows;
    expect(rows('a;b\n1;"two;\n""three"""')).toEqual([
      ["a", "b"],
      ["1", 'two;\n"three"'],
    ]);
    expect(rows("sep=;\r\na;b,c\r\n1;2,3")).toEqual([
      ["a", "b,c"],
      ["1", "2,3"],
    ]);
    expect(rows("a;b,c\n1;2,3")).toEqual([
      ["a;b", "c"],
      ["1;2", "3"],
    ]);
    expect(rows('a,b\n1,"two; three"')).toEqual([
      ["a", "b"],
      ["1", "two; three"],
    ]);
    expect(rows("a;b\n1;2;3")).toEqual([["a;b"], ["1;2;3"]]);
    expect(rows("a;b")).toEqual([["a;b"]]);
  });

  it("#8421: Windows-1252 tables open from chat and Files with the encoding named and bytes intact", async () => {
    const data = Uint8Array.of(...bytes("Name,Price\r\nCaf"), 0xe9, 44, 0x80, ...bytes("56\r\n"));
    const phase = content(contentPhase(csv, null, data));
    expect(phase.table?.rows).toEqual([
      ["Name", "Price"],
      ["Café", "€56"],
    ]);
    expect(phase.data).toBe(data);
    expect(words(render(phase, csv))).toContain("Shown as Windows-1252.");
    expect(words(render(phase, csv, "source"))).toContain("Shown as Windows-1252.");
    const read = await collect({} as ClawtrateBridge, {
      status: "content",
      kind: "text",
      reader: "agents.workspace.get",
      mimeType: "text/plain",
      facts: {
        name: csv.name,
        path: csv.name,
        size: data.length,
        updatedAt: null,
        mimeType: "text/plain",
      },
      bytes: data.length,
      hash: "",
      transfer: { id: null, chunks: 1, data: btoa(String.fromCharCode(...data)) },
    });
    expect(read).toMatchObject({ text: phase.text, data });
  });

  it("#8421: plain text accepts marked UTF-16, keeps UTF-8 first and refuses binary data", () => {
    const note = file("note.txt", null);
    for (const data of [Uint8Array.of(255, 254, 233, 0), Uint8Array.of(254, 255, 0, 233)]) {
      const phase = content(contentPhase(note, null, data));
      expect(phase.text).toBe("é");
      expect(words(render(phase, note))).toContain("Shown as UTF-16.");
    }
    // A log's colours and an old source's page breaks are text, as before.
    const log = "\u001b[32mok\u001b[0m\n\f";
    expect(content(contentPhase(note, null, bytes(log))).text).toBe(log);
    const utf = content(contentPhase(note, null, bytes("Café")));
    expect(utf.text).toBe("Café");
    expect(words(render(utf, note))).not.toContain("Shown as");
    for (const data of [bytes("a\0b"), Uint8Array.of(233, 3), Uint8Array.of(129)]) {
      expect(bodyOf("test.csv", null, data)).toBe("none");
    }
    for (const name of ["unknown.bin", "page.html", "icon.svg", "report.json", "code.ts"]) {
      expect(bodyOf(name, null, Uint8Array.of(233))).toBe("none");
    }
  });

  it("#1370: a CSV or TSV whose bytes are text is a table; one that isn't text is not", () => {
    expect(bodyOf("trail-log.csv", "text/csv", bytes("a,b\n"))).toBe("table");
    expect(bodyOf("trail-log.tsv", null, bytes("a\tb\n"))).toBe("table");
    expect(bodyOf("trail-log.csv", "text/csv", new Uint8Array([0xff, 0x00]))).toBe("none");
    expect(typeWords("trail-log.tsv", null)).toBe("TSV");
    // An empty table has nothing to draw: its text shows.
    expect(content(contentPhase(csv, "text/csv", bytes(""))).body).toBe("code");
  });

  it("#4223: an empty table has no rows, so a row an answer names is said to be missing", () => {
    const rows = (name: string, text: string) =>
      rowsOf(content(contentPhase(file(name, null), null, bytes(text))));
    expect(rows("trail-log.csv", "")).toBe(0);
    expect(rows("trail-log.tsv", "")).toBe(0);
    expect(rows("trail-log.csv", "a,b\n1,2\n")).toBe(2);
    // Another file has no rows to count, empty or not, nor has a table read only in part.
    expect(rows("notes.txt", "")).toBeNull();
    expect(rows("trail-log.csv", "1,2\n".repeat(200_000))).toBeNull();
  });

  it("#1370: it opens on the table, its first row heading the columns, with Source beside it giving the text as it came", () => {
    const text = 'trail,miles\n"Ridge, north",4.5\n';
    const phase = contentPhase(csv, "text/csv", bytes(text));
    const html = render(phase, csv);
    expect(html).toContain('data-testid="artifact-table"');
    expect(html).toContain(
      '<thead><tr><th scope="col"><button type="button" class="table-sort" data-head="0" tabindex="0"><span>trail</span></button></th><th scope="col"><button type="button" class="table-sort" data-head="1" tabindex="-1"><span>miles</span></button></th></tr></thead>',
    );
    expect(html).toContain('aria-label="trail-log.csv"');
    expect(html).toMatch(/>Ridge, north<\/td><td [^>]*>4\.5<\/td>/);
    expect(html).toMatch(/role="tab" aria-selected="true"[^>]*data-view="preview"/);
    expect(html).toContain('aria-label="Copy the text of trail-log.csv"');
    expect(html).toContain('aria-label="Save trail-log.csv"');
    // Copy gives the whole text and Save the bytes, whatever is drawn.
    expect(content(phase).text).toBe(text);
    const source = render(phase, csv, "source");
    expect(source).toContain('class="code-view"');
    expect(words(source)).toContain('2 "Ridge, north",4.5');
    expect(source).not.toContain("<table");
  });

  it("#1370: a table past its bounds draws only them, under the sentence", () => {
    const text = Array.from({ length: MAX_TABLE_ROWS + 1 }, (_, at) => `row ${at},x`).join("\n");
    const html = render(contentPhase(csv, "text/csv", bytes(text)), csv);
    expect(words(html)).toContain(
      "This preview shows the first 499 of 500 rows, the most it shows; Save and Copy give the whole file.",
    );
    expect(html.match(/<tr>/g)).toHaveLength(MAX_TABLE_ROWS);
  });

  it("#1370: a table whose text was cut before it was read says how many rows it read, never a total it doesn't know", () => {
    const text = Array.from({ length: MAX_PREVIEW_LINES + 10 }, () => "a,b").join("\n");
    const phase = content(contentPhase(csv, "text/csv", bytes(text)));
    expect(phase.preview?.cut).not.toBeNull();
    expect(words(render(phase, csv))).toContain(
      "This preview shows the first 499 rows, the most it shows; Save and Copy give the whole file.",
    );
    // Copy still gives the whole text.
    expect(phase.text).toBe(text);
  });
});

describe("#1370: a JSON file in the pane", () => {
  const json = file("plan.json", "application/json");

  it("#1370: JSON that parses is laid out two spaces a level, every value as the file wrote it", () => {
    const text = '{"a":1.0,"b":[1e5,12345678901234567890],"a":"x\\"y","e":{},"f":[ ]}';
    const layout = formatJson({ text, cut: null });
    expect(layout).toEqual({
      status: "formatted",
      preview: {
        text: '{\n  "a": 1.0,\n  "b": [\n    1e5,\n    12345678901234567890\n  ],\n  "a": "x\\"y",\n  "e": {},\n  "f": []\n}',
        cut: null,
      },
    });
  });

  it("#1370: it opens on the layout, coloured, with Source giving the text as it came, and Copy the whole text", () => {
    const text = '{"trail":"Ridge","miles":4.5}';
    const phase = content(contentPhase(json, "application/json", bytes(text)));
    expect(phase.body).toBe("json");
    const html = render(phase, json);
    expect(html).toMatch(/role="tab" aria-selected="true"[^>]*data-view="preview"/);
    expect(words(html)).toContain('1 { 2 "trail": "Ridge", 3 "miles": 4.5 4 }');
    expect(words(render(phase, json, "source"))).toContain(`1 ${text}`);
    expect(phase.text).toBe(text);
  });

  it("#1370: JSON that doesn't parse shows as text, and nothing says it is broken", () => {
    const phase = content(contentPhase(json, "application/json", bytes('{"trail": ')));
    expect(phase.body).toBe("code");
    const html = render(phase, json);
    expect(html).not.toContain('role="tablist"');
    expect(html).not.toContain("artifact-cut");
    expect(html).not.toContain("artifact-source-only");
    expect(words(html)).toContain('1 {"trail":');
  });

  it("#1370: JSON cut by the text preview's bounds is never parsed: it shows as text under the cut sentence", () => {
    const text = `[${"1,".repeat(MAX_PREVIEW_CHARS)}1]`;
    const phase = content(contentPhase(json, "application/json", bytes(text)));
    expect(phase.preview?.cut?.by).toBe("chars");
    expect(phase.body).toBe("code");
    expect(phase.layout).toBeNull();
    expect(words(render(phase, json))).toContain(
      `This preview shows the first 262,144 of ${text.length.toLocaleString("en-US")} characters`,
    );
    // And why it isn't laid out (#1539).
    expect(words(render(phase, json))).toContain(
      "This file is shown as its source: it has more than 262,144 characters, which is more than the preview lays out.",
    );
  });

  it("#1370: a text cut where its first part happens to be JSON is still not laid out: the rest is unknown", () => {
    const text = `{"route":"Ridge loop"}${"\n".repeat(MAX_PREVIEW_LINES + 5)}, "more": true}`;
    const phase = content(contentPhase(json, "application/json", bytes(text)));
    expect(phase.preview?.cut?.by).toBe("lines");
    expect(() => JSON.parse(phase.preview!.text)).not.toThrow();
    expect(phase.layout).toBeNull();
    expect(phase.body).toBe("code");
  });

  it("#1370: a layout past the line bound is cut there and says how many of how many lines", () => {
    const text = `[${Array.from({ length: MAX_PREVIEW_LINES + 100 }, () => "1").join(",")}]`;
    const layout = formatJson({ text, cut: null });
    expect(layout?.status).toBe("formatted");
    if (layout?.status !== "formatted") return;
    expect(layout.preview.text.split("\n")).toHaveLength(MAX_PREVIEW_LINES);
    expect(layout.preview.cut).toEqual({
      by: "lines",
      shown: MAX_PREVIEW_LINES,
      total: MAX_PREVIEW_LINES + 102,
    });
  });

  it("#1370: JSON nested past the bound shows its source at once, with its sentence", () => {
    const deep = `${"[".repeat(MAX_JSON_NESTING + 1)}1${"]".repeat(MAX_JSON_NESTING + 1)}`;
    const phase = content(contentPhase(json, "application/json", bytes(deep)));
    expect(phase.sourceOnly).toBe(true);
    expect(phase.layout).toBeNull();
    const html = render(phase, json);
    expect(html).not.toContain('role="tablist"');
    expect(words(html)).toContain(ARTIFACT_WORDS.jsonNesting);
    const fits = `${"[".repeat(MAX_JSON_NESTING)}1${"]".repeat(MAX_JSON_NESTING)}`;
    expect(content(contentPhase(json, "application/json", bytes(fits))).sourceOnly).toBe(false);
  });
});

describe("#1370: an SVG is a picture drawn only through an <img>", () => {
  const svg = file("route-map.svg", "image/svg+xml");
  const hostile = [
    '<?xml version="1.0"?>',
    '<?xml-stylesheet href="https://styles.example/outside.css"?>',
    '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="40" height="40">',
    '<style>@import url("https://styles.example/import.css");</style>',
    '<script>document.title = "ran"</script>',
    '<image href="https://pictures.example/outside.png" width="40" height="40"/>',
    '<circle cx="20" cy="20" r="10" onload="document.title = \'ran\'"/>',
    "</svg>",
  ].join("\n");

  it("#1370: an SVG by type or name whose bytes are an SVG document; anything else is no picture", () => {
    expect(
      looksLikeSvg(
        '﻿<?xml version="1.0"?>\n<!-- made -->\n<!DOCTYPE svg>\n<svg viewBox="0 0 1 1"/>',
      ),
    ).toBe(true);
    expect(looksLikeSvg("<html><svg/></html>")).toBe(false);
    expect(bodyOf("route-map.svg", "image/svg+xml", bytes(hostile))).toBe("svg");
    expect(bodyOf("route-map.svg", null, bytes(hostile))).toBe("svg");
    expect(bodyOf("route-map.svg", "image/svg+xml", bytes("<html></html>"))).toBe("code");
    expect(bodyOf("route-map.svg", "image/svg+xml", new Uint8Array([0x89, 0x50]))).toBe("none");
    expect(typeWords("route-map.svg", null)).toBe("Picture");
  });

  it("#1557: a drawing whose elements carry a namespace's prefix is drawn", () => {
    const prefixed = '<?xml version="1.0"?>\n<svg:svg xmlns:svg="http://www.w3.org/2000/svg"/>';
    expect(bodyOf("route-map.svg", "image/svg+xml", bytes(prefixed))).toBe("svg");
    expect(bodyOf("route-map.svg", null, bytes("<svgx:page/>"))).toBe("code");
  });

  it("#1459: a drawing after a doctype with its own entities, or a comment of any length, is drawn", () => {
    const drawing = '<svg xmlns="http://www.w3.org/2000/svg"/>';
    const entities = '<!DOCTYPE svg [\n  <!ENTITY sand "#e8d9a8">\n  <!ENTITY sea "#3e8fb0">\n]>\n';
    const comment = `<!-- ${"made by hand > traced twice ".repeat(400)}-->\n`;
    for (const before of [entities, comment, `<?xml version="1.0"?>\n${comment}${entities}`])
      expect(bodyOf("route-map.svg", "image/svg+xml", bytes(before + drawing))).toBe("svg");
    // Text after either that is no drawing is still none.
    expect(looksLikeSvg(`${entities}${comment}<html><svg/></html>`)).toBe(false);
    expect(looksLikeSvg(`<!-- never closed ${drawing}`)).toBe(false);
  });

  it("#1459: a drawing that can't be drawn shows its text under a line that says so", () => {
    const drawn = contentPhase(svg, "image/svg+xml", bytes(hostile));
    const broken = contentPhase(svg, "image/svg+xml", bytes("<p>no drawing</p>"));
    for (const [phase, text] of [
      [undrawnPhase(drawn), hostile],
      [broken, "<p>no drawing</p>"],
    ] as const) {
      expect(content(phase).text).toBe(text);
      const html = render(phase, svg);
      expect(words(html)).toContain(ARTIFACT_WORDS.pictureNotDrawn);
      expect(words(html)).toContain(text.split("\n")[0]);
      expect(html).not.toMatch(/<img [^>]*data:image/);
      expect(html).toContain('aria-label="Copy the text of route-map.svg"');
    }
    // A photo has no text to show.
    const photo = undrawnPhase({ ...content(drawn), body: "picture" });
    expect(content(photo).body).toBe("none");
    expect(words(render(photo, svg))).toContain(ARTIFACT_WORDS.pictureNotDrawn);
  });

  it("#1370: the picture's address is a data: address made from the bytes held here, and its markup never joins the app's document", () => {
    const phase = content(contentPhase(svg, "image/svg+xml", bytes(hostile)));
    // The body alone: the head's own icons are the app's.
    const page = render(phase, svg);
    const html = page.slice(page.indexOf('class="reader-body"'));
    const src = /<img [^>]*src="([^"]+)"/.exec(html)?.[1];
    expect(src).toBe(bytesAddress("image/svg+xml", bytes(hostile)));
    expect(src?.startsWith("data:image/svg+xml;base64,")).toBe(true);
    // None of its elements is in the document: only the <img> that draws it.
    expect(html).not.toMatch(/<svg[\s>]/);
    expect(html).not.toContain("<script");
    expect(html).not.toContain("<image");
    expect(html).not.toContain("styles.example");
    // Source beside it, as code.
    expect(page).toMatch(/role="tab"[^>]*data-view="source"/);
    const shown = render(phase, svg, "source");
    const source = shown.slice(shown.indexOf('class="reader-body"'));
    expect(source).not.toContain("<img");
    expect(words(source)).toContain('<script>document.title = "ran"</script>');
    expect(page).toContain('aria-label="Copy the text of route-map.svg"');
  });
});

describe("#1370 F-117: a recording and a video play in the pane", () => {
  const voice = file("voice-note.mp3", "audio/mpeg");
  const clip = file("walkthrough.mp4", "video/mp4");
  const data = new Uint8Array([0x49, 0x44, 0x33, 0x04, 0x00]);

  it("F-117: the player's source is a data: address made from the bytes the gateway sent, and nothing plays until the person presses play", () => {
    for (const [f, type, tag] of [
      [voice, "audio/mpeg", "audio"],
      [clip, "video/mp4", "video"],
    ] as const) {
      const html = render(contentPhase(f, type, data), f);
      const player = new RegExp(`<${tag} [^>]*>`).exec(html)?.[0] ?? "";
      expect(player).toContain(`src="${bytesAddress(type, data)}"`);
      expect(player).toMatch(/src="data:/);
      expect(player).toContain('controls=""');
      expect(player).toContain('preload="auto"');
      expect(player).not.toMatch(/autoplay/i);
      // Its own Save and speed are the pane's.
      expect(player).toMatch(/controlslist="nodownload noplaybackrate noremoteplayback"/i);
      if (tag === "video") expect(player).toMatch(/disablepictureinpicture=""/i);
      expect(html).toContain('aria-label="Playback speed, 1×"');
      expect(html).toContain(`aria-label="Save ${f.name}"`);
    }
  });

  it("#1557: a recording that came with no type of its own is played as what its bytes are", () => {
    const start = (text: string) => new Uint8Array([...bytes(text), 0, 0, 0, 0]);
    for (const [kind, type, data, played] of [
      ["audio", null, start("ID3"), "audio/mpeg"],
      ["audio", "application/octet-stream", start("RIFF"), "audio/wav"],
      ["audio", null, start("fLaC"), "audio/flac"],
      ["video", null, start("OggS"), "video/ogg"],
      ["audio", null, new Uint8Array([0xff, 0xfb, 0x90, 0]), "audio/mpeg"],
      ["audio", null, new Uint8Array([0xff, 0xf1, 0x50, 0]), "audio/aac"],
      ["video", null, new Uint8Array([0x1a, 0x45, 0xdf, 0xa3]), "video/webm"],
      ["video", "", start("\u0000\u0000\u0000\u0018ftypisom"), "video/mp4"],
      // One that says what it is stays, its parameters aside.
      ["audio", "Audio/Ogg; codecs=opus", start("OggS"), "audio/ogg"],
    ] as const)
      expect(playedType(kind, type, data)).toBe(played);
    const html = render(contentPhase(file("note.mp3", null), null, start("ID3")), voice);
    expect(html).toContain('src="data:audio/mpeg;base64,');
  });

  it("F-117: the speeds are 0.5× to 2×, one radio each, the one playing checked", () => {
    expect(SPEEDS.map(speedWords)).toEqual(["0.5×", "1×", "1.5×", "2×"]);
    const chosen: number[] = [];
    const entries = speedEntries(1.5, (speed) => chosen.push(speed));
    expect(entries.map((entry) => entry.kind === "radio" && [entry.label, entry.checked])).toEqual([
      ["0.5×", false],
      ["1×", false],
      ["1.5×", true],
      ["2×", false],
    ]);
    const half = entries[0];
    if (half?.kind === "radio") half.onSelect();
    expect(chosen).toEqual([0.5]);
  });

  it("F-117: an address is only ever made from bytes: a type that isn't a plain media type is never written into it", () => {
    expect(bytesAddress("audio/mpeg", data)).toBe("data:audio/mpeg;base64,SUQzBAA=");
    expect(bytesAddress("audio/mpeg,https://elsewhere.example/x", data)).toBe(
      "data:application/octet-stream;base64,SUQzBAA=",
    );
    expect(bytesAddress(null, data)).toBe("data:application/octet-stream;base64,SUQzBAA=");
  });

  it("F-117: a recording over what Clawtrate reads is never read: its facts and the sentence naming the limit", () => {
    const large = file("walkthrough.mp4", "video/mp4", 9 * 1024 * 1024);
    const phase = firstPhase(large);
    expect(phase).toEqual({ status: "too-large", size: 9 * 1024 * 1024 });
    const html = render(phase, large);
    expect(html).not.toContain("<video");
    expect(words(html)).toContain(ARTIFACT_WORDS.tooLarge("walkthrough.mp4", 9 * 1024 * 1024));
  });
});

describe("#1370: the new kinds are read as every handed-over file is", () => {
  it("#1370: a CSV, a JSON file and an SVG come through the host's stamped read and get their bodies from the bytes", async () => {
    const SHOWN = { gatewayId: "gateway-a", target: 1, connectedAt: 1 };
    for (const [name, type, text, body] of [
      ["trail-log.csv", "text/csv", "a,b\n1,2\n", "table"],
      ["plan.json", "application/json", '{"a":1}', "json"],
      ["route-map.svg", "image/svg+xml", '<svg xmlns="http://www.w3.org/2000/svg"/>', "svg"],
    ] as const) {
      const data = bytes(text);
      const invoked: unknown[] = [];
      const read: ChatFileRead = {
        status: "content",
        mimeType: type,
        bytes: data.length,
        transfer: { id: null, chunks: 1, data: Buffer.from(data).toString("base64") },
      };
      const bridge = {
        getState: () => ({ connection: SHOWN }),
        subscribe: () => () => {},
        invoke: async (command: unknown) => {
          invoked.push(command);
          return read;
        },
      } as unknown as ClawtrateBridge;
      const f = file(name, type);
      const phase = await readArtifact(bridge, {
        taskKey: "agent:pip:reports",
        file: f,
        sentAt: null,
        shown: SHOWN,
        rowId: "row",
        openedOn: SHOWN,
        nonce: 1,
      });
      expect(invoked).toEqual([
        {
          type: "readChatFile",
          key: "agent:pip:reports",
          artifactId: f.artifactId,
          stamp: { gatewayId: "gateway-a", target: 1 },
        },
      ]);
      expect(phase).toMatchObject({ status: "content", body, text });
    }
  });
});
