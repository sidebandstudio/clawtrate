// A bot team's open chat (#4322) as it is drawn: the chat's own transcript with what the engine
// reads for it (`readTeamEntries`, `readTeamAsked`) put where it belongs. Every row here is one the
// engine recorded: what the lead asked, an answer, a request, how a run ended. Nothing is summed up.
//
// The lead's `message_bot` calls and the messages that brought answers back are the same record seen
// from the chat, so they are drawn once: as the line of what was asked, and as the bot's own answer.
import type { TeamAsked, TeamEntry, TeamStopped } from "./bot-teams.ts";
import { activeRun, isActive, standsAt, type Run, type Step } from "./runs.ts";
import type { ChatFile, ChatPicture, Transcript, TranscriptItem } from "./types.ts";
import { onlyOthers, takesAnswer } from "./who-answers.ts";

/** One bot asked from the chat, by its lead's run or by a person's "@" message. */
export type TeamAsk = {
  taskKey: string;
  botId: string;
  at: number;
  runId: string | null;
  messageId: string | null;
  /** What it was asked, word for word; null where the chat no longer holds the call. */
  text: string | null;
  textCut?: true;
  /** Where it stands; null until that is read. */
  stand: TeamAsked | null;
};

/** What a closing answer of the lead's says of the others: each with the row to go to. */
export type TeamClosing = {
  answered: { botId: string; row: string }[];
  /** Asked before it, with no answer by then or since. */
  out: string[];
  later: { botId: string; row: string }[];
};

export type TeamPart =
  /** The lead's own words, under its name; `head` on the first row of a stretch of them. */
  | { kind: "lead"; head: boolean; closing?: TeamClosing }
  | { kind: "asked"; asks: TeamAsk[] }
  | {
      kind: "answer";
      ask: TeamAsk;
      text: string;
      cut?: true;
      pictures: ChatPicture[];
      files: ChatFile[];
      /** It came after the chat had gone on without it. */
      late?: true;
    }
  /** An approval or a question of another bot's run, settled. */
  | { kind: "request"; ask: TeamAsk; entry: Exclude<TeamEntry, { kind: "answer" }> }
  /** Another bot's run waits on the person: its requests are read from its own task. */
  | { kind: "needs"; ask: TeamAsk }
  /** Another bot's run that ended with no answer. */
  | { kind: "ended"; ask: TeamAsk }
  /** A person's message to the one bot it names. */
  | { kind: "to"; botId: string }
  | { kind: "stopped"; rows: TeamStopRow[] };

/** What was known at Stop, with the outcome of that exact run when it is available. */
type TeamStopRow = TeamStopped & {
  row: string | null;
  run: Run | null;
  actions: number;
};

/** A row of the chat: an item of its transcript, or one put among them that has only its `team`. */
export type TeamItem = TranscriptItem & { team?: TeamPart };

export type TeamMemberState =
  | "paused"
  | "needs"
  | "working"
  /** The lead, while what it asked is still out. */
  | "waiting"
  | "answered"
  | "failed"
  | "no-answer"
  | "stopped";

export type TeamMember = {
  botId: string;
  state: TeamMemberState;
  /** When it answered; null otherwise. */
  at: number | null;
  /** The row that shows it: its answer, its request or how it ended. */
  row: string | null;
  /** Its run was stopped by its plan's limit. */
  usedUp?: true;
};

/** Who is at work in the chat now. */
export type TeamAtWork = {
  /** Every bot at work or done in what is under way, the lead first when it takes part. */
  members: TeamMember[];
  /** Only a bot named with "@" works: the lead has no part in it. */
  alone: boolean;
  startedAt: number | null;
};

export type OpenChat = {
  transcript: Transcript;
  items: TeamItem[];
  atWork: TeamAtWork | null;
  /** The row of the lead's newest finished answer. */
  lastAnswer: string | null;
  /** The lead's runs whose end the chat says itself, or has no need to. */
  quiet: ReadonlySet<string>;
};

