// One call with a task's bot, from the press of Call to its end, on the host's speech and voice
// sources. The engine keeps the call and its messages; this keeps only what is on the device:
//   Calling    the microphone is asked for; once it is on, the engine is asked to start the call.
//   Listening  each thing the person says, ended by a pause, goes as the task's message, said in
//              the call (`sendSpoken`).
//   Working    the bot's turn runs; words heard now are dropped (talking over the bot comes later).
//   Speaking   each reply the record tags with this call is read aloud, in order.
//   Muted      the microphone is let go at once; the call goes on, and the bot waits.
//   Hang up    the microphone is let go and the voice stopped at once, before anything is written;
//              then one `endCall`, with the place a cut reply was heard to (`heard`) first.
// A call the record says ended elsewhere, or dropped, ends here too and writes nothing. Every
// callback a source makes is checked against the listening or reading it belongs to, also one that
// arrives before the call that started it returns.
import type {
  ClawtrateBridge,
  SpeechEvent,
  SpeechAccess,
  SpeechListening,
  SpeechSource,
  TaskCall,
  TranscriptItem,
  VoiceEvent,
  VoicePlayback,
  VoiceSettings,
  VoiceSource,
} from "@clawtrate/core";

/** How many of the latest levels the meter draws. */
export const METER_BARS = 24;

/** The line under the composer after a call. */
export type CallLine =
  | { kind: "ended" }
  | { kind: "dropped" }
  | { kind: "refused"; what: SpeechAccess }
  | { kind: "failed"; message: string };

export type CallPhase = "calling" | "listening" | "working" | "speaking";

export type CallView =
  | { phase: "off"; line: CallLine | null }
  | {
      phase: CallPhase;
      /** The engine's id for the call, once it gave one. */
      callId: string | null;
      /** When the call came on (`now()`), or null while calling. */
      since: number | null;
      muted: boolean;
      /** The latest levels of whoever is talking, oldest first, at most `METER_BARS`. */
      levels: readonly number[];
      /** The person's words still being heard, not yet sent. */
      hearing: string;
      /** The reply being read aloud, by its message id. */
      speaking: string | null;
      /** Raised each time Call is pressed again during the call. */
      nudge: number;
    };

export const CALL_OFF: CallView = { phase: "off", line: null };

/** What the chat holds of the call: its record, its replies so far, and whether its bot works. */
export type CallRecord = {
  call: TaskCall | undefined;
  /** The transcript's stored items, including the person's messages. Never include live text. */
  replies: readonly TranscriptItem[];
  /** True while the task has a running or queued turn, including one waiting on the person. */
  working: boolean;
};

export type CallSession = {
  view(): CallView;
  /** Call: start one, or, with one on, nudge the strip. */
  start(): void;
  mute(): void;
  unmute(): void;
  /** Cut just the current reply and carry on with the next. */
  stopSpeaking(): void;
  /** Also used when leaving the task or closing the window. Hiding it keeps the call on. */
  hangUp(): void;
  /** The connection went away, even if the call hasn't appeared in the record yet. */
  disconnected(): void;
  /** The record changed: read the call's state and speak its new replies. */
  sync(record: CallRecord): void;
  clearLine(): void;
};

type On = Exclude<CallView, { phase: "off" }>;

type Reply = { messageId: string; text: string };
type SpokenSend = { messageId?: string; observed?: string };
type Active = {
  asked: boolean;
  disconnected?: boolean;
  endedWhileStarting?: TaskCall;
  sent?: SpokenSend;
  early: string[];
  taken: Set<string>;
  queue: Reply[];
  working: boolean;
};

/** Hold reports made inside listen or speak until we have the handle to cancel or stop. */
function reports<Event>() {
  const pending: Event[] = [];
  let receive: ((event: Event) => void) | undefined;
  return {
    report(event: Event) {
      if (receive) receive(event);
      else pending.push(event);
    },
    deliver(to: (event: Event) => void) {
      receive = to;
      for (const event of pending) to(event);
      pending.length = 0;
    },
  };
}

