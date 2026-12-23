// Where a task's conversation was made, as the record keeps it with its id.

import { createHash } from "node:crypto";
import { ownSettingsOnly } from "@clawtrate/agents";
import type { ChangedText, GivenKind } from "../situation.ts";
import type { BotSetup } from "./runner.ts";

/**
 * The subscription, and for a conversation on a machine bots work on, that machine. A conversation
 * goes on only where it was made.
 */
export const madeOn = (subscription: string, machine: string | undefined): string =>
  machine === undefined ? subscription : `${subscription}@${machine}`;

/** In the order the start text has them, and the hashes of a `GivenText` are kept. */
const KINDS: readonly GivenKind[] = ["instructions", "job", "memory"];

/** Stands first in the hashes of a conversation whose program loads the bot's `AGENTS.md` itself. */
const LOADS = "loads";

const hashOf = (text: string): string =>
  createHash("sha256").update(text).digest("hex").slice(0, 16);

/** The bot's own text as a conversation on Codex has it, each kind "" for none (`givenText`). */
export interface GivenText {
  /** Undefined for one not known now, which a file that could not be read left out. */
  readonly texts: Readonly<Record<GivenKind, string | undefined>>;
  /** The engine gives the bot's `AGENTS.md` in the start text, rather than its program loading it. */
  readonly gives: boolean;
  /** Their hashes as a new conversation has them, from a start text without those not known. */
  readonly hash: string;
}

const kept = (gives: boolean, hashes: readonly string[]): string =>
  (gives ? hashes : [LOADS, ...hashes]).join(".");

/** The hash of each kind a conversation has by `given`, in `KINDS`' order; "" for one not known. */
const hashesOf = (given: string | undefined): string[] =>
  // Kept before a job and memory were (#4728), it is the hash of the instructions alone.
  (given?.split(".") ?? []).filter((hash) => hash !== LOADS);

/**
 * The bot's instructions, job and memory as a conversation on Codex has them; undefined for every
 * other program, which takes the start text again each time its session opens. Codex takes it only
 * as a conversation begins, its own load of the bot's `AGENTS.md` too, so what changed since goes
 * with the next turn's note (`changedText`). The engine gives the `AGENTS.md` on another machine,
 * and here where its program runs with the person's own settings alone (`ownSettingsOnly`);
 * neither kind of conversation goes on as the other.
 */
export function givenText(bot: BotSetup, machine: string | undefined): GivenText | undefined {
  if (bot.agent !== "codex") return undefined;
  const own = bot.parts ?? [{ kind: "instructions", text: bot.instructions }];
  const joined = (...kinds: readonly string[]) =>
    own
      .filter((part) => kinds.includes(part.kind))
      .map((part) => part.text)
      .join("")
      .trim();
  const known = (kind: GivenKind, text: () => string) =>
    bot.unread?.includes(kind) === true ? undefined : text();
  const texts = {
    instructions: known("instructions", () => bot.loadedInstructions ?? joined("instructions")),
    job: known("job", () => joined("job")),
    memory: known("memory", () => joined("memory", "left-out")),
  };
  const gives = machine !== undefined || ownSettingsOnly(bot.agent, bot.botRules);
  return {
    texts,
    gives,
    hash: kept(
      gives,
      KINDS.map((kind) => hashOf(texts[kind] ?? "")),
    ),
  };
}

/** Whether the conversation kept with `given` was given the bot's `AGENTS.md` by the engine. */
export const engineGave = (given: string | null): boolean =>
  given !== null && !given.startsWith(`${LOADS}.`);

/** The hashes a conversation that had `given` has once told what changed (`changedText`). */
export function givenAfter(given: string | undefined, now: GivenText): string {
  const had = hashesOf(given);
  const hashes = KINDS.map((kind, at) => {
    const text = now.texts[kind];
    return text === undefined ? (had[at] ?? "") : hashOf(text);
  });
  return kept(now.gives, hashes);
}

/**
 * What changed of the bot's own text since its conversation was given what `given` hashes: each
 * kind as it is now. A kind it has no hash of counts as changed unless it is "" now; one not known
 * now is told nothing, and its hash is kept. Undefined when there is nothing to tell or keep.
 */
export function changedText(
  given: string | undefined,
  now: GivenText | undefined,
): ChangedText | undefined {
  if (now === undefined || given === givenAfter(given, now)) return undefined;
  const had = hashesOf(given);
  return Object.fromEntries(
    KINDS.flatMap((kind, at) => {
      const text = now.texts[kind];
      if (text === undefined) return [];
      const changed = had[at] ? had[at] !== hashOf(text) : text !== "";
      return changed ? [[kind, text]] : [];
    }),
  );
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
