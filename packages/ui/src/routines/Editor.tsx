// The routine editor (automation.md section 9): a dialog that creates a
// routine or changes one. It is opened only with admin access; if access goes
// while it is open, Save goes and what was typed stays. Every way a save can end is said: saved (only from the engine's
// answer), refused with the engine's reason, changed or deleted elsewhere,
// and not known, which offers a check that only reads and a separate retry.

import {
  ENGINE_UNCONFIRMED,
  changedFields,
  sameSchedule,
  fieldsOf,
  filesUnread,
  listedBots,
  randomId,
  sha256Hex,
  utf8Bytes,
  type ClawtrateState,
  type Routine,
  type RoutineFields,
  type RoutineWrite,
  type Task,
} from "@clawtrate/core";
import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Avatar } from "../Avatar.tsx";
import { BriefShellContext } from "../brief/shell.ts";
import { useBridge } from "../bridge.tsx";
import { focusUnmoved } from "../chat-focus.ts";
import {
  DISCARD_WORDS,
  finishRoutineSheet,
  keepSheet,
  keptSheet,
  sheetKey,
} from "../kept-sheets.ts";
import { useDraftsFull } from "../draft-copy.ts";
import { readRoutineDraft, storeRoutine, endRoutineDraft } from "./kept.ts";
import { haptic } from "../haptics.ts";
import { ChevronIcon, ClockIcon, CloseIcon } from "../icons.tsx";
import { Dialog, DialogsWait, focusInside } from "../bots/Dialog.tsx";
import { requestBotSettings } from "../bots/settings-request.ts";
import { Note, Select } from "../bots/parts.tsx";
import { RoutineModel } from "../bots/BotsModel.tsx";
import { useNowUntil } from "../bots/UsedUp.tsx";
import {
  draftOf,
  AT_A_TIME,
  ENGINE_TARGETS,
  fieldsOfDraft,
  forBot,
  MAX_NAME_CHARS,
  mineOver,
  mineSince,
  openingDraft,
  problems,
  SCHEDULE_KINDS,
  nextRunLine,
  scheduleOf,
  skipGuard,
  skipPreview,
  WEEK_DAYS,
  whenWords,
  withFiles,
  withKind,
  zoneOf,
  DAY_NAMES,
  type Draft,
  type PreviewEdit,
  type Problems,
  type WhenKind,
} from "./draft.ts";
import { calendarFor, withCalendar } from "./calendar.ts";
import { CalendarRow } from "./CalendarRow.tsx";
import { TeamChatLine, TeamNote } from "../team-chat/ScheduleParts.tsx";
import {
  madeHere,
  saveHere,
  teamChanges,
  teamPlaceOf,
  type TeamPlace,
  type TeamSend,
} from "../team-chat/schedule.ts";
import { changeWords } from "./recovery-words.ts";
import { RoutineSummary } from "./RoutineSummary.tsx";
import { useKeyedRead } from "./read.ts";
import { inTeamChat, localRunsLine } from "./runnable.ts";
import { scheduleWords, viewerZone, zoneCity } from "./schedule.ts";
import { botZones, ZoneSelect } from "./ZoneSelect.tsx";
import { atStart, machineName } from "../format.ts";
import { othersRoutineWords } from "../others-chat-words.ts";
import { TimeScale } from "./TimeScale.tsx";
import {
  draftFiles,
  Files,
  filesProblem,
  UnreadFiles,
  useNamedFiles,
  type Upload,
} from "./Files.tsx";
import { useRoutineFiles } from "./useRoutineFiles.ts";
import { ROUTINE_FILES } from "./words.ts";
import { ChatCovered } from "../settings-close.ts";
import type { RoutineTemplate } from "./templates.ts";

/** A new routine may start from a filled form (a template, a copy, a day on the calendar). */
export type EditorTarget =
  /**
   * `source`: the message's chat or the routine it was opened from. Each keeps its own changes.
   * `copyOf`: the routine it copies, whose files are read before it can be made.
   */
  | {
      mode: "new";
      botId: string | null;
      from?: Draft;
      source?: { chat: string } | { routine: string };
      template?: RoutineTemplate;
      copyOf?: Routine;
      /** Its bot and where it runs are fixed: a bot team's own chat (#6499). */
      team?: TeamPlace;
    }
  | { mode: "edit"; routine: Routine };

/** How long Save waits before saying the answer hasn't come; a later answer still counts. */
const ANSWER_MS = 30_000;

type Check =
  | { status: "idle" }
  | { status: "checking" }
  | { status: "missing" }
  /** The gateway still has the routine as it was: the save may not have been applied yet. */
  | { status: "unchanged" }
  /** The gateway's routine reads as this save sent it: maybe this save, maybe the same change made elsewhere. */
  | { status: "matches"; routine: Routine }
  | { status: "failed"; error: string };

type Save =
  | { status: "idle" }
  | ({ status: "saving" } & Sent)
  | { status: "refused"; error: string }
  | { status: "not-sent"; reason: "admin" | "offline" | "gateway" | "changed" }
  /**
   * A check compares what the engine has with what this save asked for.
   */
  | ({ status: "unknown"; error: string; check: Check } & Sent)
  | { status: "conflict"; current: Routine };

/**
 * A create and its command id, or an edit from `original` held to `expected`.
 */
type Sent = { sent: RoutineFields; asked: Asked };

/** The editor as something else closed it, with changes that aren't saved (`kept-sheets.ts`). */
export type Left = {
  /** The exact copy last kept on disk, before another window could write there. */
  written?: string | undefined;
  /** Whether that copy has the words as they are now. */
  stored?: boolean | undefined;
  missingFiles?: boolean;
  /** The chat hadn't answered which files the instructions name when this copy was kept. */
  uncheckedFiles?: boolean;
  pending?: boolean;
  commandId?: string;
  restored?: boolean;
  mode: EditorTarget;
  original: RoutineFields | null;
  accepted: Routine | undefined;
  /** The draft the changes were made to, and the draft with them. */
  opening: Draft;
  draft: Draft;
  mine: Mine | null;
  /** A save in doubt, to check: one without an answer yet is, so it isn't made twice. */
  save: Save;
};
type Mine = { draft: Draft; base: RoutineFields };

/** `here`: the team chat a create was sent for (#6499). */
type Asked =
  | { key: string; botId: string; here?: TeamSend }
  | { id: string; original: RoutineFields; expected: RoutineFields };

const teamSheet = (engineId: string, botId: string | null, taskId: string, pairing: string) =>
  sheetKey(engineId, botId, "team-routine", taskId, pairing);

/** The form left with changes, or a save in doubt, for the bot team's chat `taskId` (#6499). */
export const leftForTeam = (
  engineId: string | null,
  botId: string,
  taskId: string,
  pairing: string | null | undefined,
  canSchedule: boolean,
) => {
  if (engineId === null) return null;
  const key = teamSheet(engineId, botId, taskId, pairing ?? "");
  const left = keptSheet<Left>(key);
  // An available form reads its own draft when opened. Otherwise the draft is the way in.
  if (left || canSchedule) return left?.mode ?? null;
  const saved = readRoutineDraft(engineId, key, { mode: "new", botId })?.mode;
  return saved?.mode === "new" && saved.team?.taskId === taskId ? saved : null;
};

