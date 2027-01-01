// The words of a line the engine wrote in a task (`engineLine`), for any screen: plain text, no
// React and no DOM, so the phone takes them too. A path is given apart, for the code face.
import { noDeviceMarkWords } from "@clawtrate/core";
import { nameInWords, type EngineLine, type LimitLowered, type RunsOnSide } from "@clawtrate/core";
import { askingTurnedOffWords } from "./cards/stop-asking-words.ts";
import { botMovedLine } from "@clawtrate/engine/ask-words";
import { subscriptionNameOf, type NamePlace } from "@clawtrate/engine/subscription-name";
import { botChangedWords } from "./bots/changed-words.ts";
import { blockedWords } from "./bots/rule-words.ts";
import { ENGINE_AGENT_NAMES, levelWord } from "./bots/words.ts";

/** A line's words: `path`, when it has one, goes between `before` and `after`. */
export type EngineLineWords = { before: string; path: string | null; after: string };

export function branchWords(line: Extract<EngineLine, { kind: "branched-from" }>) {
  const status =
    line.state === "gone"
      ? "That task was deleted."
      : line.state === "archived"
        ? "That task is archived."
        : line.state === "unlisted"
          ? "That task isn't available."
          : "";
  const earlier = line.earlier ? "Older messages weren't brought along." : "";
  const note = [status, earlier].filter(Boolean).join(" ");
  return {
    before: "Started from ",
    title: `“${line.title || "New task"}”`,
    after: note ? `. ${note}` : "",
  };
}

const plain = (text: string): EngineLineWords => ({ before: text, path: null, after: "" });

/** A product bots are brought over from, by its own name. */
export const PRODUCT_NAMES: Readonly<Record<"openclaw" | "hermes", string>> = {
  openclaw: "OpenClaw",
  hermes: "Hermes",
};

/** The programs a `tools-shadowed` line names, as a person knows them (`ENGINE_AGENT_NAMES`). */
const SHADOWING_PROGRAMS: Readonly<Record<string, string>> = {
  claude: "Claude Code",
  codex: "Codex",
};

/** What a `folder-settings-off` line names, as a person knows it; a newer engine's others are left out. */
const FOLDER_PARTS: Readonly<Record<string, string>> = {
  helpers: "helpers",
  commands: "commands",
  tools: "connected tools",
  plugins: "plugins",
};

/** "7 Dec" in the reader's own order. */
export const dayOf = (at: number): string =>
  new Date(at).toLocaleDateString(undefined, { month: "short", day: "numeric" });

/** The line where a conversation brought over ends, and what follows it. */
export const freshStartWords = (
  { product, at, goesOn }: Extract<EngineLine, { kind: "fresh-start" }>,
  bot: string,
) => ({
  title: `Brought over from ${PRODUCT_NAMES[product]} on ${dayOf(at)}`,
  line: goesOn
    ? `${bot} goes on from here, with its memory and the last messages above.`
    : `${bot} can read these messages when you ask.`,
});

/**
 * A learned skill's row, the same on every screen: what the bot did, what Undo is doing, or what it
 * did once the record says so.
 */
export function skillLineWords(
  line: Extract<EngineLine, { kind: "skill-learned" }>,
  working = false,
): string {
  const made = line.change === "made";
  const name = nameInWords(line.name);
  if (line.undone)
    return made ? `Archived the skill ${name}` : `Put back the earlier skill ${name}`;
  if (working) return `Undoing the skill ${name}…`;
  return made ? `Learned a skill: ${name}` : `Updated the skill ${name}`;
}

/**
 * What a line calls a subscription: of its agent, by the last part of its name as the line keeps
 * it, in its place in the sentence, and by its id where the line has one. `subscriptionNameOf` where
 * a screen gives none; the Mac gives its own (`programNames`).
 */
export type LineNames = (
  agent: string,
  name: string | null,
  place: NamePlace,
  id?: string,
) => string;

const sideName = (side: RunsOnSide, named: LineNames): string =>
  named(side.agent, side.subscription, "inside", side.subscriptionId);

