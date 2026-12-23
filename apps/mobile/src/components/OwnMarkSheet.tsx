// Mark this iPhone as yours, opened from a computer's page in Settings: the code and where it is
// typed, then how its request ended (`own-mark.ts`), in the app's page sheet.
import { useEffect } from "react";
import { AccessibilityInfo, Modal, ScrollView, useWindowDimensions, View } from "react-native";
import { OWN_MARK_WORDS as W } from "../../../../packages/ui/src/setup/own-mark-words.ts";
import type { MarkButton, OwnMarkView } from "../own-mark.ts";
import { FONTS, S, stacked, useTheme } from "../theme/index.ts";
import { CloseIcon } from "./icons.tsx";
import { useSheetAnimation } from "./motion.ts";
import { ClockRow, ScreenFrame, ScreenScrollHeader } from "./ScreenFrame.tsx";
import { Button, RoundButton, SHEET_TURNS, Txt } from "./ui.tsx";

/** A sheet's line that changes in place is read out as it does. */
function useSaid(words: string | null) {
  useEffect(() => {
    if (words) AccessibilityInfo.announceForAccessibilityWithOptions(words, { queue: true });
  }, [words]);
}

const copy = async (line: string) => {
  const { copyAndSay } = await import("../screens/SelectText.tsx");
  await copyAndSay(line, W.copied);
};

export function OwnMarkSheet({
  sheet,
  onPress,
  onClose,
}: {
  sheet: NonNullable<OwnMarkView["sheet"]>;
  onPress: (press: MarkButton["press"]) => void;
  onClose: () => void;
}) {
  const { c } = useTheme();
  const animation = useSheetAnimation();
  const stack = stacked(useWindowDimensions().fontScale);
  useSaid(sheet.kind === "end" ? sheet.text : null);
  useSaid(sheet.kind === "end" ? sheet.failed : null);
  const heading = (
    <ClockRow style={{ flexDirection: "row", alignItems: "center", gap: S["space-3"] }}>
      <Txt
        accessibilityRole="header"
        size={22}
        weight="strong"
        testID="own-mark-heading"
        style={{ flex: 1 }}
      >
        {sheet.title}
      </Txt>
      <RoundButton label="Close" onPress={onClose} testID="own-mark-close">
        <CloseIcon color={c.text} />
      </RoundButton>
    </ClockRow>
  );
  return (
    <Modal
      supportedOrientations={SHEET_TURNS}
      visible
      presentationStyle="pageSheet"
      animationType={animation}
      onRequestClose={onClose}
    >
      <ScreenFrame
        testID="own-mark-sheet"
        top={false}
        accessibilityViewIsModal
        style={{ flex: 1, backgroundColor: c.bg }}
      >
        {(sideIndicators) => (
          <>
            {sideIndicators && (
              <ScreenScrollHeader bodyID="own-mark-body">
                <View style={{ padding: S["space-4"], paddingBottom: S["space-3"] }}>
                  {heading}
                </View>
              </ScreenScrollHeader>
            )}
            <ScrollView
              testID="own-mark-body"
              contentContainerStyle={{
                padding: S["space-4"],
                paddingTop: sideIndicators ? 0 : S["space-4"],
                gap: S["space-3"],
              }}
              onAccessibilityEscape={onClose}
            >
              {!sideIndicators && heading}
              {sheet.kind === "code" ? (
                <>
                  <Txt testID="own-mark-where">{sheet.where}</Txt>
                  <Txt
                    testID="own-mark-code"
                    size={S["text-title"]}
                    accessibilityLabel={sheet.letters}
                    style={{ fontFamily: FONTS.mono }}
                  >
                    {sheet.halves}
                  </Txt>
                  <Txt color="text-muted" testID="own-mark-until">
                    {sheet.until}
                  </Txt>
                  {sheet.run && (
                    <Txt color="text-muted" testID="own-mark-run">
                      {sheet.run}
                    </Txt>
                  )}
                  {sheet.line && (
                    // At large text Copy fills the row, so the command goes above it, whole.
                    <View
                      style={{
                        flexDirection: stack ? "column" : "row",
                        alignItems: stack ? "stretch" : "center",
                        gap: S["space-2"],
                        padding: stack ? S["space-3"] : S["space-2"],
                        paddingLeft: S["space-3"],
                        borderRadius: S["radius-sm"],
                        backgroundColor: c["bg-inset"],
                      }}
                    >
                      {/* It wraps only between its words (design rule 25), and is read as typed.
                          Not selectable: its hyphens are drawn non-breaking, which Terminal doesn't
                          take as options; Copy gives the real line. */}
                      <Txt
                        testID="own-mark-command"
                        size={S["text-sm"]}
                        accessibilityLabel={sheet.line}
                        style={[{ fontFamily: FONTS.mono }, !stack && { flex: 1 }]}
                      >
                        {sheet.line.replaceAll("-", "\u2011")}
                      </Txt>
                      <Button
                        label={W.copy}
                        small
                        large={stack}
                        testID="own-mark-copy"
                        onPress={() => void copy(sheet.line!)}
                      />
                    </View>
                  )}
                  {sheet.orInApp && (
                    <Txt color="text-muted" testID="own-mark-or-in-app">
                      {sheet.orInApp}
                    </Txt>
                  )}
                </>
              ) : (
                <>
                  <Txt testID="own-mark-end">{sheet.text}</Txt>
                  {sheet.failed && (
                    <Txt color="danger" testID="own-mark-failed">
                      {sheet.failed}
                    </Txt>
                  )}
                  {sheet.button && (
                    <View
                      style={{
                        flexDirection: stack ? "column" : "row",
                        justifyContent: "flex-end",
                        paddingTop: S["space-2"],
                      }}
                    >
                      <Button
                        testID="own-mark-sheet-button"
                        label={sheet.button.label}
                        spoken={sheet.button.spoken}
                        variant="primary"
                        busy={sheet.button.busy}
                        large={stack}
                        onPress={() => onPress(sheet.button!.press)}
                      />
                    </View>
                  )}
                </>
              )}
            </ScrollView>
          </>
        )}
      </ScreenFrame>
    </Modal>
  );
}
