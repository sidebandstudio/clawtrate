// An action's card in a task's chat on iPhone (conversation.md, 7.2 to 7.4, 7.9, 8.6 and 9;
// F-091 F-093 F-293 F-294 F-429 F-430 F-431 F-432). Closed, the card is the narrow layout: the
// verb, the kind's icon and the object as one sentence over at most two lines, its detail under
// it, and its state and a chevron at the right. Tapped, it opens in place to its readable view,
// in the desktop's words, and tapped again it closes; a fold opens to its actions, each a row that
// opens to its own. Raw, what the gateway sent, is the second tab: monospace and selectable, read
// whole from the gateway only once Raw shows and the call's payload didn't come with the snapshot,
// as the desktop reads it, and kept for that step's result on the gateway the chat was opened on.
// The call and its payload come scrubbed (`redactCall`, `redactRaw`). A running call shows its
// output as it streams, from what the connection already receives. Long blocks show eight lines,
// then "Show all", drawn in pieces, and say when the gateway cut them. What is open is kept in
// memory under the gateway's
// tool call ids (`view-state.ts`), so it stays open after scrolling, another task and a
// reconnect. Touch and hold opens the message sheet's kind of sheet (`MessageActions`), headed by
// the whole line: "Copy result" on a card, "Copy list" on a fold, which VoiceOver also has as a
// custom action.

import {
  FORGOTTEN_PUT_BACK,
  forgottenItem,
  gatewayStamp,
  isOpenStep,
  MAX_FULL_READS,
  openChatWith,
  type ActionCall,
  callSteps,
  type ConnectionState,
  type GatewayStamp,
  type MemoryEntry,
  type ReadingContext,
  type Run,
  readingContextOf,
  type Step,
  type StepRaw,
  type Transcript,
} from "@clawtrate/core";
import * as Clipboard from "expo-clipboard";
import * as Haptics from "expo-haptics";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  AccessibilityInfo,
  Pressable,
  ScrollView,
  View,
  useWindowDimensions,
  type AccessibilityActionEvent,
} from "react-native";
import { rawContentOf, type RawEnv } from "../../../../packages/ui/src/actions/raw-content.ts";
import { asRunning } from "../../../../packages/ui/src/live.ts";
import {
  actionKey,
  readView,
  useView,
  viewKeys,
  writeView,
} from "../../../../packages/ui/src/actions/view-state.ts";
import {
  copiedWords,
  rawPlace,
  RAW_WORDS,
  truncatedWords,
} from "../../../../packages/ui/src/cards/raw-format.ts";
import {
  readOf,
  stepRawState,
  withRead,
  type Read,
  type StepRawState,
} from "../../../../packages/ui/src/cards/raw-reads.ts";
import {
  ACTION_DETAIL_WORDS as W,
  blockShown,
  callLine,
  cardLine,
  cutByGateway,
  foldStartsOpen,
  listToCopy,
  rawShown,
  readableShown,
  redactRaw,
  redactStep,
  resultToCopy,
  stateText,
  type ShownLine,
  type ShownRaw,
  type ShownReadable,
} from "../presentation/action-details.ts";
import { elsewhere, refusalWords } from "../presentation/composer.ts";
import { forgetTarget, forgotKey, MEMORY_WORDS } from "../presentation/memory.ts";
import { createKept, createLast, useCurrent } from "../presentation/kept.ts";
import { generationOf } from "../host/secrets.ts";
import { useMachine } from "../machine.ts";
import type { ShownRow } from "../presentation/outbox.ts";
import { notAvailable } from "../not-available.ts";
import { useRuntime } from "../runtime.ts";
import { FONTS, S, stacked, TOUCH, useTheme } from "../theme/index.ts";
import { ChevronIcon, KindIcon } from "./icons.tsx";
import { HOLD_MS, type MessageEnv } from "./MessageActions.tsx";
import { Button, Txt } from "./ui.tsx";

type ActionRow = Extract<ShownRow, { kind: "action" }>;

/** What the action cards of one task's chat read: the reading's context, its steps, and Raw. */
export type ActionCards = Omit<RawEnv, "rawState"> & {
  taskKey: string;
  thoughtScope: string;
  ctx: ReadingContext;
  /**
   * A step's raw payload, of its run when named, as one open Raw panel (`panel`) shows it, read
   * whole when needed.
   */
  rawState: (stepId: string, panel: RawPanel, runId?: string) => StepRawState;
  /**
   * The same object while what a card reads here apart from its calls' steps is the same: the
   * task's session, the gateway the chat was opened on, Raw's whole reads, whether the
   * connection is on that gateway, and `quick`. A card is drawn again only when this or its row
   * changes (`Chat`), and its row is a new object when a step of its calls or their run changes
   * (`chatRows`).
   */
  drawn: object;
  /** Ask for a step's whole read for an open Raw panel, as its step and gateway are now. */
  ask: (stepId: string, panel: RawPanel, runId?: string) => void;
  /** The panel no longer shows Raw: a read waiting its turn for it alone goes unasked. */
  release: (panel: RawPanel) => void;
  /** On the engine, the task's bot and the gateway the chat was opened on: a memory is forgotten there. */
  forgetIn: { botId: string; stamp: GatewayStamp } | null;
  /** The calls that have just ended and still say they run (`useQuickSteps`). */
  quick?: ReadonlySet<string> | undefined;
};

/** A whole read asked for: what it is kept under, and whether its answer came too late to take. */
type Asked = { key: string; dropped: boolean };
/** One open Raw panel, while it stays open: the read it last asked for. */
export type RawPanel = { asked: Asked | null };

