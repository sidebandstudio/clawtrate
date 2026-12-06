// Select Text (F-243): a message's text in a sheet of its own, to select with the system's
// handles, with Copy and, where the connection writes, Add to Chat, which puts what is selected
// (all of it when nothing is) into the composer as a block quote (F-260). For a shortened message,
// it waits for the whole read and offers a retry if only the start is available. Under Reduce Motion, and
// until it is known to be off, the sheet fades in rather than sliding.

import { taskLinkMarkdown, type Task } from "@clawtrate/core";
import { CUT_WORDS } from "../../../../packages/ui/src/message-words.ts";
import * as Clipboard from "expo-clipboard";
import { useEffect, useState } from "react";
import { AccessibilityInfo, Modal, ScrollView, TextInput, View } from "react-native";
import { ClockRow, ScreenFrame, ScreenScrollHeader } from "../components/ScreenFrame.tsx";
import { CloseIcon } from "../components/icons.tsx";
import { Button, lineHeight, RoundButton, Txt } from "../components/ui.tsx";
import { MESSAGE_ACTION_WORDS as W, selectedText } from "../presentation/message-actions.ts";
import { FONTS, S, TOUCH, useTheme } from "../theme/index.ts";

/** Put text on the clipboard, and say whether it went there, as the desktop's copy does. */
export async function copyAndSay(text: string, success: string = W.copied): Promise<boolean> {
  const copied = await Clipboard.setStringAsync(text).catch(() => false);
  AccessibilityInfo.announceForAccessibilityWithOptions(copied ? success : W.notCopied, {
    queue: true,
  });
  return copied;
}

/** A task link goes to the clipboard only if it carries none of the credentials held here. */
export async function copyTaskLink(
  task: Pick<Task, "key" | "title">,
  gatewayId: string | null,
  redact: (text: string) => string,
): Promise<void> {
  const safe = redact(task.title) === task.title && redact(task.key) === task.key;
  const link = safe ? taskLinkMarkdown(task, gatewayId) : null;
  if (link && redact(link) === link) {
    await copyAndSay(link, "Copied link");
  } else {
    AccessibilityInfo.announceForAccessibilityWithOptions(W.notCopied, { queue: true });
  }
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
  result,
  whole,
  canUse,
  onRetry,
  onAddToChat,
  onClose,
}: {
  result: { text: string; failure?: string } | null;
  whole: boolean;
  canUse?: (() => boolean) | undefined;
  onRetry?: (() => void) | undefined;
  /** Where the connection writes: the words go into the composer as a block quote. */
  onAddToChat: ((words: string) => void) | null;
  onClose: () => void;
}) {
  const { c, scheme } = useTheme();
  const reduce = useReduceMotion();
  const [selection, setSelection] = useState<{ start: number; end: number } | null>(null);
  const field = result && (
    <TextInput
      testID="select-text-field"
      value={result.text}
      editable={false}
      multiline
      scrollEnabled={whole}
      keyboardAppearance={scheme}
      onSelectionChange={({ nativeEvent }) => setSelection(nativeEvent.selection)}
      style={{
        ...(whole ? { flex: 1, textAlignVertical: "top" } : {}),
        fontFamily: FONTS.regular,
        fontSize: TOUCH.bodyText,
        lineHeight: lineHeight(TOUCH.bodyText),
        color: c.text,
        padding: 0,
      }}
    />
  );
  return (
    <Modal
      visible
      animationType={reduce === false ? "slide" : "fade"}
      presentationStyle="pageSheet"
      onRequestClose={onClose}
    >
      <ScreenFrame
        testID="select-text-frame"
        top={false}
        style={{ flex: 1, backgroundColor: c.bg }}
      >
        <ScreenScrollHeader bodyID="select-text">
          <ClockRow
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
          </ClockRow>
        </ScreenScrollHeader>
        {result === null ? (
          <Txt
            testID="select-reading"
            size={S["text-base"]}
            color="text-muted"
            style={{ paddingHorizontal: S["space-4"] }}
          >
            {W.reading}
          </Txt>
        ) : (
          <>
            {result.failure !== undefined && (
              <View style={{ paddingHorizontal: S["space-4"], gap: S["space-2"] }}>
                <Txt testID="select-partial" size={S["text-base"]} color="text-muted">
                  {`${CUT_WORDS.notice} ${CUT_WORDS.readFailed} ${result.failure}`}
                </Txt>
                {onRetry && (
                  <Button
                    testID="select-retry"
                    label={W.tryAgain}
                    style={{ alignSelf: "flex-start", minHeight: TOUCH.taskRow }}
                    onPress={() => {
                      if (canUse?.() === false) return;
                      setSelection(null);
                      onRetry();
                    }}
                  />
                )}
              </View>
            )}
            {whole ? (
              <View testID="select-text" style={{ flex: 1, paddingHorizontal: S["space-4"] }}>
                {field}
              </View>
            ) : (
              <ScrollView
                testID="select-text"
                contentContainerStyle={{ paddingHorizontal: S["space-4"] }}
              >
                {field}
              </ScrollView>
            )}
          </>
        )}
        {result && (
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
                  if (canUse?.() === false) return;
                  onAddToChat(selectedText(result.text, selection));
                  onClose();
                }}
              />
            )}
            <Button
              testID="select-copy"
              label={result.failure === undefined ? W.copy : W.copyShown}
              style={{ minHeight: TOUCH.taskRow }}
              onPress={() => {
                if (canUse?.() === false) return;
                void copyAndSay(
                  selectedText(result.text, selection),
                  result.failure === undefined ? W.copied : W.copiedShown,
                );
              }}
            />
          </View>
        )}
      </ScreenFrame>
    </Modal>
  );
}
