// A small picture of a picture file in the Library's rows, read with the same read that opens it
// in the reader. Only pictures, and only up to `THUMB_MAX_BYTES`: anything else, or a read that
// fails, keeps the row's icon. The picture lives only while its row does.

import type { ClawtrateBridge } from "@clawtrate/core";
import { useEffect, useState, type ReactNode } from "react";
import { collect } from "./content.ts";

/** A picture past this size keeps its icon: its row would cost a whole read of it. */
export const THUMB_MAX_BYTES = 4 * 1024 * 1024;

const PICTURE = /\.(png|jpe?g|gif|webp|avif|bmp)$/i;

/** Whether a row of this name and size shows its picture. */
export const wantsThumb = (name: string, size: number | null) =>
  PICTURE.test(name) && size !== null && size > 0 && size <= THUMB_MAX_BYTES;

export function TaskFileThumb({
  bridge,
  taskKey,
  path,
  version,
  fallback,
}: {
  bridge: ClawtrateBridge;
  taskKey: string;
  path: string;
  /** When the file last changed: a newer one is read again. */
  version: number | null;
  /** What the row shows until the picture is read, and if it can't be. */
  fallback: ReactNode;
}) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    let made: string | null = null;
    bridge
      .invoke({ type: "readTaskFile", key: taskKey, path })
      .then((read) => collect(bridge, read))
      .then((shown) => {
        if (!live || shown.status !== "content" || !("data" in shown) || shown.kind !== "image")
          return;
        made = URL.createObjectURL(new Blob([shown.data as BlobPart], { type: shown.mimeType }));
        setUrl(made);
      })
      .catch(() => {});
    return () => {
      live = false;
      if (made) URL.revokeObjectURL(made);
    };
  }, [bridge, taskKey, path, version]);
  return url ? <img className="file-thumb" src={url} alt="" draggable={false} /> : fallback;
}
