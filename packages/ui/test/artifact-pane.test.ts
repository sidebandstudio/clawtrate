// A file a bot handed over, open in the Work pane (work-pane.md, section 13; F-115, F-307):
// what body its bytes get, the words for each state, the head's actions, highlighting that
// never changes the text, the read through the host, and a PDF whose script and link do nothing.

import {
  MAX_CANVAS_PIXELS,
  MAX_CANVAS_SIDE,
  MAX_HIGHLIGHT_NESTING,
  MAX_MARKDOWN_NESTING,
  MAX_PDF_IMAGE_PIXELS,
  MAX_PDF_PAGES,
  MAX_PREVIEW_CHARS,
  MAX_PREVIEW_LINES,
  type ChatFile,
  type ChatFileRead,
  type ClawtrateBridge,
} from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { deflateSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BotFiles, openName } from "../src/BotFiles.tsx";
import { BridgeProvider } from "../src/bridge.tsx";
import {
  artifactBelongs,
  ArtifactView,
  MarkdownBoundary,
  contentPhase,
  firstPhase,
  readArtifact,
  type ArtifactPhase,
  type ArtifactRequest,
} from "../src/work/ArtifactReader.tsx";
import { ARTIFACT_WORDS, bodyOf, languageOf, metaLine, typeWords } from "../src/work/artifact.ts";
import { linesOf, MAX_HIGHLIGHT_CHARS } from "../src/work/code-lines.ts";
import { CodeBlock } from "../src/work/CodeBlock.tsx";
import { colourLines, highlightLines, type Node } from "../src/work/highlight.ts";
import { WorkLinksContext, type WorkLinks } from "../src/work/links.tsx";
import { shownLevels, type Level } from "../src/work/FilesTab.tsx";
import { PdfPageList } from "../src/work/PdfPages.tsx";
import {
  canvasSize,
  CLOSED,
  drawPage,
  loadPdf,
  PDF_OPTIONS,
  type PdfFile,
} from "../src/work/pdf.ts";

const KEY = "agent:pip:reports";
const bytes = (text: string) => new TextEncoder().encode(text);
const file = (name: string, mimeType: string | null, sizeBytes: number | null = 861): ChatFile => ({
  artifactId: `artifact_managed_media_${name}`,
  name,
  mimeType,
  sizeBytes,
});

const pdf = file("reviews-draft.pdf", "application/pdf");
const note = file("reviews.txt", "text/plain", 42);
const SHOWN = { gatewayId: "gateway-a", target: 1, connectedAt: 1 };

function view(phase: ArtifactPhase, f: ChatFile = note, extra: { wide?: boolean } = {}) {
  return renderToStaticMarkup(createElement(ArtifactView, viewProps(phase, f, extra)));
}

function viewProps(phase: ArtifactPhase, f: ChatFile = note, extra: { wide?: boolean } = {}) {
  return {
    file: f,
    bot: "Pip",
    sender: "Pip",
    sentAt: null,
    phase,
    view: "preview",
    onView: () => {},
    wide: extra.wide ?? false,
    backLabel: "Back to files",
    actionNote: null,
    onBack: () => {},
    onWide: () => {},
    onDownload: () => {},
    onCopy: () => {},
    onRetry: () => {},
    onShowInChat: () => {},
    onCannotDraw: () => {},
  } as const;
}

/** The text a person reads in `html`, tags gone and entities read. */
const words = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();

describe("F-307: what body a handed-over file's bytes get", () => {
  it("F-307: a PDF only when its bytes start as one, text only when it decodes, a picture only when its bytes match its type", () => {
    expect(bodyOf("reviews-draft.pdf", "application/pdf", bytes("%PDF-1.4\n%%EOF"))).toBe("pdf");
    // Named a PDF, but not one: no preview, never the PDF reader.
    expect(bodyOf("reviews-draft.pdf", "application/pdf", bytes("<html>"))).toBe("none");
    expect(bodyOf("notes.md", "text/markdown", bytes("# Notes\n"))).toBe("markdown");
    expect(bodyOf("page.html", "text/html", bytes("<p>hi</p>"))).toBe("html");
    expect(bodyOf("job.py", "text/x-python", bytes("print(1)\n"))).toBe("code");
    expect(bodyOf("reviews.txt", "text/plain", bytes("Fine.\n"))).toBe("code");
    // Truncated UTF-16 and text with a NUL have no preview.
    expect(bodyOf("reviews.txt", "text/plain", new Uint8Array([0xff, 0xfe, 0x41]))).toBe("none");
    expect(bodyOf("reviews.txt", "text/plain", new Uint8Array([0x41, 0x00, 0x42]))).toBe("none");
    // Unknown type, text bytes: text. Unknown type, binary bytes: nothing.
    expect(bodyOf("README", "application/octet-stream", bytes("hello\n"))).toBe("code");
    expect(bodyOf("trail-photos.zip", "application/zip", bytes("PK\u0003\u0004"))).toBe("none");
    expect(bodyOf("blob.bin", null, new Uint8Array([0, 1, 2, 3]))).toBe("none");
    // A picture's bytes must be the picture its type says.
    expect(bodyOf("map.png", "image/png", bytes("not a png"))).toBe("none");
    expect(bodyOf("voice.mp3", "audio/mpeg", new Uint8Array([1]))).toBe("audio");
    expect(bodyOf("walk.mp4", "video/mp4", new Uint8Array([1]))).toBe("video");
  });

  it("F-307: the type in words and the language to colour come from the media type or the extension", () => {
    expect(metaLine(pdf)).toBe("PDF · 861 B");
    expect(metaLine({ name: "disk-report.md", mimeType: null, sizeBytes: null })).toBe("Markdown");
    expect(typeWords("trail-photos.zip", "application/zip")).toBe("ZIP archive");
    expect(typeWords("blob.bin", null)).toBe("BIN file");
    expect(languageOf("job.py", null)).toBe("python");
    expect(languageOf("data", "application/json")).toBe("json");
    expect(languageOf("reviews.txt", "text/plain")).toBeNull();
  });

  it("F-307: a file the gateway didn't hand over, or that is over the limit, is never read", () => {
    expect(firstPhase({ ...note, artifactId: null })).toEqual({ status: "not-handed-over" });
    expect(firstPhase({ ...pdf, sizeBytes: 5_242_881 })).toEqual({
      status: "too-large",
      size: 5_242_881,
    });
    expect(firstPhase({ ...pdf, sizeBytes: 5_242_880 })).toEqual({ status: "loading" });
    expect(firstPhase({ ...pdf, sizeBytes: null })).toEqual({ status: "loading" });
  });
});

