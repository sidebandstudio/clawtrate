// Routines are the engine's check-ins (`checkins.list`, `checkin.*`): each one as a routine the
// screens read, its runs as routine runs. Every run goes to the bot as a message; on this engine a
// routine's run makes a task of its own, and nothing is delivered anywhere else.
import {
  changedFields,
  fieldsOf,
  gatewayStamp,
  MAX_CALENDAR_RUNS,
  MAX_ROUTINE_RUNS,
  MAX_ROUTINE_TEXT_CHARS,
  MAX_ROUTINES,
  sameStamp,
  savedAs,
  type GatewayStamp,
  type Routine,
  type RoutineFields,
  type RoutineRun,
  type RoutineSchedule,
  type TranscriptItem,
} from "@clawtrate/core";
import type { Message } from "@clawtrate/engine/wire";
import type { EngineClient } from "../client.ts";
import { OutcomeUnknownError } from "../errors.ts";
import { transcriptOf } from "../fold/transcript.ts";
import { EngineRefusal } from "../requests.ts";
import type { Handlers } from "../session.ts";
import { heldTo } from "./bots.ts";

/** What a routine's run does here: a task of its own each time. */
export const RUNS_IN_NEW_TASK = "Each run of a routine here starts a task of its own.";
/** Where a run's answer goes here: nowhere but its task. */
export const NOT_DELIVERED = "A routine here keeps its runs in its task; it doesn't send them on.";
const NO_SUCH_SCHEDULE = "This schedule can't be kept here.";
const GONE = "That check-in does not exist.";

// The engine's check-in, as its reads give it (`packages/engine/src/checkins/state.ts`).
type Schedule =
  | { kind: "once"; at: number }
  | { kind: "every"; ms: number; anchor: number }
  | { kind: "cron"; expression: string; timeZone: string };
interface CheckIn {
  id: string;
  botId: string;
  name: string;
  text: string;
  schedule: Schedule;
  target: "new-task" | "one-task";
  taskId: string | null;
  enabled: boolean;
  nextRunAt: number | null;
  lastRunAt: number | null;
  lastStatus: string | null;
  lastError: string | null;
}
interface CheckInRun {
  id: string;
  checkInId: string;
  firedAt: number;
  taskId: string | null;
  status: string;
  reason: string | null;
}
type Cursor = { at: number; id: string };
type Page<K extends string, T> = Record<K, T[]> & { next: Cursor | null };

const NO_FIELDS = { expr: null, tz: null, everyMs: null, at: null, name: null };

function scheduleOf(schedule: Schedule): RoutineSchedule {
  if (schedule.kind === "cron")
    return { ...NO_FIELDS, kind: "cron", expr: schedule.expression, tz: schedule.timeZone };
  if (schedule.kind === "every")
    return { ...NO_FIELDS, kind: "every", everyMs: schedule.ms, anchorMs: schedule.anchor };
  return { ...NO_FIELDS, kind: "at", at: new Date(schedule.at).toISOString() };
}

/** A routine's schedule as the engine keeps it; a cron with no zone runs in this computer's. */
function engineSchedule(schedule: RoutineSchedule, now: number): Schedule {
  const at = schedule.at === null ? NaN : Date.parse(schedule.at);
  if (schedule.kind === "cron" && schedule.expr !== null) {
    const timeZone = schedule.tz ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
    return { kind: "cron", expression: schedule.expr, timeZone };
  }
  if (schedule.kind === "every" && schedule.everyMs !== null)
    return { kind: "every", ms: schedule.everyMs, anchor: schedule.anchorMs ?? now };
  if (schedule.kind === "at" && !Number.isNaN(at)) return { kind: "once", at };
  throw new EngineRefusal(NO_SUCH_SCHEDULE);
}

const LAST: Record<string, Routine["lastStatus"]> = { sent: "ok", failed: "error" };
const lastOf = (status: string | null): Routine["lastStatus"] =>
  status === null ? null : (LAST[status] ?? "skipped");

export function routineOf(checkIn: CheckIn): Routine {
  const cut = checkIn.text.length > MAX_ROUTINE_TEXT_CHARS;
  const own = checkIn.target === "new-task";
  return {
    id: checkIn.id,
    botId: checkIn.botId,
    name: checkIn.name,
    enabled: checkIn.enabled,
    schedule: scheduleOf(checkIn.schedule),
    payload: "agentTurn",
    text: cut ? checkIn.text.slice(0, MAX_ROUTINE_TEXT_CHARS) : checkIn.text,
    textCut: cut,
    canRecreate: own,
    target: own ? "isolated" : "other",
    ...(!own && checkIn.taskId !== null ? { sharedSessionKey: checkIn.taskId } : {}),
    delivery: "none",
    deliveryChannel: null,
    nextRunAt: checkIn.nextRunAt,
    lastRunAt: checkIn.lastRunAt,
    lastStatus: lastOf(checkIn.lastStatus),
    lastError: checkIn.lastError,
    runningAt: null,
    deleteAfterRun: false,
    gated: false,
    updatedAt: null,
  };
}

