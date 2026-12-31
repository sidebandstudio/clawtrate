// A picture the gateway attached to a bot's message. Only a checked transfer becomes an Image.
import { toBase64, type ChatPicture } from "@clawtrate/core";
import { useLayoutEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { Image, Pressable, View } from "react-native";
import { screenStamp, type ShownStamp } from "../../../../packages/ui/src/stamp.ts";
import { DISPLAY_PIXELS, type CheckedPicture, type PictureSlot } from "../inline-pictures.ts";
import { pictureRatio } from "../presentation/sent-files.ts";
import { useRuntime } from "../runtime.ts";
import { collectPicture } from "../sent-pictures.ts";
import { S, useTheme } from "../theme/index.ts";
import { PictureViewer, pictureFrame } from "./SentFiles.tsx";
import { Button, Txt } from "./ui.tsx";

type Shown = (CheckedPicture & { key: string }) | { error: string };
type Read = Shown | "undrawn";

type Props = {
  taskKey: string;
  picture: ChatPicture;
  drawnOn: ShownStamp;
  canLoad: boolean;
};
type Size = { width: number; height: number };
const offScreen = () => () => {};

/** Keep its measured place when scrolled away. The shared display budget counts each mounted image. */
export function BotPicture({
  onScreen,
  asFile,
  ...props
}: Props & {
  onScreen: boolean;
  /** Its row as a file, in its place once this iPhone finds it can't draw it. */
  asFile: ReactNode;
}) {
  const { c } = useTheme();
  const { width, height } = props.picture;
  const [size, setSize] = useState<Size | null>(width && height ? { width, height } : null);
  const style = pictureFrame(c, size ? pictureRatio(size.width, size.height) : 4 / 3);
  const { inlinePictures, redact } = useRuntime();
  const slot = useMemo(() => inlinePictures.slot(), [inlinePictures]);
  const [undrawn, setUndrawn] = useState(() =>
    inlinePictures.undrawn.has(props.picture.artifactId),
  );
  const granted = useSyncExternalStore(
    onScreen && !undrawn ? slot.subscribe : offScreen,
    slot.granted,
  );
  if (undrawn) return asFile;
  if (!onScreen) return <View style={style} />;
  if (!granted)
    return (
      <View style={[style, { justifyContent: "center", alignItems: "center" }]}>
        <Button
          testID="bot-picture-show"
          label="Show picture"
          spoken={
            props.picture.prompt ? `Show picture: ${redact(props.picture.prompt)}` : "Show picture"
          }
          onPress={slot.show}
        />
      </View>
    );
  return (
    <VisiblePicture
      {...props}
      slot={slot}
      size={size}
      onSize={setSize}
      onUndrawn={setUndrawn}
      style={style}
    />
  );
}

function VisiblePicture({
  taskKey,
  picture,
  drawnOn,
  canLoad,
  size,
  onSize,
  onUndrawn,
  slot,
  style,
}: Props & {
  slot: PictureSlot;
  size: Size | null;
  onSize: (size: Size) => void;
  onUndrawn: (undrawn: true) => void;
  style: ReturnType<typeof pictureFrame>;
}) {
  const { client, send, redact, previews, inlinePictures, engine } = useRuntime();
  const { artifactId } = picture;
  const { target, gatewayId, connectedAt } = drawnOn;
  const failureKey = JSON.stringify([taskKey, target, gatewayId, connectedAt, canLoad, artifactId]);
  const [result, setResult] = useState<Shown | null>(() => {
    const error = inlinePictures.failed.get(failureKey);
    return error === undefined ? null : { error };
  });
  const [attempt, setAttempt] = useState(0);
  const [decoded, setDecoded] = useState(false);
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => {
    if (inlinePictures.failed.has(failureKey)) return;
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
      if (read.status === "piece") return "undrawn";
      if (read.status !== "content") return { error: read.message };
      const bytes = await collectPicture(send, read.transfer, read.bytes, () => !current());
      if (!bytes || !current()) return { error: "The picture's content could not be read." };
      const base64 = toBase64(bytes);
      const pixels = await previews.picturePixels(base64, read.mimeType);
      if (!Number.isSafeInteger(pixels) || pixels <= 0 || pixels > DISPLAY_PIXELS) return "undrawn";
      if (!current()) return { error: "The connection changed. Open the task again." };
      const verified = { uri: `data:${read.mimeType};base64,${base64}`, pixels };
      inlinePictures.put(key, verified);
      return { key, ...verified };
    };
    const cancel = inlinePictures.enqueue(async () => {
      const read = await load().catch(() => ({
        error: "The picture's content could not be read.",
      }));
      if (read === "undrawn") inlinePictures.undrawn.add(artifactId);
      if (!visible) return;
      if (read === "undrawn") return onUndrawn(true);
      if ("error" in read) inlinePictures.failed.set(failureKey, read.error);
      if (slot.measure("pixels" in read ? read.pixels : 0)) setResult(read);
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
    failureKey,
    onUndrawn,
  ]);
  const alt = picture.prompt
    ? `Picture made from the description: ${redact(picture.prompt)}`
    : "A picture the bot handed over";
  if (result && "error" in result)
    return (
      <View style={{ maxWidth: "86%", gap: 6, alignItems: "flex-start" }}>
        <Txt
          testID="bot-picture-error"
          accessibilityLiveRegion="polite"
          size={S["text-sm"]}
          color="text-muted"
        >
          Couldn't show the picture. {redact(result.error)}
        </Txt>
        <Button
          label="Try again"
          testID="bot-picture-retry"
          onPress={() => {
            inlinePictures.failed.delete(failureKey);
            setDecoded(false);
            setOpen(false);
            setResult(null);
            setAttempt((n) => n + 1);
          }}
        />
      </View>
    );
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
        testID={decoded ? "bot-picture" : "bot-picture-loading"}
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
            resizeMode="contain"
            style={{ width: "100%", height: "100%" }}
            onLoad={({ nativeEvent: { source } }) => {
              if (source.width > 0 && source.height > 0)
                onSize({ width: source.width, height: source.height });
              setDecoded(true);
            }}
            onError={() => {
              const error = "This iPhone couldn't draw the picture.";
              inlinePictures.forget(result.key);
              inlinePictures.failed.set(failureKey, error);
              // Its pixels no longer hold a place: the next picture waiting can draw.
              slot.measure(0);
              setResult({ error });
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