/** What a bot runs on, as its line says it: "your ChatGPT plan", or "GPT-5 on your ChatGPT plan". */
function runsOnWords(side: RunsOnSide, named: LineNames): string {
  const where = sideName(side, named);
  return side.model === null ? where : `${side.model} on ${where}`;
}

type RoutineLine = Extract<EngineLine, { kind: "routine-changed" }>;

/** A routine's name as a line says it, in quotes, apart so a screen can isolate it. */
export type RoutineLineParts = { before: string; name: string; after: string };

/** A kind of schedule, as a routine's line says it runs. */
const ROUTINE_KIND_WORDS: Record<NonNullable<RoutineLine["kinds"]>["to"], string> = {
  once: "once",
  every: "at a set interval",
  days: "on set days each week",
  cron: "on a custom schedule",
};

/**
 * A bot's own change to its routine, the same on every screen: what the bot did, what Undo is
 * doing, or what it did once the record says so. `bot` is the task's bot's name. A change of its
 * schedule that changed its kind names both kinds.
 */
export function routineLineParts(
  line: RoutineLine,
  bot: string,
  working = false,
): RoutineLineParts {
  const at = (before: string, after: string) => ({ before, name: line.name, after });
  if (line.undone) {
    switch (line.change) {
      case "paused":
        return at("“", "” is on again.");
      case "resumed":
        return at("“", "” is paused again.");
      case "schedule":
        return at("“", "” runs as it did before.");
      case "message":
        return at("“", "” has its earlier message again.");
      case "removed":
        return at("“", "” is back.");
    }
  }
  if (working) return at("Putting back “", "”…");
  switch (line.change) {
    case "paused":
      return at(`${bot} paused the routine “`, "”.");
    case "resumed":
      return at(`${bot} resumed the routine “`, "”.");
    case "schedule": {
      const { kinds } = line;
      if (kinds === undefined) return at(`${bot} changed when the routine “`, "” runs.");
      const [to, from] = [ROUTINE_KIND_WORDS[kinds.to], ROUTINE_KIND_WORDS[kinds.from]];
      return at(`${bot} changed when the routine “`, `” runs: now ${to}, instead of ${from}.`);
    }
    case "message":
      return at(`${bot} changed the message of the routine “`, "”.");
    case "removed":
      return at(`${bot} removed the routine “`, "”.");
  }
}

/** The routine line's words whole. */
export const routineLineWords = (line: RoutineLine, bot: string, working = false): string => {
  const { before, name, after } = routineLineParts(line, bot, working);
  return `${before}${name}${after}`;
};

type SettingChanged = Extract<EngineLine, { kind: "bot-setting-changed" }>;

/**
 * A bot's change to its own settings, the same on every screen: what changed, what Undo is doing,
 * or what it did once the record says so. `bot` is the task's bot's name.
 */
export function settingLineWords(line: SettingChanged, bot: string, working = false): string {
  if (line.setting === "asking") {
    if (line.undone) return "Ask before changes is off again.";
    if (working) return "Turning Ask before changes off…";
    return `${bot} turned on Ask before changes.`;
  }
  const what = line.setting === "job" ? "job" : "instructions";
  // Once undone, a line says what is so now: a line never reads like a button.
  if (line.undone) return `${bot}'s earlier ${what} ${what === "job" ? "is" : "are"} back.`;
  if (working) return `Putting back ${bot}'s earlier ${what}…`;
  return `${bot} changed its ${what}.`;
}

/** A bot's own change to View only of its Mac, as `settingLineWords` says its other settings'. */
export function macViewOnlyLineWords(
  line: Extract<EngineLine, { kind: "mac-view-only" }>,
  bot: string,
  working = false,
): string {
  if (line.undone) return `${bot} is back to View and control in Computer use.`;
  if (working) return `Putting back View and control for ${bot}…`;
  return `${bot} changed itself to View only in Computer use.`;
}

