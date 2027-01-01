// What stands in the message box's place in a chat this person can't write in (`chatHere`): whose
// chat it is, with New chat, or on a device nobody marked yet how to mark it, with Mark as yours
// where Settings can show its code; and Stop while a run goes, for whoever may stop it. The words
// are the engine's own, as the desktop's `packages/ui/src/OthersChat.tsx` shows them. At large text
// they scroll within the height the message box's field takes (`fieldMaxHeight`), as its words do,
// so the button and Stop stay in view.

import type { ConnectionState } from "@clawtrate/core";
import { useEffect, useState } from "react";
import { ScrollView, useWindowDimensions, View } from "react-native";
import { OWN_MARK_WORDS } from "../../../../packages/ui/src/setup/own-mark-words.ts";
import { markOffered } from "../own-mark.ts";
import { fieldMaxHeight, type chatHere } from "../presentation/composer.ts";
import { useRuntime } from "../runtime.ts";
import { S, useTheme } from "../theme/index.ts";
import { EyeIcon } from "./icons.tsx";
import { Button, RoundButton, Txt } from "./ui.tsx";

/** Whether this device, nobody's yet, can show the code it is marked with: asked while `nobodys`. */
export function useMarkOffered(nobodys: boolean, connection: ConnectionState): boolean {
  const { ownMark } = useRuntime();
  const { gatewayId, target, hello, marksTold, noDeviceMark } = connection;
  const asks = nobodys && connection.status === "connected";
  const [offered, setOffered] = useState(false);
  useEffect(() => {
    if (noDeviceMark) {
      setOffered(false);
      return;
    }
    if (!asks || !ownMark) return;
    let current = true;
    void markOffered(ownMark).then((yes) => current && setOffered(yes));
    return () => {
      current = false;
    };
  }, [ownMark, asks, gatewayId, target, hello, marksTold, noDeviceMark]);
  return asks && !noDeviceMark && offered;
}

export function OthersChat({
  bar,
  stop,
  onNewChat,
  onMark,
}: {
  bar: NonNullable<ReturnType<typeof chatHere>["bar"]>;
  /** Stop's name, while a run this person may stop goes there. */
  stop: { name: string; press: () => void } | null;
  onNewChat: (() => void) | undefined;
  onMark: (() => void) | undefined;
}) {
  const { c } = useTheme();
  const { redact } = useRuntime();
  const { fontScale, height } = useWindowDimensions();
  const words = redact(bar.words);
  const button =
    bar.newChat && onNewChat ? (
      <Button testID="others-chat-new" label="New chat" small onPress={onNewChat} />
    ) : bar.mark && onMark ? (
      <Button testID="others-chat-mark" label={OWN_MARK_WORDS.makeCode} small onPress={onMark} />
    ) : null;
  return (
    <View
      testID="others-chat"
      style={{
        flexDirection: "row",
        alignItems: "flex-end",
        gap: S["space-2"],
        marginHorizontal: S["space-4"],
        marginBottom: S["space-2"],
      }}
    >
      <View
        style={{
          flex: 1,
          gap: S["space-3"],
          paddingHorizontal: S["space-4"],
          paddingVertical: S["space-3"],
          borderRadius: 24,
          backgroundColor: c["bg-bubble"],
        }}
      >
        <ScrollView style={{ flexGrow: 0, maxHeight: fieldMaxHeight(fontScale, height) }}>
          <View
            testID="others-chat-words"
            accessible
            accessibilityLabel={words}
            style={{ flexDirection: "row", alignItems: "center", gap: S["space-2"] }}
          >
            <EyeIcon color={c["text-muted"]} />
            <Txt size={S["text-sm"]} color="text-muted" style={{ flex: 1 }}>
              {words}
            </Txt>
          </View>
        </ScrollView>
        {button}
      </View>
      {stop && (
        <RoundButton
          testID="stop"
          label={redact(stop.name)}
          fill="button-fill"
          onPress={stop.press}
        >
          <View style={{ width: 10, height: 10, borderRadius: 2.5, backgroundColor: c.text }} />
        </RoundButton>
      )}
    </View>
  );
}