/** What the editor is kept under on the engine: its routine, or what a new one started from. */
const keptAs = (engineId: string, target: EditorTarget, pairing: string): string => {
  if (target.mode === "edit")
    return sheetKey(engineId, target.routine.botId, "routine", target.routine.id, pairing);
  if (target.team) return teamSheet(engineId, target.botId, target.team.taskId, pairing);
  const { source } = target;
  // A copy's goes with the routine it is of.
  if (source && "routine" in source)
    return sheetKey(engineId, target.botId, "routine", source.routine, pairing, "copy");
  const { name = "", text = "", when, date = "", files = [] } = target.from ?? {};
  const day = when === "once" ? date : "";
  // The same words from another chat, or with other files, are another routine.
  const chat = source ? [source.chat] : [];
  const own = files.map((file) => file.id);
  const start = sha256Hex(utf8Bytes(JSON.stringify([name, text, day, ...chat, ...own])));
  return sheetKey(engineId, target.botId, "new-routine", start, pairing);
};

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** The schedule's line: its next run, or what it does when it has none (section 9). */
function Preview({
  draft,
  now,
  on,
  engine,
  edit,
  clearsSkip,
}: {
  draft: Draft;
  now: number;
  on: string;
  engine: boolean;
  edit: PreviewEdit | undefined;
  clearsSkip: boolean;
}) {
  // A new or changed interval starts at Save. Keep its preview current even while
  // the person leaves the form open without typing.
  const interval = draft.when === "every" && !draft.cron.trim();
  const [minute, setMinute] = useState(now);
  useEffect(() => {
    if (!interval) return;
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      const at = Date.now();
      setMinute(at);
      timer = setTimeout(tick, 60_000 - (at % 60_000));
    };
    tick();
    return () => clearTimeout(timer);
  }, [interval]);
  const routine = edit?.current;
  const skipAt = routine?.skipAt;
  const current = useNowUntil([skipAt]);
  const schedule = scheduleOf(draft);
  const skip = skipPreview(edit, schedule, current, clearsSkip);
  const unchanged = routine && sameSchedule(routine.schedule, schedule);
  const saved =
    unchanged && routine.enabled && !routine.gated && schedule.kind === "every"
      ? routine.nextRunAt
      : undefined;
  const { text, hasNext } = skip?.next
    ? { text: skip.next, hasNext: true }
    : nextRunLine(draft, interval ? minute : now, on, engine, edit, saved ?? undefined);
  return (
    <p className="r-preview" aria-live={hasNext ? "polite" : undefined} data-testid="preview">
      <ClockIcon />
      <span>
        {text.replace(/(\d:\d{2}) ([AP]M)\b/gu, "$1\u202f$2")}
        {skip && (
          <>
            <br />
            {skip.line}
          </>
        )}
      </span>
    </p>
  );
}

function Field({
  id,
  label,
  error,
  children,
}: {
  id: string;
  label: string;
  error: string | undefined;
  children: ReactNode;
}) {
  return (
    <div className="r-field">
      <label htmlFor={id}>{label}</label>
      {children}
      {error && (
        <p className="r-error" id={`${id}-error`}>
          {error}
        </p>
      )}
    </div>
  );
}

const asCompared = (draft: Draft) => JSON.stringify({ ...draft, files: draft.files ?? [] });

/** A Save that waits for the look at the chat's files: the files and draft it was pressed on, and where. */
type Pressed = { shown: string; draft: Draft; on: string };

/** While Settings is open over it, the form waits out of sight and is there again as it was after. */
export function Editor(props: Parameters<typeof Form>[0]) {
  return (
    <DialogsWait.Provider value={useContext(ChatCovered)}>
      <Form {...props} />
    </DialogsWait.Provider>
  );
}