const OPEN: ReadonlySet<TeamAsked["state"]> = new Set(["queued", "working", "waiting"]);
/** How a run ends with no answer. */
const SILENT: ReadonlySet<TeamAsked["state"]> = new Set(["failed", "no-reply", "stopped"]);
const isOpen = (ask: TeamAsk) => ask.stand !== null && OPEN.has(ask.stand.state);

export const answerRow = (taskKey: string) => `team-answer:${taskKey}`;
const endedRow = (taskKey: string) => `team-ended:${taskKey}`;
const needsRow = (taskKey: string) => `team-needs:${taskKey}`;

/** The row an item is found by: another bot's by its task, so a read never changes it. */
export function teamRowOf(item: TeamItem): string {
  const part = item.team;
  if (part?.kind === "answer") return answerRow(part.ask.taskKey);
  if (part?.kind === "ended") return endedRow(part.ask.taskKey);
  return item.id;
}

/** An item with only its team part: no reader of the transcript's own words takes it for a message. */
const only = (id: string, timestamp: number | null, team: TeamPart): TeamItem => ({
  ...{ id, role: "system", timestamp, blocks: [], model: null },
  team,
});

const textOf = (item: TranscriptItem) =>
  item.blocks.flatMap((block) => (block.kind === "text" ? [block.text] : [])).join("\n\n");

const says = (item: TranscriptItem) =>
  textOf(item).trim() !== "" || !!item.pictures?.length || !!item.files?.length;

/** Every task a bot was asked in from the chat, oldest first: from its own calls and the reads. */
export function teamAsks(
  transcript: Pick<Transcript, "runs" | "items">,
  { entries, asked }: { entries: readonly TeamEntry[]; asked: readonly TeamAsked[] },
): Map<string, TeamAsk> {
  const asks = new Map<string, TeamAsk>();
  // One whose run isn't loaded, and which is past the newest the read of requests gives.
  for (const { taskKey, botId, asked: by } of entries)
    asks.set(taskKey, { taskKey, botId, ...by, text: null, stand: null });
  for (const run of transcript.runs)
    for (const { messaged, startedAt } of run.steps) {
      if (messaged?.taskId === undefined || messaged.botId === undefined) continue;
      asks.set(messaged.taskId, {
        ...{ taskKey: messaged.taskId, botId: messaged.botId, at: startedAt ?? run.startedAt ?? 0 },
        ...{ runId: run.id, messageId: null, text: messaged.asked ?? null, stand: null },
        ...(messaged.askedCut && { textCut: true }),
      });
    }
  for (const { id, handedTo, timestamp } of transcript.items)
    if (handedTo)
      asks.set(handedTo.taskKey, {
        ...{ taskKey: handedTo.taskKey, botId: handedTo.botId, at: timestamp ?? 0 },
        ...{ runId: null, messageId: id, text: null, stand: null },
      });
  for (const stand of asked) {
    const { taskKey, botId } = stand;
    const known = asks.get(taskKey);
    asks.set(taskKey, { text: null, ...known, taskKey, botId, ...stand.asked, stand });
  }
  return new Map([...asks].toSorted(([, a], [, b]) => a.at - b.at));
}

/** A call that messages a bot of the chat, drawn by the line of what was asked; not one refused. */
const drawnAsAsked = ({ messaged, status }: Step) =>
  messaged !== undefined && (messaged.taskId !== undefined || status === "running");

/**
 * The run without what the chat draws itself: its messages to the others, and, while it works, the
 * words it is still writing. An answer appears whole, as the row it is once it ends.
 */
function runHere(run: Run): Run {
  const steps = run.steps.some(drawnAsAsked)
    ? run.steps.filter((step) => !drawnAsAsked(step))
    : run.steps;
  if (!isActive(run.state)) return steps === run.steps ? run : { ...run, steps };
  return { ...run, steps, text: "", textItemId: null, preambles: [] };
}

/**
 * Whether `now` is `before` but for the words a run is writing, none of which the chat draws until
 * they are whole: what was drawn then is still right.
 */
