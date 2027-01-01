// How a run ended, in a task's chat on iPhone (conversation.md, sections 7.7, 7.9, 16 and 17):
// the stop's note, the failed turn's card and the run line, drawn from their rows
// (presentation/endings.ts). The card leads with the triangle and its title, says the reason, and
// offers Try again first, Get help on the engine (HelpSheet.tsx), Raw with Copy request ID inside
// it, and its round Dismiss; dismissed, it folds to a line with its title that opens it again.
// A routine's run offers its routine's Run now in place of Try again, as Routines' (run-now.ts).
// On the engine, a run a named subscription's usage limit stopped is the Mac's used-up card
// (`UsedUp`): which one is used up and until when, and Move to another of its agent's; once
// moved, that the bot runs on it, with Try again. No fault, so a plain card, as the memory
// receipt's, with no triangle. Before the move it can also have the message go again at the reset
// (`sendAtReset`), the engine's own wait; a card whose message waits says so, with Cancel, and
// one whose wait ended unsent says why, as the Mac's.
// Try again sends what the desktop's does (`turnErrorOf`): the same message as a new run, on the
// gateway the chat was opened on, with write held, once per press; a refusal is said under it,
// scrubbed. Raw is read from core when it opens and shown scrubbed.
// The run line opens, in place, to the run's record (7.7): the model and the effort the run asked
// for, each only when known. The run id is a level down, in the sheet touch and hold on the
// line opens with "Copy run id" (RunActivity.tsx). What it can't do on a phone: it has no hover,
// so the record shows only once opened, and it folds in no skill notes, which the phone doesn't
// read (F-560). Opening or closing any of them keeps the reader where they are.

import {
  actionWords,
  gatewayStamp,
  type BridgeCommand,
  type ClawtrateState,
  type GatewayStamp,
  type MissedRun,
  type RunRawRead,
  type Task,
} from "@clawtrate/core";
import * as Haptics from "expo-haptics";
import { useEffect, useRef, useState, useSyncExternalStore, type ComponentRef } from "react";
import { AccessibilityInfo, AppState, findNodeHandle, Pressable, View } from "react-native";
import { canOperate } from "../../../../packages/ui/src/access.ts";
import { mayUpdateAgent, updateForRun } from "../../../../packages/ui/src/setup/agent-update.ts";
import { AGENT_FACTS, FIRST_RUN_WORDS } from "../../../../packages/ui/src/setup/first-run-words.ts";
import { useView } from "../../../../packages/ui/src/actions/view-state.ts";
import { awayWords } from "../../../../packages/ui/src/background-engine.ts";
import { startInstead } from "../../../../packages/ui/src/bots/reviewed-start.ts";
import {
  carryOnWith,
  providerName,
  endsTriesLine,
  RUNS_ON_WORDS,
  subscriptionName,
  untilWords,
  usedUpOf,
} from "../../../../packages/ui/src/bots/runs-on-words.ts";
import { formatJson } from "../../../../packages/ui/src/cards/raw-format.ts";
import { HELP_WORDS } from "../../../../packages/ui/src/help-prompt.ts";
import { engineMachine } from "../../../../packages/ui/src/format.ts";
import { endingOf, type TurnErrorEnding } from "../../../../packages/ui/src/live.ts";
import {
  failedRunOffer,
  runsMissed,
  startedChat,
} from "../../../../packages/ui/src/routines/runnable.ts";
import { missedRunWords } from "../../../../packages/ui/src/routines/schedule.ts";
import { screenStamp, shownStamp } from "../../../../packages/ui/src/stamp.ts";
import { useYesToChange } from "../decides-itself.ts";
import { scrubValue } from "../presentation/action-details.ts";
import { refusalWords, sendWait, waitWords } from "../presentation/composer.ts";
import {
  ENDING_WORDS as W,
  onEngine,
  stoppedResend,
  turnErrorPlan,
  type RunLineRow,
  type StopNoteRow,
  type TurnErrorRow,
} from "../presentation/endings.ts";
import { routineActionTarget } from "../presentation/routines.ts";
import { TASK_ACTION_WORDS } from "../presentation/task-actions.ts";
import { notAvailable } from "../not-available.ts";
import { useRunNow } from "../run-now.ts";
import { watchMachine } from "../engine.ts";
import { useRuntime } from "../runtime.ts";
import { FONTS, S, TOUCH, useTheme } from "../theme/index.ts";
import { CodeBlock, copy } from "./ActionCard.tsx";
import { HelpSheet } from "./HelpSheet.tsx";
import { ChevronIcon, CloseIcon, WarnIcon } from "./icons.tsx";
import { SystemLine } from "./SystemLine.tsx";
import { Button, RoundButton, Txt, foldState } from "./ui.tsx";

