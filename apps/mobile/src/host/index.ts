// The iOS host: what `packages/core/src/host.ts` asks for, from React Native
// and Expo's native modules. The same core runs here as in Electron and Node.

import type { ClawtrateHost, WebSocketFactory } from "@clawtrate/core";
import { requireNativeModule, requireNativeView } from "expo";
import { getRandomBytes, randomUUID } from "expo-crypto";
import { Directory, Paths } from "expo-file-system";
import { getIosPushNotificationServiceEnvironmentAsync } from "expo-application";
import { requestCameraPermissionsAsync } from "expo-image-picker";
import {
  addNotificationResponseReceivedListener,
  clearLastNotificationResponse,
  getDevicePushTokenAsync,
  getLastNotificationResponse,
  getPermissionsAsync,
  requestPermissionsAsync,
  type NotificationResponse,
} from "expo-notifications";
import * as SecureStore from "expo-secure-store";
import { Settings, type ViewProps } from "react-native";
import { devEngineHint, type DevEngineHint, type SimulatorCheck } from "./dev-engine.ts";
import { createEngineSessions, type EngineSessions } from "./engine-session.ts";
import {
  approvalInstructionsFor,
  DEV_GATEWAY_URL_ARG,
  devGatewayHint,
  type DevGatewayHint,
} from "./dev-gateway.ts";
import { createHostFetch, type NativeFetch } from "./fetch.ts";
import { createSetupSocketFactory, type NativeSetupSocket } from "./setup-socket.ts";
import { createSocketFactory, type WebSocketConstructor } from "./socket.ts";
import { prepareScanner, type ScannerStatus } from "./scanner.ts";
import { createKeychainSigner } from "./signer.ts";
import { createGatewayStore, type GatewayStore } from "./gateways.ts";
import { createKeychainStore } from "./store.ts";
import { createDocumentPreviews, type DocumentPreviews, type NativePreview } from "./preview.ts";
import { createPickers, type CameraCheck, type Pickers } from "./pickers.ts";
import { pushSender, tapOf, type PushHost, type PushSystem, type Taps } from "./push.ts";
import { createSecrets, learningStore, type Secrets } from "./secrets.ts";
import { createSharing, type ShareFile, type SheetEnd, type ShareSystem } from "./share.ts";

export const SetupCodeScanner = requireNativeView<
  ViewProps & {
    onCode: (event: { nativeEvent: { count: number; value?: string } }) => void;
    onScanFailed: () => void;
  }
>("ClawtrateCamera");

export const APP_VERSION = "0.2.0";
/** The name this device gives the gateway when it pairs. */
export const DEVICE_NAME = "Clawtrate iPhone";

/**
 * A mark in the app's user defaults, which iOS deletes with the app; the
 * Keychain is not deleted with it. A saved gateway found without the mark was
 * saved by an earlier install, so the app asks before it reconnects to it.
 */
export const INSTALL_MARK = "ClawtrateInstalled";

export type IosHost = {
  host: ClawtrateHost;
  createSetupSocket: WebSocketFactory;
  gateways: GatewayStore;
  devGateway: DevGatewayHint | null;
  /**
   * Launched with a development gateway's address, as only the Simulator checks launch the app,
   * whether or not it is one `devGateway` accepts (a check's protected gateway is not loopback).
   */
  devGatewayLaunch?: true;
  /** An engine the app runs on instead of a gateway, named only by the Simulator checks. */
  devEngine: DevEngineHint | null;
  /** The engine session this phone joined by a code, in the Keychain. */
  engineSessions: EngineSessions;
  /** The model's machine identifier, such as "iPhone18,3". */
  deviceModel: () => string | null;
  /** The app runs in the iOS Simulator, which shares its computer's loopback. */
  simulator: boolean;
  secrets: Secrets;
  /** This install has run before: a saved gateway is its own choice. */
  installedBefore: boolean;
  markInstalled: () => void;
  /** Offer a file a bot handed over in the share sheet (F-115). */
  shareFile: ShareFile;
  previews: DocumentPreviews;
  /** Photos, Camera and Files for "+" (F-284). */
  pickers: Pickers;
  prepareScan: (canInspect: boolean, current: () => boolean) => Promise<ScannerStatus>;
  /** Notifications while the app is closed, in a build that names their sender (`host/push.ts`). */
  push: PushHost | null;
  /** Notifications tapped, for the task each names (`host/push.ts`). */
  taps: Taps;
};

/** The app's own folder in its cache for files offered to the share sheet: nothing else is in it. */
const SHARE_FOLDER = "clawtrate-share";

