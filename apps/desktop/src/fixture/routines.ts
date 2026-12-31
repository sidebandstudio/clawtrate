// The fixture's routines (docs/design/automation.md): scheduled jobs across
// the sample bots, their runs, and a run's conversation, answered as the
// engine answers the routine commands. Every name, instruction and result is
// made up. Times are from the fixture's clock; next runs follow each schedule.
//
// Address parameters (without one, the gateway has no routines):
//   routines=on|empty|error|loading|running|scheduler-off|many|truncated
//     no routines, a failed read, still loading, Morning digest running now,
//     the gateway's scheduler off, Morning digest with 27 recorded runs, or
//     more routines than the client keeps, one of them a bot's it does not hold,
//     and one of Pip's found by id, by Pip's own read or by a search
//   routinehold=<id>   a routine's read, runs and conversations wait for releaseRoutineReads()
//   routinefail=<id>   a routine's read, runs and conversations fail
//   olderruns=fail     a routine's first read of older runs fails; reading it again answers
//   botomitted=<n>     a bot's own routine read counts n more it did not list
//   unreadruns=<n>     nobody opened Morning digest's last n runs, until it is kept
//   routinefiles=on|lost   an engine that keeps a routine's files: every chat holds one Delivery.xlsx
//                      and two Plan.pdf, and Morning digest keeps notes.csv, or lost it
//   routinefiles=backup|backup-lost   Nightly backup check keeps one with a long name and Sizes.csv,
//                      or lost Sizes.csv
//   old=<n>            each routine's old runs left n chats, which can be settled at once
//   calendar=fail|partial   the calendar's read fails, or says it is partial
// With `access=admin` (accounts.ts) the routines can be changed, and:
//   save=refused|noanswer|conflict|changed   how the next save ends; `noanswer`
//                                    then finds it saved on "Check now", and
//                                    `changed` finds a new routine landed and
//                                    changed elsewhere since
//   pause=fail, run=already|fail, delete=fail   how those end

// The module, not the package: the package brings the DOM, which the node-typed tests lack.
import { zonedTime } from "../../../../packages/ui/src/routines/schedule.ts";
import { nextBriefAt, routineBlocked } from "./briefs.ts";
import {
  changedFields,
  gatewayStamp,
  isRoutineRunGuard,
  MAX_ENGINE_ROUTINE_TEXT_BYTES,
  sameStamp,
  savedAs,
  sha256Hex,
  utf8Bytes,
  utf8Length,
  withoutRoutineFiles,
  withRoutineFiles,
  type GatewayStamp,
} from "@clawtrate/core";
import type {
  BridgeCommand,
  ClawtrateState,
  NewRoutine,
  OutgoingAttachmentInfo,
  Routine,
  RoutineChatFile,
  RoutineFields,
  RoutineFile,
  RoutineFilesNamed,
  RoutineRun,
  RoutineSchedule,
  RoutineWhole,
  RoutinesState,
  RunConversation,
} from "@clawtrate/core";

export type RoutineParams = {
  state:
    | "none"
    | "ready"
    | "empty"
    | "error"
    | "loading"
    | "running"
    | "scheduler-off"
    | "many"
    | "truncated";
  hold?: string | null;
  fail?: string | null;
  olderFail?: boolean;
  calendar?: "fail" | "partial" | null;
  history?: "fail" | null;
  save?: "refused" | "noanswer" | "conflict" | "changed" | null;
  pause?: "fail" | null;
  run?: "already" | "fail" | "held" | null;
  /** `keep`: as the engine does, a deleted routine is kept for Undo (`restoreRoutine`). */
  /** `fail`, refused with a reason; `silent`, unsettled with none; `keep`, put back on Undo. */
  remove?: "fail" | "silent" | "keep" | null;
  /** Undo of a delete: `gone`, purged meanwhile; `unknown`, an engine that doesn't know it. */
  restore?: "gone" | "unknown" | null;
  botOmitted?: number;
  /** How many chats each routine's old runs left, on an engine that can settle them at once. */
  old?: number;
  /** How many of Morning digest's last runs nobody opened, on an engine that can tell. */
  unreadRuns?: number;
  /** An engine that keeps a routine's files; `lost`: Morning digest's is gone. `backup`: see above. */
  files?: "on" | "lost" | "backup" | "backup-lost" | null;
};

const oneOf = <T extends string>(value: string | null, options: readonly T[]): T | null =>
  options.includes(value as T) ? (value as T) : null;

export function routineParams(params: URLSearchParams): RoutineParams {
  const state = params.get("routines");
  const calendar = params.get("calendar");
  return {
    state:
      state === "empty" ||
      state === "error" ||
      state === "loading" ||
      state === "running" ||
      state === "scheduler-off" ||
      state === "many" ||
      state === "truncated"
        ? state
        : state === "on"
          ? "ready"
          : "none",
    hold: params.get("routinehold"),
    fail: params.get("routinefail"),
    olderFail: params.get("olderruns") === "fail",
    calendar: calendar === "fail" || calendar === "partial" ? calendar : null,
    history: oneOf(params.get("history"), ["fail"] as const),
    save: oneOf(params.get("save"), ["refused", "noanswer", "conflict", "changed"] as const),
    pause: oneOf(params.get("pause"), ["fail"] as const),
    run: oneOf(params.get("run"), ["already", "fail", "held"] as const),
    remove: oneOf(params.get("delete"), ["fail", "silent", "keep"] as const),
    restore: oneOf(params.get("restore"), ["gone", "unknown"] as const),
    botOmitted: Number(params.get("botomitted")) || 0,
    old: Number(params.get("old")) || 0,
    unreadRuns: Number(params.get("unreadruns")) || 0,
    files: oneOf(params.get("routinefiles"), ["on", "lost", "backup", "backup-lost"] as const),
  };
}

