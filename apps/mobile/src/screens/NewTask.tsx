// A new task's chat before the task exists (visual-language.md, section 8, "A new task with no
// messages"): the bot's avatar, "Nothing here yet" and what to do, with the composer ready where
// the connection writes, and the read-only line with its request for access where it doesn't.
// The first message creates the task by core's rules (`createTask`): one task however often Send
// is pressed. While core creates it, the message shows with what became of it
// (`creationRow`): refused, Send again under the same key or Dismiss; not known, core's warning
// and the task list; created after its answer was lost, Open. Created at once, the new task's
// chat takes this one's place, unless the person has since gone elsewhere. Send and Send again go
// only to the gateway this screen was opened on (`sendWait`), and a Send again refused says why.
// Its composer has "@" as a task's does; "/" lists a task's own skills and commands, so it waits
// for the task.

import type { Bot, ClawtrateState } from "@clawtrate/core";
import { useState } from "react";
import { ScrollView, View } from "react-native";
import { ScreenFrame } from "../components/ScreenFrame.tsx";
import { KeyboardPadding } from "../components/KeyboardPadding.tsx";
import { canWrite } from "../../../../packages/ui/src/access.ts";
import { Access } from "../components/Access.tsx";
import { Avatar } from "../components/Avatar.tsx";
import { Composer } from "../components/Composer.tsx";
import { useOutside } from "../components/ComposerMenu.tsx";
import { Outgoing } from "../components/Outgoing.tsx";
import { barBack } from "../presentation/vertical-bar.ts";
import { useVerticalBar, VerticalBar } from "../components/VerticalBar.tsx";
import { BackButton, Top } from "../components/Top.tsx";
import { Txt } from "../components/ui.tsx";
import { useOpenedOn } from "../gateway-read.ts";
import { COMPOSER_WORDS, newTaskBody, refusalWords, sendWait } from "../presentation/composer.ts";
import { CONVERSATION_WORDS } from "../presentation/conversation-words.ts";
import { creationRow } from "../presentation/outbox.ts";
import { useRuntime } from "../runtime.ts";
import { engineMachine } from "../../../../packages/ui/src/format.ts";
import { S, useTheme } from "../theme/index.ts";

export function NewTask({
  state,
  bot,
  onBack,
  onCreated,
}: {
  state: ClawtrateState;
  bot: Bot;
  onBack: () => void;
  onCreated: (key: string) => void;
}) {
  const { c } = useTheme();
  const vertical = useVerticalBar();
  const { send, redact } = useRuntime();
  const back = redact(`Back to ${bot.name}'s tasks`);
  const writes = canWrite(state.connection);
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
  const dismiss = (creationId: string) =>
    void send({ type: "dismissCreation", creationId }).catch(() => {});
  return (
    <ScreenFrame rail={vertical} style={{ flex: 1, backgroundColor: c.bg }}>
      <View style={{ flex: 1 }} onTouchStart={outside.tap}>
        {vertical && <VerticalBar actions={[barBack(back, onBack)]} />}
        <Top
          vertical={vertical}
          state={state}
          bot={bot}
          left={!vertical && <BackButton label={back} onPress={onBack} />}
        />
        <ScrollView
          testID="new-task"
          // A drag puts the keyboard away; a tap on a creation's button acts at once.
          keyboardDismissMode="on-drag"
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{
            paddingHorizontal: S["space-4"],
            paddingBottom: S["space-6"],
            gap: S["space-4"],
          }}
        >
          <View style={{ alignItems: "center", gap: S["space-2"], paddingTop: S["space-6"] }}>
            <Avatar bot={bot} size={S["avatar-hero"]} primary={bot.isDefault} centred />
            <Txt weight="medium" accessibilityRole="header">
              {CONVERSATION_WORDS.emptyTitle}
            </Txt>
            <Txt size={S["text-sm"]} color="text-faint" style={{ textAlign: "center" }}>
              {redact(newTaskBody(bot.name))}
            </Txt>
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
      <KeyboardPadding>
        {writes ? (
          <Composer
            bot={bot}
            taskKey={null}
            transcript={undefined}
            connected={connected}
            connection={state.connection}
            opened={opened}
            wait={wait}
            draft={`new:${bot.id}`}
            autoFocus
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
      </KeyboardPadding>
    </ScreenFrame>
  );
}