/** What modules/clawtrate-share gives JavaScript: the sheet for one file, settled exactly once. */
type NativeShare = {
  share(id: string, uri: string): Promise<{ end: SheetEnd["end"]; activityType: string }>;
  cancel(id: string): Promise<void>;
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
      if (end === "completed" || end === "dismissed")
        return { end, activityType: activityType || null };
      return { end } as SheetEnd;
    },
    cancel: (id) => void native.cancel(id).catch(() => {}),
    later: (work) => void setTimeout(work, 2_000),
  };
}

/** Alerts, sounds and the badge: not provisional, time-sensitive or critical (design 4.1). */
const iosPushSystem: PushSystem = {
  permission: async () => (await getPermissionsAsync()).status,
  ask: async () =>
    (
      await requestPermissionsAsync({
        ios: { allowAlert: true, allowSound: true, allowBadge: true },
      })
    ).status,
  registration: async () => {
    const environment = await getIosPushNotificationServiceEnvironmentAsync();
    if (environment === null) return null;
    const { data } = await getDevicePushTokenAsync();
    return { apnsToken: String(data), environment };
  },
};

// A remote notification's own keys are in its trigger's payload; `data` holds only a `body` key.
const tapIn = (response: NotificationResponse | null) => {
  const trigger = response?.notification.request.trigger;
  return tapOf(trigger && "payload" in trigger ? trigger.payload : null);
};

const iosTaps: Taps = {
  launched: () => {
    const tap = tapIn(getLastNotificationResponse());
    clearLastNotificationResponse();
    return tap;
  },
  listen: (listener) => {
    const subscription = addNotificationResponseReceivedListener((response) => {
      const tap = tapIn(response);
      if (!tap) return;
      listener(tap);
      clearLastNotificationResponse();
    });
    return () => subscription.remove();
  },
};

export function createIosHost(): IosHost {
  const accessible = SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY;
  const devGateway = devGatewayHint((key) => Settings.get(key));
  const secrets = createSecrets();
  const gateways = createGatewayStore(createKeychainStore(SecureStore, accessible));
  const sharing = createSharing(iosShareSystem(requireNativeModule<NativeShare>("ClawtrateShare")));
  // What a run closed with the sheet open, or a delete that failed, left: gone before anything else.
  sharing.sweep();
  const previews = createDocumentPreviews(
    requireNativeModule<NativePreview>("ClawtratePreview"),
    randomUUID,
  );
  previews.sweep();
  // Files chosen in an earlier launch and not sent: they don't outlast it (`attached.ts`).
  const camera = requireNativeModule<CameraCheck>("ClawtrateCamera");
  const pickers = createPickers(camera);
  pickers.sweep();
  const fetch = requireNativeModule<
    NativeFetch & NativeSetupSocket & SimulatorCheck & { deviceModel(): string }
  >("ClawtrateFetch");
  const sender = pushSender(process.env.EXPO_PUBLIC_CLAWTRATE_PUSH_URL, fetch);
  return {
    push: sender === null ? null : { sender, system: iosPushSystem },
    taps: iosTaps,
    createSetupSocket: createSetupSocketFactory(fetch),
    devGateway,
    ...(typeof Settings.get(DEV_GATEWAY_URL_ARG) === "string" && {
      devGatewayLaunch: true as const,
    }),
    devEngine: devEngineHint(fetch),
    engineSessions: createEngineSessions(SecureStore, accessible, secrets.learn),
    deviceModel: () => fetch.deviceModel(),
    simulator: fetch.isSimulator(),
    gateways,
    secrets,
    installedBefore: Settings.get(INSTALL_MARK) === "1",
    markInstalled: () => Settings.set({ [INSTALL_MARK]: "1" }),
    shareFile: sharing.share,
    previews,
    pickers,
    prepareScan: (canInspect, current) =>
      prepareScanner(
        { available: () => camera.available(), requestAccess: requestCameraPermissionsAsync },
        canInspect,
        current,
      ),
    host: {
      createWebSocket: createSocketFactory(WebSocket as unknown as WebSocketConstructor),
      storage: learningStore(gateways.storage, secrets),
      heldSecrets: secrets.held,
      // Every credential is a Keychain item of this device's alone (`accessible`).
      secureCredentials: async () => true,
      signer: createKeychainSigner(SecureStore, accessible, getRandomBytes),
      client: { displayName: DEVICE_NAME, version: APP_VERSION, platform: "ios" },
      randomId: randomUUID,
      approvalInstructions: approvalInstructionsFor(devGateway),
      fetch: createHostFetch(fetch),
      log: (level, message) => {
        // Only problems reach the console, and never a credential the gateway sent back.
        if (level === "warn" || level === "error")
          console[level](`[core] ${secrets.redact(message)}`);
      },
    },
  };
}