const NO_READS: ReadonlyMap<string, Read> = new Map();
const NO_KEYS: ReadonlySet<string> = new Set();
/** A read asked for and not answered yet. */
const LOADING: Read = { status: "loading" };

/**
 * What a whole read is kept under: the task, the gateway the chat was opened on (`useOpenedOn`),
 * the run, the step and which of its results it is (`correction`).
 */
const readKey = (taskKey: string, opened: GatewayStamp, run: Run, step: Step) =>
  JSON.stringify([
    taskKey,
    opened.gatewayId,
    opened.target,
    run.id,
    step.id,
    step.correction,
    ...(step.kind === "reasoning"
      ? [run.reasoningRevision, step.continuation, step.rowTimes === true]
      : []),
  ]);

/**
 * The action cards' reading of one task: the gateway's map of tool names and the bot's
 * workspace, the engine's step for each call, and each whole read Raw asked for, within the
 * desktop's bounds (`raw-reads.ts`). A read is asked for only when Raw shows a call whose payload
 * didn't come with the snapshot and nothing is kept for it yet, so one on its way isn't asked
 * twice, and an answer isn't asked again. An answer is taken only while its key is still current
 * and the connection is on the gateway the chat was opened on; one that isn't leaves nothing kept,
 * so Raw asks again once it is. A panel asks by itself once for a key while it stays open, and keeps
 * which: one whose answer gave way to newer reads (`MAX_READS`) says so, with Try again, rather
 * than asking again, since with more panels open than reads kept each answer would push out
 * another's. A "not yet" answered while the step ran is let go once it has ended, so Raw asks for
 * its result. What Raw reads of the step and its payload is scrubbed (`redactStep`, `redactRaw`).
 * Nothing is asked until the chat's task is open (`taskOpen`), and at most core's `MAX_FULL_READS`
 * at once: the others wait their turn, once per key, outside the reads kept (`MAX_READS`), so none
 * of them pushes out a read still going. One whose key is no longer current by its turn, whose
 * panels all stopped showing Raw, or whose chat was left, asks nothing.
 */
