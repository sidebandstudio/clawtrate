// Where a task's conversation was made, as the record keeps it with its id.

import { createHash } from "node:crypto";
import { ownSettingsOnly } from "@clawtrate/agents";
import type { ChangedText, GivenKind } from "../situation.ts";
import type { ContextPart, MemoryScope } from "../wire/frames.ts";
import type { BotSetup } from "./runner.ts";

/**
 * The subscription, and for a conversation on a machine bots work on, that machine. A conversation
 * goes on only where it was made.
 */
export const madeOn = (subscription: string, machine: string | undefined): string =>
  machine === undefined ? subscription : `${subscription}@${machine}`;

/** Each part of the bot's memory hashed apart, named as a line names one that could not be read. */
const MEMORY: Readonly<Record<string, string>> = {
  personal: "the person's profile",
  "USER.md": "USER.md",
  "MEMORY.md": "MEMORY.md",
  task: "this task's notes",
};

/** The parts of the bot's own text hashed apart, in the order their hashes are kept. */
const PARTS = ["instructions", "job", ...Object.keys(MEMORY)];

/** Which of `MEMORY` a memory file is, by its name and scope. */
export const memoryPart = (file: string, scope: MemoryScope): string =>
  scope === "bot" ? file : scope;

/** Stands first in the hashes of a conversation whose program loads the bot's `AGENTS.md` itself. */
const LOADS = "loads";

const hashOf = (text: string): string =>
  createHash("sha256").update(text).digest("hex").slice(0, 16);

/** The bot's own text as a conversation on Codex or Claude Code has it (`givenText`). */
export interface GivenText {
  /**
   * Each of `PARTS`, "" for none; undefined for one it is told nothing of: one that could not be
   * read, or that its program reads again itself.
   */
  readonly parts: Readonly<Record<string, string | undefined>>;
  /** Memory files whose visible part stops before the end of the file. */
  readonly cut: ReadonlySet<string>;
  /** What it is told of each kind that changed, and of its memory without the person's profile. */
  readonly texts: Readonly<Record<GivenKind, string>>;
  readonly shared: string;
  /** The engine gives the bot's `AGENTS.md` in the start text, rather than its program loading it. */
  readonly gives: boolean;
  /** The hashes of `parts` as a new conversation has them, from a start text without those not known. */
  readonly hash: string;
}

const kept = (gives: boolean, hashes: readonly string[]): string =>
  (gives ? hashes : [LOADS, ...hashes]).join(".");

/** The hash of each part a conversation has by `given`, in `PARTS`' order; "" for one not known. */
const hashesOf = (given: string | undefined): string[] =>
  // Kept before a job and memory were (#4728), it is the hash of the instructions alone.
  (given?.split(".") ?? []).filter((hash) => hash !== LOADS);

/**
 * The bot's instructions, job and memory as a conversation on Codex or Claude Code has them;
 * undefined for every other program, which takes the start text again each time its session opens.
 * These two take it only as a conversation begins, and Claude Code once it is compacted, so what
 * changed since goes with the next turn's note (`changedText`). So does the bot's `AGENTS.md` that
 * Codex loads itself. Claude Code reads that file again each time it starts. The engine gives the
 * `AGENTS.md` on another machine, and here where its program runs with the person's own settings
 * alone (`ownSettingsOnly`); neither kind of conversation goes on as the other.
 */
export function givenText(bot: BotSetup, machine: string | undefined): GivenText | undefined {
  if (bot.agent !== "codex" && bot.agent !== "claude") return undefined;
  const own: readonly ContextPart[] = bot.parts ?? [
    { kind: "instructions", text: bot.instructions },
  ];
  const gives =
    machine !== undefined || ownSettingsOnly(bot.agent, bot.botRules, bot.permissions === "ask");
  const unread = new Set(bot.unread);
  if (bot.agent === "claude" && !gives) unread.add("instructions");
  // The line that says what was left out to fit can name the person's profile, so goes with it.
  const partOf = ({ kind, scope, file }: ContextPart): string =>
    kind === "left-out"
      ? "personal"
      : scope === undefined || file === undefined
        ? kind
        : memoryPart(file, scope);
  const cut = new Set(own.filter((part) => part.kind === "memory" && part.cut).map(partOf));
  const joined = (keep: (name: string) => boolean) =>
    own
      .filter((part) => keep(partOf(part)))
      .map((part) => part.text)
      .join("")
      .trim();
  const parts = Object.fromEntries(
    PARTS.map((name) => [
      name,
      unread.has(name)
        ? undefined
        : name === "instructions" && bot.loadedInstructions !== undefined
          ? bot.loadedInstructions
          : joined((part) => part === name),
    ]),
  );
  // One that could not be read is said to stand, not taken for removed.
  const memory = (keep: (name: string) => boolean) => {
    const names = Object.keys(MEMORY).filter(keep);
    const stands = names.filter((name) => unread.has(name)).map((name) => MEMORY[name]);
    const text = joined((name) => names.includes(name));
    return stands.length === 0
      ? text
      : `${text}\n\n[Not read this time, so as you had it: ${stands.join("; ")}.]`.trim();
  };
  const texts = {
    instructions: parts.instructions ?? "",
    job: parts.job ?? "",
    memory: memory(() => true),
  };
  const shared = memory((name) => name !== "personal");
  const hashes = PARTS.map((name) => hashOf(parts[name] ?? ""));
  return { parts, cut, texts, shared, gives, hash: kept(gives, hashes) };
}

