// Whether a file is open in a reader now (#1370): the shell gives the docked pane its reading
// width while one is. Each reader says so while it is mounted.

import { createContext, useContext, useEffect } from "react";

/** The shell's: told true when a reader opens and false when it closes. */
export const ReadingContext = createContext<(open: boolean) => void>(() => {});

/** In a reader: the pane takes its reading width while this reader is open. */
export function useReading(): void {
  const set = useContext(ReadingContext);
  useEffect(() => {
    set(true);
    return () => set(false);
  }, [set]);
}
