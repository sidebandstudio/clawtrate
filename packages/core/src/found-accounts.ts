// Accounts found for the person (bots.md section 5): the gateway's own finder,
// `openclaw.setup.detect`, looks on the gateway's computer for model accounts that are already
// there (a key in its environment, Codex with a credential saved, a model running locally) and
// Clawtrate offers what it finds where an account is connected. It is asked only on a connection
// with admin whose hello lists the method, once a connection; a finder that is slow, fails or
// times out shows nothing and holds nothing. What it finds is a hint: nothing here says signed in
// or ready, which only the gateway's own account read can say.

/** What switching a bot to Claude Code's sign-in did, as the gateway answered and the config reads. */
export type ClaudeCodeSwitch = {
  /**
   * The gateway's test turn through Claude Code answered and it set the bot's model; false when the
   * gateway refused or its test failed; null when it didn't answer, so whether it did is unconfirmed.
   */
  switched: boolean | null;
  /**
   * Why it didn't, or why that is unconfirmed, in plain words; with `switched` true, that the bot's
   * model read after it is another, set since; otherwise null.
   */
  problem: string | null;
  /**
   * The bot's own model as Clawtrate last read it before the switch, and as the latest settings
   * show it; null when they don't show the switch. Activation doesn't say what it replaced, so
   * `before` may not be.
   */
  modelChange: { before: string | null; after: string | null } | null;
};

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