const runOf = (run: CheckInRun): RoutineRun => ({
  jobId: run.checkInId,
  runId: run.id,
  runAt: run.firedAt,
  status: run.status === "sent" ? "ok" : run.status === "failed" ? "error" : "skipped",
  completion: null,
  error: run.reason,
  summary: null,
  durationMs: null,
  model: null,
  provider: null,
  inputTokens: null,
  outputTokens: null,
  totalTokens: null,
  sessionKey: run.taskId,
  manual: false,
});

/** One check-in whole; null once it is gone. */
async function readOne(client: EngineClient, id: string): Promise<CheckIn | null> {
  try {
    return (await client.read("checkin.get", { checkInId: id })) as CheckIn;
  } catch (error) {
    if (error instanceof EngineRefusal && error.reason === GONE) return null;
    throw error;
  }
}

/** Every check-in, or one bot's, as the list gives it: each text cut to a preview. */
async function listAll(client: EngineClient, botId?: string) {
  const listed: { id: string }[] = [];
  let after: Cursor | null = null;
  do {
    const page = (await client.read("checkins.list", {
      ...(botId === undefined ? {} : { botId }),
      limit: 200,
      ...(after === null ? {} : { after }),
    })) as Page<"checkIns", { id: string }>;
    listed.push(...page.checkIns);
    after = page.next;
  } while (after !== null);
  return listed;
}

/** The first `MAX_ROUTINES` of those listed, each read whole, and how many more there are. */
async function wholeOf(client: EngineClient, listed: readonly { id: string }[]) {
  const shown = listed.slice(0, MAX_ROUTINES);
  const whole = await Promise.all(shown.map((each) => readOne(client, each.id)));
  const routines = whole.filter((each) => each !== null).map(routineOf);
  return { routines, omitted: Math.max(0, listed.length - MAX_ROUTINES) };
}

const readAll = async (client: EngineClient, botId?: string) =>
  wholeOf(client, await listAll(client, botId));

/** A run's page, newest first. */
const runsPage = (client: EngineClient, id: string, after: Cursor | null, limit: number) =>
  client.read("checkin.runs", {
    checkInId: id,
    limit,
    ...(after === null ? {} : { after }),
  }) as Promise<Page<"runs", CheckInRun>>;

const listedOn = (client: EngineClient) => client.state.connection.hello;

/**
 * Reads the list into `state.routines`; a read asked for while one runs goes again after it. Each
 * check-in is read whole again only when the list changed since the last read on this connection.
 */
function lister(client: EngineClient) {
  let reading: Promise<void> | null = null;
  let again = false;
  let seen = "";
  const read = async (): Promise<void> => {
    const on = listedOn(client);
    if (client.state.routines.listedOn !== on)
      client.store.update((state) => ({
        ...state,
        routines: { ...state.routines, status: "loading" },
      }));
    try {
      const listed = await listAll(client);
      const now = `${on}\n${JSON.stringify(listed)}`;
      if (now === seen && client.state.routines.status === "loaded") return;
      const { routines, omitted } = await wholeOf(client, listed);
      if (listedOn(client) !== on) return;
      seen = now;
      client.store.update((state) => ({
        ...state,
        routines: {
          ...state.routines,
          status: "loaded",
          error: null,
          schedulerOn: true,
          routines,
          omitted,
          revision: state.routines.revision + 1,
          listedOn: on,
        },
      }));
    } catch (error) {
      if (listedOn(client) !== on) return;
      const words = error instanceof Error ? error.message : String(error);
      client.store.update((state) => ({
        ...state,
        routines: { ...state.routines, status: "error", error: words },
      }));
    }
  };
  return (): Promise<void> => {
    if (reading !== null) {
      again = true;
      return reading;
    }
    reading = read().finally(() => {
      reading = null;
      if (again) {
        again = false;
        void refresh(client);
      }
    });
    return reading;
  };
}
const listers = new WeakMap<EngineClient, () => Promise<void>>();
function refresh(client: EngineClient): Promise<void> {
  let list = listers.get(client);
  if (list === undefined) listers.set(client, (list = lister(client)));
  return list();
}

