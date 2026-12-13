// The files a person sent, on their own message (F-557), in the desktop's words
// (`packages/ui/src/SentFiles.tsx`; a unit test keeps them the same). A picture
// is read once it is on screen; any other file, and a picture that isn't one of
// the types drawn or is over 5 MB, is its name and size.

import { isShownPictureType, MAX_PICTURE_BYTES, type SentAttachment } from "@clawtrate/core";
import type { RowBox } from "./reading-place.ts";

export type SentPictureShown =
  | { status: "loading" }
  | { status: "shown"; uri: string }
  | { status: "not-a-picture" }
  | { status: "cannot-load" }
  | { status: "gone" }
  /**
   * Not read this time: Try again reads it again. `reason` says why, for the app's log, and
   * `answered` is the gateway's status when it answered with one.
   */
  | { status: "failed"; reason: PictureReason; answered?: number };

/**
 * Why a sent picture didn't load, as the app's log names it: a fixed few, never an error's own
 * words, which can carry a ticket, a token, an address or a path. The log ships in the app.
 */
export const PICTURE_REASONS = [
  // Core's own fixed reasons (`sent-pictures.ts` reads them from its words, and
  // `gateway-answered` from the status core read from the gateway's answer).
  "busy",
  "not-connected",
  "connection-changed",
  "gateway-answered",
  "ticket-ran-out",
  "nothing-sent",
  "too-slow",
  "unreachable",
  // Core failed the read, or the read threw, with words this app doesn't know.
  "other",
  "threw",
  // The app's own: the picture's parts didn't all arrive, or its bytes couldn't be drawn.
  "parts-missing",
  "not-drawn",
] as const;

export type PictureReason = (typeof PICTURE_REASONS)[number];

/** The app's log line for a picture that didn't load: `[picture] reason=<reason>`, and the status. */
export const pictureLogLine = ({
  reason,
  answered,
}: Extract<SentPictureShown, { status: "failed" }>) =>
  `[picture] reason=${reason}${answered === undefined ? "" : ` status=${answered}`}`;

/** The one line a picture that isn't shown carries, by why. */
export const SENT_PICTURE_LINES = {
  "cannot-load": "This connection can't load the picture back from the gateway.",
  gone: "The gateway no longer keeps this picture.",
  failed: "The picture didn't load.",
} as const;

/** A picture's line: on the engine (`on`, its machine), a picture gone names where it was. */
export const sentPictureLine = (status: keyof typeof SENT_PICTURE_LINES, on?: string) =>
  status === "gone" && on !== undefined
    ? `This picture is no longer on ${on}.`
    : SENT_PICTURE_LINES[status];

/** The name a picture you sent is read out by. */
export const sentPictureAlt = (file: SentAttachment) => `Your picture: ${file.fileName}`;

const MIB = 1024 * 1024;

/** A file's size as the desktop writes it: "2 KB", "1.5 MB". */
export function fileSize(bytes: number): string {
  if (bytes >= MIB) return `${(bytes / MIB).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/** Whether a file is drawn as a picture: one of the types drawn, not over 5 MB as recorded. */
export const drawsAsPicture = (file: SentAttachment) =>
  isShownPictureType(file.mimeType) &&
  (file.sizeBytes === null || file.sizeBytes <= MAX_PICTURE_BYTES);

/** A picture's width over its height, from its own size; a very tall one keeps to 3:4. */
export const pictureRatio = (width: number, height: number) =>
  width > 0 && height > 0 ? Math.max(width / height, 3 / 4) : 4 / 3;

/** The rows any part of which is inside the view, which shows content from `top` for `height`. */
export function rowsOnScreen(boxes: readonly RowBox[], top: number, height: number): string[] {
  return boxes
    .filter((box) => box.y < top + height && box.y + box.height > top)
    .map((box) => box.key);
}
