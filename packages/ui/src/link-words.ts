// Words handed to one task's message field from elsewhere in the window, unsent: a chat link's, and
// Settings' Try it. They wait here until that task's composer is drawn and takes them.

type LinkWords = {
  gatewayId: string;
  taskKey: string;
  text: string;
  /** Only for a composer that holds nothing and isn't listening: any other stays as it is. */
  onlyEmpty?: true;
  /** Try in chat, and a team described again, leave the same words alone at the end of a draft. */
  once?: true;
  /** Texts these take the place of: starts of a sentence the same page put there, left as they were. */
  over?: readonly string[];
};

let waiting: LinkWords | null = null;
const waiters = new Set<() => void>();

/** Hands words to that task's composer, for after its draft: nothing is sent. */
export function addLinkWords(words: LinkWords): void {
  waiting = words;
  for (const waiter of waiters) waiter();
}

/** Tells a composer each time words arrive, for whichever task. */
export function onLinkWords(waiter: () => void): () => void {
  waiters.add(waiter);
  return () => void waiters.delete(waiter);
}

/** The words waiting for this task, once: they are gone from here after. */
export function takeLinkWords(gatewayId: string | null, taskKey: string): LinkWords | null {
  if (waiting?.gatewayId !== gatewayId || waiting.taskKey !== taskKey) return null;
  const words = waiting;
  waiting = null;
  return words;
}
