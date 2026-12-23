// The speech services a person uses with an account of their own: each one's key, and which of them,
// if any, turns Dictate's recordings into text. A key is encrypted by the system's secure storage
// (`secret-box.ts`) into a file of its own. The page can hand one over and take it away; no answer,
// error or state here ever holds one, or any part of one.
import {
  isSpeechService,
  SPEECH_SERVICES,
  type SpeechServiceId,
  type SpeechServices,
  type SpeechWith,
} from "@clawtrate/core";
import type { SecretBox } from "@clawtrate/core/node";
import type { BrowserWindow, IpcMainInvokeEvent } from "electron";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { keep } from "./dictate.ts";

const SERVICES = Object.keys(SPEECH_SERVICES) as SpeechServiceId[];

/** Said in Settings. Constants, so nothing that failed can put a key in one. */
export const SERVICE_PROBLEMS = {
  notKey: "That doesn’t look like an API key.",
  noKey: "Enter your API key.",
  unkept: "Couldn’t keep the key on this Mac.",
  unsaved: "Couldn’t save the choice on this Mac.",
  unremoved: "Couldn’t remove every key from this Mac.",
} as const;

/** An API key as it goes in a header: printable, with no space in it. */
const isKey = (value: unknown): value is string =>
  typeof value === "string" && /^[\x21-\x7e]{8,512}$/.test(value);

/** The kept choice: the device, also when the file holds anything else. */
function readWith(file: string): SpeechWith {
  try {
    const kept = readFileSync(file, "utf8");
    return kept === "off" || isSpeechService(kept) ? kept : "device";
  } catch {
    return "device";
  }
}

/**
 * `box`: this launch's secure storage, or null where it uses none, and no service is offered.
 * `changed` is called after each change.
 */
export function speechServices(folder: string, box: () => SecretBox | null, changed: () => void) {
  const file = join(folder, "dictate-with");
  const keyFile = (service: SpeechServiceId) => join(folder, `speech-key-${service}`);
  let dictation = readWith(file);
  // One change at a time: a key still being encrypted is never written after a Disconnect.
  let last: Promise<unknown> = Promise.resolve();
  const inTurn = (change: () => Promise<string | null> | string | null) => {
    const mine = last.then(change);
    last = mine;
    return mine;
  };
  /** What less leaves the device counts at once, even when the file stays as it was. */
  const leave = (next: "device" | "off") => {
    const kept = keep(file, next === "device" ? null : next);
    dictation = next;
    changed();
    return kept;
  };
  return {
    dictation: () => dictation,
    has: (service: SpeechServiceId) => existsSync(keyFile(service)),
    /** For the main process's own request alone: null when it can't be read. */
    async key(service: SpeechServiceId): Promise<string | null> {
      try {
        return (await box()?.decrypt(readFileSync(keyFile(service)))) ?? null;
      } catch {
        return null;
      }
    },
    now: (): SpeechServices => ({
      dictation,
      offered: box() ? SERVICES : [],
      keys: SERVICES.filter((service) => existsSync(keyFile(service))),
    }),
    /** The person's yes to `service`, kept only together with a key for it. */
    use: (service: unknown, key: unknown) =>
      inTurn(async () => {
        const sealer = box();
        if (!isSpeechService(service) || !sealer) return SERVICE_PROBLEMS.unsaved;
        if (key === null) {
          if (!existsSync(keyFile(service))) return SERVICE_PROBLEMS.noKey;
        } else {
          if (!isKey(key)) return SERVICE_PROBLEMS.notKey;
          try {
            if (!(await sealer.available())) return SERVICE_PROBLEMS.unkept;
            if (!keep(keyFile(service), await sealer.encrypt(key))) return SERVICE_PROBLEMS.unkept;
          } catch {
            return SERVICE_PROBLEMS.unkept;
          }
        }
        if (!keep(file, service)) return SERVICE_PROBLEMS.unsaved;
        dictation = service;
        changed();
        return null;
      }),
    leave: (next: unknown) =>
      inTurn(() =>
        (next === "device" || next === "off") && leave(next) ? null : SERVICE_PROBLEMS.unsaved,
      ),
    disconnect: () =>
      inTurn(() => {
        const removed = SERVICES.map((service) => keep(keyFile(service), null));
        const kept = leave("device");
        if (removed.includes(false)) return SERVICE_PROBLEMS.unremoved;
        return kept ? null : SERVICE_PROBLEMS.unsaved;
      }),
  };
}
export type SpeechServiceStore = ReturnType<typeof speechServices>;

/** What a change answers: how things are now, and why it wasn't made whole. */
export type ServicesAnswer = { now: SpeechServices; problem: string | null };

/** The page's way to `services`: only this window's own app page is answered. */
export function bindSpeechServices(
  win: BrowserWindow,
  services: SpeechServiceStore,
  stillAppPage: (event: IpcMainInvokeEvent) => () => boolean,
) {
  const contents = win.webContents;
  contents.ipc.handle(
    "clawtrate:speech-services",
    async (event, command: unknown, arg: unknown, key: unknown): Promise<ServicesAnswer | null> => {
      if (event.sender !== contents || !stillAppPage(event)()) return null;
      const problem =
        command === "use"
          ? await services.use(arg, key)
          : command === "leave"
            ? await services.leave(arg)
            : command === "disconnect"
              ? await services.disconnect()
              : null;
      return { now: services.now(), problem };
    },
  );
  /** For a page that asked before it was the app's page, as with Dictate's switch. */
  return { tell: () => contents.send("clawtrate:speech-services", services.now()) };
}
