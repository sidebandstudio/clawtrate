// How a bot's spoken replies sound on this device: the voice and the speed, as Settings › Voice
// keeps them and a call reads its replies. Read from storage each time, so a page shows what is
// kept now.
import type { VoiceSettings, VoiceSource } from "@clawtrate/core";
import { readPreference, writePreference } from "./preferences.ts";

/** The speeds to choose from, 1 being the voice's own. */
export const SPEEDS = [0.85, 1, 1.15, 1.3] as const;

export function voiceSettings(source: VoiceSource) {
  /** What the person chose: null is the device's own voice. */
  const get = (): VoiceSettings => {
    const pace = Number(readPreference("voicePace"));
    return {
      voice: readPreference("voice") || null,
      pace: SPEEDS.some((speed) => speed === pace) ? pace : 1,
    };
  };
  const names = async (): Promise<readonly string[]> => (await source.voices?.()) ?? [];
  /**
   * What a call that starts now reads with. A chosen voice is looked for on the device first: one
   * removed since, or a list that can't be read, is the device's own voice. Never rejects.
   */
  const forCall = (): VoiceSettings | Promise<VoiceSettings> => {
    const { voice, pace } = get();
    if (voice === null) return { voice, pace };
    return names().then(
      (here) => ({ voice: here.includes(voice) ? voice : null, pace }),
      () => ({ voice: null, pace }),
    );
  };
  const chooseVoice = (voice: string | null) => writePreference("voice", voice);
  const chooseSpeed = (pace: number) =>
    writePreference("voicePace", pace === 1 ? null : String(pace));
  return { get, names, forCall, chooseVoice, chooseSpeed };
}
