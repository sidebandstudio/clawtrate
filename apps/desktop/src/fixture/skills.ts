// A bot's skills on the fixture's engine (#3651), kept in memory as the engine keeps them in a
// bot's folder: each bot starts with none of its own and an agent that has reported none. Add,
// save, remove and Undo act on that copy; Remove keeps the skill to put back, never deleting it.
//
// Settings › Skills (#4321), with an engine that keeps the skills bots share:
//   &skills=shared   two shared ones, one of them changed by a bot, and what each bot has of its own
//   &skills=own      only the bots' own
//   &skills=none     no skill at all
import type {
  BotSkillRead,
  BridgeCommand,
  SharedSkillRead,
  SkillLibrary,
  SkillStanding,
} from "@clawtrate/core";
import { joinSkill, splitSkill } from "@clawtrate/engine/skill-file";

type Kept = { text: string; hash: string };
/** A skill several bots follow, with how each stands with it. */
type Shared = {
  name: string;
  now: Kept;
  files: string[];
  bots: Map<string, SkillStanding>;
};
type SkillCommand = Extract<
  BridgeCommand,
  {
    type:
      | "listBotSkills"
      | "readBotSkill"
      | "addBotSkill"
      | "saveBotSkill"
      | "removeBotSkill"
      | "restoreBotSkill";
  }
>;
type LibraryCommand = Extract<
  BridgeCommand,
  {
    type:
      | "listSharedSkills"
      | "readSharedSkill"
      | "shareSkill"
      | "saveSharedSkill"
      | "switchSharedSkill";
  }
>;

export const SKILL_COMMANDS: readonly string[] = [
  "listBotSkills",
  "readBotSkill",
  "addBotSkill",
  "saveBotSkill",
  "removeBotSkill",
  "restoreBotSkill",
] satisfies SkillCommand["type"][];

export const LIBRARY_COMMANDS: readonly string[] = [
  "listSharedSkills",
  "readSharedSkill",
  "shareSkill",
  "saveSharedSkill",
  "switchSharedSkill",
] satisfies LibraryCommand["type"][];

export type SkillsParam = "shared" | "own" | "none";
export const skillsParam = (params: URLSearchParams): SkillsParam | null => {
  const value = params.get("skills");
  return value === "shared" || value === "own" || value === "none" ? value : null;
};

const TRIP_COSTS = `# Trip costs

1. Read every receipt in the trip's folder.
2. Put each cost in the table below, in the currency it was paid in.
3. Run \`scripts/convert.py\` for the totals.

| Kind | Goes under |
| --- | --- |
| Train, bus, ferry | Getting there |
| Room | Staying |

Say what you left out, and why.`;
const PACKING = "Look up the weather first. List what to take by day, and leave out what is there.";

/** What each bot has of its own: name, description and instructions. */
const OWN: Record<string, [string, string, string][]> = {
  "clawtrate-main-bot": [["packing-list", "What to pack for a trip", PACKING]],
  marlow: [
    ["weekly-note", "The week in five lines", "Five lines, one thought each. No headings."],
    ["proofread", "Reads a text once more before it goes out", "Read it aloud. Fix, then list."],
  ],
  otto: [
    ["backup-check", "Checks last night's backup", "Open the log and compare the sizes."],
    ["disk-report", "Says what fills the disk", "List the ten largest folders."],
  ],
  pip: [
    ["packing-list", "What to pack for a trip", PACKING],
    ["trip-costs", "Adds up a trip", "Add the numbers up and round to whole euros."],
    ["seat-map", "Picks seats on a train", "Two seats, facing forward, near a door."],
  ],
  quartermaster: [
    ["weekly-note", "What the family has on this week", "Start with who is away, and when."],
    ["birthday-list", "Birthdays in the next month", "Read the calendar, a month ahead."],
  ],
};

const hashOf = (text: string) => [...text].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 7);

