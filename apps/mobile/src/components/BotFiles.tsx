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
import { AccessibilityInfo, Image, Pressable, useWindowDimensions, View } from "react-native";
import type { Attachment } from "../task-files.ts";
import { readBotFile, saveBotFile } from "../bot-files.ts";
import { FileLinksContext, fileReference } from "../file-links.ts";
import { PREVIEW_WORDS } from "../host/preview.ts";
import { createViewer, SHARE_WORDS } from "../host/share.ts";
import {
  BOT_FILE_WORDS as W,
  botFileView,
  formatWord,
  isInteractivePage,
  type BotFilePhase,
} from "../presentation/bot-files.ts";
import {
  documentThumbnails,
  samePreviewConnection,
  thumbnailKey,
} from "../presentation/document-previews.ts";
import { attachedSize } from "../../../../packages/ui/src/file-limits.ts";
import { stampTime } from "../../../../packages/ui/src/format.ts";
import { readFailedTitle } from "../../../../packages/ui/src/bots/knowledge-words.ts";
import { watchMachine } from "../engine.ts";
import { useRuntime } from "../runtime.ts";
import { accessibilitySize, S, TOUCH, useTheme } from "../theme/index.ts";
import type { ShownStamp } from "../../../../packages/ui/src/stamp.ts";
import type { BotAttachment } from "../transcript.ts";
import { BotPicture } from "./BotPicture.tsx";
import { FileIcon } from "./icons.tsx";
import { Button, PhoneSettings, Txt } from "./ui.tsx";

const InteractivePage = lazy(() => import("./InteractivePage.tsx"));

/** A file's thumbnail, read once it is on screen and can be read; null until then. */
function useThumbnail(file: ChatFile, taskKey: string, drawnOn: ShownStamp, visible: boolean) {
  const { send, client, previews } = useRuntime();
  const { artifactId, name } = file;
  const key = thumbnailKey(file, taskKey, drawnOn, visible);
  const thumbnail = useSyncExternalStore(documentThumbnails.subscribe, () =>
    key === null ? null : documentThumbnails.get(key),
  );

  useEffect(() => {
    if (key === null || artifactId === null || documentThumbnails.get(key) !== null) return;
    const row = createViewer();
    const connection = client.store.get().connection;
    const source = { getState: client.store.get, subscribe: watchMachine(client.store) };
    const gone = () =>
      row.gone() || !samePreviewConnection(connection, source.getState().connection);
    void readBotFile(send, source, drawnOn, taskKey, artifactId, gone)
      .then(async (read) => {
        if (read?.status !== "content" || gone()) return;
        const image = await previews.thumbnail(name, read.bytes, row);
        if (image && !gone()) documentThumbnails.put(key, image);
      })
      .catch(() => {});
    return row.leave;
  }, [key, artifactId, client, send, drawnOn, taskKey, previews, name]);
  return thumbnail;
}

/**
 * Opening a row's files: beside the chat when `onOpen` is given, else read through core and shown
 * in the native preview, saying why when it can't be.
 */
function usePreview(
  taskKey: string,
  drawnOn: ShownStamp,
  onOpen: ((file: Attachment) => void) | undefined,
) {
  const { send, client, previews, redact } = useRuntime();
  // A row that has left the screen reads nothing more and opens no sheet. It is marked gone in
  // the commit that removes it (a layout effect's cleanup runs then, not after paint), and that
  // reaches a share waiting to be presented at once (`host/share.ts`).
  const viewer = useRef(createViewer());
  useLayoutEffect(() => {
    if (viewer.current.gone()) viewer.current = createViewer();
    const shown = viewer.current;
    return () => shown.leave();
  }, []);
  const active = useRef<ReturnType<typeof createViewer> | null>(null);
  const [reading, setReading] = useState(false);
  const opener = useRef<ComponentRef<typeof Pressable>>(null);
  const [error, setError] = useState<{ note: string; retry: boolean } | null>(null);

  const open = (
    file: ChatFile,
    options?: {
      onTooLarge?: () => void;
      focusOnClose?: () => ComponentRef<typeof Pressable> | undefined;
    },
  ) => {
    const { artifactId, name } = file;
    if (artifactId === null || active.current) return;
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
    active.current = shown;
    const stopRow = row.whenGone(shown.leave);
    const source = { getState: client.store.get, subscribe: watchMachine(client.store) };
    const connection = source.getState().connection;
    const stopConnection = source.subscribe((state) => {
      if (!samePreviewConnection(connection, state.connection)) shown.leave();
    });
    const fail = (note: string, retry: boolean) => {
      if (shown.gone()) return;
      setError({ note, retry });
      AccessibilityInfo.announceForAccessibility(note);
    };
    setReading(true);
    setError(null);
    AccessibilityInfo.announceForAccessibility(W.reading);
    void readBotFile(send, source, drawnOn, taskKey, artifactId, shown.gone)
      .then(async (read) => {
        if (!read || shown.gone()) return;
        if (read.status === "too-large") {
          options?.onTooLarge?.();
          return fail(W.tooLarge, false);
        }
        if (read.status === "failed")
          return fail(redact(`${readFailedTitle(name)} ${read.message}`), read.retryable);
        setReading(false);
        const time = file.sentAt === undefined ? null : `Sent ${stampTime(file.sentAt)}`;
        const end = await previews.open(name, read.bytes, shown, time);
        if (end !== "closed") fail(PREVIEW_WORDS[end], end !== "unsupported");
        else if (!shown.gone()) {
          const target = options?.focusOnClose?.() ?? opener.current;
          if (target) AccessibilityInfo.sendAccessibilityEvent(target, "focus");
        }
      })
      .catch(() => fail(PREVIEW_WORDS.failed, true))
      .finally(() => {
        stopRow();
        stopConnection();
        active.current = null;
        if (!row.gone()) setReading(false);
      });
  };
  return { viewer, active, reading, opener, error, setError, open };
}

