// #1370: a file's row names its kind in the same words as the reader's head, then its size; a kind
// with no word of its own is its extension in capitals with "file", with none just "File". A media
// type as the gateway sent it is never what a person reads.
import { describe, expect, it } from "vitest";
import { fileDetails, openName } from "../src/BotFiles.tsx";
import { fileChipName } from "../src/cards/MessagedCard.tsx";
import { bodyOf, GENERIC_TYPES, languageOf, metaLine, typeWords } from "../src/work/artifact.ts";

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
    // The gateway says it is a zip: a zip, in the row and in the reader.
    expect(typeWords("export.pdf", "application/zip")).toBe("ZIP archive");
    expect(
      bodyOf("export.pdf", "application/zip", new TextEncoder().encode("%PDF-1.4\n%%EOF")),
    ).toBe("none");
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
    // A specific type with no word of its own is the name's extension, never the name's kind.
    expect(typeWords("export.pdf", "application/x-msdownload")).toBe("PDF file");
  });

  it("#1370: what the reader opens a file as rests on the same decision as its words", () => {
    const text = new TextEncoder().encode("# Notes\n");
    const cases: Array<[string, string | null, string, string]> = [
      ["report.md", "text/plain", "Markdown", "markdown"],
      ["notes", "text/markdown", "Markdown", "markdown"],
      ["data.csv", "text/plain", "CSV", "table"],
      ["readme.md", "application/zip", "ZIP archive", "none"],
      ["job.py", "application/octet-stream", "Code", "code"],
    ];
    for (const [name, type, words, body] of cases) {
      expect(typeWords(name, type), name).toBe(words);
      expect(bodyOf(name, type, text), name).toBe(body);
    }
  });
});
