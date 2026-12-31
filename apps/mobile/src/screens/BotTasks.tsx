// A bot's task list (visual-language.md, section 12): the bot's avatar and name,
// then its task rows at touch size with the title, the time and at most one
// mark. Back returns to the bot’s conversation. "New task", shown only where the connection
// writes, opens the bot's empty chat. Beside the chat (iPhone Duo unfolded),
// the open task's row is marked as the selected one. The circle at a task's left
// settles it, touching and holding a task offers its actions, a swipe right offers
// Settle, and the bot's settled tasks are under the list, where the connection
// writes (components/TaskActions.tsx).

import { actionWords, type Bot, type ClawtrateState, type Task } from "@clawtrate/core";
import { LIST_WORDS, noTasksBody, taskLabel, TASK_WORDS } from "../presentation/summary.ts";
import { tasksCurrent, tasksToCome } from "../presentation/access.ts";
import type { SeenMap } from "../../../../packages/ui/src/unread.ts";
import { useState, type ReactElement } from "react";
import {
  FlatList,
  Pressable,
  StyleSheet,
  useWindowDimensions,
  View,
  type ListRenderItemInfo,
} from "react-native";
import {
  ScreenFrame,
  useScreenBottomInset,
  useSidePaneIndicators,
} from "../components/ScreenFrame.tsx";
import { Avatar } from "../components/Avatar.tsx";
import { PinIcon } from "../components/icons.tsx";
import { NameValueRow } from "../components/NameValueRow.tsx";
import { TaskTitleRow } from "../components/PriorityRow.tsx";
import { StateMark } from "../components/StateMark.tsx";
import { SwipeRow } from "../components/SwipeRow.tsx";
import { SettleCircle, useTaskActions } from "../components/TaskActions.tsx";
import { HeldMenu } from "../components/ChatMenuButton.tsx";
import { barAction, barBack } from "../presentation/vertical-bar.ts";
import { useVerticalBar, VerticalBar } from "../components/VerticalBar.tsx";
import { NavBar, useNavBar } from "../components/NavBar.tsx";
import { BackButton, Top } from "../components/Top.tsx";
import { Button, Name, Txt, UnreadDot } from "../components/ui.tsx";
import { COMPOSER_WORDS } from "../presentation/composer.ts";
import { TASKS_FAILED, tasksForBotList, taskRow, unreadSeenOnPhone } from "../lists.ts";
import { generationOf } from "../host/secrets.ts";
import { createKeyedDrawn, useCurrent } from "../presentation/kept.ts";
import { prepareChat } from "../prepare-chat.ts";
import { useRuntime } from "../runtime.ts";
import { S, stacked, TOUCH, useTheme } from "../theme/index.ts";

