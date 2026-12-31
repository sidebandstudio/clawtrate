// How a run ended, in a task's chat on iPhone (conversation.md, sections 7.7, 16 and 17; F-090
// F-092 F-102 F-299 F-301 F-419 F-433), by the desktop's rules and in its words
// (packages/ui/src/live.ts, LiveTurn.tsx): the stop's note, with what the gateway reported stopped
// with the run; a finish that beat Stop; the failed turn's card, with what its Try again sends;
// "Couldn't finish" under a reply a failure cut off; and the run line after everything the
// run put in the transcript. An end core reads as a quiet answer (`quietEnd`, #680) is a
// completed run, so it has no failure card. A run's ending follows its last steer. While the engine
// still holds the run or a joined steer, or no message anchors it, the ending is at the foot.
// Each run's rows are kept while the run and what they're read from stay the same.
// The notices above the composer that a Stop that didn't go through leaves are here too. Pure,
// so the unit tests cover it.

import {
  actionWords,
  activeRun,
  callFromStep,
  isTerminal,
  NEVER_REACHED,
  noReplyWords,
  readingContextOf,
  runLineOf,
  saidErrorRows,
  unansweredMessage,
  type Bot,
  type Run,
  type RunError,
  type Transcript,
  type WorkMachine,
  isPersonsOwn,
  STOPPED_BEFORE_IT_REACHED,
} from "@clawtrate/core";
import {
  botOfSession,
  endingOf,
  heldByEngine,
  historyEnding,
  resentCopies,
  steersMayRun,
  stopNotice,
  stoppedWithLines,
  turnErrorOf,
  type EngineConnection,
  type RunEnding,
  type TurnErrorEnding,
} from "../../../../packages/ui/src/live.ts";
import { RUNS_ON_WORDS, untilWords } from "../../../../packages/ui/src/bots/runs-on-words.ts";
import { ranOnComputer } from "../../../../packages/ui/src/bots/works-on-words.ts";
import { isElses } from "../../../../packages/ui/src/whose.ts";
import { createKept } from "./kept.ts";

/** The note a stop leaves, or a finish that beat Stop (section 16). */
export type StopNoteRow = {
  kind: "ending";
  id: string;
  runId: string;
  /** Its mark: stopped, or done for a finish that beat Stop. */
  mark: "stopped" | "done";
  /** Its first sentence, in bold. */
  lead: string;
  /** The whole note, as VoiceOver reads it. */
  text: string;
  /** What stopped with it and what may go on, a line each. */
  lines: string;
  /** Send again is offered: the run was stopped before its bot had the message (`stoppedResend`). */
  sendAgain?: true;
};

/** A failed turn's card (section 17). Its fields are words, so a kept row draws the same. */
export type TurnErrorRow = {
  kind: "turn-error";
  id: string;
  runId: string;
  title: string;
  reason: string;
  /** The card's further lines, a line each: what Try again can't do, and why. */
  notes: string;
  /** Try again: offered, on its way, or not offered (no message to send, or no write here). */
  tryAgain: "offered" | "busy" | null;
  /** Try again is the main button: the card asks for no change before it (#3774). */
  tryAgainLeads: boolean;
  /** The id of the request that started the run, where this device sent it (F-301). */
  requestId: string | null;
  /** The gateway's own words, behind "Details" in place of Raw. */
  details: string | null;
  /** The card can show its Details or Raw disclosure. */
  raw: boolean;
  /** The gateway event can also be read behind Details for an ordinary failed turn. */
  rawEvent: boolean;
  /** Dismiss lets go of what the host holds to try a message the gateway couldn't run again. */
  releases: boolean;
  /** On the engine, Get help is offered: it says what the engine knows of why the run failed. */
  help: boolean;
  /**
   * On the engine, a usage limit that stopped the run, as the record says: when it resets, as
   * reported, and the subscription the run ran on (`usedUpOf`).
   */
  limit: Pick<RunError, "kind" | "resetsAt" | "subscription" | "free"> | null;
  /** A routine's run: the routine Run now runs, and when the run began (`failedRunOffer`). */
  routine: { id: string; at: number } | null;
};

/** "Worked for 1m 12s · 14 actions · 1 failed" (7.7). */
export type RunLineRow = {
  kind: "run-line";
  id: string;
  runId: string;
  /** "Worked for 1m 12s · 14 actions", with "· 2 shown" when some aren't kept here. */
  head: string;
  /** "1 failed", in the line's own colour: a failure the run recovered from is no alarm. */
  failed: string | null;
  /** "1 unavailable · 1 stopped", in the muted colour. */
  problems: string;
  /** The whole line: its accessible name. */
  text: string;
  /** The model the run used, as the gateway reported it. */
  model: string | null;
};

