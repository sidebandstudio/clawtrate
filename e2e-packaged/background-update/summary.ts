// The Background update workflow's summary job (.github/workflows/background-update.yml):
//
//   node e2e-packaged/background-update/summary.ts
//
// Reads each round's answer, as its job gave it, from FIRST, LET_IN and REHEARSAL. Writes
// background-update-summary.json and the step summary, and exits 1 when the run failed.

import { appendFileSync, writeFileSync } from "node:fs";
import { REHEARSED, summarize, summaryMarkdown, type RoundResult } from "./verdict.ts";

const { FROM: from, TO: to, REHEARSE, FIRST, LET_IN, REHEARSAL } = process.env;
if (!from || !to) throw new Error("FROM and TO are needed");

function read(answer: string | undefined): RoundResult | null {
  try {
    return JSON.parse(answer ?? "") as RoundResult | null;
  } catch {
    return null;
  }
}

const summary = summarize(from, to, REHEARSE === "true", {
  first: read(FIRST),
  "let-in": read(LET_IN),
  rehearse: read(REHEARSAL),
});
writeFileSync("background-update-summary.json", JSON.stringify(summary, null, 2) + "\n");
const text = summaryMarkdown(summary);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text);
console.log(text);
if (summary.verdict === "rehearsed") console.log(`::notice::${REHEARSED}`);
process.exitCode = summary.verdict === "failed" ? 1 : 0;
