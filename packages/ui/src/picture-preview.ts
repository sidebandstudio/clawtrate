// A thumbnail of a picture attached in the composer (#1242), made on this device from the file
// itself: nothing is read or sent to make it.

import { isShownPictureType, MAX_PICTURE_BYTES } from "@clawtrate/core";

/** A thumbnail's side in pixels: twice the tile's 56 CSS pixels, sharp on a dense screen. */
const PREVIEW_PX = 112;

/**
 * Whether a file gets a thumbnail: a picture the conversation draws once sent
 * (`isShownPictureType`), no larger than it draws (`MAX_PICTURE_BYTES`). Any other file is a chip.
 */
export const drawable = (file: File) =>
  isShownPictureType(file.type) &&
  file.size <= MAX_PICTURE_BYTES &&
  typeof createImageBitmap === "function";

/**
 * The browser decodes the file off the main thread (`createImageBitmap`); its middle square,
 * scaled to `PREVIEW_PX`, is drawn once, and only that small picture is kept, as a `data:` WebP (a
 * PNG where the browser can't write WebP) the page's policy allows. Each bitmap is closed as soon
 * as it is drawn. A picture that can't be decoded rejects, and stays a chip.
 */
export async function previewOf(file: File): Promise<string | null> {
  const whole = await createImageBitmap(file);
  let square: ImageBitmap;
  try {
    const side = Math.min(whole.width, whole.height);
    square = await createImageBitmap(
      whole,
      Math.floor((whole.width - side) / 2),
      Math.floor((whole.height - side) / 2),
      side,
      side,
      { resizeWidth: PREVIEW_PX, resizeHeight: PREVIEW_PX, resizeQuality: "medium" },
    );
  } finally {
    whole.close();
  }
  try {
    const canvas = document.createElement("canvas");
    canvas.width = PREVIEW_PX;
    canvas.height = PREVIEW_PX;
    const context = canvas.getContext("2d");
    if (!context) return null;
    context.drawImage(square, 0, 0);
    return canvas.toDataURL("image/webp", 0.85);
  } finally {
    square.close();
  }
}