export function onlyWriting(before: Transcript, now: Transcript): boolean {
  const besides = new Set(["runs", "live", "loadedAt"]);
  const keys = Object.keys({ ...before, ...now }) as (keyof Transcript)[];
  if (keys.some((key) => !besides.has(key) && before[key] !== now[key])) return false;
  const drawn = (run: Run) => JSON.stringify({ ...run, text: "", preambles: [] });
  return (
    before.runs.length === now.runs.length &&
    now.runs.every((run, at) => {
      const was = before.runs[at]!;
      return run === was || (isActive(run.state) && drawn(run) === drawn(was));
    })
  );
}

type Placed = { item: TeamItem; at: number; before: number };

/**
 * The open chat, from its transcript and what was read of its bots. `entries` and `asked` may be
 * behind the transcript, or not read yet: what the chat's own messages say is drawn meanwhile.
 */
export function openChat(
  transcript: Transcript,
  leadId: string,
  read: { entries: readonly TeamEntry[]; asked: readonly TeamAsked[] },
  paused: readonly string[] = [],
): OpenChat {
  const asks = teamAsks(transcript, read);
  const answers = new Map(
    read.entries.flatMap((entry) => (entry.kind === "answer" ? [[entry.taskKey, entry]] : [])),
  );
  const from = new Map(
    transcript.interSession.map((each) => [each.itemId, each.sourceSessionKey] as const),
  );
  const askOf = (item: TranscriptItem | undefined): TeamAsk | undefined => {
    const key = item && (item.unfinishedIn ?? (item.sender === "bot" ? from.get(item.id) : null));
    return key == null ? undefined : asks.get(key);
  };
  const active = activeRun(transcript);
  const writing = active && !active.textComplete ? active.textItemId : null;
  const base = transcript.items.filter((item) => item.id !== writing);
  const index = new Map(base.map((item, at) => [item.id, at]));
  const anchorOf = (runId: string | null) => {
    const anchor = transcript.runs.find((run) => run.id === runId)?.anchorItemId;
    return anchor == null ? undefined : index.get(anchor);
  };

  // What has a row of the chat's own already.
  const told = new Set<string>();
  const ended = new Set<string>();
  const items = base.map((item): TeamItem => {
    const ask = askOf(item);
    if (ask && item.unfinishedIn !== undefined) {
      ended.add(ask.taskKey);
      return { ...item, team: { kind: "ended", ask } };
    }
    if (ask) {
      told.add(ask.taskKey);
      const entry = answers.get(ask.taskKey);
      const { pictures = [], files = [] } = entry ?? item;
      return {
        ...item,
        team: {
          ...{ kind: "answer", ask, text: entry?.text ?? textOf(item), pictures, files },
          ...(entry?.cut && { cut: true }),
          ...(entry?.late && { late: true }),
        },
      };
    }
    if (item.handedTo) return { ...item, team: { kind: "to", botId: item.handedTo.botId } };
    return item;
  });

  // The rows only the reads hold, each before the first of the chat's own that came after it.
  const first = base.find((item) => item.timestamp !== null);
  const oldest = first ? standsAt(first) : null;
  const shownHere = (at: number) => !transcript.hasMore || oldest === null || at >= oldest;
  const stepAt = new Map(
    transcript.runs.flatMap((run) =>
      run.steps.flatMap((step, at) => [
        ...(step.toolCallId ? [[step.toolCallId, at] as const] : []),
        ...(step.messaged?.taskId ? [[step.messaged.taskId, at] as const] : []),
      ]),
    ),
  );
  const starts = new Set(transcript.runs.map((run) => run.anchorItemId));
  const before = (ask: TeamAsk, at: number, asking: boolean): number => {
    const start = anchorOf(ask.runId) ?? (ask.messageId ? index.get(ask.messageId) : undefined);
    const call = stepAt.get(ask.taskKey);
    for (let i = (start ?? -1) + 1; i < base.length; i += 1) {
      const next = base[i]!;
      // Which calls came before a message of the asking run is the engine's word: surer than a clock.
      const ours = call !== undefined && next.role === "assistant" && next.runId === ask.runId;
      const followed = ours && next.followsCall ? stepAt.get(next.followsCall) : undefined;
      const after = followed !== undefined && followed >= call!;
      if (asking && ours) {
        if (after) return i;
        continue;
      }
      // What a run asked goes within it: never after the message that started another.
      if (asking && start !== undefined && starts.has(next.id)) return i;
      const stands = standsAt(next);
      if (stands === null) continue;
      if (stands > at || (after && stands === at)) return i;
    }
    return base.length;
  };
  const place = (ask: TeamAsk, at: number, item: TeamItem, asking = false): Placed[] =>
    shownHere(at) ? [{ item, at, before: before(ask, at, asking) }] : [];
  // The run of each task that a Stop's own line here names.
  const halted = new Map(
    base.flatMap((item) =>
      (item.teamStopped ?? []).flatMap(({ taskKey, runId, was }) =>
        was === "answered" ? [] : [[taskKey, runId] as const],
      ),
    ),
  );
  const placed = [...asks.values()].flatMap((ask): Placed[] => {
    const { taskKey, stand } = ask;
    const answer = answers.get(taskKey);
    // One taken back before it began has no run, and so no time of its own.
    const over = stand?.run ? stand.run.endedAt : ask.at;
    const named = halted.has(taskKey) && (!stand?.run || halted.get(taskKey) === stand.run.id);
    return [
      ...(ask.messageId === null
        ? place(
            ask,
            ask.at,
            only(`team-asked:${taskKey}`, ask.at, { kind: "asked", asks: [ask] }),
            true,
          )
        : []),
      ...(answer && !told.has(taskKey)
        ? place(
            ask,
            answer.at,
            only(answerRow(taskKey), answer.at, {
              ...{ kind: "answer", ask, text: answer.text },
              ...{ pictures: answer.pictures, files: answer.files },
              ...(answer.cut && { cut: true }),
              ...(answer.late && { late: true }),
            }),
          )
        : []),
      ...(!answer &&
      !told.has(taskKey) &&
      !ended.has(taskKey) &&
      over !== null &&
      stand !== null &&
      SILENT.has(stand.state) &&
      !(stand.state === "stopped" && named)
        ? place(ask, over, only(endedRow(taskKey), over, { kind: "ended", ask }))
        : []),
    ];
  });
  const pending = new Set<string>();
  for (const entry of read.entries) {
    if (entry.kind === "answer") continue;
    if (entry.card.status === "pending") {
      // Older engines only identify these questions on the page that contains them.
      if (
        entry.kind === "question" &&
        entry.card.runId &&
        takesAnswer(entry.card) &&
        !entry.card.questions.some((q) => q.secret)
      )
        pending.add(entry.card.runId);
      continue;
    }
    const ask = asks.get(entry.taskKey);
    if (ask)
      placed.push(
        ...place(ask, entry.at, only(entry.id, entry.at, { kind: "request", ask, entry })),
      );
  }
  const merged = withPlaced(items, placed);

  // The bots that wait on the person, after everything said: as a chat's own waiting cards.
  for (const ask of asks.values()) {
    const stand = ask.stand;
    if (
      stand?.state === "waiting" ||
      (stand?.openQuestion ?? (stand?.run && pending.has(stand.run.id)))
    )
      merged.push(only(needsRow(ask.taskKey), null, { kind: "needs", ask }));
  }

  const rowOf = new Map(
    merged.flatMap((item, at) => {
      const part = item.team;
      return part?.kind === "answer" || part?.kind === "ended"
        ? [[part.ask.taskKey, { at, row: teamRowOf(item), kind: part.kind }] as const]
        : [];
    }),
  );
  const chains = chainsOf(transcript.runs, asks, (id) => askOf(base[index.get(id) ?? -1]));
  const closing = closingsOf(merged, transcript.runs, asks, chains, rowOf);
  /** The run whose name stands over the row before. */
  let named: string | null = null;
  const drawn = merged.map((item): TeamItem => {
    const under = named;
    named = null;
    if (item.teamStopped)
      return {
        ...item,
        team: {
          kind: "stopped",
          rows: item.teamStopped.map((each) => {
            const { taskKey, runId } = each;
            // A bot named with @ has no "asked" row. Its run is in the same read as the others.
            const stand = asks.get(taskKey)?.stand;
            const run =
              taskKey === transcript.sessionKey
                ? transcript.runs.find((candidate) => candidate.id === runId)
                : stand?.run?.id === runId
                  ? stand.run
                  : null;
            return {
              ...each,
              row: rowOf.get(taskKey)?.row ?? null,
              run: run ?? null,
              actions: stand?.run?.id === runId ? stand.actions : 0,
            };
          }),
        },
      };
    if (item.role !== "assistant" || item.team) return item;
    const run = item.runId ?? "";
    const boxed = closing.get(item.id);
    const head = boxed !== undefined || (says(item) && under !== run);
    // What follows a closing answer isn't in its box: it is named again.
    named = boxed ? null : head ? run : under;
    return { ...item, team: { kind: "lead", head, ...(boxed && { closing: boxed }) } };
  });

  const runs = transcript.runs.map(runHere);
  return {
    items: drawn,
    transcript: {
      ...transcript,
      ...{ items: drawn, runs, live: null },
      interSession: transcript.interSession.filter(
        ({ sourceSessionKey: key }) => key === null || !asks.has(key),
      ),
    },
    atWork: atWorkOf(transcript, leadId, asks, chains, rowOf, answers, paused),
    quiet: quietRuns(base, chains, rowOf),
    lastAnswer:
      drawn.findLast(
        (item) => item.team?.kind === "lead" && says(item) && !item.progress && item.id !== writing,
      )?.id ?? null,
  };
}

