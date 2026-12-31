import { createContext } from "react";
import { ALLOWED_LABEL } from "./bots/rule-words.ts";
import { MACHINES_WORDS } from "./setup/machine-words.ts";
import { ACCESS_WORDS } from "./connections/words.ts";
import { PEOPLE_NAME } from "./settings/people-words.ts";

/**
 * Where the shell puts Settings: its list in the rail, in place of the bots, and its section in the
 * main pane, over the chat. `onPane` tells the shell which of the two a one-pane window shows.
 */
export type SettingsSlots = {
  nav: HTMLElement | null;
  pane: HTMLElement | null;
  onPane: (pane: "nav" | "section") => void;
  /** Opens search, where the shell has it. */
  openSearch?: (() => void) | undefined;
};
export const SettingsSlotsContext = createContext<SettingsSlots | null>(null);

/** This app's names for the engine's pages of subscriptions and of the plans. */
export const PROVIDERS_NAME = "Providers";
export const USAGE_NAME = "Usage";
export const COMPUTER_USE_TITLE = "Computer use";
export const TEAMS_NAME = "Bot teams";
/** What a bot team's page calls the way its bots' answers reach the person. */
export const TEAM_ROUTE_NAME = "Messages";
export const SKILLS_TITLE = "Skills";
export const CLAWTRATE_HELP = {
  title: "Clawtrate Help",
  link: "Read the guide",
  row: "clawtrate-help",
} as const;

export type SettingsSection =
  | "accounts"
  /** On an engine whose people this device may read: who uses its bots. */
  | "people"
  /** On the engine, to its owner once a Google account is connected: what each bot may do there. */
  | "access"
  /** On an engine that keeps bot teams: the teams, and who does what in each. */
  | "teams"
  /** On the engine: what each bot does without asking. */
  | "allowed"
  /** On this Mac's own engine, or one that lets its bots use its Mac: which bots may. */
  | "computer-use"
  | "general"
  | "appearance"
  /** Where this device has notifications to set. */
  | "notifications"
  /** Where this device has Dictate to turn on, or can hold a call. */
  | "voice"
  | "usage"
  /** On an engine that keeps the skills bots share. */
  | "skills"
  | "gateway"
  | "updates"
  | "advanced";

/** The sections Settings registers, each with the line search shows for it. */
export const SETTINGS_SECTIONS: Array<[SettingsSection, string, string]> = [
  ["accounts", "Accounts", "Provider accounts the bots run on, and the default model"],
  ["usage", "Usage", "Tokens, cost and warning budgets"],
  ["gateway", "Gateway", "Device access requests"],
  ["general", "General", "Long replies"],
  ["appearance", "Appearance", "Themes, light and dark, and your messages' color"],
  ["notifications", "Notifications", "Notifications on this device, and quiet hours"],
  ["voice", "Voice", "Dictate a message instead of typing it"],
  ["updates", "Updates", "Clawtrate's own updates, and OpenClaw's on the gateway"],
  ["advanced", "Advanced", "Thinking, commands, credits and licenses"],
];

/** Settings' list: four headed groups, each with its sections in order. */
export const SETTINGS_GROUPS: ReadonlyArray<[string, readonly SettingsSection[]]> = [
  ["Preferences", ["general", "appearance", "notifications", "voice"]],
  ["Bots", ["accounts", "usage", "teams", "skills"]],
  ["Access", ["people", "access", "computer-use", "allowed"]],
  ["System", ["gateway", "updates", "advanced"]],
];

/** The pages that have something in them only on some devices or engines. */
export type SettingsShown = {
  /** The engine lets this device read who uses it. */
  people: boolean;
  access: boolean;
  computerUse: boolean;
  teams: boolean;
  skills: boolean;
  notifications: boolean;
  voice: boolean;
  /** Voice has the voice and speed of spoken replies: this device can hold a call. */
  replies?: boolean;
  /** Voice has its Language row: there is another language to pick. */
  languages?: boolean;
  /** Voice offers speech services with the person's own key. */
  services?: boolean;
  /** What the bots used, and what is allowed without asking: listed unless false (`runsBots`). */
  runsBots?: boolean;
  /** Computers has the way to connect a phone: found unless false (`runsComputer`). */
  phones?: boolean;
};

/**
 * A section's name as Settings shows it: on the engine, the section that stands in the Gateway's
 * place is the computers the bots live on, Accounts is Providers, and App access is Connections.
 */
export const sectionNameOn = (engine: boolean, id: SettingsSection, name: string) =>
  !engine
    ? name
    : id === "gateway"
      ? MACHINES_WORDS.name
      : id === "accounts"
        ? PROVIDERS_NAME
        : id === "usage"
          ? USAGE_NAME
          : name;

/** One section's entry: its name and its line, as registered. */
const entryOf = (id: SettingsSection): [SettingsSection, string, string] =>
  id === "allowed"
    ? ["allowed", ALLOWED_LABEL, ""]
    : id === "people"
      ? ["people", PEOPLE_NAME, ""]
      : id === "access"
        ? ["access", ACCESS_WORDS.section, ""]
        : id === "computer-use"
          ? ["computer-use", COMPUTER_USE_TITLE, ""]
          : id === "teams"
            ? ["teams", TEAMS_NAME, ""]
            : id === "skills"
              ? ["skills", SKILLS_TITLE, ""]
              : SETTINGS_SECTIONS.find(([each]) => each === id)!;

/**
 * Settings' groups as listed here: a page with nothing in it here isn't listed, nor is a group
 * left empty. With a team, what the bots used and what is allowed without asking are listed for who
 * runs them. What the bots do without asking, Connections, Computer use and Skills are the
 * engine's.
 */
export function settingsGroupsOn(
  engine: boolean,
  shown: SettingsShown,
): Array<[string, Array<[SettingsSection, string, string]>]> {
  const listed = (id: SettingsSection) =>
    id === "people"
      ? engine && shown.people
      : id === "access"
        ? engine && shown.access
        : id === "computer-use"
          ? engine && shown.computerUse
          : id === "teams"
            ? engine && shown.teams
            : id === "skills"
              ? engine && shown.skills
              : id === "allowed"
                ? engine && shown.runsBots !== false
                : id === "usage"
                  ? shown.runsBots !== false
                  : id === "notifications" || id === "voice"
                    ? shown[id]
                    : true;
  return SETTINGS_GROUPS.flatMap<[string, Array<[SettingsSection, string, string]>]>(
    ([group, ids]) => {
      const entries = ids.filter(listed).map(entryOf);
      return entries.length > 0 ? [[group, entries]] : [];
    },
  );
}

/** The sections in the order Settings lists them. */
export const sectionsOn = (
  engine: boolean,
  shown: SettingsShown,
): Array<[SettingsSection, string, string]> =>
  settingsGroupsOn(engine, shown).flatMap(([, entries]) => entries);
