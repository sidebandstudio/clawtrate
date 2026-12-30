// Exposes a narrow, typed IPC surface to the renderer. No Node or Electron
// objects cross the bridge.

import type {
  AppExportFile,
  AppSettingAnswer,
  AppSettingAsk,
  DesktopUpdates,
  DesktopUpdateSnapshot,
  AttachmentInfo,
  BridgeCommand,
  ChatLinkDelivery,
  GatewayStamp,
  HandedFilesSaveResult,
  HandedSaveResult,
  HapticKind,
  MacPermission,
  ClawtrateState,
  DesktopNotifications,
  DraftCopyHost,
  DraftCopyState,
  HostInfo,
  NoticeTarget,
  NotificationsSnapshot,
  OpenPictureResult,
  PageSetting,
  SaveResult,
  StatePatch,
  SpeechSource,
  CallSpeechSource,
  VoiceSource,
  WorkFilePlace,
} from "@clawtrate/core";
import { contextBridge, ipcRenderer, webFrame, type IpcRendererEvent } from "electron";
import { desktopCall } from "./call.ts";
import { desktopSpeech, dictatePress } from "./dictate.ts";
import { desktopServices } from "./speech-services.ts";
import { CHAT_UPDATES } from "../main/chat-updates.ts";
import type { MenuShortcut } from "../main/application-menu.ts";

export type DesktopHostApi = {
  desktopUpdates: DesktopUpdates;
  platform: string;
  speech?: SpeechSource;
  /** A call's listening and voice. Absent unless this launch offers calls. */
  call?: { speech: CallSpeechSource; voice: VoiceSource };
  /** The page's zoom: 2 after zooming in to 200%. */
  zoomFactor(): number;
  hello(): Promise<{ info: HostInfo; state: ClawtrateState }>;
  /** Resolves with the command's answer (see `BridgeResultFor`). */
  send(command: BridgeCommand): Promise<unknown>;
  onState(listener: (state: ClawtrateState) => void): () => void;
  onStatePatch(listener: (patch: StatePatch) => void): () => void;
  /** The number of waiting or unread tasks, for the dock or taskbar badge. */
  setBadge(count: number): void;
  /**
   * What a restart would lose, so no update installs by itself (`followUnsent`): true for files,
   * passages and recordings not yet sent, or since when words stand in a field that keeps them
   * nowhere. A Mac's only: absent on other systems.
   */
  setUnsent?(unsent: boolean | number, lost: readonly string[], entries: number): void;
  /** The page changed what it keeps in its storage, such as a draft: it goes to the disk soon. */
  storageWritten(atOnce: boolean): void;
  /** The second copy of its unsent messages (`draft-copy.ts` in packages/ui). */
  draftCopy: DraftCopyHost["draftCopy"];
  draftsAre: DraftCopyHost["draftsAre"];
  draftsChanged: DraftCopyHost["draftsChanged"];
  onDraftCopyState: DraftCopyHost["onDraftCopyState"];
  /** The page's background, `#rrggbb`, for the window to show before the page draws. */
  setBackground(color: string): void;
  /** On Windows, leave F10 with the focused computer view while it handles keys. */
  computerKeys(focused: boolean): void;
  /** Open the window's menu at a point in the page's CSS px; on Windows only, where no menu bar shows. */
  windowMenu(at: { x: number; y: number; keyboard: boolean }): void;
  /**
   * Hears each time F10, or Alt pressed and let go alone, asks for the window's menu; on Windows
   * only. The window takes those keys before the page and every frame in it does.
   */
  onWindowMenuKey(listener: () => void): () => void;
  /** Hears whether the window is in full screen, on each change and once the page loads; on Windows only. */
  onFullScreen(listener: (full: boolean) => void): () => void;
  /** Hears whether the system asks that colour never stands alone; on macOS only. */
  onDifferentiateColor(listener: (on: boolean) => void): () => void;
  /** Hand a file's bytes to the main process for a later message. */
  attach(file: { name: string; type: string; data: ArrayBuffer }): Promise<AttachmentInfo>;
  /** Save bytes the Work pane holds to a file the person chooses in the system's save dialog. */
  save(file: { name: string; data: ArrayBuffer }): Promise<SaveResult>;
  saveAppExport(file: AppExportFile): Promise<HandedSaveResult>;
  /** Save a file a bot handed over on the engine, by its ids: the main process reads its bytes. */
  saveHanded(file: {
    taskId: string;
    fileId: string;
    name: string;
    stamp: GatewayStamp;
  }): Promise<HandedSaveResult>;
  /** Save a file of a bot's folder, by where it is: the main process reads its bytes. */
  saveWorkFile(file: {
    file: WorkFilePlace;
    name: string;
    stamp: GatewayStamp;
  }): Promise<HandedSaveResult>;
  /** Save several of them into one folder the person chooses, by their ids; never over a file there. */
  saveHandedFiles(files: {
    taskId: string;
    fileIds: string[];
    stamp: GatewayStamp;
  }): Promise<HandedFilesSaveResult>;
  /** Open a picture's bytes in the system's default app for its type; the main process checks them. */
  openPicture(file: { name: string; data: ArrayBuffer }): Promise<OpenPictureResult>;
  /**
   * A setup link the clipboard holds, as the main process writes it again, or the start alone of
   * one for a newer Clawtrate; null for anything else.
   */
  pasteSetupLink(): Promise<string | null>;
  /** The folder chosen in the system's folder picker, or null when it was closed. */
  chooseFolder(): Promise<string | null>;
  /** The first launch after the move from an OpenClaw gateway is past. */
  gatewayWelcomeSeen(): Promise<void>;
  /** Each Clawtrate link the app receives, validated by the main process, once. */
  onChatLink(listener: (link: ChatLinkDelivery) => void): () => void;
  onMenuShortcut(listener: (shortcut: MenuShortcut) => void): () => void;
  /** Edit › Undo, or Cmd/Ctrl+Z: run the Undo on offer, or else `undoInPage`. */
  onMenuUndo(listener: () => void): () => void;
  /** The page's own text undo, as the system's Undo would do it. */
  undoInPage(): void;
  /** The Mac's thermal state, now and as it changes; the main process reads it from the system. */
  onThermalState(listener: (state: unknown) => void): () => void;
  /** Whether the Mac is in Low Power Mode, now and as it changes; the main process reads it. */
  onLowPower(listener: (on: unknown) => void): () => void;
  /** Hears what a bot asks of the settings this page keeps, and answers each once. */
  onAppSetting(answer: (ask: AppSettingAsk<PageSetting>) => Promise<AppSettingAnswer>): () => void;
  /** Whether macOS lets the app see and use the screen, and each one's page in System Settings. */
  macPermissions?: { read(): Promise<unknown>; open(permission: MacPermission): void };
  /**
   * System notifications: each bot's switch, quiet hours, the tasks' own settings, the system's
   * answer, and the one chosen.
   */
  notifications: DesktopNotifications;
  /** Trackpad feedback for a moment, by its kind alone. A Mac's only: absent on other systems. */
  haptic?(kind: HapticKind): void;
  /** Which task's chat is on screen, for whether somebody is at it. On a Mac and on Windows. */
  chatOnScreen?(key: string | null): void;
};

