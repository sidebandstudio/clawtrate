// The ready-made bots first setup offers beside the person's first bot (#1879). Each is made as
// New bot makes one: its name, its picture and its job, saved where New bot saves one
// (`bot-job.ts`). None is sent a first message, so nothing runs until it is opened.

import type { AvatarChoice } from "./avatar.ts";

export type StarterBotId = "scout" | "sol" | "patch" | "keeper";

export type StarterBot = {
  id: StarterBotId;
  name: string;
  /**
   * What the person can ask it for, in one line. It promises nothing the gateway hasn't shown this
   * bot can do: its tools and its machine are the gateway's.
   */
  line: string;
  /** The job it is made with: already clean (`cleanJob` keeps it as it is) and within the limit. */
  job: string;
  /**
   * Never a Clawling, the creature a bot nobody chose a picture for is drawn as (`defaultAvatar`),
   * so a starter never looks like the first bot beside it in the list.
   */
  picture: AvatarChoice;
};

/**
 * What a bot's empty main conversation says when its job is still a starter's own: that starter's
 * line, with the bot's name for "it". A job that isn't a starter's gives null, whatever the name.
 */
export function starterAsk(job: string, name: string): string | null {
  const starter = STARTER_BOTS.find((each) => each.job === job);
  // A function, so a `$` in the name is never read as a replacement pattern.
  return starter ? `${starter.line.replace(/^Ask it\b/, () => `Ask ${name}`)}.` : null;
}

export const STARTER_BOTS: readonly StarterBot[] = [
  {
    id: "scout",
    name: "Scout",
    line: "Ask it to research a question and cite its sources",
    job: "Research the questions I ask. Find good sources, read them, and answer with a short summary and links to the sources you used. Say when sources disagree or when you aren't sure. Keep notes on what you found in your memory, so you can build on them next time.",
    picture: { family: "lantern", body: "oval", lure: "reach", eyes: "one", color: "sky" },
  },
  {
    id: "sol",
    name: "Sol",
    line: "Ask it for a morning brief and regular check-ins",
    job: "Run my routines. Each morning, give me a short brief of the day ahead. Run the check-ins I set up with you. Keep each report short, and start with anything that needs me to act or decide.",
    picture: { family: "lantern", body: "round", lure: "hook", eyes: "two", color: "yellow" },
  },
  {
    id: "patch",
    name: "Patch",
    line: "Ask it to explain code and write or review changes",
    job: "Help me with code. Read repositories, explain how they work, and write and review changes. If you have T3 Code's tools, you can hand bigger coding work to T3 Code, follow it, and report back what it did.",
    picture: { family: "shellfolk", shell: "turret", color: "violet" },
  },
  {
    id: "keeper",
    name: "Keeper",
    line: "Ask it about its computer’s disks, logs and backups",
    job: "Look after the health of the machine you run on: disk space, logs, backups and updates, as far as your tools let you check them. Tell me about problems in plain words, with what you found, and say what you couldn't check. Ask me before you change, delete or install anything.",
    picture: { family: "shellfolk", shell: "dome", color: "green" },
  },
];
