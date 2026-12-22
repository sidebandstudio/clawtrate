// What a program says it used, taken only as a count: a number that isn't one is left out.
import type { TokensUsed, UsageCount } from "./adapter.ts";

/** No conversation uses this much of anything: a larger number is not a count. */
const MOST = 1e12;
/** What a cost is counted in: a currency's code, or a word of the program's own such as "credits". */
const UNIT = /^[A-Za-z][A-Za-z_-]{0,15}$/u;

const isAmount = (value: unknown): value is number =>
  typeof value === "number" && value >= 0 && value <= MOST;
const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

export const NO_TOKENS: TokensUsed = { read: 0, reread: 0, written: 0 };

export const addTokens = (a: TokensUsed, b: TokensUsed): TokensUsed => ({
  read: a.read + b.read,
  reread: a.reread + b.reread,
  written: a.written + b.written,
});

/** `a` less `b`, each part of it: below zero where `b` has more. */
export const lessTokens = (a: TokensUsed, b: TokensUsed): TokensUsed => ({
  read: a.read - b.read,
  reread: a.reread - b.reread,
  written: a.written - b.written,
});

/** Three whole counts, or undefined for anything else. */
export function tokensUsed(value: unknown): TokensUsed | undefined {
  if (!isObject(value)) return undefined;
  const { read, reread, written } = value;
  return [read, reread, written].every((each) => isAmount(each) && Number.isInteger(each))
    ? ({ read, reread, written } as TokensUsed)
    : undefined;
}

/** What `value` counts, only that; undefined when nothing in it is a count, or all of it is zero. */
export function usageCount(value: unknown): UsageCount | undefined {
  if (!isObject(value)) return undefined;
  const tokens = tokensUsed(value.tokens);
  const { amount, unit } = isObject(value.cost) ? value.cost : {};
  const cost =
    isAmount(amount) && typeof unit === "string" && UNIT.test(unit) ? { amount, unit } : undefined;
  const used = tokens !== undefined && tokens.read + tokens.reread + tokens.written > 0;
  if (!used && !(cost !== undefined && cost.amount > 0)) return undefined;
  return { ...(tokens && { tokens }), ...(cost && { cost }) };
}
