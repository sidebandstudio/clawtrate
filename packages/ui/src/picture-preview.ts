// A thumbnail of a picture attached in the composer (#1242), made on this device from the file
// itself: nothing is read or sent to make it. One over 5 MB is first reduced as the conversation
// reduces one (`reducedPicture`, in a worker), and its thumbnail made from that copy.

import {
  isReducedPictureSize,
  isShownPictureType,
  MAX_REDUCED_PICTURE_BYTES,
} from "@clawtrate/core";
import { reducedPicture } from "./reduced-picture.ts";

/** A thumbnail's side in pixels: twice the tile's 56 CSS pixels, sharp on a dense screen. */
const PREVIEW_PX = 112;

/**
 * Whether a file gets a thumbnail: a picture the conversation draws once sent
 * (`isShownPictureType`), no larger than it draws (`MAX_REDUCED_PICTURE_BYTES`). Any other file is
 * a chip.
 */
export const drawable = (file: File) =>
  isShownPictureType(file.type) &&
  file.size <= MAX_REDUCED_PICTURE_BYTES &&
  typeof createImageBitmap === "function";

/**
 * A thumbnail, and for a picture over 5 MB the reduced copy it was made from, which is what its
 * tile opens larger: the file is never read whole into the page for it. A picture whose reduction
 * the conversation would refuse (`reducedPicture`) has none, and stays a chip.
 */
export async function tileOf(
  file: File,
): Promise<{ preview: string | null; opened: string | null }> {
  if (!isReducedPictureSize(file.size)) return { preview: await previewOf(file), opened: null };
  const reduced = await reducedPicture(new Uint8Array(await file.arrayBuffer()), file.type);
  if (reduced.status !== "shown") return { preview: null, opened: null };
  const image = new Image();
  image.src = reduced.url;
  await image.decode();
  return { preview: await previewOf(image), opened: reduced.url };
}

/**
 * The browser decodes the file off the main thread (`createImageBitmap`); its middle square,
 * scaled to `PREVIEW_PX`, is drawn once, and only that small picture is kept, as a `data:` WebP (a
 * PNG where the browser can't write WebP) the page's policy allows. Each bitmap is closed as soon
 * as it is drawn. A picture that can't be decoded rejects, and stays a chip.
 */
export async function previewOf(file: ImageBitmapSource): Promise<string | null> {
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
