// The models an agent's program listed, as the engine keeps and shows them. The texts come from a
// program on the person's computer: each is made one line and cut, and the list is bounded; a
// model or an effort whose id cannot be named as it is is left out. Nothing here refuses.
import {
  cleanText as cleanAny,
  freeModelLine,
  freePickLine,
  type AgentModel,
} from "@clawtrate/agents";
import {
  MODEL_DESCRIPTION_MAX_CHARS,
  MODEL_EFFORTS_MAX,
  MODEL_TEXT_MAX_CHARS,
  MODELS_MAX,
  type ShellModel,
} from "../wire/frames.ts";

/** A text of a model, cleaned as every text from a program is, to `MODEL_TEXT_MAX_CHARS`. */
const cleanText = (value: string): string => cleanAny(value, MODEL_TEXT_MAX_CHARS);

/** An id as the program takes it: text that cleaning leaves as it is. */
export const isId = (value: unknown): value is string =>
  typeof value === "string" && value !== "" && cleanText(value) === value;

/** A name, cleaned; `fallback` when nothing of it shows. */
function nameOf(value: unknown, fallback: string): string {
  const name = typeof value === "string" ? cleanText(value) : "";
  return name === "" ? fallback : name;
}

/**
 * A model as the record keeps it: as the shell shows it, and, for a model that can run fast, what
 * its program takes for that mode, which a turn sends and the shell does not show. What its program
 * said of its price is kept, and the shell shows the line made of it then (`note`).
 */
export type KeptModel = Omit<ShellModel, "note" | "pickNote" | "noGoogle" | "price"> & {
  fastTier?: string;
  free?: boolean;
  /**
   * Its price didn't come with this list, and the last one that did said it costs something. Only
   * `mayUseGoogle` goes by it: a model shown or chosen now has a price that isn't said.
   */
  paidBefore?: true;
  /** A previous free price keeps the model's note, but setup needs the price from this look. */
  freeBefore?: true;
};

/**
 * Whether a bot on `agent` and `model` may use a Google account, `models` being the list it runs by.
 * It names who may: an agent added later may not until it is named here. OpenCode's own provider
 * may only with a model the list says costs something.
 */
export function mayUseGoogle(
  agent: string,
  model: string | null | undefined,
  models: readonly KeptModel[] | null | undefined,
): boolean {
  if (agent === "claude" || agent === "codex") return true;
  if (agent !== "opencode" || model?.startsWith("opencode/") !== true) return false;
  const listed = models?.find((each) => each.id === model);
  return listed?.free === false || listed?.paidBefore === true;
}

/** Whether OpenCode's list says nothing of what a model of its own costs: its prices didn't come. */
export const lacksPrices = (models: readonly KeptModel[] | null): boolean =>
  models?.some(({ id, free }) => free === undefined && id.startsWith("opencode/")) === true;

/**
 * The list just read, each price that didn't come as `before` had it: a free one is still said to be
 * free, and one that cost something is only `paidBefore`, as it may be free by now.
 */
export const withKnownPrices = (
  models: readonly KeptModel[],
  before: readonly KeptModel[] | undefined,
): KeptModel[] =>
  models.map((model) => {
    if (model.free !== undefined) return model;
    const was = before?.find(({ id }) => id === model.id);
    if (was?.free === true) return { ...model, free: true, freeBefore: true };
    return was?.free === false || was?.paidBefore ? { ...model, paidBefore: true } : model;
  });

/** Whether no model of the agent's ever may: what is said of one is then said of the agent itself. */
export const closedToGoogle = (agent: string): boolean =>
  agent !== "opencode" && !mayUseGoogle(agent, null, null);

/** The program's list as the record keeps it; null when the program gave none. */
export function shellModels(given: readonly AgentModel[] | undefined): KeptModel[] | null {
  if (!Array.isArray(given)) return null;
  const models: KeptModel[] = [];
  const seen = new Set<string>();
  let hasDefault = false;
  for (const model of given as readonly unknown[]) {
    if (models.length === MODELS_MAX) break;
    if (typeof model !== "object" || model === null) continue;
    const { id, name, description, isDefault, efforts, defaultEffort, fast, fastTier, free } =
      model as Partial<AgentModel>;
    const said =
      typeof description === "string" ? cleanAny(description, MODEL_DESCRIPTION_MAX_CHARS) : "";
    if (!isId(id) || seen.has(id)) continue;
    seen.add(id);
    const listed = [...new Set(Array.isArray(efforts) ? efforts.filter(isId) : [])].slice(
      0,
      MODEL_EFFORTS_MAX,
    );
    const marked: boolean = isDefault === true && !hasDefault;
    hasDefault ||= marked;
    models.push({
      id,
      name: nameOf(name, id),
      ...(said === "" ? {} : { description: said }),
      isDefault: marked,
      efforts: listed,
      defaultEffort: isId(defaultEffort) && listed.includes(defaultEffort) ? defaultEffort : null,
      fast: fast === true,
      ...(fast === true && isId(fastTier) ? { fastTier } : {}),
      ...(typeof free === "boolean" ? { free } : {}),
    });
  }
  return models;
}

/**
 * The effort a bot keeps on a model, as the app's menus choose it: its own when the model takes
 * it, else the model's own, else the middle one; null for a model that takes none. With none kept,
 * it is the level the effort menu shows.
 */
