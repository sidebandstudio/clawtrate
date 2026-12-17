import type { Bot } from "@clawtrate/core";
import { useEffect, useRef } from "react";
import { Pressable, type AccessibilityActionEvent } from "react-native";
import Animated, {
  cancelAnimation,
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { statusLineName } from "../../../../packages/ui/src/live.ts";
import { ENDING_WORDS } from "../presentation/endings.ts";
import type { ActivityRow } from "../presentation/run-activity.ts";
import { S, TOUCH, useTheme } from "../theme/index.ts";
import { copy } from "./ActionCard.tsx";
import { ChevronIcon } from "./icons.tsx";
import { HOLD_MS, type MessageEnv } from "./MessageActions.tsx";
import { useInFront, useReduceMotion } from "./motion.ts";
import { StatusLine } from "./StatusLine.tsx";
import { Txt } from "./ui.tsx";

const DISCLOSE = { duration: 140, easing: Easing.out(Easing.quad) };

export function RunActivity({
  id,
  taskKey,
  line,
  finished,
  text,
  hasDetails,
  bot,
  open,
  onScreen,
  onToggle,
  held,
}: {
  id: string;
  taskKey: string;
  line: ActivityRow["running"];
  finished: ActivityRow["finished"];
  text: string;
  hasDetails: boolean;
  bot: Bot;
  open: boolean;
  onScreen: boolean;
  onToggle: (taskKey: string, id: string, open: boolean) => void;
  /** The chat's sheet, where touch and hold on a finished run offers Copy run id. */
  held: MessageEnv | null | undefined;
}) {
  const { c } = useTheme();
  const front = useInFront(onScreen);
  const reduce = useReduceMotion(front);
  const moves = front && !reduce;
  const turn = useSharedValue(open ? 1 : 0);
  const fade = useSharedValue(1);
  // How many times the conversation had scrolled when the finger went down.
  const heldAt = useRef<number | null>(null);
  const running = line !== null;
  const wasRunning = useRef(running);
  useEffect(() => {
    const ended = wasRunning.current && !running;
    wasRunning.current = running;
    if (!ended || !moves) return;
    fade.set(0.55);
    fade.set(withTiming(1, DISCLOSE));
    return () => {
      cancelAnimation(fade);
      fade.set(1);
    };
  }, [running, moves, fade]);
  useEffect(() => {
    turn.set(moves ? withTiming(open ? 1 : 0, DISCLOSE) : open ? 1 : 0);
  }, [open, moves, turn]);
  const faded = useAnimatedStyle(() => ({ opacity: fade.get() }));
  const turned = useAnimatedStyle(() => ({ transform: [{ rotate: `${turn.get() * 90}deg` }] }));

  const toggle = () => onToggle(taskKey, id, !open);

  if (line && !hasDetails) return <StatusLine line={line} bot={bot} onScreen={onScreen} />;
  const label = line
    ? statusLineName({ name: line.name }, { state: line.state, phrase: text }, false)
    : text;
  const summary = (
    <Txt testID="run-line-text" size={S["text-sm"]} color="text-muted" style={{ flexShrink: 1 }}>
      {finished?.head ?? text}
      {finished?.failed && <Txt size={S["text-sm"]} color="danger">{` · ${finished.failed}`}</Txt>}
      {finished?.problems ? ` · ${finished.problems}` : null}
    </Txt>
  );
  const chevron = <ChevronIcon color={c["text-faint"]} size={12} />;
  const copyRunId = finished ? () => void copy(finished.runId, ENDING_WORDS.copiedRunId) : null;
  const hold = () => {
    // The conversation moved under the finger: no sheet, as on an action card.
    if (!finished || !copyRunId || !held || heldAt.current !== held.scrolls()) return;
    held.sheet(finished.runId, [{ label: ENDING_WORDS.copyRunId, writes: false, act: copyRunId }]);
  };
  return (
    <Pressable
      testID={running ? "running" : "run-line"}
      // A run line with nothing to unfold is its words alone, still held for Copy run id.
      accessibilityRole={hasDetails ? "button" : "text"}
      accessibilityLabel={label}
      accessibilityState={hasDetails ? { expanded: open } : undefined}
      accessibilityValue={hasDetails && !open ? { text: "collapsed" } : undefined}
      accessibilityActions={copyRunId ? [{ name: "copy", label: ENDING_WORDS.copyRunId }] : []}
      onAccessibilityAction={({ nativeEvent }: AccessibilityActionEvent) => {
        if (nativeEvent.actionName === "copy") copyRunId?.();
      }}
      delayLongPress={HOLD_MS}
      onPressIn={() => {
        heldAt.current = held?.scrolls() ?? null;
      }}
      onLongPress={() => hold()}
      onPress={hasDetails ? () => toggle() : undefined}
      style={({ pressed }) => ({
        minHeight: TOUCH.taskRow,
        flexDirection: "row",
        alignItems: "center",
        gap: S["space-2"],
        paddingHorizontal: 14,
        borderRadius: S["radius-md"],
        backgroundColor: pressed ? c["bg-hover"] : "transparent",
      })}
    >
      {line ? (
        <StatusLine line={line} bot={bot} onScreen={onScreen} insideButton />
      ) : (
        <Animated.View style={[{ flexShrink: 1 }, faded]}>{summary}</Animated.View>
      )}
      {hasDetails && <Animated.View style={turned}>{chevron}</Animated.View>}
    </Pressable>
  );
}
