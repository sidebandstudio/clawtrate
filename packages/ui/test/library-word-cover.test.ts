// A Word file's cover in the Library (#3063): its first page, drawn by the preview's own sheet
// drawing at the cover's size, on the same terms as a PDF's: bounded, one at a time, only in view,
// and the row's icon whenever it can't be drawn. The documents are made up (docx-fixtures.ts).
import type { ClawtrateBridge } from "@clawtrate/core";
import { createRequire } from "node:module";
import { createElement } from "react";
import { describe, expect, it } from "vitest";
import { looksLikeZip } from "../src/work/artifact.ts";
import {
  COVER_LINES,
  coverBlocks,
  wordCover,
  WordFaceView,
  type WordFace,
} from "../src/work/docx/DocxCover.tsx";
import { readDocx, type Block } from "../src/work/docx/docx.ts";
import { renderToStaticMarkup } from "react-dom/server";
import {
  coverFormat,
  isWordName,
  TaskPdfCover,
  THUMB_MAX_BYTES,
  wantsThumb,
} from "../src/work/Thumb.tsx";
import { longEssayDocx, reportDocx } from "./docx-fixtures.ts";

type Instance = {
  type: unknown;
  props: Record<string, unknown>;
  findAll(test: (node: Instance) => boolean): Instance[];
};
type Renderer = { root: Instance; update(element: unknown): void; unmount(): void };
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown): Renderer;
  act(work: () => Promise<void> | void): Promise<void>;
};
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** A 1 × 1 PNG. */
const PNG = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  ),
  (char) => char.charCodeAt(0),
);

const text = (words: string): Block => ({
  kind: "paragraph",
  content: [{ kind: "text", text: words, marks: {} }],
});

describe("#3063: which Word rows ask for a cover", () => {
  it("#3063: a Word file up to the rows' cap asks for one, as a PDF does", () => {
    expect(isWordName("minutes.docx")).toBe(true);
    expect(isWordName("MINUTES.DOCM")).toBe(true);
    expect(isWordName("minutes.doc")).toBe(false);
    expect(wantsThumb("minutes.docx", 48_213)).toBe(true);
    expect(wantsThumb("minutes.docx", THUMB_MAX_BYTES)).toBe(true);
    expect(wantsThumb("minutes.docx", THUMB_MAX_BYTES + 1)).toBe(false);
    expect(wantsThumb("minutes.docx", 0)).toBe(false);
    expect(wantsThumb("minutes.docx", null)).toBe(false);
  });

  it("#3063: a document sent in several formats draws its one cover from its PDF, else its Word file", () => {
    const named = (...names: string[]) => names.map((name) => ({ name }));
    expect(coverFormat(named("report.docx", "report.pdf"))?.name).toBe("report.pdf");
    expect(coverFormat(named("survey.md", "survey.docx"))?.name).toBe("survey.docx");
    expect(coverFormat(named("survey.md", "survey.csv"))).toBeUndefined();
  });
});

describe("#3063: the first page a cover draws", () => {
  it("#3063: keeps at most its lines of paragraphs, rows and items, and no comment markers", () => {
    const many = Array.from({ length: COVER_LINES + 20 }, (_, at) => text(`line ${at}`));
    expect(coverBlocks(many)).toHaveLength(COVER_LINES);
    const table: Block = {
      kind: "table",
      rows: Array.from({ length: 40 }, () => ({ header: false, cells: [{ span: 1, blocks: [] }] })),
    };
    const list: Block = {
      kind: "list",
      ordered: true,
      items: Array.from({ length: 40 }, (_, at) => ({
        label: `${at + 1}.`,
        content: [],
        lists: [],
      })),
    };
    const trimmed = coverBlocks([text("title"), table, list]);
    // One paragraph, then 40 rows, then the 19 items the rest of the room holds.
    expect(trimmed.map((block) => block.kind)).toEqual(["paragraph", "table", "list"]);
    expect(trimmed[1]!.kind === "table" && trimmed[1]!.rows).toHaveLength(40);
    expect(trimmed[2]!.kind === "list" && trimmed[2]!.items).toHaveLength(COVER_LINES - 41);
    const pictures = new Set<number>();
    const [marked] = coverBlocks(
      [
        {
          kind: "paragraph",
          content: [
            { kind: "text", text: "Seen", marks: {} },
            { kind: "comment", comment: null },
            { kind: "picture", picture: 2, alt: "", width: 10 },
          ],
        },
      ],
      { left: COVER_LINES },
      pictures,
    );
    expect(marked).toEqual({
      kind: "paragraph",
      content: [
        { kind: "text", text: "Seen", marks: {} },
        { kind: "picture", picture: 2, alt: "", width: 10 },
      ],
    });
    expect([...pictures]).toEqual([2]);
  });

  it("#3063: draws the first sheet only, without the document's notes, comments or what it leaves out", async () => {
    const signal = new AbortController().signal;
    const face = await wordCover(reportDocx(PNG), signal, (data) => readDocx(data));
    expect(face?.kind).toBe("word");
    const words = JSON.stringify(face!.doc.blocks);
    expect(words).toContain("Trail maintenance report");
    // The report's second page starts at "Next walk": not on its cover.
    expect(words).not.toContain("Next walk");
    // Past the first page, only the breaks: nothing of the later pages is kept.
    const after = face!.doc.blocks.findIndex((block) => block.kind === "page");
    expect(face!.doc.blocks.slice(after).every((block) => block.kind === "page")).toBe(true);
    expect(face!.doc.notes).toEqual([]);
    expect(face!.doc.left).toEqual([]);
    expect(face!.doc.cut).toBe(false);
    expect(face!.doc.comments).toBeUndefined();
  });

  it("#3063: draws the first sheet alone with its header and footer, its page number and count the preview's", async () => {
    const signal = new AbortController().signal;
    const face = await wordCover(longEssayDocx(true, undefined, "count"), signal, (data) =>
      readDocx(data),
    );
    const html = renderToStaticMarkup(createElement(WordFaceView, { face: face! }));
    expect(html.match(/class="docx-sheet"/g)).toHaveLength(1);
    // The file's stored count is 1; its sheets are 4, as the preview counts them.
    expect(html).toMatch(/<div class="docx-header"[^>]*>.*?Quill 1.*?<\/div>/);
    expect(html).toMatch(/<div class="docx-footer"[^>]*>.*?Page 1 of 4.*?<\/div>/);
    expect(html).not.toContain("before the sun reached the slope");
  });

  it("#3063: makes nothing once its row is gone, and throws for a file that can't be read", async () => {
    const ended = new AbortController();
    ended.abort();
    expect(await wordCover(reportDocx(PNG), ended.signal, (data) => readDocx(data))).toBeNull();
    await expect(
      wordCover(
        new TextEncoder().encode("PK\u0003\u0004 not a document"),
        new AbortController().signal,
        (data) => readDocx(data),
      ),
    ).rejects.toThrow();
  });
});