/**
 * On the engine, the receipt of a memory a run's `replace_memory` replaced, after the run line
 * (#3736): its call's step, which the receipt reads the change by (`replacedItem`). `writes`: Undo
 * may be offered.
 */
export type MemoryReceiptRow = {
  kind: "memory-receipt";
  id: string;
  runId: string;
  step: Run["steps"][number];
  writes: boolean;
};

export type EndingRow =
  | StopNoteRow
  | TurnErrorRow
  | RunLineRow
  | MemoryReceiptRow
  | { kind: "no-reply"; id: string; text: string };

/** The desktop's words for an ending's parts (packages/ui/src/LiveTurn.tsx). */
export const ENDING_WORDS = {
  notUndone: "Completed actions are not undone.",
  /** On the engine, a run the engine stopped as it restarted. */
  restarted: (bot: string) => `${bot} stopped when Clawtrate restarted.`,
  mayStillRun: "The gateway may still run messages it already accepted.",
  /** On the engine. */
  mayStillRunHere: "Messages it already took may still run.",
  omitted: "Some actions are no longer shown. Other bots' work may continue.",
  incomplete: "Couldn't finish",
  repeated: "This happened on the previous attempt too. Sending again is unlikely to help.",
  otherGatewayFilesGone:
    "This message went to a different gateway. Its files are no longer available to retry.",
  otherGateway: "This message went to a different gateway, so it can't be retried here.",
  filesGone:
    "This device can no longer resend the files. To try again, attach them to a new message.",
  filesUnknown:
    "This device can't tell whether this message had files. To try again, send it again with any files it had.",
  wordsCut:
    "The full text of this message isn't available here. To try again, send it again in full.",
  tryAgain: "Try again",
  sendAgain: "Send again",
  copyRequestId: "Copy request ID",
  copiedRequestId: "Copied request ID",
  raw: "Raw",
  details: "Details",
  requestId: "Request ID",
  dismiss: "Dismiss this error",
  notSentAgain: (why: string) => `Couldn't send it again: ${why}`,
  copyRunId: "Copy run id",
  copiedRunId: "Copied run id",
  reading: "Reading…",
  holds: {
    "chat-event": "The chat event that ended the turn",
    "lifecycle-data": "The data of the agent lifecycle event that ended the turn",
    "send-answer": "The gateway's answer to the send that started the turn",
  },
  tooLarge: (holds: string, chars: number, limit: number) =>
    `${holds} was too large to keep here: ${chars.toLocaleString("en-US")} characters, past the ${limit.toLocaleString("en-US")} Clawtrate keeps.`,
  notKept: (holds: string | null) =>
    holds
      ? `${holds} is no longer kept here.`
      : "Clawtrate kept nothing the gateway sent for this failure.",
  notKeptHere: "Clawtrate kept nothing more about this failure.",
} as const;

/** The shared words' connection on the engine, on machine `on`; none on a gateway. */
export const onEngine = (on: string | undefined): EngineConnection | undefined =>
  on === undefined ? undefined : { engine: true, computer: on };

/**
 * On the engine, the message Send again sends of a run stopped before its bot had it, by the
 * desktop's rules: the person's own, not from Slack or Discord, and not one that went again
 * already. Null where there is none.
 */
export function stoppedResend(run: Run, transcript: Transcript): string | null {
  if (run.notGiven !== true || run.sentAgain) return null;
  const asked = transcript.items.find((item) => item.id === run.anchorItemId);
  if (!asked || asked.via !== undefined || !isPersonsOwn(asked, [])) return null;
  return isElses(transcript, asked.id) ? null : asked.id;
}

/** That note where Send again isn't offered: what happened, and no more. */
export const withoutSendAgain = ({ sendAgain: _, ...row }: StopNoteRow): StopNoteRow => ({
  ...row,
  text: NEVER_REACHED,
});

