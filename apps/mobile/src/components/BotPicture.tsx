// A picture the gateway attached to a bot's message. Only a checked transfer becomes an Image.
import { toBase64, type ChatPicture } from "@clawtrate/core";
import { useLayoutEffect, useMemo, useState, useSyncExternalStore } from "react";
import { Image, Pressable, useWindowDimensions, View } from "react-native";
import { screenStamp, type ShownStamp } from "../../../../packages/ui/src/stamp.ts";
import { DISPLAY_PIXELS, type CheckedPicture, type PictureSlot } from "../inline-pictures.ts";
import { pictureRatio } from "../presentation/sent-files.ts";
import { useRuntime } from "../runtime.ts";
import { collectPicture } from "../sent-pictures.ts";
import { accessibilitySize, S, useTheme } from "../theme/index.ts";
import { EyeIcon, PictureMissingIcon } from "./icons.tsx";
import { PictureViewer, pictureFrame } from "./SentFiles.tsx";
import { Button, Txt } from "./ui.tsx";

type Read = (CheckedPicture & { key: string }) | { error: string };

type Props = {
  taskKey: string;
  picture: ChatPicture;
  drawnOn: ShownStamp;
  canLoad: boolean;
  thumbnailLabel?: string;
};
type Size = { width: number; height: number };
const offScreen = () => () => {};

/** Keep its measured place when scrolled away. The shared display budget counts each mounted image. */
export function BotPicture({ onScreen, ...props }: Props & { onScreen: boolean }) {
  const { c } = useTheme();
  const { width, height } = props.picture;
  const [size, setSize] = useState<Size | null>(width && height ? { width, height } : null);
  const frame = pictureFrame(c, size ? pictureRatio(size.width, size.height) : 4 / 3);
  const style = props.thumbnailLabel ? { ...frame, width: 96, height: 96, aspectRatio: 1 } : frame;
  const { inlinePictures, redact } = useRuntime();
  const slot = useMemo(() => inlinePictures.slot(), [inlinePictures]);
  const granted = useSyncExternalStore(onScreen ? slot.subscribe : offScreen, slot.granted);
  if (!onScreen) return <View style={style} />;
  if (!granted && props.thumbnailLabel)
    // A tile is too small for a worded button at large text sizes; the eye says the same.
    return (
      <Pressable
        testID="bot-picture-show"
        accessibilityRole="button"
        accessibilityLabel={props.thumbnailLabel}
        accessibilityHint="Shows the picture"
        onPress={() => slot.show()}
        style={[style, { justifyContent: "center", alignItems: "center" }]}
      >
        <EyeIcon color={c["text-muted"]} size={20} />
      </Pressable>
    );
  if (!granted)
    return (
      <View style={[style, { justifyContent: "center", alignItems: "center" }]}>
        <Button
          testID="bot-picture-show"
          label="Show picture"
          spoken={
            props.thumbnailLabel ??
            (props.picture.prompt
              ? `Show picture: ${redact(props.picture.prompt)}`
              : "Show picture")
          }
          onPress={slot.show}
        />
      </View>
    );
  return <VisiblePicture {...props} slot={slot} size={size} onSize={setSize} style={style} />;
}

