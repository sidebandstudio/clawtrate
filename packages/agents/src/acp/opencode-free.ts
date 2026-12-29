// What a person should know before a bot runs on one of OpenCode's free models: each one's line,
// from OpenCode's own terms. The one place for them. The list changes often: when it is read again,
// the lines and `read` change together.

/** Where OpenCode says what happens to chats on each model ("Privacy"), and the day it was read. */
export const FREE_MODEL_TERMS = {
  url: "https://opencode.ai/docs/console/models/",
  read: "2026-12-25",
} as const;

/** Its terms name no use of chats for it: not kept, or kept for a time and not used for training. */
const FREE = "Free";
/** Its terms say chats may be used to improve the model. */
const MAY_USE = "Free. Its maker may use your chats.";
/** Its terms also ask for no personal or confidential data. */
const NOTHING_PRIVATE = "Free. Its maker may use your chats. Don't send anything private.";

const LINES: ReadonlyMap<string, string> = new Map([
  ["opencode/big-pickle", MAY_USE],
  ["opencode/deepseek-v4.1-flash-free", FREE],
  ["opencode/flint-v1.1-free", MAY_USE],
  ["opencode/hy4-flash-free", FREE],
  ["opencode/iceman-free", MAY_USE],
  ["opencode/mimo-v2.6-flash-free", FREE],
  ["opencode/muse-ember-1.1-free", FREE],
  ["opencode/nemotron-3.5-lightning-free", NOTHING_PRIVATE],
  ["opencode/nemotron-3.5-super-vl-free", NOTHING_PRIVATE],
  ["opencode/tidepool-alpha-free", MAY_USE],
]);

/** One of OpenCode's own whose price it didn't say: never taken for one that is paid for. */
const UNSAID = "OpenCode didn't say what it costs. Its maker may use your chats.";
const PICK_UNSAID = "OpenCode didn't say what it costs. The model's maker may use your chats.";

/** Beside OpenCode's own pick: which free model that is can change from day to day. */
const PICK = "Free. The model's maker may use your chats.";
const PICK_NOTHING_PRIVATE = `${PICK} Don't send anything private.`;

/** One of OpenCode's own models, free or not. */
const OWN = /^opencode\//u;
/** How OpenCode names most of its free models. */
const NAMED_FREE = /^opencode\/.+-free$/u;

/**
 * The line beside a model where a person or a bot chooses one; none for a model that isn't one of
 * OpenCode's free ones. `free` is what OpenCode said of its price (`AgentModel.free`); not said, a
 * model the terms above name, or one named free, still has a line, and any other says that its
 * price isn't known. A free one they don't name has the line of one whose chats may be used.
 */
export function freeModelLine(model: { id: string; free?: boolean }): string | undefined {
  if (model.free === false) return undefined;
  const isFree = model.free === true || NAMED_FREE.test(model.id);
  const unsaid = OWN.test(model.id) ? UNSAID : undefined;
  return LINES.get(model.id) ?? (isFree ? MAY_USE : unsaid);
}

/** The line beside OpenCode's own pick while that is `model`; none where `model` has none. */
export function freePickLine(model: { id: string; free?: boolean }): string | undefined {
  const line = freeModelLine(model);
  if (line === undefined) return undefined;
  if (line === UNSAID) return PICK_UNSAID;
  return line === NOTHING_PRIVATE ? PICK_NOTHING_PRIVATE : PICK;
}
