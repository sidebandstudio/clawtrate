import { cleanFileName, guessKind, type ChatFile, type ConnectionState } from "@clawtrate/core";
import type { ShownStamp } from "../../../../packages/ui/src/stamp.ts";

export const samePreviewConnection = (before: ConnectionState, now: ConnectionState) =>
  before.target === now.target &&
  (before.gatewayId === null || before.gatewayId === now.gatewayId) &&
  before.connectedAt === now.connectedAt &&
  before.status === now.status;

export const THUMBNAIL_LIMIT = 32;

export function thumbnailKey(
  file: ChatFile,
  taskKey: string,
  stamp: ShownStamp,
  visible: boolean,
): string | null {
  if (!visible || file.artifactId === null) return null;
  const name = cleanFileName(file.name);
  if (
    !/\.pdf$/i.test(name) &&
    file.mimeType !== "application/pdf" &&
    !(file.mimeType ? file.mimeType.startsWith("image/") : guessKind(name) === "picture")
  )
    return null;
  return JSON.stringify([stamp.gatewayId, stamp.target, taskKey, file.artifactId]);
}

/** The store is the sole holder of thumbnails. Visible rows subscribe to their own entry. */
export function createThumbnailCache() {
  const entries = new Map<string, string>();
  const listeners = new Set<() => void>();
  return {
    get: (key: string) => entries.get(key) ?? null,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    put(key: string, uri: string) {
      entries.delete(key);
      entries.set(key, uri);
      if (entries.size > THUMBNAIL_LIMIT) entries.delete(entries.keys().next().value!);
      for (const listener of listeners) listener();
    },
    clear: () => entries.clear(),
  };
}

export const documentThumbnails = createThumbnailCache();
