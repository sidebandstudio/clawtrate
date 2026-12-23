// How long Clawtrate itself keeps a person on a call waiting (#4658): from the last word they say to
// the first sentence handed to the voice, through a real engine in this process, its client and the
// call. The agent, the listener and the voice are stand-ins that answer at once, so what is left is
// the waits we put in ourselves. The clocks are the test's own, so the number is the same on every
// computer. No speech is heard or made.
import { readFileSync } from "node:fs";
import { setTimeout as realTime } from "node:timers/promises";
import type { CallSpeechSource, SpeechEvent, VoiceSource } from "@clawtrate/core";
import { expect, it, onTestFinished, vi } from "vitest";
import { createCallSession } from "../../ui/src/call-session.ts";
import { callWorking, cutReplies, liveReply, unfinishedReplies } from "../../ui/src/calls.ts";
import { bot, engine, peer, until } from "./engine.ts";

/** The most of a person's wait that may be ours. Raise it only for something worth their time. */
const OWN_SHARE_MS = 1_200;

/** The quiet that ends a phrase, as the Mac's speech helper keeps it. */
const PAUSE_MS =
  1_000 *
  Number(
    /PAUSE_SECONDS = ([\d.]+);/.exec(
      readFileSync(
        new URL("../../../apps/desktop/packaging/mac/speech-session.m", import.meta.url),
        "utf8",
      ),
    )![1],
  );

it("#4658: from the last word said to the first sentence read, a call adds no wait of its own past the pause that ends a phrase", async () => {
  // The first piece is stored as it comes. The rest of the sentence comes before the next store.
  const pieces = ["Two meetings today", ", at ten and at three. The", " first is short"];
  const { address, clock } = await engine(
    [
      [
        { type: "say", pieces, unfinished: true },
        { type: "pause", ms: 1 },
      ],
    ],
    { agent: { clock: { sleep: () => new Promise(() => {}) } } },
  );
  const me = await peer(address);
  const botId = await bot(me);
  const { key } = await me.apply({ type: "newTask", botId, label: "Plan" });
  await me.apply({ type: "openSession", key });
  await until(me.client, (state) => state.transcripts[key]?.status === "ready");

  let report: (event: SpeechEvent) => void = () => {};
  const speech: CallSpeechSource = {
    openSettings() {},
    listen(to) {
      report = to;
      to({ kind: "ready" });
      return { pause: (paused) => paused(), resume() {}, finish() {}, cancel() {} };
    },
  };
  const read: string[] = [];
  const voice: VoiceSource = {
    speak(text) {
      read.push(text);
      return { stop: () => 0 };
    },
  };
  // From here on every timer is the test's too: the call's, and any the client or the engine sets.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  onTestFinished(() => void vi.useRealTimers());
  const session = createCallSession({
    key,
    speech,
    voice,
    invoke: (command) => me.apply(command),
    onChange() {},
  });
  onTestFinished(() => session.hangUp());
  // As the window feeds a call the record of its task.
  const feed = () => {
    const view = session.view();
    const transcript = me.client.state.transcripts[key]!;
    if (view.phase === "off" || view.callId === null) return;
    const { callId } = view;
    session.sync({
      call: transcript.calls?.find((call) => call.id === callId),
      replies: transcript.items,
      live: liveReply(transcript),
      cut: cutReplies(transcript),
      unfinished: unfinishedReplies(transcript),
      working: callWorking(transcript, callId),
    });
  };
  onTestFinished(me.client.store.subscribe(feed));
  /** Computers take their time, which counts for nothing: no clock of the test's moves meanwhile. */
  const meanwhile = async (done: () => boolean) => {
    for (let tries = 0; !done() && tries < 1_000; tries += 1) await realTime(5);
    return done();
  };
  session.start();
  expect(await meanwhile(() => session.view().phase === "listening")).toBe(true);

  report({ kind: "words", text: "What's on today?", final: false });
  setTimeout(() => report({ kind: "words", text: "What's on today?", final: true }), PAUSE_MS);
  // The clocks move by our share, once, and stand still: a longer wait of ours never ends.
  for (const each of [clock, me.clock]) each.advance(OWN_SHARE_MS);
  vi.advanceTimersByTime(OWN_SHARE_MS);
  expect(await meanwhile(() => read.length > 0), `read within ${OWN_SHARE_MS} ms of ours`).toBe(
    true,
  );
  expect(read).toEqual(["Two meetings today, at ten and at three."]);
  // Taken from the words as they came, ahead of what is stored.
  expect(liveReply(me.client.state.transcripts[key]!)?.storedUpTo).toBe(pieces[0]!.length);
});
