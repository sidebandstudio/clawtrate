// The admin actions around a routine (automation.md sections 10, 12 and 13):
// its switch, Run now, delete, the row's menu and a bot's routines' time zone.
// Each is offered only with admin access, and
// each request is refused again by the engine below admin, whatever sent it.

import {
  fieldsOf,
  gatewayStamp,
  sameStamp,
  sameSchedule,
  type BridgeCommand,
  type ConnectionState,
  type Routine,
  type RoutineRunNow,
  type RoutineSchedule,
} from "@clawtrate/core";
import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { useBridge, useClawtrateSelector, useClawtrateState } from "../bridge.tsx";
import { Dialog, DialogsWait } from "../bots/Dialog.tsx";
import { ChatCovered } from "../settings-close.ts";
import { Note, Select } from "../bots/parts.tsx";
import { awayWait } from "../bots/works-on-words.ts";
import { type MenuEntry } from "../Menu.tsx";
import { screenStamp, type ShownStamp } from "../stamp.ts";
import { draftOf, skipGuard } from "./draft.ts";
import { WEEK_LIMIT_WORDS } from "../usage/week-limit-words.ts";
import { WeekLimitRefusal } from "../usage/WeekLimitRefusal.tsx";
import { notSentDelete, notSentNote, runNoteWords, switchNote, type RunNote } from "./refusals.ts";
import { ownerOf, viewerZone, zoneCity } from "./schedule.ts";
import { DELETE_CHANGED, deleteGuard, deleteLastRunLine } from "./words.ts";
import { atStart, machineName } from "../format.ts";
import { haptic } from "../haptics.ts";
import type { RailNotice } from "../RailActions.tsx";
import { ofBot, ROUTINE_SAID, UNDO } from "./words.ts";

/**
 * Whether Delete goes at once, said with Undo: only on an engine that said, as it welcomed this
 * connection, that it keeps a deleted routine to put back. Anywhere else Delete asks first.
 */
