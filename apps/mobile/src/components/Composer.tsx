// The composer at the foot of a chat (visual-language.md, sections 8 and 12; conversation.md,
// section 15): one rounded bar with the field, "Ask <Bot>", that grows to a limit, Stop beside
// Send while a run this device can stop goes on, "Stopping…" once it is asked, and the Send
// arrow once there is text. Send is the one send operation, as the desktop's: it takes the words
// at once and leaves the field to the next ones; if core refuses them, they come back, ahead of
// anything typed since, with why. Return adds a line. The draft is kept per task on each gateway
// (`drafts.ts`), and the field shows the draft of where it is in the same render; words sent
// stay kept until the gateway accepts them, and words iOS ended the app on come back marked as
// maybe sent. Focus stays in the field after a send, for VoiceOver too, and VoiceOver hears each
// message's own state as it changes: Sending, Sends when reconnected, Sent. A new task's first
// message, once core keeps a record of its creation, says what became of it in the new task's
// chat (`NewTask`). A reply carries the id of the message it answers, as the desktop's does,
// and choosing Reply puts the focus in the field. Attachments, "@" and "/", dictation and the
// send menu are not here yet.

import {
  isStopNow,
  type Bot,
  type ConnectionState,
  type Run,
  type Transcript,
} from "@clawtrate/core";
import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentRef,
  type ReactNode,
} from "react";
import { AccessibilityInfo, Pressable, TextInput, useWindowDimensions, View } from "react-native";
import { currentRun, sendName } from "../../../../packages/ui/src/live.ts";
import {
  COMPOSER_WORDS as W,
  composerView,
  fieldMaxHeight,
  refusalWords,
} from "../presentation/composer.ts";
import { OUTBOX_WORDS, spokenState } from "../presentation/outbox.ts";
import { useRuntime } from "../runtime.ts";
import { FONTS, S, TOUCH, useTheme } from "../theme/index.ts";
import type { ColorToken } from "../theme/tokens.ts";
import { ArrowUpIcon } from "./icons.tsx";
import { Txt } from "./ui.tsx";

/** A round control in the bar: 40 points, its hit area 44. */
function Round({
  label,
  fill,
  testID,
  onPress,
  children,
}: {
  label: string;
  fill: ColorToken;
  testID: string;
  onPress: () => void;
  children: ReactNode;
}) {
  const { c } = useTheme();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      hitSlop={(TOUCH.taskRow - TOUCH.roundButton) / 2}
      onPress={onPress}
      style={({ pressed }) => ({
        width: TOUCH.roundButton,
        height: TOUCH.roundButton,
        borderRadius: TOUCH.roundButton / 2,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: c[fill],
        opacity: pressed ? 0.7 : 1,
      })}
    >
      {children}
    </Pressable>
  );
}

const say = (words: string) =>
  AccessibilityInfo.announceForAccessibilityWithOptions(words, { queue: true });

