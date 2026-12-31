import type { ReactNode } from "react";
import { ScrollView, useWindowDimensions, View } from "react-native";
import { S, stacked, useTheme } from "../theme/index.ts";
import { Txt } from "./ui.tsx";

/**
 * A line over the message box, with its button: beside it, or under it at the largest text sizes.
 * Where the room is short there the words scroll, so the button and the message box stay in reach.
 */
export function ComposerLine({
  testID,
  words,
  children,
}: {
  testID: string;
  words: string;
  children: ReactNode;
}) {
  const { c } = useTheme();
  const stack = stacked(useWindowDimensions().fontScale);
  return (
    <View
      testID={testID}
      style={{
        flexShrink: stack ? 1 : 0,
        flexDirection: stack ? "column" : "row",
        alignItems: stack ? "flex-start" : "center",
        gap: stack ? S["space-2"] : S["space-3"],
        paddingHorizontal: S["space-4"],
        paddingVertical: S["space-2"],
        // The chat passes under the message box it stands on.
        backgroundColor: c.bg,
      }}
    >
      <ScrollView
        testID={`${testID}-words`}
        alwaysBounceVertical={false}
        keyboardShouldPersistTaps="always"
        style={stack ? { flexGrow: 0, flexShrink: 1 } : { flex: 1 }}
      >
        <Txt size={S["text-sm"]} color="text-muted">
          {words}
        </Txt>
      </ScrollView>
      {children}
    </View>
  );
}
