// What "+" and the chosen files say on iPhone (conversation.md, section 15; F-284, F-285): the
// desktop's chips, a name and a size, or the gateway's limit a file is over in the desktop's
// words (`packages/ui/src/file-limits.ts`, over the engine's own `fileRefusal` and
// `sendRefusal`), and the line under them when the whole message is too much. While any refusal
// shows, Send is disabled and says why. Pure, so the unit tests cover it.

import { isImageType, MAX_ATTACHMENTS_PER_MESSAGE, type SendLimits } from "@clawtrate/core";
import { ENGINE_ATTACHMENTS } from "@clawtrate/engine-client";
import type { Chip } from "../attached.ts";
import { TOUCH } from "../theme/tokens.ts";
import {
  attachedSize,
  DEFAULT_LIMITS,
  messageRefusal,
  refusalFor,
} from "../../../../packages/ui/src/file-limits.ts";

export const ATTACH_WORDS = {
  /** The "+" button's name, the desktop's. */
  attach: "Attach files",
  photos: "Photos",
  camera: "Camera",
  files: "Files",
  cancel: "Cancel",
  /** Chosen, and iOS hasn't handed them over yet: the line over the box, and why Send waits. */
  adding: "Adding your files…",
  /** Camera chosen, and iOS has the camera off for the app. */
  cameraOff: "Camera access is off for Clawtrate. Turn it on in Settings.",
  /** Camera chosen on a device with no camera, such as the Simulator. */
  noCamera: "This device has no camera. Choose Photos or Files instead.",
  /** A copy that couldn't be read as its message was sent. */
  unread: "Couldn't be read. Remove it and add it again.",
  /** A file kept with its draft that is gone, as after 30 days: the desktop's words. */
  notKept: "Wasn't kept. Add it again.",
  alreadySent: "Already sent. Add it again to send it twice.",
  together: `These files are over ${ENGINE_ATTACHMENTS.maxTotalBytes / 1_048_576} MB together. Send fewer at a time.`,
  /** A file whose copy couldn't be kept with its draft; on a full iPhone or iPad, it says so. */
  notKeptIfClosed: (device: "iPhone" | "iPad" | true) =>
    device === true
      ? "Won't be kept if Clawtrate closes."
      : `Won't be kept if Clawtrate closes. This ${device} is full.`,
  /** A name or type the gateway can't be given (`validateAttachmentMeta`). */
  cannotName: "Its name or type can't be sent.",
  /** Send's reason while a file is over its limit: the desktop's words. */
  tooLarge: "Remove the files that are too large to send.",
  /** Send's reason while a file can't go for another reason. */
  cannotSend: "Remove the files that can't be sent.",
  /** Under the field, after iOS ended the app while a message with files was on its way. */
  filesNotKept:
    "Files sent just before the app closed weren't kept. Look in the task before you add them again.",
} as const;

/** Above the box, the files of its draft that weren't kept, as the desktop says them. */
export function notKeptNote(names: readonly string[]): string {
  if (names.length === 1) return `${names[0]} wasn't kept. Add it again, or send without it.`;
  const what = names.length === 2 ? names.join(" and ") : `${names.length} files`;
  return `${what} weren't kept. Add them again, or send without them.`;
}

/** The name of the button that takes a file away, the desktop's. */
export const removeName = (name: string) => `Remove ${name}`;
/** A picker that didn't open, or one file of a pick iOS couldn't hand over, which fails them all. */
export const nothingAdded = (what: string) =>
  `Nothing was added from ${what}. Try again${what === ATTACH_WORDS.camera ? "" : ", or choose fewer at a time"}.`;
/** Files a pick gave past the message's limit, which weren't added. */
export const notAdded = (count: number, most: number) =>
  `${count === 1 ? "1 file wasn't" : `${count} files weren't`} added. A message can carry up to ${most} files.`;

/** Images a paste gave that couldn't be read. */
export const notPasted = (count: number) =>
  count === 1
    ? "The pasted image couldn't be read. Copy it again and paste it."
    : `${count} pasted images couldn't be read. Copy them again and paste them.`;
