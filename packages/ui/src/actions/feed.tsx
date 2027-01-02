// Where the action cards go (docs/design/conversation.md, sections 1 and 7):
// each run's ordered record, from the history item that holds it or from the
// engine's live run, goes through the engine's one grouping (`groupFeed`), so
// a live run and a reload draw the same cards. The Messaged and T3 Code cards
// take their call's place in the column, an approval follows the call it
// names, and a question card takes its `ask_user` call's place. On the engine
// a run's action cards are one block under its line, while it works and once
// it ends (#4730). With "Show commands" off (7.11) the action cards leave the
// conversation, and the reasoning that led to them stays at their place. With
// "Show thinking" off, no reasoning is drawn.

import {
  actionWords,
  askUserQuestionId,
  callFromBlock,
  callSteps,
  callsOf,
  callFromStep,
  draftDiscarded,
  drawsDraftCard,
  groupFeed,
  isTerminal,
  kindOf,
  lineOf,
  mergeThoughts,
  readingContextOf,
  retentionAccount,
  type ActionCall,
  type CallSteps,
  type RetentionAccount,
  runLineOf,
  staysInView,
  type Thought,
  segmentFromStep,
  splitDrafts,
  replyRow,
  textPlaced,
  type FeedEntry,
  type FeedGroup,
  type FeedMember,
  type Preamble,
  type ReadingContext,
  type Run,
  type Step,
  type Transcript,
  type TranscriptItem,
  type ChatFile,
  type ChatPicture,
  type RoutineBrief,
  waitsForWords,
  widgetsByRun,
} from "@clawtrate/core";
import {
  createContext,
  memo,
  useContext,
  useEffect,
  useMemo,
  useRef,
  type ComponentProps,
  type ReactNode,
} from "react";
import {
  CardFor,
  CardThoughtContext,
  PlacedCardsContext,
  coversQuestion,
  refKey,
  useScopeCards,
  type CardRef,
} from "../cards/index.ts";
import { LIVE_FOLD, openLiveFold, runLine, runOfWorkingLine } from "../folds.ts";
import { scrollToMessage } from "../reading-line.ts";
import { DraftCompare, draftKey, type DraftChoice } from "../cards/DraftCompare.tsx";
import { WithDrafts } from "../cards/DraftCard.tsx";
import { fullDate } from "../format.ts";
import { Markdown } from "../Markdown.tsx";
import { MessageBoundary, MessageWords, tooDeep } from "../MessageBoundary.tsx";
import { MessageUnit, useMessageEnv } from "../Messages.tsx";
import { CutMarkdown, CutNotice, cutOf, type CutRef } from "../whole-text.tsx";
import { BotFiles } from "../BotFiles.tsx";
import { WithLinkSites } from "../LinkSites.tsx";
import { Pictures } from "../Pictures.tsx";
import { StatusLine } from "../StatusLine.tsx";
import { SkillNoteLine, type SkillNoteItem } from "../SkillNotes.tsx";
import { useShowCommands, useShowThinking } from "../preferences.ts";
import {
  ActionEnvContext,
  ActionGroup,
  ActionsLine,
  CurrentAction,
  ChangeLines,
  RunLineView,
  RunRecord,
  ThoughtLine,
  actionDomId,
  type ActionEnv,
} from "./ActionCards.tsx";
import { useEngineMachine } from "../bridge.tsx";
import { callSelector, type CallRef } from "../work/links.tsx";
import {
  appToRetry,
  callsClawtrateTool,
  failedCallEndedOn,
  failedCallKept,
  unsentFileCalls,
} from "../live.ts";
import { WidgetCard } from "../widgets/WidgetCard.tsx";
import { MemoryReceipts } from "../memory/MemoryReceipt.tsx";
import { OwnChanges } from "../bots/OwnChanges.tsx";
import type { OwnChange } from "../bots/own-changes.ts";
import { BriefReply } from "../brief/BriefReply.tsx";
import { drawnBrief } from "../brief/words.ts";

/** What a non-action entry of a record is. */
export type FeedRef =
  | {
      t: "text";
      text: string;
      messageId?: string | undefined;
      /** The bubble shows only the start of its words (#1257). */
      cut?: CutRef | undefined;
      /** The pictures the message of this bubble carried, drawn under it (F-535). */
      pictures?: ChatPicture[];
      /** The other files it carried, drawn under them (F-115). */
      files?: ChatFile[];
      /** The bubble's timestamp, also used by the pane for files it carried. */
      sentAt?: number | null;
      /** A brief a brief routine published, drawn as the brief in place of its words. */
      brief?: RoutineBrief | undefined;
    }
  | { t: "preamble"; preamble: Preamble }
  | { t: "reply"; run: Run }
  | { t: "card"; ref: CardRef }
  /** Actions the run reported that are not kept here, at their place. */
  | { t: "gap"; count: number };

type Groups = FeedGroup<FeedRef>[];

/** The pictures (by id) and files of an item drawn with a bubble; the rest go under the turn. */
type Placed = { pictures: ReadonlySet<string>; files: ReadonlySet<ChatFile> };

type Feeds = {
  widgets: Map<string, string[]>;
  /** The groups of each assistant history item, by item id, and the pictures drawn with a bubble. */
  items: Map<string, { groups: Groups; revision: number; placed: Placed }>;
  /** The groups of each run drawn from the engine, by run id. */
  runs: Map<string, { groups: Groups; revision: number }>;
  /** Each run's account of what is drawn (`retentionAccount`), and its drawn calls the engine holds. */
  accounts: Map<string, { account: RetentionAccount; calls: ActionCall[] }>;
  /**
   * Each run's action cards, in order, that leave the conversation: with commands shown, for the
   * run's block (`blocks`); without (7.11), only a folded run's live row draws them, and any other
   * run's are not drawn (#3888).
   */
  hidden: Map<string, { groups: Groups; revision: number }>;
  /** With commands shown, the runs whose actions are one block under their line (`blockFeed`). */
  blocks: ReadonlySet<string>;
  /**
   * The runs that called a recognized Clawtrate tool (`callsClawtrateTool`): without commands shown
   * their cards are kept for their live row, and with them shown their line is a pill.
   */
  toolRuns: ReadonlySet<string>;
  /**
   * The runs whose failed call they ended on stays in view with the reason its row shows: their
   * failed-turn card points to no Details for it (#3339).
   */
  reasonsInView: ReadonlySet<string>;
  /** Each such run's failed call that stays in view, by its id, whatever Show commands says. */
  keptCalls: ReadonlyMap<string, string>;
};

const FeedsContext = createContext<Feeds | null>(null);

/** Whether a run's failed call is in view with its reason (`Feeds.reasonsInView`). */
export const useReasonInView = (runId: string): boolean =>
  useContext(FeedsContext)?.reasonsInView.has(runId) ?? false;

/** The run's failed call that stays in view whatever Show commands says (`Feeds.keptCalls`). */
export const useKeptCall = (runId: string): string | undefined =>
  useContext(FeedsContext)?.keptCalls.get(runId);

function useFeeds(): Feeds {
  const feeds = useContext(FeedsContext);
  if (!feeds) throw new Error("the transcript's feeds need an ActionScope");
  return feeds;
}

/**
 * The run an assistant history item belongs to: by its calls, else by the run it names, else by
 * the user message before it, which after a steer is the steer, never the run's own message.
 */
function runOfItem(
  item: TranscriptItem,
  previousUser: string | null,
  index: CallSteps,
  runs: Run[],
): Run | undefined {
  for (const block of item.blocks) {
    if (block.kind === "tool-call") {
      const found = index.get(block.callId, item.runId);
      if (found) return found.run;
    }
  }
  const named = item.runId === undefined ? undefined : runs.find((run) => run.id === item.runId);
  if (named) return named;
  return previousUser ? runs.find((run) => run.anchorItemId === previousUser) : undefined;
}