/**
 * What an ending acts in: the task, its bot's id and name, the gateway the chat was opened on, and
 * how Get help's Change model opens the model the run went by, and how it opens the chat it made,
 * where the chat can open another.
 */
export type EndingEnv = {
  taskKey: string;
  botId: string;
  bot: string;
  opened: GatewayStamp;
  onModel?: () => void;
  onOpenTask?: ((target: { botId: string; key: string }) => void) | undefined;
};

/**
 * Send again under the note of a run stopped before its bot had the message: that message once
 * more, with its files and links, as the desktop's button sends it, once per press.
 */
function SendStoppedAgain({ runId, env }: { runId: string; env: EndingEnv }) {
  const { client, send, redact } = useRuntime();
  const [sending, setSending] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const pressing = useRef(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const press = async () => {
    if (pressing.current || AppState.currentState !== "active") return;
    // What the chat holds now: another device may have sent it since this was drawn.
    const state = client.store.get();
    const waits = sendWait(env.opened, state);
    if (waits) return setRefused(waitWords(waits, state.connection));
    if (!canOperate(state.connection)) return setRefused(TASK_ACTION_WORDS.connectionChanged);
    const transcript = state.transcripts[env.taskKey];
    const run = transcript?.runs.find((each) => each.id === runId);
    const messageId = transcript && run ? stoppedResend(run, transcript) : null;
    if (messageId === null) return;
    pressing.current = true;
    setRefused(null);
    setSending(true);
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    try {
      await send({ type: "sendAgain", key: env.taskKey, messageId });
    } catch (error) {
      if (!mounted.current) return;
      const words = W.notSentAgain(refusalWords(error, redact));
      setRefused(words);
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => {});
      AccessibilityInfo.announceForAccessibilityWithOptions(words, { queue: true });
    } finally {
      pressing.current = false;
      if (mounted.current) setSending(false);
    }
  };
  return (
    <View
      // Under the note's words, which start after its mark.
      style={{ alignItems: "flex-start", gap: S["space-2"], paddingLeft: 24 + S["space-2"] }}
    >
      {refused && (
        <Txt testID="stop-note-refused" size={S["text-sm"]} color="danger">
          {refused}
        </Txt>
      )}
      <Button
        testID="stop-note-send-again"
        label={W.sendAgain}
        busy={sending}
        disabled={sending}
        onPress={() => void press()}
      />
    </View>
  );
}

/**
 * The stop's note, or a finish that beat Stop: 13 points of muted text after the run's mark, with
 * Send again under it where the row offers it.
 */
export function StopNote({ row, env }: { row: StopNoteRow; env?: EndingEnv | undefined }) {
  const { c } = useTheme();
  const rest = row.text.split("\n")[0]!.slice(row.lead.length);
  const note = (
    <View
      testID="stop-note"
      accessible
      accessibilityLabel={row.text}
      style={{ flexDirection: "row", gap: S["space-2"], paddingHorizontal: 14 }}
    >
      <View
        style={{
          width: 10,
          height: 10,
          marginTop: 5,
          borderRadius: 5,
          backgroundColor: row.mark === "done" ? c["accent-line"] : c["text-faint"],
        }}
      />
      <View style={{ flex: 1, gap: 2 }}>
        <Txt size={S["text-sm"]} color="text-muted">
          <Txt size={S["text-sm"]} color="text-muted" weight="medium">
            {row.lead}
          </Txt>
          {rest}
        </Txt>
        {row.lines.split("\n").flatMap((line) =>
          line
            ? [
                <Txt key={line} testID="stopped-with" size={S["text-sm"]} color="text-muted">
                  {line}
                </Txt>,
              ]
            : [],
        )}
      </View>
    </View>
  );
  if (!row.sendAgain || !env) return note;
  // Beside the words, not in them: VoiceOver reads the note as one, and the button is its own.
  return (
    <View style={{ gap: S["space-2"] }}>
      {note}
      <SendStoppedAgain runId={row.runId} env={env} />
    </View>
  );
}

/** A failed run's Raw, once read: what it holds, scrubbed, or why it is not here. */
function RunRaw({
  read,
  taskKey,
  runId,
}: {
  read: RunRawRead | null;
  taskKey: string;
  runId: string;
}) {
  const { redact, engine } = useRuntime();
  if (!read) return <Txt color="text-muted">{W.reading}</Txt>;
  if (read.status === "available")
    return (
      <CodeBlock
        taskKey={taskKey}
        viewKey={runId}
        testID="run-raw"
        label={W.holds[read.holds]}
        text={formatJson(scrubValue(read.payload, redact))}
        danger={false}
        truncated={null}
      />
    );
  return (
    <Txt testID="run-raw-state" size={S["text-sm"]} color="text-muted">
      {read.status === "too-large"
        ? W.tooLarge(W.holds[read.holds], read.chars, read.limit)
        : engine && !read.holds
          ? W.notKeptHere
          : W.notKept(read.holds ? W.holds[read.holds] : null)}
    </Txt>
  );
}