export function effortOn(
  model: Pick<ShellModel, "efforts" | "defaultEffort"> | undefined,
  keep: string | null,
): string | null {
  const efforts = model?.efforts ?? [];
  if (efforts.length === 0) return null;
  if (keep !== null && efforts.includes(keep)) return keep;
  const own = model?.defaultEffort;
  if (own != null && efforts.includes(own)) return own;
  return efforts[Math.floor((efforts.length - 1) / 2)]!;
}

/**
 * Whether none of the agent's models may be used with a Google account, `models` being its list.
 * One that may on every model may with none listed.
 */
export const noModelMayUseGoogle = (agent: string, models: readonly KeptModel[] | null): boolean =>
  !mayUseGoogle(agent, null, null) &&
  models?.some(({ id }) => mayUseGoogle(agent, id, models)) !== true;

/**
 * The list as the shell shows it: without what only a turn sends, and with each one's `note`. Of
 * `agent`, those a bot that may use a Google account can't run on say so.
 */
export const shownModels = (models: readonly KeptModel[], agent?: string): ShellModel[] =>
  models.map(({ fastTier: _fastTier, paidBefore: _paidBefore, freeBefore, free, ...kept }) => {
    const held = agent !== undefined && !mayUseGoogle(agent, kept.id, models);
    const shown: ShellModel = held ? { ...kept, noGoogle: true } : kept;
    if (agent === "opencode")
      shown.price = freeBefore || free === undefined ? "unknown" : free ? "free" : "paid";
    const model = { id: shown.id, ...(free === undefined ? {} : { free }) };
    const note = freeModelLine(model);
    return note === undefined ? shown : { ...shown, note, pickNote: freePickLine(model)! };
  });

/**
 * A subscription's kept list, as JSON, and when it was read, as a row shows them: no time while it
 * has no list. A named subscription's list a bot on it runs on is then its agent's.
 */
export function shownList(
  models: string | null | undefined,
  at: number | null | undefined,
  agent?: string,
  seen?: string | null,
) {
  const listed = models == null ? null : (JSON.parse(models) as KeptModel[]);
  const shown = shownModels(listed ?? [], agent);
  // Older records kept a previous zero without marking which model it came from.
  // If the look missed prices but every price appears known, any zero could be old.
  if (
    agent === "opencode" &&
    seen != null &&
    shown.every(({ price }) => price !== "unknown") &&
    (JSON.parse(seen) as ReadFacts).unpriced
  ) {
    for (const model of shown) if (model.price === "free") model.price = "unknown";
  }
  return {
    models: shown,
    modelsListed: listed !== null,
    modelsAt: listed === null ? null : (at ?? null),
  };
}

/**
 * The list's entry for `model`, or its default when none is named; undefined when it has none, so
 * a model the list does not have cannot be said to run fast.
 */
export const entryFor = (models: readonly KeptModel[] | null, model: string | undefined) =>
  models?.find((each) => (model === undefined ? each.isDefault : each.id === model));

/** How long a list that was read is kept before a look reads it again. */
export const MODELS_KEEP_MS = 24 * 60 * 60_000;
/**
 * How long a read that gave no list, or one without its prices, or failed, counts as kept: so it is
 * not tried at each look.
 */
export const MODELS_EMPTY_KEEP_MS = 60 * 60_000;

/** What a look found of the program, as the record keeps it with the list it read. */
export interface ReadFacts {
  version: string | null;
  /** Null when the look said nothing of the sign-in, which is no evidence either way. */
  signedIn: boolean | null;
  plan: string | null;
  /** Its list came without prices (`lacksPrices`). */
  unpriced?: true;
}

/** What is kept of the last read: the list, what the program was then, and when. */
export interface KeptRead {
  listed: boolean;
  /** It came without its prices, so it is read again as soon as none is. */
  unpriced: boolean;
  seen: ReadFacts | null;
  readAt: number | null;
}

/** Why a look reads the models again, each a reason of the rule. */
export type ReadReason = "nothing-kept" | "program-changed" | "asked-again" | "kept-too-long";

/**
 * Whether a look reads the models: only when the list could have changed. Nothing is kept yet; the
 * program's version or sign-in differs from what was kept with the list; a person asked to look
 * again; or the list is older than `MODELS_KEEP_MS` (`MODELS_EMPTY_KEEP_MS` for none, or one
 * without its prices). Undefined: the kept list stands.
 */
export function whyReadModels(
  kept: KeptRead | undefined,
  seen: ReadFacts,
  options: { readonly now: number; readonly askedAgain: boolean },
): ReadReason | undefined {
  if (kept === undefined || kept.readAt === null) return "nothing-kept";
  const was = kept.seen;
  if (
    was === null ||
    was.version !== seen.version ||
    was.signedIn !== seen.signedIn ||
    was.plan !== seen.plan
  ) {
    return "program-changed";
  }
  if (options.askedAgain) return "asked-again";
  const keep = kept.listed && !kept.unpriced ? MODELS_KEEP_MS : MODELS_EMPTY_KEEP_MS;
  return options.now - kept.readAt >= keep ? "kept-too-long" : undefined;
}

/** What a look saw, cleaned as every text from a program is. */
export const seenOf = (given: {
  readonly version?: string;
  readonly signedIn?: boolean;
  readonly plan?: string;
}): ReadFacts => {
  const text = (value: string | undefined) => {
    const cleaned = typeof value === "string" ? cleanText(value) : "";
    return cleaned === "" ? null : cleaned;
  };
  const signedIn = typeof given.signedIn === "boolean" ? given.signedIn : null;
  return { version: text(given.version), signedIn, plan: text(given.plan) };
};
