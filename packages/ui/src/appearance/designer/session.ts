// The theme designer's conversation: one question at a time to the person's own agent, through the
// engine, and what came of it. One a window, so a question still out when Settings closes is the
// same one when it opens again. Asking, checking the answer, applying and saving are all here, so
// they can be started from outside the card too.

import type { AgentAskEnd, ClawtrateBridge, LongWait } from "@clawtrate/core";
import { themePanel } from "../theme-panel.ts";
import { haptic } from "../../haptics.ts";
import { keepWords, keptWords } from "../../kept-drafts.ts";
import type { ArtContrast } from "../art-contrast.ts";
import { illustrateTheme, type ArtworkProgress } from "./illustration.ts";
import { applyDesign, designRequest, UNCHANGED_ART } from "./design-request.ts";
import {
  artworkSchema,
  extendedThemeSchema,
  ANSWER_TOO_LONG,
  checkExtendedTheme,
  readTheme,
  THEME_SCHEMA,
  themeQuestion,
} from "./answer.ts";
import type { Reference } from "./picture.ts";
import type { Choice } from "./choices.ts";
import { SELECTION_CHANGED } from "./host.ts";
import type { DesignedTheme, HostPick, KeptTheme, ThemeDesignerHost } from "./host.ts";

/** Without a stated long wait the designer keeps its original limit. */
export const ASK_TIME_LIMIT_MS = 90_000;
/** The longest description a person can send. */
export const QUESTION_MAX_CHARS = 1000;

const BACKSTOP_MS = 60_000;
const DECLINED =
  "The model declined this request. Your theme is unchanged. Try describing the scene or colors directly.";
const INCOMPLETE = "Studio didn't receive a complete reply. Your theme is unchanged.";
const PROGRAM_LIMIT = "The model stopped before completing the request. Your theme is unchanged.";
const MALFORMED = "The theme data was missing or malformed. Your theme is unchanged.";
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
/** The selection or saved themes changed while a design was being made. */
export { SELECTION_CHANGED };

/** What a theme applied says: saved, or in use for this session where storage didn't keep it. */
export function replyFor(updated: boolean, name: string, session = false): string {
  const done = updated ? "Updated" : "Created";
  return session ? `${done} ${name} for this session.` : `${done} and saved ${name}.`;
}
/** No theme: the answer was refused, by the engine or by the checks here, or none came. */
export const NO_THEME = "No theme came back. Try again.";

/** A different suggestion on each press, even when two presses follow each other. */
export const INSPIRATION = [
  "A moonlit ocean with a navy background and pale gold accents, called High Tide",
  "Light cream paper with a sage green accent, called Matcha",
  "A pitch black background with hot pink accents and an electric blue glow, called After Hours",
  "An autumn forest with copper accents, called Copperwood",
  "A soft lavender dusk in Kyoto with peach highlights, called Plum Sky",
  "A dark arctic sky with a mint glow and an icy cyan accent, called Ice Shelf",
];

/** One question and what came back. */
export type Turn = {
  id: number;
  target: string;
  text: string;
  reply: string;
  model: string;
  effort?: string;
  name: string;
  primary: string;
  secondary: string;
  night: string;
  day: string;
  contrastChecked: boolean;
  wallpaperKept: boolean;
  illustration?: "generated" | "edited";
};

/** New hides the conversation. Refining or selecting a theme restores only its own turns. */
export const turnsFor = (state: DesignerState, target: string) =>
  state.fresh ? [] : state.turns.filter((turn) => turn.target === target);

export const selectedTheme = (host: ThemeDesignerHost) => host.themeId?.() ?? host.current().name;

export const savedDuringEdit = (name: string, editing: string) =>
  `Saved ${name}. Finish editing ${editing} to switch to it.`;

export const NO_IMAGES =
  "This subscription can’t receive image references. Choose another model or remove the images.";

export const picturePrompt = (refine: boolean, count: number) =>
  count
    ? (refine ? "Refine the current theme using " : "Create a cohesive theme from ") +
      (count === 1 ? "this reference." : "these references.") +
      " Match the color palette."
    : "";

type Draft = { question: string; references: Reference[] };
const blank: Draft = { question: "", references: [] };

export type StudioNotice = {
  text: string;
  /** The saved result, absent on failure. */
  target?: string;
  undo?: () => void;
};