/** The note of a stop, of a stop not confirmed, or of a finish that beat Stop; null otherwise. */
function stopNote(
  run: Run,
  ending: RunEnding,
  transcript: Transcript,
  bot: string,
  bots: readonly Pick<Bot, "id" | "name">[],
  writes: boolean,
  on: string | undefined,
): StopNoteRow | null {
  const note = (mark: StopNoteRow["mark"], lead: string, rest: string, lines: string[] = []) => ({
    kind: "ending" as const,
    id: `ending:${run.id}`,
    runId: run.id,
    mark,
    lead,
    text: [rest === "" ? lead : `${lead} ${rest}`, ...lines].join("\n"),
    lines: lines.join("\n"),
  });
  const W = ENDING_WORDS;
  if (ending.kind === "stop-unknown")
    return note(
      "stopped",
      "Stop requested.",
      "The gateway has not confirmed that the turn stopped.",
    );
  if (ending.kind === "finished-before-stop")
    return note("done", "Finished before Stop took effect.", "The turn completed normally.");
  if (ending.kind !== "stopped") return null;
  if (run.restarted) return note("stopped", W.restarted(bot), "");
  if (run.notGiven) {
    const said = note("stopped", NEVER_REACHED, "");
    return writes && stoppedResend(run, transcript) !== null
      ? { ...said, text: STOPPED_BEFORE_IT_REACHED, sendAgain: true }
      : said;
  }
  const after = ending.after ? `Stopped after ${ending.after}` : "Stopped";
  const said =
    ending.timeouts !== null
      ? [
          `Stopped: ${ending.timeouts} steps in a row got no answer.`,
          `The computer ${bot} works on may not be responding. ${W.notUndone}`,
        ]
      : ending.followUp
        ? [
            `${after}.`,
            `The gateway started this turn on its own after your Stop of the one before, so Clawtrate stopped it too. ${W.notUndone}`,
          ]
        : [
            `${after}${ending.elsewhere ? "," : "."}`,
            `${ending.elsewhere ? "with no local Stop confirmed. " : ""}${W.notUndone}`,
          ];
  const lines = [
    ...(ending.timeouts === null && steersMayRun(run, transcript)
      ? [on === undefined ? W.mayStillRun : W.mayStillRunHere]
      : []),
    ...((run.omittedTools ?? 0) > 0 ? [W.omitted] : []),
    ...stoppedWithLines(run, (key) => botOfSession(bots, key)),
  ];
  return note("stopped", said[0]!, said[1]!, lines);
}

/**
 * What a failed turn's card says and sends, as the desktop's (`RunEnding`). On the engine, Try
 * again sends the run's own message again, with its links and files, from what the engine holds:
 * what this device still holds of it doesn't matter there (`again`). A routine's message, or another
 * bot's, is not the person's to send again (`isPersonsOwn`, as the engine client refuses it), and
 * with a team neither is someone else's (`isElses`), as the desktop offers it only to its sender.
 * Nor does a bot that takes no message of this person's (`withTeam`). A routine's run offers Run
 * now of its routine (`routineId`) in place of every way to send its message again.
 */
export function turnErrorPlan(
  run: Run,
  ending: TurnErrorEnding,
  transcript: Transcript,
  bot: string,
  /** On the engine, its machine's name. */
  on: string | undefined,
  /** On the engine, the machines bots work on: a run on one of them names it, as the desktop's. */
  machines?: readonly WorkMachine[],
) {
  const there = run.error?.worksOn;
  const ranOn = there === undefined ? on : ranOnComputer(machines, there);
  const said = turnErrorOf(
    run,
    ending,
    transcript,
    transcript.sessionKey,
    bot,
    onEngine(ranOn),
    "Conversation",
  );
  // Only the person's own message: a routine's or another bot's is never sent again as theirs.
  const anchor = transcript.items.find((item) => item.id === run.anchorItemId);
  const routineId = on === undefined ? null : (anchor?.routineId ?? null);
  if (routineId !== null) return { ...said, resend: null, retry: null, routineId };
  const again = on !== undefined && anchor && isPersonsOwn(anchor, []) ? anchor.id : null;
  if (again === null) return { ...said, routineId };
  // Once its copy is in the chat, it isn't offered again (`Run.sentAgain`).
  const resend =
    isElses(transcript, again) || run.sentAgain
      ? null
      : ({ kind: "again", messageId: again } as const);
  return { ...said, resend, retry: null, routineId };
}

