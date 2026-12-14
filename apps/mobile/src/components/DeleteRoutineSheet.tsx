import { gatewayStamp, type ClawtrateState, type Routine } from "@clawtrate/core";
import { useEffect, useRef, useState } from "react";
import { Modal, ScrollView, useWindowDimensions, View } from "react-native";
import { atStart, machineName } from "../../../../packages/ui/src/format.ts";
import { notSentDelete } from "../../../../packages/ui/src/routines/refusals.ts";
import { deleteLastRunLine } from "../../../../packages/ui/src/routines/words.ts";
import { useRuntime } from "../runtime.ts";
import { S, stacked, useTheme } from "../theme/index.ts";
import { useSheetAnimation } from "./motion.ts";
import { ClockRow, ScreenFrame, ScreenScrollHeader } from "./ScreenFrame.tsx";
import { Button, SHEET_TURNS, Txt } from "./ui.tsx";

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function DeleteRoutineSheet({
  state,
  routine,
  listedOn,
  now: openedNow,
  onCancel,
  onDeleted,
}: {
  state: ClawtrateState;
  routine: Routine;
  listedOn: number;
  now?: number;
  onCancel: () => void;
  onDeleted: () => void;
}) {
  const { c } = useTheme();
  const sheet = useSheetAnimation();
  const { fontScale } = useWindowDimensions();
  const stack = stacked(fontScale);
  const { send, redact } = useRuntime();
  const who = atStart(redact(machineName(state.connection)));
  const [stamp] = useState(() => gatewayStamp(state.connection));
  const [status, setStatus] = useState<"idle" | "deleting" | "unknown" | "checking" | "present">(
    "idle",
  );
  const [error, setError] = useState<string | null>(null);
  const [now] = useState(() => openedNow ?? Date.now());
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const needsCheck = status === "unknown" || status === "checking";
  const last = deleteLastRunLine(routine, now);

  const remove = async () => {
    if (status === "deleting" || status === "checking") return;
    setStatus("deleting");
    setError(null);
    try {
      const result = await send({
        type: "removeRoutine",
        id: routine.id,
        listedOn,
        stamp,
      });
      if (!mounted.current) return;
      if (result.status === "removed") return onDeleted();
      if (result.status === "unknown") return setStatus("unknown");
      setError(result.status === "not-sent" ? notSentDelete(result.reason) : redact(result.error));
      setStatus("idle");
    } catch {
      if (mounted.current) setStatus("unknown");
    }
  };

  const check = async () => {
    if (status === "checking" || status === "deleting") return;
    setStatus("checking");
    setError(null);
    try {
      const fresh = await send({ type: "readRoutine", id: routine.id });
      if (!mounted.current) return;
      if (fresh === null) return onDeleted();
      setStatus("present");
    } catch (failure) {
      if (!mounted.current) return;
      setError(redact(errorText(failure)));
      setStatus("unknown");
    }
  };

  const close = () => {
    if (status !== "checking" && status !== "deleting") onCancel();
  };

  return (
    <Modal
      supportedOrientations={SHEET_TURNS}
      visible
      presentationStyle="pageSheet"
      animationType={sheet}
      onRequestClose={close}
    >
      <ScreenFrame
        testID="routine-delete-sheet"
        top={false}
        accessibilityViewIsModal
        style={{ flex: 1, backgroundColor: c.bg }}
      >
        {(sideIndicators) => (
          <>
            {sideIndicators && (
              <ScreenScrollHeader bodyID="routine-delete-scroll">
                <ClockRow style={{ padding: S["space-4"], paddingBottom: S["space-3"] }}>
                  <Txt
                    accessibilityRole="header"
                    size={22}
                    weight="strong"
                    testID="routine-delete-title"
                  >
                    Delete {redact(routine.name)}?
                  </Txt>
                </ClockRow>
              </ScreenScrollHeader>
            )}
            <ScrollView
              testID="routine-delete-scroll"
              contentContainerStyle={{
                padding: S["space-4"],
                paddingTop: sideIndicators ? 0 : S["space-4"],
                gap: S["space-3"],
              }}
              onAccessibilityEscape={close}
            >
              {!sideIndicators && (
                <ClockRow>
                  <Txt
                    accessibilityRole="header"
                    size={22}
                    weight="strong"
                    testID="routine-delete-title"
                  >
                    Delete {redact(routine.name)}?
                  </Txt>
                </ClockRow>
              )}
              <Txt testID="routine-delete-body" color="text-muted">
                It won&apos;t run again, and Clawtrate can&apos;t show its runs afterwards. {last}
              </Txt>

              {needsCheck || status === "present" ? (
                <View
                  testID="routine-delete-check"
                  style={{
                    backgroundColor: c["warn-soft"],
                    borderRadius: S["radius-md"],
                    padding: S["space-3"],
                  }}
                >
                  <Txt accessibilityRole="alert">
                    {needsCheck
                      ? `${who} didn't answer. This routine may have been deleted.`
                      : `${who} still lists this routine. The delete may still arrive.`}
                    {error ? ` Couldn't check: ${error}` : ""}
                  </Txt>
                </View>
              ) : (
                error && (
                  <View
                    testID="routine-delete-error"
                    style={{
                      backgroundColor: c["danger-soft"],
                      borderRadius: S["radius-md"],
                      padding: S["space-3"],
                    }}
                  >
                    <Txt accessibilityRole="alert" color="danger">
                      <Txt weight="strong" color="danger">
                        Couldn&apos;t delete it.
                      </Txt>{" "}
                      {error}
                    </Txt>
                  </View>
                )
              )}

              <View
                style={{
                  flexDirection: stack ? "column" : "row",
                  justifyContent: "flex-end",
                  gap: S["space-2"],
                  paddingTop: S["space-2"],
                }}
              >
                {needsCheck ? (
                  <>
                    <Button
                      testID="routine-delete-close"
                      label="Close"
                      large={stack}
                      disabled={status === "checking"}
                      onPress={close}
                    />
                    <Button
                      testID="routine-delete-check-button"
                      label={
                        status === "checking" ? "Checking…" : error ? "Check again" : "Check now"
                      }
                      variant="primary"
                      large={stack}
                      disabled={status === "checking"}
                      busy={status === "checking"}
                      onPress={() => void check()}
                    />
                  </>
                ) : (
                  <>
                    <Button
                      testID="routine-delete-cancel"
                      label="Cancel"
                      large={stack}
                      disabled={status === "deleting"}
                      onPress={close}
                    />
                    <Button
                      testID="routine-delete-confirm"
                      label={
                        status === "deleting"
                          ? "Deleting…"
                          : status === "present"
                            ? "Delete again"
                            : "Delete"
                      }
                      labelColor="danger"
                      large={stack}
                      disabled={status === "deleting"}
                      busy={status === "deleting"}
                      onPress={() => void remove()}
                      style={
                        status === "deleting"
                          ? undefined
                          : {
                              backgroundColor: c["danger-soft"],
                              borderWidth: 1,
                              borderColor: c["danger-line"],
                            }
                      }
                    />
                  </>
                )}
              </View>
            </ScrollView>
          </>
        )}
      </ScreenFrame>
    </Modal>
  );
}
