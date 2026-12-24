// Where a bot asked for a speech service that Dictate doesn't use yet (#5132). The app the person
// wrote from shows a line in that chat, with a button to the key's own page in Settings › Voice. The
// line stays until Dictate uses the service, the person closes it or the app is quit, however long
// the bot itself waits. The person does the rest on that page. What came of the key is the main
// process's own word for it (`speech-services.ts`), one of a fixed few: the page only says whether
// the person is on that page, and no key ever comes here.
import {
  isSpeechService,
  SPEECH_KEY,
  type AppSettingAnswer,
  type SpeechKeyAnswer,
  type SpeechKeyResult,
  type SpeechPageAsk,
  type SpeechServiceId,
  type SpeechServices,
} from "@clawtrate/core";
import type { AppSettingsPart } from "../host/app-settings.ts";

/** How long a key that was just tried is told of as that, and not as one saved earlier. */
export const JUST_NOW_MS = 60_000;

export function speechKeyAsks({
  services,
  microphone,
  hasPage,
  changed,
  now = Date.now,
}: {
  /** Who does Dictate's work on this device, and the services it can keep a key for. */
  services: () => SpeechServices | undefined;
  /** Whether Show microphone is on. */
  microphone: () => boolean;
  /** Whether a page of the app is there to show the line. */
  hasPage: () => boolean;
  /** Called after each change of `shown`. */
  changed: () => void;
  now?: () => number;
}) {
  /** Each line, with the bot's calls that wait on it. One whose bot has gone on is answered in vain. */
  let lines: (SpeechPageAsk & { waiting: ((answer: AppSettingAnswer) => void)[] })[] = [];
  let last = 0;
  /** The line whose button opened the sheet the person is on now. */
  let sheet: number | null = null;
  let tried: { service: SpeechServiceId; result: SpeechKeyResult; at: number } | null = null;
  const answerOf = (result: SpeechKeyAnswer["result"]): AppSettingAnswer => ({
    key: { result, microphone: microphone() },
  });
  const answer = (id: number | null, result: SpeechKeyAnswer["result"]) => {
    const waiting = lines.find((line) => line.id === id)?.waiting.splice(0) ?? [];
    for (const settle of waiting) settle(answerOf(result));
  };
  const part = {
    settings: [SPEECH_KEY],
    // Nothing to read, and nothing a bot sets.
    ask: (ask) => (ask.do === "read" ? { settings: [] } : { refused: "not-allowed" }),
    async open({ value: service, of: taskId }, { state }) {
      if (!isSpeechService(service)) return { refused: "not-allowed" };
      const here = services();
      if (!here?.offered.includes(service)) return { refused: "not-here" };
      if (here.dictation === service) {
        const just = tried?.service === service && now() - tried.at < JUST_NOW_MS;
        return answerOf(just ? tried!.result : "in-use");
      }
      if (!hasPage()) return { refused: "no-window" };
      // Only a chat the app shows of the engine that asks, never another engine's.
      if (!Object.values(state.tasksByBot).some((tasks) => tasks.some(({ key }) => key === taskId)))
        return { refused: "not-found" };
      const { promise, resolve } = Promise.withResolvers<AppSettingAnswer>();
      const line = lines.find((each) => each.taskId === taskId && each.service === service);
      if (line) line.waiting.push(resolve);
      else {
        lines.push({ id: ++last, taskId, service, waiting: [resolve] });
        changed();
      }
      return promise;
    },
  } satisfies AppSettingsPart;
  return {
    part,
    /** The lines, each in its chat: one for a service. */
    shown: (): SpeechPageAsk[] => lines.map(({ id, taskId, service }) => ({ id, taskId, service })),
    /** The person is on the sheet that the button of line `id` opened; or with null, has left it. */
    on(id: unknown) {
      const left = sheet;
      sheet = lines.find((line) => line.id === id)?.id ?? null;
      if (left !== sheet) answer(left, "closed");
    },
    /** The person closed line `id`. */
    close(id: unknown) {
      const line = lines.find((each) => each.id === id);
      if (!line) return;
      answer(line.id, "later");
      lines = lines.filter((each) => each !== line);
      changed();
    },
    /**
     * What came of the person's yes to `service`. A key in use is one for every chat with a line for
     * it; one the service refused is told only to the chat whose sheet it was pasted on.
     */
    came(service: SpeechServiceId, result: SpeechKeyResult) {
      const theirs = lines.filter((line) => line.service === service);
      if (result === "refused")
        return void (theirs.some(({ id }) => id === sheet) && answer(sheet, result));
      tried = result === "kept" ? null : { service, result, at: now() };
      for (const { id } of theirs) answer(id, result);
      lines = lines.filter((line) => line.service !== service);
      if (theirs.length > 0) changed();
    },
  };
}
export type SpeechKeyAsks = ReturnType<typeof speechKeyAsks>;