/**
 * Keeps `state.routines` read with each shell, which follows every change on the engine: a check-in
 * made, changed or run, here, on another device or by an import.
 */
export const keepRoutines = (client: EngineClient): (() => void) =>
  client.onShell(() => void refresh(client));

type NotSent = { status: "not-sent"; reason: "admin" | "offline" | "gateway" | "changed" };

/** Why a write is not sent: not connected, another engine or list than the screen's, or access. */
function notSent(
  client: EngineClient,
  stamp: GatewayStamp,
  need: "canAdmin" | "canWrite",
  listed?: number,
): NotSent | null {
  const { connection } = client.state;
  const reason =
    connection.status !== "connected"
      ? "offline"
      : !sameStamp(stamp, gatewayStamp(connection)) ||
          (listed !== undefined && listed !== connection.hello)
        ? "gateway"
        : connection[need]
          ? null
          : "admin";
  return reason === null ? null : { status: "not-sent", reason };
}

/** How a write that went ended when the engine didn't take it. */
function failed(error: unknown) {
  if (error instanceof OutcomeUnknownError)
    return { status: "unknown" as const, error: error.message };
  if (error instanceof EngineRefusal) return { status: "refused" as const, error: error.reason };
  return { status: "not-sent" as const, reason: "offline" as const };
}

/**
 * The engine's fields for those of `fields` named in `keys`: a target and a delivery are only ever
 * what the engine keeps.
 */
function checkInFields(fields: RoutineFields, keys: readonly (keyof RoutineFields)[]) {
  if (keys.includes("target") && fields.target !== "isolated")
    throw new EngineRefusal(RUNS_IN_NEW_TASK);
  if (keys.includes("delivery") && fields.delivery !== "none")
    throw new EngineRefusal(NOT_DELIVERED);
  return {
    ...(keys.includes("name") ? { name: fields.name } : {}),
    ...(keys.includes("text") ? { text: fields.text } : {}),
    ...(keys.includes("schedule") ? { schedule: engineSchedule(fields.schedule, Date.now()) } : {}),
  };
}
const EVERY_FIELD = ["name", "text", "schedule", "target", "delivery"] as const;

/** The routine as written, once the list is read again. */
async function saved(client: EngineClient, id: string) {
  await refresh(client);
  const now = await readOne(client, id);
  return now === null
    ? { status: "deleted" as const }
    : { status: "saved" as const, routine: routineOf(now) };
}

const sameFields = (a: RoutineFields, b: RoutineFields) => changedFields(a, b).length === 0;

/** A run page's cursor by where it starts, per client and routine, for `readRoutineRuns`. */
const cursors = new WeakMap<EngineClient, Map<string, Cursor>>();

