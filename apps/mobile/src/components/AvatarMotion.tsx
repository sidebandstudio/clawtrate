import { AVATAR_MOTIONS, type AvatarMotionName } from "@clawtrate/core";
import { useEffect, useMemo, type ReactNode } from "react";
import { Easing as Curves, type ViewStyle } from "react-native";
import Animated, {
  cancelAnimation,
  Easing,
  interpolate,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withTiming,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { motionTrack } from "../presentation/avatar-motion.ts";
import { avatarFrame } from "../presentation/avatar.ts";

const tracks = new Map<AvatarMotionName, ReturnType<typeof motionTrack>>();

function useProgress(
  name: AvatarMotionName | undefined,
  repeat: boolean,
  sequence?: object,
  onDone?: () => void,
) {
  const progress = useSharedValue(0);
  useEffect(() => {
    progress.set(0);
    if (!name) return;
    let live = true;
    const done = () => {
      if (live) onDone?.();
    };
    const timing = { duration: AVATAR_MOTIONS[name].duration, easing: Easing.linear };
    progress.set(
      repeat
        ? withRepeat(withTiming(1, timing), -1)
        : withTiming(1, timing, (finished) => {
            if (finished) scheduleOnRN(done);
          }),
    );
    return () => {
      live = false;
      cancelAnimation(progress);
    };
  }, [progress, name, repeat, sequence, onDone]);
  return progress;
}

export function AvatarMotion({
  name,
  unit,
  origin,
  repeat,
  sequence,
  onDone,
  children,
}: {
  name: AvatarMotionName | undefined;
  unit: number;
  origin?: ViewStyle["transformOrigin"];
  repeat: boolean;
  sequence?: object | undefined;
  onDone?: (() => void) | undefined;
  children: ReactNode;
}) {
  const progress = useProgress(name, repeat, sequence, onDone);
  // The track's values on the JS thread, so each frame on the UI thread only interpolates.
  const steps = useMemo(() => {
    if (!name) return null;
    let track = tracks.get(name);
    if (!track) {
      track = motionTrack(name, Curves.bezier(...AVATAR_MOTIONS[name].easing));
      tracks.set(name, track);
    }
    return {
      at: track.map((frame) => frame.at),
      x: track.map(({ x }) => x * unit),
      y: track.map(({ y }) => y * unit),
      rotate: track.map(({ rotate }) => rotate),
      sx: track.map(({ sx }) => sx),
      sy: track.map(({ sy }) => sy),
    };
  }, [name, unit]);
  const moved = useAnimatedStyle(() => {
    // An undefined transform reaches native as null, which React Native's dev check throws on.
    if (!steps) return { transform: [] };
    const along = (values: number[]) => interpolate(progress.get(), steps.at, values);
    return {
      transform: [
        { translateX: along(steps.x) },
        { translateY: along(steps.y) },
        { rotate: `${along(steps.rotate)}deg` },
        { scaleX: along(steps.sx) },
        { scaleY: along(steps.sy) },
      ],
    };
  });
  return (
    <Animated.View style={origin ? [moved, { transformOrigin: origin }] : moved}>
      {children}
    </Animated.View>
  );
}

export function AvatarBlink({
  name,
  delay,
  children,
}: {
  name: "blink" | "blink-large";
  delay: number;
  children: ReactNode;
}) {
  const phase = useProgress(name, true);
  const steps = useMemo(() => {
    const { frames, duration, easing } = AVATAR_MOTIONS[name];
    const ease = Curves.bezier(...easing);
    const peak = frames[2]!.translate![1];
    const at = Array.from({ length: 121 }, (_, index) => index / 120);
    return {
      at,
      opacity: at.map(
        (step) =>
          (avatarFrame(name, step * duration, delay - duration, ease)?.translate?.[1] ?? 0) / peak,
      ),
    };
  }, [name, delay]);
  const shown = useAnimatedStyle(() => ({
    opacity: interpolate(phase.get(), steps.at, steps.opacity),
  }));
  return (
    <Animated.View pointerEvents="none" style={[{ position: "absolute" }, shown]}>
      {children}
    </Animated.View>
  );
}
