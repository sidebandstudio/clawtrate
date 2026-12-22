// The access this phone holds, and its one request for more (docs/decisions.md, "Scopes, in
// tiers"), in the desktop's words (packages/ui/src/AccessBar.tsx). Shown where the composer
// goes and in Settings until the connection writes; then the composer takes that place. A
// question card that this connection can't answer while it writes shows the same line for
// answering (`need: "answer"`), in the desktop card's words.

import {
  ADMIN_NEEDS_PROTECTED,
  ADMIN_SCOPE,
  INTERACTIVE_SCOPES,
  protectedGatewayUrl,
  QUESTIONS_SCOPE,
  scopeSatisfied,
  UPGRADE_STOPPED,
  WRITE_SCOPE,
  type ConnectionState,
} from "@clawtrate/core";
import { canOperate } from "../../../../packages/ui/src/access.ts";
import { QUESTION_WORDS } from "../../../../packages/ui/src/cards/question-draft.ts";

/** Where this phone's access stands. */
export type PhoneAccess =
  /**
   * It holds what is needed: `operate`, so sending, stopping and answering work and the gateway's
   * unread is used. On a gateway, `operator.write`, or for answering `operator.questions`.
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
  /** It didn't go through: not sent, or answered with less than sending. */
  | "failed"
  /**
   * Connected with less than it asked for: after an approval (Request again), or at a first
   * pairing, which asks for nothing more (pair again).
   */
  | "granted-less";

/** What the line is for: sending and stopping, or answering a bot's questions. */
export type Need = "write" | "answer" | "admin";

export function phoneAccess(connection: ConnectionState, need: Need = "write"): PhoneAccess {
  if (need === "admin") {
    if (connection.canManage) return "writes";
    if (!connection.upgrade.scopes.includes(ADMIN_SCOPE)) return "reads";
  } else {
    if (need === "answer" ? connection.canAnswer : canOperate(connection)) return "writes";
    if (connection.fullPairing) return "granted-less";
  }
  switch (connection.upgrade.status) {
    case "idle":
      return "reads";
    case "requesting":
      return "asking";
    case "pending":
      return "waiting";
    case "approved":
      // An approval whose reconnect asked for admin and came back without it says what it got.
      if (need === "admin")
        return connection.status === "connected" &&
          connection.gatewayRequestedScopes.includes(ADMIN_SCOPE)
          ? "granted-less"
          : "approved";
      // Until the reconnect asks for the scope, the approval's connection is still to come.
      return connection.status === "connected" &&
        connection.gatewayRequestedScopes.includes(
          need === "answer" ? QUESTIONS_SCOPE : WRITE_SCOPE,
        )
        ? "granted-less"
        : "approved";
    case "rejected":
      return "refused";
    case "expired":
      return "expired";
    case "error":
      return "failed";
  }
}

/**
 * Whether the gateway's unread marks are this phone's too: reading a task is a write, so only
 * while connected with write granted. Otherwise the phone's own reads count.
 */
export const gatewayOwnsUnread = (connection: ConnectionState) =>
  connection.status === "connected" && connection.canOperate;

export const ACCESS_WORDS = {
  adminNeeded: "Admin access needed",
  request: "Request access",
  again: "Request again",
  tryAgain: "Try again",
  wait: "This changes by itself as soon as the owner approves or denies the request, or it expires.",
} as const;

/** Each of the four in plain words, as the desktop names a narrower grant's. */
const GRANTED_WORDS: Record<string, string> = {
  "operator.read": "reading",
  "operator.write": "sending and stopping",
  "operator.approvals": "deciding approvals",
  "operator.questions": "answering questions",
};

