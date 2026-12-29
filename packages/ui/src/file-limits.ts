// What one message may carry, in the words the composer says it with (conversation.md, section
// 15; F-074, F-285): the gateway's ceilings, checked by the engine's own `fileRefusal` and
// `sendRefusal`, and the sizes and limits as a person reads them. Pure, so the desktop's composer
// and the iPhone's say the same.

import { fileRefusal, sendRefusal, type SendLimits, type SendShape } from "@clawtrate/core";

/** The gateway's limits, checked as files are added (conversation.md, section 15). */
const MIB = 1024 * 1024;
/**
 * Clawtrate's own ceilings, used until the gateway has said its own (`SendLimits`): each image
 * up to 6 MiB, each other file up to 20 MiB, the encoded request up to 25 MiB, 20 files.
 */
export const DEFAULT_LIMITS: SendLimits = {
  imageBytes: 6 * MIB,
  fileBytes: 20 * MIB,
  payloadBytes: 25 * MIB,
  files: 20,
};

/** "8.2 MB", "640 KB". */
export function size(bytes: number): string {
  if (bytes >= MIB) return `${(bytes / MIB).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/** A file's size in the message box: `size`, and the exact bytes of one under 1 KB: "0 B", "820 B". */
export const attachedSize = (bytes: number): string => (bytes < 1024 ? `${bytes} B` : size(bytes));

/** A limit as a person reads it: "6 MB", "18.6 MB". */
function limit(bytes: number): string {
  const mb = bytes / MIB;
  return Number.isInteger(mb) ? `${mb} MB` : size(bytes);
}

/**
 * A size past a limit, and the limit, in words that tell them apart: "8.2 MB" and "6 MB", or the
 * exact bytes when rounding would make them read the same.
 */
function past(bytes: number, ceiling: number): [string, string] {
  const shown = size(bytes);
  const most = limit(ceiling);
  if (shown !== most && shown !== `${most.replace(" MB", ".0 MB")}`) return [shown, most];
  const exact = (n: number) => `${n.toLocaleString("en-US")} bytes`;
  return [exact(bytes), exact(ceiling)];
}

/** A file the gateway would refuse, said before anything is sent (the engine's `fileRefusal`). */
export function refusalFor(
  file: { size: number; type: string; name?: string },
  limits: SendLimits = DEFAULT_LIMITS,
): string | null {
  const refused = fileRefusal(
    { fileName: file.name ?? "file", mimeType: file.type, bytes: file.size },
    limits,
  );
  if (!refused) return null;
  const [shown, most] = past(refused.bytes, refused.limit);
  return `${shown}. ${refused.kind === "image" ? "Images" : "Files"} can be up to ${most}.`;
}

/**
 * Why this message cannot go as one request, or null: the engine's own check (`sendRefusal`),
 * over the request exactly as it would be sent, against the gateway's current policy. A file
 * over its own ceiling is said on its chip.
 */
export function messageRefusal(
  shape: SendShape,
  limits: SendLimits = DEFAULT_LIMITS,
): string | null {
  const refused = sendRefusal(shape, limits);
  if (!refused) return null;
  if (refused.kind === "count")
    return `${refused.count} files attached. A message can carry up to ${refused.limit} files.`;
  if (refused.kind === "frame") {
    const [shown, most] = past(refused.bytes, refused.limit);
    return `${shown} to send with its files. A message can carry up to ${most}.`;
  }
  return null;
}