type CardsFor = {
  card: (callId: string, runId: string | null) => CardRef | null;
  approvals: (callId: string) => CardRef[];
  /**
   * The question card an `ask_user` call asked, by the gateway's question id
   * for that call (`askUserQuestionId`), never by order; null when none was
   * registered (a call that failed first is an ordinary failed action).
   */
  question: (callId: string, runId: string | null) => CardRef | null;
  /** The question cards of a run not placed yet, oldest first: placed by when they arrived. */
  questions: (runId: string) => CardRef[];
  /** Cards already placed in some run's column: each card is placed once. */
  taken: Set<string>;
  /** When a card arrived, as the gateway reported it. */
  arrivedAt: (ref: CardRef) => number | null;
};

/** A tool call as an entry: its card when it has one, else its action; then any approval it waits on. */
function callEntries(
  callId: string,
  name: string,
  action: () => FeedEntry<FeedRef>,
  cards: CardsFor,
  runId: string | null,
): FeedEntry<FeedRef>[] {
  const card = cards.card(callId, runId);
  const out: FeedEntry<FeedRef>[] = [];
  if (card && cards.taken.has(refKey(card))) return out;
  if (card) cards.taken.add(refKey(card));
  const question = !card && name === "ask_user" ? cards.question(callId, runId) : null;
  if (card) out.push({ type: "card", id: callId, ref: { t: "card", ref: card } });
  else if (question && !cards.taken.has(refKey(question))) {
    cards.taken.add(refKey(question));
    out.push({ type: "break", id: refKey(question), ref: { t: "card", ref: question } });
  } else if (!question) out.push(action());
  for (const approval of cards.approvals(callId)) {
    if (cards.taken.has(refKey(approval))) continue;
    cards.taken.add(refKey(approval));
    out.push({ type: "break", id: refKey(approval), ref: { t: "card", ref: approval } });
  }
  return out;
}

/**
 * Whether the engine's run already draws text block `i` of its history item: the text right before
 * a call the engine places text beside, known by that call's id, never by its words. No history
 * row names an item of the `assistant` stream. The reply's own row is known only by where it
 * stands (`replyRow`); every other text of the run is drawn from history, even while the engine
 * still streams it as the reply: drawn twice until the run ends, rather than text the person
 * already read disappearing.
 */
function shownByEngine(run: Run, blocks: TranscriptItem["blocks"], i: number): boolean {
  const next = blocks.slice(i + 1).find((block) => block.kind !== "reasoning");
  return (
    next?.kind === "tool-call" && (run.preambles ?? []).some((p) => p.beforeCall === next.callId)
  );
}

const gap = (id: string, count: number): FeedEntry<FeedRef> => ({
  type: "break",
  id,
  ref: { t: "gap", count },
});

/**
 * Every call a run's transcript draws, in order, from the engine's record and
 * history's rows alike, with the entry that draws it and the list it is in:
 * what the run line and the gap lines are counted from (`retentionAccount`).
 */
type Drawn = {
  ids: string[];
  at: Map<string, { entry: FeedEntry<FeedRef>; list: FeedEntry<FeedRef>[] }>;
};

class Tally {
  private readonly runs = new Map<string, Drawn>();
  add(
    runId: string | null | undefined,
    callId: string,
    list: FeedEntry<FeedRef>[],
    entry: FeedEntry<FeedRef>,
  ) {
    if (!runId) return;
    const run: Drawn = this.runs.get(runId) ?? { ids: [], at: new Map() };
    this.runs.set(runId, run);
    if (run.at.has(callId)) return;
    run.ids.push(callId);
    run.at.set(callId, { entry, list });
  }
  /** The entry that draws a call of a run. */
  entryOf(runId: string, callId: string): FeedEntry<FeedRef> | undefined {
    return this.runs.get(runId)?.at.get(callId)?.entry;
  }
  ids(runId: string): string[] {
    return this.runs.get(runId)?.ids ?? [];
  }
  /** Lines where actions are missing: before the call they preceded, and after the last drawn. */
  placeGaps(run: Run, account: RetentionAccount) {
    const drawn = this.runs.get(run.id);
    if (!drawn) return;
    for (const [callId, count] of account.before) {
      const at = drawn.at.get(callId);
      if (!at) continue;
      at.list.splice(at.list.indexOf(at.entry), 0, gap(`gap:${callId}`, count));
    }
    if (account.atEnd > 0) {
      const last = drawn.at.get(drawn.ids.at(-1)!);
      if (last)
        last.list.splice(
          last.list.indexOf(last.entry) + 1,
          0,
          gap(`gap:${run.id}:end`, account.atEnd),
        );
    }
  }
}

/** The last bubble of the message with this id, or -1. */
const bubbleOf = (entries: FeedEntry<FeedRef>[], messageId: string | undefined) =>
  messageId
    ? entries.findLastIndex(
        (entry) =>
          entry.type === "bubble" && entry.ref.t === "text" && entry.ref.messageId === messageId,
      )
    : -1;

/**
 * Each picture of an item goes under the last bubble of the message that carried
 * it, so a picture a bot sent with its message tool shows with that message, not
 * after what the bot did next (F-535). Returns the pictures placed; the rest stay
 * under the turn.
 */
export function placePictures(
  item: TranscriptItem,
  entries: FeedEntry<FeedRef>[],
): ReadonlySet<string> {
  const placed = new Set<string>();
  for (const picture of item.pictures ?? []) {
    const at = bubbleOf(entries, picture.messageId);
    const entry = entries[at];
    if (entry?.type !== "bubble" || entry.ref.t !== "text") continue;
    entries[at] = {
      ...entry,
      ref: { ...entry.ref, pictures: [...(entry.ref.pictures ?? []), picture] },
    };
    placed.add(picture.artifactId);
  }
  return placed;
}

/** The same for the item's other files (F-115), after its pictures. Returns the files placed. */
export function placeFiles(
  item: TranscriptItem,
  entries: FeedEntry<FeedRef>[],
): ReadonlySet<ChatFile> {
  const placed = new Set<ChatFile>();
  for (const file of item.files ?? []) {
    const at = bubbleOf(entries, file.messageId);
    const entry = entries[at];
    if (entry?.type !== "bubble" || entry.ref.t !== "text") continue;
    entries[at] = {
      ...entry,
      ref: { ...entry.ref, files: [...(entry.ref.files ?? []), file], sentAt: item.timestamp },
    };
    placed.add(file);
  }
  return placed;
}

/** An assistant history item's record, or the calls before an answer or steer (`followsCall`). */
function itemEntries(
  item: TranscriptItem,
  run: Run | undefined,
  index: CallSteps,
  skip: ReadonlySet<string>,
  cards: CardsFor,
  tally: Tally,
  fromEngine = false,
  record: EngineRecord | null = null,
  /** The text block that holds the run's reply (`replyRow`), or -1. */
  reply = -1,
): FeedEntry<FeedRef>[] {
  const reasoningSteps = run ? run.steps.filter((s) => s.kind === "reasoning") : [];
  const reasoningBlocks = item.blocks.filter((b) => b.kind === "reasoning").length;
  // The engine's derived reasoning ids, when its run holds the same blocks.
  const engineIds = reasoningSteps.length === reasoningBlocks;
  const entries: FeedEntry<FeedRef>[] = [];
  let r = 0;
  // A bubble is keyed by its text, not its place, so a block history adds before it keeps it.
  const seen = new Map<string, number>();
  // A brief its reply carries, drawn once, in place of the reply's words, when the state kept it
  // whole.
  let brief = drawnBrief(item);
  // The calls the engine's record places before this message come first (`followsCall`). The bot
  // thinks on a person's answer or steer only after it: its reasoning after the last call is not
  // drawn here.
  if (record && item.followsCall)
    record.through(item.followsCall, entries, item.role === "assistant");
  if (item.role !== "assistant") return entries;
  item.blocks.forEach((block, i) => {
    if (block.kind === "text") {
      // The engine already shows this text for its run, before the call it came with, or as its
      // reply.
      if (fromEngine && run && (i === reply || shownByEngine(run, item.blocks, i))) return;
      // The calls no row holds come before the reply, where the run made them.
      if (record && i === reply) record.rest(entries);
      const head = block.text.slice(0, 64);
      const n = (seen.get(head) ?? 0) + 1;
      seen.set(head, n);
      if (block.text.trim()) {
        entries.push({
          type: "bubble",
          id: `${item.id}:t:${n}:${head}`,
          ref: {
            t: "text",
            text: block.text,
            sentAt: item.timestamp,
            messageId: block.messageId,
            cut: cutOf(item, i),
            ...(brief && { brief }),
          },
        });
        brief = null;
      }
    } else if (block.kind === "reasoning") {
      if (fromEngine) return;
      const step = engineIds ? reasoningSteps[r] : undefined;
      r += 1;
      entries.push({
        type: "reasoning",
        segment: step
          ? { ...segmentFromStep(step, run?.id), text: block.text }
          : { id: `${item.id}:r${i}`, text: block.text, startedAt: null, endedAt: null },
      });
    } else if (!skip.has(block.callId)) {
      const found = index.get(block.callId, run?.id);
      // Calls the engine holds that history's rows here no longer do come first, in the run's order.
      if (record && found) record.before(found.step, entries);
      record?.drawn.add(block.callId);
      const drawn = callEntries(
        block.callId,
        block.name,
        () => ({
          type: "action",
          // Of its run without its step too, so what is open of it stays when the step goes or comes.
          call: { ...(run && { runId: run.id }), ...callFromBlock(block, found?.step, found?.run) },
        }),
        cards,
        run?.id ?? found?.run.id ?? null,
      );
      if (drawn[0]) tally.add(run?.id ?? found?.run.id, block.callId, entries, drawn[0]);
      entries.push(...drawn);
    }
  });
  if (record?.last) record.rest(entries);
  return entries;
}

