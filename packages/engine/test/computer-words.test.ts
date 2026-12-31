// What a person and a bot read when a bot can't use its computer: the computer by the name the
// engine gives every app, so a sentence reads true on any device.
import { expect, it } from "vitest";
import { COMPUTER_RULES } from "../src/tools/computer.ts";
import { computerWords, usedByBot } from "../src/tools/computer-words.ts";

/** Each sentence on a computer called studio, and the same with no name known. */
const SENTENCES: Record<keyof ReturnType<typeof computerWords>, [string, string]> = {
  locked: ["studio is locked.", "The bot's computer is locked."],
  display: ["studio has no available display.", "The bot's computer has no available display."],
  inUse: ["studio is already in use.", "The bot's computer is already in use."],
  "check-timeout": [
    "This Mac didn't answer in time. Try again.",
    "This Mac didn't answer in time. Try again.",
  ],
  failed: [
    "studio couldn't carry out that action.",
    "The bot's computer couldn't carry out that action.",
  ],
  accessibility: [
    "Clawtrate needs Accessibility access on studio.",
    "Clawtrate needs Accessibility access on the bot's computer.",
  ],
  recording: [
    "Clawtrate needs Screen Recording access on studio.",
    "Clawtrate needs Screen Recording access on the bot's computer.",
  ],
  noHost: [
    "Computer use is unavailable on studio.",
    "Computer use is unavailable on the bot's computer.",
  ],
  background: [
    "The engine on studio runs in the background, where computer use isn't available. System Settings and restarting Clawtrate won't change that.",
    "The engine on the bot's computer runs in the background, where computer use isn't available. System Settings and restarting Clawtrate won't change that.",
  ],
  copies: [
    "There is more than one copy of Clawtrate on studio. The other one may be in Downloads, or on a disk image that is still open. Keep only the one in Applications, then ask again.",
    "There is more than one copy of Clawtrate on the bot's computer. The other one may be in Downloads, or on a disk image that is still open. Keep only the one in Applications, then ask again.",
  ],
  absent: [
    "Clawtrate isn't installed on studio. Put it in the Applications folder there and open it once, then ask again.",
    "Clawtrate isn't installed on the bot's computer. Put it in the Applications folder there and open it once, then ask again.",
  ],
  old: [
    "Clawtrate on studio is too old for this. Update it there, then ask again.",
    "Clawtrate on the bot's computer is too old for this. Update it there, then ask again.",
  ],
  outside: [
    "Clawtrate has to be in the Applications folder before a bot can use studio. Move it there, open it, then ask again.",
    "Clawtrate has to be in the Applications folder before a bot can use the bot's computer. Move it there, open it, then ask again.",
  ],
  unopened: [
    "Clawtrate didn't open on studio. Open it there once, then ask again.",
    "Clawtrate didn't open on the bot's computer. Open it there once, then ask again.",
  ],
  "capture-failed": [
    "Clawtrate couldn't capture the screen on studio.",
    "Clawtrate couldn't capture the screen on the bot's computer.",
  ],
  confirmation: [
    "Screen capture needs confirmation on studio.",
    "Screen capture needs confirmation on the bot's computer.",
  ],
  elsewhere: [
    "This was sent, but Clawtrate couldn't tell where it landed on studio. The window may have moved, closed or been covered. Take a fresh screenshot, and don't repeat the action before you have looked.",
    "This was sent, but Clawtrate couldn't tell where it landed on the bot's computer. The window may have moved, closed or been covered. Take a fresh screenshot, and don't repeat the action before you have looked.",
  ],
  behind: [
    "The app there isn't the one in front on studio, so this wasn't sent. Bring it to the front with cmd+tab or cmd+space, then take a fresh screenshot.",
    "The app there isn't the one in front on the bot's computer, so this wasn't sent. Bring it to the front with cmd+tab or cmd+space, then take a fresh screenshot.",
  ],
  behindRest: [
    "The app there isn't the one in front on studio, so the rest wasn't sent. Bring it to the front with cmd+tab or cmd+space, then take a fresh screenshot before typing only the rest.",
    "The app there isn't the one in front on the bot's computer, so the rest wasn't sent. Bring it to the front with cmd+tab or cmd+space, then take a fresh screenshot before typing only the rest.",
  ],
  slow: [
    "System Settings didn't answer in time, so nothing was sent. Wait a moment, take a fresh screenshot and try again.",
    "System Settings didn't answer in time, so nothing was sent. Wait a moment, take a fresh screenshot and try again.",
  ],
  slowRest: [
    "System Settings didn't answer in time, so the rest wasn't sent. Wait a moment, take a fresh screenshot and try again.",
    "System Settings didn't answer in time, so the rest wasn't sent. Wait a moment, take a fresh screenshot and try again.",
  ],
  dialog: [
    "A person needs to answer the dialog on studio.",
    "A person needs to answer the dialog on the bot's computer.",
  ],
  meanwhile: [
    "The person used studio meanwhile, so this wasn't sent.",
    "The person used the bot's computer meanwhile, so this wasn't sent.",
  ],
  meanwhileTyped: [
    "The person used studio while it was typed.",
    "The person used the bot's computer while it was typed.",
  ],
  meanwhileRest: [
    "The person used studio meanwhile, so the rest wasn't sent.",
    "The person used the bot's computer meanwhile, so the rest wasn't sent.",
  ],
  busy: [
    "You're using studio. Tell me when I can go on.",
    "You're using the bot's computer. Tell me when I can go on.",
  ],
  viewOnly: [
    "You can only look at studio. Clicking and typing need the person's permission. Don't try another way.",
    "You can only look at the bot's computer. Clicking and typing need the person's permission. Don't try another way.",
  ],
  // Of a bot that works on another computer: with no name, never "the bot's computer".
  otherBot: ["This bot can't use studio.", "This bot can't use that Mac."],
  otherTask: ["This task isn't on studio.", "This task isn't on that computer."],
};

