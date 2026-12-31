// The iOS host: what the engine's client and the app's screens ask of the phone, from React
// Native and Expo's native modules.

import type { KeyValueStore } from "@clawtrate/core";
import { requireNativeModule, requireNativeView, requireOptionalNativeModule } from "expo";
import { randomUUID } from "expo-crypto";
import { Directory, File, Paths } from "expo-file-system";
import {
  getIosPushNotificationServiceEnvironmentAsync,
  nativeApplicationVersion,
} from "expo-application";
import { requestCameraPermissionsAsync } from "expo-image-picker";
import {
  addNotificationResponseReceivedListener,
  clearLastNotificationResponse,
  dismissNotificationAsync,
  getDevicePushTokenAsync,
  getLastNotificationResponse,
  getPermissionsAsync,
  getPresentedNotificationsAsync,
  requestPermissionsAsync,
  scheduleNotificationAsync,
  setNotificationCategoryAsync,
  type NotificationRequest,
  type NotificationResponse,
} from "expo-notifications";
import * as SecureStore from "expo-secure-store";
import { Linking, type ViewProps } from "react-native";
import { devEngineHint, type DevEngineHint, type SimulatorCheck } from "./dev-engine.ts";
import { createEngineSessions, type EngineSessions } from "./engine-session.ts";
import { createSocketFactory, type PinnedSockets, type WebSocketConstructor } from "./socket.ts";
import { prepareScanner, type ScannerStatus } from "./scanner.ts";
import { createKeychainStore } from "./store.ts";
import type { Shortcuts } from "../shortcuts.ts";
import { READS_STORE } from "../reads-store.ts";
import { createDocumentPreviews, type DocumentPreviews, type NativePreview } from "./preview.ts";
import {
  createPickers,
  openedFile,
  type CameraCheck,
  type NativePaste,
  type PickedFile,
  type Pickers,
} from "./pickers.ts";
import {
  apnsEnvironment,
  APPROVAL_ACTIONS,
  APPROVAL_CATEGORY,
  noticeAnswerOf,
  pushSender,
  tapOf,
  type Briefs,
  type NoticeAnswers,
  type PushHost,
  type PushSystem,
  type Taps,
} from "./push.ts";
import { createSecrets, type Secrets } from "./secrets.ts";
import { widgetTap, type Widgets } from "../widgets.ts";
import { createSharing, type ShareFile, type SheetEnd, type ShareSystem } from "./share.ts";

export const SetupCodeScanner = requireNativeView<
  ViewProps & {
    onCode: (event: { nativeEvent: { count: number; value?: string } }) => void;
    onScanFailed: () => void;
  }
>("ClawtrateCamera");

export const APP_VERSION = nativeApplicationVersion ?? "0.2.0";
/** This device's name in Settings, where no engine session names it. */
export const DEVICE_NAME = "Clawtrate iPhone";

export type IosHost = {
  /** Opens a socket that checks the supplied engine key before sending a hello. */
  createWebSocket: ReturnType<typeof createSocketFactory>;
  randomId: () => string;
  /** An engine the app runs on, named only by the Simulator checks. */
  devEngine: DevEngineHint | null;
  /** The engine session this phone joined by a code, in the Keychain. */
  engineSessions: EngineSessions;
  /** Items of this device's alone in the Keychain: a joined session's unsent drafts. */
  keychain: KeyValueStore;
  /** The model's machine identifier, such as "iPhone18,3". */
  deviceModel: () => string | null;
  /** The app runs in the iOS Simulator, which shares its computer's loopback. */
  simulator: boolean;
  secrets: Secrets;
  /** Offer a file a bot handed over in the share sheet (F-115). */
  shareFile: ShareFile;
  /** iOS has adding to Photos off for the app. Asks nothing. */
  photosOff: () => boolean;
  previews: DocumentPreviews;
  /** Photos, Camera and Files for "+" (F-284). */
  pickers: Pickers;
  prepareScan: (canInspect: boolean, current: () => boolean) => Promise<ScannerStatus>;
  /** Notifications while the app is closed, in a build that names their sender (`host/push.ts`). */
  push: PushHost | null;
  widgets?: Widgets;
  widgetSample?: string | null;
  /** Notifications tapped, for the task each names (`host/push.ts`). */
  taps: Taps;
  shortcuts: Shortcuts;
  /** Files opened in Clawtrate from another app, such as a shared bot file. */
  opened: Opened;
  forgetOpened(): Promise<void>;
  /** Approvals answered from their notifications' actions (`host/push.ts`). */
  answers: NoticeAnswers;
};

/** The app's own folder in its cache for files offered to the share sheet: nothing else is in it. */
const SHARE_FOLDER = "clawtrate-share";

/** What modules/clawtrate-share gives JavaScript: the sheet for one file, settled exactly once. */
type NativeShare = {
  /** `keep`: also readies the folder they wait in, outside backups, or fails. */
  openedFiles(keep: boolean): Promise<{ id: string; uri: string }[]>;
  finishOpenedFile(id: string): Promise<void>;
  canPresentFile(): Promise<boolean>;
  share(id: string, uri: string): Promise<{ end: SheetEnd["end"]; activityType: string }>;
  cancel(id: string): Promise<void>;
  photosOff(): boolean;
};

