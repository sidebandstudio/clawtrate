import {
  createContext,
  useContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import {
  APP_ENTRY_ERRORS,
  gatewayStamp,
  pageValueChanges,
  type AppSession,
  type ChatFile,
  type Transcript,
  type TranscriptItem,
} from "@clawtrate/core";
import { OpenAppContext, useChatFormEdit, useSaving } from "../apps/AppCard.tsx";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import { CardEnvContext } from "../cards/context.tsx";
import { HandedNote, handedNote, useHandedText, type HandedRead } from "../HandedPreview.tsx";
import { CloseIcon, DownloadIcon, EditIcon, ExpandIcon, EyeIcon, RefreshIcon } from "../icons.tsx";
import { draftScopeOf } from "../legacy-drafts.ts";
import { stillMotion } from "../rail-motion.ts";
import { pressedIn, resized } from "../reading-line.ts";
import { pageEditsHere } from "../unsent-here.ts";
import { useLiveFrame } from "./live-frame.ts";
import { useOnScreen } from "./PageFrame.tsx";
import {
  forgetPageValues,
  keepPageValues,
  leavePageValues,
  pageResult,
  pageStopped,
  pageValues,
  pageValuesOf,
  type PageValues,
} from "./page-values.ts";
import {
  addDraft,
  clearEdits,
  draftOf,
  dropDraft,
  dropEmptyDraft,
  editOutcomeOf,
  editRequest,
  editRunOf,
  editsOf,
  failVersion,
  firstVersion,
  followEditRuns,
  goneVersion,
  heldEdits,
  meetVersions,
  offeredVersions,
  pageOf,
  PAGE_EDIT_WORDS,
  pageFiles,
  pickPart,
  removeEdit,
  settleEditRun,
  startEditRun,
  startVersion,
  useEditsTick,
  versionFailed,
  versionLate,
  versionsOf,
  versionStarted,
  writeDraft,
  type MarkedEdit,
  type PagePart,
  type PartPlace,
} from "./page-edits.ts";
import { OFFERS_SAVE_AS_APP } from "./save-as-app.ts";
import { PageEditsBar, PageMarks, PageNote, type Box } from "./PageEdits.tsx";
import {
  MAX_REFUSED_CHARS,
  KeptPage,
  KeptWords,
  onlyTyped,
  useKeptPages,
  usePagePlace,
  type TypedField,
} from "./KeptPages.tsx";
import { pageRecords } from "./page-records.ts";

/**
 * Sends one message to the bot of the conversation the page is in, as its composer sends one, as a
 * reply to the message `replyTo` names, under the caller's own `sendId` (`sendMessage`). Null when
 * it didn't go; its message's id once it has, null when no answer said it. Given by the
 * conversation, whose composer it is. Refused at the bot's weekly limit, the composer offers
 * `again`, which sends the page's edits then once more, `past` it.
 */
export type PageRequest = (request: {
  text: string;
  replyTo?: string;
  sendId: string;
  past: boolean;
  again: () => void;
}) => Promise<{ messageId: string | null } | null>;
export const PageRequestContext = createContext<RefObject<PageRequest | null> | null>(null);

/**
 * What the frame reports while the host marks: the part under the pointer, the one pressed, where
 * pinned ones are, and which of them the page doesn't show, each by its pin's key.
 */
type MarkReport =
  | { hover: Box | null }
  | { pointed: PagePart & { box: Box } }
  | { pinned: Map<number, Box>; lost: Set<number> };
/** A part to pin: the frame says where it is under `key`. */
type Pin = { key: number; id: number } & PartPlace;

const isBox = (value: unknown): value is Box =>
  Array.isArray(value) && value.length === 4 && value.every(Number.isFinite);
type Submitted = { fields: unknown; form: number; input?: number };
const typedIn = (value: unknown): TypedField[] | null =>
  Array.isArray(value) &&
  value.every(
    (each) =>
      Array.isArray(each) &&
      typeof each[0] === "string" &&
      typeof each[1] === "string" &&
      typeof each[2] === "boolean" &&
      (each[3] === undefined || each[3] === true),
  )
    ? (value as TypedField[])
    : null;
const KINDS = new Set(["heading", "figure", "row", "part"]);
const MAX_PLACE_CHARS = 4000;
const placeIn = (at: unknown): PartPlace | null => {
  const { start, place, name, words, same } = (at ?? {}) as Record<string, unknown>;
  const text = [start, place, name, words].every(
    (each) => typeof each === "string" && each.length <= MAX_PLACE_CHARS,
  );
  return text && Number.isSafeInteger(same)
    ? ({ start, place, name, words, same } as PartPlace)
    : null;
};

type PageRuntime = { frame: string; worker: string };
let cachedRuntime: PageRuntime | null = null;
let runtimePromise: Promise<PageRuntime> | null = null;
/** The page runtime's chunk, loaded once; a load that failed is forgotten, so the next one tries again. */
function loadPageRuntime(): Promise<PageRuntime> {
  if (cachedRuntime) return Promise.resolve(cachedRuntime);
  return (runtimePromise ??= import("./page-runtime.ts").then(
    (mod) => {
      cachedRuntime = mod.pageRuntime;
      return cachedRuntime;
    },
    (error: unknown) => {
      runtimePromise = null;
      throw error;
    },
  ));
}

export const interactivePage = (file: ChatFile) =>
  file.mimeType === "application/vnd.clawtrate.page" && file.artifactId !== null;

// The iframe receives a constant, hash-checked shell. Never interpolate page
// bytes into srcdoc. Source goes through postMessage to its private worker. `result` names the
// result whose values the page starts with and keeps (page-values.ts); without it, it keeps none.
// A version drawn in place of another starts, until it has values of its own, with `start`. While
// `marking`, the person's pointer and keys go to marking, not to the page (`onMark`). One `away`
// goes on starting under the version drawn in its place, where nothing reaches it, and says how
// tall it is once it is drawn. One opened as an app has its records from `app`'s session, and with
// `fills` it fills its place and scrolls there.
export function PageSurface({
  source,
  title,
  result,
  app,
  appPlace,
  synced,
  onRefresh,
  fills = false,
  resting,
  putAway = false,
  onEdited,
  onTyped,
  start,
  marking = false,
  away = false,
  pins,
  onClose,
  onHeight,
  onControls,
  onMark,
  onStarted,
  onLate,
  onFailed,
}: {
  source: string;
  title: string;
  result?: string;
  app?: AppSession;
  appPlace?: string | null;
  synced?: boolean;
  onRefresh?: (offer?: (() => void) | null) => void;
  fills?: boolean;
  /** A full app kept out of view between visits. */
  resting?: boolean | undefined;
  /** Out of its chat, with something unfinished in it (KeptPages.tsx). */
  putAway?: boolean;
  onEdited?: (edited: boolean) => void;
  /**
   * What stands in the unfinished fields, and those of them a new start wouldn't fill in, as the page
   * hasn't stored them. Null when it is too much to tell.
   */
  onTyped?: (typed: readonly TypedField[] | null, unstored: readonly TypedField[] | null) => void;
  start?: PageValues;
  marking?: boolean;
  away?: boolean;
  pins?: readonly Pin[];
  onClose: () => void;
  onHeight: (height: number) => void;
  /** Whether the page has something to press or fill in. */
  onControls?: (has: boolean) => void;
  onMark?: (report: MarkReport) => void;
  /** The page started. */
  onStarted?: () => void;
  /** The page hasn't started in its time. It goes on starting. */
  onLate?: () => void;
  /** The page stopped before it started. The height of the version drawn in its place, if any. */
  onFailed?: () => number | undefined;
}) {
  const element = useRef<HTMLIFrameElement>(null);
  const [records] = useState(() =>
    pageRecords((message) =>
      element.current?.contentWindow?.postMessage({ openPage: true, ...message }, "*"),
    ),
  );
  // A page met again goes on as it began: only a new frame starts from newer values.
  const [begunSynced] = useState(synced);
  const offered = useRef<(() => void) | null>(null);
  const refresh = useEffectEvent((offer?: (() => void) | null) => {
    if (offer) offered.current?.();
    onRefresh?.(offer);
  });
  const session = useRef(app);
  const isAway = useRef(putAway);
  // Before the rest: a page met again has its records before its clocks go on.
  useLayoutEffect(() => {
    session.current = app;
    isAway.current = putAway;
    records.follow(putAway ? null : (app ?? null), refresh);
  }, [records, app, putAway]);
  const atRest = useRef(resting);
  useLayoutEffect(() => {
    atRest.current = resting;
    const frame = element.current;
    if (!frame || resting === undefined) return;
    if (resting && frame === document.activeElement) frame.blur();
    frame.contentWindow?.postMessage({ openPage: true, resting }, "*");
  }, [resting]);
  // A page met again in Apps fills its place there, and is as tall as its page back in the chat.
  const filling = useRef(fills);
  useLayoutEffect(() => {
    if (filling.current === fills) return;
    filling.current = fills;
    element.current?.contentWindow?.postMessage({ openPage: true, fills }, "*");
  }, [fills]);
  const [error, setError] = useState("");
  // Not drawn in its time. It may only be slow (#4288): it goes on starting under the note, which
  // goes once it draws.
  const [slow, setSlow] = useState(false);
  const tall = useRef<number | null>(null);
  const sized = useEffectEvent((height: number) => {
    tall.current = height;
    if (!away) onHeight(height);
  });
  useEffect(() => {
    if (!away && tall.current !== null) onHeight(tall.current);
  }, [away, onHeight]);
  const [runtime, setRuntime] = useState<PageRuntime | null>(() => cachedRuntime);
  // Each Try again: a runtime that didn't load is loaded again, and the frame starts afresh.
  const [attempt, setAttempt] = useState(0);
  const close = useEffectEvent(onClose);
  const reportEdit = useEffectEvent((value: boolean) => onEdited?.(value));
  const keptPages = useKeptPages();
  const entry = useEffectEvent(
    (frame: symbol, typed: TypedField[] | null, submitted?: Submitted) => {
      if (isAway.current || !appPlace || !submitted || !keptPages) return;
      const { fields, form, input } = submitted;
      const from = input === undefined ? undefined : typed?.[input];
      return keptPages.entry(appPlace, typedIn(fields), { frame, form }, from);
    },
  );
  const typedNow = useEffectEvent(
    (typed: TypedField[] | null, unstored: readonly TypedField[] | null) =>
      onTyped?.(typed, unstored),
  );
  // What it is to start with wins over what it was left with: it is what the person saw last.
  const [carried] = useState(() => start ?? []);
  useLayoutEffect(() => {
    if (result !== undefined && carried.length > 0) keepPageValues(result, carried);
  }, [result, carried]);
  // The result's values outlive this frame, for when the page is met again (page-values.ts).
  useEffect(
    () => () => {
      if (result !== undefined) leavePageValues(result);
    },
    [result],
  );
  const mark = useEffectEvent((report: MarkReport) => onMark?.(report));
  const startedNow = useEffectEvent(() => onStarted?.());
  const late = useEffectEvent(() => onLate?.());
  const failed = useEffectEvent(() => onFailed?.());
  const controls = useEffectEvent((has: boolean) => onControls?.(has));
  const marks = useRef({ marking, pins: pins ?? [] });
  marks.current = { marking, pins: pins ?? [] };
  const pinKey = (pins ?? []).map((pin) => pin.key).join(",");
  // Marking and the pinned parts go to the frame as they change, and again whenever it opens.
  useEffect(() => {
    element.current?.contentWindow?.postMessage(
      { openPage: true, mark: marking, pins: [...marks.current.pins] },
      "*",
    );
  }, [marking, pinKey]);
  useEffect(() => {
    if (runtime !== null) return;
    let alive = true;
    void loadPageRuntime().then(
      (loaded) => {
        if (alive) setRuntime(loaded);
      },
      () => {
        if (alive) setError("The page didn’t start.");
      },
    );
    return () => {
      alive = false;
    };
  }, [runtime, attempt]);
  useLayoutEffect(() => {
    const frame = element.current;
    if (!frame || !runtime) return;
    let started = false;
    const hold = pageEditsHere();
    const edited = (value: boolean) => {
      hold(value);
      reportEdit(value);
    };
    function closeFrame() {
      refreshing = false;
      edited(false);
      records.close();
      refresh();
    }
    const root = document.documentElement;
    const scheme = window.matchMedia("(prefers-color-scheme: dark)");
    const values = () =>
      result === undefined ? (session.current?.values() ?? []) : pageValues(result);
    let changes: ReturnType<typeof pageValueChanges>;
    let typed: TypedField[] | null = [];
    let frameKey = Symbol();
    // What this page stored itself, now and when nothing in it was unfinished.
    let own: PageValues = [];
    let before = own;
    let refreshing = false;
    const tellTyped = () => {
      if (typed?.length === 0) before = own;
      typedNow(typed, typed && onlyTyped(typed, before, own, refreshing ? values() : undefined));
    };
    offered.current = () => {
      refreshing = true;
      tellTyped();
    };
    function open() {
      const kept = started ? undefined : values();
      if (kept) {
        changes = pageValueChanges(kept);
        before = own = kept;
      }
      const styles = getComputedStyle(root);
      const color = (name: string) => styles.getPropertyValue(name).trim();
      frame?.contentWindow?.postMessage(
        {
          openPage: true,
          ...(started
            ? {}
            : {
                source,
                runtime: runtime!.worker,
                kept,
                ...(session.current && {
                  app: {
                    connected: session.current.state.connected,
                    keepsValues: session.current.keepsValues,
                    copyLimit: MAX_REFUSED_CHARS,
                    synced: begunSynced,
                  },
                  fills: filling.current,
                  resting: atRest.current,
                }),
              }),
          dark: styles.colorScheme === "dark",
          theme: {
            "--background": color("--bg"),
            "--foreground": color("--text"),
            "--muted-foreground": color("--text-muted"),
            "--primary": color("--accent"),
          },
        },
        "*",
      );
      started = true;
      frame?.contentWindow?.postMessage(
        { openPage: true, mark: marks.current.marking, pins: [...marks.current.pins] },
        "*",
      );
    }
    // Whether the page itself has started: an error before then is one it never started with.
    let up = false;
    const timeout = setTimeout(() => {
      setSlow(true);
      late();
    }, 10000);
    function receive(event: MessageEvent) {
      const data = event.data;
      if (!frame?.contentWindow || event.source !== frame.contentWindow || !data?.clawtratePage)
        return;
      if (typeof data.pressed === "boolean") {
        pressedIn(frame, data.pressed);
        return;
      }
      if (typeof data.edited === "boolean") {
        if (started) {
          edited(data.edited);
          records.receive({ edited: data.edited });
        }
        return;
      }
      if ("typed" in data) {
        if (!started) return;
        typed = typedIn(data.typed);
        tellTyped();
        return;
      }
      if (data.listening) {
        closeFrame();
        frameKey = Symbol();
        typed = [];
        tellTyped();
        started = false;
        // What was pressed in the page before is gone.
        pressedIn(frame, false);
        // A new start of the page: where the last one drew its parts says nothing of this one.
        mark({ pinned: new Map(), lost: new Set() });
        open();
        records.start();
        return;
      }
      if (typeof data.editing === "boolean") {
        records.receive({ editing: data.editing });
        return;
      }
      if (started && typeof data.appRefusal === "string") {
        const cause = data.appRefusal as keyof typeof APP_ENTRY_ERRORS;
        if (Object.hasOwn(APP_ENTRY_ERRORS, cause))
          entry(frameKey, typed, data.appEntry)?.(APP_ENTRY_ERRORS[cause]);
        return;
      }
      if (data.appWrite) {
        const result = entry(frameKey, typed, data.appEntry);
        records.receive({ appWrite: data.appWrite, ...(result && { result }) });
        return;
      }
      if (data.escape) {
        close();
        return;
      }
      if ("kept" in data) {
        if (!started) return;
        // Put away it changes nothing in its app: the next change made in it says this one too.
        if (result === undefined && isAway.current) return;
        const to = session.current;
        const kept = to && !to.keepsValues ? changes(values(), data.kept) : data.kept;
        if (result !== undefined) keepPageValues(result, kept);
        else records.receive({ kept, full: data.full === true });
        // A refresh can still replace a value the page itself stored.
        if (to?.keepsValues) {
          own = pageValuesOf(kept) ?? own;
          tellTyped();
        }
        return;
      }
      if (data.started && !up) {
        up = true;
        if (result !== undefined) pageStopped(result, false);
        startedNow();
      }
      if ("hover" in data) {
        mark({ hover: isBox(data.hover) ? data.hover : null });
        return;
      }
      if (data.pointed) {
        const { id, kind, label, box } = data.pointed;
        const at = placeIn(data.pointed.at);
        if (
          at &&
          Number.isSafeInteger(id) &&
          KINDS.has(kind) &&
          typeof label === "string" &&
          isBox(box)
        )
          mark({ pointed: { id, kind, label, at, box } });
        return;
      }
      if (Array.isArray(data.pinned)) {
        const pinned = new Map<number, Box>();
        for (const entry of data.pinned.slice(0, 50))
          if (Array.isArray(entry) && Number.isSafeInteger(entry[0]) && isBox(entry.slice(1)))
            pinned.set(entry[0], entry.slice(1) as Box);
        const lost = Array.isArray(data.lost) ? data.lost.slice(0, 50) : [];
        mark({ pinned, lost: new Set(lost.filter(Number.isSafeInteger)) });
        return;
      }
      if (data.error) {
        clearTimeout(timeout);
        if (result !== undefined) pageStopped(result, true);
        // With another version drawn in its place, what is under the page stays where it is: a
        // press on Apply lands on it.
        sized((up ? undefined : failed()) ?? 96);
        setError("This page stopped working.");
      } else if (Number.isFinite(data.height)) {
        clearTimeout(timeout);
        setSlow(false);
        controls(data.controls === true);
        sized(Math.min(16000, Math.max(80, Math.ceil(data.height))));
      }
    }
    const theme = new MutationObserver(() => {
      if (started) open();
    });
    theme.observe(root, { attributes: true, attributeFilter: ["data-theme", "class", "style"] });
    const update = () => {
      if (started) open();
    };
    scheme.addEventListener("change", update);
    window.addEventListener("message", receive);
    return () => {
      offered.current = null;
      closeFrame();
      clearTimeout(timeout);
      theme.disconnect();
      scheme.removeEventListener("change", update);
      window.removeEventListener("message", receive);
    };
  }, [source, result, records, begunSynced, error, runtime, attempt]);
  const note = (words: string) => (
    <p className="handed-note" role="status">
      {words}{" "}
      <button
        type="button"
        className="button"
        onClick={() => {
          setError("");
          setSlow(false);
          setAttempt((count) => count + 1);
        }}
      >
        Try again
      </button>
    </p>
  );
  if (error) return note(error);
  if (!runtime) return null;
  return (
    <>
      <iframe
        key={attempt}
        ref={element}
        inert={slow || away || resting === true}
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        title={title}
        srcDoc={runtime.frame}
      />
      {slow && !away && note("This page hasn’t started yet.")}
    </>
  );
}

/** Save, its state and what it says are of the version drawn, which may not be the row's own file. */
interface PageTools {
  onStop?: () => void;
  onSave?: (file: ChatFile) => void;
  saving?: (file: ChatFile) => boolean;
  note?: (file: ChatFile) => string | null;
}

const NO_ITEMS: readonly TranscriptItem[] = [];
const titleOf = (file: ChatFile) => file.name.replace(/\.html?$/i, "");

/**
 * A page a bot published, live in the conversation. A page that revises one shown earlier is
 * drawn there, in place of it (`PageSheet`), and here only says so once it has started.
 */
export function InteractivePage(props: { taskKey: string; file: ChatFile } & PageTools) {
  const { taskKey, file } = props;
  const bridge = useBridge();
  const { connection, transcripts } = useClawtrateState();
  const transcript = transcripts[taskKey];
  useEditsTick();
  const othersChat = useContext(CardEnvContext)?.othersChat;
  const keepsApps =
    OFFERS_SAVE_AS_APP &&
    connection.apps === true &&
    connection.status === "connected" &&
    connection.canManage &&
    !othersChat &&
    !connection.onlyReads;
  // The page as it is, with what is set on it here. Its file names its app from then on.
  const saveAsApp = (artifactId: string) =>
    bridge.invoke({
      ...{ type: "savePageAsApp", key: taskKey, artifactId, stamp: gatewayStamp(connection) },
      values: pageValues(pageResult(taskKey, artifactId)),
    });
  const items = transcript?.items ?? NO_ITEMS;
  // Met before the page is drawn, so its notes are there on a new version from its first draw.
  const files = useMemo(() => meetVersions(pageFiles(items)), [items]);
  const id = file.artifactId;
  const first = id === null ? null : firstVersion(files, id);
  if (id !== null && first !== id)
    return versionStarted(id) ? <RevisedHere first={first!} title={titleOf(file)} /> : null;
  const versions = id === null ? [] : versionsOf(files, id);
  const ids = offeredVersions(versions.map((each) => each.artifactId!));
  const offered = versions.filter((each) => ids.includes(each.artifactId!));
  return (
    <PageSheet
      {...props}
      home={`${draftScopeOf(connection) ?? ""}|${taskKey}`}
      file={offered.at(-1) ?? file}
      earlier={offered.slice(0, -1)}
      first={id}
      latest={versions.at(-1)?.artifactId ?? null}
      transcript={transcript}
      revises={connection.pageRevisions === true}
      hasApps={connection.apps === true}
      {...(keepsApps && !props.onStop && { onSaveAsApp: saveAsApp })}
    />
  );
}

/** Where a revision's own message says the page it revised was revised in place. */
function RevisedHere({ first, title }: { first: string; title: string }) {
  return (
    <p className="page-revised-note">
      {PAGE_EDIT_WORDS.revisedHere(title)}{" "}
      <button
        type="button"
        className="link-button"
        onClick={() => {
          const page = document.querySelector<HTMLElement>(
            `[data-page="${CSS.escape(first)}"] > [role="group"]`,
          );
          if (!page) return;
          page.focus({ preventScroll: true });
          page.scrollIntoView({ block: "start", behavior: stillMotion() ? "instant" : "smooth" });
        }}
      >
        {PAGE_EDIT_WORDS.show}
      </button>
    </p>
  );
}

/** A version's text, as `useHandedText` reads it, keeping whether its contents are gone. */
function useVersionText(
  taskKey: string,
  file: ChatFile,
  wanted: boolean,
): [HandedRead, () => void] {
  const [read, retry] = useHandedText(taskKey, file, wanted);
  const id = file.artifactId;
  const found = read.status === "shown" || (read.status === "failed" && read.gone === true);
  const isGone = read.status === "failed";
  useEffect(() => {
    if (id !== null && found) goneVersion(id, isGone);
  }, [id, found, isGone]);
  return [read, retry];
}
/** Whether a read ended without the page's text. */
const notRead = (file: ChatFile, read: HandedRead) => handedNote(file.name, read, "page") !== null;
const NONE: readonly string[] = [];

type Drawable = { file: ChatFile; text: string };
const didNotStart = ({ file }: Drawable) => versionFailed(file.artifactId ?? "");
/**
 * A version drawn, the last that worked before it, with the height that one had, and a revision
 * past its time to start, still starting under it.
 */
type Drawn = Drawable & {
  begun?: PageValues;
  start?: PageValues;
  before?: Drawable & { height: number };
  late?: Drawn;
};
/** The version to draw again once `drawn` didn't start. One that didn't start either is none. */
const wayBack = (drawn: Drawn) =>
  drawn.before && didNotStart(drawn) && !didNotStart(drawn.before) ? drawn.before : undefined;

function PageSheet({
  taskKey,
  home,
  file,
  earlier,
  first,
  latest,
  transcript,
  revises,
  hasApps,
  onSaveAsApp,
  ...tools
}: {
  taskKey: string;
  /** The engine and the task its notes are kept by. */
  home: string;
  /** The version asked for: the latest that didn't fail, of the page that begins with `first`. */
  file: ChatFile;
  /** Those before it that didn't fail, oldest first: the last that can be read stands in for it. */
  earlier: readonly ChatFile[];
  first: string | null;
  /** The page's latest version, also when it failed. */
  latest: string | null;
  transcript: Transcript | undefined;
  /** The engine gives a bot the page its edits are for. Without that they can't be applied. */
  revises: boolean;
  /** The engine has apps. Without them one saved as an app has nowhere to open. */
  hasApps: boolean;
  /** Makes an app of a version. */
  onSaveAsApp?: (version: string) => Promise<unknown>;
} & PageTools) {
  const [visible, watch] = useOnScreen<HTMLDivElement>();
  const [expanded, setExpanded] = useState(false);
  const [read, retry] = useVersionText(taskKey, file, visible || expanded);
  const resultOf = (each: ChatFile) => pageResult(taskKey, each.artifactId!);
  const versionsBefore = (version: string | null) => {
    const at = earlier.findIndex((each) => each.artifactId === version);
    return at < 0 ? earlier : earlier.slice(0, at);
  };
  const drawFirst = (version: Drawable) => {
    const id = version.file.artifactId;
    if (id === null || pageValues(pageResult(taskKey, id)).length > 0) return version;
    const start = versionsBefore(id)
      .map((each) => pageValues(resultOf(each)))
      .findLast((values) => values.length > 0);
    return start ? { ...version, begun: start, start } : version;
  };
  // Use the same initial viewport as preview_page for full-height layouts.
  // Pages with natural height shrink or grow to fit after the first paint.
  const [height, setHeight] = useState(720);
  const [controls, setControls] = useState(false);
  const [appNote, savingApp, saveApp] = useSaving();
  const openApp = useContext(OpenAppContext);
  const onEdited = useChatFormEdit();
  // Named by its first version, also while that one isn't loaded.
  const place = usePagePlace(taskKey, first && pageOf(first));
  const keptPages = useKeptPages();
  const [revision, restart] = useState(0);
  const dialog = useRef<HTMLDialogElement>(null);
  const expand = useRef<HTMLButtonElement>(null);
  // The version drawn is the one asked for once its text is read. Until then the one drawn before
  // stays, so a revision replaces the page only once it can be drawn, and begins with the values
  // of the frame it replaces (`begun`), read here while that frame still holds them. One that
  // didn't start may have written over its own: whatever takes its place begins as it did.
  // One drawn first, made while the page was away, begins with those of the nearest version before
  // it that has any (`drawFirst`). `start` is those values until this version starts or is
  // restarted. `before` is the last version that started before it, kept with its text: if this
  // one doesn't start, that one is drawn again without being read again. One that only hasn't
  // started in its time goes on starting under it (`late`), and takes its place if it starts.
  const [drawn, setDrawn] = useState<Drawn | null>(() =>
    read.status === "shown" ? drawFirst({ file, text: read.text }) : null,
  );
  // While the version asked for can't be read, the last one before it that can is drawn, so the
  // page is the same whether the chat stayed open or was opened again. `unread` are those tried.
  const [unread, setUnread] = useState(NONE);
  const missing = notRead(file, read) && drawn?.file.artifactId !== file.artifactId;
  if (!missing && unread.length > 0) setUnread(NONE);
  const nearest = missing ? earlier.findLast((each) => !unread.includes(each.artifactId!)) : null;
  const instead = nearest && nearest.artifactId !== drawn?.file.artifactId ? nearest : null;
  const [insteadRead, retryInstead] = useVersionText(
    taskKey,
    instead ?? file,
    instead !== null && (visible || expanded),
  );
  if (instead && notRead(instead, insteadRead)) setUnread([...unread, instead.artifactId!]);
  // Without one, the last that can be read is sought.
  const back = drawn ? wayBack(drawn) : undefined;
  const ready: Drawable | undefined =
    read.status === "shown"
      ? { file, text: read.text }
      : (back ??
        (instead && insteadRead.status === "shown"
          ? { file: instead, text: insteadRead.text }
          : undefined));
  if (ready && (drawn?.file.artifactId !== ready.file.artifactId || drawn.text !== ready.text)) {
    const old = drawn?.file.artifactId;
    if (!old) setDrawn(drawFirst(ready));
    else if (old === ready.file.artifactId) setDrawn({ ...drawn, ...ready });
    else {
      const begun = didNotStart(drawn) ? drawn.begun : pageValues(pageResult(taskKey, old));
      const before = versionStarted(old)
        ? { file: drawn.file, text: drawn.text, height }
        : drawn.before;
      const late = versionLate(old) ? drawn : undefined;
      setDrawn({
        ...ready,
        ...(begun && { begun, start: begun }),
        ...(before && { before }),
        ...(late && { late }),
      });
    }
  }
  // Once a version has started, or is restarted, those before it let go of their values: drawn
  // again later, one must not bring back what was cleared since.
  const letGoBefore = (version: string | null) => {
    for (const each of versionsBefore(version)) forgetPageValues(resultOf(each));
  };
  const again = () => {
    retry();
    retryInstead();
  };
  const seedUsed = () =>
    setDrawn((now) => {
      if (!now?.start) return now;
      const { start: _used, ...rest } = now;
      return rest;
    });
  const shownFile = drawn?.file ?? file;
  const under = drawn?.late;
  const title = titleOf(shownFile);
  const version = shownFile.artifactId;
  // The first version saved is drawn as its app; this is one of the others.
  const savedAs = [...earlier, file].find((each) => each.artifactId === version)?.app;
  const appId = hasApps ? savedAs : undefined;
  const result = version === null ? undefined : pageResult(taskKey, version);
  const live = useLiveFrame((visible || expanded) && drawn !== null, expanded, true);
  const inline = useRef<HTMLDivElement>(null);
  const [host] = useState(() =>
    typeof document === "undefined" ? null : document.createElement("div"),
  );
  // Marking edits: only on a page a bot published here, in a conversation that can send them.
  const request = useContext(PageRequestContext);
  const editable = request !== null && version !== null && first !== null && !tools.onStop;
  const [markingOn, setMarking] = useState(false);
  const marking = markingOn && revises;
  const [hover, setHover] = useState<Box | null>(null);
  const [pinned, setPinned] = useState<ReadonlyMap<number, Box>>(new Map());
  const [lost, setLost] = useState<ReadonlySet<number>>(new Set());
  const edits = version === null ? [] : editsOf(version);
  const note = version === null ? null : draftOf(version);
  // A pick puts the person in the note field, also when it changes nothing: what they type next
  // goes on in the note they were writing.
  const field = useRef<HTMLTextAreaElement>(null);
  const markButton = useRef<HTMLButtonElement>(null);
  const [picks, setPicks] = useState(0);
  useEffect(() => {
    if (picks > 0) field.current?.focus({ preventScroll: true });
  }, [picks]);
  // An empty field closes with the version it was opened on, and with the view.
  useEffect(() => {
    if (version !== null) return () => dropEmptyDraft(version);
  }, [version]);
  const run = version === null ? null : editRunOf(version);
  const outcome = latest === null ? null : editOutcomeOf(latest);
  // After each draw: a request ends with what the record says and with the version drawn starting.
  const opened = useRef(false);
  useEffect(() => {
    if (version === null || transcript?.status !== "ready") return;
    followEditRuns(version, transcript, !opened.current);
    opened.current = true;
  });
  // Marking ends. A note with words in it stays in its field.
  const markOff = () => {
    setMarking(false);
    setHover(null);
    if (version !== null) dropEmptyDraft(version);
  };
  const applyNow = useRef<(past: boolean) => void>(() => {});
  const apply = async (past = false) => {
    const send = request?.current;
    const shown = drawn?.file;
    if (!send || !shown || version === null || !transcript) return;
    const text = editRequest(title, editsOf(version));
    const going = startEditRun(version, transcript);
    if (!going) return;
    markOff();
    const replyTo = shown.messageId ? { replyTo: shown.messageId } : {};
    const again = () => applyNow.current(true);
    settleEditRun(going, await send({ text, sendId: going.sendId, ...replyTo, past, again }));
  };
  useEffect(() => {
    applyNow.current = (past) => void apply(past);
  });
  // The edits are on their way until a page that answers them starts, also while it waits for the
  // page to be seen.
  const status = run
    ? PAGE_EDIT_WORDS.applying(heldEdits(run.version))
    : outcome?.kind === "applied"
      ? PAGE_EDIT_WORDS.applied(outcome.count)
      : outcome
        ? PAGE_EDIT_WORDS.noPage
        : latest !== null && versionFailed(latest) && version !== null && versionStarted(version)
          ? PAGE_EDIT_WORDS.notStarted
          : null;
  // The conversation must keep its keyboard shortcuts when this is inline.
  // Move the existing frame to the top layer only on Expand, as for reply visuals.
  useLayoutEffect(() => {
    const modal = dialog.current;
    const target = expanded ? modal : inline.current;
    if (!host || !target || !modal) return;
    const closing = modal.open && !expanded;
    if (expanded && !modal.open) modal.showModal();
    if (host.parentNode !== target) {
      if (host.isConnected && target.moveBefore) target.moveBefore(host, null);
      else target.appendChild(host);
    }
    if (closing) modal.close();
    if (expanded) modal.scrollTop = 0;
    if (expanded || closing) expand.current?.focus({ preventScroll: true });
  }, [expanded, host]);
  // A new version drawn grows once it is seen, which can be as a button under it is pressed. As the
  // page is first drawn nothing is said: the chat finds its own place among new messages (#7275).
  const toldHeight = useRef(height);
  useLayoutEffect(() => {
    if (!inline.current || toldHeight.current === height) return;
    toldHeight.current = height;
    resized(inline.current);
  }, [height]);
  if (expanded && drawn === null) setExpanded(false);
  // A note from another version points at nothing here: the frame is never asked about it.
  const boxOf = (each: MarkedEdit) => (each.on === version ? pinned.get(each.id) : undefined);
  const pins = edits.flatMap((edit, at) => {
    const box = boxOf(edit);
    return box ? [{ n: at + 1, part: edit.part, box }] : [];
  });
  const chosen = (note && boxOf(note)) ?? null;
  return (
    <div
      ref={watch}
      className="interactive-page"
      data-testid="interactive-page"
      data-page={first ?? undefined}
      style={expanded ? { height: height + 40 } : undefined}
    >
      <div
        ref={inline}
        className="interactive-sheet"
        role="group"
        aria-label={title}
        tabIndex={-1}
      />
      <dialog
        ref={dialog}
        aria-label={title}
        className="interactive-sheet"
        onCancel={(event) => {
          event.preventDefault();
          event.stopPropagation();
          setExpanded(false);
        }}
        onKeyDown={(event) => event.stopPropagation()}
      />
      {host &&
        createPortal(
          <>
            <div className="interactive-tools">
              <span className="interactive-title">{title}</span>
              <span className="interactive-status" role="status">
                {appNote ?? (appId && !openApp ? "In Apps" : tools.note?.(shownFile))}
              </span>
              {appId && openApp && (
                <button
                  type="button"
                  className="button"
                  data-size="sm"
                  onClick={() => openApp(appId)}
                >
                  Open in Apps
                </button>
              )}
              {!appId && onSaveAsApp && controls && drawn !== null && version !== null && (
                <button
                  type="button"
                  className="button"
                  data-size="sm"
                  aria-disabled={savingApp || undefined}
                  onClick={() => saveApp(() => onSaveAsApp(version))}
                >
                  Save as app
                </button>
              )}
              {tools.onStop && (
                <button
                  type="button"
                  className="icon-button"
                  aria-label="Return to static preview"
                  title="Return to static preview"
                  onClick={tools.onStop}
                >
                  <EyeIcon aria-hidden="true" />
                </button>
              )}
              {tools.onSave && (
                <button
                  type="button"
                  className="icon-button"
                  aria-label={"Save " + shownFile.name}
                  title="Save HTML"
                  aria-disabled={tools.saving?.(shownFile)}
                  onClick={() => tools.onSave?.(shownFile)}
                >
                  <DownloadIcon aria-hidden="true" />
                </button>
              )}
              {editable && revises && live && drawn !== null && (
                <button
                  ref={markButton}
                  type="button"
                  className="icon-button"
                  aria-pressed={marking}
                  aria-label={marking ? PAGE_EDIT_WORDS.done : PAGE_EDIT_WORDS.mark}
                  title={marking ? PAGE_EDIT_WORDS.done : PAGE_EDIT_WORDS.mark}
                  disabled={run !== null}
                  onClick={() => (marking ? markOff() : setMarking(true))}
                  onKeyDown={(event) => {
                    if (!marking || event.key !== "Escape") return;
                    // Only marking ends: an expanded page stays open.
                    event.preventDefault();
                    event.stopPropagation();
                    markOff();
                  }}
                >
                  <EditIcon aria-hidden="true" />
                </button>
              )}
              {live && (
                <button
                  type="button"
                  className="icon-button"
                  aria-label="Restart page"
                  title="Restart page"
                  onClick={() => {
                    if (result !== undefined) forgetPageValues(result);
                    letGoBefore(version);
                    seedUsed();
                    keptPages?.forget(place);
                    restart((n) => n + 1);
                  }}
                >
                  <RefreshIcon aria-hidden="true" />
                </button>
              )}
              <button
                ref={expand}
                type="button"
                className="icon-button"
                disabled={drawn === null}
                aria-label={expanded ? "Close expanded page" : "Expand page"}
                title={expanded ? "Close" : "Expand"}
                data-closes-larger={expanded ? "" : undefined}
                onClick={() => setExpanded(!expanded)}
              >
                {expanded ? <CloseIcon aria-hidden="true" /> : <ExpandIcon aria-hidden="true" />}
              </button>
            </div>
            <div className="interactive-stage">
              {drawn !== null || read.status === "waiting" || read.status === "loading" ? (
                <div className="interactive-content" style={{ height }}>
                  {live && drawn !== null ? (
                    <>
                      {/* First, so the version drawn is over it and it stays as it is once it
                          takes that one's place. */}
                      {under && (
                        <KeptPage
                          key={`${under.file.artifactId}:${revision}`}
                          place={place}
                          version={under.file.artifactId!}
                          away
                          title={titleOf(under.file)}
                          source={under.text}
                          result={resultOf(under.file)}
                          onClose={() => {}}
                          onHeight={setHeight}
                          onStarted={() => {
                            forgetPageValues(resultOf(drawn.file));
                            letGoBefore(version);
                            startVersion(under.file.artifactId!);
                            setDrawn((now) => {
                              if (!now?.late) return now;
                              const { start: _used, ...rest } = now.late;
                              return rest;
                            });
                          }}
                          onFailed={() => {
                            failVersion(under.file.artifactId!);
                            return void setDrawn((now) => {
                              if (!now?.late) return now;
                              const { late: _given, ...rest } = now;
                              return rest;
                            });
                          }}
                        />
                      )}
                      <KeptPage
                        key={`${version}:${revision}`}
                        place={place}
                        version={version ?? ""}
                        title={title}
                        source={drawn.text}
                        onEdited={onEdited}
                        {...(result === undefined ? {} : { result })}
                        {...(drawn.start === undefined ? {} : { start: drawn.start })}
                        marking={marking}
                        pins={[...edits, ...(note ? [note] : [])]
                          .filter((each) => each.on === version)
                          .flatMap(({ id, part }) =>
                            part.at ? [{ key: id, id: part.id, ...part.at }] : [],
                          )}
                        onClose={() => {
                          // While marking, Escape closes an empty note first, as it does in its field.
                          if (!marking) setExpanded(false);
                          else if (note && version !== null && note.text.trim() === "")
                            dropDraft(version);
                          else markOff();
                        }}
                        onHeight={setHeight}
                        onControls={setControls}
                        onMark={(report) => {
                          if ("hover" in report) setHover(report.hover);
                          else if ("pinned" in report) {
                            setPinned(report.pinned);
                            setLost(report.lost);
                          } else if (version !== null) {
                            const { box, ...part } = report.pointed;
                            setHover(null);
                            pickPart(version, part, home);
                            // Where it is until the frame says so itself, as it does for each pin.
                            const open = draftOf(version);
                            if (open?.part.id === part.id && open.part.at?.start === part.at?.start)
                              setPinned((known) => new Map(known).set(open.id, box));
                            setPicks((n) => n + 1);
                          }
                        }}
                        onStarted={() => {
                          seedUsed();
                          letGoBefore(version);
                          if (version !== null) startVersion(version);
                        }}
                        onLate={() => {
                          if (version !== null && version !== first) failVersion(version, true);
                        }}
                        onFailed={() => {
                          if (version !== null && version !== first) failVersion(version);
                          return wayBack(drawn)?.height;
                        }}
                      />
                      {editable && (marking || pins.length > 0 || chosen) && (
                        <PageMarks hover={marking ? hover : null} chosen={chosen} pins={pins} />
                      )}
                    </>
                  ) : (
                    <span className="interactive-wait">
                      {drawn !== null ? "Expand to use this page." : "Loading page…"}
                    </span>
                  )}
                </div>
              ) : (
                <HandedNote name={file.name} read={read} kind="page" onRetry={again} />
              )}
              {/* A version that couldn't be read leaves the one before it drawn, and says so. */}
              {drawn !== null && drawn.file.artifactId !== file.artifactId && (
                <HandedNote name={file.name} read={read} kind="page" onRetry={again} />
              )}
              <KeptWords place={place} />
              {note && version !== null && (
                <PageNote
                  note={note}
                  field={field}
                  held={run !== null || !editable}
                  onWrite={(text) => writeDraft(version, text)}
                  onAdd={() => addDraft(version)}
                  onCancel={() => dropDraft(version)}
                  onEscape={() => {
                    // Onto the button that ends marking, where the next Escape does that.
                    field.current?.blur();
                    dropEmptyDraft(version);
                    markButton.current?.focus({ preventScroll: true });
                  }}
                />
              )}
            </div>
            {editable &&
              live &&
              drawn !== null &&
              version !== null &&
              (marking || edits.length > 0 || run !== null || status !== null) && (
                <PageEditsBar
                  marking={marking}
                  edits={edits}
                  lost={lost}
                  applying={run !== null}
                  status={status}
                  offered={revises}
                  canApply={request?.current != null}
                  onRemove={removeEdit}
                  onRemoveAll={() => clearEdits(version)}
                  onApply={() => void apply()}
                />
              )}
          </>,
          host,
        )}
    </div>
  );
}
