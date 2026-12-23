// The fixture's calls (#3340): the five kinds the screens draw, in the open task, within what the
// state keeps; and the five call commands answered on them as the engine would, or refused as an
// engine from before calls refuses them.
import { callSubjectFloor } from "@clawtrate/engine/wire";
import {
  emptyActivity,
  enforceState,
  initialState,
  type ClawtrateBridge,
  type ClawtrateState,
  type Transcript,
} from "@clawtrate/core";
import { describe, expect, it, vi } from "vitest";
import { callWorking } from "../../../packages/ui/src/calls.ts";
import { fixtureCallSpeech, SAID, WORK_MS } from "../src/fixture/call-speech.ts";
import {
  callCommands,
  CUT_HEARD,
  CUT_REPLY,
  fixtureCalls,
  withCalls,
} from "../src/fixture/calls.ts";

const NOW = Date.parse("2026-12-18T10:00:00-05:00");

/** The fixture's open task, as its scenes name it. */
const OPEN_TASK = "agent:otto:disk-space";

function base(): ClawtrateState {
  const open: Transcript = {
    ...emptyActivity,
    sessionKey: OPEN_TASK,
    status: "ready",
    items: [
      {
        id: "typed-1",
        role: "user",
        timestamp: NOW - 60 * 60_000,
        blocks: [{ kind: "text", text: "The media box is almost full." }],
        model: null,
      },
    ],
    error: null,
    hasMore: false,
    live: null,
    linkedRuns: {},
    interSession: [],
    mcpTools: {},
    loadedAt: NOW,
  };
  return { ...initialState, transcripts: { [OPEN_TASK]: open } };
}

/** A state the commands change, and the handler answering them. */
function bridge(state: ClawtrateState) {
  let held = state;
  const answer = callCommands();
  return {
    apply: (command: Parameters<typeof answer>[0]) =>
      answer(
        command,
        () => held,
        (next) => (held = next),
      ),
    edit: (change: (state: ClawtrateState) => ClawtrateState) => (held = change(held)),
    get state() {
      return held;
    },
  };
}