/**
 * A run's record in the engine, for the history items that draw it: the
 * calls their rows no longer hold (an item keeps at most
 * `MAX_BLOCKS_PER_ITEM` blocks) are drawn from the engine's steps in the
 * run's order, so nothing it kept is dropped silently, and where it kept
 * nothing a line says how many actions are not kept. On the engine, whose
 * rows hold no reasoning, the run's reasoning is drawn with its calls.
 */
type EngineRecord = {
  drawn: Set<string>;
  /** Draw the run's calls not in any row, before this step, not drawn yet. */
  before: (step: Step, entries: FeedEntry<FeedRef>[]) => void;
  /**
   * Draw the run's calls not in any row, up to and with this call, and with `thought` its reasoning
   * after, not drawn yet.
   */
  through: (callId: string, entries: FeedEntry<FeedRef>[], thought: boolean) => void;
  /** Draw every call not drawn yet: after the run's last item. */
  rest: (entries: FeedEntry<FeedRef>[]) => void;
  /** This item is the run's last. */
  last: boolean;
};

function engineRecord(
  run: Run,
  inRows: ReadonlySet<string>,
  drawn: Set<string>,
  last: boolean,
  tally: Tally,
  reasoning: boolean,
): EngineRecord {
  const steps = run.steps.filter(
    (step) => (step.kind === "tool" && step.toolCallId) || (reasoning && step.kind === "reasoning"),
  );
  const key = (step: Step) => step.toolCallId ?? step.id;
  const draw = (these: Step[], entries: FeedEntry<FeedRef>[]) => {
    for (const step of these) {
      drawn.add(key(step));
      if (step.kind === "reasoning") {
        entries.push({ type: "reasoning", segment: segmentFromStep(step, run.id) });
        continue;
      }
      const entry: FeedEntry<FeedRef> = { type: "action", call: callFromStep(step, run) };
      tally.add(run.id, step.toolCallId!, entries, entry);
      entries.push(entry);
    }
  };
  const missing = (step: Step) => !inRows.has(key(step)) && !drawn.has(key(step));
  return {
    drawn,
    last,
    before: (step, entries) => draw(steps.slice(0, steps.indexOf(step)).filter(missing), entries),
    through: (callId, entries, thought) => {
      const at = steps.findIndex((step) => step.toolCallId === callId);
      if (at === -1) return;
      // The reasoning after the call came before a bot's message too: an agent thinks, then writes.
      const next = thought ? steps.findIndex((step, i) => i > at && step.kind === "tool") : at + 1;
      draw(steps.slice(0, next === -1 ? undefined : next).filter(missing), entries);
    },
    rest: (entries) => draw(steps.filter(missing), entries),
  };
}

/** A run the engine holds: its steps, its text beside calls, its unplaced cards, its reply. */
function runEntries(
  run: Run,
  cards: CardsFor,
  rest: CardRef[],
  tally: Tally,
): FeedEntry<FeedRef>[] {
  const entries: FeedEntry<FeedRef>[] = [];
  const preambles = [...(run.preambles ?? [])];
  const preamble = (p: Preamble) =>
    entries.push({ type: "bubble", id: `preamble:${p.id}`, ref: { t: "preamble", preamble: p } });
  for (const step of run.steps) {
    if (step.kind === "reasoning") {
      entries.push({ type: "reasoning", segment: segmentFromStep(step, run.id) });
      continue;
    }
    // Text written before this call, by its call id: dropping older steps never moves it.
    for (const p of preambles.filter((each) => each.beforeCall === step.toolCallId)) preamble(p);
    if (!step.toolCallId) continue;
    const drawn = callEntries(
      step.toolCallId,
      step.toolName ?? "",
      () => ({ type: "action", call: callFromStep(step, run) }),
      cards,
      run.id,
    );
    if (drawn[0]) tally.add(run.id, step.toolCallId, entries, drawn[0]);
    entries.push(...drawn);
  }
  const calls = new Set(run.steps.map((step) => step.toolCallId));
  preambles.filter((p) => p.beforeCall === null || !calls.has(p.beforeCall)).forEach(preamble);
  // A card that names no call of the run takes its place by when it arrived, among the calls.
  for (const ref of [...rest, ...cards.questions(run.id)]) {
    if (cards.taken.has(refKey(ref))) continue;
    cards.taken.add(refKey(ref));
    const at = cards.arrivedAt(ref);
    const entry: FeedEntry<FeedRef> = { type: "break", id: refKey(ref), ref: { t: "card", ref } };
    const before =
      at === null
        ? -1
        : entries.findIndex(
            (e) => e.type === "action" && e.call.startedAt !== null && e.call.startedAt > at,
          );
    if (before === -1) entries.push(entry);
    else entries.splice(before, 0, entry);
  }
  // The run's text is an item a call placed as the text beside it: that bubble, not a reply, and
  // not drawn twice. Known by the item's id, never its words.
  if (run.text.trim() && !textPlaced(run))
    entries.push({ type: "bubble", id: `reply:${run.id}`, ref: { t: "reply", run } });
  return entries;
}

/** A message's text, as compared with a reply's: trimmed at its ends, its line breaks and indents kept. */
const sameText = (text: string) => text.trim();

/**
 * A message on a channel whose text is a reply the run draws beside it is
 * marked, so its line leaves the text out (7.11): the reply says it once.
 */
export function markRepeats(lists: FeedEntry<FeedRef>[][], ctx: ReadingContext) {
  const said = new Set<string>();
  for (const entries of lists)
    for (const entry of entries) {
      if (entry.type !== "bubble") continue;
      const ref = entry.ref;
      const text =
        ref.t === "text"
          ? ref.text
          : ref.t === "preamble"
            ? ref.preamble.text
            : ref.t === "reply"
              ? ref.run.text
              : "";
      if (text.trim()) said.add(sameText(text));
    }
  if (!said.size) return;
  for (const entries of lists)
    entries.forEach((entry, i) => {
      if (entry.type !== "action" || kindOf(entry.call, ctx).kind !== "channel") return;
      const message = entry.call.args.message;
      if (typeof message === "string" && message.trim() && said.has(sameText(message)))
        entries[i] = { ...entry, call: { ...entry.call, repeatsReply: true } };
    });
}

