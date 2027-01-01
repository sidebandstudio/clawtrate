// What a bot changed of itself in one run, as the one line under its answer says it: its job, its
// instructions, Ask before changes, how hard it thinks, fast mode, its limits, its access to a Mac
// and its skills. Read from the run the engine names on each change (`MadeInRun`), never from words
// or place.
import type { EngineLine, LimitLowered, TranscriptItem } from "@clawtrate/core";
import { joinNames } from "../format.ts";

export type OwnChange =
  | Extract<
      EngineLine,
      { kind: "bot-setting-changed" | "run-setting-changed" | "mac-view-only" | "skill-learned" }
    >
  | LimitLowered;

/** The change `item` says, when the engine names the run it was made in. */
export function ownChangeOf(item: TranscriptItem): (OwnChange & { turnId: string }) | null {
  const line = item.limitLowered ?? item.engineLine;
  switch (line?.kind) {
    case "bot-setting-changed":
    case "run-setting-changed":
    case "mac-view-only":
    case "run-limit-lowered":
    case "week-limit-lowered":
    case "skill-learned":
      return line.turnId === undefined ? null : { ...line, turnId: line.turnId };
    default:
      return null;
  }
}

/** The changes of each run in `items`, by its id, each with its row's id, in their order. */
export function ownChangesByRun(
  items: readonly TranscriptItem[],
): Map<string, { id: string; line: OwnChange }[]> {
  const byRun = new Map<string, { id: string; line: OwnChange }[]>();
  for (const item of items) {
    const line = ownChangeOf(item);
    if (line === null) continue;
    const held = byRun.get(line.turnId);
    if (held) held.push({ id: item.id, line });
    else byRun.set(line.turnId, [{ id: item.id, line }]);
  }
  return byRun;
}

const SETTINGS = {
  job: "job",
  instructions: "instructions",
  asking: "Ask before changes",
  effort: "effort",
  fast: "fast mode",
} as const;

function settingOf(line: Exclude<OwnChange, { kind: "skill-learned" }>): string {
  switch (line.kind) {
    case "run-limit-lowered":
      return "daily run limit";
    case "week-limit-lowered":
      return "weekly limit";
    case "mac-view-only":
      return "Computer use access";
    default:
      return SETTINGS[line.setting];
  }
}

/** "its job, instructions and a skill": each thing once, its own first and its skills last. */
function named(changes: readonly OwnChange[]): string {
  const settings = new Set<string>();
  const skills = new Set<string>();
  for (const line of changes) {
    if (line.kind === "skill-learned") skills.add(line.name);
    else settings.add(settingOf(line));
  }
  const asking = settings.delete(SETTINGS.asking);
  const names = [...settings].map((name, index) => (index === 0 ? `its ${name}` : name));
  if (asking) names.push(SETTINGS.asking);
  if (skills.size > 0) names.push(skills.size === 1 ? "a skill" : `${skills.size} skills`);
  return joinNames(names);
}

/**
 * The line over a run's changes: "Setup changes" once a run asked to do that has finished, else what
 * it changed, or how many from the fourth. With some undone it says how many are left.
 */
export function ownChangesWords(changes: readonly OwnChange[], setUp: boolean): string {
  const all = changes.length;
  const left = changes.filter((line) => !line.undone).length;
  if (left === 0) return all === 1 ? "Change undone" : "All changes undone";
  const what = setUp
    ? "Setup changes"
    : all > 3
      ? `Made ${all} changes`
      : `Changed ${named(changes)}`;
  return left === all ? what : `${what} · ${left} of ${all}${setUp ? "" : " changes"} left`;
}
