import {
  isSpeechService,
  RECORDING_KEPT,
  recordingFor,
  SPEECH_SERVICES,
  type SpeechAccess,
  type SpeechLanguages,
} from "@clawtrate/core";
import type { BrowserWindow, IpcMainEvent, PowerMonitor } from "electron";
import { listen, type Dictate, type Report, type StartHelper } from "./dictate.ts";
import { record, sendRecording, type Send } from "./dictate-record.ts";
import type { SpeechLanguage } from "./speech-language.ts";
import type { Recording } from "./speech-request.ts";
import type { SpeechServiceStore } from "./speech-services.ts";

/** A locked or sleeping Mac hides no window, but nobody is at it: `hide` ends a dictation then too. */
export function hideWhenAway(power: Pick<PowerMonitor, "on">, hide: () => void) {
  power.on("lock-screen", hide);
  power.on("suspend", hide);
}

/**
 * The listening belongs to this window and the document that started it, and only while the
 * person's switch for Dictate is on. A recording is held for them until they discard it or its words
 * are in their message; nothing else lets it go but the page itself going.
 */
export function bindDictate(
  win: BrowserWindow,
  start: StartHelper,
  stillAppPage: (event: IpcMainEvent) => () => boolean,
  hidden: () => boolean,
  open: (url: string) => Promise<void>,
  choice: { on(): boolean; set(on: boolean): void },
  language: SpeechLanguage,
  /** Told as it begins to listen: nothing else may make a sound into the microphone. */
  began: () => void,
  services: Pick<SpeechServiceStore, "dictation" | "has">,
  send: Send,
) {
  const contents = win.webContents;
  let active: { id: number; recording: boolean; session?: Dictate } | undefined;
  let refused: SpeechAccess | undefined;
  /** The recording that waits, and the dictation it was last part of. One at most. */
  let held: { id: number; recording: Recording } | null = null;
  let watch: ReturnType<typeof setInterval> | undefined;
  const away = () => hidden() || !win.isVisible() || win.isMinimized();
  const close = () => {
    const mine = active;
    clearInterval(watch);
    active = undefined;
    refused = undefined;
    mine?.session?.cancel();
  };
  /** The page is gone, and with it the way to a recording it had. */
  const gone = () => {
    close();
    held = null;
  };
  /** The person left: nothing more is said, and a recording waits for them. */
  const leave = () => {
    const mine = active;
    clearInterval(watch);
    active = undefined;
    mine?.session?.keep();
  };
  const hide = () => active?.session?.hide();
  /** Whether Dictate shows, as the page was told last. */
  let told: boolean | undefined;
  const shows = () => (told = choice.on());
  // A covered Mac window may already have sent its visibility notice. Ordering it off
  // screen then changes isVisible() without another event. Check only while listening.
  const checkWindow = () => {
    if (away()) hide();
  };
  win.on("hide", checkWindow);
  win.on("minimize", hide);
  win.on("unresponsive", () => active?.session?.hide("Clawtrate stopped responding."));
  win.on("close", hide);
  win.on("closed", gone);
  contents.on("destroyed", gone);
  contents.on("render-process-gone", gone);
  contents.on("did-start-navigation", (details) => {
    if (details.isMainFrame && !details.isSameDocument) gone();
  });
  contents.on("did-navigate", gone);
  contents.ipc.on("clawtrate:dictate", (event, command: unknown, arg: unknown, value: unknown) => {
    const still = stillAppPage(event);
    if (event.sender !== contents || !still()) return;
    if (command === "choice" || command === "switch") {
      if (command === "switch" && typeof arg === "boolean") {
        choice.set(arg);
        // Off ends a dictation at once, even one still starting, as hiding does: words stay.
        if (!choice.on()) hide();
      }
      event.reply("clawtrate:dictate-choice", shows());
      return;
    }
    if (command === "settings") {
      if (refused && refused === arg && win.isFocused()) {
        const pane = refused === "speech" ? "Privacy_SpeechRecognition" : "Privacy_Microphone";
        void open(`x-apple.systempreferences:com.apple.preference.security?${pane}`).catch(
          () => {},
        );
      }
      return;
    }
    if (typeof arg !== "number" || !Number.isSafeInteger(arg) || arg < 1) return;
    if (command === "languages" || command === "language") {
      const tell = (read: SpeechLanguages) => {
        if (still() && !contents.isDestroyed())
          event.reply("clawtrate:dictate-languages", arg, read);
      };
      if (command === "language") tell(language.choose(value));
      else void language.read().then(tell);
      return;
    }
    if (command === "drop") {
      // Deleting the task can discard its recording while the Mac listens in another task.
      if (!active?.recording) held = null;
      return;
    }
    // Its words are in the person's message: said by the page once they are.
    if (command === "taken") {
      if (held?.id === arg) held = null;
      return;
    }
    if (command !== "listen" && command !== "again") {
      if (active?.id !== arg) {
        // Discard holds for its recording also while the end of that is on the way to the page. One
        // the page kept, or heard the end of, is named by no later Discard.
        if (command === "cancel" && held?.id === arg) held = null;
        return;
      }
      if (command === "cancel") close();
      if (command === "keep") leave();
      if (command === "finish") active?.session?.finish();
      if (command === "received") active?.session?.received();
      if (command === "at-limit") {
        if (away()) hide();
        else active.session?.atLimit?.();
      }
      return;
    }
    if (active?.id === arg) return;
    // The recording is part of this dictation now, also when it is refused below.
    if (command === "again" && held) held = { ...held, id: arg };
    // The page is never trusted: with the switch off nothing listens, whatever it asks. A trusted
    // click can arrive before the visible window becomes key.
    if (!choice.on() || away()) {
      event.reply("clawtrate:dictation", arg, { kind: "hidden" });
      return;
    }
    // The person's yes is to this one service, and it needs its key: with either missing no
    // microphone opens and nothing is sent.
    const chosen = services.dictation();
    const service = isSpeechService(chosen) ? chosen : null;
    leave();
    const waits = held?.recording;
    const again = command === "again" ? waits : undefined;
    const why =
      service && !services.has(service)
        ? { message: `Add your ${SPEECH_SERVICES[service].name} API key.`, key: true as const }
        : command === "again" && !waits
          ? { message: "The recording couldn’t be kept. Dictate it again." }
          : again && again.service !== service
            ? { message: recordingFor(again.service) }
            : service && waits && !again
              ? { message: RECORDING_KEPT }
              : null;
    if (why) {
      const kept = waits ? { kept: true as const } : {};
      event.reply("clawtrate:dictation", arg, { kind: "failed", ...why, ...kept });
      return;
    }
    const mine: NonNullable<typeof active> = { id: arg, recording: !!service };
    active = mine;
    began();
    const report = (update: Report) => {
      if (active !== mine) return;
      if (!still()) return gone();
      if (update.kind === "refused") refused = update.what;
      if (
        update.kind !== "ready" &&
        update.kind !== "level" &&
        update.kind !== "at-limit" &&
        update.kind !== "limit" &&
        update.kind !== "sending" &&
        !(update.kind === "words" && !update.final)
      ) {
        clearInterval(watch);
        active = undefined;
      }
      try {
        event.reply("clawtrate:dictation", arg, update);
      } catch {
        if (active === mine) leave();
      }
    };
    const ways = {
      report,
      keep: (recording: Recording | null) => void (held = recording && { id: arg, recording }),
    };
    // Transcribe and Try again keep the original service and audio. Each press takes the current language.
    const tag = language.chosen();
    const session = again
      ? sendRecording(again.language === tag ? again : { ...again, language: tag }, send, ways)
      : service
        ? record(start, service, tag, send, ways)
        : listen(start, report, tag);
    if (active === mine) {
      mine.session = session;
      watch = setInterval(checkWindow, 100);
    } else session.keep();
  });
  /**
   * The switch, for a page that asked before it was the app's page: the first window of a launch
   * loads while the engine starts, and its question is refused until then.
   */
  const tell = () => contents.send("clawtrate:dictate-choice", shows());
  /** Something else turns speech into text now, or nothing does: a dictation under way ends. */
  const sourceChanged = () => {
    hide();
    // One on its way to a service the person has left is called back, and waits.
    if (active && held && held.recording.service !== services.dictation()) {
      const { id } = active;
      leave();
      contents.send("clawtrate:dictation", id, { kind: "hidden" });
    }
    if (told !== undefined && choice.on() !== told) tell();
  };
  return { hide, close, tell, sourceChanged, on: () => active !== undefined };
}
