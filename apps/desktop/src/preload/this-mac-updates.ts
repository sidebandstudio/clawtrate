import type { ThisMacUpdate, ThisMacUpdateReply, ThisMacUpdates } from "@clawtrate/core";
import { ipcRenderer, type IpcRendererEvent } from "electron";

const CHANGED = "clawtrate:update:this-mac-changed";
// Null before the host has it, and for a page that isn't the app's.
const ask = (name: string, ...args: unknown[]): Promise<ThisMacUpdateReply | null> =>
  ipcRenderer.invoke(`clawtrate:update:this-mac:${name}`, ...args).catch(() => null);

/** This Mac's update with one press, offered only in a build with chat updates on. */
export const thisMac: ThisMacUpdates = {
  get: () => ipcRenderer.invoke("clawtrate:update:this-mac:get").catch(() => null),
  subscribe(listener) {
    const changed = (_event: IpcRendererEvent, now: ThisMacUpdate) => {
      try {
        listener(now);
      } catch {
        // Keep the remaining listeners.
      }
    };
    ipcRenderer.on(CHANGED, changed);
    return () => {
      ipcRenderer.removeListener(CHANGED, changed);
    };
  },
  update: (id, how) => ask("update", String(id), { now: how?.now === true }),
  stop: () => ask("stop"),
  seen: () => ask("seen"),
  openDownloadPage: async () => void (await ask("download-page")),
};
