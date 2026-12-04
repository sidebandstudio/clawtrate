// Accounts found for the person (bots.md section 5): the gateway's own finder,
// `openclaw.setup.detect`, looks on the gateway's computer for model accounts that are already
// there (a key in its environment, Codex with a credential saved, a model running locally) and
// Clawtrate offers what it finds where an account is connected. It is asked only on a connection
// with admin whose hello lists the method, once a connection; a finder that is slow, fails or
// times out shows nothing and holds nothing. What it finds is a hint: nothing here says signed in
// or ready, which only the gateway's own account read can say.

import { asRecord } from "./mapping.ts";

/** The gateway's finder: admin, on OpenClaw 2026.10.6 and later. */
export const SETUP_DETECT = "openclaw.setup.detect";

/**
 * How long a find may take. The finder answers with what it has found by 30 seconds
 * (`detectSetupInference`), so the answer it sends then still arrives.
 */
export const FIND_MS = 35_000;

/** The found rows kept: the finder names a few, one a kind. */
export const MAX_FOUND = 8;

/**
 * Where it was found, in the words the row says it: `key`, a provider's key in the gateway's
 * environment; `codex`, Codex with a credential saved on the gateway's computer (a ChatGPT
 * sign-in or a key: the finder doesn't say which); `local`, a
 * model running on it.
 */
export type FoundWhere = "key" | "codex" | "local";

export type FoundAccount = {
  /** The finder's kind, as its activation takes it back: `anthropic-api-key`, `codex-cli`, `provider-auto:<choice>`. */
  kind: string;
  /** The provider the found account runs models on: its model's provider. */
  provider: string;
  where: FoundWhere;
  /** The model the finder names for it, `<provider>/<model>`. */
  model: string;
  /** The finder's own name for it, such as "Ollama". */
  label: string;
};

/** What the finder found on one connection: kept with where it was asked. */
export type FoundAccounts = {
  /** The connection it was asked on: rows from another are never shown. */
  on: { gatewayId: string | null; target: number; connectedAt: number | null };
  rows: FoundAccount[];
};

const str = (value: unknown): string | null =>
  typeof value === "string" && value.trim().length > 0 ? value.trim() : null;

/**
 * The candidates in a finder's answer that Clawtrate offers, by OpenClaw's
 * `SystemAgentSetupDetectResult`. Left out: Claude Code, whose sign-in is not offered here; the
 * Gemini CLI, which the finder itself drops; `existing-model`, the gateway's default model, a
 * route already set rather than an account; `saved-auth:` sign-ins, which the gateway's account
 * read already lists with their owners; a utility model, which can't run a bot; and a Codex that
 * is only installed, with no credential saved.
 */
export function readFound(answer: unknown): FoundAccount[] {
  const candidates = asRecord(answer)?.candidates;
  if (!Array.isArray(candidates)) return [];
  const rows: FoundAccount[] = [];
  for (const raw of candidates) {
    const candidate = asRecord(raw);
    const kind = str(candidate?.kind);
    const model = str(candidate?.modelRef);
    if (!candidate || !kind || !model || candidate.modelTarget === "utility") continue;
    const provider = model.slice(0, Math.max(0, model.indexOf("/")));
    if (!provider) continue;
    const label = str(candidate.label) ?? provider;
    let where: FoundWhere | null = null;
    if (kind === "openai-api-key" || kind === "anthropic-api-key") where = "key";
    else if (kind === "codex-cli") {
      // A credential file is there: 2026.11.13 and later say so in `credentials`, for any
      // non-empty `auth.json`; 2026.10.6 only in its detail. Not that it is a ChatGPT sign-in.
      const saved =
        candidate.credentials === true ||
        (candidate.credentials === undefined &&
          (str(candidate.detail) ?? "").includes("stored credentials found"));
      if (saved) where = "codex";
    } else if (kind.startsWith("provider-auto:")) where = "local";
    if (!where || rows.some((row) => row.kind === kind)) continue;
    rows.push({ kind, provider: where === "codex" ? "openai" : provider, where, model, label });
    if (rows.length >= MAX_FOUND) break;
  }
  return rows;
}

/** The rows found on the connection `now`, or none: another connection's rows never show. */
export function foundOn(
  found: FoundAccounts | null | undefined,
  now: { gatewayId: string | null; target: number; connectedAt: number | null },
): FoundAccount[] {
  if (!found || now.gatewayId === null) return [];
  return found.on.gatewayId === now.gatewayId &&
    found.on.target === now.target &&
    found.on.connectedAt === now.connectedAt
    ? found.rows
    : [];
}

/**
 * The gateway's activation for one found account (OpenClaw's `openclaw.setup.activate`): admin,
 * single-flight on the gateway, and a real model request before anything is kept.
 */
export const SETUP_ACTIVATE = "openclaw.setup.activate";

/** How long an activation may take: its live model request is bounded by the gateway's own check. */
export const ACTIVATE_MS = 90_000;

/**
 * Whether one press connects a found account: only a key in the gateway's environment, which
 * activation for one bot reuses where it is, without saving, installing or switching on anything.
 * Codex's activation switches on OpenClaw's Codex plugin and may install its runtime, and a local
 * model's can configure a provider for the whole gateway: both connect the way they do today.
 */
export function connectsInOnePress(row: FoundAccount): boolean {
  return row.where === "key";
}

/**
 * The activation sent for a found key and the bot it is for: always named by the bot's id, so
 * OpenClaw writes only that bot's own model (and adds the model to `agents.defaults.models` where
 * that list exists, without which the bot couldn't run it), never the gateway's default route.
 * Never anything that saves a credential (`apiKey`, `authChoice`) or the automatic ladder.
 */
export function activationFor(
  botId: string,
  row: FoundAccount,
): { agentId: string; kind: string; modelRef: string } {
  if (!botId.trim()) throw new Error("A found account is connected for one bot only.");
  if (!connectsInOnePress(row)) throw new Error("That account connects the usual way.");
  return { agentId: botId, kind: row.kind, modelRef: row.model };
}

/**
 * The model an activation's answer says answered its live request, or null for a failure or an
 * answer that doesn't say (`SystemAgentSetupActivateResult`).
 */
export function activatedModel(answer: unknown): string | null {
  const record = asRecord(answer);
  return record?.ok === true ? str(record.modelRef) : null;
}
