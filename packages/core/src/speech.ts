// Speech on the device: what a host offers the composer's Dictate (the bridge's `speech`). The
// microphone and the recognizer are the device's own; the engine and the bot receive nothing from
// it. Where the person chose a speech service, the host sends that service the recording instead and
// reports its words. A host with no on-device recognition offers no source, and the composer shows no microphone.
// The scripted source below stands in for a real one in the tests and the fixture mode: no check
// ever runs a real recognizer or asks the system for the microphone.

/** What the system was asked for and refused. */
export type SpeechAccess = "microphone" | "speech";

/** What a source reports while it listens, in order. */
export type SpeechEvent =
  /** The system said yes and the microphone is on. */
  | { kind: "ready" }
  /** All the words heard so far, which may revise earlier ones; `final` once they are settled. */
  | { kind: "words"; text: string; final: boolean }
  /** How loud the voice is now, from 0 (silence) to 1. */
  | { kind: "level"; level: number }
  /** The system refused the microphone or speech recognition: nothing was heard. */
  | { kind: "refused"; what: SpeechAccess }
  /**
   * Listening stopped on its own; `message` says why, in a sentence. `language`: the device doesn't
   * recognize the language the person chose, so another choice is the way on. `kept`: the recording
   * is held for `again`. `key`: another key for the service may be the way on.
   */
  | {
      kind: "failed";
      message: string;
      language?: true | undefined;
      kept?: true | undefined;
      key?: true | undefined;
    }
  /** A recording for a service is as long as it can be. The microphone goes off, as at `finish`. */
  | { kind: "limit" }
  /** The microphone is off, and the recording is on its way to the person's speech service. */
  | { kind: "sending" };

/** What Dictate and calls listen for, and what else they could. Languages are named by their tag. */
export type SpeechLanguages = {
  /** The person's choice, or null for the device's own language. */
  chosen: string | null;
  /** The one of `here` the device's own language is heard as, or null where it isn't recognized. */
  own: string | null;
  /** The languages recognized on the device now, or null when they couldn't be read. */
  here: readonly string[] | null;
};

/** The speech services a person can use with an account of their own. One entry a service. */
export const SPEECH_SERVICES = {
  openai: { name: "OpenAI" },
  elevenlabs: { name: "ElevenLabs" },
} as const;
export type SpeechServiceId = keyof typeof SPEECH_SERVICES;
export const isSpeechService = (value: unknown): value is SpeechServiceId =>
  typeof value === "string" && Object.hasOwn(SPEECH_SERVICES, value);

/** The longest recording for a service: the microphone goes off then, and it is sent. */
export const MAX_RECORDING_MS = 10 * 60_000;

/** Said of a recording that waits: only the person's Discard, or its words in the box, end that. */
export const RECORDING_KEPT = "Your recording is still here until you quit Clawtrate.";
/** The same with another service chosen, or none: it goes to no other than the one it was made for. */
export const recordingFor = (service: SpeechServiceId) =>
  `This recording is for ${SPEECH_SERVICES[service].name}. To transcribe it, choose ${SPEECH_SERVICES[service].name} in Settings › Voice.`;

/** What turns Dictate's speech into text: the device, a service the person said yes to, or nothing. */
export type SpeechWith = "device" | "off" | SpeechServiceId;

/** What a page is told of the services. Never a key, nor any part of one. */
export type SpeechServices = {
  /** A service here is also the person's yes to it: leaving it takes the yes back. */
  dictation: SpeechWith;
  /** The services this device can keep a key for: none where it has no secure storage. */
  offered: readonly SpeechServiceId[];
  /** Those it keeps a key for. */
  keys: readonly SpeechServiceId[];
  /** Where a bot asked for a key that isn't there yet: that chat shows the way to its page (#5132). */
  asks?: readonly SpeechPageAsk[];
};

/** One of those lines: in which chat, by its task's id, and for which service. */
export type SpeechPageAsk = { id: number; taskId: string; service: SpeechServiceId };

/** What came of a yes to a service: whether it does the work now, and what there is to say of it. */
export type SpeechServiceUse = { used: boolean; says: string | null };

/**
 * One listening, from `listen` until one of its two ways out, called exactly once: `finish` when
 * the person is done, `cancel` for anything else.
 */
export type SpeechListening = {
  /** The host bounds the wait and reports its end in order, after any pending words. */
  reportsFinish?: true;
  /**
   * The person pressed Done: stop taking audio and let go of the microphone at once. The source
   * may still report the settled words (`final`), and then nothing more.
   */
  finish(): void;
  /**
   * Discard, Esc, or the person left: stop at once and let go of the microphone. Nothing is
   * reported after it, and a permission answered after it starts nothing.
   */
  cancel(): void;
  /**
   * In place of `cancel`, when the person left: a recording for a service is held for `again`, and
   * nothing is sent. With a service, `cancel` or `keep` may also follow `finish`, while the words
   * are on their way.
   */
  keep?(): void;
};

