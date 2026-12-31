// Briefs for the fixture, as the engine client folds them (`TranscriptItem.routineBrief`, and a
// routine's `purpose`, `reads` and `deliver`): a brief routine that is on, and the briefs its runs
// published in its bot's chat: one with all three sections, rows with one source and with several,
// a needs-you row whose question can be answered there, a routine due today, and a capped read;
// one that read nothing; and one where nothing needs the person, with overnight rows. Invented
// content only. With a state whose engine keeps briefs, the two brief routine commands are answered
// here as the engine would; without, each is refused as the engine client refuses it on an engine
// from before briefs.
import { nextRun, parseSchedule } from "../../../../packages/engine/src/checkins/schedule.ts";
import {
  gatewayStamp,
  sameStamp,
  type BridgeCommand,
  type BriefRow,
  type BriefSource,
  type ClawtrateState,
  type GatewayStamp,
  type ProposalPress,
  type ProposalReceipt,
  type QuestionCard,
  type RoutineBrief,
  type Routine,
  type Transcript,
  type TranscriptItem,
} from "@clawtrate/core";
import { outsideList, type RoutineParams } from "./routines.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const NY = "America/New_York";

/** The brief routine, its bot and the chat its briefs are published in. */
export const BRIEF_ROUTINE = "routine-brief";
export const BRIEF_BOT = "marlow";
export const BRIEF_TASK = "agent:marlow:main";
/** The task whose bot asked the question a brief lets the person answer, and that question. */
export const ASKING_TASK = "agent:otto:backup-check";
export const ASKED = { turnId: "turn-backup-ask", requestId: "call_keep_copies" };
/** The task the Monday brief's Today row rests on, its message and the file it handed over. */
export const HEAT_TASK = "agent:clawtrate-main-bot:heat-pump";
export const HEAT_NOTES = "msg-heat-pump-questions";
export const HEAT_FILE = "file-installer-quote";
/** The question's card id in its task, as the engine client names it (`turnId:requestId`). */
export const ASKED_CARD = `${ASKED.turnId}:${ASKED.requestId}`;

type BriefCommand = Extract<BridgeCommand, { type: "createBriefRoutine" | "updateBriefRoutine" }>;
const isBriefCommand = (command: BridgeCommand): command is BriefCommand =>
  command.type === "createBriefRoutine" || command.type === "updateBriefRoutine";

/** As the engine client refuses a brief routine's command on an engine that keeps no briefs. */
const NOT_AVAILABLE = () =>
  Object.assign(new Error("This isn't available yet."), { name: "NotAvailable" });

const task = (taskId: string, botId: string): BriefSource => ({ kind: "task", taskId, botId });
const row = (
  text: string,
  sources: BriefSource[],
  answers: BriefRow["answers"] = [],
): BriefRow => ({
  text,
  sources,
  answers,
});

/** A bot's reply that is a published brief, its words the brief as markdown. */
function briefItem(id: string, at: number, brief: RoutineBrief, words: string): TranscriptItem {
  return {
    id,
    role: "assistant",
    timestamp: at,
    blocks: [{ kind: "text", text: words, messageId: id }],
    model: null,
    messageId: id,
    runId: `turn-${id}`,
    routineBrief: brief,
  };
}

/** The brief routine, on: weekdays at 7:30 in New York, to its bot's chat and the phone. */
export function fixtureBriefRoutine(now: number): Routine {
  const schedule: Routine["schedule"] = {
    kind: "cron",
    expr: "30 7 * * 1-5",
    tz: NY,
    everyMs: null,
    at: null,
    name: null,
  };
  return {
    id: BRIEF_ROUTINE,
    botId: BRIEF_BOT,
    name: "Morning brief",
    enabled: true,
    schedule,
    payload: "agentTurn",
    text: "Write my morning brief.",
    textCut: false,
    canRecreate: false,
    target: "other",
    sharedSessionKey: BRIEF_TASK,
    delivery: "none",
    deliveryChannel: null,
    nextRunAt: nextBriefAt(schedule, now),
    lastRunAt: now - 4 * HOUR,
    lastStatus: "ok",
    lastError: null,
    lastTurn: "done",
    purpose: "brief",
    reads: [{ kind: "overnight" }, { kind: "questions" }, { kind: "tasks" }],
    deliver: { chat: true, phone: true },
    runningAt: null,
    deleteAfterRun: false,
    gated: false,
    updatedAt: null,
  };
}

