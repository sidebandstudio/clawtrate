import type { ChatFile } from "@clawtrate/core";
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { AccessibilityInfo, Image, Pressable, View } from "react-native";
import { readBotFile, saveBotFile } from "../bot-files.ts";
import { PREVIEW_WORDS } from "../host/preview.ts";
import { createViewer } from "../host/share.ts";
import { BOT_FILE_WORDS as W, botFileView, type BotFilePhase } from "../presentation/bot-files.ts";
import {
  documentThumbnails,
  samePreviewConnection,
  thumbnailKey,
} from "../presentation/document-previews.ts";
import { fileSize } from "../presentation/sent-files.ts";
import { useRuntime } from "../runtime.ts";
import { S, TOUCH, useTheme } from "../theme/index.ts";
import type { ShownStamp } from "../../../../packages/ui/src/stamp.ts";
import { FileIcon } from "./icons.tsx";
import { Button, Txt } from "./ui.tsx";

function BotFile({
  taskKey,
  file,
  drawnOn,
  canLoad,
  onScreen,
}: {
  taskKey: string;
  file: ChatFile;
  drawnOn: ShownStamp;
  canLoad: boolean;
  onScreen: boolean;
}) {
  const { send, client, shareFile, previews, redact } = useRuntime();
  const { c } = useTheme();
  const [phase, setPhase] = useState<BotFilePhase>({ status: "ready" });
  // A row that has left the screen reads nothing more and opens no sheet. It is marked gone in
  // the commit that removes it (a layout effect's cleanup runs then, not after paint), and that
  // reaches a share waiting to be presented at once (`host/share.ts`).
  const viewer = useRef(createViewer());
  useLayoutEffect(() => {
    if (viewer.current.gone()) viewer.current = createViewer();
    const shown = viewer.current;
    return () => shown.leave();
  }, []);
  const activePreview = useRef<ReturnType<typeof createViewer> | null>(null);
  const [previewReading, setPreviewReading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const view = botFileView(file, phase, canLoad);
  const size = file.sizeBytes === null ? "" : fileSize(file.sizeBytes);

  const { artifactId, name } = file;
  const canRead = view.action !== null;
  const key = thumbnailKey(file, taskKey, drawnOn, onScreen && canRead);
  const thumbnail = useSyncExternalStore(documentThumbnails.subscribe, () =>
    key === null ? null : documentThumbnails.get(key),
  );

  useEffect(() => {
    if (key === null || artifactId === null || documentThumbnails.get(key) !== null) return;
    let visible = true;
    const connection = client.store.get().connection;
    const source = { getState: client.store.get, subscribe: client.store.subscribe };
    const gone = () => !visible || !samePreviewConnection(connection, source.getState().connection);
    void readBotFile(send, source, drawnOn, taskKey, artifactId, gone)
      .then(async (read) => {
        if (read?.status !== "content" || gone()) return;
        const image = await previews.thumbnail(name, read.bytes);
        if (image && !gone()) documentThumbnails.put(key, image);
      })
      .catch(() => {});
    return () => {
      visible = false;
    };
  }, [key, artifactId, client, send, drawnOn, taskKey, previews, name]);

  const preview = () => {
    if (!canRead || artifactId === null || view.busy || activePreview.current) return;
    const row = viewer.current;
    const shown = createViewer();
    activePreview.current = shown;
    const stopRow = row.whenGone(shown.leave);
    const source = { getState: client.store.get, subscribe: client.store.subscribe };
    const connection = source.getState().connection;
    const stopConnection = source.subscribe((state) => {
      if (!samePreviewConnection(connection, state.connection)) shown.leave();
    });
    const fail = (message: string) => {
      if (shown.gone()) return;
      const note = redact(message);
      setPreviewError(note);
      AccessibilityInfo.announceForAccessibility(note);
    };
    setPreviewReading(true);
    setPreviewError(null);
    void readBotFile(send, source, drawnOn, taskKey, artifactId, shown.gone)
      .then(async (read) => {
        if (!read || shown.gone()) return;
        if (read.status === "too-large") {
          setPhase({ status: "too-large" });
          return fail(W.tooLarge);
        }
        if (read.status === "failed") return fail(`Couldn't open it. ${read.message}`);
        setPreviewReading(false);
        const end = await previews.open(name, read.bytes, shown);
        if (end !== "closed") fail(PREVIEW_WORDS[end]);
      })
      .catch(() => fail(PREVIEW_WORDS.failed))
      .finally(() => {
        stopRow();
        stopConnection();
        activePreview.current = null;
        if (!row.gone()) setPreviewReading(false);
      });
  };

  const save = () => {
    if (view.busy || activePreview.current) return;
    setPreviewError(null);
    const shown = viewer.current;
    const source = { getState: client.store.get, subscribe: client.store.subscribe };
    void saveBotFile(
      send,
      source,
      drawnOn,
      taskKey,
      file,
      shareFile,
      (next) => {
        if (shown.gone()) return;
        setPhase(next);
        // Each state is said as it comes, as the desktop's live region says it.
        const note = botFileView(file, next, true).note;
        if (note) AccessibilityInfo.announceForAccessibility(note);
      },
      shown,
      redact,
    );
  };

  const previewNote = previewReading ? W.reading : previewError;
  const note = (canRead ? previewNote : null) ?? view.note;
  return (
    <View
      testID="bot-file"
      style={{
        maxWidth: "86%",
        paddingVertical: 8,
        paddingHorizontal: 12,
        gap: 6,
        borderRadius: S["radius-md"],
        borderWidth: 1,
        borderColor: c.border,
        backgroundColor: c["bg-inset"],
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
        <Pressable
          testID="bot-file-info"
          accessible
          accessibilityRole={canRead ? "button" : undefined}
          accessibilityHint={canRead ? "Opens a preview" : undefined}
          accessibilityState={canRead ? { busy: previewReading } : undefined}
          disabled={!canRead || view.busy || previewReading}
          onPress={() => preview()}
          accessibilityLabel={[[file.name, size].filter(Boolean).join(", "), note]
            .filter(Boolean)
            .join(". ")}
          style={({ pressed }) => ({
            flexShrink: 1,
            justifyContent: "center",
            minHeight: TOUCH.taskRow,
            gap: 2,
            backgroundColor: pressed ? c["bg-selected"] : undefined,
          })}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            {thumbnail ? (
              <Image
                testID="bot-file-thumbnail"
                source={{ uri: thumbnail }}
                accessible={false}
                resizeMode="contain"
                style={{ width: 32, height: 32 }}
              />
            ) : (
              <View
                style={{ width: 32, height: 32, alignItems: "center", justifyContent: "center" }}
              >
                <FileIcon color={c["text-muted"]} />
              </View>
            )}
            <Txt size={S["text-sm"]} style={{ flexShrink: 1 }}>
              {file.name}
            </Txt>
            {size !== "" && (
              <Txt size={S["text-sm"]} color="text-muted">
                {size}
              </Txt>
            )}
          </View>
          {note !== null && (
            <Txt testID="bot-file-note" size={S["text-sm"]} color="text-muted">
              {note}
            </Txt>
          )}
        </Pressable>
        {view.action !== null && (
          <Button
            label={view.action === "save" ? W.save : W.tryAgain}
            spoken={view.action === "save" ? `Save ${file.name}` : `Try again to save ${file.name}`}
            hint="Opens the share sheet"
            busy={view.busy}
            disabled={previewReading}
            onPress={save}
            testID={view.action === "save" ? "bot-file-save" : "bot-file-retry"}
            // 44 points, the least a touch target takes, rather than the pill's 40.
            style={{ backgroundColor: c.bg, marginLeft: "auto", minHeight: TOUCH.taskRow }}
          />
        )}
      </View>
    </View>
  );
}

/** Each file of a bot's message, in its order, on the bot's side. */
export function BotFiles({
  taskKey,
  files,
  drawnOn,
  canLoad,
  onScreen,
}: {
  taskKey: string;
  files: readonly ChatFile[];
  /** Where the history these rows come from was read: Save reads only from that gateway. */
  drawnOn: ShownStamp;
  /** The connection can load files from the gateway (`canLoadFiles`). */
  canLoad: boolean;
  onScreen: boolean;
}) {
  return (
    <View testID="bot-files" style={{ alignSelf: "stretch", alignItems: "flex-start", gap: 6 }}>
      {files.map((file, index) => (
        <BotFile
          key={`${file.artifactId ?? "none"}:${index}`}
          taskKey={taskKey}
          file={file}
          drawnOn={drawnOn}
          canLoad={canLoad}
          onScreen={onScreen}
        />
      ))}
    </View>
  );
}
