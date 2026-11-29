// The composer at the foot of a chat (visual-language.md, sections 8 and 12; conversation.md,
// section 15): one rounded bar with the field, "Ask <Bot>", that grows to a limit, Stop beside
// Send while a run this device can stop goes on, "Stopping…" once it is asked, and the Send
// arrow once there is text. Send is the one send operation, as the desktop's: it takes the words
// at once and leaves the field to the next ones; if core refuses them, they come back, ahead of
// anything typed since, with why. Return adds a line. The draft is kept per task on each gateway
// (`drafts.ts`). Focus stays in the field after a send, for VoiceOver too, and VoiceOver hears
// what became of the message. Attachments, "@" and "/", dictation and the send menu are not
// here yet.
//
// Where the connection only reads, `AskToSend` is the one button that asks the gateway for
// sending (core's `requestAccess`).

import {
  isStopNow,
  type Bot,
  type Run,
  type ScopeUpgradeState,
  type Transcript,
} from "@clawtrate/core";
import { useEffect, useRef, useState, type ComponentRef, type ReactNode } from "react";
import { AccessibilityInfo, Pressable, TextInput, useWindowDimensions, View } from "react-native";
import { currentRun, sendName } from "../../../../packages/ui/src/live.ts";
import {
  askWords,
  COMPOSER_WORDS as W,
  composerView,
  fieldMaxHeight,
} from "../presentation/composer.ts";
import { useRuntime } from "../runtime.ts";
import { FONTS, S, TOUCH, useTheme } from "../theme/index.ts";
import type { ColorToken } from "../theme/tokens.ts";
import { ArrowUpIcon } from "./icons.tsx";
import { Button, Txt } from "./ui.tsx";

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
  draftKey,
  autoFocus = false,
  onSent,
  onCreated,
}: {
  bot: Bot;
  /** The task it sends to; null for a new task, which the first message creates. */
  taskKey: string | null;
  transcript: Transcript | undefined;
  connected: boolean;
  /** Where its draft is kept (`draftKey`). */
  draftKey: string;
  autoFocus?: boolean;
  /** A message went into the task's outbox. */
  onSent?: () => void;
  /** The first message created this task. */
  onCreated?: (key: string) => void;
}) {
  const { send, redact, drafts } = useRuntime();
  const { c, scheme } = useTheme();
  const { fontScale, height } = useWindowDimensions();
  const field = useRef<ComponentRef<typeof TextInput>>(null);
  const [text, setShown] = useState(() => drafts.get(draftKey));
  const setText = (next: string) => {
    setShown(next);
    drafts.set(draftKey, next);
  };
  // A draft kept from before this launch comes once the store has been read; words typed before
  // then win over it (`drafts.ts`).
  useEffect(() => {
    let open = true;
    void drafts.ready.then(() => {
      if (open) setShown(drafts.get(draftKey));
    });
    return () => {
      open = false;
    };
  }, [drafts, draftKey]);
  const [focused, setFocused] = useState(false);
  const [notice, setNotice] = useState<{ title: string; reason: string } | null>(null);
  // One send at a time: while one is handed over, another press does nothing.
  const sending = useRef(false);
  const view = composerView(transcript, bot.name, connected);

  const stop = (run: Run) => {
    if (taskKey) void send({ type: "stopRun", key: taskKey, runId: run.id }).catch(() => {});
    say(W.stopSaid);
  };

  const submit = async () => {
    if (text.trim() === "" || sending.current) return;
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
    setText("");
    try {
      if (taskKey) {
        await send({
          type: "sendMessage",
          key: taskKey,
          text: words,
          mode: "auto",
          attachmentIds: [],
        });
        say(view.mode === "hold" ? W.held : view.stopping ? W.queued : W.sent);
        onSent?.();
      } else {
        const { key } = await send({ type: "createTask", botId: bot.id, text: words, label: null });
        say(W.sent);
        onCreated?.(key);
      }
    } catch (error) {
      setShown((now) => {
        const back = now.trim() ? `${words}\n${now}` : words;
        drafts.set(draftKey, back);
        return back;
      });
      setNotice({
        title: taskKey ? W.notSent : W.notStarted,
        reason: redact(error instanceof Error ? error.message : String(error)),
      });
    } finally {
      sending.current = false;
    }
    // Send goes with the words: the focus, VoiceOver's too, stays in the field.
    field.current?.focus();
    if (field.current) AccessibilityInfo.sendAccessibilityEvent(field.current, "focus");
  };

  return (
    <View
      style={{ paddingHorizontal: S["space-4"], paddingBottom: S["space-2"], gap: S["space-2"] }}
    >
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
          accessibilityLabel={redact(view.placeholder)}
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

/** In a read-only chat's foot, under the read-only line: one button that asks for sending. */
export function AskToSend({ upgrade }: { upgrade: ScopeUpgradeState }) {
  const { send, redact } = useRuntime();
  const [failed, setFailed] = useState<string | null>(null);
  const words = askWords(upgrade);
  const line = failed ?? words.line;
  return (
    <View
      testID="ask-to-send"
      style={{ marginHorizontal: S["space-4"], marginBottom: S["space-2"], gap: S["space-2"] }}
    >
      {line && (
        <Txt testID="ask-to-send-line" size={S["text-sm"]} color="text-muted">
          {redact(line)}
        </Txt>
      )}
      <Button
        testID="ask-to-send-button"
        label={words.label}
        busy={words.busy}
        disabled={words.disabled}
        style={{ minHeight: TOUCH.taskRow }}
        onPress={() => {
          setFailed(null);
          void send({ type: "requestAccess" }).catch((error: unknown) =>
            setFailed(error instanceof Error ? error.message : String(error)),
          );
        }}
      />
    </View>
  );
}