/** The job a job line shows under its words, in quotes, with "…" when it was cut. */
export const settingJobWords = (line: SettingChanged): string | null =>
  line.setting === "job" && line.job !== undefined
    ? `“${line.job}${line.jobCut ? "…" : ""}”`
    : null;

/** A bot one suggested, in words alone: that nothing is made yet, or what was. */
export const suggestedBotWords = (line: Extract<EngineLine, { kind: "bot-proposed" }>): string =>
  line.receipt === null
    ? `Suggested a new bot: ${line.name}. It isn't made yet. You can make it in New bot.`
    : `Created ${line.receipt.name}.`;

type RunSettingChanged = Extract<EngineLine, { kind: "run-setting-changed" }>;

/**
 * A bot's change to how hard it thinks, or its fast mode turned off, the same on every screen: what
 * changed, what Undo is doing, or what it did once the record says so. The levels are the effort
 * menu's names (`levelWord`); `bot` is the task's bot's name.
 */
export function runSettingLineWords(line: RunSettingChanged, bot: string, working = false): string {
  if (line.setting === "fast") {
    if (line.undone) return "Fast mode is on again.";
    if (working) return "Turning fast mode back on…";
    return `${bot} turned off fast mode.`;
  }
  // None was set before, and its model offers no level to name now.
  if (line.undone && line.from === undefined) return `How hard ${bot} thinks is back as it was.`;
  const from = levelWord(line.from ?? null);
  if (line.undone) return `${bot} thinks at ${from} again.`;
  if (working) return `Putting back how hard ${bot} thinks…`;
  return `${bot} changed how hard it thinks from ${from} to ${levelWord(line.to ?? null)}.`;
}

/** A bot's own change to its daily or weekly limit, as `runSettingLineWords` says its effort's. */
export function limitLineWords(line: LimitLowered, bot: string, working = false): string {
  const { from, to } = line;
  if (line.kind === "week-limit-lowered") {
    const [was, now] = [from, to].map((each) => each?.toLocaleString("en-US"));
    const limit = `${bot}'s weekly limit`;
    if (line.undone)
      return was === undefined
        ? `${bot} has no weekly limit again.`
        : `${limit} is ${was} tokens again.`;
    if (working)
      return was === undefined ? `Removing ${limit}…` : `Putting back ${limit} of ${was} tokens…`;
    return was === undefined
      ? `${bot} set its weekly limit to ${now} tokens.`
      : `${bot} lowered its weekly limit from ${was} to ${now} tokens.`;
  }
  if (line.undone) return `${bot}'s daily run limit is ${from ?? "off"} again.`;
  if (working) {
    return from === undefined
      ? `Turning off ${bot}'s daily run limit…`
      : `Putting back ${bot}'s limit of ${from}…`;
  }
  return from === undefined
    ? `${bot} set its daily run limit to ${to}.`
    : `${bot} lowered its daily run limit from ${from} to ${to}.`;
}

/**
 * A bot's move to another agent, subscription or model, the same on every screen: what the task's
 * bot `bot` did, what Undo is doing, or what it did once the record says so. Whether it moved
 * itself goes by the bots' ids, so a rename since changes nothing of it.
 */
export function runsOnLineWords(
  line: Extract<EngineLine, { kind: "runs-on-changed" }>,
  bot: { id: string; name: string },
  working = false,
  named: LineNames = subscriptionNameOf,
): string {
  const itself = line.botId === bot.id;
  if (line.undone)
    return itself
      ? `${bot.name} moved back to ${runsOnWords(line.from, named)}.`
      : `${bot.name} moved ${line.bot} back to ${runsOnWords(line.from, named)}.`;
  if (working) return `Putting back ${runsOnWords(line.from, named)}…`;
  // With no model chosen, its agent's program picks one: said of the bot that moved.
  const picks =
    line.to.model === null
      ? `, and ${itself ? "" : `${line.bot} `}now uses the model ${ENGINE_AGENT_NAMES[line.to.agent] ?? line.to.agent} picks`
      : "";
  return `${bot.name} moved ${itself ? "itself" : line.bot} to ${runsOnWords(line.to, named)}${picks}.`;
}

