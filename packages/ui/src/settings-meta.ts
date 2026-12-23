import { createContext } from "react";
import { ALLOWED_LABEL } from "./bots/rule-words.ts";
import { RUNS_ON_WORDS } from "./bots/runs-on-words.ts";
import { MACHINES_WORDS } from "./setup/machine-words.ts";
import { PLAN_SECTION } from "./usage/words.ts";

/**
 * Where the shell puts Settings: its list in the rail, in place of the bots, and its section in the
 * main pane, over the chat. `onPane` tells the shell which of the two a one-pane window shows.
 */
export type SettingsSlots = {
  nav: HTMLElement | null;
  pane: HTMLElement | null;
  onPane: (pane: "nav" | "section") => void;
};
export const SettingsSlotsContext = createContext<SettingsSlots | null>(null);

export type SettingsSection =
  | "accounts"
  /** On the engine, to its owner once a Google account is connected: what each bot may do there. */
  | "access"
  /** On the engine: what each bot does without asking. */
  | "allowed"
  /** On an engine that lets its bots use its Mac: which bots may. */
  | "computer-use"
  | "general"
  | "appearance"
  | "usage"
  | "gateway"
  | "updates"
  | "advanced";

/** The sections Settings registers, in its order, each with the line search shows for it. */
export const SETTINGS_SECTIONS: Array<[SettingsSection, string, string]> = [
  ["accounts", "Accounts", "Provider accounts the bots run on, and the default model"],
  ["usage", "Usage", "Tokens, cost and warning budgets"],
  ["gateway", "Gateway", "Device access requests"],
  ["general", "General", "Long replies, notifications and quiet hours"],
  ["appearance", "Appearance", "Themes, light and dark, and your messages' color"],
  ["updates", "Updates", "Clawtrate's own updates, and OpenClaw's on the gateway"],
  ["advanced", "Advanced", "Thinking, commands, credits and licenses"],
];

/**
 * A section's name as Settings shows it: on the engine, the section that stands in the Gateway's
 * place is the machines the bots live on, named Machines, Accounts is Subscriptions, and Usage is
 * Your plan.
 */
export const sectionNameOn = (engine: boolean, id: SettingsSection, name: string) =>
  !engine
    ? name
    : id === "gateway"
      ? MACHINES_WORDS.name
      : id === "accounts"
        ? RUNS_ON_WORDS.section
        : id === "usage"
          ? PLAN_SECTION
          : name;

/**
 * The sections in the order Settings lists them: on the engine, the plans first, and what the bots
 * do without asking after the subscriptions.
 */
export const sectionsOn = (engine: boolean): Array<[SettingsSection, string, string]> =>
  engine
    ? [...SETTINGS_SECTIONS]
        .sort((a, b) => Number(b[0] === "usage") - Number(a[0] === "usage"))
        .flatMap<[SettingsSection, string, string]>((each) =>
          each[0] === "accounts" ? [each, ["allowed", ALLOWED_LABEL, ""]] : [each],
        )
    : SETTINGS_SECTIONS;
