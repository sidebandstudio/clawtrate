/** The @ and / lists leave the keyboard in the message field. Only a menu with focus keeps it. */
export function menuHasKeyboard(focus = document.activeElement): boolean {
  return !!focus?.closest?.('select, [role="menu"], [role="listbox"]');
}

// The sidebar hears the key in capture. A menu can close on that very key (Ctrl+Tab) before
// the other window handlers see it. Remember who had that press, never the next one.
const inMenu = new WeakMap<KeyboardEvent, boolean>();

/** Keep window commands out of a menu. Plain Tab still goes through the drawer's focus trap. */
export function listenForShortcuts(run: (event: KeyboardEvent) => void, capture = false) {
  const onKey = (event: KeyboardEvent) => {
    if (event.metaKey || event.ctrlKey || event.altKey || event.key === "Escape") {
      if (!inMenu.has(event)) inMenu.set(event, menuHasKeyboard());
      if (inMenu.get(event)) return;
    }
    run(event);
  };
  window.addEventListener("keydown", onKey, capture);
  return () => window.removeEventListener("keydown", onKey, capture);
}
