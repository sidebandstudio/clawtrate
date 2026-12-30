import type { MacBlock } from "../wire/frames.ts";
import { data } from "../situation.ts";

/**
 * What the computer tool and its view say when they can't go on, to the bot and in its action's
 * card. `host` is the engine's own computer as its sentences name it (`computerNames`): a
 * sentence is read on any device, so it never says "this Mac". With no name it says the bot's.
 */
export function computerWords(host?: string) {
  const name = data(host ?? "") || undefined;
  const it = name ?? "the bot's computer";
  const It = name ?? "The bot's computer";
  return {
    locked: `${It} is locked.`,
    display: `${It} has no available display.`,
    inUse: `${It} is already in use.`,
    failed: `${It} couldn't carry out that action.`,
    accessibility: `Clawtrate needs Accessibility access on ${it}.`,
    recording: `Clawtrate needs Screen Recording access on ${it}.`,
    noHost: `Computer use is unavailable on ${it}.`,
    /** A Mac with no host for the screen: the background service, as Add a computer runs it. */
    background:
      `The engine on ${it} runs in the background, where computer use isn't available. ` +
      "System Settings and restarting Clawtrate won't change that.",
    // Which copy of Clawtrate is in the way or too old, or that there is none. The bot passes it on to the person. Never a path.
    copies:
      `There is more than one copy of Clawtrate on ${it}. The other one may be in Downloads, or ` +
      "on a disk image that is still open. Keep only the one in Applications, then ask again.",
    absent:
      `Clawtrate isn't installed on ${it}. Put it in the Applications folder there and open it ` +
      "once, then ask again.",
    old: `Clawtrate on ${it} is too old for this. Update it there, then ask again.`,
    outside:
      `Clawtrate has to be in the Applications folder before a bot can use ${it}. Move it ` +
      "there, open it, then ask again.",
    unopened: `Clawtrate didn't open on ${it}. Open it there once, then ask again.`,
    "capture-failed": `Clawtrate couldn't capture the screen on ${it}.`,
    confirmation: `Screen capture needs confirmation on ${it}.`,
    dialog: `A person needs to answer the dialog on ${it}.`,
    /** A press that did it itself, by closing its window or opening another, looks the same. */
    elsewhere:
      `This was sent, but Clawtrate couldn't tell where it landed on ${it}. The window may have ` +
      "moved, closed or been covered. Take a fresh screenshot, and don't repeat the action " +
      "before you have looked.",
    /** Another app is in front of the one there. Never which one. */
    behind:
      `The app there isn't the one in front on ${it}, so this wasn't sent. Bring it to the front ` +
      "with cmd+tab or cmd+space, then take a fresh screenshot.",
    /** While it loads a page. The bot must not take it for a missing permission. */
    slow:
      "System Settings didn't answer in time, so nothing was sent. " +
      "Wait a moment, take a fresh screenshot and try again.",
    /** The same with a part of a text typed. */
    slowRest:
      "System Settings didn't answer in time, so the rest wasn't sent. " +
      "Wait a moment, take a fresh screenshot and try again.",
    // The person used the keyboard or mouse there: before it, or with a part of a text typed.
    meanwhile: `The person used ${it} meanwhile, so this wasn't sent.`,
    /** While a piece of a text was typed, so nothing is known of the rest of it. */
    meanwhileTyped: `The person used ${it} while it was typed.`,
    meanwhileRest: `The person used ${it} meanwhile, so the rest wasn't sent.`,
    /** They went on for too long. The bot passes it on to them. */
    busy: `You're using ${it}. Tell me when I can go on.`,
    /** A bot on View only that would do more than look. */
    viewOnly:
      `You can only look at ${it}. To click or type, ask the person to choose View and control ` +
      "for you in Settings, under Computer use. Don't try another way.",
    // Of a bot that works on another computer, whose own this one isn't.
    otherBot: `This bot can't use ${name ?? "that Mac"}.`,
    otherTask: `This task isn't on ${name ?? "that computer"}.`,
  };
}

export type ComputerWords = ReturnType<typeof computerWords>;

/** The card on a Mac that couldn't be used yet (`macBlocked`), for an app that doesn't draw it itself. */
export function macBlockedPrompt(block: MacBlock, host?: string): string {
  const it = data(host ?? "") || "the bot's computer";
  const found: Record<MacBlock, string> = {
    locked: `${it} is locked. Unlock it`,
    display: `${it} has no available display. Wake or connect it`,
    absent: `Clawtrate isn't installed on ${it}. Put it in Applications there and open it once`,
    old: `Clawtrate on ${it} is too old for this. Update it there`,
    copies:
      `There is more than one copy of Clawtrate on ${it}. ` +
      "Keep only the one in Applications there",
    outside: `Clawtrate isn't in the Applications folder on ${it}. Move it there and open it`,
    unopened: `Clawtrate didn't open on ${it}. Open it there once`,
    unknown: `Clawtrate couldn't check ${it}. The check gave no reason`,
  };
  const said =
    `${found[block]}, ${block === "unknown" ? "so" : "then"} check again. ` +
    `Checking ${block === "unopened" ? "opens Clawtrate once more" : "only looks"} and allows ` +
    "nothing. If the bot still needs your OK, it asks separately.";
  return host === undefined ? said.replace(/^the/u, "The") : said;
}