/** A failed turn's card, as the desktop's says it; null where it draws none. */
function turnError(
  run: Run,
  ending: RunEnding,
  transcript: Transcript,
  bot: string,
  bots: readonly Pick<Bot, "id" | "name">[],
  writes: boolean,
  on: string | undefined,
  machines: readonly WorkMachine[] | undefined,
): TurnErrorRow | StopNoteRow | null {
  if (
    ending.kind === "stopped" ||
    ending.kind === "stop-unknown" ||
    ending.kind === "finished-before-stop"
  )
    return null;
  // A send the gateway refused already says so under your message.
  if (run.error?.kind === "not-started") return null;
  const said = turnErrorPlan(run, ending, transcript, bot, on, machines);
  if (said.resentAway) return null;
  // Its message went again at the plan's reset: the Mac's note, in the card's place, the clock alone
  // on the day it failed.
  if (run.atReset?.state === "sent")
    return {
      kind: "ending",
      id: `ending:${run.id}`,
      runId: run.id,
      mark: "stopped",
      lead: "",
      text: RUNS_ON_WORDS.triedAt(untilWords(run.atReset.at, run.endedAt ?? run.atReset.at)),
      lines: "",
    };
  const W = ENDING_WORDS;
  const retry = said.retry;
  const notes = [
    ...(said.repeated ? [W.repeated] : []),
    ...(ending.kind === "turn-limit" && (run.omittedTools ?? 0) > 0 ? [W.omitted] : []),
    ...(ending.kind === "turn-limit"
      ? stoppedWithLines(run, (key) => botOfSession(bots, key))
      : []),
    ...(run.retryGatewayChanged
      ? [run.retryFiles === "gone" ? W.otherGatewayFilesGone : W.otherGateway]
      : []),
    ...(retry?.kind === "files-gone" ? [W.filesGone] : []),
    ...(retry?.kind === "files-unknown" ? [W.filesUnknown] : []),
    ...(retry?.kind === "words-cut" ||
    ((retry?.kind === "files-gone" || retry?.kind === "files-unknown") && retry.wordsCut)
      ? [W.wordsCut]
      : []),
  ];
  const requestId = run.requestId ?? null;
  // A turn the engine's agent wouldn't run on its model, effort or speed: the engine's words, once.
  const refused = on !== undefined && run.error?.kind === "model-refused";
  const reason = refused ? (run.error?.message ?? said.reason) : said.reason;
  const details = refused ? null : said.details;
  // The engine keeps a failed turn's sentence, never its program's raw output: no Raw there.
  const raw = on === undefined ? run.error?.raw : undefined;
  // A program missing or signed out on another computer (#5230): only Try again helps, once it is
  // put right there. Get help's Install and Sign in are for the engine's own computer.
  const otherComputer = run.error?.worksOn !== undefined;
  return {
    kind: "turn-error",
    id: `turn-error:${run.id}`,
    runId: run.id,
    title: said.title,
    reason: reason ?? "",
    notes: notes.join("\n"),
    tryAgain: writes && said.resend ? (said.sending ? "busy" : "offered") : null,
    tryAgainLeads: said.retryLeads || otherComputer,
    requestId,
    details,
    raw: requestId !== null || raw !== undefined || details !== null,
    rawEvent: ending.kind === "failed" && raw !== undefined,
    // On the engine, a message that never ran is removed with its card.
    releases:
      said.notRun !== null &&
      ((on !== undefined && said.resend?.kind === "again") ||
        retry?.kind === "retained" ||
        retry?.kind === "again"),
    help:
      on !== undefined &&
      !run.retryGatewayChanged &&
      !otherComputer &&
      (ending.kind === "not-run" || ending.kind === "failed" || ending.kind === "gateway-timeout"),
    limit: on !== undefined && run.error?.kind === "usage-limit" ? run.error : null,
    routine:
      said.routineId === null
        ? null
        : { id: said.routineId, at: run.startedAt ?? run.endedAt ?? 0 },
  };
}

/** The run line: only for a run that ended with at least one action (7.7). */
function runLine(run: Run, transcript: Transcript): RunLineRow | null {
  const calls = run.steps
    .filter((step) => step.kind === "tool")
    .map((step) => callFromStep(step, run));
  const line = runLineOf(run, calls, readingContextOf(transcript));
  if (!line) return null;
  const R = actionWords.RUN_LINE;
  return {
    kind: "run-line",
    id: `run-line:${run.id}`,
    runId: run.id,
    head: [
      line.label,
      R.actions(line.actions),
      ...(line.shown < line.actions ? [R.shown(line.shown)] : []),
    ].join(" · "),
    failed: line.failed > 0 ? R.failedCount(line.failed) : null,
    problems: line.problems.join(" · "),
    text: line.text,
    model: run.model,
  };
}