export function useActionCards(
  taskKey: string,
  transcript: Transcript | undefined,
  connection: Pick<ConnectionState, "gatewayId" | "target">,
  opened: GatewayStamp,
  /** The chat's opening of its task has settled: a read of it may go. */
  taskOpen = true,
  botId: string | null = null,
  quick?: ReadonlySet<string>,
): ActionCards | null {
  const { send, redact, engine } = useRuntime();
  const [reads, setReads] = useState<ReadonlyMap<string, Read>>(NO_READS);
  // Reads asked for and not answered yet, waiting their turn or on their way.
  const [pending, setPending] = useState<ReadonlySet<string>>(NO_KEYS);
  // Elsewhere, nothing of this chat's gateway is shown, asked or taken.
  const here = !elsewhere(opened, gatewayStamp(connection));
  // The engine's step for each call, by its run and call, and each step by its id, with what its
  // read is kept under: another run can reuse a step's id, so a named run's comes first.
  const runs = transcript?.runs;
  const aliases = transcript?.queueAliases;
  const { index, steps, keys } = useMemo(() => {
    const index = new Map<string, Array<{ step: Step; runId: string; key: string }>>();
    const keys = new Set<string>();
    for (const run of runs ?? [])
      for (const step of run.steps) {
        const key = readKey(taskKey, opened, run, step);
        index.set(step.id, [...(index.get(step.id) ?? []), { step, runId: run.id, key }]);
        if (here) keys.add(key);
      }
    return { index, steps: callSteps({ runs: runs ?? [], queueAliases: aliases ?? {} }), keys };
  }, [runs, aliases, taskKey, opened, here]);
  const stepAt = (stepId: string, runId: string | undefined) => {
    const all = index.get(stepId);
    return runId === undefined ? all?.at(-1) : all?.find((each) => each.runId === runId);
  };
  const current = useRef<ReadonlySet<string>>(keys);
  useEffect(() => {
    current.current = keys;
  });
  // The panels showing Raw that wait for each key.
  const wanting = useRef(new Map<string, Set<RawPanel>>());
  // The read awaited for each key.
  const awaited = useRef(new Map<string, Asked>());
  // Raw asked for before the task was open, by step and its run: asked once it is.
  const early = useRef(new Map<string, [RawPanel, string, string | undefined]>());
  // Reads on their way, and those waiting for one of them to settle.
  const flight = useRef({ count: 0, waiting: [] as Array<() => void> });
  const next = () => flight.current.waiting.shift()?.();
  // The "not yet" answers that came for a step still running.
  const whileOpen = useRef(new WeakSet<Read>());
  // Each payload scrubbed once for the credentials known now, as long as it is kept.
  const [scrubbed] = useState(() => createKept<StepRaw, StepRaw>());
  const [last] = useState(() => createLast<object>());
  const drawn = last(
    [transcript?.sessionKey, opened.gatewayId, opened.target, reads, pending, here, quick],
    () => ({}),
  );
  const settled = (key: string) =>
    setPending((now) => {
      if (!now.has(key)) return now;
      const next = new Set(now);
      next.delete(key);
      return next;
    });
  const read = (step: Step, key: string, runId: string): Asked => {
    // Asked once while its answer hasn't come.
    const asked = awaited.current.get(key);
    if (asked) return asked;
    const request: Asked = { key, dropped: false };
    const open = isOpenStep(step);
    awaited.current.set(key, request);
    setPending((now) => new Set(now).add(key));
    const answered = (each: Read) => {
      // A later request for the same key takes this one's place.
      if (awaited.current.get(key) !== request) return;
      awaited.current.delete(key);
      settled(key);
      const taken = current.current.has(key);
      // An answer not taken was never shown: its panel asks again by itself once it's current.
      request.dropped = !taken;
      if (open && each.status === "not-yet") whileOpen.current.add(each);
      setReads((now) => {
        if (taken) return withRead(now, key, each);
        const next = new Map(now);
        next.delete(key);
        return next;
      });
    };
    const go = () => {
      // Its turn came once its key went (another gateway named, its run's step changed), or its
      // panels stopped showing Raw, as all do when the chat is left: nothing is asked, and a
      // panel showing it again asks.
      const wanted = current.current.has(key) && (wanting.current.get(key)?.size ?? 0) > 0;
      if (awaited.current.get(key) !== request || !wanted) {
        if (awaited.current.get(key) === request) awaited.current.delete(key);
        settled(key);
        request.dropped = true;
        return next();
      }
      flight.current.count += 1;
      void send({ type: "readStepRaw", key: taskKey, stepId: step.id, runId })
        .then(
          (answer) => answered(readOf(answer, step.correction)),
          (error: unknown) => {
            // The engine doesn't keep it yet: one quiet line, no Try again.
            const line = notAvailable(RAW_WORDS.raw, error);
            answered(line ? { status: "not-yet", reason: line } : { status: "failed" });
          },
        )
        .finally(() => {
          flight.current.count -= 1;
          next();
        });
    };
    if (flight.current.count < MAX_FULL_READS) go();
    else flight.current.waiting.push(go);
    return request;
  };
  const scrub = (raw: StepRaw) =>
    scrubbed(raw, generationOf(redact), [], () => redactRaw(raw, redact));
  const ctx = useMemo(() => (transcript ? readingContextOf(transcript) : undefined), [transcript]);
  // One object while the chat is open, read as the chat last drew: a card kept from an earlier
  // draw reads and asks as the chat is now, and holds nothing of it as it was.
  const cards = useCurrent<ActionCards>(
    transcript && ctx
      ? {
          drawn,
          ask: (stepId, panel, runId) => {
            const found = stepAt(stepId, runId);
            if (!here || !found || found.step.raw) return;
            const waiting = wanting.current.get(found.key) ?? new Set<RawPanel>();
            wanting.current.set(found.key, waiting.add(panel));
            if (taskOpen) panel.asked = read(found.step, found.key, found.runId);
            else early.current.set(JSON.stringify([stepId, runId ?? null]), [panel, stepId, runId]);
          },
          release: (panel) => {
            for (const [key, waiting] of wanting.current)
              if (waiting.delete(panel) && waiting.size === 0) wanting.current.delete(key);
            // Closed before the task was open, it isn't asked for once it is.
            for (const [at, [each]] of early.current) if (each === panel) early.current.delete(at);
          },
          taskKey,
          forgetIn: engine && botId ? { botId, stamp: opened } : null,
          quick,
          thoughtScope: JSON.stringify([opened.gatewayId, opened.target, taskKey]),
          sessionKey: transcript.sessionKey,
          ctx,
          stepOf: (call) => {
            const found = steps.of(call);
            return found && { step: redactStep(found.step, redact), runId: found.run.id };
          },
          rawState: (stepId, panel, runId) => {
            if (!here)
              return {
                state: "pending",
                content: {
                  state: "unavailable",
                  reason: engine ? W.elsewhereHere : W.elsewhere,
                },
                load: () => {},
              };
            const found = stepAt(stepId, runId);
            const known =
              found && (reads.get(found.key) ?? (pending.has(found.key) ? LOADING : undefined));
            // A "not yet" from while the step ran says nothing of its result once it has ended.
            const stale =
              known?.status === "not-yet" &&
              whileOpen.current.has(known) &&
              !isOpenStep(found!.step);
            const kept = stale ? undefined : known;
            // Asked when pressed or shown, of the step and gateway the chat has then.
            const ask = () => cards?.ask(stepId, panel, runId);
            const state = stepRawState(
              found?.step,
              found && kept ? new Map([[found.step.id, kept]]) : NO_READS,
              ask,
            );
            // Asked for only when nothing is kept for this result on this gateway, and only once
            // by this panel: its answer gone since, it offers Try again instead.
            const mine = panel.asked;
            if (found && !found.step.raw && !known && mine?.key === found.key && !mine.dropped)
              return {
                state: "pending",
                content: { state: "failed", retry: ask },
                load: () => {},
              };
            const load = () => {
              if (found && !found.step.raw && kept === undefined) ask();
            };
            return state.state === "available" && state.raw
              ? { ...state, raw: scrub(state.raw), load }
              : { ...state, load };
          },
        }
      : null,
  );
  useEffect(() => {
    if (!taskOpen) return;
    const asked = [...early.current];
    early.current.clear();
    for (const [, [panel, stepId, runId]] of asked) cards?.ask(stepId, panel, runId);
  }, [taskOpen, cards]);
  return cards;
}

/** The clipboard takes the text; VoiceOver hears what was copied, or that nothing was. */
export async function copy(text: string, said: string): Promise<boolean> {
  const copied = await Clipboard.setStringAsync(text).catch(() => false);
  AccessibilityInfo.announceForAccessibilityWithOptions(copied ? said : RAW_WORDS.notCopied, {
    queue: true,
  });
  return copied;
}

/** The time now, a second at a time while `on`: a running call's elapsed time. */
function useClock(on: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [on]);
  return now;
}

