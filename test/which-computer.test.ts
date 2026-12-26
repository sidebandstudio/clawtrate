// The engine isn't told which system a person's app runs on, so its texts never call that computer a
// Mac (#5661). They say which computer they mean: the one the person uses Clawtrate on, the one the
// bot runs on, or the one a change is about.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";
import { COMPUTER_ADD_WORDS as ADD } from "../packages/engine/src/computer-adds.ts";
import { COMPUTER_REMOVE_WORDS as REMOVE } from "../packages/engine/src/computer-removals.ts";
import { COMPUTER_NAME_WORDS as RENAME } from "../packages/engine/src/computer-renames.ts";
import { addComputer } from "../packages/engine/src/tools/add-computer.ts";
import {
  APP_SETTINGS_TOOL_WORDS,
  changeAppSetting,
  NO_SPEECH_KEY_WORDS,
} from "../packages/engine/src/tools/app-settings.ts";
import {
  COMPUTERS_WORDS as LISTED,
  listComputers,
  renameComputer,
} from "../packages/engine/src/tools/computers.ts";
import { SETTINGS_RULES, TOOLS_RULES_ELSEWHERE } from "../packages/engine/src/tools/index.ts";
import { removeComputer } from "../packages/engine/src/tools/remove-computer.ts";

const APP = "the Clawtrate app on your computer";
const START = "The Clawtrate app on your computer";

it("#5661: the words of listing computers name the computer the person uses Clawtrate on, or the one meant by its name", () => {
  expect(LISTED.noApp(undefined)).toBe(`Open ${APP} to see your computers.`);
  expect(LISTED.olderApp(undefined)).toBe(`Update ${APP} to see your computers.`);
  expect(LISTED.busy(undefined)).toBe(
    `${START} is already changing a computer. Try again once that's done.`,
  );
  expect(LISTED.notFoundThere(undefined)).toBe(
    "That isn't one of the computers found on the computer with the Clawtrate app. " +
      "Call list_computers for the ones that can be added.",
  );
  const removal = { name: "pi", kind: "ssh", failed: "there" } as const;
  expect(LISTED.onlyHereCard(removal, undefined).split("\n")[0]).toBe(
    "Only remove pi from the computer with the Clawtrate app",
  );
  // Not "that computer": it comes right after the computers listed.
  expect(LISTED.found("Studio")).toBe("Found on Studio and not added yet:");
  expect(LISTED.found(undefined)).toBe(
    "Found on the computer with the Clawtrate app and not added yet:",
  );
  // Told to the bot about the person: "your computer" would be the bot's.
  expect(LISTED.needsPerson("pi", undefined)).toBe(
    "pi needs the person to connect it again, in Computers in the Clawtrate app on their computer: " +
      "it asks for something only they can give, such as a password or a check of its key.",
  );
  expect(LISTED.addNeedsPerson("pi", false, undefined)).toContain(
    "They can add it in the Clawtrate app on their computer, under Settings › Computers.",
  );
  expect(LISTED.nothingToAdd("pi", undefined)).toBe(
    "The Clawtrate app on their computer finds no computer called pi that it can add. " +
      "It may be on their list already.",
  );
  expect(LISTED.notAdded("pi wasn't added.", undefined)).toBe(
    "pi wasn't added. The Clawtrate app on their computer shows more when the person adds it there, " +
      "under Settings › Computers.",
  );
  // A computer with a name is called by it, as before.
  expect(LISTED.noApp("Studio")).toBe("Open Clawtrate on Studio to see your computers.");
  expect(LISTED.nothingToAdd("pi", "Studio")).toContain("Clawtrate on Studio finds no computer");
  expect(LISTED.onlyHereThere("pi")).toBe(
    "The person does this in Clawtrate on the computer they use it on: Settings › Computers, pi, " +
      "Remove. If that fails, it offers to only remove it from the computer they use Clawtrate on.",
  );
  expect(listComputers.description).toContain(
    "Lists the person's other computers as Clawtrate on the computer they use it on shows them in Computers",
  );
  expect(listComputers.description).toContain(
    "On the computer you run on, it also names computers found there that aren't added yet.",
  );
  expect(renameComputer.description).toContain(
    "a name in Clawtrate on the computer they use it on, as Rename in Settings › Computers does; " +
      "nothing on the renamed computer changes.",
  );
});

it("#5661: a key that an iPhone can't take is on the computer the person uses Clawtrate on, and an update that waits for an idle Mac says Mac", () => {
  expect(NO_SPEECH_KEY_WORDS.phone).toBe(
    "That key is kept on the computer with the Clawtrate app. Ask again in Clawtrate there.",
  );
  // Only a Mac's app installs an update by itself.
  expect(APP_SETTINGS_TOOL_WORDS.ready("1.4.0", "Studio", true)).toContain("once that Mac is idle");
  expect(changeAppSetting.description).toContain("installing them while the Mac is idle");
});

