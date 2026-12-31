// An app a bot made, live in the chat it was made in (#6634), at the version it is now. Save to
// Apps keeps it; from then on it opens there too. A message that changed it says so and leads here.

import { gatewayStamp, type ChatFile } from "@clawtrate/core";
import { useContext, useState } from "react";
import { useWindowDimensions, View } from "react-native";
import { OpenAppContext, ShowPageContext } from "../file-links.ts";
import { APPS_WORDS as W, appRights } from "../presentation/apps.ts";
import { refusalWords } from "../presentation/composer.ts";
import { useLiveFrame } from "../../../../packages/ui/src/work/live-frame.ts";
import { pageFiles } from "../../../../packages/ui/src/work/page-edits.ts";
import { useClawtrateState, useRuntime } from "../runtime.ts";
import { accessibilitySize, S, useTheme } from "../theme/index.ts";
import AppFrame from "./AppFrame.tsx";
import { AppTile } from "./AppTile.tsx";
import { Button, Txt } from "./ui.tsx";

export function AppCard({
  taskKey,
  file,
  onScreen,
}: {
  taskKey: string;
  file: ChatFile & { app: string };
  onScreen: boolean;
}) {
  const { c } = useTheme();
  const { fontScale } = useWindowDimensions();
  const large = accessibilitySize(fontScale);
  const { client, send, redact } = useRuntime();
  const state = useClawtrateState();
  const open = useContext(OpenAppContext);
  const show = useContext(ShowPageContext);
  const live = useLiveFrame(onScreen, false, true);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const app = state.apps?.find(({ id }) => id === file.app);
  const name = redact(app?.name ?? file.name.replace(/\.html?$/i, ""));
  const first = pageFiles(state.transcripts[taskKey]?.items ?? []).find(
    (each) => each.app === file.app,
  )?.artifactId;
  if (file.updates && first && first !== file.artifactId)
    return (
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 6 }}>
        <Txt size={S["text-sm"]} color="text-muted">
          {W.changedHere(name)}
        </Txt>
        {show && (
          <Button
            small
            variant="quiet"
            label={W.show}
            spoken={`Show ${name}`}
            testID="app-card-show"
            style={{ paddingHorizontal: 0 }}
            onPress={() => show(first, name)}
          />
        )}
      </View>
    );
  const save = () => {
    setSaving(true);
    setFailed(null);
    send({ type: "saveApp", appId: file.app, stamp: gatewayStamp(client.store.get().connection) })
      .catch((error: unknown) => setFailed(refusalWords(error, redact)))
      .finally(() => setSaving(false));
  };
  return (
    <View
      testID="app-card"
      style={{
        alignSelf: "stretch",
        gap: S["space-2"],
        paddingVertical: 8,
        paddingHorizontal: 12,
        borderRadius: S["radius-md"],
        borderWidth: 1,
        borderColor: c.border,
        backgroundColor: c["bg-inset"],
      }}
    >
      <View
        // Drawn anew at each text size: iOS keeps the widths of the last one.
        key={fontScale}
        testID="app-card-head"
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: S["space-2"],
          ...(large && { flexWrap: "wrap" }),
        }}
      >
        {app && <AppTile app={app} size={28} />}
        <Txt
          weight="medium"
          numberOfLines={1}
          style={{ flex: 1, ...(large && { flexBasis: "70%" }) }}
        >
          {name}
        </Txt>
        {app?.saved && open ? (
          <Button
            small
            label={W.openInApps}
            spoken={`Open ${name} in Apps`}
            testID="app-card-open"
            onPress={() => open(file.app)}
          />
        ) : (
          app &&
          !app.saved &&
          appRights(state).manage && (
            <Button
              small
              label={W.saveToApps}
              spoken={`Save ${name} to Apps`}
              busy={saving}
              testID="app-card-save"
              onPress={save}
            />
          )
        )}
      </View>
      {failed !== null && (
        <Txt testID="app-card-failed" size={S["text-sm"]} color="text-muted">
          {failed}
        </Txt>
      )}
      {app ? (
        live && (
          <View style={{ marginHorizontal: -12 }}>
            <AppFrame
              inline
              onScreen={onScreen}
              appId={app.id}
              title={name}
              version={app.version}
            />
          </View>
        )
      ) : (
        <Txt size={S["text-sm"]} color="text-muted">
          {state.apps ? W.removed : W.notConnected}
        </Txt>
      )}
    </View>
  );
}