/** The working mark, held still: a ring in the accent where the icon goes. */
function WorkingMark() {
  const { c } = useTheme();
  return (
    <View
      testID="action-working"
      style={{
        width: 12,
        height: 12,
        borderRadius: 6,
        borderWidth: 2,
        borderColor: c["accent-line"],
      }}
    />
  );
}

/** The chevron at a line's end, turned down while open; it turns at once, never animated. */
function Chevron({ open }: { open: boolean }) {
  const { c } = useTheme();
  return (
    <View style={{ transform: [{ rotate: open ? "90deg" : "0deg" }] }}>
      <ChevronIcon color={c["text-faint"]} size={12} />
    </View>
  );
}

/** A line's sentence, detail and state, as a card's or a fold row's. */
function LineView({ line, open, sentence }: { line: ShownLine; open: boolean; sentence: number }) {
  const { c } = useTheme();
  const { fontScale } = useWindowDimensions();
  const now = useClock(line.state.type === "elapsed");
  const state = stateText(line.state, now);
  const tone = line.state.type === "word" ? line.state.tone : null;
  // At the largest sizes the state takes a line of its own, so the sentence keeps its room.
  const stack = stacked(fontScale);
  // Opened, the detail is whole: Readable leaves out a command the line shows (rule 16).
  const whole = open ? (line.uncut ?? line.detail) : line.detail;
  const right = (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 }}>
      {state !== null && (
        <Txt
          testID="action-state"
          size={S["text-sm"]}
          color={tone === "danger" ? "danger" : tone === "warn" ? "warn" : "text-faint"}
        >
          {state}
        </Txt>
      )}
      {!stack && <Chevron open={open} />}
    </View>
  );
  return (
    <View style={{ gap: 2 }}>
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: S["space-2"] }}>
        <Txt
          testID="action-sentence"
          size={sentence}
          color="text-muted"
          // Opened, a command shows whole: Readable leaves out the command the line shows.
          numberOfLines={open && line.command !== undefined ? undefined : 2}
          style={{ flex: 1 }}
        >
          {line.verb}{" "}
          {line.working ? <WorkingMark /> : <KindIcon icon={line.icon} color={c["text-faint"]} />}
          {line.object ? (
            <Txt
              size={sentence}
              weight="medium"
              style={line.command !== undefined ? { fontFamily: FONTS.mono } : undefined}
            >
              {` ${line.object}`}
            </Txt>
          ) : null}
        </Txt>
        {stack ? <Chevron open={open} /> : right}
      </View>
      {(line.detail !== "" || line.exit !== "") && (
        <Txt
          testID="action-detail"
          size={S["text-md"]}
          color={line.detailTone === "danger" ? "danger" : "text-muted"}
          numberOfLines={open ? undefined : 1}
        >
          {line.detail ? (
            <Txt
              size={S["text-md"]}
              color={line.detailTone === "danger" ? "danger" : "text-muted"}
              style={line.mono ? { fontFamily: FONTS.mono } : undefined}
            >
              {whole}
            </Txt>
          ) : null}
          {line.exit ? (
            <Txt size={S["text-md"]}>{`${line.detail ? " " : ""}${line.exit}`}</Txt>
          ) : null}
        </Txt>
      )}
      {stack && right}
    </View>
  );
}

/** A card in a column of cards: its corners where it touches the next, and its surface. */
export type Column = { above: boolean; below: boolean };

/**
 * One card for one call, or for a fold of several (7.2, 7.4). One component draws both, so the
 * line keeps its place, and VoiceOver its focus, when a card becomes a fold.
 */
