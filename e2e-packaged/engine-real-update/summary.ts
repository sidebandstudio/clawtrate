// The Engine real update workflow's summary job (.github/workflows/engine-real-update.yml):
//
//   node e2e-packaged/engine-real-update/summary.ts <results folder>
//
// Reads <results>/engine-real-update-<round>/<round>.json for each round. The job downloads them by
// the artifact IDs the round jobs gave as outputs, never by name: a round run again uploads a
// second artifact of the same name, and only its own ID says which is the attempt that counts.
// Writes engine-real-update-summary.json and the step summary, and exits 1 only when the run failed.

import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const ROUNDS = ["idle", "busy"] as const;
export type Verdict = "passed" | "failed" | "skipped" | "inconclusive";

/** A round's verdict as its result file says it; `failed` for a round that left none. */
export function roundVerdict(text: string | undefined): Verdict {
  if (text === undefined) return "failed";
  try {
    const verdict = (JSON.parse(text) as { verdict?: unknown }).verdict;
    return verdict === "passed" || verdict === "skipped" || verdict === "inconclusive"
      ? verdict
      : "failed";
  } catch {
    return "failed";
  }
}

/** The run's verdict from its rounds': failed, then inconclusive, then skipped only when all were. */
export function runVerdict(rounds: Readonly<Record<string, Verdict>>): Verdict {
  const all = Object.values(rounds);
  if (all.includes("failed")) return "failed";
  if (all.includes("inconclusive")) return "inconclusive";
  return all.every((each) => each === "skipped") ? "skipped" : "passed";
}

if (import.meta.main) {
  const [folder] = process.argv.slice(2);
  if (!folder) throw new Error("usage: summary.ts <results>");
  const read = (round: string): string | undefined => {
    try {
      return readFileSync(join(folder, `engine-real-update-${round}`, `${round}.json`), "utf8");
    } catch {
      return undefined;
    }
  };
  const rounds = Object.fromEntries(ROUNDS.map((round) => [round, roundVerdict(read(round))]));
  const verdict = runVerdict(rounds);
  const summary = {
    previous: process.env.PREVIOUS,
    candidate: process.env.CANDIDATE,
    verdict,
    rounds,
  };
  writeFileSync("engine-real-update-summary.json", JSON.stringify(summary, null, 2) + "\n");
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      `Engine real update ${summary.previous} to ${summary.candidate}: ${verdict} (idle ${rounds.idle}, busy ${rounds.busy})\n`,
    );
  }
  console.log(JSON.stringify(summary));
  if (verdict === "failed") process.exit(1);
}