/** The briefs, oldest first, the newest published `now` less four hours. */
export function fixtureBriefs(now: number): TranscriptItem[] {
  const at = (hoursAgo: number) => now - hoursAgo * HOUR;
  const since = (hoursAgo: number) => at(hoursAgo) - DAY;
  // Read nothing: every count zero, no rows.
  const empty: RoutineBrief = {
    routineId: BRIEF_ROUTINE,
    title: "Saturday brief",
    needsYou: [],
    today: [],
    overnight: [],
    read: {
      since: since(52),
      bots: 0,
      overnight: { handed: 0, total: 0 },
      questions: { handed: 0, total: 0 },
    },
  };
  // Nothing needs the person; overnight still shows.
  const quiet: RoutineBrief = {
    routineId: BRIEF_ROUTINE,
    title: "Sunday brief",
    needsYou: [],
    today: [],
    overnight: [
      row("Otto cleared 38 GB of old transcodes from the media box.", [
        task("agent:otto:disk-space", "otto"),
      ]),
      // A source of a kind added after this app: it counts, and opens nothing.
      row("Pip planned next week's dinners around what is in the fridge.", [
        task("agent:pip:week", "pip"),
        { kind: "unknown" },
      ]),
    ],
    read: {
      since: since(28),
      bots: 2,
      overnight: { handed: 2, total: 2 },
      questions: { handed: 0, total: 0 },
      approvals: { handed: 0, total: 0 },
      failed: { handed: 0, total: 0 },
    },
  };
  // All three sections, one source and several, an answerable question, a capped read.
  const full: RoutineBrief = {
    routineId: BRIEF_ROUTINE,
    title: "Monday brief",
    needsYou: [
      row(
        "Otto asks whether to keep two copies of last night's backup or one.",
        [{ kind: "request", ...ASKED, taskId: ASKING_TASK, botId: "otto" }],
        [{ ...ASKED, taskId: ASKING_TASK }],
      ),
      row("The DNS blocklist update failed twice and still shows failed.", [
        task("agent:otto:dns-blocklist", "otto"),
      ]),
    ],
    today: [
      row("Before the installer visits, the five questions and the quote to check are ready.", [
        task(HEAT_TASK, "clawtrate-main-bot"),
        {
          kind: "file",
          fileId: HEAT_FILE,
          taskId: HEAT_TASK,
          botId: "clawtrate-main-bot",
        },
        {
          kind: "message",
          messageId: HEAT_NOTES,
          taskId: HEAT_TASK,
          botId: "clawtrate-main-bot",
        },
      ]),
      // A routine due later today, which has no task: it opens in Routines.
      row("Otto checks free space on the media box.", [
        { kind: "routine", routineId: "routine-disk", botId: "otto", at: at(4) + 8 * HOUR },
      ]),
    ],
    overnight: [
      row("Otto finished last night's backup check: 412 GB, in line with last week.", [
        task(ASKING_TASK, "otto"),
      ]),
      row(
        "Juniper compared three library e-book apps; Pip planned the week around the library run.",
        [
          task("agent:clawtrate-main-bot:ebook-apps", "clawtrate-main-bot"),
          task("agent:pip:week", "pip"),
        ],
      ),
    ],
    read: {
      since: since(4),
      bots: 3,
      overnight: { handed: 20, total: 21 },
      questions: { handed: 1, total: 1 },
      approvals: { handed: 0, total: 0 },
      failed: { handed: 1, total: 1 },
      routines: { handed: 1, total: 1 },
    },
  };
  // Older than the two newest full briefs: the state cut its rows, so its words are drawn.
  const older: RoutineBrief = {
    ...full,
    title: "Friday brief",
    read: { ...full.read, since: since(76) },
  };
  return [
    {
      ...briefItem(
        "brief-friday",
        at(76),
        older,
        "## Friday brief\n\n### Needs you\n\n- The DNS blocklist update failed twice and still shows failed. [1]\n\n### Overnight\n\n- Otto finished last night's backup check: 410 GB, in line with last week. [2]\n\nRead 1 bot's work since the last brief: 3 tasks and 1 failed task.\n\n1. DNS blocklist review\n2. Weekly backup check",
      ),
      cut: ["routineBrief.needsYou", "routineBrief.today", "routineBrief.overnight"],
    },
    briefItem(
      "brief-saturday",
      at(52),
      empty,
      "## Saturday brief\n\nNothing needs you.\n\nRead nothing.",
    ),
    briefItem(
      "brief-sunday",
      at(28),
      quiet,
      "## Sunday brief\n\nNothing needs you.\n\n### Overnight\n\n- Otto cleared 38 GB of old transcodes from the media box. [1]\n- Pip planned next week's dinners around what is in the fridge. [2]\n\nRead 2 bots' work since the last brief: 2 tasks.\n\n1. Disk space\n2. Plan the week",
    ),
    briefItem(
      "brief-monday",
      at(4),
      full,
      "## Monday brief\n\n### Needs you\n\n- Otto asks whether to keep two copies of last night's backup or one. [1]\n- The DNS blocklist update failed twice and still shows failed. [2]\n\n### Today\n\n- Before the installer visits, the five questions and the quote to check are ready. [3][4][5]\n- Otto checks free space on the media box. [6]\n\n### Overnight\n\n- Otto finished last night's backup check: 412 GB, in line with last week. [7]\n- Juniper compared three library e-book apps; Pip planned the week around the library run. [8][9]\n\nRead 3 bots' work since the last brief: 20 of 21 tasks, 1 question waiting, 1 failed task and 1 routine due today.\n\n1. Keep two copies of the backup, or one?\n2. DNS blocklist\n3. Heat pump vs. gas furnace\n4. installer-quote.pdf\n5. Juniper in Heat pump vs. gas furnace\n6. Disk space watch\n7. Backup check\n8. Library e-book apps compared\n9. Plan the week",
    ),
  ];
}