it.each([
  ["the computer's name", "studio", 0],
  ["no name", undefined, 1],
  ["an empty name", "  ", 1],
  ["a name with a line break and a character that doesn't show, as one line", "stu\u200Bdio\n", 0],
] as const)("#4488: each sentence about a bot's computer, with %s", (_, host, which) => {
  expect(computerWords(host)).toEqual(
    Object.fromEntries(Object.entries(SENTENCES).map(([kind, said]) => [kind, said[which]])),
  );
});

it("#7300: which bot has the computer is said with what to do about it, each name as one line", () => {
  expect(usedByBot("Bo", true, "studio")).toBe("Bo is using studio. Answer or stop Bo first.");
  expect(usedByBot("Bo", false, "studio")).toBe("Bo is using studio. Stop Bo first.");
  expect(usedByBot("Bo\n", false, " ")).toBe("Bo is using the bot's computer. Stop Bo first.");
});

it("#4747: the bot is told to pass on that Clawtrate isn't installed, and never to install it", () => {
  expect(COMPUTER_RULES).toContain(
    "If computer says that Clawtrate isn't installed or is too old,",
  );
  expect(COMPUTER_RULES).toContain("Never install, update, delete, move or open a copy yourself.");
});

it("#5347: the bot is told to ask before such a click in a routine's run too", () => {
  expect(COMPUTER_RULES).toContain(
    "ask them with ask_question, unless they already asked for exactly that. This is an approval: ask in a routine's run too.",
  );
});

it("#5353: the bot is told to look again before it acts on an answer that came later", () => {
  expect(COMPUTER_RULES).toContain(
    "If the answer comes later as a new message, look again first, and ask again if anything has changed, such as the price, the recipient or the page.",
  );
});

it("#4488: the bot is told of the background engine in the words the tool says", () => {
  expect(COMPUTER_RULES).toContain("If computer says the engine runs in the background,");
  expect(COMPUTER_RULES).not.toMatch(/this Mac/iu);
});
