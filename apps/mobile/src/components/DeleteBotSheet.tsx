// Delete bot… on the iPhone (docs/parity.md F-050, F-276, F-464), in the desktop's words
// (`packages/ui/src/bots/delete-words.ts`): the sheet reads what the engine has of the bot, lists
// what goes and what stays, and sends one delete once the name is typed. A delete the engine
// answered drops the bot from the list, and the app goes Home on its own (`navigation.ts`).
import {
  confirmMatches,
  gatewayStamp,
  reviewOf,
  sameStamp,
  type Bot,
  type BotDeleteOutcome,
  type BotDeleteRead,
  type ClawtrateState,
  type GatewayStamp,
} from "@clawtrate/core";
import { useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  useWindowDimensions,
  View,
} from "react-native";
import {
  changedLine,
  confirmLabel,
  deletedOnClose,
  deleteLines,
  deleteOffer,
  finalLine,
  finalUndoLine,
  folderLabel,
  folderOption,
  keepsHeading,
  leadLine,
  removesHeading,
  resultView,
  ROUTINES_STOP,
  routineStopLine,
  routinesUndoLine,
  STOPS_WORK,
  TEAM_ROUTINES_PAUSE,
  undoable,
  undoLine,
  waitingLine,
} from "../../../../packages/ui/src/bots/delete-words.ts";
import { engineMachine } from "../../../../packages/ui/src/format.ts";
import { useRuntime } from "../runtime.ts";
import { FONTS, S, stacked, TOUCH, useTheme } from "../theme/index.ts";
import { useMinuteClock } from "./BotLine.tsx";
import { FastModeRow } from "./FastModeRow.tsx";
import { useSheetAnimation } from "./motion.ts";
import { ClockRow, ScreenFrame, useScreenInsets } from "./ScreenFrame.tsx";
import { HoldStackBack } from "./SwipeBack.tsx";
import { Button, SHEET_TURNS, Txt, useSpoken } from "./ui.tsx";

