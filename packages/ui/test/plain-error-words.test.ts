import { describe, expect, it } from "vitest";
import { handedNote } from "../src/HandedPreview.tsx";
import { ARTIFACT_WORDS, isPreviewedPicture } from "../src/work/artifact.ts";
import { contentPhase } from "../src/work/ArtifactReader.tsx";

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
