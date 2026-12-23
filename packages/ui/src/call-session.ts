// One call with a task's bot, from the press of Call to its end, on the host's speech and voice
// sources. The engine keeps the call and its messages; this keeps only what is on the device:
//   Calling    the microphone is asked for; once it is on, the engine is asked to start the call.
//   Listening  each thing the person says, ended by a pause, goes as the task's message, said in
//              the call (`sendSpoken`).
//   Working    the bot's turn runs, and the listening is paused.
//   Speaking   each reply the record tags with this call is read aloud, in order, once its run is
//              over and the listening has paused. The person can stop the one being read.
//   Asking     a question or an approval is open: the microphone is let go until it closes. It is
//              answered on its card, never by voice.
//   Muted      the microphone is let go at once; the call goes on, and the bot waits.
//   Hang up    the microphone is let go and the voice stopped at once, before anything is written;
//              then one `endCall`, with the place a cut reply was heard to (`heard`) first.
//   Quiet      a call in which nobody said anything for `QUIET_MS` ends by itself, muted or not.
//              Its own run and a reply being read stop that clock; an open request does not.
// A call the record says ended elsewhere, or dropped, ends here too and writes nothing. Every
// callback a source makes is checked against the listening or reading it belongs to, also one that
// arrives before the call that started it returns.
import {
  refusedWeekLimit,
  type ClawtrateBridge,
  type SpeechEvent,
  type SpeechAccess,
  type CallListening,
  type CallSpeechSource,
  type TaskCall,
  type TranscriptItem,
  type VoiceEvent,
  type VoicePlayback,
  type VoiceSettings,
  type VoiceSource,
  type WeekLimitRefused,
} from "@clawtrate/core";

/** How many of the latest levels the meter draws. */
export const METER_BARS = 24;

/** How long nothing may be said before a call ends by itself. */
export const QUIET_MS = 10 * 60_000;
export const QUIET_LINE = "Nothing was said for 10 minutes.";

/** The line under the composer after a call. */
export type CallLine =
  | { kind: "ended" }
  | { kind: "dropped" }
  | { kind: "refused"; what: SpeechAccess }
  /** `language`: the chosen one is gone from the device, so the line leads to the choice. */
  | {
      kind: "failed";
      message: string;
      language?: true | undefined;
      /** Refused at the bot's weekly limit: every word said and not sent, for the composer. */
      unsent?: { text: string; reason: string; refused: WeekLimitRefused };
    };

export type CallPhase = "calling" | "listening" | "working" | "speaking";

