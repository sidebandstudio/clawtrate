import { cleanFileName, toBase64 } from "@clawtrate/core";
import type { Viewer } from "./share.ts";

export type PreviewEnd = "closed" | "unsupported" | "busy" | "failed" | "no-screen";

export const PREVIEW_WORDS = {
  unsupported: "This iPhone can't preview this type of file.",
  busy: "Another file is open. Try again once it has closed.",
  failed: "This iPhone couldn't open the preview.",
  "no-screen": "The preview didn't open.",
} satisfies Record<Exclude<PreviewEnd, "closed">, string>;

export type NativePreview = {
  sweep(): Promise<void>;
  open(id: string, name: string, base64: string, time: string | null): Promise<PreviewEnd>;
  cancel(id: string): Promise<void>;
  picturePixels(base64: string, mime: string): Promise<number>;
  thumbnail(id: string, name: string, base64: string): Promise<string | null>;
  cancelThumbnail(id: string): Promise<void>;
};

export function createDocumentPreviews(native: NativePreview, newId: () => string) {
  return {
    sweep: () => void native.sweep().catch(() => {}),
    async open(
      name: string,
      bytes: Uint8Array,
      viewer: Viewer,
      time: string | null = null,
    ): Promise<PreviewEnd> {
      if (viewer.gone()) return "closed";
      const id = newId();
      const opening = native.open(id, cleanFileName(name), toBase64(bytes), time);
      const stop = viewer.whenGone(() => void native.cancel(id).catch(() => {}));
      try {
        return await opening;
      } finally {
        stop();
      }
    },
    picturePixels: (base64: string, mime: string) => native.picturePixels(base64, mime),
    async thumbnail(name: string, bytes: Uint8Array, viewer: Viewer): Promise<string | null> {
      const id = newId();
      const making = native.thumbnail(id, cleanFileName(name), toBase64(bytes));
      const stop = viewer.whenGone(() => void native.cancelThumbnail(id).catch(() => {}));
      try {
        const png = await making;
        return png ? `data:image/png;base64,${png}` : null;
      } finally {
        stop();
      }
    },
  };
}

export type DocumentPreviews = ReturnType<typeof createDocumentPreviews>;