/** The rows with each of `placed` before the item it names, in time; what one run asked at once is one line. */
function withPlaced(items: readonly TeamItem[], placed: readonly Placed[]): TeamItem[] {
  const at = new Map<number, Placed[]>();
  for (const each of placed) at.set(each.before, [...(at.get(each.before) ?? []), each]);
  const out: TeamItem[] = [];
  for (let i = 0; i <= items.length; i += 1) {
    for (const { item } of (at.get(i) ?? []).toSorted((a, b) => a.at - b.at)) {
      const last = out.at(-1)?.team;
      const next = item.team!;
      if (
        last?.kind === "asked" &&
        next.kind === "asked" &&
        last.asks[0]!.runId === next.asks[0]!.runId
      )
        out[out.length - 1] = {
          ...out.at(-1)!,
          team: { kind: "asked", asks: [...last.asks, ...next.asks] },
        };
      else out.push(item);
    }
    if (i < items.length) out.push(items[i]!);
  }
  return out;
}

type Chain = { runs: Run[]; asks: TeamAsk[] };

/** The lead's runs that belong together: the one a message started, and each an answer to it started. */
function chainsOf(
  runs: readonly Run[],
  asks: ReadonlyMap<string, TeamAsk>,
  startedBy: (itemId: string) => TeamAsk | undefined,
): Chain[] {
  const of = new Map<string, Chain>();
  const chains: Chain[] = [];
  for (const run of runs) {
    if (run.state === "cancelled") continue;
    const asker = run.anchorItemId === null ? undefined : startedBy(run.anchorItemId);
    let chain = asker?.runId == null ? undefined : of.get(asker.runId);
    if (chain === undefined) chains.push((chain = { runs: [], asks: [] }));
    chain.runs.push(run);
    of.set(run.id, chain);
  }
  for (const ask of asks.values()) if (ask.runId !== null) of.get(ask.runId)?.asks.push(ask);
  return chains;
}