export function deletesAtOnce(connection: Pick<ConnectionState, "routineRestore">): boolean {
  return connection.routineRestore === true;
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

export type { RunNote };

/** A run Run now started, as the engine answered. */
type RunStarted = Extract<RoutineRunNow, { status: "started" }>;

function assign<T>(all: Record<string, T>, id: string, value: T | null): Record<string, T> {
  const next = { ...all };
  if (value === null) delete next[id];
  else next[id] = value;
  return next;
}

/** What the admin actions are doing now, by routine. */
/**
 * `listedOn` is the list the rows on screen came from, and `shown` where it was drawn: each
 * action sends both (`GatewayStamp`), so one from a row of an earlier connection's list, or of
 * another gateway's, is refused, not sent.
 */
export function useRoutineActions(
  announce: (text: string) => void,
  routines: Routine[],
  listedOn: number,
  shown: ShownStamp,
  /** Says a pause or resume in the view's notice, with Undo, which also announces it. */
  tell: (notice: RailNotice) => void = (notice) => announce(notice.text),
) {
  const { gatewayId, target, connectedAt } = shown;
  const bridge = useBridge();
  const { bots } = useClawtrateState();
  /** A switch turned and not yet confirmed: the value it shows meanwhile. */
  const [pending, setPending] = useState<Record<string, boolean>>({});
  /** A pause or resume that failed, said under its row and on its page. */
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [runs, setRuns] = useState<Record<string, RunNote>>({});
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  /** Each routine's last Run now press: only its answer says how Run now went. */
  const presses = useRef(new Map<string, number>());
  /**
   * Run-now replies that only mean the gateway took the request: "Running" is
   * said when the run is seen on the routine, not on the reply alone.
   */
  const queued = useRef(new Set<string>());
  useEffect(() => {
    for (const id of queued.current) {
      const routine = routines.find((each) => each.id === id);
      if (!routine) continue;
      queued.current.delete(id);
      if (routine.runningAt !== null)
        announce(`Running ${routine.name} for ${ownerOf(bots, routine.botId).name}`);
    }
  }, [routines, announce, bots]);
  useEffect(() => {
    const all = timers.current;
    return () => all.forEach((timer) => clearTimeout(timer));
  }, []);
  const putPending = (id: string, value: boolean | null) =>
    setPending((all) => assign(all, id, value));
  const putNote = (id: string, value: string | null) => setNotes((all) => assign(all, id, value));
  const putRun = (id: string, value: RunNote | null) => setRuns((all) => assign(all, id, value));

  /** Whether the engine confirmed it. */
  const setEnabled = useCallback(
    async function setRoutineEnabled(
      routine: Routine,
      enabled: boolean,
      undoing = false,
      /** An Undo's: the change it undoes, so it does nothing once another has superseded it. */
      ifChange?: string | null,
      confirmation?: string,
    ): Promise<boolean> {
      putPending(routine.id, enabled);
      if (!undoing) haptic("align");
      putNote(routine.id, null);
      const word = confirmation !== undefined ? "confirm the team" : enabled ? "resume" : "pause";
      const bot = ownerOf(bots, routine.botId).name;
      const subject = undoing ? ofBot(routine.name, bot) : undefined;
      // An Undo can come from Calendar or History, where no row shows a note: it says so in the
      // notice. A switch's own failure stays under its row.
      const failed = (text: string | null) =>
        undoing && text !== null ? tell({ tone: "danger", text }) : putNote(routine.id, text);
      try {
        const stamp = await screenStamp(bridge, { gatewayId, target, connectedAt });
        const result =
          confirmation !== undefined
            ? await bridge.invoke({
                type: "confirmRoutineTeam",
                id: routine.id,
                proof: confirmation,
                listedOn,
                stamp,
              })
            : await bridge.invoke({
                type: "setRoutineEnabled",
                id: routine.id,
                enabled,
                // Undo of a resume puts back one that came over with its bot as it was.
                ...(undoing && !enabled && routine.pausedReason === "imported"
                  ? { pausedReason: "imported" as const }
                  : {}),
                ...(ifChange === undefined ? {} : { ifChange }),
                listedOn,
                stamp,
              });
        if (result.status !== "saved") failed(switchNote(word, result, subject));
        else if (confirmation !== undefined)
          tell({
            tone: "info",
            text: result.routine.enabled
              ? ROUTINE_SAID.resumed(routine.name, bot)
              : "Team confirmed. The routine is still paused.",
          });
        else if (undoing) {
          // Put back: the trackpad says so only once the engine has.
          haptic("return");
          announce(ROUTINE_SAID.putBack(routine.name, bot));
        } else if (result.change === null)
          tell({
            tone: "info",
            text: `${ofBot(routine.name, bot)} is already ${result.routine.enabled ? "on" : "paused"}.`,
          });
        else
          tell({
            tone: "info",
            text: enabled
              ? ROUTINE_SAID.resumed(routine.name, bot)
              : ROUTINE_SAID.paused(routine.name, bot),
            action: {
              label: UNDO,
              undo: true,
              onSelect: () =>
                void setRoutineEnabled({ ...routine, enabled }, !enabled, true, result.change),
            },
          });
        return result.status === "saved";
      } catch (error) {
        failed(switchNote(word, { status: "refused", error: errorText(error) }, subject));
        return false;
      } finally {
        putPending(routine.id, null);
      }
    },
    [bridge, bots, announce, tell, listedOn, gatewayId, target, connectedAt],
  );

  const [skipping, setSkipping] = useState<Record<string, boolean>>({});
  const setSkip = async (command: Extract<BridgeCommand, { type: "setRoutineSkip" }>) => {
    const { id, skip } = command;
    if (skipping[id]) return;
    setSkipping((all) => assign(all, id, true));
    putNote(id, null);
    try {
      const result = await bridge.invoke(command);
      const reason =
        result.status === "conflict"
          ? CHANGED_ELSEWHERE
          : switchNote(skip ? "skip this run" : "undo the skip", result);
      putNote(id, reason);
      if (result.status === "refused") void bridge.invoke({ type: "refreshRoutines" });
    } catch (error) {
      putNote(id, `Not confirmed. ${errorText(error)}`);
    } finally {
      setSkipping((all) => assign(all, id, null));
    }
  };

  /** The run it started, or null when none did. */
  const runNow = useCallback(
    async (
      routine: Routine,
      pastWeek = false,
      /** The engine's guard for the routine as its review showed it: it runs only as that. */
      runGuard?: string,
    ): Promise<RunStarted | null> => {
      const press = (presses.current.get(routine.id) ?? 0) + 1;
      presses.current.set(routine.id, press);
      clearTimeout(timers.current.get(routine.id));
      putRun(routine.id, { status: "starting" });
      let result: RoutineRunNow;
      try {
        result = await bridge.invoke({
          type: "runRoutineNow",
          id: routine.id,
          listedOn,
          stamp: await screenStamp(bridge, { gatewayId, target, connectedAt }),
          ...(pastWeek && { pastWeekLimit: true as const }),
          ...(runGuard !== undefined && { runGuard }),
        });
      } catch (error) {
        result = { status: "unknown", error: errorText(error) };
      }
      // A press from the menu can come while an earlier one waits: that one's answer says nothing.
      if (presses.current.get(routine.id) !== press) return null;
      if (result.status === "started") {
        putRun(routine.id, null);
        queued.current.add(routine.id);
        announce(`Queued ${routine.name} for ${ownerOf(bots, routine.botId).name}`);
        return result;
      }
      putRun(
        routine.id,
        result.status === "already-running"
          ? { status: "already" }
          : result.status === "unknown"
            ? { status: "unknown", error: result.error }
            : {
                status: "failed",
                error: result.status === "not-sent" ? notSentNote(result.reason) : result.error,
                ...(result.status === "refused" &&
                  result.weekLimit && { week: result.weekLimit, ...(runGuard && { runGuard }) }),
              },
      );
      if (result.status === "already-running") {
        clearTimeout(timers.current.get(routine.id));
        timers.current.set(
          routine.id,
          setTimeout(() => putRun(routine.id, null), 4000),
        );
      }
      return null;
    },
    [bridge, bots, announce, listedOn, gatewayId, target, connectedAt],
  );

  const clearRun = useCallback((id: string) => putRun(id, null), []);

  return { pending, notes, runs, setEnabled, runNow, clearRun, skipping, setSkip };
}

export type RoutineActions = ReturnType<typeof useRoutineActions>;

/** The row's switch: on runs on schedule, off pauses (section 5). */
export function RoutineSwitch({
  routine,
  bot,
  actions,
}: {
  routine: Routine;
  /** Its bot's name. */
  bot: string;
  actions: RoutineActions;
}) {
  const shown = actions.pending[routine.id] ?? routine.enabled;
  return (
    <button
      type="button"
      className="b-switch r-switch"
      role="switch"
      aria-checked={shown}
      aria-busy={routine.id in actions.pending || undefined}
      aria-label={`${routine.name}, ${bot}, runs on schedule`}
      data-testid="routine-switch"
      onClick={() => {
        if (!(routine.id in actions.pending)) void actions.setEnabled(routine, !shown);
      }}
    />
  );
}

/** The actions on a routine, for its row's menu and the page's More (F-192). */
export function routineEntries(
  routine: Routine,
  actions: RoutineActions,
  open: {
    page?: () => void;
    edit: () => void;
    remove: () => void;
    /** Delete goes at once, with Undo after: no "…", since nothing asks first. */
    removesNow?: boolean;
  },
  close: () => void,
  only?: Array<"pause" | "run" | "edit" | "delete">,
): MenuEntry[] {
  const want = (what: "pause" | "run" | "edit" | "delete") => !only || only.includes(what);
  const entries: MenuEntry[] = [];
  if (open.page)
    entries.push({
      kind: "item",
      label: "Open",
      onSelect: () => {
        close();
        open.page!();
      },
    });
  if (want("pause"))
    entries.push({
      kind: "item",
      label: routine.enabled ? "Pause" : "Resume",
      onSelect: () => {
        close();
        void actions.setEnabled(routine, !routine.enabled, false, routine.change);
      },
    });
  if (want("run") && !routine.cantReword)
    entries.push({
      kind: "item",
      label: routine.enabled ? "Run now" : "Run once now",
      onSelect: () => {
        close();
        void actions.runNow(routine);
      },
    });
  if (want("edit"))
    entries.push({
      kind: "item",
      label: "Edit…",
      onSelect: () => {
        close();
        open.edit();
      },
    });
  if (want("delete"))
    entries.push({
      kind: "item",
      label: open.removesNow ? "Delete" : "Delete…",
      tone: "danger",
      onSelect: () => {
        close();
        open.remove();
      },
    });
  return entries;
}

/** Run now, refused at its bot's weekly limit: on the routine's row, and on its page. */
export function RunAtLimit({ routine, actions }: { routine: Routine; actions: RoutineActions }) {
  const note = actions.runs[routine.id];
  if (note?.status !== "failed" || !note.week) return null;
  return (
    <WeekLimitRefusal
      at={{ refused: note.week, reason: note.error }}
      title="Couldn't start a run."
      once={WEEK_LIMIT_WORDS.runOnce}
      onSend={() => void actions.runNow(routine, true, note.runGuard)}
      onOver={() => actions.clearRun(routine.id)}
    />
  );
}

/** Under the page's header: how the last Run now went (section 10). */
export function RunNoteLine({
  note,
  routine,
  paused = !routine.enabled,
}: {
  note: RunNote | undefined;
  routine: Routine;
  paused?: boolean;
}) {
  const machines = useClawtrateSelector((state) => state.workMachines);
  if (!note || (note.status === "failed" && note.week)) return null;
  return (
    <p
      className="r-hint r-run-note"
      role="status"
      data-testid="run-note"
      data-tone={note.status === "failed" ? "danger" : undefined}
    >
      {runNoteWords(note, paused, awayWait(machines, routine))}
    </p>
  );
}

/** A skip that met another device's change: nothing failed, so it is not in red. */
const CHANGED_ELSEWHERE = "This routine changed on another device. Check the new time first.";
export const noteTone = (note: string | undefined) =>
  note === CHANGED_ELSEWHERE ? "plain" : "danger";

/** Under the page's header: why a pause or resume failed, as its row says it. */
export function SwitchNoteLine({ note }: { note: string | undefined }) {
  if (note === undefined) return null;
  return (
    <p
      className="r-hint r-run-note"
      role="alert"
      data-testid="switch-note"
      data-tone={noteTone(note)}
    >
      {note}
    </p>
  );
}

/**
 * The delete confirmation (F-352): it says what deleting loses, and keeps the reason if it fails.
 * One held to a version changed since asks again about the routine as it is now.
 */
export function DeleteRoutine({
  routine,
  changed = false,
  listedOn,
  shown,
  onCancel,
  onDeleted,
}: {
  routine: Routine;
  /** Opened after a delete of an earlier version was refused: it says so first. */
  changed?: boolean;
  /** The list the routine was shown from (`RoutinesState.listedOn`). */
  listedOn: number;
  /** Where that list was drawn: the confirmation keeps the one it opened with. */
  shown: ShownStamp;
  onCancel: () => void;
  /**
   * The routine as it was deleted. `restorable`: the engine keeps it for an hour, so Undo can put
   * it back; `change`, the id of the delete, which that Undo names.
   */
  onDeleted: (routine: Routine, restorable: boolean, change?: string) => void;
}) {
  const bridge = useBridge();
  const { bots, connection } = useClawtrateState();
  // The machine the routine is on.
  const who = atStart(machineName(connection));
  const [opened] = useState(shown);
  // The version the question shows, and the one a press deletes.
  const [asked, setAsked] = useState(routine);
  const [askedAgain, setAskedAgain] = useState(changed);
  const [status, setStatus] = useState<"idle" | "deleting" | "unknown" | "checking" | "present">(
    "idle",
  );
  const [error, setError] = useState<string | null>(null);
  const [now] = useState(() => Date.now());
  const checkButton = useRef<HTMLButtonElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const needsCheck = status === "unknown" || status === "checking";
  useEffect(() => {
    if (status === "unknown") checkButton.current?.focus();
  }, [status]);
  useEffect(() => {
    if (askedAgain) cancelButton.current?.focus();
  }, [askedAgain, asked]);
  const last = deleteLastRunLine(asked, now);
  const remove = async () => {
    const shownNow = asked;
    const guard = deleteGuard(connection, shownNow);
    setStatus("deleting");
    setError(null);
    try {
      const result = await bridge.invoke({
        type: "removeRoutine",
        id: shownNow.id,
        ...guard,
        listedOn,
        stamp: await screenStamp(bridge, opened),
      });
      if (result.status === "removed")
        return onDeleted(shownNow, result.restorable === true, result.change);
      if (result.status === "unknown") return setStatus("unknown");
      if (result.status === "conflict") {
        setAsked(result.current);
        setAskedAgain(true);
      } else setError(result.status === "not-sent" ? notSentDelete(result.reason) : result.error);
      setStatus("idle");
    } catch {
      setStatus("unknown");
    }
  };
  const check = async () => {
    setStatus("checking");
    setError(null);
    try {
      const fresh = await bridge.invoke({ type: "readRoutine", id: asked.id });
      if (fresh === null) return onDeleted(asked, false);
      setStatus("present");
    } catch (failure) {
      setError(errorText(failure));
      setStatus("unknown");
    }
  };
  // Only a reply is pending while both buttons are disabled. If a new question comes back
  // under Settings, keep it there until the person returns.
  const covered = useContext(ChatCovered);
  const pending = status === "deleting" || status === "checking";
  const question = (
    <Dialog
      kind="confirm"
      labelledBy="r-delete-title"
      describedBy="r-delete-text"
      // An uncertain delete can be left: closing claims nothing, and the list says what the gateway has.
      onClose={() => {
        if (!pending) onCancel();
      }}
      role="alertdialog"
      testId="routine-delete"
    >
      <div className="b-confirm">
        {askedAgain && !needsCheck && status !== "present" && (
          <Note tone="warn" testId="delete-changed">
            <p role="alert">{DELETE_CHANGED}</p>
          </Note>
        )}
        <h2 id="r-delete-title">
          Delete {asked.name} for {ownerOf(bots, asked.botId).name}?
        </h2>
        <p id="r-delete-text">
          It won&apos;t run again, and Clawtrate can&apos;t show its runs afterwards. {last}
        </p>
        {needsCheck || status === "present" ? (
          <Note tone="warn" testId="delete-check">
            <p role="status">
              {needsCheck
                ? `${who} didn't answer. This routine may have been deleted.`
                : `${who} still lists this routine. The delete may still arrive.`}
              {error && ` Couldn't check: ${error}`}
            </p>
          </Note>
        ) : (
          error && (
            <Note tone="danger" testId="delete-error">
              <p role="alert">
                <strong>Couldn&apos;t delete it.</strong> {error}
              </p>
            </Note>
          )
        )}
        <div className="b-actions">
          {needsCheck ? (
            <>
              <button
                type="button"
                className="button"
                data-variant="quiet"
                onClick={onCancel}
                disabled={status === "checking"}
              >
                Close
              </button>
              <button
                type="button"
                className="button"
                ref={checkButton}
                disabled={status === "checking"}
                onClick={() => void check()}
              >
                {status === "checking" ? "Checking…" : error ? "Check again" : "Check now"}
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className="button"
                data-variant="quiet"
                ref={cancelButton}
                onClick={onCancel}
                disabled={status === "deleting"}
                data-b-focus=""
              >
                Cancel
              </button>
              <button
                type="button"
                className="button"
                data-tone="danger"
                disabled={status === "deleting"}
                onClick={() => void remove()}
              >
                {status === "deleting"
                  ? "Deleting…"
                  : status === "present"
                    ? "Delete again"
                    : "Delete"}
              </button>
            </>
          )}
        </div>
      </div>
    </Dialog>
  );
  return (
    <DialogsWait.Provider value={covered || pending ? covered : null}>
      {question}
    </DialogsWait.Provider>
  );
}

/** The routines a zone change rewrites: a zone of their own, in a schedule the form writes. */
function zoned(routine: Routine): boolean {
  return (
    routine.schedule.kind === "cron" && routine.schedule.tz !== null && !draftOf(routine, 0).locked
  );
}

/**
 * A bot's routines' time zone (F-196, section 13): one line over its routines,
 * and with admin "Change…", which rewrites each routine's own zone, one by one.
 */
export function TimeZoneLine({
  routines,
  botId,
  botName,
  admin,
  announce,
}: {
  routines: Routine[];
  botId: string;
  botName: string;
  admin: boolean;
  announce: (text: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [checking, setChecking] = useState(false);
  const zones = [
    ...new Set(routines.filter((each) => each.schedule.tz).map((each) => each.schedule.tz!)),
  ];
  if (zones.length === 0 && !open) return null;
  const zone = zones.map(zoneCity).join(", ");
  return (
    <div className="r-tz-line" data-testid="routines-zone">
      <span>
        Routines&apos; time zone:{" "}
        {checking ? "checking needed" : zones.length > 1 ? `Mixed: ${zone}` : zone || "none"}
      </span>
      {admin && (
        <button type="button" className="button" data-size="sm" onClick={() => setOpen(true)}>
          Change…
        </button>
      )}
      {open && (admin || checking) && (
        <ZoneDialog
          routines={routines}
          botId={botId}
          botName={botName}
          onChecking={setChecking}
          announce={announce}
          onClose={() => setOpen(false)}
        />
      )}
    </div>
  );
}

type ZoneResult = {
  changed: string[];
  notes: string[];
  pending: Array<{ routine: Routine; schedule: RoutineSchedule }>;
};

function ZoneDialog({
  routines,
  botId,
  botName,
  onChecking,
  announce,
  onClose,
}: {
  routines: Routine[];
  botId: string;
  botName: string;
  onChecking: (checking: boolean) => void;
  announce: (text: string) => void;
  onClose: () => void;
}) {
  const bridge = useBridge();
  // A rewrite names the gateway the routines were read from; the engine refuses
  // a write for another (routines.ts `blocked`).
  const connection = useClawtrateState().connection;
  const on = machineName(connection);
  const who = atStart(on);
  // The stamp as the dialog opened, identity and target together: a change of either since then
  // refuses a rewrite. Opened before the identity was known, Save stays off until it is reopened.
  const [stamp] = useState(() => gatewayStamp(connection));
  const [zone, setZone] = useState("auto");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ZoneResult | null>(null);
  const actionButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (result && !busy) actionButton.current?.focus();
  }, [result, busy]);
  const [shown, setShown] = useState(routines);
  const [reconfirm, setReconfirm] = useState(false);
  // While this dialog is open. Once it closes (another machine, a cover, the view gone), a save of
  // its still in flight starts no write, reads nothing more and says nothing: what already went
  // stays where it went.
  const open = useRef(true);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);
  const tz = zone === "auto" ? viewerZone() : zone;
  const willChange = (routine: Routine) => zoned(routine) && routine.schedule.tz !== tz;
  const changes = shown.filter(willChange);
  const skipping = changes.filter((each) => each.skipAction === "undo");
  const undoFirst = skipping.some((each) => !skipGuard(connection, each));
  const left = shown.filter((each) => !zoned(each));
  const settle = async (previous: ZoneResult) => {
    const { pending, changed: alreadyChanged, notes: existingNotes } = previous;
    const changed = [...alreadyChanged];
    const notes = [...existingNotes];
    const unresolved: ZoneResult["pending"] = [];
    for (const entry of pending) {
      if (!open.current) return;
      const { routine, schedule } = entry;
      try {
        const current = await bridge.invoke({
          type: "readRoutine",
          id: routine.id,
          // Where the writes went: the host refuses a read-back anywhere else.
          stamp,
        });
        if (current && sameSchedule(current.schedule, schedule)) changed.push(routine.name);
        else if (current?.schedule.tz && current.schedule.tz !== schedule.tz)
          notes.push(
            `${routine.name} still has ${zoneCity(current.schedule.tz)}. The change may still arrive.`,
          );
        else if (current)
          notes.push(
            `${who} lists a different schedule for ${routine.name}. The change may still arrive.`,
          );
        else notes.push(`${routine.name} is no longer on ${on}.`);
      } catch {
        unresolved.push(entry);
      }
      if (!open.current) return;
    }
    if (pending.length > unresolved.length)
      await bridge.invoke({ type: "refreshRoutines" }).catch(() => {});
    if (!open.current) return;
    onChecking(unresolved.length > 0);
    setBusy(false);
    if (notes.length || unresolved.length) setResult({ changed, notes, pending: unresolved });
    else {
      announce(
        `Changed the time zone of ${changed.length} routine${changed.length === 1 ? "" : "s"}`,
      );
      onClose();
    }
  };
  const save = async () => {
    setBusy(true);
    onChecking(true);
    let fresh: Routine[];
    let omitted: number;
    try {
      ({ routines: fresh, omitted } = await bridge.invoke({ type: "readBotRoutines", botId }));
    } catch (error) {
      if (!open.current) return;
      setResult({ changed: [], notes: [errorText(error)], pending: [] });
      onChecking(false);
      setBusy(false);
      return;
    }
    if (!open.current) return;
    // Changing only the listed ones would leave the bot's routines in two zones.
    if (omitted > 0) {
      setResult({
        changed: [],
        notes: [
          `${who} has ${omitted} more of ${botName}'s routines than Clawtrate can list, so nothing was changed.`,
        ],
        pending: [],
      });
      onChecking(false);
      setBusy(false);
      return;
    }
    const next = fresh.filter(willChange);
    // One changed since it was listed is checked again too: each write is held to the one shown.
    if (
      next.length !== changes.length ||
      next.some(
        (job) =>
          !changes.some(
            (each) =>
              each.id === job.id &&
              each.skipAt === job.skipAt &&
              each.skipAction === job.skipAction &&
              job.change === each.change,
          ),
      )
    ) {
      setShown(fresh);
      setReconfirm(true);
      onChecking(false);
      setBusy(false);
      return;
    }
    setReconfirm(false);
    const outcome: ZoneResult = { changed: [], notes: [], pending: [] };
    for (const routine of next) {
      if (!open.current) return;
      const original = fieldsOf(routine);
      const schedule = { ...original.schedule, tz };
      try {
        const answer = await bridge.invoke({
          type: "updateRoutine",
          id: routine.id,
          original,
          edit: { ...original, schedule },
          expected: { ...original, updatedAt: routine.updatedAt },
          ...skipGuard(connection, routine),
          stamp,
        });
        if (answer.status === "saved") outcome.changed.push(routine.name);
        else if (answer.status === "unknown") outcome.pending.push({ routine, schedule });
        else {
          const reason =
            answer.status === "refused"
              ? answer.error
              : answer.status === "conflict"
                ? "changed elsewhere"
                : answer.status === "deleted"
                  ? "the routine was deleted"
                  : answer.status === "not-sent" && answer.reason === "changed"
                    ? "the connection changed since this was opened, so nothing was sent"
                    : "nothing was sent";
          outcome.notes.push(`Couldn't change ${routine.name} (${reason}).`);
        }
      } catch {
        outcome.pending.push({ routine, schedule });
      }
    }
    if (!open.current) return;
    await settle(outcome);
  };
  const needsCheck = result && result.pending.length > 0;
  // Writes whose result never came are read back only where they went. Once the connection has
  // moved on, that read can't be made: their outcome stays unknown, and the person may leave.
  const here = sameStamp(stamp, gatewayStamp(connection));
  const unreachable = !!needsCheck && !here;
  const close = () => {
    if (busy || (needsCheck && !unreachable)) return;
    if (unreachable) onChecking(false);
    onClose();
  };
  return (
    <Dialog kind="settings" labelledBy="r-zone-title" onClose={close} testId="routines-zone-dialog">
      <div className="b-sheet r-dialog">
        <header className="b-head">
          <h2 id="r-zone-title" tabIndex={-1}>
            {botName}&apos;s routines&apos; time zone
          </h2>
        </header>
        <div className="b-body">
          {reconfirm && (
            <Note tone="warn" testId="zone-reconfirm">
              <p role="status">
                The list of routines to change has changed. Check the list and confirm again.
              </p>
            </Note>
          )}
          {result && (
            <Note tone="warn" testId="zone-failed">
              <p role="alert">
                {result.changed.length > 0 && `Changed ${result.changed.join(", ")}. `}
                {result.notes.join(" ")}
                {needsCheck &&
                  ` Couldn't confirm the time zone of ${result.pending.map(({ routine }) => routine.name).join(", ")}.`}
                {unreachable &&
                  " The connection changed since the change was sent, so Clawtrate can't check it here: whether it took effect is unknown."}
              </p>
            </Note>
          )}
          <div className="r-field">
            <label htmlFor="r-zone">Time zone</label>
            <Select
              label="Time zone"
              labelShown={false}
              field={{ id: "r-zone", "data-b-focus": "" }}
              value={zone}
              disabled={busy || !!result}
              choices={[
                { value: "auto", label: `Auto-detect (${zoneCity(viewerZone())})` },
                ...Intl.supportedValuesOf("timeZone").map((each) => ({
                  value: each,
                  label: `${zoneCity(each)} (${each})`,
                })),
              ]}
              onChoose={setZone}
            />
          </div>
          {skipping.length > 0 && (
            <p className="r-hint">
              {undoFirst
                ? "Undo the skips before changing the time zone of these routines."
                : "Changing the time zone clears any skips on these routines."}
            </p>
          )}
          <p className="r-hint">
            {changes.length > 0
              ? `Changes ${changes.map((each) => each.name).join(", ")}.`
              : "No routines would change to this time zone."}
            {left.length > 0 &&
              ` Leaves ${left.map((each) => each.name).join(", ")} as they are: their schedule has no time zone.`}
          </p>
        </div>
        <footer className="b-foot">
          <div className="b-actions">
            {unreachable && (
              <button
                type="button"
                className="button"
                data-variant="quiet"
                disabled={busy}
                onClick={close}
              >
                Close
              </button>
            )}
            {needsCheck ? (
              <button
                type="button"
                className="button"
                ref={actionButton}
                disabled={busy}
                onClick={() => {
                  setBusy(true);
                  void settle(result);
                }}
              >
                {busy ? "Checking…" : "Check now"}
              </button>
            ) : (
              <button
                type="button"
                className="button"
                data-variant="quiet"
                ref={actionButton}
                disabled={busy}
                onClick={close}
              >
                {result ? "Close" : "Cancel"}
              </button>
            )}
            {!result && (
              <button
                type="button"
                className="button"
                data-variant="primary"
                // Only on the gateway the dialog opened on, confirmed: its routines are named in the write.
                disabled={busy || changes.length === 0 || undoFirst || !here}
                onClick={() => void save()}
              >
                {busy ? "Saving…" : "Save"}
              </button>
            )}
          </div>
        </footer>
      </div>
    </Dialog>
  );
}
