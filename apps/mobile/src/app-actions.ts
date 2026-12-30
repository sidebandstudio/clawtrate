// Pin, Rename and Delete on an app, the same from the list, from Home and from the app's own page.

import { APP_NAME_MAX_CHARS, gatewayStamp, type AppSummary } from "@clawtrate/core";
import { useState } from "react";
import { AccessibilityInfo, Alert } from "react-native";
import { deleteBody } from "../../../packages/ui/src/apps/words.ts";
import { APPS_WORDS as W } from "./presentation/apps.ts";
import { refusalWords } from "./presentation/composer.ts";
import { useRuntime } from "./runtime.ts";
import { useTheme } from "./theme/index.ts";

export type AppActions = {
  pin: (app: AppSummary) => void;
  rename: (app: AppSummary) => void;
  remove: (app: AppSummary) => void;
  /** Uses the design its bot proposes, or sets it aside. */
  answerDesign: (app: AppSummary, use: boolean) => void;
  /** The app deleted last, until it is back or `forget`. */
  deleted: AppSummary | null;
  undo: () => void;
  forget: () => void;
};

/** `onDeleted`: the app is gone from the engine's list, and Undo waits where the apps are listed. */
export function useAppActions(onDeleted: () => void): AppActions {
  const { client, send, redact } = useRuntime();
  const { scheme } = useTheme();
  const [deleted, setDeleted] = useState<AppSummary | null>(null);
  const say = (what: string, app: AppSummary) => (error: unknown) =>
    Alert.alert(
      W.couldNot(what, redact(app.name), refusalWords(error, redact)),
      undefined,
      undefined,
      { userInterfaceStyle: scheme },
    );
  const stamp = () => gatewayStamp(client.store.get().connection);
  return {
    pin: (app) =>
      void send({
        type: "pinApp",
        appId: app.id,
        pinned: app.pinnedAt === null,
        stamp: stamp(),
      }).catch(say(app.pinnedAt === null ? "pin" : "unpin", app)),
    rename: (app) => {
      const at = stamp();
      Alert.prompt(
        W.rename,
        undefined,
        [
          { text: W.cancel, style: "cancel" },
          {
            text: W.save,
            isPreferred: true,
            onPress: (text?: string) => {
              const name = text?.trim().slice(0, APP_NAME_MAX_CHARS);
              if (!name || name === app.name) return;
              const { id: appId, icon, tint } = app;
              void send({ type: "renameApp", appId, name, icon, tint, stamp: at }).catch(
                say("rename", app),
              );
            },
          },
        ],
        "plain-text",
        app.name,
        undefined,
        { userInterfaceStyle: scheme },
      );
    },
    remove: (app) =>
      void (async () => {
        const at = stamp();
        const { recordCount, values } = await send({ type: "readApp", appId: app.id, stamp: at });
        Alert.alert(
          W.deleteTitle(redact(app.name)),
          values ? deleteBody("page") : W.deleteBody(recordCount),
          [
            { text: W.cancel, style: "cancel" },
            {
              text: W.delete,
              style: "destructive",
              onPress: () =>
                void send({ type: "removeApp", appId: app.id, stamp: at }).then(
                  () => {
                    setDeleted(app);
                    AccessibilityInfo.announceForAccessibility(W.deleted(redact(app.name)));
                    onDeleted();
                  },
                  say("delete", app),
                ),
            },
          ],
          { userInterfaceStyle: scheme },
        );
      })().catch(say("delete", app)),
    answerDesign: (app, use) =>
      void send({
        ...(use && { proposalOnly: true as const }),
        type: use ? "useAppVersion" : "setAsideAppVersion",
        appId: app.id,
        n: app.proposed!,
        stamp: stamp(),
      }).catch(say("change", app)),
    deleted,
    undo: () => {
      if (!deleted) return;
      setDeleted(null);
      void send({ type: "restoreApp", appId: deleted.id, stamp: stamp() }).catch((error) => {
        setDeleted(deleted);
        say("bring back", deleted)(error);
      });
    },
    forget: () => setDeleted(null),
  };
}