/** The heat pump task's message and the file it handed over, which a brief's sources quote. */
function heatItems(now: number): TranscriptItem[] {
  const at = now - 26 * HOUR;
  return [
    {
      id: HEAT_NOTES,
      role: "assistant",
      timestamp: at,
      blocks: [
        {
          kind: "text",
          text: "Ask about the heat pump's rating at your coldest week, the warranty on the compressor, and what the quote leaves out.",
          messageId: HEAT_NOTES,
        },
      ],
      model: null,
      messageId: HEAT_NOTES,
    },
    {
      id: "msg-installer-quote",
      role: "assistant",
      timestamp: at + MINUTE,
      blocks: [
        {
          kind: "text",
          text: "Here is the quote, with the lines to ask about.",
          messageId: "msg-installer-quote",
        },
      ],
      model: null,
      messageId: "msg-installer-quote",
      files: [
        {
          artifactId: HEAT_FILE,
          name: "installer-quote.pdf",
          mimeType: "application/pdf",
          sizeBytes: 84_000,
          sentAt: at + MINUTE,
          messageId: "msg-installer-quote",
        },
      ],
    },
  ];
}

/** The question the Monday brief lets the person answer, waiting in its own task. */
export function fixtureAskedQuestion(now: number): QuestionCard {
  return {
    id: ASKED_CARD,
    runId: ASKED.turnId,
    status: "pending",
    questions: [
      {
        id: "answer",
        header: "",
        question: "Keep two copies of last night's backup, or one?",
        options: [
          { index: 0, label: "Two copies", description: null, value: "two" },
          { index: 1, label: "One copy", description: null, value: "one" },
        ],
        optionsOmitted: 0,
        multiSelect: false,
        allowsOther: true,
      },
    ],
    createdAt: now - 6 * HOUR,
    expiresAt: null,
    answers: null,
    submitting: false,
    error: null,
    raw: null,
    ordinary: true,
    sent: null,
    settledBy: [],
  };
}

/**
 * `state` on an engine that keeps briefs, and whose brief routines can name their chat: the brief
 * routine listed, its briefs in its bot's chat, and the question one of them answers waiting in
 * its task, each task where the state holds it.
 */
