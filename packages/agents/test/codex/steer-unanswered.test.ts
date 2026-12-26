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
const STEER_ID = (RECORDED.entries[STEER] as { frame: { id: number } }).frame.id;
const EXIT: RecordingEntry = { type: "runtime_exit", status: "error", error: { code: 1 } };

/** The recorded run with the steer sent, and `then` in place of all that followed it. */
const steered = (...then: RecordingEntry[]): Recording => ({
  ...RECORDED,
  entries: [...RECORDED.entries.slice(0, STEER + 1), ...then],
});

/** Its turn started, and `text` for the steer. */
async function running(
  recording: Recording,
  clock = heldClock().clock,
  holdAt: readonly string[] = [],
) {
  const play = playCodex(recording, { holdAt }, clock);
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
    expect(error).toMatchObject({ later: undefined });
    expect(sent()).toBe(1);
  });

  it("#6093: says it may have it when the session is closed", async () => {
    const { session, steer, sent } = await running(steered());
    const steering = steer();
    await expect.poll(sent).toBe(1);
    await session.close();
    const error = await steering;
    expect(error).toBeInstanceOf(UnansweredError);
    expect(error).toMatchObject({ later: undefined });
  });

  /** The steer sent and its time over, with `then` held back until `answers`. */
  async function silent(...then: RecordingEntry[]) {
    const { clock, pass } = heldClock();
    const e = await running(steered(...then), clock, then.length > 0 ? ["turn/steer"] : []);
    const steering = e.steer();
    await expect.poll(e.sent).toBe(1);
    pass(30_000);
    const error = (await steering) as UnansweredError;
    expect(error).toBeInstanceOf(UnansweredError);
    expect(error.message).toBe("Codex did not answer turn/steer in time");
    expect(error.later).toBeInstanceOf(Promise);
    return { ...e, later: error.later!, answers: () => e.play.player.release("turn/steer") };
  }
  const said = (more: object): RecordingEntry => ({
    type: "emit_inbound",
    label: "turn/steer",
    frame: { id: STEER_ID, ...more },
  });

  it("#6093: says it may have it when its time runs out, and later that it took it", async () => {
    const e = await silent(said({ result: { turnId: "any" } }));
    e.answers();
    expect(await e.later).toEqual({ took: true });
    await e.session.close();
  });

  it("#6093: says it may have it when its time runs out, and later that it refused it", async () => {
    const e = await silent(said({ error: { code: -32600, message: "no active turn to steer" } }));
    e.answers();
    expect(await e.later).toEqual({ took: false, why: "no active turn to steer" });
    await e.session.close();
  });

  it("#6093: says nothing more of one whose time ran out once the session is closed", async () => {
    const e = await silent();
    await e.session.close();
    expect(await e.later).toBeUndefined();
  });

  it("#6093: a refusal of Codex's own isn't one", async () => {
    const refusal = { id: STEER_ID, error: { code: -32600, message: "no active turn to steer" } };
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
