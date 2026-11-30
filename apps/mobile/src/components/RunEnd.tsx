// How a run ended, in a task's chat on iPhone (conversation.md, sections 7.7, 7.9, 16 and 17):
// the stop's note, the failed turn's card and the run line, drawn from their rows
// (presentation/endings.ts). The card leads with the triangle and its title, says the reason, and
// offers Try again, Copy request ID, Raw and its round Dismiss; dismissed, it folds to a line with
// its title that opens it again. Try again sends what the desktop's does (`turnErrorOf`): the same
// message as a new run, on the gateway the chat was opened on, with write held, once per press;
// a refusal is said under it, scrubbed. Raw is read from core when it opens and shown scrubbed.
// The run line opens, in place, to the run's record (7.7): the model, the effort the task asks
// for and the run id with "Copy run id". What it can't do on a phone: it has no hover, so the
// record is its tooltip only once opened, and it folds in no skill notes, which the phone doesn't
// read (F-560). Opening or closing any of them keeps the reader where they are.

import {
  actionWords,
  gatewayStamp,
  type BridgeCommand,
  type GatewayStamp,
  type RunRawRead,
} from "@clawtrate/core";
import { useEffect, useRef, useState, type ComponentRef } from "react";
import { AccessibilityInfo, AppState, findNodeHandle, Pressable, View } from "react-native";
import { canWrite } from "../../../../packages/ui/src/access.ts";
import { useView, viewKeys } from "../../../../packages/ui/src/actions/view-state.ts";
import { formatJson } from "../../../../packages/ui/src/cards/raw-format.ts";
import { endingOf, turnErrorOf, type TurnErrorEnding } from "../../../../packages/ui/src/live.ts";
import { scrubValue } from "../presentation/action-details.ts";
import { COMPOSER_WORDS, refusalWords, sendWait } from "../presentation/composer.ts";
import {
  ENDING_WORDS as W,
  type RunLineRow,
  type StopNoteRow,
  type TurnErrorRow,
} from "../presentation/endings.ts";
import { TASK_ACTION_WORDS } from "../presentation/task-actions.ts";
import { useRuntime } from "../runtime.ts";
import { FONTS, S, TOUCH, useTheme } from "../theme/index.ts";
import { CodeBlock, copy } from "./ActionCard.tsx";
import { ChevronIcon, CloseIcon, WarnIcon } from "./icons.tsx";
import { Button, Txt } from "./ui.tsx";

/** What an ending acts in: the task, its bot's name, and the gateway the chat was opened on. */
export type EndingEnv = { taskKey: string; bot: string; opened: GatewayStamp };

