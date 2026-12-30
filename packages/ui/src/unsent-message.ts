// What was in the message box of a chat that is no more (#7283), as its screen shows it: the message
// with its passages, and its files. An answer meant for a question that asks for a secret is let go:
// it is never shown nor copied, nor a file added beside it.
import { withThreadLinks } from "@clawtrate/core";
import { allDraftTasks, composedText, draftHome, writeDraftTasks } from "./Composer.tsx";
import { letGoChips, readDraftChips } from "./draft-chips.ts";
import { letGoTyped, showsWords, takeOver, unkeptDrafts, wordsNow } from "./kept-drafts.ts";
import { changeKept, keptFilesOf, letGoFiles, type Attached } from "./kept-files.ts";
import { quotesAt, removeQuote, type HeldQuote } from "./quotes.ts";
import { secretAnswerTo, takeEarlier, writeWords } from "./secret-draft.ts";

export type Place = { gatewayId: string; task: { key: string } };
const scopeOf = ({ gatewayId }: Place) => `engine:${gatewayId}`;
/** Where the words are kept. */
export const boxOf = (chat: Place): string => draftHome(`${scopeOf(chat)}|${chat.task.key}`);
const placeOf = ({ gatewayId, task }: Place) => ({ gatewayId, taskKey: task.key });
/** The files kept with the words of `key`: at a stand-in too, where storage had no room to move them. */
const filesAt = (key: string): Attached[] => {
  const at = key.indexOf("|");
  return keptFilesOf(key.slice(0, at), key.slice(at + 1));
};

export type Unsent = {
  /** All that is words, as Copy takes it. */
  text: string;
  files: readonly Attached[];
  /** What `text` is made of. */
  words: string;
  chips: string;
  quotes: readonly HeldQuote[];
  /** The chats it links, by key. */
  tasks: readonly string[];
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

/**
 * What the box of `chat` holds now, also as another window left it. `titleOf` names a chat the list
 * holds: a link to any other is left out, as Send leaves it out.
 */
export function unsentOf(
  chat: Place,
  titleOf: (taskKey: string) => string | undefined = () => undefined,
): Unsent {
  const key = boxOf(chat);
  const words = secretAnswerTo(key) === null ? wordsNow(key) : "";
  const chips = readDraftChips(key);
  const quotes = quotesAt(placeOf(chat));
  const replies = quotes.filter((quote) => quote.reply).map(quoted);
  const links = allDraftTasks(key).flatMap((task) => {
    const title = titleOf(task);
    return title === undefined ? [] : [{ link: { gateway: chat.gatewayId, key: task }, title }];
  });
  const own = composedText(chips, quotes, withThreadLinks(words, links));
  const text = [...replies, own].filter((part) => part.trim());
  return {
    ...{ text: text.join("\n\n"), words, chips: JSON.stringify(chips), quotes },
    tasks: links.map(({ link }) => link.key),
    files: filesAt(key).filter((file) => !file.besideSecret),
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
  if (now.chips === shown.chips) letGoChips(key);
  const tasks = allDraftTasks(key);
  if (tasks.some((task) => shown.tasks.includes(task)))
    writeDraftTasks(
      key,
      tasks.filter((task) => !shown.tasks.includes(task)),
    );
  const was = new Set(shown.quotes.map((quote) => JSON.stringify(quote)));
  for (const quote of now.quotes)
    if (was.has(JSON.stringify(quote))) removeQuote(placeOf(chat), quote.id, shown.quotes);
  const gone = now.files.filter((file) => shown.files.some((each) => each.key === file.key));
  letGoFiles(gone);
  if (gone.length > 0)
    changeKept(key, (files) => files.filter((file) => !gone.some((each) => each.key === file.key)));
}
