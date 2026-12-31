// The files a person sent, on their message's side (F-557), as the desktop shows them
// (`packages/ui/src/SentFiles.tsx`): every file above the words, in the order sent. A picture is
// read once it is on screen: a quiet placeholder keeps its place while it loads, and a tap opens
// it larger. A line shows only when it can't be shown, with Try again when the read failed. A sent
// document opens like one from a bot.

import { pictureBytes, pictureFileName, type ChatFile, type SentAttachment } from "@clawtrate/core";
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentRef,
  type ReactNode,
} from "react";
import {
  AccessibilityInfo,
  Image,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
  type PressableStateCallbackType,
  type ViewStyle,
} from "react-native";
import { ClockRow, ScreenFrame } from "./ScreenFrame.tsx";
import { useRuntime } from "../runtime.ts";
import { useHeldPress, useHeldText } from "./MessageActions.tsx";
import {
  drawsAsPicture,
  pictureLogLine,
  pictureRatio,
  sentPictureLine,
  sentPictureAlt,
  type SentPictureShown,
} from "../presentation/sent-files.ts";
import { loadSentPicture } from "../sent-pictures.ts";
import { createViewer, SHARE_WORDS } from "../host/share.ts";
import { S, useTheme, type Theme } from "../theme/index.ts";
import { attachedSize } from "../../../../packages/ui/src/file-limits.ts";
import { messageFilePlaces } from "../../../../packages/ui/src/same-name-files.ts";
import { sentDocument } from "../../../../packages/ui/src/work/file-kind.ts";
import { shownStamp, type ShownStamp } from "../../../../packages/ui/src/stamp.ts";
import { CloseIcon, FileIcon, ShareIcon } from "./icons.tsx";
import { Button, PhoneSettings, SHEET_TURNS, Txt } from "./ui.tsx";
import { useMachine } from "../machine.ts";
import { useReduceMotion } from "./motion.ts";

/** A picture's frame, the desktop's: 70% of the row and at most 280 points wide, in its proportions. */
export const pictureFrame = (c: Theme["c"], ratio: number): ViewStyle => ({
  width: "70%",
  maxWidth: 280,
  minHeight: 72,
  aspectRatio: ratio,
  borderRadius: S["radius-lg"],
  borderWidth: 1,
  borderColor: c.border,
  backgroundColor: c["bg-inset"],
  overflow: "hidden",
});

