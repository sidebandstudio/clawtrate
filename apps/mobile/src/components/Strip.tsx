// The status strip (visual-language.md, section 11): one compact pill that says
// what happened to the connection while the shell keeps what it has. Its state
// and words are defined in `presentation/strip.ts`. On the phone it sits
// under the top controls of every shell screen, so a dropped connection is said
// on Home and in a bot's task list as well as in the chat. A failure's own message
// is behind its "Details" disclosure, a chevron in the strip that opens the message
// under it as plain text, outside the strip's own words: the gateway's message when
// bots and tasks failed, and "Can't reach…"'s error while the strip leaves it out.
// VoiceOver reads the words once, whole, then the chevron and the action. At the
// usual text size the strip is one 34-point line whose explanation shows whole or
// not at all, unseen until its lines are known; at the larger sizes the explanation
// and the buttons take lines of their own.

import type { ClawtrateState, Transcript } from "@clawtrate/core";
import { CONVERSATION_WORDS } from "../presentation/conversation-words.ts";
import {
  ACTION_SLOP,
  DETAIL_MAX_SHARE,
  DETAIL_TOGGLE,
  DETAIL_TOGGLE_CLEAR,
  DETAIL_TOGGLE_SLOP,
  reloadCommand,
  STRIP_ACTION_WORDS,
  STRIP_BUTTON_HEIGHT,
  STRIP_DETAIL_LABEL,
  STRIP_HEIGHT,
  stripDetail,
  stripFor,
  stripText,
  taskSyncAfter,
  type SyncPhase,
} from "../presentation/strip.ts";
import { createContext, useContext, useEffect, useLayoutEffect, useState } from "react";
import { AccessibilityInfo, Pressable, ScrollView, useWindowDimensions, View } from "react-native";
import Animated, {
  cancelAnimation,
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { useRuntime } from "../runtime.ts";
import { S, stacked, useTheme } from "../theme/index.ts";
import { useReduceMotion } from "./motion.ts";
import { ChevronIcon } from "./icons.tsx";
import { Dot, lineHeight, secondaryLine, Txt, type DotTone } from "./ui.tsx";
import { phoneMachine } from "../presentation/gateway-state.ts";
import { sharedMachineLabel } from "../machine.ts";

/** Remember each task's drop for the lifetime of the shell. */
export function useTaskSync(state: ClawtrateState) {
  const [previous, setPrevious] = useState(() => taskSyncAfter(null, state));
  const current = taskSyncAfter(previous, state);
  if (current !== previous) setPrevious(current);
  return current.dropped;
}

/** The visible strip can move between panes without repeating the same problem. */
export function createStatusAnnouncement() {
  let last: string | null = null;
  return (problem: string | null) => {
    if (last === problem) return;
    last = problem;
    if (problem) AccessibilityInfo.announceForAccessibilityWithOptions(problem, { queue: true });
  };
}

export const StatusAnnouncement = createContext<ReturnType<typeof createStatusAnnouncement> | null>(
  null,
);

const TONE: Record<"warn" | "danger" | "off", DotTone> = {
  warn: "connecting",
  danger: "error",
  off: "off",
};

/** The explanation gives way first: it shrinks this much faster than the state beside it. */
const GIVES_WAY = 1000;

/** Try again for the open task, wherever the chat or the strip offers it. */
export type TaskRetry = {
  /** Pressed, and core hasn't published the task as settled since: the button says it tries. */
  pending: boolean;
  /** The task as its failure is said: as it was when pressed, until the retry settles. */
  shown: Transcript | undefined;
  retry: () => void;
};

/**
 * One Try again for the open task, shared by the chat and its strip. Pressed, it sends the
 * request core offers the desktop, says "Retrying…" (and VoiceOver hears it) and keeps the failure
 * in view until core publishes the task read again; a press meanwhile sends nothing. It ends as
 * well when the connection goes, which core reads the task again after, or another task is open.
 */
export function useTaskRetry(
  key: string,
  transcript: Transcript | undefined,
  connected: boolean,
): TaskRetry {
  const { send } = useRuntime();
  const [pressed, setPressed] = useState<{ key: string; transcript: Transcript } | null>(null);
  const held = pressed?.key === key ? pressed : null;
  // Settled: core has published the task again and isn't reading it any more, or can't read it.
  const settled =
    held !== null &&
    (!connected || (transcript !== held.transcript && transcript?.status !== "loading"));
  if (pressed !== null && (held === null || settled)) setPressed(null);
  const pending = held !== null && !settled;
  return {
    pending,
    shown: pending ? held.transcript : transcript,
    retry: () => {
      if (pending || !transcript) return;
      const at = { key, transcript };
      if (connected) {
        setPressed(at);
        AccessibilityInfo.announceForAccessibility(CONVERSATION_WORDS.retrying);
      }
      void send(reloadCommand(key, transcript)).catch(() =>
        setPressed((was) => (was === at ? null : was)),
      );
    },
  };
}

export function StatusStrip({
  state,
  taskKey,
  phase = "none",
  retry,
  compact = false,
}: {
  state: ClawtrateState;
  taskKey: string | null;
  phase?: SyncPhase;
  /** The open task's Try again, which the chat shares with the strip. */
  retry?: TaskRetry | undefined;
  compact?: boolean;
}) {
  const runtime = useRuntime();
  const { send, redact, engine, engineSession } = runtime;
  // On the engine, its machine's name, from before the first welcome.
  const on = engine
    ? (sharedMachineLabel(runtime) ?? phoneMachine(state.connection, engineSession))
    : undefined;
  const { c } = useTheme();
  const { width, height, fontScale } = useWindowDimensions();
  const large = stacked(fontScale) && !compact;
  // A line of the strip's text at the larger sizes: the dot's, and the action's own height.
  const line = lineHeight(S["text-sm"]) * fontScale;
  // While a Try again is under way, the strip says what it said when it was pressed.
  const shown =
    taskKey && retry?.pending && retry.shown
      ? { ...state, transcripts: { ...state.transcripts, [taskKey]: retry.shown } }
      : state;
  const strip = stripFor(shown, phase, taskKey, on);
  const [ownAnnouncement] = useState(createStatusAnnouncement);
  const announce = useContext(StatusAnnouncement) ?? ownAnnouncement;
  const problem = strip ? redact(strip.text) : null;
  useEffect(() => announce(problem), [announce, problem]);
  const [now, setNow] = useState(() => Date.now());
  const [open, setOpen] = useState(false);
  // The explanation's last layout (`fit`), and whether it took one line there.
  const [laidOut, setLaidOut] = useState({ fit: "", whole: false });
  const opacity = useSharedValue(1);
  const reduceMotion = useReduceMotion(true);
  const visible = strip !== null;
  useEffect(() => {
    if (!visible || reduceMotion) {
      opacity.set(1);
      return;
    }
    opacity.set(0.75);
    opacity.set(withTiming(1, { duration: 120, easing: Easing.inOut(Easing.ease) }));
    return () => cancelAnimation(opacity);
  }, [visible, reduceMotion, opacity]);
  const faded = useAnimatedStyle(() => ({ opacity: opacity.get() }));
  const countdown = strip?.countdown ?? false;
  // Before the countdown's first frame is drawn: `now` may be from when the chat opened.
  useLayoutEffect(() => {
    if (!countdown) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, [countdown]);
  const more = strip?.more == null ? null : redact(strip.more);
  // The countdown's ticks don't count: the explanation comes back with new words or a new width.
  const fit = JSON.stringify([width, fontScale, strip?.short ?? strip?.text, more]);
  const whole = laidOut.fit === fit && laidOut.whole;
  const leftOut = compact || (laidOut.fit === fit && !laidOut.whole);
  // An explanation that is the failure's own message, as "Can't reach…"'s error is, is behind
  // the disclosure only while the strip leaves it out.
  const message =
    strip && (leftOut || strip.detail !== strip.more) ? stripDetail(strip, redact) : null;
  // A message that has gone closes its disclosure: the next one starts closed.
  if (!message && open) setOpen(false);
  if (!strip) return null;
  const retryAt = state.connection.retryAt;
  const seconds =
    strip.countdown && retryAt !== null ? Math.max(0, Math.ceil((retryAt - now) / 1000)) : null;
  const text = redact(strip.short ?? stripText(strip, seconds));
  // The whole state is read, as the desktop's strip keeps it in its text, though the phone
  // shows its shorter words.
  const spoken = redact(stripText(strip, seconds));
  const trying = strip.action === "reload" && retry?.pending === true;
  const actionWords =
    strip.action === null
      ? null
      : trying
        ? CONVERSATION_WORDS.retrying
        : STRIP_ACTION_WORDS[strip.action];
  const onAction = () => {
    if (strip.action === "reload" && taskKey) {
      if (retry) retry.retry();
      else void send(reloadCommand(taskKey, state.transcripts[taskKey])).catch(() => {});
    } else void send({ type: "retry" });
  };
  const toggle = message && (
    <Pressable
      testID="status-strip-detail-toggle"
      accessibilityRole="button"
      accessibilityLabel={STRIP_DETAIL_LABEL}
      accessibilityState={{ expanded: open }}
      accessibilityValue={open ? undefined : { text: "collapsed" }}
      onPress={() => setOpen((was) => !was)}
      hitSlop={DETAIL_TOGGLE_SLOP}
      style={({ pressed }) => ({
        ...DETAIL_TOGGLE,
        ...(large && {
          width: DETAIL_TOGGLE.width * Math.max(1, line / DETAIL_TOGGLE.height),
          height: Math.max(DETAIL_TOGGLE.height, line),
        }),
        marginRight: strip.action ? DETAIL_TOGGLE_CLEAR : 0,
        borderRadius: 999,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: pressed ? c["bg-selected"] : c["button-fill"],
        ...secondaryLine(c),
      })}
    >
      {/* Down while closed, up while the message shows under the strip. */}
      <View style={{ transform: [{ rotate: open ? "-90deg" : "90deg" }] }}>
        <ChevronIcon color={c.text} size={14} />
      </View>
    </Pressable>
  );
  const action = actionWords && (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={actionWords}
      accessibilityState={{ busy: trying }}
      testID="status-strip-action"
      onPress={() => onAction()}
      hitSlop={ACTION_SLOP}
      style={({ pressed }) => ({
        minHeight: STRIP_BUTTON_HEIGHT,
        paddingHorizontal: S["space-3"],
        borderRadius: 999,
        justifyContent: "center",
        backgroundColor: pressed ? c["bg-selected"] : c["button-fill"],
        ...secondaryLine(c),
      })}
    >
      <Txt size={S["text-sm"]} weight="medium">
        {actionWords}
      </Txt>
    </Pressable>
  );
  // One frame whether or not the message is open, so opening it keeps the chevron where it was,
  // focus included.
  return (
    <Animated.View pointerEvents="box-none" style={[{ gap: 6 }, faded]}>
      <View
        testID="status-strip"
        style={[
          {
            alignSelf: "center",
            maxWidth: "100%",
            minHeight: STRIP_HEIGHT,
            borderRadius: S["radius-lg"],
            backgroundColor: c["bg-raised"],
            borderWidth: 1,
            borderColor: c.border,
          },
          large
            ? { gap: S["space-2"], padding: S["space-3"] }
            : {
                flexDirection: "row",
                alignItems: "center",
                gap: S["space-2"],
                paddingLeft: S["space-3"],
                paddingRight: strip.action ? 4 : S["space-3"],
              },
        ]}
      >
        {/* The words, read once and whole: the state, then why. */}
        <View
          testID="status-strip-text"
          accessible
          accessibilityLabel={more ? `${spoken} · ${more}` : spoken}
          style={large ? { gap: 4 } : { flexDirection: "row", alignItems: "center", flexShrink: 1 }}
        >
          <View
            style={{
              flexDirection: "row",
              alignItems: large ? "flex-start" : "center",
              gap: S["space-2"],
              flexShrink: 1,
            }}
          >
            {/* At the larger sizes the state can wrap: the dot stays beside its first line. */}
            <View style={large && { height: line, justifyContent: "center" }}>
              <Dot tone={TONE[strip.tone]} />
            </View>
            <Txt
              size={S["text-sm"]}
              weight="medium"
              numberOfLines={compact ? 1 : undefined}
              style={{ flexShrink: 1 }}
            >
              {text}
            </Txt>
          </View>
          {!compact &&
            more !== null &&
            (large ? (
              <Txt size={S["text-sm"]} color="text-muted">
                {more}
              </Txt>
            ) : (
              !leftOut && (
                // Laid out with room for a second line: one it needs means it doesn't fit whole,
                // so it is left out rather than cut mid-phrase. VoiceOver still hears it.
                <Txt
                  // A new text for each layout: React Native reports a text's lines only when
                  // they change, and each layout needs its first report.
                  key={fit}
                  size={S["text-sm"]}
                  color="text-muted"
                  numberOfLines={2}
                  onTextLayout={({ nativeEvent: { lines } }) =>
                    setLaidOut({ fit, whole: lines.length <= 1 })
                  }
                  style={{
                    flexShrink: GIVES_WAY,
                    // Until its lines are known it is unseen, and no taller than one line, so the
                    // 34-point strip shows nothing of a layout about to be left out.
                    ...(!whole && { opacity: 0, marginVertical: -line / 2 }),
                  }}
                >
                  {` · ${more}`}
                </Txt>
              )
            ))}
        </View>
        {large ? (
          (toggle || action) && (
            <View style={{ flexDirection: "row", alignItems: "center", alignSelf: "flex-end" }}>
              {toggle}
              {toggle && action ? <View style={{ width: S["space-2"] }} /> : null}
              {action}
            </View>
          )
        ) : (
          <>
            {toggle}
            {action}
          </>
        )}
      </View>
      {/* Under the strip and outside its words: opened on request, as plain text. */}
      {message && open && (
        <ScrollView
          testID="status-strip-detail"
          accessibilityLabel={STRIP_DETAIL_LABEL}
          style={{
            maxHeight: height * DETAIL_MAX_SHARE,
            borderRadius: S["radius-md"],
            backgroundColor: c["bg-raised"],
            borderWidth: 1,
            borderColor: c.border,
          }}
          contentContainerStyle={{ padding: S["space-3"] }}
        >
          <Txt testID="status-strip-detail-text" size={S["text-sm"]} selectable>
            {message}
          </Txt>
        </ScrollView>
      )}
    </Animated.View>
  );
}
