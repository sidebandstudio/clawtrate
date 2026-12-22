// The call this window is in, held here from the press of Call until it is over: the microphone
// and the voice belong to it, and to the document that started it. A covered or minimized window
// keeps its call. Text is all that crosses to the page, and all that comes from it.
import type { SpeechAccess, VoicePlayback, VoiceSource } from "@clawtrate/core";
import type { BrowserWindow, IpcMainEvent } from "electron";
import { listenCall, type CallHearing, type StartCallHelper } from "./call-listen.ts";

export function bindCall(
  win: BrowserWindow,
  { listen, voice }: { listen: StartCallHelper; voice: VoiceSource },
  stillAppPage: (event: IpcMainEvent) => () => boolean,
  quitting: () => boolean,
  open: (url: string) => Promise<void>,
  /** Told as a call begins and ends: the Mac doesn't go to sleep by itself meanwhile. */
  awake: (on: boolean) => void,
) {
  const contents = win.webContents;
  type Call = {
    hearing?: { id: number; handle?: CallHearing } | undefined;
    reading?: { id: number; playback?: VoicePlayback } | undefined;
  };
  let call: Call | undefined;
  let refused: SpeechAccess | undefined;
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
    const mine = call;
    if (!mine) return;
    call = undefined;
    release(mine);
    hush(mine);
    awake(false);
  };
  /** End the call from here, and say why on the page: null when there is nothing to say. */
  const stop = (why: string | null) => {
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
    switch (command) {
      case "start":
      case "listen": {
        // Only the press of Call begins a call, and only it may have the system ask. Within one,
        // the microphone comes back after an unmute or a card.
        const press = command === "start";
        if (press) close();
        if (quitting() || (press ? !win.isVisible() || win.isMinimized() : !call)) {
          event.reply("clawtrate:call-heard", id, {
            kind: "failed",
            message: "The microphone didn’t start.",
          });
          return;
        }
        if (press) {
          call = {};
          refused = undefined;
          awake(true);
        }
        const mine = call!;
        release(mine);
        const hearing: NonNullable<Call["hearing"]> = { id };
        mine.hearing = hearing;
        const handle = listenCall(listen, press, (update) => {
          if (mine.hearing !== hearing) return;
          if (update.kind === "refused") refused = update.what;
          if (update.kind === "refused" || update.kind === "failed") mine.hearing = undefined;
          reply(mine, "clawtrate:call-heard", update);
        });
        if (mine.hearing === hearing) hearing.handle = handle;
        else handle.cancel();
        return;
      }
      case "cancel":
        if (call?.hearing?.id === id) release(call);
        return;
      case "pause":
      case "resume":
        if (call?.hearing?.id === id) call.hearing.handle?.[command]();
        return;
      case "speak": {
        const mine = call;
        const [text, name, pace] = rest;
        if (
          !mine ||
          typeof text !== "string" ||
          (name !== null && typeof name !== "string") ||
          typeof pace !== "number"
        )
          return;
        hush(mine);
        const reading: NonNullable<Call["reading"]> = { id };
        mine.reading = reading;
        const playback = voice.speak(text, { voice: name, pace }, (update) => {
          if (mine.reading !== reading) return;
          if (update.kind === "done" || update.kind === "failed") mine.reading = undefined;
          reply(mine, "clawtrate:call-read", update);
        });
        if (mine.reading === reading) reading.playback = playback;
        else playback.stop();
        return;
      }
      case "quiet":
        if (call?.reading?.id === id) hush(call);
    }
  });
  return { stop };
}
