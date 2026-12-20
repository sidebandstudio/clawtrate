import { useEffect, useRef } from "react";
import "./styles/shortcuts.css";

/** The sidebar and the shortcuts sheet show the same keys. Browsers keep Ctrl+T and ⌘T. */
export function railShortcuts(mac: boolean, desktop: boolean) {
  const command = mac ? "⌘" : "Ctrl+";
  const alt = mac ? "⌥" : "Alt+";
  return {
    foldKeys: `${command}B`,
    paletteKeys: `${command}K`,
    settingsKeys: `${command},`,
    newBotHint: `${command}N`,
    newTaskHint: `${desktop ? command : alt}T`,
  };
}

function shortcuts(mac: boolean, desktop: boolean): Array<[keys: string, does: string]> {
  const rail = railShortcuts(mac, desktop);
  return [
    [mac ? "↵" : "Enter", "Send, steer, queue or hold in the selected mode"],
    [mac ? "⇧↵" : "Shift+Enter", "New line"],
    [mac ? "⌥↵" : "Alt+Enter", "Queue after this turn"],
    [mac ? "⇧⌘↵" : "Ctrl+Shift+Enter", "Start as new task"],
    [mac ? "⌘↵" : "Ctrl+Enter", "Send from anywhere in the window"],
    [mac ? "⌘." : "Ctrl+.", "Stop"],
    ["Esc", "Stop when the message field is empty and focused"],
    [mac ? "⌘J" : "Ctrl+J", "Go to what needs you"],
    [mac ? "⌘I" : "Ctrl+I", "Focus the message field"],
    [mac ? "⌘L" : "Ctrl+L", "Add the selected text to the message"],
    [mac ? "⌘F" : "Ctrl+F", "Find in this conversation"],
    [rail.paletteKeys, "Search bots, tasks, messages and more"],
    [mac ? "⇧⌘Y" : "Ctrl+Shift+Y", "Change theme"],
    [mac ? "⇧⌘F" : "Ctrl+Shift+F", "Search bots in the sidebar"],
    [rail.newTaskHint, "New task for the open bot"],
    [mac ? "⌘1–9" : "Ctrl+1–9", "Open the bot in that place"],
    [mac ? "⌥↑ ⌥↓" : "Alt+Up Alt+Down", "Switch bots outside text fields"],
    [mac ? "⌃Tab" : "Ctrl+Tab", "Next bot"],
    [mac ? "⇧⌃Tab" : "Ctrl+Shift+Tab", "Previous bot"],
    ["Shift+F10", "Open the menu for a bot or task"],
    [mac ? "⌘[ ⌘]" : "Alt+Left Alt+Right", "Back and forward, or swipe with two fingers"],
    [rail.foldKeys, "Fold the sidebar to its pictures, and back"],
    [mac ? "⌘\\" : "Ctrl+\\", "Show or hide the work panel"],
    [rail.newBotHint, "New bot"],
    [rail.settingsKeys, "Settings"],
    [mac ? "⇧⌘E" : "Ctrl+Shift+E", "Edit the theme in use"],
    [mac ? "⌘/" : "Ctrl+/", "Show these shortcuts"],
  ];
}

/** Escape or the same shortcut closes the sheet and gives focus back to its opener. */
export function ShortcutList({
  mac,
  desktop,
  onClose,
}: {
  mac: boolean;
  desktop: boolean;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    ref.current?.focus();
    return () => {
      if (opener?.isConnected) opener.focus();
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
      <dl className="shortcut-list">
        {shortcuts(mac, desktop).map(([keys, does]) => (
          <div key={keys}>
            <dt>
              <kbd>{keys}</kbd>
            </dt>
            <dd>{does}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
