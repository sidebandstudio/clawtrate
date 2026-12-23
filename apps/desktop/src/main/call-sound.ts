// The two short sounds of a call on the Mac, the system's own: one as listening begins or goes on,
// one as what the person said has been taken. Main plays them, so they never wait for the page.
import { execFile } from "node:child_process";

export type CallSound = "listening" | "taken";

const SOUNDS: Record<CallSound, string> = { listening: "Tink", taken: "Pop" };

/** Plays a file of the Mac's. A sound that can't be played is left out. */
const play = (file: string) => void execFile("/usr/bin/afplay", [file], () => {});

/**
 * `effects`: the Mac's "Play user interface sound effects", as text: "0" when it is off, and "" on
 * a Mac where nobody ever changed it, which is on.
 */
export const callSounds =
  (effects: () => string, run: (file: string) => void = play) =>
  (sound: CallSound) => {
    if (effects() !== "0") run(`/System/Library/Sounds/${SOUNDS[sound]}.aiff`);
  };
