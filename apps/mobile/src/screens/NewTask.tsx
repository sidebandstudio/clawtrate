// A new task's chat before the task exists (visual-language.md, section 8, "A new task with no
// messages"): the bot's avatar and name and what Send does, with the composer ready where
// the connection writes, and the read-only line with its request for access where it doesn't. With
// a team, for a bot that takes no message of a Member's, a line says why in the composer's place,
// and on a device nobody marked yet the line that says so, with Mark as yours (`OthersChat`).
// The first message creates the task by core's rules (`createTask`): one task however often Send
// is pressed. While core creates it, the message shows with what became of it
// (`creationRow`): refused, Send again under the same key or Dismiss; not known, core's warning
// and the task list; created after its answer was lost, Open. Created at once, the new task's
// chat takes this one's place, unless the person has since gone elsewhere. Send and Send again go
// only to the gateway this screen was opened on (`sendWait`), and a Send again refused says why.
// Its composer has "@" as a task's does; "/" lists a task's own skills and commands, so it waits
// for the task.

import { WHILE_OPEN, type Bot, type ClawtrateState } from "@clawtrate/core";
import { useContext, useEffect, useLayoutEffect, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { ScreenFrame } from "../components/ScreenFrame.tsx";
import { KeyboardPadding } from "../components/KeyboardPadding.tsx";
import { canOperate } from "../../../../packages/ui/src/access.ts";
import { Access } from "../components/Access.tsx";
import { Avatar } from "../components/Avatar.tsx";
import { Composer, type AppEdit } from "../components/Composer.tsx";
import { useOutside } from "../components/ComposerMenu.tsx";
import { OthersChat, useMarkOffered } from "../components/OthersChat.tsx";
import { Outgoing } from "../components/Outgoing.tsx";
import { barBack } from "../presentation/vertical-bar.ts";
import { useVerticalBar, VerticalBar } from "../components/VerticalBar.tsx";
import { NavBar, NavBarScreen } from "../components/NavBar.tsx";
import { ChatMenuButton } from "../components/ChatMenuButton.tsx";
import type { MenuActions } from "../presentation/chat-menu.ts";
import { ChevronIcon } from "../components/icons.tsx";
import { StatusStrip } from "../components/Strip.tsx";
import { BackButton, Top } from "../components/Top.tsx";
import { secondaryLine, Txt, useSpoken, foldState } from "../components/ui.tsx";
import { useOpenedOn } from "../gateway-read.ts";
import {
  chatHere,
  COMPOSER_WORDS,
  newTaskBody,
  refusalWords,
  sendWait,
} from "../presentation/composer.ts";
import { APPS_WORDS } from "../presentation/apps.ts";
import { creationRow } from "../presentation/outbox.ts";
import { sharedMachineLabel } from "../machine.ts";
import { useRuntime } from "../runtime.ts";
import { engineMachine } from "../../../../packages/ui/src/format.ts";
import { S, useTheme } from "../theme/index.ts";

export function NewTask({
  state,
  bot,
  onBack,
  onCreated,
  backMenu,
  backLabel,
  choices,
  onSwitch,
  onOwnMark,
  starts,
  edit,
}: {
  state: ClawtrateState;
  bot: Bot;
  onBack: () => void;
  onCreated: (key: string) => void;
  backMenu?: MenuActions | undefined;
  backLabel?: string | undefined;
  choices?: Bot[] | undefined;
  onSwitch?: (botId: string) => void;
  /** Opens this device's row in Settings, where it can be marked as the owner's. */
  onOwnMark?: (() => void) | undefined;
  edit?: AppEdit | undefined;
  starts?: string | undefined;
}) {
  const { c } = useTheme();
  const bar = useContext(NavBarScreen);
  const navBar = bar !== null;
  // The field takes the focus once the push has ended: a keyboard raised as the page slides in
  // empties the bar's Back as the slide ends, and iOS draws it again (#3220).
  const [arrived, setArrived] = useState(!bar?.onShown);
  useEffect(() => {
    const stop = bar?.onShown?.(() => {
      stop?.();
      setArrived(true);
    });
    return stop;
  }, [bar]);
  // On the folded Duo iOS draws the system bar's items in the vertical bar: the rail is there
  // either way, and the page keeps clear of it.
  const rail = useVerticalBar();
  const vertical = rail && !navBar;
  const runtime = useRuntime();
  const { send, redact, drafts } = runtime;
  const machine = sharedMachineLabel(runtime);
  const [choosing, setChoosing] = useState(false);
  const draftOf = (botId: string) => `${starts === undefined ? "new" : "app"}:${botId}`;
  const [draft, setDraft] = useState(() => (edit ? `edit:${edit.id}` : draftOf(bot.id)));
  const field = drafts.place(state.connection, draft).key;
  useLayoutEffect(() => {
    if (starts !== undefined && !drafts.get(field)) drafts.set(field, starts);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, as the screen opens
  }, []);
  useLayoutEffect(() => () => drafts.closeNew(field), [drafts, field]);
  const newApp = starts === COMPOSER_WORDS.newAppStart;
  const title = newApp ? APPS_WORDS.newApp : COMPOSER_WORDS.newTask;
  const back = backLabel ?? redact(`Back to ${bot.name}'s tasks`);
  const writes = canOperate(state.connection);
  const marks = useMarkOffered(state.connection.onlyReads === true, state.connection);
  const others = chatHere({}, state.connection, marks && onOwnMark !== undefined).bar;
  const connected = state.connection.status === "connected";
  // The gateway this screen was opened on: its bot's new task goes only there.
  const opened = useOpenedOn(state.connection);
  const wait = sendWait(opened, state);
  // A touch above the composer closes its "@" menu.
  const outside = useOutside();
  // Why the last Send again was refused, and which creation's, until the next; it goes with that
  // creation.
  const [refusal, setRefusal] = useState<{ creationId: string; words: string } | null>(null);
  const creations = state.creations.filter((each) => each.botId === bot.id);
  const refused =
    refusal && creations.some((each) => each.id === refusal.creationId) ? refusal.words : null;
  useSpoken(refused !== null && `${COMPOSER_WORDS.notStarted} ${refused}`);
  const dismiss = (creationId: string) =>
    void send({ type: "dismissCreation", creationId }).catch(() => {});
  return (
    <ScreenFrame top={!navBar} rail={rail} style={{ flex: 1, backgroundColor: c.bg }}>
      <View style={{ flex: 1 }} onTouchStart={outside.tap}>
        {vertical && <VerticalBar actions={[barBack(back, onBack, "back", backMenu)]} />}
        {navBar && <NavBar title={title} />}
        {choices ? (
          <>
            <View
              style={{
                alignItems: "center",
                paddingVertical: S["space-2"],
                gap: S["space-1"],
                paddingHorizontal: 56,
              }}
            >
              {!vertical && !navBar && backMenu && (
                <ChatMenuButton
                  round
                  back
                  buttonLabel={back}
                  tint={c.text}
                  focus={false}
                  menu={backMenu.menu}
                  onChoose={({ nativeEvent }) =>
                    nativeEvent.id === "back" ? onBack() : backMenu.choose(nativeEvent)
                  }
                  style={{
                    position: "absolute",
                    left: S["space-3"],
                    top: S["space-2"],
                    width: 44,
                    height: 44,
                  }}
                />
              )}
              {!navBar && (
                <Txt weight="strong" accessibilityRole="header">
                  {title}
                </Txt>
              )}
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={[redact(`Choose bot, ${bot.name}`), machine]
                  .filter(Boolean)
                  .join(", ")}
                {...foldState(choosing)}
                testID="new-task-bot"
                onPress={() => setChoosing(!choosing)}
                hitSlop={S["space-2"]}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: S["space-1"],
                  paddingHorizontal: S["space-2"],
                  paddingVertical: S["space-1"],
                  backgroundColor: c["button-fill"],
                  ...secondaryLine(c),
                  borderRadius: 999,
                }}
              >
                <Avatar bot={bot} size={S["avatar-pill"]} />
                <Txt
                  weight="medium"
                  // As in a chat's header, until when its engine runs is never cut.
                  numberOfLines={machine?.endsWith(WHILE_OPEN) ? 2 : 1}
                  ellipsizeMode={machine ? "middle" : "tail"}
                  style={{ flexShrink: 1 }}
                >
                  {redact(bot.name)}
                  {machine && <Txt size={S["text-xs"]} color="text-muted">{` · ${machine}`}</Txt>}
                </Txt>
                <View style={{ transform: [{ rotate: choosing ? "-90deg" : "90deg" }] }}>
                  <ChevronIcon color={c["text-muted"]} />
                </View>
              </Pressable>
            </View>
            <StatusStrip state={state} taskKey={null} />
          </>
        ) : (
          <Top
            vertical={vertical || navBar}
            state={state}
            bot={bot}
            left={!vertical && !navBar && <BackButton label={back} onPress={onBack} />}
          />
        )}
        <ScrollView
          testID="new-task"
          // A drag puts the keyboard away; a tap on a creation's button acts at once.
          keyboardDismissMode="on-drag"
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{
            ...(choices && { flexGrow: 1, justifyContent: "center" }),
            paddingHorizontal: S["space-4"],
            paddingBottom: S["space-6"],
            gap: S["space-4"],
          }}
        >
          <View style={{ alignItems: "center", gap: S["space-2"], paddingTop: S["space-6"] }}>
            <Avatar bot={bot} size={S["avatar-hero"]} primary={bot.isDefault} centred />
            <Txt testID="new-task-name" weight="medium" accessibilityRole="header">
              {redact(bot.name)}
            </Txt>
            {!others && !(writes && bot.cantChat) && (
              <Txt
                testID="new-task-hint"
                size={S["text-sm"]}
                color="text-faint"
                style={{ textAlign: "center" }}
              >
                {redact((newApp ? APPS_WORDS.newHint : newTaskBody)(bot.name))}
              </Txt>
            )}
          </View>
          {creations.map((each) => {
            const row = creationRow(
              each,
              connected,
              writes && wait === null,
              engineMachine(state.connection),
            );
            return (
              <Outgoing
                key={each.id}
                row={{ ...row, text: redact(row.text), reason: row.reason && redact(row.reason) }}
                onAction={(command) => {
                  if (command === "showTasks") return onBack();
                  if (command === "dismissCreation") return dismiss(each.id);
                  if (command === "openTask") {
                    dismiss(each.id);
                    return each.key && onCreated(each.key);
                  }
                  setRefusal(null);
                  void send({ type: "retryCreation", creationId: each.id }).then(
                    ({ key }) => onCreated(key),
                    (error: unknown) =>
                      setRefusal({ creationId: each.id, words: refusalWords(error, redact) }),
                  );
                }}
              />
            );
          })}
          {refused !== null && (
            <View
              testID="new-task-refused"
              accessibilityRole="alert"
              style={{
                backgroundColor: c["danger-soft"],
                borderRadius: S["radius-md"],
                padding: S["space-3"],
              }}
            >
              <Txt size={S["text-sm"]} weight="medium">
                {COMPOSER_WORDS.notStarted}
              </Txt>
              <Txt size={S["text-sm"]} color="text-muted">
                {refused}
              </Txt>
            </View>
          )}
        </ScrollView>
      </View>
      <KeyboardPadding automaticOffset={navBar} style={{ flexShrink: 1 }}>
        {others ? (
          <OthersChat bar={others} stop={null} onNewChat={undefined} onMark={onOwnMark} />
        ) : writes && bot.cantChat ? (
          <View
            testID="cant-chat"
            accessible
            style={{
              marginHorizontal: S["space-4"],
              marginBottom: S["space-2"],
              paddingHorizontal: S["space-4"],
              paddingVertical: S["space-3"],
              borderRadius: 24,
              backgroundColor: c["bg-bubble"],
            }}
          >
            <Txt size={S["text-sm"]} color="text-muted">
              {bot.cantChatWhy ? redact(bot.cantChatWhy) : COMPOSER_WORDS.cantChat}
            </Txt>
          </View>
        ) : writes ? (
          <Composer
            bot={bot}
            taskKey={null}
            transcript={undefined}
            connected={connected}
            connection={state.connection}
            opened={opened}
            wait={wait}
            draft={draft}
            edit={edit}
            autoFocus={arrived}
            outside={outside}
            onCreated={onCreated}
          />
        ) : (
          <Access
            connection={state.connection}
            botName={bot.name}
            testID="read-only"
            style={{ marginHorizontal: S["space-4"], marginBottom: S["space-2"] }}
          />
        )}
        {choices && choosing && (
          <ScrollView
            horizontal
            keyboardShouldPersistTaps="always"
            showsHorizontalScrollIndicator={false}
            testID="choose-bot"
            style={{ flexGrow: 0 }}
            contentContainerStyle={{
              paddingHorizontal: S["space-3"],
              paddingBottom: S["space-2"],
              gap: S["space-2"],
            }}
          >
            {choices.map((other) => (
              <Pressable
                key={other.id}
                testID={`choose-${redact(other.id)}`}
                accessibilityRole="button"
                accessibilityState={{ selected: other.id === bot.id }}
                accessibilityLabel={redact(other.name)}
                onPress={() => {
                  setChoosing(false);
                  if (other.id === bot.id) return;
                  const destination = drafts.place(state.connection, draftOf(other.id)).key;
                  setDraft(drafts.moveNew(field, destination));
                  onSwitch?.(other.id);
                }}
                style={{
                  alignItems: "center",
                  padding: S["space-1"],
                  minWidth: 52,
                  borderRadius: S["radius-md"],
                  backgroundColor: other.id === bot.id ? c["bg-selected"] : "transparent",
                }}
              >
                <Avatar bot={other} size={32} />
                <Txt size={S["text-xs"]} color={other.id === bot.id ? "text" : "text-muted"}>
                  {redact(other.name)}
                </Txt>
              </Pressable>
            ))}
          </ScrollView>
        )}
      </KeyboardPadding>
    </ScreenFrame>
  );
}
