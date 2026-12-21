// Update Clawtrate on a computer, opened from Settings (F-791): what the engine's update says in its phase
// (`presentation/engine-update.ts`) and its buttons, in the app's page sheet.
import { repairFor, type EngineUpdateState } from "@clawtrate/core";
import { Modal, ScrollView, useWindowDimensions, View } from "react-native";
import {
  UPDATE_COMMAND,
  updateAsked,
  updateOn,
  type UpdatePress,
  type UpdateView,
} from "../presentation/engine-update.ts";
import { FONTS, S, stacked, useTheme } from "../theme/index.ts";
import { CloseIcon } from "./icons.tsx";
import { EngineScene } from "./EngineScene.tsx";
import { useSheetAnimation } from "./motion.ts";
import { ClockRow, ScreenFrame, ScreenScrollHeader } from "./ScreenFrame.tsx";
import { Button, RoundButton, SHEET_TURNS, Txt } from "./ui.tsx";

// The command wraps only between its words (design rule 25): a hyphen iOS doesn't break at.
const SHOWN_COMMAND = UPDATE_COMMAND.replace("-", "\u2011");

/** The grey sentence, the command it names, if any, in the code face and read as typed. */
function Line({ text, centered }: { text: string; centered: boolean }) {
  const [before, after] = text.split(UPDATE_COMMAND);
  return (
    <Txt
      testID="engine-update-line"
      color="text-muted"
      accessibilityLabel={text}
      style={centered && { textAlign: "center" }}
    >
      {before}
      {after !== undefined && (
        <>
          <Txt color="text-muted" style={{ fontFamily: FONTS.mono }}>
            {SHOWN_COMMAND}
          </Txt>
          {after}
        </>
      )}
    </Txt>
  );
}

export function EngineUpdateSheet({
  view,
  update,
  computer,
  version,
  onPress,
  onClose,
}: {
  view: UpdateView;
  update: EngineUpdateState;
  computer: string;
  version: string | null;
  onPress: (press: UpdatePress) => void;
  onClose: () => void;
}) {
  const { c } = useTheme();
  const sheet = useSheetAnimation();
  const stack = stacked(useWindowDimensions().fontScale);
  const scene = repairFor(update);
  const running =
    update.phase === "updated"
      ? update.to
      : update.phase === "rolled-back"
        ? update.version
        : version;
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
        {update.phase === "available" || updateAsked(update)
          ? updateOn(computer)
          : "Software update"}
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
                flexGrow: 1,
                padding: S["space-4"],
                paddingTop: sideIndicators ? 0 : S["space-4"],
                gap: S["space-3"],
              }}
              onAccessibilityEscape={onClose}
            >
              {!sideIndicators && heading}
              <View
                style={{
                  gap: S["space-3"],
                  ...(scene && {
                    flexGrow: 1,
                    justifyContent: "center",
                    paddingBottom: S["space-4"],
                  }),
                }}
              >
                {scene && <EngineScene phase={scene} version={running} />}
                <View style={{ gap: S["space-1"] }}>
                  <Txt
                    testID="engine-update-title"
                    weight={scene ? "strong" : "medium"}
                    style={scene && { textAlign: "center" }}
                    accessibilityState={{ busy: view.busy === true }}
                  >
                    {view.title}
                  </Txt>
                  {update.phase === "available" && (
                    <Txt color="text-muted" testID="engine-update-installed">
                      {`Installed version ${update.current}`}
                    </Txt>
                  )}
                  {view.line && <Line text={view.line} centered={!!scene} />}
                </View>
                {buttons.length > 0 && (
                  <View
                    style={{
                      flexDirection: stack ? "column" : "row",
                      justifyContent: scene ? "center" : "flex-end",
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
              </View>
            </ScrollView>
          </>
        )}
      </ScreenFrame>
    </Modal>
  );
}