const unchanging = () => () => {};
const NO_TASKS: readonly Task[] = [];

/** Run now in a chat, with the status of the press and the chat it started. */
function useRoutineRunNow(id: string | undefined) {
  const { client } = useRuntime();
  const state = useSyncExternalStore(
    id ? watchMachine(client.store) : unchanging,
    client.store.get,
  );
  const held = id ? state.routines.routines.find((each) => each.id === id) : undefined;
  const run = useRunNow(
    held,
    held ? routineActionTarget(state, held) : null,
    false,
    held ? JSON.stringify(shownStamp(state.connection)) : null,
  );
  // Its bot's chats before the press that started a run: the run's own is the new one.
  const [before, setBefore] = useState<ReadonlySet<string> | null>(null);
  // A retry can confirm an earlier start. A later skip still needs its own press.
  if (before && !run.pending && held?.lastStatus === "skipped") setBefore(null);
  const chats = (held && state.tasksByBot[held.botId]) ?? NO_TASKS;
  return {
    ...run,
    state,
    started: before !== null,
    press: async () => {
      const was = new Set(chats.map(({ key }) => key));
      if (await run.start()) setBefore(was);
    },
    line: before && run.line,
    chat: before && held ? startedChat(held, chats, before) : undefined,
  };
}

function useWakeAtReset(
  now: number,
  setNow: (at: number) => void,
  ...resets: (number | null | undefined)[]
) {
  const wake = Math.min(...resets.filter((at): at is number => typeof at === "number" && at > now));
  useEffect(() => {
    if (wake === Infinity) return;
    // No longer than a timer can hold: a far reset is waited for in steps.
    const timer = setTimeout(() => setNow(Date.now()), Math.min(wake - Date.now(), 2 ** 31 - 1));
    return () => clearTimeout(timer);
  }, [wake, now, setNow]);
}

/** As on the Mac, a move to another plan or computer can let the routine run before the reset. */
function skippedUntil({ bots, accounts }: ClawtrateState, botId: string) {
  if (bots.find((bot) => bot.id === botId)?.worksOn !== undefined) return null;
  const binding = accounts.bindings.find((each) => each.botId === botId);
  const out = accounts.accounts.find((each) => each.id === binding?.account)?.out;
  return out?.skips ? out.until : null;
}

function canRunMissed(current: ClawtrateState, line: MissedRun, { taskKey, botId }: EndingEnv) {
  const items = current.transcripts[taskKey]?.items;
  if (!items || Date.now() < (skippedUntil(current, botId) ?? 0)) return false;
  const routine = runsMissed(
    line,
    { taskKey, items },
    current.routines.routines,
    current.tasksByBot[botId] ?? NO_TASKS,
    current.connection,
  );
  return routine?.botId === botId && routineActionTarget(current, routine) !== null;
}

/** A later skip can hide a successful run in the routine's last status. Its chat still names it. */
function canRunFailed(state: ClawtrateState, { routine }: TurnErrorRow, env: EndingEnv) {
  const { taskKey, botId } = env;
  if (!routine || Date.now() < (skippedUntil(state, botId) ?? 0)) return false;
  const held = failedRunOffer(routine.id, routine.at, state.routines.routines, state.connection);
  if (held?.botId !== botId || !routineActionTarget(state, held)) return false;
  const newer = state.tasksByBot[botId]?.some(
    ({ key, routine: made }) => key !== taskKey && made?.id === routine.id && made.at > routine.at,
  );
  if (newer) return false;
  // One plan notice can cover skips on both sides of a failed run in the same chat.
  const notice = state.transcripts[taskKey]?.items.findLast(
    (item) => item.missedRun?.routineId === routine.id,
  )?.missedRun;
  return !notice || !canRunMissed(state, notice, env);
}