export function createCallSession({
  key,
  speech,
  voice,
  invoke,
  onChange,
  settings = { voice: null, pace: 1 },
  now = Date.now,
}: {
  key: string;
  speech: SpeechSource;
  voice: VoiceSource;
  invoke: ClawtrateBridge["invoke"];
  onChange: (view: CallView) => void;
  settings?: VoiceSettings;
  now?: () => number;
}): CallSession {
  let view: CallView = CALL_OFF;
  // Each object is also the token checked by its own reports and command answers.
  let current: Active | null = null;
  let listening: { handle: SpeechListening } | null = null;
  let reading: { reply: Reply; playback: VoicePlayback | null } | null = null;

  const set = (next: CallView) => {
    view = next;
    onChange(next);
  };
  const on = (): On | null => (view.phase === "off" ? null : view);
  const change = (edit: Partial<On>) => {
    const was = on();
    if (was) set({ ...was, ...edit });
  };

  const release = () => {
    const open = listening;
    listening = null;
    open?.handle.cancel();
  };

  /** Invalidate the reading before stop can report. Only a local cut writes a position. */
  const silence = (callId: string | null) => {
    const open = reading;
    reading = null;
    if (!open?.playback) return false;
    const upTo = open.playback.stop();
    if (callId === null || upTo >= open.reply.text.length) return false;
    void invoke({ type: "heard", key, callId, messageId: open.reply.messageId, upTo }).catch(
      () => {},
    );
    return true;
  };

  /** Release both sources before writing. An end already in the record needs no writes. */
  const end = (mine: Active, line: CallLine, recorded = false) => {
    if (current !== mine || view.phase === "off") return;
    const { callId, hearing } = view;
    current = null;
    release();
    const cut = silence(recorded ? null : callId);
    if (!recorded && callId !== null) {
      const incomplete = cut || hearing.trim() !== "";
      void invoke({
        type: "endCall",
        key,
        callId,
        ...(incomplete ? { incomplete: true } : {}),
      }).catch(() => {});
    }
    set({ phase: "off", line });
  };

  const recordedEnd = (mine: Active, call: TaskCall) =>
    end(mine, call.ended === "disconnected" ? { kind: "dropped" } : { kind: "ended" }, true);

  // A silent turn can start and end between two views of the task. Once the engine's answer and
  // the idle transcript agree on this send, in either order, we can listen again.
  const resume = (mine: Active) => {
    const sent = mine.sent;
    if (current !== mine || mine.working || view.phase !== "working") return;
    if (sent?.messageId && sent.messageId === sent.observed)
      change({ phase: "listening", levels: [] });
  };

  const send = (mine: Active, callId: string, text: string) => {
    if (current !== mine) return;
    const sent: SpokenSend = {};
    mine.sent = sent;
    void invoke({ type: "sendSpoken", key, callId, text }).then(
      ({ messageId }) => {
        if (current !== mine || mine.sent !== sent) return;
        sent.messageId = messageId;
        resume(mine);
      },
      (error: unknown) => end(mine, { kind: "failed", message: messageOf(error) }),
    );
  };

  const listen = (mine: Active) => {
    if (current !== mine || listening || on()?.muted) return;
    let discarding = false;
    const events = reports<SpeechEvent>();
    const open = { handle: speech.listen(events.report) };
    listening = open;
    events.deliver((event) => {
      if (current !== mine || listening !== open) return;
      const was = on();
      if (!was) return;
      switch (event.kind) {
        case "ready":
          if (was.phase === "calling" && !mine.asked) ask(mine);
          return;
        case "level":
          if (was.muted || was.phase !== "listening") return;
          change({ levels: [...was.levels, clamp(event.level)].slice(-METER_BARS) });
          return;
        case "words": {
          // A partial heard over the bot can settle after it stops. Drop the whole utterance.
          if (discarding || was.muted || was.phase === "working" || was.phase === "speaking") {
            discarding = !event.final;
            if (was.hearing) change({ hearing: "" });
            return;
          }
          if (!event.final) return change({ hearing: event.text });
          const text = event.text.trim();
          if (!text || was.callId === null) {
            if (text) mine.early.push(text);
            return change({ hearing: "" });
          }
          delete mine.sent;
          mine.working = false;
          change({ phase: "working", levels: [], hearing: "" });
          send(mine, was.callId, text);
          return;
        }
        case "refused":
          return end(mine, { kind: "refused", what: event.what });
        case "failed":
          return end(mine, { kind: "failed", message: event.message });
      }
    });
  };

  const ask = (mine: Active) => {
    mine.asked = true;
    void invoke({ type: "startCall", key, voice: settings.voice, pace: settings.pace }).then(
      ({ callId }) => {
        if (mine.disconnected) return;
        if (mine.endedWhileStarting?.id === callId)
          return recordedEnd(mine, mine.endedWhileStarting);
        // Hung up while the engine was asked: the call it made ends at once, in one write.
        if (current !== mine) {
          void invoke({ type: "endCall", key, callId }).catch(() => {});
          return;
        }
        const words = mine.early.splice(0);
        change({ callId, since: now(), phase: words.length ? "working" : "listening" });
        for (const text of words) send(mine, callId, text);
      },
      (error: unknown) => {
        end(mine, { kind: "failed", message: messageOf(error) });
      },
    );
  };

  const speakNext = (mine: Active) => {
    // A run of empty replies can finish synchronously. Drain them without nesting speak calls.
    while (current === mine && !reading) {
      const reply = mine.queue.shift();
      if (!reply) {
        change({ phase: mine.working ? "working" : "listening", speaking: null, levels: [] });
        return;
      }
      const open: { reply: Reply; playback: VoicePlayback | null } = { reply, playback: null };
      reading = open;
      change({ phase: "speaking", speaking: reply.messageId, levels: [] });
      if (reading !== open) return;
      const events = reports<VoiceEvent>();
      open.playback = voice.speak(reply.text, settings, events.report);
      let starting = true;
      events.deliver((event) => {
        if (current !== mine || reading !== open || view.phase === "off") return;
        switch (event.kind) {
          case "level":
            change({ levels: [...view.levels, clamp(event.level)].slice(-METER_BARS) });
            return;
          case "spoken":
            // stop returns the authoritative position, including any progress since this report.
            return;
          case "failed":
            return end(mine, { kind: "failed", message: event.message });
          case "done":
            reading = null;
            if (!starting) speakNext(mine);
        }
      });
      starting = false;
    }
  };

  return {
    view: () => view,
    start() {
      const was = on();
      if (was) {
        set({ ...was, nudge: was.nudge + 1 });
        return;
      }
      const mine: Active = { asked: false, early: [], taken: new Set(), queue: [], working: false };
      current = mine;
      set({
        phase: "calling",
        callId: null,
        since: null,
        muted: false,
        levels: [],
        hearing: "",
        speaking: null,
        nudge: 0,
      });
      listen(mine);
    },
    mute() {
      const was = on();
      if (!was || was.muted || was.phase === "calling") return;
      release();
      change({ muted: true, hearing: "", levels: was.phase === "speaking" ? was.levels : [] });
    },
    unmute() {
      const was = on();
      const mine = current;
      if (!was || !was.muted || !mine) return;
      change({ muted: false });
      listen(mine);
    },
    stopSpeaking() {
      const mine = current;
      if (!mine || !reading) return;
      silence(on()?.callId ?? null);
      speakNext(mine);
    },
    hangUp() {
      if (current) end(current, { kind: "ended" });
    },
    disconnected() {
      if (!current) return;
      current.disconnected = true;
      end(current, { kind: "dropped" }, true);
    },
    sync({ call, replies, working }) {
      const mine = current;
      const was = on();
      if (!mine || !was || !call) return;
      if (was.callId === null) {
        if (mine.asked && call.ended !== null) mine.endedWhileStarting = call;
        return;
      }
      if (call.id !== was.callId) return;
      if (call.ended !== null) return recordedEnd(mine, call);
      for (const item of replies) {
        const id = item.messageId;
        if (item.callId !== call.id || !id) continue;
        if (mine.sent && item.role === "user") mine.sent.observed = id;
        if (item.role !== "assistant" || mine.taken.has(id)) continue;
        // The engine client puts a stored reply's original text in one block. Its spaces count.
        const block = item.blocks[0];
        if (block?.kind !== "text") continue;
        mine.taken.add(id);
        mine.queue.push({ messageId: id, text: block.text });
      }
      const wasWorking = mine.working;
      mine.working = working;
      if (reading) return;
      if (mine.queue.length) return speakNext(mine);
      // A snapshot before the turn starts cannot tell us that it ended without a reply.
      if (was.phase === "working" && wasWorking && !working)
        change({ phase: "listening", levels: [] });
      else resume(mine);
    },
    clearLine() {
      if (view.phase === "off" && view.line) set(CALL_OFF);
    },
  };
}

const clamp = (level: number) => Math.min(1, Math.max(0, level));

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