export function withBriefs(state: ClawtrateState, now: number): ClawtrateState {
  const put = (key: string, change: (open: Transcript) => Transcript) => {
    const open = state.transcripts[key];
    return open === undefined ? {} : { [key]: change(open) };
  };
  const routines = state.routines.routines.filter((each) => each.id !== BRIEF_ROUTINE);
  return {
    ...state,
    connection: {
      ...state.connection,
      engine: true,
      briefs: true,
      briefRoutines: true,
      routineGuards: true,
      routineRestore: true,
      proposalReceipts: true,
    },
    routines: {
      ...state.routines,
      listedOn: state.connection.hello,
      routines: [...routines, { ...fixtureBriefRoutine(now), change: BRIEF_ROUTINE }],
    },
    transcripts: {
      ...state.transcripts,
      ...put(BRIEF_TASK, (open) => ({
        ...open,
        items: [...open.items, ...fixtureBriefs(now)].sort(
          (a, b) => (a.timestamp ?? 0) - (b.timestamp ?? 0),
        ),
      })),
      ...put(HEAT_TASK, (open) => ({ ...open, items: [...open.items, ...heatItems(now)] })),
      ...put(ASKING_TASK, (open) => ({
        ...open,
        questions: [...open.questions, fixtureAskedQuestion(now)],
      })),
    },
  };
}

/** An answer after a moment, as the engine's comes, with its change applied as it lands. */
function later(answer: unknown, land?: () => void): Promise<unknown> {
  return new Promise((resolve) =>
    setTimeout(() => {
      land?.();
      resolve(answer);
    }, 300),
  );
}

/** Use the same schedule for creating, changing and resuming a brief. */
export function nextBriefAt(schedule: Routine["schedule"], now: number): number | null {
  if (schedule.kind === "cron" && schedule.expr)
    return nextRun(
      {
        kind: "cron",
        expression: schedule.expr,
        timeZone: schedule.tz ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
      },
      now,
    );
  if (schedule.kind === "every" && schedule.everyMs)
    return nextRun({ kind: "every", ms: schedule.everyMs, anchor: schedule.anchorMs ?? now }, now);
  if (schedule.kind === "at" && schedule.at)
    return nextRun({ kind: "once", at: Date.parse(schedule.at) }, now);
  return null;
}

/**
 * Only the time-of-day forms the card writes, in a zone the engine can read. Checked apart from the
 * next run, which the engine finds across clock changes.
 */
function readable(schedule: Routine["schedule"]): boolean {
  if (
    schedule.kind !== "cron" ||
    !schedule.expr ||
    !/^\d{1,2} \d{1,2} \* \* (?:\*|1-5|[0-6](?:,[0-6])*)$/u.test(schedule.expr)
  )
    return false;
  const parsed = parseSchedule({
    kind: "cron",
    expression: schedule.expr,
    timeZone: schedule.tz ?? "UTC",
  });
  return !("refused" in parsed);
}

const UNREADABLE = { status: "refused", error: "That cron schedule cannot be read." };

/** The engine client's checks before sending a write from a routine or its list. */
export function routineBlocked(
  connection: ClawtrateState["connection"],
  command: { stamp: GatewayStamp; listedOn?: number; type: string },
) {
  if (connection.status !== "connected") return { status: "not-sent", reason: "offline" };
  if (
    !sameStamp(command.stamp, gatewayStamp(connection)) ||
    (command.listedOn !== undefined && command.listedOn !== connection.hello)
  )
    return { status: "not-sent", reason: "gateway" };
  if (!(command.type === "runRoutineNow" ? connection.canOperate : connection.canManage))
    return { status: "not-sent", reason: "admin" };
  return null;
}

/**
 * As the engine keeps a press's receipt on its proposal's line, in the write it came with: once,
 * on the line of the message it names. (The engine also checks the routine runs as pressed.)
 */
