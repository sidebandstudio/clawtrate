import { readFileSync } from "node:fs";
import { parseRecording, type Recording } from "../src/index.ts";

/** The recordings brought over, by scenario and file. */
export const RECORDINGS = [
  "simple/codex_transcript.ndjson",
  "simple/claude_transcript.ndjson",
  "tool_call_read_only_on_request/codex_transcript.ndjson",
  "turn_interrupt/codex_transcript.ndjson",
  "plan_questions/codex_transcript.ndjson",
  "provider_thread_resume/codex_transcript.ndjson",
  "message_steering/codex_transcript.ndjson",
  // Hand-made in this client's frames, not recorded traffic: no recording has these cases.
  // Written from test/codex/handmade.ts.
  "file_change_declined/codex_transcript.ndjson",
  "usage_limit/codex_transcript.ndjson",
  "process_ended/codex_transcript.ndjson",
  "late_item/codex_transcript.ndjson",
  "resume_gone/codex_transcript.ndjson",
  "secrets_in_output/codex_transcript.ndjson",
];

export function readRecording(name: string): string {
  return readFileSync(new URL(`./recordings/${name}`, import.meta.url), "utf8");
}

export function loadRecording(name: string): Recording {
  return parseRecording(readRecording(name));
}
