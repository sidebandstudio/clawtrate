// Run now of a routine, on its page under Routines and on its failed run's card in the chat: the
// one start sent, and what Routines says of it.

import type { Routine, RoutineRunNow } from "@clawtrate/core";
import { useEffect, useRef, useState } from "react";
import { AccessibilityInfo } from "react-native";
import {
  notSentNote,
  runNoteWords,
  type RunNote,
} from "../../../packages/ui/src/routines/refusals.ts";
import { running as runsNow } from "../../../packages/ui/src/routines/runnable.ts";
import { canActOnRoutine, type RoutineActionTarget } from "./presentation/routines.ts";
import { useRuntime } from "./runtime.ts";

type Note = RunNote | { status: "queued"; lastRunAt: number | null };

export function useRunNow(
  /** Undefined once the routine isn't listed. */
  routine: Routine | undefined,
  target: RoutineActionTarget | null,
  covered: boolean,
  /** The connection the page was drawn on, or null once the routine is gone. */
  connection: string | null,
  refreshHistory?: () => void,
) {
  const { client, send, redact } = useRuntime();
  // A note belongs to the connection it was asked on: a late answer from another one never shows.
  const [kept, setKept] = useState<{ on: string; note: Note } | null>(null);
  const note = kept && kept.on === connection ? kept.note : null;
  const setNote = (value: Note | null) => {
    if (connection !== null) setKept(value && { on: connection, note: value });
  };
  // The connection a start is in flight on: one from an earlier connection never holds Run now.
  const sending = useRef<string | null>(null);
  const running = routine !== undefined && runsNow(routine);
  const paused = routine?.enabled === false;
  // Events may reach the phone before the queue acknowledgement, even for a finished run.
  if (note?.status === "queued" && (running || routine?.lastRunAt !== note.lastRunAt))
    setNote(null);
  useEffect(() => {
    if (note?.status !== "already") return;
    const timer = setTimeout(() => setKept(null), 4000);
    return () => clearTimeout(timer);
  }, [note]);

  /** Resolves true once the engine started a run. */
  const start = async () => {
    if (sending.current === connection || !target || !canActOnRoutine(target, client.store.get()))
      return false;
    const on = connection;
    sending.current = on;
    setNote({ status: "starting" });
    let result: RoutineRunNow;
    try {
      result = await send({
        type: "runRoutineNow",
        id: target.id,
        stamp: target.stamp,
        listedOn: target.listedOn,
      });
    } catch (error) {
      result = { status: "unknown", error: error instanceof Error ? error.message : String(error) };
    }
    // A retry can have waited only for a list read begun before the press. Wait for the
    // following read before a stale skip can offer another start under a new command id.
    if (result.status === "started" && result.retried && sending.current === on)
      await send({ type: "refreshRoutines" }).catch(() => {});
    // A start on a newer connection holds Run now and its note; this answer is no longer asked for.
    if (sending.current !== on) return false;
    sending.current = null;
    switch (result.status) {
      case "started":
        if (result.retried) {
          setNote(null);
          refreshHistory?.();
          return true;
        }
        setNote({ status: "queued", lastRunAt: routine?.lastRunAt ?? null });
        return true;
      case "already-running":
        setNote({ status: "already" });
        break;
      case "unknown":
        setNote({ status: "unknown", error: redact(result.error) });
        break;
      case "not-sent":
      case "refused":
        setNote({
          status: "failed",
          error: result.status === "not-sent" ? notSentNote(result.reason) : redact(result.error),
        });
    }
    return false;
  };

  const starting = note?.status === "starting";
  const runLine =
    running && target ? (paused ? "Running once. It stays paused." : "Running…") : null;
  const message =
    note?.status === "queued"
      ? "Queued"
      : note && !(starting && runLine)
        ? runNoteWords(note, paused)
        : null;
  const spoken = message ?? runLine;
  useEffect(() => {
    if (spoken && !covered)
      AccessibilityInfo.announceForAccessibilityWithOptions(spoken, { queue: true });
  }, [spoken, covered]);
  return {
    start,
    starting,
    pending: running || note?.status === "queued",
    label: starting ? "Starting…" : paused ? "Run once now" : "Run now",
    line: runLine,
    message,
    failed: note?.status === "failed",
  };
}