/**
 * The lead's runs that say no more than the chat does: one that read an answer and said nothing with
 * more to come, or maybe to come, and one a Stop's own line names. The last to end with no words is
 * still told.
 */
function quietRuns(
  items: readonly TranscriptItem[],
  chains: readonly Chain[],
  rowOf: Rows,
): Set<string> {
  const spoke = new Set(items.flatMap((item) => (item.runId && says(item) ? [item.runId] : [])));
  const quiet = new Set(
    items.flatMap((item) => (item.teamStopped ?? []).map((each) => each.runId)),
  );
  for (const { runs, asks } of chains)
    for (const [at, run] of runs.entries())
      if (
        run.state === "completed" &&
        !spoke.has(run.id) &&
        (at < runs.length - 1 || asks.some((ask) => isOpen(ask) || isUnknown(ask, rowOf)))
      )
        quiet.add(run.id);
  return quiet;
}

type Rows = ReadonlyMap<string, { at: number; row: string; kind: "answer" | "ended" }>;

/** Neither the chat nor a read says yet what became of it. */
const isUnknown = (ask: TeamAsk, rowOf: Rows) => ask.stand === null && !rowOf.has(ask.taskKey);

/**
 * The lead's closing answer of each message, by its item: its last answer that came once nothing it
 * had asked for by then was still out, and others had answered.
 */