function keepReceipt(
  get: () => ClawtrateState,
  set: (state: ClawtrateState) => void,
  press: ProposalPress | undefined,
  did: ProposalReceipt["did"],
) {
  if (press === undefined) return;
  const now = get();
  for (const [key, open] of Object.entries(now.transcripts)) {
    const at = open.items.findIndex(
      (item) =>
        item.messageId === press.messageId &&
        item.engineLine?.kind === "brief-proposed" &&
        item.engineLine.proposalId === press.proposalId &&
        !item.engineLine.receipt,
    );
    const item = open.items[at];
    if (item?.engineLine?.kind !== "brief-proposed") continue;
    const { days, time, timeZone } = press;
    const engineLine = { ...item.engineLine, receipt: { did, days, time, timeZone } };
    const items = open.items.with(at, { ...item, engineLine });
    return set({ ...now, transcripts: { ...now.transcripts, [key]: { ...open, items } } });
  }
}

/**
 * The two brief routine commands, answered on the fixture's state as the engine would: refused
 * with `NotAvailable` unless the state's engine keeps briefs, not sent without admin access or to
 * another engine than the editor's, and an edit changes only the fields it gives. Undefined for
 * any other command.
 */
export function briefCommands(
  turnOn: string | null = null,
  params: RoutineParams = { state: "none" },
  outside = outsideList(Date.now(), params),
) {
  let made = 0;
  let attempts = 0;
  const omit = turnOn === "omitted" || turnOn === "omitted-edit" || turnOn === "omitted-pause";
  const lostReplay = turnOn === "lost-replay";
  const removed = turnOn === "removed" || turnOn === "removed-twice";
  const receipts = new Map<string, string>();
  const landing = new Map<string, () => void>();
  return (
    command: BridgeCommand,
    get: () => ClawtrateState,
    set: (state: ClawtrateState) => void,
  ): Promise<unknown> | undefined => {
    // Read the current list along with any routines only the bot's own read can see.
    if (command.type === "readBotRoutines" && get().connection.briefs === true)
      return later(null).then(() => ({
        routines: [
          ...get().routines.routines,
          ...outside.samples,
          ...(omit ? [] : outside.pending),
        ].filter((each) => each.botId === command.botId),
        omitted:
          (params.botOmitted ?? 0) +
          (omit ? outside.pending.filter((each) => each.botId === command.botId).length : 0),
      }));
    // Landed on the engine and not listed yet (`briefon=unlisted`): read, then listed on a refresh.
    const publish = () => {
      const now = get();
      if (outside.pending.length === 0 && now.routines.listedOn === now.connection.hello) return;
      const pending = outside.pending;
      outside.pending = [];
      set({
        ...now,
        routines: {
          ...now.routines,
          listedOn: now.connection.hello,
          routines: [...now.routines.routines, ...pending],
        },
      });
    };
    if (command.type === "refreshRoutines" && get().connection.briefs === true) {
      publish();
      return Promise.resolve();
    }
    // Neither the first answer nor its receipt reaches the card until after the replay.
    if (command.type === "readRoutineCreate" && lostReplay && attempts === 1)
      return Promise.resolve(null);
    if (command.type === "readRoutineCreate")
      return Promise.resolve(
        get().connection.routineGuards && !routineBlocked(get().connection, command)
          ? (receipts.get(command.commandId) ?? null)
          : null,
      );
    // A message scheduled in a bot team's chat: kept in the chat it names, with its receipt.
    if (command.type === "readTeamRoutine")
      return Promise.resolve(
        routineBlocked(get().connection, command) ? null : { guard: "7a".repeat(32) },
      );
    if (command.type === "createTeamRoutine") {
      const blocked = routineBlocked(get().connection, command);
      if (blocked) return Promise.resolve(blocked);
      const { taskId, commandId, input } = command;
      const like = fixtureBriefRoutine(Date.now());
      for (const of of ["purpose", "reads", "deliver", "lastTurn"] as const) delete like[of];
      const routine: Routine = {
        ...{ ...like, ...input },
        id: `routine-team-${++made}`,
        sharedSessionKey: taskId,
        nextRunAt: nextBriefAt(input.schedule, Date.now()),
        ...{ lastRunAt: null, lastStatus: null },
      };
      return later({ status: "saved", routine }, () => {
        receipts.set(commandId, routine.id);
        const now = get();
        const routines = [...now.routines.routines, routine];
        set({ ...now, routines: { ...now.routines, routines } });
      });
    }
    if (!isBriefCommand(command)) return undefined;
    const state = get();
    if (state.connection.briefs !== true) return Promise.reject(NOT_AVAILABLE());
    const blocked = routineBlocked(state.connection, command);
    if (blocked) return Promise.resolve(blocked);
    const guarded = state.connection.routineGuards === true;
    if (command.type === "updateBriefRoutine" && command.ifChange !== undefined && !guarded)
      return Promise.resolve({ status: "not-sent", reason: "changed" });
    const { routines } = state.routines;
    // Applied to the state as it is when the answer lands.
    const put = (next: Routine[]) => {
      const now = get();
      set({ ...now, routines: { ...now.routines, routines: next } });
    };
    if (command.type === "createBriefRoutine") {
      const { input } = command;
      if (input.target !== "isolated" && input.target !== "other")
        return Promise.resolve({
          status: "refused",
          error: "A routine here runs in a new task each run or in the same task.",
        });
      attempts++;
      // A retry can reach the engine before the first write is visible.
      const { commandId } = command;
      if (commandId) landing.get(commandId)?.();
      const id = commandId && receipts.get(commandId);
      if (id) {
        if (lostReplay && attempts === 2)
          return later({ status: "unknown", error: "The engine didn't answer in time." });
        const routine = [...get().routines.routines, ...outside.pending].find(
          (each) => each.id === id,
        );
        if (!routine) return later({ status: "deleted" });
        return later(
          {
            status: "saved",
            routine,
            ...(guarded ? { change: id } : {}),
          },
          publish,
        );
      }
      if (
        ((turnOn === "lost" || turnOn === "retry-refused") && attempts === 1) ||
        (turnOn === "lost-twice" && attempts <= 2)
      )
        return later({ status: "unknown", error: "The engine didn't answer in time." });
      if (turnOn === "refuse" || (turnOn === "retry-refused" && attempts === 2)) {
        const name = state.bots.find((each) => each.id === input.botId)?.name ?? "That bot";
        return later({ status: "refused", error: `${name} isn't ready yet.` });
      }
      if (turnOn === "archived")
        return later({ status: "refused", error: "That chat is archived." });
      // As made: never run yet. Its runs go to the chat it names, on an engine that takes one, else
      // to a task its first run makes.
      const { sharedSessionKey: _, lastTurn: __, ...like } = fixtureBriefRoutine(Date.now());
      const { taskId, ...fields } = input;
      const chat = taskId !== undefined && state.connection.briefRoutines === true;
      if (chat && input.target !== "other")
        return Promise.resolve({
          status: "refused",
          error: "A routine that names its chat runs in that chat every time.",
        });
      if (!readable(input.schedule)) return Promise.resolve(UNREADABLE);
      const madeAs = (id: string): Routine => ({
        ...like,
        ...fields,
        ...(chat ? { sharedSessionKey: taskId } : {}),
        id,
        ...(state.connection.routineGuards ? { change: id } : {}),
        nextRunAt: nextBriefAt(input.schedule, Date.now()),
        lastRunAt: null,
        lastStatus: null,
        canRecreate: input.target === "isolated",
      });
      // Made on another device a moment before this one arrives.
      if (turnOn === "taken" && chat) put([...routines, madeAs("routine-brief-elsewhere")]);
      // One brief routine to a chat, also when two creates for it cross: the later one lands nothing.
      const taken = () =>
        chat &&
        [...get().routines.routines, ...outside.pending].find(
          (each) =>
            each.purpose === "brief" && each.target === "other" && each.sharedSessionKey === taskId,
        );
      const occupied = () => {
        const existingBrief = taken();
        return {
          status: "refused",
          error: "That chat already has a brief routine.",
          ...(existingBrief && { existingBrief }),
        };
      };
      if (taken()) return Promise.resolve(occupied());
      if (turnOn === "other") {
        // The next read sees another viewer's routine for this brief.
        outside.pending = [madeAs(input.botId === BRIEF_BOT ? BRIEF_ROUTINE : "other-brief")];
        return later({ status: "unknown", error: "The engine didn't answer in time." });
      }
      const routine = madeAs(`routine-brief-${++made}`);
      // A write lands once, by its first answer or a retry, and keeps its receipt only if it landed.
      const once = (land: () => void) => {
        const commit = () => {
          if (commandId && !landing.delete(commandId)) return;
          if (taken()) return;
          if (commandId) receipts.set(commandId, routine.id);
          land();
          keepReceipt(get, set, command.proposal, "turned-on");
        };
        if (commandId) landing.set(commandId, commit);
        return commit;
      };
      const repurposed = attempts === 1 && (turnOn === "plain" || turnOn === "once");
      const edited = (): Routine => {
        if (turnOn === "plain") {
          const plain = { ...routine, change: "later" };
          delete plain.purpose;
          delete plain.reads;
          delete plain.deliver;
          return plain;
        }
        if (turnOn === "once") {
          const at = new Date(routine.nextRunAt!).toISOString();
          return {
            ...routine,
            change: "later",
            schedule: { ...routine.schedule, kind: "at", expr: null, at },
          };
        }
        const schedule = { ...routine.schedule, expr: "30 7 * * *" };
        return {
          ...routine,
          change: "later",
          schedule,
          nextRunAt: nextBriefAt(schedule, Date.now()),
        };
      };
      if (turnOn === "removed-twice" && attempts > 1) return later({ status: "deleted" });
      if (
        turnOn === "unknown" ||
        lostReplay ||
        turnOn === "unlisted" ||
        omit ||
        (removed && attempts === 1) ||
        repurposed ||
        turnOn === "edited" ||
        turnOn === "edited-before-read"
      ) {
        // The receipt survives a removal. A routine omitted from the list is still
        // available when the same create reads back its own result.
        const land = once(() => {
          if (removed) return;
          if (turnOn === "unknown" || lostReplay) put([...get().routines.routines, routine]);
          else if (turnOn === "omitted-pause")
            outside.pending.push({ ...routine, enabled: false, change: "later", nextRunAt: null });
          else
            outside.pending.push(
              turnOn === "unlisted" || turnOn === "omitted" ? routine : edited(),
            );
        });
        if (turnOn === "edited-before-read") land();
        else setTimeout(land, 1_000);
        return later({ status: "unknown", error: "The engine didn't answer in time." });
      }
      // With `briefon=changed`, another edit lands on it before its answer comes back.
      const saved = turnOn === "changed" ? edited() : routine;
      let landed = false;
      const land = once(() => {
        landed = true;
        put([...get().routines.routines, saved]);
      });
      return later(null).then(() => {
        land();
        if (!landed) return occupied();
        return { status: "saved", routine: saved, ...(guarded ? { change: routine.id } : {}) };
      });
    }
    // An edit of one landed and not listed yet lists it, once it saves: a refused edit leaves it
    // exactly where it was.
    return later(null).then(() => {
      const all = get().routines.routines;
      const listed = all.find((each) => each.id === command.id);
      const current = listed ?? outside.pending.find((each) => each.id === command.id);
      if (command.ifChange !== undefined && command.ifChange !== current?.change)
        return { status: "refused", error: "the routine has changed since." };
      if (!current) return { status: "deleted" };
      if (Object.keys(command.edit).length === 0)
        return { status: "saved", routine: current, ...(guarded ? { change: null } : {}) };
      if (current.purpose !== "brief" && (command.edit.reads || command.edit.deliver))
        return { status: "refused", error: "Only a brief says what it reads and where it goes." };
      if (command.edit.schedule && !readable(command.edit.schedule)) return UNREADABLE;
      const routine: Routine = {
        ...current,
        ...command.edit,
        change: `edit-${++made}`,
        ...(command.edit.schedule && current.enabled
          ? { nextRunAt: nextBriefAt(command.edit.schedule, Date.now()) }
          : {}),
      };
      if (listed) put(all.map((each) => (each === listed ? routine : each)));
      else {
        outside.pending = outside.pending.filter((each) => each !== current);
        put([...all, routine]);
      }
      keepReceipt(get, set, command.proposal, "changed");
      return { status: "saved", routine, ...(guarded ? { change: routine.change } : {}) };
    });
  };
}
