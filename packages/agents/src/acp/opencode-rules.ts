// OpenCode's rules for what a call may do, as its settings write them: read in order, the last that
// matches a call's name and its target decides. What a person forbids there holds for a bot that
// asks first too, put behind the bot's own rules.

import { homedir } from "node:os";
import { isRecord, text } from "./protocol.ts";

/** Rules by a tool's name: one word for every target, or a word for each pattern of one. */
export type OpenCodeRules = Readonly<Record<string, string | Readonly<Record<string, string>>>>;

export interface OpenCodeRule {
  readonly permission: string;
  readonly pattern: string;
  readonly action: string;
}

/** One word in the place of a table stands for everything. */
export const rulesOf = (rules: unknown): OpenCodeRule[] =>
  Object.entries(typeof rules === "string" ? { "*": rules } : isRecord(rules) ? rules : {}).flatMap(
    ([permission, rule]) =>
      Object.entries(isRecord(rule) ? rule : { "*": rule }).map(([pattern, action]) => ({
        permission,
        pattern,
        action: text(action) ?? "ask",
      })),
  );

const isAll = (pattern: string) => /^\*+$/u.test(pattern);
/** As OpenCode matches: `*` stands for any part, `?` for one character, a last " *" for nothing too. */
const matches = (pattern: string, name: string) => {
  const escaped = pattern
    .replaceAll("\\", "/")
    .replace(/[.+^${}()|[\]\\]/gu, "\\$&")
    .replaceAll("*", ".*")
    .replaceAll("?", ".");
  const whole = escaped.endsWith(" .*") ? `${escaped.slice(0, -3)}( .*)?` : escaped;
  return new RegExp(`^${whole}$`, "su").test(name.replaceAll("\\", "/"));
};

/**
 * The agents the person's own chats run on by `agents`, as OpenCode lists them (`GET /agent`): the
 * first one that can run a chat, where its terminal begins. With `build` off and no agent `named`
 * to begin on, some versions begin some chats on `plan`: then that one too. None of `held`, whose
 * rules aren't theirs.
 */
export function chatAgents(agents: readonly unknown[], held: readonly string[], named: unknown) {
  const names = agents
    .filter(isRecord)
    .filter(({ mode, hidden }) => mode !== "subagent" && hidden !== true)
    .map(({ name }) => text(name) ?? "")
    .filter((name) => !held.includes(name));
  const both = !text(named) && !names.includes("build");
  return names.filter((name, index) => index === 0 || (both && name === "plan"));
}

const IN_HOME = /^(?:~(?=\/|$)|\$HOME)/u;
/**
 * Whether `rule`, one of an agent's finished ones, is `given`. OpenCode writes a pattern in the
 * person's home folder out: `homes` are what it can be.
 */
const isSame = (rule: Record<string, unknown>, given: OpenCodeRule, homes: readonly string[]) =>
  rule.permission === given.permission &&
  rule.action === given.action &&
  homes.some((home) => rule.pattern === given.pattern.replace(IN_HOME, () => home));

/** `given` in the order `rules` has them; undefined when those aren't exactly the same ones. */
function inOrder(
  rules: readonly Record<string, unknown>[],
  given: readonly OpenCodeRule[],
  homes: readonly string[],
): readonly OpenCodeRule[] | undefined {
  const left = [...given];
  const found = rules.flatMap((rule) => {
    const at = left.findIndex((each) => isSame(rule, each, homes));
    return at === -1 ? [] : left.splice(at, 1);
  });
  return left.length === 0 && found.length === rules.length ? found : undefined;
}

/**
 * The person's rules for `every` chat and an agent's `own` in the order they wrote them, which only
 * the agent's finished ones, `rules`, keep: those end with the ones for every chat, the agent's, and
 * mostly one OpenCode adds for a folder of its own. Undefined when they don't.
 */
function asWritten(
  rules: unknown,
  every: readonly OpenCodeRule[],
  own: readonly OpenCodeRule[],
  homes: readonly string[],
): { every: readonly OpenCodeRule[]; own: readonly OpenCodeRule[] } | undefined {
  if (!Array.isArray(rules) || !rules.every(isRecord)) return undefined;
  const last = rules.at(-1);
  const added = last?.permission === "external_directory" && last.action === "allow";
  for (const end of added ? [rules.length - 1, rules.length] : [rules.length]) {
    const middle = end - own.length;
    const start = middle - every.length;
    if (start < 0) continue;
    const first = inOrder(rules.slice(start, middle), every, homes);
    const second = inOrder(rules.slice(middle, end), own, homes);
    if (first !== undefined && second !== undefined) return { every: first, own: second };
  }
  return undefined;
}

const forbids = ({ action }: OpenCodeRule) => action === "deny";

/**
 * What the person forbids in `config`, as OpenCode reads it (`/config`), for every chat and for
 * the agents their own chats run on, `chats`: their rules from the first that forbids something
 * still, and what a second agent forbids. None when they forbid nothing. Which rules are theirs is
 * in `config`; their order is the one `agents` have them in, as OpenCode lists them (`GET /agent`).
 * Undefined when that can't be told.
 */
