// Dictate in the fixture mode, on the scripted speech source: no microphone, no recognizer. With
// no `speech` in the address there is no source, as on a host with no on-device recognition, and
// the composer shows no microphone.
//   &speech=words           a person saying a sentence to Otto, in pieces, with a voice's level
//   &speech=refused         the system refuses the microphone on the first press
//   &speech=speech-refused  the system refuses speech recognition
//   &speech=failed          the microphone stops after the first words
//   &speech=language        the language the person chose is gone from the device
//   &speechstep=1           each step only when a check calls `clawtrateSpeech.step()`
//   &speechchoice=off       Dictate is a choice, as on the Mac: a switch in Settings, off (or on)
//   &speechchoice=stuck     the same, off, and turning it on can't be kept
//   &languages=several      the device recognizes five languages, English (US) its own
//   &languages=one          only its own
//   &languages=gone         the same five, and the person's choice, Dutch, isn't one of them
//   &languages=alone        Dutch is chosen, and only the device's own is left
//   &languages=late         the five, each time only once a check calls `clawtrateSpeech.list()`; one
//                           asked before `clawtrateSpeech.unheard()` is never answered
//   &languages=unread       they can't be read; the choice is German
//   &services=none          speech services can be used, and the device does the work
//   &services=openai        OpenAI does, with a key kept for it (or elevenlabs, or off, with none)
//   &services=unkept        the same as none, and no key can be kept
//   &sent=refused           the service refuses the key once Done is pressed, and Try again gets words
//   &sent=nocredit          the same, with the person's account there out of credit
//   &sent=late              its words come only when a check calls `clawtrateSpeech.step()`
//   &services=unoffered     the device has no secure storage, so no service is offered
// After Done the recognizer settles 300 ms later on the words it was still hearing (the next piece);
//   &speechfinal=never      it never settles
//   &speechfinal=late       it settles after Done has stopped waiting
import {
  dictationScript,
  failedScript,
  refusedScript,
  scriptedSpeech,
  isSpeechService,
  settledAfter,
  type ScriptedSpeech,
  type SpeechLanguages,
  type SpeechServiceId,
  type SpeechServices,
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
  language: () => [{ after: 120, event: { kind: "failed", ...LANGUAGE_GONE } }],
};

/** What a listening reports when the chosen language is gone from the device. */
export const LANGUAGE_GONE = {
  message: "This Mac can’t recognize Dutch (Netherlands). Choose another language.",
  language: true,
} as const;

const HERE = ["de-DE", "en-GB", "en-US", "es-ES", "fr-FR"];
const LANGUAGES: Record<string, SpeechLanguages> = {
  several: { chosen: null, own: "en-US", here: HERE },
  one: { chosen: null, own: "en-US", here: ["en-US"] },
  gone: { chosen: "nl-NL", own: "en-US", here: HERE },
  alone: { chosen: "nl-NL", own: "en-US", here: ["en-US"] },
  late: { chosen: null, own: "en-US", here: HERE },
  unread: { chosen: "de-DE", own: null, here: null },
};

/** How long after Done the scripted recognizer settles: in time, after Done's wait, or never. */
const SETTLE_MS: Record<string, number | null> = { never: null, late: 2_000 };

export function fixtureSpeech(params: URLSearchParams): ScriptedSpeech | null {
  const name = params.get("speech") ?? "";
  if (!Object.hasOwn(SCRIPTS, name)) return null;
  const script = SCRIPTS[name]!;
  const final = params.get("speechfinal") ?? "";
  const settleMs = Object.hasOwn(SETTLE_MS, final) ? SETTLE_MS[final]! : 300;
  const services = params.get("services");
  const sent = params.get("sent");
  const words: SpeechStep[] = [
    { after: 0, event: { kind: "sending" } },
    { after: 300, event: { kind: "words", text: DICTATED.at(-1)!, final: true } },
  ];
  const refused: SpeechStep[] = [
    { after: 0, event: { kind: "sending" } },
    {
      after: 300,
      event: {
        kind: "failed",
        kept: true,
        ...(sent === "nocredit"
          ? {
              message:
                "Your OpenAI account is out of credit or over its limit. Check it with OpenAI.",
            }
          : { message: "OpenAI refused the key. Check it in Settings › Voice.", key: true }),
      },
    },
  ];
  // A service hears nothing before it has the recording: no words until then.
  const steps = script().filter(
    ({ event }) => !isSpeechService(services) || event.kind !== "words",
  );
  const source = scriptedSpeech(steps, {
    stepped: params.get("speechstep") === "1" || sent === "late",
    ...(isSpeechService(services)
      ? {
          onFinish: () => (sent === "refused" || sent === "nocredit" ? refused : words),
          onAgain: () => words,
        }
      : settleMs === null
        ? {}
        : { onFinish: settledAfter(DICTATED, settleMs) }),
  });
  const languages = params.get("languages") ?? "";
  if (Object.hasOwn(LANGUAGES, languages)) {
    let kept = LANGUAGES[languages]!;
    const waiting: (() => void)[] = [];
    Object.assign(source, {
      list: () => {
        for (const answer of waiting.splice(0)) answer();
      },
      unheard: () => void waiting.splice(0),
    });
    source.languages = {
      read: async () => {
        if (languages === "late") await new Promise<void>((resolve) => waiting.push(resolve));
        return kept;
      },
      async choose(chosen) {
        kept = { ...kept, chosen };
        return kept;
      },
    };
  }
  if (services) source.services = fixtureServices(services);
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

/** The host's part, in memory. It takes any key, says only whether there is one, and sends nothing. */
function fixtureServices(kind: string): NonNullable<ScriptedSpeech["services"]> {
  const ids: SpeechServiceId[] = ["openai", "elevenlabs"];
  let now: SpeechServices = {
    dictation: isSpeechService(kind) || kind === "off" ? kind : "device",
    offered: kind === "unoffered" ? [] : ids,
    keys: isSpeechService(kind) ? [kind] : [],
  };
  const heard = new Set<() => void>();
  const say = (next: Partial<SpeechServices>) => {
    now = { ...now, ...next };
    for (const listener of heard) listener();
    return null;
  };
  return {
    now: () => now,
    subscribe(listener) {
      heard.add(listener);
      return () => void heard.delete(listener);
    },
    use: async (service, key) =>
      kind === "unkept"
        ? "Couldn’t keep the key on this Mac."
        : say({
            dictation: service,
            keys:
              key === null ? now.keys : ids.filter((id) => id === service || now.keys.includes(id)),
          }),
    leave: async (dictation) => say({ dictation }),
    disconnect: async () => say({ dictation: "device", keys: [] }),
  };
}