export function ActionCard({
  row,
  cards,
  held,
  column,
  mainChat,
  onDisclosureChange,
}: {
  row: ActionRow;
  cards: ActionCards;
  /** What the chat's messages are held in: the sheet and the conversation's scrolls. */
  held: MessageEnv | null | undefined;
  column: Column;
  /** A `make_bot` call that failed outside its bot's main chat: that bot, and opening the chat. */
  mainChat: { name: string; open: () => void } | null;
  /** The card or one of its rows opened or closed. */
  onDisclosureChange: (open: boolean) => void;
}) {
  const { c } = useTheme();
  const { taskKey, ctx } = cards;
  const calls = row.calls;
  const first = actionKey(calls[0]!);
  const single = calls.length === 1;
  const read = (key: string) => readView(taskKey, key);
  const [cardOpen, setCardOpen] = useView<boolean>(taskKey, viewKeys.call(first), false);
  // Taken once, when this card first is a fold: later its members name it as their own fold.
  const [startsOpen, setStartsOpen] = useState<boolean | null>(() =>
    single ? null : foldStartsOpen(read, first),
  );
  if (!single && startsOpen === null) setStartsOpen(foldStartsOpen(read, first));
  const [foldOpen, setFoldOpen] = useView<boolean>(
    taskKey,
    viewKeys.fold(first),
    startsOpen ?? (!single && foldStartsOpen(read, first)),
  );
  // Which fold each member is in, once drawn, and how the fold opened, inherited or chosen: the
  // part after a split opens as this one was. The ids as JSON, whatever characters they hold. A
  // card on its own is in no fold: a fold it starts later opens as the card was left.
  const members = JSON.stringify(calls.map(actionKey));
  useEffect(() => {
    if (single) {
      if (typeof readView(taskKey, viewKeys.member(first)) === "string")
        writeView(taskKey, viewKeys.member(first), false);
      return;
    }
    if (readView(taskKey, viewKeys.fold(first)) === undefined)
      writeView(taskKey, viewKeys.fold(first), foldOpen);
    for (const id of JSON.parse(members) as string[])
      writeView(taskKey, viewKeys.member(id), first);
  }, [taskKey, first, members, single, foldOpen]);
  const open = single ? cardOpen : foldOpen;
  const toggle = () => {
    onDisclosureChange(!open);
    (single ? setCardOpen : setFoldOpen)(!open);
  };

  const [forgot] = useView<boolean>(taskKey, forgotKey(calls[0]!), false);
  // A call that ended at once still reads as running for a moment; a fold's line says what is so.
  const quick = single && cards.quick?.has(calls[0]!.id) === true;
  const line = cardLine(quick ? [asRunning(calls[0]!)] : calls, ctx, single && forgot);
  const result = single
    ? resultToCopy(
        readableShown(calls[0]!, ctx, cutByGateway(calls[0]!, cards.stepOf(calls[0]!)?.step)),
      )
    : null;
  const copyChoices = single
    ? [
        ...(result
          ? [
              {
                name: "copy",
                label: W.copyResult,
                act: () =>
                  void copy(
                    result.text,
                    copiedWords("result", result.cut ? W.received : undefined),
                  ),
              },
            ]
          : []),
        ...commandChoice(line),
      ]
    : [
        {
          name: "copy",
          label: W.copyList,
          act: () => void copy(listToCopy(calls, ctx), copiedWords("list")),
        },
      ];
  // How many times the conversation had scrolled when the finger went down.
  const heldAt = useRef<number | null>(null);
  const hold = () => {
    // The conversation moved under the finger: no sheet, and it stays where it went.
    if (!held || heldAt.current !== held.scrolls()) return;
    held.sheet(
      row.text,
      copyChoices.map(({ label, act }) => ({ label, writes: false, act })),
    );
  };

  const corner = (touches: boolean) => (touches ? 6 : S["radius-lg"]);
  return (
    <View
      testID={single ? "action-card" : "action-fold"}
      style={{
        alignSelf: "stretch",
        maxWidth: 640,
        // Cards with nothing between them sit 2 points apart, as one column (7.2).
        marginTop: column.above ? -2 : 0,
        backgroundColor: c["bg-bubble"],
        borderTopLeftRadius: corner(column.above),
        borderTopRightRadius: corner(column.above),
        borderBottomLeftRadius: corner(column.below),
        borderBottomRightRadius: corner(column.below),
        overflow: "hidden",
      }}
    >
      <Pressable
        testID="action-line"
        accessibilityRole="button"
        accessibilityLabel={
          open && line.uncut !== undefined
            ? undefined
            : single && (forgot || quick)
              ? line.spoken
              : row.spoken
        }
        accessibilityState={{ expanded: open }}
        accessibilityValue={open ? undefined : { text: W.collapsed }}
        accessibilityActions={copyChoices.map(({ name, label }) => ({ name, label }))}
        onAccessibilityAction={({ nativeEvent }: AccessibilityActionEvent) => {
          copyChoices.find((each) => each.name === nativeEvent.actionName)?.act();
        }}
        delayLongPress={HOLD_MS}
        onPressIn={() => {
          heldAt.current = held?.scrolls() ?? null;
        }}
        onLongPress={() => hold()}
        onPress={() => toggle()}
        style={({ pressed }) => ({
          minHeight: TOUCH.taskRow,
          justifyContent: "center",
          paddingVertical: 10,
          paddingLeft: 14,
          paddingRight: 12,
          backgroundColor: pressed ? c["bg-selected"] : "transparent",
        })}
      >
        <LineView line={line} open={open} sentence={TOUCH.bodyText} />
      </Pressable>
      {open && (
        <View
          testID={single ? "action-body" : "action-rows"}
          style={{ paddingHorizontal: 14, paddingBottom: S["space-3"], gap: S["space-2"] }}
        >
          {single ? (
            <ActionDetail call={calls[0]!} cards={cards} mainChat={mainChat} />
          ) : (
            calls.map((call) => (
              <FoldRow
                key={call.id}
                call={call}
                cards={cards}
                held={held}
                onDisclosureChange={onDisclosureChange}
              />
            ))
          )}
        </View>
      )}
    </View>
  );
}

/** Copy command, where a line shows a command: Readable leaves it out, and the line isn't selectable. */
function commandChoice(line: ShownLine) {
  const { command } = line;
  return command
    ? [
        {
          name: "copyCommand",
          label: W.copyCommand,
          act: () => void copy(command, copiedWords("command")),
        },
      ]
    : [];
}

