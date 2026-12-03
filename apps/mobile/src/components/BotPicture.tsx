// A picture the gateway attached to a bot's message. Only a checked transfer becomes an Image.
import { toBase64, type ChatPicture } from "@clawtrate/core";
import { useEffect, useState } from "react";
import { Image, Pressable, View } from "react-native";
import { screenStamp, type ShownStamp } from "../../../../packages/ui/src/stamp.ts";
import { pictureRatio } from "../presentation/sent-files.ts";
import { useRuntime } from "../runtime.ts";
import { collectPicture } from "../sent-pictures.ts";
import { S, useTheme } from "../theme/index.ts";
import { PictureViewer, pictureFrame } from "./SentFiles.tsx";
import { Button, Txt } from "./ui.tsx";

type Read = { uri: string } | { error: string };

type Props = {
  taskKey: string;
  picture: ChatPicture;
  drawnOn: ShownStamp;
  canLoad: boolean;
};
type Size = { width: number; height: number };

/** Keep its measured place when scrolled away. Only the visible row holds the image bytes. */
export function BotPicture({ onScreen, ...props }: Props & { onScreen: boolean }) {
  const { c } = useTheme();
  const { width, height } = props.picture;
  const [size, setSize] = useState<Size | null>(width && height ? { width, height } : null);
  const style = pictureFrame(c, size ? pictureRatio(size.width, size.height) : 4 / 3);
  return onScreen ? (
    <VisiblePicture {...props} size={size} onSize={setSize} style={style} />
  ) : (
    <View style={style} />
  );
}

function VisiblePicture({
  taskKey,
  picture,
  drawnOn,
  canLoad,
  size,
  onSize,
  style,
}: Props & {
  size: Size | null;
  onSize: (size: Size) => void;
  style: ReturnType<typeof pictureFrame>;
}) {
  const { client, send, redact, previews } = useRuntime();
  const [result, setResult] = useState<Read | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [decoded, setDecoded] = useState(false);
  const [open, setOpen] = useState(false);
  const { artifactId } = picture;
  const { target, gatewayId, connectedAt } = drawnOn;
  useEffect(() => {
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
        return { error: "The gateway connection couldn't be confirmed. Open the task again." };
      const read = await send({ type: "readChatPicture", key: taskKey, artifactId, stamp });
      if (read.status !== "content") return { error: read.message };
      const bytes = await collectPicture(send, read.transfer, read.bytes, () => !current());
      if (!bytes || !current()) return { error: "The picture's content could not be read." };
      const base64 = toBase64(bytes);
      if (!(await previews.canDisplayPicture(base64, read.mimeType)))
        return { error: "This iPhone couldn't verify the picture's size and frames for display." };
      if (!current()) return { error: "The connection changed. Open the task again." };
      return { uri: `data:${read.mimeType};base64,${base64}` };
    };
    void load()
      .catch(() => ({ error: "The picture's content could not be read." }))
      .then((read) => {
        if (visible) setResult(read);
      });
    return () => {
      visible = false;
    };
  }, [
    client,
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
        onPress={() => setOpen(true)}
        style={style}
      >
        <Image
          source={{ uri: result.uri }}
          resizeMode="contain"
          style={{ width: "100%", height: "100%" }}
          onLoad={({ nativeEvent: { source } }) => {
            if (source.width > 0 && source.height > 0)
              onSize({ width: source.width, height: source.height });
            setDecoded(true);
          }}
          onError={() => setResult({ error: "This iPhone couldn't draw the picture." })}
        />
      </Pressable>
      {open && (
        <PictureViewer uri={result.uri} alt={alt} size={size} onClose={() => setOpen(false)} />
      )}
    </>
  );
}