function Form({
  state,
  target,
  openChat = null,
  onClose,
  onSaved,
  onRecovered,
  onDetails,
  onUnsaved,
  onOpenTask,
  onKeepTeam,
}: {
  state: ClawtrateState;
  target: EditorTarget;
  /** The chat open beside Routines, whose files the instructions may name. */
  openChat?: Task | null;
  onClose: () => void;
  onSaved: (routine: Routine, created: boolean) => void;
  /** Opening an earlier create is navigation. It does not report a new save. */
  onRecovered?: (routine: Routine) => void;
  /**
   * For a routine that is already made: leave for its page, where its runs, anything waiting for
   * the person, the task it runs in, and Pause, Run now and Delete are.
   */
  onDetails?: () => void;
  /** Told whether the editor holds changes that aren't saved, and that it doesn't as it closes. */
  onUnsaved?: (unsaved: boolean) => void;
  onOpenTask?: (botId: string, key: string) => void;
  /** Keeps the team of a routine the engine wants confirmed, once this form is left. */
  onKeepTeam?: (routine: Routine, proof: string) => void;
}) {
  const bridge = useBridge();
  const shell = useContext(BriefShellContext);
  const { connection, bots, routines: store } = state;
  const localRuns = localRunsLine(state);
  // The bots a new routine can be for: the ones the rail lists (F-562).
  const shown = listedBots(state);
  const admin = connection.status === "connected" && connection.canManage;
  // The machine the routine runs on.
  const on = machineName(connection);
  const who = atStart(on);
  const engine = connection.engine === true;
  const [now] = useState(() => Date.now());
  const engineId = connection.gatewayId ?? connection.saved?.engineId ?? null;
  const [gateway, setGateway] = useState(engineId);
  const [openedFor] = useState(target);
  const [pairing] = useState(connection.pairingId);
  const sheetId = useMemo(
    () => (gateway === null ? null : keptAs(gateway, openedFor, pairing ?? "")),
    [gateway, openedFor, pairing],
  );
  const [left] = useState(() => {
    if (gateway === null || sheetId === null) return null;
    return keptSheet<Left>(sheetId) ?? readRoutineDraft(gateway, sheetId, openedFor);
  });
  const owned = useRef(left);
  const diskFull = useDraftsFull();
  const [unkept, setUnkept] = useState(false);
  const [mode, setMode] = useState(left?.mode ?? target);
  const id = mode.mode === "edit" ? mode.routine.id : null;
  const cached = store.routines.find((each) => each.id === id);
  const removed = id !== null && !cached && store.removed?.id === id;
  // The global list is capped; only a gateway read or removal event can confirm deletion.
  const [read] = useKeyedRead(
    id && !cached && !removed && connection.status === "connected"
      ? `${connection.gatewayId}:${id}`
      : null,
    () => bridge.invoke({ type: "readRoutine", id: id! }),
  );
  const live = cached ?? (read.status === "ready" ? (read.value ?? undefined) : undefined);
  const initial = mode.mode === "edit" ? mode.routine : undefined;
  // What the editor opened with: a save writes only what differs from it.
  const [original, setOriginal] = useState<RoutineFields | null>(() =>
    left ? left.original : initial ? fieldsOf(initial) : null,
  );
  const [accepted, setAccepted] = useState(left ? left.accepted : initial);
  // On an engine several people share, another person's routine: its words are only read here, and
  // on a device that is nobody's yet all of it is.
  const kept = mode.mode === "edit" ? (live ?? mode.routine) : undefined;
  const theirs = kept?.cantReword === true;
  const readOnly = theirs && kept.whose === undefined;
  // A bot's usual zone is read only from a list that holds all of its routines (F-196).
  const complete = store.omitted === 0;
  const [draft, setDraft] = useState<Draft>(() =>
    left
      ? left.draft
      : target.mode === "new" && target.from
        ? target.from
        : openingDraft(
            initial,
            (target.mode === "new" && target.botId) ||
              (shown.find((each) => each.isDefault) ?? shown[0])?.id ||
              "main",
            store.routines,
            now,
            complete,
          ),
  );
  // And always the bot the draft is for, whichever way the editor was opened.
  const offered = bots.filter((each) => shown.includes(each) || each.id === draft.botId);
  // A create found changed becomes an edit here. Its disk copy must never reopen as New.
  const [createdBy, setCreatedBy] = useState(left?.commandId);
  const [save, setSave] = useState<Save>(left?.save ?? { status: "idle" });
  /** The gateway said it has no such routine. */
  const [gone, setGone] = useState(false);
  const [checkedAt, setCheckedAt] = useState<number | null>(null);
  // The draft as the person had it when they chose to see the other version, kept through later
  // ones. With the fields it was edited from, so only what the person changed is restored.
  const [mine, setMine] = useState<Mine | null>(left?.mine ?? null);
  // An SSH reconnect can give the same engine a new target. Never follow another engine.
  const [openedTarget] = useState(connection.target);
  const stamp = {
    gatewayId: gateway,
    target: gateway !== null && connection.gatewayId === gateway ? connection.target : openedTarget,
  };
  // The hello that was current when the editor opened: a later one is another
  // connection, whose identity cannot be told from this draft's gateway's.
  const [openedAt] = useState(connection.connectedAt);
  // A bot team's chat: the engine's word that this person can save here now, as they were shown it.
  const team = mode.mode === "new" ? mode.team : undefined;
  const teamNow = team ? teamPlaceOf(state, draft.botId, team.taskId) : null;
  const moved = team ? teamChanges(state, team) : [];
  const [review, reviewAgain] = useKeyedRead(
    !left?.pending && teamNow && moved.length === 0
      ? JSON.stringify([gateway, connection.hello, team!.taskId, teamNow.team.revision])
      : null,
    () =>
      bridge.invoke({
        type: "readTeamRoutine",
        ...{ taskId: team!.taskId, botId: draft.botId, stamp },
        ...{ teamId: teamNow!.team.id, teamRevision: teamNow!.team.revision },
      }),
  );
  const teamGuard = review.status === "ready" ? review.value?.guard : undefined;
  const attempt = useRef(0);
  const bodyRef = useRef<HTMLDivElement>(null);

  // A save still out when the editor closes is no longer this editor's to report.
  useEffect(
    () => () => {
      attempt.current += 1;
    },
    [],
  );

  // A draft belongs to the gateway it was opened on. One that opened before the
  // identity was read binds when this connection confirms it; if another
  // connection arrives first, the editor closes rather than guess.
  if (gateway === null && connection.gatewayId !== null && connection.connectedAt === openedAt)
    setGateway(connection.gatewayId);
  useEffect(() => {
    if (gateway === null && connection.connectedAt !== openedAt) onClose();
  }, [gateway, connection.connectedAt, openedAt, onClose]);
  const replaced =
    (gateway !== null && engineId !== null && engineId !== gateway) ||
    (pairing && connection.pairingId && connection.pairingId !== pairing);
  useEffect(() => {
    if (replaced) onClose();
  }, [replaced, onClose]);

  // A restart keeps only enough to check the receipt. It never resends a stripped draft.
  const commandId = left?.pending ? left.commandId : undefined;
  const canCheck =
    !!commandId &&
    !!gateway &&
    connection.gatewayId === gateway &&
    (connection.pairingId ?? "") === (pairing ?? "") &&
    !replaced &&
    admin &&
    !connection.onlyReads &&
    connection.routineGuards === true;
  const [receipt, checkAgain] = useKeyedRead(
    canCheck
      ? JSON.stringify([
          gateway,
          pairing,
          stamp.target,
          connection.hello,
          commandId,
          store.revision,
        ])
      : null,
    async () => {
      const made = await bridge.invoke({ type: "readRoutineCreate", commandId: commandId!, stamp });
      if (!made) return null;
      const one = await bridge.invoke({ type: "readRoutine", id: made, stamp });
      if (one === null) return { routine: null };
      if (
        one.id !== made ||
        one.botId !== left?.draft.botId ||
        (team && one.sharedSessionKey !== team.taskId)
      )
        return null;
      return { routine: one };
    },
    bridge,
  );
  const confirmed = receipt.status === "ready" ? receipt.value : null;
  const recovered = confirmed?.routine;
  const checking = canCheck && receipt.status === "loading";

  const bot = bots.find((each) => each.id === draft.botId);
  const botName = bot?.name ?? draft.botId;
  // The files its runs are given: named in the open chat, or in the bot's own when that is another's.
  // Never one of someone else's, whose files the engine gives no routine but theirs.
  const tasks = state.tasksByBot[draft.botId];
  // Make routine has no fallback. A namesake in the bot's main chat can be a different file.
  const openedFrom = target.mode === "new" ? target.source : undefined;
  const fromMessage = openedFrom && "chat" in openedFrom ? openedFrom.chat : null;
  const main = fromMessage === null ? tasks?.find((each) => each.isMain === true) : undefined;
  // Opened through a link it can be in no list: the engine answers for it, also when it is gone.
  const written =
    tasks?.find((each) => each.key === fromMessage) ??
    (openChat?.key === fromMessage ? openChat : undefined);
  const candidate = fromMessage === null ? openChat : written?.teamChat ? undefined : written;
  const chat =
    candidate?.botId === draft.botId && !candidate.channel && !candidate.cantWrite
      ? candidate
      : main?.cantWrite
        ? undefined
        : main;
  const canFile = admin && connection.routineFiles === true && !theirs;
  // A bot team's routine takes none: one it has can only be removed, and a name is never looked for.
  const noFiles = team !== undefined || (kept !== undefined && inTeamChat(state, kept));
  const deleted = id !== null && (gone || removed || (read.status === "ready" && !read.value));
  const making = mode.mode === "new" || deleted;
  // Edits follow the live routine. A copy needs the files it opened with, even if another
  // device removes them while the read is in flight.
  const source = mode.mode === "new" ? mode.copyOf : kept;
  const own = useRoutineFiles(source, connection, mode.mode === "new" ? draft.fileIds : undefined);
  const unread = filesUnread(draft) || (!making && original !== null && filesUnread(original));
  const fileChat = canFile && !noFiles && !unread ? (chat?.key ?? null) : null;
  // The one chat its runs go to can have a model of its own.
  const runsIn = state.tasksByBot[draft.botId]?.find((each) => each.key === kept?.sharedSessionKey);
  // A restored draft or an unchanged instruction on an existing routine adds no file by name.
  const mayName = !left?.restored && (mode.mode === "new" || draft.text !== original?.text);
  const fileText = mayName && fileChat !== null ? draft.text : "";
  const named = useNamedFiles(
    // With no chat to name files from, those it was given are asked about all the same.
    canFile && !noFiles ? (fileChat ?? main?.key ?? null) : null,
    fileText,
    stamp,
    {
      chosen: (draft.files ?? [])
        .map((file) => file.id)
        .filter((each) => !original?.files?.some((file) => file.id === each)),
      routineId: id,
      on: JSON.stringify([bot?.model, bot?.google, runsIn?.modelOverride]),
    },
  );
  const files = draftFiles(draft, named.found);
  const { held, ...filesSeen } = files;
  const filesShown = JSON.stringify([filesSeen, named.failed]);
  // Save pressed before the chat was looked at: with nothing new found it goes on, else the person
  // sees the files first. It stands for this very draft, here and now (`endsPress`).
  const [pressed, setPressed] = useState<Pressed | "look" | null>(null);
  const pressedOn = JSON.stringify([
    mode.mode,
    id,
    fileChat,
    stamp.target,
    gateway,
    connection.connectedAt,
  ]);
  const [upload, setUpload] = useState<Upload>(null);
  const adding = upload !== null && "name" in upload;
  const problemsAt = (at: number, asNew: boolean): Problems => {
    const file =
      unread && asNew
        ? ROUTINE_FILES.readFirst
        : unread && draft.files !== undefined
          ? ROUTINE_FILES.readBefore
          : filesProblem(files, asNew);
    return { ...problems(draft, at, engine), ...(file === undefined ? {} : { files: file }) };
  };
  const errors: Problems = checkedAt === null ? {} : problemsAt(checkedAt, making);
  // Why its bot can't run with a file is said with the files as it is chosen, and only there.
  const filesError =
    errors.files === undefined
      ? pressed === "look" && held === undefined
        ? ROUTINE_FILES.look
        : undefined
      : errors.files === held
        ? undefined
        : errors.files;
  const saving = !deleted && save.status === "saving";
  const busy = saving || (!deleted && save.status === "unknown");
  // A template's words follow whether its bot can read the calendar, while they are as it gave them.
  const template = mode.mode === "new" && !left?.pending ? mode.template : undefined;
  const calendar = template?.calendarText === undefined ? null : calendarFor(state, bot);
  if (template && !busy && connection.status === "connected") {
    const worded = withCalendar(draft, template, calendar === "read");
    if (worded !== draft) setDraft(worded);
  }
  // A new routine opened for a bot that leaves the gateway's list closes; one opened with no
  // fixed bot switches to another listed bot so the picker never holds a deleted id.
  const newBotMissing = mode.mode === "new" && !left?.pending && !busy && !bot;
  const closeMissingBot =
    newBotMissing && (bots.length === 0 || (target.mode === "new" && target.botId === draft.botId));
  const fallbackBotId =
    newBotMissing && !closeMissingBot
      ? // From the bots the rail lists (F-562), as a new draft picks.
        ((shown.find((each) => each.isDefault) ?? shown[0])?.id ?? null)
      : null;
  useEffect(() => {
    if (closeMissingBot) onClose();
  }, [closeMissingBot, onClose]);
  // An untouched zone follows the bot it falls back to; a chosen one stays (F-196).
  if (fallbackBotId) setDraft((each) => forBot(each, fallbackBotId, store.routines, complete));
  useLayoutEffect(() => {
    if (deleted) attempt.current += 1;
  }, [deleted]);
  // Changed elsewhere: by the gateway's event while open, or found just before saving. On an engine
  // that keeps guards, any change since counts, even one whose fields came back as they were.
  const changed =
    save.status === "conflict"
      ? live && (live.updatedAt ?? 0) > (save.current.updatedAt ?? 0)
        ? live
        : save.current
      : live &&
          accepted &&
          !busy &&
          (accepted.textCut !== live.textCut ||
            accepted.payload !== live.payload ||
            (connection.routineGuards === true && accepted.change !== live.change) ||
            changedFields(fieldsOf(accepted), fieldsOf(live)).length > 0)
        ? live
        : null;
  /** Saved or discarded: nothing of it is kept. */
  const over = useCallback(
    (held: Left | null = owned.current) => {
      if (held && gateway && sheetId)
        finishRoutineSheet(gateway, sheetId, held.draft, held.written);
      if (owned.current?.draft === held?.draft) owned.current = null;
    },
    [gateway, sheetId],
  );
  const current = changed ?? live ?? accepted;
  const guard = current && skipGuard(connection, current);
  const set = (change: Partial<Draft>) => setDraft((each) => ({ ...each, ...change }));

  const focusField = (field: keyof Problems) => {
    const unmoved = focusUnmoved();
    requestAnimationFrame(() => {
      if (unmoved())
        bodyRef.current?.querySelector<HTMLElement>(`[data-field="${field}"]`)?.focus();
    });
  };
  const focusError = (found: Problems) => {
    const first = (["name", "text", "files", "when", "cron"] as const).find((each) => found[each]);
    if (!first) return;
    if (first === "cron")
      bodyRef.current
        ?.querySelector<HTMLDetailsElement>("details.r-more")
        ?.setAttribute("open", "");
    focusField(first);
  };

  const [missingFiles, setMissingFiles] = useState(left?.missingFiles ?? false);
  // In the same session the editor can look again. After a restart only the person can add files.
  const [checkFiles, setCheckFiles] = useState(!!left?.restored && !!left.uncheckedFiles);
  // While its own files are being read, those its words name aren't looked for yet.
  const waitsForOwn = mayName && unread && canFile && !noFiles && !!chat && !!draft.text.trim();
  const uncheckedFiles =
    checkFiles || waitsForOwn || (!!fileText.trim() && (!named.settled || named.failed));
  const [opening, setOpening] = useState(left?.opening ?? draft);
  const form = useMemo(
    () => ({
      mode,
      original,
      accepted,
      opening,
      draft,
      mine,
      uncheckedFiles,
      ...(createdBy && { commandId: createdBy }),
    }),
    [mode, original, accepted, opening, draft, mine, uncheckedFiles, createdBy],
  );
  const needsFiles = missingFiles || adding || files.files.length > (draft.files?.length ?? 0);
  const submit = (against = accepted, asNew = mode.mode === "new") => {
    if (adding) return;
    if (asNew && mode.mode === "edit" && !accepted?.canRecreate) return;
    const submittedAt = Date.now();
    setCheckedAt(submittedAt);
    setPressed(null);
    // A retry sends the original choices, even if the clock, machine zone or chat files moved.
    const retry = save.status === "unknown" && "key" in save.asked;
    // In a team's chat a retry goes to the team as it was sent the first time, whatever changed since.
    const sentHere = retry && "here" in save.asked ? save.asked.here : undefined;
    const here =
      sentHere ?? (teamNow && teamGuard ? { place: teamNow, guard: teamGuard } : undefined);
    if (team && !here) return;
    if (team) setGone(false);
    let fields: RoutineFields;
    if (retry) fields = save.sent;
    else {
      const found = problemsAt(submittedAt, asNew);
      if (Object.keys(found).length > 0) {
        focusError(found);
        return;
      }
      fields = fieldsOfDraft(draft);
      if (!team && files.files.length > 0) fields.files = files.files;
      if (original && against && (against.payload !== "agentTurn" || against.textCut))
        fields.text = original.text;
      const schedule = fields.schedule;
      if (asNew && schedule.kind === "every" && schedule.anchorMs == null)
        fields.schedule = { ...schedule, anchorMs: submittedAt };
      if (asNew && schedule.kind === "cron" && schedule.tz === null)
        fields.schedule = { ...schedule, tz: viewerZone() };
    }
    setAccepted(against);
    if (asNew && mode.mode === "edit") {
      setMode({ mode: "new", botId: draft.botId });
      setGone(false);
      setOriginal(null);
    }
    const asked: Asked =
      !asNew && mode.mode === "edit" && original && against
        ? { id: mode.routine.id, original, expected: fieldsOf(against) }
        : retry
          ? save.asked
          : { key: randomId(), botId: draft.botId, ...(here && { here }) };
    const id = (attempt.current += 1);
    const sentOn = connection.gatewayId;
    // Mark the draft before Create leaves. If storage refuses, leave no draft to retry.
    if ("key" in asked && !retry && gateway && sheetId) {
      const held: Left = {
        ...form,
        commandId: asked.key,
        missingFiles: needsFiles,
        save: { status: "idle" },
      };
      held.written = storeRoutine(gateway, sheetId, held);
      held.stored = held.written !== undefined;
      if (!held.written && !endRoutineDraft(gateway, sheetId))
        return setSave({ status: "refused", error: "Clawtrate couldn’t clear the saved draft." });
      owned.current = held;
    }
    const submitted = owned.current;
    setSave({ status: "saving", sent: fields, asked });
    const settle = (result: RoutineWrite) => {
      // Also once something else closed the editor: what it kept is saved.
      if (result.status === "saved") over(submitted);
      if (id !== attempt.current || sentOn !== state.connection.gatewayId) return;
      // A retry that never left or was refused before reaching the record proves nothing. In a team's
      // chat it was looked up by its receipt first (`saveHere`), so there a refusal is the last word.
      if (retry && !here && (result.status === "not-sent" || result.status === "refused")) {
        const error = result.status === "refused" ? result.error : save.error;
        setSave({ ...save, error, check: { status: "idle" } });
        return;
      }
      if (result.status === "saved") onSaved(result.routine, asNew);
      else if (result.status === "deleted") {
        setSave({ status: "idle" });
        setGone(true);
      } else if (result.status === "unknown")
        setSave((each) =>
          each.status === "unknown"
            ? each
            : {
                status: "unknown",
                error: result.error,
                sent: fields,
                asked,
                check: { status: "idle" },
              },
        );
      else {
        setSave(result);
        // It may be for a file that left the chat since: what the words name is looked at again.
        if (result.status === "refused") named.again();
        if (team) reviewAgain();
      }
    };
    const timer = setTimeout(() => {
      if (id === attempt.current)
        setSave((each) =>
          each.status === "saving"
            ? {
                status: "unknown",
                error: "No answer in 30 seconds.",
                sent: fields,
                asked,
                check: { status: "idle" },
              }
            : each,
        );
    }, ANSWER_MS);
    const request =
      "id" in asked
        ? bridge.invoke({
            type: "updateRoutine",
            id: asked.id,
            original: asked.original,
            edit: fields,
            expected: { ...asked.expected, updatedAt: against!.updatedAt },
            stamp,
            ...guard,
          })
        : // Let the desktop copy's queued change go to the host first.
          Promise.resolve().then(() => {
            const input = { ...fields, botId: asked.botId };
            return here
              ? saveHere(bridge, here, { input, commandId: asked.key, stamp }, retry)
              : bridge.invoke({
                  type: "createRoutine",
                  input,
                  key: asked.key,
                  reuseKey: true,
                  stamp,
                });
          });
    void request
      .then(settle, (error: unknown) => settle({ status: "unknown", error: errorText(error) }))
      .finally(() => clearTimeout(timer));
  };

  // An edit, a file on its way, a change from elsewhere or another connection: only a new press saves.
  const endsPress =
    pressed !== null &&
    pressed !== "look" &&
    (pressed.draft !== draft ||
      pressed.on !== pressedOn ||
      !admin ||
      adding ||
      deleted ||
      !!changed);
  useEffect(() => {
    if (pressed === null || pressed === "look") return;
    if (endsPress) return setPressed(null);
    if (!named.settled) return;
    if (pressed.shown === filesShown) submit();
    else {
      setPressed("look");
      focusField("files");
    }
    // `submit` is made each render, and reads this one's draft.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pressed, endsPress, named.settled, filesShown]);

  /** Reads only: does the gateway show what this save asked for? */
  const check = async () => {
    if (save.status !== "unknown") return;
    const { sent, asked } = save;
    const id = attempt.current;
    const at = (next: Check) =>
      setSave((each) =>
        id === attempt.current && each.status === "unknown" ? { ...each, check: next } : each,
      );
    at({ status: "checking" });
    try {
      if (team && "key" in asked) {
        if (!admin) throw new Error(`Clawtrate can't ask ${on} now.`);
        const made = await madeHere(bridge, asked.key, stamp);
        if (id !== attempt.current) return;
        if (made?.status === "saved") {
          over();
          return onSaved(made.routine, true);
        }
        if (!made) return at({ status: "missing" });
        attempt.current += 1;
        setSave({ status: "idle" });
        setGone(true);
        return;
      }
      // `gateway` is the one the save was written to: it never changes once bound.
      const found =
        "key" in asked
          ? await bridge.invoke({
              type: "checkRoutineCreate",
              key: asked.key,
              reuseKey: true,
              input: sent,
              stamp,
            })
          : await bridge.invoke({ type: "checkRoutineUpdate", ...asked, edit: sent, stamp });
      if (id !== attempt.current) return;
      if (found.status === "missing" && "key" in asked) return at({ status: "missing" });
      if (found.status === "missing") {
        setSave({ status: "idle" });
        setGone(true);
        return;
      }
      // The gateway may only not have applied this save yet: its answer can still come and settle it.
      if (found.status === "unchanged") return at({ status: "unchanged" });
      if (found.status === "matches" && "key" in asked) {
        over();
        return onSaved(found.routine, true);
      }
      if (found.status === "matches") return at({ status: "matches", routine: found.routine });
      if ("key" in asked) {
        // It landed, then changed: the editor now edits it, from what this save
        // sent, so the other change is kept unless the person changes it too.
        setCreatedBy(asked.key);
        setMode({ mode: "edit", routine: found.routine });
        setOriginal(sent);
      }
      attempt.current += 1;
      setSave({ status: "conflict", current: found.routine });
    } catch (error) {
      at({ status: "failed", error: errorText(error) });
    }
  };

  const showTheirs = (current: Routine) => {
    const shown = { draft, base: original ?? fieldsOfDraft(draft) };
    setMine(mine ? mineSince(mine, shown) : shown);
    setDraft(draftOf(current, now));
    setOriginal(fieldsOf(current));
    setAccepted(current);
    setSave({ status: "idle" });
  };

  // What was typed is never dropped by a stray Escape: a changed draft asks first, also while its
  // computer is away.
  // Where the editor goes once the person discards: closed, or the routine's page.
  const [asking, setAsking] = useState<(() => void) | null>(() => (left?.pending ? onClose : null));
  /** The field the keyboard was in as the question came. */
  const cameFrom = useRef("");
  // A file on its way is the person's choice too. One added and taken out again leaves no change.
  // Nor do the template's own words for the calendar.
  const plain = (each: Draft) => asCompared(template ? withCalendar(each, template, false) : each);
  const dirty = missingFiles || mine !== null || adding || plain(draft) !== plain(opening);
  // Of a routine that was deleted, only what can be saved as a new one is.
  const unsaved = dirty && (!deleted || accepted?.canRecreate === true);
  // While a save is in flight its dialog stays: Cancel, Close and Escape wait for the answer.
  const leave = (then: () => void) => {
    if (saving) return;
    setPressed(null);
    // A create in doubt in a team's chat stays kept as it was sent, and is there when this opens
    // again: let go of, the next one would have another id, and both could be made.
    if (team && save.status === "unknown") return then();
    if (asking) setAsking(null);
    else if (unsaved) {
      cameFrom.current = document.activeElement?.id ?? "";
      setAsking(() => then);
    } else {
      over();
      then();
    }
  };
  const close = left?.pending ? onClose : () => leave(onClose);
  // The question takes the form's place in one dialog, so the keyboard is moved here: to Keep
  // editing, and from there back to the field it was in.
  const sheet = useRef<HTMLDivElement>(null);
  const asks = asking !== null;
  const asked = useRef(asks);
  useLayoutEffect(() => {
    const dialog = sheet.current?.closest("dialog");
    if (!dialog || asked.current === asks) return;
    asked.current = asks;
    const field = asks ? null : document.getElementById(cameFrom.current);
    if (field && dialog.contains(field)) field.focus();
    else focusInside(dialog);
  }, [asks]);

  const notes: ReactNode[] = [];
  if (checkFiles)
    notes.push(
      <Note tone="warn" key="unchecked-files" testId="editor-files-unchecked">
        <p role="alert">
          Clawtrate couldn&apos;t look up files in the chat. If the instructions name any, check the
          list and add what&apos;s missing.
        </p>
      </Note>,
    );
  if (missingFiles)
    notes.push(
      <Note tone="warn" key="files" testId="editor-files-missing">
        <p role="alert">
          Clawtrate couldn&apos;t keep all the files you chose. Choose the files again if you still
          need them.
        </p>
      </Note>,
    );
  if (unkept || (diskFull && unsaved))
    notes.push(
      <Note tone="warn" key="storage" testId="editor-unkept">
        <p role="alert">
          {diskFull ? "This computer is full." : "Clawtrate couldn’t store your latest changes."}{" "}
          Save the routine or copy your changes before closing Clawtrate.
        </p>
      </Note>,
    );
  if (team && gone)
    notes.push(
      <Note tone="warn" key="made-gone" testId="editor-made-gone">
        <p role="alert">
          <strong>The routine was made, and has been deleted since.</strong>
        </p>
      </Note>,
    );
  if (save.status === "refused")
    notes.push(
      <Note tone="danger" key="refused" testId="editor-refused">
        <p role="alert">
          <strong>{who} didn&apos;t save this.</strong> {save.error}
        </p>
      </Note>,
    );
  if (
    save.status === "not-sent" &&
    (save.reason === "offline" || save.reason === "gateway" || save.reason === "changed")
  )
    notes.push(
      <Note tone="warn" key="offline" testId="editor-offline">
        <p role="alert">
          {save.reason === "offline" ? (
            <>
              <strong>Not saved.</strong> Clawtrate isn&apos;t connected to {on}, so nothing was
              sent.
            </>
          ) : save.reason === "changed" ? (
            <>
              <strong>Not saved.</strong> {team ? "This chat, its team or the" : "The"} connection
              changed since this was opened, so nothing was sent.
            </>
          ) : (
            <>
              <strong>Not saved.</strong> This changed while you were editing, so nothing was sent.
              Try again.
            </>
          )}
        </p>
      </Note>,
    );
  if (save.status === "unknown" && !deleted) {
    const c = save.check;
    notes.push(
      <Note tone="warn" key="unknown" testId="editor-unknown">
        <p role="alert">
          {c.status === "matches" ? (
            <>
              <strong>{c.routine.name} now reads as you typed it.</strong> That may be your save, or
              the same change made elsewhere.
            </>
          ) : c.status === "unchanged" ? (
            <>
              <strong>{who} still has this routine as it was.</strong> The save may not have arrived
              yet. Check again in a moment.
            </>
          ) : c.status === "missing" ? (
            <>
              <strong>{who} hasn’t confirmed this save yet.</strong> Saving again won’t make a
              second routine.
            </>
          ) : (
            <>
              <strong>Not confirmed.</strong>{" "}
              {save.error !== ENGINE_UNCONFIRMED && `${save.error} `}This may or may not have saved.{" "}
              {c.status === "failed"
                ? `Couldn't check: ${c.error}`
                : `Check what ${on} has before saving again.`}
            </>
          )}
        </p>
        <div className="b-actions">
          {c.status !== "matches" && (
            <button
              type="button"
              className="button"
              data-size="sm"
              disabled={c.status === "checking"}
              onClick={() => void check()}
            >
              {c.status === "checking"
                ? `Checking what ${on} has…`
                : c.status === "idle"
                  ? "Check now"
                  : "Check again"}
            </button>
          )}
          {c.status === "matches" && (
            <button
              type="button"
              className="button"
              data-size="sm"
              onClick={() => {
                over();
                onClose();
              }}
            >
              Close
            </button>
          )}
          {c.status === "missing" && admin && (
            <button
              type="button"
              className="button"
              data-size="sm"
              data-variant="quiet"
              onClick={() => submit()}
            >
              Save again
            </button>
          )}
        </div>
      </Note>,
    );
  }
  const unsure = review.status === "error" || (review.status === "ready" && !teamGuard);
  if (
    team &&
    !busy &&
    connection.status === "connected" &&
    (!teamNow || moved.length > 0 || unsure)
  )
    notes.push(
      <TeamNote
        key="team"
        moved={changeWords(moved, (each) => bots.find(({ id }) => id === each)?.name ?? "A bot")}
        usable={teamNow !== null}
        onUse={() => {
          if (moved.length > 0) setMode({ mode: "new", botId: draft.botId, team: teamNow! });
          else reviewAgain();
        }}
      />,
    );
  if (changed && !deleted)
    notes.push(
      <Note tone="warn" key="changed" testId="editor-changed">
        <p role="alert">
          <strong>This routine was changed elsewhere</strong> while you were editing.
        </p>
        <div className="b-actions">
          <button
            type="button"
            className="button"
            data-size="sm"
            onClick={() => showTheirs(changed)}
          >
            Show the new version
          </button>
          {admin && (
            <button
              type="button"
              className="button"
              data-size="sm"
              data-variant="quiet"
              onClick={() => submit(changed)}
            >
              Save mine anyway
            </button>
          )}
        </div>
      </Note>,
    );
  if (deleted)
    notes.push(
      <Note tone="warn" key="deleted" testId="editor-deleted">
        <p role="alert">
          <strong>This routine was deleted</strong> while you were editing.
        </p>
        <div className="b-actions">
          {admin && !readOnly && accepted?.canRecreate && (
            <button
              type="button"
              className="button"
              data-size="sm"
              onClick={() => submit(undefined, true)}
            >
              Save as a new routine
            </button>
          )}
          <button
            type="button"
            className="button"
            data-size="sm"
            data-variant="quiet"
            onClick={() => close()}
          >
            Close
          </button>
        </div>
      </Note>,
    );

  const described = (field: keyof Problems) =>
    errors[field] ? { "aria-invalid": true as const, "aria-describedby": `e-${field}-error` } : {};
  /** The words of another person's routine, to read; the keyboard starts at when it runs. */
  const asRead = theirs ? { readOnly: true, "aria-describedby": "e-theirs" } : {};

  // The zone of a time-of-day kind, or of a cron expression typed under More: named by the time
  // and changeable under it before Save (F-196). Every has no zone and Once is read in this
  // device's: without a typed expression, neither shows one.
  const zoned = draft.cron.trim() !== "" || AT_A_TIME.has(draft.when);
  const tzField = zoned && (
    <Field id="e-tz" label="Time zone" error={undefined}>
      <ZoneSelect
        id="e-tz"
        value={draft.tz}
        botName={botName}
        zones={botZones(store.routines, draft.botId)}
        onChange={(tz) => set({ tz, tzChosen: true })}
      />
      {draft.tz === "auto" && (
        <p className="r-hint">This routine stays on {zoneCity(viewerZone())} time if you travel.</p>
      )}
    </Field>
  );

  const timeInput = (
    <input
      className="input"
      type="time"
      id="e-time"
      aria-label="Time"
      value={draft.time}
      onChange={(event) => set({ time: event.target.value })}
    />
  );
  const timeLabel = (
    <label htmlFor="e-time">
      Time <small className="r-label-zone">{zoneCity(zoneOf(draft))}</small>
    </label>
  );

  const edit = !deleted && original && current ? { original, current } : undefined;
  const chooseSubscription =
    engine && admin && !connection.saved && !theirs && !deleted && bot?.needsSubscription;
  const preview = !chooseSubscription && (
    <Preview
      draft={draft}
      now={checkedAt ?? now}
      on={on}
      engine={engine}
      edit={edit}
      clearsSkip={!!guard}
    />
  );
  let when: ReactNode;
  if (draft.locked) {
    const words = scheduleWords(draft.locked);
    when = (
      <div className="r-field">
        <span className="r-label">Repeats</span>
        <div className="r-locked" data-testid="locked">
          {words.written ? <code>{words.text}</code> : words.text}
          {draft.locked.tz && `, ${zoneCity(draft.locked.tz)}`}
          <br />
          This schedule can&apos;t be changed in this editor.{" "}
          {!theirs && "You can rename the routine and change its instruction here. "}
          To run it at other times, make a new routine and delete this one.
        </div>
      </div>
    );
  } else if (draft.cron.trim()) {
    when = (
      <>
        <div className="r-field">
          <span className="r-label">Repeats</span>
          <div className="r-inline">
            <p className="r-hint">Set by the cron expression under More.</p>
            <button
              type="button"
              className="button"
              data-size="sm"
              onClick={() => {
                set({ cron: "" });
                focusField("when");
              }}
            >
              Use schedule picker
            </button>
          </div>
        </div>
        {!errors.cron && preview}
      </>
    );
  } else {
    const weekly = draft.when === "weekly";
    when = (
      <>
        <div className="r-pair">
          <div className="r-field">
            <label htmlFor="e-when">Repeats</label>
            <Select
              label="Repeats"
              labelShown={false}
              field={{
                id: "e-when",
                "data-field": "when",
                "data-b-focus": theirs ? "" : undefined,
                ...(errors.when ? { "aria-invalid": true } : {}),
              }}
              {...(errors.when ? { describedBy: "e-when-error" } : {})}
              value={draft.when}
              choices={SCHEDULE_KINDS.map(([kind, label]) => ({ value: kind, label }))}
              onChoose={(kind) => setDraft((each) => withKind(each, kind as WhenKind))}
            />
          </div>
          {draft.when === "every" ? (
            <div className="r-field">
              <label htmlFor="e-count">Every</label>
              <div className="r-inline">
                <input
                  className="input r-count"
                  type="number"
                  min={1}
                  id="e-count"
                  value={draft.count}
                  onChange={(event) => set({ count: event.target.value })}
                />
                <Select
                  label="Unit"
                  labelShown={false}
                  field={{ className: "r-unit" }}
                  value={draft.unit}
                  choices={[
                    { value: "minutes", label: "minutes" },
                    { value: "hours", label: "hours" },
                  ]}
                  onChoose={(unit) => set({ unit: unit as Draft["unit"] })}
                />
              </div>
            </div>
          ) : (
            <div className="r-field">
              {timeLabel}
              {timeInput}
            </div>
          )}
        </div>
        {draft.when !== "every" && (
          <TimeScale time={draft.time} onChange={(time) => set({ time })} />
        )}
        {draft.when === "once" && (
          <div className="r-field">
            <label htmlFor="e-date">Date</label>
            <input
              className="input"
              type="date"
              id="e-date"
              value={draft.date}
              onChange={(event) => set({ date: event.target.value })}
            />
          </div>
        )}
        {(weekly || draft.when === "days") && (
          <div
            className="r-days"
            role="group"
            aria-label={weekly ? "Day of the week" : "Days of the week"}
          >
            {WEEK_DAYS.map(([day, label]) => (
              <button
                key={day}
                type="button"
                aria-pressed={draft.days.includes(day)}
                aria-label={DAY_NAMES[day]}
                onClick={() => {
                  set({
                    days: weekly
                      ? [day]
                      : draft.days.includes(day)
                        ? draft.days.filter((each) => each !== day)
                        : [...draft.days, day],
                  });
                  haptic("align");
                }}
              >
                {label.slice(0, 2)}
              </button>
            ))}
          </div>
        )}
        {errors.when ? (
          <p className="r-error" id="e-when-error">
            {errors.when}
          </p>
        ) : (
          preview
        )}
      </>
    );
  }

  const more = (
    <details className="b-disclosure r-more" open={draft.cron.trim() !== "" || undefined}>
      <summary>
        <ChevronIcon />
        More
      </summary>
      <div className="b-disclosure-body r-dialog-more">
        {!draft.locked && (
          <Field id="e-cron" label="Cron expression" error={errors.cron}>
            <input
              className="input r-mono"
              id="e-cron"
              data-field="cron"
              placeholder="0 8 * * 1-5"
              autoComplete="off"
              spellCheck={false}
              value={draft.cron}
              onChange={(event) => set({ cron: event.target.value })}
              {...described("cron")}
            />
          </Field>
        )}
        {mode.mode === "new" && !team ? (
          <Field id="e-target" label="Runs in" error={undefined}>
            <Select
              label="Runs in"
              labelShown={false}
              field={{ id: "e-target" }}
              value={draft.target}
              choices={ENGINE_TARGETS.map(([value, words]) => ({ value, label: words }))}
              onChoose={(target) => set({ target: target as Draft["target"] })}
            />
          </Field>
        ) : (
          <div className="r-field">
            <span className="r-label">Runs in</span>
            <p className="r-locked">
              {team
                ? "This team chat"
                : (ENGINE_TARGETS.find(([value]) => value === draft.target)?.[1] ?? null)}
            </p>
          </div>
        )}
      </div>
    </details>
  );

  // A note about how a save ended is at the top of the form: bring it into view.
  const noteKeys = notes.map((note) => (note as { key: string }).key).join(" ");
  useEffect(() => {
    if (noteKeys) bodyRef.current?.scrollTo({ top: 0 });
  }, [noteKeys]);

  // Read: they are the draft's as it opened, whatever else of it was edited since. A routine changed
  // elsewhere has other files, which come with that version once the person takes it.
  const ownFiles = own.status === "ready" ? own.files : own.status === "none" && source ? [] : null;
  const sameVersion = mode.mode === "new" || accepted?.change === source?.change;
  if (unread && ownFiles !== null && sameVersion && !busy) {
    if (filesUnread(draft)) setDraft(withFiles(draft, ownFiles));
    if (filesUnread(opening)) setOpening(withFiles(opening, ownFiles));
    if (original !== null && filesUnread(original)) setOriginal(withFiles(original, ownFiles));
  }
  // Opened to choose a file that is gone: the keyboard goes to that once it is listed.
  const findLost = Boolean(kept?.lostFiles);
  const unmoved = useRef<(() => boolean) | null>(null);
  useEffect(() => {
    if (!findLost) return;
    if (unread) {
      unmoved.current ??= focusUnmoved();
      return;
    }
    if (unmoved.current?.())
      bodyRef.current?.querySelector<HTMLElement>(".r-files [data-b-focus]")?.focus();
    unmoved.current = null;
  }, [findLost, unread]);
  useEffect(() => {
    if (!unsaved) return;
    onUnsaved?.(true);
    return () => onUnsaved?.(false);
  }, [unsaved, onUnsaved]);
  // Write each change while the form is still open. A forced end runs no cleanup.
  useLayoutEffect(() => {
    if (gateway === null || sheetId === null || left?.pending || replaced) return;
    const inDoubt = save.status === "saving" || save.status === "unknown";
    const current: Left = {
      restored: left?.restored ?? false,
      ...form,
      missingFiles: needsFiles,
      save: inDoubt
        ? {
            status: "unknown",
            error: save.status === "unknown" ? save.error : "No answer before this closed.",
            sent: save.sent,
            asked: save.asked,
            check: { status: "idle" },
          }
        : { status: "idle" },
    };
    if ((!dirty && !inDoubt) || deleted) {
      over();
      return setUnkept(false);
    }
    const written = inDoubt ? undefined : storeRoutine(gateway, sheetId, current);
    current.written = written ?? owned.current?.written;
    current.stored = inDoubt ? owned.current?.stored : written !== undefined;
    owned.current = current;
    keepSheet(sheetId, current, current.stored);
    if (!inDoubt) setUnkept(!written);
  }, [gateway, sheetId, left, form, save, dirty, deleted, needsFiles, replaced, over]);
  const title = mode.mode === "new" ? "New routine" : readOnly ? "Routine" : "Edit routine";
  if (asking)
    return (
      <Dialog kind="confirm" labelledBy="r-discard-title" onClose={close} testId="routine-editor">
        <div className="b-sheet r-dialog r-discard" ref={sheet}>
          <header className="b-head">
            <h2 id="r-discard-title" tabIndex={-1}>
              {left?.pending ? title : DISCARD_WORDS.title}
            </h2>
          </header>
          <div className="b-body">
            {left?.pending ? (
              <>
                <p role="status">
                  {recovered
                    ? "This routine was created."
                    : confirmed
                      ? "This routine was created but is no longer available."
                      : checking
                        ? "Checking whether this routine was created…"
                        : "Clawtrate closed while this was being saved. Your draft is still here."}
                </p>
                <input className="input" aria-label="Routine name" readOnly value={draft.name} />
                <textarea
                  className="input"
                  id="e-text"
                  aria-label="Instructions"
                  readOnly
                  value={draft.text}
                />
              </>
            ) : (
              <p>Your changes to this routine haven&apos;t been saved.</p>
            )}
          </div>
          <footer className="b-foot">
            <div className="b-actions">
              {recovered && (onRecovered || shell) ? (
                <button
                  type="button"
                  className="button"
                  data-variant="primary"
                  onClick={() => {
                    if (onRecovered) return onRecovered(recovered);
                    onClose();
                    shell?.openRoutine({ id: recovered.id, botId: recovered.botId });
                  }}
                >
                  Open in Routines
                </button>
              ) : left?.pending && canCheck && !confirmed ? (
                <button
                  type="button"
                  className="button"
                  data-variant="primary"
                  disabled={checking}
                  onClick={checkAgain}
                >
                  Check again
                </button>
              ) : null}
              <button
                type="button"
                className="button"
                data-b-focus=""
                onClick={left?.pending ? onClose : () => setAsking(null)}
              >
                {left?.pending ? "Close" : DISCARD_WORDS.cancel}
              </button>
              <button
                type="button"
                className="button"
                data-variant={left?.pending ? undefined : "danger"}
                onClick={() => {
                  over();
                  asking();
                }}
              >
                {DISCARD_WORDS.action}
              </button>
            </div>
          </footer>
        </div>
      </Dialog>
    );
  return (
    <Dialog kind="create" labelledBy="r-edit-title" onClose={close} testId="routine-editor">
      <div className="b-sheet r-dialog" ref={sheet}>
        <header className="b-head">
          <h2 id="r-edit-title" tabIndex={-1}>
            {title}
          </h2>
          <button type="button" className="icon-button b-close" aria-label="Close" onClick={close}>
            <CloseIcon />
          </button>
        </header>
        <div className="b-body" ref={bodyRef}>
          {notes}
          {team && <TeamChatLine state={state} place={team} />}
          <fieldset
            className="r-fields"
            disabled={busy || readOnly}
            aria-busy={saving || undefined}
          >
            <div className="r-pair r-ident">
              <Field id="e-name" label="Routine name" error={errors.name}>
                <input
                  className="input"
                  id="e-name"
                  data-field="name"
                  data-b-focus={
                    theirs || findLost || files.files.some((each) => each.lost) ? undefined : ""
                  }
                  maxLength={MAX_NAME_CHARS}
                  autoComplete="off"
                  placeholder="Morning briefing"
                  value={draft.name}
                  onChange={(event) => set({ name: event.target.value })}
                  {...described("name")}
                  {...asRead}
                />
              </Field>
              {mode.mode === "new" && !team ? (
                <Field id="e-bot" label="Bot" error={undefined}>
                  <span className="r-bot-pick">
                    {bot && <Avatar bot={bot} />}
                    <Select
                      label="Bot"
                      labelShown={false}
                      field={{ id: "e-bot" }}
                      value={draft.botId}
                      choices={offered.map((each) => ({ value: each.id, label: each.name }))}
                      onChoose={(botId) =>
                        setDraft((each) => forBot(each, botId, store.routines, complete))
                      }
                    />
                  </span>
                </Field>
              ) : (
                <div className="r-field">
                  <span className="r-label">Bot</span>
                  <p
                    className="r-bot-fixed"
                    title={team ? undefined : "To run it on another bot, make a new routine."}
                  >
                    {bot && <Avatar bot={bot} />}
                    <span>{botName}</span>
                  </p>
                </div>
              )}
            </div>
            {engine && bot && (
              <RoutineModel
                key={bot.id}
                state={state}
                bot={bot}
                taskKey={draft.target === "isolated" ? undefined : kept?.sharedSessionKey}
              />
            )}
            <Field id="e-text" label="Instructions" error={errors.text}>
              <textarea
                className="input"
                id="e-text"
                data-field="text"
                rows={4}
                placeholder={`What should ${botName} do each time?`}
                value={draft.text}
                onChange={(event) => set({ text: event.target.value })}
                {...described("text")}
                {...asRead}
              />
              {template && (
                <CalendarRow
                  botId={draft.botId}
                  // Nothing is said of a calendar under words of the person's own.
                  calendar={
                    withCalendar(draft, template, true).text === template.calendarText
                      ? calendar
                      : null
                  }
                  disabled={busy}
                />
              )}
              {theirs && (
                <p className="r-hint" id="e-theirs">
                  {othersRoutineWords(kept.whose, connection)}
                </p>
              )}
            </Field>
            {fromMessage !== null && canFile && !chat && (
              <p className="r-hint" role="status">
                Couldn&apos;t look for files in the original chat.
              </p>
            )}
            {unread && (
              <UnreadFiles
                read={own}
                error={filesError}
                stays={!making && filesUnread(draft)}
                onRetry={(retry) => {
                  focusField("files");
                  retry();
                }}
                onLeaveOut={
                  making
                    ? () => {
                        focusField("files");
                        setDraft(withFiles(draft, []));
                      }
                    : undefined
                }
              />
            )}
            {!unread && (fileChat !== null || files.files.length > 0) && (
              <Files
                draft={draft}
                found={named.found}
                failed={named.failed && fileChat !== null}
                chat={fileChat}
                chatName={chat?.isMain === true ? null : (chat?.title ?? null)}
                botName={botName}
                now={now}
                stamp={stamp}
                readOnly={!canFile}
                error={filesError}
                onDraft={(update) => {
                  setMissingFiles(false);
                  setCheckFiles(false);
                  setDraft(update);
                }}
                upload={upload}
                onUpload={setUpload}
              />
            )}
            <div className="r-timing">
              {when}
              {chooseSubscription && (
                <p className="r-preview r-subscription" aria-live="polite" data-testid="preview">
                  <ClockIcon />
                  <span>
                    Can&apos;t run yet.{" "}
                    <button
                      type="button"
                      className="link-button"
                      onClick={() =>
                        leave(() => {
                          onClose();
                          requestBotSettings(bot.id, "runs-on");
                        })
                      }
                    >
                      Choose a subscription
                    </button>
                  </span>
                </p>
              )}
              {!draft.locked && tzField}
              {more}
            </div>
          </fieldset>
          {mine && (
            <details className="b-disclosure" data-testid="your-version">
              <summary>
                <ChevronIcon />
                Your version
              </summary>
              <div className="b-disclosure-body r-yours">
                <p>
                  <strong>{mine.draft.name}</strong> · {whenWords(fieldsOfDraft(mine.draft))}
                </p>
                <p className="r-instruction">{mine.draft.text}</p>
                <button
                  type="button"
                  className="button"
                  data-size="sm"
                  // Outside the fieldset: while a save is out, the draft it sent stays as it is.
                  disabled={busy}
                  onClick={() => setDraft(mineOver(draft, mine))}
                >
                  Use my version
                </button>
              </div>
            </details>
          )}
        </div>
        <footer className="b-foot r-editor-foot">
          {connection.engine && bot && !theirs && !deleted && !chooseSubscription && (
            <RoutineSummary
              inEditor
              state={state}
              bot={bot}
              hasOtherBot={bots.some((other) => other.id !== bot.id)}
              newTask={draft.target === "isolated"}
              taskKey={team ? team.taskId : kept?.sharedSessionKey}
              saving={team !== undefined}
              routine={kept}
              disabled={busy}
              leave={leave}
              openTask={onOpenTask}
              onKeep={onKeepTeam}
              close={onClose}
            />
          )}
          {mode.mode === "new" && localRuns && <p className="r-hint r-local-runs">{localRuns}</p>}
          {mode.mode === "new" ? (
            <span className="r-foot-hint">
              {team ? "Nothing is sent now." : "Creating it doesn't run it."}
            </span>
          ) : (
            onDetails &&
            !deleted && (
              <button
                type="button"
                className="button r-details"
                data-size="sm"
                data-variant="quiet"
                onClick={() => leave(onDetails)}
              >
                Runs and details
                <ChevronIcon />
              </button>
            )
          )}
          {admin && (
            <div className="b-actions">
              <button
                type="button"
                className="button"
                data-variant="quiet"
                aria-disabled={saving || undefined}
                onClick={close}
              >
                {readOnly ? "Close" : "Cancel"}
              </button>
              {save.status !== "unknown" && !deleted && !changed && !readOnly && (
                <button
                  type="button"
                  className="button r-primary"
                  data-variant="primary"
                  disabled={
                    saving ||
                    adding ||
                    (team !== undefined && !teamGuard) ||
                    (unread && own.status === "loading")
                  }
                  onClick={() => {
                    if (named.settled && held === undefined) return submit();
                    // What stopped it may be over by now: that is asked once more.
                    if (named.settled) named.again();
                    setPressed({ shown: filesShown, draft, on: pressedOn });
                  }}
                >
                  {saving ? "Saving…" : mode.mode === "new" ? "Create routine" : "Save changes"}
                </button>
              )}
            </div>
          )}
        </footer>
      </div>
    </Dialog>
  );
}
