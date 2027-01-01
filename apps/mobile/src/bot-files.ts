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
import {
  ENGINE_SEND_LIMITS,
  fileGone,
  fileTooLarge,
  type handedForSave,
} from "@clawtrate/engine-client";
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
let savingLarge: Viewer | null = null;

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
  const share: ShareFile = (name, bytes, viewer) => {
    set({ status: "sharing" });
    return shareFile(name, bytes, viewer);
  };
  set({ status: "reading" });
  try {
    const read =
      handedFile && isTooLargeToSave(file.sizeBytes)
        ? { status: "too-large" as const }
        : await readBotFile(send, source, drawnOn, taskKey, artifactId, gone);
    if (read === null) return;
    if (read.status === "failed") return fail(read.message, read.retryable);
    if (read.status === "too-large") {
      if (!handedFile) return set({ status: "too-large" });
      const stamp = await screenStamp(source, drawnOn);
      if (gone()) return;
      const result = await saveInPieces(
        () => handedFile(stamp, taskKey, artifactId),
        file.name,
        share,
        viewer,
      );
      if (result.status === "failed") return fail(result.message, result.retryable);
      return set(result);
    }
    const outcome = await share(file.name, read.bytes, viewer);
    set(outcome === "dismissed" ? { status: "ready" } : { status: outcome });
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error), !fileGone(error));
  }
}

export async function saveInPieces(
  read: () => ReturnType<HandedFileRead> | Promise<ReturnType<HandedFileRead>>,
  name: string,
  share: ShareFile,
  viewer: Viewer,
): Promise<BotFilePhase> {
  if (savingLarge) return { status: "failed", message: ALREADY_SAVING, retryable: true };
  savingLarge = viewer;
  let bytes: Uint8Array | null = null;
  // A cancelled read can still be waiting on the engine when the next Save starts.
  const stop = viewer.whenGone(() => {
    bytes = null;
    savingLarge = null;
  });
  try {
    const file = await read();
    if (viewer.gone()) return { status: "ready" };
    if (file.size > ENGINE_SEND_LIMITS.fileBytes)
      return { status: "failed", message: fileTooLarge(file.name), retryable: false };
    bytes = new Uint8Array(file.size);
    let at = 0;
    for await (const piece of file.pieces()) {
      if (viewer.gone()) return { status: "ready" };
      if (at + piece.length > file.size) return NOT_READ;
      bytes.set(piece, at);
      at += piece.length;
    }
    if (viewer.gone()) return { status: "ready" };
    if (at !== file.size) return NOT_READ;
    stop();
    const outcome = await share(name, bytes, viewer);
    return outcome === "dismissed" ? { status: "ready" } : { status: outcome };
  } finally {
    stop();
    if (savingLarge === viewer) savingLarge = null;
  }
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
