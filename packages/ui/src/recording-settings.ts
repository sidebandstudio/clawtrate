import { useRef, useState } from "react";

export const OPENING_SETTINGS = "Opening System Settings…";
export const ADD_RECORDING_APP =
  "If Clawtrate isn’t listed, click + below the screen recording list and choose Clawtrate.";

/** The Mac opens the pane. Only the person there can tell whether the app is listed. */
export function useRecordingSettings() {
  const pending = useRef(false);
  const [message, setMessage] = useState<string | null>(null);
  const open = async (show: () => void | Promise<void>) => {
    if (pending.current) return;
    pending.current = true;
    setMessage(OPENING_SETTINGS);
    try {
      await show();
      setMessage(ADD_RECORDING_APP);
    } catch {
      setMessage("Couldn’t open System Settings. Open Screen Recording under Privacy & Security.");
    } finally {
      pending.current = false;
    }
  };
  return { open, message, busy: message === OPENING_SETTINGS };
}
