import type { SpeechAccess, SpeechLanguages } from "@clawtrate/core";
import type { BrowserWindow, IpcMainEvent, PowerMonitor } from "electron";
import { listen, type Dictate, type Report, type StartHelper } from "./dictate.ts";
import type { SpeechLanguage } from "./speech-language.ts";

/** A locked or sleeping Mac hides no window, but nobody is at it: `hide` ends a dictation then too. */
export function hideWhenAway(power: Pick<PowerMonitor, "on">, hide: () => void) {
  power.on("lock-screen", hide);
  power.on("suspend", hide);
}

/**
 * The listening belongs to this window and the document that started it, and only while the
 * person's switch for Dictate is on.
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
) {
  const contents = win.webContents;
  let active: { id: number; session?: Dictate } | undefined;
  let refused: SpeechAccess | undefined;
  let watch: ReturnType<typeof setInterval> | undefined;
  const away = () => hidden() || !win.isVisible() || win.isMinimized();
  const close = () => {
    const mine = active;
    clearInterval(watch);
    active = undefined;
    refused = undefined;
    mine?.session?.cancel();
  };
  const hide = () => active?.session?.hide();
  // A covered Mac window may already have sent its visibility notice. Ordering it off
  // screen then changes isVisible() without another event. Check only while listening.
  const checkWindow = () => {
    if (away()) hide();
  };
  win.on("hide", checkWindow);
  win.on("minimize", hide);
  win.on("close", hide);
  win.on("closed", close);
  contents.on("destroyed", close);
  contents.on("render-process-gone", close);
  contents.on("did-start-navigation", (details) => {
    if (details.isMainFrame && !details.isSameDocument) close();
  });
  contents.on("did-navigate", close);
  contents.ipc.on("clawtrate:dictate", (event, command: unknown, arg: unknown, value: unknown) => {
    const still = stillAppPage(event);
    if (event.sender !== contents || !still()) return;
    if (command === "choice" || command === "switch") {
      if (command === "switch" && typeof arg === "boolean") {
        choice.set(arg);
        // Off ends a dictation at once, even one still starting, as hiding does: words stay.
        if (!choice.on()) hide();
      }
      event.reply("clawtrate:dictate-choice", choice.on());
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
    if (command !== "listen") {
      if (active?.id !== arg) return;
      if (command === "cancel") close();
      if (command === "finish") active?.session?.finish();
      if (command === "received") active?.session?.received();
      return;
    }
    if (active?.id === arg) return;
    // The page is never trusted: with the switch off nothing listens, whatever it asks. A trusted
    // click can arrive before the visible window becomes key.
    if (!choice.on() || away()) {
      event.reply("clawtrate:dictation", arg, { kind: "hidden" });
      return;
    }
    close();
    const mine: NonNullable<typeof active> = { id: arg };
    active = mine;
    began();
    const report = (update: Report) => {
      if (active !== mine) return;
      if (!still()) return close();
      if (update.kind === "refused") refused = update.what;
      if (
        update.kind !== "ready" &&
        update.kind !== "level" &&
        !(update.kind === "words" && !update.final)
      ) {
        clearInterval(watch);
        active = undefined;
      }
      try {
        event.reply("clawtrate:dictation", arg, update);
      } catch {
        if (active === mine) close();
      }
    };
    const session = listen(start, report, language.chosen());
    if (active === mine) {
      mine.session = session;
      watch = setInterval(checkWindow, 100);
    } else session.cancel();
  });
  /**
   * The switch, for a page that asked before it was the app's page: the first window of a launch
   * loads while the engine starts, and its question is refused until then.
   */
  const tell = () => contents.send("clawtrate:dictate-choice", choice.on());
  return { hide, close, tell, on: () => active !== undefined };
}
