// Settings' own way back to the chat the person came from, for what a section shows that leads
// there; null outside Settings.
import { createContext } from "react";

export const CloseSettings = createContext<(() => void) | null>(null);