export function BotFile({
  taskKey,
  file,
  place,
  drawnOn,
  canLoad,
  onScreen,
  fill,
  onOpen,
}: {
  taskKey: string;
  file: ChatFile;
  place?: string | undefined;
  drawnOn: ShownStamp;
  canLoad: boolean;
  onScreen: boolean;
  fill: boolean;
  onOpen?: ((file: Attachment) => void) | undefined;
}) {
  const { send, client, shareFile, photosOff, redact, engine } = useRuntime();
  const { c } = useTheme();
  const { fontScale } = useWindowDimensions();
  const stack = accessibilitySize(fontScale);
  const [phase, setPhase] = useState<BotFilePhase>({ status: "ready" });
  const {
    viewer,
    active: activePreview,
    reading: previewReading,
    opener,
    error: previewError,
    setError: setPreviewError,
    open: openFile,
  } = usePreview(taskKey, drawnOn, onOpen);
  const view = botFileView(file, phase, canLoad, engine);
  const size = file.sizeBytes === null ? "" : attachedSize(file.sizeBytes);
  const detail = [place, size].filter(Boolean).join(" · ");
  const name = [file.name, place].filter(Boolean).join(", ");

  const { artifactId } = file;
  const canRead = view.action !== null;
  const thumbnail = useThumbnail(file, taskKey, drawnOn, onScreen && canRead);

  const preview = () => {
    if (canRead && !view.busy)
      openFile(file, { onTooLarge: () => setPhase({ status: "too-large" }) });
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

  // A page saves the version drawn in its place, which may be a later one.
  const save = (saved: ChatFile = file) => {
    if (view.busy || activePreview.current) return;
    setPreviewError(null);
    const shown = viewer.current;
    const source = { getState: client.store.get, subscribe: watchMachine(client.store) };
    void saveBotFile(
      send,
      source,
      drawnOn,
      taskKey,
      saved,
      shareFile,
      (next) => {
        if (shown.gone()) return;
        setPhase(next);
        // Each state is said as it comes, as the desktop's live region says it.
        const note = botFileView(saved, next, true).note;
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
        // Without a width of its own, a long name wraps past the edge at the largest text sizes.
        width: stack && !fill ? "86%" : undefined,
        paddingVertical: 8,
        paddingHorizontal: 12,
        gap: 6,
        borderRadius: S["radius-md"],
        borderWidth: 1,
        borderColor: c.border,
        backgroundColor: c["bg-inset"],
      }}
    >
      <View
        // iOS keeps the old widths when the text size changes.
        key={fontScale}
        testID="bot-file-row"
        style={{
          flexDirection: stack ? "column" : "row",
          alignItems: stack ? "flex-start" : "center",
          gap: 10,
        }}
      >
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
            [name, file.updates && "Updated", size].filter(Boolean).join(", "),
            note,
          ]
            .filter(Boolean)
            .join(". ")}
          style={({ pressed }) => ({
            flexShrink: 1,
            flexGrow: fill ? 1 : 0,
            alignSelf: stack ? "stretch" : undefined,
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
            <View style={{ flexShrink: 1, flexGrow: stack ? 1 : 0 }}>
              <Txt size={S["text-sm"]}>{file.name}</Txt>
              {detail !== "" && (
                <Txt size={S["text-sm"]} color="text-muted">
                  {file.updates && (
                    <Txt size={S["text-sm"]} color="text-faint">
                      Updated ·{" "}
                    </Txt>
                  )}
                  {detail}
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
            spoken={view.action === "save" ? `Save ${name}` : `Try again to save ${name}`}
            hint="Opens the share sheet"
            busy={view.busy}
            disabled={previewReading}
            onPress={save}
            testID={view.action === "save" ? "bot-file-save" : "bot-file-retry"}
            fill="bg"
            // 44 points, the least a touch target takes, rather than the pill's 40.
            style={{ ...(!stack && { marginLeft: "auto" }), minHeight: TOUCH.taskRow }}
          />
        )}
      </View>
      {phase.status === "failed" && phase.message === SHARE_WORDS.photosOff && (
        <PhoneSettings onReturn={() => photosOff() || setPhase({ status: "ready" })} />
      )}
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

/**
 * A document the bot sent in several formats, as one row of the task's files, as the desktop
 * Library draws it: the first format's cover and the document's name, which open that format, then
 * one chip per format, each opening its own file.
 */
export function BotDocument({
  taskKey,
  name,
  files,
  drawnOn,
  canLoad,
  onScreen,
  onOpen,
}: {
  taskKey: string;
  name: string;
  /** Its formats, in the order sent: at least two. */
  files: readonly ChatFile[];
  drawnOn: ShownStamp;
  canLoad: boolean;
  onScreen: boolean;
  onOpen?: ((file: Attachment) => void) | undefined;
}) {
  const { engine } = useRuntime();
  const { c } = useTheme();
  const { reading, opener, error, open } = usePreview(taskKey, drawnOn, onOpen);
  const first = files[0]!;
  const views = files.map((file) => botFileView(file, { status: "ready" }, canLoad, engine));
  const canRead = views.map((view) => view.action !== null);
  const thumbnail = useThumbnail(first, taskKey, drawnOn, onScreen && canRead[0]!);
  const tried = useRef<Parameters<typeof open>>([first]);
  const formats = useRef(new Map<string, ComponentRef<typeof Pressable>>());
  const openFormat = (chip?: number) => {
    const index = chip ?? 0;
    const file = files[index]!;
    const id = file.artifactId;
    if (!canRead[index] || id === null) return;
    tried.current =
      chip === undefined ? [file] : [file, { focusOnClose: () => formats.current.get(id) }];
    open(...tried.current);
  };
  // Why none of its formats opens, when none does; else what the last press came to.
  const note =
    (reading ? W.reading : error?.note) ?? (canRead.some(Boolean) ? null : views[0]!.note);
  return (
    <View
      testID="bot-document"
      style={{
        paddingVertical: 8,
        paddingHorizontal: 12,
        gap: 6,
        borderRadius: S["radius-md"],
        borderWidth: 1,
        borderColor: c.border,
        backgroundColor: c["bg-inset"],
      }}
    >
      <Pressable
        ref={opener}
        testID="bot-document-name"
        accessible
        accessibilityRole={canRead[0] ? "button" : undefined}
        accessibilityHint={canRead[0] ? "Opens a preview" : undefined}
        accessibilityState={canRead[0] ? { busy: reading } : undefined}
        accessibilityLabel={[name, note].filter(Boolean).join(". ")}
        disabled={!canRead[0] || reading}
        onPress={() => openFormat()}
        style={({ pressed }) => ({
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          minHeight: TOUCH.taskRow,
          backgroundColor: pressed ? c["bg-selected"] : undefined,
        })}
      >
        {thumbnail ? (
          <Image
            testID="bot-file-thumbnail"
            source={{ uri: thumbnail }}
            accessible={false}
            resizeMode="contain"
            style={{ width: 32, height: 32 }}
          />
        ) : (
          <View style={{ width: 32, height: 32, alignItems: "center", justifyContent: "center" }}>
            <FileIcon color={c["text-muted"]} />
          </View>
        )}
        <Txt size={S["text-sm"]} style={{ flexShrink: 1 }}>
          {name}
        </Txt>
      </Pressable>
      <View style={{ flexDirection: "row", flexWrap: "wrap", columnGap: 6 }}>
        {files.map((file, index) => (
          <Pressable
            key={`${file.artifactId ?? "none"}:${index}`}
            ref={(button) => {
              if (file.artifactId === null) return;
              if (button) formats.current.set(file.artifactId, button);
              else formats.current.delete(file.artifactId);
            }}
            testID="bot-document-format"
            accessibilityRole={canRead[index] ? "button" : undefined}
            accessibilityLabel={
              canRead[index] ? `Open ${file.name}` : `${file.name}. ${views[index]!.note}`
            }
            disabled={!canRead[index] || reading}
            onPress={() => openFormat(index)}
            style={({ pressed }) => ({
              minHeight: TOUCH.taskRow,
              justifyContent: "center",
              opacity: pressed ? 0.8 : 1,
            })}
          >
            <View
              style={{
                borderRadius: 999,
                paddingHorizontal: 9,
                paddingVertical: 2,
                backgroundColor: c["bg-selected"],
              }}
            >
              <Txt size={S["text-sm"]} weight="medium" numberOfLines={1}>
                {formatWord(file)}
              </Txt>
            </View>
          </Pressable>
        ))}
      </View>
      {note && (
        <Txt testID="bot-file-note" size={S["text-sm"]} color="text-muted">
          {note}
        </Txt>
      )}
      {error?.retry && (
        <Button
          label={W.tryAgain}
          spoken="Try again to open the file"
          testID="bot-file-preview-retry"
          onPress={() => open(...tried.current)}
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
      {files.map((file, index) =>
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
    </View>
  );
}
