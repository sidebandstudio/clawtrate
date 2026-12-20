// The files a person sent, on their message's side (F-557), as the desktop shows them
// (`packages/ui/src/SentFiles.tsx`): with words, pictures come before them and named files
// after them, each in the order sent; without words, the order sent. A picture is read once it
// is on screen: a quiet placeholder keeps its place while it loads, and a tap opens
// it larger. A line shows only when it can't be shown, with Try again when the read
// failed. Any other file is its name and size.

import type { SentAttachment } from "@clawtrate/core";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Image, Modal, Pressable, StyleSheet, View, type ViewStyle } from "react-native";
import { ClockRow, ScreenFrame } from "./ScreenFrame.tsx";
import { NameValueRow } from "./NameValueRow.tsx";
import { useRuntime } from "../runtime.ts";
import { useHeldPress, useHeldText } from "./MessageActions.tsx";
import {
  drawsAsPicture,
  fileSize,
  pictureLogLine,
  pictureRatio,
  sentPictureLine,
  sentPictureAlt,
  type SentPictureShown,
} from "../presentation/sent-files.ts";
import { loadSentPicture } from "../sent-pictures.ts";
import { S, useTheme, type Theme } from "../theme/index.ts";
import { shownStamp, type ShownStamp } from "../../../../packages/ui/src/stamp.ts";
import { CloseIcon, FileIcon } from "./icons.tsx";
import { Button, SHEET_TURNS, Txt } from "./ui.tsx";
import { useMachine } from "../machine.ts";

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
  const size = file.sizeBytes === null ? "" : fileSize(file.sizeBytes);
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
          <View style={{ flexGrow: 1, flexShrink: 1 }}>
            <NameValueRow label={file.fileName} labelProps={{ size: S["text-sm"] }} value={size} />
          </View>
        </View>
        {line !== null && (
          <Txt size={S["text-sm"]} color="text-muted">
            {line}
          </Txt>
        )}
      </View>
      {onRetry && (
        <Button
          label="Try again"
          onPress={onRetry}
          testID="sent-picture-retry"
          style={{ backgroundColor: c.bg }}
        />
      )}
    </View>
  );
}

/** A picture over the whole app, at its own size and never larger; Close or the backdrop closes it. */
export function PictureViewer({
  uri,
  alt,
  size,
  onClose,
}: {
  uri: string;
  alt: string;
  size: { width: number; height: number } | null;
  onClose: () => void;
}) {
  const { c } = useTheme();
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
        {/* Close at the top, inside the safe area: the system's bar takes taps above it. */}
        <ClockRow
          pointerEvents="box-none"
          style={{ alignItems: "flex-end", paddingTop: 12, paddingHorizontal: 16 }}
        >
          <Pressable
            testID="picture-viewer-close"
            accessibilityRole="button"
            accessibilityLabel="Close"
            onPress={() => onClose()}
            style={({ pressed }) => ({
              flexDirection: "row",
              alignItems: "center",
              gap: 6,
              paddingVertical: 8,
              paddingHorizontal: 12,
              borderRadius: 999,
              borderWidth: 1,
              borderColor: c.border,
              backgroundColor: pressed ? c["bg-selected"] : c["button-fill"],
            })}
          >
            <CloseIcon color={c.text} />
            <Txt size={S["text-sm"]}>Close</Txt>
          </Pressable>
        </ClockRow>
        <View
          pointerEvents="box-none"
          style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 16 }}
        >
          <Image
            source={{ uri }}
            accessible
            accessibilityRole="image"
            accessibilityLabel={alt}
            resizeMode="contain"
            style={{
              width: "100%",
              height: "100%",
              ...(size ? { maxWidth: size.width, maxHeight: size.height } : {}),
            }}
          />
        </View>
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
  shown,
  update,
}: {
  taskKey: string;
  messageKey: string | null;
  index: number;
  file: SentAttachment;
  onScreen: boolean;
  shown: SentPictureShown;
  update: (index: number, shown: SentPictureShown) => void;
}) {
  const { send, client } = useRuntime();
  const machine = useMachine();
  const { c } = useTheme();
  const setShown = useCallback((next: SentPictureShown) => update(index, next), [index, update]);
  // Why it didn't load goes to the app's log, by its fixed reason: the line on screen says only
  // that it didn't.
  useEffect(() => {
    if (shown.status === "failed") console.error(pictureLogLine(shown));
  }, [shown]);
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  const [open, setOpen] = useState(false);
  // Where this chat was drawn: a picture read back goes only to that gateway.
  const drawnOn = useRef<ShownStamp | null>(null);
  // Only a picture still loading is read: one moved beside the words after its read keeps
  // that result, and Try again sets it loading again.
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
  }, [send, client, taskKey, messageKey, index, onScreen, loading, setShown]);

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
          <PictureViewer uri={shown.uri} alt={alt} size={size} onClose={() => setOpen(false)} />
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

type SentFilesProps = {
  taskKey: string;
  /** Names the message; null when there is none to read its pictures by. */
  messageKey: string | null;
  files: readonly SentAttachment[];
  /** Says the message has come on screen, so its pictures are read. */
  onScreen: boolean;
  /** The person's words, when the message has them. */
  children?: ReactNode;
};

export function SentFiles(props: SentFilesProps) {
  if (props.files.length === 0) return props.children;
  return <Attachments key={props.messageKey} {...props} />;
}

/** Each picture's state is kept here, by its index among all the files, to know its side of the words. */
function Attachments({ taskKey, messageKey, files, onScreen, children }: SentFilesProps) {
  const [pictures, setPictures] = useState<Record<number, SentPictureShown>>({});
  const update = useCallback((index: number, shown: SentPictureShown) => {
    setPictures((before) => ({ ...before, [index]: shown }));
  }, []);
  const above: ReactNode[] = [];
  const below: ReactNode[] = [];
  files.forEach((file, index) => {
    if (!drawsAsPicture(file)) {
      below.push(<FileLine key={index} file={file} line={null} testID="sent-file" />);
      return;
    }
    const shown =
      pictures[index] ?? (messageKey ? { status: "loading" } : { status: "cannot-load" });
    // A placeholder and its Try again keep the picture's place; one that is only a named file
    // goes with the other files under the words.
    const group =
      children &&
      (shown.status === "loading" || shown.status === "shown" || shown.status === "failed")
        ? above
        : below;
    group.push(
      <SentPicture
        key={index}
        taskKey={taskKey}
        messageKey={messageKey}
        index={index}
        file={file}
        onScreen={onScreen}
        shown={shown}
        update={update}
      />,
    );
  });
  const column = (group: ReactNode[]) =>
    group.length > 0 && (
      <View testID="sent-files" style={{ alignSelf: "stretch", alignItems: "flex-end", gap: 6 }}>
        {group}
      </View>
    );
  return (
    <>
      {column(above)}
      {children}
      {column(below)}
    </>
  );
}
