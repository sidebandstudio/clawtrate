// Fast mode: the same model at a dearer, quicker tier, which spends a plan's limit faster. Off
// unless the person turns it on. Two switches write it: one task's (`sessions.patch` `fastMode`,
// through `setTaskModel`) and one bot's (`agents.entries.<bot>.fastModeDefault`, through
// `setBotFastMode`). Nothing else in Clawtrate writes a speed, never `agents.defaults` and never a
// model's `params` (fast-mode-writes.test.ts holds every write path).
//
// What is in effect is read from the gateway, never worked out here: each session row carries the
// task's own override (`fastMode`), what it resolves to (`effectiveFastMode`) and where that came
// from (`effectiveFastModeSource`), on OpenClaw 2026.10.6, 2026.11.13 and 2026.12.1 alike; what a
// task would inherit is `models.list {agentId}`'s `effectiveFastMode` for its model. The gateway
// reports its policy, not the tier a provider gave: the words name the setting, never a speed.

/** A speed as the gateway holds it. The switches write only `true` and `false`. */
export type FastMode = boolean | "auto" | "ultrafast";

/**
 * Where the gateway says a task's speed comes from (`effectiveFastModeSource`): the task itself
 * (`session`), the bot's or the gateway's default (`agent`, which the gateway does not split), the
 * gateway's setting for the model (`config`), or nothing set (`default`, off).
 */
export type FastFrom = "task" | "defaults" | "model" | "none";

/** A task's speed as its session row reports it. */
export type TaskFast = {
  /** What the gateway resolves the task to. */
  mode: FastMode;
  from: FastFrom;
  /** The task's own override (`fastMode`), when it has one. */
  own?: FastMode;
};

export const FAST_MODE_LABEL = "Fast mode";
/** The one line of what it costs, under the bot's switch: no number, no figure for the speed. */
/** True both on a plan, whose limit it spends faster, and on an account billed per token. */
export const FAST_MODE_COST =
  "Fast mode is quicker and costs more: on a plan it uses your limit faster.";

/** A speed as the gateway's protocol sends it; null for anything else. */
export function readFastMode(value: unknown): FastMode | null {
  return typeof value === "boolean" || value === "auto" || value === "ultrafast" ? value : null;
}

/** Whether a speed runs fast at all: on, auto (fast until its cutoff) or ultrafast. */
export function isFast(mode: FastMode | null | undefined): boolean {
  return mode === true || mode === "auto" || mode === "ultrafast";
}

const FROM: Record<string, FastFrom> = {
  session: "task",
  agent: "defaults",
  config: "model",
  default: "none",
};

/**
 * A session row's speed, only when the gateway reports both what it resolves to and where from.
 * A row without them (a gateway that doesn't report fast mode) gets none, and no switch.
 */
export function taskFastOf(
  row: Record<string, unknown>,
): { fast: TaskFast } | Record<never, never> {
  const mode = readFastMode(row.effectiveFastMode);
  const from =
    typeof row.effectiveFastModeSource === "string" ? FROM[row.effectiveFastModeSource] : undefined;
  if (mode === null || from === undefined) return {};
  const own = readFastMode(row.fastMode);
  return { fast: { mode, from, ...(own === null ? {} : { own }) } };
}

/**
 * What a switch writes when turned `on` or off: the override is kept only while it differs from
 * what would be inherited. Turning to what is inherited clears it (`null`); turning away from it
 * writes the value. With what is inherited unknown, the value is written.
 */
export function fastSwitchWrite(inherited: FastMode | null, on: boolean): boolean | null {
  return inherited !== null && isFast(inherited) === on ? null : on;
}

/**
 * What a task would run at without its own override: when the gateway's source is not the task,
 * the speed in effect; otherwise the bot's model row from `models.list {agentId}` (`fast`, absent
 * for nothing set: off). Null when that row is not read.
 */
export function inheritedTaskFast(
  fast: TaskFast,
  modelRow: { fast?: FastMode } | null | undefined,
): FastMode | null {
  if (fast.from !== "task") return fast.mode;
  return modelRow ? (modelRow.fast ?? false) : null;
}

/** The name of a speed the switches don't write, shown as the gateway holds it. */
export function fastModeName(mode: FastMode | null | undefined): string | null {
  return mode === "auto" ? "Auto" : mode === "ultrafast" ? "Ultrafast" : null;
}

/**
 * Which default a task's `defaults` speed is, when this device can read the config: the bot's own
 * (`fastModeDefault` set on it) or the gateway's. Null when it can't read it.
 */
export type FastDefault = "bot" | "gateway" | null;

/** Where a task's speed comes from, in a few plain words; null when nothing is set. */
export function taskFastWords(fast: TaskFast, botName: string, which: FastDefault): string | null {
  const from =
    fast.from === "task"
      ? "set for this task"
      : fast.from === "model"
        ? "from the gateway's setting for this model"
        : fast.from === "defaults"
          ? which === "bot"
            ? `from ${botName}'s settings`
            : which === "gateway"
              ? "from the gateway's default"
              : `from ${botName}'s or the gateway's default`
          : null;
  if (from === null) return null;
  const name = fastModeName(fast.mode);
  const words = name ? `${name} · ${from}` : from;
  return words[0]!.toUpperCase() + words.slice(1);
}

/** The line under a bot's switch: a value it doesn't write, or the gateway's default, then the cost. */
export function botFastWords(own: FastMode | null, gatewayDefault: FastMode | null): string {
  const name = fastModeName(own);
  const first = name
    ? `Set to ${name}.`
    : own === null && isFast(gatewayDefault)
      ? `On by the gateway's default${fastModeName(gatewayDefault) ? ` (${fastModeName(gatewayDefault)})` : ""}.`
      : null;
  return first ? `${first} ${FAST_MODE_COST}` : FAST_MODE_COST;
}

/** A `models.list` row's speed facts: whether it applies, and what the bot resolves it to. */
export function modelFastOf(
  raw: unknown,
): { supportsFast?: boolean; fast?: FastMode } | Record<never, never> {
  const row =
    typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : undefined;
  const fast = readFastMode(row?.effectiveFastMode);
  return {
    ...(typeof row?.supportsFastMode === "boolean" ? { supportsFast: row.supportsFastMode } : {}),
    ...(fast === null ? {} : { fast }),
  };
}
