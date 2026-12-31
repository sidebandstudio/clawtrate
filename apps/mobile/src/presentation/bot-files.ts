// A file a bot hands over that isn't a picture, under the message that carried it in the
// iPhone chat (F-115). The row says what the desktop's says where both do the same
// (`packages/ui/src/BotFiles.tsx`; a unit test keeps them the same). Save reads the file
// and opens the system's share sheet for it, so "Reading…" comes first and the sheet says
// the rest; a closed sheet says nothing.

import {
  gatewayOrigin,
  isTooLargeToSave,
  MAX_CHAT_FILE_BYTES,
  type ChatFile,
} from "@clawtrate/core";
import { isKind, LIBRARY_KINDS } from "../../../../packages/ui/src/work/library.ts";

/** A page the bot published with `render_page`: it runs in the chat (`InteractivePage.tsx`). */
export const isInteractivePage = (file: ChatFile): file is ChatFile & { artifactId: string } =>
  file.mimeType === "application/vnd.clawtrate.page" && file.artifactId !== null;

/** Where Save is: before it, reading, the sheet open, its outcome, or why it stopped. */
export type BotFilePhase =
  | { status: "ready" }
  | { status: "reading" }
  | { status: "sharing" }
  | { status: "saved" }
  | { status: "shared" }
  | { status: "too-large" }
  | { status: "failed"; message: string; retryable: boolean };

const LIMIT = `${MAX_CHAT_FILE_BYTES / 1_048_576} MB`;

export const BOT_FILE_WORDS = {
  unreadable: "The gateway didn't hand this file over, so it can't be saved.",
  unreadableHere: "This file didn't come through, so it can't be saved.",
  tooLarge: `Too large to save here: Clawtrate saves files up to ${LIMIT}.`,
  /** Save alone takes a larger one, on an engine. */
  tooLargeToOpen: "Too large to open here. Save it to open it in another app.",
  /** The iPhone read a gateway's files only over https. */
  cannotLoad: "This connection can't load the file from the gateway. A wss:// address can.",
  reading: "Reading…",
  saved: "Saved to Files.",
  shared: "Shared.",
  failed: (message: string) => `Couldn't save it. ${message}`,
  save: "Save",
  tryAgain: "Try again",
} as const;

/** What a row is now: its state, the line under the name, and the one button it offers. */
export type BotFileView = {
  state: "unreadable" | "too-large" | "cannot-load" | BotFilePhase["status"];
  note: string | null;
  action: "save" | "try-again" | null;
  /** Save was pressed and hasn't finished: pressing again does nothing. */
  busy: boolean;
};

/** Whether this connection's files can be read here: only from an https origin, as `wss://` gives. */
export const canLoadFiles = (gatewayUrl: string | null): boolean =>
  gatewayOrigin(gatewayUrl ?? "")?.startsWith("https:") === true;

/**
 * Whether a bot's files can be read on this runtime: on the engine they come over the session's
 * own socket, so its address decides nothing; on a gateway, `canLoadFiles`.
 */
export const canLoadHere = (engine: boolean, gatewayUrl: string | null): boolean =>
  engine || canLoadFiles(gatewayUrl);

/**
 * The row for `file` in `phase`, at a connection that can (or can't) load files. `savesLarge`: Save
 * reads it a piece at a time, so the most a viewer is handed whole isn't Save's.
 */
export function botFileView(
  file: ChatFile,
  phase: BotFilePhase,
  canLoad: boolean,
  engine = false,
  savesLarge = false,
): BotFileView {
  const W = BOT_FILE_WORDS;
  const still = (state: BotFileView["state"], note: string): BotFileView => ({
    state,
    note,
    action: null,
    busy: false,
  });
  if (file.artifactId === null)
    return still("unreadable", engine ? W.unreadableHere : W.unreadable);
  const large = isTooLargeToSave(file.sizeBytes);
  if (phase.status === "too-large" || (large && !savesLarge)) return still("too-large", W.tooLarge);
  if (!canLoad) return still("cannot-load", W.cannotLoad);
  switch (phase.status) {
    case "reading":
      return { state: "reading", note: W.reading, action: "save", busy: true };
    case "sharing":
      // The sheet is up: the native side settles it exactly once, every way it ends.
      return { state: "sharing", note: null, action: "save", busy: true };
    case "saved":
      return { state: "saved", note: W.saved, action: "save", busy: false };
    case "shared":
      return { state: "shared", note: W.shared, action: "save", busy: false };
    case "failed":
      return {
        state: "failed",
        note: W.failed(phase.message),
        action: phase.retryable ? "try-again" : null,
        busy: false,
      };
    case "ready":
      return {
        state: "ready",
        note: large ? W.tooLargeToOpen : null,
        action: "save",
        busy: false,
      };
  }
}

/**
 * A format's word on its chip in a document's row: the Library filter's own (PDF, Word,
 * Markdown), else its ending. The desktop's `formatWord` also reads the file's type, through the
 * reader's kinds, which the iPhone app doesn't load.
 */
export function formatWord(file: ChatFile): string {
  const known = LIBRARY_KINDS.find(
    (kind) => kind.id !== "all" && kind.id !== "pinned" && isKind(file.name, kind.id),
  );
  if (known) return known.label;
  const dot = file.name.lastIndexOf(".");
  return dot > 0 ? file.name.slice(dot + 1).toUpperCase() : "File";
}
