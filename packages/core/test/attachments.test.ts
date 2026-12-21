// Attachment limits: 6 MiB per image, 20 MiB per file, checked before a file is
// kept; the 25 MiB frame checked before a message reaches the socket
// (capability map row 19, attachments). Parity rows F-074 and F-285.

import { describe, expect, it } from "vitest";
import {
  AttachmentStore,
  AttachmentTooLargeError,
  MAX_FILE_BYTES,
  MAX_IMAGE_BYTES,
} from "../src/attachments.ts";

let counter = 0;
const store = (options: { maxTotalBytes?: number; now?: () => number } = {}) =>
  new AttachmentStore({ newId: () => `a-${(counter += 1)}`, ...options });
const b64 = (bytes: number) => "A".repeat(Math.ceil(bytes / 3) * 4);

describe("attachment store (F-074, F-285)", () => {
  it("#3721: pending files stay with their original home even after a refused send", () => {
    const files = store();
    const file = files.add({ fileName: "a.txt", mimeType: "text/plain" }, 3, () => b64(3), "first");
    files.take([file.id]).restore();
    expect(files.belongTo([file.id], "second")).toBe(false);
    expect(files.belongTo([file.id], "first")).toBe(true);
  });

  it("refuses an image over 6 MiB and a file over 20 MiB before keeping or encoding it", () => {
    const files = store();
    let encoded = 0;
    const encode = () => {
      encoded += 1;
      return "";
    };
    expect(() =>
      files.add({ fileName: "big.png", mimeType: "image/png" }, MAX_IMAGE_BYTES + 1, encode),
    ).toThrow(AttachmentTooLargeError);
    expect(() =>
      files.add({ fileName: "big.zip", mimeType: "application/zip" }, MAX_FILE_BYTES + 1, encode),
    ).toThrow(AttachmentTooLargeError);
    expect(encoded).toBe(0);
    expect(
      files.add({ fileName: "ok.png", mimeType: "image/png" }, MAX_IMAGE_BYTES, encode),
    ).toMatchObject({
      fileName: "ok.png",
      sizeBytes: MAX_IMAGE_BYTES,
    });
    expect(encoded).toBe(1);
  });

  it("rejects malformed names and types, and bounds what waits in memory", () => {
    const files = store({ maxTotalBytes: 100 });
    expect(() => files.check({ fileName: "../etc/passwd", mimeType: "text/plain" }, 1)).toThrow(
      "invalid file name",
    );
    expect(() => files.check({ fileName: "a.txt", mimeType: "text" }, 1)).toThrow(
      "invalid file type",
    );
    files.add({ fileName: "a.txt", mimeType: "text/plain" }, 80, () => b64(80));
    expect(() => files.check({ fileName: "b.txt", mimeType: "text/plain" }, 30)).toThrow(/waiting/);
  });

  it("hands files to one message, then forgets them; expired ones are gone", () => {
    let now = 0;
    const files = store({ now: () => now });
    const info = files.add({ fileName: "a.png", mimeType: "image/png" }, 3, () => "AAAA");
    expect(files.get([info.id])).toEqual([
      { type: "image", mimeType: "image/png", fileName: "a.png", content: "AAAA" },
    ]);
    files.release([info.id]);
    expect(() => files.get([info.id])).toThrow(/no longer available/);
    const later = files.add({ fileName: "b.txt", mimeType: "text/plain" }, 3, () => "AAAA");
    now = 16 * 60_000;
    expect(() => files.get([later.id])).toThrow(/no longer available/);
  });
});