export const ROUTINE_COMMANDS = {
  async refreshRoutines(_command, { client }) {
    await refresh(client);
  },
  async readBotRoutines(command, { client }) {
    return readAll(client, command.botId);
  },
  async readRoutine(command, { client }) {
    if (command.stamp !== undefined) heldTo(client, command.stamp);
    const checkIn = await readOne(client, command.id);
    return checkIn === null ? null : routineOf(checkIn);
  },
  async readRoutineRuns(command, { client }) {
    const byStart = cursors.get(client) ?? new Map<string, Cursor>();
    cursors.set(client, byStart);
    const after = command.offset === 0 ? null : byStart.get(`${command.id}\n${command.offset}`);
    if (after === undefined) throw new EngineRefusal("Read the newest runs first.");
    const page = await runsPage(client, command.id, after, MAX_ROUTINE_RUNS);
    if (page.next === null) return { runs: page.runs.map(runOf), nextOffset: null };
    const nextOffset = command.offset + page.runs.length;
    if (byStart.size >= 64) byStart.clear();
    byStart.set(`${command.id}\n${nextOffset}`, page.next);
    return { runs: page.runs.map(runOf), nextOffset };
  },
  // The engine reads runs a check-in at a time: each listed routine's, newest first, back to `from`.
  async readCalendarRuns(command, { client }) {
    const runs: RoutineRun[] = [];
    for (const routine of client.state.routines.routines) {
      let after: Cursor | null = null;
      do {
        const page = await runsPage(client, routine.id, after, 200);
        for (const run of page.runs) {
          if (run.firedAt >= command.from && run.firedAt < command.to) runs.push(runOf(run));
          if (runs.length >= MAX_CALENDAR_RUNS) return { runs, partial: true };
        }
        const oldest = page.runs.at(-1);
        after = oldest !== undefined && oldest.firedAt >= command.from ? page.next : null;
      } while (after !== null);
    }
    return { runs, partial: false };
  },
  // A run's task, read while it is followed: the routine's message there and what came after it.
  async readRunConversation(command, { client }) {
    const taskId = command.sessionKey;
    if (taskId === null) return { status: "none", reason: "no-session", error: null };
    client.follow(taskId);
    try {
      const record = await new Promise<NonNullable<ReturnType<EngineClient["record"]>>>(
        (resolve) => {
          const check = () => {
            const found = client.record(taskId);
            if (found === undefined) return;
            stop();
            resolve(found);
          };
          const stop = client.store.subscribe(check);
          check();
        },
      );
      const messages = record.messages;
      const at = messages.findIndex((each: Message) => each.checkInId === command.id);
      const asked = messages[at];
      if (asked === undefined) return { status: "none", reason: "not-kept", error: null };
      const rest = messages.slice(at + 1);
      const end = rest.findIndex((each) => each.checkInId === command.id);
      const shown = { ...record, messages: end < 0 ? rest : rest.slice(0, end) };
      const items: TranscriptItem[] = transcriptOf(taskId, shown, null).items;
      return { status: "kept", message: asked.text, messageCut: false, items, omitted: 0 };
    } finally {
      client.unfollow(taskId);
    }
  },

  async createRoutine(command, { client }) {
    const held = notSent(client, command.stamp, "canAdmin");
    if (held !== null) return held;
    try {
      const fields = checkInFields(command.input, EVERY_FIELD);
      const { made } = await client.command("checkin.create", {
        botId: command.input.botId,
        ...fields,
      });
      return await saved(client, made[0]!);
    } catch (error) {
      return failed(error);
    }
  },
  // The engine keeps no draft's key: a create in doubt is the routine that reads as its fields.
  async checkRoutineCreate(command, { client }) {
    heldTo(client, command.stamp);
    const { input } = command;
    const asKept = { ...input, schedule: scheduleOf(engineSchedule(input.schedule, 0)) };
    const { routines } = await readAll(client);
    const routine = routines.findLast((each) => sameFields(fieldsOf(each), asKept));
    return routine === undefined ? { status: "missing" } : { status: "matches", routine };
  },
  async checkRoutineUpdate(command, { client }) {
    heldTo(client, command.stamp);
    const checkIn = await readOne(client, command.id);
    if (checkIn === null) return { status: "missing" };
    const { original, edit, expected } = command;
    return savedAs(routineOf(checkIn), checkIn.text, { original, edit, expected });
  },
  // Only what differs from what the editor opened with is written, and only while the routine
  // still reads as it did then.
  async updateRoutine(command, { client }) {
    const held = notSent(client, command.stamp, "canAdmin");
    if (held !== null) return held;
    try {
      const current = await readOne(client, command.id);
      if (current === null) return { status: "deleted" };
      const routine = routineOf(current);
      if (!sameFields(fieldsOf(routine), command.expected))
        return { status: "conflict", current: routine };
      const payload = checkInFields(command.edit, changedFields(command.original, command.edit));
      if (Object.keys(payload).length > 0)
        await client.command("checkin.update", { checkInId: command.id, ...payload });
      return await saved(client, command.id);
    } catch (error) {
      return failed(error);
    }
  },
  async setRoutineEnabled(command, { client }) {
    const held = notSent(client, command.stamp, "canAdmin", command.listedOn);
    if (held !== null) return held;
    try {
      const kind = command.enabled ? "checkin.enable" : "checkin.disable";
      await client.command(kind, { checkInId: command.id });
      return await saved(client, command.id);
    } catch (error) {
      return failed(error);
    }
  },
  async runRoutineNow(command, { client }) {
    const held = notSent(client, command.stamp, "canWrite", command.listedOn);
    if (held !== null) return held;
    try {
      await client.command("checkin.run", { checkInId: command.id });
      await refresh(client);
      return { status: "started", runId: null };
    } catch (error) {
      return failed(error);
    }
  },
  async removeRoutine(command, { client }) {
    const held = notSent(client, command.stamp, "canAdmin", command.listedOn);
    if (held !== null) return held;
    try {
      await client.command("checkin.remove", { checkInId: command.id });
      client.store.update((state) => ({
        ...state,
        routines: {
          ...state.routines,
          routines: state.routines.routines.filter((each) => each.id !== command.id),
          revision: state.routines.revision + 1,
          removed: { id: command.id, ranOnce: false, runAt: null },
        },
      }));
      return { status: "removed" };
    } catch (error) {
      return failed(error);
    }
  },
} satisfies Handlers;
