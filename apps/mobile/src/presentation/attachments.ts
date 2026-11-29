// What "+" and the chosen files say on iPhone (conversation.md, section 15; F-284, F-285): the
// desktop's chips, a name and a size, or the gateway's limit a file is over in the desktop's
// words (`packages/ui/src/file-limits.ts`, over the engine's own `fileRefusal` and
// `sendRefusal`), and the line under them when the whole message is too much. While any refusal
// shows, Send is disabled and says why. Pure, so the unit tests cover it.

import { isImageType, MAX_ATTACHMENTS_PER_MESSAGE, type SendLimits } from "@clawtrate/core";
import {
  DEFAULT_LIMITS,
  messageRefusal,
  refusalFor,
  size,
} from "../../../../packages/ui/src/file-limits.ts";

export const ATTACH_WORDS = {
  /** The "+" button's name, the desktop's. */
  attach: "Attach files",
  photos: "Photos",
  camera: "Camera",
  files: "Files",
  cancel: "Cancel",
  /** Camera chosen, and iOS has the camera off for the app. */
  cameraOff: "Camera access is off for Clawtrate. Turn it on in Settings.",
  /** Camera chosen on a device with no camera, such as the Simulator. */
  noCamera: "This device has no camera. Choose Photos or Files instead.",
  /** A copy that couldn't be read as its message was sent. */
  unread: "Couldn't be read. Remove it and add it again.",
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

/** The name of the button that takes a file away, the desktop's. */
export const removeName = (name: string) => `Remove ${name}`;
/** A picker that didn't open. */
export const couldNotOpen = (what: string) => `Couldn't open ${what}.`;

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
  /** Files still allowed in this message, by the gateway's count and core's own. */
  room: number;
};

/**
 * The chosen files against the gateway's current limits (Clawtrate's own until it has said its
 * own), and the message they go in as core would send it: the words as typed, trimmed, and the
 * mode it goes in.
 */
export function attachedView(
  chips: ReadonlyArray<{
    key: string;
    name: string;
    mimeType: string;
    bytes: number;
    uri: string;
    error: string | null;
  }>,
  message: { taskKey: string; text: string; steer: boolean },
  given: SendLimits | null,
): AttachedView {
  const limits = given ?? DEFAULT_LIMITS;
  let overLimit = false;
  const rows = chips.map((chip): ChipRow => {
    const over = refusalFor({ size: chip.bytes, type: chip.mimeType, name: chip.name }, limits);
    if (over) overLimit = true;
    const refusal = chip.error ?? over;
    return {
      key: chip.key,
      name: chip.name,
      line: refusal ?? size(chip.bytes),
      refused: refusal !== null,
      picture: isImageType(chip.mimeType),
      uri: chip.uri,
    };
  });
  const note =
    chips.length === 0
      ? null
      : messageRefusal(
          {
            sessionKey: message.taskKey,
            text: message.text.trim(),
            idempotencyKey: "x".repeat(36),
            queueMode: message.steer ? "steer" : "followup",
            files: chips.map((chip) => ({
              fileName: chip.name,
              mimeType: chip.mimeType,
              bytes: chip.bytes,
            })),
          },
          limits,
        );
  const refused = rows.some((row) => row.refused);
  return {
    rows,
    note,
    sendReason:
      note ?? (overLimit ? ATTACH_WORDS.tooLarge : refused ? ATTACH_WORDS.cannotSend : null),
    room: Math.min(limits.files, MAX_ATTACHMENTS_PER_MESSAGE) - chips.length,
  };
}