const held: Array<() => void> = [];

/** Answer every held read (`routinehold`). */
export function releaseRoutineReads(): void {
  for (const release of held.splice(0)) release();
}

const NY = "America/New_York";
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const schedule = (over: Partial<RoutineSchedule>): RoutineSchedule => ({
  kind: "cron",
  expr: null,
  tz: null,
  everyMs: null,
  at: null,
  name: null,
  ...over,
});

const base = (
  over: Partial<RoutineWhole> & Pick<Routine, "id" | "botId" | "name">,
): RoutineWhole => ({
  enabled: true,
  schedule: schedule({}),
  payload: "agentTurn",
  text: "",
  textCut: false,
  canRecreate: true,
  target: "isolated",
  delivery: "none",
  deliveryChannel: null,
  nextRunAt: null,
  lastRunAt: null,
  lastEndedAt: null,
  lastStatus: null,
  lastError: null,
  runningAt: null,
  deleteAfterRun: false,
  gated: false,
  updatedAt: null,
  ...over,
});

/** The wall-clock day of `now` in `tz`, `days` later, at `hour:minute` there. */
function at(now: number, tz: string, days: number, hour: number, minute = 0): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    year: "numeric",
    month: "numeric",
    day: "numeric",
  })
    .formatToParts(now + days * DAY)
    .map((part) => Number(part.value) || 0)
    .filter((value) => value > 0);
  const [month, day, year] = parts as [number, number, number];
  return zonedTime(year, month, day, hour, minute, tz);
}

/** The first day after `now`, within five weeks, whose `hour:minute` in `tz` passes `keep`. */
function nextDay(
  now: number,
  tz: string,
  hour: number,
  keep: (weekday: string, day: number) => boolean,
): number {
  for (let days = 0; days < 36; days += 1) {
    const time = at(now, tz, days, hour);
    const weekday = new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short" }).format(
      time,
    );
    const day = Number(
      new Intl.DateTimeFormat("en-US", { timeZone: tz, day: "numeric" }).format(time),
    );
    if (time > now && keep(weekday, day)) return time;
  }
  return now + DAY;
}

/** The next weekday at 8:00 AM in New York after `now`. */
function nextWeekday8(now: number): number {
  for (let days = 0; days < 8; days += 1) {
    const time = at(now, NY, days, 8);
    const weekday = new Intl.DateTimeFormat("en-US", { timeZone: NY, weekday: "short" }).format(
      time,
    );
    if (time > now && weekday !== "Sat" && weekday !== "Sun") return time;
  }
  return now + DAY;
}

function nextAt(now: number, tz: string, hour: number, minute = 0): number {
  const today = at(now, tz, 0, hour, minute);
  return today > now ? today : at(now, tz, 1, hour, minute);
}

export const DIGEST = "routine-digest";

/** Routines past those the client keeps (`routines=truncated`), found by id, by their bot or in search. */
export function unkeptRoutines(now: number): Routine[] {
  return [
    base({
      id: "routine-trail",
      botId: "pip",
      name: "Trail conditions",
      schedule: schedule({ expr: "0 18 * * 5", tz: NY }),
      text: "Check the trail conditions for the weekend.",
      nextRunAt: nextDay(now, NY, 18, (weekday) => weekday === "Fri"),
    }),
    // Quartermaster's only routine: no routine in the kept list is its.
    base({
      id: "routine-stores",
      botId: "quartermaster",
      name: "Stores count",
      schedule: schedule({ expr: "0 9 * * 1", tz: NY }),
      text: "Count what the stores hold.",
      nextRunAt: nextDay(now, NY, 9, (weekday) => weekday === "Mon"),
    }),
  ];
}

const digestFile = (lost: boolean): RoutineFile => ({
  id: "file-notes",
  name: "notes.csv",
  type: "text/csv",
  size: 14_200,
  ...(lost ? { lost: true as const } : {}),
});

/** What Nightly backup check keeps with `routinefiles=backup`; with `backup-lost`, the second is gone. */
const backupFiles = (lost: boolean): RoutineFile[] => [
  {
    id: "file-checklist",
    name: `${"Overnight-backup-checklist-for-the-media-box-and-the-two-drives-in-the-garden-studio-".repeat(2)}final.xlsx`,
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    size: 48_000,
  },
  {
    ...{ id: "file-sizes", name: "Sizes.csv", type: "text/csv", size: 3_100 },
    ...(lost && { lost: true as const }),
  },
];
/** The files a routine keeps as the fixture opens. */
const firstFiles = ({ files }: RoutineParams): [id: string, files: RoutineFile[]][] =>
  files === "backup" || files === "backup-lost"
    ? [["routine-backup", backupFiles(files === "backup-lost")]]
    : files
      ? [[DIGEST, [digestFile(files === "lost")]]]
      : [];