/**
 * Without commands shown (7.11): a record's action cards, and the lines of
 * actions not kept, leave the conversation for its run line's list. The
 * reasoning that led to them stays where it was, one "Thought" line for each
 * stretch between the bot's words, and leaves the cards so it is not drawn
 * twice. In a run still going, reasoning with nothing after it yet is the
 * status line's (section 5), not a line. An action that waits for the person
 * (`staysInView`) keeps its card in the conversation, a fold with such a
 * member keeps the whole fold, and neither is in the run line's list. An
 * action that went wrong takes the same path as any other.
 */
export function quietFeed(
  groups: Groups,
  live: boolean,
  ctx: ReadingContext = {},
  /** A call that stays in view as well: the failed call a folded run ended on. */
  keeps: (call: ActionCall) => boolean = () => false,
): { shown: Groups; hidden: Groups } {
  const shown: Groups = [];
  const hidden: Groups = [];
  let pending: Thought[] = [];
  const flush = (place: "reply" | "end") => {
    if (!pending.length) return;
    const thought = mergeThoughts(pending);
    shown.push({ type: "thought", key: thought.id, thought, place });
    pending = [];
  };
  // An action that waits for the person stays in view as its card (7.11).
  const inView = (call: ActionCall) => staysInView(lineOf(call, ctx).outcome) || keeps(call);
  for (const group of groups) {
    if (
      (group.type === "action" && inView(group.call)) ||
      (group.type === "fold" && group.members.some((m) => inView(m.call)))
    ) {
      flush("reply");
      shown.push(group);
    } else if (group.type === "action") {
      if (group.thought) pending.push(group.thought);
      hidden.push({ ...group, thought: null });
    } else if (group.type === "fold") {
      for (const member of group.members) if (member.thought) pending.push(member.thought);
      hidden.push({ ...group, members: group.members.map((m) => ({ ...m, thought: null })) });
    } else if (group.type === "break" && group.ref.t === "gap") hidden.push(group);
    else if (group.type === "thought") {
      if (!(live && group.place === "end")) pending.push(group.thought);
    } else {
      flush("reply");
      shown.push(group);
    }
  }
  flush("end");
  return { shown, hidden };
}

/**
 * What one record draws in the conversation (`shown`) and what goes to its run
 * line's list (`hidden`), by the two switches of 7.11. With both on, the
 * record's groups are drawn as they are, except that in a run still going the
 * reasoning with nothing after it yet is the status line's (section 5), not a
 * line, as without commands shown.
 */
export function viewGroups(
  groups: Groups,
  view: { commands: boolean; thinking: boolean; live: boolean },
  ctx: ReadingContext = {},
  keeps?: (call: ActionCall) => boolean,
): { shown: Groups; hidden: Groups } {
  const thought = view.thinking ? groups : withoutThinking(groups);
  if (view.commands)
    return {
      shown: view.live
        ? thought.filter((g) => !(g.type === "thought" && g.place === "end"))
        : thought,
      hidden: [],
    };
  return quietFeed(thought, view.live, ctx, keeps);
}

/**
 * With commands shown, a run on the engine keeps what it did in one block under its line, while it
 * works and once it ends (#4730): its actions, its thinking and the lines of actions not kept, in
 * time order. `lists` are the run's records in order; `shown` is what the conversation draws of
 * each. The bot's words, the cards and the person's messages between them stay there, and so does
 * an action that waits for the person or that the run failed on (`keeps`), with the thinking that
 * led to it inside its card. In a run still going, thinking with nothing after it yet is the
 * status line's (section 5).
 */
export function blockFeed(
  lists: FeedEntry<FeedRef>[][],
  view: { thinking: boolean; live: boolean },
  ctx: ReadingContext = {},
  keeps: (call: ActionCall) => boolean = () => false,
): { shown: Groups[]; block: Groups } {
  const records = view.thinking
    ? lists
    : lists.map((entries) => entries.filter((entry) => entry.type !== "reasoning"));
  const block: FeedEntry<FeedRef>[] = [];
  const shown = records.map((entries) => {
    let leadsToShown = false;
    const stays = entries.map(() => true);
    for (let i = entries.length - 1; i >= 0; i--) {
      const entry = entries[i]!;
      if (entry.type === "action")
        leadsToShown = staysInView(lineOf(entry.call, ctx).outcome) || keeps(entry.call);
      else if (entry.type === "card") leadsToShown = false;
      if (entry.type === "action" || entry.type === "reasoning") stays[i] = leadsToShown;
      else if (entry.type === "break") stays[i] = entry.ref.t !== "gap";
    }
    block.push(...entries.filter((_, i) => !stays[i]));
    return groupFeed(
      entries.filter((_, i) => stays[i]),
      ctx,
    );
  });
  const thinkingNow = new Set<FeedEntry<FeedRef>>();
  if (view.live)
    for (const entry of records.flat().reverse()) {
      if (entry.type !== "reasoning") break;
      thinkingNow.add(entry);
    }
  return {
    shown,
    block: groupFeed(
      block.filter((entry) => !thinkingNow.has(entry)),
      ctx,
    ),
  };
}

/**
 * Without "Show thinking" (7.11): no "Thought" line, and no reasoning inside a
 * card, a fold or a line of actions.
 */
function withoutThinking(groups: Groups): Groups {
  return groups.flatMap((group): Groups => {
    switch (group.type) {
      case "thought":
        return [];
      case "action":
      case "card":
        return [{ ...group, thought: null }];
      case "fold":
        return [{ ...group, members: group.members.map((m) => ({ ...m, thought: null })) }];
      default:
        return [group];
    }
  });
}

/**
 * Builds the feed of every run the transcript draws, once per change, and
 * gives the cards what they share. `engineRuns` are the runs drawn from the
 * engine (the active run, and a finished one history does not hold yet);
 * everything else is drawn from history.
 */
