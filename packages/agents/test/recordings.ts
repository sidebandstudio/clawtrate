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
  "limits_at_open/codex_transcript.ndjson",
  "said_twice/codex_transcript.ndjson",
  "command_output_streaming/claude_transcript.ndjson",
  "tool_call_denied_write/claude_transcript.ndjson",
  "turn_interrupt_mid_tool/claude_transcript.ndjson",
  "multi_turn_restart/claude_transcript.ndjson",
  "message_steering/claude_transcript.ndjson",
  "usage_limit/claude_transcript.ndjson",
  "claude_result_is_error/claude_transcript.ndjson",
  // Hand-made in this adapter's frames, not recorded traffic: no recording has these cases.
  "ask_user_question/claude_transcript.ndjson",
  "steer_folded/claude_transcript.ndjson",
  "stop_with_queued_steer/claude_transcript.ndjson",
  "resume_missing_result/claude_transcript.ndjson",
  "resume_missing_stderr/claude_transcript.ndjson",
  "tool_server/claude_transcript.ndjson",
  "secret_echo/claude_transcript.ndjson",
  "rate_limits/claude_transcript.ndjson",
];

export function readRecording(name: string): string {
  return readFileSync(new URL(`./recordings/${name}`, import.meta.url), "utf8");
}

export function loadRecording(name: string): Recording {
  return parseRecording(readRecording(name));
}