// The placement helpers read run ids and anchors, and no-reply also checks whether another
// run took this run's id as a steer, and what the runs asked other bots for. A streaming text
// update changes none of these.
type RunShape = { placement: string; asked: string; steers: Set<string> };
const keptRunShape = createKept<Transcript["runs"], RunShape>();
const runShape = (runs: Transcript["runs"]) =>
  keptRunShape(runs, null, [], () => ({
    placement: JSON.stringify(runs.map(({ id, anchorItemId }) => [id, anchorItemId])),
    asked: JSON.stringify(
      runs.map(({ state, steps }) => [
        state === "cancelled",
        ...steps.flatMap(({ messaged }) =>
          messaged?.taskId ? [messaged.taskId, messaged.going === true] : [],
        ),
      ]),
    ),
    steers: new Set(runs.flatMap((run) => run.steers ?? [])),
  }));

/** Each ended run's rows, kept while the run and what they're read from stay the same. */
const keptRows = createKept<Run, EndingRow[]>();
const NO_BOTS: readonly Pick<Bot, "id" | "name">[] = [];

/**
 * How a run ended, in its rows: the stop's note or the failed turn's card, the run line, then the
 * receipt of each memory it replaced.
 * None while it goes on. `writes`: Try again, or Send again, is offered, where the connection writes to the
 * gateway the chat was opened on. `bots` name the other bots' runs a stop stopped. `on`: the
 * chat is on the engine, on this machine, and `machines` the others its bots work on
 * (`turnErrorPlan`).
 */
export function endingRows(
  run: Run,
  transcript: Transcript,
  bot: string,
  writes: boolean,
  bots: readonly Pick<Bot, "id" | "name">[] = NO_BOTS,
  on?: string,
  machines?: readonly WorkMachine[],
): EndingRow[] {
  if (!isTerminal(run.state)) return [];
  const ending = endingOf(run, transcript, onEngine(on));
  // A message the gateway couldn't run reads what the task's other runs said (`repeatedNotRun`).
  const notRun = ending?.kind === "not-run";
  const shape = run.endReadWhole ? runShape(transcript.runs) : null;
  const deps = [
    bot,
    writes,
    bots,
    on,
    run.error?.worksOn !== undefined && machines,
    transcript.sessionKey,
    transcript.items,
    transcript.outbox,
    transcript.steerAliases,
    transcript.queueAliases,
    transcript.interSession,
    notRun ? transcript.runs : null,
    shape?.placement,
    shape?.asked,
    shape?.steers.has(run.id),
    transcript.mcpTools,
    transcript.builtinTools,
    transcript.workspaceRoot,
  ];
  return keptRows(run, null, deps, () => {
    const rows: EndingRow[] = [];
    // On the engine, its machine dropped before its end was known: the engine's own line, and
    // nothing offered, since it never restarts by itself.
    if (on !== undefined && run.error?.kind === "machine-away")
      rows.push({
        kind: "ending",
        id: `ending:${run.id}`,
        runId: run.id,
        mark: "stopped",
        lead: "",
        text: run.error.message,
        lines: "",
      });
    else if (ending) {
      const said =
        stopNote(run, ending, transcript, bot, bots, writes, on) ??
        turnError(run, ending, transcript, bot, bots, writes, on, machines);
      if (said) rows.push(said);
    }
    if (unansweredMessage(run, transcript) !== null)
      rows.push({ kind: "no-reply", id: `no-reply:${run.id}`, text: noReplyWords(bot) });
    const line = runLine(run, transcript);
    if (line) rows.push(line);
    // As the Mac's `MemoryReceipts`: a replacement that changed something.
    for (const step of run.steps)
      if (
        step.engineTool === "replace_memory" &&
        step.status === "done" &&
        step.engineTitle &&
        step.existed !== true
      )
        rows.push({
          kind: "memory-receipt",
          id: `memory-receipt:${step.id}`,
          runId: run.id,
          step,
          writes,
        });
    return rows;
  });
}

/** Where each run's ending goes, and which of history's rows its end marks. */
export type EndPlaces = {
  /** Runs drawn at the chat's foot, including those whose joined steer is still in the outbox. */
  foot: Run[];
  /** Runs placed in history, keyed by the next turn's first message (null: history's end). */
  before: Map<string | null, Run[]>;
  /**
   * History items a failed run's card says: the rows core leaves out wherever the card is drawn
   * (`saidErrorRows`), and an anchored run's last row that only repeats its error in the phone's
   * turns.
   */
  echoes: Set<string>;
  /** History items that end a reply a stop or a failure cut off. */
  incomplete: Set<string>;
  /** The failed copies that give way to a resend. */
  resent: ReturnType<typeof resentCopies>;
};