type Phase =
  | { at: "reading" }
  | { at: "read-failed"; message: string }
  | { at: "confirm"; read: BotDeleteRead; note: string | null; tone: "warn" | "danger" }
  | { at: "deleting"; read: BotDeleteRead }
  | { at: "result"; read: BotDeleteRead; outcome: BotDeleteOutcome };

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function DeleteBotSheet({
  bot,
  name,
  state,
  onClose,
  onStack,
}: {
  bot: Bot;
  /** The bot's name as the profile shows it. */
  name: string;
  state: ClawtrateState;
  onClose: () => void;
  /**
   * A sheet screen on the app's stack, not modals of its own: the result then shows in the same
   * sheet, which `short` makes as tall as what it holds.
   */
  onStack?: { short: () => void; deleted: (stamp: GatewayStamp) => void };
}) {
  const { c } = useTheme();
  const sheet = useSheetAnimation();
  const stack = stacked(useWindowDimensions().fontScale);
  const insets = useScreenInsets();
  const { send, redact, work } = useRuntime();
  const machine = engineMachine(state.connection);
  const on = machine === undefined ? undefined : redact(machine);
  const [phase, setPhase] = useState<Phase>({ at: "reading" });
  const [removeFolder, setRemoveFolder] = useState(false);
  const now = useMinuteClock(true);
  const [typed, setTyped] = useState("");
  // The result opens once the confirmation's sheet is gone: iOS presents one sheet at a time.
  const [sheetGone, setSheetGone] = useState(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // Every confirmation starts empty, with the folder kept: what was chosen for one read never
  // carries to another.
  const ask = (read: BotDeleteRead, note: string | null, tone: "warn" | "danger" = "warn") => {
    setTyped("");
    setRemoveFolder(false);
    setPhase({ at: "confirm", read, note, tone });
  };
  const load = () =>
    send({ type: "readBotDelete", botId: bot.id }).then(
      (read) => mounted.current && ask(read, read.listed ? null : `${name} is no longer on ${on}.`),
      (error: unknown) =>
        mounted.current && setPhase({ at: "read-failed", message: redact(errorText(error)) }),
    );
  const readAgain = () => {
    setPhase({ at: "reading" });
    void load();
  };
  useEffect(() => void load(), []); // eslint-disable-line react-hooks/exhaustive-deps

  const remove = (read: BotDeleteRead, deleteFiles: boolean) => {
    setPhase({ at: "deleting", read });
    send({
      type: "deleteBot",
      botId: bot.id,
      stamp: read.stamp,
      deleteFiles,
      reviewed: reviewOf(read),
      typed: typed.trim(),
      ...(read.seen !== undefined && { seen: read.seen }),
    }).then(
      (outcome) => {
        if (!mounted.current) return;
        if (outcome.kind === "not-sent")
          return ask(read, `Couldn't delete ${name}: ${redact(outcome.message)}`, "danger");
        if (outcome.kind === "unread")
          return setPhase({ at: "read-failed", message: outcome.message });
        if (outcome.kind === "changed") return ask(outcome.read, changedLine(name, outcome, on));
        if (onStack && undoable(read, deleteFiles, on) && deletedOnClose(outcome))
          return onStack.deleted(read.stamp);
        setPhase({ at: "result", read, outcome });
      },
      (error: unknown) => {
        // No answer came back, so nothing says the delete didn't go out.
        if (!mounted.current) return;
        const message = redact(errorText(error));
        setPhase({
          at: "result",
          read,
          outcome: { kind: "unconfirmed", message, deleteFiles, listed: null },
        });
      },
    );
  };

  const busy = phase.at === "deleting";
  const holdSwipe = useContext(HoldStackBack);
  useLayoutEffect(() => (busy && holdSwipe ? holdSwipe() : undefined), [busy, holdSwipe]);
  useLayoutEffect(() => {
    if (!onStack || phase.at !== "result") return;
    const { read, outcome } = phase;
    if (
      outcome.kind === "unconfirmed" &&
      undoable(read, outcome.deleteFiles, on) &&
      read.stamp.gatewayId === state.connection.gatewayId &&
      work?.bot(bot.id)?.status === "removed"
    )
      return onStack.deleted(read.stamp);
    onStack.short();
  }, [bot.id, on, onStack, phase, state.connection.gatewayId, work, state.bots]);
  const close = () => {
    if (!busy) onClose();
  };
  const read = phase.at === "confirm" || phase.at === "deleting" ? phase.read : null;
  const view = phase.at === "result" ? resultView(name, phase.outcome, on) : null;
  const unread =
    phase.at === "read-failed" &&
    `Couldn't read what ${name} has. ${phase.message} Clawtrate doesn't delete a bot without saying what goes.`;
  // A result in a sheet of its own is read as that sheet opens.
  useSpoken(unread, phase.at === "confirm" && phase.note, onStack && view?.title);
  const offer = deleteOffer(bot, state.connection);
  const offered = read !== null && read.listed && (busy || offer === "ready");
  const option = read && folderOption(name, read, on);
  const ticked = removeFolder && !!option?.enabled;
  const undo = !!onStack && !!read && undoable(read, ticked, on);
  const lines = read && deleteLines(name, read, ticked, on, undo);
  const teams = read?.listed
    ? [
        ...(read.waiting ?? []).map((each) => waitingLine(name, each)),
        ...(read.leads ?? []).map((each) => leadLine(name, each)),
      ]
    : [];
  const routines = read?.listed ? read.routines : undefined;
  const canDelete =
    offered &&
    !busy &&
    sameStamp(gatewayStamp(state.connection), read.stamp) &&
    confirmMatches(typed, read.confirm);

  const heading = (
    <Txt accessibilityRole="header" size={22} weight="strong" testID="bot-delete-title">
      {view?.title ?? `Delete ${name}?`}
    </Txt>
  );
  const list = (id: string, heading: string, items: string[]) => (
    <View testID={id} style={{ gap: S["space-1"] }}>
      <Txt weight="strong" accessibilityRole="header">
        {heading}
      </Txt>
      {items.map((line) => (
        <Txt key={line} color="text-muted">
          {`• ${line}`}
        </Txt>
      ))}
    </View>
  );
  const note = (text: string, tone: "warn" | "danger", id: string) => (
    <View
      testID={id}
      style={{
        backgroundColor: c[`${tone}-soft`],
        borderRadius: S["radius-md"],
        padding: S["space-3"],
      }}
    >
      <Txt accessibilityRole="alert">{text}</Txt>
    </View>
  );

  const card = view && (
    <View
      testID="bot-delete-result"
      accessibilityViewIsModal
      onAccessibilityEscape={onClose}
      style={{
        backgroundColor: c.bg,
        borderTopLeftRadius: S["radius-lg"],
        borderTopRightRadius: S["radius-lg"],
        padding: S["space-4"],
        paddingBottom: S["space-4"] + insets.bottom,
        gap: S["space-4"],
      }}
    >
      <ClockRow style={{ gap: S["space-2"] }}>
        {heading}
        {view.lines.map((line) => (
          <Txt key={line.text} color={line.tone ?? "text"}>
            {line.text}
          </Txt>
        ))}
      </ClockRow>
      <Button testID="bot-delete-cancel" label="Close" large onPress={onClose} />
    </View>
  );
  if (onStack && card) return card;
  const result = card && (
    <Modal
      supportedOrientations={SHEET_TURNS}
      visible={sheetGone}
      transparent
      animationType={sheet}
      onRequestClose={onClose}
    >
      <ScreenFrame bottom={false} style={{ flex: 1, justifyContent: "flex-end" }}>
        <Pressable
          accessible={false}
          onPress={() => onClose()}
          style={[StyleSheet.absoluteFill, { backgroundColor: c["bg-scrim"] }]}
        />
        {/* As tall as what it says, so the result isn't one line on an empty screen. */}
        {card}
      </ScreenFrame>
    </Modal>
  );

  const confirmation = (
    <ScreenFrame
      testID="bot-delete-sheet"
      top={false}
      accessibilityViewIsModal
      style={{ flex: 1, backgroundColor: c.bg }}
    >
      {/* On the Duo the clock and connection mark keep a column of their own down the side. */}
      {phase.at !== "result" && (
        <ClockRow style={{ flex: 1 }}>
          {/* As tall as what it holds, and shorter when that doesn't fit, so Delete and Cancel
                  stay in sight below it. */}
          <ScrollView
            testID="bot-delete-scroll"
            style={{ flexGrow: 0 }}
            automaticallyAdjustKeyboardInsets
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={{ padding: S["space-4"], gap: S["space-3"] }}
            onAccessibilityEscape={close}
          >
            {heading}
            {phase.at === "reading" && (
              <Txt color="text-muted">
                Reading what {name} has on {on}…
              </Txt>
            )}
            {unread && note(unread, "danger", "bot-delete-read-failed")}
            {read && (
              <Txt testID="bot-delete-lead">
                {undoLine(name, undo && "while-gone", read.arriving)}
              </Txt>
            )}
            {teams.length > 0 && (
              <View testID="bot-delete-teams" style={{ gap: S["space-3"] }}>
                {teams.map((line) => (
                  <Txt key={line}>{line}</Txt>
                ))}
              </View>
            )}
            {routines && routines.on.length > 0 && (
              <View style={{ gap: S["space-2"] }}>
                {list(
                  "bot-delete-routines",
                  ROUTINES_STOP,
                  routines.on.map((each) => routineStopLine(each, now)),
                )}
                {routines.on.some((each) => each.lead !== undefined) && (
                  <Txt color="text-muted">{TEAM_ROUTINES_PAUSE}</Txt>
                )}
                {undo && <Txt color="text-muted">{routinesUndoLine(routines)}</Txt>}
              </View>
            )}
            {phase.at === "confirm" &&
              phase.note &&
              note(phase.note, phase.tone, "bot-delete-note")}
            {read?.listed && lines && option && (
              <>
                {list("bot-delete-goes", removesHeading(on), lines.goes)}
                {option.shown && (
                  <FastModeRow
                    id="bot-delete-folder"
                    label={folderLabel(on)}
                    line={option.line}
                    on={ticked}
                    disabled={!option.enabled || busy}
                    onSwitch={setRemoveFolder}
                  />
                )}
                {!option.shown && option.line && <Txt color="text-muted">{option.line}</Txt>}
                {list("bot-delete-stays", keepsHeading(on), lines.stays)}
              </>
            )}
            {read?.listed &&
              offer === "offline" &&
              !busy &&
              note(
                `Not connected to ${on}. Deleting ${name} needs the connection.`,
                "warn",
                "bot-delete-offline",
              )}
            {offered && (
              <View style={{ gap: S["space-2"] }}>
                <Txt testID="bot-delete-final" weight="strong" color="danger">
                  {undo ? finalUndoLine(name) : finalLine(name, ticked, on)}
                </Txt>
                <Txt testID="bot-delete-stops" color="text-muted">
                  {STOPS_WORK}
                </Txt>
                <Txt weight="medium" accessibilityElementsHidden>
                  {confirmLabel(read.confirm)}
                </Txt>
                <TextInput
                  testID="bot-delete-type"
                  accessibilityLabel={confirmLabel(read.confirm)}
                  value={typed}
                  onChangeText={setTyped}
                  editable={!busy}
                  autoCapitalize="none"
                  autoCorrect={false}
                  spellCheck={false}
                  style={{
                    minHeight: S["tap-min"],
                    paddingHorizontal: S["space-3"],
                    backgroundColor: c["bg-inset"],
                    borderRadius: S["radius-sm"],
                    color: c.text,
                    fontFamily: FONTS.regular,
                    fontSize: TOUCH.bodyText,
                  }}
                />
              </View>
            )}
          </ScrollView>
          <View
            style={{
              flexDirection: stack ? "column" : "row",
              justifyContent: "flex-end",
              gap: S["space-2"],
              paddingHorizontal: S["space-4"],
              paddingBottom: S["space-4"],
            }}
          >
            <Button
              testID="bot-delete-cancel"
              label={offered ? "Cancel" : "Close"}
              large={stack}
              disabled={busy}
              onPress={close}
            />
            {phase.at === "read-failed" && (
              <Button
                testID="bot-delete-retry"
                label="Read again"
                large={stack}
                onPress={readAgain}
              />
            )}
            {offered && (
              <Button
                testID="bot-delete-confirm"
                label={busy ? `Deleting ${name}…` : `Delete ${name}`}
                labelColor="danger"
                large={stack}
                disabled={!canDelete}
                busy={busy}
                onPress={() => remove(read, ticked)}
                style={
                  canDelete
                    ? {
                        backgroundColor: c["danger-soft"],
                        borderWidth: 1,
                        borderColor: c["danger-line"],
                      }
                    : undefined
                }
              />
            )}
          </View>
        </ClockRow>
      )}
    </ScreenFrame>
  );
  if (onStack) return confirmation;
  return (
    <>
      <Modal
        supportedOrientations={SHEET_TURNS}
        visible={phase.at !== "result"}
        presentationStyle="pageSheet"
        animationType={sheet}
        onRequestClose={close}
        onDismiss={() => setSheetGone(true)}
      >
        {confirmation}
      </Modal>
      {result}
    </>
  );
}
