import type { ChatFile, ConnectionState } from "@clawtrate/core";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { deferred } from "../../../packages/core/test/fake-gateway.ts";
import { tempDir } from "../../../test/temp-dir.ts";
import {
  createDocumentPreviews,
  type NativePreview,
  type PreviewEnd,
} from "../src/host/preview.ts";
import { createViewer } from "../src/host/share.ts";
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
    canDisplayPicture: vi.fn(async () => true),
    thumbnail: vi.fn(async () => "png"),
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
    await expect(previews.thumbnail(name, bytes)).resolves.toBe("data:image/png;base64,png");
    expect(native.thumbnail).toHaveBeenCalledWith("report.pdf", "AP8g");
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

  it.skipIf(process.platform !== "darwin")(
    "F-535: ImageIO checks the actual picture format, canvas and frame budget before display",
    () => {
      const source = readFileSync(
        new URL("../modules/clawtrate-preview/ios/PictureBudget.swift", import.meta.url),
        "utf8",
      );
      const fixtures = readFileSync(
        new URL("./fixtures/picture-budget.swift", import.meta.url),
        "utf8",
      );
      const scratch = tempDir("bot-picture-metadata-");
      const result = execFileSync("xcrun", ["swift", "-"], {
        env: { ...process.env, TMPDIR: scratch, TMP: scratch, TEMP: scratch },
        input: source + "\n" + fixtures,
        encoding: "utf8",
        timeout: 30_000,
      });
      expect(result.trim()).toBe("Picture formats and budgets passed");
    },
    35_000,
  );
  it.skipIf(process.platform !== "darwin")(
    "F-115: previews check eligibility before PDFKit, keep forms read-only, and can open while cancelled reads finish",
    () => {
      const reader = readFileSync(
        new URL("../modules/clawtrate-preview/ios/ReadOnlyPDF.swift", import.meta.url),
        "utf8",
      );
      const fixture = readFileSync(new URL("./fixtures/pdf-form.swift", import.meta.url), "utf8");
      const scratch = tempDir("preview-copy-swift-");
      const result = execFileSync("xcrun", ["swift", "-", scratch], {
        input: reader + "\n" + fixture,
        env: { ...process.env, TMPDIR: scratch, TMP: scratch, TEMP: scratch },
        encoding: "utf8",
        timeout: 30_000,
      });
      expect(result.trim().split(/\r?\n/)).toEqual([
        "read-only fields [true, true] Original value",
        "cancelled true",
        "non-PDF skipped true",
        "ineligible PDF skipped true",
        "original bytes true",
        "original fields [false, false]",
        "opened during cancellation true",
        "parser available again true",
      ]);
    },
    35_000,
  );
});
