// Past calls in the fixture mode, on the open task (`calls=` in the address), as the engine client
// folds them into the state (calls.ts):
//   &calls=history   an engine that keeps calls, with four ended calls in the task, and a message
//                    from a call the task no longer keeps, drawn as any message
//   &calls=on        the same, and a fifth call on now, started on another device
//   &calls=none      an engine that offers no calls
import type { ClawtrateState, TranscriptItem } from "@clawtrate/core";
import { withCalls } from "./calls.ts";

export function callScene(scene: string | null, state: ClawtrateState, key: string, now: number) {
  if (scene === "none") return { ...state, connection: { ...state.connection, calls: false } };
  const engine: ClawtrateState = {
    ...state,
    connection: { ...state.connection, engine: true, calls: true, computer: "this Mac" },
  };
  if (scene !== "history" && scene !== "on") return state;
  const shown = withCalls(engine, key, now);
  const held = shown.transcripts[key]!;
  // Said on a call older than the newest the task keeps: its call is not in the state.
  const gone: TranscriptItem = {
    id: "call-gone-1",
    role: "user",
    timestamp: now - 55 * 60_000,
    blocks: [{ kind: "text", text: "Is the archive disk still mounted?" }],
    model: null,
    messageId: "call-gone-1",
    callId: "call-gone",
  };
  const transcript = {
    ...held,
    items: [...held.items, gone].sort((a, b) => (a.timestamp ?? 0) - (b.timestamp ?? 0)),
  };
  if (scene === "on") return { ...shown, transcripts: { ...shown.transcripts, [key]: transcript } };
  return {
    ...shown,
    transcripts: {
      ...shown.transcripts,
      [key]: {
        ...transcript,
        calls: (transcript.calls ?? []).filter((call) => call.ended !== null),
        items: transcript.items.filter((item) => item.callId !== "call-live"),
      },
    },
  };
}
