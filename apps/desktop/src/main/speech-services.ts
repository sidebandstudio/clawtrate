// The speech services a person uses with an account of their own: each one's key, and which of them,
// if any, turns Dictate's recordings into text. A new key is tried once at its own service, then
// encrypted by the system's secure storage (`secret-box.ts`) into a file of its own. The page can
// hand one over and take it away; no answer, error or state here ever holds one, or any part of one.
import {
  isSpeechService,
  SPEECH_SERVICES,
  type SpeechKeyResult,
  type SpeechServiceId,
  type SpeechServices,
  type SpeechServiceUse,
  type SpeechWith,
} from "@clawtrate/core";
import type { SecretBox } from "@clawtrate/core/node";
import type { BrowserWindow, IpcMainInvokeEvent } from "electron";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { keep } from "./dictate.ts";
import type { SpeechKeyAsks } from "./speech-key-asks.ts";
import { type Carry, keyProblem, problemSentence } from "./speech-request.ts";

const SERVICES = Object.keys(SPEECH_SERVICES) as SpeechServiceId[];

/** Said in Settings. Constants, so nothing that failed can put a key in one. */
export const SERVICE_PROBLEMS = {
  notKey: "That doesn’t look like an API key.",
  noKey: "Enter your API key.",
  unread: "Couldn’t read the saved key on this Mac. Paste a new API key.",
  unkept: "Couldn’t keep the key on this Mac.",
  unsaved: "Couldn’t save the choice on this Mac.",
  unremoved: "Couldn’t remove every key from this Mac.",
} as const;

/** What the try of a new key said, where Dictate's own sentence doesn't fit. */
const KEY_TRIED = {
  refused: (name: string) => `${name} refused the key. Paste another one.`,
  /** After Dictate's own sentence of it. */
  notAllowed: (name: string) => `Check what this key may do with ${name}.`,
  unchecked: (name: string) => `The key is saved, but Clawtrate couldn’t check it with ${name}.`,
} as const;

/** With what came of the key in a word, for a bot that waits for it: none where nothing did. */
type Use = SpeechServiceUse & { result?: SpeechKeyResult };
const unused = (says: string | null): Use => ({ used: false, says });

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
 * `changed` is called after each change. `send` carries the one request that tries a new key.
 */