export function ActionScope({
  taskKey,
  transcript,
  engineRuns,
  drawnReplies,
  lost,
  readOnly,
  effort = null,
  runEfforts,
  quick,
  ctx: given,
  children,
}: {
  taskKey: string;
  transcript: Transcript;
  engineRuns: Run[];
  drawnReplies?: readonly string[];
  lost: boolean;
  readOnly: boolean;
  /** The reasoning effort the task asks for, for the run line's record. */
  effort?: string | null;
  /** The effort each run asked for, by run id, as recorded when it was first seen under way (F-044). */
  runEfforts?: ReadonlyMap<string, string | null>;
  /** The calls that have just ended and still say they run (`useQuickSteps`). */
  quick?: ReadonlySet<string> | undefined;
  ctx: ReadingContext;
  children: ReactNode;
}) {
  // The gateway's name map, tool inventory and workspace root: what the reading may know at a start.
  const { mcpTools, builtinTools, workspaceRoot, runsOn, approvals, questions } = transcript;
  // Commands and raw calls only when the person chose to see them (7.11).
  const [commandsShown] = useShowCommands();
  const quiet = !commandsShown;
  // Reasoning only when the person chose to see it (7.11).
  const [thinkingShown] = useShowThinking();
  const ctx = useMemo(
    () => ({
      ...given,
      ...readingContextOf({ mcpTools, builtinTools, workspaceRoot, runsOn }),
      ...(quiet ? { quiet: true } : {}),
    }),
    [given, mcpTools, builtinTools, workspaceRoot, runsOn, quiet],
  );
  const scope = useScopeCards();
  // On the engine no history row holds a call: where its record places a reply, the calls go first.
  const onEngine = useEngineMachine() !== undefined;
  const { selected, rawState } = scope.cards;
  const { placement, startedTasks, lateQuestions } = scope;

  const retryApp = useMemo(
    () => (onEngine ? appToRetry(transcript.runs.at(-1)) : undefined),
    [onEngine, transcript.runs],
  );
  const feeds = useMemo(() => {
    const index = callSteps(transcript);
    // On the engine a card goes where it arrived among the rows (`placeCards`), one a call names
    // too: its call doesn't draw it again.
    const taken = new Set<string>(
      onEngine ? [...placement.afterItem.values()].flatMap((refs) => refs.map(refKey)) : [],
    );
    const cards: CardsFor = {
      taken,
      arrivedAt: (ref) =>
        ref.kind === "approval"
          ? (transcript.approvals.find((card) => card.id === ref.id)?.createdAt ?? null)
          : ref.kind === "question"
            ? (transcript.questions.find((card) => card.id === ref.id)?.createdAt ?? null)
            : null,
      card: (callId, runId) => {
        // By its run and call, since a call's id can repeat in another run.
        const its = (card: { toolCallId: string | null; runId: string }) =>
          card.toolCallId === callId && (runId === null || card.runId === runId);
        const message = selected.botMessages.find(its);
        if (message) return { kind: "bot-message", id: message.id };
        const started = startedTasks.find(its);
        if (started) return { kind: "started-task", id: started.id };
        // A question past the gateway's wait is its late card, drawn from the call itself.
        const late = lateQuestions.find(its);
        if (late) return { kind: "late-question", id: late.id };
        const t3 = selected.mcpCalls.find(its);
        return t3 ? { kind: "t3-code", id: t3.id } : null;
      },
      approvals: (callId) =>
        transcript.approvals
          .filter((card) => card.toolCallId === callId)
          .map((card) => ({ kind: "approval" as const, id: card.id })),
      question: (callId, runId) => {
        const card = transcript.questions.find((q) =>
          [q.runId, runId, transcript.sessionKey].some(
            (identity) => identity && q.id === askUserQuestionId(identity, callId),
          ),
        );
        // The gateway's ended card of a call that has a late card gives way to it.
        if (
          card &&
          card.status !== "pending" &&
          lateQuestions.some((late) => coversQuestion(late, card))
        )
          return null;
        return card ? { kind: "question", id: card.id } : null;
      },
      questions: (runId) =>
        transcript.questions
          .filter(
            (card) =>
              card.runId === runId &&
              !taken.has(`question:${card.id}`) &&
              !(
                card.status !== "pending" &&
                lateQuestions.some((late) => coversQuestion(late, card))
              ),
          )
          .sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0))
          .map((card) => ({ kind: "question" as const, id: card.id })),
    };
    const skip = new Set(
      engineRuns.flatMap((run) => run.steps.flatMap((s) => (s.toolCallId ? [s.toolCallId] : []))),
    );
    const engineRunIds = new Set(engineRuns.map((run) => run.id));
    // The block history holds a run's reply in, known by where it stands (`replyRow`): a run the
    // engine draws, and on the engine any run, whose calls are then drawn before it. A gateway's
    // row that lost its calls doesn't say where they were: they stay after its rows.
    const replies = new Map<string, { run: string; block: number }>();
    for (const run of onEngine ? transcript.runs : engineRuns) {
      const row = replyRow(run, transcript.items);
      if (row) replies.set(row.itemId, { run: run.id, block: row.block });
    }
    // Each assistant item's run, and each run's last item, in one pass. A person's answer or steer
    // the engine placed after some of its turn's calls (`followsCall`) draws them before it.
    const runOf = new Map<string, Run | undefined>();
    const lastItem = new Map<string, string>();
    let previousUser: string | null = null;
    for (const item of transcript.items) {
      if (item.role === "user") previousUser = item.id;
      if (item.role !== "assistant") {
        if (item.followsCall) runOf.set(item.id, index.get(item.followsCall, item.intoRun)?.run);
        continue;
      }
      const run = runOfItem(item, previousUser, index, transcript.runs);
      runOf.set(item.id, run);
      if (run) lastItem.set(run.id, item.id);
    }
    const inRows = new Set(
      transcript.items.flatMap((item) =>
        item.blocks.flatMap((block) => (block.kind === "tool-call" ? [block.callId] : [])),
      ),
    );
    const drawnOf = new Map<string, Set<string>>();
    const tally = new Tally();
    const built: Array<{
      id: string;
      entries: FeedEntry<FeedRef>[];
      revision: number;
      placed: Placed;
    }> = [];
    for (const item of transcript.items) {
      const run = runOf.get(item.id);
      if (item.role !== "assistant" && run === undefined) continue;
      // A run drawn from the engine draws its calls and reasoning there: the rows history already
      // holds of it keep only their text, so no call is drawn twice and nothing only history has is
      // lost. A text the engine still streams as its reply is drawn here too (`shownByEngine`).
      const fromEngine = run !== undefined && engineRunIds.has(run.id);
      const drawn = run ? (drawnOf.get(run.id) ?? new Set<string>()) : null;
      if (run && drawn) drawnOf.set(run.id, drawn);
      const record =
        run && drawn && !fromEngine
          ? engineRecord(run, inRows, drawn, lastItem.get(run.id) === item.id, tally, onEngine)
          : null;
      const reply = replies.get(item.id);
      const entries = itemEntries(
        item,
        run,
        index,
        skip,
        cards,
        tally,
        fromEngine,
        record,
        reply && reply.run === run?.id ? reply.block : -1,
      );
      const placed = { pictures: placePictures(item, entries), files: placeFiles(item, entries) };
      built.push({ id: item.id, entries, revision: run?.reasoningRevision ?? 0, placed });
    }
    const builtRuns: Array<{ id: string; entries: FeedEntry<FeedRef>[]; revision: number }> = [];
    // On the engine, a run's card that no call names and that waits for no one goes where it
    // arrived among the conversation's rows (`placeCards`), not at the end of the run's record.
    const waiting = new Set(placement.trailing.map(refKey));
    for (const run of engineRuns) {
      const all = placement.byRun.get(run.id) ?? [];
      const rest = onEngine ? all.filter((ref) => waiting.has(refKey(ref))) : all;
      builtRuns.push({
        id: run.id,
        entries: runEntries(run, cards, rest, tally),
        revision: run.reasoningRevision,
      });
    }
    // One account per run, of what is drawn against what the gateway reported: its gap lines
    // and its run line's counts, after the live record and history are combined.
    const accounts = new Map<string, { account: RetentionAccount; calls: ActionCall[] }>();
    for (const run of transcript.runs) {
      const ids = tally.ids(run.id);
      const account = retentionAccount(run, ids);
      tally.placeGaps(run, account);
      // Every drawn call as its card reads it: an action from history or from the engine, and a
      // call drawn as a card from the engine's step.
      const drawnCalls = ids.flatMap((id) => {
        const entry = tally.entryOf(run.id, id);
        if (entry?.type === "action") return [entry.call];
        const found = index.get(id, run.id);
        return found ? [callFromStep(found.step, found.run)] : [];
      });
      accounts.set(run.id, { account, calls: drawnCalls });
    }
    // A message that repeats a reply of its run beside it leaves its text out (7.11).
    const listsOf = new Map<string, FeedEntry<FeedRef>[][]>();
    const listOf = (runId: string | undefined, entries: FeedEntry<FeedRef>[]) => {
      if (runId) listsOf.set(runId, [...(listsOf.get(runId) ?? []), entries]);
      else markRepeats([entries], ctx);
    };
    for (const each of built) listOf(runOf.get(each.id)?.id, each.entries);
    for (const each of builtRuns) listOf(each.id, each.entries);
    for (const lists of listsOf.values()) markRepeats(lists, ctx);
    const items = new Map<string, { groups: Groups; revision: number; placed: Placed }>();
    const runs = new Map<string, { groups: Groups; revision: number }>();
    const hidden = new Map<string, { groups: Groups; revision: number }>();
    const toolRuns = new Set(
      transcript.runs.filter((run) => callsClawtrateTool(run, ctx, onEngine)).map((r) => r.id),
    );
    // With commands shown, the actions of a run on the engine are one block under its line (#4730).
    const blocks = new Set(
      quiet || !onEngine
        ? []
        : transcript.runs
            .filter((run) => (accounts.get(run.id)?.account.reported ?? 0) > 0)
            .map((run) => run.id),
    );
    // The action a run failed on stays in view, with its error. A run that finished has a failed
    // last action in its block as any other (#4730); without commands shown, one that called a
    // Clawtrate tool keeps it in view however it ended.
    const endedOn = new Map<string, string>();
    const reasonsInView = new Set<string>();
    for (const run of transcript.runs) {
      const kept = quiet
        ? failedCallKept(run, ctx, onEngine)
        : blocks.has(run.id) && run.state === "failed"
          ? failedCallEndedOn(run, ctx)
          : null;
      // What a call sent to T3 Code is its card alone, and the card says why only once it is opened.
      if (!kept || cards.card(kept.callId, run.id)?.kind === "t3-code") continue;
      endedOn.set(run.id, kept.callId);
      if (kept.reasonShown && toolRuns.has(run.id)) reasonsInView.add(run.id);
    }
    // Each file that never went stays in view too.
    const unsent = new Map(
      (quiet ? transcript.runs : []).map((run) => [run.id, unsentFileCalls(run, onEngine)]),
    );
    const keepCall = (runId: string, callId: string) =>
      endedOn.get(runId) === callId ||
      unsent.get(runId)?.includes(callId) ||
      (retryApp?.runId === runId && retryApp.callId === callId);
    const inChat = new Map<FeedEntry<FeedRef>[], Groups>();
    for (const run of transcript.runs) {
      const lists = blocks.has(run.id) ? listsOf.get(run.id) : undefined;
      if (!lists) continue;
      const { shown, block } = blockFeed(
        // A call drawn as a card, such as a message to another bot, is that card alone. An ended
        // run's stands where it arrived (`placeCards`), so its call has no row here either.
        lists.map((entries) =>
          entries.filter(
            (entry) =>
              entry.type !== "action" ||
              keepCall(run.id, entry.call.id) ||
              cards.card(entry.call.id, run.id) === null,
          ),
        ),
        { thinking: thinkingShown, live: !isTerminal(run.state) },
        ctx,
        (call) => keepCall(run.id, call.id),
      );
      lists.forEach((entries, i) => inChat.set(entries, shown[i]!));
      if (block.length) hidden.set(run.id, { groups: block, revision: run.reasoningRevision });
    }
    // Without commands shown, each run's cards leave the conversation, in order (7.11, #3888).
    const keep = (
      runId: string | undefined,
      entries: FeedEntry<FeedRef>[],
      revision: number,
    ): Groups => {
      const blocked = inChat.get(entries);
      if (blocked) return blocked;
      const live =
        runId !== undefined && engineRuns.some((r) => r.id === runId && !isTerminal(r.state));
      const { shown, hidden: cards } = viewGroups(
        groupFeed(entries, ctx),
        { commands: !quiet, thinking: thinkingShown, live },
        ctx,
        (call) => runId !== undefined && keepCall(runId, call.id),
      );
      // History with no run has no run line to hold its cards: like a run's, they are not drawn
      // while commands are not shown (#3888).
      if (!cards.length || !runId) return shown;
      const held = hidden.get(runId);
      hidden.set(runId, { groups: [...(held?.groups ?? []), ...cards], revision });
      return shown;
    };
    for (const each of built)
      items.set(each.id, {
        groups: keep(runOf.get(each.id)?.id, each.entries, each.revision),
        revision: each.revision,
        placed: each.placed,
      });
    for (const each of builtRuns)
      runs.set(each.id, {
        groups: keep(each.id, each.entries, each.revision),
        revision: each.revision,
      });
    return {
      items,
      runs,
      accounts,
      hidden,
      blocks,
      toolRuns,
      reasonsInView,
      keptCalls: endedOn,
      widgets: widgetsByRun(transcript.runs),
    } satisfies Feeds;
  }, [
    retryApp,
    transcript,
    engineRuns,
    selected,
    startedTasks,
    lateQuestions,
    placement,
    ctx,
    quiet,
    thinkingShown,
    onEngine,
  ]);

  const choices = useMemo(() => {
    const drafts = new Map<string, DraftChoice>();
    // A reply in the window may still have given its words to the live run or to a brief.
    if (onEngine && !lost && drawnReplies) {
      for (const id of drawnReplies) {
        if (placement.incoming.has(id)) continue;
        for (const group of feeds.items.get(id)?.groups ?? []) {
          if (group.type !== "bubble" || group.ref.t !== "text") continue;
          const { messageId, text, cut, brief } = group.ref;
          if (!messageId || cut || brief || draftDiscarded(transcript.reactions?.[messageId]))
            continue;
          const parts = splitDrafts(text);
          if (!parts.some((part) => part.type === "draft")) continue;
          if (parts.some((part) => part.type === "text" && tooDeep(part.text))) continue;
          parts.forEach((part, index) => {
            if (part.type === "draft")
              drafts.set(draftKey(messageId, index, part.draft), {
                draft: part.draft,
                number: drafts.size + 1,
              });
          });
        }
      }
    }
    return drafts;
  }, [feeds, onEngine, lost, drawnReplies, placement, transcript.reactions]);

  const placed = useMemo(() => {
    const keys = new Set<string>();
    for (const { groups } of [...feeds.items.values(), ...feeds.runs.values()])
      for (const group of groups)
        if ((group.type === "card" || group.type === "break") && group.ref.t === "card")
          keys.add(refKey(group.ref.ref));
    return keys;
  }, [feeds]);

  const on = useEngineMachine();
  const env: ActionEnv = useMemo(() => {
    const index = callSteps({ runs: transcript.runs, queueAliases: transcript.queueAliases });
    return {
      taskKey,
      sessionKey: transcript.sessionKey,
      retryApp,
      ctx,
      stepOf: (call) => {
        const found = index.of(call);
        return found ? { step: found.step, runId: found.run.id } : undefined;
      },
      rawState,
      lost,
      readOnly,
      waits: (call) => {
        const id = index.of(call)?.step.approvalId ?? null;
        const card = id && [...approvals, ...questions].find((each) => each.id === id);
        return card ? waitsForWords(card) : undefined;
      },
      effort,
      ...(runEfforts ? { runEfforts } : {}),
      arriving: (key: string) =>
        arrived.current.has(key) ? "again" : drawn.current ? "new" : "first",
      drew: (key: string) => void arrived.current.add(key),
      on,
      quick,
    };
  }, [
    on,
    retryApp,
    quick,
    taskKey,
    transcript.runs,
    transcript.queueAliases,
    transcript.sessionKey,
    approvals,
    questions,
    ctx,
    rawState,
    lost,
    readOnly,
    effort,
    runEfforts,
  ]);

  useKeepFocus();
  // Cards drawn with the feed's first drawing are not arrivals; later ones are, once.
  const drawn = useRef(false);
  const arrived = useRef(new Set<string>());
  useEffect(() => {
    drawn.current = true;
  }, []);

  return (
    <ActionEnvContext.Provider value={env}>
      <PlacedCardsContext.Provider value={placed}>
        <FeedsContext.Provider value={feeds}>
          <DraftCompare choices={choices}>{children}</DraftCompare>
        </FeedsContext.Provider>
      </PlacedCardsContext.Provider>
    </ActionEnvContext.Provider>
  );
}

