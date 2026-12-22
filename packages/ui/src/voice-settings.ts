// How a bot's spoken replies sound on this device: the voice and the speed, as Settings › Voice
// keeps them and a call reads its replies. Read from storage each time, so a page shows what is
// kept now.
import type { VoiceSettings, VoiceSource } from "@clawtrate/core";
import { readPreference, writePreference } from "./preferences.ts";

/** The speeds to choose from, 1 being the voice's own. */
export const SPEEDS = [0.85, 1, 1.15, 1.3] as const;

/** The names each source last gave: a kept voice not among them isn't on the device any more. */
const known = new WeakMap<VoiceSource, readonly string[]>();

export function voiceSettings(source: VoiceSource) {
  /** What the person chose: null is the device's own voice. */
  const get = (): VoiceSettings => {
    const pace = Number(readPreference("voicePace"));
    return {
      voice: readPreference("voice") || null,
      pace: SPEEDS.some((speed) => speed === pace) ? pace : 1,
    };
  };
  const names = async () => {
    const read = (await source.voices?.()) ?? [];
    known.set(source, read);
    return read;
  };
  /** What a reading uses: the device's own voice in place of a chosen one it doesn't have. */
  const inUse = (): VoiceSettings => {
    const { voice, pace } = get();
    return { voice: voice && known.get(source)?.includes(voice) ? voice : null, pace };
  };
  const chooseVoice = (voice: string | null) => writePreference("voice", voice);
  const chooseSpeed = (pace: number) =>
    writePreference("voicePace", pace === 1 ? null : String(pace));
  return { get, names, inUse, chooseVoice, chooseSpeed };
}