describe("F-307: the pane's words for each state", () => {
  it("F-307: loading, couldn't load with Try again, no content, elsewhere, too large, and no preview each say why, in the design's words", () => {
    expect(words(view({ status: "loading" }))).toContain("Loading reviews.txt…");

    const failed = view({
      status: "failed",
      message: "The gateway couldn't be reached for this file.",
    });
    expect(words(failed)).toContain(
      "Couldn't open reviews.txt. The gateway couldn't be reached for this file. Try again",
    );

    const unsupported = view({ status: "unsupported" });
    expect(words(unsupported)).toContain(
      "The gateway lists this item, but not its content, so it can't be opened or saved here.",
    );
    expect(unsupported).not.toContain("Save reviews.txt");

    const elsewhere = view({
      status: "elsewhere",
      url: "https://help.library.example/files/lending-faq.pdf",
      host: "help.library.example",
    });
    expect(words(elsewhere)).toContain(
      "This file is at help.library.example, outside the gateway. Opening it leaves the app, and it may have changed since it was sent. Open in your browser",
    );
    expect(words(elsewhere)).toContain("Type Text · from help.library.example");
    expect(elsewhere).not.toContain("Save reviews.txt");

    const large = view({ status: "too-large", size: 9_437_184 }, { ...pdf, sizeBytes: 9_437_184 });
    expect(words(large)).toContain(
      "reviews-draft.pdf is 9 MB. Clawtrate opens and saves files a bot hands over up to 5 MB, Clawtrate's limit, so it can't be shown or saved here.",
    );
    expect(large).not.toContain("Save reviews-draft.pdf");
    expect(large).not.toContain("pdf-pages");
    // A host that saves it by its ids offers Save, and the line says to save it.
    const saved = renderToStaticMarkup(
      createElement(ArtifactView, {
        ...viewProps({ status: "too-large", size: 9_437_184 }, { ...pdf, sizeBytes: 9_437_184 }),
        savesByIds: true,
      }),
    );
    expect(words(saved)).toContain(
      "reviews-draft.pdf is 9 MB, too big to show here. Save it to open it in another app.",
    );
    expect(saved).not.toContain("so it can't be shown or saved here");
    expect(saved).toContain('aria-label="Save reviews-draft.pdf"');

    const notGiven = view({ status: "not-handed-over" });
    expect(words(notGiven)).toContain(
      "The gateway didn't hand this file over, so it can't be opened or saved here.",
    );

    const zip = file("trail-photos.zip", "application/zip");
    const none = view(contentPhase(zip, "application/zip", bytes("PK\u0003\u0004")), zip);
    expect(words(none)).toContain("There's no preview for this kind of file. Save");
    expect(words(none)).toContain("Name trail-photos.zip Type ZIP archive Size 861 B");

    const badPng = file("broken.png", "application/octet-stream");
    const broken = view(
      contentPhase(badPng, "application/octet-stream", new Uint8Array([0x00, 0xff, 0x10, 0x20])),
      badPng,
    );
    expect(words(broken)).toContain("This picture couldn't be drawn. Save");
    expect(words(broken)).not.toContain("There's no preview for this kind of file.");
  });

  it('F-307 #1370: the head names the file on one line, its facts behind an "i", one Show in chat, and the whole-window button', () => {
    const html = view({ status: "loading" });
    // The head's row: the name, its "i"; under it the one link. The facts are in the "i"'s card.
    expect(html).toMatch(
      /<h3[^>]*title="reviews.txt">reviews.txt<\/h3><button[^>]*aria-label="About reviews.txt"/,
    );
    expect(html).toMatch(/class="info-tip-card"[^>]*hidden=""/);
    expect(words(html)).toContain("Name reviews.txt Type Text Size 42 B Sent By Pip");
    expect(words(html)).toContain("Show in chat");
    expect(html).not.toContain("reader-meta");
    expect(words(html)).not.toContain("Sent by Pip");
    expect(html).toContain('aria-label="Show in the whole window"');
    expect(html).toContain('aria-pressed="false"');
    const wide = view({ status: "loading" }, note, { wide: true });
    expect(wide).toContain('aria-label="Show beside the conversation"');
    expect(wide).toContain('title="Show beside the conversation (Esc)"');
  });

  it.each<[string, string, boolean]>([
    ["an empty file", "", false],
    ["a byte order mark alone", "\uFEFF", false],
    ["one character", "a", true],
  ])("#7138: a file a bot sent has Save, and Copy only with text: %s", (_, text, copy) => {
    const shown = view(contentPhase(note, "text/plain", bytes(text)));
    expect(shown).toContain('aria-label="Save reviews.txt"');
    expect(shown.includes('aria-label="Copy the text of reviews.txt"')).toBe(copy);
  });

  it("#7138: a code file in the chat has Copy only with text", () => {
    const card = (text: string) =>
      renderToStaticMarkup(
        createElement(CodeBlock, { text, language: null, name: "a.py" }, "Open"),
      );
    expect(card("")).toContain("Open");
    expect(card("")).not.toContain("Copy");
    expect(card("a")).toContain('aria-label="Copy the text of a.py"');
  });

  it("F-307: text shows in the code view with line numbers, Copy and Save; Markdown shows rendered with Source beside it", () => {
    const code = view(contentPhase(note, "text/plain", bytes("one\ntwo\n")));
    expect(code).toContain('class="code-view"');
    expect(words(code)).toContain("1 one 2 two");
    expect(code).toContain('aria-label="Copy the text of reviews.txt"');
    expect(code).toContain('aria-label="Save reviews.txt"');

    const md = file("disk-report.md", "text/markdown");
    const rendered = view(
      contentPhase(md, "text/markdown", bytes("# Disk\n\nAll **fine**.\n")),
      md,
    );
    expect(rendered).toContain("<h1>Disk</h1>");
    expect(rendered).toContain("<strong>fine</strong>");
    expect(rendered).toMatch(/role="tab" aria-selected="true"[^>]*data-view="preview"/);
    expect(rendered).toMatch(/role="tab" aria-selected="false"[^>]*data-view="source"/);

    // HTML opens on Preview: drawn only inside its fenced frame (`sandbox=""`), its "i" saying
    // its scripts aren't run; Source is the code view. Its own markup never joins the pane's.
    const page = file("page.html", "text/html");
    const html = view(
      contentPhase(page, "text/html", bytes("<script>x()</script><b>hi</b>")),
      page,
    );
    expect(html).toMatch(/role="tab" aria-selected="true"[^>]*data-view="preview"/);
    expect(html).toMatch(/<iframe [^>]*sandbox=""/);
    expect(words(html)).toContain(ARTIFACT_WORDS.html);
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<b>hi</b>");
    const source = renderToStaticMarkup(
      createElement(ArtifactView, {
        ...viewProps(contentPhase(page, "text/html", bytes("<script>x()</script><b>hi</b>")), page),
        view: "source",
      }),
    );
    expect(source).toContain("&lt;script&gt;x()&lt;/script&gt;");
    expect(source).not.toContain("<iframe");
  });

  it("F-307: a PDF is its pages' list; Copy is only for text", () => {
    const html = view(contentPhase(pdf, "application/pdf", bytes("%PDF-1.4\n%%EOF")), pdf);
    expect(html).toContain("pdf-skeleton");
    expect(html).toContain('aria-label="Save reviews-draft.pdf"');
    expect(html).not.toContain("Copy the text");
  });
});