/** What every chat holds with `routinefiles`, as the engine names them in an instruction. */
function chatFilesNamed(now: number, text: string): RoutineFilesNamed {
  const file = (id: string, name: string, size: number, minutes: number): RoutineChatFile => ({
    ...{ id, name, type: "application/octet-stream", size, at: now - minutes * MINUTE },
    by: minutes > 60 ? "person" : "bot",
  });
  const plans = [
    file("file-plan-2", "Plan.pdf", 82_000, 20),
    file("file-plan-1", "Plan.pdf", 91_000, 180),
  ];
  // One from a chat that read Gmail, for a bot on a model that can't have it.
  const held = text.includes("Invoice.pdf");
  return {
    uses: [
      ...(text.includes("Delivery.xlsx")
        ? [file("file-delivery", "Delivery.xlsx", 23_400, 90)]
        : []),
      ...(held ? [file("file-invoice", "Invoice.pdf", 48_000, 20)] : []),
    ],
    ...(held && {
      held: {
        why: "This bot may have seen your Gmail, so it can't run on Free One. Choose another model.",
        files: ["file-invoice"],
      },
    }),
    choose: text.includes("Plan.pdf") ? [{ name: "Plan.pdf", files: plans }] : [],
  };
}

export function fixtureRoutineList(now: number, params: RoutineParams): Routine[] {
  const lastDigest = at(now, NY, now > at(now, NY, 0, 8) ? 0 : -1, 8);
  const files = new Map(firstFiles(params));
  // A bot past the 32 the client holds: its routine is listed under its id.
  const absent =
    params.state === "truncated"
      ? [
          base({
            id: "routine-ledger",
            botId: "ledger",
            name: "Ledger export",
            schedule: schedule({ expr: "0 6 * * *", tz: NY }),
            text: "Export yesterday's ledger.",
            nextRunAt: nextAt(now, NY, 6),
          }),
        ]
      : [];
  return [
    ...absent,
    base({
      id: DIGEST,
      botId: "marlow",
      name: "Morning digest",
      schedule: schedule({ expr: "0 8 * * 1-5", tz: NY }),
      text: "Summarise the notes I added yesterday, and list anything I need to answer today.",
      nextRunAt: nextWeekday8(now),
      lastRunAt: lastDigest,
      // As long as its run took (`run`).
      lastEndedAt: lastDigest + 2_600,
      lastStatus: "ok",
      runningAt: params.state === "running" ? now - 2 * MINUTE : null,
    }),
    base({
      id: "routine-draft",
      botId: "marlow",
      name: "Send the draft to Sam",
      schedule: schedule({ kind: "at", at: new Date(at(now, NY, 2, 9)).toISOString(), tz: NY }),
      text: "Send Sam the final draft of the newsletter intro.",
      nextRunAt: at(now, NY, 2, 9),
      deleteAfterRun: true,
    }),
    base({
      id: "routine-disk",
      botId: "otto",
      name: "Disk space watch",
      schedule: schedule({ kind: "every", everyMs: 30 * MINUTE }),
      text: "Check free space on the media box and say so only if it is under 10%.",
      nextRunAt: now + 12 * MINUTE,
      lastRunAt: now - 18 * MINUTE,
      lastStatus: "skipped",
    }),
    base({
      id: "routine-backup",
      botId: "otto",
      name: "Nightly backup check",
      schedule: schedule({ expr: "30 3 * * *", tz: NY }),
      text: "Check last night's backup finished and that its size is in line with the week before.",
      nextRunAt: nextAt(now, NY, 3, 30),
      lastRunAt: at(now, NY, 0, 3, 30) < now ? at(now, NY, 0, 3, 30) : at(now, NY, -1, 3, 30),
      lastStatus: "error",
      lastError: "The model didn't answer within 120 seconds.",
    }),
    base({
      id: "routine-cert",
      botId: "otto",
      name: "Certificate renewal",
      // No zone: it runs in the gateway's own.
      schedule: schedule({ expr: "0 9 1 * *" }),
      text: "Renew the home server's certificate if it expires within 30 days.",
      nextRunAt: nextDay(now, "Europe/Berlin", 9, (_, day) => day === 1),
      lastRunAt: now - 18 * DAY,
      lastStatus: "ok",
    }),
    base({
      id: "routine-week",
      botId: "pip",
      name: "Plan the week",
      schedule: schedule({ expr: "0 17 * * 0", tz: "Europe/London" }),
      text: "Plan next week's dinners from what is in the fridge and the calendar.",
      // Bound to the conversation it was made in; its runs record that key.
      target: "other",
      sharedSessionKey: "agent:pip:week",
      nextRunAt: nextDay(now, "Europe/London", 17, (weekday) => weekday === "Sun"),
      lastRunAt: now - 3 * DAY,
      lastStatus: "ok",
    }),
    base({
      id: "routine-inbox",
      botId: "pip",
      name: "Inbox tidy-up",
      enabled: false,
      schedule: schedule({ expr: "0 16 * * 5", tz: NY }),
      text: "Archive newsletters older than a week.",
      lastRunAt: now - 6 * DAY,
      lastStatus: "ok",
    }),
    base({
      id: "routine-stretch",
      botId: "clawtrate-main-bot",
      name: "Stretch break",
      schedule: schedule({ kind: "every", everyMs: 2 * HOUR }),
      payload: "systemEvent",
      canRecreate: false,
      target: "main",
      text: "Time to stand up and stretch.",
      delivery: "announce",
      nextRunAt: now + 40 * MINUTE,
      lastRunAt: now - 80 * MINUTE,
      lastStatus: "ok",
    }),
  ].map((each) => withoutRoutineFiles(withRoutineFiles(each, files.get(each.id))));
}

