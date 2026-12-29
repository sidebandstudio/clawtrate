import { describe, expect, it } from "vitest";
import { handedNote } from "../src/HandedPreview.tsx";
import { ARTIFACT_WORDS, isPreviewedPicture } from "../src/work/artifact.ts";
import { contentPhase, undrawnPhase } from "../src/work/ArtifactReader.tsx";

describe("F-307 F-733: damaged previewed pictures say they couldn't be drawn", () => {
  it("F-733: distinguishes picture kinds that preview from kinds that never preview", () => {
    expect(isPreviewedPicture("broken.png", "application/octet-stream")).toBe(true);
    expect(isPreviewedPicture("broken.png", "image/png")).toBe(true);
    expect(isPreviewedPicture("photo.jpg", null)).toBe(true);
    expect(isPreviewedPicture("diagram.svg", "image/svg+xml")).toBe(true);
    expect(isPreviewedPicture("scan.heic", "image/heic")).toBe(false);
    expect(isPreviewedPicture("archive.bin", "application/octet-stream")).toBe(false);
    expect(isPreviewedPicture("report.pdf", "application/pdf")).toBe(false);
    expect(isPreviewedPicture("song.mp3", "application/octet-stream")).toBe(false);
  });

  it("#3160: a damaged SVG served as text/plain, as the engine serves one, says it couldn't be drawn", () => {
    const damaged = Uint8Array.from([0x00, 0xff, 0xfe, 0x80, 0x01]);
    const phase = contentPhase({ name: "diagram.svg", mimeType: null }, "text/plain", damaged);
    expect(phase).toMatchObject({ body: "none", why: ARTIFACT_WORDS.pictureNotDrawn });
    const other = contentPhase({ name: "notes.bin", mimeType: null }, "text/plain", damaged);
    expect(other).not.toHaveProperty("why");
  });

  it("F-307: HandedPreview uses the picture line for broken SVGs and keeps noPreview for other non-text files", () => {
    expect(handedNote("diagram.svg", { status: "not-text" }, "code")).toBe(
      ARTIFACT_WORDS.pictureNotDrawn,
    );
    expect(handedNote("script.py", { status: "not-text" }, "code")).toBe(ARTIFACT_WORDS.noPreview);
  });
});

describe("#6483: a PDF that can't be shown isn't blamed on its kind", () => {
  const noise = Uint8Array.from([0x00, 0xff, 0xfe, 0x80, 0x01]);
  const cut = new TextEncoder().encode("%PDF-1.4\n1 0 obj\n<< /Type /Catalog");
  const read = (name: string, mimeType: string | null, data: Uint8Array) =>
    contentPhase({ name, mimeType }, mimeType, data);

  it("#6483: a PDF that starts as one but can't be drawn, and one that doesn't, say the PDF can't be shown", () => {
    const begun = read("scan.pdf", "application/pdf", cut);
    expect(begun).toMatchObject({ body: "pdf" });
    expect(begun).not.toHaveProperty("why");
    expect(undrawnPhase(begun)).toMatchObject({ body: "none", why: ARTIFACT_WORDS.pdfNotShown });
    for (const type of ["application/pdf", "application/octet-stream", null])
      expect(read("scan.pdf", type, noise)).toMatchObject({
        body: "none",
        why: ARTIFACT_WORDS.pdfNotShown,
      });
  });

  it("#6483: a kind with no preview, and a recording that can't be played, keep their words", () => {
    expect(read("archive.bin", "application/octet-stream", noise)).not.toHaveProperty("why");
    // Named a PDF but served as an archive: its facts say ZIP archive, so its words do too.
    expect(read("export.pdf", "application/zip", noise)).not.toHaveProperty("why");
    expect(undrawnPhase(read("note.wav", "audio/wav", noise))).not.toHaveProperty("why");
  });

  it("#6483: the words claim no damage, and name Save and another copy", () => {
    expect(ARTIFACT_WORDS.pdfNotShown).toBe(
      "This PDF can't be shown here. Save it to try in another app, or ask for another copy.",
    );
  });
});
