// A new task's chat before the task exists (visual-language.md, section 8, "A new task with no
// messages"): the bot's avatar, "Nothing here yet" and what to do, with the composer ready where
// the connection writes, and the read-only line with its request for access where it doesn't.
// The first message creates the task by core's rules (`createTask`): one task however often Send
// is pressed. While core creates it, the message shows with what became of it
// (`creationRow`): refused, Send again under the same key or Dismiss; not known, core's warning
// and the task list; created after its answer was lost, Open. Created at once, the new task's
// chat takes this one's place, unless the person has since gone elsewhere.

import type { Bot, ClawtrateState } from "@clawtrate/core";
import { KeyboardAvoidingView, ScrollView, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { canWrite } from "../../../../packages/ui/src/access.ts";
import { Access } from "../components/Access.tsx";
import { Avatar } from "../components/Avatar.tsx";
import { Composer } from "../components/Composer.tsx";
import { Outgoing } from "../components/Outgoing.tsx";
import { BackButton, PROTECTED_BAND, Top } from "../components/Top.tsx";
import { Txt } from "../components/ui.tsx";
import { draftKey } from "../drafts.ts";
import { newTaskBody } from "../presentation/composer.ts";
import { CONVERSATION_WORDS } from "../presentation/conversation-words.ts";
import { creationRow } from "../presentation/outbox.ts";
import { useRuntime } from "../runtime.ts";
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
  const { send, redact } = useRuntime();
  const writes = canWrite(state.connection);
  const connected = state.connection.status === "connected";
  const creations = state.creations.filter((each) => each.botId === bot.id);
  const dismiss = (creationId: string) =>
    void send({ type: "dismissCreation", creationId }).catch(() => {});
  return (
    <SafeAreaView
      edges={["top", "bottom", "left", "right"]}
      style={{ flex: 1, backgroundColor: c.bg }}
    >
      <View style={{ flex: 1 }}>
        <ScrollView
          testID="new-task"
          keyboardDismissMode="on-drag"
          contentContainerStyle={{
            paddingTop: PROTECTED_BAND,
            paddingHorizontal: S["space-4"],
            paddingBottom: S["space-6"],
            gap: S["space-4"],
          }}
        >
          <View style={{ alignItems: "center", gap: S["space-2"], paddingTop: S["space-6"] }}>
            <Avatar bot={bot} size={S["avatar-hero"]} primary={bot.isDefault} />
            <Txt weight="medium" accessibilityRole="header">
              {CONVERSATION_WORDS.emptyTitle}
            </Txt>
            <Txt size={S["text-sm"]} color="text-faint" style={{ textAlign: "center" }}>
              {redact(newTaskBody(bot.name))}
            </Txt>
          </View>
          {creations.map((each) => {
            const row = creationRow(each, connected, writes);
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
                  void send({ type: "retryCreation", creationId: each.id })
                    .then(({ key }) => onCreated(key))
                    .catch(() => {});
                }}
              />
            );
          })}
        </ScrollView>
        <Top
          overlay
          state={state}
          taskKey={null}
          bot={bot}
          left={<BackButton label={redact(`Back to ${bot.name}'s tasks`)} onPress={onBack} />}
        />
      </View>
      <KeyboardAvoidingView behavior="padding">
        {writes ? (
          <Composer
            bot={bot}
            taskKey={null}
            transcript={undefined}
            connected={connected}
            draftKey={draftKey(state.connection, `new:${bot.id}`)}
            autoFocus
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
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}