/**
 * The share sheet over a folder of the app's own in its cache (`expo-file-system`), each file in
 * a folder of its own so two names never meet. The sheet is the app's own native module, which
 * settles every way the sheet ends (modules/clawtrate-share).
 */
function iosShareSystem(native: NativeShare): ShareSystem {
  const root = () => new Directory(Paths.cache, SHARE_FOLDER);
  return {
    newName: randomUUID,
    list: () => {
      const parent = root();
      return parent.exists ? parent.list().map((each) => each.name) : [];
    },
    write: async (folder, name, bytes) => {
      const parent = root();
      parent.create({ intermediates: true, idempotent: true });
      const file = parent.createDirectory(folder).createFile(name, null);
      await file.write(bytes);
      return file.uri;
    },
    remove: (folder) => {
      const each = new Directory(root(), folder);
      if (each.exists) each.delete();
    },
    sheet: async (id, uri) => {
      const { end, activityType } = await native.share(id, uri);
      if (end === "completed" || end === "dismissed" || end === "failed")
        return { end, activityType: activityType || null };
      return { end } as SheetEnd;
    },
    cancel: (id) => void native.cancel(id).catch(() => {}),
    later: (work) => void setTimeout(work, 2_000),
    photosOff: () => native.photosOff(),
  };
}

/** Alerts, sounds and the badge: not provisional, time-sensitive or critical (design 4.1). */
const iosPushSystem = (device: SimulatorCheck): PushSystem => ({
  permission: async () => (await getPermissionsAsync()).status,
  ask: async () =>
    (
      await requestPermissionsAsync({
        ios: { allowAlert: true, allowSound: true, allowBadge: true },
      })
    ).status,
  registration: async (token) => {
    const entitlement = await getIosPushNotificationServiceEnvironmentAsync();
    const apnsToken = token ?? String((await getDevicePushTokenAsync()).data);
    return { apnsToken, environment: apnsEnvironment(entitlement, device) };
  },
  delivered: async () =>
    (await getPresentedNotificationsAsync()).map(({ date, request }) => ({
      date,
      payload: payloadIn(request),
      dismiss: () => dismissNotificationAsync(request.identifier),
    })),
});

// A remote notification's own keys are in its trigger's payload, where `data` holds only a `body`
// key; those of a note the app posted itself are its `data`.
const payloadIn = (request: NotificationRequest | undefined) => {
  const trigger = request?.trigger;
  return trigger && "payload" in trigger ? trigger.payload : request?.content.data;
};
const answerIn = (response: NotificationResponse | null) =>
  response && noticeAnswerOf(response.actionIdentifier, payloadIn(response.notification.request));
const tapIn = (response: NotificationResponse | null) =>
  answerIn(response) ? null : tapOf(payloadIn(response?.notification.request));

const widgetsEnabled =
  process.env.EXPO_PUBLIC_CLAWTRATE_BRIEFS === "1" &&
  process.env.EXPO_PUBLIC_CLAWTRATE_WIDGETS === "1";
const widgets = widgetsEnabled
  ? requireOptionalNativeModule<Widgets & { placed(): Promise<string[]> }>("ClawtrateWidgets")
  : null;
export const widgetPreview = widgets && {
  placed: () => widgets.placed(),
  Face: requireNativeView<
    ViewProps & { json: string; size: string; points: readonly number[]; dark: boolean }
  >("ClawtrateWidgets"),
};
let tookWidget = false;
const iosTaps: Taps = {
  launched: () => {
    const response = getLastNotificationResponse();
    // An answer that launched the app is the answers' own, read after the first screen.
    if (answerIn(response)) return null;
    clearLastNotificationResponse();
    return tapIn(response);
  },
  listen: (listener) => {
    const subscription = addNotificationResponseReceivedListener((response) => {
      const tap = tapIn(response);
      if (!tap) return;
      listener(tap);
      clearLastNotificationResponse();
    });
    if (!widgetsEnabled) return () => subscription.remove();
    const take = (url: string | null | undefined) => {
      const tap = url && widgetTap(url);
      if (tap) listener(tap);
    };
    if (!tookWidget) {
      tookWidget = true;
      void Linking.getInitialURL()
        .then(take)
        .catch(() => {});
    }
    const links = Linking.addEventListener("url", ({ url }) => take(url));
    return () => {
      subscription.remove();
      links.remove();
    };
  },
};

/** Each file opened in the app, once per launch until its copy is released. */
export type Opened = (listener: (file: PickedFile) => void) => () => void;

