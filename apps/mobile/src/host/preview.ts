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
  canDisplayPicture(base64: string, mime: string): Promise<boolean>;
  thumbnail(name: string, base64: string): Promise<string | null>;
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
    canDisplayPicture: (base64: string, mime: string) => native.canDisplayPicture(base64, mime),
    async thumbnail(name: string, bytes: Uint8Array): Promise<string | null> {
      const png = await native.thumbnail(cleanFileName(name), toBase64(bytes));
      return png ? `data:image/png;base64,${png}` : null;
    },
  };
}

export type DocumentPreviews = ReturnType<typeof createDocumentPreviews>;
