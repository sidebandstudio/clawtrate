// Room for the screen's keyboard below what sits at a screen's foot (the chat's composer, New bot's
// form), as KeyboardAvoidingView's "padding" gives it, moving with the keyboard as it rises and
// falls. KeyboardAvoidingView moves it with LayoutAnimation, which the new architecture draws at an
// even speed for the keyboard's curve, and which a commit during the animation, such as the
// composer's focused border, splits: the box jumped to its end while what it holds slid behind
// the keyboard, coming out only once the keyboard had stopped. Animated moves the padding itself,
// over the keyboard event's duration, on the curve the keyboard follows.

import { useLayoutEffect, useRef, useState } from "react";
import {
  Animated,
  Easing,
  Keyboard,
  type KeyboardEvent,
  type KeyboardMetrics,
  type LayoutRectangle,
  type ViewProps,
} from "react-native";
import { keyboardNow } from "../keyboard-now.ts";

/** How far the keyboard covers the view's foot: 0 without either measure. */
function overlap(frame: LayoutRectangle | null, keyboard: KeyboardMetrics | null): number {
  // With Prefer Cross-Fade Transitions, iOS puts the keyboard's top at 0; it is read as no overlap,
  // as KeyboardAvoidingView reads it.
  if (!frame || !keyboard || keyboard.screenY <= 0) return 0;
  return Math.max(frame.y + frame.height - keyboard.screenY, 0);
}

export function KeyboardPadding({ style, onLayout, ...props }: ViewProps) {
  const [bottom] = useState(() => new Animated.Value(0));
  const frame = useRef<LayoutRectangle | null>(null);
  const keyboard = useRef<KeyboardMetrics | null>(null);
  const shown = useRef(0);
  useLayoutEffect(() => {
    // A padding mounted with the keyboard already up, as the chat is when an iPhone Duo unfolds,
    // hears no show: it starts from the keyboard as it is (#2265).
    keyboard.current = keyboardNow();
    const move = (event: KeyboardEvent, at: KeyboardMetrics | null) => {
      keyboard.current = at;
      const next = overlap(frame.current, at);
      if (next === shown.current) return;
      const up = next > shown.current;
      shown.current = next;
      Animated.timing(bottom, {
        toValue: next,
        duration: event.duration,
        // iOS's keyboard curve over its event's duration, fitted to the keyboard's motion on iOS 27.
        // The keyboard starts a little before its event as it rises and a little after as it falls:
        // each curve keeps the view on the keyboard, never under it.
        easing:
          event.easing !== "keyboard"
            ? Easing.linear
            : up
              ? Easing.bezier(0.3, 0.95, 0.3, 0.95)
              : Easing.bezier(0.3, 0.55, 0.1, 1),
        useNativeDriver: false,
      }).start();
    };
    const listeners = [
      Keyboard.addListener("keyboardWillShow", (event) => move(event, event.endCoordinates)),
      // A keyboard that stays up can move with no show or hide: an iPhone Duo unfolding, or a
      // hardware keyboard leaving only the bar above it (#2209).
      Keyboard.addListener("keyboardWillChangeFrame", (event) =>
        move(event, keyboard.current && event.endCoordinates),
      ),
      Keyboard.addListener("keyboardWillHide", (event) => move(event, null)),
    ];
    return () => listeners.forEach((listener) => listener.remove());
  }, [bottom]);
  return (
    <Animated.View
      {...props}
      style={[style, { paddingBottom: bottom }]}
      onLayout={(event) => {
        frame.current = event.nativeEvent.layout;
        const next = overlap(frame.current, keyboard.current);
        // As the padding moves, rounding changes the view's foot by less than a point.
        if (Math.abs(next - shown.current) >= 1) {
          shown.current = next;
          bottom.setValue(next);
        }
        onLayout?.(event);
      }}
    />
  );
}
