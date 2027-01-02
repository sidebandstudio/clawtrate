// The words of the question about a change to this app's computers that a bot on another computer
// asks for (`ComputerQuestion.tsx`). What a yes does is said as the card of a bot here says it.
import { type ComputerAsk, type ComputerNotDone, COMPUTERS_BUSY } from "@clawtrate/core";
import {
  addNeedsYou,
  addStopped,
  removalNotBegun,
  removalStopped,
} from "@clawtrate/engine/computer-stop-words";

/** Words with one name in them, which stands apart: before it, the name, after it. */
type Named = readonly [before: string, name: string, after: string];

const TITLES = {
  add: ["Add ", " to your computers?"],
  ssh: ["Remove Clawtrate from ", "?"],
  code: ["Take ", " off your computers?"],
} as const;

/** Why neither an add nor a removal began, once it was allowed: `line` says that it didn't. */
const notBegun = (line: string, why: "busy" | "changed"): string =>
  why === "busy"
    ? `${line} ${COMPUTERS_BUSY}`
    : `${line.replace(/\.$/, "")}, because something about it changed while you were deciding. Ask the bot again.`;

export const COMPUTER_ASK_WORDS = {
  title: (ask: ComputerAsk): Named => {
    const [before, after] = TITLES[ask.what === "add" ? "add" : ask.kind];
    return [before, ask.name, after];
  },
  from: (ask: ComputerAsk): Named => [
    "A bot on ",
    ask.from,
    " asks for this. If you didn't ask it to, don't allow it.",
  ],
  /** What a yes does. */
  facts: (ask: ComputerAsk): string[] => {
    const { name } = ask;
    if (ask.what === "add")
      return [`Clawtrate connects to ${name} over SSH, and installs itself there if it isn't yet.`];
    const ssh = ask.kind === "ssh";
    return [
      ...(ask.ownName === undefined ? [] : [`Its own name is ${ask.ownName}.`]),
      ssh
        ? `Clawtrate and its bots stop there, including any bot that's working. They can't be reached from any phone or computer any more. The bots, their files and any accounts you connected stay on ${name}.`
        : "Its bots keep working there. Clawtrate no longer shows them.",
      ...(ask.asker ? ["The bot that asks works there, so it stops too."] : []),
      ...(ask.shown ? [`Clawtrate is showing ${name} now, and leaves it.`] : []),
      ssh
        ? `This can't be undone, but adding ${name} again brings its bots back.`
        : `This can't be undone, but you can add ${name} again with a new code.`,
    ];
  },
  address: "Address: ",
  no: "Don't allow",
  yes: (ask: ComputerAsk) => (ask.what === "add" ? "Allow" : "Remove"),
  /** Its row in "Needs you", and the minutes left (`LET_IN_WORDS.left`). */
  row: (ask: ComputerAsk) => (ask.what === "add" ? "Add a computer?" : "Remove a computer?"),
  asked: "Asked on ",
  /** It went while it was open here, with no answer. */
  gone: "The bot isn't waiting for that any more.",
  /** Why a change that was allowed didn't work, as a bot's own line here says it. */
  notDone: (change: ComputerNotDone): string => {
    const { name } = change;
    if (change.what === "remove") {
      const { kind, why } = change;
      return why === "busy" || why === "changed"
        ? notBegun(removalNotBegun(name), why)
        : removalStopped(name, kind, why);
    }
    if (change.why === "needs-person") return addNeedsYou(name, change.installed);
    const { why } = change;
    return why === "busy" || why === "changed"
      ? notBegun(addStopped(name), why)
      : addStopped(name, why);
  },
} as const;
