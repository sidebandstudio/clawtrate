// A steer Codex was sent and hasn't answered may have reached it (#6093): when its program ends, its
// session closes or its time runs out, the adapter says so with an `UnansweredError`. One Codex
// refused, or was never sent, fails as any other call.
import { describe, expect, it } from "vitest";
import { UnansweredError, type Recording, type RecordingEntry } from "../../src/index.ts";
import { loadRecording } from "../recordings.ts";
import { closed, heldClock, playCodex, recordedText } from "./replay.ts";

const RECORDED = loadRecording("message_steering/codex_transcript.ndjson");
const STEER = RECORDED.entries.findIndex(
  (entry) => entry.type === "expect_outbound" && entry.label === "turn/steer",
);
const EXIT: RecordingEntry = { type: "runtime_exit", status: "error", error: { code: 1 } };

/** The recorded run with the steer sent, and `then` in place of all that followed it. */
const steered = (...then: RecordingEntry[]): Recording => ({
  ...RECORDED,
  entries: [...RECORDED.entries.slice(0, STEER + 1), ...then],
});

/** Its turn started, and `text` for the steer. */
async function running(recording: Recording, clock = heldClock().clock) {
  const play = playCodex(recording, {}, clock);
  const session = await play.open();
  const text = recordedText(play.recording, "turn/start");
  await session.startTurn({ turnId: "turn-1", text, files: [] });
  const steer = () =>
    session.steerTurn({ text: recordedText(RECORDED, "turn/steer") }).then(
      () => "taken",
      (error: unknown) => error,
    );
  const sent = () => play.sent.filter((frame) => frame.method === "turn/steer").length;
  return { play, session, steer, sent };
}

describe("#6093: a steer Codex never answered", () => {
  it("#6093: says it may have it when its program ends", async () => {
    const { steer, sent } = await running(steered(EXIT));
    const error = await steer();
    expect(error).toBeInstanceOf(UnansweredError);
    expect(error).toMatchObject({ goesOn: false });
    expect(sent()).toBe(1);
  });

  it("#6093: says it may have it when the session is closed", async () => {
    const { session, steer, sent } = await running(steered());
    const steering = steer();
    await expect.poll(sent).toBe(1);
    await session.close();
    const error = await steering;
    expect(error).toBeInstanceOf(UnansweredError);
    expect(error).toMatchObject({ goesOn: false });
  });

  it("#6093: says it may have it, and that it goes on, when its time runs out", async () => {
    const { clock, pass } = heldClock();
    const { session, steer, sent } = await running(steered(), clock);
    const steering = steer();
    await expect.poll(sent).toBe(1);
    pass(30_000);
    const error = await steering;
    expect(error).toBeInstanceOf(UnansweredError);
    expect(error).toMatchObject({
      goesOn: true,
      message: "Codex did not answer turn/steer in time",
    });
    await session.close();
  });

  it("#6093: a refusal of Codex's own isn't one", async () => {
    const { id } = RECORDED.entries
      .slice(STEER, STEER + 1)
      .map((entry) => (entry as { frame: { id: number } }).frame)[0]!;
    const refusal = { id, error: { code: -32600, message: "no active turn to steer" } };
    const { session, steer } = await running(
      steered({ type: "emit_inbound", label: "turn/steer", frame: refusal }),
    );
    const error = await steer();
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(UnansweredError);
    expect((error as Error).message).toContain("no active turn to steer");
    await session.close();
  });

  it("#6093: one sent after the program ended isn't one, and nothing of it goes out", async () => {
    const entries = [...RECORDED.entries.slice(0, STEER), EXIT];
    const { play, steer, sent } = await running({ ...RECORDED, entries });
    await play.events.until(closed);
    const error = await steer();
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(UnansweredError);
    expect(sent()).toBe(0);
  });
});
