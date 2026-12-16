// Update engine, opened from Settings (F-791): what the engine's update says in its phase
// (`presentation/engine-update.ts`) and its buttons, in the app's page sheet.
import { Modal, ScrollView, useWindowDimensions, View } from "react-native";
import {
  UPDATE_COMMAND,
  UPDATE_ENGINE,
  type UpdatePress,
  type UpdateView,
} from "../presentation/engine-update.ts";
import { FONTS, S, stacked, useTheme } from "../theme/index.ts";
import { CloseIcon } from "./icons.tsx";
import { useSheetAnimation } from "./motion.ts";
import { ClockRow, ScreenFrame, ScreenScrollHeader } from "./ScreenFrame.tsx";
import { Button, RoundButton, SHEET_TURNS, Txt } from "./ui.tsx";

// The command wraps only between its words (design rule 25): a hyphen iOS doesn't break at.
const SHOWN_COMMAND = UPDATE_COMMAND.replace("-", "‑");

export function EngineUpdateSheet({
  view,
  computer,
  onPress,
  onClose,
}: {
  view: UpdateView;
  computer: string;
  onPress: (press: UpdatePress) => void;
  onClose: () => void;
}) {
  const { c } = useTheme();
  const sheet = useSheetAnimation();
  const stack = stacked(useWindowDimensions().fontScale);
  const buttons = [
    ...view.secondary.map((button) => ({ ...button, variant: "default" as const })),
    ...(view.primary ? [{ ...view.primary, variant: "primary" as const }] : []),
  ];
  const heading = (
    <ClockRow style={{ flexDirection: "row", alignItems: "center", gap: S["space-3"] }}>
      <Txt
        accessibilityRole="header"
        size={22}
        weight="strong"
        testID="engine-update-heading"
        style={{ flex: 1 }}
      >
        {UPDATE_ENGINE}
      </Txt>
      <RoundButton label="Close" onPress={onClose} testID="engine-update-close">
        <CloseIcon color={c.text} />
      </RoundButton>
    </ClockRow>
  );
  return (
    <Modal
      supportedOrientations={SHEET_TURNS}
      visible
      presentationStyle="pageSheet"
      animationType={sheet}
      onRequestClose={onClose}
    >
      <ScreenFrame
        testID="engine-update-sheet"
        top={false}
        accessibilityViewIsModal
        style={{ flex: 1, backgroundColor: c.bg }}
      >
        {(sideIndicators) => (
          <>
            {sideIndicators && (
              <ScreenScrollHeader bodyID="engine-update-body">
                <View style={{ padding: S["space-4"], paddingBottom: S["space-3"] }}>
                  {heading}
                </View>
              </ScreenScrollHeader>
            )}
            <ScrollView
              testID="engine-update-body"
              contentContainerStyle={{
                padding: S["space-4"],
                paddingTop: sideIndicators ? 0 : S["space-4"],
                gap: S["space-3"],
              }}
              onAccessibilityEscape={onClose}
            >
              {!sideIndicators && heading}
              <View
                testID="engine-update-state"
                accessible
                accessibilityState={{ busy: view.busy === true }}
                style={{ gap: S["space-1"] }}
              >
                <Txt testID="engine-update-title" weight="medium">
                  {view.title}
                </Txt>
                {view.line && (
                  <Txt testID="engine-update-line" color="text-muted">
                    {view.line}
                  </Txt>
                )}
              </View>
              {view.still && <Txt testID="engine-update-still">{view.still}</Txt>}
              {buttons.length > 0 && (
                <View
                  style={{
                    flexDirection: stack ? "column" : "row",
                    justifyContent: "flex-end",
                    gap: S["space-2"],
                    paddingTop: S["space-2"],
                  }}
                >
                  {buttons.map(({ id, label, press, variant }) => (
                    <Button
                      key={id}
                      testID={id}
                      label={label}
                      variant={variant}
                      large={stack}
                      onPress={() => onPress(press)}
                    />
                  ))}
                </View>
              )}
              {view.run && (
                <Txt
                  testID="engine-update-run"
                  size={S["text-sm"]}
                  color="text-muted"
                  accessibilityLabel={`${view.run} ${UPDATE_COMMAND} on ${computer}.`}
                >
                  {`${view.run} `}
                  <Txt size={S["text-sm"]} color="text-muted" style={{ fontFamily: FONTS.mono }}>
                    {SHOWN_COMMAND}
                  </Txt>
                  {` on ${computer}.`}
                </Txt>
              )}
            </ScrollView>
          </>
        )}
      </ScreenFrame>
    </Modal>
  );
}