export function Composer({
  bot,
  taskKey,
  transcript,
  connected,
  connection,
  draft,
  autoFocus = false,
  replyToId = null,
  onSent,
  onCreated,
}: {
  bot: Bot;
  /** The task it sends to; null for a new task, which the first message creates. */
  taskKey: string | null;
  transcript: Transcript | undefined;
  connected: boolean;
  /** The connection, whose gateway its draft belongs to (`Drafts.place`). */
  connection: Pick<ConnectionState, "gatewayId" | "target">;
  /** The task its draft is kept for, or `new:<bot>`. */
  draft: string;
  autoFocus?: boolean;
  /** The message the next one sent replies to (`MessageActions`); the field takes the focus. */
  replyToId?: string | null;
  /** A message went into the task's outbox, replying to this message or to none. */
  onSent?: (replyToId: string | null) => void;
  /** The first message created this task. */
  onCreated?: (key: string) => void;
}) {
  const { send, redact, drafts } = useRuntime();
  const { c, scheme } = useTheme();
  const { fontScale, height } = useWindowDimensions();
  const field = useRef<ComponentRef<typeof TextInput>>(null);
  // Where its draft is; while the gateway says who it is again, Send waits (`waits`).
  const { key: draftKey, waits } = drafts.place(connection, draft);
  // The draft of where the composer is, read in the render that draws it (`drafts.ts`).
  const text = useSyncExternalStore(drafts.subscribe, () => drafts.get(draftKey));
  const returned = useSyncExternalStore(drafts.subscribe, () => drafts.returned(draftKey));
  const setText = (next: string) => drafts.set(draftKey, next);
  const [focused, setFocused] = useState(false);
  const [notice, setNotice] = useState<{ title: string; reason: string } | null>(null);
  // One send at a time: while one is handed over, another press does nothing.
  const sending = useRef(false);
  // Where Send was pressed while the gateway said who it is again (`waits`).
  const asked = useRef<string | null>(null);
  const view = composerView(transcript, bot.name, connected);
  // What VoiceOver last said of each message sent from here, until it is Sent or taken away. A
  // task just created follows its first message.
  const told = useRef<Map<string, string> | null>(null);
  told.current ??= new Map(
    autoFocus
      ? (transcript?.outbox ?? []).map((m) => [m.id, spokenState(m, connected, null)!])
      : [],
  );
  useEffect(() => {
    for (const [id, said] of told.current!) {
      const now = spokenState(
        transcript?.outbox.find((m) => m.id === id),
        connected,
        said,
      );
      if (now !== null && now !== said) say(now);
      if (now === null || now === OUTBOX_WORDS.sent) told.current!.delete(id);
      else told.current!.set(id, now);
    }
  });

  // Reply was chosen: the field takes the focus, VoiceOver's too.
  useEffect(() => {
    if (!replyToId) return;
    field.current?.focus();
    if (field.current) AccessibilityInfo.sendAccessibilityEvent(field.current, "focus");
  }, [replyToId]);

  const stop = (run: Run) => {
    if (taskKey) void send({ type: "stopRun", key: taskKey, runId: run.id }).catch(() => {});
    say(W.stopSaid);
  };

  const submit = async () => {
    if (text.trim() === "" || sending.current) return;
    if (waits) {
      asked.current = draftKey;
      return;
    }
    setNotice(null);
    // "Stop now" typed during a run is Stop, as the button is: it is not sent as words.
    if (taskKey && currentRun(transcript) && isStopNow(text)) {
      if (!view.stoppable) {
        setNotice({ title: W.stopNow, reason: W.stopNowWhy });
        return;
      }
      setText("");
      stop(view.stoppable);
      return;
    }
    sending.current = true;
    const words = text;
    const where = draftKey;
    const replyTo = taskKey ? replyToId : null;
    // Kept until the gateway accepts what they become, so iOS ending the app loses none.
    const held = drafts.hold(where, words, taskKey ? undefined : bot.id);
    setText("");
    const O = OUTBOX_WORDS;
    const first = !connected ? O.reconnect : O.sending;
    try {
      if (taskKey) {
        const { messageId } = await send({
          type: "sendMessage",
          key: taskKey,
          text: words,
          mode: "auto",
          attachmentIds: [],
          ...(replyTo ? { replyToId: replyTo } : {}),
        });
        held.sent(taskKey, messageId);
        const said =
          view.mode === "hold"
            ? `${O.held}. ${O.answerElsewhere}`
            : view.stopping
              ? O.queued
              : first;
        say(said);
        told.current!.set(messageId, said);
        onSent?.(replyTo);
      } else {
        say(first);
        const { key } = await send({ type: "createTask", botId: bot.id, text: words, label: null });
        onCreated?.(key);
      }
    } catch (error) {
      // A creation core keeps says itself what became of it, with its ways on (`NewTask`).
      if (!held.tracked()) {
        held.release();
        const now = drafts.get(where);
        drafts.set(where, now.trim() ? `${words}\n${now}` : words);
        setNotice({
          title: taskKey ? W.notSent : W.notStarted,
          reason: redact(refusalWords(error)),
        });
      }
    } finally {
      sending.current = false;
    }
    // Send goes with the words: the focus, VoiceOver's too, stays in the field.
    field.current?.focus();
    if (field.current) AccessibilityInfo.sendAccessibilityEvent(field.current, "focus");
  };

  // Send pressed while the gateway says who it is again: once it has, the words go if it is the
  // gateway they were shown for, and stay with that gateway's draft if it is another (core binds a
  // message written meanwhile to whichever gateway the connection names).
  useEffect(() => {
    if (waits || asked.current === null) return;
    const shown = asked.current;
    asked.current = null;
    if (shown === draftKey) void submit();
  });

  return (
    <View
      style={{ paddingHorizontal: S["space-4"], paddingBottom: S["space-2"], gap: S["space-2"] }}
    >
      {returned && (
        <Txt testID="composer-returned" size={S["text-sm"]} color="text-muted">
          {W.returned}
        </Txt>
      )}
      {notice && (
        <View
          testID="composer-notice"
          accessibilityRole="alert"
          style={{
            backgroundColor: c["danger-soft"],
            borderRadius: S["radius-md"],
            padding: S["space-3"],
          }}
        >
          <Txt size={S["text-sm"]} weight="medium">
            {notice.title}
          </Txt>
          <Txt size={S["text-sm"]} color="text-muted">
            {notice.reason}
          </Txt>
        </View>
      )}
      <View
        testID="composer"
        style={{
          flexDirection: "row",
          alignItems: "flex-end",
          minHeight: 48,
          borderRadius: 24,
          borderWidth: 1,
          borderColor: focused ? c["accent-line"] : c["border-strong"],
          backgroundColor: c["bg-raised"],
          paddingLeft: S["space-4"],
          paddingRight: 3,
          paddingVertical: 3,
          gap: S["space-1"],
        }}
      >
        <TextInput
          ref={field}
          testID="composer-field"
          // VoiceOver names the empty field by its placeholder; a label too would say it twice.
          placeholder={redact(view.placeholder)}
          placeholderTextColor={c["text-faint"]}
          value={text}
          onChangeText={setText}
          multiline
          // Return, on the screen's keyboard or a hardware one, adds a line.
          submitBehavior="newline"
          autoFocus={autoFocus}
          keyboardAppearance={scheme}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          style={{
            flex: 1,
            minHeight: TOUCH.roundButton,
            maxHeight: fieldMaxHeight(fontScale, height),
            paddingTop: 10,
            paddingBottom: 10,
            fontFamily: FONTS.regular,
            fontSize: TOUCH.bodyText,
            color: c.text,
          }}
        />
        {view.stopping && (
          <Txt
            testID="stopping"
            size={S["text-sm"]}
            color="text-muted"
            style={{ alignSelf: "center", paddingHorizontal: S["space-1"] }}
          >
            {W.stopping}
          </Txt>
        )}
        {view.stoppable && (
          <Round
            testID="stop"
            label={redact(`Stop ${bot.name}`)}
            fill="bg-bubble"
            onPress={() => stop(view.stoppable!)}
          >
            <View style={{ width: 10, height: 10, borderRadius: 2.5, backgroundColor: c.text }} />
          </Round>
        )}
        {text.trim() !== "" && (
          <Round
            testID="send"
            label={sendName(view.mode)}
            fill="bg-inverse"
            onPress={() => void submit()}
          >
            <ArrowUpIcon color={c["text-inverse"]} />
          </Round>
        )}
      </View>
    </View>
  );
}