/** Take the notification the person chose, once, and hand it to the listeners there are now. */
const openListeners = new Set<(target: NoticeTarget) => void>();
function takeChosen(): void {
  void ipcRenderer.invoke("clawtrate:notifications:take").then(
    (target: NoticeTarget | null) => {
      if (!target) return;
      for (const listener of [...openListeners]) {
        try {
          listener(target);
        } catch {
          // Deliver it to the remaining listeners.
        }
      }
    },
    () => {},
  );
}

// Clawtrate links. One take at a time goes to the main process; a new subscription or an
// announced link while it is on its way asks for one more take after it, however many come.
// A link taken waits here until a listener has it, and a newer one replaces it.
const linkListeners = new Set<(link: ChatLinkDelivery) => void>();
let taking = false;
let takeAgain = false;
let waitingLink: ChatLinkDelivery | null = null;

/** Ask for the link the main process holds now, or once more after the take on its way. */
function askForLink(): void {
  if (taking) {
    takeAgain = true;
    return;
  }
  taking = true;
  ipcRenderer.invoke("clawtrate:link:take").then(
    (link: ChatLinkDelivery | null) => linkAnswered(link),
    // Nothing was taken: a link the main process holds waits there for the next ask.
    () => linkAnswered(null),
  );
}

/**
 * A take answered. When more was asked for meanwhile, the link taken waits for that take,
 * which may bring a newer one. Otherwise the waiting link goes to the listeners there are,
 * also when this take brought nothing or failed, so a link taken earlier is not left behind.
 */