export function SkippedRoutine({
  line,
  fallback,
  env,
}: {
  line: MissedRun;
  fallback: string;
  env: EndingEnv;
}) {
  const { client, redact } = useRuntime();
  const { taskKey, botId, onOpenTask } = env;
  const run = useRoutineRunNow(line.routineId);
  const { state } = run;
  const { plan } = line;
  const [now, setNow] = useState(Date.now);
  useWakeAtReset(now, setNow, plan?.until, skippedUntil(state, botId));
  const accounts = state.accounts.accounts;
  const account = plan && accounts.find((each) => each.subscription === plan.id);
  const words =
    plan &&
    missedRunWords(line, now, "", {
      plan: account ? providerName(account, accounts) : plan.name,
      until: untilWords(plan.until, line.dueAt ?? now),
      still: now < plan.until && account?.out?.skips === true,
    });
  const chat = run.chat;
  return (
    <View style={{ alignItems: "center", gap: S["space-2"], paddingHorizontal: 14 }}>
      <SystemLine line={words ? redact(words) : fallback} />
      {!run.started && canRunMissed(state, line, env) && (
        <Button
          testID="skipped-run-now"
          label={run.label}
          busy={run.starting}
          disabled={run.starting}
          onPress={() => {
            if (canRunMissed(client.store.get(), line, env)) void run.press();
          }}
        />
      )}
      {run.line && <SystemLine line={run.line} />}
      {run.message && run.message !== run.label && <SystemLine line={run.message} />}
      {chat && chat !== taskKey && onOpenTask && (
        <Button label="Open chat" onPress={() => onOpenTask({ botId, key: chat })} />
      )}
    </View>
  );
}

/**
 * The failed turn's card. Dismissed, it is a line with its title, which opens it again; VoiceOver
 * goes to whichever took the other's place.
 */
