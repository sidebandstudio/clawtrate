import {
  gatewayStamp,
  sameStamp,
  type ClawtrateState,
  type GatewayStamp,
  type Routine,
} from "@clawtrate/core";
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
import { Button, say, SHEET_TURNS, Txt } from "./ui.tsx";

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

const couldntDelete = "Couldn't delete it.";
const unanswered = (who: string) => `${who} didn't answer. This routine may have been deleted.`;

export type RoutineDeleteFailed = (stamp: GatewayStamp, name: string, text: string) => void;

type Question = {
  routine: Routine;
  listedOn: number;
  changed?: boolean;
  status?: "deleting" | "unknown" | "checking" | "present";
  error?: string;
};

export function useRoutineDelete(
  state: ClawtrateState,
  now: number,
  onDeleteFailed: RoutineDeleteFailed | undefined,
  onDeleted: (routine: Routine, undo?: { change: string; until: number }) => void,
) {
  const { send, client, redact } = useRuntime();
  const { connection, routines } = state;
  const { listedOn } = routines;
  const [questions, setQuestions] = useState<Question[]>([]);
  const question = questions[0];
  const sending = useRef(new Set<string>());
  const stamp = gatewayStamp(connection);
  const admin = canManage(connection);
  const immediate = deletesAtOnce(connection);
  const who = atStart(redact(machineName(connection)));
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    setQuestions([]);
    return () => {
      mounted.current = false;
    };
  }, [connection.gatewayId, connection.target]);

  // A second row can answer while the first is still asking what to do.
  const ask = (next: Question) =>
    setQuestions((all) =>
      all[0]?.routine.id === next.routine.id ? [next, ...all.slice(1)] : [...all, next],
    );
  const close = (id: string) => setQuestions((all) => all.filter((each) => each.routine.id !== id));
  const here = () => sameStamp(stamp, client.store.get().connection);
  const current = () => {
    const latest = client.store.get();
    return (
      sameStamp(stamp, latest.connection) &&
      latest.connection.status === "connected" &&
      latest.connection.hello === connection.hello &&
      latest.routines.listedOn === listedOn
    );
  };
  const canDelete = admin && (!question || question.listedOn === listedOn);
  const submit = async (routine: Routine) => {
    if (
      sending.current.has(routine.id) ||
      !canDelete ||
      !current() ||
      !client.store.get().connection.canManage
    )
      return;
    sending.current.add(routine.id);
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
    sending.current.delete(routine.id);
    if (result.status === "removed") {
      if (question && here()) close(routine.id);
      onDeleted(
        routine,
        result.restorable && result.change ? { change: result.change, until } : undefined,
      );
      return;
    }
    if (!here()) return;
    const report = (next: Question, text: string) => {
      if (mounted.current) ask(next);
      else onDeleteFailed?.(stamp, routine.name, text);
    };
    if (result.status === "conflict")
      report({ routine: result.current, listedOn, changed: true }, DELETE_CHANGED);
    else if (result.status === "unknown")
      report({ routine, listedOn, status: "unknown" }, unanswered(who));
    else {
      const error =
        result.status === "not-sent" ? notSentDelete(result.reason) : redact(result.error);
      report(
        { routine, listedOn, changed: question?.changed ?? false, error },
        `${couldntDelete} ${error}`,
      );
    }
  };
  const remove = (routine: Routine) => {
    if (!admin || question) return;
    if (immediate) void submit(routine);
    else ask({ routine, listedOn });
  };
  const check = async (routine: Routine) => {
    if (sending.current.has(routine.id) || !current()) return;
    sending.current.add(routine.id);
    ask({ routine, listedOn, status: "checking" });
    try {
      const fresh = await send({ type: "readRoutine", id: routine.id, stamp });
      if (!here()) return;
      if (!current()) ask({ routine, listedOn, status: "unknown" });
      else if (fresh === null) {
        close(routine.id);
        onDeleted(routine);
      } else {
        // Checking only establishes presence. Delete again must guard the version they saw.
        ask({ routine, listedOn, status: "present" });
      }
    } catch (failure) {
      if (here()) ask({ routine, listedOn, status: "unknown", error: redact(errorText(failure)) });
    } finally {
      sending.current.delete(routine.id);
    }
  };
  return {
    remove,
    sheet: question && (
      <DeleteRoutineSheet
        key={question.routine.id}
        question={question}
        connected={connection.status === "connected"}
        canDelete={canDelete}
        now={now}
        who={who}
        immediate={immediate}
        close={() => {
          if (!sending.current.has(question.routine.id)) close(question.routine.id);
        }}
        remove={() => void submit(question.routine)}
        check={() => void check(question.routine)}
      />
    ),
  };
}

function DeleteRoutineSheet({
  question: { routine: asked, changed: askedAgain, status, error },
  connected,
  canDelete,
  now: openedNow,
  who,
  immediate,
  close,
  remove,
  check,
}: {
  question: Question;
  connected: boolean;
  canDelete: boolean;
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
  // Whether iOS has it up: VoiceOver moving into the sheet would cut off anything said before.
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (open && askedAgain && cancelButton.current)
      AccessibilityInfo.sendAccessibilityEvent(cancelButton.current, "focus");
  }, [open, askedAgain, asked]);

  const needsCheck = status === "unknown" || status === "checking";
  const last = deleteLastRunLine(asked, now);
  const unsure =
    needsCheck || status === "present"
      ? (needsCheck
          ? unanswered(who)
          : `${who} still lists this routine. The delete may still arrive.`) +
        (error ? ` Couldn't check: ${error}` : "")
      : null;
  // Deleting at once, the sheet opens only to tell this, so it is said then too. Quiet while a
  // press is under way, so the same answer again is said again.
  const told =
    status === "deleting" || status === "checking"
      ? null
      : (unsure ?? (error ? `${couldntDelete} ${error}` : askedAgain ? DELETE_CHANGED : null));
  // After the focus above, which a queued announcement waits for.
  useEffect(() => {
    if (open && told) say(told);
  }, [open, told]);
  return (
    <Modal
      supportedOrientations={SHEET_TURNS}
      visible
      presentationStyle="pageSheet"
      animationType={sheet}
      onRequestClose={close}
      onShow={() => setOpen(true)}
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
              {askedAgain && unsure === null && (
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

              {unsure !== null ? (
                <View
                  testID="routine-delete-check"
                  style={{
                    backgroundColor: c["warn-soft"],
                    borderRadius: S["radius-md"],
                    padding: S["space-3"],
                  }}
                >
                  <Txt accessibilityRole="alert">{unsure}</Txt>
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
                        {couldntDelete}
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
                      disabled={!connected || status === "checking"}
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
                    {canDelete && (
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
                    )}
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