export function fixtureRoutines(now: number, params: RoutineParams): RoutinesState {
  if (params.state === "loading")
    return {
      status: "loading",
      error: null,
      schedulerOn: null,
      routines: [],
      omitted: 0,
      revision: 0,
      removed: null,
      listedOn: 0,
    };
  if (params.state === "error")
    return {
      status: "error",
      error: "The gateway didn't answer in time.",
      schedulerOn: null,
      routines: [],
      omitted: 0,
      revision: 0,
      removed: null,
      listedOn: 0,
    };
  return {
    status: "loaded",
    error: null,
    schedulerOn: params.state !== "scheduler-off",
    routines:
      params.state === "empty" || params.state === "none" ? [] : fixtureRoutineList(now, params),
    omitted: params.state === "truncated" ? 12 : 0,
    revision: 0,
    removed: null,
    listedOn: 0,
  };
}

const run = (
  routine: Routine,
  runAt: number,
  over: Partial<RoutineRun> = {},
  // What names the run in its own session key; the gateway uses the run's session id.
  session: string | number = runAt,
): RoutineRun => ({
  jobId: routine.id,
  runId: `run-${routine.id}-${runAt}`,
  runAt,
  status: "ok",
  completion: "succeeded",
  error: null,
  summary: "Three notes from yesterday. The draft for Sam is ready to send.",
  durationMs: 2_600,
  model: "dev-1",
  provider: "scripted",
  inputTokens: 120,
  outputTokens: 80,
  totalTokens: 200,
  // A session-bound routine's runs record the conversation they ran in; isolated
  // and current ones record the run's own key (observed on OpenClaw 2026.10.6),
  // and a main target records none.
  sessionKey:
    routine.target === "main"
      ? null
      : (routine.sharedSessionKey ?? `agent:${routine.botId}:cron:${routine.id}:run:${session}`),
  manual: false,
  ...over,
});

/** Every run the fixture's gateway recorded for a routine, newest first; more than 20 with `routines=many`. */
export function fixtureRuns(routine: Routine, now: number, params: RoutineParams): RoutineRun[] {
  if (routine.lastRunAt === null) return [];
  if (routine.target === "main")
    return [
      run(routine, routine.lastRunAt, {
        summary: routine.text,
        model: null,
        provider: null,
        inputTokens: null,
        outputTokens: null,
        totalTokens: null,
        durationMs: 1_090,
      }),
    ];
  const count = params.state === "many" ? 27 : routine.id === DIGEST ? 6 : 3;
  // A cron schedule naming one weekday runs weekly; the others here run daily.
  const step =
    routine.schedule.kind === "every"
      ? routine.schedule.everyMs!
      : /\s\d$/u.test(routine.schedule.expr ?? "")
        ? 7 * DAY
        : DAY;
  return Array.from({ length: count }, (_, index) => {
    const runAt = routine.lastRunAt! - index * step;
    if (routine.id === DIGEST && index === 1)
      return run(routine, runAt - 3 * HOUR - 20 * MINUTE, {
        manual: true,
        runId: `manual:${routine.id}:${runAt}:1`,
        durationMs: 3_100,
        totalTokens: 214,
      });
    if (routine.id === DIGEST && index === 2)
      return run(routine, runAt, {
        status: "error",
        completion: "failed",
        error: "Channel is required (no configured channels detected).",
      });
    if (routine.id === DIGEST && index === 3)
      return run(routine, runAt, { status: "skipped", summary: null, totalTokens: null });
    if (routine.lastStatus === "error" && index === 0)
      return run(routine, runAt, {
        status: "error",
        completion: "failed",
        error: routine.lastError,
        summary: null,
      });
    if (routine.lastStatus === "skipped" && index === 0)
      return run(routine, runAt, { status: "skipped", summary: null, totalTokens: null });
    return run(routine, runAt);
  });
}

/** A run's conversation, given the instruction it ran with when the gateway kept it. */
function conversation(ran: RoutineRun | undefined, text: string | undefined): RunConversation {
  if (!ran || text === undefined)
    return {
      status: "none",
      reason: "not-kept",
      error: "The recorded cron transcript is unavailable. Refresh the run and try again.",
    };
  return {
    status: "kept",
    message: `${text}\nCurrent time: Monday, November 16th, 2026 - 8:00 AM (America/New_York)\n\nThis is an unattended scheduled run. Nobody is present to clarify or approve, so complete the task with what you have.`,
    messageCut: false,
    items: [
      {
        id: "convo-1",
        role: "assistant",
        timestamp: ran.runAt + 900,
        model: "dev-1",
        blocks: [
          { kind: "reasoning", text: "First I should read yesterday's notes." },
          {
            kind: "tool-call",
            callId: "call-1",
            name: "read",
            argumentsText: '{\n  "path": "notes/yesterday.md"\n}',
            result: { isError: false, text: "Three notes." },
          },
        ],
      },
      {
        id: "convo-2",
        role: "assistant",
        timestamp: ran.runAt + 2_400,
        model: "dev-1",
        blocks: [
          {
            kind: "text",
            text: "Three notes from yesterday. The draft for Sam is ready to send. Two emails need an answer today: the venue's question about numbers and the printer's quote.",
          },
        ],
      },
    ],
    omitted: 0,
  };
}