/** A line's Undo, whole: "Undo: back to GPT-5 on your ChatGPT plan". */
export const runsOnUndoWords = (
  line: Extract<EngineLine, { kind: "runs-on-changed" }>,
  named: LineNames = subscriptionNameOf,
) => `Undo: back to ${runsOnWords(line.from, named)}`;

/**
 * A subscription the person signed in on the page a bot opened, or whose models the bot read again,
 * as its line says it.
 */
export function subscriptionLineWords(
  line: Extract<EngineLine, { kind: "subscription-checked" }>,
  bot: string,
  named: LineNames = subscriptionNameOf,
): string {
  const { agent, subscription } = line;
  const models = `${line.models} ${line.models === 1 ? "model" : "models"}`;
  if (line.check === "models")
    return `${bot} read the models for ${named(agent, subscription, "inside")} again: ${models} listed.`;
  // None counted: the program listed none just then, which is not said as none there.
  return `${named(agent, subscription, "start")} is signed in.${line.models === 0 ? "" : ` ${models} available.`}`;
}

/**
 * A named subscription a bot added, the same on every screen: what the task's bot `bot` did, what
 * Undo is doing, or that it was removed once the record says so. Its name is the one Settings gives
 * it ("Your ChatGPT plan · Side"), from the line alone, so it stays once the subscription is gone.
 */
export function addedLineWords(
  line: Extract<EngineLine, { kind: "subscription-added" }>,
  bot: string,
  working = false,
  named: LineNames = subscriptionNameOf,
): string {
  const { agent, name, subscriptionId } = line;
  if (line.undone) return `${named(agent, name, "start", subscriptionId)} was removed.`;
  const where = named(agent, name, "inside", subscriptionId);
  if (working) return `Removing ${where}…`;
  return `${bot} added ${where}.`;
}

/**
 * Words that ended a bot's use of the owner's connected accounts in a chat. Those from a device that
 * wasn't marked say how its owner gets the accounts back, always in a new chat: the mark counts for
 * what it says from then on. `machine` is the engine's computer, where a device is marked, and
 * `here` the one this app runs on, which a sentence names only as "this Mac" or "this PC".
 */
export function accountsEndedWords(
  line: Extract<EngineLine, { kind: "accounts-ended" }>,
  bot: string,
  machine: string,
  here = machine,
  noDeviceMark = false,
): string {
  const { device, mark, works } = line;
  if (device !== undefined && mark === "done")
    return (
      `This chat has messages from before ${device} was marked as yours, so ${bot} can't use your ` +
      "connected accounts here. Start a new chat."
    );
  if (device !== undefined) {
    const next =
      noDeviceMark && !works
        ? noDeviceMarkWords(machine)
        : mark === "can"
          ? `Mark it on ${machine}, then start a new chat.`
          : works === "here"
            ? `Start a new chat ${/^this (Mac|PC)$/.test(here) ? `on ${here}` : "here"}.`
            : works === "marked"
              ? "Start a new chat on a device that's marked as yours."
              : `Mark another of your devices on ${machine}, then start a new chat on it.`;
    return `${device} isn't marked as yours, so ${bot} can't use your connected accounts in this chat. ${next}`;
  }
  return (
    `${line.name ?? "Someone else"} ${line.answered ? "answered" : "wrote"} here, so this chat ` +
    "can't use the owner's connected accounts any more. A new chat can."
  );
}

/**
 * What a line says; `bot` is the task's bot's name, and `botId` its id, which a bot's move needs
 * to say whom it moved (without it, that line has no words here). `working` is a line's own action
 * under way (Undo, on a bot's made line or its own rename), and `machine` the engine's computer as
 * a sentence names it (`machineName`), for a line that names it. A line with an action gets only its
 * words; its buttons and what became of them are the screen's. Null for a kind this build doesn't
 * know.
 */
