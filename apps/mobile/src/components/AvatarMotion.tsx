import { AVATAR_MOTIONS, type AvatarMotionName } from "@clawtrate/core";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Animated, Easing, type ViewStyle } from "react-native";
import { motionTrack } from "../presentation/avatar-motion.ts";
import { avatarFrame } from "../presentation/avatar.ts";

const tracks = new Map<AvatarMotionName, ReturnType<typeof motionTrack>>();

function useProgress(
  name: AvatarMotionName | undefined,
  repeat: boolean,
  sequence?: object,
  onDone?: () => void,
) {
  const [progress] = useState(() => new Animated.Value(0));
  useEffect(() => {
    progress.setValue(0);
    if (!name) return;
    const animation = Animated.timing(progress, {
      toValue: 1,
      duration: AVATAR_MOTIONS[name].duration,
      easing: Easing.linear,
      isInteraction: false,
      useNativeDriver: true,
    });
    const playing = repeat ? Animated.loop(animation) : animation;
    let live = true;
    playing.start(({ finished }) => {
      if (live && finished) onDone?.();
    });
    return () => {
      live = false;
      playing.stop();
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
  const transforms = useMemo(() => {
    // An undefined transform reaches native as null, which React Native's dev check throws on.
    if (!name) return [];
    let track = tracks.get(name);
    if (!track) {
      track = motionTrack(name, Easing.bezier(...AVATAR_MOTIONS[name].easing));
      tracks.set(name, track);
    }
    const inputRange = track.map((frame) => frame.at);
    return [
      {
        translateX: progress.interpolate({
          inputRange,
          outputRange: track.map(({ x }) => x * unit),
        }),
      },
      {
        translateY: progress.interpolate({
          inputRange,
          outputRange: track.map(({ y }) => y * unit),
        }),
      },
      {
        rotate: progress.interpolate({
          inputRange,
          outputRange: track.map(({ rotate }) => `${rotate}deg`),
        }),
      },
      { scaleX: progress.interpolate({ inputRange, outputRange: track.map(({ sx }) => sx) }) },
      { scaleY: progress.interpolate({ inputRange, outputRange: track.map(({ sy }) => sy) }) },
    ];
  }, [name, progress, unit]);
  return (
    <Animated.View style={{ transform: transforms, transformOrigin: origin }}>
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
  const opacity = useMemo(() => {
    const { frames, duration, easing } = AVATAR_MOTIONS[name];
    const ease = Easing.bezier(...easing);
    const peak = frames[2]!.translate![1];
    const inputRange = Array.from({ length: 121 }, (_, index) => index / 120);
    return phase.interpolate({
      inputRange,
      outputRange: inputRange.map(
        (at) =>
          (avatarFrame(name, at * duration, delay - duration, ease)?.translate?.[1] ?? 0) / peak,
      ),
    });
  }, [name, delay, phase]);
  return (
    <Animated.View pointerEvents="none" style={{ position: "absolute", opacity }}>
      {children}
    </Animated.View>
  );
}
