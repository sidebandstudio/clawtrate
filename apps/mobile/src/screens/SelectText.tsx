// Select Text (F-243): a message's text in a sheet of its own, to select with the system's
// handles, with Copy and, where the connection writes, Add to Chat, which puts what is selected
// (all of it when nothing is) into the composer as a block quote (F-260). What it shows is what
// the chat shows: any credential this device holds is scrubbed out. Under Reduce Motion, and
// until it is known to be off, the sheet fades in rather than sliding.

import * as Clipboard from "expo-clipboard";
import { useEffect, useState } from "react";
import { AccessibilityInfo, Modal, ScrollView, TextInput, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { CloseIcon } from "../components/icons.tsx";
import { Button, lineHeight, RoundButton, Txt } from "../components/ui.tsx";
import { MESSAGE_ACTION_WORDS as W, selectedText } from "../presentation/message-actions.ts";
import { FONTS, S, TOUCH, useTheme } from "../theme/index.ts";

/** Put text on the clipboard, and say whether it went there, as the desktop's copy does. */
export async function copyAndSay(text: string): Promise<void> {
  const copied = await Clipboard.setStringAsync(text).catch(() => false);
  AccessibilityInfo.announceForAccessibilityWithOptions(copied ? W.copied : W.notCopied, {
    queue: true,
  });
}

/** Whether Reduce Motion is on; null until iOS has said. */
function useReduceMotion(): boolean | null {
  const [reduce, setReduce] = useState<boolean | null>(null);
  useEffect(() => {
    let open = true;
    const subscription = AccessibilityInfo.addEventListener("reduceMotionChanged", setReduce);
    void AccessibilityInfo.isReduceMotionEnabled().then(
      (value) => open && setReduce(value),
      () => {},
    );
    return () => {
      open = false;
      subscription.remove();
    };
  }, []);
  return reduce;
}

export function SelectText({
  text,
  onAddToChat,
  onClose,
}: {
  text: string;
  /** Where the connection writes: the words go into the composer as a block quote. */
  onAddToChat: ((words: string) => void) | null;
  onClose: () => void;
}) {
  const { c, scheme } = useTheme();
  const reduce = useReduceMotion();
  const [selection, setSelection] = useState<{ start: number; end: number } | null>(null);
  return (
    <Modal
      visible
      animationType={reduce === false ? "slide" : "fade"}
      presentationStyle="pageSheet"
      onRequestClose={onClose}
    >
      <SafeAreaView edges={["bottom", "left", "right"]} style={{ flex: 1, backgroundColor: c.bg }}>
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            padding: S["space-4"],
            gap: S["space-3"],
          }}
        >
          <Txt size={22} weight="strong" accessibilityRole="header" style={{ flex: 1 }}>
            {W.select}
          </Txt>
          <RoundButton label={W.done} onPress={onClose} testID="select-text-done">
            <CloseIcon color={c.text} />
          </RoundButton>
        </View>
        <ScrollView
          testID="select-text"
          contentContainerStyle={{ paddingHorizontal: S["space-4"] }}
        >
          {/* Selectable and never edited: the system's handles and its own Copy work here. */}
          <TextInput
            testID="select-text-field"
            value={text}
            editable={false}
            multiline
            scrollEnabled={false}
            keyboardAppearance={scheme}
            onSelectionChange={({ nativeEvent }) => setSelection(nativeEvent.selection)}
            style={{
              fontFamily: FONTS.regular,
              fontSize: TOUCH.bodyText,
              lineHeight: lineHeight(TOUCH.bodyText),
              color: c.text,
              padding: 0,
            }}
          />
        </ScrollView>
        <View
          style={{
            flexDirection: "row",
            flexWrap: "wrap",
            gap: S["space-2"],
            padding: S["space-4"],
          }}
        >
          {onAddToChat && (
            <Button
              testID="add-to-chat"
              label={W.addToChat}
              variant="primary"
              style={{ minHeight: TOUCH.taskRow }}
              onPress={() => {
                onAddToChat(selectedText(text, selection));
                onClose();
              }}
            />
          )}
          <Button
            testID="select-copy"
            label={W.copy}
            style={{ minHeight: TOUCH.taskRow }}
            onPress={() => void copyAndSay(selectedText(text, selection))}
          />
        </View>
      </SafeAreaView>
    </Modal>
  );
}