describe("F-307: highlighting never changes the text", () => {
  it("F-307: each line's coloured pieces join back to exactly that line, newlines inside strings and comments included", () => {
    const text = 'const a = "x";\n/* two\nlines */\nfunction f() {\n  return `a\nb`;\n}\n';
    const lines = highlightLines(text, "javascript");
    expect(lines.map((line) => line.map((piece) => piece.text).join(""))).toEqual(linesOf(text));
    expect(lines.flat().some((piece) => piece.classes.includes("hljs-keyword"))).toBe(true);
    expect(lines.flat().some((piece) => piece.classes.includes("hljs-comment"))).toBe(true);
  });

  it("F-307: no language, one the app doesn't carry, or a text over the limit is plain", () => {
    const text = "a\nb";
    for (const language of [null, "klingon"]) {
      expect(highlightLines(text, language)).toEqual([
        [{ text: "a", classes: [] }],
        [{ text: "b", classes: [] }],
      ]);
    }
    const long = `${"x".repeat(MAX_HIGHLIGHT_CHARS)}\n`;
    expect(
      highlightLines(long, "javascript")
        .flat()
        .every((piece) => !piece.classes.length),
    ).toBe(true);
  });

  /** A made-up tree: `depth` spans, each inside the last, each with a class and one piece of text. */
  function nested(depth: number): { tree: { children: Node[] }; text: string } {
    const root: { children: Node[] } = { children: [] };
    let into = root.children;
    let text = "";
    for (let level = 0; level < depth; level += 1) {
      const span = {
        type: "element",
        properties: { className: [`c${level}`] },
        children: [] as Node[],
      };
      const piece = level % 50 === 49 ? `${level}\n` : `${level} `;
      text += piece;
      span.children.push({ type: "text", value: piece });
      into.push(span as Node);
      into = span.children;
    }
    return { tree: root, text };
  }
  /** The class entries the walk built: each list once, however many pieces share it. */
  const copied = (lines: ReturnType<typeof colourLines>) =>
    [...new Set(lines.flat().map((piece) => piece.classes))].reduce(
      (sum, classes) => sum + classes.length,
      0,
    );

  it("#1370: a tree nested far past the bound comes back whole, in order, its classes carried only to the bound", () => {
    const { tree, text } = nested(200_000);
    const lines = colourLines(text, () => tree);
    expect(lines.map((line) => line.map((piece) => piece.text).join(""))).toEqual(linesOf(text));
    const deepest = lines.at(-1)!.at(-1)!;
    expect(deepest.classes).toHaveLength(MAX_HIGHLIGHT_NESTING);
    expect(deepest.classes.at(-1)).toBe(`c${MAX_HIGHLIGHT_NESTING - 1}`);
  });

  it("#1370: the walk's work grows in a straight line with the nesting, not with its square", () => {
    const small = nested(10_000);
    const large = nested(20_000);
    const atSmall = copied(colourLines(small.text, () => small.tree));
    const atLarge = copied(colourLines(large.text, () => large.tree));
    // Only the levels within the bound build a list: the same work at either size.
    expect(atSmall).toBe((MAX_HIGHLIGHT_NESTING * (MAX_HIGHLIGHT_NESTING + 1)) / 2);
    expect(atLarge).toBe(atSmall);
  });

  it("#1370: anything thrown in colouring, by the highlighter or the walk, gives the plain lines", () => {
    const text = "a = 1\nb = 2";
    const plain = [[{ text: "a = 1", classes: [] }], [{ text: "b = 2", classes: [] }]];
    expect(
      colourLines(text, () => {
        throw new RangeError("Maximum call stack size exceeded");
      }),
    ).toEqual(plain);
    const broken = {
      type: "element",
      properties: { className: ["hljs-keyword"] },
      get children(): Node[] {
        throw new RangeError("Maximum call stack size exceeded");
      },
    };
    expect(colourLines(text, () => ({ children: [broken as Node] }))).toEqual(plain);
  });

  it("F-307: Copy and Save take the text and bytes as they came, whatever the colours", () => {
    const data = bytes("x = 1  \r\n\ty = 2\n");
    const phase = contentPhase(file("a.py", "text/x-python"), "text/x-python", data);
    expect(phase.status === "content" && phase.text).toBe("x = 1  \r\n\ty = 2\n");
    expect(phase.status === "content" && phase.data).toBe(data);
  });
});

