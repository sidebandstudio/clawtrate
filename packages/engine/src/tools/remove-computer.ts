// `remove_computer` (#3873): the owner's own Mac app removes one of its computers, as Remove on that
// computer's page does. Always after the owner's own card, whatever the bot's settings: it can't be
// undone. Its words are the app's facts, looked up for it: which computer that is, and whether
// Clawtrate is taken off it or it only leaves the list. An app on another computer asks the owner
// itself instead (`askThere`).
import { z } from "zod";
import { removalEnded } from "../computer-removals.ts";
import { COMPUTER_NAME_WORDS } from "../computer-renames.ts";
import type { ComputerOutcome } from "../computer-requests.ts";
import { CHANGED } from "./asking.ts";
import { addComputer, foundName } from "./add-computer.ts";
import { askOwner, askThere, carriedThrough, mayAskApp } from "./computer-changes.ts";
import { answerOf, COMPUTERS_WORDS, LISTED_COMPUTER_TOOLS, whileAsked } from "./computers.ts";
import { defineTool, refuse, type ToolContext } from "./tool.ts";

/** An id as the engine gives one (`computer-requests.ts`). */
const GIVEN_ID = /^c[0-9a-f]{12}$/;

/** The app's answer, or the refusal of a request it turned away or never got. */
function answered(outcome: ComputerOutcome, gone = COMPUTERS_WORDS.gone) {
  if (outcome.kind === "no-app")
    return refuse(
      outcome.older
        ? COMPUTER_NAME_WORDS.olderApp(outcome.mac)
        : COMPUTER_NAME_WORDS.noApp(outcome.mac),
    );
  if (
    outcome.kind === "answered" &&
    "refused" in outcome.answer &&
    outcome.answer.refused === "changed"
  )
    return refuse(CHANGED);
  return answerOf(outcome, gone);
}

/** What removing the computer would do, as its app says it now, with nothing changed. */
async function lookedUp(context: ToolContext, computer: string, here: boolean) {
  const { signal, release } = whileAsked(context);
  const { answer, mac } = answered(
    await context.computers!.removal(computer, signal, here).finally(release),
    COMPUTERS_WORDS.listGone,
  );
  if (!("removal" in answer)) return refuse(COMPUTERS_WORDS.listGone(mac));
  const { removal } = answer;
  // The person couldn't tell from the card which of them it is about.
  return removal.alike ? refuse(COMPUTERS_WORDS.alike(removal.name)) : { removal, mac };
}

export const removeComputer = defineTool({
  name: "remove_computer",
  description:
    "Removes one of the person's other computers from Clawtrate on the computer they use it on, " +
    "as Remove in Settings › Computers does, never the computer they use Clawtrate on itself. " +
    "One added over SSH has Clawtrate taken off it and its bots stop; one added with a code only " +
    "leaves the list, and its bots keep working. Name it by its id from list_computers. Call it " +
    "only when the person asks for it. It always asks them first with a card that says which of " +
    "the two it does, and waits for their answer, so don't ask them yourself. When the computer " +
    "they use Clawtrate on is another computer than the one you run on, Clawtrate asks on the " +
    "computer they use it on, so tell them that before you call it. It can't be undone. When " +
    "removing one over SSH has failed, only_here takes it off their list alone. It can take " +
    "minutes, and waits until that has ended. The task shows a line saying how it ended. Returns " +
    "what was removed, or why it wasn't.",
  input: {
    computer: z.string().describe("The computer's id, from list_computers."),
    only_here: z
      .boolean()
      .optional()
      .describe("True only when the person wants it off their list with Clawtrate left on it."),
  },
  ownCard: true,
  async run({ computer: given, only_here: onlyHere = false }, context) {
    const computer = given.trim();
    const words = mayAskApp(context);
    const { botId, computers } = context;
    if (computers?.nameOf(computer) === undefined) {
      // An app elsewhere takes the name the person gave it too, but no id that has gone.
      const name = GIVEN_ID.test(computer) ? undefined : foundName(computer);
      if (name === undefined || computers?.isElsewhere(words) !== true)
        return refuse(COMPUTERS_WORDS.listAgain);
      if (onlyHere) return refuse(COMPUTERS_WORDS.onlyHereThere(name));
      return askThere(context, "remove", name, words);
    }
    if (computers.isElsewhere(words, computer)) {
      if (onlyHere) return refuse(COMPUTERS_WORDS.onlyHereThere(computers.nameOf(computer)!));
      return askThere(context, "remove", computer, words);
    }
    const { removal, mac } = await lookedUp(context, computer, onlyHere);
    const { name, kind } = removal;
    // For one added with a code, that is what a removal does.
    const alone = onlyHere && kind === "ssh";
    // By what the app has of its own Remove, never the bot's word that one failed.
    if (alone && removal.failed === undefined) return refuse(COMPUTERS_WORDS.onlyAfterFailed(name));
    const card = alone ? COMPUTERS_WORDS.onlyHereCard : COMPUTERS_WORDS.removeCard;
    await askOwner(context, { prompt: card(removal, mac) });
    const ended = (outcome: ComputerOutcome) =>
      removalEnded(
        context.record.view((state) => state.bot(botId))?.name ?? "",
        { name, kind, onlyHere: alone ? removal.failed : undefined },
        outcome,
      );
    const { line, outcome } = await carriedThrough(
      context,
      "computer.remove",
      name,
      alone ? computers.forget(computer) : computers.remove(computer, kind),
      ended,
    );
    // Once it has begun, a line says how it ended, whichever way.
    const begun = outcome.kind === "answered" && !("refused" in outcome.answer);
    if (begun || outcome.kind === "gone") line(ended(outcome));
    const { answer, mac: on } = answered(outcome);
    if ("removed" in answer) return COMPUTERS_WORDS.removed(ended(outcome));
    if ("outcome" in answer && answer.outcome === "not-removed") {
      const said = ended(outcome);
      // Where only the list couldn't be written, its page offers nothing but to try again.
      const offers = kind === "ssh" && !alone && answer.stop !== "list";
      return refuse(offers ? COMPUTERS_WORDS.offersOnlyHere(said) : said);
    }
    return refuse(COMPUTERS_WORDS.gone(on));
  },
});

/**
 * Offered to every session at home, with or without an app open: the call says what to open or
 * update. Never on a machine's session, where Settings tools aren't either.
 */
export const COMPUTERS_TOOLS = [...LISTED_COMPUTER_TOOLS, addComputer, removeComputer] as const;