export type SpeechSource = {
  /**
   * Ask the system for the microphone and speech recognition, the first time only, then listen.
   * Everything heard comes to `report`, until the listening is finished or cancelled.
   */
  listen(report: (event: SpeechEvent) => void): SpeechListening;
  /**
   * Send the held recording once more, to the service it was made for: only on a real press, and
   * never by itself. Reported as a listening after its `finish`.
   */
  again?(report: (event: SpeechEvent) => void): SpeechListening;
  /** Let the held recording go. */
  drop?(): void;
  /** Native hide or minimize. Where present this replaces document visibility, which includes occlusion. */
  onWindowHidden?(listener: () => void): () => void;
  /** Open the system's privacy settings for what was refused. Absent where there are none. */
  openSettings?(what: SpeechAccess): void;
  /**
   * Where present, Dictate is the person's choice in Settings, off until they turn it on: the
   * composer offers it only while it is on. Its functions may be called unbound.
   */
  choice?: {
    on(): boolean;
    /** Only a person's own press of the switch changes it; the host refuses any other. */
    set(on: boolean): void;
    /** Heard after each answer to a press, also when the switch couldn't change. */
    subscribe(listener: () => void): () => void;
  };
  /**
   * Where present, the person can choose the language Dictate and calls listen for (Settings ›
   * Voice). The host keeps the choice, and takes only one its device recognizes. Its functions may
   * be called unbound.
   */
  languages?: {
    /** Read anew each time. */
    read(): Promise<SpeechLanguages>;
    /** Choose one, or null for the device's own; answers with what is kept then. */
    choose(language: string | null): Promise<SpeechLanguages>;
  };
  /**
   * Where present, the person can have a speech service turn Dictate's recordings into text, with
   * their own account (Settings › Voice). The host keeps the keys and the choice. A change answers
   * with a sentence when it couldn't be made whole. Its functions may be called unbound.
   */
  services?: {
    /** Null until the host has said. */
    now(): SpeechServices | null;
    subscribe(listener: () => void): () => void;
    /**
     * The person's yes to a service, with its key, or null for the one already kept. Only a real
     * press of the sheet's button counts; the host refuses any other. A new key is tried once at
     * the service before it is kept, and one the service refuses is not.
     */
    use(service: SpeechServiceId, key: string | null): Promise<SpeechServiceUse>;
    /** The person left the sheet: a key still being tried is let go, and not kept. */
    stopUse(): void;
    /** The person is on the sheet that the button of one of `asks` opened, by its id, or left it. */
    onAsked?(id: number | null): void;
    /** The person closed that line. */
    closeAsked?(id: number): void;
    /** Leave a service, for the device or for no Dictate at all. The key stays. */
    leave(dictation: "device" | "off"): Promise<string | null>;
    /** Take every key and every yes away. Dictate goes back to the device. */
    disconnect(): Promise<string | null>;
  };
};

/** One step of a scripted source: its event, `after` milliseconds after the step before. */
export type SpeechStep = { after: number; event: SpeechEvent };

/** A scripted source, with what a check reads back from it. */
export type ScriptedSpeech = SpeechSource & {
  /** With `stepped`, report the next step now; false when none is left or nobody listens. */
  step(): boolean;
  /** How many times `listen` was called. */
  readonly listens: number;
  /** How many times a listening was finished. */
  readonly finishes: number;
  /** How many times a listening was cancelled. */
  readonly cancels: number;
  /** How many times a listening was ended with its recording kept, sent again, and let go. */
  readonly kept: { keeps: number; agains: number; drops: number };
  /** Whether a listening may still report something. */
  readonly listening: boolean;
  /** Whether the microphone is on: the system said yes, and the listening hasn't ended. */
  readonly microphoneOn: boolean;
  /** What the latest `openSettings` opened, or null before any. */
  readonly settingsOpened: SpeechAccess | null;
};

/**
 * A source that plays `script` to each listening. Timed (the default), each step waits its
 * `after` on the page's own timers, which a check's page clock drives; `stepped`, a step comes only
 * when `step()` is called. `finish` stops the script and plays what `onFinish` gives for the words
 * heard so far (by default nothing: no settled words come); `cancel` stops everything. `onAgain`: a
 * recording can be sent again, and this is what comes of it.
 */
