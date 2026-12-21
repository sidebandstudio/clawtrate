import * as Haptics from "expo-haptics";
import { useEffect, useState, type ComponentProps } from "react";
import { Keyboard, TextInput, View, useWindowDimensions } from "react-native";
import {
  GestureDetector,
  useCompetingGestures,
  usePanGesture,
  useTapGesture,
} from "react-native-gesture-handler";
import Animated, {
  clamp,
  useAnimatedProps,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import Svg, { Path } from "react-native-svg";
import { S, stacked, useTheme } from "../theme/index.ts";
import { useReduceMotion } from "./motion.ts";
import { RoutineHarbour } from "./RoutineHarbour.tsx";
import { Txt } from "./ui.tsx";

const AnimatedInput = Animated.createAnimatedComponent(TextInput);
const DAY = 24 * 60;
const STEP = 15;
const INSET = 16;
const ticks = Array.from({ length: DAY / STEP + 1 }, (_, i) => {
  const height = i % 4 === 0 ? 14 : i % 2 === 0 ? 8 : 5;
  return `M${i * 10} ${12 - height / 2}v${height}`;
}).join("");

function clock(minutes: number) {
  "worklet";
  const hour = Math.floor(minutes / 60);
  return `${String(hour).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

function tick() {
  void Haptics.selectionAsync().catch(() => {});
}

export function RoutineTime({
  value,
  editable,
  onChangeText,
  ...input
}: ComponentProps<typeof TextInput> & {
  value: string;
  editable: boolean;
  onChangeText: (value: string) => void;
}) {
  const { c, scheme } = useTheme();
  const { fontScale } = useWindowDimensions();
  const reduce = useReduceMotion(true);
  const match = /^([01]?\d|2[0-3]):([0-5]\d)$/u.exec(value.trim());
  const minutes = match ? Number(match[1]) * 60 + Number(match[2]) : null;
  const [width, setWidth] = useState(0);
  const preview = useSharedValue<number | null>(null);
  const track = Math.max(1, width - INSET * 2);
  const position = useSharedValue(minutes ?? 0);

  useEffect(() => {
    preview.set(null);
    if (minutes !== null) position.set(reduce ? minutes : withTiming(minutes, { duration: 160 }));
  }, [minutes, reduce, preview, position]);

  const readout = useAnimatedProps(() => {
    const current = preview.get();
    const text = current === null ? value : clock(current);
    return { text, defaultValue: text };
  });

  // Computing the next runs touches the calendar and time zone. Only commit a finished gesture.
  const commit = (next: number) => {
    if (!editable) return;
    Keyboard.dismiss();
    onChangeText(clock(next));
  };
  const choose = (x: number, finish: boolean) => {
    "worklet";
    const raw = clamp((x - INSET) / track, 0, 1) * DAY;
    const next = Math.min(Math.round(raw / STEP) * STEP, DAY - STEP);
    if (next !== (preview.get() ?? minutes) && next % 60 === 0) scheduleOnRN(tick);
    preview.set(finish && next === minutes ? null : next);
    if (finish) {
      position.set(reduce ? next : withTiming(next, { duration: 160 }));
      scheduleOnRN(commit, next);
    } else position.set(raw);
  };
  const pan = usePanGesture({
    enabled: editable,
    maxPointers: 1,
    activeOffsetX: [-5, 5],
    failOffsetY: [-6, 6],
    onActivate: ({ x }) => choose(x, false),
    onUpdate: ({ x }) => choose(x, false),
    onDeactivate: ({ x, canceled }) => {
      if (canceled) {
        preview.set(null);
        position.set(minutes ?? 0);
      } else choose(x, true);
    },
  });
  const tap = useTapGesture({
    enabled: editable,
    maxDistance: 6,
    onActivate: ({ x }) => choose(x, true),
  });
  const gesture = useCompetingGestures(pan, tap);
  const cursor = useAnimatedStyle(() => ({
    opacity: preview.get() === null && minutes === null ? 0 : 1,
    transform: [{ translateX: (position.get() / DAY) * track }],
  }));
  const stack = stacked(fontScale);
  const compact = stack || width < 320;
  return (
    <View style={{ gap: S["space-2"], paddingTop: S["space-1"] }}>
      <View
        style={{
          flexDirection: stack ? "column" : "row",
          alignItems: stack ? "stretch" : "center",
          justifyContent: "space-between",
          gap: S["space-1"],
        }}
      >
        <Txt size={S["text-sm"]} color="text-muted">
          At (24-hour, HH:MM)
        </Txt>
        <AnimatedInput
          {...input}
          testID="routine-time"
          accessibilityLabel="At"
          placeholder="08:00"
          placeholderTextColor={c["text-faint"]}
          keyboardType="numbers-and-punctuation"
          keyboardAppearance={scheme}
          autoCorrect={false}
          editable={editable}
          selectTextOnFocus
          value={value}
          animatedProps={readout}
          onChangeText={onChangeText}
          style={[
            input.style,
            { fontVariant: ["tabular-nums"], textAlign: "center", minWidth: 100 },
          ]}
        />
      </View>
      <GestureDetector gesture={gesture}>
        <Animated.View
          testID="routine-time-scale"
          accessible
          accessibilityRole="adjustable"
          accessibilityLabel="Time of day"
          accessibilityHint="Adjusts in 15-minute steps. Type an exact time in the At field."
          accessibilityValue={{ text: minutes === null ? "No time selected" : clock(minutes) }}
          accessibilityState={{ disabled: !editable }}
          accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
          onAccessibilityAction={({ nativeEvent: { actionName } }) => {
            if (!editable || (actionName !== "increment" && actionName !== "decrement")) return;
            const next =
              minutes === null
                ? 0
                : actionName === "increment"
                  ? (Math.floor(minutes / STEP) + 1) * STEP
                  : (Math.ceil(minutes / STEP) - 1) * STEP;
            if (next < 0 || next >= DAY) return;
            if (next % 60 === 0) tick();
            commit(next);
          }}
          onLayout={({ nativeEvent }) => setWidth(nativeEvent.layout.width)}
          style={{
            borderRadius: S["radius-md"],
            overflow: "hidden",
            backgroundColor: c["bg-inset"],
            opacity: editable ? 1 : 0.55,
          }}
        >
          <View pointerEvents="none" accessibilityElementsHidden>
            <RoutineHarbour
              position={position}
              width={width}
              still={reduce ? (minutes ?? 0) : null}
            />
            <View style={{ marginHorizontal: INSET, marginTop: 2, justifyContent: "center" }}>
              <Svg height={24} width="100%" viewBox="0 0 960 24" preserveAspectRatio="none">
                <Path
                  d={ticks}
                  stroke={c["text-faint"]}
                  strokeWidth={1}
                  vectorEffect="non-scaling-stroke"
                />
              </Svg>
              <Animated.View
                style={[
                  {
                    position: "absolute",
                    left: -1.5,
                    width: 3,
                    height: 22,
                    borderRadius: 2,
                    backgroundColor: c.accent,
                  },
                  cursor,
                ]}
              />
            </View>
            <View
              style={{
                flexDirection: "row",
                justifyContent: "space-between",
                paddingHorizontal: S["space-3"],
                paddingBottom: S["space-2"],
              }}
            >
              {(compact
                ? ["00", "06", "12", "18", "24"]
                : ["12 AM", "6 AM", "Noon", "6 PM", "12 AM"]
              ).map((label, i) => (
                <Txt key={i} size={S["text-xs"]} color="text-muted" maxFontSizeMultiplier={1.6}>
                  {label}
                </Txt>
              ))}
            </View>
          </View>
        </Animated.View>
      </GestureDetector>
    </View>
  );
}