describe("F-115: the row opens the file in the pane", () => {
  it("#4176: a row offers Preview only for a file the reader draws, and Details for an archive, which opens to its facts", () => {
    const links = { openArtifact: () => {} } as unknown as WorkLinks;
    const zip = file("Rack photos.zip", "application/zip");
    const html = renderToStaticMarkup(
      createElement(BridgeProvider, {
        bridge: { getState: () => ({ connection: SHOWN }) } as unknown as ClawtrateBridge,
        children: createElement(WorkLinksContext.Provider, {
          value: links,
          children: createElement(BotFiles, { taskKey: KEY, files: [pdf, zip], sentAt: 5 }),
        }),
      }),
    );
    expect(
      [...html.matchAll(/class="bot-file-view"[^>]*>([A-Za-z]+)</g)].map((match) => match[1]),
    ).toEqual(["Preview", "Details"]);
  });

  it("F-115: the row is one button, named with the file, its type and size, that asks the pane to open it", () => {
    expect(openName(pdf)).toBe("reviews-draft.pdf, PDF, 861 B. Open in the Work pane.");
    const opened: unknown[] = [];
    const links = {
      openArtifact: (request: unknown) => opened.push(request),
    } as unknown as WorkLinks;
    const html = renderToStaticMarkup(
      createElement(BridgeProvider, {
        bridge: { getState: () => ({ connection: SHOWN }) } as unknown as ClawtrateBridge,
        children: createElement(WorkLinksContext.Provider, {
          value: links,
          children: createElement(BotFiles, { taskKey: KEY, files: [pdf], sentAt: 5 }),
        }),
      }),
    );
    expect(html).toContain(
      'class="bot-file-open" aria-label="reviews-draft.pdf, PDF, 861 B. Open in the Work pane."',
    );
    // Save stays beside it, its own button.
    expect(html).toContain('aria-label="Save reviews-draft.pdf"');
    // Without the pane (the web viewer's page with no Work pane), the row is as before.
    const bare = renderToStaticMarkup(
      createElement(BridgeProvider, {
        bridge: { getState: () => ({ connection: SHOWN }) } as unknown as ClawtrateBridge,
        children: createElement(BotFiles, { taskKey: KEY, files: [pdf] }),
      }),
    );
    expect(bare).not.toContain("bot-file-open");
  });
});

describe("F-307: the read, through the host", () => {
  const request = (f: ChatFile): ArtifactRequest => ({
    taskKey: KEY,
    file: f,
    sentAt: null,
    shown: SHOWN,
    rowId: "row",
    openedOn: SHOWN,
    nonce: 1,
  });
  const host = (read: ChatFileRead | Error) => {
    const invoked: unknown[] = [];
    const bridge = {
      getState: () => ({ connection: SHOWN }),
      subscribe: () => () => {},
      invoke: async (command: unknown) => {
        invoked.push(command);
        if (read instanceof Error) throw read;
        return read;
      },
    } as unknown as ClawtrateBridge;
    return { bridge, invoked };
  };

  it("#1411: closing the reader while it waits for the computer stops the file request", async () => {
    const { bridge, invoked } = host(new Error("Unexpected file read"));
    let current = true;
    const reading = readArtifact(bridge, request(note), () => current);
    current = false;
    expect(await reading).toBeNull();
    expect(invoked).toEqual([]);
  });

  const transfer = (leaveAt?: number) => {
    let current = true;
    const requested: number[] = [];
    const sent: unknown[] = [];
    const bridge = {
      getState: () => ({ connection: SHOWN }),
      subscribe: () => () => {},
      invoke: async ({ index = 0 }: { index?: number }) => {
        requested.push(index);
        if (index === leaveAt) current = false;
        const data = Buffer.from(["abc", "def", "ghi"][index]!).toString("base64");
        return index === 0
          ? {
              status: "content",
              mimeType: "text/plain",
              bytes: 9,
              transfer: { id: "transfer", chunks: 3, data },
            }
          : { data };
      },
      send: async (command: unknown) => {
        sent.push(command);
      },
    } as unknown as ClawtrateBridge;
    return { requested, sent, reading: readArtifact(bridge, request(note), () => current) };
  };

  it.each([0, 1, 2])(
    "#1411: leaving a preview at chunk %i stops the read and releases an unfinished transfer",
    async (last) => {
      const { requested, sent, reading } = transfer(last);
      expect(await reading).toBeNull();
      expect(requested).toEqual([0, 1, 2].slice(0, last + 1));
      expect(sent).toEqual(last === 2 ? [] : [{ type: "releaseFile", id: "transfer" }]);
    },
  );

  it("#1411: an open preview joins every chunk in order without releasing the finished transfer", async () => {
    const { requested, sent, reading } = transfer();
    expect(await reading).toMatchObject({ status: "content", preview: { text: "abcdefghi" } });
    expect(requested).toEqual([0, 1, 2]);
    expect(sent).toEqual([]);
  });

  it("F-307: reads the row's task and id with the stamp of the gateway that drew it, and makes the body from the bytes", async () => {
    const data = bytes("Fine.\n");
    const { bridge, invoked } = host({
      status: "content",
      mimeType: "text/plain",
      bytes: data.length,
      transfer: { id: null, chunks: 1, data: Buffer.from(data).toString("base64") },
    });
    const phase = await readArtifact(bridge, request(note));
    expect(invoked).toEqual([
      {
        type: "readChatFile",
        key: KEY,
        artifactId: note.artifactId,
        stamp: { gatewayId: "gateway-a", target: 1 },
      },
    ]);
    expect(phase).toMatchObject({ status: "content", body: "code", text: "Fine.\n" });
  });

  it("F-307: each refusal becomes its state, and a lost host is a failure to try again", async () => {
    const cases: Array<[ChatFileRead | Error, ArtifactPhase]> = [
      [
        { status: "too-large", limit: 5_242_880 },
        { status: "too-large", size: 861 },
      ],
      [{ status: "unsupported", message: "x" }, { status: "unsupported" }],
      [
        { status: "elsewhere", url: "https://a.example/f", host: "a.example", message: "x" },
        { status: "elsewhere", url: "https://a.example/f", host: "a.example" },
      ],
      [
        { status: "failed", message: "The gateway refused this file's download ticket." },
        { status: "failed", message: "The gateway refused this file's download ticket." },
      ],
      [new Error("The host is gone."), { status: "failed", message: "The host is gone." }],
    ];
    for (const [read, phase] of cases)
      expect(await readArtifact(host(read).bridge, request(pdf))).toEqual(phase);
    const unread = host(new Error("never"));
    expect(await readArtifact(unread.bridge, request({ ...pdf, artifactId: null }))).toEqual({
      status: "not-handed-over",
    });
    expect(unread.invoked).toEqual([]);
  });
});

