import {
  bridgeError,
  type BridgeResultFor,
  type ClawtrateBridge,
  type ClawtrateState,
  type CrossedRefusal,
} from "@clawtrate/core";
import type { DesktopHostApi } from "../preload/index.ts";

declare global {
  interface Window {
    clawtrateHost?: DesktopHostApi;
  }
}

/** A command's answer; a refusal that names its task, or an unanswered send (`CrossedRefusal`), thrown again as one. */
function answered(value: unknown): unknown {
  const refused = (value as Partial<CrossedRefusal> | null)?.refusedFor;
  if (refused === undefined) return value;
  const { error, taskId, linkState, unanswered, taskMade, kind } = refused;
  throw bridgeError(error, taskId, linkState, unanswered, taskMade, kind);
}

/** Bridge over Electron IPC, through the API the preload script exposes. */
export async function createDesktopBridge(api: DesktopHostApi): Promise<ClawtrateBridge> {
  const hello = await api.hello();
  let state: ClawtrateState = hello.state;
  const listeners = new Set<(state: ClawtrateState) => void>();
  api.onState((next) => {
    state = next;
    for (const listener of listeners) listener(state);
  });
  return {
    desktopUpdates: api.desktopUpdates,
    info: hello.info,
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    send: async (command) => {
      answered(await api.send(command));
    },
    invoke: (command) =>
      api.send(command).then(answered) as Promise<BridgeResultFor<typeof command>>,
    attach: (file) => api.attach(file),
    save: (file) => api.save(file),
    saveHanded: (file) => api.saveHanded(file),
    openPicture: (file) => api.openPicture(file),
    pasteSetupLink: () => api.pasteSetupLink(),
    chooseFolder: () => api.chooseFolder(),
    gatewayWelcomeSeen: () => api.gatewayWelcomeSeen(),
    onChatLink: (listener) => api.onChatLink(listener),
    notifications: api.notifications,
    ...(api.haptic ? { haptic: api.haptic } : {}),
  };
}
