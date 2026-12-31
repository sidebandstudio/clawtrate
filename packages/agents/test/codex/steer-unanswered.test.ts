// A steer Codex was sent and hasn't answered may have reached it (#6093): when its program ends, its
// session closes or its time runs out, the adapter says so with an `UnansweredError`. One Codex
// refused, or was never sent, fails as any other call. One it answered is open until Codex says it
// took it, as an item of its own (#6228).
import type * as crypto from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { UnansweredError, type Recording, type RecordingEntry } from "../../src/index.ts";
import { loadRecording } from "../recordings.ts";
import { closed, heldClock, playCodex, recordedText } from "./replay.ts";

/** The id each steer goes with, so that a recorded item can name it. */
const OURS = "00000000-0000-4000-8000-00000000beef";
vi.mock("node:crypto", async (original) => ({
  ...(await original<typeof crypto>()),
  randomUUID: () => OURS,
}));

const RECORDED = loadRecording("message_steering/codex_transcript.ndjson");
const STEER = RECORDED.entries.findIndex(
  (entry) => entry.type === "expect_outbound" && entry.label === "turn/steer",
);
const STEER_ID = (RECORDED.entries[STEER] as { frame: { id: number } }).frame.id;
const EXIT: RecordingEntry = { type: "runtime_exit", status: "error", error: { code: 1 } };

/** What followed the steer in the recording: a message it takes names the id it went with. */
const AFTER = RECORDED.entries.slice(STEER + 1).map((entry): RecordingEntry => {
  const { params } =
    (entry as { frame?: { params?: { item?: { clientId?: unknown } } } }).frame ?? {};
  if (entry.type !== "emit_inbound" || typeof params?.item?.clientId !== "string") return entry;
  const item = { ...params.item, clientId: OURS };
  return { ...entry, frame: { ...(entry.frame as object), params: { ...params, item } } };
});
const isMessage = (entry: RecordingEntry) =>
  (entry as { frame?: { params?: { item?: { type?: unknown } } } }).frame?.params?.item?.type ===
  "userMessage";
