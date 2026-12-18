import {
  applyStatePatch,
  bridgeError,
  type BridgeResultFor,
  type ClawtrateBridge,
  type ClawtrateState,
  type CrossedRefusal,
  lowPowerOf,
  thermalStateOf,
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
  let state: ClawtrateState | null = null;
  const listeners = new Set<(state: ClawtrateState) => void>();
  const pendingPatches: Parameters<Parameters<DesktopHostApi["onStatePatch"]>[0]>[0][] = [];
  const emit = (next: ClawtrateState) => {
    state = next;
    for (const listener of listeners) listener(state);
  };
  // Subscribe before calling `hello()` so no `state-patch` sent right after `hello` can be missed.
  api.onState((next) => {
    pendingPatches.length = 0;
    emit(next);
  });
  api.onStatePatch?.((patch) => {
    if (state === null) pendingPatches.push(patch);
    else emit(applyStatePatch(state, patch));
  });
  const hello = await api.hello();
  let initial = hello.state;
  for (const patch of pendingPatches) initial = applyStatePatch(initial, patch);
  pendingPatches.length = 0;
  state = initial;
  return {
    desktopUpdates: api.desktopUpdates,
    info: hello.info,
    getState: () => state!,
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
    onThermalState: (listener) => api.onThermalState((raw) => listener(thermalStateOf(raw))),
    onLowPower: (listener) => api.onLowPower((raw) => listener(lowPowerOf(raw))),
  };
}