it("#5661: the bots' rules tell the computer the person uses Clawtrate on from the others, and leave the person what they left them", () => {
  expect(SETTINGS_RULES).toContain(
    "list_computers lists the person's other computers as Clawtrate on the computer they use it on shows them, and ",
  );
  expect(SETTINGS_RULES).toContain(
    "add_computer adds one found on the computer they use Clawtrate on, and remove_computer removes " +
      "one, after a card the person allows: that app does it, only when the owner asks. ",
  );
  for (const rules of [SETTINGS_RULES, TOOLS_RULES_ELSEWHERE])
    expect(rules).toContain(
      "Leave to them only what needs them: signing in to a subscription, typing a password or key " +
        "(never in the chat), approving a prompt on one of their computers, and agreeing first to " +
        "anything that costs money, sends something in their name, can't be undone or gives a bot " +
        "more access.",
    );
});

it("#5661: add_computer tells the computer it adds from the one it was found on, and says where the person is asked", () => {
  expect(addComputer.description).toContain(
    "Adds one of the computers found on the computer the person uses Clawtrate on and not added " +
      "yet, over SSH, as Add a computer in Settings › Computers does: it puts Clawtrate on the " +
      "added computer and connects to it.",
  );
  expect(addComputer.description).toContain(
    "When the computer they use Clawtrate on is another computer than the one you run on, name the " +
      "one to add as they do: Clawtrate on the computer they use it on asks them there, so tell " +
      "them that before you call it.",
  );
});

it("#5661: remove_computer never removes the computer the person uses Clawtrate on, and says where the person is asked", () => {
  expect(removeComputer.description).toContain(
    "Removes one of the person's other computers from Clawtrate on the computer they use it on, as " +
      "Remove in Settings › Computers does, never the computer they use Clawtrate on itself.",
  );
  expect(removeComputer.description).toContain(
    "When the computer they use Clawtrate on is another computer than the one you run on, Clawtrate " +
      "asks on the computer they use it on, so tell them that before you call it.",
  );
});

it("#5661: the line of an added computer names the computer whose app said why", () => {
  expect(ADD.notDoneThere("pi", undefined)).toBe(`pi wasn't added. ${START} said why.`);
  expect(ADD.notKnown("pi", undefined)).toBe(
    `${START} didn't say whether pi was added. Look in Settings › Computers.`,
  );
  expect(ADD.notDoneThere("pi", "Studio")).toBe("pi wasn't added. Clawtrate on Studio said why.");
});

it("#5661: the line of a removed computer names the computer whose app said why", () => {
  expect(REMOVE.notDoneThere("pi", undefined)).toBe(
    `Removing pi didn't finish. ${START} said why.`,
  );
  expect(REMOVE.notKnown("pi", undefined)).toBe(
    `${START} didn't say whether pi was removed. Look in Settings › Computers.`,
  );
});

it("#5661: a refused Undo of a computer's name says on which computer to open Clawtrate", () => {
  expect(RENAME.noApp(undefined)).toBe(`Open ${APP} to change this.`);
  expect(RENAME.olderApp(undefined)).toBe(`Update ${APP} to change this.`);
  expect(RENAME.busy(undefined)).toBe(
    `${START} is already changing a computer. Try again once that's done.`,
  );
  expect(RENAME.notListed(undefined)).toBe(
    `That computer is no longer in ${APP}, so there's nothing to undo.`,
  );
  expect(RENAME.notKnown(undefined)).toBe(`${START} closed before it answered. Try again.`);
});

/** Every piece of text in a source file, without its comments. */
function textsIn(path: string): string[] {
  const texts: string[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isStringLiteralLike(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddleOrTemplateTail(node)
    )
      texts.push(node.text);
    ts.forEachChild(node, visit);
  };
  const source = readFileSync(join(import.meta.dirname, "..", path), "utf8");
  visit(ts.createSourceFile(path, source, ts.ScriptTarget.Latest));
  return texts;
}

it("#5661: these engine texts name no Mac, but for what only a Mac's app does", () => {
  // An update that installs by itself once the Mac is idle: no other system's app does that.
  const ONLY_A_MAC: Record<string, string[]> = {
    "tools/app-settings.ts": ["once that Mac is idle", "while the Mac is idle"],
  };
  for (const file of [
    ...["computer-requests.ts", "computer-adds.ts", "computer-removals.ts", "computer-renames.ts"],
    ...["tools/computers.ts", "tools/app-settings.ts", "tools/index.ts"],
    ...["tools/add-computer.ts", "tools/remove-computer.ts"],
  ]) {
    const texts = textsIn(`packages/engine/src/${file}`);
    expect(texts.length, file).toBeGreaterThan(10);
    const named = texts.filter((text) => /\bMac(s|Book)?\b/.test(text));
    const allowed = ONLY_A_MAC[file] ?? [];
    expect(
      named.map((text) => allowed.find((words) => text.includes(words)) ?? text),
      file,
    ).toEqual(allowed);
  }
});
