// Update Clawtrate on a computer, opened from Settings (F-791) and from each line that says a
// computer needs the update (#8489): what the engine's update says in its phase
// (`presentation/engine-update.ts`) and its buttons, in the app's page sheet.
import { repairFor, type ConnectionState, type EngineUpdateState } from "@clawtrate/core";
import { useEffect, useState, useSyncExternalStore } from "react";
import { Modal, ScrollView, useWindowDimensions, View } from "react-native";
import { FIRST_RUN_WORDS } from "../../../../packages/ui/src/setup/first-run-words.ts";
import { computerName, sharedMachineInside } from "../machine.ts";
import {
  appUpdatesIt,
  mayUpdateEngine,
  UPDATE_COMMAND,
  updateAsked,
  updateEnded,
  updateOn,
  updatesWithApp,
  updateView,
  workingBots,
  type UpdatePress,
  type UpdateView,
} from "../presentation/engine-update.ts";
import { phoneMachine } from "../presentation/gateway-state.ts";
import { useRuntime, type Runtime } from "../runtime.ts";
import { S, stacked, TOUCH, useTheme } from "../theme/index.ts";
import { AgentCommand, OtherWays } from "./AgentUpdate.tsx";
import { CloseIcon } from "./icons.tsx";
import { EngineScene } from "./EngineScene.tsx";
import { useSheetAnimation } from "./motion.ts";
import { ClockRow, ScreenFrame, ScreenScrollHeader } from "./ScreenFrame.tsx";
import { Button, RoundButton, SHEET_TURNS, Txt } from "./ui.tsx";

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
    // At the largest text sizes the title takes lines of its own, under Close.
    <ClockRow
      style={{
        flexDirection: stack ? "column-reverse" : "row",
        alignItems: stack ? "flex-end" : "center",
        gap: S["space-3"],
      }}
    >
      <Txt
        accessibilityRole="header"
        size={22}
        weight="strong"
        testID="engine-update-heading"
        style={stack ? { alignSelf: "stretch" } : { flex: 1 }}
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
                  {view.line && (
                    <Txt
                      testID="engine-update-line"
                      color="text-muted"
                      style={scene && { textAlign: "center" }}
                    >
                      {view.line}
                    </Txt>
                  )}
                </View>
                {view.otherWays && (
                  <OtherWays
                    testID="engine-update-other-ways"
                    line={`Run this in Terminal on ${computer}.`}
                  >
                    <AgentCommand command={UPDATE_COMMAND} testID="engine-update-copy" />
                  </OtherWays>
                )}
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

/**
 * The sheet over any page, for `runtime`'s computer. It looks for a newer version as it opens,
 * unless the app there updates the engine.
 */
export function EngineUpdate({ runtime, onClose }: { runtime: Runtime; onClose: () => void }) {
  const { client, send, redact, engineSession } = runtime;
  const state = useSyncExternalStore(client.store.subscribe, client.store.get);
  const { connection, engineUpdate } = state;
  const connected = connection.status === "connected";
  const press = (command: UpdatePress) => void send(command).catch(() => {});
  const asked = updateAsked(engineUpdate);
  // Again once an update that was asked for is cleared, as Cancel does: nothing else is known then.
  useEffect(() => {
    if (!asked && !updatesWithApp(runtime)) press({ type: "checkEngineUpdate" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asked]);
  const gone = !mayUpdateEngine(runtime, connection) || !(connected || asked);
  useEffect(() => {
    if (gone) onClose();
  }, [gone, onClose]);
  if (gone) return null;
  const computer = sharedMachineInside(runtime) ?? redact(phoneMachine(connection, engineSession));
  const update = engineUpdate ?? { phase: "checking" };
  return (
    <EngineUpdateSheet
      view={
        appUpdatesIt(runtime, () => computerName(runtime), engineUpdate) ??
        updateView(update, { computer, working: workingBots(state).map(redact), connected })
      }
      update={update}
      computer={computer}
      version={connection.serverVersion}
      onPress={press}
      onClose={() => {
        if (updateEnded(engineUpdate)) press({ type: "dismissEngineUpdate" });
        onClose();
      }}
    />
  );
}

/**
 * Update beside a line that says this computer's Clawtrate is too old. `sheet` is drawn apart from
 * that line, which goes with the update's restart while the sheet still says how it ended.
 */
export function useEngineUpdate(connection: ConnectionState) {
  const runtime = useRuntime();
  const { redact, engineSession } = runtime;
  const [updating, setUpdating] = useState<Runtime | null>(null);
  const computer = sharedMachineInside(runtime) ?? redact(phoneMachine(connection, engineSession));
  const spoken = updateOn(computer);
  const open =
    connection.status === "connected" && mayUpdateEngine(runtime, connection)
      ? () => setUpdating(runtime)
      : null;
  return {
    computer,
    open,
    spoken,
    button: open && (
      <Button
        testID="engine-update-here"
        label={FIRST_RUN_WORDS.update}
        spoken={spoken}
        style={{ minHeight: TOUCH.taskRow }}
        onPress={open}
      />
    ),
    sheet: updating && <EngineUpdate runtime={updating} onClose={() => setUpdating(null)} />,
  };
}
