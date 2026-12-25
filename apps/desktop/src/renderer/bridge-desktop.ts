import {
  applyStatePatch,
  bridgeError,
  type BridgeCommand,
  type BridgeResultFor,
  type ClawtrateBridge,
  type ClawtrateState,
  type CrossedRefusal,
  lowPowerOf,
  macPermissionsOf,
  signInStartOf,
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
  const { error, taskId, linkState, unanswered, taskMade, kind, files, weekLimit } = refused;
  throw bridgeError(error, taskId, linkState, unanswered, taskMade, kind, files, weekLimit);
}

/**
 * One speculative read per window, through the same limited session as Search. The engine
 * already shares a follow for a key. A real open (including Search) takes ownership of it
 * and still goes through main, which remembers only non-preview opens.
 */
function taskPrefetch(api: DesktopHostApi, state: () => ClawtrateState) {
  const opened = new Set<string>();
  let pending: { key: string; started: boolean; visit: number } | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const forget = () => {
    clearTimeout(timer);
    pending = null;
  };
  const release = () => {
    const read = pending;
    forget();
    if (read?.started) void api.send({ type: "closeSession", key: read.key }).catch(() => {});
  };
  const prefetchTask = (key: string, delay: number) => {
    if (pending && pending.key !== key) release();
    clearTimeout(timer);
    // Re-entering the same row inherits its in-flight read, including a
    // possible refusal. Only the latest visit can schedule its release.
    const read = pending ?? { key, started: false, visit: 0 };
    const visit = ++read.visit;
    pending = read;
    const { target, gatewayId } = state().connection;
    const start = () => {
      const { connection, transcripts, tasksByBot } = state();
      if (
        read !== pending ||
        !connection.engine ||
        connection.status !== "connected" ||
        connection.saved ||
        connection.target !== target ||
        connection.gatewayId !== gatewayId ||
        opened.size > 1 ||
        opened.has(key) ||
        transcripts[key] ||
        !Object.values(tasksByBot).some((tasks) => tasks.some((task) => task.key === key))
      )
        return;
      read.started = true;
      void api
        .send({ type: "openSession", key, preview: true })
        .then(answered)
        .catch(() => {
          if (pending === read) forget();
        });
    };
    if (!read.started) {
      if (delay) timer = setTimeout(start, delay);
      else start();
    }
    return () => {
      if (pending !== read || read.visit !== visit) return;
      clearTimeout(timer);
      // Touch can leave its row before the click opens the task.
      if (read.started) timer = setTimeout(release, 1_000);
      else forget();
    };
  };
  return {
    prefetchTask,
    release,
    send(command: BridgeCommand) {
      if (command.type === "openSession") {
        opened.add(command.key);
        if (pending?.key === command.key) forget();
        else release();
      } else if (command.type === "closeSession") {
        opened.delete(command.key);
        if (pending?.key === command.key) forget();
      } else if (command.type === "createTask") release();
      return api.send(command);
    },
    switchMachine() {
      // Main has already released the old machine's sessions. Never close a key on the new one.
      forget();
      opened.clear();
    },
  };
}

/** Bridge over Electron IPC, through the API the preload script exposes. */
export async function createDesktopBridge(
  api: DesktopHostApi,
  page?: EventTarget,
): Promise<ClawtrateBridge> {
  let state: ClawtrateState | null = null;
  const tasks = taskPrefetch(api, () => state!);
  // A reload keeps the window's engine session but drops this page's timers.
  // Release its speculative read even if the pointer left a moment ago.
  page?.addEventListener("pagehide", tasks.release);
  const listeners = new Set<(state: ClawtrateState) => void>();
  const pendingPatches: Parameters<Parameters<DesktopHostApi["onStatePatch"]>[0]>[0][] = [];
  const emit = (next: ClawtrateState) => {
    if (
      state &&
      (state.botHomeId !== next.botHomeId ||
        state.connection.target !== next.connection.target ||
        (state.connection.gatewayId &&
          next.connection.gatewayId &&
          state.connection.gatewayId !== next.connection.gatewayId))
    )
      tasks.switchMachine();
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
    prefetchTask: tasks.prefetchTask,
    send: async (command) => {
      answered(await tasks.send(command));
    },
    invoke: (command) =>
      tasks.send(command).then(answered) as Promise<BridgeResultFor<typeof command>>,
    attach: (file) => api.attach(file),
    save: (file) => api.save(file),
    saveHanded: (file) => api.saveHanded(file),
    saveHandedFiles: (files) => api.saveHandedFiles(files),
    openPicture: (file) => api.openPicture(file),
    pasteSetupLink: () => api.pasteSetupLink(),
    chooseFolder: () => api.chooseFolder(),
    gatewayWelcomeSeen: () => api.gatewayWelcomeSeen(),
    onChatLink: (listener) => api.onChatLink(listener),
    notifications: api.notifications,
    ...(api.speech ? { speech: api.speech } : {}),
    ...(api.call ? { callSpeech: api.call.speech, voice: api.call.voice } : {}),
    ...(api.haptic ? { haptic: api.haptic } : {}),
    onAppSetting: (answer) => api.onAppSetting(answer),
    onThermalState: (listener) => api.onThermalState((raw) => listener(thermalStateOf(raw))),
    onLowPower: (listener) => api.onLowPower((raw) => listener(lowPowerOf(raw))),
    ...(api.macPermissions && {
      macPermissions: {
        read: async () => macPermissionsOf(await api.macPermissions!.read()),
        open: api.macPermissions.open,
      },
    }),
    // Kept on until the person turns it off: an answer that isn't false is on.
    ...(api.windowClose && {
      windowClose: {
        keepsRunning: async () => (await api.windowClose!.keepsRunning()) !== false,
        setKeepsRunning: async (on) => (await api.windowClose!.setKeepsRunning(on)) !== false,
        signIn: async () => signInStartOf(await api.windowClose!.signIn()),
      },
    }),
  };
}
