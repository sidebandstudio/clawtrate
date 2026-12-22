// Dictate in the fixture mode, on the scripted speech source: no microphone, no recognizer. With
// no `speech` in the address there is no source, as on a host with no on-device recognition, and
// the composer shows no microphone.
//   &speech=words           a person saying a sentence to Otto, in pieces, with a voice's level
//   &speech=refused         the system refuses the microphone on the first press
//   &speech=speech-refused  the system refuses speech recognition
//   &speech=failed          the microphone stops after the first words
//   &speechstep=1           each step only when a check calls `clawtrateSpeech.step()`
//   &speechchoice=off       Dictate is a choice, as on the Mac: a switch in Settings, off (or on)
//   &speechchoice=stuck     the same, off, and turning it on can't be kept
// After Done the recognizer settles 300 ms later on the words it was still hearing (the next piece);
//   &speechfinal=never      it never settles
//   &speechfinal=late       it settles after Done has stopped waiting
import {
  dictationScript,
  failedScript,
  refusedScript,
  scriptedSpeech,
  settledAfter,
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

/** How long after Done the scripted recognizer settles: in time, after Done's wait, or never. */
const SETTLE_MS: Record<string, number | null> = { never: null, late: 2_000 };

export function fixtureSpeech(params: URLSearchParams): ScriptedSpeech | null {
  const name = params.get("speech") ?? "";
  if (!Object.hasOwn(SCRIPTS, name)) return null;
  const script = SCRIPTS[name]!;
  const final = params.get("speechfinal") ?? "";
  const settleMs = Object.hasOwn(SETTLE_MS, final) ? SETTLE_MS[final]! : 300;
  const source = scriptedSpeech(script(), {
    stepped: params.get("speechstep") === "1",
    ...(settleMs === null ? {} : { onFinish: settledAfter(DICTATED, settleMs) }),
  });
  const choice = params.get("speechchoice");
  if (choice === "on" || choice === "off" || choice === "stuck") {
    let on = choice === "on";
    const changed = new Set<() => void>();
    source.choice = {
      on: () => on,
      set(next) {
        on = next && choice !== "stuck";
        for (const listener of changed) listener();
      },
      subscribe(listener) {
        changed.add(listener);
        return () => {
          changed.delete(listener);
        };
      },
    };
  }
  return source;
}
