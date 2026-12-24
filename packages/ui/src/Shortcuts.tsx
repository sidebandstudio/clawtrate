import { useEffect, useRef } from "react";
import { focusChat } from "./chat-focus.ts";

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
  ["⌘/", "Show these shortcuts"],
];

/**
 * The list of shortcuts, opened with ⌘/. It takes focus while open; Escape
 * or ⌘/ closes it and gives focus back to where it was, or to the chat once that is gone.
 * `newBot`: ⌘N is offered here.
 */
export function ShortcutList({ newBot, onClose }: { newBot: boolean; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    ref.current?.focus();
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
      <dl>
        {SHORTCUTS.filter(([keys]) => newBot || keys !== "⌘N").map(([keys, does]) => (
          <div key={keys}>
            <dt>
              <kbd>{keys}</kbd>
            </dt>
            <dd>{does}</dd>
          </div>
        ))}
      </dl>
      <p className="shortcuts-note">On Windows and Linux, Ctrl stands for ⌘ and Alt for ⌥.</p>
    </div>
  );
}
