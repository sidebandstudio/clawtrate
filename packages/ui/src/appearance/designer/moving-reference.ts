// A moving wallpaper among Studio's references (#3353): its still frame read as the type it really
// is, never counted as something sent to a model, and counted against the four references before
// any file is decoded.

import { ASK_IMAGE_COUNT } from "@clawtrate/core";
import type { MovingRead } from "../moving-read.ts";
import { LIMIT_LINE, preview, readPicture, type Reference } from "./picture.ts";

/** A still frame's bytes, as the type its `data:` address says: PNG, or JPEG for a detailed one. */
export function posterBlob(poster: string): Blob {
  const header = /^data:(image\/(?:png|jpeg));base64,/.exec(poster);
  const type = header?.[1] ?? "image/png";
  const bytes = Uint8Array.from(atob(poster.slice(poster.indexOf(",") + 1)), (char) =>
    char.charCodeAt(0),
  );
  return new Blob([bytes], { type });
}

/** A moving wallpaper as a reference: its still frame for the preview, its loop to install. */
export async function movingReference(read: MovingRead): Promise<Reference> {
  const small = await readPicture(posterBlob(read.poster), (picture) =>
    preview(picture, 960 * 1024),
  );
  return { preview: small, wire: small, wallpaper: read.poster, moving: read };
}

/**
 * Whether the references can't go with the question: some picture would be sent and the model
 * takes none. A moving wallpaper is never sent, so it never counts.
 */
export const unsupportedWith = (references: readonly Reference[], recipient: string | undefined) =>
  !recipient && references.some((reference) => !reference.moving);

/** Throws the limit's line when the files would make more than four references, before reading. */
export function checkReferenceCount(kept: number, adding: number): void {
  if (kept + adding > ASK_IMAGE_COUNT) throw new Error(LIMIT_LINE);
}
