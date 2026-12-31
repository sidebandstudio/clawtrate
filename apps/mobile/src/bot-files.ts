// Save for a file a bot handed over, in the iPhone chat (F-115), as the desktop saves one
// (`packages/ui/src/BotFiles.tsx`). Core reads the file
// through the download the gateway issues for exactly that attachment (`readChatFile`), for
// the gateway whose history drew the row (its stamp), and refuses a read that crosses a
// reconnect. A file over what core hands a viewer whole is read from the engine a piece at a
// time, as the Mac's Save reads it. The bytes, put together from their parts, go to the share
// sheet as a file of their own (`host/share.ts`). A row that has left the screen reads and offers nothing.

import {
  isTooLargeToSave,
  type BridgeCommand,
  type BridgeResultFor,
  type ChatFile,
  type ClawtrateState,
  type GatewayStamp,
  type TranscriptItem,
} from "@clawtrate/core";
import { ENGINE_SEND_LIMITS, fileTooLarge, type handedForSave } from "@clawtrate/engine-client";
import { screenStamp, shownStamp, type ShownStamp } from "../../../packages/ui/src/stamp.ts";
import type { ShareFile, Viewer } from "./host/share.ts";
import type { BotFilePhase } from "./presentation/bot-files.ts";
import { collectPicture } from "./sent-pictures.ts";

type Send = <C extends BridgeCommand>(command: C) => Promise<BridgeResultFor<C>>;
type StateSource = {
  getState(): ClawtrateState;
  subscribe(listener: (state: ClawtrateState) => void): () => void;
};

/** A bot's file read from its engine a piece at a time. */
export type HandedFileRead = (
  stamp: GatewayStamp,
  taskId: string,
  fileId: string,
) => ReturnType<typeof handedForSave>;

const NOT_READ = {
  status: "failed",
  message: "The file's content could not be read.",
  retryable: true,
} as const;

const ALREADY_SAVING = "Another large file is being saved. Try again once it is done.";
/** One large file at a time, until its sheet closes: each is whole in memory. */
let savingLarge = false;

/** A stamp no connection has: core refuses what carries it. */
const NOWHERE: ShownStamp = { gatewayId: null, target: -1, connectedAt: null };

/**
 * Where the history each task shows was read: the connection in the first state that held
 * it. Every read of a task's history gives it new items, so a row takes the stamp of the read
 * that drew it, and keeps it: the gateway's identity and the host's target. Core refuses a row's
 * Save when the gateway's identity or the host's target differs from the row's stamp. A switch to
 * another gateway raises the target; a socket reconnect to the same gateway keeps both, so Save
 * still works there, and after a switch, once the history is read again, its rows take the new
 * stamp and Save works without leaving the task (the desktop keeps a row's first stamp until the
 * task is opened again, #505). Separately, a read under way when the connection reconnects is
 * refused. Watches the client's store from the app's start, so it sees every read.
 */
export function historyStamps(source: StateSource): {
  of(items: readonly TranscriptItem[]): ShownStamp;
  stop(): void;
} {
  const stamps = new WeakMap<readonly TranscriptItem[], ShownStamp>();
  const note = (state: ClawtrateState) => {
    for (const transcript of Object.values(state.transcripts))
      if (transcript && !stamps.has(transcript.items))
        stamps.set(transcript.items, shownStamp(state.connection));
  };
  note(source.getState());
  return { of: (items) => stamps.get(items) ?? NOWHERE, stop: source.subscribe(note) };
}

/**
 * Save one file: read it through core, then offer it in the share sheet, saying each state
 * as it comes (`set`). A closed sheet goes back to ready. Once `viewer` has left the screen,
 * nothing more is asked or offered: a transfer under way is let go between its parts, bytes
 * already read are dropped, and the native side presents no sheet (`host/share.ts`). Core keeps
 * a read already waiting for its place (its owner is the app's one bridge session), but its
 * bytes are let go as soon as they come. Why a Save failed is shown and read out only with
 * every credential this host holds scrubbed out (`redact`): a gateway's error can echo one.
 */
export async function saveBotFile(
  send: Send,
  source: StateSource,
  drawnOn: ShownStamp,
  taskKey: string,
  file: ChatFile,
  shareFile: ShareFile,
  set: (phase: BotFilePhase) => void,
  viewer: Viewer,
  redact: (text: string) => string,
  handedFile?: HandedFileRead,
): Promise<void> {
  const artifactId = file.artifactId;
  if (artifactId === null) return;
  const fail = (message: string, retryable = true) =>
    set({ status: "failed", message: redact(message), retryable });
  const gone = viewer.gone;
  let large = false;
  set({ status: "reading" });
  try {
    let read: Awaited<ReturnType<typeof readBotFile>> =
      handedFile && isTooLargeToSave(file.sizeBytes)
        ? { status: "too-large" }
        : await readBotFile(send, source, drawnOn, taskKey, artifactId, gone);
    if (read?.status === "too-large" && handedFile) {
      if (savingLarge) return fail(ALREADY_SAVING);
      savingLarge = large = true;
      read = await readInPieces(handedFile, source, drawnOn, taskKey, artifactId, gone);
    }
    if (read === null) return;
    if (read.status === "too-large") return set({ status: "too-large" });
    if (read.status === "failed") return fail(read.message, read.retryable);
    const { bytes } = read;
    set({ status: "sharing" });
    const outcome = await shareFile(file.name, bytes, viewer);
    set(outcome === "dismissed" ? { status: "ready" } : { status: outcome });
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  } finally {
    if (large) savingLarge = false;
  }
}

async function readInPieces(
  handedFile: HandedFileRead,
  source: StateSource,
  drawnOn: ShownStamp,
  taskKey: string,
  artifactId: string,
  gone: () => boolean,
): ReturnType<typeof readBotFile> {
  const stamp = await screenStamp(source, drawnOn);
  if (gone()) return null;
  const { name, size, pieces } = handedFile(stamp, taskKey, artifactId);
  if (size > ENGINE_SEND_LIMITS.fileBytes)
    return { status: "failed", message: fileTooLarge(name), retryable: false };
  const bytes = new Uint8Array(size);
  let at = 0;
  for await (const piece of pieces()) {
    if (gone()) return null;
    if (at + piece.length > size) return NOT_READ;
    bytes.set(piece, at);
    at += piece.length;
  }
  if (gone()) return null;
  return at === size ? { status: "content", bytes } : NOT_READ;
}

/** Read exactly the attachment named by this history row, for Save, Preview or a thumbnail. */
export async function readBotFile(
  send: Send,
  source: StateSource,
  drawnOn: ShownStamp,
  taskKey: string,
  artifactId: string,
  gone: () => boolean,
): Promise<
  | { status: "content"; bytes: Uint8Array }
  | { status: "failed"; message: string; retryable: boolean }
  | { status: "too-large" }
  | null
> {
  const stamp = await screenStamp(source, drawnOn);
  if (gone()) return null;
  const read = await send({ type: "readChatFile", key: taskKey, artifactId, stamp });
  if (read.status === "too-large") return gone() ? null : { status: "too-large" };
  if (read.status !== "content")
    return gone()
      ? null
      : {
          status: "failed",
          message: read.message,
          retryable: read.status === "failed" && !read.gone,
        };
  if (gone()) {
    if (read.transfer.id) void send({ type: "releaseFile", id: read.transfer.id }).catch(() => {});
    return null;
  }
  const bytes = await collectPicture(send, read.transfer, read.bytes, gone);
  if (gone()) return null;
  return bytes ? { status: "content", bytes } : NOT_READ;
}
