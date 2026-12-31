// A picture over 5 MB is drawn from a smaller copy this device makes (`reduced-picture.ts`). Save
// image… saves the picture as it was sent instead (#7131), read only at that press: the desktop app
// by its file's id, as Save on a file does, and a browser a piece at a time, as it was read to be drawn.

import type {
  ChatPictureRead,
  ClawtrateBridge,
  GatewayStamp,
  SentPictureRead,
} from "@clawtrate/core";
import { collectPieces } from "./reduced-picture.ts";
import { screenStamp, type ShownStamp } from "./stamp.ts";
import { downloadBytes, saveHandedFile, type DownloadOutcome } from "./work/download.ts";

/** The file a picture drawn from a smaller copy is of. */
export type OriginalPicture = {
  /** The task the page has open that shows it. */
  taskKey: string;
  /** Null while the engine has none: the message is still being sent. */
  fileId: string | null;
  name: string;
  /** Where the picture was drawn: it is read only from there. */
  shown: ShownStamp;
  read(stamp: GatewayStamp, offset: number): Promise<ChatPictureRead | SentPictureRead>;
};

/**
 * Whether the original can be had now: the engine it is on is connected here, and the page has its
 * task open, as a save needs. The shell holds the chat of a routine's run open while the run shows.
 */
export function hasOriginal(
  bridge: ClawtrateBridge,
  { taskKey, fileId, shown }: OriginalPicture,
): boolean {
  const { connection, transcripts } = bridge.getState();
  return (
    fileId !== null &&
    transcripts[taskKey] !== undefined &&
    connection.engine === true &&
    connection.status === "connected" &&
    connection.target === shown.target &&
    (shown.gatewayId === null || connection.gatewayId === shown.gatewayId)
  );
}

/** Saves it. It is looked for at the press: the menu can stand open while the connection drops. */
export async function saveOriginal(
  bridge: ClawtrateBridge,
  original: OriginalPicture,
): Promise<DownloadOutcome | null> {
  const { taskKey, fileId, name, shown, read } = original;
  const failed = (detail: string | null): DownloadOutcome => ({
    ok: false,
    announcement: `Couldn't save ${name}.`,
    detail,
  });
  if (fileId === null || !hasOriginal(bridge, original))
    return failed(
      "The original can't be reached right now. Open the menu again to save a smaller preview.",
    );
  try {
    const stamp = await screenStamp(bridge, shown);
    if (bridge.saveHanded)
      return await saveHandedFile(bridge, { taskId: taskKey, fileId, name, stamp });
    const first = await read(stamp, 0);
    if (first.status !== "piece") return failed(first.status === "failed" ? first.message : null);
    const bytes = await collectPieces(first, (offset) => read(stamp, offset));
    return bytes instanceof Uint8Array
      ? await downloadBytes(bridge, name, bytes)
      : failed(bytes.message);
  } catch (error) {
    return failed(error instanceof Error ? error.message : String(error));
  }
}