/** Each run's place, kept while the run and history stay the same. */
const keptPlaces = createKept<
  Run,
  { foot: boolean; next: string | null; cut: ReturnType<typeof historyEnding>["cut"] } | null
>();

// The transcript and outbox read the same places from this snapshot.
const keptEndPlaces = createKept<Transcript, EndPlaces>();

/** Where each run ends. */
export function endPlaces(transcript: Transcript): EndPlaces {
  return keptEndPlaces(transcript, null, [], () => placeRuns(transcript));
}

function placeRuns(transcript: Transcript): EndPlaces {
  const active = activeRun(transcript);
  const places: EndPlaces = {
    foot: [],
    before: new Map(),
    // Wherever the run's card is drawn, as the desktop's `buildLive` leaves it (#818).
    echoes: new Set(saidErrorRows(transcript)),
    incomplete: new Set(),
    resent: resentCopies(transcript, transcript.sessionKey),
  };
  const { placement } = runShape(transcript.runs);
  for (const run of transcript.runs) {
    if (places.resent.runs.has(run.id)) continue;
    const place = keptPlaces(
      run,
      null,
      [
        run === active,
        transcript.items,
        transcript.outbox,
        placement,
        transcript.steerAliases,
        transcript.queueAliases,
      ],
      () => {
        if (run.state === "queued" || run.state === "cancelled") return null;
        const atFoot = run === active || heldByEngine(run, transcript) || run.anchorItemId === null;
        if (atFoot && (run.anchorItemId === null || run.state !== "failed"))
          return { foot: true, next: null, cut: null };
        const ending = historyEnding(run, transcript);
        if (atFoot)
          return { foot: true, next: null, cut: ending.cut?.kind === "echo" ? ending.cut : null };
        return { foot: ending.foot.length > 0, next: ending.at, cut: ending.cut };
      },
    );
    if (place === null) continue;
    if (place.foot) places.foot.push(run);
    else places.before.set(place.next, [...(places.before.get(place.next) ?? []), run]);
    if (place.cut?.kind === "echo") places.echoes.add(place.cut.itemId);
    else if (place.cut) places.incomplete.add(place.cut.itemId);
  }
  return places;
}

/**
 * What VoiceOver hears once as a run it followed ends in the failed turn's card: the card's title
 * and reason, as the desktop's alert reads them. Null where no card is drawn.
 */
export function failedSaid(
  run: Run,
  transcript: Transcript,
  bot: string,
  on?: string,
  machines?: readonly WorkMachine[],
): string | null {
  if (run.state !== "failed") return null;
  const card = endingRows(run, transcript, bot, false, NO_BOTS, on, machines).find(
    (row) => row.kind === "turn-error",
  );
  return card ? [card.title, card.reason].filter(Boolean).join(". ") : null;
}

/** The words of the notices above the composer, the desktop's shelf's (Composer.tsx). */
export const NOTICE_WORDS = {
  group: "Notifications",
  tryAgain: "Try again",
  dismiss: "Dismiss",
  clearAll: "Clear all",
} as const;

/** A notice above the composer (F-103): its words, and what its Try again does, if anything. */
export type Notice = {
  id: string;
  title: string;
  reason: string | null;
  /** The run whose Stop didn't go through. */
  stop?: string;
  /** Try again is offered: that run is the one Stop stops here now. */
  again?: true;
};

/**
 * The notices a Stop that didn't go through leaves (section 16, "The stop request fails"), in the
 * desktop's words (`stopNotice`), until that refusal is dismissed (`dismissed`: the notice's id,
 * by run), and Try again while that run is the one Stop stops here (`stoppable`).
 */
export function stopNotices(
  transcript: Transcript | undefined,
  bot: string,
  dismissed: ReadonlyMap<string, string>,
  stoppable: string | null,
): Notice[] {
  return (transcript?.runs ?? []).flatMap((run) => {
    const notice = stopNotice(run, bot);
    return notice && dismissed.get(run.id) !== notice.id
      ? [{ ...notice, stop: run.id, ...(run.id === stoppable ? { again: true as const } : {}) }]
      : [];
  });
}