export function theirNo(
  config: Record<string, unknown>,
  agents: readonly unknown[],
  [first, second]: readonly string[] = [],
  homes: readonly string[] = [homedir()],
): readonly OpenCodeRule[] | undefined {
  const set = Object.entries(isRecord(config.agent) ? config.agent : {});
  // The settings can give an agent another name than the one it stands under.
  const of = (name?: string) =>
    set.flatMap(([key, agent]) =>
      isRecord(agent) && (text(agent.name) || key) === name ? rulesOf(agent.permission) : [],
    );
  const every = rulesOf(config.permission);
  // What the second forbids is the same in any order.
  const also = of(second).filter(forbids);
  if (![...every, ...of(first), ...also].some(forbids)) return [];
  // With no agent for a chat, any has the rules for every chat.
  const listed = agents
    .filter(isRecord)
    .find(({ name }) => first === undefined || text(name) === first);
  const theirs = asWritten(listed?.permission, every, of(text(listed?.name)), homes);
  if (theirs === undefined) return undefined;
  const rules = [
    ...theirs.every,
    ...(first === undefined ? [] : theirs.own),
    ...also,
    // No tool has a space in its name, so that end of one stands for nothing.
  ].map((rule) => ({ ...rule, permission: rule.permission.replace(/(?: \*)+$/u, "") }));
  const last = rules.findLastIndex(
    ({ permission, pattern, action }) => action !== "deny" && isAll(permission) && isAll(pattern),
  );
  const from = rules.findIndex((rule, index) => index > last && forbids(rule));
  return from === -1 ? [] : rules.slice(from);
}

/** The keys OpenCode takes one word for, and no table. */
const ONE_WORD = new Set(["todowrite", "question", "webfetch", "websearch", "doom_loop"]);

/** A key an object keeps in its place: one that is a number would come first. */
const inPlace = (key: string) => (/^\d+$/u.test(key) ? `${key} *` : key);

/** `rules`, those for the same target only once, as the last says. */
function targets(rules: readonly OpenCodeRule[]): string | Record<string, string> {
  const kept = new Map<string, string>();
  for (const { pattern, action } of rules) {
    if (isAll(pattern)) kept.clear();
    kept.delete(inPlace(pattern));
    kept.set(inPlace(pattern), action);
  }
  const [[first, action] = ["", ""]] = kept;
  return kept.size === 1 && isAll(first) ? action : Object.fromEntries(kept);
}

/**
 * `rules` as OpenCode's settings take them, which name a key only once. A whole name stands where
 * it came last, with all that was said of it until there; a pattern keeps each of its places, by
 * another way to write the same. One with no `*` has none: there a wider one says its no alone.
 */
function written(rules: readonly OpenCodeRule[]): OpenCodeRules {
  const table = new Map<string, string | Record<string, string>>();
  rules.forEach(({ permission }, index) => {
    if (/[*?]/u.test(permission)) {
      if (rules[index - 1]?.permission === permission) return;
      const end = rules.findIndex((each, at) => at > index && each.permission !== permission);
      let said = rules.slice(index, end === -1 ? undefined : end);
      let key = permission;
      if (table.has(key) && !key.includes("*")) {
        said = said.filter(({ action }) => action === "deny");
        key = key.replace("?", "*");
      }
      while (table.has(key)) key = key.replace("*", "**");
      return void (said.length > 0 && table.set(key, targets(said)));
    }
    if (rules.findLastIndex((each) => each.permission === permission) !== index) return;
    const said = targets(
      rules.slice(0, index + 1).filter((each) => matches(each.permission, permission)),
    );
    const key =
      typeof said !== "string" && ONE_WORD.has(permission) ? `${permission} *` : permission;
    table.delete(inPlace(key));
    table.set(inPlace(key), said);
  });
  return Object.fromEntries(table);
}

/**
 * The bot's rules, `ours`, with a person's no behind them, `theirs` (`theirNo`). What they forbid
 * is forbidden. Anything else they say there never lets more through than `ours`: it says again
 * what `ours` says of that tool, or asks. `kept` are the names of `ours` that a rule of theirs for
 * every tool doesn't take away.
 */
export function withTheirNo(
  ours: OpenCodeRules,
  theirs: readonly OpenCodeRule[],
  kept: (name: string) => boolean,
): OpenCodeRules {
  if (theirs.length === 0) return ours;
  const own = rulesOf(ours);
  const said = theirs.flatMap((rule): OpenCodeRule[] => {
    const { permission, pattern, action } = rule;
    const again = own.filter((each) => each.permission === permission);
    const now =
      action === "deny"
        ? [rule]
        : isAll(pattern) && !isAll(permission) && again.length > 0
          ? again
          : [{ ...rule, action: "ask" }];
    return isAll(permission) ? [...now, ...own.filter((each) => kept(each.permission))] : now;
  });
  return written([...own, ...said, ...own.filter(({ action }) => action === "deny")]);
}

/** Whether `rules`, an agent's finished ones, end with exactly `given`. */
export function endsWith(
  rules: readonly Record<string, unknown>[],
  given: OpenCodeRules,
  homes: readonly string[] = [homedir()],
): boolean {
  const wanted = rulesOf(given);
  const from = rules.length - wanted.length;
  return from >= 0 && wanted.every((rule, index) => isSame(rules[from + index]!, rule, homes));
}
