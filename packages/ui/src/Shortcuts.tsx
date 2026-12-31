import { useEffect, useRef } from "react";
import { focusChat } from "./chat-focus.ts";
import { isMac, shortcutKeys } from "./shortcut-keys.ts";

/** The Mac's View menu's three: what Search finds by "text size" and "zoom". */
export const ZOOM_SHORTCUTS: typeof SHORTCUTS = [
  ["⌘=", "Zoom in, for larger text"],
  ["⌘-", "Zoom out, for smaller text"],
  ["⌘0", "Actual size"],
];
/** Their line in Search, and the other words they are found by. */
export const ZOOM_FOUND = {
  title: "Text size and zoom",
  line: "Keyboard shortcuts",
  foundBy: ["Zoom in", "Zoom out", "Actual size"],
} as const;

/** Every keyboard shortcut the window has, written for the Mac (conversation.md, section 15). */
export const SHORTCUTS: Array<[keys: string, does: string]> = [
  ["↵", "Send now, after or wait, as the mode word says"],
  ["⇧↵", "New line"],
  ["⌥↵", "Send when it's done"],
  ["⇧⌘↵", "Start as new task"],
  ["⌘↵", "Send from anywhere in the window"],
  ["⌘.", "Stop"],
  ["Esc", "Stop, from the message field"],
  ["⌘J", "Go to what needs you"],
  ["⌘I", "Focus the message field"],
  ["⌘L", "Add the selected text to the message"],
  ["⌘F", "Find in this conversation"],
  ["⌘K", "Search bots, tasks, messages and more"],
  ["⇧⌘Y", "Change theme"],
  ["⇧⌘F", "Search bots in the sidebar"],
  ["⌘T", "New task for the open bot; ⌥T in a browser"],
  ["⌘1–9", "Open the bot in that place"],
  ["⌥↑ ⌥↓", "Switch bots outside text fields"],
  ["⌃Tab", "The next bot; ⇧⌃Tab, the one before"],
  ["Shift+F10", "Open the menu for a bot or task"],
  ["⌘[ ⌘]", "Back and forward, or swipe with two fingers; Alt+← Alt+→ on Windows and Linux"],
  ["⌘B", "Fold the sidebar to its pictures, and back"],
  ["⌘\\", "Show or hide the work panel"],
  ["⌘N", "New bot"],
  ["⌘,", "Settings"],
  ["⇧⌘E", "Edit the theme in use"],
  ...ZOOM_SHORTCUTS,
  ["⌘/", "Show these shortcuts"],
];

/** The list as this keyboard has it. Only Back and forward have other keys off a Mac. */
export const shortcutsHere = (newBot: boolean): typeof SHORTCUTS => {
  const mac = isMac();
  return SHORTCUTS.filter(([keys]) => newBot || keys !== "⌘N").map(([keys, does]) =>
    !mac && keys === "⌘[ ⌘]"
      ? ["Alt+← Alt+→", "Back and forward, or swipe with two fingers"]
      : [shortcutKeys(keys, mac), shortcutKeys(does, mac)],
  );
};

/**
 * The list of shortcuts, opened with ⌘/. It takes focus while open; Escape
 * or ⌘/ closes it and gives focus back to where it was, or to the chat once that is gone.
 * `newBot`: ⌘N is offered here. `atZoom`: opened from Search for the zoom keys, which are in view.
 */
export function ShortcutList({
  newBot,
  atZoom = false,
  onClose,
}: {
  newBot: boolean;
  atZoom?: boolean;
  onClose: () => void;
}) {
  const mac = isMac();
  const ref = useRef<HTMLDivElement>(null);
  const zoomRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    ref.current?.focus();
    zoomRef.current?.scrollIntoView({ block: "center" });
    return () => {
      if (opener?.isConnected) opener.focus();
      else if (opener) focusChat();
    };
  }, []);
  return (
    <div
      ref={ref}
      className="shortcuts"
      role="dialog"
      aria-label="Keyboard shortcuts"
      tabIndex={-1}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          onClose();
        }
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) onClose();
      }}
    >
      <h2 className="shortcuts-title">Keyboard shortcuts</h2>
      <dl data-keys={mac ? undefined : "named"}>
        {shortcutsHere(newBot).map(([keys, does]) => (
          <div key={keys} ref={atZoom && does === ZOOM_SHORTCUTS[1]![1] ? zoomRef : undefined}>
            <dt>
              <kbd>{keys}</kbd>
            </dt>
            <dd>{does}</dd>
          </div>
        ))}
      </dl>
      {mac && (
        <p className="shortcuts-note">On Windows and Linux, Ctrl stands for ⌘ and Alt for ⌥.</p>
      )}
    </div>
  );
}