describe("#3340: the fixture's calls", () => {
  it("#3340: are one on, one ended with its subject, one cut short, one with no subject yet and one rated", () => {
    const { calls, items } = fixtureCalls(NOW);
    const byId = Object.fromEntries(calls.map((call) => [call.id, call]));
    expect(byId["call-live"]).toMatchObject({ ended: null, endedAt: null });
    expect(byId["call-subject"]).toMatchObject({ ended: "hung-up", subject: expect.any(String) });
    expect(byId["call-cut"]).toMatchObject({ incomplete: true, ended: "disconnected" });
    expect(byId["call-rated"]?.feedback).toBe("good");
    expect(byId["call-floor"]?.subject).toBeNull();
    // With no subject, the call's first words stand in, worked out where it is shown.
    const first = items.find((item) => item.callId === "call-floor" && item.role === "user");
    const words = first?.blocks[0]?.kind === "text" ? first.blocks[0].text : undefined;
    expect(callSubjectFloor(words)).toBe(
      "Check whether the nightly copy finished, then tell me how…",
    );
    const cut = items.find((item) => item.callId === "call-cut" && item.role === "assistant");
    expect(cut?.heardUpTo).toBe(CUT_HEARD);
    expect(CUT_HEARD).toBeLessThan(CUT_REPLY.length);
    // Each call's messages are said in it, every one of them in a call of the five.
    expect(new Set(items.map((item) => item.callId))).toEqual(new Set(Object.keys(byId)));
  });

  it("#3340: sit in the open task on an engine that keeps calls, within what the state keeps", () => {
    const state = withCalls(base(), OPEN_TASK, NOW);
    expect(state.connection.calls).toBe(true);
    const open = state.transcripts[OPEN_TASK]!;
    expect(open.calls).toHaveLength(5);
    const times = open.items.map((item) => item.timestamp ?? 0);
    expect(times).toEqual([...times].sort((a, b) => a - b));
    // The state keeps a few tasks' transcripts: this one alone keeps all it holds.
    const alone = { ...state, transcripts: { [OPEN_TASK]: open } };
    expect(enforceState(alone).transcripts[OPEN_TASK]).toEqual(open);
  });

  it("#3340: answer the call commands as the engine would", async () => {
    const fixture = bridge(withCalls(base(), OPEN_TASK, NOW));
    const key = OPEN_TASK;
    await expect(fixture.apply({ type: "startCall", key })).rejects.toThrow(
      "This chat already has a call on.",
    );
    await fixture.apply({ type: "endCall", key, callId: "call-live", incomplete: true });
    expect(fixture.state.transcripts[key]!.calls!.at(-1)).toMatchObject({
      ended: "hung-up",
      incomplete: true,
    });

    const started = (await fixture.apply({ type: "startCall", key, voice: "Ava" })) as {
      callId: string;
    };
    const { messageId } = (await fixture.apply({
      type: "sendSpoken",
      key,
      callId: started.callId,
      text: "Anything else?",
    })) as { messageId: string };
    const said = fixture.state.transcripts[key]!.items.find((item) => item.id === messageId);
    expect(said).toMatchObject({ role: "user", callId: started.callId });

    await fixture.apply({
      type: "heard",
      key,
      callId: "call-live",
      messageId: "call-live-2",
      upTo: 5,
    });
    const heard = fixture.state.transcripts[key]!.items.find((item) => item.id === "call-live-2");
    expect(heard?.heardUpTo).toBe(5);
    await expect(
      fixture.apply({ type: "heard", key, callId: "call-live", messageId, upTo: 1 }),
    ).rejects.toThrow("That message isn't a reply spoken on this call.");

    await fixture.apply({ type: "callFeedback", key, callId: started.callId, feedback: "bad" });
    expect(
      fixture.state.transcripts[key]!.calls!.find((call) => call.id === started.callId)?.feedback,
    ).toBe("bad");
    await fixture.apply({ type: "endCall", key, callId: started.callId });
    await expect(
      fixture.apply({ type: "sendSpoken", key, callId: started.callId, text: "Late" }),
    ).rejects.toThrow("That call has ended.");
  });

  it("#4658: a turn starts from the message said in the call and comes with it, so the call takes it for its own", async () => {
    vi.useFakeTimers();
    const fixture = bridge(withCalls(base(), OPEN_TASK, NOW));
    const host = {
      invoke: fixture.apply,
      setState: fixture.edit,
    } as unknown as ClawtrateBridge & Pick<Parameters<typeof fixtureCallSpeech>[1], "setState">;
    fixtureCallSpeech(new URLSearchParams("callspeech=on"), host);
    const key = OPEN_TASK;
    const working = (callId: string) => callWorking(fixture.state.transcripts[key]!, callId);
    const answer = host.invoke({ type: "sendSpoken", key, callId: "call-live", text: SAID.free });
    expect(working("call-live")).toBe(true);
    expect(working("call-subject")).toBe(false);
    await answer;
    await vi.advanceTimersByTimeAsync(WORK_MS);
    expect(working("call-live")).toBe(false);
    expect(fixture.state.transcripts[key]!.items.at(-1)).toMatchObject({
      role: "assistant",
      callId: "call-live",
    });
    // Refused, there is nothing to answer.
    await expect(
      host.invoke({ type: "sendSpoken", key, callId: "call-subject", text: "Late" }),
    ).rejects.toThrow("That call has ended.");
    expect(fixture.state.transcripts[key]!.runs).toEqual([]);
    vi.useRealTimers();
  });

  it("#3340: refuse every call command as an engine from before calls does, and change nothing", async () => {
    const state = base();
    const fixture = bridge(state);
    for (const command of [
      { type: "startCall", key: OPEN_TASK },
      { type: "endCall", key: OPEN_TASK, callId: "c" },
      { type: "sendSpoken", key: OPEN_TASK, callId: "c", text: "Hi" },
      { type: "heard", key: OPEN_TASK, callId: "c", messageId: "m", upTo: 0 },
      { type: "callFeedback", key: OPEN_TASK, callId: "c", feedback: null },
    ] as const) {
      await expect(fixture.apply(command)).rejects.toMatchObject({ name: "NotAvailable" });
    }
    expect(fixture.state).toBe(state);
    expect(fixture.apply({ type: "retry" })).toBeUndefined();
  });
});
