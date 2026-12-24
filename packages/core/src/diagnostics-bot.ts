// What Get help was opened from (#1649), and the reason a gateway's words give for a failed run,
// which a run's failure line still reads.

import type { FailureReason } from "./runs.ts";

/** What Help was opened from: a bot, and the run or routine that failed. */
export type HelpSubject = {
  botId: string;
  /** A message the gateway couldn't run, or a run that failed: its task and run. */
  run?: { key: string; runId: string };
  /** A routine whose run failed, by its id. */
  routine?: string;
  /**
   * A refused attempt at a computer's screen. `"node"` when the refusal arrived wrapped from a
   * connected machine.
   */
  desktop?: true | "node";
};

/**
 * The reason the gateway's fixed sentences give for a failure, where the live end's typed reason
 * isn't held (history keeps only the words), as a scripted provider answering 401, 402 and 429
 * made OpenClaw 2026.10.6 and 2026.11.10 write them, live and in history; a summary of every model
 * failing (`All models failed (N): provider/model: ... (reason)`) carries the reason in brackets
 * at its end (optionally followed by an auth re-authentication hint). A timeout's words weren't
 * measured: its typed reason and the gateway's own time-limit ending say it.
 */
const WORDS: ReadonlyArray<[RegExp, FailureReason]> = [
  [
    /\bAll models failed \(\d+\): [^\r\n]* \((?:auth|auth_permanent)\)(?:\. (?:Re-authenticate with:|Authenticate in Gemini CLI directly,)[^\r\n]*)?\s*$/m,
    "auth",
  ],
  [/\bAll models failed \(\d+\): [^\r\n]* \(billing\)\s*$/m, "billing"],
  [/\bAll models failed \(\d+\): [^\r\n]* \((?:rate_limit|overloaded)\)\s*$/m, "rate-limit"],
  [/\bAll models failed \(\d+\): [^\r\n]* \(timeout\)\s*$/m, "timeout"],
  [/\bCouldn['’]t sign in to the AI service\b/i, "auth"],
  [/\bhas auth issue\b/i, "auth"],
  [/\b(?:returned|reported) a billing (?:error|problem)\b/i, "billing"],
  [/\bRate limit reached\b/i, "rate-limit"],
  [/\bThe AI service needs a short break\b/i, "rate-limit"],
  [/\bRate-limit recovery stopped\b/i, "rate-limit"],
];

/** The reason a gateway's words give, or null when they give none Help knows. */
export function reasonFromWords(text: string | null | undefined): FailureReason | null {
  if (typeof text !== "string") return null;
  for (const [pattern, reason] of WORDS) if (pattern.test(text)) return reason;
  return null;
}

export const ATTEMPT_FAILURE_WORDS: Readonly<Record<FailureReason, string>> = {
  auth: "The provider refused the last attempt's sign-in.",
  billing: "The provider refused the last attempt for billing.",
  "rate-limit": "The provider limited the last attempt's requests.",
  timeout: "The last attempt timed out.",
};