export type CallView =
  | { phase: "off"; line: CallLine | null }
  | {
      phase: CallPhase;
      /** The engine's id for the call, once it gave one. */
      callId: string | null;
      /** When the call came on (`now()`), or null while calling. */
      since: number | null;
      /** The microphone is on. False from its start until it says so. */
      ready: boolean;
      muted: boolean;
      /** A question or an approval is open in the task: nothing is listened to until it closes. */
      asking: boolean;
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

/** What the chat holds of the call: its record, its replies so far, and what its bot is at. */
export type CallRecord = {
  call: TaskCall | undefined;
  /** The transcript's stored items, including the person's messages. Never include live text. */
  replies: readonly TranscriptItem[];
  /** The replies among them that were cut short, by their ids: those are never read aloud. */
  cut?: ReadonlySet<string>;
  /** The replies whose run goes on, by their ids: until it is over, one can still be a note. */
  unfinished?: ReadonlySet<string>;
  /** True while the task has a running or queued turn, including one waiting on the person. */
  working: boolean;
  /** True while a question or an approval is open in the task. */
  asking?: boolean;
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
type Reading = { reply: Reply; playback: VoicePlayback | null };
type SpokenSend = { messageId?: string; observed?: string };
type Active = {
  /** What it was asked to read its replies with, still looked for on the device while a promise. */
  chosen: VoiceSettings | Promise<VoiceSettings>;
  /** What it reads them with, known before the engine is asked for the call. */
  settings?: VoiceSettings;
  asked: boolean;
  disconnected?: boolean;
  endedWhileStarting?: TaskCall;
  sent?: SpokenSend;
  /** Stops hearing the host end the call. */
  unheard?: (() => void) | undefined;
  early: string[];
  /** How many things said are on their way. */
  going: number;
  /** Refused at the bot's weekly limit: the call ends once nothing said is still on its way. */
  unsent?: { text: string; reason: string; refused: WeekLimitRefused };
  taken: Set<string>;
  queue: Reply[];
  working: boolean;
  /** A run started from this call has not ended yet. */
  own: boolean;
  /** Ends the call once nothing was said for `QUIET_MS`. */
  quiet?: ReturnType<typeof setTimeout> | undefined;
};

type Listening = {
  handle: CallListening;
  /** The pause asked for last, and whether nothing more is heard since. Null while it hears. */
  pause: { quiet: boolean } | null;
  /** The reply waiting to be read once nothing more is heard. */
  then?: (() => void) | undefined;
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
  settings = () => ({ voice: null, pace: 1 }),
  now = Date.now,
}: {
  key: string;
  speech: CallSpeechSource;
  voice: VoiceSource;
  invoke: ClawtrateBridge["invoke"];
  onChange: (view: CallView) => void;
  /** How its replies are read, asked once as each call starts. A promise never rejects. */
  settings?: () => VoiceSettings | Promise<VoiceSettings>;
  now?: () => number;
}): CallSession {
  let view: CallView = CALL_OFF;
  // Each object is also the token checked by its own reports and command answers.
  let current: Active | null = null;
  let listening: Listening | null = null;
  let reading: Reading | null = null;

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
    open?.then?.();
  };

  /**
   * Starts the quiet minutes anew, or stops them: while the call's own run goes on without waiting
   * for the person, and while a reply is read. Called only when one of those changes or something
   * is said, never for every change of the record.
   */
  const count = (mine: Active) => {
    clearTimeout(mine.quiet);
    mine.quiet = undefined;
    const was = on();
    if (current !== mine || !was || was.callId === null) return;
    if ((mine.own && !was.asking) || reading || mine.queue.length > 0) return;
    mine.quiet = setTimeout(() => end(mine, { kind: "failed", message: QUIET_LINE }), QUIET_MS);
  };

  /**
   * Hear only when it is the person's turn. The microphone is let go while muted or while a request
   * is open, and only paused while the bot works or its reply is read.
   */
  const hear = (mine: Active) => {
    const was = on();
    if (current !== mine || !was) return;
    if (was.muted || was.asking) return release();
    const open = listening;
    if (was.phase === "calling" || was.phase === "listening") {
      if (!open) return listen(mine);
      if (!open.pause) return;
      open.pause = null;
      open.handle.resume();
    } else if (open && !open.pause) {
      // The phrase being heard is dropped, so its caption goes too.
      if (was.hearing) change({ hearing: "" });
      const pause = { quiet: false };
      open.pause = pause;
      open.handle.pause(() => {
        if (listening !== open || open.pause !== pause) return;
        pause.quiet = true;
        const then = open.then;
        delete open.then;
        then?.();
      });
    }
  };

  /** Writes how much of a reply was heard; false when it was all of it, which needs no write. */
  const heard = (callId: string, { messageId, text }: Reply, upTo: number) => {
    if (upTo >= text.length) return false;
    void invoke({ type: "heard", key, callId, messageId, upTo }).catch(() => {});
    return true;
  };

  /** Invalidate the reading before stop can report. Only a local cut writes a position. */
  const silence = (callId: string | null) => {
    const open = reading;
    reading = null;
    if (!open) return false;
    // Cut before the listening had paused: none of it was heard.
    const upTo = open.playback?.stop() ?? 0;
    return callId !== null && heard(callId, open.reply, upTo);
  };

  /** Release both sources before writing. An end already in the record needs no writes. */
  const end = (mine: Active, line: CallLine, recorded = false) => {
    if (current !== mine || view.phase === "off") return;
    const { callId, hearing } = view;
    current = null;
    clearTimeout(mine.quiet);
    release();
    const cut = silence(recorded ? null : callId);
    mine.unheard?.();
    speech.over?.();
    if (!recorded && callId !== null) {
      // None of the replies still waiting to be read was heard.
      const waiting = mine.queue.filter((reply) => heard(callId, reply, 0));
      const incomplete = cut || waiting.length > 0 || hearing.trim() !== "";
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
    if (sent?.messageId && sent.messageId === sent.observed) {
      mine.own = false;
      count(mine);
      change({ phase: "listening", levels: [] });
      hear(mine);
    }
  };

  const send = (mine: Active, callId: string, text: string) => {
    if (current !== mine) return;
    const sent: SpokenSend = {};
    mine.sent = sent;
    mine.own = true;
    count(mine);
    mine.going += 1;
    const answered = () => {
      mine.going -= 1;
      const { unsent } = mine;
      if (!unsent || mine.going > 0) return;
      const line: CallLine = { kind: "failed", message: unsent.reason, unsent };
      // Hung up while they were on their way: the words still go to the composer.
      if (current === null && view.phase === "off") set({ phase: "off", line });
      else end(mine, line);
    };
    void invoke({ type: "sendSpoken", key, callId, text }).then(
      ({ messageId }) => {
        answered();
        if (current !== mine || mine.sent !== sent) return;
        sent.messageId = messageId;
        resume(mine);
      },
      (error: unknown) => {
        const refused = refusedWeekLimit(error);
        if (refused === null) return end(mine, { kind: "failed", message: messageOf(error) });
        // Its words aren't lost with the call: the composer takes them.
        const said = mine.unsent ? `${mine.unsent.text}\n${text}` : text;
        mine.unsent = { text: said, reason: messageOf(error), refused };
        answered();
      },
    );
  };

  const listen = (mine: Active) => {
    const events = reports<SpeechEvent>();
    const open: Listening = { handle: speech.listen(events.report), pause: null };
    listening = open;
    events.deliver((event) => {
      if (current !== mine || listening !== open) return;
      const was = on();
      if (!was) return;
      switch (event.kind) {
        case "ready":
          change({ ready: true });
          if (current === mine && was.phase === "calling" && !mine.asked) ask(mine);
          return;
        case "level":
          if (was.muted || was.phase !== "listening") return;
          change({ levels: [...was.levels, clamp(event.level)].slice(-METER_BARS) });
          return;
        case "words": {
          // Heard before the pause took hold.
          if (open.pause) return;
          count(mine);
          if (!event.final) return change({ hearing: event.text });
          const text = event.text.trim();
          if (!text || was.callId === null) {
            if (text) mine.early.push(text);
            return change({ hearing: "" });
          }
          delete mine.sent;
          mine.working = false;
          change({ phase: "working", levels: [], hearing: "" });
          hear(mine);
          send(mine, was.callId, text);
          return;
        }
        case "refused":
          return end(mine, { kind: "refused", what: event.what });
        case "failed":
          return end(mine, { kind: "failed", message: event.message, language: event.language });
      }
    });
  };

  const ask = (mine: Active) => {
    mine.asked = true;
    const { chosen } = mine;
    if (!(chosen instanceof Promise)) return begin(mine, chosen);
    // Hung up meanwhile: there is no call to make.
    void chosen.then((settings) => current === mine && begin(mine, settings));
  };

  const begin = (mine: Active, settings: VoiceSettings) => {
    mine.settings = settings;
    void invoke({ type: "startCall", key, ...settings }).then(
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
        count(mine);
        hear(mine);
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
        count(mine);
        return hear(mine);
      }
      const open: Reading = { reply, playback: null };
      reading = open;
      count(mine);
      change({ phase: "speaking", speaking: reply.messageId, levels: [] });
      hear(mine);
      if (reading !== open) return;
      // The microphone must not hear the reply, so it is read only once the pause has taken hold.
      if (listening && !listening.pause?.quiet) {
        listening.then = () => {
          if (current !== mine || reading !== open) return;
          read(mine, open);
          speakNext(mine);
        };
        return;
      }
      read(mine, open);
    }
  };

  const read = (mine: Active, open: Reading) => {
    const events = reports<VoiceEvent>();
    open.playback = voice.speak(open.reply.text, mine.settings!, events.report);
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
  };

  return {
    view: () => view,
    start() {
      const was = on();
      if (was) {
        set({ ...was, nudge: was.nudge + 1 });
        return;
      }
      const mine: Active = {
        chosen: settings(),
        asked: false,
        early: [],
        going: 0,
        taken: new Set(),
        queue: [],
        working: false,
        own: false,
      };
      current = mine;
      set({
        phase: "calling",
        callId: null,
        since: null,
        ready: false,
        muted: false,
        asking: false,
        levels: [],
        hearing: "",
        speaking: null,
        nudge: 0,
      });
      mine.unheard = speech.onStopped?.((why) =>
        end(mine, why === null ? { kind: "ended" } : { kind: "failed", message: why }),
      );
      hear(mine);
    },
    mute() {
      const was = on();
      if (!was || was.muted || was.phase === "calling") return;
      // Muted first: a reply waiting for the pause is read inside `release`.
      const levels = was.phase === "speaking" ? was.levels : [];
      change({ muted: true, ready: false, hearing: "", levels });
      release();
    },
    unmute() {
      const was = on();
      const mine = current;
      if (!was || !was.muted || !mine) return;
      change({ muted: false });
      count(mine);
      hear(mine);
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
    sync({ call, replies, cut, unfinished, working, asking = false }) {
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
        if (item.role !== "assistant" || mine.taken.has(id) || unfinished?.has(id)) continue;
        // The engine client puts a stored reply's original text in one block. Its spaces count.
        const block = item.blocks[0];
        if (block?.kind !== "text") continue;
        mine.taken.add(id);
        if (item.progress || cut?.has(id)) continue;
        mine.queue.push({ messageId: id, text: block.text });
      }
      const wasWorking = mine.working;
      mine.working = working;
      const over = mine.own && wasWorking && !working;
      if (over) mine.own = false;
      if (asking !== was.asking) {
        change({
          asking,
          hearing: "",
          ...(asking && { ready: false }),
          ...(was.phase !== "speaking" && { levels: [] }),
        });
        count(mine);
        hear(mine);
        if (current !== mine) return;
      } else if (over) count(mine);
      if (reading) return;
      if (mine.queue.length) return speakNext(mine);
      // A snapshot before the turn starts cannot tell us that it ended without a reply.
      if (was.phase === "working" && wasWorking && !working) {
        change({ phase: "listening", levels: [] });
        hear(mine);
      } else resume(mine);
    },
    clearLine() {
      if (view.phase === "off" && view.line) set(CALL_OFF);
    },
  };
}

const clamp = (level: number) => Math.min(1, Math.max(0, level));

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
