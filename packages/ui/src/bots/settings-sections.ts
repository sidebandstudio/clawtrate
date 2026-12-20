// The sections of a bot's settings, in order, for any screen: the Mac's Settings page and the
// iPhone's bot profile. Plain text, no React and no DOM, so the phone takes them too.

export const BOT_SETTINGS_SECTIONS = [
  "Instructions",
  "Memory",
  "Permissions",
  "Model",
  "Notifications",
  "Routines",
] as const;

export type BotSettingsSection = (typeof BOT_SETTINGS_SECTIONS)[number];

/** The rows under Instructions: the bot's AGENTS.md and SOUL.md, by what they are. */
export const HOW_IT_WORKS = "How it works";
export const PERSONALITY = "Personality";

/** The short group after the sections, for what is changed less often. */
export const MORE_GROUP = "More";

/** The group after More, before Manage: the bot's own skills and its agent program's. */
export const SKILLS_GROUP = "Skills";
