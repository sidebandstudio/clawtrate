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
 * The gateway's activation of what its finder found: admin, on 2026.10.6 and later. For Claude
 * Code (`kind: "claude-cli"`) it runs one test turn through the program and, only when that
 * answers, points the bot at it (docs/research/claude-code-sign-in.md).
 */
export const SETUP_ACTIVATE = "openclaw.setup.activate";

/**
 * How long a find may take. The finder answers with what it has found by 30 seconds
 * (`detectSetupInference`), so the answer it sends then still arrives.
 */
export const FIND_MS = 35_000;

/**
 * How long an activation may take: the gateway's test turn has 90 seconds
 * (`SETUP_INFERENCE_TEST_TIMEOUT_MS`), then it writes the config and applies it.
 */
export const ACTIVATE_MS = 120_000;

/** What switching a bot to Claude Code's sign-in did, as the gateway answered and the config reads. */
export type ClaudeCodeSwitch = {
  /**
   * The gateway's test turn through Claude Code answered and it set the bot's model; false when the
   * gateway refused or its test failed; null when it didn't answer, so whether it did is unconfirmed.
   */
  switched: boolean | null;
  /** Why it didn't, or why that is unconfirmed, in plain words; null when it did. */
  problem: string | null;
  /**
   * The bot's own model before and after, when it changed, and the id of this switch, which its
   * Undo (`undoSwitchToClaudeCode`) names.
   */
  modelChange: { before: string | null; after: string | null; id: number } | null;
};

/** Said when an Undo of a switch to Claude Code has no record of that switch: nothing is sent. */
export const SWITCH_NOT_KEPT =
  "Undo couldn't run: Clawtrate has no record of what the switch changed.";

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
  /**
   * The finder's model for Claude Code on the gateway's computer (`claude-cli/<model>`), when it
   * lists the program and the gateway offers its activation (#934); otherwise null. The finder
   * only finds the program: whether it is signed in is known once activation's test turn answers.
   */
  claudeCode: string | null;
};

type Stamp = FoundAccounts["on"];

const str = (value: unknown): string | null =>
  typeof value === "string" && value.trim().length > 0 ? value.trim() : null;

/**
 * The candidates in a finder's answer that Clawtrate offers, by OpenClaw's
 * `SystemAgentSetupDetectResult`. Left out: Claude Code, which the Claude tile offers instead
 * (`readClaudeCode`); the Gemini CLI, which the finder itself drops; `existing-model`, the
 * gateway's default model, a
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

/** The finder's Claude Code model, `claude-cli/<model>`, or null when it lists no Claude Code. */
export function readClaudeCode(answer: unknown): string | null {
  const candidates = asRecord(answer)?.candidates;
  if (!Array.isArray(candidates)) return null;
  for (const raw of candidates) {
    const candidate = asRecord(raw);
    const model = str(candidate?.modelRef);
    if (candidate?.kind === "claude-cli" && model?.startsWith("claude-cli/")) return model;
  }
  return null;
}

const foundHere = (found: FoundAccounts | null | undefined, now: Stamp): found is FoundAccounts =>
  !!found &&
  now.gatewayId !== null &&
  found.on.gatewayId === now.gatewayId &&
  found.on.target === now.target &&
  found.on.connectedAt === now.connectedAt;

/** The rows found on the connection `now`, or none: another connection's rows never show. */
export function foundOn(found: FoundAccounts | null | undefined, now: Stamp): FoundAccount[] {
  return foundHere(found, now) ? found.rows : [];
}

/** The Claude Code found on the connection `now`, or null. */
export function claudeCodeOn(found: FoundAccounts | null | undefined, now: Stamp): string | null {
  return foundHere(found, now) ? found.claudeCode : null;
}
