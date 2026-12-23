import { expect, it, vi } from "vitest";
import { heldKeyboard } from "../src/main/computer-keyboard.ts";

it("#4583: Clawtrate takes the keyboard back only into a window that is still there", () => {
  const activate = vi.fn();
  const state = { destroyed: false, visible: true, minimized: false };
  const window = {
    isDestroyed: () => state.destroyed,
    isVisible: () => state.visible,
    isMinimized: () => state.minimized,
  };
  const focused = vi.fn<() => typeof window | null>(() => window);
  const held = heldKeyboard(focused, activate);
  for (const gone of [{ destroyed: true }, { visible: false }, { minimized: true }]) {
    const back = held()!;
    Object.assign(state, gone);
    back();
    Object.assign(state, { destroyed: false, visible: true, minimized: false });
  }
  expect(activate).not.toHaveBeenCalled();
  held()!();
  expect(activate).toHaveBeenCalledTimes(1);
  // Another app had the keyboard when the bot started.
  focused.mockReturnValue(null);
  expect(held()).toBeUndefined();
});
