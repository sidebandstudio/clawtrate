// A bot's tasks at the top of its profile, one tap from its chat: the main conversation, then
// pinned tasks, then the newest, up to lists.ts' PROFILE_TASKS. "Show all" opens the bot's task list,
// where a task's actions and the archived ones are.

import type { Bot, ClawtrateState } from "@clawtrate/core";
import { Pressable, View } from "react-native";
import type { SeenMap } from "../../../../packages/ui/src/unread.ts";
import { profileTasks, TASKS_FAILED, taskRows, unreadSeenOnPhone } from "../lists.ts";
import { COMPOSER_WORDS } from "../presentation/composer.ts";
import { TASK_WORDS } from "../presentation/summary.ts";
import { prepareChat } from "../prepare-chat.ts";
import { useRuntime } from "../runtime.ts";
import { S, TOUCH, useTheme } from "../theme/index.ts";
import { Avatar } from "./Avatar.tsx";
import { PinIcon } from "./icons.tsx";
import { TaskTitleRow } from "./PriorityRow.tsx";
import { StateMark } from "./StateMark.tsx";
import { Button, Name, Txt, UnreadDot } from "./ui.tsx";

export type ProfileTaskActions = {
  seen: SeenMap;
  now: number;
  onOpen: (key: string) => void;
  /** Absent where the connection does not write. */
  onNew?: (() => void) | undefined;
  onAll: () => void;
};

export function ProfileTasks({
  bot,
  state,
  seen,
  now,
  onOpen,
  onNew,
  onAll,
}: ProfileTaskActions & { bot: Bot; state: ClawtrateState }) {
  const { c } = useTheme();
  const runtime = useRuntime();
  const { redact } = runtime;
  const listed = profileTasks(bot, state.tasksByBot[bot.id]);
  const current = state.connection.status === "connected" && state.discovery.status === "ready";
  const rows =
    listed &&
    taskRows(
      listed.shown,
      seen,
      now,
      current,
      unreadSeenOnPhone(state, seen),
      state.connection.engine,
    );
  const more = listed?.more === true;
  return (
    <View style={{ gap: S["space-2"] }}>
      <Txt accessibilityRole="header" size={S["text-lg"]} weight="strong">
        Tasks
      </Txt>
      {rows ? (
        rows.map((row) => {
          const key = redact(row.task.key);
          return (
            <Pressable
              key={row.task.key}
              testID={`profile-task-${key}`}
              accessibilityRole="button"
              accessibilityLabel={redact(row.spoken)}
              onPressIn={() => prepareChat(runtime, { botId: bot.id, key: row.task.key })}
              onPress={() => onOpen(row.task.key)}
              style={({ pressed }) => ({
                minHeight: TOUCH.taskRow,
                flexDirection: "row",
                alignItems: "center",
                gap: S["space-3"],
                paddingHorizontal: S["space-3"],
                borderRadius: S["radius-md"],
                backgroundColor: pressed ? c["bg-selected"] : c["bg-bubble"],
              })}
            >
              {row.task.isMain && <Avatar bot={bot} size={S["avatar-pill"]} />}
              <View style={{ flex: 1 }}>
                <TaskTitleRow
                  gap={S["space-3"]}
                  name={
                    <Name
                      testID={`profile-title-${key}`}
                      weight="medium"
                      color={row.unread || row.state === "working" ? "text" : "text-muted"}
                    >
                      {redact(row.title)}
                    </Name>
                  }
                  pin={row.task.pinned ? <PinIcon size={14} color={c["text-faint"]} /> : null}
                  time={
                    row.time ? (
                      <Txt
                        testID={`profile-time-${key}`}
                        size={S["text-xs"]}
                        color="text-faint"
                        style={{ fontVariant: ["tabular-nums"] }}
                      >
                        {row.time}
                      </Txt>
                    ) : null
                  }
                />
              </View>
              <View style={{ width: 12, alignItems: "center" }}>
                {row.state ? <StateMark state={row.state} /> : row.unread ? <UnreadDot /> : null}
              </View>
            </Pressable>
          );
        })
      ) : (
        <Txt color="text-muted">
          {state.discovery.status === "error" ? TASKS_FAILED : TASK_WORDS.loading}
        </Txt>
      )}
      {(onNew || more) && (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: S["space-2"] }}>
          {onNew && (
            <Button
              testID="profile-new-task"
              label={COMPOSER_WORDS.newTask}
              spoken={redact(`New task for ${bot.name}`)}
              style={{ minHeight: TOUCH.taskRow }}
              onPress={onNew}
            />
          )}
          {more && (
            <Button
              testID="profile-all-tasks"
              label="Show all"
              spoken={redact(`Show all of ${bot.name}'s tasks`)}
              style={{ minHeight: TOUCH.taskRow }}
              onPress={onAll}
            />
          )}
        </View>
      )}
    </View>
  );
}
