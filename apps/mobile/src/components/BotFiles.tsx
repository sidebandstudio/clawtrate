import type { ChatFile } from "@clawtrate/core";
import {
  lazy,
  Suspense,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentRef,
} from "react";
import { AccessibilityInfo, Image, Pressable, View } from "react-native";
import type { Attachment } from "../task-files.ts";
import { readBotFile, saveBotFile } from "../bot-files.ts";
import { FileLinksContext, fileReference } from "../file-links.ts";
import { PREVIEW_WORDS } from "../host/preview.ts";
import { createViewer } from "../host/share.ts";
import {
  BOT_FILE_WORDS as W,
  botFileView,
  isInteractivePage,
  type BotFilePhase,
} from "../presentation/bot-files.ts";
import {
  documentThumbnails,
  samePreviewConnection,
  thumbnailKey,
} from "../presentation/document-previews.ts";
import { fileSize } from "../presentation/sent-files.ts";
import { stampTime } from "../../../../packages/ui/src/format.ts";
import { useRuntime } from "../runtime.ts";
import { S, TOUCH, useTheme } from "../theme/index.ts";
import type { ShownStamp } from "../../../../packages/ui/src/stamp.ts";
import { splitBotFiles, type BotAttachment } from "../transcript.ts";
import { BotPicture } from "./BotPicture.tsx";
import { FileIcon } from "./icons.tsx";
import { LookedAtPictures } from "./LookedAtPictures.tsx";
import { Button, Txt } from "./ui.tsx";

const InteractivePage = lazy(() => import("./InteractivePage.tsx"));

