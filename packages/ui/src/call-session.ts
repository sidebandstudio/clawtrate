// One call with a task's bot, from the press of Call to its end, on the host's speech and voice
// sources. The engine keeps the call and its messages; this keeps only what is on the device:
//   Calling    the microphone is asked for; once it is on, the engine is asked to start the call.
//   Listening  each thing the person says, ended by a pause, goes as the task's message, said in
//              the call (`sendSpoken`).
//   Working    a run started from the call goes, and the listening is paused. Any other run of
//              the chat leaves the call listening.
//   Speaking   each reply the record tags with this call is read aloud, in order, once the
//              listening has paused: its finished sentences while the rest is still written, then
//              everything finished since, and so on. The person can stop the one being read.
//              A note on the way to the answer is read too, but never lines up (`next`).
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
import { finishedUpTo, pieceOf, type Named, type Piece } from "./call-words.ts";
import type { LiveReply } from "./calls.ts";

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
  /** The reply being written now, which isn't among them yet. */
  live?: LiveReply | undefined;
  /** The replies among them that were cut short, by their ids: those are never read aloud. */
  cut?: ReadonlySet<string>;
  /** The replies whose run goes on, by their ids: until it is over, one can still be cut short. */
  unfinished?: ReadonlySet<string>;
  /** True while a run started from the call is queued or goes, also one waiting on the person. */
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
  /** The record changed, also after the call: write the place a reply was cut at once it has it. */
  settle(record: Pick<CallRecord, "replies" | "live">): void;
  clearLine(): void;
};

type On = Exclude<CallView, { phase: "off" }>;

