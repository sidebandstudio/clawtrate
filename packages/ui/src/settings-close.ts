// Settings' own way back to the chat the person came from, for what a section shows that leads
// there; null outside Settings. And the window's way into Settings on a section, for what a chat
// offers that leads there; null where there is none.
import { createContext } from "react";
import type { SettingsSection } from "./Settings.tsx";

export const CloseSettings = createContext<(() => void) | null>(null);

export const OpenSettings = createContext<((section?: SettingsSection) => void) | null>(null);