/**
 * When the control that held focus is replaced (a card becoming a fold, a
 * fold splitting), focus moves to the same control in what replaced it, or
 * to the replacement's line (section 2, Input). Controls are found by their
 * call, of its run, and their own name, never by position. A card that left the
 * conversation for its run's block (#4730) gives focus to the closed line that
 * holds it, or, without one, to the transcript. A working line gives it to the
 * line its run ends with.
 */
function useKeepFocus() {
  const last = useRef<{ element: HTMLElement; call: CallRef; control: string } | null>(null);
  const working = useRef<{ element: HTMLElement; run: string } | null>(null);
  useEffect(() => {
    const onFocus = (event: FocusEvent) => {
      const element = event.target as HTMLElement;
      const run = runOfWorkingLine(element);
      working.current = run === null ? null : { element, run };
      const holder = element.closest<HTMLElement>("[data-call]");
      if (!holder) return;
      const control =
        element.dataset.viewButton !== undefined
          ? `[data-view-button="${element.dataset.viewButton}"]`
          : element.tagName === "SUMMARY"
            ? ":scope > summary"
            : element.getAttribute("aria-label")
              ? `[aria-label="${CSS.escape(element.getAttribute("aria-label")!)}"]`
              : ":scope > summary";
      const call = { id: holder.dataset.call!, runId: holder.dataset.callRun };
      last.current = { element, call, control };
    };
    document.addEventListener("focusin", onFocus);
    return () => document.removeEventListener("focusin", onFocus);
  }, []);
  useEffect(() => {
    const active = document.activeElement;
    const line = working.current;
    if (line && !line.element.isConnected) {
      working.current = null;
      if (!active || active === document.body) runLine(line.run)?.focus({ preventScroll: true });
      return;
    }
    const held = last.current;
    if (!held || held.element.isConnected) return;
    if (active && active !== document.body) return;
    const holder =
      document.querySelector<HTMLElement>(callSelector(held.call)) ??
      document.querySelector<HTMLElement>(callSelector(held.call, "data-first"));
    const closedPanel = holder?.closest<HTMLElement>(LIVE_FOLD);
    if (closedPanel) {
      document
        .querySelector<HTMLElement>(`[aria-controls="${CSS.escape(closedPanel.id)}"]`)
        ?.focus({ preventScroll: true });
      return;
    }
    const closedLine = holder?.closest<HTMLElement>("details.run-line:not([open])");
    if (!holder || closedLine) {
      const { runId } = held.call;
      const line =
        closedLine ??
        (runId
          ? document.querySelector<HTMLElement>(`details.run-line[data-run="${CSS.escape(runId)}"]`)
          : null);
      const fallback =
        line?.querySelector<HTMLElement>(":scope > summary") ??
        document.querySelector<HTMLElement>('[data-testid="transcript"]');
      fallback?.focus({ preventScroll: true });
      return;
    }
    const target =
      holder.querySelector<HTMLElement>(
        held.control === ":scope > summary" ? ":scope > summary" : held.control,
      ) ?? holder.querySelector<HTMLElement>(":scope > summary");
    target?.focus({ preventScroll: true });
  });
}

