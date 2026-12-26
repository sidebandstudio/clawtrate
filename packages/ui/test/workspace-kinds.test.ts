// A file opened from Files drawn as the same file handed over is (F-637; work-pane.md, sections 6
// and 13): a table file as the table, JSON as the laid-out tree, an SVG as a picture of its own
// bytes and a page in its fence, decided and drawn by the handed-over reader's own code. Made-up
// content only.

import { readFileSync } from "node:fs";
import { MAX_JSON_NESTING, MAX_PREVIEW_LINES } from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ARTIFACT_WORDS } from "../src/work/artifact.ts";
import type { Shown } from "../src/work/content.ts";
import {
  drawnKind,
  hasPreview,
  kindScope,
  sourceWhy,
  WorkspaceKind,
} from "../src/work/WorkspaceKind.tsx";

const shown = (name: string, mimeType: string, text: string): Shown => {
  const data = new TextEncoder().encode(text);
  return {
    status: "content",
    facts: { name, path: `data/${name}`, size: data.length, updatedAt: null, mimeType },
    reader: "agents.workspace.get",
    kind: "text",
    mimeType,
    bytes: data.length,
    hash: "0".repeat(64),
    transfer: { id: null, chunks: 1, data: "" },
    data,
    text,
  };
};

const drawn = (name: string, mimeType: string, text: string) => {
  const phase = drawnKind(name, shown(name, mimeType, text));
  if (!phase) throw new Error(`${name} is not drawn as a kind`);
  return phase;
};

const render = (name: string, mimeType: string, text: string, view = "preview") =>
  renderToStaticMarkup(
    createElement(WorkspaceKind, {
      phase: drawn(name, mimeType, text),
      name,
      view,
      wrap: false,
      onCannotDraw: () => {},
    }),
  );

/** The text a person reads in `html`, tags gone and entities read. */
const words = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();

describe("a file opened from Files that shows its source where its kind has a preview", () => {
  const why = (name: string, mimeType: string, text: string) =>
    sourceWhy(name, shown(name, mimeType, text));

  it("#1539: JSON too long to lay out, and a drawing that isn't one, say why; other text says nothing", () => {
    const long = `[${Array.from({ length: MAX_PREVIEW_LINES + 1 }, () => "1").join(",\n")}]`;
    expect(drawnKind("plan.json", shown("plan.json", "application/json", long))).toBeNull();
    expect(why("plan.json", "application/json", long)).toBe(
      "This file is shown as its source: it has more than 5,000 lines, which is more than the preview lays out.",
    );
    expect(why("map.svg", "text/plain", "<p>no drawing</p>")).toBe(ARTIFACT_WORDS.pictureNotDrawn);
    expect(why("plan.json", "application/json", '{"trail": ')).toBeNull();
    expect(why("notes.txt", "text/plain", long)).toBeNull();
  });
});

const CSV = 'folder,gb,note\r\ntranscode cache,180,"Moved, ""old"""\r\nlogs,6,\r\n';
const PLAN = JSON.stringify({ machine: "media-box", steps: [{ do: "move", gb: 180 }] });
const SVG = [
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10" width="10" height="10">',
  '<script>document.title = "ran"</script>',
  '<image href="https://pictures.example/outside.png" width="1" height="1"/>',
  '<rect width="10" height="10" fill="#5b8dff" onload="document.title = \'ran\'"/>',
  "</svg>",
].join("");