export type DesignerState = Draft & {
  /** Only a question sent from chat holds the chat composer. */
  fromChat?: true;
  /** The New draft replaced by Reuse prompt, until New is edited or sent. */
  replaced: Draft | null;
  sendingTo?: string;
  artwork?: ArtworkProgress;
  turns: Turn[];
  /** A question is out: the box is held and Stop is offered. */
  asking: boolean;
  /** Why the last question gave no theme, in plain words; "" when it did. */
  failure: string;
  signIn?: string | undefined;
  signInOn?: string | null | undefined;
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
  kept: (KeptTheme & {
    turn: number;
    updated?: true;
    aside?: { after: HostPick | undefined; panel: number };
  })[];
};

export const canSuggest = (state: DesignerState) =>
  !state.asking && !state.question && !state.references.length;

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
  replaced: null,
  asking: false,
  ...blank,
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
 * sent, so an unsupported level can be distinguished from a general failure.
 */
function failureOf(end: AgentAskEnd | undefined, long?: LongWait, effort?: string): string {
  if (end === undefined || !("refused" in end)) return NO_THEME;
  const line = /^\p{Lu}.{0,300}\.$/u.test(end.refused) ? end.refused : NO_THEME;
  if (long) {
    switch (end.kind) {
      case "busy":
        return "The model is busy. Wait a moment and try again.";
      case "model-not-offered":
        return "That model isn’t available. Choose another model.";
      case "question-too-long":
        return "Describe the theme in up to 1,000 characters.";
      case "bad-request":
        return "The provider couldn’t process this theme. Try a shorter description.";
      case "wrong-shape":
        return MALFORMED;
      case "failed":
        return "The model couldn’t create the theme. Try again or pick a different model.";
    }
  }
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
      return long || effort !== undefined
        ? "Studio couldn’t confirm the requested effort. Your theme is unchanged."
        : NO_THEME;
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
  fromChat?: true;
};

/**
 * How a question ended: kept in use, saved to the gallery alone, refused, stopped,
 * or not asked, because nothing was given or one was already out.
 */
export type AskOutcome =
  | { kept: KeptTheme; turn: number }
  | { saved: string; turn: number; note?: string }
  | { failure: string }
  | { stopped: true }
  | { busy: true }
  | { empty: true };

/** What the description being written is kept under, also across a restart. */
const TYPED = "theme-question";

