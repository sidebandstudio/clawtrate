import type { ConnectionState } from "@clawtrate/core";
import { useMemo } from "react";
import { FlatList, View } from "react-native";
import {
  AHEAD,
  LOADED,
  SKILLS,
  contextPreview,
  previewError,
  previewInfo,
  previewOffline,
} from "../../../../packages/ui/src/memory/context-preview.ts";
import { useKeyedRead } from "../../../../packages/ui/src/routines/read.ts";
import { profileText } from "../profile-read.ts";
import { useRuntime } from "../runtime.ts";
import { S, TOUCH, useTheme } from "../theme/index.ts";
import { NameValueRow } from "./NameValueRow.tsx";
import { Button, Txt } from "./ui.tsx";

export function ContextPreview({
  botId,
  name,
  scope,
  connection,
  where,
}: {
  botId: string;
  name: string;
  scope: string | null;
  connection: ConnectionState;
  where: string | undefined;
}) {
  const runtime = useRuntime();
  const { c } = useTheme();
  // A team can change who sees the personal part without changing the bot or reconnecting.
  const { hello, deviceId, pairingId, clientId, ownersAlone, onlyReads } = connection;
  const key =
    scope === null
      ? null
      : JSON.stringify([scope, hello, deviceId, pairingId, clientId, ownersAlone, onlyReads]);
  const [read, retry] = useKeyedRead(
    key,
    () => runtime.send({ type: "readTurnContext", botId }),
    runtime.client,
  );
  const context = read.status === "ready" ? read.value : null;
  const preview = useMemo(() => context && contextPreview(context, name), [context, name]);
  const clean = (text: string) => profileText(text, runtime.redact);
  const rows = preview
    ? [
        preview.opening,
        ...preview.parts,
        AHEAD,
        preview.note,
        ...(preview.loads.length ? [LOADED, ...preview.loads] : []),
        SKILLS,
        ...preview.skills,
      ]
    : [];
  return (
    <FlatList
      testID="profile-detail-body"
      contentContainerStyle={{
        padding: S["space-4"],
        paddingBottom: S["space-8"],
        gap: S["space-3"],
      }}
      data={rows}
      keyExtractor={(_, index) => String(index)}
      initialNumToRender={2}
      windowSize={5}
      ListHeaderComponent={
        <View style={{ gap: S["space-3"] }}>
          <Txt color="text-muted">{previewInfo(name)}</Txt>
          {scope === null ? (
            <Txt color="text-muted">{previewOffline(clean(where ?? "your computer"), name)}</Txt>
          ) : read.status === "loading" ? (
            <Txt color="text-muted" accessibilityRole="progressbar">
              Reading…
            </Txt>
          ) : read.status === "error" ? (
            <>
              <Txt accessibilityRole="alert" color="text-muted">
                {previewError(profileText(read.error, runtime.redactExcerpt))}
              </Txt>
              <Button label="Try again" onPress={retry} style={{ minHeight: TOUCH.taskRow }} />
            </>
          ) : preview && context?.placeholder ? (
            <Txt color="text-muted">
              {preview.before + clean(context.placeholder) + preview.after}
            </Txt>
          ) : null}
        </View>
      }
      renderItem={({ item }) => {
        if (typeof item === "string")
          return (
            <Txt accessibilityRole="header" size={S["text-lg"]} weight="strong">
              {item}
            </Txt>
          );
        const part = "heading" in item;
        return (
          <View
            style={{
              backgroundColor: c["bg-bubble"],
              borderRadius: S["radius-md"],
              padding: S["space-3"],
              gap: S["space-2"],
            }}
          >
            <NameValueRow
              label={part ? item.heading : clean(item.name)}
              labelProps={{ weight: "medium", accessibilityRole: part ? "header" : "text" }}
              value={part ? item.size : item.value}
            />
            {part && item.line && <Txt color="text-muted">{item.line}</Txt>}
            {part && (
              <Txt selectable>
                {profileText(
                  item.text,
                  item.line || item.text.endsWith("…") ? runtime.redactExcerpt : runtime.redact,
                ).trimEnd()}
              </Txt>
            )}
          </View>
        );
      }}
      ListFooterComponent={preview?.skillsLine ? <Txt>{preview.skillsLine}</Txt> : undefined}
    />
  );
}
