// Dictate in the fixture mode, on the scripted speech source: no microphone, no recognizer. With
// no `speech` in the address there is no source, as on a host with no on-device recognition, and
// the composer shows no microphone.
//   &speech=words           a person saying a sentence to Otto, in pieces, with a voice's level
//   &speech=refused         the system refuses the microphone on the first press
//   &speech=speech-refused  the system refuses speech recognition
//   &speech=failed          the microphone stops after the first words
//   &speechstep=1           each step only when a check calls `clawtrateSpeech.step()`
import {
  dictationScript,
  failedScript,
  refusedScript,
  scriptedSpeech,
  type ScriptedSpeech,
  type SpeechStep,
} from "@clawtrate/core";

/** What the person says, as the recognizer hears it, piece by piece. */
export const DICTATED = [
  "Clear the",
  "Clear the transcode cache",
  "Clear the transcode cache and keep the old copy",
  "Clear the transcode cache and keep the old copy for a week.",
];

const SCRIPTS: Record<string, () => SpeechStep[]> = {
  words: () => dictationScript(DICTATED),
  refused: () => refusedScript("microphone"),
  "speech-refused": () => refusedScript("speech"),
  failed: () => failedScript(DICTATED.slice(0, 2), "The microphone was disconnected."),
};

export function fixtureSpeech(params: URLSearchParams): ScriptedSpeech | null {
  const script = SCRIPTS[params.get("speech") ?? ""];
  return script ? scriptedSpeech(script(), { stepped: params.get("speechstep") === "1" }) : null;
}