export function scriptedSpeech(
  script: readonly SpeechStep[],
  {
    stepped = false,
    onFinish = () => [],
    onAgain,
  }: {
    stepped?: boolean;
    onFinish?: (heard: string) => readonly SpeechStep[];
    onAgain?: () => readonly SpeechStep[];
  } = {},
): ScriptedSpeech {
  let listens = 0;
  let finishes = 0;
  let cancels = 0;
  const kept = { keeps: 0, agains: 0, drops: 0 };
  let microphoneOn = false;
  type Open = {
    report: (event: SpeechEvent) => void;
    steps: readonly SpeechStep[];
    next: number;
    heard: string;
  };
  let current: Open | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let settingsOpened: SpeechAccess | null = null;

  const stopTimer = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };
  const emit = (): boolean => {
    const open = current;
    if (!open || open.next >= open.steps.length) return false;
    const { event } = open.steps[open.next]!;
    open.next += 1;
    if (event.kind === "ready") microphoneOn = true;
    if (event.kind === "words") open.heard = event.text;
    if (event.kind === "refused" || event.kind === "failed") microphoneOn = false;
    open.report(event);
    return true;
  };
  const schedule = () => {
    const open = current;
    if (stepped || !open || open.next >= open.steps.length) return;
    timer = setTimeout(() => {
      timer = null;
      if (current === open && emit()) schedule();
    }, open.steps[open.next]!.after);
  };

  const open = (
    report: (event: SpeechEvent) => void,
    steps: readonly SpeechStep[],
  ): SpeechListening => {
    stopTimer();
    microphoneOn = false;
    const open: Open = { report, steps, next: 0, heard: "" };
    current = open;
    schedule();
    const stop = () => {
      if (current !== open) return;
      current = null;
      stopTimer();
      microphoneOn = false;
    };
    return {
      finish() {
        finishes += 1;
        if (current !== open) return;
        stopTimer();
        microphoneOn = false;
        // Only what comes after the microphone is left to come.
        open.steps = onFinish(open.heard).filter(
          ({ event }) => event.kind !== "level" && event.kind !== "ready",
        );
        open.next = 0;
        schedule();
      },
      cancel() {
        cancels += 1;
        stop();
      },
      keep() {
        kept.keeps += 1;
        stop();
      },
    };
  };
  return {
    listen(report) {
      listens += 1;
      return open(report, script);
    },
    ...(onAgain && {
      again(report: (event: SpeechEvent) => void) {
        kept.agains += 1;
        return open(report, onAgain());
      },
      drop: () => void (kept.drops += 1),
    }),
    openSettings(what) {
      settingsOpened = what;
    },
    step: emit,
    get listens() {
      return listens;
    },
    get finishes() {
      return finishes;
    },
    get cancels() {
      return cancels;
    },
    kept,
    get listening() {
      return current !== null && current.next < current.steps.length;
    },
    get microphoneOn() {
      return microphoneOn;
    },
    get settingsOpened() {
      return settingsOpened;
    },
  };
}

/**
 * What a recognizer settles on after Done: `heard` with the words it was still hearing, the next
 * of `pieces` after the one heard (or the same, when it was the last), `afterMs` later.
 */
export function settledAfter(
  pieces: readonly string[],
  afterMs: number,
): (heard: string) => SpeechStep[] {
  return (heard) => {
    const at = pieces.indexOf(heard);
    const text = at >= 0 && at + 1 < pieces.length ? pieces[at + 1]! : heard;
    return text ? [{ after: afterMs, event: { kind: "words", text, final: true } }] : [];
  };
}

/** How often a scripted source reports the level, in milliseconds. */
export const SCRIPTED_LEVEL_MS = 60;

/** A voice's level at `ms` into a stretch of speech: uneven, never silent, the same every run. */
const voiceAt = (ms: number) =>
  0.22 + 0.7 * Math.abs(Math.sin(ms * 0.0131) * Math.sin(ms * 0.0047 + 1.3));

/**
 * A person saying `pieces`, each the words heard so far, one every `pieceMs` after the system says
 * yes, with the level of a voice between them, then the last piece again as settled words and the
 * level of a quiet room after it.
 */
export function dictationScript(
  pieces: readonly string[],
  { pieceMs = 700, quietMs = 1200 }: { pieceMs?: number; quietMs?: number } = {},
): SpeechStep[] {
  // Every event at its time after the system's yes: the pieces, the settled words, the levels.
  const talking = pieces.length * pieceMs;
  const timeline: { at: number; event: SpeechEvent }[] = pieces.map((text, index) => ({
    at: (index + 1) * pieceMs,
    event: { kind: "words", text, final: false },
  }));
  if (pieces.length > 0)
    timeline.push({ at: talking + 1, event: { kind: "words", text: pieces.at(-1)!, final: true } });
  for (let at = SCRIPTED_LEVEL_MS; at <= talking + quietMs; at += SCRIPTED_LEVEL_MS)
    timeline.push({ at, event: { kind: "level", level: at <= talking ? voiceAt(at) : 0.04 } });
  timeline.sort((a, b) => a.at - b.at);
  const steps: SpeechStep[] = [{ after: 120, event: { kind: "ready" } }];
  let last = 0;
  for (const { at, event } of timeline) {
    steps.push({ after: at - last, event });
    last = at;
  }
  return steps;
}

/** The system refusing `what` on the first press. */
export const refusedScript = (what: SpeechAccess): SpeechStep[] => [
  { after: 120, event: { kind: "refused", what } },
];

/** A dictation that stops on its own after its first words. */
export const failedScript = (pieces: readonly string[], message: string): SpeechStep[] => [
  ...dictationScript(pieces, { quietMs: 0 }),
  { after: SCRIPTED_LEVEL_MS, event: { kind: "failed", message } },
];
