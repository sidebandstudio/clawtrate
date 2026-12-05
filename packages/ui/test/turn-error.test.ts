// A failed turn is said once (parity F-301): the gateway's own row of the error is not a reply.
import { newRun, type Run, type TranscriptItem } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { echoesError } from "../src/Conversation.tsx";

const row = (text: string): TranscriptItem => ({
  id: "a:1",
  role: "assistant",
  timestamp: 1,
  blocks: [{ kind: "text", text }],
  model: null,
});
const failed = (message: string) =>
  ({ state: "failed", error: { message, kind: null } }) as unknown as Run;

describe("a failed turn's error, once", () => {
  it("F-301: the gateway's row of a failed run's error repeats it; a reply that had begun does not", () => {
    const error = "LLM request rejected: The scripted model was asked to fail.";
    expect(
      echoesError(
        row("LLM request rejected: The scripted model was asked to fail\\."),
        failed(error),
      ),
    ).toBe(true);
    expect(echoesError(row("Here is the first part of the"), failed(error))).toBe(false);
    expect(echoesError(row(""), failed(""))).toBe(false);
  });

  it("F-301: a card with words of its own never hides the row that holds the reason (#1277)", () => {
    const error = "Model request timed out after 120s.";
    const timedOut: Run = {
      ...failed(error),
      ending: { stopReason: "error", timeoutPhase: "model", providerStarted: true, status: null },
    };
    const notRun: Run = {
      ...newRun("run-1", { state: "running", origin: "local", bound: true }, 1),
      state: "failed",
      outcomeKnown: true,
      error: { message: error, kind: null },
    };
    const refused: Run = {
      ...failed(error),
      error: { message: error, kind: "not-started" },
    };
    expect(echoesError(row(error), timedOut)).toBe(false);
    expect(echoesError(row(error), notRun)).toBe(false);
    expect(echoesError(row(error), refused)).toBe(false);
  });
});