export function TurnError({
  row,
  env,
  onToggle,
}: {
  row: TurnErrorRow;
  env: EndingEnv;
  /** It opened or closed a part of itself: the chat keeps the reader where they are. */
  onToggle: (open: boolean) => void;
}) {
  const { c } = useTheme();
  const { client, send, redact, engine } = useRuntime();
  const { limit } = row;
  // Only the last failed run follows its program. Earlier failures are history.
  const last =
    row.help && client.store.get().transcripts[env.taskKey]?.runs.at(-1)?.id === row.runId;
  const state = useSyncExternalStore(
    limit === null && !last ? unchanging : watchMachine(client.store),
    client.store.get,
  );
  const accounts = state.accounts.accounts;
  const [dismissed, setDismissed] = useView<boolean>(
    env.taskKey,
    `turn-error:dismissed:${row.runId}`,
    false,
  );
  const [rawOpen, setRawOpen] = useView<boolean>(
    env.taskKey,
    `turn-error:rawOpen:${row.runId}`,
    false,
  );
  const [payloadOpen, setPayloadOpen] = useView<boolean>(
    env.taskKey,
    `turn-error:payloadOpen:${row.runId}`,
    false,
  );
  const [read, setRead] = useState<
    RunRawRead | { status: "failed" } | { status: "not-yet"; line: string } | null
  >(null);
  const reading = useRef(false);
  const [retrying, setRetrying] = useState(false);
  const [moving, setMoving] = useState(false);
  const [settingReset, setSettingReset] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const runNow = useRoutineRunNow(row.routine?.id);
  const { onOpenTask } = env;
  // The new run's chat, when it is another than this one.
  const chat = onOpenTask && runNow.chat !== env.taskKey ? runNow.chat : undefined;
  const [now, setNow] = useState(Date.now);
  // As the Mac, the reported reset is said only for a run that names no subscription, while ahead.
  const resetsAt =
    limit?.subscription === undefined && limit?.resetsAt !== undefined && limit.resetsAt > now
      ? limit.resetsAt
      : null;
  const binding = state.accounts.bindings.find((each) => each.botId === env.botId);
  const used = binding && limit ? usedUpOf({ error: limit }, accounts, now) : null;
  // The card wakes as the reset the run reported comes, or its subscription's own, if sooner.
  useWakeAtReset(
    now,
    setNow,
    limit?.resetsAt,
    used?.account.out?.until,
    row.routine && skippedUntil(runNow.state, env.botId),
  );
  const runsOn = binding && accounts.find((each) => each.id === binding.account);
  const movedTo = used && runsOn?.id !== used.account.id ? runsOn : undefined;
  // Its writes only on a connection that is connected and may manage, as the engine's other writes.
  const live = state.connection.status === "connected" && state.connection.canManage;
  const other = used && live && !movedTo ? carryOnWith(used.account, accounts, now) : undefined;
  const held = state.bots.find((each) => each.id === env.botId)?.google?.choice !== undefined;
  const instead =
    other && binding ? startInstead(state.accounts, other, binding, { bot: env.bot, held }) : null;
  const ends = other ? endsTriesLine(state.tasksByBot, [env.botId], env.taskKey) : null;
  // As the Mac's: the person's own message, the chat's last, can go again at the reset the run
  // gave, where the engine holds that wait and the person may send. One that waits stands until
  // the engine says what became of it.
  const transcript = state.transcripts[env.taskKey];
  const run = transcript?.runs.find((each) => each.id === row.runId);
  const program = last && state.engineAgents?.find((each) => each.agent === binding?.provider);
  const bot = program && state.bots.find((each) => each.id === env.botId);
  const update =
    program &&
    bot &&
    run &&
    updateForRun(program, bot, run, transcript?.runs.at(-1)) &&
    live &&
    mayUpdateAgent(state.connection) &&
    program.canUpdate &&
    !program.updating &&
    !program.updateWaits
      ? AGENT_FACTS[program.agent].name
      : null;
  const asked = transcript?.items.find((item) => item.id === run?.anchorItemId);
  const waits = run?.atReset?.state === "waiting" ? run.atReset.at : null;
  const resets = waits ?? limit?.resetsAt ?? null;
  const mayWait =
    state.connection.sendsAtReset === true &&
    canOperate(state.connection) &&
    row.tryAgain !== null &&
    asked?.via === undefined &&
    asked?.sender === undefined &&
    !asked?.notAtReset &&
    transcript?.runs.at(-1)?.id === row.runId;
  const atReset = resets !== null && (waits !== null || (mayWait && resets > now)) ? resets : null;
  // Offered on the used-up card before a move, as the Mac's: the time it would go.
  const offersAt = used && !movedTo && waits === null ? atReset : null;
  // As the Mac's: an agent's own free models are said by its name, not a plan's.
  const [until, forNow, usedName] = used?.free
    ? [RUNS_ON_WORDS.freeUsedUp, RUNS_ON_WORDS.freeUsedUpForNow, providerName]
    : [RUNS_ON_WORDS.usedUp, RUNS_ON_WORDS.usedUpForNow, subscriptionName];
  const title = !used
    ? row.title
    : redact(
        movedTo
          ? RUNS_ON_WORDS.nowRunsOn(env.bot, subscriptionName(movedTo, accounts, "inside"))
          : used.until === null
            ? forNow(usedName(used.account, accounts))
            : until(usedName(used.account, accounts), untilWords(used.until, now)),
      );
  // Try again and Run now only where they wouldn't just stop again: once moved. No Raw, as the Mac.
  const retries = row.tryAgain !== null && (!used || (movedTo !== undefined && live));
  const runsNow =
    !runNow.started && (!used || movedTo !== undefined) && canRunFailed(runNow.state, row, env);
  const helps = row.help && !movedTo;
  const raw = row.raw && !used;
  const pressing = useRef(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  // Dismiss and the line swap places: VoiceOver goes to what replaced it.
  const moved = useRef(false);
  const line = useRef<ComponentRef<typeof Pressable>>(null);
  const close = useRef<ComponentRef<typeof Pressable>>(null);
  useEffect(() => {
    if (!moved.current) return;
    moved.current = false;
    const node = findNodeHandle((dismissed ? line : close).current);
    if (typeof node === "number") AccessibilityInfo.setAccessibilityFocus(node);
  }, [dismissed]);
  const fold = (next: boolean) => {
    moved.current = true;
    setDismissed(next);
    onToggle(!next);
  };

  // Only the disclosure survives a row leaving the list. Read its payload again on remount.
  const showPayload = !dismissed && rawOpen && (!row.details || payloadOpen);
  useEffect(() => {
    if (!showPayload) return;
    if (!reading.current && (!read || read.status === "failed")) {
      reading.current = true;
      setRead(null);
      void send({ type: "readRunRaw", key: env.taskKey, runId: row.runId })
        .then(
          (answer) => mounted.current && setRead(answer ?? { status: "not-kept", holds: null }),
          (error: unknown) => {
            if (!mounted.current) return;
            const line = notAvailable(W.raw, error);
            setRead(line ? { status: "not-yet", line } : { status: "failed" });
          },
        )
        .finally(() => {
          reading.current = false;
        });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- retry a failed read only on reopening
  }, [showPayload, env.taskKey, row.runId, send]);

  const showRaw = (open: boolean) => {
    setRawOpen(open);
    onToggle(open);
    if (!open) setPayloadOpen(false);
  };

  /** Try again: what the card's run sends now, as the chat is now, once per press. */
  const tryAgain = () => {
    if (pressing.current || AppState.currentState !== "active") return;
    const state = client.store.get();
    const waits = sendWait(env.opened, state);
    if (waits) return setRefused(waitWords(waits, state.connection));
    if (!canOperate(state.connection)) return setRefused(TASK_ACTION_WORDS.connectionChanged);
    const transcript = state.transcripts[env.taskKey];
    const run = transcript?.runs.find((each) => each.id === row.runId);
    const on = engine ? engineMachine(state.connection) : undefined;
    const ending = run && endingOf(run, transcript, onEngine(on));
    if (!transcript || !run || !ending) return;
    const said = turnErrorPlan(run, ending as TurnErrorEnding, transcript, env.bot, on);
    const resend = said.resend;
    if (!resend || said.sending) return;
    const key = env.taskKey;
    const command: BridgeCommand = said.notRun
      ? { type: "retryNotRun", key, runId: run.id, stamp: gatewayStamp(state.connection) }
      : resend.kind === "again"
        ? { type: "sendAgain", key, messageId: resend.messageId }
        : resend.kind === "retained"
          ? { type: "retryNotRun", key, runId: resend.runId }
          : {
              type: "sendMessage",
              key,
              text: resend.text,
              mode: "auto",
              attachmentIds: [],
              ...(resend.replyToId ? { replyToId: resend.replyToId } : {}),
            };
    pressing.current = true;
    setRefused(null);
    setRetrying(true);
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    void (send(command) as Promise<unknown>)
      .catch((error: unknown) => {
        if (!mounted.current) return;
        const words = W.notSentAgain(refusalWords(error, redact));
        setRefused(words);
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => {});
        AccessibilityInfo.announceForAccessibilityWithOptions(words, { queue: true });
      })
      .finally(() => {
        pressing.current = false;
        if (mounted.current) setRetrying(false);
      });
  };

  const yesTo = useYesToChange();
  /** Move: one write, the bot's model and effort kept unless the card says otherwise (`instead`). */
  const move = async (withoutAsking?: string) => {
    if (!other || !binding || pressing.current) return;
    pressing.current = true;
    setRefused(null);
    setMoving(true);
    try {
      await send({
        type: "changeBotAccount",
        botId: binding.botId,
        account: other.id,
        provider: other.provider,
        model: instead?.model ?? binding.model ?? "",
        effort: instead ? instead.effort : binding.effort,
        ...(withoutAsking === undefined ? {} : { withoutAsking }),
        stamp: await screenStamp(
          { getState: client.store.get, subscribe: client.store.subscribe },
          state.accounts.readOn ?? shownStamp(state.connection),
        ),
      });
      AccessibilityInfo.announceForAccessibilityWithOptions(
        redact(RUNS_ON_WORDS.nowRunsOn(env.bot, subscriptionName(other, accounts, "inside"))),
        { queue: true },
      );
    } catch (error) {
      if (!mounted.current) return;
      const words = refusalWords(error, redact);
      setRefused(words);
      AccessibilityInfo.announceForAccessibilityWithOptions(words, { queue: true });
    } finally {
      pressing.current = false;
      if (mounted.current) setMoving(false);
    }
  };

  /**
   * Has the message go again at the reset, or no longer: one write, the Mac's. VoiceOver hears
   * what takes the pressed button's place, as the Mac's focus goes there.
   */
  const setAtReset = (cancel: boolean) => {
    if (pressing.current || atReset === null) return;
    const state = client.store.get();
    const held = sendWait(env.opened, state);
    if (held) return setRefused(waitWords(held, state.connection));
    pressing.current = true;
    setRefused(null);
    setSettingReset(true);
    void (
      send({
        type: "sendAtReset",
        key: env.taskKey,
        runId: row.runId,
        ...(cancel && { cancel: true as const }),
      }) as Promise<unknown>
    )
      .then(() =>
        AccessibilityInfo.announceForAccessibilityWithOptions(
          cancel
            ? RUNS_ON_WORDS.tryAt(untilWords(atReset, Date.now()))
            : RUNS_ON_WORDS.tryingAt(untilWords(atReset, Math.min(atReset, Date.now()))),
          { queue: true },
        ),
      )
      .catch((error: unknown) => {
        if (!mounted.current) return;
        const words = refusalWords(error, redact);
        setRefused(words);
        AccessibilityInfo.announceForAccessibilityWithOptions(words, { queue: true });
      })
      .finally(() => {
        pressing.current = false;
        if (mounted.current) setSettingReset(false);
      });
  };

  const copyRequest = async () => {
    if (!row.requestId) return;
    // The clipboard refused: the id above the button is there to select by hand.
    await copy(row.requestId, W.copiedRequestId);
  };

  if (dismissed)
    return (
      <Pressable
        ref={line}
        testID="turn-error-line"
        accessibilityRole="button"
        accessibilityLabel={title}
        onPress={() => fold(false)}
        style={{ minHeight: TOUCH.taskRow, justifyContent: "center", paddingHorizontal: 14 }}
      >
        <Txt size={S["text-sm"]} color="text-muted">
          {title}
        </Txt>
      </Pressable>
    );
  return (
    <View
      testID="turn-error"
      accessibilityRole="alert"
      style={{
        backgroundColor: used ? c["bg-inset"] : c["danger-soft"],
        borderRadius: S["radius-md"],
        padding: S["space-3"],
        gap: S["space-2"],
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: S["space-2"] }}>
        {!used && (
          <View style={{ paddingTop: 3 }}>
            <WarnIcon color={c.danger} />
          </View>
        )}
        <Txt testID="turn-error-title" weight="medium" style={{ flex: 1 }}>
          {title}
        </Txt>
        <RoundButton
          ref={close}
          testID="turn-error-dismiss"
          label={W.dismiss}
          small
          fill="button-fill"
          onPress={() => {
            fold(true);
            // On the engine, held to the engine the chat was opened on, as its other writes are.
            if (row.releases)
              void send({
                type: "dismissNotRun",
                key: env.taskKey,
                runId: row.runId,
                ...(engine ? { stamp: env.opened } : {}),
              }).catch(() => {});
          }}
        >
          <CloseIcon color={c["text-muted"]} size={14} />
        </RoundButton>
      </View>
      {row.reason !== "" && !used && (
        <Txt testID="turn-error-reason" size={S["text-sm"]} color="text-muted">
          {row.reason}
        </Txt>
      )}
      {resetsAt !== null && (
        <Txt testID="turn-error-reset" size={S["text-sm"]} color="text-muted">
          {RUNS_ON_WORDS.reportedReset(untilWords(resetsAt, now))}
        </Txt>
      )}
      {waits !== null && !movedTo && (
        <View
          style={{
            flexDirection: "row",
            flexWrap: "wrap",
            alignItems: "center",
            gap: S["space-2"],
          }}
        >
          <Txt testID="turn-error-waits" size={S["text-sm"]} color="text-muted">
            {RUNS_ON_WORDS.tryingAt(untilWords(waits, Math.min(waits, now)))}
          </Txt>
          <Button
            testID="turn-error-cancel-at-reset"
            label="Cancel"
            busy={settingReset}
            disabled={settingReset}
            onPress={() => setAtReset(true)}
          />
        </View>
      )}
      {!used && (run?.atReset?.state === "missed" || run?.atReset?.state === "not-sent") && (
        <Txt testID="turn-error-not-tried-at-reset" size={S["text-sm"]} color="text-muted">
          {RUNS_ON_WORDS.notTriedAt(
            untilWords(run.atReset.at, run.endedAt ?? now),
            run.atReset.state === "missed"
              ? `${state.connection.computer ?? "this computer"} ${awayWords(state.connection)}`
              : `${env.bot} couldn't run`,
          )}
        </Txt>
      )}
      {row.notes.split("\n").flatMap((note) =>
        note
          ? [
              <Txt key={note} testID="turn-error-note" size={S["text-sm"]} color="text-muted">
                {note}
              </Txt>,
            ]
          : [],
      )}
      {instead && (
        <Txt testID="turn-error-move-model" size={S["text-sm"]} color="text-muted">
          {redact(instead.line)}
        </Txt>
      )}
      {ends && (
        <Txt testID="turn-error-move-ends" size={S["text-sm"]} color="text-muted">
          {ends}
        </Txt>
      )}
      {refused && (
        <Txt testID="turn-error-refused" size={S["text-sm"]} color="danger">
          {refused}
        </Txt>
      )}
      {[runNow.line, runNow.message].flatMap((said) =>
        said
          ? [
              <Txt
                key={said}
                testID="turn-error-run-note"
                size={S["text-sm"]}
                color={runNow.failed && said === runNow.message ? "danger" : "text-muted"}
              >
                {said}
              </Txt>,
            ]
          : [],
      )}
      {(retries || offersAt !== null || other || helps || raw || runsNow || chat) && (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: S["space-2"] }}>
          {offersAt !== null && (
            <Button
              testID="turn-error-try-at-reset"
              label={RUNS_ON_WORDS.tryAt(untilWords(offersAt, now))}
              variant="primary"
              busy={settingReset}
              disabled={settingReset}
              onPress={() => setAtReset(false)}
            />
          )}
          {retries && (
            <Button
              testID="turn-error-retry"
              label={W.tryAgain}
              variant={row.tryAgainLeads || used ? "primary" : "default"}
              busy={retrying || row.tryAgain === "busy"}
              disabled={retrying || row.tryAgain === "busy"}
              onPress={tryAgain}
            />
          )}
          {other && (
            <Button
              testID="turn-error-move"
              label={redact(RUNS_ON_WORDS.moveTo(subscriptionName(other, accounts, "inside")))}
              variant={atReset === null ? "primary" : "default"}
              busy={moving}
              disabled={moving}
              onPress={() =>
                yesTo(
                  state,
                  state.bots.find((each) => each.id === env.botId),
                  other.provider,
                  subscriptionName(other, accounts, "inside"),
                  (withoutAsking) => void move(withoutAsking),
                )
              }
            />
          )}
          {runsNow && (
            <Button
              testID="turn-error-run-now"
              label={runNow.label}
              variant={row.tryAgainLeads ? "primary" : "default"}
              busy={runNow.starting}
              disabled={runNow.starting}
              onPress={() => {
                if (canRunFailed(client.store.get(), row, env)) void runNow.press();
              }}
            />
          )}
          {chat && (
            <Button
              testID="turn-error-open-chat"
              label="Open chat"
              onPress={() => onOpenTask?.({ botId: env.botId, key: chat })}
            />
          )}
          {helps && (
            <Button
              testID="turn-error-help"
              label={update ? FIRST_RUN_WORDS.update : HELP_WORDS.title}
              spoken={update ? `${FIRST_RUN_WORDS.update} ${update}` : HELP_WORDS.title}
              {...(update && { hint: "Opens Get help." })}
              onPress={() => setHelpOpen(true)}
            />
          )}
          {raw && (
            <Pressable
              testID="turn-error-raw-toggle"
              accessibilityRole="button"
              {...foldState(rawOpen)}
              onPress={() => showRaw(!rawOpen)}
              style={{
                minHeight: TOUCH.roundButton,
                flexDirection: "row",
                alignItems: "center",
                gap: S["space-2"],
                paddingHorizontal: S["space-3"],
              }}
            >
              <Txt weight="medium" color="text-muted">
                {row.details ? W.details : W.raw}
              </Txt>
              <View style={{ transform: [{ rotate: rawOpen ? "90deg" : "0deg" }] }}>
                <ChevronIcon color={c["text-faint"]} size={12} />
              </View>
            </Pressable>
          )}
        </View>
      )}
      {rawOpen && (
        <View testID="turn-error-raw" style={{ gap: S["space-2"] }}>
          {row.requestId && (
            <View style={{ gap: 2 }}>
              <Txt size={S["text-sm"]} color="text-faint">
                {W.requestId}
              </Txt>
              <Txt
                testID="request-id"
                size={S["text-sm"]}
                selectable
                style={{ fontFamily: FONTS.mono }}
              >
                {row.requestId}
              </Txt>
              <Button
                testID="turn-error-copy"
                label={W.copyRequestId}
                onPress={() => void copyRequest()}
              />
            </View>
          )}
          {row.details && !payloadOpen && (
            <Txt testID="turn-error-details" size={S["text-sm"]} selectable>
              {row.details}
            </Txt>
          )}
          {row.details && row.rawEvent && (
            <Button
              label={W.raw}
              testID="turn-error-payload-toggle"
              variant="quiet"
              onPress={() => {
                setPayloadOpen(!payloadOpen);
                onToggle(!payloadOpen);
              }}
            />
          )}
          {/* Keep the gateway's sentence visible once, even when the raw event is open. */}
          {(!row.details || payloadOpen) &&
            (read?.status === "failed" ? (
              <Txt testID="run-raw-error" color="text-muted">
                Couldn't read Raw.
              </Txt>
            ) : read?.status === "not-yet" ? (
              <Txt testID="run-raw-not-yet" color="text-muted">
                {read.line}
              </Txt>
            ) : (
              <RunRaw taskKey={env.taskKey} runId={row.runId} read={read} />
            ))}
        </View>
      )}
      {helpOpen && (
        <HelpSheet
          subject={{ botId: env.botId, run: { key: env.taskKey, runId: row.runId } }}
          onClose={() => setHelpOpen(false)}
          onModel={env.onModel}
          onOpenTask={env.onOpenTask}
        />
      )}
    </View>
  );
}

/** The gateway's run record, inside the activity disclosure: only what the gateway reported. */
export function RunRecord({ row, effort }: { row: RunLineRow; effort: string | null }) {
  const record = actionWords.RUN_LINE.record(row.model, effort);
  if (!record) return null;
  return (
    <Txt
      testID="run-record"
      size={S["text-sm"]}
      color="text-muted"
      style={{ paddingHorizontal: 14, paddingBottom: S["space-2"] }}
    >
      {record}
    </Txt>
  );
}
