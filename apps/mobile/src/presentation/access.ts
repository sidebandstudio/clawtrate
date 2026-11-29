// The access this phone holds, and its one request for more (docs/decisions.md, "Scopes, in
// tiers"), in the desktop's words (packages/ui/src/AccessBar.tsx). Shown where the composer
// goes and in Settings until the connection writes; then the composer takes that place. A
// question card that this connection can't answer while it writes shows the same line for
// answering (`need: "answer"`), in the desktop card's words.

import type { ConnectionState } from "@clawtrate/core";
import { canWrite } from "../../../../packages/ui/src/access.ts";
import { QUESTION_WORDS } from "../../../../packages/ui/src/cards/question-draft.ts";

/** Where this phone's access stands. */
export type PhoneAccess =
  /**
   * It holds what is needed: `operator.write`, so sending and stopping work and the gateway's
   * unread is used; or, for answering, `operator.questions`.
   */
  | "writes"
  /** Read-only, with nothing asked: Request access. */
  | "reads"
  /** The request is on its way. */
  | "asking"
  /** The gateway holds the request until its owner approves or denies it. */
  | "waiting"
  /** Approved: connecting again with the new access. */
  | "approved"
  | "refused"
  | "expired"
  /** It could not be sent. */
  | "failed"
  /** The first pairing asked for sending and the gateway granted less: nothing asks again. */
  | "granted-less";

/** What the line is for: sending and stopping, or answering a bot's questions. */
export type Need = "write" | "answer";

export function phoneAccess(connection: ConnectionState, need: Need = "write"): PhoneAccess {
  if (need === "answer" ? connection.canAnswer : canWrite(connection)) return "writes";
  if (connection.fullPairing) return "granted-less";
  switch (connection.upgrade.status) {
    case "idle":
      return "reads";
    case "requesting":
      return "asking";
    case "pending":
      return "waiting";
    case "approved":
      return "approved";
    case "rejected":
      return "refused";
    case "expired":
      return "expired";
    case "error":
      return "failed";
  }
}

/** Whether the gateway's unread marks are this phone's too: reading a task is a write. */
export const gatewayOwnsUnread = (connection: ConnectionState) => canWrite(connection);

export const ACCESS_WORDS = {
  request: "Request access",
  again: "Request again",
  tryAgain: "Try again",
  wait: "This changes by itself as soon as the owner approves or denies the request, or it expires.",
} as const;

/**
 * The approve command to show while the request waits: none that carries a credential this host
 * holds (`redact` would change it), and none at any other time.
 */
export function shownCommand(
  connection: ConnectionState,
  redact: (text: string) => string,
  need: Need = "write",
): string | null {
  const command = connection.upgrade.approveCommand;
  if (phoneAccess(connection, need) !== "waiting" || !command) return null;
  return redact(command) === command ? command : null;
}

export type AccessWords = { lead: string; rest: string; action: string | null };

/**
 * What the read-only line says, and the request it offers: only while connected, since asking
 * needs the gateway. `botName` names whose work can be followed; Settings names none.
 */
export function accessWords(
  connection: ConnectionState,
  botName?: string,
  need: Need = "write",
): AccessWords | null {
  const words = wordsFor(connection, botName ? `${botName}'s work` : "your bots' work", need);
  return words && connection.status !== "connected" ? { ...words, action: null } : words;
}

function wordsFor(connection: ConnectionState, work: string, need: Need): AccessWords | null {
  const state = phoneAccess(connection, need);
  // Answering, before anything is asked: the desktop card's words, and its one request.
  if (need === "answer" && (state === "reads" || state === "granted-less"))
    return {
      lead: QUESTION_WORDS.readOnly,
      rest: "",
      action: state === "reads" ? ACCESS_WORDS.request : null,
    };
  switch (state) {
    case "writes":
      return null;
    case "reads":
      return {
        lead: "Read-only.",
        rest: ` You can follow ${work} here.`,
        action: ACCESS_WORDS.request,
      };
    case "asking":
      return { lead: "Asking the gateway…", rest: "", action: null };
    case "waiting":
      return {
        lead: "Waiting for the gateway's owner.",
        rest: connection.upgrade.approveCommand
          ? " Approve this request on the gateway's machine:"
          : " The owner approves this request on the gateway's machine.",
        action: null,
      };
    case "approved":
      return { lead: "Approved.", rest: " Connecting again with the new access…", action: null };
    case "refused":
      return {
        lead: "The request was denied.",
        rest: " Nothing changed. This device can still read.",
        action: ACCESS_WORDS.again,
      };
    case "expired":
      return {
        lead: "The request expired",
        rest: " before it was approved.",
        action: ACCESS_WORDS.again,
      };
    case "failed":
      return {
        lead: "Couldn't send the request.",
        rest: connection.upgrade.error ? ` ${connection.upgrade.error}` : "",
        action: ACCESS_WORDS.tryAgain,
      };
    case "granted-less":
      return {
        lead: "OpenClaw granted read access only.",
        rest: ` You can follow ${work} here.`,
        action: null,
      };
  }
}