describe("#3063: a Word row", () => {
  const zipBytes = new TextEncoder().encode("PK\u0003\u0004 a zip");
  let bytes: Uint8Array = zipBytes;
  const bridge = {
    invoke: async () => ({
      status: "cannot-show",
      facts: { name: "minutes.docx", path: "minutes.docx", size: bytes.length },
      limit: { code: "not-text-or-media", mimeType: null },
      file: {
        bytes: bytes.length,
        transfer: { id: null, chunks: 1, data: Buffer.from(bytes).toString("base64") },
      },
    }),
    send: async () => {},
  } as unknown as ClawtrateBridge;
  const face: WordFace = {
    kind: "word",
    doc: {
      blocks: [text("Minutes of the crew meeting")],
      notes: [],
      pictures: [],
      left: [],
      cut: false,
      sections: [{ width: 612, height: 792, top: 72, right: 72, bottom: 72, left: 72 }],
    },
  };
  const row = (version: number, cover: (data: Uint8Array) => Promise<WordFace | null>) =>
    createElement(TaskPdfCover, {
      bridge,
      taskKey: "agent:fern:minutes",
      path: "minutes.docx",
      version,
      fallback: createElement("span", { className: "icon" }),
      cover,
      accepts: looksLikeZip,
      inView: true,
    });
  const settle = () => act(async () => new Promise<void>((done) => setTimeout(done, 0)));

  it("#3063: shows its first page as the preview draws it, hidden from assistive technology, and its icon when it can't be drawn", async () => {
    let tree: Renderer | undefined;
    await act(async () => {
      tree = create(row(1, async () => face));
    });
    await settle();
    const slot = () =>
      tree!.root.findAll(
        (node) => node.type === "span" && node.props.className === "file-cover",
      )[0]!;
    const drawn = () =>
      tree!.root.findAll(
        (node) => node.type === "span" && node.props.className === "file-thumb file-word-face",
      );
    const icons = () =>
      tree!.root.findAll((node) => node.type === "span" && node.props.className === "icon");
    expect(drawn()).toHaveLength(1);
    expect(drawn()[0]!.props["aria-hidden"]).toBe("true");
    expect(drawn()[0]!.props.inert).toBe(true);
    expect(drawn()[0]!.findAll((node) => node.props.className === "docx-sheet")).toHaveLength(1);
    expect(slot().props["data-cover"]).toBe("drawn");

    // A version that isn't a zip, or one that can't be read: its icon, said to be settled.
    bytes = new TextEncoder().encode("not a Word file");
    await act(async () => tree!.update(row(2, async () => face)));
    await settle();
    expect(drawn()).toHaveLength(0);
    expect(icons()).toHaveLength(1);
    expect(slot().props["data-cover"]).toBe("icon");

    bytes = zipBytes;
    await act(async () =>
      tree!.update(
        row(3, async () => {
          throw new Error("unreadable");
        }),
      ),
    );
    await settle();
    expect(drawn()).toHaveLength(0);
    expect(icons()).toHaveLength(1);
    expect(slot().props["data-cover"]).toBe("icon");
    tree!.unmount();
  });
});
