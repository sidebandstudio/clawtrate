// #1370: a file's row names its kind in the same words as the reader's head, then its size; a kind
// with no word of its own is its extension in capitals with "file", with none just "File". A media
// type as the gateway sent it is never what a person reads.
import { describe, expect, it } from "vitest";
import { fileDetails, openName } from "../src/BotFiles.tsx";
import { fileChipName } from "../src/cards/MessagedCard.tsx";
import { metaLine, typeWords } from "../src/work/artifact.ts";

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
});
