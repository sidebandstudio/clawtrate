import {
  applyStatePatch,
  bridgeError,
  CONNECTION_CHANGED,
  type BridgeCommand,
  type BridgeResultFor,
  type ClawtrateBridge,
  type ClawtrateState,
  type CrossedRefusal,
  lowPowerOf,
  macPermissionsOf,
  thermalStateOf,
} from "@clawtrate/core";
import { plainRefusal } from "../../../../packages/ui/src/refusal-words.ts";
import type { DesktopHostApi } from "../preload/host-api.ts";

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

/** What Electron puts before the words of an error the main process throws, and the error's own name. */
const OVER_IPC = /^Error invoking remote method '[^']*': (?:(\w+)(?: \[\w+\])?(?:: |$))?/;

/** Asks the main process; a refusal is thrown again in its own words and under its own name (#7251). */
const plainly =
  <Asked extends unknown[], Told>(ask: (...asked: Asked) => Promise<Told>) =>
  (...asked: Asked): Promise<Told> =>
    ask(...asked).catch((error: unknown) => {
      const before = error instanceof Error ? OVER_IPC.exec(error.message) : null;
      if (before === null) throw error;
      const told = new Error((error as Error).message.slice(before[0].length));
      if (before[1] !== undefined) told.name = before[1];
      throw told;
    });

/** How long a refused open or close waits for the window to hear of a new connection. */
const CATCH_UP_MS = 5_000;

/** What the main process holds a command to: the connection the window had when it asked. */
const originOf = ({ botHomeId, connection }: ClawtrateState) =>
  JSON.stringify([botHomeId, connection.gatewayId, connection.target, connection.hello]);

/** The engine a window's connection is to: as it said, or else the one its kept view is of. */
const engineOf = ({ connection }: ClawtrateState) =>
  connection.gatewayId ?? connection.saved?.engineId ?? null;

/** Whether `now` is `was` on a later connection: the same bot home, and no other engine there. */
const sameEngine = (was: ClawtrateState, now: ClawtrateState) => {
  const [before, after] = [engineOf(was), engineOf(now)];
  return was.botHomeId === now.botHomeId && (before === null || after === null || before === after);
};

/**
 * The main process has a new connection a moment before the window hears of it, and refuses what the
 * window still asks on the one before. `again` asks so refused once more when the window has heard,
 * once for each new connection to the same engine, while `still`.
 */
function askedAgain(state: () => ClawtrateState) {
  const looks = new Set<() => void>();
  /** Once the window's connection is another than `was`, or no news of one came. */
  const heard = (was: ClawtrateState) =>
    new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        looks.delete(look);
        resolve();
      };
      const look = () => {
        if (originOf(state()) !== originOf(was)) done();
      };
      const timer = setTimeout(done, CATCH_UP_MS);
      looks.add(look);
      look();
    });
  return {
    async again<Told>(ask: () => Promise<Told>, still: () => boolean = () => true): Promise<Told> {
      for (;;) {
        const was = state();
        try {
          return await ask();
        } catch (error) {
          if (!(error instanceof Error && error.message === CONNECTION_CHANGED)) throw error;
          await heard(was);
          const now = state();
          const moved = originOf(now) !== originOf(was) && sameEngine(was, now);
          if (!moved || !still()) throw error;
        }
      }
    },
    /** The window has heard of a change. */
    look() {
      for (const each of [...looks]) each();
    },
  };
}

/**
 * Opens and closes a task for this window, again on a new connection while it is the window's last
 * word on that task. Without it a chat shown would never be read.
 */
function taskHolds(api: DesktopHostApi, again: ReturnType<typeof askedAgain>["again"]) {
  type Hold = Extract<BridgeCommand, { type: "openSession" | "closeSession" }>;
  const last = new Map<string, Hold>();
  return {
    async send(command: Hold): Promise<unknown> {
      last.set(command.key, command);
      try {
        return await again(
          () => api.send(command),
          () => last.get(command.key) === command,
        );
      } finally {
        if (last.get(command.key) === command) last.delete(command.key);
      }
    },
  };
}