// As `cron.update`'s patch: only the fields edited from the original, so another edit stays.
const applied = (
  routine: RoutineWhole,
  original: RoutineFields,
  edit: RoutineFields,
): RoutineWhole => {
  const changed = changedFields(original, edit);
  return {
    ...withRoutineFiles(routine, changed.includes("files") ? edit.files : routine.files),
    ...Object.fromEntries(changed.filter((key) => key !== "files").map((key) => [key, edit[key]])),
    updatedAt: Date.now(),
  };
};

const createdId = (key: string) => `routine-${key}`;

/** One bridge's routines outside the shared list, including creates awaiting a refresh. */
export function outsideList(now: number, params: RoutineParams) {
  return {
    samples: params.state === "truncated" ? unkeptRoutines(now) : [],
    pending: [] as Routine[],
  };
}

// As for the engine's reviewed run, bind the work, its destination and its last run that wasn't skipped.
function runGuard(row: RoutineWhole) {
  if (row.textCut || row.cantReword || utf8Length(row.text) > MAX_ENGINE_ROUTINE_TEXT_BYTES)
    return undefined;
  const work = [
    ...[row.id, row.botId, row.name, row.text, row.schedule, row.payload],
    ...[row.target, row.sharedSessionKey, row.delivery, row.deliveryChannel],
    ...[row.purpose, row.reads, row.deliver, row.madeBy],
    row.files?.map((file) => [file.id, file.lost]),
    row.lastStatus === "skipped" ? null : row.lastRunAt,
  ];
  return sha256Hex(utf8Bytes(JSON.stringify(work)));
}

