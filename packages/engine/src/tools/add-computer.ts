// `add_computer` (#3873): the owner's own Mac app adds a computer it finds, as its Add button does.
// It goes at once when the owner's own words in the running turn name the computer. A name the bot
// only read, in a file, on a page or in another bot's message, names what someone else chose, so the
// owner is asked first, whatever the bot's settings. So is one a bot that asks before changes adds.
// The card says what a yes does, with the computer's name and address from the app's own list, and
// the yes is for that computer alone. An app on another computer asks the owner itself instead
// (`askThere`). The bot is never told the address. Never a program's own card: it can't say the
// address.
import { z } from "zod";
import { cleanText } from "@clawtrate/agents";
import { addEnded, COMPUTER_ADD_WORDS } from "../computer-adds.ts";
import { COMPUTER_NAME_WORDS } from "../computer-renames.ts";
import {
  COMPUTER_NAME_CHARS,
  type ComputerFound,
  type ComputerOutcome,
  type ComputerRequests,
} from "../computer-requests.ts";
import { turnAsks } from "../turns/speaker.ts";
import { CHANGED } from "./asking.ts";
import { askOwner, askThere, carriedThrough, mayAskApp } from "./computer-changes.ts";
import { answerOf, COMPUTERS_WORDS, whileAsked } from "./computers.ts";
import { defineTool, refuse, type ToolContext } from "./tool.ts";

/** The name a call gives of a computer, when it is one a list could have given. */
export const foundName = (computer: string): string | undefined => {
  const name = computer.trim();
  return name !== "" && cleanText(name, COMPUTER_NAME_CHARS) === name ? name : undefined;
};

/** Whether `text` names the computer `name`, as a word of its own: "mini-2" isn't in "mini-20". */
export function isNamedIn(text: string, name: string): boolean {
  const exact = name.replace(/[$()*+.?[\\\]^{|}]/gu, "\\$&");
  return new RegExp(
    `(?<![\\p{L}\\p{N}_.@-])${exact}(?![\\p{L}\\p{N}_@-]|\\.[\\p{L}\\p{N}])`,
    "iu",
  ).test(text);
}

/** Whether the owner is asked before this add: the bot asks, or none of their `words` names it. */
const asksOwner = (context: ToolContext, name: string, words: readonly string[]): boolean =>
  context.stillAsks?.(context.turnId) === true ||
  context.record.view(
    (state) =>
      turnAsks(state, context.botId, context.turnId) ||
      !words.some((id) => isNamedIn(state.message(id)?.text ?? "", name)),
  );

/** Why an add ended with nothing added before or after it was sent; undefined for any other end. */
function addRefusal(outcome: ComputerOutcome): string | undefined {
  if (outcome.kind === "no-app")
    return outcome.older
      ? COMPUTER_NAME_WORDS.olderApp(outcome.mac)
      : COMPUTER_NAME_WORDS.noApp(outcome.mac);
  if (outcome.kind !== "answered" || !("refused" in outcome.answer)) return undefined;
  const { refused } = outcome.answer;
  if (refused === "changed") return CHANGED;
  return refused === "not-found" ? COMPUTERS_WORDS.notFoundThere(outcome.mac) : undefined;
}

/** What the app has of the computer the call names; or what to tell the bot, with nobody asked. */
async function lookedUp(
  context: ToolContext,
  computers: ComputerRequests,
  name: string,
  words: readonly string[],
): Promise<ComputerFound | string> {
  const { signal, release } = whileAsked(context);
  const outcome = await computers.find(name, words, signal).finally(release);
  const refused = addRefusal(outcome);
  if (refused !== undefined) return refuse(refused);
  // It changed nothing, so it can be asked for again as it is.
  const { answer, mac } = answerOf(outcome, COMPUTERS_WORDS.listGone);
  if ("found" in answer && !("listed" in answer) && answer.found.name === name) return answer.found;
  if ("outcome" in answer && answer.outcome === "already")
    return COMPUTER_ADD_WORDS.already(answer.name);
  if ("outcome" in answer && answer.outcome === "not-added")
    return refuse(COMPUTERS_WORDS.notAdded(COMPUTER_ADD_WORDS.notAdded(name, answer.step), mac));
  return refuse(COMPUTERS_WORDS.listGone(mac));
}

export const addComputer = defineTool({
  name: "add_computer",
  description:
    "Adds one of the computers found on the computer the person uses Clawtrate on and not added " +
    "yet, over SSH, as Add a computer in Settings › Computers does: it puts Clawtrate on the " +
    "added computer and connects to it. Name it as list_computers does. Call it only when the " +
    "person asks for it; when their own message doesn't name it, they are asked first. It can " +
    "take minutes, and waits until that has ended. The person stays in the chat they are in, and " +
    "the task shows a line once it is added. When the computer they use Clawtrate on is another " +
    "computer than the one you run on, name the one to add as they do: Clawtrate on the computer " +
    "they use it on asks them there, so tell them that before you call it. Returns whether it is " +
    "connected and how many bots it has, or why it wasn't added.",
  input: {
    computer: z
      .string()
      .describe("The computer's name, from those list_computers found and says aren't added yet."),
  },
  ownCard: true,
  async run({ computer }, context) {
    const words = mayAskApp(context);
    const { botId, computers } = context;
    if (computers === undefined) return refuse(COMPUTER_NAME_WORDS.noApp(undefined));
    const name = foundName(computer);
    if (name !== undefined && computers.isElsewhere(words))
      return askThere(context, "add", name, words);
    const cant = computers.cantAdd(words);
    const refusedNow = cant && addRefusal(cant);
    if (refusedNow !== undefined) return refuse(refusedNow);
    if (name === undefined) return refuse(COMPUTERS_WORDS.notFoundThere(context.computerName?.()));

    let address: string | undefined;
    if (asksOwner(context, name, words)) {
      const found = await lookedUp(context, computers, name, words);
      if (typeof found === "string") return found;
      const { name: called, address: at } = found;
      await askOwner(context, { prompt: COMPUTERS_WORDS.addCard(called), address: at });
      ({ address } = found);
    }

    const botName = () => context.record.view((state) => state.bot(botId))?.name ?? "";
    const { line, outcome } = await carriedThrough(
      context,
      "computer.add",
      name,
      computers.add(name, words, address),
      (ended) => addEnded(botName(), name, ended),
    );
    const refused = addRefusal(outcome);
    if (refused !== undefined) return refuse(refused);
    const { answer, mac } = answerOf(outcome, COMPUTERS_WORDS.gone);
    if ("added" in answer) {
      const said = COMPUTER_ADD_WORDS.said(botName(), answer.added);
      line(said);
      return COMPUTERS_WORDS.added(said);
    }
    if (!("outcome" in answer)) return refuse(COMPUTERS_WORDS.gone(mac));
    if (answer.outcome === "already") return COMPUTER_ADD_WORDS.already(answer.name);
    if (answer.outcome === "needs-person")
      return refuse(COMPUTERS_WORDS.addNeedsPerson(answer.name, answer.installed, mac));
    if (answer.outcome !== "not-added") return refuse(COMPUTERS_WORDS.gone(mac));
    return refuse(
      COMPUTERS_WORDS.notAdded(COMPUTER_ADD_WORDS.notAdded(answer.name, answer.step), mac),
    );
  },
});
