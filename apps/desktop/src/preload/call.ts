import type { CallSpeechSource, SpeechEvent, VoiceEvent, VoiceSource } from "@clawtrate/core";
import type { IpcRenderer } from "electron";
import type { CallReport } from "../main/call-listen.ts";

/** What the page is told when a sample is asked for during a call. */
const SAMPLE_IN_CALL = "The sample can’t play during a call.";

/**
 * A call's listening and voice, in the isolated world. The page never sees an IPC event. Whether
 * this Mac can hold a call is the main process's to say: this keeps its word, off until it answers.
 * The microphone first opens on a real press of Call or Call again (`pressed`); while that call is
 * on it may come back without one.
 */
export function desktopCall(
  ipc: IpcRenderer,
  pressed: () => boolean,
): { speech: CallSpeechSource; voice: VoiceSource } {
  const send = (command: string, ...args: unknown[]) =>
    ipc.send("clawtrate:call", command, ...args);
  let sequence = 0;
  let on = false;
  let hearing:
    | { id: number; report: (event: SpeechEvent) => void; paused?: (() => void) | undefined }
    | undefined;
  type Reading = {
    id: number;
    upTo: number;
    length: number;
    report: (event: VoiceEvent) => void;
  };
  /** A call's reply and Settings' sample, each on its own: one never takes the other's reports. */
  const readings: { speak?: Reading | undefined; sample?: Reading | undefined } = {};
  /** The lists of voices asked for and not yet answered. */
  const lists = new Map<number, (names: readonly string[] | null) => void>();
  let stopped: ((why: string | null) => void) | undefined;
  let offered = false;
  let asked = false;
  const changed = new Set<() => void>();
  ipc.on("clawtrate:call-offered", (_event, value: unknown) => {
    if (typeof value !== "boolean" || value === offered) return;
    offered = value;
    // A copy: a page may listen anew while it is told.
    for (const listener of [...changed]) listener();
  });
  const over = () => {
    on = false;
    hearing = undefined;
    readings.speak = undefined;
  };
  ipc.on("clawtrate:call-heard", (_event, id: number, update: CallReport) => {
    const mine = hearing;
    if (mine?.id !== id) return;
    if (update.kind === "paused") {
      const { paused } = mine;
      mine.paused = undefined;
      return paused?.();
    }
    if (update.kind === "refused" || update.kind === "failed") hearing = undefined;
    mine.report(update);
  });
  ipc.on("clawtrate:call-read", (_event, id: number, update: VoiceEvent) => {
    const as = readings.sample?.id === id ? "sample" : "speak";
    const mine = readings[as];
    if (mine?.id !== id) return;
    if (update.kind === "spoken") mine.upTo = update.upTo;
    if (update.kind === "done") mine.upTo = mine.length;
    if (update.kind === "done" || update.kind === "failed") readings[as] = undefined;
    mine.report(update);
  });
  ipc.on("clawtrate:call-voices", (_event, id: number, names: readonly string[] | null) => {
    lists.get(id)?.(names);
    lists.delete(id);
  });
  ipc.on("clawtrate:call-stopped", (_event, why: string | null) => {
    over();
    stopped?.(why);
  });
  const read =
    (command: "speak" | "sample"): VoiceSource["speak"] =>
    (text, settings, report) => {
      const mine: Reading = { id: ++sequence, upTo: 0, length: text.length, report };
      if (command === "sample" && on) {
        report({ kind: "failed", message: SAMPLE_IN_CALL });
        return { stop: () => 0 };
      }
      readings[command] = mine;
      send(command, mine.id, text, settings.voice, settings.pace);
      return {
        stop() {
          if (readings[command] === mine) {
            readings[command] = undefined;
            send("quiet", mine.id);
          }
          return mine.upTo;
        },
      };
    };
  return {
    speech: {
      listen(report) {
        // Read even during a call, so one press never counts twice.
        const press = pressed();
        if (!on && !press) {
          report({ kind: "failed", message: "The microphone didn’t start." });
          return { finish() {}, cancel() {}, pause() {}, resume() {} };
        }
        const mine: NonNullable<typeof hearing> = { id: ++sequence, report };
        hearing = mine;
        const first = !on;
        on = true;
        send(first ? "start" : "listen", mine.id);
        const cancel = () => {
          if (hearing !== mine) return;
          hearing = undefined;
          send("cancel", mine.id);
        };
        return {
          finish: cancel,
          cancel,
          pause(paused) {
            if (hearing !== mine) return;
            mine.paused = paused;
            send("pause", mine.id);
          },
          resume() {
            if (hearing !== mine) return;
            mine.paused = undefined;
            send("resume", mine.id);
          },
        };
      },
      openSettings(what) {
        if (what === "speech" || what === "microphone") send("settings", what);
      },
      over() {
        if (!on) return;
        over();
        send("over");
      },
      onStopped(listener) {
        stopped = listener;
        return () => {
          if (stopped === listener) stopped = undefined;
        };
      },
      offered: {
        on: () => offered,
        subscribe(listener) {
          changed.add(listener);
          // The first to listen asks: a page shows Call only beside a task's message box.
          if (!asked) {
            asked = true;
            send("offered");
          }
          return () => {
            changed.delete(listener);
          };
        },
      },
    },
    voice: {
      speak: read("speak"),
      sample: read("sample"),
      voices: () =>
        new Promise((resolve, reject) => {
          const id = ++sequence;
          lists.set(id, (names) =>
            names ? resolve(names) : reject(new Error("The voices couldn’t be read.")),
          );
          send("voices", id);
        }),
    },
  };
}