// A made-up one-page PDF with an opening script, an outside link and a filled text field.
function hostilePdf(): Uint8Array {
  const field = "BT /F1 12 Tf 2 4 Td (Chicago) Tj ET";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [7 0 R] >> /OpenAction 5 0 R /Names << /JavaScript << /Names [(boot) 5 0 R] >> >> >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 4 0 R /Annots [6 0 R 7 0 R] /AA << /O 5 0 R >> >>",
    "<< /Length 21 >>\nstream\n0 0 1 rg 10 10 50 50 re f\nendstream",
    "<< /S /JavaScript /JS (globalThis.__pdfRan = 1; app.launchURL\\('https://outside.example/run'\\);) >>",
    "<< /Type /Annot /Subtype /Link /Rect [10 10 60 60] /A << /S /URI /URI (https://outside.example/page) >> >>",
    "<< /Type /Annot /Subtype /Widget /FT /Tx /T (City) /V (Chicago) /Rect [10 80 110 100] /AP << /N 8 0 R >> >>",
    `<< /Type /XObject /Subtype /Form /BBox [0 0 100 20] /Resources << /Font << /F1 9 0 R >> >> /Length ${field.length} >>\nstream\n${field}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let out = "%PDF-1.7\n";
  const offsets: number[] = [];
  objects.forEach((body, index) => {
    offsets.push(out.length);
    out += `${index + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) out += `${String(offset).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return bytes(out);
}

describe("F-307: a PDF's content is untrusted", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    delete (globalThis as { __pdfRan?: unknown }).__pdfRan;
  });

  it("F-307: a PDF that carries a script and an outside link runs nothing and fetches nothing", async () => {
    const fetched: unknown[] = [];
    vi.stubGlobal("fetch", (...args: unknown[]) => {
      fetched.push(args);
      return Promise.reject(new Error("no fetch"));
    });
    // pdf.js's own parser on this thread, as a test under Node has no worker.
    (globalThis as { pdfjsWorker?: unknown }).pdfjsWorker =
      // @ts-expect-error pdf.js ships no types for its worker's module.
      await import("pdfjs-dist/build/pdf.worker.mjs");
    const pdfjs = await import("pdfjs-dist");
    const { doc, close } = await loadPdf(pdfjs, hostilePdf(), null);
    try {
      expect(doc.numPages).toBe(1);
      const page = await doc.getPage(1);
      // The script and the link are in the file, read as data ...
      const text = (value: unknown) =>
        JSON.stringify(value instanceof Map ? [...value] : value) ?? "";
      expect(text(await doc.getJSActions())).toContain("__pdfRan");
      expect(text(await page.getJSActions())).toContain("__pdfRan");
      const links = await page.getAnnotations();
      expect(links.map((a: { url?: string }) => a.url)).toContain("https://outside.example/page");
      // ... and drawing the page's content runs neither: nothing ran, nothing was fetched.
      await page.getOperatorList();
      expect((globalThis as { __pdfRan?: unknown }).__pdfRan).toBeUndefined();
      expect(fetched).toEqual([]);
    } finally {
      close();
      delete (globalThis as { pdfjsWorker?: unknown }).pdfjsWorker;
    }
  });

  it("F-307: every PDF opens with no address for anything and with XFA off", () => {
    expect(PDF_OPTIONS).toMatchObject({
      cMapUrl: undefined,
      standardFontDataUrl: undefined,
      iccUrl: undefined,
      wasmUrl: undefined,
      useWasm: false,
      useWorkerFetch: false,
      enableXfa: false,
      docBaseUrl: undefined,
    });
  });

  it("#8420: pages and strip thumbnails draw saved appearances on the canvas alone", async () => {
    // @ts-expect-error pdf.js ships no types for its worker's module.
    vi.stubGlobal("pdfjsWorker", await import("pdfjs-dist/build/pdf.worker.mjs"));
    const pdfjs = await import("pdfjs-dist");
    const { doc, close } = await loadPdf(pdfjs, hostilePdf(), null);
    try {
      const page = await doc.getPage(1);
      // Node has no canvas. Ask the real worker for the drawing commands with the reader's options.
      const render = vi
        .spyOn(page, "render")
        .mockReturnValue({ promise: Promise.resolve() } as never);
      const canvas = { width: 0, height: 0, style: {} as Record<string, string> };
      await drawPage(page, canvas as never, 400).done;
      const [options] = render.mock.calls[0]!;
      const ops = await page.getOperatorList(options);
      expect(ops.fnArray).toContain(pdfjs.OPS.beginAnnotation);
      expect(ops.fnArray).toContain(pdfjs.OPS.showText);
      expect((await page.getTextContent()).items).toEqual([]);
      expect(canvas.width).toBe(400);
      expect(canvas.style.aspectRatio).toBe("200 / 200");
    } finally {
      close();
    }
  });
});

describe("F-307: a handed-over file belongs to its gateway and its task", () => {
  const request: ArtifactRequest = {
    taskKey: KEY,
    file: pdf,
    sentAt: null,
    shown: SHOWN,
    rowId: "row",
    openedOn: SHOWN,
    nonce: 3,
  };

  it("F-307: another gateway's bot whose task has the same key, or another task, is not where it belongs", () => {
    const live = { gatewayId: "gateway-a", target: 1, connectedAt: 1 };
    expect(artifactBelongs(request, live, KEY)).toBe(true);
    // The same task key on another gateway, or the host pointed at a gateway anew.
    expect(artifactBelongs(request, { ...live, gatewayId: "gateway-b" }, KEY)).toBe(false);
    expect(artifactBelongs(request, { ...live, target: 2 }, KEY)).toBe(false);
    expect(artifactBelongs(request, live, "agent:pip:other")).toBe(false);
    expect(artifactBelongs(request, live, null)).toBe(false);
  });

  it("F-307: a new connection, or a gateway whose name isn't known, is not where it belongs: another gateway at the same address with the same task key shows nothing", () => {
    // The case: another gateway answers at the same address (the host's target unchanged) and
    // lists a bot and a task with the same key before its name is known.
    expect(artifactBelongs(request, { gatewayId: null, target: 1, connectedAt: 2 }, KEY)).toBe(
      false,
    );
    expect(artifactBelongs(request, { gatewayId: null, target: 1, connectedAt: 1 }, KEY)).toBe(
      false,
    );
    // A reconnect to the same gateway is a new connection too: opened again with one press.
    expect(
      artifactBelongs(request, { gatewayId: "gateway-a", target: 1, connectedAt: 2 }, KEY),
    ).toBe(false);
    // A file pressed open before the gateway named itself never stands.
    const unnamed = { ...request, openedOn: { gatewayId: null, target: 1, connectedAt: 1 } };
    expect(artifactBelongs(unnamed, { gatewayId: null, target: 1, connectedAt: 1 }, KEY)).toBe(
      false,
    );
  });

  it("F-307: Files draws a handed-over file's level only while it is the request held now", () => {
    const stack: Level[] = [{ kind: "task" }, { kind: "artifact", request, from: null }];
    expect(shownLevels(stack, request)).toEqual(stack);
    // Cleared (another gateway, another task): nothing of the file stands.
    expect(shownLevels(stack, null)).toEqual([{ kind: "task" }]);
    expect(shownLevels(stack, { ...request, nonce: 4 })).toEqual([{ kind: "task" }]);
    expect(shownLevels([{ kind: "artifact", request, from: null }], null)).toEqual([
      { kind: "task" },
    ]);
  });
});

describe("F-307: what a PDF may make the app hold", () => {
  const fakeFile = (pages: number): PdfFile => ({
    pages,
    page: () => new Promise(() => {}),
    close: () => {},
  });

  it("#8420: a form warns that fields may be missing and are outside the page text", () => {
    const html = renderToStaticMarkup(
      createElement(PdfPageList, { file: { ...fakeFile(1), hasForm: true }, name: "form.pdf" }),
    );
    expect(words(html)).toContain(
      "Some form fields may be missing. Find, Copy and quotes skip form fields.",
    );
  });

  it("F-307: a PDF that says it has very many pages lists and draws at most the bound, and says how many of how many", async () => {
    // A made-up PDF whose page tree declares a million pages over one real one.
    (globalThis as { pdfjsWorker?: unknown }).pdfjsWorker =
      // @ts-expect-error pdf.js ships no types for its worker's module.
      await import("pdfjs-dist/build/pdf.worker.mjs");
    const pdfjs = await import("pdfjs-dist");
    const declared = madePdf("/Kids [3 0 R] /Count 1000000", "[0 0 200 200]");
    const { doc, close } = await loadPdf(pdfjs, declared, null);
    const pages = doc.numPages;
    close();
    delete (globalThis as { pdfjsWorker?: unknown }).pdfjsWorker;
    for (const total of [pages, 1_000_000]) {
      const html = renderToStaticMarkup(
        createElement(PdfPageList, { file: fakeFile(total), name: "scans.pdf" }),
      );
      const items = html.match(/<li /g)?.length ?? 0;
      expect(items).toBe(Math.min(total, MAX_PDF_PAGES));
      if (total > MAX_PDF_PAGES)
        expect(words(html)).toContain(
          `This preview shows the first ${MAX_PDF_PAGES} of ${total.toLocaleString("en-US")} pages, the most it shows; Save gives the whole file.`,
        );
    }
  });

  it("F-307: a page the PDF declares huge is drawn smaller, within the side and pixel bounds, never refused", async () => {
    (globalThis as { pdfjsWorker?: unknown }).pdfjsWorker =
      // @ts-expect-error pdf.js ships no types for its worker's module.
      await import("pdfjs-dist/build/pdf.worker.mjs");
    const pdfjs = await import("pdfjs-dist");
    const { doc, close } = await loadPdf(
      pdfjs,
      madePdf("/Kids [3 0 R] /Count 1", "[0 0 14400 14400]"),
      null,
    );
    const page = await doc.getPage(1);
    const base = page.getViewport({ scale: 1 });
    close();
    delete (globalThis as { pdfjsWorker?: unknown }).pdfjsWorker;
    for (const [shape, width, ratio] of [
      [{ width: base.width, height: base.height }, 1_600, 2],
      [{ width: 1, height: 1_000_000 }, 400, 2],
      [{ width: 1_000_000, height: 1_000_000 }, 1_000_000, 2],
      [{ width: 300, height: 200 }, 400, 2],
    ] as const) {
      const size = canvasSize(shape, width, ratio)!;
      expect(size.width).toBeGreaterThanOrEqual(1);
      expect(size.width).toBeLessThanOrEqual(MAX_CANVAS_SIDE);
      expect(size.height).toBeLessThanOrEqual(MAX_CANVAS_SIDE);
      expect(size.width * size.height).toBeLessThanOrEqual(MAX_CANVAS_PIXELS);
    }
    // A small page is drawn at its full sharpness.
    expect(canvasSize({ width: 300, height: 200 }, 400, 2)).toMatchObject({
      width: 800,
      height: 533,
    });
    expect(canvasSize({ width: 0, height: 200 }, 400, 2)).toBeNull();
    // drawPage sizes its canvas by the same bound.
    const huge = {
      getViewport: ({ scale }: { scale: number }) => ({ width: 1e6 * scale, height: 1e6 * scale }),
      render: () => ({ promise: Promise.resolve(), cancel: () => {} }),
    };
    const canvas = { width: 0, height: 0, style: {} as Record<string, string> };
    await drawPage(huge as never, canvas as never, 400).done;
    expect(canvas.width * canvas.height).toBeLessThanOrEqual(MAX_CANVAS_PIXELS);
  });

  it("F-307: closing a PDF while it is still being read ends its reader and its worker at once", async () => {
    const ended: string[] = [];
    const pdfjs = {
      PDFWorker: { create: () => ({ destroy: () => ended.push("port") }) },
      getDocument: () => ({
        promise: new Promise(() => {}),
        destroy: async () => {
          ended.push("task");
        },
      }),
    };
    const worker = { terminate: () => ended.push("worker") };
    const ending = new AbortController();
    const opening = loadPdf(pdfjs as never, bytes("%PDF-1.4"), worker as never, ending.signal);
    ending.abort();
    await expect(opening).rejects.toThrow(CLOSED);
    expect(ended.sort()).toEqual(["port", "task", "worker"]);
    // Closed before it started: no reader is made at all.
    const before: string[] = [];
    await expect(
      loadPdf(
        pdfjs as never,
        bytes("%PDF-1.4"),
        { terminate: () => before.push("worker") } as never,
        AbortSignal.abort(),
      ),
    ).rejects.toThrow(CLOSED);
    expect(before).toEqual(["worker"]);
  });
});

describe("F-307: what a text file may make the app hold", () => {
  it("F-307: a file of the size limit made of line breaks builds no more lines than the bound, says so, and Copy and Save keep it whole", () => {
    const whole = "\n".repeat(5_242_880);
    const data = bytes(whole);
    const phase = contentPhase(note, "text/plain", data);
    if (phase.status !== "content") throw new Error("not content");
    expect(phase.text!.length).toBe(5_242_880);
    expect(phase.data).toBe(data);
    expect(phase.preview!.cut).toEqual({ by: "lines", shown: MAX_PREVIEW_LINES, total: 5_242_880 });
    const html = view(phase);
    expect(html.match(/class="code-line"/g)?.length).toBe(MAX_PREVIEW_LINES);
    expect(words(html)).toContain(
      `This preview shows the first 5,000 of 5,242,880 lines, the most it shows; Save and Copy give the whole file.`,
    );
  });

  it("F-307: one very long line is cut at the character bound, before Markdown is parsed, never inside a character", () => {
    const md = file("notes.md", "text/markdown");
    const long = `${"a".repeat(MAX_PREVIEW_CHARS - 1)}\u{1F600}tail`;
    const phase = contentPhase(md, "text/markdown", bytes(long));
    if (phase.status !== "content") throw new Error("not content");
    expect(phase.preview!.text.length).toBe(MAX_PREVIEW_CHARS - 1);
    expect(phase.preview!.cut).toEqual({
      by: "chars",
      shown: MAX_PREVIEW_CHARS - 1,
      total: long.length,
    });
    expect(phase.text).toBe(long);
    const html = view(phase, md);
    expect(html).not.toContain("tail");
    expect(words(html)).toContain(
      `This preview shows the first 262,143 of ${long.length.toLocaleString("en-US")} characters, the most it shows; Save and Copy give the whole file.`,
    );
    // Within both bounds, nothing is said and the preview is the whole text.
    const small = contentPhase(note, "text/plain", bytes("one\ntwo\n"));
    expect(small.status === "content" && small.preview).toEqual({ text: "one\ntwo\n", cut: null });
  });
});

describe("F-307: an outside address never carries a sign-in", () => {
  it("F-307: an address with a sign-in is not a link, and a link's title names the host, never the address", () => {
    const signed = view({ status: "elsewhere", url: null, host: "help.library.example" });
    expect(signed).not.toContain("<a ");
    expect(words(signed)).toContain("This file is at help.library.example, outside the gateway.");
    expect(words(signed)).not.toContain("Open in your browser");
    const plain = view({
      status: "elsewhere",
      url: "https://help.library.example/files/lending-faq.pdf?token=x",
      host: "help.library.example",
    });
    expect(plain).toContain('title="Opens help.library.example in your browser"');
    expect(plain.match(/title="[^"]*"/g)!.join(" ")).not.toContain("token=x");
  });
});

/** A made-up one-page PDF whose page tree and page box are as given. */
function madePdf(pages: string, box: string): Uint8Array {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages ${pages} >>`,
    `<< /Type /Page /Parent 2 0 R /MediaBox ${box} >>`,
  ];
  let out = "%PDF-1.7\n";
  const offsets: number[] = [];
  objects.forEach((body, index) => {
    offsets.push(out.length);
    out += `${index + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) out += `${String(offset).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return bytes(out);
}

describe("F-307: the last limits on what a handed-over file may make the app do", () => {
  it("F-307: a picture inside a PDF over the bound is never decoded: the page is drawn without it", async () => {
    (globalThis as { pdfjsWorker?: unknown }).pdfjsWorker =
      // @ts-expect-error pdf.js ships no types for its worker's module.
      await import("pdfjs-dist/build/pdf.worker.mjs");
    const pdfjs = await import("pdfjs-dist");
    const side = 2_500;
    expect(side * side).toBeGreaterThan(MAX_PDF_IMAGE_PIXELS);
    // A made-up PDF of a few kilobytes whose one picture is 2,500 by 2,500, all grey.
    const { doc, close } = await loadPdf(pdfjs, pictureOnlyPdf(side), null);
    try {
      const page = await doc.getPage(1);
      const ops = await page.getOperatorList();
      const asked = ops.fnArray.filter((fn) => fn === pdfjs.OPS.paintImageXObject).length;
      expect(asked).toBe(0);
    } finally {
      close();
      delete (globalThis as { pdfjsWorker?: unknown }).pdfjsWorker;
    }
    expect(PDF_OPTIONS.maxImageSize).toBe(MAX_PDF_IMAGE_PIXELS);
    expect(MAX_PDF_IMAGE_PIXELS).toBeLessThanOrEqual(MAX_CANVAS_PIXELS);
  });

  it("F-307: a line ends at \\r\\n, \\r or \\n: 6,000 lines ended by \\r alone show 5,000 and the sentence", () => {
    const lines = Array.from({ length: 6_000 }, (_, index) => `line ${index + 1}`);
    for (const end of ["\r", "\r\n"]) {
      const phase = contentPhase(note, "text/plain", bytes(lines.join(end) + end));
      if (phase.status !== "content") throw new Error("not content");
      expect(phase.preview!.cut).toEqual({ by: "lines", shown: MAX_PREVIEW_LINES, total: 6_000 });
      const html = view(phase);
      expect(html.match(/class="code-line"/g)?.length).toBe(MAX_PREVIEW_LINES);
      expect(words(html)).toContain(
        "This preview shows the first 5,000 of 6,000 lines, the most it shows; Save and Copy give the whole file.",
      );
      // Copy keeps the file's own line ends.
      expect(phase.text).toBe(lines.join(end) + end);
    }
  });

  it("F-307: Markdown nested past the bound shows its source at once, with its sentence, and Save still works", () => {
    const md = file("quotes.md", "text/markdown");
    // A 32 KB line of nested quotation markers.
    const deep = "> ".repeat(16_384);
    const phase = contentPhase(md, "text/markdown", bytes(deep));
    if (phase.status !== "content") throw new Error("not content");
    expect(phase.sourceOnly).toBe(true);
    const html = view(phase, md);
    expect(words(html)).toContain(
      `This file is shown as its source: it nests deeper than ${MAX_MARKDOWN_NESTING} levels, more than the preview draws.`,
    );
    expect(html).toContain('class="code-view"');
    expect(html).not.toContain("<blockquote");
    expect(html).not.toContain('role="tab"');
    expect(html).toContain('aria-label="Save quotes.md"');
    // At the bound, and lists by their markers and indent, the count is right.
    const at = contentPhase(md, "text/markdown", bytes("> ".repeat(MAX_MARKDOWN_NESTING) + "x"));
    expect(at.status === "content" && at.sourceOnly).toBe(false);
    const listed = Array.from(
      { length: 40 },
      (_, depth) => `${"  ".repeat(depth)}- level ${depth}`,
    );
    const lists = contentPhase(md, "text/markdown", bytes(listed.join("\n")));
    expect(lists.status === "content" && lists.sourceOnly).toBe(true);
  });

  it("F-307: whatever the Markdown renderer throws ends inside the reader, with the source shown", () => {
    expect(MarkdownBoundary.getDerivedStateFromError()).toEqual({ failed: true });
    const boundary = new MarkdownBoundary({
      children: createElement("p", null, "rendered"),
      source: createElement("pre", null, "# the source"),
    });
    boundary.state = { failed: true };
    const html = renderToStaticMarkup(createElement("div", null, boundary.render()));
    expect(words(html)).toBe(
      "This file is shown as its source: its preview couldn't be drawn. # the source",
    );
  });
});

/** A made-up one-page PDF drawing one grey picture `side` by `side`, compressed to a few KB. */
function pictureOnlyPdf(side: number): Uint8Array {
  const pixels = deflateSync(Buffer.alloc(side * side, 0x80));
  const content = `q ${side / 10} 0 0 ${side / 10} 0 0 cm /Im1 Do Q`;
  const parts: Array<string | Buffer> = [];
  const offsets: number[] = [];
  let length = 0;
  const push = (part: string | Buffer) => {
    parts.push(part);
    length += typeof part === "string" ? Buffer.byteLength(part, "latin1") : part.length;
  };
  push("%PDF-1.7\n");
  const object = (id: number, body: string | [string, Buffer, string]) => {
    offsets[id - 1] = length;
    if (typeof body === "string") push(`${id} 0 obj\n${body}\nendobj\n`);
    else {
      push(`${id} 0 obj\n${body[0]}`);
      push(body[1]);
      push(`${body[2]}\nendobj\n`);
    }
  };
  object(1, "<< /Type /Catalog /Pages 2 0 R >>");
  object(2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>");
  object(
    3,
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${side / 10} ${side / 10}] /Resources << /XObject << /Im1 5 0 R >> >> /Contents 4 0 R >>`,
  );
  object(4, `<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
  object(5, [
    `<< /Type /XObject /Subtype /Image /Width ${side} /Height ${side} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode /Length ${pixels.length} >>\nstream\n`,
    pixels,
    "\nendstream",
  ]);
  const xref = length;
  push(`xref\n0 6\n0000000000 65535 f \n`);
  for (const offset of offsets) push(`${String(offset).padStart(10, "0")} 00000 n \n`);
  push(`trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return new Uint8Array(
    Buffer.concat(
      parts.map((part) => (typeof part === "string" ? Buffer.from(part, "latin1") : part)),
    ),
  );
}
