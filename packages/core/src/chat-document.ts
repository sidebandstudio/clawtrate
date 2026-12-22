// A document a bot sent in several formats, as the client keeps it: the shape and the sizes the
// state bounds count. It imports nothing but a type, so every module can use it.
import type { ChatDocument } from "./types.ts";

/** The longest name a document is kept with: the engine's own limit on what a bot gives. */
export const MAX_DOCUMENT_NAME_CHARS = 120;
/** A document's id: the engine's, a UUID, always this long. */
export const DOCUMENT_ID_CHARS = 36;
const DOCUMENT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The document a file the engine handed over is one format of, as the client keeps it: an id of
 * the engine's fixed size and a name of at most `MAX_DOCUMENT_NAME_CHARS`; anything else, none.
 */
export function chatDocument(value: unknown): ChatDocument | undefined {
  if (value === null || typeof value !== "object") return undefined;
  const { id, name } = value as { id?: unknown; name?: unknown };
  if (typeof id !== "string" || !DOCUMENT_ID.test(id) || typeof name !== "string") return undefined;
  const kept = name.slice(0, MAX_DOCUMENT_NAME_CHARS);
  return kept === "" ? undefined : { id, name: kept };
}
