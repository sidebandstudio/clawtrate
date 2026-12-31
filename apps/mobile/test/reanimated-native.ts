// The parts of react-native-reanimated and react-native-worklets the app's components use, for a
// test without the native runtime: an animation is the value it ends on, a style is worked out as
// the component draws, and nothing is sent to the JS thread from a finished animation unless the
// test says so. A test that watches an animation start or stop spies on these.
import { useMemo } from "react";

export default {
  View: "AnimatedView",
  createAnimatedComponent: <T>(component: T) => component,
};

export function useSharedValue<T>(start: T) {
  // useMemo, not useState: live-updates.test.ts counts each useState a component calls.
  return useMemo(() => {
    let value = start;
    return {
      get: () => value,
      set: (next: T) => {
        value = next;
      },
    };
  }, []);
}
export const useAnimatedStyle = <T>(style: () => T) => style();
export const useAnimatedProps = <T>(props: () => T) => props();
export const clamp = (value: number, min: number, max: number) =>
  Math.max(min, Math.min(value, max));
export const withTiming = (to: number, _config?: object, _done?: (finished?: boolean) => void) =>
  to;
export const withSpring = (to: number, _config?: object, _done?: (finished?: boolean) => void) =>
  to;
export const withDelay = (_delay: number, animation: number) => animation;
export const withRepeat = (animation: number) => animation;
export const withSequence = (...animations: number[]) => animations.at(-1)!;
export const cancelAnimation = (_value: { get(): unknown }) => {};
export const scheduleOnRN = (run: (...args: unknown[]) => void, ...args: unknown[]) => run(...args);

export const Extrapolation = { CLAMP: "clamp" };

export function interpolate(at: number, input: readonly number[], output: readonly number[]) {
  const i = Math.max(
    0,
    input.findLastIndex((step) => step <= at),
  );
  if (i >= input.length - 1) return output.at(-1)!;
  const share = (at - input[i]!) / (input[i + 1]! - input[i]!);
  return output[i]! + share * (output[i + 1]! - output[i]!);
}

const same = (value: number) => value;
export const Easing = {
  linear: same,
  quad: same,
  cubic: same,
  ease: same,
  out: (easing: (value: number) => number) => easing,
  inOut: (easing: (value: number) => number) => easing,
  bezier: () => same,
};
