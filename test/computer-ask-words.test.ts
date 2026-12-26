// The question about a change to the computers that a bot elsewhere asks for (#3873) says what a yes
// does in the words of the card a bot on this computer shows, so one change never reads as another.
import { describe, expect, it } from "vitest";
import { COMPUTERS_BUSY, type ComputerAsk } from "../packages/core/src/index.ts";
import { COMPUTERS_WORDS } from "../packages/engine/src/tools/computers.ts";
import { COMPUTER_ASK_WORDS as W } from "../packages/ui/src/joining/computer-words.ts";

const WAITS = { id: "ask-1", from: "mini-2", askedAt: 0, expiresAt: 600_000, name: "pi" };
const said = (ask: ComputerAsk) => [W.title(ask).join(""), W.from(ask).join(""), ...W.facts(ask)];
/** The card's lines, for the app they are read in: it doesn't name its own computer. */
const card = (prompt: string) => prompt.replaceAll("Clawtrate on Studio", "Clawtrate").split("\n");

describe("#3873: the words of the question on the person's own computer", () => {
  it("#3873: an add and a removal of each kind say what the card says, and who asks", () => {
    const from = "A bot on mini-2 asks for this. If you didn't ask it to, don't allow it.";
    // The question names the computer again, where the card says "it" under its name.
    const add = card(COMPUTERS_WORDS.addCard("pi").replace("connects to it", "connects to pi"));
    expect(said({ ...WAITS, what: "add", address: "pi.example" })).toEqual([
      ...[`${add[0]}?`, from, ...add.slice(1)],
    ]);
    for (const kind of ["ssh", "code"] as const)
      for (const more of [{}, { ownName: "attic", shown: true as const }]) {
        const removal = { name: "pi", kind, ...more };
        const [title, ...facts] = card(COMPUTERS_WORDS.removeCard(removal, "Studio"));
        expect(said({ ...WAITS, what: "remove", ...removal })).toEqual([
          ...[`${title}?`, from, ...facts],
        ]);
      }
  });

  it("#3873: a bot that asks for the computer it works on to be removed stops too, and that is said", () => {
    const ask = { ...WAITS, what: "remove", from: "pi", kind: "ssh" } as const;
    const line = "The bot that asks works there, so it stops too.";
    expect(W.facts(ask)).not.toContain(line);
    expect(W.facts({ ...ask, asker: true })).toContain(line);
  });

  it("#3873: an allowed change that didn't work says why, and never sends the person where nothing is said of it", () => {
    const add = { what: "add", name: "pi" } as const;
    const removal = { what: "remove", name: "pi", kind: "ssh" } as const;
    for (const [change, said] of [
      [{ ...add, why: "reach" }, "pi wasn't added. Connecting to it over SSH didn't work."],
      [{ ...add, why: "app" }, "pi wasn't added. Something went wrong in Clawtrate."],
      [
        { ...add, why: "needs-person", installed: true },
        "Clawtrate is installed there, but pi wasn't added. It asks for something only you can give, such as a password or a check of its key. Add it in Settings › Computers.",
      ],
      [{ ...add, why: "busy" }, `pi wasn't added. ${COMPUTERS_BUSY}`],
      [
        { ...add, why: "changed" },
        "pi wasn't added, because something about it changed while you were deciding. Ask the bot again.",
      ],
      [{ ...removal, why: "busy" }, `pi wasn't removed. ${COMPUTERS_BUSY}`],
      [
        { ...removal, why: "list" },
        "Clawtrate was removed from pi, but pi is still on your list of computers. Try again in Settings › Computers.",
      ],
      [
        { ...removal, why: "half" },
        "Clawtrate was stopped on pi but couldn't be deleted. Its bots aren't running. Try again in Settings › Computers.",
      ],
      [
        { ...removal, kind: "code", why: "unknown" },
        "It isn't known whether pi was taken off your computers. Look in Settings › Computers.",
      ],
    ] as const)
      expect(W.notDone(change)).toBe(said);
  });
});
