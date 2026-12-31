// What a bot may do on the Mac its engine runs on (#4657): View and control, or View only. The same
// choice, write and words on Settings › Computer use and in the bot's own settings, beside the
// switch that lets it go ahead without asking. An engine from before it names no level, and no
// choice shows.
import type { Bot, MacLevel } from "@clawtrate/core";
import { useState } from "react";
import { Segments } from "../appearance/Segments.tsx";
import { MAC_CHANGE_WORDS, useMacChange } from "./mac-change.ts";

export const MAC_LEVEL_WORDS = {
  control: "View and control",
  view: "View only",
  choice: (bot: string, mac: string) => `What ${bot} may do on ${mac}`,
  /** Under the choice while a bot is on View only. */
  note: (mac: string) =>
    `View only covers the screen. A bot that may run commands without asking can still change things on ${mac}.`,
  /** Why Clawtrate asks macOS for Accessibility though the bot only looks. */
  needsAccessibility: (bot: string, mac: string) =>
    `Clawtrate needs this from macOS before ${bot} can see ${mac}’s screen. ${bot} stays on View only and can’t click or type.`,
  /** Once the choice of more took away the yes the bot had. */
  asksAgain: (mac: string) => `Asks again before it controls ${mac}.`,
  failed: MAC_CHANGE_WORDS.failed,
};
const W = MAC_LEVEL_WORDS;

const LEVELS = [
  { id: "control", name: W.control },
  { id: "view", name: W.view },
] as const satisfies readonly { id: MacLevel; name: string }[];

/**
 * A press on the choice: one write of the level pressed. `line` is what the row then says in place
 * of its own words: that it couldn't be changed or isn't certain (`useMacChange`), or that the bot
 * asks again, until `clear`.
 */
export function useMacLevel(bot: Bot, mac: string, announce: (text: string) => void) {
  const { change, clear, line } = useMacChange([bot], mac, announce);
  const [again, setAgain] = useState(false);
  const choose = (level: MacLevel) => {
    // Never `disabled` while it saves: that would drop the keyboard from the row.
    if (level === bot.macLevel) return;
    const loses = level === "control" && bot.canUseMac === true;
    setAgain(false);
    change(bot, { macLevel: level }, { type: "setBotMacLevel", level }, () => {
      setAgain(loses);
      announce(loses ? `${W[level]}. ${W.asksAgain(mac)}` : W[level]);
    });
  };
  // The yes given since makes the sentence untrue, wherever it was given.
  const asks = again && bot.canUseMac !== true && bot.macLevel === "control";
  return {
    choose,
    clear: () => {
      clear();
      setAgain(false);
    },
    line: line(bot.id) ?? (asks ? W.asksAgain(mac) : null),
  };
}

export function MacLevelChoice({
  bot,
  mac,
  onChoose,
}: {
  bot: Bot & { macLevel: MacLevel };
  mac: string;
  onChoose: (level: MacLevel) => void;
}) {
  return (
    <Segments
      label={W.choice(bot.name, mac)}
      choices={LEVELS}
      value={bot.macLevel}
      onChoose={onChoose}
      className="mac-level"
    />
  );
}

/** Whether the engine names the bot's level, so that it can be chosen. */
export const hasMacLevel = (bot: Bot): bot is Bot & { macLevel: MacLevel } =>
  bot.macLevel !== undefined;
