// Update: the box's own `clawtrate-engine update`, for an engine too old to be asked by the app. The
// engine takes its signed feed's newest release, one update at a time, and goes back to the version
// it ran when the new one doesn't come up; the app only starts it and reads how it ended.
import { boxNamed } from "./box.ts";
import { answered, callOptions, isVersion, isWhole, noProgram } from "./checks.ts";
import {
  lastJsonObject,
  scriptCommand,
  UPDATE_BEGUN,
  UPDATE_NOW_SCRIPT,
  UPDATE_SCRIPT,
} from "./scripts.ts";
import type { Answer, StopSignal, Transport, UpdateResult } from "./transport.ts";

/**
 * Past every wait of the engine's own update (`UPDATE_WAITS`), the way back included: of one that
 * waits for no bot, and of one that may.
 */
export const UPDATE_TIMEOUT_MS = 60 * 60_000;
export const UPDATE_WAITING_TIMEOUT_MS = 75 * 60_000;

/** One of the engine's words for why it refused (`refusal.ts`). */
const REASON_PATTERN = /^[a-z][a-z-]{0,31}$/;

/**
 * `now` stops the turns at work; without it an engine from 0.2.193 on waits for them first.
 * `onCheck` is as in `connect`. An abort rejects with the signal's reason, and ends only this end:
 * the update goes on there, as after a connection that was cut.
 */
export async function update(
  transport: Transport,
  name: string,
  options: { now: boolean; signal?: StopSignal; onCheck?: (link: string | null) => void },
): Promise<UpdateResult> {
  const { signal, onCheck } = options;
  const box = boxNamed(transport, name);
  if (box === null) return { state: "bad-name" };
  const run = async (script: string, timeoutMs: number) => {
    const answer = await box.run(
      scriptCommand(script, []),
      callOptions(timeoutMs, signal, onCheck),
    );
    answered(answer, onCheck);
    return ended(answer);
  };
  if (!options.now) return run(UPDATE_SCRIPT, UPDATE_WAITING_TIMEOUT_MS);
  const now = await run(UPDATE_NOW_SCRIPT, UPDATE_TIMEOUT_MS);
  // An engine from before `--now` refuses the word before it does anything, and never waits.
  return now.state === "refused" && now.reason === "usage"
    ? run(UPDATE_SCRIPT, UPDATE_TIMEOUT_MS)
    : now;
}

/** How the command ended, by its last line. */
function ended(answer: Answer): UpdateResult {
  if (noProgram(answer)) return { state: "not-installed" };
  if (!answer.stdout.split("\n").some((line) => line.trimEnd() === UPDATE_BEGUN))
    return { state: "not-reached" };
  if (!isWhole(answer) || answer.code === 255) return { state: "no-answer" };
  const said = lastJsonObject(answer.stdout);
  const { updated, from, to, current, refused, missing } = said ?? {};
  const { needed, free } = (said?.room ?? {}) as { needed?: unknown; free?: unknown };
  if (answer.code === 0) {
    if (updated === true && isVersionText(from) && isVersionText(to))
      return { state: "updated", from, to };
    if (updated === false && isVersionText(current)) return { state: "current", version: current };
  } else if (typeof refused === "string" && REASON_PATTERN.test(refused))
    return {
      state: "refused",
      reason: refused,
      ...(typeof missing === "number" && missing > 0 && { missing }),
      ...(isBytes(needed) && isBytes(free) && free < needed && { room: { needed, free } }),
    };
  return { state: "cut-off" };
}

const isBytes = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 0;

const isVersionText = (value: unknown): value is string =>
  typeof value === "string" && isVersion(value);