export function speechServices(
  folder: string,
  box: () => SecretBox | null,
  changed: () => void,
  send: Carry,
) {
  const file = join(folder, "dictate-with");
  const keyFile = (service: SpeechServiceId) => join(folder, `speech-key-${service}`);
  let dictation = readWith(file);
  // One change at a time: a key still being encrypted is never written after a Disconnect.
  let last: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(change: () => Promise<T> | T) => {
    const mine = last.then(change);
    last = mine;
    return mine;
  };
  /** Ends every try begun until now. */
  let leaving = new AbortController();
  /** What less leaves the device counts at once, even when the file stays as it was. */
  const leave = (next: "device" | "off") => {
    const kept = keep(file, next === "device" ? null : next);
    dictation = next;
    changed();
    return kept;
  };
  /** Only the main process reads a saved key, including when the person chooses it again. */
  const savedKey = async (service: SpeechServiceId): Promise<string | null> => {
    try {
      const value = await box()?.decrypt(readFileSync(keyFile(service)));
      return isKey(value) ? value : null;
    } catch {
      return null;
    }
  };
  return {
    dictation: () => dictation,
    has: (service: SpeechServiceId) => existsSync(keyFile(service)),
    key: savedKey,
    now: (): SpeechServices => ({
      dictation,
      offered: box() ? SERVICES : [],
      keys: SERVICES.filter((service) => existsSync(keyFile(service))),
    }),
    /**
     * The person's yes to `service`, kept only together with a key for it. A new key is tried first:
     * one that is refused changes nothing, and any other answer keeps it.
     */
    use: (service: unknown, key: unknown): Promise<Use> => {
      const { signal } = leaving;
      return inTurn(async () => {
        const sealer = box();
        if (!isSpeechService(service) || !sealer) return unused(SERVICE_PROBLEMS.unsaved);
        let says: string | null = null;
        let result: SpeechKeyResult = "kept";
        if (key === null) {
          if (!existsSync(keyFile(service))) return unused(SERVICE_PROBLEMS.noKey);
          const saved = await savedKey(service);
          if (signal.aborted) return unused(null);
          if (saved === null) return unused(SERVICE_PROBLEMS.unread);
        } else {
          if (!isKey(key)) return unused(SERVICE_PROBLEMS.notKey);
          try {
            if (!(await sealer.available())) return unused(SERVICE_PROBLEMS.unkept);
            if (signal.aborted) return unused(null);
            const problem = await keyProblem(service, key, signal, send);
            if (signal.aborted) return unused(null);
            const { name } = SPEECH_SERVICES[service];
            if (problem === "key") return { ...unused(KEY_TRIED.refused(name)), result: "refused" };
            if (problem === "credit") {
              says = problemSentence(service, problem);
              result = "no-credit";
            } else if (problem === "notAllowed") {
              says = `${problemSentence(service, problem)} ${KEY_TRIED.notAllowed(name)}`;
              result = "not-allowed";
            } else if (problem) {
              says = KEY_TRIED.unchecked(name);
              result = "unchecked";
            } else result = "works";
            const sealed = await sealer.encrypt(key);
            // Until it is written, leaving the sheet means the key isn't kept.
            if (signal.aborted) return unused(null);
            if (!keep(keyFile(service), sealed)) return unused(SERVICE_PROBLEMS.unkept);
          } catch {
            return unused(SERVICE_PROBLEMS.unkept);
          }
        }
        if (!keep(file, service)) return unused(SERVICE_PROBLEMS.unsaved);
        dictation = service;
        changed();
        return { used: true, says, result };
      });
    },
    /** The person left the sheet: a key not kept yet is let go, and its request ended. */
    stopUse() {
      leaving.abort();
      leaving = new AbortController();
    },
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

/** What a change answers: how things are now, and why it wasn't made whole, or what came of a yes. */
export type ServicesAnswer = { now: SpeechServices; problem: string | null; used?: boolean };

/** The page's way to `services`: only this window's own app page is answered. */
export function bindSpeechServices(
  win: BrowserWindow,
  services: SpeechServiceStore,
  stillAppPage: (event: IpcMainInvokeEvent) => () => boolean,
  asks: SpeechKeyAsks,
) {
  const contents = win.webContents;
  const now = (): SpeechServices => ({ ...services.now(), asks: asks.shown() });
  const left = () => {
    services.stopUse();
    asks.on(null);
  };
  // A page that went away has left the sheet too, one that crashed or begins to load again as well.
  contents.on("destroyed", left);
  contents.on("render-process-gone", left);
  contents.on("did-start-navigation", (details) => {
    if (details.isMainFrame && !details.isSameDocument) left();
  });
  contents.on("did-navigate", left);
  contents.ipc.handle(
    "clawtrate:speech-services",
    async (event, command: unknown, arg: unknown, key: unknown): Promise<ServicesAnswer | null> => {
      if (event.sender !== contents || !stillAppPage(event)()) return null;
      if (command === "use") {
        const { used, says, result } = await services.use(arg, key);
        if (result && isSpeechService(arg)) asks.came(arg, result);
        return { now: now(), problem: says, used };
      }
      if (command === "stop-use") services.stopUse();
      if (command === "on-asked") asks.on(arg);
      if (command === "close-asked") asks.close(arg);
      const problem =
        command === "leave"
          ? await services.leave(arg)
          : command === "disconnect"
            ? await services.disconnect()
            : null;
      return { now: now(), problem };
    },
  );
  /** For a page that asked before it was the app's page, as with Dictate's switch. */
  return { tell: () => contents.send("clawtrate:speech-services", now()) };
}
