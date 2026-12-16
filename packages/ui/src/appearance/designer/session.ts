// The theme designer's conversation: one question at a time to the person's own agent, through the
// engine, and what came of it. One a window, so a question still out when Settings closes is the
// same one when it opens again. Asking, checking the answer, applying and saving are all here, so
// they can be started from outside the card too.

import type { AgentAskEnd, ClawtrateBridge, LongWait } from "@clawtrate/core";
import { readTheme, THEME_SCHEMA, themeQuestion } from "./answer.ts";
import type { Choice } from "./choices.ts";
import type { DesignedTheme, KeptTheme, ThemeDesignerHost } from "./host.ts";

/** Without a stated long wait the designer keeps its original limit. */
export const ASK_TIME_LIMIT_MS = 90_000;
/** The longest description a person can send. */
export const QUESTION_MAX_CHARS = 1000;

const BACKSTOP_MS = 60_000;
const DECLINED =
  "The model declined this request. Your theme is unchanged. Try describing the scene or colors directly.";
const INCOMPLETE = "Studio didn't receive a complete reply. Your theme is unchanged.";
const ANSWER_TOO_LONG =
  "The reply was too large to open. Your theme is unchanged. Try a simpler scene.";
const PROGRAM_LIMIT = "The model stopped before completing the request. Your theme is unchanged.";
const CONNECTION_LOST = "The connection timed out. Your theme is unchanged.";

function duration(ms: number) {
  const [value, unit] =
    ms % 3_600_000 === 0
      ? [ms / 3_600_000, "hour"]
      : ms % 60_000 === 0
        ? [ms / 60_000, "minute"]
        : [ms / 1000, "second"];
  return value === 1 ? `one ${unit}` : `${value} ${unit}s`;
}

const lateStart = (ms: number) =>
  `The model didn't start a reply within ${duration(ms)}. Your prompt and theme are unchanged.`;
const lateFinish = (ms: number) =>
  `Studio stopped after ${duration(ms)}. Your prompt and theme are unchanged.`;

export const TOO_LONG = "That took too long. Try again.";
/** A refinement whose theme was removed, in another window, while it was asked. */
export const SELECTION_CHANGED = "The selection changed. I kept your latest theme.";

/** What a theme applied says: saved, or in use for this session where storage didn't keep it. */
export function replyFor(updated: boolean, name: string, session = false): string {
  const done = updated ? "Updated" : "Created";
  return session ? `${done} ${name} for this session.` : `${done} and saved ${name}.`;
}
/** No theme: the answer was refused, by the engine or by the checks here, or none came. */
export const NO_THEME = "No theme came back. Try again.";

/** What Surprise me shows as the person's words, and what it asks the agent. */
export const SURPRISE = "Surprise me";
export const SURPRISE_QUESTION =
  "Surprise me with a theme of your own choosing, and give it a name.";

/** One question and what came back. */
export type Turn = { id: number; text: string; reply: string };

export type DesignerState = {
  turns: Turn[];
  /** A question is out: the box is held and Stop is offered. */
  asking: boolean;
  /** What the person is typing; kept when a question fails or is stopped. */
  question: string;
  /** Why the last question gave no theme, in plain words; "" when it did. */
  failure: string;
  /**
   * What the store said of something the card did that worked, such as an Undo that lasts for this
   * session: shown quietly, never as an error. "" when there is none.
   */
  note: string;
  /**
   * While the card says the subscription a `/theme` from a chat would have used can't be asked now:
   * its name, where one is known. Null when the card doesn't. Only that command sets it.
   */
  unavailable: { name?: string } | null;
  /** New was pressed: the next question makes a new theme rather than refining one. */
  fresh: boolean;
  /** The themes this designer saved or changed, newest last, each with what puts back the one before. */
  kept: (KeptTheme & { turn: number })[];
};

export type DesignerClock = {
  after(ms: number, run: () => void): () => void;
};

const SYSTEM_CLOCK: DesignerClock = {
  after(ms, run) {
    const timer = setTimeout(run, ms);
    return () => clearTimeout(timer);
  },
};

const EMPTY: DesignerState = {
  turns: [],
  asking: false,
  question: "",
  failure: "",
  note: "",
  unavailable: null,
  fresh: false,
  kept: [],
};