/** What a paste of images says: those that couldn't be read, and those past the message's limit. */
export const pastedLine = (unread: number, cut: number, most: number) =>
  [unread > 0 ? notPasted(unread) : "", cut > 0 ? notAdded(cut, most) : ""]
    .filter(Boolean)
    .join(" ") || null;

/** The most of the window's height the chosen files take before they scroll. */
export const CHIPS_SHARE = 0.2;
/** The chosen files' tallest: a fifth of the window, never less than one row. */
export const chipsMaxHeight = (windowHeight: number) =>
  Math.max(TOUCH.taskRow, Math.round(windowHeight * CHIPS_SHARE));

export const fileCountLimit = (limits: SendLimits | null) =>
  Math.min((limits ?? DEFAULT_LIMITS).files, MAX_ATTACHMENTS_PER_MESSAGE);

/** A chosen file as drawn. */
export type ChipRow = {
  key: string;
  name: string;
  /** Its size, or why it can't go. */
  line: string;
  refused: boolean;
  /** Shown by a small preview of the app's copy. */
  picture: boolean;
  uri: string;
};

export type AttachedView = {
  rows: ChipRow[];
  /** Why the message as a whole can't go: too many files, or too much to send. */
  note: string | null;
  /** Send is disabled, and this is why; null when it isn't. */
  sendReason: string | null;
  /** Files one message may carry, by the gateway's count and core's own. */
  most: number;
  /** Files still allowed in this message. */
  room: number;
};

/**
 * The chosen files against the gateway's current limits (Clawtrate's own until it has said its
 * own), and the message they go in as core would send it: the words as typed, trimmed, the mode
 * it goes in, and the message it replies to.
 */
export function attachedView(
  chips: readonly Chip[],
  message: { taskKey: string; text: string; steer: boolean; replyToId?: string | null },
  given: SendLimits | null,
): AttachedView {
  const limits = given ?? DEFAULT_LIMITS;
  const most = fileCountLimit(limits);
  let overLimit = false;
  // A gone one doesn't go: the message is sent without it.
  const going = chips.filter((chip) => !chip.gone);
  let refused = false;
  const rows = chips.map((chip): ChipRow => {
    const over = chip.gone
      ? null
      : refusalFor({ size: chip.bytes, type: chip.mimeType, name: chip.name }, limits);
    if (over) overLimit = true;
    const refusal =
      chip.gone === "sent"
        ? ATTACH_WORDS.alreadySent
        : chip.gone
          ? ATTACH_WORDS.notKept
          : (chip.error ?? over);
    if (refusal !== null && !chip.gone) refused = true;
    return {
      key: chip.key,
      name: chip.name,
      line:
        refusal ??
        (chip.unkept ? ATTACH_WORDS.notKeptIfClosed(chip.unkept) : attachedSize(chip.bytes)),
      refused: refusal !== null,
      // One the engine keeps has no copy here to show.
      picture: !chip.gone && !chip.engine && isImageType(chip.mimeType),
      uri: chip.uri,
    };
  });
  let note =
    going.length === 0
      ? null
      : messageRefusal(
          {
            sessionKey: message.taskKey,
            text: message.text,
            idempotencyKey: "x".repeat(36),
            queueMode: message.steer ? "steer" : "followup",
            replyToId: message.replyToId ?? null,
            files: going.map((chip) => ({
              fileName: chip.name,
              mimeType: chip.mimeType,
              bytes: chip.bytes,
            })),
          },
          limits,
        );
  const bytes = going.reduce((total, chip) => total + (chip.engine ? 0 : chip.bytes), 0);
  if (!note && !overLimit && bytes > ENGINE_ATTACHMENTS.maxTotalBytes) note = ATTACH_WORDS.together;
  return {
    rows,
    note,
    sendReason:
      note ?? (overLimit ? ATTACH_WORDS.tooLarge : refused ? ATTACH_WORDS.cannotSend : null),
    most,
    room: most - going.length,
  };
}