function closingsOf(
  items: readonly TeamItem[],
  runs: readonly Run[],
  asks: ReadonlyMap<string, TeamAsk>,
  chains: readonly Chain[],
  rowOf: Rows,
): Map<string, TeamClosing> {
  const closing = new Map<string, TeamClosing>();
  const askedAt = new Map(
    items.flatMap((item, at) =>
      item.team?.kind === "asked" ? item.team.asks.map((ask) => [ask.taskKey, at] as const) : [],
    ),
  );
  // Where a Stop's line says a run ended: it has no row of its own.
  const haltedAt = new Map(
    items.flatMap((item, at) =>
      (item.teamStopped ?? []).flatMap(({ taskKey, was }) =>
        was === "answered" ? [] : [[taskKey, at] as const],
      ),
    ),
  );
  const last = new Map<string, number>();
  items.forEach((item, at) => {
    if (item.role === "assistant" && item.runId && !item.progress && says(item))
      last.set(item.runId, at);
  });
  for (const chain of chains) {
    if (chain.asks.length === 0) continue;
    for (const run of chain.runs.toReversed()) {
      const at = last.get(run.id);
      if (run.state !== "completed" || at === undefined) continue;
      const before = chain.asks.filter((ask) => (askedAt.get(ask.taskKey) ?? -1) < at);
      const settled = (ask: TeamAsk) => {
        const row = rowOf.get(ask.taskKey);
        // Told late: the chat had gone on without it by then.
        const told = row && items[row.at]!.team;
        if (told?.kind === "answer") return row!.at < at || told.late === true;
        if (isOpen(ask) || isUnknown(ask, rowOf)) return false;
        const ended = row?.at ?? haltedAt.get(ask.taskKey);
        if (ended !== undefined) return ended < at;
        const [over, said] = [ask.stand?.run?.endedAt, items[at]!.timestamp];
        return over == null || said === null || over <= said;
      };
      /** It ended with no answer, as the record says: of any other nothing is said. */
      const silent = (ask: TeamAsk) =>
        rowOf.get(ask.taskKey)?.kind === "ended" ||
        (ask.stand !== null && SILENT.has(ask.stand.state));
      const answered = before.filter((ask) => {
        const row = rowOf.get(ask.taskKey);
        return row?.kind === "answer" && row.at < at;
      });
      if (answered.length === 0 || !before.every(settled)) continue;
      const each = (list: readonly TeamAsk[]) => [
        ...new Map(
          list.map(({ botId, taskKey }) => [botId, { botId, row: rowOf.get(taskKey)!.row }]),
        ).values(),
      ];
      const later = before.filter((ask) => {
        const row = rowOf.get(ask.taskKey);
        return row?.kind === "answer" && row.at > at;
      });
      const heard = new Set(
        [...answered, ...later, ...before.filter((ask) => !silent(ask))].map(({ botId }) => botId),
      );
      closing.set(items[at]!.id, {
        answered: each(answered),
        out: [...new Set(before.map(({ botId }) => botId))].filter((botId) => !heard.has(botId)),
        later: each(later),
      });
      break;
    }
  }
  return closing;
}

