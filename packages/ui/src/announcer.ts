import { useCallback, useState } from "react";
import { plainPreview, type Run, type TranscriptItem } from "@clawtrate/core";
import { itemText } from "./message-words.ts";

const REPLY_LIMIT = 200;

export function spokenReply(run: Run, items: TranscriptItem[]): string | null {
  // A turn with several messages keeps its final words in history alone.
  const last = items.findLast((item) => item.role === "assistant" && item.runId === run.id);
  const text = run.text || (last && itemText(last));
  if (!text) return null;
  const words = plainPreview(text.replace(/(`{3,}|~{3,})[\s\S]*?(?:\1|$)/gu, " code "));
  if (!words || words.length <= REPLY_LIMIT) return words;
  const sentence = words.match(/^.*?(?:[.!?](?=\s)|[。！？])/u)?.[0];
  if (sentence && sentence.length <= REPLY_LIMIT) return sentence;
  const space = words.lastIndexOf(" ", REPLY_LIMIT);
  return words.slice(0, space > 0 ? space : REPLY_LIMIT);
}

/** The live region's words, and the bot whose run status they are, when they are one. */
type Said = { text: string; botId: string | null };

const NOTHING: Said = { text: "", botId: null };

/**
 * The conversation's live region. A repeated message needs a text change to be heard again.
 * A removed bot's status, while it is still the line, is not
 * left to be read: emptied as the render happens, saying nothing new, as the delete is said once
 * in its own place. Anything said after it is kept, and another bot's status is never touched.
 * `bots`: the bots read now, or null while they aren't, when nothing counts as removed. `shown`:
 * the bot on screen and its run's status words. When it says the very status the line holds, the
 * line is its own from then on, without a word said: two bots can both be "Stopping", and the line
 * stays true for the one shown.
 */
export function useAnnouncer(
  bots: readonly { id: string }[] | null,
  shown: { botId: string; words: string | null } | null = null,
) {
  const [said, setSaid] = useState<Said>(NOTHING);
  const owner =
    said.botId !== null && shown !== null && shown.words === said.text ? shown.botId : said.botId;
  if (owner !== said.botId) setSaid({ text: said.text, botId: owner });
  else if (owner !== null && bots !== null && !bots.some((bot) => bot.id === owner)) {
    setSaid(NOTHING);
  }
  const say = useCallback((text: string, botId: string | null = null) => {
    setSaid((current) => ({ text: current.text === text ? `${text}\u00a0` : text, botId }));
  }, []);
  const clear = useCallback(() => setSaid(NOTHING), []);
  return { text: said.text, say, clear };
}
