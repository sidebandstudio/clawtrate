// The access this phone holds (docs/decisions.md, "Scopes, in tiers"), in the desktop's words
// (packages/ui/src/AccessBar.tsx). Shown where the composer goes and in Settings until the
// connection writes; then the composer takes that place. A question card that this connection
// can't answer while it writes shows the same line for answering (`need: "answer"`), in the
// desktop card's words.

import { ADMIN_NEEDS_PROTECTED, protectedGatewayUrl, type ConnectionState } from "@clawtrate/core";
import { canOperate } from "../../../../packages/ui/src/access.ts";
import { QUESTION_WORDS } from "../../../../packages/ui/src/cards/question-draft.ts";

/**
 * Where this phone's access stands: it holds what is needed (`operate`, so sending, stopping and
 * answering work and the gateway's unread is used; on a gateway `operator.write`, or for
 * answering `operator.questions`), or it reads.
 */
export type PhoneAccess = "writes" | "reads";

/** What the line is for: sending and stopping, or answering a bot's questions. */
export type Need = "write" | "answer" | "admin";

export function phoneAccess(connection: ConnectionState, need: Need = "write"): PhoneAccess {
  const holds =
    need === "admin"
      ? connection.canManage
      : need === "answer"
        ? connection.canAnswer
        : canOperate(connection);
  return holds ? "writes" : "reads";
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
} as const;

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
  if (phoneAccess(connection, need) === "writes") return null;
  // Answering: the desktop card's words, and its one request.
  if (need === "answer")
    return { lead: QUESTION_WORDS.readOnly, rest: "", action: ACCESS_WORDS.request };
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
}
