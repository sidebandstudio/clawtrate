// #1370: a file's row names its kind in the same words as the reader's head, then its size; a kind
// with no word of its own is its extension in capitals with "file", with none just "File". A media
// type as the gateway sent it is never what a person reads.
import { isDrawnPicture } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { fileDetails, openName } from "../src/BotFiles.tsx";
import { fileChipName } from "../src/cards/MessagedCard.tsx";
import {
  bodyOf,
  delimiterOf,
  GENERIC_TYPES,
  languageOf,
  looksLikePdf,
  looksLikeSvg,
  metaLine,
  textOf,
  typeWords,
  type ArtifactBody,
} from "../src/work/artifact.ts";
import { contentPhase, factsOf } from "../src/work/ArtifactReader.tsx";
import { tableDelimiter } from "../src/work/table.ts";

const RAW = [
  "application/pdf",
  "text/markdown",
  "application/octet-stream",
  "application/zip",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-excel",
  "image/png",
  "audio/wav",
];

describe("a file's kind, in words", () => {
  it("#1370: each kind the reader names has its word; the rest are their extension, or File", () => {
    expect(
      [
        ["reviews-draft.pdf", "application/pdf"],
        ["disk-report.md", "text/markdown"],
        ["trail-photos.zip", "application/zip"],
        ["route.csv", "text/csv"],
        ["plan.json", "application/json"],
        ["scan.png", "image/png"],
        ["voice-note.wav", "audio/wav"],
        ["ridge-clip.webm", "video/webm"],
        ["notes.txt", "text/plain"],
        ["trail_stats.py", "text/x-python"],
        ["gps-track.bin", "application/octet-stream"],
        ["budget.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
        ["archive.tar.gz", "application/gzip"],
        ["README", "application/octet-stream"],
        [".env", null],
        ["odd.name-with-a-very-long-extension", null],
      ].map(([name, type]) => typeWords(name!, type ?? null)),
    ).toEqual([
      "PDF",
      "Markdown",
      "ZIP archive",
      "CSV",
      "JSON",
      "Picture",
      "Recording",
      "Video",
      "Text",
      "Code",
      "BIN file",
      "Spreadsheet",
      "GZ file",
      "File",
      "File",
      "File",
    ]);
  });

  it("#1370: a handed-over file's row says its kind then its size, as the reader's head does, never its media type", () => {
    for (const mimeType of RAW) {
      const file = { name: "trail-report.docx", mimeType, sizeBytes: 182_272 };
      expect(fileDetails(file)).toBe(metaLine(file));
      expect(fileDetails(file)).not.toContain("/");
      expect(openName({ ...file, artifactId: "a" } as never)).not.toContain(mimeType);
    }
    expect(
      fileDetails({
        name: "gps-track.bin",
        mimeType: "application/octet-stream",
        sizeBytes: 2_048,
      }),
    ).toBe("BIN file · 2 KB");
    expect(
      fileDetails({ name: "blob", mimeType: "application/octet-stream", sizeBytes: null }),
    ).toBe("File");
  });

  it("#1370: a file chip with no name or address names its kind, never its media type", () => {
    expect(fileChipName({ name: "notes.txt", mimeType: "text/plain" })).toBe("notes.txt");
    expect(fileChipName({ uri: "file:///shared/notes.txt" })).toBe("file:///shared/notes.txt");
    expect(fileChipName({ mimeType: "application/pdf" })).toBe("PDF");
    expect(fileChipName({ mimeType: "application/octet-stream" })).toBe("File");
    expect(fileChipName({})).toBe("A file");
  });

  it("#1370: an extension that names a member of a plain object is no kind of its own", () => {
    for (const name of [
      "blob.constructor",
      "x.tostring",
      "a.__proto__",
      "o.hasownproperty",
      "v.valueof",
    ])
      expect(typeWords(name, null), name).not.toBe("Code");
    expect(typeWords("blob.constructor", null)).toBe("File");
    expect(typeWords("x.toString", null)).toBe("TOSTRING file");
    expect(languageOf("blob.constructor", null)).toBeNull();
    expect(bodyOf("blob.constructor", null, new Uint8Array([0, 1]))).toBe("none");
  });

  it("#1370: with no word in its name, the gateway's media type names the kind", () => {
    expect(
      typeWords("budget", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
    ).toBe("Spreadsheet");
    expect(
      typeWords(
        "report",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      ),
    ).toBe("Word document");
    expect(typeWords("scan", "image/png")).toBe("Picture");
    expect(typeWords("notes", "text/markdown")).toBe("Markdown");
  });

  it("#1370: a specific media type wins over the name; a missing or generic one leaves it to the name", () => {
    // The gateway says it is a zip: a zip in the row. Its bytes are no zip but a PDF, as its name
    // says, so the reader still opens what the name alone opened.
    expect(typeWords("export.pdf", "application/zip")).toBe("ZIP archive");
    expect(
      bodyOf("export.pdf", "application/zip", new TextEncoder().encode("%PDF-1.4\n%%EOF")),
    ).toBe("pdf");
    expect(bodyOf("export.pdf", "application/zip", new Uint8Array([0, 1, 2]))).toBe("none");
    expect(typeWords("photo.png", "application/pdf")).toBe("PDF");
    // Generic types say nothing: the name decides.
    for (const generic of GENERIC_TYPES)
      expect(typeWords("export.pdf", generic), generic).toBe("PDF");
    expect(typeWords("export.pdf", null)).toBe("PDF");
    // `text/plain` says only text, `application/zip` only zip: a name that says more decides.
    expect(typeWords("job.py", "text/plain")).toBe("Code");
    expect(typeWords("report.md", "text/plain")).toBe("Markdown");
    expect(typeWords("notes.txt", "text/plain")).toBe("Text");
    expect(typeWords("report.docx", "application/zip")).toBe("Word document");
    expect(typeWords("budget.xlsx", "application/zip")).toBe("Spreadsheet");
    expect(typeWords("talk.pptx", "application/zip")).toBe("Presentation");
    expect(
      typeWords(
        "talk",
        "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      ),
    ).toBe("Presentation");
    // A specific type with no word of its own is the name's extension, never the name's kind.
    expect(typeWords("export.pdf", "application/x-msdownload")).toBe("PDF file");
  });

  it("#1370: what the reader opens a file as rests on the same decision as its words", () => {
    const text = new TextEncoder().encode("# Notes\n");
    const cases: Array<[string, string | null, string, string]> = [
      ["report.md", "text/plain", "Markdown", "markdown"],
      ["notes", "text/markdown", "Markdown", "markdown"],
      ["data.csv", "text/plain", "CSV", "table"],
      ["readme.md", "application/zip", "ZIP archive", "markdown"],
      ["job.py", "application/octet-stream", "Code", "code"],
    ];
    for (const [name, type, words, body] of cases) {
      expect(typeWords(name, type), name).toBe(words);
      expect(bodyOf(name, type, text), name).toBe(body);
    }
  });

  it("#1370: an XML document served as its own `+xml` type is its source, by name or without one", () => {
    const feed = new TextEncoder().encode('<?xml version="1.0"?><rss version="2.0"></rss>');
    for (const [name, type] of [
      ["feed.xml", "application/rss+xml"],
      ["feed", "application/rss+xml"],
      ["news.atom", "application/atom+xml"],
      ["map.kml", "application/vnd.google-earth.kml+xml"],
    ] as const) {
      expect(bodyOf(name, type, feed), `${name} ${type}`).toBe("code");
      expect(typeWords(name, type), `${name} ${type}`).toBe("Code");
    }
    // XHTML and SVG keep their own kinds.
    expect(typeWords("page", "application/xhtml+xml")).toBe("HTML");
    expect(typeWords("logo", "image/svg+xml")).toBe("Picture");
  });

  it("#1370: a file named as text or code, served as a type this app has no word for, is what its name says", () => {
    const text = new TextEncoder().encode("a,b\n1,2\n");
    expect(typeWords("route.csv", "application/vnd.ms-excel")).toBe("CSV");
    expect(bodyOf("route.csv", "application/vnd.ms-excel", text)).toBe("table");
    expect(typeWords("job.py", "application/x-python")).toBe("Code");
    expect(bodyOf("job.py", "application/x-python", text)).toBe("code");
    expect(typeWords("notes.txt", "application/x-unknown-text")).toBe("Text");
  });

  it("#1370: a table splits as its words say: a TSV on tabs, a CSV on commas, whatever the name, the type's parameters aside", () => {
    expect(typeWords("report.tsv", "text/csv")).toBe("CSV");
    expect(delimiterOf("report.tsv", "text/csv")).toBe(",");
    expect(delimiterOf("report", "text/tab-separated-values; charset=utf-8")).toBe("\t");
    expect(delimiterOf("report", "Text/CSV; charset=utf-8")).toBe(",");
    expect(delimiterOf("rows.tsv", null)).toBe("\t");
    expect(delimiterOf("rows.tsv", "application/octet-stream")).toBe("\t");
    // Drawn as a table by its name when its type was wrong about it: split as its name says.
    expect(delimiterOf("rows.tsv", "application/zip")).toBe("\t");
  });

  it("#1370: nothing that opened before the media type was asked first loses its preview", () => {
    const encode = (text: string) => new TextEncoder().encode(text);
    const bytes: Record<string, Uint8Array> = {
      pdf: encode("%PDF-1.4\n%%EOF"),
      zip: new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0]),
      svg: encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>'),
      png: new Uint8Array([
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0,
        0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0,
      ]),
      text: encode("# Notes\nA line, with a comma\tand a tab\n"),
      json: encode('{"a": [1, 2]}'),
      xml: encode('<?xml version="1.0"?><feed></feed>'),
      binary: new Uint8Array([0, 0xff, 0xfe, 0, 7]),
    };
    const names = [
      "report.pdf",
      "notes.md",
      "page.html",
      "letter.docx",
      "budget.xlsx",
      "talk.pptx",
      "photos.zip",
      "data.csv",
      "data.tsv",
      "plan.json",
      "logo.svg",
      "scan.png",
      "song.mp3",
      "clip.mp4",
      "notes.txt",
      "job.py",
      "feed.xml",
      "Makefile",
      "README",
      "track.bin",
    ];
    const types = [
      null,
      ...GENERIC_TYPES,
      "text/plain",
      "text/plain; charset=utf-8",
      "application/pdf",
      "text/markdown",
      "text/html",
      "application/xhtml+xml",
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      "application/zip",
      "text/csv",
      "text/tab-separated-values",
      "application/json",
      "application/ld+json",
      "application/geo+json",
      "image/svg+xml",
      "image/png",
      "audio/mpeg",
      "video/mp4",
      "text/x-python",
      "text/xml",
      "application/xml",
      "application/rss+xml",
      "application/atom+xml",
      "application/x-python",
      "application/x-sh",
      "application/x-yaml",
      "application/vnd.ms-excel",
      "application/x-msdownload",
      "application/vnd.example",
    ];
    const lost: string[] = [];
    for (const name of names)
      for (const type of types)
        for (const [kind, data] of Object.entries(bytes)) {
          const before = openedBefore(name, type, data);
          const now = bodyOf(name, type, data);
          // Lost: no preview now, or a text preview now handed to a player its bytes don't fit.
          const textLost = TEXT_BODIES.has(before) && (now === "audio" || now === "video");
          if ((before !== "none" && now === "none") || textLost)
            lost.push(
              `${name} as ${type ?? "no type"} with ${kind} bytes (was ${before}, now ${now})`,
            );
        }
    expect(lost).toEqual([]);
  });
});

/** Bodies that show a file's text. */
const TEXT_BODIES = new Set<ArtifactBody>(["code", "markdown", "html", "table", "json"]);

/**
 * What the reader opened a file as before its media type was asked first (`main` at #1524): the
 * rule `bodyOf` must still open everything this opened. Kept here as it was, as the measure.
 */
function openedBefore(name: string, mimeType: string | null, bytes: Uint8Array): ArtifactBody {
  const type = mimeType?.toLowerCase() ?? null;
  const dot = name.lastIndexOf(".");
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
  const zip = bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
  const word = new Set([
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "application/vnd.ms-word.document.macroenabled.12",
  ]);
  const sheet = new Set([
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "application/vnd.ms-excel.sheet.macroenabled.12",
  ]);
  const deck = new Set([
    "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    "application/vnd.ms-powerpoint.presentation.macroenabled.12",
  ]);
  const textTypes = new Set([
    "application/json",
    "application/ld+json",
    "application/xml",
    "application/javascript",
    "application/x-javascript",
    "application/ecmascript",
    "application/typescript",
    "application/x-sh",
    "application/x-yaml",
    "application/yaml",
    "application/toml",
    "application/sql",
    "application/graphql",
    "application/x-httpd-php",
  ]);
  const plain = new Set(["txt", "log", "csv", "tsv", "text", "conf", "cfg", "env", "rst", "adoc"]);
  const code = languageOf(name, null) !== null;
  if ((type === "application/pdf" || ext === "pdf") && looksLikePdf(bytes)) return "pdf";
  if ((type !== null && word.has(type)) || ["docx", "docm"].includes(ext))
    return zip ? "docx" : "none";
  // #1528's spreadsheet, as it opened beside the Word document before kinds were one decision.
  if ((type !== null && sheet.has(type)) || ["xlsx", "xlsm"].includes(ext))
    return zip ? "xlsx" : "none";
  // F-652's presentation, as it opened beside them before kinds were one decision.
  if ((type !== null && deck.has(type)) || ["pptx", "pptm"].includes(ext))
    return zip ? "pptx" : "none";
  const svgName = type === "image/svg+xml" || ext === "svg";
  if (svgName && (type === "image/svg+xml" || !type?.startsWith("image/"))) {
    const text = textOf(bytes);
    if (text !== null && looksLikeSvg(text)) return "svg";
  }
  if (type?.startsWith("image/")) return isDrawnPicture(type, bytes) ? "picture" : "none";
  if (type?.startsWith("audio/")) return "audio";
  if (type?.startsWith("video/")) return "video";
  const named =
    (type !== null && (type.startsWith("text/") || textTypes.has(type))) || code || plain.has(ext);
  const unknown = type === null || type === "application/octet-stream";
  if ((named || unknown) && textOf(bytes) !== null) {
    if (type === "text/markdown" || ["md", "markdown", "mdx"].includes(ext)) return "markdown";
    if (type === "text/html" || ["html", "htm"].includes(ext)) return "html";
    if (tableDelimiter(ext, type) !== null) return "table";
    if (type === "application/json" || type?.endsWith("+json") || ext === "json") return "json";
    return "code";
  }
  return "none";
}

describe("a file whose name and type disagree", () => {
  const encode = (text: string) => new TextEncoder().encode(text);
  const mp3 = new Uint8Array([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0, 0]);
  const png = new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1,
    0, 0, 0, 1, 8, 6, 0, 0, 0,
  ]);

  it("#1535: a name alone sends a file to the player only when its bytes are a recording or a video", () => {
    // Text named as a recording, with no type that says more: its text.
    expect(bodyOf("song.mp3", "application/octet-stream", encode("la la la\n"))).toBe("code");
    expect(bodyOf("clip.mp4", null, encode("not a video"))).toBe("code");
    // Bytes that are neither text nor media: nothing to play.
    expect(bodyOf("clip.mp4", null, new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7, 8]))).toBe("none");
    // Bytes that are a recording or a video, by their name: played.
    expect(bodyOf("song.mp3", "application/octet-stream", mp3)).toBe("audio");
    const mp4 = new Uint8Array([0, 0, 0, 24, ...encode("ftypisom"), 0, 0, 0, 0]);
    expect(bodyOf("clip.mp4", null, mp4)).toBe("video");
    // A type that says it is a recording plays it, whatever the bytes look like to this check.
    expect(bodyOf("song.mp3", "audio/mpeg", encode("la la la\n"))).toBe("audio");
  });

  it("#1535: a picture served as another picture type is drawn as the type its bytes are", () => {
    expect(bodyOf("scan.png", "image/jpeg", png)).toBe("picture");
    expect(bodyOf("scan", "image/jpeg", png)).toBe("picture");
    expect(bodyOf("scan.png", "image/jpeg", encode("not a picture"))).toBe("none");
  });

  it("#1535: the body reads the type as the words do, its parameters aside", () => {
    expect(bodyOf("scan.png", "image/png; name=scan.png", png)).toBe("picture");
    expect(bodyOf("notes", "Application/Octet-Stream; x=1", encode("# Notes\n"))).toBe("code");
    expect(typeWords("notes", "Application/Octet-Stream; x=1")).toBe("File");
  });

  it("#1535: once read, the facts name the type the bytes came as, not only the message's", () => {
    const file = {
      name: "scan",
      mimeType: "application/octet-stream",
      sizeBytes: 29,
      artifactId: "a",
    } as never;
    const phase = contentPhase(file, "image/png", png);
    expect(typeWords("scan", factsOf(file, phase).mimeType)).toBe("Picture");
    // Until then, the message's.
    expect(factsOf(file, { status: "loading" } as never).mimeType).toBe("application/octet-stream");
  });
});
