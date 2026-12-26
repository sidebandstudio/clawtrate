import type { ChatFile, ConnectionState } from "@clawtrate/core";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { deferred } from "./fixtures/waits.ts";
import {
  createDocumentPreviews,
  type NativePreview,
  type PreviewEnd,
} from "../src/host/preview.ts";
import { createViewer } from "../src/host/share.ts";
import { pictureFile } from "../src/transcript.ts";
import {
  createThumbnailCache,
  samePreviewConnection,
  thumbnailKey,
} from "../src/presentation/document-previews.ts";

const bytes = Uint8Array.of(0, 255, 32);
const stamp = { gatewayId: "gateway", target: 2, connectedAt: 123 };
const pdf: ChatFile = {
  artifactId: "artifact",
  name: "report.PDF",
  mimeType: "application/pdf",
  sizeBytes: 3,
};

function setup() {
  const opened = deferred<PreviewEnd>();
  const native = {
    sweep: vi.fn(async () => {}),
    open: vi.fn(() => opened.promise),
    cancel: vi.fn(async () => {}),
    picturePixels: vi.fn(async () => 16),
    thumbnail: vi.fn(async () => "png"),
    cancelThumbnail: vi.fn(async () => {}),
  } satisfies NativePreview;
  const previews = createDocumentPreviews(native, () => "preview");
  return { native, previews, opened };
}

describe("F-115 document previews", () => {
  it("hands the exact bytes, cleaned name and known time to the system", async () => {
    const { native, previews, opened } = setup();
    const name = "../../elsewhere\\re\u202Eport.pdf";
    const open = previews.open(name, bytes, createViewer(), "Sent Today 9:30 AM");
    expect(native.open).toHaveBeenCalledWith("preview", "report.pdf", "AP8g", "Sent Today 9:30 AM");
    opened.resolve("unsupported");
    await expect(open).resolves.toBe("unsupported");
    await expect(previews.thumbnail(name, bytes, createViewer())).resolves.toBe(
      "data:image/png;base64,png",
    );
    expect(native.thumbnail).toHaveBeenCalledWith("preview", "report.pdf", "AP8g");
  });

  it("skips a row already gone and cancels its active preview when it leaves", async () => {
    const { native, previews, opened } = setup();
    const viewer = createViewer();
    const discarded = createViewer();
    discarded.leave();
    await expect(previews.open("first.pdf", bytes, discarded)).resolves.toBe("closed");
    expect(native.open).not.toHaveBeenCalled();
    const open = previews.open("second.pdf", bytes, viewer);
    viewer.leave();
    expect(native.cancel).toHaveBeenCalledExactlyOnceWith("preview");
    opened.resolve("closed");
    await expect(open).resolves.toBe("closed");
  });

  it("stops work on reconnect, gateway switches, and disconnect, but lets a gateway name itself", () => {
    const connection = { ...stamp, status: "connected" } as ConnectionState;
    expect(samePreviewConnection(connection, { ...connection })).toBe(true);
    expect(samePreviewConnection({ ...connection, gatewayId: null }, connection)).toBe(true);
    expect(samePreviewConnection(connection, { ...connection, connectedAt: 124 })).toBe(false);
    expect(samePreviewConnection(connection, { ...connection, target: 3 })).toBe(false);
    expect(samePreviewConnection(connection, { ...connection, gatewayId: "other" })).toBe(false);
    expect(samePreviewConnection(connection, { ...connection, status: "disconnected" })).toBe(
      false,
    );
  });

  it("only requests thumbnails for visible, downloadable PDFs and images, scoped to their task and gateway", () => {
    const key = thumbnailKey(pdf, "task", stamp, true);
    expect(key).not.toBeNull();
    expect(
      thumbnailKey({ ...pdf, name: "photo.jpg", mimeType: "image/jpeg" }, "task", stamp, true),
    ).not.toBeNull();
    expect(thumbnailKey(pdf, "task", stamp, false)).toBeNull();
    expect(thumbnailKey({ ...pdf, artifactId: null }, "task", stamp, true)).toBeNull();
    expect(
      thumbnailKey({ ...pdf, name: "notes.txt", mimeType: "text/plain" }, "task", stamp, true),
    ).toBeNull();
    expect(thumbnailKey(pdf, "other", stamp, true)).not.toBe(key);
    expect(thumbnailKey(pdf, "task", { ...stamp, target: 3 }, true)).not.toBe(key);
  });

  it("#1384: takes a file with no type for a picture when its name says so", () => {
    expect(
      thumbnailKey({ ...pdf, name: "photo.PNG", mimeType: null }, "task", stamp, true),
    ).not.toBeNull();
    expect(
      thumbnailKey({ ...pdf, name: "notes.txt", mimeType: null }, "task", stamp, true),
    ).toBeNull();
  });

  it("#1384: names a picture by its type unless its name already ends in a picture's", () => {
    const picture = (alt: string, mimeType: string) =>
      pictureFile({
        artifactId: "a",
        alt,
        prompt: null,
        mimeType,
        width: null,
        height: null,
        sizeBytes: 3,
      }).name;
    expect(picture("Diagram v1.2", "image/png")).toBe("Diagram v1.2.png");
    expect(picture("Diagram v1.2", "image/jpeg")).toBe("Diagram v1.2.jpg");
    expect(picture("photo.JPEG", "image/jpeg")).toBe("photo.JPEG");
    expect(picture("photo.png", "image/jpeg")).toBe("photo.png");
    expect(picture("scan.tif", "image/tiff")).toBe("scan.tif");
  });

  it("keeps at most 32 thumbnails in memory and releases an evicted row's image", () => {
    const cache = createThumbnailCache();
    const changed = vi.fn();
    const stop = cache.subscribe(changed);
    for (let n = 0; n < 33; n += 1) cache.put(String(n), `image-${n}`);
    expect(changed).toHaveBeenCalledTimes(33);
    expect(cache.get("0")).toBeNull();
    expect(cache.get("1")).toBe("image-1");
    expect(cache.get("32")).toBe("image-32");
    stop();
    cache.put("33", "image-33");
    expect(changed).toHaveBeenCalledTimes(33);
  });

  it("sweeps previous previews and keeps the share sheet's copy when its reader closes", () => {
    const { previews, native } = setup();
    previews.sweep();
    expect(native.sweep).toHaveBeenCalledOnce();
    const swift = readFileSync(
      new URL("../modules/clawtrate-preview/ios/ClawtratePreviewModule.swift", import.meta.url),
      "utf8",
    );
    expect(swift).toContain("temporaryDirectory");
    expect(swift).toContain('appendingPathComponent("clawtrate-preview", isDirectory: true)');
    expect(swift).toContain("removeItem(at: PreviewCopy.root)");
    expect(swift).toContain("fileAt: copy.url");
    expect(swift).toContain("QLPreviewController.canPreview(copy.url as NSURL)");
    expect(swift).toContain("UIActivityViewController(activityItems: [copy.url]");
    expect(swift).toContain("sheet.completionWithItemsHandler = { [copy]");
    expect(swift).toContain("previewCopy = nil");
    expect(swift).toContain("navigation.modalPresentationStyle = .fullScreen");
  });
});
