import { DatePicker, Host } from "@expo/ui/swift-ui";
import { disabled, labelsHidden, tint } from "@expo/ui/swift-ui/modifiers";
import * as Haptics from "expo-haptics";
import { useEffect, useState } from "react";
import { Keyboard, View, useWindowDimensions } from "react-native";
import {
  GestureDetector,
  useCompetingGestures,
  usePanGesture,
  useTapGesture,
} from "react-native-gesture-handler";
import Animated, {
  clamp,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import Svg, { Path } from "react-native-svg";
import { S, stacked, useTheme } from "../theme/index.ts";
import { useReduceMotion } from "./motion.ts";
import { RoutineHarbour } from "./RoutineHarbour.tsx";
import { NATIVE_ACCENT, Txt } from "./ui.tsx";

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
}: {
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
  // The picker shows a slide's time as it goes; the slide only commits it when it ends.
  const [shown, setShown] = useState<number | null>(null);
  const picked = shown ?? minutes;
  const track = Math.max(1, width - INSET * 2);
  const position = useSharedValue(minutes ?? 0);

  useEffect(() => {
    preview.set(null);
    setShown(null);
    if (minutes !== null) position.set(reduce ? minutes : withTiming(minutes, { duration: 160 }));
  }, [minutes, reduce, preview, position]);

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
    const held = finish && next === minutes ? null : next;
    if (next !== (preview.get() ?? minutes) && next % 60 === 0) scheduleOnRN(tick);
    if (held !== preview.get()) scheduleOnRN(setShown, held);
    preview.set(held);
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
        scheduleOnRN(setShown, null);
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
          At
        </Txt>
        <Host matchContents colorScheme={scheme}>
          <DatePicker
            testID="routine-time"
            title="At"
            displayedComponents={["hourAndMinute"]}
            {...(picked !== null && { selection: new Date(2000, 0, 1, 0, picked) })}
            onDateChange={(date) => commit(date.getHours() * 60 + date.getMinutes())}
            modifiers={[labelsHidden(), tint(NATIVE_ACCENT), disabled(!editable)]}
          />
        </Host>
      </View>
      <GestureDetector gesture={gesture}>
        <Animated.View
          testID="routine-time-scale"
          accessible
          accessibilityRole="adjustable"
          accessibilityLabel="Time of day"
          accessibilityHint="Adjusts in 15-minute steps. Pick an exact time with At."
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
              {/* A narrow scale's few labels in the clock the picker above shows. */}
              {(compact
                ? new Intl.DateTimeFormat(undefined, { hour: "numeric" }).resolvedOptions().hour12
                  ? ["12 AM", "Noon", "12 AM"]
                  : ["00", "06", "12", "18", "24"]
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
