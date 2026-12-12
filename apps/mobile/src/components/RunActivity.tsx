import type { Bot } from "@clawtrate/core";
import { useEffect, useRef, useState } from "react";
import { Animated, Easing, Pressable, View, type AccessibilityActionEvent } from "react-native";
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

const DISCLOSE_MS = 140;

function ease(value: Animated.Value, toValue: number) {
  return Animated.timing(value, {
    toValue,
    duration: DISCLOSE_MS,
    easing: Easing.out(Easing.quad),
    useNativeDriver: true,
  });
}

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
  const [turn, setTurn] = useState<Animated.Value | null>(null);
  const [fade, setFade] = useState<Animated.Value | null>(null);
  const disclosure = useRef<Animated.CompositeAnimation | null>(null);
  // How many times the conversation had scrolled when the finger went down.
  const heldAt = useRef<number | null>(null);
  const running = line !== null;
  const wasRunning = useRef(running);
  useEffect(() => {
    const ended = wasRunning.current && !running;
    wasRunning.current = running;
    if (!ended || !moves) return;
    const opacity = new Animated.Value(0.55);
    const animation = ease(opacity, 1);
    const frame = requestAnimationFrame(() => {
      setFade(opacity);
      animation.start(({ finished }) => {
        if (finished) setFade(null);
      });
    });
    return () => {
      cancelAnimationFrame(frame);
      animation.stop();
    };
  }, [running, moves]);
  useEffect(() => () => disclosure.current?.stop(), []);

  const toggle = () => {
    const next = !open;
    disclosure.current?.stop();
    if (moves) {
      const angle = turn ?? new Animated.Value(open ? 1 : 0);
      setTurn(angle);
      const animation = ease(angle, next ? 1 : 0);
      disclosure.current = animation;
      animation.start(({ finished }) => {
        if (finished) setTurn(null);
      });
    }
    onToggle(taskKey, id, next);
  };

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
      ) : moves && fade ? (
        <Animated.View style={{ flexShrink: 1, opacity: fade }}>{summary}</Animated.View>
      ) : (
        summary
      )}
      {!hasDetails ? null : moves && turn ? (
        <Animated.View
          style={{
            transform: [
              { rotate: turn.interpolate({ inputRange: [0, 1], outputRange: ["0deg", "90deg"] }) },
            ],
          }}
        >
          {chevron}
        </Animated.View>
      ) : (
        <View style={{ transform: [{ rotate: open ? "90deg" : "0deg" }] }}>{chevron}</View>
      )}
    </Pressable>
  );
}