function linkAnswered(link: ChatLinkDelivery | null): void {
  taking = false;
  if (link) waitingLink = link;
  if (takeAgain) {
    takeAgain = false;
    askForLink();
  } else handOverLink();
}

/**
 * Give the waiting link, once, to the listeners subscribed as this starts: one closed by an
 * earlier listener's call gets nothing, and one added by a call does not get this link.
 */
function handOverLink(): void {
  const link = waitingLink;
  if (!link || linkListeners.size === 0) return;
  waitingLink = null;
  for (const listener of [...linkListeners]) {
    if (!linkListeners.has(listener)) continue;
    try {
      listener(link);
    } catch {
      // Deliver this link to the remaining listeners.
    }
  }
}

function invokeUpdateTrack(
  channel: "clawtrate:update:check" | "clawtrate:update:track",
  track: unknown,
  ...revision: number[]
) {
  return track === "stable" || track === "nightly"
    ? ipcRenderer.invoke(channel, track, ...revision)
    : ipcRenderer.invoke(channel);
}

// Keep the stamp delivered with this page's last state, including patches that beat hello.
let origin: string | undefined;
let homeId: string | undefined;
/** A real press of Call or Call again. Both are read on every press, so neither keeps an old one. */
const callPress = () => {
  const presses = [dictatePress("call"), dictatePress("call-again")];
  return () => presses.map((pressed) => pressed()).includes(true);
};
const api: DesktopHostApi = {
  platform: process.platform,
  ...(process.platform === "darwin" && process.argv.includes("--clawtrate-dictate-ready")
    ? {
        speech: {
          ...desktopSpeech(
            ipcRenderer,
            dictatePress(),
            dictatePress("dictate-switch"),
            dictatePress("dictate-again"),
          ),
          services: desktopServices(ipcRenderer, dictatePress("speech-use")),
        },
      }
    : {}),
  ...(process.platform === "darwin" && process.argv.includes("--clawtrate-call-ready")
    ? { call: desktopCall(ipcRenderer, callPress()) }
    : {}),
  zoomFactor: () => webFrame.getZoomFactor(),
  notifications: {
    get: () => ipcRenderer.invoke("clawtrate:notifications:get"),
    setEnabled: (on) => ipcRenderer.invoke("clawtrate:notifications:enabled", on),
    setBot: (botId, on) => ipcRenderer.invoke("clawtrate:notifications:set", botId, on, homeId),
    setQuiet: (quiet) => ipcRenderer.invoke("clawtrate:notifications:quiet", quiet),
    setTask: (task, choice) => ipcRenderer.invoke("clawtrate:notifications:task", task, choice),
    setOffFor: (what, offFor) =>
      ipcRenderer.invoke("clawtrate:notifications:off-for", what, offFor, homeId),
    subscribe(listener) {
      const changed = (_event: IpcRendererEvent, snapshot: NotificationsSnapshot) =>
        listener(snapshot);
      ipcRenderer.on("clawtrate:notifications:changed", changed);
      return () => ipcRenderer.removeListener("clawtrate:notifications:changed", changed);
    },
    showing: (botId) => ipcRenderer.send("clawtrate:notifications:showing", botId),
    calling: (taskKey) => ipcRenderer.send("clawtrate:notifications:calling", taskKey),
    onOpen(listener) {
      const subscribed = (target: NoticeTarget) => listener(target);
      openListeners.add(subscribed);
      if (openListeners.size === 1) ipcRenderer.on("clawtrate:notifications:open", takeChosen);
      // The one that opened this window may be waiting.
      takeChosen();
      return () => {
        if (openListeners.delete(subscribed) && openListeners.size === 0)
          ipcRenderer.removeListener("clawtrate:notifications:open", takeChosen);
      };
    },
    onUnreached(listener) {
      const unreached = (_event: IpcRendererEvent, homeId: string) => listener(homeId);
      ipcRenderer.on("clawtrate:notifications:unreached", unreached);
      return () => ipcRenderer.removeListener("clawtrate:notifications:unreached", unreached);
    },
  },
  desktopUpdates: {
    ...(CHAT_UPDATES
      ? {
          computers: () => ipcRenderer.invoke("clawtrate:update:computers").catch(() => null),
          onComputersChanged(listener: () => void) {
            const changed = () => {
              try {
                listener();
              } catch {
                /* Keep the remaining listeners. */
              }
            };
            ipcRenderer.on("clawtrate:update:computers-changed", changed);
            return () => {
              ipcRenderer.removeListener("clawtrate:update:computers-changed", changed);
            };
          },
        }
      : {}),
    get: () => ipcRenderer.invoke("clawtrate:update:get"),
    check: (track, revision) =>
      typeof revision === "number" && Number.isSafeInteger(revision) && revision >= 0
        ? invokeUpdateTrack("clawtrate:update:check", track, revision)
        : ipcRenderer.invoke("clawtrate:update:check"),
    chooseTrack: (track) => invokeUpdateTrack("clawtrate:update:track", track),
    restart: (id, revision) =>
      typeof id === "string"
        ? ipcRenderer.invoke("clawtrate:update:restart", id, Number(revision))
        : ipcRenderer.invoke("clawtrate:update:restart"),
    download: (id) =>
      typeof id === "string"
        ? ipcRenderer.invoke("clawtrate:update:download", id)
        : ipcRenderer.invoke("clawtrate:update:download"),
    setBackgroundDownload: (on) => ipcRenderer.invoke("clawtrate:update:background", on === true),
    setIdleInstall: (on) => ipcRenderer.invoke("clawtrate:update:idle", on === true),
    moveToApplications: () => ipcRenderer.invoke("clawtrate:update:move"),
    subscribe(listener) {
      const changed = (_event: IpcRendererEvent, snapshot: DesktopUpdateSnapshot) => {
        try {
          listener(snapshot);
        } catch {
          // Deliver this revision to the remaining subscribers.
        }
      };
      ipcRenderer.on("clawtrate:update:changed", changed);
      return () => ipcRenderer.removeListener("clawtrate:update:changed", changed);
    },
  },
  async hello() {
    const reply = await ipcRenderer.invoke("clawtrate:hello");
    origin ??= reply.origin;
    homeId ??= reply.state.botHomeId;
    return { info: reply.info, state: reply.state };
  },
  send: (command) => ipcRenderer.invoke("clawtrate:command", command, origin),
  attach: (file) => ipcRenderer.invoke("clawtrate:attach", file, origin),
  save: (file) => ipcRenderer.invoke("clawtrate:save", file),
  saveAppExport: (file) => ipcRenderer.invoke("clawtrate:saveAppExport", file),
  saveHanded: (file) => ipcRenderer.invoke("clawtrate:saveHanded", file),
  saveWorkFile: (file) => ipcRenderer.invoke("clawtrate:saveWorkFile", file),
  saveHandedFiles: (files) => ipcRenderer.invoke("clawtrate:saveHandedFiles", files),
  openPicture: (file) => ipcRenderer.invoke("clawtrate:openPicture", file),
  pasteSetupLink: () => ipcRenderer.invoke("clawtrate:pasteSetupLink"),
  chooseFolder: () => ipcRenderer.invoke("clawtrate:chooseFolder"),
  gatewayWelcomeSeen: () => ipcRenderer.invoke("clawtrate:gatewayWelcomeSeen"),
  onState(listener) {
    const handler = (_event: IpcRendererEvent, state: ClawtrateState) => listener(state);
    ipcRenderer.on("clawtrate:state", handler);
    return () => ipcRenderer.removeListener("clawtrate:state", handler);
  },
  onStatePatch(listener) {
    const handler = (_event: IpcRendererEvent, patch: StatePatch, stamp: string) => {
      origin = stamp;
      homeId = patch.set?.botHomeId ?? homeId;
      listener(patch);
    };
    ipcRenderer.on("clawtrate:state-patch", handler);
    return () => ipcRenderer.removeListener("clawtrate:state-patch", handler);
  },
  setBadge: (count) => ipcRenderer.send("clawtrate:badge", count),
  storageWritten: (atOnce) => ipcRenderer.send("clawtrate:storage-written", atOnce),
  draftCopy: () => ipcRenderer.invoke("clawtrate:draft-copy"),
  draftsAre: (all) => ipcRenderer.send("clawtrate:drafts-are", all),
  draftsChanged: (changes, atOnce) => ipcRenderer.send("clawtrate:drafts-changed", changes, atOnce),
  onDraftCopyState(listener) {
    const handler = (_event: IpcRendererEvent, state: DraftCopyState) => listener(state);
    ipcRenderer.on("clawtrate:draft-copy-state", handler);
    return () => ipcRenderer.removeListener("clawtrate:draft-copy-state", handler);
  },
  setBackground: (color) => ipcRenderer.send("clawtrate:background", color),
  computerKeys: (focused) => ipcRenderer.send("clawtrate:computer-keys", focused),
  windowMenu: (at) => ipcRenderer.send("clawtrate:window-menu", at),
  onWindowMenuKey(listener) {
    const handler = () => listener();
    ipcRenderer.on("clawtrate:window-menu-key", handler);
    return () => ipcRenderer.removeListener("clawtrate:window-menu-key", handler);
  },
  onFullScreen(listener) {
    const handler = (_event: IpcRendererEvent, full: unknown) => listener(full === true);
    ipcRenderer.on("clawtrate:full-screen", handler);
    return () => ipcRenderer.removeListener("clawtrate:full-screen", handler);
  },
  onDifferentiateColor(listener) {
    const handler = (_event: IpcRendererEvent, on: unknown) => listener(on === true);
    ipcRenderer.on("clawtrate:differentiate-color", handler);
    return () => ipcRenderer.removeListener("clawtrate:differentiate-color", handler);
  },
  onMenuShortcut(listener) {
    const handler = (_event: IpcRendererEvent, shortcut: MenuShortcut) => listener(shortcut);
    ipcRenderer.on("clawtrate:shortcut", handler);
    return () => ipcRenderer.removeListener("clawtrate:shortcut", handler);
  },
  onMenuUndo(listener) {
    const handler = () => listener();
    ipcRenderer.on("clawtrate:menu-undo", handler);
    return () => ipcRenderer.removeListener("clawtrate:menu-undo", handler);
  },
  undoInPage: () => ipcRenderer.send("clawtrate:undo-in-page"),
  onThermalState(listener) {
    let live = true;
    const handler = (_event: IpcRendererEvent, state: unknown) => listener(state);
    ipcRenderer.on("clawtrate:thermal", handler);
    // The state now, then each change.
    void ipcRenderer.invoke("clawtrate:thermal:get").then((state: unknown) => {
      if (live) listener(state);
    });
    return () => {
      live = false;
      ipcRenderer.removeListener("clawtrate:thermal", handler);
    };
  },
  onLowPower(listener) {
    let live = true;
    const handler = (_event: IpcRendererEvent, on: unknown) => listener(on);
    ipcRenderer.on("clawtrate:low-power", handler);
    // The state now, then each change.
    void ipcRenderer.invoke("clawtrate:low-power:get").then((on: unknown) => {
      if (live) listener(on);
    });
    return () => {
      live = false;
      ipcRenderer.removeListener("clawtrate:low-power", handler);
    };
  },
  onAppSetting(answer) {
    const handler = (_event: IpcRendererEvent, id: number, ask: AppSettingAsk<PageSetting>) =>
      void answer(ask).then(
        (given) => ipcRenderer.send("clawtrate:app-setting:answer", id, given),
        // Whether it was changed isn't known: main says so once its wait is over.
        () => {},
      );
    ipcRenderer.on("clawtrate:app-setting", handler);
    return () => ipcRenderer.removeListener("clawtrate:app-setting", handler);
  },
  ...((process.platform === "darwin" || process.platform === "win32") && {
    chatOnScreen: (key: string | null) => ipcRenderer.send("clawtrate:chat-on-screen", key),
  }),
  // Only the kind word crosses; the main process checks it, the window and the time since the last.
  ...(process.platform === "darwin"
    ? {
        haptic: (kind: HapticKind) => ipcRenderer.send("clawtrate:haptic", kind),
        setUnsent: (unsent: boolean | number, lost: readonly string[], entries: number) =>
          ipcRenderer.send("clawtrate:unsent", unsent, lost, entries),
        macPermissions: {
          read: () => ipcRenderer.invoke("clawtrate:mac-permissions:get"),
          open: (permission: MacPermission) =>
            ipcRenderer.send("clawtrate:mac-permissions:open", permission),
        },
      }
    : {}),
  onChatLink(listener) {
    // Each subscription is its own, even for a listener given twice.
    const subscribed = (link: ChatLinkDelivery) => listener(link);
    linkListeners.add(subscribed);
    if (linkListeners.size === 1) ipcRenderer.on("clawtrate:link", askForLink);
    // The link that opened the app may be waiting, newer than any taken before: ask first.
    // Later ones are announced.
    askForLink();
    return () => {
      if (linkListeners.delete(subscribed) && linkListeners.size === 0)
        ipcRenderer.removeListener("clawtrate:link", askForLink);
    };
  },
};

contextBridge.exposeInMainWorld("clawtrateHost", api);