/** What the engine answers once a question was stopped: nothing is shown for it. */
const STOPPED = "The question was stopped.";
/** The engine's lines for an answer it refused or that never came: all are `NO_THEME` here. */
const NO_ANSWER = [
  /^The answer wasn't in the shape asked for\.$/,
  /^The answer was too long\.$/,
  / gave no answer\.$/,
];

/**
 * Only an older engine needs the fallback that recognises its sentences. `effort`: a level was
 * sent, so the engine's line for one its model doesn't offer is shown as it comes.
 */
function failureOf(end: AgentAskEnd | undefined, long?: LongWait, effort?: string): string {
  if (end === undefined || !("refused" in end)) return NO_THEME;
  const line = /^\p{Lu}.{0,300}\.$/u.test(end.refused) ? end.refused : NO_THEME;
  switch (end.kind) {
    case "timed-out-first-reply":
      return long ? lateStart(long.firstReplyMs) : NO_THEME;
    case "timed-out":
      return long ? lateFinish(long.totalMs) : line;
    case "connection-lost":
      return long ? CONNECTION_LOST : NO_THEME;
    case "declined":
      return long ? DECLINED : NO_THEME;
    case "incomplete":
      return long ? INCOMPLETE : NO_THEME;
    case "answer-too-long":
      return long ? ANSWER_TOO_LONG : NO_THEME;
    case "program-limit":
      return long ? PROGRAM_LIMIT : NO_THEME;
    case "effort-not-offered":
      return long || effort !== undefined ? line : NO_THEME;
    case "unsupported":
      return long ? line : NO_THEME;
    case "busy":
    case "engine-busy":
    case "closing":
    case "signed-out":
    case "usage-limit":
    case "model-not-offered":
    case "no-models":
    case "no-subscription":
    case "cannot-answer":
    case "home-changed":
    case "question-too-long":
    case "bad-request":
      return line;
    case undefined:
      return long || NO_ANSWER.some((each) => each.test(line)) ? NO_THEME : line;
    default:
      return NO_THEME;
  }
}

/** What to ask, beside the host and the agent: what the box holds, unless given here. */
export type AskOptions = {
  /** The words to send, in place of what is typed; the box is left as it is. */
  words?: string;
  /** The words shown as the person's, when they differ from what is sent. */
  shown?: string;
  /** A new theme, whatever came before. */
  fresh?: boolean;
};

/**
 * How a question ended: a theme saved and in use, by its turn; the words for why none was; stopped;
 * or not asked, because nothing was given or one was already out.
 */
export type AskOutcome =
  | { kept: KeptTheme; turn: number }
  | { failure: string }
  | { stopped: true }
  | { busy: true }
  | { empty: true };

