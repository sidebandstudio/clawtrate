// The keyboard as the app follows it from launch (#2283): a screen that mounts with it up starts
// from its frame now, not from React Native's `Keyboard.metrics()`, which keeps the last show's
// frame through a frame change and until `keyboardDidHide`.
import { createElement } from "react";
import { act, create } from "react-test-renderer";
import { describe, expect, it, vi } from "vitest";

/** Who listens for each keyboard event: every listener, as React Native keeps them. */
const keyboard = vi.hoisted(() => new Map<string, Set<(event: object) => void>>());
/** What `Keyboard.metrics()` says: the last show's frame, until a hide has finished. */
const metrics = vi.hoisted(() => ({ at: undefined as object | undefined }));

vi.mock("react-native", async () => {
  const native = (await import("./swipe-back-native.ts")).swipeBackNative();
  return {
    ...native,
    View: "View",
    Text: "Text",
    Keyboard: {
      addListener: (event: string, listener: (event: object) => void) => {
        const listeners = keyboard.get(event) ?? new Set();
        keyboard.set(event, listeners.add(listener));
        return { remove: () => listeners.delete(listener) };
      },
      metrics: () => metrics.at,
    },
  };
});

vi.mock("react-native-svg", () => ({ default: "Svg", Circle: "Circle", Path: "Path" }));
vi.mock("../src/host/index.ts", () => ({}));

const { useKeyboardHeight } = await import("../src/components/ComposerMenu.tsx");
const { followKeyboard, keyboardNow } = await import("../src/keyboard-now.ts");

const tell = (event: string, endCoordinates: object | null = null) =>
  act(async () => {
    for (const listener of keyboard.get(event) ?? [])
      listener({ endCoordinates, duration: 0, easing: "keyboard" });
  });
const up = { screenX: 0, screenY: 508, width: 390, height: 336 };
const bar = { ...up, screenY: 789, height: 55 };

function Height({ enabled }: { enabled: boolean }) {
  return createElement("Text", null, String(useKeyboardHeight(enabled)));
}
const shown = (renderer: ReturnType<typeof create>) =>
  renderer.root.findByType("Text" as never).props.children as string;

describe("#2283: the keyboard as the app follows it", () => {
  it("is React Native's last show until the app follows it, then each show, frame change and hide", async () => {
    metrics.at = up;
    expect(keyboardNow()).toBe(up);
    followKeyboard();
    expect(keyboardNow()).toBe(up);
    await tell("keyboardWillChangeFrame", bar);
    expect(keyboardNow()).toEqual(bar);
    await tell("keyboardWillHide");
    expect(keyboardNow()).toBeNull();
    // A frame change while it is down, as iOS sends before a show, leaves it down.
    await tell("keyboardWillChangeFrame", up);
    expect(keyboardNow()).toBeNull();
    await tell("keyboardWillShow", up);
    expect(keyboardNow()).toEqual(up);
  });

  it("reads the keyboard as it is when its height is used again, not as it last heard", async () => {
    followKeyboard();
    await tell("keyboardWillHide");
    metrics.at = undefined;
    let renderer!: ReturnType<typeof create>;
    await act(async () => void (renderer = create(createElement(Height, { enabled: true }))));
    await tell("keyboardWillShow", up);
    await tell("keyboardWillHide");
    expect(shown(renderer)).toBe("0");
    // Off, it hears nothing: the keyboard comes up meanwhile.
    await act(async () => renderer.update(createElement(Height, { enabled: false })));
    await tell("keyboardWillShow", up);
    await act(async () => renderer.update(createElement(Height, { enabled: true })));
    expect(shown(renderer)).toBe("336");
    await act(() => renderer.unmount());
  });
});
