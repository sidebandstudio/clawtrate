import { describe, expect, it } from "vitest";
import { readRecording } from "../recordings.ts";
import { HAND_MADE, handMadeText } from "./handmade.ts";

// Every frame of a hand-made recording is typed against the protocol in handmade.ts, so the
// typecheck refuses one that drifts from the real shape; this keeps the files on disk to it.
describe("the hand-made recordings", () => {
  it.each(Object.keys(HAND_MADE))("%s is written from its typed source", (scenario) => {
    const text = readRecording(`${scenario}/codex_transcript.ndjson`);
    expect(text, "run: node packages/agents/test/codex/handmade.ts").toBe(handMadeText(scenario));
    expect(JSON.parse(text.split("\n")[0]!).metadata.handMade).toBe(true);
  });
});