// The scene keeps the URLs. Linking can repeat them or miss the launch, so it only signals a read.
function iosOpened(
  native: NativeShare,
  pickers: Pickers,
): Pick<IosHost, "opened" | "forgetOpened"> {
  const offered = new Map<string, PickedFile>();
  let generation = 0;
  const take = async (listener?: (file: PickedFile) => void) => {
    const at = generation;
    let files;
    try {
      files = await native.openedFiles(!!listener);
    } catch {
      // Keep the queue intact if iOS could not protect its folder.
      return;
    }
    if (listener && at !== generation) return;
    for (const { id, uri } of files) {
      const known = offered.get(id);
      if (known && listener) continue;
      const finish = () => void native.finishOpenedFile(id).then(() => offered.delete(id));
      const file = known ?? openedFile(uri, id, finish);
      if (!file) finish();
      else if (!listener) pickers.remove(file.uri);
      else {
        offered.set(id, file);
        listener(file);
      }
    }
  };
  return {
    opened(listener) {
      const subscription = Linking.addEventListener("url", () => void take(listener));
      void take(listener);
      return () => {
        generation++;
        subscription.remove();
      };
    },
    forgetOpened() {
      generation++;
      return take();
    },
  };
}

export const openedJson = (file: PickedFile) => new File(file.uri).text();

export function whenFileCanOpen(open: () => void) {
  const native = requireNativeModule<NativeShare>("ClawtrateShare");
  let stopped = false;
  let timer: ReturnType<typeof setTimeout>;
  const check = async () => {
    const ready = await native.canPresentFile();
    if (stopped) return;
    if (ready) open();
    else timer = setTimeout(check, 200);
  };
  void check();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}

const iosAnswers: NoticeAnswers = {
  launched: () => {
    const answer = answerIn(getLastNotificationResponse());
    if (answer) clearLastNotificationResponse();
    return answer;
  },
  listen: (listener) => {
    const subscription = addNotificationResponseReceivedListener((response) => {
      const answer = answerIn(response);
      if (!answer) return;
      listener(answer);
      clearLastNotificationResponse();
    });
    return () => subscription.remove();
  },
  couldNot: async ({ engineId, botId, taskId }, words) => {
    await scheduleNotificationAsync({
      content: { title: "Clawtrate", body: words, data: { engineId, botId, taskId } },
      trigger: null,
    });
  },
};

// Expo's bundler writes each `EXPO_PUBLIC_` setting the build was given into the app, where this
// exact spelling reads it.
declare const process: {
  env: {
    EXPO_PUBLIC_CLAWTRATE_PUSH_URL?: string;
    EXPO_PUBLIC_CLAWTRATE_BRIEFS?: string;
    EXPO_PUBLIC_CLAWTRATE_WIDGETS?: string;
  };
};

export function createIosHost(): IosHost {
  const accessible = SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY;
  const keychain = createKeychainStore(SecureStore, accessible);
  const secrets = createSecrets();
  const share = requireNativeModule<NativeShare>("ClawtrateShare");
  const sharing = createSharing(iosShareSystem(share));
  // What a run closed with the sheet open, or a delete that failed, left: gone before anything else.
  sharing.sweep();
  const previews = createDocumentPreviews(
    requireNativeModule<NativePreview>("ClawtratePreview"),
    randomUUID,
  );
  previews.sweep();
  // Copies an earlier launch left in the cache; those kept with a draft are elsewhere (`attached.ts`).
  const camera = requireNativeModule<CameraCheck>("ClawtrateCamera");
  const pickers = createPickers(camera, requireNativeModule<NativePaste>("ClawtratePaste"));
  pickers.sweep();
  const fetch = requireNativeModule<SimulatorCheck & PinnedSockets & { deviceModel(): string }>(
    "ClawtrateFetch",
  );
  const devEngine = devEngineHint(fetch);
  const sender = pushSender(process.env.EXPO_PUBLIC_CLAWTRATE_PUSH_URL, fetch);
  if (sender !== null)
    void setNotificationCategoryAsync(APPROVAL_CATEGORY, [...APPROVAL_ACTIONS]).catch(() => {});
  return {
    push:
      sender === null
        ? null
        : {
            sender,
            ...(widgets && { widgets }),
            system: iosPushSystem(fetch),
            briefs:
              process.env.EXPO_PUBLIC_CLAWTRATE_BRIEFS === "1"
                ? requireNativeModule<Briefs>("ClawtrateBriefs")
                : null,
            keychain,
          },
    ...(widgets && {
      widgets,
      widgetSample: devEngine && (fetch.simulatorEnvironment("CLAWTRATE_WIDGETS") ?? null),
    }),
    taps: iosTaps,
    shortcuts: requireNativeModule<Shortcuts>("ClawtrateShortcuts"),
    ...iosOpened(share, pickers),
    answers: iosAnswers,
    createWebSocket: createSocketFactory(WebSocket as unknown as WebSocketConstructor, {
      native: fetch,
      newId: randomUUID,
    }),
    randomId: randomUUID,
    devEngine,
    engineSessions: createEngineSessions(SecureStore, accessible, secrets.learn, READS_STORE),
    keychain,
    deviceModel: () => fetch.deviceModel(),
    simulator: fetch.isSimulator(),
    secrets,
    shareFile: sharing.share,
    photosOff: () => share.photosOff(),
    previews,
    pickers,
    prepareScan: (canInspect, current) =>
      prepareScanner(
        { available: () => camera.available(), requestAccess: requestCameraPermissionsAsync },
        canInspect,
        current,
      ),
  };
}