/** What the connection was granted of the four: "reading only", "reading and answering questions". */
function grantedOfFour(connection: ConnectionState): string {
  const granted = INTERACTIVE_SCOPES.filter((scope) => scopeSatisfied(connection.scopes, scope));
  const words = granted.map((scope) => GRANTED_WORDS[scope]!);
  if (words.length === 0) return "less than this device asked for";
  if (words.length === 1) return `${words[0]} only`;
  return `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;
}

/**
 * The approve command to show while the request waits on a connection: none that carries a
 * credential this host holds (`redact` would change it), and none at any other time.
 */
export function shownCommand(
  connection: ConnectionState,
  redact: (text: string) => string,
  need: Need = "write",
): string | null {
  const command = connection.upgrade.approveCommand;
  if (phoneAccess(connection, need) !== "waiting" || connection.status !== "connected" || !command)
    return null;
  return redact(command) === command ? command : null;
}

export type AccessWords = { lead: string; rest: string; action: string | null };

/** On an engine, the line for a connection that may only read, which asks for nothing. */
export const ENGINE_READ_ONLY: AccessWords = {
  lead: "Read-only.",
  rest: " To send from this phone, add it again from Clawtrate on your computer.",
  action: null,
};

/** Connected to an engine that granted reading but not `operate`, from its scopes. */
export const engineReadOnly = (connection: ConnectionState) =>
  connection.status === "connected" && !connection.scopes.includes("operate");

/**
 * What the read-only line says, and the request it offers: only while connected, since asking
 * needs the gateway. `botName` names whose work can be followed; Settings names none.
 */
export function accessWords(
  connection: ConnectionState,
  botName?: string,
  need: Need = "write",
  adminFor?: string,
): AccessWords | null {
  const words = wordsFor(
    connection,
    botName ? `${botName}'s work` : "your bots' work",
    need,
    adminFor,
  );
  return words && connection.status !== "connected" ? { ...words, action: null } : words;
}

function wordsFor(
  connection: ConnectionState,
  work: string,
  need: Need,
  adminFor?: string,
): AccessWords | null {
  const state = phoneAccess(connection, need);
  // Answering, before anything is asked: the desktop card's words, and its one request.
  if (need === "answer" && (state === "reads" || state === "granted-less"))
    return {
      lead: QUESTION_WORDS.readOnly,
      rest: "",
      action:
        state === "reads"
          ? ACCESS_WORDS.request
          : connection.fullPairing
            ? null
            : ACCESS_WORDS.again,
    };
  switch (state) {
    case "writes":
      return null;
    case "reads":
      if (need === "admin") {
        // Core asks for admin only at a protected address (its approval carries the credential).
        const encrypted = protectedGatewayUrl(connection.gatewayUrl ?? "");
        if (adminFor)
          return {
            lead: encrypted ? `${adminFor} needs admin access.` : ADMIN_NEEDS_PROTECTED,
            rest: "",
            action: canOperate(connection) && encrypted ? "Request admin access" : null,
          };
        return {
          lead: canOperate(connection) ? `${ACCESS_WORDS.adminNeeded}.` : "Read-only.",
          rest: encrypted
            ? " Creating a bot changes the gateway's settings, which needs admin access. What you chose stays here while you ask."
            : ` Creating a bot changes the gateway's settings, which needs admin access. ${ADMIN_NEEDS_PROTECTED}`,
          action: canOperate(connection) && encrypted ? "Request admin access" : null,
        };
      }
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
        rest:
          connection.upgrade.approveCommand && connection.status === "connected"
            ? " Approve this request on the gateway's machine:"
            : " The owner approves this request on the gateway's machine.",
        action: null,
      };
    case "approved":
      return { lead: "Approved.", rest: " Connecting again with the new access…", action: null };
    case "refused":
      return {
        lead: "The request was denied.",
        rest:
          need === "admin"
            ? " Nothing changed. This device keeps the access it had."
            : " Nothing changed. This device can still read.",
        action: ACCESS_WORDS.again,
      };
    case "expired":
      return {
        lead: "The request expired",
        rest: " before it was approved.",
        action: ACCESS_WORDS.again,
      };
    case "failed":
      // Asking again waits for a connection; the stop's own notice offers that.
      if (connection.upgrade.stopped)
        return {
          lead: UPGRADE_STOPPED,
          rest: connection.upgrade.error ? ` ${connection.upgrade.error}` : "",
          action: null,
        };
      if (need === "admin")
        return {
          lead: "Couldn't send the request.",
          rest: connection.upgrade.error ? ` ${connection.upgrade.error}` : "",
          action: ACCESS_WORDS.tryAgain,
        };
      // Fixed words: the gateway's own can carry what this line must not show.
      return {
        lead: "The request didn't go through.",
        rest: " This device can still read.",
        action: ACCESS_WORDS.tryAgain,
      };
    case "granted-less":
      if (need === "admin")
        return {
          lead: `OpenClaw granted ${grantedOfFour(connection)}.`,
          rest: ` ${adminFor ?? "Creating a bot"} needs admin access.`,
          action: ACCESS_WORDS.again,
        };
      return {
        lead: `OpenClaw granted ${grantedOfFour(connection)}.`,
        rest: connection.fullPairing
          ? ` You can follow ${work} here. To send from this device, pair it again.`
          : ` You can follow ${work} here.`,
        action: connection.fullPairing ? null : ACCESS_WORDS.again,
      };
  }
}
