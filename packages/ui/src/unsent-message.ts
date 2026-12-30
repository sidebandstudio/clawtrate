// What was in the message box of a chat that is no more (#7283), as its screen shows it: the message
// with its passages, and its files. An answer meant for a question that asks for a secret is let go:
// it is never shown nor copied, nor a file added beside it.
import { composedText, draftHome } from "./Composer.tsx";
import { readDraftChips, writeDraftChips } from "./draft-chips.ts";
import type { GoneChat } from "./gone-chat.ts";
import { letGoTyped, showsWords, takeOver, unkeptDrafts, wordsNow } from "./kept-drafts.ts";
import { changeKept, keptFilesOf, letGoFiles, type Attached } from "./kept-files.ts";
import { quotesAt, removeQuote, type HeldQuote } from "./quotes.ts";
import { secretAnswerTo, takeEarlier, writeWords } from "./secret-draft.ts";

type Place = Pick<GoneChat, "gatewayId" | "task">;
const scopeOf = ({ gatewayId }: Place) => `engine:${gatewayId}`;
/** Where the words are kept. */
export const boxOf = (chat: Place): string => draftHome(`${scopeOf(chat)}|${chat.task.key}`);
const placeOf = ({ gatewayId, task }: Place) => ({ gatewayId, taskKey: task.key });

export type Unsent = {
  /** All that is words, as Copy takes it. */
  text: string;
  files: readonly Attached[];
  /** What `text` is made of. */
  words: string;
  chips: string;
  quotes: readonly HeldQuote[];
};
const quoted = ({ text, reply }: HeldQuote): string =>
  [text.replace(/^/gm, "> "), reply?.comment].filter(Boolean).join("\n\n");

/** Lets go of a secret answer in the box of `key`. A message set aside for it is back as it stood. */
export function letGoSecret(key: string): void {
  if (secretAnswerTo(key) === null) return;
  writeWords(key, "", { answers: null });
  const earlier = takeEarlier(key);
  if (earlier !== "") writeWords(key, earlier, { answers: null, meant: null });
}

/** What the box of `chat` holds now, also as another window left it. */
export function unsentOf(chat: Place): Unsent {
  const key = boxOf(chat);
  const words = secretAnswerTo(key) === null ? wordsNow(key) : "";
  const chips = readDraftChips(key);
  const quotes = quotesAt(placeOf(chat));
  const replies = quotes.filter((quote) => quote.reply).map(quoted);
  const text = [...replies, composedText(chips, quotes, words)].filter((part) => part.trim());
  return {
    ...{ text: text.join("\n\n"), words, chips: JSON.stringify(chips), quotes },
    files: keptFilesOf(scopeOf(chat), chat.task.key).filter((file) => !file.besideSecret),
  };
}

/** Discards what was `shown`. What is there now and wasn't shown so stays. */
export function discard(chat: Place, shown: Unsent): void {
  const key = boxOf(chat);
  const now = unsentOf(chat);
  if (now.words === shown.words) {
    // All that was shown goes, another window's words too. Where storage refused this one's, only
    // these were shown: the others stay, and are shown next.
    if (!unkeptDrafts().has(key)) takeOver(key);
    writeWords(key, "", { answers: null });
    showsWords(key, "");
  }
  // Another window's newer ones are what the box holds from now on.
  else letGoTyped(key);
  if (now.chips === shown.chips) writeDraftChips(key, []);
  const was = new Set(shown.quotes.map((quote) => JSON.stringify(quote)));
  for (const quote of now.quotes)
    if (was.has(JSON.stringify(quote))) removeQuote(placeOf(chat), quote.id, shown.quotes);
  const gone = now.files.filter((file) => shown.files.some((each) => each.key === file.key));
  letGoFiles(gone);
  if (gone.length > 0)
    changeKept(key, (files) => files.filter((file) => !gone.some((each) => each.key === file.key)));
}