export function engineLineWords(
  line: EngineLine,
  bot: string,
  working = false,
  botId?: string,
  machine = "your computer",
  noDeviceMark = false,
): EngineLineWords | null {
  switch (line.kind) {
    case "fresh-start":
      return plain(freshStartWords(line, bot).title);
    case "skill-left": {
      if (line.reason === "place") {
        return { before: `${bot}'s skills couldn't be set up in `, path: line.path, after: "." };
      }
      const what = line.name === null ? "A skill isn't" : `The skill "${line.name}" isn't`;
      return {
        before: `${what} set up: something at `,
        path: line.path,
        after: " is in the way. It was left as it is.",
      };
    }
    case "bot-proposed":
      return plain(suggestedBotWords(line));
    case "skills-left":
      return plain(`${line.count} more couldn't be set up.`);
    case "google-access":
      return plain(`${bot} can't use a Google account yet.`);
    case "tools-shadowed": {
      const program = SHADOWING_PROGRAMS[line.agent];
      if (program === undefined) return null;
      return plain(
        `${bot} can't use Clawtrate's tools. Rename the other tool server called “clawtrate” in ${program}.`,
      );
    }
    case "folder-tools-off":
      return plain(
        `${bot}'s folder brings connected tools of its own. They stay off while ${bot} asks first.`,
      );
    case "folder-asks-each":
      return plain(
        `${bot} asks about every command, because its folder has Claude Code settings of its own.`,
      );
    case "folder-settings-off": {
      const parts = line.missing.flatMap((part) => FOLDER_PARTS[part] ?? []);
      const { skills } = line;
      const some = skills === "some" && parts.length === 0 ? "some of " : "";
      if (skills === "some" && !some) parts.push("some of its skills");
      else if (skills === "some" || skills === "all") parts.push("skills");
      const missing = parts.join(", ").replace(/, (?=[^,]*$)/u, " and ");
      return plain(
        `${bot}'s folder has Claude Code settings that don't go with Ask before changes. ${bot} works ` +
          `without them${missing && `, and without ${some}the folder's ${missing}`}.`,
      );
    }
    case "blocked":
      return plain(blockedWords(line.what, line.rule));
    case "bot-made":
      return plain(
        line.undone
          ? `${line.name} was removed.`
          : working
            ? `Removing ${line.name}…`
            : line.copyOf === undefined
              ? `${bot} made ${line.name}.`
              : `${bot} made a copy of ${line.copyOf}, called ${line.name}.`,
      );
    case "bot-renamed":
      return plain(
        line.undone
          ? `Back to ${line.from}.`
          : working
            ? `Putting back ${line.from}…`
            : `${line.from} renamed itself to ${line.to}.`,
      );
    case "bot-changed":
      return plain(botChangedWords(line, bot, Date.now()));
    case "skill-learned":
      return plain(skillLineWords(line, working));
    case "runs-on-changed":
      return botId === undefined
        ? null
        : plain(runsOnLineWords(line, { id: botId, name: bot }, working));
    case "subscription-added":
      return plain(addedLineWords(line, bot, working));
    case "subscription-checked":
      return plain(subscriptionLineWords(line, bot));
    case "bot-setting-changed":
      return plain(settingLineWords(line, bot, working));
    case "mac-view-only":
      return plain(macViewOnlyLineWords(line, bot, working));
    case "asking-turned-off":
      return plain(askingTurnedOffWords(line, bot, false));
    case "bot-moved":
      return plain(botMovedLine(bot, line));
    case "run-setting-changed":
      return plain(runSettingLineWords(line, bot, working));
    case "routine-changed":
      return plain(routineLineWords(line, bot, working));
    case "accounts-ended":
      return plain(accountsEndedWords(line, bot, machine, machine, noDeviceMark));
    case "run-stopped":
      return plain(
        `${line.you ? "You" : (line.name ?? (line.owner ? "The owner" : "Someone else"))} stopped this.`,
      );
    default:
      return null;
  }
}
