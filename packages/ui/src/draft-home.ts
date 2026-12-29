// Where the draft of a chat is kept, also one begun before the engine listed its chat.

/**
 * Where a stand-in's draft went once its conversation arrived (`followDraft`), by draft key: what
 * the stand-in's composer writes after that, an answer or a recognised word it was still waiting
 * for, goes there. A stand-in whose draft stayed apart, for one kept there already, has none. While
 * the browser's storage has no room for the move, it is the other way round: the arrived
 * conversation's draft is the one kept at the stand-in.
 */
export const arrivedAt = new Map<string, string>();
/** The draft key a write for `key` lands under now. */
export const draftHome = (key: string): string => arrivedAt.get(key) ?? key;
