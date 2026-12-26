// Whether a control can take the keyboard, and the chat's place for it: where the keyboard goes when
// what would have had it back is gone.

/** A control that can take focus now: in the page, shown, and not behind the drawer. */
export function canFocus(element: HTMLElement | null): element is HTMLElement {
  return (
    element !== null &&
    element !== document.body &&
    element.isConnected &&
    !element.closest("[inert]") &&
    element.getClientRects().length > 0
  );
}

/**
 * Whether the keyboard, asked later, is still where it is now, or on the page as its control went.
 * A focus move made a frame later only then: one a key or a link made meanwhile stays (#531).
 */
export function focusUnmoved(): () => boolean {
  const was = document.activeElement;
  return () => {
    const now = document.activeElement;
    return now === was || now === null || now === document.body;
  };
}

/** Gives the chat the keyboard, unless something has it. */
export function focusChat(): void {
  if (document.activeElement && document.activeElement !== document.body) return;
  // The first of these on screen: in one pane the chat can be there but hidden.
  [
    ".composer-input",
    // What stands in its place with a bot that takes none of this person's messages.
    '[data-testid="closed-chat"]',
    // Or in another person's chat.
    '[data-testid="others-chat"]',
    ".conversation h1",
    // The card in the chat's place: its title, so a key still being typed presses nothing.
    ".other-screen .settings-card-title[tabindex]",
  ]
    .map((each) => document.querySelector<HTMLElement>(each))
    .find(canFocus)
    ?.focus();
}