/** A row inside an opened fold: the action in the singular, opening to its own detail (7.4). */
function FoldRow({
  call,
  cards,
  held,
  onDisclosureChange,
}: {
  call: ActionCall;
  cards: ActionCards;
  held: MessageEnv | null | undefined;
  onDisclosureChange: (open: boolean) => void;
}) {
  const { c } = useTheme();
  const [open, setOpen] = useView<boolean>(cards.taskKey, viewKeys.call(actionKey(call)), false);
  const [forgot] = useView<boolean>(cards.taskKey, forgotKey(call), false);
  const line = callLine(cards.quick?.has(call.id) ? asRunning(call) : call, cards.ctx, forgot);
  const choices = commandChoice(line);
  const heldAt = useRef<number | null>(null);
  return (
    <View testID="action-row-item" style={{ gap: S["space-2"] }}>
      <Pressable
        testID="action-row"
        accessibilityRole="button"
        accessibilityLabel={open && line.uncut !== undefined ? undefined : line.spoken}
        accessibilityState={{ expanded: open }}
        accessibilityValue={open ? undefined : { text: W.collapsed }}
        accessibilityActions={choices.map(({ name, label }) => ({ name, label }))}
        onAccessibilityAction={({ nativeEvent }: AccessibilityActionEvent) => {
          choices.find((each) => each.name === nativeEvent.actionName)?.act();
        }}
        delayLongPress={HOLD_MS}
        onPressIn={() => {
          heldAt.current = held?.scrolls() ?? null;
        }}
        onLongPress={() => {
          // The conversation moved under the finger, or there is nothing to copy: no sheet.
          if (!held || heldAt.current !== held.scrolls() || choices.length === 0) return;
          held.sheet(
            [line.verb, line.object, line.detail].filter(Boolean).join(" "),
            choices.map(({ label, act }) => ({ label, writes: false, act })),
          );
        }}
        onPress={() => {
          onDisclosureChange(!open);
          setOpen(!open);
        }}
        style={({ pressed }) => ({
          minHeight: TOUCH.taskRow,
          justifyContent: "center",
          paddingVertical: 6,
          paddingHorizontal: S["space-2"],
          borderRadius: S["radius-sm"],
          backgroundColor: pressed ? c["bg-selected"] : "transparent",
        })}
      >
        <LineView line={line} open={open} sentence={S["text-base"]} />
      </Pressable>
      {open && <ActionDetail call={call} cards={cards} />}
    </View>
  );
}

/**
 * Forget on an opened "Remembered" card: offered once the bot's memory, read as the card opens,
 * still holds what the call saved (`rememberedItem`). Forgotten, the card reads "Forgot".
 */
function ForgetMemory({
  call,
  taskKey,
  botId,
  stamp,
}: {
  call: ActionCall;
  taskKey: string;
  botId: string;
  stamp: GatewayStamp;
}) {
  const { send, redactExcerpt } = useRuntime();
  const [forgot, setForgot] = useView<boolean>(taskKey, forgotKey(call), false);
  const [item, setItem] = useState<MemoryEntry | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const latest = useRef(call);
  latest.current = call;
  const settled = call.status === "returned";
  useEffect(() => {
    if (forgot || !settled) return;
    let live = true;
    send({ type: "listMemoryItems", botId }).then(
      (list) => {
        if (live) setItem(forgetTarget(latest.current, list.items, taskKey));
      },
      // An engine before memory items, or a read that failed: no Forget, as for an item gone.
      () => {},
    );
    return () => {
      live = false;
    };
  }, [send, botId, taskKey, forgot, settled]);
  if (forgot || !item) return null;
  const forget = async () => {
    setBusy(true);
    setFailure(null);
    try {
      await send({ type: "changeMemoryItem", botId, id: item.id, text: null, stamp });
      setForgot(true);
    } catch (error) {
      setFailure(refusalWords(error, redactExcerpt));
    } finally {
      setBusy(false);
    }
  };
  return (
    <View style={{ gap: S["space-2"], alignItems: "flex-start" }}>
      <Button
        label={MEMORY_WORDS.forget}
        small
        disabled={busy}
        testID="forget-memory"
        onPress={() => void forget()}
      />
      {failure && (
        <Txt accessibilityRole="alert" color="danger" size={S["text-md"]}>
          {failure}
        </Txt>
      )}
    </View>
  );
}

/** Undo on a bot's "Forgot" row: the item back from its archive, where it was (#3563). */
function ForgotUndo({ call, cards }: { call: ActionCall; cards: ActionCards }) {
  const { send, client } = useRuntime();
  // Read, not followed: a chat opens many cards, and a store holds few listeners.
  const state = client.store.get();
  const held = cards.stepOf(call);
  const item = forgottenItem(held?.step, held?.runId, cards.taskKey, state);
  const [said, setSaid] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!item) return null;
  if (said !== null) return <Txt testID="undo-forget-said">{said}</Txt>;
  const say = (words: string) => {
    setSaid(words);
    AccessibilityInfo.announceForAccessibility(words);
  };
  return (
    <Button
      label="Undo"
      small
      busy={busy}
      spoken={`Undo: forgot ${item.text}`}
      testID="undo-forget"
      style={{ alignSelf: "flex-start" }}
      onPress={() => {
        setBusy(true);
        send({
          type: "undoForgottenMemory",
          ...item,
          stamp: gatewayStamp(client.store.get().connection),
        })
          .then(
            () => say(FORGOTTEN_PUT_BACK),
            (error: unknown) => say(error instanceof Error ? error.message : String(error)),
          )
          .finally(() => setBusy(false));
      }}
    />
  );
}