function BotFile({
  taskKey,
  file,
  drawnOn,
  canLoad,
  onScreen,
  fill,
  onOpen,
}: {
  taskKey: string;
  file: ChatFile;
  drawnOn: ShownStamp;
  canLoad: boolean;
  onScreen: boolean;
  fill: boolean;
  onOpen?: ((file: Attachment) => void) | undefined;
}) {
  const { send, client, shareFile, previews, redact, engine } = useRuntime();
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
  const opener = useRef<ComponentRef<typeof Pressable>>(null);
  const [previewError, setPreviewError] = useState<{ note: string; retry: boolean } | null>(null);
  const view = botFileView(file, phase, canLoad, engine);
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
    if (onOpen)
      return onOpen({
        source: "attachment",
        artifactId,
        drawnOn,
        name,
        size: file.sizeBytes,
        mimeType: file.mimeType,
        ...(file.sentAt === undefined ? {} : { sentAt: file.sentAt }),
      });
    const row = viewer.current;
    const shown = createViewer();
    activePreview.current = shown;
    const stopRow = row.whenGone(shown.leave);
    const source = { getState: client.store.get, subscribe: client.store.subscribe };
    const connection = source.getState().connection;
    const stopConnection = source.subscribe((state) => {
      if (!samePreviewConnection(connection, state.connection)) shown.leave();
    });
    const fail = (note: string, retry: boolean) => {
      if (shown.gone()) return;
      setPreviewError({ note, retry });
      AccessibilityInfo.announceForAccessibility(note);
    };
    setPreviewReading(true);
    setPreviewError(null);
    AccessibilityInfo.announceForAccessibility(W.reading);
    void readBotFile(send, source, drawnOn, taskKey, artifactId, shown.gone)
      .then(async (read) => {
        if (!read || shown.gone()) return;
        if (read.status === "too-large") {
          setPhase({ status: "too-large" });
          return fail(W.tooLarge, false);
        }
        if (read.status === "failed")
          return fail(
            read.retryable ? "Couldn't read this file." : "This file is unavailable.",
            read.retryable,
          );
        setPreviewReading(false);
        const time = file.sentAt === undefined ? null : `Sent ${stampTime(file.sentAt)}`;
        const end = await previews.open(name, read.bytes, shown, time);
        if (end !== "closed") fail(PREVIEW_WORDS[end], end !== "unsupported");
        else if (!shown.gone() && opener.current)
          AccessibilityInfo.sendAccessibilityEvent(opener.current, "focus");
      })
      .catch(() => fail(PREVIEW_WORDS.failed, true))
      .finally(() => {
        stopRow();
        stopConnection();
        activePreview.current = null;
        if (!row.gone()) setPreviewReading(false);
      });
  };

  // A link in the bot's reply to this file opens it here, by this same path (`file-links.ts`).
  const links = useContext(FileLinksContext);
  const open = useRef(preview);
  useLayoutEffect(() => {
    open.current = preview;
  });
  const gatewayId = drawnOn.gatewayId;
  useEffect(() => {
    if (!links || !engine || fill || !canRead || artifactId === null || gatewayId === null) return;
    return links.offer(fileReference(gatewayId, taskKey, artifactId), () => open.current());
  }, [links, engine, fill, canRead, artifactId, gatewayId, taskKey]);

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

  // Under a message a published page runs in place. In a list of files it stays a row.
  if (!fill && canRead && isInteractivePage(file))
    return (
      <Suspense fallback={null}>
        <InteractivePage
          taskKey={taskKey}
          file={file}
          drawnOn={drawnOn}
          onScreen={onScreen}
          onSave={save}
          saving={view.busy}
          note={view.note}
        />
      </Suspense>
    );
  const previewNote = previewReading ? W.reading : previewError?.note;
  const note = (canRead ? previewNote : null) ?? view.note;
  return (
    <View
      testID="bot-file"
      style={{
        maxWidth: fill ? undefined : "86%",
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
          ref={opener}
          testID="bot-file-info"
          accessible
          accessibilityRole={canRead ? "button" : undefined}
          accessibilityHint={canRead ? "Opens a preview" : undefined}
          accessibilityState={canRead ? { busy: previewReading } : undefined}
          disabled={!canRead || view.busy || previewReading}
          onPress={() => preview()}
          accessibilityLabel={[
            [file.name, file.updates && "Updated", size].filter(Boolean).join(", "),
            note,
          ]
            .filter(Boolean)
            .join(". ")}
          style={({ pressed }) => ({
            flexShrink: 1,
            flexGrow: fill ? 1 : 0,
            justifyContent: "center",
            minHeight: TOUCH.taskRow,
            gap: 2,
            backgroundColor: pressed ? c["bg-selected"] : undefined,
          })}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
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
            <View style={{ flexShrink: 1 }}>
              <Txt size={S["text-sm"]}>{file.name}</Txt>
              {size !== "" && (
                <Txt size={S["text-sm"]} color="text-muted">
                  {file.updates && (
                    <Txt size={S["text-sm"]} color="text-faint">
                      Updated ·{" "}
                    </Txt>
                  )}
                  {size}
                </Txt>
              )}
            </View>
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
      {canRead && previewError?.retry && (
        <Button
          label={W.tryAgain}
          spoken="Try again to open the file"
          testID="bot-file-preview-retry"
          onPress={preview}
          style={{ minHeight: TOUCH.taskRow }}
        />
      )}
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
  fill = false,
  onOpen,
}: {
  taskKey: string;
  files: readonly BotAttachment[];
  /** Where the history these rows come from was read: Save reads only from that gateway. */
  drawnOn: ShownStamp;
  /** The connection can load files from the gateway (`canLoadFiles`). */
  canLoad: boolean;
  onScreen: boolean;
  /** Each row takes the full width, as in a list of files, not under a message. */
  fill?: boolean;
  onOpen?: ((file: Attachment) => void) | undefined;
}) {
  const { shown, lookedAt } = fill ? { shown: files, lookedAt: [] } : splitBotFiles(files);
  const pictureKey = JSON.stringify([
    taskKey,
    drawnOn.target,
    drawnOn.connectedAt,
    drawnOn.gatewayId,
    canLoad,
  ]);
  return (
    <View
      testID="bot-files"
      style={{ alignSelf: "stretch", alignItems: fill ? "stretch" : "flex-start", gap: 6 }}
    >
      {shown.map((file, index) =>
        !fill && file.picture ? (
          <BotPicture
            key={`${pictureKey}:${file.artifactId}`}
            taskKey={taskKey}
            picture={file.picture}
            drawnOn={drawnOn}
            canLoad={canLoad}
            onScreen={onScreen}
          />
        ) : (
          <BotFile
            key={`${file.artifactId ?? "none"}:${index}`}
            taskKey={taskKey}
            file={file}
            drawnOn={drawnOn}
            canLoad={canLoad}
            onScreen={onScreen}
            fill={fill}
            onOpen={onOpen}
          />
        ),
      )}
      {lookedAt.length > 0 && (
        <LookedAtPictures
          key={pictureKey}
          taskKey={taskKey}
          pictures={lookedAt}
          drawnOn={drawnOn}
          canLoad={canLoad}
          onScreen={onScreen}
        />
      )}
    </View>
  );
}