describe("F-637: a workspace file opens with the same preview as a handed-over one", () => {
  it("F-637: a workspace CSV or TSV is the handed-over table, with Source beside it", () => {
    const table = drawn("disk.csv", "text/csv", CSV);
    expect(table.body).toBe("table");
    expect(hasPreview(table)).toBe(true);
    const html = render("disk.csv", "text/csv", CSV);
    expect(html).toContain('data-testid="artifact-table"');
    expect(html).toMatch(
      /<th scope="col"><button [^>]*class="table-sort"[^>]*><span>folder<\/span>/,
    );
    // Its sorting, "Filter rows" and "Copy table" come with it, as handed over.
    expect(html).toContain('aria-label="Filter rows"');
    expect(html).toMatch(/<\/svg>Copy table<\/button>/);
    expect(html).toMatch(/<td [^>]*>Moved, &quot;old&quot;<\/td>/);
    // Named a table by its type alone, or by its extension under plain text, as handed over.
    expect(drawn("disk.txt", "text/csv", CSV).body).toBe("table");
    expect(drawn("disk.tsv", "text/plain", "a\tb\n1\t2\n").table?.rows).toEqual([
      ["a", "b"],
      ["1", "2"],
    ]);
  });

  it("F-637: a workspace JSON file is the handed-over tree; one that doesn't parse is its text with nothing said; one nested too deep shows its source under the handed-over sentence", () => {
    const plan = drawn("plan.json", "application/json", PLAN);
    expect(plan.body).toBe("json");
    expect(hasPreview(plan)).toBe(true);
    const tree = render("plan.json", "application/json", PLAN);
    expect(tree).toContain('class="code-view"');
    expect(words(tree)).toContain('2 "machine": "media-box",');
    expect(words(tree)).toContain('5 "do": "move",');

    // Not JSON: the reader's own text, as a handed-over file shows it, and no sentence.
    expect(drawnKind("draft.json", shown("draft.json", "application/json", '{ "machine": '))).toBe(
      null,
    );

    const deep = `${"[".repeat(MAX_JSON_NESTING + 1)}1${"]".repeat(MAX_JSON_NESTING + 1)}`;
    const nested = drawn("nested.json", "application/json", deep);
    expect(nested.sourceOnly).toBe(true);
    expect(hasPreview(nested)).toBe(false);
    const source = render("nested.json", "application/json", deep, "source");
    expect(words(source)).toContain(
      "This file is shown as its source: it nests deeper than 64 levels, more than the preview lays out.",
    );
    expect(source).toContain('class="code-view"');
  });

  it("F-637: a workspace SVG is drawn only as a picture of its own bytes: none of it runs or joins the page, and its outside picture is never named", () => {
    const svg = drawn("usage.svg", "image/svg+xml", SVG);
    expect(svg.body).toBe("svg");
    expect(hasPreview(svg)).toBe(true);
    const html = render("usage.svg", "image/svg+xml", SVG);
    expect(html).toMatch(/<img [^>]*src="data:image\/svg\+xml;base64,/);
    expect(html).not.toContain("<svg");
    expect(html).not.toContain("<script");
    expect(html).not.toContain("pictures.example");
    // Named an SVG but not one: the reader's own text, as handed over.
    expect(drawnKind("usage.svg", shown("usage.svg", "image/svg+xml", "not a drawing"))).toBe(null);
  });

  it("F-637: a workspace page is drawn only in the handed-over fence, with its one line behind the i", () => {
    const page = '<h1>Media box</h1><script>document.title = "ran"</script>';
    expect(drawn("status.html", "text/html", page).body).toBe("html");
    const html = render("status.html", "text/html", page);
    expect(html).toMatch(/<iframe [^>]*sandbox=""/);
    expect(html).toContain('data-testid="artifact-page"');
    expect(html).not.toContain("<script");
    expect(words(html)).toContain(ARTIFACT_WORDS.html);
  });

  it("F-637: a table over the preview's bounds says so in the handed-over words", () => {
    const rows = Array.from({ length: 600 }, (_, row) => `${row},${row * 2}`).join("\n");
    const html = render("readings.csv", "text/csv", rows);
    expect(words(html)).toContain(
      "This preview shows the first 499 of 599 rows, the most it shows; Save and Copy give the whole file.",
    );
  });

  it("F-637: Find and Wrap lines on Source; none on a table, a drawing or a page; on the laid-out tree as on a handed-over one", () => {
    const at = (name: string, mimeType: string, text: string, view: string) =>
      kindScope(drawn(name, mimeType, text), shown(name, mimeType, text), view, name);
    expect(at("disk.csv", "text/csv", CSV, "preview")).toBeNull();
    expect(at("usage.svg", "image/svg+xml", SVG, "preview")).toBeNull();
    expect(at("status.html", "text/html", "<p>Hi</p>", "preview")).toBeNull();
    expect(at("plan.json", "application/json", PLAN, "preview")).toEqual({
      partial: false,
      lines: "code",
      outline: false,
    });
    // Source is the whole text the gateway sent, as for every file opened from Files.
    expect(at("disk.csv", "text/csv", CSV, "source")).toEqual({
      partial: false,
      lines: "text",
      outline: false,
    });
    expect(at("usage.svg", "image/svg+xml", SVG, "source")?.lines).toBe("code");
    expect(at("plan.json", "application/json", PLAN, "changes")).toBeNull();
  });

  it("F-637: Markdown, code, plain text and pictures stay the reader's own", () => {
    expect(drawnKind("notes.md", shown("notes.md", "text/markdown", "# Notes\n"))).toBeNull();
    expect(drawnKind("free.py", shown("free.py", "text/x-python", "print(1)\n"))).toBeNull();
    expect(drawnKind("notes.txt", shown("notes.txt", "text/plain", "a,b\n"))).toBeNull();
    expect(drawnKind("empty.csv", shown("empty.csv", "text/csv", ""))).toBeNull();
    const picture = { ...shown("usage.png", "image/png", ""), kind: "image" as const, text: null };
    expect(drawnKind("usage.png", picture)).toBeNull();
  });

  it("F-637: both readers decide and draw a kind by the same code, with no copy of its rule or view", () => {
    const source = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
    const reader = source("../src/work/Reader.tsx");
    const kinds = source("../src/work/WorkspaceKind.tsx");
    expect(reader).toContain('from "./WorkspaceKind.tsx"');
    expect(kinds).toMatch(
      /import \{[^}]*\bArtifactBodyView\b[^}]*\bcontentPhase\b[^}]*\} from "\.\/ArtifactReader\.tsx"/,
    );
    // The handed-over reader's rules and views, named nowhere else on the workspace's side.
    for (const own of [
      "bodyOf",
      "tableOf",
      "tableDelimiter",
      "delimiterOf",
      "formatJson",
      "looksLikeSvg",
      "previewOf",
      "nestingOf",
      "bytesAddress",
      "TableView",
      "ArtifactPage",
      "PageFrame",
      "OpenablePicture",
      "jsonNesting",
      "tableCut",
    ])
      for (const [file, text] of [
        ["Reader.tsx", reader],
        ["WorkspaceKind.tsx", kinds],
      ] as const)
        expect(text.includes(own), `${file} names ${own}`).toBe(false);
  });
});