/** The Readable and Raw tabs of one call, and the view chosen (8.6). */
function ActionDetail({
  call,
  cards,
  mainChat = null,
}: {
  call: ActionCall;
  cards: ActionCards;
  mainChat?: { name: string; open: () => void } | null;
}) {
  const { c } = useTheme();
  const { redact } = useRuntime();
  const on = useMachine();
  const [view, setView] = useView<string>(
    cards.taskKey,
    viewKeys.view(actionKey(call)),
    "readable",
  );
  // This panel, while it stays open: what it asked for by itself is asked once.
  const [panel] = useState<RawPanel>(() => ({ asked: null }));
  const raw = rawContentOf(call, {
    ...cards,
    rawState: (stepId, runId) => cards.rawState(stepId, panel, runId),
  });
  // While Raw shows and nothing is kept for it, it is asked for: never left loading.
  const loading = view === "raw" && raw.content.state === "loading";
  const load = raw.load;
  useEffect(() => {
    if (loading) load();
  }, [loading, load]);
  // While Raw shows, this panel waits for its read; once it doesn't, a read waiting for it alone goes.
  const showing = view === "raw";
  useEffect(() => {
    if (showing) return () => cards.release(panel);
  }, [showing, cards, panel]);
  const tab = (key: "readable" | "raw", label: string) => {
    const selected = view === key;
    return (
      <Pressable
        testID={`action-tab-${key}`}
        accessibilityRole="tab"
        accessibilityLabel={label}
        accessibilityState={{ selected }}
        onPress={() => {
          if (!selected) void Haptics.selectionAsync().catch(() => {});
          setView(key);
        }}
        // A 44-point target; the tab drawn in it is 36 points tall.
        style={{ flex: 1, minHeight: TOUCH.taskRow, justifyContent: "center" }}
      >
        <View
          style={{
            minHeight: 36,
            alignItems: "center",
            justifyContent: "center",
            borderRadius: S["radius-sm"],
            backgroundColor: selected ? c["bg-raised"] : c["bg-selected"],
          }}
        >
          <Txt size={S["text-sm"]} weight="medium" color={selected ? "text" : "text-muted"}>
            {label}
          </Txt>
        </View>
      </Pressable>
    );
  };
  return (
    <View style={{ gap: S["space-3"] }}>
      {cards.forgetIn && call.engineTool === "remember" && (
        <ForgetMemory call={call} taskKey={cards.taskKey} {...cards.forgetIn} />
      )}
      {mainChat && (
        <Button
          label={openChatWith(mainChat.name)}
          small
          testID="open-main-chat"
          style={{ alignSelf: "flex-start" }}
          onPress={mainChat.open}
        />
      )}
      <ForgotUndo call={call} cards={cards} />
      <View
        accessibilityRole="tablist"
        accessibilityLabel={RAW_WORDS.views}
        style={{ flexDirection: "row", gap: 2 }}
      >
        {tab("readable", RAW_WORDS.readable)}
        {tab("raw", RAW_WORDS.raw)}
      </View>
      {view === "raw" ? (
        <RawPanel
          taskKey={cards.taskKey}
          viewKey={viewKeys.call(actionKey(call))}
          raw={rawShown(raw.content, redact, on)}
        />
      ) : (
        <ReadablePanel
          taskKey={cards.taskKey}
          viewKey={viewKeys.call(actionKey(call))}
          view={readableShown(call, cards.ctx, cutByGateway(call, cards.stepOf(call)?.step))}
        />
      )}
    </View>
  );
}

/** A label over its value, as the desktop's rows of label and value. */
function Field({ label, value, mono }: { label: string; value: string; mono: boolean }) {
  return (
    <View style={{ gap: 2 }}>
      <Txt size={S["text-sm"]} color="text-faint">
        {label}
      </Txt>
      <Txt
        testID="action-field"
        size={mono ? S["text-sm"] : S["text-base"]}
        selectable
        style={mono ? { fontFamily: FONTS.mono } : undefined}
      >
        {value}
      </Txt>
    </View>
  );
}

type BlockView = { taskKey: string; viewKey: string };

function ReadablePanel({ view, ...place }: { view: ShownReadable } & BlockView) {
  const { c } = useTheme();
  return (
    <View testID="action-readable" style={{ gap: S["space-3"] }}>
      {view.rows.map((row, i) => (
        <Field key={`${row.label}:${i}`} label={row.label} value={row.value} mono={row.mono} />
      ))}
      {view.sentence && (
        <Txt size={S["text-base"]} color="text-muted">
          {view.sentence}
        </Txt>
      )}
      {view.note && (
        <Txt size={S["text-base"]} color="warn">
          {view.note}
        </Txt>
      )}
      {view.links.map((link, i) => (
        <View key={`${link.title}:${i}`} accessible style={{ gap: 2 }}>
          <Txt size={S["text-base"]} weight="medium">
            {link.title}
          </Txt>
          <Txt size={S["text-sm"]} color="text-faint">
            {link.host}
          </Txt>
        </View>
      ))}
      {view.plan.map((step, i) => (
        <View
          key={i}
          accessible
          accessibilityLabel={step.spoken}
          style={{ flexDirection: "row", alignItems: "center", gap: S["space-2"] }}
        >
          {/* Shape says the status: a disc done, the still working ring in progress, a dot to do. */}
          <View style={{ width: 12, height: 12, alignItems: "center", justifyContent: "center" }}>
            {step.status === "in_progress" ? (
              <WorkingMark />
            ) : (
              <View
                style={{
                  width: step.status === "completed" ? 12 : 6,
                  height: step.status === "completed" ? 12 : 6,
                  borderRadius: 6,
                  backgroundColor: step.status === "completed" ? c["accent-line"] : c["text-faint"],
                }}
              />
            )}
          </View>
          <Txt size={S["text-base"]} style={{ flex: 1 }}>
            {step.step}
          </Txt>
        </View>
      ))}
      {view.files.length > 0 && (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: S["space-2"] }}>
          {view.files.map((file, i) => (
            <View
              key={`${file}:${i}`}
              style={{
                paddingHorizontal: S["space-2"],
                paddingVertical: 4,
                borderRadius: 999,
                backgroundColor: c.bg,
              }}
            >
              <Txt size={S["text-sm"]}>{file}</Txt>
            </View>
          ))}
        </View>
      )}
      {view.block && (
        <CodeBlock
          {...place}
          testID="action-result"
          label={view.block.label}
          text={view.block.text}
          danger={view.block.error}
          truncated={view.block.truncated ? "text" : null}
        />
      )}
      {view.empty && (
        <Txt size={S["text-base"]} color="text-muted">
          {view.empty}
        </Txt>
      )}
      {view.exitCode !== null && (
        <Field label={RAW_WORDS.exitCode} value={view.exitCode} mono={false} />
      )}
    </View>
  );
}