/** The items of the run's own message, and of the steer once Codex takes it: started and completed. */
const [OWN, TAKEN] = [AFTER.filter(isMessage).slice(0, 2), AFTER.filter(isMessage).slice(2)];
/** Up to the run's own message: the steer is answered, and not taken yet. */
const ANSWERED = AFTER.slice(0, AFTER.indexOf(OWN[1]!) + 1);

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
    const e = await silent(said({ result: { turnId: "any" } }), ...TAKEN);
    e.answers();
    expect(await e.later).toEqual({ took: true });
    await e.session.close();
  });

  it("#6286: takes Codex's item for it when its answer never comes", async () => {
    const { clock, pass } = heldClock();
    const e = await running(steered(...TAKEN), clock);
    const steering = e.steer();
    await expect.poll(e.sent).toBe(1);
    for (let i = 0; i < 30; i += 1) await new Promise((done) => setImmediate(done));
    pass(30_000);
    expect(await steering).toBe("taken");
    await e.session.close();
  });

  it("#6286: says later that it took it by its item alone", async () => {
    // Held back under the name of the answer that never comes.
    const [started, completed] = TAKEN;
    const e = await silent({ ...started, label: "turn/steer" } as RecordingEntry, completed!);
    e.answers();
    expect(await e.later).toEqual({ took: true });
    await e.session.close();
  });

  it("#6228: says nothing more of one it answered late and never took", async () => {
    const e = await silent(said({ result: { turnId: "any" } }));
    e.answers();
    await e.session.close();
    expect(await e.later).toBeUndefined();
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

describe("#6228: a steer Codex answered and hasn't taken", () => {
  const settled = async () => {
    for (let i = 0; i < 20; i += 1) await new Promise((done) => setImmediate(done));
  };
  /** The steer sent, with `then` after it: how it went once that is known, and whether it was written. */
  async function sent(...then: RecordingEntry[]) {
    const e = await running(steered(...then));
    const at = { fate: "open" as unknown, written: false };
    const text = recordedText(RECORDED, "turn/steer");
    e.session.steerTurn({ text, written: () => (at.written = true) }).then(
      () => (at.fate = "taken"),
      (error: unknown) => (at.fate = error),
    );
    await expect.poll(e.sent).toBe(1);
    await settled();
    return { ...e, at };
  }

  it("#6228: is open until Codex takes it", async () => {
    const e = await sent(...ANSWERED);
    expect(e.at).toEqual({ fate: "open", written: true });
    await e.session.close();
    await settled();
    // Closed from here, with the rest of what Codex said unread.
    expect(e.at.fate).toBeInstanceOf(UnansweredError);
  });

  it("#6228: is taken in one more round of the same run when it comes as the run ends", async () => {
    // Recorded so: the run's own answer is whole before Codex takes the steer.
    const { at, play } = await sent(...AFTER);
    await play.events.until(closed);
    expect(at.fate).toBe("taken");
    expect(play.events.of("turn_ended").map(({ outcome }) => outcome)).toEqual(["finished"]);
  });

  it("#7816: says it was taken as Codex takes it, after the run's own answer and before the next", async () => {
    const e = await running(steered(...AFTER));
    const order: string[] = [];
    e.session.subscribe((event) => {
      if (event.type === "message" && !event.streaming) order.push(event.text);
    });
    const text = recordedText(RECORDED, "turn/steer");
    void e.session.steerTurn({ text, taken: () => order.push("taken") });
    await e.play.events.until(closed);
    expect(order).toEqual([
      "steering fixture initial response",
      "taken",
      "steering fixture observed",
    ]);
  });

  it("#6228: was surely not taken when Codex ends first", async () => {
    const { at, play } = await sent(...ANSWERED, EXIT);
    await play.events.until(closed);
    await settled();
    expect(at.fate).toBeInstanceOf(Error);
    expect(at.fate).not.toBeInstanceOf(UnansweredError);
  });

  it("#6228: was taken when that is the last Codex says", async () => {
    const { at, play } = await sent(...ANSWERED, ...TAKEN, EXIT);
    await play.events.until(closed);
    await settled();
    expect(at.fate).toBe("taken");
  });

  /** A Stop asked and answered, with what Codex says `meanwhile`: it ends the run and lists no command. */
  const stopping = (...meanwhile: RecordingEntry[]): RecordingEntry[] => {
    const { threadId, expectedTurnId: turnId } = (
      RECORDED.entries[STEER] as { frame: { params: Record<string, string> } }
    ).frame.params;
    const asks = (id: number, method: string, params: object): RecordingEntry => ({
      ...{ type: "expect_outbound", label: method },
      frame: { id, method, params },
    });
    const says = (label: string, frame: object): RecordingEntry => ({
      ...{ type: "emit_inbound", label },
      frame,
    });
    const over = { id: turnId, items: [], status: "interrupted", error: null };
    const LIST = "thread/backgroundTerminals/list";
    return [
      asks(101, "turn/interrupt", { threadId, turnId }),
      ...meanwhile,
      says("turn/completed", { method: "turn/completed", params: { threadId, turn: over } }),
      says("turn/interrupt", { id: 101, result: {} }),
      asks(102, LIST, { threadId, cursor: null }),
      says(LIST, { id: 102, error: { code: -32601, message: "unknown method" } }),
    ];
  };

  it("#6228: was surely not taken when a Stop ends the run first, and was when Codex takes it in that moment", async () => {
    for (const [meanwhile, taken] of [
      [[], false],
      [TAKEN, true],
    ] as const) {
      const e = await sent(...ANSWERED, ...stopping(...meanwhile));
      expect(e.at.fate).toBe("open");
      await e.session.interruptTurn();
      await settled();
      expect(e.play.events.of("turn_ended").map(({ outcome }) => outcome)).toEqual(["stopped"]);
      if (taken) expect(e.at.fate).toBe("taken");
      else {
        expect(e.at.fate).toBeInstanceOf(Error);
        expect(e.at.fate).not.toBeInstanceOf(UnansweredError);
      }
      await e.session.close();
    }
  });

  it("#6228: can't be told of a Codex that names no message it takes, unless its run finishes", async () => {
    const unnamed = AFTER.filter((entry) => !isMessage(entry));
    const crashed = await sent(...unnamed.slice(0, 1), EXIT);
    await crashed.play.events.until(closed);
    await settled();
    expect(crashed.at.fate).toBeInstanceOf(UnansweredError);
    const finished = await sent(...unnamed);
    await finished.play.events.until(closed);
    await settled();
    expect(finished.at.fate).toBe("taken");
  });
});
