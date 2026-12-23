import type { SpeechEvent, SpeechLanguages, SpeechSource } from "@clawtrate/core";
import type { IpcRenderer } from "electron";
import type { Report } from "../main/dictate.ts";

// The preload is typechecked with the Node host. Only this part of the isolated page is needed.
type Click = {
  isTrusted: boolean;
  eventPhase: number;
  target: { closest?(selector: string): unknown } | null;
};
declare const window: {
  addEventListener(name: "click", handler: (event: Click) => void, capture: true): void;
};

/**
 * Consume a real press on Dictate, or on the button marked `testId` (Dictate's switch, Call, Call
 * again), once, during that click only (including keyboard activation).
 */
export function dictatePress(testId = "dictate") {
  let press: Click | undefined;
  window.addEventListener(
    "click",
    (event) => {
      press =
        event.isTrusted && event.target?.closest?.(`button[data-testid="${testId}"]`)
          ? event
          : undefined;
    },
    true,
  );
  return () => {
    const clicked = press;
    press = undefined;
    return !!clicked?.eventPhase;
  };
}

/**
 * One callback in the isolated world. The page never sees an IPC event or chooses a session. The
 * switch is the main process's: this keeps its latest word, off until it answers.
 */
export function desktopSpeech(
  ipc: IpcRenderer,
  pressed: () => boolean,
  switched: () => boolean,
): SpeechSource {
  let on = false;
  const changed = new Set<() => void>();
  ipc.on("clawtrate:dictate-choice", (_event, value: unknown) => {
    if (typeof value !== "boolean") return;
    on = value;
    // A copy: a page may listen anew while it is told.
    for (const listener of [...changed]) listener();
  });
  ipc.send("clawtrate:dictate", "choice");
  let sequence = 0;
  let active: { id: number; report: (event: SpeechEvent) => void; finishing: boolean } | undefined;
  let hidden: (() => void) | undefined;
  /** The questions about languages not yet answered. */
  const asked = new Map<number, (read: SpeechLanguages) => void>();
  ipc.on("clawtrate:dictate-languages", (_event, id: number, read: SpeechLanguages) => {
    asked.get(id)?.(read);
    asked.delete(id);
  });
  const languages = (command: "languages" | "language", value?: string | null) =>
    new Promise<SpeechLanguages>((resolve) => {
      const id = ++sequence;
      asked.set(id, resolve);
      ipc.send("clawtrate:dictate", command, id, value);
    });
  ipc.on("clawtrate:dictation", (_event, id: number, update: Report) => {
    const mine = active;
    if (!mine || mine.id !== id) return;
    const live =
      update.kind === "ready" ||
      update.kind === "level" ||
      (update.kind === "words" && !update.final);
    if (!live) active = undefined;
    if (update.kind === "hidden") return hidden?.();
    try {
      mine.report(update);
    } catch {
      if (active === mine) {
        active = undefined;
        ipc.send("clawtrate:dictate", "cancel", id);
      }
    }
    if (active === mine) ipc.send("clawtrate:dictate", "received", id);
  });
  return {
    onWindowHidden(listener) {
      hidden = listener;
      return () => {
        if (hidden === listener) hidden = undefined;
      };
    },
    listen(report) {
      if (!pressed() || (active && !active.finishing)) {
        report({ kind: "failed", message: "The microphone didn’t start." });
        return { finish() {}, cancel() {} };
      }
      const mine = { id: ++sequence, report, finishing: false };
      active = mine;
      ipc.send("clawtrate:dictate", "listen", mine.id);
      return {
        finish() {
          if (active !== mine || mine.finishing) return;
          mine.finishing = true;
          ipc.send("clawtrate:dictate", "finish", mine.id);
        },
        cancel() {
          if (active !== mine) return;
          active = undefined;
          ipc.send("clawtrate:dictate", "cancel", mine.id);
        },
      };
    },
    openSettings(what) {
      if (what === "speech" || what === "microphone")
        ipc.send("clawtrate:dictate", "settings", what);
    },
    choice: {
      on: () => on,
      set(next) {
        if (typeof next === "boolean" && switched()) ipc.send("clawtrate:dictate", "switch", next);
      },
      subscribe(listener) {
        changed.add(listener);
        return () => {
          changed.delete(listener);
        };
      },
    },
    languages: {
      read: () => languages("languages"),
      choose: (language) => languages("language", language),
    },
  };
}
