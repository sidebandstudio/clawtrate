import { gatewayStamp, sameStamp, type ClawtrateState, type Routine } from "@clawtrate/core";
import { type ComponentRef, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  AccessibilityInfo,
  Modal,
  type Pressable,
  ScrollView,
  useWindowDimensions,
  View,
} from "react-native";
import { atStart, machineName } from "../../../../packages/ui/src/format.ts";
import { canManage, deletesAtOnce } from "../../../../packages/ui/src/routines/runnable.ts";
import { notSentDelete } from "../../../../packages/ui/src/routines/refusals.ts";
import {
  DELETE_CHANGED,
  deleteGuard,
  deleteLastRunLine,
} from "../../../../packages/ui/src/routines/words.ts";
import { useRuntime } from "../runtime.ts";
import { S, stacked, useTheme } from "../theme/index.ts";
import { useSheetAnimation } from "./motion.ts";
import { ClockRow, ScreenFrame, ScreenScrollHeader } from "./ScreenFrame.tsx";
import { Button, SHEET_TURNS, Txt } from "./ui.tsx";

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

type Question = {
  routine: Routine;
  changed?: boolean;
  status?: "deleting" | "unknown" | "checking" | "present";
  error?: string;
};

export function useRoutineDelete(
  state: ClawtrateState,
  now: number,
  onDeleted: (routine: Routine, undo?: { change: string; until: number }) => void,
) {
  const { send, client, redact } = useRuntime();
  const { connection, routines } = state;
  const { listedOn } = routines;
  const [question, ask] = useState<Question | null>(null);
  const sending = useRef(false);
  const stamp = gatewayStamp(connection);
  const admin = canManage(connection);
  const immediate = deletesAtOnce(connection);
  useLayoutEffect(() => {
    ask(null);
  }, [connection.gatewayId, connection.target, listedOn, admin]);

  const current = () => {
    const latest = client.store.get();
    return (
      canManage(latest.connection) &&
      sameStamp(stamp, latest.connection) &&
      latest.routines.listedOn === listedOn
    );
  };
  const submit = async (routine: Routine) => {
    if (sending.current || !current()) return;
    sending.current = true;
    if (question) ask({ ...question, status: "deleting" });
    // Count from the press so a slow answer can't extend the engine's hour.
    const until = Date.now() + 3_600_000;
    const result = await send({
      type: "removeRoutine",
      id: routine.id,
      ...deleteGuard(connection, routine),
      listedOn,
      stamp,
    }).catch(() => ({ status: "unknown" as const }));
    sending.current = false;
    if (result.status === "removed") {
      ask(null);
      onDeleted(
        routine,
        result.restorable && result.change ? { change: result.change, until } : undefined,
      );
      return;
    }
    if (!current()) return;
    if (result.status === "conflict") ask({ routine: result.current, changed: true });
    else if (result.status === "unknown") ask({ routine, status: "unknown" });
    else
      ask({
        routine,
        changed: question?.changed ?? false,
        error: result.status === "not-sent" ? notSentDelete(result.reason) : redact(result.error),
      });
  };
  const remove = (routine: Routine) => {
    if (!admin || question) return;
    if (immediate) void submit(routine);
    else ask({ routine });
  };
  const check = async (routine: Routine) => {
    if (sending.current || !current()) return;
    sending.current = true;
    ask({ routine, status: "checking" });
    try {
      const fresh = await send({ type: "readRoutine", id: routine.id });
      if (!current()) return;
      if (fresh === null) {
        ask(null);
        onDeleted(routine);
      } else ask({ routine, status: "present" });
    } catch (failure) {
      if (current()) ask({ routine, status: "unknown", error: redact(errorText(failure)) });
    } finally {
      sending.current = false;
    }
  };
  return {
    remove,
    sheet: question && (
      <DeleteRoutineSheet
        question={question}
        now={now}
        who={atStart(redact(machineName(connection)))}
        immediate={immediate}
        close={() => {
          if (!sending.current) ask(null);
        }}
        remove={() => void submit(question.routine)}
        check={() => void check(question.routine)}
      />
    ),
  };
}

function DeleteRoutineSheet({
  question: { routine: asked, changed: askedAgain, status, error },
  now: openedNow,
  who,
  immediate,
  close,
  remove,
  check,
}: {
  question: Question;
  now: number;
  who: string;
  immediate: boolean;
  close: () => void;
  remove: () => void;
  check: () => void;
}) {
  const { c } = useTheme();
  const sheet = useSheetAnimation();
  const { fontScale } = useWindowDimensions();
  const stack = stacked(fontScale);
  const { redact } = useRuntime();
  const [now] = useState(openedNow);
  const cancelButton = useRef<ComponentRef<typeof Pressable>>(null);
  useEffect(() => {
    if (askedAgain && cancelButton.current)
      AccessibilityInfo.sendAccessibilityEvent(cancelButton.current, "focus");
  }, [askedAgain, asked]);

  const needsCheck = status === "unknown" || status === "checking";
  const last = deleteLastRunLine(asked, now);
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
                    Delete {redact(asked.name)}?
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
                    Delete {redact(asked.name)}?
                  </Txt>
                </ClockRow>
              )}
              {askedAgain && !needsCheck && status !== "present" && (
                <View
                  testID="routine-delete-changed"
                  style={{
                    backgroundColor: c["warn-soft"],
                    borderRadius: S["radius-md"],
                    padding: S["space-3"],
                  }}
                >
                  <Txt accessibilityRole="alert">{DELETE_CHANGED}</Txt>
                </View>
              )}
              <Txt testID="routine-delete-body" color="text-muted">
                {immediate
                  ? last
                  : `It won't run again, and Clawtrate can't show its runs afterwards. ${last}`}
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
                      onPress={check}
                    />
                  </>
                ) : (
                  <>
                    <Button
                      testID="routine-delete-cancel"
                      ref={cancelButton}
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
                      onPress={remove}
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
