// What Claude Code's results say was used. `modelUsage` and `total_cost_usd` count its conversation
// so far, its helpers and a call cut short included; `usage` counts one turn, and only the calls of
// the conversation's own model loop.
import type { SDKResultMessage } from "@anthropic-ai/claude-agent-sdk";
import type { TokensUsed, UsageCount } from "../adapter.ts";
import { NO_TOKENS, tokensUsed, usageCount } from "../usage.ts";

/** The conversation's running total, or undefined for a result that carries none. */
export function conversationUsed(result: SDKResultMessage): UsageCount | undefined {
  // One that never reached the model, or came of a crash, names no model and counts nothing.
  const models = Object.values(result.modelUsage ?? {});
  const sum = (count: (model: (typeof models)[number]) => number) =>
    models.reduce((total, model) => total + count(model), 0);
  return models.length === 0
    ? undefined
    : usageCount({
        tokens: {
          read: sum((model) => model.inputTokens + model.cacheCreationInputTokens),
          reread: sum((model) => model.cacheReadInputTokens),
          written: sum((model) => model.outputTokens),
        },
        cost: { amount: result.total_cost_usd, unit: "USD" },
      });
}

/** What the result's own turn used in the conversation's own model loop. */
export function loopUsed({ usage }: SDKResultMessage): TokensUsed {
  const counts = {
    read: (usage?.input_tokens ?? 0) + (usage?.cache_creation_input_tokens ?? 0),
    reread: usage?.cache_read_input_tokens ?? 0,
    written: usage?.output_tokens ?? 0,
  };
  return tokensUsed(counts) ?? NO_TOKENS;
}