/** Raw, what the gateway sent, as `rawShown` lays it out: also a Messaged card's (`MessagedCard`). */
export function RawPanel({ raw, taskKey, viewKey }: { raw: ShownRaw } & BlockView) {
  const place = rawPlace(useMachine());
  if (raw.state === "loading")
    return (
      <Txt testID="action-raw" accessibilityState={{ busy: true }} color="text-muted">
        {raw.text}
      </Txt>
    );
  if (raw.state === "unavailable")
    return (
      <Txt testID="action-raw" color="text-muted">
        {raw.text}
      </Txt>
    );
  if (raw.state === "failed")
    return (
      <View testID="action-raw" style={{ gap: S["space-2"] }}>
        <Txt color="danger">{raw.text}</Txt>
        <Button
          label={RAW_WORDS.tryAgain}
          onPress={raw.retry}
          testID="action-raw-retry"
          style={{ minHeight: TOUCH.taskRow }}
        />
      </View>
    );
  return (
    <View testID="action-raw" accessibilityLabel={place.region} style={{ gap: S["space-3"] }}>
      {raw.parts.map((part, i): ReactNode => {
        switch (part.type) {
          case "note":
          case "running":
            return (
              <Txt key={i} size={S["text-sm"]} color="text-muted">
                {part.text}
              </Txt>
            );
          case "tool":
            return <Field key={i} label={part.label} value={part.name} mono />;
          case "missing":
            return <Field key={i} label={part.label} value={part.text} mono={false} />;
          case "block":
            return (
              <CodeBlock
                key={i}
                taskKey={taskKey}
                viewKey={`${viewKey}:${part.label}`}
                testID="action-raw-block"
                label={part.label}
                text={part.text}
                danger={part.danger}
                truncated={part.truncated ? "structured" : null}
              />
            );
          case "values":
            return (
              <View key={i} style={{ gap: S["space-2"] }}>
                <Txt size={S["text-sm"]} color="text-faint">
                  {part.label}
                </Txt>
                {part.rows.map((row) => (
                  <View key={row.label} style={{ gap: 2 }}>
                    <Txt size={S["text-sm"]} color="text-muted">
                      {row.label}
                    </Txt>
                    <Txt
                      testID="action-raw-value"
                      size={S["text-sm"]}
                      selectable
                      style={{ fontFamily: FONTS.mono }}
                    >
                      {row.value}
                    </Txt>
                  </View>
                ))}
              </View>
            );
        }
      })}
    </View>
  );
}

/**
 * A labelled block of text in monospace, selectable: eight whole lines of a long one, then "Show
 * all N lines"; shown in full, drawn in pieces (`piecesOf`), it scrolls inside itself up to 60% of
 * the screen's height when it is long (8.6). Nothing is drawn half-faded. A block the gateway cut
 * says so under it.
 */
export function CodeBlock({
  taskKey,
  viewKey,
  testID,
  label,
  text,
  danger,
  truncated,
}: {
  testID: string;
  label: string;
  text: string;
  danger: boolean;
  truncated: "text" | "structured" | null;
} & BlockView) {
  const { c } = useTheme();
  const { height } = useWindowDimensions();
  const [all, setAll] = useView<boolean>(taskKey, `all:${testID}:${viewKey}`, false);
  const shown = blockShown(text, all);
  const body = (
    <View testID={testID}>
      {shown.pieces.map((piece, i) => (
        <Txt
          key={i}
          testID={`${testID}-text`}
          size={S["text-sm"]}
          color={danger ? "danger" : "text"}
          selectable
          style={{ fontFamily: FONTS.mono }}
          {...(shown.clipped ? { numberOfLines: 8, ellipsizeMode: "clip" as const } : {})}
        >
          {piece}
        </Txt>
      ))}
    </View>
  );
  const box = {
    padding: 10,
    borderRadius: S["radius-sm"],
    backgroundColor: danger ? c["danger-soft"] : c.bg,
  };
  return (
    <View style={{ gap: S["space-1"] }}>
      <Txt size={S["text-sm"]} color="text-faint">
        {label}
      </Txt>
      {shown.scrolls ? (
        <ScrollView
          style={{ ...box, flexGrow: 0, maxHeight: Math.round(height * 0.6) }}
          nestedScrollEnabled
        >
          {body}
        </ScrollView>
      ) : (
        <View style={box}>{body}</View>
      )}
      {truncated && (
        <View
          testID="action-truncated"
          style={{
            paddingVertical: 6,
            paddingHorizontal: 10,
            borderRadius: 8,
            backgroundColor: c["warn-soft"],
          }}
        >
          <Txt size={S["text-sm"]}>{truncatedWords(truncated, text)}</Txt>
        </View>
      )}
      {shown.more !== null && (
        <Pressable
          testID="action-more"
          accessibilityRole="button"
          accessibilityLabel={shown.more}
          accessibilityState={{ expanded: all }}
          onPress={() => setAll(!all)}
          style={{ minHeight: TOUCH.taskRow, justifyContent: "center", alignSelf: "flex-start" }}
        >
          <Txt size={S["text-sm"]} weight="medium" color="accent">
            {shown.more}
          </Txt>
        </Pressable>
      )}
    </View>
  );
}