export function skillCommands(
  now: () => number,
  param: SkillsParam | null = null,
  nameOf: (botId: string) => string | undefined = String,
) {
  const bots = new Map<string, { own: Map<string, Kept>; archive: Map<string, [string, Kept]> }>();
  const of = (botId: string) => {
    let bot = bots.get(botId);
    if (!bot) bots.set(botId, (bot = { own: new Map(), archive: new Map() }));
    return bot;
  };
  const kept = (text: string): Kept => ({
    text,
    hash: hashOf(text).toString(16).padStart(64, "0"),
  });
  const shared = new Map<string, Shared>();
  const written = (name: string, description: string, text: string) =>
    kept(joinSkill("", name, { description, body: text }));
  if (param === "shared" || param === "own")
    for (const [botId, skills] of Object.entries(OWN))
      for (const [name, ...rest] of skills) of(botId).own.set(name, written(name, ...rest));
  const standing = (botId: string, more: Partial<SkillStanding> = {}): [string, SkillStanding] => [
    botId,
    { botId, on: true, current: true, changed: false, ...more },
  ];
  if (param === "shared") {
    shared.set("trip-costs", {
      name: "trip-costs",
      now: written("trip-costs", "Adds up what a trip cost, from its receipts", TRIP_COSTS),
      files: ["scripts/convert.py"],
      bots: new Map([standing("clawtrate-main-bot"), standing("marlow", { changed: true })]),
    });
    shared.set("tide-table", {
      name: "tide-table",
      now: written("tide-table", "Reads the tide table of a harbor", "Ask which harbor."),
      files: [],
      bots: new Map([standing("otto"), standing("quartermaster", { current: false })]),
    });
  }
  /** As the engine: refused for a bot with its own of the name. */
  const turnOn = (id: string, skill: Shared, botId: string) => {
    if (of(botId).own.has(skill.name)) {
      const its = `already has its own skill named ${skill.name}`;
      throw Object.assign(
        new Error(`${nameOf(botId)} ${its}. A bot can have only one skill of that name.`),
        { kind: "own-skill" },
      );
    }
    skill.bots.set(...standing(botId, { current: false }));
    shared.set(id, skill);
  };
  const sharedOf = (id: string) => {
    const skill = shared.get(id);
    if (!skill) throw new Error("There is no such skill.");
    return skill;
  };
  const library = async (command: LibraryCommand) => {
    switch (command.type) {
      case "listSharedSkills":
        return {
          shared: [...shared].map(
            ([
              id,
              {
                name,
                now: { text, hash },
                files,
                bots: on,
              },
            ]) => ({
              id,
              name,
              description: splitSkill(text).description,
              versionId: hash,
              hash,
              files: [
                { path: "SKILL.md", executable: false },
                ...files.map((path) => ({ path, executable: true })),
              ],
              bots: [...on.values()],
            }),
          ),
          own: [...bots].flatMap(([botId, { own }]) =>
            (nameOf(botId) === undefined ? [] : [...own]).map(([name, { text, hash }]) => ({
              botId,
              name,
              editable: true,
              description: splitSkill(text).description,
              hash,
            })),
          ),
        } satisfies SkillLibrary;
      case "readSharedSkill": {
        const { text, hash } = sharedOf(command.skillId).now;
        const { description, body } = splitSkill(text);
        return { versionId: hash, description, text: body } satisfies SharedSkillRead;
      }
      case "shareSkill": {
        const { name, from, botIds } = command;
        const its = "botId" in from ? of(from.botId).own.get(name) : undefined;
        if ("botId" in from && !its) throw new Error("That bot has no such skill.");
        const text =
          its ??
          written(
            name,
            ...("description" in from
              ? ([from.description, from.text] as const)
              : (["", ""] as const)),
          );
        const skill: Shared = { name, now: text, files: [], bots: new Map() };
        for (const botId of botIds) turnOn(name, skill, botId);
        if ("botId" in from) {
          of(from.botId).own.delete(name);
          skill.bots.set(...standing(from.botId));
        }
        shared.set(name, skill);
        return { skillId: name, versionId: text.hash };
      }
      case "saveSharedSkill": {
        const skill = sharedOf(command.skillId);
        if (skill.now.hash !== command.versionId)
          throw new Error("This skill changed since you opened it.");
        const { description, text } = command;
        skill.now = kept(joinSkill(skill.now.text, skill.name, { description, body: text }));
        for (const each of skill.bots.values()) each.current = false;
        return { versionId: skill.now.hash };
      }
      case "switchSharedSkill": {
        const skill = sharedOf(command.skillId);
        if (command.on) turnOn(command.skillId, skill, command.botId);
        else skill.bots.delete(command.botId);
        return;
      }
    }
  };
  const run = async (command: SkillCommand) => {
    const bot = of(command.botId);
    const taken = (name: string) =>
      [...bot.own.keys()].some((each) => each.toLowerCase() === name.toLowerCase());
    switch (command.type) {
      case "listBotSkills":
        return {
          own: [...bot.own.keys()].map((name) => ({ name, editable: true })),
          agent: [],
        };
      case "readBotSkill": {
        const skill = bot.own.get(command.name);
        if (!skill) throw new Error("That bot has no such skill.");
        const { description, body } = splitSkill(skill.text);
        const { hash } = skill;
        return {
          name: command.name,
          description,
          text: body,
          hash,
          editable: true,
        } satisfies BotSkillRead;
      }
      case "addBotSkill": {
        if (taken(command.name))
          throw new Error(
            `This bot already has a skill named ${command.name}. Choose another name.`,
          );
        const { name, description, text } = command;
        bot.own.set(name, kept(joinSkill("", name, { description, body: text })));
        return;
      }
      case "saveBotSkill": {
        const skill = bot.own.get(command.name);
        if (skill?.hash !== command.hash) throw new Error("This file changed since it was read.");
        const { name, description, text } = command;
        bot.own.set(name, kept(joinSkill(skill.text, name, { description, body: text })));
        return;
      }
      case "removeBotSkill": {
        const skill = bot.own.get(command.name);
        if (!skill) throw new Error("That bot has no such skill in its skills folder.");
        const archived = `${command.name}-${now()}`;
        bot.archive.set(archived, [command.name, skill]);
        bot.own.delete(command.name);
        return { archived };
      }
      case "restoreBotSkill": {
        const entry = bot.archive.get(command.archived);
        if (!entry) throw new Error("That skill is no longer in the bot's archive.");
        bot.own.set(...entry);
        bot.archive.delete(command.archived);
        return;
      }
    }
  };
  return { run, library };
}