const URGENT: readonly TeamMemberState[] = [
  ...([
    "needs",
    "working",
    "paused",
    "waiting",
    "failed",
    "no-answer",
    "stopped",
    "answered",
  ] as const),
];

function atWorkOf(
  transcript: Transcript,
  leadId: string,
  asks: ReadonlyMap<string, TeamAsk>,
  chains: readonly Chain[],
  rowOf: Rows,
  answers: ReadonlyMap<string, Extract<TeamEntry, { kind: "answer" }>>,
  paused: readonly string[],
): TeamAtWork | null {
  const active = activeRun(transcript);
  const going = chains.filter(
    ({ runs, asks: asked }) => (active && runs.includes(active)) || asked.some(isOpen),
  );
  const chained = new Set(going.flatMap((chain) => chain.asks));
  // Those a person named, and those of a run that isn't loaded, with whom else that run asked.
  const others = [...asks.values()].filter((ask) => isOpen(ask) && !chained.has(ask));
  if (going.length === 0 && others.length === 0 && !active) return null;
  const unloaded = new Set(others.flatMap(({ runId }) => runId ?? []));
  const members = new Map<string, TeamMember>();
  const asked = [
    ...chained,
    ...[...asks.values()].filter(
      (ask) => others.includes(ask) || (ask.runId !== null && unloaded.has(ask.runId)),
    ),
  ];
  for (const ask of asked) {
    const state =
      ask.stand?.state === "queued" && paused.includes(ask.botId) ? "paused" : memberState(ask);
    if (state === null) continue;
    const row = rowOf.get(ask.taskKey)?.row ?? null;
    const next: TeamMember = {
      ...{ botId: ask.botId, state },
      at: state === "answered" ? (answers.get(ask.taskKey)?.at ?? null) : null,
      row: state === "needs" ? needsRow(ask.taskKey) : row,
      ...(ask.stand?.run?.error?.kind === "usage-limit" && { usedUp: true }),
    };
    const known = members.get(ask.botId);
    if (!known || URGENT.indexOf(state) <= URGENT.indexOf(known.state))
      members.set(ask.botId, next);
  }
  const alone = going.length === 0 && !active && unloaded.size === 0;
  const starts = [
    ...going.flatMap(({ runs }) => runs[0]?.startedAt ?? []),
    ...others.map(({ at }) => at),
  ];
  return {
    members: [
      ...(alone
        ? []
        : [{ botId: leadId, state: leadState(transcript, active, asked), at: null, row: null }]),
      ...members.values(),
    ],
    alone,
    startedAt: starts.length ? Math.min(...starts) : null,
  };
}

function memberState({ stand }: TeamAsk): TeamMemberState | null {
  switch (stand?.state) {
    case "waiting":
      return "needs";
    case "queued":
    case "working":
      return "working";
    case "answered":
      return "answered";
    case "no-reply":
      return "no-answer";
    case "failed":
    case "stopped":
      return stand.state;
    default:
      return null;
  }
}

function leadState(
  transcript: Transcript,
  active: Run | undefined,
  asked: readonly TeamAsk[],
): TeamMemberState {
  if (!active) return "waiting";
  // One that waits for someone else is at work for anyone here, as the engine says of the others.
  if (active.state === "waiting") return onlyOthers(active, transcript) ? "working" : "needs";
  // A call that waits for the other bot's answer: the lead does nothing until it comes.
  const calls = active.steps.filter((step) => step.kind === "tool" && step.status === "running");
  const waits = calls.length > 0 && calls.every((step) => step.messaged !== undefined);
  return waits && asked.some(isOpen) ? "waiting" : "working";
}
