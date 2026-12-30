// The API equivalent on the Usage page: what the tokens a run reported would cost at API prices: as
// its program worked it out where it did, else at the makers' published prices. Never a bill: a
// subscription is paid for by its plan. A model with no published price here (an agent's default,
// an alias, a model priced by prompt size) is left out, and the page says how much of the use the
// prices cover.
import type { UsageByModel, UsageTokenCounts } from "@clawtrate/core";

/** Where the prices were read, and when. Update both with the prices. */
export const PRICE_SOURCES = {
  claude: { url: "https://platform.claude.com/docs/en/about-claude/pricing", read: "2026-12-22" },
  codex: { url: "https://developers.openai.com/api/docs/pricing", read: "2026-12-22" },
} as const;

/** US dollars for a million tokens: new input, cached input read again, and output. */
export type Price = { input: number; cached: number; output: number };

const p = (input: number, cached: number, output: number): Price => ({ input, cached, output });

/**
 * Each model's standard price, by its API id. Claude: the base input, "cache hits & refreshes" and
 * output columns. Codex: the standard tier's short-context input, cached input and output columns.
 * Claude Haiku 5.5 is priced by prompt size, which a run doesn't report: it is left out.
 */
export const PRICES: Record<"claude" | "codex", Record<string, Price>> = {
  claude: {
    "claude-fable-5-2": p(8, 0.2, 40),
    "claude-fable-5-1": p(10, 0.25, 50),
    "claude-fable-5": p(10, 1, 50),
    "claude-opus-5-6": p(4, 0.2, 20),
    "claude-opus-5-5": p(4, 0.2, 20),
    "claude-opus-5": p(5, 0.5, 25),
    "claude-opus-4-8": p(5, 0.5, 25),
    "claude-opus-4-7": p(5, 0.5, 25),
    "claude-opus-4-6": p(5, 0.5, 25),
    "claude-opus-4-5": p(5, 0.5, 25),
    "claude-opus-4-1": p(15, 1.5, 75),
    "claude-opus-4": p(15, 1.5, 75),
    "claude-sonnet-5-6": p(2, 0.1, 10),
    "claude-sonnet-5-5": p(2, 0.1, 10),
    "claude-sonnet-5": p(2, 0.2, 10),
    "claude-sonnet-4-6": p(3, 0.3, 15),
    "claude-sonnet-4-5": p(3, 0.3, 15),
    "claude-sonnet-4": p(3, 0.3, 15),
    "claude-haiku-4-5": p(1, 0.1, 5),
  },
  codex: {
    "gpt-6.3-astra": p(8, 0.4, 40),
    "gpt-6.2-astra": p(8, 0.4, 40),
    "gpt-6-astra": p(10, 1, 50),
    "gpt-6.2-sol": p(2, 0.1, 10),
    "gpt-6.1-sol": p(2, 0.1, 10),
    "gpt-6-sol": p(2, 0.2, 10),
    "gpt-6.1-terra": p(1, 0.05, 5),
    "gpt-6-luna": p(0.1, 0.01, 0.5),
    "gpt-5.6-sol": p(5, 0.5, 30),
    "gpt-5.6-terra": p(2, 0.2, 12),
    "gpt-5.6-luna": p(0.2, 0.02, 1.2),
    "gpt-5.5": p(5, 0.5, 30),
    "gpt-5.4": p(2.5, 0.25, 15),
    "gpt-5.4-mini": p(0.75, 0.075, 4.5),
    "gpt-5.4-nano": p(0.2, 0.02, 1.25),
    "gpt-5.3-codex": p(1.75, 0.175, 14),
    "gpt-5.2": p(1.75, 0.175, 14),
    "gpt-5.1": p(1.25, 0.125, 10),
    "gpt-4.1": p(2, 0.5, 8),
    "gpt-4.1-mini": p(0.4, 0.1, 1.6),
    "gpt-4o": p(2.5, 1.25, 10),
    "gpt-4o-mini": p(0.15, 0.075, 0.6),
  },
};

/**
 * A model's price, or null when it has none here. The id is read as the agent reports it, in any
 * case, with a context note ("[1m]") or a release date ("-20261001") after it set aside: a
 * larger-context price is not the standard one, so such a model is left out.
 */
export function priceOf(agent: string, model: string | null): Price | null {
  if (model === null || (agent !== "claude" && agent !== "codex")) return null;
  const id = model.trim().toLowerCase();
  if (id.includes("[")) return null;
  const plain = id.replace(/-\d{8}$/, "");
  return PRICES[agent][plain] ?? null;
}

/** What tokens would cost at a price, in US dollars. */
export const costOf = (price: Price, tokens: Omit<UsageTokenCounts, "total">): number =>
  (tokens.input * price.input + tokens.cached * price.cached + tokens.output * price.output) / 1e6;

/**
 * What a model's tokens would cost: the cost its program gave for some of its runs, and the
 * published price of the tokens left; and how many tokens that covers. Null when neither is known.
 */
export function equivalentOf({
  agent,
  model,
  tokens,
  costed,
}: UsageByModel): { usd: number; tokens: number } | null {
  const price = priceOf(agent, model);
  if (price === null) return costed ? { usd: costed.usd, tokens: costed.tokens.total } : null;
  const left = (kind: "input" | "cached" | "output") =>
    Math.max(0, tokens[kind] - (costed?.tokens[kind] ?? 0));
  return {
    usd:
      (costed?.usd ?? 0) +
      costOf(price, { input: left("input"), cached: left("cached"), output: left("output") }),
    tokens: tokens.total,
  };
}

/**
 * The API equivalent of what each model used, and the share of the tokens it covers: tokens of a
 * model with no price and no reported cost are in no dollar. Null when that is all of them, and no
 * program gave a cost without its tokens.
 */
export function apiEquivalent(
  byModel: readonly UsageByModel[],
): { usd: number; covered: number } | null {
  let usd = 0;
  let covered = 0;
  let all = 0;
  for (const used of byModel) {
    all += used.tokens.total;
    const cost = equivalentOf(used);
    if (cost === null) continue;
    usd += cost.usd;
    covered += cost.tokens;
  }
  return covered === 0 && usd === 0 ? null : { usd, covered: all === 0 ? 1 : covered / all };
}