export function createDesignerSession(
  bridge: Pick<ClawtrateBridge, "invoke">,
  clock: DesignerClock = SYSTEM_CLOCK,
) {
  let state = EMPTY;
  let serial = 0;
  // A checked design the store refused stays in this window. Sending the same draft again
  // retries the save without asking the agent for a different design.
  let unsaved: { key: string; theme: DesignedTheme } | undefined;
  /** The question out now; null when none is. */
  let out: { stop(): void } | null = null;
  /**
   * The words each of New and Refine had when the person went to the other, held for this window
   * and never stored. Refine's go with the mark of the theme in use then, and come back only to it.
   */
  let parked: { fresh: string; refine: { text: string; mark: string } | null } = {
    fresh: "",
    refine: null,
  };
  const listeners = new Set<() => void>();

  const change = (patch: Partial<DesignerState>) => {
    state = { ...state, ...patch };
    for (const listener of listeners) listener();
  };

  /**
   * A question refines the theme in use once this designer has made one, or when the one in use is
   * a theme it made before (the window was opened again since), unless New was pressed.
   */
  const refining = (host?: ThemeDesignerHost) =>
    !state.fresh && (state.kept.length > 0 || host?.designed?.() === true);

  const stopAsking = () => void bridge.invoke({ type: "stopAskingAgent" }).catch(() => {});

  /**
   * Asks `choice` for a theme, checks the answer, and saves and uses it through `host`: a new theme,
   * or the theme in use refined. Resolves once it has ended, whatever the end.
   */
  async function ask(
    host: ThemeDesignerHost,
    choice: Choice,
    options: AskOptions = {},
  ): Promise<AskOutcome> {
    const typed = options.words === undefined;
    const text = (options.words ?? state.question).trim().slice(0, QUESTION_MAX_CHARS);
    if (text === "") return { empty: true };
    if (out !== null) return { busy: true };
    const id = ++serial;
    const { long } = choice;
    let finish!: (why: "late" | "stopped") => void;
    const interrupted = new Promise<"late" | "stopped">((resolve) => {
      finish = resolve;
    });
    const asked = { stop: () => finish("stopped") };
    out = asked;
    const refine = options.fresh !== true && refining(host);
    // Refining: the theme in use goes with the question, so only what is asked for changes.
    const current: DesignedTheme | undefined = refine ? host.current() : undefined;
    const about = refine ? host.inUse?.() : undefined;
    const key = JSON.stringify([
      text,
      typed,
      choice.subscription,
      choice.model,
      choice.effort,
      refine ? host.mark() : null,
    ]);
    const retry = unsaved?.key === key ? unsaved.theme : undefined;
    unsaved = undefined;
    change({ asking: true, failure: "", note: "", unavailable: null });
    // A silent bridge may never settle, even after Stop. Let the box go immediately.
    const cancel = clock.after(long ? long.totalMs + BACKSTOP_MS : ASK_TIME_LIMIT_MS, () => {
      if (out !== asked) return;
      finish("late");
      stopAsking();
    });
    let end: AgentAskEnd | "late" | "stopped" | undefined;
    try {
      end = retry
        ? { answer: retry }
        : await Promise.race([
            interrupted,
            bridge.invoke({
              type: "askAgent",
              subscription: choice.subscription,
              model: choice.model,
              ...(choice.effort === undefined ? {} : { effort: choice.effort }),
              prompt: themeQuestion(text, current),
              schema: THEME_SCHEMA,
              ...(long ? { wait: "long" as const } : {}),
            }),
          ]);
    } catch {
      end = undefined;
    } finally {
      cancel();
    }
    if (out !== asked || end === "stopped") return { stopped: true };
    const failed = (failure: string): AskOutcome => {
      out = null;
      change({ asking: false, failure });
      return { failure };
    };
    if (end === "late") return failed(long ? lateFinish(long.totalMs) : TOO_LONG);
    if (end === undefined || "refused" in end) {
      if (
        end?.kind === "stopped" ||
        (!long && end?.kind === undefined && end?.refused === STOPPED)
      ) {
        out = null;
        change({ asking: false });
        return { stopped: true };
      }
      return failed(failureOf(end, long, choice.effort));
    }
    const theme = readTheme(end.answer);
    if (theme === undefined) return failed(NO_THEME);
    // The theme it refines was removed meanwhile (in another window, say): nothing of the answer
    // is used, it never lands on another theme, and the theme in use now stays.
    if (about !== undefined && host.has?.(about) === false) return failed(SELECTION_CHANGED);
    // The host applies and saves in one synchronous operation.
    if (out !== asked) return { stopped: true };
    out = null;
    const kept = refine ? host.refine(theme) : host.keep(theme);
    if ("refused" in kept) {
      unsaved = { key, theme };
      return failed(kept.refused);
    }
    const updated = refine && "copied" in kept && !kept.copied;
    const reply = replyFor(updated, kept.name, kept.session === true);
    change({
      asking: false,
      turns: [...state.turns.slice(-15), { id, text: options.shown ?? text, reply }],
      // What was sent from the box is done: it is clear for the next change.
      question: typed ? "" : state.question,
      fresh: false,
      kept: [
        ...state.kept,
        { name: kept.name, undo: kept.undo, ...(kept.live ? { live: kept.live } : {}), turn: id },
      ],
    });
    return { kept, turn: id };
  }

  /** Undoes the theme of `turn`; the store's line when that is for this session only. */
  function undoTurn(turn: number): string | undefined {
    const kept = state.kept.find((each) => each.turn === turn);
    if (kept === undefined || out !== null) return undefined;
    // Changed in another window since: its Undo is gone, and nothing is put back over that.
    if (kept.live?.() === false) {
      change({ kept: state.kept.filter((each) => each !== kept) });
      return undefined;
    }
    const done = kept.undo();
    change({
      kept: state.kept.filter((each) => each !== kept),
      turns: state.turns.filter((each) => each.id !== turn),
      failure: "",
      // Put back for this session only: the card says so, quietly.
      note: done?.line ?? "",
    });
    return done?.line;
  }

  /** Ends the question out now; what was typed stays. */
  function stop() {
    if (out === null) return;
    out.stop();
    out = null;
    change({ asking: false, failure: "", note: "" });
    stopAsking();
  }

  return {
    get: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    type(question: string) {
      if (out !== null) return;
      unsaved = undefined;
      change({ question: question.slice(0, QUESTION_MAX_CHARS), failure: "", note: "" });
    },
    ask,
    /** A theme of the agent's own choosing, with a name: always a new one. */
    surprise(host: ThemeDesignerHost, choice: Choice) {
      return ask(host, choice, { words: SURPRISE_QUESTION, shown: SURPRISE, fresh: true });
    },
    stop,
    /**
     * Starts over: the next question makes a new theme, and the card is cleared at once. What is in
     * use stays. Words being written to refine it are parked, and New's own come back.
     */
    startNew(host?: ThemeDesignerHost) {
      stop();
      const question = state.fresh ? "" : parked.fresh;
      if (!state.fresh)
        parked = { fresh: "", refine: { text: state.question, mark: host?.mark() ?? "" } };
      change({ turns: [], question, failure: "", note: "", unavailable: null, fresh: true });
    },
    /**
     * A `/theme`'s words from a chat, whose remembered subscription (by `name`, where one is known)
     * can't be asked now: on New, in the box, so the person picks and sends them here. They take the
     * place of New's own words, since they were just typed; words written to refine the theme in
     * use are parked as New parks them.
     */
    bring(host: ThemeDesignerHost, words: string, name?: string) {
      if (out !== null) return;
      if (refining(host))
        parked = { fresh: "", refine: { text: state.question, mark: host.mark() } };
      change({
        turns: [],
        question: words.slice(0, QUESTION_MAX_CHARS),
        failure: "",
        note: "",
        unavailable: name === undefined ? {} : { name },
        fresh: true,
      });
    },
    /** The card no longer says the remembered subscription can't be asked. */
    settle() {
      if (state.unavailable !== null) change({ unavailable: null });
    },
    /**
     * Back from New to refining the theme in use. New's words are parked; Refine's own come back
     * while the theme in use is the one they were written for, and are dropped otherwise.
     */
    refine(host?: ThemeDesignerHost) {
      if (!state.fresh) return;
      stop();
      const back = parked.refine;
      const same = back !== null && back.mark === (host?.mark() ?? "");
      parked = { fresh: state.question, refine: null };
      change({
        fresh: false,
        failure: "",
        note: "",
        unavailable: null,
        question: same ? back.text : "",
      });
    },
    /** Whether the next question refines the theme in use. */
    refining,
    /** Puts back what was there before the last theme this designer saved or changed. */
    undo() {
      const last = undoable(state).at(-1);
      if (last !== undefined) undoTurn(last.turn);
    },
    /** Says, quietly where the card's lines show, what the store said of something the card did. */
    tell(note: string) {
      change({ note, failure: "" });
    },
    /** Puts back what was there before the theme of `turn`, while it is still one kept here. */
    undoTurn,
  };
}

export type DesignerSession = ReturnType<typeof createDesignerSession>;

/** The themes Undo can still put back: those no other window has changed or removed since. */
export const undoable = (at: DesignerState) => at.kept.filter((each) => each.live?.() !== false);

const sessions = new WeakMap<object, DesignerSession>();

/** The window's designer for `bridge`, made the first time it is asked for. */
export function designerSession(bridge: Pick<ClawtrateBridge, "invoke">): DesignerSession {
  let session = sessions.get(bridge);
  if (session === undefined) {
    session = createDesignerSession(bridge);
    sessions.set(bridge, session);
  }
  return session;
}
