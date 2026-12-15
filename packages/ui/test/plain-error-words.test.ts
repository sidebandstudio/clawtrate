import { describe, expect, it } from "vitest";
import { handedNote } from "../src/HandedPreview.tsx";
import { ARTIFACT_WORDS, isPreviewedPicture, readFailure } from "../src/work/artifact.ts";

describe("F-320: engine file read failures use plain words without bot ids or raw codes", () => {
  it("F-320: EACCES and EPERM say the bot isn't allowed to read the file and hide Try again", () => {
    expect(readFailure("locked.txt", "Otto", "Bot otto: EACCES.")).toEqual({
      line: "Otto can't read locked.txt. It isn't allowed to read it.",
      retryable: false,
    });
    expect(readFailure("locked.txt", "Otto", "Bot otto: EPERM.")).toEqual({
      line: "Otto can't read locked.txt. It isn't allowed to read it.",
      retryable: false,
    });
  });

  it("F-320: ENOENT and No such file say the file is gone and hide Try again", () => {
    expect(readFailure("gone.txt", "Otto", "Bot otto: ENOENT.")).toEqual({
      line: "Otto can't read gone.txt. It's gone.",
      retryable: false,
    });
    expect(readFailure("gone.txt", "Otto", "No such file.")).toEqual({
      line: "Otto can't read gone.txt. It's gone.",
      retryable: false,
    });
  });

  it("F-320: other raw engine codes use a generic plain sentence and keep Try again", () => {
    const failure = readFailure("notes.txt", "Otto", "Bot otto: EIO.");
    expect(failure).toEqual({
      line: "Otto can't read notes.txt. Something went wrong opening it.",
      retryable: true,
    });
    expect(failure.line).not.toContain("otto");
    expect(failure.line).not.toContain("EIO");
    expect(readFailure("notes.txt", "Otto", "A bot: failed.")).toEqual({
      line: "Otto can't read notes.txt. Something went wrong opening it.",
      retryable: true,
    });
  });

  it("F-320: transient non-code failures keep their sentence and Try again", () => {
    expect(readFailure("media-box.md", "Otto", "The gateway did not answer in time.")).toEqual({
      line: "Couldn't open media-box.md. The gateway did not answer in time.",
      retryable: true,
    });
  });
});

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