// Drawing ------------------------------------------------------------------------------

function Bubble({
  children,
  live = false,
  title,
}: {
  children: ReactNode;
  live?: boolean;
  title?: string | undefined;
}) {
  const botName = useMessageEnv()?.botName;
  return (
    <div className="msg" data-role="assistant" role="group" aria-label={botName} tabIndex={-1}>
      <div
        className="bubble"
        title={title}
        data-streaming={live || undefined}
        aria-busy={live || undefined}
      >
        {children}
        {live && <span className="stream-caret" aria-hidden="true" />}
      </div>
    </div>
  );
}

function HistoryWords(ref: Extract<FeedRef, { t: "text" }>) {
  const title = ref.sentAt == null ? undefined : fullDate(ref.sentAt);
  if (ref.brief)
    return <BriefReply brief={ref.brief} sentAt={ref.sentAt ?? null} words={ref.text} />;
  // Its drafts are cards between bubbles of the bot's own words.
  if (drawsDraftCard({ role: "assistant", text: ref.text, cut: ref.cut }))
    return (
      <WithDrafts
        text={ref.text}
        messageId={ref.messageId ?? null}
        bubble={(text, first) => (
          <Bubble title={first ? title : undefined}>
            <Markdown text={text} reply />
          </Bubble>
        )}
      />
    );
  return (
    <Bubble title={title}>
      <CutMarkdown text={ref.text} cut={ref.cut} />
    </Bubble>
  );
}

// A new feed can carry the same text and attachments for hundreds of earlier replies.
// Pass the fields separately so unchanged bubbles keep their Markdown and message tools.
const HistoryBubble = memo(function HistoryBubble(ref: Extract<FeedRef, { t: "text" }>) {
  return (
    <MessageUnit
      message={
        ref.messageId
          ? { messageId: ref.messageId, role: "assistant", text: ref.text, cut: ref.cut }
          : null
      }
    >
      <WithLinkSites>
        <MessageWords text={ref.text} bubble={(words) => <Bubble>{words}</Bubble>}>
          <HistoryWords {...ref} />
        </MessageWords>
        <CutNotice text={ref.text} cut={ref.cut} />
      </WithLinkSites>
      {ref.pictures && (
        <MessageBoundary shows={ref.pictures}>
          <BubblePictures pictures={ref.pictures} />
        </MessageBoundary>
      )}
      {ref.files && (
        <MessageBoundary shows={ref.files}>
          <BubbleFiles files={ref.files} sentAt={ref.sentAt ?? null} />
        </MessageBoundary>
      )}
    </MessageUnit>
  );
});

function GroupView({
  group,
  revision,
  reply,
}: {
  group: FeedGroup<FeedRef>;
  revision: number;
  reply: (run: Run) => ReactNode;
}) {
  switch (group.type) {
    case "action":
      return (
        <ActionGroup members={[{ call: group.call, thought: group.thought }]} revision={revision} />
      );
    case "fold":
      return <ActionGroup members={group.members} revision={revision} />;
    case "thought":
      return <ThoughtLine thought={group.thought} place={group.place} revision={revision} />;
    case "card":
    case "break":
    case "bubble": {
      const ref = group.ref;
      // The reasoning that led to a Messaged card's call is drawn inside that card (7.5).
      const thought =
        group.type === "card" && group.thought ? (
          <ThoughtLine thought={group.thought} place="card" revision={revision} />
        ) : null;
      switch (ref.t) {
        case "card":
          return (
            <CardThoughtContext.Provider value={thought}>
              <CardFor cardRef={ref.ref} />
            </CardThoughtContext.Provider>
          );
        case "text":
          return <HistoryBubble {...ref} />;
        case "preamble":
          return (
            <MessageWords
              text={ref.preamble.text}
              bubble={(words) => <Bubble live={!ref.preamble.ended}>{words}</Bubble>}
            >
              <Bubble live={!ref.preamble.ended}>
                <Markdown text={ref.preamble.text} reply />
              </Bubble>
            </MessageWords>
          );
        case "reply":
          return <>{reply(ref.run)}</>;
        case "gap":
          return (
            <p className="event-line action-gap" data-testid="actions-not-kept">
              {actionWords.RUN_LINE.notKept(ref.count)}
            </p>
          );
      }
    }
  }
}

/** The groups of one record, in order. Keys are the gateway's ids: a fold keeps its first member's. */
function Groups({
  groups,
  revision,
  reply,
}: {
  groups: Groups;
  revision: number;
  reply: (run: Run) => ReactNode;
}) {
  return (
    <>
      {groups.map((group) => (
        <MessageBoundary
          key={
            group.type === "action" || group.type === "fold"
              ? `a:${group.key}`
              : `${group.type}:${group.key}`
          }
          shows={group}
        >
          <GroupView group={group} revision={revision} reply={reply} />
        </MessageBoundary>
      ))}
    </>
  );
}

function BubblePictures({ pictures }: { pictures: ChatPicture[] }) {
  const env = useContext(ActionEnvContext);
  return env ? <Pictures taskKey={env.taskKey} pictures={pictures} /> : null;
}

function BubbleFiles({ files, sentAt }: { files: ChatFile[]; sentAt: number | null }) {
  const env = useContext(ActionEnvContext);
  return env ? <BotFiles taskKey={env.taskKey} files={files} sentAt={sentAt} /> : null;
}

/** The pictures and files of an item that no bubble of it draws: under the turn, in their order. */
export function TurnPictures({ taskKey, item }: { taskKey: string; item: TranscriptItem }) {
  const placed = useFeeds().items.get(item.id)?.placed;
  const rest = (item.pictures ?? []).filter((picture) => !placed?.pictures.has(picture.artifactId));
  const files = (item.files ?? []).filter((file) => !placed?.files.has(file));
  return (
    <>
      <Pictures taskKey={taskKey} pictures={rest} />
      <BotFiles taskKey={taskKey} files={files} sentAt={item.timestamp} />
    </>
  );
}

/**
 * An assistant history item's bubbles, cards and Thought lines, or the calls before an answer or a
 * steer.
 */
export function ItemFeed({ itemId }: { itemId: string }) {
  const feeds = useFeeds();
  const feed = feeds.items.get(itemId);
  if (!feed) return null;
  return <Groups groups={feed.groups} revision={feed.revision} reply={() => null} />;
}

