import type {
  AppExportFile,
  AppSettingAnswer,
  AppSettingAsk,
  DesktopUpdates,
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
  CopiedTheme,
  DraftCopyHost,
  DraftPlaceHost,
  HostInfo,
  OpenPictureResult,
  PageSetting,
  SaveResult,
  StatePatch,
  SpeechSource,
  WorkFilePlace,
  LocalWorkRequest,
  LocalWorkResult,
  WorkJoinResult,
} from "@clawtrate/core";
import type { PageEdits } from "../page-edits.ts";
import type { MenuShortcut } from "../main/application-menu.ts";
import type { desktopCall } from "./call.ts";

export type DesktopHostApi = {
  draftPlace?: DraftPlaceHost;
  desktopUpdates: DesktopUpdates;
  platform: string;
  speech?: SpeechSource;
  /** A call's listening and voice. Absent unless this launch offers calls. */
  call?: ReturnType<typeof desktopCall>;
  /** The page's zoom: 2 after zooming in to 200%. */
  zoomFactor(): number;
  hello(): Promise<{ info: HostInfo; state: ClawtrateState }>;
  /** Resolves with the command's answer (see `BridgeResultFor`). */
  send(command: BridgeCommand): Promise<unknown>;
  onState(listener: (state: ClawtrateState) => void): () => void;
  onStatePatch(listener: (patch: StatePatch) => void): () => void;
  /** The number of waiting or unread tasks, for the dock or taskbar badge. */
  setBadge(count: number): void;
  /** Answer the Mac menu with the warning shown by Restart to Update while the page is mounted. */
  onRestartWarning?(warning: string): () => void;
  /**
   * What a restart would lose, so a quit asks and no update installs by itself (`followUnsent`):
   * true for files, passages and recordings not yet sent, or since when words stand in a field that
   * keeps them nowhere. On a Mac, Windows and Linux.
   */
  setUnsent?(
    unsent: boolean | number,
    lost: readonly string[],
    entries: number,
    edits: PageEdits,
  ): void;
  /** The page changed what it keeps in its storage, such as a draft: it goes to the disk soon. */
  storageWritten(atOnce: boolean): void;
  /** The second copy of its unsent messages and themes (`draft-copy.ts` in packages/ui). */
  draftCopy: DraftCopyHost["draftCopy"];
  draftsAre: DraftCopyHost["draftsAre"];
  draftsChanged: DraftCopyHost["draftsChanged"];
  onDraftCopyState: DraftCopyHost["onDraftCopyState"];
  /** The theme in that copy, at once: the script in the page's head paints from it (index.html). */
  copiedTheme(): CopiedTheme | null;
  /** The page's background, `#rrggbb`, for the window to show before the page draws. */
  setBackground(color: string): void;
  /** On Windows and Linux, leave F10 with the focused computer view while it handles keys. */
  computerKeys(focused: boolean): void;
  /**
   * Open the window's menu at a point in the page's CSS px; on Windows and Linux only, where no
   * menu bar shows.
   */
  windowMenu(at: { x: number; y: number; keyboard: boolean }): void;
  /**
   * Hears each time F10, or Alt pressed and let go alone, asks for the window's menu; on Windows
   * and Linux only. The window takes those keys before the page and every frame in it does.
   */
  onWindowMenuKey(listener: () => void): () => void;
  /**
   * Hears whether the window is in full screen, on each change and once the page loads; on Windows
   * and Linux only.
   */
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
  showPicture(id: string): Promise<boolean>;
  /**
   * A work invitation or a setup link the clipboard holds, as the main process writes it again, or the start alone of
   * one for a newer Clawtrate; null for anything else.
   */
  pasteSetupLink(): Promise<string | null>;
  joinWork?(text: string): Promise<WorkJoinResult>;
  localWork?(request: LocalWorkRequest): Promise<LocalWorkResult>;
  /** The folder chosen in the system's folder picker, or null when it was closed. */
  chooseFolder(): Promise<string | null>;
  /** The first launch after the move from an OpenClaw gateway is past. */
  gatewayWelcomeSeen(): Promise<void>;
  /** The local connection that offered Connect a device. */
  onConnectDevice(listener: (origin: string) => void): () => void;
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
  /** Opens Tailscale's HTTPS certificate controls in the browser. Only the host knows the URL. */
  openTailscaleCertificates?(): Promise<boolean>;
  /** Opens an https page in the browser: whether the system could. */
  openPage?(url: string): Promise<boolean>;
  /** Open the installed app on this computer. The host alone chooses its path. */
  openTailscaleApp?(): Promise<boolean>;
  /** Trackpad feedback for a moment, by its kind alone. A Mac's only: absent on other systems. */
  haptic?(kind: HapticKind): void;
  /** Which task's chat is on screen, for whether somebody is at it. On a Mac, Windows and Linux. */
  chatOnScreen?(key: string | null): void;
};