function VisiblePicture({
  taskKey,
  picture,
  drawnOn,
  canLoad,
  thumbnailLabel,
  size,
  onSize,
  slot,
  style,
}: Props & {
  slot: PictureSlot;
  size: Size | null;
  onSize: (size: Size) => void;
  style: ReturnType<typeof pictureFrame>;
}) {
  const { client, send, redact, previews, inlinePictures, engine } = useRuntime();
  const { c } = useTheme();
  const { fontScale } = useWindowDimensions();
  const [result, setResult] = useState<Read | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [decoded, setDecoded] = useState(false);
  const [open, setOpen] = useState(false);
  const { artifactId } = picture;
  const { target, gatewayId, connectedAt } = drawnOn;
  useLayoutEffect(() => {
    let visible = true;
    const load = async (): Promise<Read> => {
      if (!canLoad) return { error: "This connection can't load pictures from the gateway." };
      const stamp = await screenStamp(
        { getState: client.store.get, subscribe: client.store.subscribe },
        { target, gatewayId, connectedAt },
      );
      const current = () => {
        const connection = client.store.get().connection;
        return (
          visible &&
          stamp.gatewayId !== null &&
          connection.status === "connected" &&
          connection.gatewayId === stamp.gatewayId &&
          connection.target === stamp.target &&
          connection.connectedAt === connectedAt
        );
      };
      if (!current())
        return {
          error: engine
            ? "The connection couldn't be confirmed. Open the task again."
            : "The gateway connection couldn't be confirmed. Open the task again.",
        };
      const key = JSON.stringify([stamp.gatewayId, target, connectedAt, taskKey, artifactId]);
      const cached = inlinePictures.get(key);
      if (cached) return { key, ...cached };
      const read = await send({ type: "readChatPicture", key: taskKey, artifactId, stamp });
      // Over 5 MB, read a piece at a time: this iPhone doesn't draw one yet.
      if (read.status === "piece")
        return { error: "This iPhone couldn't verify the picture's size and frames for display." };
      if (read.status !== "content") return { error: read.message };
      const bytes = await collectPicture(send, read.transfer, read.bytes, () => !current());
      if (!bytes || !current()) return { error: "The picture's content could not be read." };
      const base64 = toBase64(bytes);
      const pixels = await previews.picturePixels(base64, read.mimeType);
      if (!Number.isSafeInteger(pixels) || pixels <= 0 || pixels > DISPLAY_PIXELS)
        return { error: "This iPhone couldn't verify the picture's size and frames for display." };
      if (!current()) return { error: "The connection changed. Open the task again." };
      const verified = { uri: `data:${read.mimeType};base64,${base64}`, pixels };
      inlinePictures.put(key, verified);
      return { key, ...verified };
    };
    const cancel = inlinePictures.enqueue(async () => {
      const read = await load().catch(() => ({
        error: "The picture's content could not be read.",
      }));
      if (visible && slot.measure("pixels" in read ? read.pixels : 0)) setResult(read);
    });
    return () => {
      visible = false;
      cancel();
    };
  }, [
    inlinePictures,
    slot,
    client,
    engine,
    send,
    previews,
    taskKey,
    artifactId,
    gatewayId,
    connectedAt,
    target,
    attempt,
    canLoad,
  ]);
  const alt =
    thumbnailLabel ??
    (picture.prompt
      ? `Picture made from the description: ${redact(picture.prompt)}`
      : "A picture the bot handed over");
  if (result && "error" in result) {
    const failed = `Couldn't show the picture. ${redact(result.error)}`;
    const retry = () => {
      setDecoded(false);
      setOpen(false);
      setResult(null);
      setAttempt((n) => n + 1);
    };
    if (thumbnailLabel)
      // The tile keeps its size, so its row doesn't wrap; the sentence is only spoken.
      return (
        <Pressable
          testID="bot-picture-retry"
          accessibilityRole="button"
          accessibilityLabel={`${failed} Try again`}
          onPress={() => retry()}
          style={[style, { justifyContent: "center", alignItems: "center", gap: S["space-1"] }]}
        >
          <PictureMissingIcon color={c["text-muted"]} size={20} />
          {/* At the accessibility sizes "Try again" no longer fits in the tile. */}
          {!accessibilitySize(fontScale) && (
            <Txt weight="medium" size={S["text-sm"]}>
              Try again
            </Txt>
          )}
        </Pressable>
      );
    return (
      <View style={{ maxWidth: "86%", gap: 6, alignItems: "flex-start" }}>
        <Txt
          testID="bot-picture-error"
          accessibilityLiveRegion="polite"
          size={S["text-sm"]}
          color="text-muted"
        >
          {failed}
        </Txt>
        <Button label="Try again" testID="bot-picture-retry" onPress={retry} />
      </View>
    );
  }
  if (!result)
    return (
      <View
        accessible
        accessibilityLabel="Loading the picture"
        accessibilityState={{ busy: true }}
        style={style}
      />
    );
  return (
    <>
      <Pressable
        testID={
          decoded ? (thumbnailLabel ? "looked-at-thumbnail" : "bot-picture") : "bot-picture-loading"
        }
        disabled={!decoded}
        accessibilityState={{ busy: !decoded, disabled: !decoded }}
        accessibilityRole="imagebutton"
        accessibilityLabel={alt}
        accessibilityHint="Opens it larger"
        onPress={() => {
          slot.show();
          setOpen(true);
        }}
        style={style}
      >
        {!open && (
          <Image
            source={{ uri: result.uri }}
            resizeMode={thumbnailLabel ? "cover" : "contain"}
            style={{ width: "100%", height: "100%" }}
            onLoad={({ nativeEvent: { source } }) => {
              if (source.width > 0 && source.height > 0)
                onSize({ width: source.width, height: source.height });
              setDecoded(true);
            }}
            onError={() => {
              inlinePictures.forget(result.key);
              setResult({ error: "This iPhone couldn't draw the picture." });
            }}
          />
        )}
      </Pressable>
      {open && (
        <PictureViewer
          uri={result.uri}
          alt={alt}
          size={size}
          onClose={() => {
            setDecoded(false);
            setOpen(false);
          }}
        />
      )}
    </>
  );
}
