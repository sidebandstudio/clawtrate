import { describe, expect, it } from "vitest";
import { handedNote } from "../src/HandedPreview.tsx";
import { ARTIFACT_WORDS, isPreviewedPicture } from "../src/work/artifact.ts";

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

  it("F-307: HandedPreview uses the picture line for broken SVGs and keeps noPreview for other non-text files", () => {
    expect(handedNote("diagram.svg", { status: "not-text" }, "code")).toBe(
      ARTIFACT_WORDS.pictureNotDrawn,
    );
    expect(handedNote("script.py", { status: "not-text" }, "code")).toBe(ARTIFACT_WORDS.noPreview);
  });
});
