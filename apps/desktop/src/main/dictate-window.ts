import type { SpeechAccess } from "@clawtrate/core";
import type { BrowserWindow, IpcMainEvent } from "electron";
import { listen, type Dictate, type Report, type StartHelper } from "./dictate.ts";

/** The listening belongs to this window and the document that started it. */
export function bindDictate(
  win: BrowserWindow,
  start: StartHelper,
  stillAppPage: (event: IpcMainEvent) => () => boolean,
  hidden: () => boolean,
  open: (url: string) => Promise<void>,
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
  contents.ipc.on("clawtrate:dictate", (event, command: unknown, arg: unknown) => {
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
    if (typeof arg !== "number" || !Number.isSafeInteger(arg) || arg < 1) return;
    if (command !== "listen") {
      if (active?.id !== arg) return;
      if (command === "cancel") close();
      if (command === "finish") active?.session?.finish();
      if (command === "received") active?.session?.received();
      return;
    }
    if (active?.id === arg) return;
    // A trusted click can arrive before the visible window becomes key.
    if (away()) {
      event.reply("clawtrate:dictation", arg, { kind: "hidden" });
      return;
    }
    close();
    const mine: NonNullable<typeof active> = { id: arg };
    active = mine;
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
    const session = listen(start, report);
    if (active === mine) {
      mine.session = session;
      watch = setInterval(checkWindow, 100);
    } else session.cancel();
  });
  return { hide, close };
}
