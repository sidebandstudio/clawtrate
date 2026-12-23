// The call this window is in, held here from the press of Call until it is over: the microphone
// and the voice belong to it, and to the document that started it. A covered or minimized window
// keeps its call. Text is all that crosses to the page, and all that comes from it.
import type { SpeechAccess, VoicePlayback } from "@clawtrate/core";
import type { BrowserWindow, IpcMainEvent } from "electron";
import {
  listenCall,
  type CallHearing,
  type CallHeard,
  type StartCallHelper,
} from "./call-listen.ts";
import type { CallSound } from "./call-sound.ts";
import { macVoice, type MacVoice } from "./call-voice.ts";
import { check, inLanguage, NO_MICROPHONE, type StartSpeech } from "./dictate.ts";

export type Calls = { listen: StartCallHelper; voice: MacVoice };

/**
 * Whether this Mac can hold a call: it recognizes the person's language on the device and has a
 * voice. The checks make no sound and ask the system for nothing. Null keeps Call out of the window.
 * A microphone can still be plugged in later: each press looks for one. A chosen language that is
 * gone from the Mac keeps Call too: the press says so and leads to the choice.
 */
export async function callsHere(
  start: StartSpeech,
  signal: AbortSignal,
  chosen: string | null = null,
): Promise<Calls | null> {
  const [hears, voice] = await Promise.all([
    new Promise<boolean>((resolve) => {
      const stop = check(
        () => inLanguage(start, chosen)("--call-probe"),
        (why) =>
          resolve(
            why === null ||
              (why.kind === "failed" && (why.message === NO_MICROPHONE || why.language === true)),
          ),
        chosen !== null,
      );
      signal.addEventListener("abort", () => (stop(), resolve(false)), { once: true });
    }),
    macVoice(start, signal),
  ]);
  return hears && voice && !signal.aborted ? { listen: start, voice } : null;
}

/**
 * The launch's one check for calls, run the first time a window that is up asks for it. `chosen` is
 * the language the person chose, or null for the Mac's own.
 */
export function callCheck(
  start: StartSpeech,
  signal: AbortSignal,
  chosen: () => string | null = () => null,
) {
  let found: Calls | null = null;
  let checking: Promise<boolean> | undefined;
  return {
    found: () => found,
    chosen,
    ask: () =>
      (checking ??= callsHere(start, signal, chosen()).then((calls) => {
        found ??= calls;
        return found !== null;
      })),
    /** Another language was chosen: a Mac that couldn't hold a call may in it. */
    again() {
      if (!found) checking = undefined;
    },
  };
}
export type CallCheck = ReturnType<typeof callCheck>;