type Reply = {
  messageId: string;
  text: string;
  /** How much of `text` the engine has stored: a place past it is refused. */
  stored: number;
  /** Nothing more is written of it. */
  whole: boolean;
  /** Its run is over. */
  over: boolean;
  /** Something newer of the bot's came after it. */
  passed: boolean;
  /** The engine marks it as a note on the way to the answer. */
  note: boolean;
  /** Its run stopped or failed in it. */
  cut: boolean;
  /** How far it was read. */
  place: number;
  /** What was named of it, so each is named once. */
  named: Set<Named>;
  /** Nothing more of it is read. */
  done: boolean;
};
type Reading = { reply: Reply; piece: Piece; playback: VoicePlayback | null };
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
  /** Every reply of the call seen so far, by its id, in order. */
  replies: Map<string, Reply>;
  /** The one being written now. */
  live?: string | undefined;
  working: boolean;
  /** A run started from this call has not ended yet. */
  own: boolean;
  /** Whether the call says what it doesn't read is in the chat: its own words are English. */
  names: boolean;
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
  language = () => Promise.resolve(null),
  now = Date.now,
}: {
  key: string;
  speech: CallSpeechSource;
  voice: VoiceSource;
  invoke: ClawtrateBridge["invoke"];
  onChange: (view: CallView) => void;
  /** How its replies are read, asked once as each call starts. A promise never rejects. */
  settings?: () => VoiceSettings | Promise<VoiceSettings>;
  /** The language it listens in, or null when that isn't known. Asked once a call is on. Never rejects. */
  language?: () => Promise<string | null>;
  now?: () => number;
}): CallSession {
  let view: CallView = CALL_OFF;
  // Each object is also the token checked by its own reports and command answers.
  let current: Active | null = null;
  let listening: Listening | null = null;
  let reading: Reading | null = null;
  /** The places cut past what the engine had stored, by their message, until it has them. */
  const owed = new Map<string, { callId: string; upTo: number }>();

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
    if ((mine.own && !was.asking) || reading || next(mine)) return;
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

  /**
   * Writes how much of a reply was heard; false when it was all of it, which needs no write. A
   * place the engine hasn't stored yet is written once it has (`settle`), and until then the
   * nearest one before it.
   */
  const heard = (callId: string, reply: Reply, upTo: number) => {
    const { messageId } = reply;
    if (reply.whole && upTo >= reply.text.length) return false;
    if (upTo > reply.stored) owed.set(messageId, { callId, upTo });
    write(callId, messageId, Math.min(upTo, reply.stored));
    return true;
  };
  const write = (callId: string, messageId: string, upTo: number) =>
    void invoke({ type: "heard", key, callId, messageId, upTo }).catch(() => {});

  const settle = ({ replies, live }: Pick<CallRecord, "replies" | "live">) => {
    for (const [messageId, { callId, upTo }] of owed) {
      const words = wordsOf(replies.findLast((item) => item.messageId === messageId));
      const stored = words?.length ?? (live?.messageId === messageId ? live.storedUpTo : 0);
      if (words === undefined && stored < upTo) continue;
      owed.delete(messageId);
      write(callId, messageId, Math.min(upTo, stored));
    }
  };

  /** How far a reply can be read now. */
  const readable = (reply: Reply) =>
    reply.whole && (reply.over || reply.passed || reply.note)
      ? reply.text.length
      : finishedUpTo(reply.text, reply.whole);

  /**
   * The reply to read next, or null while nothing more is finished. A reply waits for the one
   * before it. A note nothing was read of yet is dropped as soon as anything newer has begun,
   * another note or the answer, and once its run is over; one begun is read to its end. What isn't
   * marked as a note counts as the answer.
   */
  const next = (mine: Active): Reply | null => {
    for (const reply of mine.replies.values()) {
      // One neither stored whole nor being written is not in the record as it is now.
      if (reply.done || (!reply.whole && reply.messageId !== mine.live)) continue;
      if (reply.note && reply.place === 0 && (reply.passed || reply.over)) {
        reply.done = true;
        continue;
      }
      const to = readable(reply);
      if (to > reply.place && reply.text.slice(reply.place, to).trim()) return reply;
      // An empty reply is over as soon as it is read.
      if (reply.whole && to === reply.text.length) {
        if (reply.place === 0) return reply;
        reply.done = true;
      } else return null;
    }
    return null;
  };

  /** Nothing more is read of a reply whose run stopped in it: its place says how far it was. */
  const leave = (mine: Active, reply: Reply) => {
    const callId = on()?.callId;
    if (current === mine && callId && reply.place > 0) heard(callId, reply, reply.place);
    reply.done = true;
  };

  /** Invalidate the reading before stop can report. Only a local cut writes a position. */
  const silence = (callId: string | null) => {
    const open = reading;
    reading = null;
    if (!open) return false;
    // Cut before the listening had paused: none of it was heard.
    const { reply, piece, playback } = open;
    reply.done = true;
    const upTo = piece.at(playback?.stop() ?? 0);
    return callId !== null && heard(callId, reply, upTo);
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
      // Nothing was heard of the replies still waiting, or no more than was read. The record takes a
      // reply without a place as heard whole, so each gets one, except a note nothing was read of.
      // One read as far as it is written may end there: the engine compares once it is whole.
      let waiting = false;
      for (const reply of mine.replies.values()) {
        const { done, note, place } = reply;
        if (done || (note && place === 0)) continue;
        const more = reply.text.slice(place, readable(reply)).trim() !== "";
        if (heard(callId, reply, place) && more) waiting = true;
      }
      const incomplete = cut || waiting || hearing.trim() !== "";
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
        void language().then((tag) => (mine.names = tag === null || /^en(?:-|$)/i.test(tag)));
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
      const reply = next(mine);
      if (!reply) {
        change({ phase: mine.working ? "working" : "listening", speaking: null, levels: [] });
        count(mine);
        return hear(mine);
      }
      const piece = pieceOf(reply.text, reply.place, readable(reply), reply.named, {
        names: mine.names,
      });
      for (const kind of piece.names) reply.named.add(kind);
      // Only things a call doesn't read, and nothing to say of them: the voice isn't started.
      if (!piece.text.trim() && reply.text.slice(reply.place, piece.to).trim()) {
        reply.place = piece.to;
        continue;
      }
      const open: Reading = { reply, piece, playback: null };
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
    open.playback = voice.speak(open.piece.text, mine.settings!, events.report);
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
        case "done": {
          const { reply, piece } = open;
          reading = null;
          reply.place = piece.to;
          // Nothing but spaces is left: it was heard whole.
          if (reply.whole && !reply.text.slice(reply.place).trim()) reply.done = true;
          else if (reply.cut) leave(mine, reply);
          if (!starting) speakNext(mine);
        }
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
        replies: new Map(),
        working: false,
        own: false,
        names: true,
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
    settle,
    sync({ call, replies, live, cut, unfinished, working, asking = false }) {
      settle({ replies, live });
      const mine = current;
      const was = on();
      if (!mine || !was || !call) return;
      if (was.callId === null) {
        if (mine.asked && call.ended !== null) mine.endedWhileStarting = call;
        return;
      }
      if (call.id !== was.callId) return;
      if (call.ended !== null) return recordedEnd(mine, call);
      let last: Reply | undefined;
      const take = (messageId: string) => {
        const known = mine.replies.get(messageId);
        const reply = known ?? {
          messageId,
          text: "",
          stored: 0,
          whole: false,
          over: false,
          passed: false,
          note: false,
          cut: false,
          place: 0,
          named: new Set<Named>(),
          done: false,
        };
        if (!known) mine.replies.set(messageId, reply);
        if (last && last !== reply) last.passed = true;
        last = reply;
        return reply;
      };
      for (const item of replies) {
        const id = item.messageId;
        if (item.callId !== call.id || !id) continue;
        if (mine.sent && item.role === "user") mine.sent.observed = id;
        if (item.role !== "assistant") continue;
        const text = wordsOf(item);
        if (text === undefined) continue;
        const reply = take(id);
        Object.assign(reply, { text, stored: text.length, whole: true });
        reply.over = !unfinished?.has(id);
        reply.note = item.progress === true;
        if (!cut?.has(id) || reply.cut) continue;
        reply.cut = true;
        if (!reply.done && reading?.reply !== reply) leave(mine, reply);
      }
      mine.live = undefined;
      if (live?.callId === call.id && !mine.replies.get(live.messageId)?.whole) {
        const reply = take(live.messageId);
        mine.live = live.messageId;
        reply.text = live.text;
        reply.stored = live.storedUpTo;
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
      if (next(mine)) return speakNext(mine);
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

/** The engine client puts a stored reply's original text in one block. Its spaces count. */
const wordsOf = (item: TranscriptItem | undefined): string | undefined => {
  const block = item?.blocks[0];
  return block?.kind === "text" ? block.text : undefined;
};

const clamp = (level: number) => Math.min(1, Math.max(0, level));

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
