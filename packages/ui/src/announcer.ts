import { useCallback, useState } from "react";

/** The live region's words, and the bot whose run status they are, when they are one. */
type Said = { text: string; botId: string | null };

const NOTHING: Said = { text: "", botId: null };

/**
 * The conversation's live region. `say` speaks the result of what the person did, again when it
 * repeats; `status` speaks a run's lifecycle (`botId`: whose run, when it is a bot's) or the
 * connection's; `clear` empties it. A removed bot's status, while it is still the line, is not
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
  const say = useCallback((text: string) => {
    setSaid((current) => ({
      text: current.text === text ? `${text}\u00a0` : text,
      botId: null,
    }));
  }, []);
  const status = useCallback((text: string, botId: string | null) => {
    setSaid({ text, botId });
  }, []);
  const clear = useCallback(() => setSaid(NOTHING), []);
  return { text: said.text, say, status, clear };
}