/** Whether the conversation kept with `given` was given the bot's `AGENTS.md` by the engine. */
export const engineGave = (given: string | null): boolean =>
  given !== null && !given.startsWith(`${LOADS}.`);

/** The hashes a conversation that had `given` has once told what changed (`changedText`). */
export function givenAfter(given: string | undefined, now: GivenText): string {
  const had = hashesOf(given);
  return kept(
    now.gives,
    PARTS.map((name, at) => {
      const text = now.parts[name];
      return text === undefined ? (had[at] ?? "") : hashOf(text);
    }),
  );
}

/**
 * The hashes a conversation that had `given` has once its bot saved the part `part` of its memory,
 * as `before` and `after` the save have it: the part as saved, only where it had the part as it
 * was. Every other part, and one it had not, is still told (`changedText`).
 */
export function givenSaved(
  given: string | undefined,
  part: string,
  before: GivenText | undefined,
  after: GivenText | undefined,
): string | undefined {
  const hashes = hashesOf(given);
  const at = PARTS.indexOf(part);
  const was = before?.parts[part];
  const now = after?.parts[part];
  if (given === undefined || was === undefined || now === undefined || hashes[at] !== hashOf(was))
    return given;
  // Shortening a clipped file can bring other notes into view. The save itself
  // told the bot nothing of them. Let the next turn receive the changed part.
  if (before?.cut.has(part)) return given;
  hashes[at] = hashOf(now);
  return kept(engineGave(given), hashes);
}

/**
 * What changed of the bot's own text since its conversation was given what `given` hashes: each
 * kind as it is now, of its memory only the files that changed while another stands. A part it has
 * no hash of counts as changed unless it is "" now; one not known now is told nothing, and its hash
 * is kept. Undefined when there is nothing to tell or keep.
 * `profile` false: as one who may not see the person's profile is shown it, its memory decided
 * and told without the profile.
 */
export function changedText(
  given: string | undefined,
  now: GivenText | undefined,
  profile = true,
): ChangedText | undefined {
  if (now === undefined || given === givenAfter(given, now)) return undefined;
  const had = hashesOf(given);
  const differs = (name: string) => {
    const text = now.parts[name];
    const hash = had[PARTS.indexOf(name)];
    return text === undefined ? false : hash ? hash !== hashOf(text) : text !== "";
  };
  const files = Object.keys(MEMORY).filter((name) => profile || name !== "personal");
  const changed = files.filter(differs);
  const stands = files.some((name) => now.parts[name] && !differs(name));
  const parts = changed.map((name) => now.parts[name] || `[Now empty: ${MEMORY[name]}.]`);
  return {
    ...(differs("instructions") && { instructions: now.texts.instructions }),
    ...(differs("job") && { job: now.texts.job }),
    ...(changed.length > 0 &&
      (stands
        ? { memoryParts: parts.join("\n\n") }
        : { memory: profile ? now.texts.memory : now.shared })),
  };
}

/** Stands in the task's row between the subscription and the hash; no subscription's id holds a `#`. */
const GIVEN = "#given:";

/** The task's row of a conversation: its subscription, with the hashes of the text it was given. */
export const keptMadeOn = (subscription: string, given: string | undefined): string =>
  given === undefined ? subscription : subscription + GIVEN + given;

/** The two back from the row. Only the subscription ever leaves the engine as one. */
export function readMadeOn(kept: string): { subscription: string; given: string | null } {
  const [subscription, given] = kept.split(GIVEN) as [string, string?];
  return { subscription, given: given ?? null };
}
