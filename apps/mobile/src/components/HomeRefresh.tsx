import { avatarVariation, type AvatarChoice } from "@clawtrate/core";
import { memo, useCallback, useRef, useState } from "react";
import { Animated, RefreshControl, useWindowDimensions, View, type FlatList } from "react-native";
import Svg, { Circle, Defs, LinearGradient, Path, Rect, Stop } from "react-native-svg";
import { useRuntime } from "../runtime.ts";
import { S, useTheme } from "../theme/index.ts";
import { Creature } from "./Creature.tsx";
import { useInFront, useReduceMotion } from "./motion.ts";

const pip: AvatarChoice = {
  family: "clawling",
  body: "dome",
  eyes: "pair",
  claws: "even",
  color: "lime",
};
const gaze = avatarVariation("Pip");

// The system owns the pull, including how far it takes and when to let the list settle.
// Only the scenery follows contentOffset, on the native thread, without re-drawing Home.
export function useHomeRefresh<T>(active: boolean) {
  const { send } = useRuntime();
  const [refreshing, setRefreshing] = useState(false);
  const pending = useRef(false);
  const [offset] = useState(() => new Animated.Value(0));
  const [splash] = useState(() => new Animated.Value(0));
  const front = useInFront(active);
  const reduce = useReduceMotion(front);
  const still = !front || reduce;
  const ref = useCallback(
    (list: FlatList<T> | null) => {
      const scroll = list?.getNativeScrollRef();
      if (!scroll || still) return;
      const binding = Animated.attachNativeEvent(
        scroll,
        "onScroll",
        [{ nativeEvent: { contentOffset: { y: offset } } }],
        null,
      );
      return () => binding.detach();
    },
    [offset, still],
  );

  const refresh = async () => {
    if (pending.current) return;
    pending.current = true;
    setRefreshing(true);
    if (!still) {
      splash.setValue(0);
      Animated.timing(splash, {
        toValue: 1,
        duration: 420,
        useNativeDriver: true,
        isInteraction: false,
      }).start();
    }
    try {
      await send({ type: "retry" });
    } catch {
      // Connection failures belong to the strip, above the list.
    } finally {
      pending.current = false;
      setRefreshing(false);
    }
  };

  return {
    ref,
    // Replacing the artwork clears the last native transform when Reduce Motion changes mid-pull.
    ListHeaderComponent: (
      <Tide key={still ? "still" : "moving"} offset={still ? null : offset} splash={splash} />
    ),
    refreshControl: (
      <RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor="transparent" />
    ),
  };
}

