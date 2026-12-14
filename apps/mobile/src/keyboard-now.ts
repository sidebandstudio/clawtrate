// The screen's keyboard as its last "will" event left it, for a screen that mounts with it up.
// React Native's `Keyboard.metrics()` keeps the last show's frame until `keyboardDidHide`: it misses
// a frame change, such as an iPhone Duo unfolding, and still holds a keyboard that is going (#2283).
import { Keyboard, type KeyboardMetrics } from "react-native";

/** Undefined until the app follows the keyboard. */
let now: KeyboardMetrics | null | undefined;

/** Follows the keyboard from the app's launch, for as long as it runs. */
export function followKeyboard(): void {
  if (now !== undefined) return;
  now = Keyboard.metrics() ?? null;
  Keyboard.addListener("keyboardWillShow", ({ endCoordinates }) => (now = endCoordinates));
  // A frame change while the keyboard is down, as iOS sends before a show, leaves it down.
  Keyboard.addListener("keyboardWillChangeFrame", ({ endCoordinates }) => {
    now = now && endCoordinates;
  });
  Keyboard.addListener("keyboardWillHide", () => (now = null));
}

/** The keyboard as it is now, null while it is down; React Native's last show before the app follows. */
export const keyboardNow = (): KeyboardMetrics | null =>
  now === undefined ? (Keyboard.metrics() ?? null) : now;
