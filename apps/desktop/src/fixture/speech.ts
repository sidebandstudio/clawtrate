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
//   &asks=openai            a bot asked for that service's key in the main scene's task (or elevenlabs)
//   &tried=unread           using the saved key fails, but a replacement works
//   &tried=refused          a new key is refused as it is tried, and nothing is kept
//   &tried=nocredit         it is kept, and the person's account there is out of credit
//   &tried=notallowed       it is kept, and isn't allowed to do this
//   &tried=unchecked        it is kept, and the service couldn't be reached to check it
//   &tried=late             each try is answered only when a check calls `clawtrateSpeech.answerKey()`;
//                           `clawtrateSpeech.keyTries` counts them and those let go unanswered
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
  SPEECH_SERVICES,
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
  if (services)
    source.services = fixtureServices(services, params.get("tried"), params.get("asks"), source);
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

/**
 * The host's part, in memory. It takes any key, says only whether there is one, and sends nothing:
 * what trying one gives is `tried`.
 */
function fixtureServices(
  kind: string,
  tried: string | null,
  asks: string | null,
  source: ScriptedSpeech,
): NonNullable<ScriptedSpeech["services"]> {
  const ids: SpeechServiceId[] = ["openai", "elevenlabs"];
  let now: SpeechServices = {
    dictation: isSpeechService(kind) || kind === "off" ? kind : "device",
    offered: kind === "unoffered" ? [] : ids,
    keys: isSpeechService(kind) ? [kind] : [],
    asks: isSpeechService(asks) ? [{ id: 1, taskId: "agent:otto:disk-space", service: asks }] : [],
  };
  const heard = new Set<() => void>();
  let trying: ((answered: boolean) => void) | null = null;
  const keyTries = { asked: 0, letGo: 0 };
  /** Each time the page said which line's sheet the person is on, or null for none. */
  const onAsked: (number | null)[] = [];
  Object.assign(source, { answerKey: () => trying?.(true), keyTries, onAsked });
  // A key saved while Dictate goes on as it is.
  Object.assign(source, { saveKey: () => say({ keys: ids }) });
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
    async use(service, key) {
      if (kind === "unkept") return { used: false, says: "Couldn’t keep the key on this Mac." };
      const { name } = SPEECH_SERVICES[service];
      if (key === null && tried === "unread")
        return {
          used: false,
          says: "Couldn’t read the saved key on this Mac. Paste a new API key.",
        };
      if (key !== null) {
        keyTries.asked += 1;
        if (tried === "late") {
          const answered = await new Promise<boolean>((resolve) => (trying = resolve));
          trying = null;
          if (!answered) {
            keyTries.letGo += 1;
            return { used: false, says: null };
          }
        }
        if (tried === "refused")
          return { used: false, says: `${name} refused the key. Paste another one.` };
      }
      say({
        dictation: service,
        keys: key === null ? now.keys : ids.filter((id) => id === service || now.keys.includes(id)),
        asks: now.asks!.filter((ask) => ask.service !== service),
      });
      const says =
        key === null
          ? null
          : tried === "nocredit"
            ? `Your ${name} account is out of credit or over its limit. Check it with ${name}.`
            : tried === "notallowed"
              ? `${name} didn’t allow this request. Check what this key may do with ${name}.`
              : tried === "unchecked"
                ? `The key is saved, but Clawtrate couldn’t check it with ${name}.`
                : null;
      return { used: true, says };
    },
    stopUse: () => trying?.(false),
    onAsked: (id) => void onAsked.push(id),
    closeAsked: (id) => void say({ asks: now.asks!.filter((ask) => ask.id !== id) }),
    leave: async (dictation) => say({ dictation }),
    disconnect: async () => say({ dictation: "device", keys: [] }),
  };
}