/** A run the engine holds, drawn in order: its cards, its text beside calls, its reply. */
export function RunFeed({ runId, reply }: { runId: string; reply: (run: Run) => ReactNode }) {
  const feeds = useFeeds();
  const feed = feeds.runs.get(runId);
  if (!feed) return null;
  return <Groups groups={feed.groups} revision={feed.revision} reply={reply} />;
}

/**
 * The run line of a finished run (7.7), counting every call of the run, card or not, drawn only
 * while commands are shown (#3888). The gateway's skill notes that follow the run are a line of
 * their own under it, with their undo, whatever is shown (F-560); so, while commands are not shown,
 * is each change the run made that stays changed and has no line of its own (`ChangeLines`, #3888).
 * What the bot changed of itself in the run is one line, which opens to the run's (`OwnChanges`).
 */
export function RunLine({
  run,
  notes = [],
  changes = [],
  botName = "",
}: {
  run: Run;
  notes?: readonly SkillNoteItem[];
  changes?: readonly OwnChange[];
  botName?: string;
}) {
  const env = useContext(ActionEnvContext);
  const feeds = useContext(FeedsContext);
  const taskKey = env?.taskKey ?? "";
  // Counted from what the transcript draws of the run, against what the gateway reported.
  const drawn = feeds?.accounts.get(run.id);
  const calls = useMemo(
    () =>
      drawn?.calls ?? run.steps.filter((s) => s.kind === "tool").map((s) => callFromStep(s, run)),
    [run, drawn],
  );
  // Read as the cards read it, with what the gateway said of the task's tools.
  const ctx = env?.ctx;
  // A memory the run replaced keeps its receipt in the conversation, outside the fold (#3736).
  // Without commands shown, what it changed that stays changed is a line of its own (#3888).
  const alone = (
    <>
      {notes.length > 0 && <SkillNoteLine notes={notes} taskKey={taskKey} botName={botName} />}
      {ctx?.quiet && isTerminal(run.state) && <ChangeLines run={run} />}
      <MemoryReceipts run={run} />
      {feeds?.widgets.get(run.id)?.map((id) => (
        <WidgetCard key={id} id={id} readOnly={env?.readOnly ?? true} />
      ))}
    </>
  );
  const withChanges = (own: ReactNode) =>
    changes.length === 0 ? (
      own
    ) : (
      <OwnChanges taskKey={taskKey} run={run} bot={botName} changes={changes}>
        {own}
      </OwnChanges>
    );
  // Without commands shown there is no run line at all (#3888).
  if (ctx?.quiet)
    return (
      <>
        {withChanges(null)}
        {alone}
      </>
    );
  const line = isTerminal(run.state) ? runLineOf(run, calls, ctx, drawn?.account) : null;
  // The line opens to the run's block. A run that called a Clawtrate tool has a pill for its line.
  const hidden = feeds?.hidden.get(run.id);
  const fold = feeds?.toolRuns.has(run.id) ?? false;
  const list = hidden?.groups.length ? (
    <Groups groups={hidden.groups} revision={hidden.revision} reply={() => null} />
  ) : null;
  const folded = callsOf(hidden?.groups ?? []);
  if (!line)
    return (
      <>
        {withChanges(
          folded.length > 0 && isTerminal(run.state) ? (
            <ActionsLine id={run.id} calls={folded}>
              {list}
            </ActionsLine>
          ) : null,
        )}
        {alone}
      </>
    );
  return (
    <>
      {withChanges(
        <RunLineView
          runId={run.id}
          line={line}
          model={run.model}
          reportedEffort={run.reportedEffort}
          asked={run.asked}
          fold={fold}
          single={calls.length === 1 ? calls[0] : undefined}
        >
          {list}
        </RunLineView>,
      )}
      {alone}
    </>
  );
}

/**
 * The status line of a run that is going, folding what it has done so far (#4730). With commands
 * shown it is the run's block, the one its finished line opens to, once there is something in it.
 * Without them, only a run that called a Clawtrate tool folds its actions (`LiveActions`).
 */
export function WorkingLine({
  taskKey,
  run,
  callId,
  phrase = true,
  ...line
}: Omit<ComponentProps<typeof StatusLine>, "folded"> & {
  taskKey: string;
  run: Run;
  /** False where something else says who works: the line shows only while it opens to actions. */
  phrase?: boolean;
  /** The action the run is on. */
  callId: string | null;
}) {
  const feeds = useContext(FeedsContext);
  const blocked = feeds?.blocks.has(run.id) ?? false;
  const held = blocked ? feeds?.hidden.get(run.id) : undefined;
  const body = held ? (
    <>
      <div className="run-actions">
        <Groups groups={held.groups} revision={held.revision} reply={() => null} />
      </div>
      <RunRecord
        runId={run.id}
        model={run.model}
        reportedEffort={run.reportedEffort}
        asked={run.asked}
      />
    </>
  ) : !blocked && feeds?.toolRuns.has(run.id) ? (
    <LiveActions runId={run.id} callId={callId} />
  ) : null;
  if (!body && !phrase) return null;
  return <StatusLine {...line} {...(body ? { folded: { taskKey, runId: run.id, body } } : {})} />;
}

/**
 * What a folded run's live row opens to while the run goes on (`Feeds.toolRuns`): the action it is
 * on, in two lines that open to its card's body, then the run's earlier actions, each opening on
 * its own. Nothing while the run has no action kept.
 */
function LiveActions({ runId, callId }: { runId: string; callId: string | null }) {
  const held = useContext(FeedsContext)?.hidden.get(runId);
  if (!held) return null;
  let current: FeedMember | null = null;
  const earlier: Groups = [];
  for (const group of held.groups) {
    const members =
      group.type === "action"
        ? [{ call: group.call, thought: group.thought }]
        : group.type === "fold"
          ? group.members
          : null;
    const now = members?.find((member) => member.call.id === callId);
    if (!members || !now) {
      earlier.push(group);
      continue;
    }
    current = now;
    const rest = members.filter((member) => member !== now);
    if (rest.length === 1)
      earlier.push({
        type: "action",
        key: rest[0]!.call.id,
        call: rest[0]!.call,
        thought: rest[0]!.thought,
      });
    else if (rest.length > 1 && group.type === "fold") earlier.push({ ...group, members: rest });
  }
  return (
    <>
      {current && <CurrentAction member={current} revision={held.revision} />}
      {earlier.length > 0 && (
        <div className="live-earlier">
          <Groups groups={earlier} revision={held.revision} reply={() => null} />
        </div>
      )}
    </>
  );
}

/**
 * Open what a call is folded under, so it can be reached: a run's line, and a live row's panel by
 * its own control, which keeps the open state.
 */
function openHolders(element: Element): void {
  const panel = element.closest<HTMLElement>(LIVE_FOLD);
  if (panel) openLiveFold(panel);
  // A run's line can be under the line of what the bot changed in it.
  for (
    let line = element.closest<HTMLDetailsElement>("details.run-line");
    line;
    line = line.parentElement?.closest<HTMLDetailsElement>("details.run-line") ?? null
  )
    line.open = true;
}

/**
 * Bring a call's card into view and move focus to its line without opening
 * it (7.8). A call in a closed fold brings the fold's line. Returns whether
 * a card was found.
 */
export function showAction(call: CallRef, root: ParentNode = document): boolean {
  // An action card or row, else the Messaged line or T3 Code card the call is drawn as.
  const element =
    root.querySelector<HTMLElement>(`#${CSS.escape(actionDomId(call))}`) ??
    root.querySelector<HTMLElement>(`:is(.card.messaged, .peer-line)${callSelector(call)}`);
  if (!element) return false;
  openHolders(element);
  const fold = element.closest<HTMLDetailsElement>(".action[data-fold]");
  const line = fold && !fold.open ? fold : element;
  scrollToMessage(line, "nearest");
  line.querySelector<HTMLElement>(":scope > summary")?.focus({ preventScroll: true });
  return true;
}