export function createDesignerSession(
  bridge: Pick<ClawtrateBridge, "invoke"> & Partial<Pick<ClawtrateBridge, "getState">>,
  clock: DesignerClock = SYSTEM_CLOCK,
  /** What an earlier start left in the box. */
  question = "",
) {
  let state = { ...EMPTY, question };
  const views = new Set<() => boolean>();
  let notice: StudioNotice | null = null;
  let pendingFocus: string | undefined;
  let watch: (() => void) | undefined;

  function dismiss() {
    watch?.();
    watch = undefined;
    if (!notice) return;
    notice = null;
    for (const listener of listeners) listener();
  }

  let serial = 0;
  // A checked design the store refused stays in this window. Sending the same draft again
  // retries the save without asking the agent for a different design.
  let unsaved:
    | { key: string; theme: DesignedTheme; extended: boolean; galleryOnly: boolean; mark: string }
    | undefined;
  let previousSuggestion = "";
  let explicitRefine = false;
  /** The question out now; null when none is. */
  let out: { stop(): void } | null = null;
  /**
   * The words each of New and Refine had when the person went to the other, held for this window:
   * a restart keeps only one's (`TYPED`). Refine's go with the mark of the theme in use then, and
   * come back only to it.
   */
  const draft = (): Draft => ({ question: state.question, references: state.references });
  let parked: { fresh: Draft; refine: (Draft & { mark: string }) | null } = {
    fresh: blank,
    refine: null,
  };
  const listeners = new Set<() => void>();

  const change = (patch: Partial<DesignerState>) => {
    state = { ...state, ...patch };
    if (!state.asking) {
      delete state.sendingTo;
      delete state.fromChat;
      delete state.artwork;
    }
    // The words in the box, or while it is empty those New or Refine put by. Sent ones aren't kept: a
    // design that a restart ends is said to have stopped.
    const words =
      (state.asking ? "" : state.question) ||
      parked.fresh.question ||
      parked.refine?.question ||
      "";
    keepWords(TYPED, words);
    for (const listener of listeners) listener();
  };

  /**
   * A question refines the theme in use once this designer has made one, or when the one in use is
   * a theme it made before (the window was opened again since), unless New was pressed.
   */
  const refining = (host?: ThemeDesignerHost) =>
    !state.fresh &&
    (explicitRefine || state.kept.some((each) => !each.aside) || host?.designed?.() === true);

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
    const refine = options.fresh !== true && refining(host);
    // A moving wallpaper's reference is only ever local: never sent.
    const images = typed
      ? state.references.filter((item) => !item.moving).map((item) => item.wire)
      : [];
    const fallback = picturePrompt(refine, images.length);
    const text = (options.words ?? state.question).trim().slice(0, QUESTION_MAX_CHARS) || fallback;
    if (text === "") return { empty: true };
    if (out !== null) return { busy: true };
    if (images.length && !choice.recipient) {
      change({ failure: NO_IMAGES, signIn: undefined });
      return { failure: NO_IMAGES };
    }
    dismiss();
    const away = () => !options.fromChat && ![...views].some((visible) => visible());
    const id = ++serial;
    const { long } = choice;
    const artwork = choice.artwork;
    // Reading the revision follows writes whose storage event is still in flight.
    // Do this before validating the target or preparing either question.
    const intended = refine ? host.mark() : undefined;
    const revision = () => host.revision?.() ?? host.mark();
    const started = revision();
    const picture = refine ? host.picture?.() : undefined;
    const replace = artwork?.replace;
    if (
      (refine && intended !== host.mark()) ||
      (artwork && picture && !picture.generated && !replace) ||
      (replace &&
        (replace.target !== selectedTheme(host) ||
          replace.wallpaper !== picture?.id ||
          picture.generated))
    ) {
      change({ failure: SELECTION_CHANGED, signIn: undefined });
      return { failure: SELECTION_CHANGED };
    }
    if (
      artwork &&
      (!host.extended?.() ||
        !host.prepareArtwork ||
        (artwork.edit && (picture?.id !== artwork.edit || !picture.generated)))
    ) {
      const failure =
        "Studio couldn’t verify the ChatGPT connection for images. Your theme is unchanged.";
      change({ failure, signIn: undefined });
      return { failure };
    }
    let finish!: (why: "late" | "stopped") => void;
    const interrupted = new Promise<"late" | "stopped">((resolve) => {
      finish = resolve;
    });
    const asked = { stop: () => finish("stopped") };
    out = asked;
    // Refining: the theme in use goes with the question, so only what is asked for changes.
    const extended = host.extended?.() === true && !artwork;
    const current = refine ? host.current(extended) : undefined;
    const request = extended ? designRequest(text, current, host.hasWallpaper?.()) : undefined;
    const source = refine ? host.source?.() : undefined;
    const key = JSON.stringify([
      text,
      typed,
      images,
      choice.subscription,
      choice.model,
      choice.effort,
      artwork,
      refine ? host.mark() : null,
    ]);
    const retry = unsaved?.key === key && (!extended || unsaved.extended) ? unsaved : undefined;
    unsaved = undefined;
    change({
      asking: true,
      signIn: undefined,
      ...(options.fromChat ? { fromChat: true } : {}),
      ...(typed && state.fresh ? { replaced: null } : {}),
      ...(images.length && !retry ? { sendingTo: choice.recipient! } : {}),
      failure: "",
      note: "",
      unavailable: null,
    });
    // A silent bridge may never settle, even after Stop. Let the box go immediately.
    const cancel = clock.after(
      artwork ? 3600000 + BACKSTOP_MS : long ? long.totalMs + BACKSTOP_MS : ASK_TIME_LIMIT_MS,
      () => {
        if (out !== asked) return;
        finish("late");
        stopAsking();
      },
    );
    let prepared: DesignedTheme | undefined;
    const askedOn = bridge.getState?.().connection.gatewayId;
    let artFailure: { refused: string; signIn?: string } | undefined;
    let end: AgentAskEnd | "late" | "stopped" | undefined;
    try {
      end = retry
        ? { answer: retry.theme }
        : await Promise.race([
            interrupted,
            bridge
              .invoke({
                type: "askAgent",
                subscription: choice.subscription,
                model: choice.model,
                ...(choice.effort === undefined ? {} : { effort: choice.effort }),
                prompt: themeQuestion(text, current, extended),
                ...(images.length ? { images } : {}),
                schema: artwork
                  ? artworkSchema(artwork.edit ? "revise" : "paint")
                  : request
                    ? extendedThemeSchema(request)
                    : THEME_SCHEMA,
                ...(long ? { wait: "long" as const } : {}),
              })
              .then(async (first) => {
                if (!artwork || "refused" in first || out !== asked) return first;
                const result = await illustrateTheme(
                  bridge,
                  host,
                  artwork,
                  first.answer,
                  current,
                  source,
                  images,
                  () => out === asked,
                  (at) => {
                    if (out === asked) change({ artwork: at });
                  },
                );
                if ("refused" in result) artFailure = result;
                else prepared = result.theme;
                return first;
              }),
          ]);
    } catch {
      end = undefined;
    } finally {
      cancel();
    }
    if (out !== asked || end === "stopped") return { stopped: true };
    const failed = (failure: string, name = current?.name ?? "New theme"): AskOutcome => {
      out = null;
      if (away()) notice = { text: `Studio couldn't finish “${name}”. Your theme is unchanged.` };
      const signIn =
        end && typeof end === "object" && "refused" in end && end.kind === "signed-out"
          ? choice.subscription
          : artFailure?.signIn;
      change({ asking: false, failure, signIn, signInOn: askedOn });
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
      if (images.length && end?.kind === "unsupported") return failed(NO_IMAGES);
      if (images.length && end?.kind === "bad-request")
        return failed("Attach a PNG or JPEG under 12 MB and try again.");
      if (images.length && end?.kind === "failed")
        return failed("The model couldn’t create the theme. Try again or pick a different model.");
      return failed(failureOf(end, long, choice.effort));
    }
    if (artFailure) return failed(artFailure.refused);
    let theme: DesignedTheme | undefined;
    if (request && !retry) {
      const reply = checkExtendedTheme(end.answer, request);
      if (!reply) return failed(long ? MALFORMED : NO_THEME);
      if ("refused" in reply) return failed(reply.refused);
      theme = applyDesign(reply, current);
      if (!theme) return failed(UNCHANGED_ART);
    } else {
      // Turning Extended off after a refusal lets the same draft save its colours.
      theme = prepared ?? (request || artwork ? retry?.theme : readTheme(end.answer));
      if (!theme) return failed(long ? MALFORMED : NO_THEME);
    }
    let checkedPicture: ArtContrast | undefined;
    if (refine && !theme.artwork?.wallpaper && (source || revision() === started)) {
      try {
        const checked = host.checkRefinement?.(theme, source);
        if (checked) checkedPicture = await checked;
      } catch (error) {
        if (out !== asked) return { stopped: true };
        return failed(error instanceof Error ? error.message : NO_THEME);
      }
      if (out !== asked) return { stopped: true };
    }
    // Follow newer writes even if their storage event has yet to reach this window.
    // Making room in a full gallery retries only the save. A newer choice still wins,
    // whether made during the question or while the answer waited for space.
    const editing = themePanel.changedEdit();
    const changed =
      revision() !== started ||
      editing !== null ||
      (retry !== undefined && (retry.galleryOnly || retry.mark !== host.mark()));
    if (changed && (!host.saveAside || (options.fromChat && !editing)))
      return failed(SELECTION_CHANGED);
    // The host applies and saves in one synchronous operation.
    if (out !== asked) return { stopped: true };
    out = null;
    if (!changed) themePanel.allowsChoice();
    const kept = changed
      ? host.saveAside!(theme, source, checkedPicture)
      : refine
        ? host.refine(theme, checkedPicture)
        : host.keep(theme);
    if ("refused" in kept) {
      unsaved = { key, theme, extended, galleryOnly: changed, mark: host.mark() };
      return failed(kept.refused, theme.name);
    }
    const updated = refine && "copied" in kept && !kept.copied;
    const reply = replyFor(updated, kept.name, kept.session === true);
    // Keep only the checked fields and the choice used for this request. An answer cannot
    // describe its own checks, token usage or model. Never keep its raw text or attachments.
    const turn: Turn = {
      id,
      target: "target" in kept ? kept.target : selectedTheme(host),
      text: options.shown ?? text,
      reply,
      model: choice.modelName || choice.model,
      ...(choice.effort ? { effort: choice.effort } : {}),
      name: kept.name,
      primary: theme.dark.accent,
      secondary: theme.dark.secondary,
      night: theme.dark.background,
      day: theme.light.background,
      ...(artwork && theme.artwork?.wallpaper
        ? { illustration: artwork.edit || artwork.references ? "edited" : "generated" }
        : {}),
      contrastChecked: host.checkContrast?.("target" in kept ? kept.target : undefined) === true,
      wallpaperKept: checkedPicture !== undefined && !!(source?.wallpaper ?? host.hasWallpaper?.()),
    };
    const turns = [...state.turns.slice(-15), turn];
    if (away()) {
      const finished = `Studio finished “${kept.name}”`;
      const text = !kept.session
        ? `${finished}.`
        : "undo" in kept
          ? `${finished} for this session. Export it to keep a copy.`
          : `${finished} for this session. Open it to use or export it.`;
      const result = { text, target: turn.target };
      notice = result;
      if ("undo" in kept) {
        const savedAt = revision();
        const valid = () => revision() === savedAt && kept.live?.() !== false;
        const withUndo = {
          ...result,
          undo() {
            if (notice !== withUndo) return;
            dismiss();
            if (valid()) undoFromStudio(id);
          },
        };
        notice = withUndo;
        watch = host.subscribe?.(() => {
          if (notice !== withUndo || valid()) return;
          watch?.();
          watch = undefined;
          notice = result;
          for (const listener of listeners) listener();
        });
      }
    }
    // Clear only what was sent. Moving wallpapers stay in the box for local use.
    const remaining = typed
      ? { question: "", references: state.references.filter((item) => item.moving) }
      : {};
    if ("target" in kept) {
      // Keep this turn with its own card. Its colours have never been in use, so neither
      // the header reveal nor the Undo for the newer choice belongs to this answer.
      const note = editing ? savedDuringEdit(kept.name, editing.name) : SELECTION_CHANGED;
      change({
        asking: false,
        turns,
        note: editing ? "" : note,
        ...(editing && {
          kept: [
            ...state.kept,
            {
              ...kept.reversal,
              turn: id,
              aside: { after: host.picks?.().at(-1), panel: editing.serial },
            },
          ],
        }),
        fresh: false,
        ...remaining,
      });
      return { saved: kept.name, turn: id, ...(editing && { note }) };
    }
    change({
      asking: false,
      turns,
      ...remaining,
      fresh: false,
      kept: [
        ...state.kept,
        {
          name: kept.name,
          undo: kept.undo,
          ...(kept.live ? { live: kept.live } : {}),
          ...(updated ? { updated: true as const } : {}),
          turn: id,
        },
      ],
    });
    return { kept, turn: id };
  }

  /** Undoes the theme of `turn`; the store's line when that is for this session only. */
  function undoTurn(turn: number): string | undefined {
    const kept = state.kept.find((each) => each.turn === turn);
    if (kept === undefined || out !== null) return undefined;
    // A stale button must not take away an edit. A later refinement may itself be undone.
    if (kept.live?.(true) === false) return undefined;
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

  /** The Studio header and notice give the same feedback, only when Undo took effect. */
  function undoFromStudio(id: number) {
    const entry = state.kept.find((each) => each.turn === id);
    if (!entry) return;
    undoTurn(id);
    if (!state.kept.includes(entry)) haptic("return");
  }

  /** Ends the question out now; what was typed stays. */
  function stop() {
    if (out === null) return;
    out.stop();
    out = null;
    change({ asking: false, failure: "", note: "" });
    stopAsking();
  }

  /** An explicit copy starts a text-only New draft. Keep the active refinement intact. */
  function copyToNew(
    host: ThemeDesignerHost,
    words: string,
    unavailable: DesignerState["unavailable"],
  ) {
    if (out !== null) return;
    const before = parked.fresh;
    const replaced = !unavailable && (before.question || before.references.length) ? before : null;
    if (refining(host)) parked = { fresh: blank, refine: { ...draft(), mark: host.mark() } };
    unsaved = undefined;
    change({
      references: [],
      question: words.slice(0, QUESTION_MAX_CHARS),
      replaced,
      failure: "",
      note: "",
      unavailable,
      fresh: true,
    });
  }

  return {
    get: () => state,
    showStudio(visible: () => boolean = () => true) {
      if (notice && visible()) dismiss();
      views.add(visible);
      return () => void views.delete(visible);
    },
    notice: () => notice,
    dismiss,
    openNotice() {
      pendingFocus = notice?.target;
      dismiss();
    },
    takeFocus() {
      const target = pendingFocus;
      pendingFocus = undefined;
      return target;
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    type(question: string) {
      if (out !== null) return;
      unsaved = undefined;
      change({
        question: question.slice(0, QUESTION_MAX_CHARS),
        failure: "",
        note: "",
        ...(state.fresh ? { replaced: null } : {}),
      });
    },
    attach(references: Reference[]) {
      if (!out)
        change({ references, failure: "", note: "", ...(state.fresh ? { replaced: null } : {}) });
    },
    installed(kept: KeptTheme) {
      unsaved = undefined;
      change({
        references: [],
        fresh: false,
        failure: "",
        unavailable: null,
        note: "",
        kept: [...state.kept, { ...kept, turn: ++serial }],
      });
    },
    ask,
    /** A named suggestion starts a new theme. */
    surprise(host: ThemeDesignerHost, choice: Choice) {
      if (out || !canSuggest(state)) return Promise.resolve({ busy: true } as const);
      const choices = INSPIRATION.filter((item) => item !== previousSuggestion);
      previousSuggestion = choices[Math.floor(Math.random() * choices.length)]!;
      // Send the suggestion directly. Neither draft belongs to this question.
      return ask(host, choice, { words: previousSuggestion, fresh: true });
    },
    stop,
    /**
     * Starts over: the next question makes a new theme, and the card is cleared at once. What is in
     * use stays. Words being written to refine it are parked, and New's own come back.
     */
    startNew(host?: ThemeDesignerHost) {
      if (out) return;
      const next = state.fresh ? blank : parked.fresh;
      if (!state.fresh) parked = { fresh: blank, refine: { ...draft(), mark: host?.mark() ?? "" } };
      change({ ...next, failure: "", note: "", unavailable: null, fresh: true });
    },
    /**
     * A `/theme`'s words from a chat, whose remembered subscription (by `name`, where one is known)
     * can't be asked now: on New, in the box, so the person picks and sends them here. They take the
     * place of New's own words, since they were just typed; words written to refine the theme in
     * use are parked as New parks them.
     */
    bring(host: ThemeDesignerHost, words: string, name?: string) {
      copyToNew(host, words, name === undefined ? {} : { name });
    },
    reuse(host: ThemeDesignerHost, turn: Turn) {
      if (turnsFor(state, selectedTheme(host)).includes(turn)) copyToNew(host, turn.text, null);
    },
    undoReuse() {
      if (out || !state.fresh || !state.replaced) return;
      change({ ...state.replaced, replaced: null, failure: "", note: "" });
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
      if (!state.fresh && (!host || refining(host))) return;
      if (out) return;
      explicitRefine = true;
      const back = parked.refine;
      const same = back !== null && back.mark === (host?.mark() ?? "");
      parked = { fresh: draft(), refine: null };
      change({
        fresh: false,
        failure: "",
        note: "",
        unavailable: null,
        question: same ? back.question : "",
        references: same ? back.references : [],
      });
    },
    /** Whether the next question refines the theme in use. */
    refining,
    /** Puts back what was there before the last theme this designer saved or changed. */
    undo() {
      const last = undoable(state).at(-1);
      if (last) undoFromStudio(last.turn);
    },
    /** Says, quietly where the card's lines show, what the store said of something the card did. */
    tell(note: string) {
      change({ note, failure: "" });
    },
    /** Puts back what was there before the theme of `turn`, while it is still one kept here. */
    undoTurn,
    /** A chat reply reversed an Undo. Restore its history without disturbing either draft. */
    restoreTurn(kept: DesignerState["kept"][number], turn: Turn | undefined) {
      change({
        kept: [...state.kept, kept].sort((a, b) => a.turn - b.turn),
        ...(turn ? { turns: [...state.turns, turn].sort((a, b) => a.id - b.id).slice(-16) } : {}),
      });
    },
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
    session = createDesignerSession(bridge, SYSTEM_CLOCK, keptWords(TYPED));
    sessions.set(bridge, session);
  }
  return session;
}
