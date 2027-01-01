// The one place that names a shortcut. Every label is written as the Mac has it, and Windows and
// Linux get their own names for the same keys. `test/shortcut-keys.test.ts` holds the interface to
// it: a Mac key written anywhere else is one that shows on Windows.

/**
 * True on a Mac, where ⌘ is the command key; elsewhere Ctrl stands for it. It goes by the computer
 * the person types on, which in a browser needn't be the one the app runs on.
 */
export const isMac = () => /Mac|iPhone|iPad/.test(globalThis.navigator?.platform ?? "");

export const command = (event: { metaKey: boolean; ctrlKey: boolean }) =>
  isMac() ? event.metaKey : event.ctrlKey;

/** In the order Windows and Linux write them. */
const MODIFIERS = [
  ["Ctrl+", /[⌘⌃]/],
  ["Alt+", /⌥/],
  ["Shift+", /⇧/],
] as const;

/** The keys in `label`, or in a sentence, as this keyboard has them: "⇧⌘↵", or "Ctrl+Shift+Enter". */
export function shortcutKeys(label: string, mac = isMac()): string {
  if (mac) return label;
  return label
    .replace(/[⌘⌃⌥⇧]+/g, (signs) =>
      MODIFIERS.map(([name, sign]) => (sign.test(signs) ? name : "")).join(""),
    )
    .replaceAll("↵", "Enter")
    .replaceAll("−", "-")
    .replaceAll("Command-", "Ctrl+")
    .replaceAll("press Return", "press Enter")
    .replaceAll("Press Return", "Press Enter");
}