export function BotTasks({
  state,
  showStatus = true,
  besideChat = false,
  bot,
  seen,
  now,
  openKey = null,
  onBack,
  onOpenTask,
  onOpenMain,
  onProfile,
  onNewTask,
  onRoutines,
  onTaskGone = () => {},
  onOpenBeside,
  backLabel = TASK_WORDS.back,
}: {
  state: ClawtrateState;
  showStatus?: boolean;
  besideChat?: boolean;
  bot: Bot;
  seen: SeenMap;
  now: number;
  /** The task whose chat shows beside the list. */
  openKey?: string | null;
  onBack: () => void;
  onOpenTask: (key: string) => void;
  onOpenMain?: (() => void) | undefined;
  onProfile: () => void;
  onRoutines?: () => void;
  /** Open a new task's chat; absent where the connection does not write. */
  onNewTask?: (() => void) | undefined;
  /** This phone archived or deleted the task whose chat is open: back to the list. */
  onTaskGone?: (key: string) => void;
  onOpenBeside?: ((task: Task) => void) | undefined;
  /** Where Back goes, in words: Search while it is in the stack. */
  backLabel?: string;
}) {
  const indicators = useSidePaneIndicators(besideChat, true);
  const { c } = useTheme();
  const runtime = useRuntime();
  const { redact, drafts } = runtime;
  const saved = state.connection.engine ? drafts.list(state.connection.gatewayId) : undefined;
  const current = tasksCurrent(state);
  const tasks = state.tasksByBot[bot.id] ?? [];
  const actions = useTaskActions({
    state,
    bot,
    now,
    openKey,
    onTaskGone,
    onOpenBeside,
    onOpen: onOpenTask,
  });
  // The row swiped open: one at a time, closed by a scroll or a tap on any row.
  const [swiped, setSwiped] = useState<string | null>(null);
  const rows = tasksForBotList(bot, tasks, onOpenMain !== undefined);
  const unreadSeen = unreadSeenOnPhone(state, seen);
  const [cells] = useState(() => createKeyedDrawn<ReactElement>());
  const keys = new Set(rows.map((task) => task.key));
  cells.keep(keys);
  if (swiped !== null && !keys.has(swiped)) setSwiped(null);
  const open = useCurrent({ swiped, onOpenMain, onOpenTask })!;
  const generation = generationOf(redact);
  const stack = stacked(useWindowDimensions().fontScale);
  const navBar = useNavBar();
  // On the folded Duo iOS draws the system bar's items in the vertical bar: the rail is there
  // either way, and the page keeps clear of it.
  const rail = useVerticalBar();
  const vertical = rail && !navBar;
  const back = redact(backLabel);
  const foot = useScreenBottomInset();
  // The line after an action floats over the list's foot. The list keeps that much room at its end
  // so its last row scrolls clear of the line, and keeps it after the line goes: taking it back at
  // the list's end would pull the rows down under a tap (#4820).
  const [noticeRoom, setNoticeRoom] = useState(0);
  const renderItem = ({ item: task, index }: ListRenderItemInfo<Task>) => {
    const row = taskRow(task, seen, now, current, unreadSeen, state.connection.engine);
    const regenerating = actions.regenerating(task);
    const rowState = regenerating ? "working" : row.state;
    const nameShown = actions.title(task);
    const draft = saved?.get(task.key)?.text;
    const selected = task.key === openKey;
    const divided = besideChat && index > 0 && !selected && rows[index - 1]?.key !== openKey;
    const busy = actions.busy(task.key);
    const swipedOpen = swiped === task.key;
    return cells.draw(
      task.key,
      task,
      [
        runtime,
        generation,
        c,
        stack,
        task.isMain && bot,
        rowState,
        row.unread,
        row.time,
        regenerating,
        nameShown,
        draft,
        selected,
        divided,
        busy,
        swipedOpen,
        ...actions.rowInputs(task),
      ],
      () => {
        const key = redact(task.key);
        const title = redact(nameShown);
        const label = taskLabel({ ...task, title: nameShown }, rowState, row.unread);
        const spoken = [label, row.time, draft !== undefined && `Draft ${draft}`]
          .filter(Boolean)
          .join(", ");
        const nameProps = {
          testID: `task-title-${key}`,
          size: S["text-base"],
          weight: "strong",
          color: row.unread || rowState === "working" ? "text" : "text-muted",
          numberOfLines: stack ? undefined : 1,
        } as const;
        const waiting = rowState === "waiting";
        const name = <Name {...nameProps}>{title}</Name>;
        const pin = task.pinned ? (
          <View testID={`task-pin-${key}`} collapsable={false}>
            <PinIcon size={14} color={c["text-faint"]} />
          </View>
        ) : null;
        const time = row.time ? (
          <Txt
            testID={`task-time-${key}`}
            size={S["text-xs"]}
            color="text-faint"
            numberOfLines={stack ? undefined : 1}
            style={{
              fontVariant: ["tabular-nums"],
              ...(waiting && !stack && { alignSelf: "flex-end" }),
            }}
          >
            {row.time}
          </Txt>
        ) : null;
        const waitingRow = waiting ? (
          <NameValueRow
            label={title}
            labelProps={nameProps}
            state={{ label: actionWords.PHRASES.waitingForYou, tone: "connecting" }}
            valueProps={{ color: "warn" }}
          />
        ) : null;
        const swipe = actions.swipe(task, () => setSwiped(null));
        const circle = actions.circle(task);
        const { context, ...held } = actions.row(task, row.unread);
        const pressable = (
          <HeldMenu key={task.key} context={context}>
            <Pressable
              testID={`task-${key}`}
              accessibilityRole="button"
              accessibilityLabel={redact(spoken)}
              accessibilityState={{
                selected,
                busy: regenerating || busy,
              }}
              {...held}
              onPressIn={() => prepareChat(runtime, { botId: bot.id, key: task.key })}
              onPress={() => {
                if (open.swiped !== null) return setSwiped(null);
                if (task.isMain) open.onOpenMain?.();
                else open.onOpenTask(task.key);
              }}
              style={({ pressed }) => ({
                minHeight: TOUCH.taskRow,
                flexDirection: "row",
                alignItems: "center",
                gap: S["space-3"],
                paddingHorizontal: S["space-3"],
                ...(circle && { paddingLeft: TOUCH.taskRow }),
                paddingVertical: stack || waiting ? S["space-2"] : 0,
                borderRadius: S["radius-sm"],
                backgroundColor: pressed
                  ? c["bg-hover"]
                  : selected
                    ? c["bg-selected"]
                    : "transparent",
              })}
            >
              {divided && (
                <View
                  style={{
                    position: "absolute",
                    top: 0,
                    left: S["space-3"],
                    right: S["space-3"],
                    height: StyleSheet.hairlineWidth,
                    backgroundColor: c.border,
                  }}
                />
              )}
              {task.isMain && <Avatar bot={bot} size={S["avatar-pill"]} />}
              <View style={{ flex: 1, gap: 2 }}>
                {waiting ? (
                  <>
                    {pin ? (
                      <View
                        style={{
                          flexDirection: "row",
                          alignItems: "center",
                          gap: S["space-1"],
                        }}
                      >
                        {pin}
                        <View style={{ flex: 1 }}>{waitingRow}</View>
                      </View>
                    ) : (
                      waitingRow
                    )}
                    {time}
                  </>
                ) : stack ? (
                  <>
                    {pin ? (
                      <View
                        style={{
                          flexDirection: "row",
                          alignItems: "center",
                          gap: S["space-1"],
                        }}
                      >
                        {pin}
                        <View style={{ flex: 1 }}>{name}</View>
                      </View>
                    ) : (
                      name
                    )}
                    {time}
                  </>
                ) : (
                  <TaskTitleRow name={name} pin={pin} time={time} gap={S["space-3"]} />
                )}
                {draft !== undefined && (
                  <Txt color="text-muted" size={S["text-md"]} numberOfLines={1}>
                    Draft {redact(draft)}
                  </Txt>
                )}
              </View>
              {!waiting && (
                <View style={{ width: 12, alignItems: "center" }}>
                  {rowState ? (
                    <StateMark state={rowState} pulse={regenerating} />
                  ) : row.unread ? (
                    <UnreadDot />
                  ) : null}
                </View>
              )}
            </Pressable>
          </HeldMenu>
        );
        const drawn = circle ? (
          <View key={task.key}>
            {pressable}
            <SettleCircle circle={circle} />
          </View>
        ) : (
          pressable
        );
        return swipe.length === 0 ? (
          drawn
        ) : (
          <SwipeRow
            key={task.key}
            edge="leading"
            full
            actions={swipe}
            open={swipedOpen}
            onOpenChange={(opened) => setSwiped(opened ? task.key : null)}
          >
            {drawn}
          </SwipeRow>
        );
      },
    );
  };
  return (
    <ScreenFrame
      top={!navBar}
      rail={rail}
      pane={besideChat ? "list" : undefined}
      bottom={false}
      style={{ flex: 1, backgroundColor: c.bg }}
    >
      {vertical && (
        <VerticalBar
          actions={[
            barBack(back, onBack),
            ...(onNewTask
              ? [
                  barAction(
                    "new-task-button",
                    "square.and.pencil",
                    COMPOSER_WORDS.newTask,
                    "pinned",
                    onNewTask,
                  ),
                ]
              : []),
            ...(onRoutines
              ? [barAction("bot-routines", "clock", "Routines", "trailing", onRoutines)]
              : []),
          ]}
        />
      )}
      {navBar && (
        <NavBar
          title="Tasks"
          large
          items={[
            ...(onNewTask
              ? [
                  {
                    id: "new-task-button",
                    label: COMPOSER_WORDS.newTask,
                    symbol: "square.and.pencil",
                    onPress: onNewTask,
                  },
                ]
              : []),
            ...(onRoutines
              ? [{ id: "bot-routines", label: "Routines", symbol: "clock", onPress: onRoutines }]
              : []),
          ]}
        />
      )}
      <Top
        vertical={vertical || navBar}
        state={state}
        showStatus={showStatus}
        left={!vertical && <BackButton label={back} onPress={onBack} />}
      />
      <View style={{ flex: 1 }}>
        <FlatList
          data={rows}
          keyExtractor={(task) => task.key}
          initialNumToRender={12}
          windowSize={5}
          keyboardShouldPersistTaps={besideChat ? "handled" : "never"}
          {...indicators}
          testID={`bot-tasks-${redact(bot.id)}`}
          accessibilityLabel={redact(`${bot.name}'s tasks`)}
          onScrollBeginDrag={() => setSwiped(null)}
          contentContainerStyle={{
            paddingHorizontal: S["space-2"],
            paddingBottom: S["space-8"] + noticeRoom,
          }}
          ListHeaderComponent={
            <View
              style={{ alignItems: "center", gap: S["space-2"], paddingVertical: S["space-4"] }}
            >
              <Pressable
                testID="bot-name"
                accessibilityRole="button"
                accessibilityLabel={redact(bot.name)}
                accessibilityHint="Opens profile"
                onPress={() => onProfile()}
                style={({ pressed }) => ({
                  alignSelf: "stretch",
                  alignItems: "center",
                  gap: S["space-2"],
                  padding: S["space-2"],
                  minHeight: TOUCH.taskRow,
                  borderRadius: S["radius-md"],
                  backgroundColor: pressed ? c["bg-hover"] : "transparent",
                })}
              >
                <Avatar bot={bot} size={S["avatar-hero"]} primary={bot.isDefault} centred />
                <Name size={TOUCH.bodyText} weight="medium" style={{ textAlign: "center" }}>
                  {redact(bot.name)}
                </Name>
                {bot.theme && (
                  <Txt size={S["text-sm"]} color="text-faint" style={{ textAlign: "center" }}>
                    {redact(bot.theme)}
                  </Txt>
                )}
              </Pressable>
              {!vertical && !navBar && (onNewTask || onRoutines) && (
                <View
                  style={{
                    alignSelf: "stretch",
                    flexDirection: stack ? "column" : "row",
                    justifyContent: "center",
                    gap: S["space-2"],
                  }}
                >
                  {onNewTask && (
                    <Button
                      testID="new-task-button"
                      label={COMPOSER_WORDS.newTask}
                      variant="primary"
                      style={{ alignSelf: "center", minHeight: TOUCH.taskRow, flexShrink: 1 }}
                      onPress={onNewTask}
                    />
                  )}
                  {onRoutines && (
                    <Button
                      testID="bot-routines"
                      label="Routines"
                      style={{ alignSelf: "center", minHeight: TOUCH.taskRow, flexShrink: 1 }}
                      onPress={onRoutines}
                    />
                  )}
                </View>
              )}
            </View>
          }
          renderItem={renderItem}
          ListFooterComponent={
            <>
              {(rows.every((task) => task.isMain) || tasksToCome(state)) &&
                (state.discovery.status === "ready" ? (
                  <View style={{ padding: S["space-3"], gap: S["space-1"] }}>
                    <Txt weight="medium">{TASK_WORDS.none}</Txt>
                    <Txt size={S["text-sm"]} color="text-faint">
                      {redact(noTasksBody(bot.name))}
                    </Txt>
                  </View>
                ) : state.discovery.status === "error" ? (
                  <View style={{ padding: S["space-3"], gap: S["space-1"] }}>
                    <Txt weight="medium">{TASKS_FAILED}</Txt>
                  </View>
                ) : (
                  <Txt size={S["text-sm"]} color="text-faint" style={{ padding: S["space-3"] }}>
                    {tasksToCome(state) && state.connection.status !== "connected"
                      ? LIST_WORDS.partial
                      : TASK_WORDS.loading}
                  </Txt>
                ))}
              {actions.archived}
            </>
          }
        />
        {actions.notice && (
          <View
            testID="task-notice-float"
            pointerEvents="box-none"
            onLayout={({ nativeEvent }) =>
              setNoticeRoom((room) => Math.max(room, nativeEvent.layout.height))
            }
            style={{
              position: "absolute",
              left: 0,
              right: 0,
              bottom: 0,
              paddingHorizontal: S["space-2"],
              paddingBottom: foot + S["space-2"],
            }}
          >
            {actions.notice}
          </View>
        )}
      </View>
      {actions.sheet}
    </ScreenFrame>
  );
}