export function bindCall(
  win: BrowserWindow,
  calls: CallCheck,
  stillAppPage: (event: IpcMainEvent) => () => boolean,
  quitting: () => boolean,
  open: (url: string) => Promise<void>,
  /** Told as a call begins and ends: the Mac doesn't go to sleep by itself meanwhile. */
  awake: (on: boolean) => void,
  /** Whether Dictate is listening in this window: a sample would land in the person's message. */
  dictating: () => boolean,
  /** Plays one of the call's two short sounds. */
  sound: (which: CallSound) => void,
  /** Told how long the bot took to answer, for a check on a real Mac. Never any words. */
  times?: (line: string) => void,
) {
  const contents = win.webContents;
  type Call = {
    /** The language chosen at the press: it stays the call's until it is over. */
    language: string | null;
    /** Its microphone was on once: the system said yes to both, so listening again checks nothing. */
    checked?: true;
    hearing?:
      | {
          id: number;
          handle?: CallHearing;
          /** Paused by the page, so the microphone coming on begins no listening. */
          quiet?: boolean;
          /** The person finished saying something, and the pause after it hasn't held yet. */
          taken?: boolean;
        }
      | undefined;
    /** When the last word was heard, and what the wait since then is measured from. */
    word?: number;
    asked?: { at: number; sound?: number } | undefined;
    reading?: { id: number; playback?: VoicePlayback } | undefined;
  };
  let call: Call | undefined;
  let refused: SpeechAccess | undefined;
  /** The sample of a voice playing for Settings, outside any call. */
  let sample: { id: number; playback?: VoicePlayback } | undefined;
  const endSample = () => {
    const mine = sample;
    sample = undefined;
    mine?.playback?.stop();
  };
  const hush = (mine: Call) => {
    const { reading } = mine;
    mine.reading = undefined;
    reading?.playback?.stop();
  };
  const release = (mine: Call) => {
    const { hearing } = mine;
    mine.hearing = undefined;
    hearing?.handle?.cancel();
  };
  const close = () => {
    endSample();
    const mine = call;
    if (!mine) return;
    call = undefined;
    release(mine);
    hush(mine);
    awake(false);
  };
  /** End the sample from here: the page's Stop goes back to Play. */
  const stopSample = () => {
    if (sample && !contents.isDestroyed())
      contents.send("clawtrate:call-read", sample.id, { kind: "done" });
    endSample();
  };
  /** End the call from here, and say why on the page: null when there is nothing to say. */
  const stop = (why: string | null) => {
    stopSample();
    if (!call) return;
    close();
    if (!contents.isDestroyed()) contents.send("clawtrate:call-stopped", why);
  };
  win.on("closed", close);
  // A page that hangs can't hang up: the microphone and the voice don't wait for it.
  win.on("unresponsive", () => stop("Clawtrate stopped responding."));
  contents.on("destroyed", close);
  contents.on("render-process-gone", close);
  contents.on("did-start-navigation", (details) => {
    if (details.isMainFrame && !details.isSameDocument) close();
  });
  contents.on("did-navigate", close);

  contents.ipc.on("clawtrate:call", (event, command: unknown, arg: unknown, ...rest: unknown[]) => {
    const still = stillAppPage(event);
    if (event.sender !== contents || !still()) return;
    if (command === "settings") {
      if (refused && refused === arg && win.isFocused()) {
        const pane = refused === "speech" ? "Privacy_SpeechRecognition" : "Privacy_Microphone";
        void open(`x-apple.systempreferences:com.apple.preference.security?${pane}`).catch(
          () => {},
        );
      }
      return;
    }
    if (command === "over") return close();
    if (command === "offered") {
      // Asked once the page shows a task's message box, never during the first run. The check
      // waits for the window to be up, so it never holds up the start.
      const tell = () =>
        void calls.ask().then((on) => {
          if (still() && !contents.isDestroyed()) contents.send("clawtrate:call-offered", on);
        });
      if (win.isVisible()) tell();
      else win.once("show", tell);
      return;
    }
    if (typeof arg !== "number" || !Number.isSafeInteger(arg) || arg < 1) return;
    const id = arg;
    /** Reports go only to the document that asked, and only while its call is on. */
    const reply = (mine: Call, channel: string, update: unknown) => {
      if (call !== mine) return;
      if (!still()) return close();
      try {
        event.reply(channel, id, update);
      } catch {
        close();
      }
    };
    const found = calls.found();
    if (command === "voices") {
      const tell = (names: readonly string[] | null) => {
        if (still() && !contents.isDestroyed()) contents.send("clawtrate:call-voices", id, names);
      };
      if (!found) return tell(null);
      void found.voice.voices().then(tell, () => tell(null));
      return;
    }
    switch (command) {
      case "start":
      case "listen": {
        // Only the press of Call begins a call, and only it may have the system ask. Within one,
        // the microphone comes back after an unmute or a card, with no check once it was on.
        const press = command === "start";
        if (press) close();
        if (!found || quitting() || (press ? !win.isVisible() || win.isMinimized() : !call)) {
          event.reply("clawtrate:call-heard", id, {
            kind: "failed",
            message: "The microphone didn’t start.",
          });
          return;
        }
        if (press) {
          call = { language: calls.chosen() };
          refused = undefined;
          awake(true);
        }
        const mine = call!;
        release(mine);
        const hearing: NonNullable<Call["hearing"]> = { id };
        mine.hearing = hearing;
        const report = (update: CallHeard) => {
          if (mine.hearing !== hearing) return;
          if (update.kind === "ready") mine.checked = true;
          if (update.kind === "refused") refused = update.what;
          if (update.kind === "refused" || update.kind === "failed") mine.hearing = undefined;
          if (update.kind === "words" && update.text) {
            if (!update.final) mine.word = Date.now();
            else {
              hearing.taken = true;
              mine.asked = { at: mine.word ?? Date.now() };
              delete mine.word;
            }
          }
          // Only once nothing more is heard, so it is never taken for the person's words.
          if (update.kind === "paused" && hearing.taken) {
            hearing.taken = false;
            sound("taken");
            if (mine.asked) mine.asked.sound = Date.now() - mine.asked.at;
          }
          if (update.kind === "resumed" || (update.kind === "ready" && !hearing.quiet))
            sound("listening");
          if (update.kind === "resumed") return;
          reply(mine, "clawtrate:call-heard", update);
        };
        const handle = listenCall(found.listen, press, report, mine.language, mine.checked);
        if (mine.hearing === hearing) hearing.handle = handle;
        else handle.cancel();
        return;
      }
      case "cancel":
        if (call?.hearing?.id === id) release(call);
        return;
      case "pause":
      case "resume":
        if (call?.hearing?.id !== id) return;
        call.hearing.quiet = command === "pause";
        call.hearing.handle?.[command]();
        return;
      case "speak": {
        const mine = call;
        const [text, name, pace] = rest;
        if (
          !mine ||
          !found ||
          typeof text !== "string" ||
          (name !== null && typeof name !== "string") ||
          typeof pace !== "number"
        )
          return;
        hush(mine);
        const reading: NonNullable<Call["reading"]> = { id };
        mine.reading = reading;
        const playback = found.voice.speak(text, { voice: name, pace }, (update) => {
          if (mine.reading !== reading) return;
          if (mine.asked && (update.kind === "spoken" || update.kind === "done")) {
            const { at, sound: first } = mine.asked;
            mine.asked = undefined;
            times?.(
              `After the last word: first sound ${first ?? "none"} ms, first sentence ${Date.now() - at} ms`,
            );
          }
          if (update.kind === "done" || update.kind === "failed") mine.reading = undefined;
          reply(mine, "clawtrate:call-read", update);
        });
        if (mine.reading === reading) reading.playback = playback;
        else playback.stop();
        return;
      }
      case "sample": {
        const [text, name, pace] = rest;
        if (
          !found ||
          typeof text !== "string" ||
          (name !== null && typeof name !== "string") ||
          typeof pace !== "number"
        )
          return;
        endSample();
        // A sample never talks over a bot's reply, nor into a call's or Dictate's microphone. The
        // page says so before it asks; this is for one that doesn't.
        if (call || dictating() || quitting() || !win.isVisible()) {
          event.reply("clawtrate:call-read", id, {
            kind: "failed",
            message: "The sample can’t play right now.",
          });
          return;
        }
        const mine: NonNullable<typeof sample> = { id };
        sample = mine;
        const playback = found.voice.speak(text, { voice: name, pace }, (update) => {
          if (sample !== mine) return;
          if (update.kind === "done" || update.kind === "failed") sample = undefined;
          if (still() && !contents.isDestroyed()) event.reply("clawtrate:call-read", id, update);
        });
        if (sample === mine) mine.playback = playback;
        else playback.stop();
        return;
      }
      case "quiet":
        if (sample?.id === id) return endSample();
        if (call?.reading?.id === id) hush(call);
    }
  });
  /** Another language was chosen: look again whether this Mac can hold a call, and tell the page. */
  const recheck = () => {
    calls.again();
    void calls.ask().then((on) => {
      if (!contents.isDestroyed()) contents.send("clawtrate:call-offered", on);
    });
  };
  return { stop, stopSample, recheck, going: () => call !== undefined };
}