/** One fixture bridge's answers to the routine commands, or undefined for any other command. */
export function routineCommands(
  now: number,
  params: RoutineParams,
  outside = outsideList(now, params),
  /** A file the window handed over (`attach`). */
  attached?: (id: string) => OutgoingAttachmentInfo,
) {
  /** Creates in doubt whose write has not landed yet, by draft key. */
  const drafts = new Map<string, RoutineWhole>();
  /** The files each routine keeps: the state says only their ids. */
  const files = new Map(firstFiles(params));
  /**
   * Each routine's recorded runs, newest first, as first read. A run record is
   * a fact: a later edit or Run now adds to it and never rebuilds it from the
   * routine as it is now.
   */
  const recorded = new Map<string, RoutineRun[]>();
  /** The instruction given to each run whose conversation the gateway keeps, by run id. */
  const transcripts = new Map<RoutineRun["runId"], string>();
  /** Of the chats old runs left, those settled here. */
  const settled = new Set<string>();
  let unreadRuns = params.unreadRuns ?? 0;
  let olderFail = params.olderFail === true;
  /** Manual runs started here: the `<n>` of the gateway's `manual:<id>:<ms>:<n>`. */
  let manualRuns = 0;
  let changes = 0;
  const revised = (routine: RoutineWhole): RoutineWhole =>
    routine.purpose === "brief" ? { ...routine, change: `revision-${++changes}` } : routine;
  /** Each id's removals: a removed routine's run never lands on one made again with its id. */
  const removals = new Map<string, number>();
  /** With `delete=keep`, each deleted routine with its runs and its place, for Undo. */
  const deleted = new Map<
    string,
    { routine: Routine; runs: RoutineRun[]; at: number; change?: string }
  >();
  const runsOf = (routine: Routine) => {
    let runs = recorded.get(routine.id);
    if (!runs) {
      recorded.set(routine.id, (runs = fixtureRuns(routine, now, params)));
      // Of the seeded runs, only the newest one's conversation is within the gateway's retention.
      if (runs[0]) transcripts.set(runs[0].runId, routine.text);
    }
    return runs;
  };
  return (
    command: BridgeCommand,
    get: () => ClawtrateState,
    set: (state: ClawtrateState) => void,
  ): Promise<unknown> | undefined => {
    const { connection } = get();
    const reviewed = command.type === "runRoutineNow" && "runGuard" in command;
    if (
      (connection.briefs || reviewed) &&
      (command.type === "setRoutineEnabled" ||
        command.type === "runRoutineNow" ||
        command.type === "removeRoutine" ||
        command.type === "restoreRoutine" ||
        command.type === "updateRoutine")
    ) {
      const blocked = routineBlocked(connection, command);
      if (blocked) return Promise.resolve(blocked);
      if (
        command.type === "removeRoutine" &&
        command.ifChange !== undefined &&
        !connection.routineGuards
      )
        return Promise.resolve({ status: "not-sent", reason: "changed" });
    }
    // The sample list stands in for routines the list omitted, never for one removed here.
    const find = (id: string) =>
      [
        ...get().routines.routines,
        ...(removals.has(id) ? [] : fixtureRoutineList(now, params)),
      ].find((each) => each.id === id);
    // `routinehold` and `routinefail` stand in for a slow or failed engine, for one routine's reads.
    const answer = (id: string, value: () => unknown): Promise<unknown> => {
      // Its words for a read it failed at (`FAULT_LINE`).
      if (params.fail === id)
        return Promise.reject(new Error("Clawtrate couldn't do this. Try again."));
      if (params.hold === id) return new Promise((resolve) => held.push(() => resolve(value())));
      return Promise.resolve(value());
    };
    // What the gateway keeps now: a deleted routine is not found.
    const kept = (id: string): RoutineWhole | undefined => {
      const routine = get().routines.routines.find((each) => each.id === id);
      return routine && withRoutineFiles(routine, files.get(id));
    };
    /** The routine for the state, its files kept here. */
    const stored = (next: RoutineWhole): Routine => {
      files.set(next.id, next.files ?? []);
      return withoutRoutineFiles(next);
    };
    const put = (change: (routines: Routine[]) => Routine[]) =>
      set({ ...get(), routines: { ...get().routines, routines: change(get().routines.routines) } });
    // A late answer changes only a routine the gateway still has, never brings back a deleted one.
    const replace = (next: RoutineWhole) =>
      put((all) => all.map((each) => (each.id === next.id ? stored(next) : each)));
    // A create with a draft key the gateway already has updates that routine, as `cron.add` does.
    const created = (next: RoutineWhole) => {
      const row = stored(next);
      put((all) =>
        all.some((each) => each.id === next.id)
          ? all.map((each) => (each.id === next.id ? row : each))
          : [...all, row],
      );
    };
    const admin = () => get().connection.canManage;
    // A write names the gateway its draft came from, as the engine refuses one
    // that does not (routines.ts `blocked`): a save before the identity is read,
    // or after another gateway confirmed, is not sent.
    const bound = (stamp: GatewayStamp | undefined) =>
      sameStamp(stamp, gatewayStamp(get().connection));
    const later = <T>(ms: number, value: () => T) =>
      new Promise<T>((resolve) => setTimeout(() => resolve(value()), ms));
    // How the next save ends; a refusal or a conflict once, then saves work.
    const outcome = () => {
      const once = params.save ?? null;
      params.save = null;
      return once;
    };
    switch (command.type) {
      case "createRoutine": {
        if (!admin()) return Promise.resolve({ status: "not-sent", reason: "admin" });
        if (!bound(command.stamp))
          return Promise.resolve({ status: "not-sent", reason: "gateway" });
        const input: NewRoutine = command.input;
        const made = withRoutineFiles(
          base({ ...input, id: createdId(command.key), nextRunAt: now + DAY }),
          input.files,
        );
        const end = outcome();
        if (end === "refused")
          return later(400, () => ({
            status: "refused",
            error:
              "invalid cron.add params: CronPattern: invalid configuration format ('99 * * *'), exactly five, six, or seven space separated parts are required.",
          }));
        if (end === "noanswer" || end === "changed") {
          drafts.set(
            command.key,
            end === "changed"
              ? { ...made, text: `${made.text} Keep it to three lines.`, updatedAt: now + 1 }
              : made,
          );
          return later(400, () => ({
            status: "unknown",
            error: "The gateway didn't answer in time.",
          }));
        }
        return later(400, () => {
          // A retry that lands supersedes an earlier create in doubt with this key.
          drafts.delete(command.key);
          created(made);
          return { status: "saved", routine: made };
        });
      }
      // As the engine does: a check answered on another gateway is refused, and
      // a found routine is compared with what the save sent by `savedAs`.
      case "checkRoutineCreate":
        return later(300, () => null).then(() => {
          if (!bound(command.stamp)) throw new Error("Another gateway is connected now.");
          // The write lands at the first check; a later one reads what the gateway has now.
          const made = drafts.get(command.key);
          drafts.delete(command.key);
          if (made) created(made);
          const routine = kept(createdId(command.key));
          return routine
            ? savedAs(routine, routine.text, { input: command.input })
            : { status: "missing" };
        });
      case "readRoutineFiles":
        return later(100, () => chatFilesNamed(now, command.text));
      case "readMessageFiles":
        return later(100, () => []);
      case "addRoutineFile":
        return later(200, () => {
          const { fileName, mimeType, sizeBytes } = attached!(command.attachmentId);
          return { id: command.attachmentId, name: fileName, type: mimeType, size: sizeBytes };
        });
      case "checkRoutineUpdate":
        return later(300, () => null).then(() => {
          if (!bound(command.stamp)) throw new Error("Another gateway is connected now.");
          const routine = kept(command.id);
          return routine ? savedAs(routine, routine.text, command) : { status: "missing" };
        });
      case "readRoutine": {
        const detail = () =>
          kept(command.id) ??
          outside.pending.find((row) => row.id === command.id) ??
          outside.samples.find((row) => row.id === command.id) ??
          null;
        if (command.review === true) {
          const press = { type: "runRoutineNow", stamp: command.stamp, listedOn: connection.hello };
          if (routineBlocked(connection, press)) return Promise.resolve(null);
          return answer(command.id, () => {
            if (routineBlocked(get().connection, press)) return null;
            const row = detail();
            const guard = row && runGuard(row);
            return guard ? { ...row, runGuard: guard } : row;
          });
        }
        // As the engine does: a read-back answered on another gateway is refused.
        return answer(command.id, () => null)
          .then(() => later(300, () => null))
          .then(() => {
            if (command.stamp !== undefined && !bound(command.stamp))
              throw new Error("Another gateway is connected now.");
            return detail();
          });
      }
      case "updateRoutine": {
        if (!admin()) return Promise.resolve({ status: "not-sent", reason: "admin" });
        if (!bound(command.stamp))
          return Promise.resolve({ status: "not-sent", reason: "gateway" });
        const routine = kept(command.id);
        if (!routine) return Promise.resolve({ status: "deleted" });
        // Its runs so far ran on the schedule it has now: record them before an edit changes it.
        runsOf(routine);
        const end = outcome();
        if (end === "conflict") {
          const theirs = {
            ...revised(routine),
            text: `${routine.text} Keep it to three lines.`,
            updatedAt: Date.now(),
          };
          replace(theirs);
          return later(300, () => ({ status: "conflict", current: theirs }));
        }
        if (end === "refused")
          return later(400, () => ({
            status: "refused",
            error:
              "invalid cron.update params: CronDate: Failed to convert date to timezone 'Mars/Base'. Please provide a valid IANA timezone.",
          }));
        if (end === "noanswer") {
          replace(revised(applied(routine, command.original, command.edit)));
          return later(400, () => ({
            status: "unknown",
            error: "The gateway didn't answer in time.",
          }));
        }
        return later(400, () => {
          // Deleted while the update was out: the gateway no longer has it to update.
          const current = kept(command.id);
          if (!current) return { status: "deleted" };
          // Only the edited fields: a run that ended while the edit was out stays ended.
          if (!changedFields(command.original, command.edit).length)
            return { status: "saved", routine: current };
          const next = revised(applied(current, command.original, command.edit));
          replace(next);
          return { status: "saved", routine: next };
        });
      }
      case "setRoutineEnabled": {
        if (!admin() || (!connection.briefs && !kept(command.id)))
          return Promise.resolve({ status: "not-sent", reason: "admin" });
        if (params.pause === "fail")
          return later(500, () => ({ status: "refused", error: "missing scope: operator.admin" }));
        return later(300, () => {
          const current = kept(command.id);
          if (!current)
            return connection.briefs
              ? { status: "refused", error: "That routine does not exist." }
              : { status: "deleted" };
          if (
            command.ifChange !== undefined &&
            (command.ifChange !== current.change || command.enabled === current.enabled)
          )
            return { status: "conflict", current };
          if (current.purpose === "brief" && command.enabled === current.enabled)
            return {
              status: "saved",
              routine: current,
              ...(connection.routineRestore ? { change: null } : {}),
            };
          const { pausedReason: _, ...rest } = current;
          const change = current.purpose === "brief" ? `toggle-${++changes}` : undefined;
          const next = {
            ...rest,
            ...(change ? { change } : {}),
            enabled: command.enabled,
            nextRunAt: !command.enabled
              ? null
              : change
                ? nextBriefAt(current.schedule, Date.now())
                : now + DAY,
            ...(!command.enabled && command.pausedReason === "imported"
              ? { pausedReason: "imported" as const }
              : {}),
          };
          replace(next);
          return {
            status: "saved",
            routine: next,
            ...(change && connection.routineRestore ? { change } : {}),
          };
        });
      }
      case "runRoutineNow": {
        const routine = kept(command.id);
        const guard = command.runGuard;
        if (reviewed && !isRoutineRunGuard(guard))
          return Promise.resolve({ status: "not-sent", reason: "changed" });
        if ((!reviewed && !connection.briefs && !admin()) || !routine)
          return Promise.resolve({ status: "not-sent", reason: "admin" });
        if (params.run === "already") return later(300, () => ({ status: "already-running" }));
        const notFound = () => ({
          status: "refused",
          error: `Automation not found: ${routine.id}. List automations and retry with a current job id.`,
        });
        if (params.run === "fail") return later(300, notFound);
        const removed = removals.get(routine.id);
        return later(300, () => {
          // Deleted before the request reached it: the gateway has no such job to run.
          const current = kept(routine.id);
          if (!current || removals.get(routine.id) !== removed) return notFound();
          if (reviewed) {
            const blocked = routineBlocked(get().connection, command);
            if (blocked) return blocked;
            if (guard !== runGuard(current))
              return { status: "refused", error: "the routine has changed since." };
          }
          const startedAt = Date.now();
          // Counted, as the gateway does, so two runs in one millisecond (a frozen clock) differ.
          const n = (manualRuns += 1);
          const runId = `manual:${routine.id}:${startedAt}:${n}`;
          if (params.run === "held") {
            // The gateway took the request; the run itself starts later, so the
            // view first says the routine is queued, then running.
            setTimeout(() => {
              const held = kept(routine.id);
              if (held && removals.get(routine.id) === removed)
                replace({ ...held, runningAt: Date.now() });
            }, 800);
            return { status: "started", runId };
          }
          // The run's session belongs to the target it started on, even if the routine is edited.
          const completed = run(current, startedAt, { runId, manual: true }, `${startedAt}-${n}`);
          transcripts.set(runId, current.text);
          replace({ ...current, runningAt: startedAt });
          setTimeout(() => {
            const ran = kept(routine.id);
            if (!ran || removals.get(routine.id) !== removed) return;
            // On top of the history as it is now, which a run that ended first may have added to.
            recorded.set(routine.id, [completed, ...runsOf(ran)]);
            replace({ ...ran, runningAt: null, lastRunAt: startedAt, lastStatus: "ok" });
          }, 2500);
          return { status: "started", runId };
        });
      }
      case "removeRoutine": {
        if (!admin()) return Promise.resolve({ status: "not-sent", reason: "admin" });
        if (params.remove === "fail")
          return later(400, () => ({ status: "refused", error: "missing scope: operator.admin" }));
        if (params.remove === "silent") return later(400, () => ({ status: "unknown", error: "" }));
        return later(300, () => {
          const all = get().routines.routines;
          const at = all.findIndex((each) => each.id === command.id);
          const routine = all[at];
          if (command.ifChange !== undefined && command.ifChange !== routine?.change)
            return { status: "refused", error: "the routine has changed since." };
          const keep = connection.briefs ? connection.routineRestore : params.remove === "keep";
          const change =
            routine?.purpose === "brief" && keep ? { change: `delete-${++changes}` } : {};
          if (keep && routine)
            deleted.set(command.id, { routine, runs: runsOf(routine), at, ...change });
          put((all) => all.filter((each) => each.id !== command.id));
          recorded.delete(command.id);
          removals.set(command.id, (removals.get(command.id) ?? 0) + 1);
          return keep && routine
            ? { status: "removed", restorable: true, ...change }
            : { status: "removed" };
        });
      }
      case "restoreRoutine": {
        if (!admin()) return Promise.resolve({ status: "not-sent", reason: "admin" });
        const keptFor = deleted.get(command.id);
        if (params.restore === "unknown" || !keptFor)
          return later(300, () => ({ status: "unsupported" }));
        if (params.restore === "gone") return later(300, () => ({ status: "gone" }));
        return later(300, () => {
          if (command.ifChange !== undefined && command.ifChange !== keptFor.change)
            return { status: "conflict" };
          deleted.delete(command.id);
          recorded.set(command.id, keptFor.runs);
          put((all) => [
            ...all.slice(0, keptFor.at),
            revised(keptFor.routine),
            ...all.slice(keptFor.at),
          ]);
          return { status: "restored" };
        });
      }
      case "refreshRoutines":
        return Promise.resolve();
      case "readBotRoutines":
        return answer(command.botId, () => ({
          routines: [...fixtureRoutineList(now, params), ...outside.samples].filter(
            (each) => each.botId === command.botId,
          ),
          omitted: params.botOmitted ?? 0,
        }));
      case "readRoutineRuns": {
        if (command.offset > 0 && olderFail) {
          olderFail = false;
          return new Promise((_, reject) =>
            setTimeout(() => reject(new Error("The gateway didn't answer in time.")), 300),
          );
        }
        // The routine as it is when a held read resumes: one removed and made again since is another.
        return answer(command.id, () => {
          const routine = find(command.id);
          const runs = routine ? runsOf(routine) : [];
          const next = command.offset + 20;
          return {
            runs: runs.slice(command.offset, next),
            nextOffset: next < runs.length ? next : null,
          };
        });
      }
      case "readUnreadRoutines":
        return Promise.resolve(unreadRuns > 0 ? [{ id: DIGEST, runs: unreadRuns }] : []);
      case "keepRoutine":
        unreadRuns = 0;
        return Promise.resolve({ status: "kept" });
      // The sample data has none held for its bot team's chat.
      case "readRoutineTeam":
        return Promise.resolve({ status: "not-held" });
      case "readOldRuns":
        return answer(command.id, () =>
          Array.from({ length: params.old ?? 0 }, (_, n) => `${command.id}:old-${n}`).filter(
            (key) => !settled.has(key),
          ),
        );
      case "archiveTasks":
        return later(300, () => {
          for (const key of command.keys) settled.add(key);
          const archived = [{ keys: command.keys, at: Date.now() }];
          return { archived, failed: false, left: false };
        });
      case "restoreTasks":
        return later(300, () =>
          command.archived.flatMap(({ keys }) => keys).filter((key) => settled.delete(key)),
        );
      case "readRoutineHistory": {
        if (params.history === "fail")
          return Promise.reject(new Error("The engine didn't answer in time."));
        const all = get()
          .routines.routines.filter(
            (each) => command.botId === null || each.botId === command.botId,
          )
          .flatMap((each) =>
            runsOf(each).map((run) => ({ ...run, name: each.name, botId: each.botId })),
          )
          .sort((a, b) => b.runAt - a.runAt);
        const next = command.offset + 20;
        return Promise.resolve({
          runs: all.slice(command.offset, next),
          nextOffset: next < all.length ? next : null,
        });
      }
      case "readCalendarRuns": {
        if (params.calendar === "fail")
          return Promise.reject(new Error("The gateway didn't answer in time."));
        const { routines, omitted } = get().routines;
        const { botId } = command;
        // One bot's are read whole, as `readBotRoutines` gives them past the shared list.
        const listed =
          botId === undefined
            ? routines
            : (omitted > 0
                ? [...fixtureRoutineList(now, params), ...outside.samples]
                : routines
              ).filter((each) => each.botId === botId);
        return Promise.resolve({
          runs: listed.flatMap(runsOf).filter((run) => {
            const at = run.dueAt ?? run.runAt;
            return at >= command.from && at < command.to;
          }),
          partial: params.calendar === "partial" || (botId === undefined && omitted > 0),
          ids: listed.map((each) => each.id),
        });
      }
      case "readRunConversation": {
        const routine = find(command.id);
        if (!routine) return Promise.reject(new Error("unknown routine"));
        if (!command.sessionKey)
          return Promise.resolve({ status: "none", reason: "no-session", error: null });
        // As the history read: the routine there when a held read resumes, if any.
        return answer(command.id, () => {
          const now = find(command.id);
          // A run the gateway recorded without an id is named by its time.
          const ran =
            now &&
            runsOf(now).find((each) =>
              command.runId === null ? each.runAt === command.runAt : each.runId === command.runId,
            );
          return conversation(ran, ran && transcripts.get(ran.runId));
        });
      }
      default:
        return undefined;
    }
  };
}
