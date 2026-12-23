// The models Claude Code offers, as the Agent SDK's query reports them. The query is opened only to
// ask: its prompt never gives a message, so nothing reaches a model, and it is closed at once.

import type { ModelInfo, Options, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import type { AgentLimits, AgentModel } from "../adapter.ts";
import type { QueryLike, RunQuery } from "./launch.ts";

/** Claude Code's entry that points at its own default model; it is not a model of its own. */
const DEFAULT_ENTRY = "default";

/**
 * The report as the adapter gives it. The `default` entry is dropped, and the model it resolves to
 * is the default; with no such model, none is.
 */
export function claudeModels(reported: readonly ModelInfo[]): AgentModel[] {
  const pointer = reported.find((info) => info.value === DEFAULT_ENTRY)?.resolvedModel;
  const models = reported.filter((info) => info.value !== DEFAULT_ENTRY);
  const isDefault = (info: ModelInfo) =>
    pointer !== undefined && (info.value === pointer || info.resolvedModel === pointer);
  const first = models.findIndex(isDefault);
  return models.map((info, index) => ({
    id: info.value,
    name: info.displayName || info.value,
    ...(info.description ? { description: info.description } : {}),
    isDefault: index === first,
    efforts: info.supportsEffort === true ? [...(info.supportedEffortLevels ?? [])] : [],
    fast: info.supportsFastMode === true,
  }));
}

/** A prompt that gives no message and ends when `signal` aborts. */
// eslint-disable-next-line require-yield -- it gives nothing, so nothing reaches a model.
async function* silent(signal: AbortSignal): AsyncGenerator<SDKUserMessage> {
  if (signal.aborted) return;
  await new Promise<void>((resolve) =>
    signal.addEventListener("abort", () => resolve(), { once: true }),
  );
}

/**
 * Opens a query with `options`, asks it for its models, and closes it. Rejects when it gives none
 * or `signal` aborts first, an abort before the call included. `readLimits` asks the same query for
 * the plan's limits beside them.
 */
export async function readClaudeModels(
  run: RunQuery,
  options: Options,
  signal: AbortSignal,
  readLimits?: (query: QueryLike) => Promise<AgentLimits | undefined>,
): Promise<{ models: AgentModel[]; limits: AgentLimits | undefined }> {
  const done = new AbortController();
  const stop = () => done.abort();
  signal.addEventListener("abort", stop, { once: true });
  if (signal.aborted) stop();
  const query = run({ prompt: silent(done.signal), options });
  try {
    const stopped = new Promise<never>((_, reject) => {
      if (done.signal.aborted) reject(new Error("stopped"));
      done.signal.addEventListener("abort", () => reject(new Error("stopped")), { once: true });
    });
    stopped.catch(() => {});
    const [reported, limits] = await Promise.race([
      Promise.all([query.supportedModels(), readLimits?.(query)]),
      stopped,
    ]);
    if (!Array.isArray(reported)) throw new Error("Claude Code gave no list of models");
    return { models: claudeModels(reported), limits };
  } finally {
    signal.removeEventListener("abort", stop);
    done.abort();
    query.close();
  }
}