/** A file's name and size, and the line that says why a picture isn't shown. */
function FileLine({
  file,
  line,
  testID,
  onRetry,
}: {
  file: SentAttachment;
  line: string | null;
  testID: string;
  onRetry?: (() => void) | undefined;
}) {
  const { c } = useTheme();
  const held = useHeldText();
  const size = file.sizeBytes === null ? "" : attachedSize(file.sizeBytes);
  return (
    <View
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
      <View
        testID={testID}
        accessible
        {...held}
        accessibilityLabel={[[file.fileName, size].filter(Boolean).join(", "), line]
          .filter(Boolean)
          .join(". ")}
        style={{ gap: 2 }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <FileIcon color={c["text-muted"]} />
          <View style={{ flexShrink: 1 }}>
            <Txt size={S["text-sm"]}>{file.fileName}</Txt>
            {size !== "" && (
              <Txt size={S["text-sm"]} color="text-muted">
                {size}
              </Txt>
            )}
          </View>
        </View>
        {line !== null && (
          <Txt size={S["text-sm"]} color="text-muted">
            {line}
          </Txt>
        )}
      </View>
      {onRetry && (
        <Button label="Try again" onPress={onRetry} testID="sent-picture-retry" fill="bg" />
      )}
    </View>
  );
}

/**
 * A picture over the whole app. It opens fitted, at its own size and never larger; a pinch zooms it
 * up to 4x around the fingers and a drag pans it, and a double tap switches between fit and 2.5x
 * around the tap. Close or the backdrop beside the picture closes it. Share offers the bytes it was
 * drawn from to the share sheet, under `name` with the extension of their real type, or as
 * "picture" for one a bot made.
 */
export function PictureViewer({
  uri,
  alt,
  name = null,
  size,
  onClose,
}: {
  uri: string;
  alt: string;
  name?: string | null;
  size: { width: number; height: number } | null;
  onClose: () => void;
}) {
  const { c } = useTheme();
  const { shareFile, photosOff } = useRuntime();
  const picture = useMemo(() => pictureBytes(uri), [uri]);
  const [sharing, setSharing] = useState(false);
  const [shareError, setShareError] = useState<string | null>(null);
  // Closed before its sheet is presented, the share presents nothing (`host/share.ts`).
  const viewer = useRef(createViewer());
  useLayoutEffect(() => {
    if (viewer.current.gone()) viewer.current = createViewer();
    const shown = viewer.current;
    return () => shown.leave();
  }, []);
  const share = () => {
    if (!picture) return;
    const shown = viewer.current;
    setSharing(true);
    setShareError(null);
    void shareFile(pictureFileName(name, picture.type), picture.bytes, shown)
      .catch((error: unknown) => {
        if (shown.gone()) return;
        const message = error instanceof Error ? error.message : String(error);
        setShareError(message);
        AccessibilityInfo.announceForAccessibility(message);
      })
      .finally(() => {
        if (!shown.gone()) setSharing(false);
      });
  };
  const reduce = useReduceMotion(true);
  const zoomer = useRef<ComponentRef<typeof ScrollView>>(null);
  const zoom = useRef(1);
  const room = useRef({ width: 0, height: 0 });
  // Where the picture sits in what zooms, for a double tap's point in it.
  const box = useRef({ x: 0, y: 0 });
  const lastTap = useRef(0);
  const doubleTap = (tapX: number, tapY: number) => {
    const now = Date.now();
    if (now - lastTap.current > 500) {
      lastTap.current = now;
      return;
    }
    lastTap.current = 0;
    const { width, height } = room.current;
    const closer = { width: width / 2.5, height: height / 2.5 };
    const rect =
      zoom.current > 1
        ? { x: 0, y: 0, width, height }
        : {
            x: box.current.x + tapX - closer.width / 2,
            y: box.current.y + tapY - closer.height / 2,
            ...closer,
          };
    // React Native reads `animated` from the second argument, and warns unless the rect has it too.
    zoomer.current?.scrollResponderZoomTo({ ...rect, animated: !reduce }, !reduce);
  };
  const pill = ({ pressed }: PressableStateCallbackType): ViewStyle => ({
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: c.border,
    backgroundColor: pressed ? c["bg-selected"] : c["button-fill"],
  });
  return (
    <Modal
      supportedOrientations={SHEET_TURNS}
      visible
      transparent
      animationType="fade"
      onRequestClose={onClose}
    >
      <ScreenFrame accessibilityViewIsModal testID="picture-viewer">
        <Pressable
          accessible={false}
          onPress={() => onClose()}
          style={[StyleSheet.absoluteFill, { backgroundColor: c.bg, opacity: 0.96 }]}
        />
        {/* Share and Close at the top, inside the safe area: the system's bar takes taps above it. */}
        <ClockRow
          pointerEvents="box-none"
          style={{ alignItems: "flex-end", gap: 8, paddingTop: 12, paddingHorizontal: 16 }}
        >
          <View pointerEvents="box-none" style={{ flexDirection: "row", gap: 8 }}>
            {picture && (
              <Pressable
                testID="picture-viewer-share"
                accessibilityRole="button"
                accessibilityLabel="Share"
                accessibilityHint="Opens the share sheet"
                accessibilityState={{ busy: sharing }}
                disabled={sharing}
                onPress={() => share()}
                style={pill}
              >
                <ShareIcon color={c.text} />
                <Txt size={S["text-sm"]}>Share</Txt>
              </Pressable>
            )}
            <Pressable
              testID="picture-viewer-close"
              accessibilityRole="button"
              accessibilityLabel="Close"
              onPress={() => onClose()}
              style={pill}
            >
              <CloseIcon color={c.text} />
              <Txt size={S["text-sm"]}>Close</Txt>
            </Pressable>
          </View>
          {shareError !== null && (
            <Txt testID="picture-viewer-share-error" size={S["text-sm"]} color="text-muted">
              {shareError}
            </Txt>
          )}
          {shareError === SHARE_WORDS.photosOff && (
            <PhoneSettings onReturn={() => photosOff() || setShareError(null)} />
          )}
        </ClockRow>
        {/* Below Share and Close, so a zoomed picture never covers them. */}
        <ScrollView
          ref={zoomer}
          testID="picture-viewer-zoom"
          contentContainerStyle={{ flexGrow: 1 }}
          minimumZoomScale={1}
          maximumZoomScale={4}
          bouncesZoom
          centerContent
          showsHorizontalScrollIndicator={false}
          showsVerticalScrollIndicator={false}
          onLayout={({ nativeEvent }) => (room.current = nativeEvent.layout)}
          onScroll={({ nativeEvent }) => (zoom.current = nativeEvent.zoomScale ?? 1)}
        >
          <Pressable
            accessible={false}
            onPress={() => onClose()}
            style={{ flexGrow: 1, alignItems: "center", justifyContent: "center", padding: 16 }}
          >
            <Pressable
              accessible={false}
              onLayout={({ nativeEvent }) => (box.current = nativeEvent.layout)}
              onPress={({ nativeEvent }) => doubleTap(nativeEvent.locationX, nativeEvent.locationY)}
              style={{
                width: "100%",
                height: "100%",
                ...(size ? { maxWidth: size.width, maxHeight: size.height } : {}),
              }}
            >
              <Image
                testID="picture-viewer-picture"
                source={{ uri }}
                accessible
                accessibilityRole="image"
                accessibilityLabel={alt}
                resizeMode="contain"
                style={{ width: "100%", height: "100%" }}
              />
            </Pressable>
          </Pressable>
        </ScrollView>
      </ScreenFrame>
    </Modal>
  );
}

/** One picture you sent, in each of its states. */
function SentPicture({
  taskKey,
  messageKey,
  index,
  file,
  onScreen,
}: {
  taskKey: string;
  messageKey: string | null;
  index: number;
  file: SentAttachment;
  onScreen: boolean;
}) {
  const { send, client } = useRuntime();
  const machine = useMachine();
  const { c } = useTheme();
  const [shown, setShown] = useState<SentPictureShown>(
    messageKey ? { status: "loading" } : { status: "cannot-load" },
  );
  // Why it didn't load goes to the app's log, by its fixed reason: the line on screen says only
  // that it didn't.
  useEffect(() => {
    if (shown.status === "failed") console.error(pictureLogLine(shown));
  }, [shown]);
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  const [open, setOpen] = useState(false);
  // Where this chat was drawn: a picture read back goes only to that gateway.
  const drawnOn = useRef<ShownStamp | null>(null);
  // Only a picture still loading is read: Try again sets it loading again.
  const loading = shown.status === "loading";
  useEffect(() => {
    if (!messageKey || !onScreen || !loading) return;
    let current = true;
    drawnOn.current ??= shownStamp(client.store.get().connection);
    const source = { getState: client.store.get, subscribe: client.store.subscribe };
    void loadSentPicture(send, source, drawnOn.current, { key: taskKey, messageKey, index }).then(
      (next) => {
        if (current) setShown(next);
      },
    );
    return () => {
      current = false;
    };
  }, [send, client, taskKey, messageKey, index, onScreen, loading]);

  const alt = sentPictureAlt(file);
  // In a message that can be held: its actions for VoiceOver, and the hold over its own press.
  const held = useHeldText();
  const press = useHeldPress();
  if (shown.status === "loading")
    return (
      <View
        testID="sent-picture"
        accessible
        {...held}
        accessibilityLabel={`Loading ${alt}`}
        accessibilityState={{ busy: true }}
        style={pictureFrame(c, 4 / 3)}
      />
    );
  if (shown.status === "shown")
    return (
      <>
        <Pressable
          testID="sent-picture"
          accessibilityRole="imagebutton"
          accessibilityLabel={alt}
          accessibilityHint="Opens it larger"
          {...held}
          {...press}
          onPress={() => setOpen(true)}
          style={pictureFrame(c, size ? pictureRatio(size.width, size.height) : 4 / 3)}
        >
          <Image
            source={{ uri: shown.uri }}
            resizeMode="contain"
            style={{ width: "100%", height: "100%" }}
            onLoad={({ nativeEvent }) =>
              setSize({ width: nativeEvent.source.width, height: nativeEvent.source.height })
            }
            onError={() => setShown({ status: "failed", reason: "not-drawn" })}
          />
        </Pressable>
        {open && (
          <PictureViewer
            uri={shown.uri}
            alt={alt}
            name={file.fileName}
            size={size}
            onClose={() => setOpen(false)}
          />
        )}
      </>
    );
  // Named as a picture, but its bytes aren't one, or it's over 5 MB: a file, by its name and size.
  if (shown.status === "not-a-picture")
    return <FileLine file={file} line={null} testID="sent-file" />;
  return (
    <FileLine
      file={file}
      line={sentPictureLine(shown.status, machine)}
      testID="sent-picture"
      onRetry={shown.status === "failed" ? () => setShown({ status: "loading" }) : undefined}
    />
  );
}

/**
 * Every file of your message, in the order sent, on the message's side and above its words.
 * `messageKey` names the message, null when there is none to read its pictures by; `onScreen` says
 * the message has come on screen, so its pictures are read.
 */
export function SentFiles({
  taskKey,
  messageKey,
  files,
  onScreen,
  renderDocument,
  sentAt,
  children,
}: {
  taskKey: string;
  messageKey: string | null;
  files: readonly SentAttachment[];
  onScreen: boolean;
  renderDocument?: ((file: ChatFile, place: string | undefined) => ReactNode) | undefined;
  sentAt?: number | undefined;
  /** The person's words, when the message has them. */
  children?: ReactNode;
}) {
  const places = messageFilePlaces(files);
  return (
    <>
      {files.length > 0 && (
        // A new message's pictures start over rather than keep another message's states.
        <View
          key={messageKey}
          testID="sent-files"
          style={{ alignSelf: "stretch", alignItems: "flex-end", gap: 6 }}
        >
          {files.map((file, index) => {
            const document = sentDocument(file);
            if (document && renderDocument) {
              if (sentAt !== undefined) document.sentAt = sentAt;
              return renderDocument(document, places[index]);
            }
            return drawsAsPicture(file) ? (
              <SentPicture
                key={index}
                taskKey={taskKey}
                messageKey={messageKey}
                index={index}
                file={file}
                onScreen={onScreen}
              />
            ) : (
              <FileLine key={index} file={file} line={null} testID="sent-file" />
            );
          })}
        </View>
      )}
      {children}
    </>
  );
}
