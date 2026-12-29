// A bot's skills on the fixture's engine (#3651), kept in memory as the engine keeps them in a
// bot's folder: each bot starts with none of its own and an agent that has reported none. Add,
// save, remove and Undo act on that copy; Remove keeps the skill to put back, never deleting it.
//
// Settings › Skills (#4321), with an engine that keeps the skills bots share:
//   &skills=shared   two shared ones, one of them changed by a bot, and what each bot has of its own
//   &skills=removal  two shared copies that could not be removed, one after Off and one after Delete
//   &skills=left     as shared, with one that didn't reach two of its bots, each saying why
//   &skills=waiting  as shared, with bots' own skills that wait in their archives, each saying why
//   &skills=own      only the bots' own
//   &skills=none     no skill at all
import type {
  BotSkillRead,
  BridgeCommand,
  SharedSkillRead,
  SkillFiles,
  SkillLibrary,
  SkillStanding,
  WaitingSkill,
} from "@clawtrate/core";
import { joinSkill, splitSkill } from "@clawtrate/engine/skill-file";

type Kept = { text: string; hash: string };
/** A skill several bots follow, with how each stands with it. */
type Shared = {
  name: string;
  now: Kept;
  /** Its scripts, by path. */
  files: Record<string, string>;
  bots: Map<string, SkillStanding>;
  /** What a bot changed for itself. */
  copies: Map<string, { now: Kept; files: Record<string, string> }>;
};
type SkillCommand = Extract<
  BridgeCommand,
  {
    type:
      | "listBotSkills"
      | "listUnusedSkills"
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
      | "readSkillFiles"
      | "shareSkill"
      | "saveSharedSkill"
      | "switchSharedSkill"
      | "shareBotsChange"
      | "undoSharedSkill"
      | "deleteSharedSkill"
      | "restoreSharedSkill";
  }
>;

export const SKILL_COMMANDS: readonly string[] = [
  "listBotSkills",
  "listUnusedSkills",
  "readBotSkill",
  "addBotSkill",
  "saveBotSkill",
  "removeBotSkill",
  "restoreBotSkill",
] satisfies SkillCommand["type"][];

export const LIBRARY_COMMANDS: readonly string[] = [
  "listSharedSkills",
  "readSharedSkill",
  "readSkillFiles",
  "shareSkill",
  "saveSharedSkill",
  "switchSharedSkill",
  "shareBotsChange",
  "undoSharedSkill",
  "deleteSharedSkill",
  "restoreSharedSkill",
] satisfies LibraryCommand["type"][];

