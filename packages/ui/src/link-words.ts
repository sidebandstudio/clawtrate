// Words handed to one task's message field from elsewhere in the window, unsent: a chat link's, and
// Settings' Try it. They wait here until that task's composer is drawn and takes them.
import { offerSuggestion, onDropped, suggestedWords } from "./kept-drafts.ts";

type LinkWords = {
  gatewayId: string;
  taskKey: string;
  text: string;
  /** From Bot teams: a description, or with onlyEmpty a ready-made suggestion. */
  team?: true;
  /** Only for a composer that holds nothing and isn't listening: any other stays as it is. */
  onlyEmpty?: true;
  /** Texts these take the place of: starts of a sentence the same page put there, left as they were. */
  over?: readonly string[];
};

const waiting = new Map<string, LinkWords>();
const keyOf = (gatewayId: string, taskKey: string) => `engine:${gatewayId}|${taskKey}`;
onDropped((which) => {
  for (const key of waiting.keys()) if (which(key)) waiting.delete(key);
});
const waiters = new Set<() => void>();

/** Hands words to that task's composer, for after its draft: nothing is sent. */
export function addLinkWords(words: LinkWords): void {
  const key = keyOf(words.gatewayId, words.taskKey);
  const earlier = waiting.get(key);
  if (earlier?.team && !earlier.onlyEmpty) {
    if (words.onlyEmpty) return;
    words = { ...earlier, text: `${earlier.text}\n\n${words.text}` };
  }
  waiting.set(key, words);
  for (const waiter of waiters) waiter();
}

/** Tells a composer each time words arrive, for whichever task. */
export function onLinkWords(waiter: () => void): () => void {
  waiters.add(waiter);
  return () => void waiters.delete(waiter);
}

/** The words waiting for this task, once: they are gone from here after. */
export function takeLinkWords(gatewayId: string | null, taskKey: string): LinkWords | null {
  if (gatewayId === null) return null;
  const key = keyOf(gatewayId, taskKey);
  const words = waiting.get(key);
  if (!words) return null;
  waiting.delete(key);
  if (!words.team) return words;
  const previous = suggestedWords(key);
  if (words.onlyEmpty) offerSuggestion(key, words.text);
  return previous === undefined ? words : { ...words, over: [previous] };
}