/**
 * One speculative read per window, through the same limited session as Search. The engine
 * already shares a follow for a key. A real open (including Search) takes ownership of it
 * and still goes through main, which remembers only non-preview opens.
 */
function taskPrefetch(
  api: DesktopHostApi,
  state: () => ClawtrateState,
  holds: ReturnType<typeof taskHolds>,
) {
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
        return holds.send(command);
      } else if (command.type === "closeSession") {
        opened.delete(command.key);
        if (pending?.key === command.key) forget();
        return holds.send(command);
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
  host: DesktopHostApi,
  page?: EventTarget,
): Promise<ClawtrateBridge> {
  const api: DesktopHostApi = {
    ...host,
    send: plainly(host.send),
    attach: plainly(host.attach),
    save: plainly(host.save),
    saveAppExport: plainly(host.saveAppExport),
    saveHanded: plainly(host.saveHanded),
    saveWorkFile: plainly(host.saveWorkFile),
    saveHandedFiles: plainly(host.saveHandedFiles),
    openPicture: plainly(host.openPicture),
    pasteSetupLink: plainly(host.pasteSetupLink),
    chooseFolder: plainly(host.chooseFolder),
    gatewayWelcomeSeen: plainly(host.gatewayWelcomeSeen),
  };
  let state: ClawtrateState | null = null;
  const { again, look } = askedAgain(() => state!);
  const holds = taskHolds(api, again);
  const tasks = taskPrefetch(api, () => state!, holds);
  const ask = (command: BridgeCommand) =>
    tasks.send(command).then(answered, (error: unknown) => {
      throw plainRefusal(error);
    });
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
    look();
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
      await ask(command);
    },
    invoke: (command) => ask(command) as Promise<BridgeResultFor<typeof command>>,
    // Refused for the connection alone, the file would stay on the message as one that can't go.
    // It goes again only while it is wanted, and to the very engine it was added for.
    attach: (file, wanted) => {
      const added = engineOf(state!);
      const still = () => added !== null && engineOf(state!) === added && (wanted?.() ?? true);
      return again(() => api.attach(file), still);
    },
    save: (file) => api.save(file),
    saveAppExport: (file) => api.saveAppExport(file),
    saveHanded: (file) => api.saveHanded(file),
    saveWorkFile: (file) => api.saveWorkFile(file),
    saveHandedFiles: (files) => api.saveHandedFiles(files),
    openPicture: (file) => api.openPicture(file),
    showPicture: (id) => api.showPicture(id),
    pasteSetupLink: () => api.pasteSetupLink(),
    ...(api.localWork && { localWork: plainly(api.localWork) }),
    ...(api.joinWork && { joinWork: plainly(api.joinWork) }),
    chooseFolder: () => api.chooseFolder(),
    gatewayWelcomeSeen: () => api.gatewayWelcomeSeen(),
    onConnectDevice: (listener) =>
      api.onConnectDevice((origin) => {
        if (origin === originOf(state!)) listener();
      }),
    onChatLink: (listener) => api.onChatLink(listener),
    notifications: api.notifications,
    ...(api.openTailscaleApp && { openTailscaleApp: api.openTailscaleApp }),
    ...(api.openTailscaleCertificates && {
      openTailscaleCertificates: api.openTailscaleCertificates,
    }),
    ...(api.openPage && { openPage: api.openPage }),
    ...(api.speech ? { speech: api.speech } : {}),
    ...(api.call ? { callSpeech: api.call.speech, voice: api.call.voice } : {}),
    ...(api.haptic ? { haptic: api.haptic } : {}),
    ...(api.chatOnScreen ? { chatOnScreen: api.chatOnScreen } : {}),
    onAppSetting: (answer) => api.onAppSetting(answer),
    onThermalState: (listener) => api.onThermalState((raw) => listener(thermalStateOf(raw))),
    onLowPower: (listener) => api.onLowPower((raw) => listener(lowPowerOf(raw))),
    ...(api.macPermissions && {
      macPermissions: {
        read: async () => macPermissionsOf(await api.macPermissions!.read()),
        open: api.macPermissions.open,
      },
    }),
  };
}