const Tide = memo(function Tide({
  offset,
  splash,
}: {
  offset: Animated.Value | null;
  splash: Animated.Value;
}) {
  const { c, scheme } = useTheme();
  const { height } = useWindowDimensions();
  const night = scheme === "dark";
  const sky = night ? "#14253e" : "#7bcbea";
  const rise = offset?.interpolate({
    inputRange: [-136, -94, -60, -30, 0],
    outputRange: [8, 14, 36, 60, 69],
    extrapolate: "clamp",
  });
  const drift = offset?.interpolate({
    inputRange: [-175, 0],
    outputRange: [-27, 0],
    extrapolate: "clamp",
  });
  const moon = offset?.interpolate({
    inputRange: [-280, -136, -76],
    outputRange: [-52, 0, 16],
    extrapolate: "clamp",
  });
  const leap = splash.interpolate({
    inputRange: [0, 0.38, 0.83, 1],
    outputRange: [0, -13, 3, 0],
  });

  return (
    <View pointerEvents="none" accessibilityElementsHidden style={{ height: 0 }}>
      <View
        style={{
          position: "absolute",
          bottom: 0,
          left: -S["space-2"],
          right: -S["space-2"],
          alignItems: "center",
          height,
          backgroundColor: sky,
          overflow: "hidden",
        }}
      >
        <Svg
          width="100%"
          height={280}
          viewBox="0 -120 680 280"
          preserveAspectRatio="none"
          style={{ position: "absolute", bottom: 0 }}
        >
          <Defs>
            <LinearGradient id="sky" x1="0" x2="0" y1="0" y2="1">
              <Stop offset="0" stopColor={sky} />
              <Stop offset="0.38" stopColor={night ? "#255165" : "#9be4f3"} />
              <Stop offset="0.74" stopColor={night ? "#6dbfb9" : "#ffe7ad"} />
            </LinearGradient>
          </Defs>
          <Rect width={680} height={160} fill="url(#sky)" />
          <Path
            d="M0 63Q36 35 85 66L119 76Q168 103 207 111H0ZM680 40Q618 60 585 81L498 118H680Z"
            fill={night ? "#245056" : "#70b5b0"}
          />
          <Path
            d="M0 80q40-9 103 32H0ZM680 73Q640 65 596 98L565 112H680Z"
            fill={night ? "#193f4c" : "#36888f"}
          />
          <Path
            d="M0 107Q78 102 163 106T326 108T503 106T680 107V160H0Z"
            fill={night ? "#296875" : "#2f99aa"}
          />
          <Path
            d="M20 117h101m287 7h72m86-5h62m-503 12h67m24-17h14m32 6h20m269 10h72"
            stroke="#9ee6d9"
            strokeWidth={2}
            strokeLinecap="round"
            opacity={0.6}
          />
          <Path
            d="M499 111h39m-29 5h22m-28 5h10m6 0h21"
            stroke="#fff6bc"
            strokeWidth={1.6}
            strokeLinecap="round"
            opacity={0.72}
          />
          <Path
            d={
              night
                ? "M64 8h.1M127 73h.1M219 42h.1M311 62h.1M430 84h.1M588 33h.1M373 12h.1M162-36h.1M302-15h.1M551-68h.1M383-77h.1M64-87h.1M626-27h.1"
                : "M116 74q12-7 21 5 7-12 19-8M164 51q9-4 15 4 6-8 14-5"
            }
            stroke="#fffbe4"
            strokeWidth={2.5}
            strokeLinecap="round"
            fill="none"
          />
        </Svg>
        <Animated.View
          style={{
            position: "absolute",
            bottom: 78,
            left: "76%",
            marginLeft: -26,
            transform: [{ translateY: moon ?? 8 }],
          }}
        >
          <Svg width={52} height={52}>
            <Circle cx={26} cy={26} r={26} fill="#ffdb75" opacity={0.1} />
            <Circle cx={26} cy={26} r={18} fill="#ffdf8d" opacity={0.2} />
            <Circle cx={26} cy={26} r={11} fill="#fff8da" />
          </Svg>
        </Animated.View>
        <Animated.View
          style={{
            position: "absolute",
            bottom: offset ? 23 : 10,
            transform:
              offset && rise
                ? [
                    { translateY: Animated.add(rise, leap) },
                    {
                      rotate: offset.interpolate({
                        inputRange: [-136, -54, 0],
                        outputRange: ["-4deg", "3deg", "0deg"],
                        extrapolate: "clamp",
                      }),
                    },
                  ]
                : [],
          }}
        >
          <Creature
            choice={pip}
            variation={gaze}
            size={78}
            state="waiting"
            animate={false}
            centred
          />
        </Animated.View>
        {offset && (
          <Animated.View
            style={{
              position: "absolute",
              bottom: 31,
              opacity: splash.interpolate({
                inputRange: [0, 0.22, 0.83, 1],
                outputRange: [0, 1, 0.65, 0],
              }),
              transform: [
                { translateY: leap },
                { scale: splash.interpolate({ inputRange: [0, 1], outputRange: [0.6, 1.26] }) },
              ],
            }}
          >
            <Svg width={138} height={48}>
              <Path
                d="M31 28l-5-6m-7 18h-6m30-25-2-6m67 18 4-6m5 15 7-2M97 12l1-5"
                stroke="#c5fff5"
                strokeWidth={3}
                strokeLinecap="round"
              />
            </Svg>
          </Animated.View>
        )}
        <Animated.View
          style={{
            position: "absolute",
            bottom: 0,
            left: -6,
            right: -34,
            transform: [{ translateX: drift ?? -16 }],
          }}
        >
          <Svg width="100%" height={39} viewBox="0 0 760 55" preserveAspectRatio="none">
            <Path
              d="M0 11Q27 0 54 11T108 11T162 11T216 11T270 11T324 11T378 11T432 11T486 11T540 11T594 11T648 11T702 11T756 11L760 56H0Z"
              fill="#207f89"
              stroke="#59c2c3"
              strokeWidth={2.3}
            />
            <Path
              d="M0 22Q24 11 48 22T96 22T144 22T192 22T240 22T288 22T336 22T384 22T432 22T480 22T528 22T576 22T624 22T672 22T720 22T768 22V55H0Z"
              fill={night ? "#206271" : "#1b808e"}
            />
            <Path
              d="M41 23h17m28 7h29m33-9h22m24 9h27m11-10h36m20 9h19m15-7h15m73 7h22m-50-8h5m52 9h25m63-8h45m25 6h52m18-7h24"
              stroke="#70e2d4"
              strokeWidth={2}
              strokeLinecap="round"
              opacity={0.75}
            />
          </Svg>
        </Animated.View>
        <View
          style={{
            position: "absolute",
            bottom: 0,
            width: "100%",
            height: 13,
            backgroundColor: c.bg,
            borderTopLeftRadius: S["radius-lg"],
            borderTopRightRadius: S["radius-lg"],
          }}
        />
      </View>
    </View>
  );
});
