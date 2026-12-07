import { readFileSync } from "node:fs";
import { parseRecording, type Recording } from "../src/index.ts";

/** The recordings brought over, by scenario and file. */
export const RECORDINGS = [
  "simple/codex_transcript.ndjson",
  "simple/claude_transcript.ndjson",
  "tool_call_read_only_on_request/codex_transcript.ndjson",
  "turn_interrupt/codex_transcript.ndjson",
];

export function readRecording(name: string): string {
  return readFileSync(new URL(`./recordings/${name}`, import.meta.url), "utf8");
}

export function loadRecording(name: string): Recording {
  return parseRecording(readRecording(name));
}