/** The stop's note, or a finish that beat Stop: 13 points of muted text after the run's mark. */
export function StopNote({ row }: { row: StopNoteRow }) {
  const { c } = useTheme();
  const rest = row.text.split("\n")[0]!.slice(row.lead.length);
  return (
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
}

/** A failed run's Raw, once read: what it holds, scrubbed, or why it is not here. */
function RunRaw({ read }: { read: RunRawRead | null }) {
  const { redact } = useRuntime();
  if (!read) return <Txt color="text-muted">{W.reading}</Txt>;
  if (read.status === "available")
    return (
      <CodeBlock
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
        : W.notKept(read.holds ? W.holds[read.holds] : null)}
    </Txt>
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
  const { client, send, redact } = useRuntime();
  const [dismissed, setDismissed] = useState(false);
  const [rawOpen, setRawOpen] = useState(false);
  const [read, setRead] = useState<RunRawRead | { status: "failed" } | null>(null);
  const reading = useRef(false);
  const [retrying, setRetrying] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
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

  const showRaw = (open: boolean) => {
    setRawOpen(open);
    onToggle(open);
    // Read when it is opened, as a step's raw is; it is not in the state.
    if (open && !reading.current && (!read || read.status === "failed")) {
      reading.current = true;
      setRead(null);
      void send({ type: "readRunRaw", key: env.taskKey, runId: row.runId })
        .then(
          (answer) => mounted.current && setRead(answer ?? { status: "not-kept", holds: null }),
          () => mounted.current && setRead({ status: "failed" }),
        )
        .finally(() => {
          reading.current = false;
        });
    }
  };

  /** Try again: what the card's run sends now, as the chat is now, once per press. */
  const tryAgain = () => {
    if (pressing.current || AppState.currentState !== "active") return;
    const state = client.store.get();
    const waits = sendWait(env.opened, state);
    if (waits) return setRefused(COMPOSER_WORDS[waits]);
    if (!canWrite(state.connection)) return setRefused(TASK_ACTION_WORDS.connectionChanged);
    const transcript = state.transcripts[env.taskKey];
    const run = transcript?.runs.find((each) => each.id === row.runId);
    const ending = run && endingOf(run, transcript);
    if (!transcript || !run || !ending) return;
    const said = turnErrorOf(run, ending as TurnErrorEnding, transcript, env.taskKey, env.bot);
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
    void (send(command) as Promise<unknown>)
      .catch((error: unknown) => {
        if (!mounted.current) return;
        const words = W.notSentAgain(refusalWords(error, redact));
        setRefused(words);
        AccessibilityInfo.announceForAccessibilityWithOptions(words, { queue: true });
      })
      .finally(() => {
        pressing.current = false;
        if (mounted.current) setRetrying(false);
      });
  };

  const copyRequest = async () => {
    if (!row.requestId) return;
    // The clipboard refused: Raw shows the id, to select by hand.
    if (!(await copy(row.requestId, W.copiedRequestId)) && !rawOpen && mounted.current)
      showRaw(true);
  };

  if (dismissed)
    return (
      <Pressable
        ref={line}
        testID="turn-error-line"
        accessibilityRole="button"
        accessibilityLabel={row.title}
        onPress={() => fold(false)}
        style={{ minHeight: TOUCH.taskRow, justifyContent: "center", paddingHorizontal: 14 }}
      >
        <Txt size={S["text-sm"]} color="text-muted">
          {row.title}
        </Txt>
      </Pressable>
    );
  return (
    <View
      testID="turn-error"
      accessibilityRole="alert"
      style={{
        backgroundColor: c["danger-soft"],
        borderRadius: S["radius-md"],
        padding: S["space-3"],
        gap: S["space-2"],
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: S["space-2"] }}>
        <View style={{ paddingTop: 3 }}>
          <WarnIcon color={c.danger} />
        </View>
        <Txt testID="turn-error-title" weight="medium" style={{ flex: 1 }}>
          {row.title}
        </Txt>
        <Pressable
          ref={close}
          testID="turn-error-dismiss"
          accessibilityRole="button"
          accessibilityLabel={W.dismiss}
          hitSlop={(TOUCH.taskRow - 28) / 2}
          onPress={() => {
            fold(true);
            if (row.releases)
              void send({ type: "dismissNotRun", key: env.taskKey, runId: row.runId }).catch(
                () => {},
              );
          }}
          style={{
            width: 28,
            height: 28,
            borderRadius: 14,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <CloseIcon color={c["text-muted"]} size={14} />
        </Pressable>
      </View>
      {row.reason !== "" && (
        <Txt testID="turn-error-reason" size={S["text-sm"]}>
          {row.reason}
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
      {refused && (
        <Txt testID="turn-error-refused" size={S["text-sm"]} color="danger">
          {refused}
        </Txt>
      )}
      {(row.tryAgain || row.requestId || row.raw) && (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: S["space-2"] }}>
          {row.tryAgain && (
            <Button
              testID="turn-error-retry"
              label={W.tryAgain}
              busy={retrying || row.tryAgain === "busy"}
              disabled={retrying || row.tryAgain === "busy"}
              onPress={tryAgain}
            />
          )}
          {row.requestId && (
            <Button
              testID="turn-error-copy"
              label={W.copyRequestId}
              variant="quiet"
              onPress={() => void copyRequest()}
            />
          )}
          {row.raw && (
            <Pressable
              testID="turn-error-raw-toggle"
              accessibilityRole="button"
              accessibilityState={{ expanded: rawOpen }}
              onPress={() => showRaw(!rawOpen)}
              style={{
                minHeight: TOUCH.roundButton,
                justifyContent: "center",
                paddingHorizontal: S["space-3"],
              }}
            >
              <Txt weight="medium" color="text-muted">
                {row.details ? W.details : W.raw}
              </Txt>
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
            </View>
          )}
          {row.details && (
            <Txt size={S["text-sm"]} selectable style={{ fontFamily: FONTS.mono }}>
              {row.details}
            </Txt>
          )}
          {/* What the gateway sent of the failure; with only its words, nothing more. */}
          {!row.details &&
            (read?.status === "failed" ? (
              <Txt testID="run-raw-error" color="text-muted">
                Couldn't read Raw.
              </Txt>
            ) : (
              <RunRaw read={read} />
            ))}
        </View>
      )}
    </View>
  );
}

/**
 * The run line (7.7): one quiet line after everything the run put in the transcript, with its
 * chevron; opened, the run's record. Open stays open, as the desktop keeps it (`viewKeys.run`).
 */
export function RunLine({
  row,
  taskKey,
  effort,
  onToggle,
}: {
  row: RunLineRow;
  taskKey: string;
  /** The reasoning effort the task asks for. */
  effort: string | null;
  onToggle: (open: boolean) => void;
}) {
  const { c } = useTheme();
  const [open, setOpen] = useView<boolean>(taskKey, viewKeys.run(row.runId), false);
  const R = actionWords.RUN_LINE;
  const record = `${row.model ?? R.modelNotReported} · ${R.effort(effort)}`;
  return (
    <View>
      <Pressable
        testID="run-line"
        accessibilityRole="button"
        accessibilityLabel={row.text}
        accessibilityState={{ expanded: open }}
        onPress={() => {
          setOpen(!open);
          onToggle(!open);
        }}
        style={{
          minHeight: TOUCH.taskRow,
          flexDirection: "row",
          alignItems: "center",
          gap: S["space-2"],
          paddingHorizontal: 14,
        }}
      >
        <Txt
          testID="run-line-text"
          size={S["text-sm"]}
          color="text-faint"
          style={{ flexShrink: 1 }}
        >
          {row.head}
          {row.failed && (
            <Txt size={S["text-sm"]} color="danger">
              {` · ${row.failed}`}
            </Txt>
          )}
          {row.problems !== "" && ` · ${row.problems}`}
        </Txt>
        <View style={{ transform: [{ rotate: open ? "90deg" : "0deg" }] }}>
          <ChevronIcon color={c["text-faint"]} size={12} />
        </View>
      </Pressable>
      {open && (
        <View
          testID="run-record"
          style={{ paddingHorizontal: 14, gap: S["space-1"], paddingBottom: S["space-2"] }}
        >
          <Txt size={S["text-sm"]} color="text-muted">
            {record}
          </Txt>
          <Txt testID="run-id" size={S["text-sm"]} selectable style={{ fontFamily: FONTS.mono }}>
            {row.runId}
          </Txt>
          <Button
            testID="copy-run-id"
            label={W.copyRunId}
            variant="quiet"
            onPress={() => void copy(row.runId, W.copiedRunId)}
          />
        </View>
      )}
    </View>
  );
}