export type SkillsParam = "shared" | "left" | "waiting" | "own" | "none" | "removal";
export const skillsParam = (params: URLSearchParams): SkillsParam | null => {
  const value = params.get("skills");
  return value === "removal" ||
    value === "shared" ||
    value === "left" ||
    value === "waiting" ||
    value === "own" ||
    value === "none"
    ? value
    : null;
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
const CONVERT = `import csv

RATES = {"EUR": 1.0, "GBP": 1.17}

for row in csv.reader(open("costs.csv")):
    print(row[0], float(row[1]) * RATES[row[2]])
`;
/** How Marlow changed its own: a step, the words of another, and the script. */
const MARLOWS_COSTS = TRIP_COSTS.replace(
  "2. Put each cost",
  "2. Ask about a receipt you can't read. Never guess.\n3. Put each cost",
)
  .replace("3. Run", "4. Run")
  .replace("and why.", "and why, in one line each.");
const MARLOWS_CONVERT = CONVERT.replace('"GBP": 1.17', '"GBP": 1.17, "CHF": 1.06');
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

/** The engine's longest sentence for why a skill didn't reach a bot. */
const LEFT_LONGEST =
  "Clawtrate can't write to this bot's skills folder, so this skill isn't up to date there. The next run tries again.";
const LEFT_OWN =
  "This bot has its own skill with this name. Rename or remove it to get the shared one.";

const OWN_KEPT = "The bot's own skill is still in its archive";
/** With `waiting`: after Off with a newer one made meanwhile, after a rename, and after Delete. */
const WAITING: readonly WaitingSkill[] = [
  {
    ...{ botId: "otto", skillId: "tide-table", name: "tide-table", unseenBy: "codex" },
    why: `${OWN_KEPT}, because something else is at skills/tide-table and at .agents/skills/tide-table in the bot's folder. Move or delete them, and the bot's next run puts the skill back.`,
  },
  {
    ...{ botId: "marlow", skillId: "trip-costs", name: "holiday-costs" },
    why: `${OWN_KEPT}. The bot's next run tries to put it back.`,
  },
  {
    ...{ botId: "otto", skillId: "harbor-guide", name: "harbor-guide" },
    why: `${OWN_KEPT}, because Clawtrate can't check .claude/skills in the bot's folder. It may be a file, a link, or a folder that can't be opened. The bot's next run tries again.`,
  },
];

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
  const deleted = new Map<string, Shared>();
  /** The skills shared here so far: each gets an id of its own, also under a deleted one's name. */
  let made = 0;
  const written = (name: string, description: string, text: string) =>
    kept(joinSkill("", name, { description, body: text }));
  if (param !== null && param !== "none" && param !== "removal")
    for (const [botId, skills] of Object.entries(OWN))
      for (const [name, ...rest] of skills) of(botId).own.set(name, written(name, ...rest));
  const standing = (botId: string, more: Partial<SkillStanding> = {}): [string, SkillStanding] => [
    botId,
    { botId, on: true, current: true, changed: false, ...more },
  ];
  if (param === "shared" || param === "left" || param === "waiting") {
    const left = param === "left" ? { left: LEFT_LONGEST } : {};
    shared.set("trip-costs", {
      name: "trip-costs",
      now: written("trip-costs", "Adds up what a trip cost, from its receipts", TRIP_COSTS),
      files: { "scripts/convert.py": CONVERT },
      bots: new Map([standing("clawtrate-main-bot"), standing("marlow", { changed: true })]),
      copies: new Map([
        [
          "marlow",
          {
            now: written("trip-costs", "Adds up what a trip cost, from receipts", MARLOWS_COSTS),
            files: { "scripts/convert.py": MARLOWS_CONVERT },
          },
        ],
      ]),
    });
    shared.set("tide-table", {
      name: "tide-table",
      now: written("tide-table", "Reads the tide table of a harbor", "Ask which harbor."),
      files: {},
      bots: new Map([
        standing("otto", { ...(param === "left" && { current: false, ...left }) }),
        standing("quartermaster", { current: false, ...left }),
      ]),
      copies: new Map(),
    });
    // One whose name a bot has a skill of its own by.
    if (param === "left")
      shared.set("backup-check", {
        name: "backup-check",
        now: written("backup-check", "Checks last night's backup", "Look at its log."),
        files: {},
        bots: new Map([standing("otto", { current: false, left: LEFT_OWN })]),
        copies: new Map(),
      });
  }
  if (param === "waiting") {
    of("otto").own.set("tide-table", written("tide-table", "Reads the tides", "Ask for the day."));
    shared.get("tide-table")!.bots.delete("otto");
    const now = written("harbor-guide", "What each harbor has", "Ask which harbor.");
    deleted.set("harbor-guide", {
      ...{ name: "harbor-guide", now, files: {}, copies: new Map() },
      bots: new Map([standing("otto", { on: false })]),
    });
  }
  if (param === "removal") {
    for (const [name, list, left] of [
      [
        "tide-table",
        shared,
        "Clawtrate couldn't remove this skill from the bot's folder, so the bot can still use it. The next run tries again.",
      ],
      [
        "trip-costs",
        deleted,
        "Clawtrate couldn't remove this skill from the bot's folder, so the bot may still be able to use it. The next run tries again.",
      ],
    ] as const) {
      const now =
        name === "tide-table"
          ? written(name, "Reads the tide table of a harbor", "Ask which harbor.")
          : written(name, "Adds up what a trip cost", TRIP_COSTS);
      list.set(name, {
        name,
        now,
        files: {},
        copies: new Map(),
        bots: new Map([standing("otto", { on: false, left })]),
      });
      of("otto").own.set(name, now);
    }
  }
  /** What each change an Undo can take back was before it, by what the Undo names. */
  const before = new Map<string, () => void>();
  const undoable = (id: string, what: string) => {
    const was = shared.get(id);
    const copy = was && { ...was, bots: new Map(was.bots), copies: new Map(was.copies) };
    const own = [...bots].map(([botId, bot]) => [botId, new Map(bot.own)] as const);
    before.set(`${id} ${what}`, () => {
      if (copy) shared.set(id, copy);
      else shared.delete(id);
      for (const [botId, had] of own) of(botId).own = had;
    });
  };
  /** As the engine: refused for a bot with another of its own by that name, unless it gives way. */
  const turnOn = (id: string, skill: Shared, botId: string, archiveOwn = false) => {
    const its = of(botId).own.get(skill.name);
    if (archiveOwn || its?.hash === skill.now.hash) {
      of(botId).own.delete(skill.name);
      skill.copies.delete(botId);
    } else if (its) {
      const has = `already has its own skill named ${skill.name}`;
      throw Object.assign(
        new Error(`${nameOf(botId)} ${has}. A bot can have only one skill of that name.`),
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
                ...Object.keys(files).map((path) => ({ path, executable: true })),
              ],
              bots: [...on.values()],
            }),
          ),
          own: [...bots].flatMap(([botId, { own }]) =>
            (nameOf(botId) === undefined || param === "removal" ? [] : [...own]).map(
              ([name, { text, hash }]) => ({
                botId,
                name,
                editable: true,
                description: splitSkill(text).description,
                hash,
              }),
            ),
          ),
          deleted: [...deleted].map(([id, { name, bots: on }]) => ({
            ...{ id, name, wasOn: [...on.keys()] },
            ...(param === "removal" && { bots: [...on.values()] }),
          })),
          ...(param === "waiting" && { waiting: [...WAITING] }),
        } satisfies SkillLibrary;
      case "readSharedSkill": {
        const { text, hash } = sharedOf(command.skillId).now;
        const { description, body } = splitSkill(text);
        return { versionId: hash, description, text: body } satisfies SharedSkillRead;
      }
      case "readSkillFiles": {
        const { of: place } = command;
        const from =
          "name" in place
            ? { now: of(place.botId).own.get(place.name), files: {} }
            : "botId" in place
              ? sharedOf(place.skillId).copies.get(place.botId)
              : sharedOf(place.skillId);
        if (!from?.now) throw new Error("That bot has no such skill.");
        const { description, body } = splitSkill(from.now.text);
        const head = from.now.text.slice(0, from.now.text.length - body.length);
        const files = Object.entries<string>(from.files).map(([path, text]) => ({
          ...{ path, text, executable: true, hash: kept(text).hash },
        }));
        return {
          hash: kept([from.now.hash, ...files.map((file) => file.hash)].join()).hash,
          main: { description, text: body, rest: "", head, executable: false },
          files,
        } satisfies SkillFiles;
      }
      case "shareSkill": {
        const { name, from, botIds, archiveOwn } = command;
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
        const skill: Shared = {
          ...{ name, now: text, files: {}, bots: new Map(), copies: new Map() },
        };
        const skillId = `${name}-${(made += 1)}`;
        undoable(skillId, "share");
        for (const botId of botIds) turnOn(skillId, skill, botId, archiveOwn);
        if ("botId" in from) {
          of(from.botId).own.delete(name);
          skill.bots.set(...standing(from.botId));
        }
        shared.set(skillId, skill);
        return { skillId, versionId: text.hash };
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
        const { skillId, botId, on, archiveOwn } = command;
        undoable(skillId, botId);
        if (on) turnOn(skillId, skill, botId, archiveOwn);
        else skill.bots.delete(botId);
        return;
      }
      case "shareBotsChange": {
        const { skillId, botId } = command;
        const skill = sharedOf(skillId);
        const copy = skill.copies.get(botId);
        if (!copy) throw new Error("That bot has no such skill.");
        undoable(skillId, copy.now.hash);
        const next = { ...skill, ...copy, bots: new Map(skill.bots), copies: new Map() };
        for (const [id, each] of next.bots) next.bots.set(id, { ...each, current: false });
        next.bots.set(...standing(botId));
        shared.set(skillId, next);
        return { versionId: copy.now.hash };
      }
      case "deleteSharedSkill":
        deleted.set(command.skillId, sharedOf(command.skillId));
        shared.delete(command.skillId);
        return;
      case "restoreSharedSkill": {
        const skill = deleted.get(command.skillId);
        if (!skill) return;
        shared.set(command.skillId, skill);
        deleted.delete(command.skillId);
        return;
      }
      case "undoSharedSkill": {
        const { skillId, what } = command;
        const named = what === "share" ? what : "botId" in what ? what.botId : what.versionId;
        before.get(`${skillId} ${named}`)?.();
        return;
      }
    }
  };
  const run = async (command: SkillCommand) => {
    const bot = of(command.botId);
    const taken = (name: string) =>
      [...bot.own.keys()].some((each) => each.toLowerCase() === name.toLowerCase());
    switch (command.type) {
      case "listBotSkills": {
        const listed =
          param === "removal" ? [...shared.values(), ...deleted.values()] : [...shared.values()];
        const missed = listed.flatMap(({ name, bots: on }) => {
          const why = on.get(command.botId)?.left;
          return why === undefined ? [] : [{ name, why }];
        });
        return {
          own: [...bot.own.keys()].map((name) => ({
            name,
            editable: true,
            ...(param === "removal" &&
              missed.some((each) => each.name === name) && { shared: true as const }),
          })),
          agent: [],
          ...(missed.length > 0 && { left: missed }),
          ...(param === "waiting" && {
            waiting: WAITING.filter(({ botId }) => botId === command.botId),
          }),
        };
      }
      case "listUnusedSkills":
        return { names: [] };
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
