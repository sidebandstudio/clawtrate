// A new task's chat before the task exists (visual-language.md, section 8, "A new task with no
// messages"): the bot's avatar, "Nothing here yet" and what to do, with the composer ready. The
// first message creates the task by core's rules (`createTask`): one task however often Send is
// pressed, the same request asked again after a refusal. While it is being created the message
// shows as sent; then the new task's chat takes this one's place.

import type { Bot, ClawtrateState } from "@clawtrate/core";
import { KeyboardAvoidingView, ScrollView, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Avatar } from "../components/Avatar.tsx";
import { Composer } from "../components/Composer.tsx";
import { Outgoing } from "../components/Outgoing.tsx";
import { BackButton, PROTECTED_BAND, Top } from "../components/Top.tsx";
import { Txt } from "../components/ui.tsx";
import { draftKey } from "../drafts.ts";
import { newTaskBody } from "../presentation/composer.ts";
import { CONVERSATION_WORDS } from "../presentation/conversation-words.ts";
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
  const { redact } = useRuntime();
  const starting = state.creations.filter(
    (each) => each.botId === bot.id && (each.status === "creating" || each.status === "checking"),
  );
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
          {starting.map((each) => (
            <Outgoing
              key={each.id}
              taskKey=""
              row={{
                kind: "outgoing",
                id: each.id,
                text: redact(each.text),
                accepted: false,
                caption: null,
                reason: null,
                tone: null,
                actions: [],
              }}
            />
          ))}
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
        <Composer
          bot={bot}
          taskKey={null}
          transcript={undefined}
          connected={state.connection.status === "connected"}
          draftKey={draftKey(state.connection, `new:${bot.id}`)}
          autoFocus
          onCreated={onCreated}
        />
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}
