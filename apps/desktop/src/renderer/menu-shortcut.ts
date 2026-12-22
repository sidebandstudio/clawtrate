/** The focused reader gets first use of Find. If it has no text to search,
 * the key bubbles to the conversation. Other menu choices belong to the window. */
export function dispatchMenuShortcut(shortcut: KeyboardEventInit) {
  const reader = shortcut.code === "KeyF" && document.activeElement?.closest(".reader");
  const target = reader || window;
  target.dispatchEvent(
    new KeyboardEvent("keydown", { ...shortcut, bubbles: true, cancelable: true }),
  );
}
