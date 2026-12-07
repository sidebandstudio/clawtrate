import { createHash, timingSafeEqual } from "node:crypto";
import type { Scope } from "./protocol.ts";

/**
 * The scope each command kind needs from a client. A kind not here is refused, even when the
 * record has a decider for it, so a new command is never open by accident.
 */
export const COMMAND_SCOPES: Readonly<Record<string, Scope>> = {
  "task.create": "operate",
  "message.send": "operate",
  "turn.stop": "operate",
  "queued.cancel": "operate",
  "request.answer": "operate",
  "request.skip": "operate",
  "task.rename": "operate",
  "task.pin": "operate",
  "task.mark": "operate",
  "task.archive": "operate",
  "task.restore": "operate",
  "task.delete": "operate",
};

/** The scope each read kind needs. A kind not here is refused. */
export const READ_SCOPES: Readonly<Record<string, Scope>> = {
  "tasks.archived": "read",
  "messages.search": "read",
  "task.history": "read",
};

/** What following a stream needs. */
export const FOLLOW_SCOPE: Scope = "read";

const OWNER_SCOPES: readonly Scope[] = ["read", "operate", "manage"];

export function commandScope(kind: string): Scope | undefined {
  return Object.hasOwn(COMMAND_SCOPES, kind) ? COMMAND_SCOPES[kind] : undefined;
}

export function readScope(kind: string): Scope | undefined {
  return Object.hasOwn(READ_SCOPES, kind) ? READ_SCOPES[kind] : undefined;
}

const digest = (text: string): Buffer => createHash("sha256").update(text).digest();

/** The scopes a credential gives, or undefined when it gives none. Only the owner's secret, for now. */
export function credentialScopes(
  credential: string,
  ownerSecret: string,
): readonly Scope[] | undefined {
  // Digests have one length, so the comparison takes the same time whatever was sent.
  return timingSafeEqual(digest(credential), digest(ownerSecret)) ? OWNER_SCOPES : undefined;
}
