import type { MacInput, MacView } from "@clawtrate/core";
import { useRef, useState, type RefObject } from "react";
import { Image, TextInput, View } from "react-native";
import { FONTS, S, TOUCH, useTheme } from "../theme/index.ts";
import { Button, Txt } from "./ui.tsx";

export type Picture = MacView & { until: number; revision: number; mine: boolean };
type Controls = {
  frame: Picture;
  uri: string;
  input: (frame: Picture, input: MacInput) => Promise<boolean> | undefined;
};
type Size = { width: number; height: number };
export type LoadedPicture = Size & { uri: string };
type Press = { x: number; y: number; top: number; left: number; frame: Picture };

export function MacPicture({
  frame,
  uri,
  name,
  input,
  loadedRef,
}: Controls & { name: string; loadedRef: RefObject<LoadedPicture | null> }) {
  const box = useRef<Size | null>(null);
  const press = useRef<Press | null>(null);
  return (
    <View
      style={{ flex: 1 }}
      accessible
      accessibilityLabel={`Desktop of ${name}`}
      accessibilityRole="image"
      accessibilityActions={[
        { name: "click", label: "Click the center" },
        { name: "up", label: "Scroll up" },
        { name: "down", label: "Scroll down" },
      ]}
      onAccessibilityAction={({ nativeEvent: { actionName } }) => {
        if (loadedRef.current?.uri !== uri) return;
        const center = { x: 0.5, y: 0.5 };
        if (actionName === "click") void input(frame, { action: "click", ...center });
        if (actionName === "up" || actionName === "down")
          void input(frame, { action: "scroll", ...center, direction: actionName, amount: 3 });
      }}
      onLayout={({ nativeEvent }) => {
        box.current = nativeEvent.layout;
        press.current = null;
      }}
      onTouchStart={({ nativeEvent: { locationX, locationY, touches } }) => {
        press.current = null;
        const image = loadedRef.current;
        const area = box.current;
        if (touches.length !== 1 || !area || image?.uri !== uri) return;
        // Only the contained picture, never the bars on either side, is a target.
        const scale = Math.min(area.width / image.width, area.height / image.height);
        const width = image.width * scale;
        const height = image.height * scale;
        const x = (locationX - (area.width - width) / 2) / width;
        const y = (locationY - (area.height - height) / 2) / height;
        if (x >= 0 && x < 1 && y >= 0 && y < 1)
          press.current = { x, y, left: locationX, top: locationY, frame };
      }}
      onTouchCancel={() => {
        press.current = null;
      }}
      onTouchEnd={({ nativeEvent: { locationX, locationY } }) => {
        const start = press.current;
        press.current = null;
        if (!start) return;
        const { x, y } = start;
        const dx = start.left - locationX;
        const dy = start.top - locationY;
        if (Math.hypot(dx, dy) < 8) void input(start.frame, { action: "click", x, y });
        else if (Math.abs(dy) > Math.abs(dx))
          void input(start.frame, {
            action: "scroll",
            x,
            y,
            direction: dy > 0 ? "down" : "up",
            amount: Math.min(20, Math.ceil(Math.abs(dy) / 36)),
          });
      }}
    >
      <Image
        testID="virtual-screen-picture"
        source={{ uri }}
        pointerEvents="none"
        accessible={false}
        onLoad={({ nativeEvent }) => {
          loadedRef.current = nativeEvent.source;
        }}
        resizeMode="contain"
        style={{ flex: 1 }}
      />
    </View>
  );
}

export function MacTyping({ name, frame, input }: Omit<Controls, "uri"> & { name: string }) {
  const { c } = useTheme();
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const tooLong = text.length > 32;
  const type = async () => {
    if (sending || !text || tooLong) return;
    setSending(true);
    if (await input(frame, { action: "type", text })) setText("");
    setSending(false);
  };
  return (
    <>
      <Txt size={S["text-sm"]} color="text-muted">
        Tap to click or swipe up or down to scroll.
      </Txt>
      <View
        style={{ flexDirection: "row", alignItems: "center", gap: S["space-2"], width: "100%" }}
      >
        <TextInput
          accessibilityLabel={`Text to type on ${name}`}
          placeholder="Text to type"
          placeholderTextColor={c["text-muted"]}
          autoCorrect={false}
          autoCapitalize="none"
          autoComplete="off"
          editable={!sending}
          value={text}
          onChangeText={setText}
          onSubmitEditing={type}
          style={{
            flex: 1,
            minHeight: TOUCH.taskRow,
            backgroundColor: c["bg-bubble"],
            color: c.text,
            fontFamily: FONTS.regular,
            fontSize: TOUCH.bodyText,
            padding: S["space-2"],
            borderRadius: S["radius-md"],
          }}
        />
        <Button
          label="Type"
          disabled={sending || !text || tooLong}
          busy={sending}
          onPress={type}
          style={{ maxWidth: "50%" }}
        />
      </View>
      {tooLong && <Txt accessibilityRole="alert">Type up to 32 characters at a time.</Txt>}
    </>
  );
}
