// The ready-made bots first setup offers beside the person's first bot (#1879). Each is made as
// New bot makes one: its name, its picture and its job, saved where New bot saves one
// (`bot-job.ts`). None is sent a first message, so nothing runs until it is opened.

import type { AvatarChoice } from "./avatar.ts";

export type StarterBotId = "scout" | "sol" | "patch" | "keeper";

export type StarterBot = {
  id: StarterBotId;
  name: string;
  /** What its row says it does, in one line. */
  line: string;
  /** The job it is made with: already clean (`cleanJob` keeps it as it is) and within the limit. */
  job: string;
  picture: AvatarChoice;
};

export const STARTER_BOTS: readonly StarterBot[] = [
  {
    id: "scout",
    name: "Scout",
    line: "Researches questions and answers with sources",
    job: "Research the questions I ask. Find good sources, read them, and answer with a short summary and links to the sources you used. Say when sources disagree or when you aren't sure. Keep notes on what you found in your memory, so you can build on them next time.",
    picture: { family: "clawling", body: "tall", eyes: "splayed", claws: "even", color: "sky" },
  },
  {
    id: "sol",
    name: "Sol",
    line: "Runs a morning brief and the check-ins you set up",
    job: "Run my routines. Each morning, give me a short brief of the day ahead. Run the check-ins I set up with you. Keep each report short, and start with anything that needs me to act or decide.",
    picture: { family: "lantern", body: "round", lure: "hook", eyes: "two", color: "yellow" },
  },
  {
    id: "patch",
    name: "Patch",
    line: "Helps with code, and hands bigger work to T3 Code",
    job: "Help me with code. Read repositories, explain how they work, and write and review changes. When T3 Code is turned on, hand bigger coding work to T3 Code, follow it, and report back what it did.",
    picture: { family: "shellfolk", shell: "turret", color: "violet" },
  },
  {
    id: "keeper",
    name: "Keeper",
    line: "Watches this computer’s disks, logs and backups",
    job: "Look after this computer's health: disk space, logs, backups and updates. Tell me about problems in plain words, with what you found. Ask me before you change, delete or install anything.",
    picture: { family: "clawling", body: "round", eyes: "pair", claws: "big", color: "green" },
  },
];
