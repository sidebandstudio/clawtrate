import {
  botMainConversationKey,
  gatewayStamp,
  createStore,
  type Bot,
  type ClawtrateState,
  type Task,
  WHILE_OPEN,
} from "@clawtrate/core";
import { LIST_WORDS, listNote, TASK_WORDS } from "../presentation/summary.ts";
import { tasksToCome } from "../presentation/access.ts";
import type { SeenMap } from "../../../../packages/ui/src/unread.ts";
import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";
import {
  LayoutAnimation,
  Pressable,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
  type FlatList,
  type FlatListProps,
} from "react-native";
import { macSession } from "../../../../packages/ui/src/settings/mac-session.ts";
import { shownStamp } from "../../../../packages/ui/src/stamp.ts";
import { macRun, MacSessionRow } from "../components/MacSessionRow.tsx";
import { useHomeRefresh } from "../components/HomeRefresh.tsx";
import { ScreenFrame, useSidePaneIndicators } from "../components/ScreenFrame.tsx";
import type { FirstBotFlow } from "../presentation/first-bot.ts";
import { FirstBot } from "./FirstBot.tsx";
import { StarterCard } from "../components/StarterCard.tsx";
import { Avatar } from "../components/Avatar.tsx";
import { HeldMenu } from "../components/ChatMenuButton.tsx";
import { useBotActions, type HeldBot } from "../components/BotActions.tsx";
import { ChevronIcon, HouseIcon } from "../components/icons.tsx";
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { useReduceMotion } from "../components/motion.ts";
import { loadFolded, toggleFolded, UNFOLDED_KEY } from "../folded.ts";
import { READS_STORE } from "../reads-store.ts";
import {
  conversationRows,
  TASKS_SHOWN,
  type ConversationRow,
  type MoreRow,
} from "../presentation/conversation-list.ts";
import { SwipeRow, type SwipeAction } from "../components/SwipeRow.tsx";
import { SettleCircle, type Circle, type HeldRow } from "../components/TaskActions.tsx";
import { canOperate } from "../../../../packages/ui/src/access.ts";
import { makesBots } from "../../../../packages/ui/src/whose.ts";
import {
  AppsIcon,
  ClockIcon,
  ComposeIcon,
  PinIcon,
  PlusIcon,
  SortIcon,
} from "../components/icons.tsx";
import { AppTile } from "../components/AppTile.tsx";
import { APPS_WORDS, keptApps } from "../presentation/apps.ts";
import { useVerticalBar, VerticalBar } from "../components/VerticalBar.tsx";
import { barBack, barAction } from "../presentation/vertical-bar.ts";
import {
  BackButton,
  SearchButton,
  SettingsButton,
  settingsButtonLabel,
  settingsButtonValue,
  settingsDotTone,
  Top,
} from "../components/Top.tsx";
import {
  Button,
  Dot,
  dotColor,
  Name,
  RoundButton,
  Txt,
  UnreadDot,
  foldState,
} from "../components/ui.tsx";
import { NavBar, useNavBar } from "../components/NavBar.tsx";
import { GATEWAY_APPEARANCE, gatewayState, phoneMachine } from "../presentation/gateway-state.ts";
import { StateMark } from "../components/StateMark.tsx";
import { PriorityRow } from "../components/PriorityRow.tsx";
import { BotTaskHosts, HostedList, type TaskActions } from "./ConversationList.tsx";
import {
  homeModel,
  unreadSeenOnPhone,
  needsList,
  newTaskBots,
  type homeWork,
  type WorkRow,
  type BotRow,
} from "../lists.ts";
import { needsYouRows, settledAfter } from "../../../../packages/ui/src/needs-you/fold.ts";
import {
  moreLine,
  NEEDS_YOU,
  NO_LONGER_WAITING,
  type NeedsYouRow,
} from "../../../../packages/ui/src/needs-you/words.ts";
import { BOT_ACTION_WORDS, hiddenToggleWords, movesAt } from "../presentation/bot-actions.ts";
import { homeTeams } from "../presentation/bot-teams.ts";
import { settled } from "../engine.ts";
import { prepareChat } from "../prepare-chat.ts";
import { useRuntime } from "../runtime.ts";
import { sharedMachineInside, sharedMachineLabel } from "../machine.ts";
import { FONTS, S, stacked, TOUCH, useTheme } from "../theme/index.ts";
import { engineMachine, rowTime } from "../../../../packages/ui/src/format.ts";

type Swipe = { actions: SwipeAction[]; open: boolean; onOpenChange: (open: boolean) => void };

type BotItem = { row: BotRow; onOpen: () => void; held: HeldBot; animate: boolean };

function Row({
  row,
  onOpen,
  held: { context, ...held },
  animate,
  compact = false,
  pinned = false,
  divided = false,
  selected = false,
}: BotItem & { compact?: boolean; pinned?: boolean; selected?: boolean; divided?: boolean }) {
  const { c } = useTheme();
  const runtime = useRuntime();
  const { redact } = runtime;
  const machine = sharedMachineLabel(runtime);
  const { fontScale } = useWindowDimensions();
  const stack = stacked(fontScale);
  const nameText = redact(row.name);
  // One line, so the width the row measures is the whole label's.
  const labelText = row.label ? redact(row.label).replace(/\s+/g, " ") : null;
  const name = (
    <Name
      testID={`${pinned ? "pin" : "bot"}-name-${redact(row.bot.id)}`}
      size={TOUCH.bodyText}
      weight="strong"
      numberOfLines={stack ? undefined : 1}
    >
      {nameText}
    </Name>
  );
  const label = labelText && (
    <Txt
      testID={`bot-label-${redact(row.bot.id)}`}
      size={S["text-xs"]}
      color="text-muted"
      numberOfLines={stack ? undefined : 1}
    >
      {labelText}
    </Txt>
  );
  const pill = { backgroundColor: c["bg-bubble"], borderRadius: 999, paddingVertical: 1 };
  // Under Needs you and Recent, a working bot reads as Recent's working task does.
  const working = compact && row.state === "working";
  const time = row.time ? (
    <Txt
      testID={`bot-time-${redact(row.bot.id)}`}
      size={S["text-xs"]}
      color={working ? "text-muted" : "text-faint"}
      numberOfLines={1}
      style={{ fontVariant: ["tabular-nums"] }}
    >
      {working ? "Working" : row.time}
    </Txt>
  ) : null;
  const preview = (machine || row.preview !== "") && (
    <Txt
      testID={`bot-preview-${redact(row.bot.id)}`}
      size={S["text-md"]}
      color="text-muted"
      // Until when its engine runs is never cut, and what was said last still shows after it.
      numberOfLines={(stack ? 2 : 1) * (machine?.endsWith(WHILE_OPEN) ? 2 : 1)}
      style={{ flex: 1 }}
    >
      {[machine, redact(row.preview)].filter(Boolean).join(" · ")}
    </Txt>
  );
  return (
    <HeldMenu context={context}>
      <Pressable
        testID={`${pinned ? "pin" : "bot"}-${redact(row.bot.id)}`}
        accessibilityRole="button"
        accessibilityLabel={redact(machine ? `${row.spoken}, ${machine}` : row.spoken)}
        accessibilityState={{ selected }}
        {...held}
        onPressIn={() => prepareChat(runtime, { botId: row.bot.id })}
        onPress={() => onOpen()}
        style={({ pressed }) => ({
          minHeight: TOUCH.row,
          flexDirection: "row",
          alignItems: stack ? "flex-start" : "center",
          gap: S["space-3"],
          paddingHorizontal: compact ? S["space-3"] : 10,
          paddingVertical: stack ? S["space-2"] : 0,
          borderRadius: S["radius-lg"],
          backgroundColor: pressed ? c["bg-hover"] : selected ? c["bg-selected"] : "transparent",
        })}
      >
        {divided && (
          <View
            style={{
              position: "absolute",
              top: 0,
              left: TOUCH.avatarRow + 2 * S["space-3"],
              right: S["space-3"],
              height: StyleSheet.hairlineWidth,
              backgroundColor: c.border,
            }}
          />
        )}
        <Avatar
          bot={row.bot}
          size={TOUCH.avatarRow}
          native
          animate={animate}
          primary={row.primary}
          state={row.state === "done-with-failures" ? "done" : (row.state ?? "idle")}
        />
        {stack ? (
          <View style={{ flex: 1, gap: 4 }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: S["space-1"] }}>
              {name}
              {pinned && <PinIcon color={c["text-muted"]} />}
            </View>
            {label && (
              // A job that wraps sits in a rounded box: a round pill would cut its first and last lines.
              <View
                style={{
                  ...pill,
                  alignSelf: "flex-start",
                  paddingHorizontal: 8,
                  borderRadius: S["radius-sm"],
                }}
              >
                {label}
              </View>
            )}
            <View style={{ flexDirection: "row", alignItems: "center", gap: S["space-2"] }}>
              {row.state && <StateMark state={row.state} />}
              {preview}
            </View>
            <View style={{ flexDirection: "row", alignItems: "center", gap: S["space-2"] }}>
              {time}
              {row.unread && <UnreadDot />}
            </View>
          </View>
        ) : (
          <View style={{ flex: 1, gap: 2 }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
              <View style={{ flex: 1 }}>
                <PriorityRow
                  name={name}
                  nameKey={nameText}
                  pin={pinned ? <PinIcon color={c["text-muted"]} /> : null}
                  time={time}
                  {...(labelText && label
                    ? {
                        tag: { text: labelText, node: label, padding: 8, style: pill, whole: true },
                      }
                    : {})}
                  gap={S["space-2"]}
                  alignTimeRight
                />
              </View>
              {compact && row.unread && <UnreadDot />}
            </View>
            <View style={{ flexDirection: "row", alignItems: "center", gap: S["space-2"] }}>
              {row.state && <StateMark state={row.state} />}
              {preview}
              {!compact && row.unread && <UnreadDot />}
            </View>
          </View>
        )}
      </Pressable>
    </HeldMenu>
  );
}

function Tile({
  row,
  onOpen,
  held: { context, ...held },
  animate,
  featured = false,
  pinned = true,
}: BotItem & { featured?: boolean; pinned?: boolean }) {
  const { c } = useTheme();
  const runtime = useRuntime();
  const { redact } = runtime;
  // As in the rows: the name stays whole at the sizes where rows stack.
  const stack = stacked(useWindowDimensions().fontScale);
  return (
    <HeldMenu context={context} style={{ width: featured ? "100%" : "33.333%" }}>
      <Pressable
        testID={`${pinned ? "pin" : "bot"}-${redact(row.bot.id)}`}
        accessibilityRole="button"
        accessibilityLabel={redact(row.spoken)}
        {...held}
        onPressIn={() => prepareChat(runtime, { botId: row.bot.id })}
        onPress={() => onOpen()}
        style={({ pressed }) => ({
          alignItems: "center",
          gap: 6,
          paddingVertical: 10,
          borderRadius: S["radius-lg"],
          backgroundColor: pressed ? c["bg-hover"] : "transparent",
        })}
      >
        <View testID={featured ? "main-bot-face" : undefined} collapsable={false}>
          <Avatar
            bot={row.bot}
            size={featured ? 84 : S["avatar-pin"]}
            centred={featured}
            native
            animate={animate}
            primary={row.primary}
            state={row.state === "done-with-failures" ? "done" : (row.state ?? "idle")}
          />
          {row.state && (
            <View
              style={{
                position: "absolute",
                top: -2,
                right: -2,
                padding: 2,
                borderRadius: 8,
                backgroundColor: c.bg,
              }}
            >
              <StateMark state={row.state} />
            </View>
          )}
        </View>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 4, maxWidth: "90%" }}>
          <Name
            testID={`${pinned ? "pin" : "bot"}-name-${redact(row.bot.id)}`}
            size={featured ? TOUCH.bodyText : S["text-sm"]}
            weight={featured ? "medium" : "regular"}
            numberOfLines={stack ? undefined : 1}
            style={{ flexShrink: 1 }}
          >
            {redact(row.name)}
          </Name>
          {row.unread && <UnreadDot />}
        </View>
      </Pressable>
    </HeldMenu>
  );
}

/** How long a bot's chats take to show or go, and its chevron to turn: short, with no bounce. */
const CHATS_MS = 200;

/** The chevron at a bot row's leading edge that shows its chats under it (F-793). */
function ChatsToggle({ bot, open, onToggle }: { bot: Bot; open: boolean; onToggle: () => void }) {
  const { c } = useTheme();
  const runtime = useRuntime();
  const { redact } = runtime;
  const reduce = useReduceMotion(true);
  const turn = useSharedValue(open ? 1 : 0);
  // Turns only when the person folds or unfolds, not when Reduce Motion is first read.
  const turned = useRef(open);
  useEffect(() => {
    if (turned.current === open) return;
    turned.current = open;
    const next = open ? 1 : 0;
    turn.set(
      reduce ? next : withTiming(next, { duration: CHATS_MS, easing: Easing.out(Easing.quad) }),
    );
  }, [open, reduce, turn]);
  const turning = useAnimatedStyle(() => ({ transform: [{ rotate: `${turn.get() * 90}deg` }] }));
  return (
    <Pressable
      testID={`chats-toggle-${redact(bot.id)}`}
      accessibilityRole="button"
      accessibilityLabel={redact(
        [`${bot.name}'s chats`, sharedMachineLabel(runtime)].filter(Boolean).join(", "),
      )}
      {...foldState(open)}
      onPress={() => onToggle()}
      style={({ pressed }) => ({
        width: TOUCH.taskRow,
        minHeight: TOUCH.row,
        alignItems: "center",
        justifyContent: "center",
        borderRadius: S["radius-sm"],
        backgroundColor: pressed ? c["bg-hover"] : "transparent",
      })}
    >
      <Animated.View style={turning}>
        <ChevronIcon size={12} color={c["text-faint"]} />
      </Animated.View>
    </Pressable>
  );
}

/** The line an unfolded bot's chats hang off, under the middle of its avatar. */
function GuideLine({ inset }: { inset: number }) {
  const { c } = useTheme();
  return (
    <View
      style={{
        width: StyleSheet.hairlineWidth * 2,
        marginLeft: inset,
        marginRight: S["space-2"],
        backgroundColor: c.border,
      }}
    />
  );
}

/** One of an unfolded bot's chats: Main, pinned, then the most recent, with its state or time. */
function InlineChat({
  chat,
  inset,
  onOpen,
  circle,
  swipe,
}: {
  chat: ConversationRow;
  inset: number;
  onOpen: () => void;
  /** The task's settle circle, at its left. */
  circle: Circle | null;
  swipe: Swipe | null;
}) {
  const { c } = useTheme();
  const runtime = useRuntime();
  const { redact } = runtime;
  const stack = stacked(useWindowDimensions().fontScale);
  const main = !chat.nested;
  // The Main chat's title is the bot's name, which the row above already says.
  const title = main ? "Main" : redact(chat.title);
  const spoken = main ? `Main${chat.spoken.slice(chat.title.length)}` : chat.spoken;
  const mark = main ? (
    <HouseIcon size={14} color={c["text-faint"]} />
  ) : chat.pinned ? (
    <View testID={`home-chat-pin-${redact(chat.key)}`} collapsable={false}>
      <PinIcon size={14} color={c["text-faint"]} />
    </View>
  ) : null;
  const row = (
    <Pressable
      testID={`home-chat-${redact(chat.key)}`}
      accessibilityRole="button"
      accessibilityLabel={redact(
        [spoken, chat.bot.name, sharedMachineLabel(runtime)].filter(Boolean).join(", "),
      )}
      accessibilityState={{ selected: chat.selected }}
      onPressIn={() => prepareChat(runtime, { botId: chat.bot.id, key: chat.key })}
      onPress={() => onOpen()}
      style={({ pressed }) => ({
        flex: 1,
        minHeight: TOUCH.taskRow,
        flexDirection: "row",
        alignItems: stack ? "flex-start" : "center",
        gap: S["space-2"],
        paddingHorizontal: S["space-2"],
        ...(circle && { paddingLeft: TOUCH.taskRow }),
        paddingVertical: stack ? S["space-2"] : 0,
        borderRadius: S["radius-sm"],
        backgroundColor: pressed ? c["bg-hover"] : chat.selected ? c["bg-selected"] : "transparent",
      })}
    >
      {mark}
      <Name
        size={S["text-base"]}
        weight={chat.selected || chat.unread ? "strong" : "medium"}
        color={
          main || chat.selected || chat.unread || chat.state === "working" ? "text" : "text-muted"
        }
        numberOfLines={stack ? undefined : 1}
        style={{ flex: 1 }}
      >
        {title}
      </Name>
      {chat.state ? (
        <StateMark state={chat.state} />
      ) : chat.unread ? (
        <UnreadDot />
      ) : chat.time ? (
        <Txt
          size={S["text-xs"]}
          color="text-faint"
          numberOfLines={1}
          style={{ fontVariant: ["tabular-nums"] }}
        >
          {chat.time}
        </Txt>
      ) : null}
    </Pressable>
  );
  const cell = circle ? (
    <View style={{ flex: 1 }}>
      {row}
      <SettleCircle circle={circle} id="home-settle" />
    </View>
  ) : (
    row
  );
  return (
    <View style={{ flexDirection: "row" }}>
      <GuideLine inset={inset} />
      {swipe && swipe.actions.length > 0 ? (
        <View style={{ flex: 1 }}>
          <SwipeRow edge="leading" full {...swipe}>
            {cell}
          </SwipeRow>
        </View>
      ) : (
        cell
      )}
    </View>
  );
}

/** Under an unfolded bot with more chats than fit: Show N more, then Show less (F-794). */
function MoreChats({
  more,
  inset,
  onToggle,
}: {
  more: MoreRow;
  inset: number;
  onToggle: () => void;
}) {
  const { c } = useTheme();
  const { redact } = useRuntime();
  const words = more.all
    ? "Show less"
    : more.loading
      ? "Show more"
      : `Show ${more.count - TASKS_SHOWN} more`;
  return (
    <View style={{ flexDirection: "row" }}>
      <GuideLine inset={inset} />
      <Pressable
        testID={`home-chats-more-${redact(more.bot.id)}`}
        accessibilityRole="button"
        accessibilityLabel={redact(`${words}, ${more.bot.name}'s chats`)}
        accessibilityState={{ expanded: more.all }}
        onPress={() => onToggle()}
        style={({ pressed }) => ({
          flex: 1,
          minHeight: TOUCH.taskRow,
          justifyContent: "center",
          paddingHorizontal: S["space-2"],
          borderRadius: S["radius-sm"],
          backgroundColor: pressed ? c["bg-hover"] : "transparent",
        })}
      >
        <Txt size={S["text-md"]} color="text-muted">
          {words}
        </Txt>
      </Pressable>
    </View>
  );
}

function WorkItem({
  row,
  group,
  now,
  held,
  circle,
  onOpen,
  divided,
  selected,
}: {
  row: WorkRow;
  group: string;
  now: number;
  held: HeldRow;
  /** The task's settle circle, at its left. */
  circle: Circle | null;
  onOpen: () => void;
  divided: boolean;
  selected: boolean;
}) {
  const runtime = useRuntime();
  const { redact, redactExcerpt } = runtime;
  const { c } = useTheme();
  const stack = stacked(useWindowDimensions().fontScale);
  const title = redactExcerpt(row.title);
  const pinned = row.task?.pinned === true;
  const name = row.task?.isMain ? null : redact(row.bot.name);
  const badge = row.badge === "Draft" ? null : row.badge;
  const when = row.settled ? NO_LONGER_WAITING : (badge ?? rowTime(row.at || null, now));
  const preview = redactExcerpt(row.draft ?? row.preview);
  const call = row.call === undefined ? null : redactExcerpt(row.call);
  const titleText = (
    <Name
      weight={row.settled ? "regular" : "strong"}
      color={row.settled ? "text-muted" : "text"}
      size={S["text-base"]}
      numberOfLines={stack ? undefined : 1}
      style={{ flexShrink: 1 }}
    >
      {title}
    </Name>
  );
  const status = (
    <View style={{ flexDirection: "row", alignItems: "center", gap: S["space-1"] }}>
      {badge === "Working" ? (
        <StateMark state="working" />
      ) : !badge && row.unread ? (
        <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: c.text }} />
      ) : null}
      <Txt
        size={S["text-xs"]}
        color={badge ? "text-muted" : "text-faint"}
        numberOfLines={1}
        style={{ fontVariant: ["tabular-nums"] }}
      >
        {when}
      </Txt>
    </View>
  );
  const { context, ...press } = held;
  const menu = (
    <HeldMenu context={context}>
      <Pressable
        testID={`${group}-${redact(row.key)}`}
        accessibilityRole="button"
        accessibilityState={{ selected }}
        accessibilityLabel={[
          title,
          pinned ? "pinned" : null,
          name,
          sharedMachineLabel(runtime),
          when,
          row.unread ? "Unread" : null,
          row.draft !== undefined ? "Draft" : null,
          preview,
          call,
          row.change,
        ]
          .filter(Boolean)
          .join(", ")}
        {...press}
        onPressIn={() => row.task && prepareChat(runtime, row.chat ?? row.task)}
        onPress={() => onOpen()}
        style={({ pressed }) => ({
          minHeight: TOUCH.taskRow,
          justifyContent: "center",
          paddingHorizontal: S["space-3"],
          ...(circle && { paddingLeft: TOUCH.taskRow }),
          borderRadius: S["radius-sm"],
          backgroundColor: pressed ? c["bg-hover"] : selected ? c["bg-selected"] : "transparent",
        })}
      >
        <View
          style={{
            paddingVertical: S["space-1"],
            gap: 2,
            borderTopWidth: divided ? StyleSheet.hairlineWidth : 0,
            borderTopColor: c.border,
          }}
        >
          <View
            style={{
              flexDirection: stack ? "column" : "row",
              alignItems: stack ? "flex-start" : "center",
              gap: S["space-2"],
            }}
          >
            {pinned ? (
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: S["space-1"],
                  flexShrink: 1,
                }}
              >
                <View testID={`${group}-pin-${redact(row.key)}`} collapsable={false}>
                  <PinIcon size={14} color={c["text-faint"]} />
                </View>
                {titleText}
              </View>
            ) : (
              titleText
            )}
            {name && (
              <Name size={S["text-sm"]} color="text-muted" numberOfLines={stack ? undefined : 1}>
                {name}
              </Name>
            )}
            {!stack && <View style={{ marginLeft: "auto" }}>{status}</View>}
          </View>
          {(preview || row.draft !== undefined) && (
            <Txt
              testID={`${group}-preview-${redact(row.key)}`}
              size={S["text-md"]}
              color="text-muted"
              numberOfLines={row.whole ? undefined : stack ? 2 : 1}
            >
              {row.draft !== undefined && (
                <Txt size={S["text-md"]} weight="medium">
                  Draft{" "}
                </Txt>
              )}
              {preview}
            </Txt>
          )}
          {call && (
            <Txt
              testID={`${group}-call-${redact(row.key)}`}
              size={S["text-sm"]}
              color="text-muted"
              numberOfLines={row.whole ? undefined : stack ? 2 : 1}
              style={{ fontFamily: FONTS.mono }}
            >
              {call}
            </Txt>
          )}
          {row.change && (
            <Txt
              testID={`${group}-change-${redact(row.key)}`}
              size={S["text-sm"]}
              color="text-muted"
              numberOfLines={stack || row.whole ? undefined : 2}
            >
              {redactExcerpt(row.change)}
            </Txt>
          )}
          {stack && status}
        </View>
      </Pressable>
    </HeldMenu>
  );
  return circle ? (
    <View>
      {menu}
      <SettleCircle circle={circle} />
    </View>
  ) : (
    menu
  );
}

/** A place to go from Home: Apps, Routines. */
function Place({
  id,
  name,
  onPress,
  children,
}: {
  id: string;
  name: string;
  onPress: () => void;
  children: ReactNode;
}) {
  const { c } = useTheme();
  return (
    <Pressable
      testID={id}
      accessibilityRole="button"
      accessibilityLabel={name}
      onPress={() => onPress()}
      style={({ pressed }) => ({
        flexGrow: 1,
        flexBasis: 0,
        minHeight: 52,
        flexDirection: "row",
        alignItems: "center",
        gap: S["space-2"],
        paddingHorizontal: S["space-4"],
        borderRadius: S["radius-md"],
        backgroundColor: pressed ? c["bg-inset"] : c["bg-bubble"],
      })}
    >
      {children}
      <Txt weight="medium" style={{ flexShrink: 1 }}>
        {name}
      </Txt>
    </Pressable>
  );
}

type Work = ReturnType<typeof homeWork> & {
  allTasks: boolean;
  open: (row: WorkRow) => void;
  start: (botId: string) => void;
  toggle: () => void;
};

/**
 * The requests that left Home's Needs you since it listed them, kept quiet until opened, as the
 * Mac's rail keeps them (`settledAfter`): another engine starts the list anew.
 */
function useSettledNeeds(state: ClawtrateState) {
  const { bots, tasksByBot } = state;
  const place = JSON.stringify([state.connection.target, state.connection.gatewayId]);
  const open = useMemo(() => needsYouRows(bots, tasksByBot), [bots, tasksByBot]);
  const empty = {
    place,
    tasksByBot,
    open,
    settled: [] as NeedsYouRow[],
    aside: [] as NeedsYouRow[],
  };
  const [held, setHeld] = useState(empty);
  if (held.place !== place) setHeld(empty);
  else if (held.tasksByBot !== tasksByBot) {
    const statusOf = (row: NeedsYouRow) =>
      tasksByBot[row.botId]?.find((task) => task.key === row.taskKey)?.status;
    setHeld({
      place,
      tasksByBot,
      open,
      ...settledAfter(held.open, open, held.settled, held.aside, statusOf),
    });
  }
  const dismiss = (requestId: string) =>
    setHeld((now) => ({
      ...now,
      settled: now.settled.filter((each) => each.asking.requestId !== requestId),
    }));
  return { settled: held.settled, dismiss };
}

type Entry =
  | {
      kind: "mac";
      id: string;
      runId: string | null;
      session: NonNullable<ReturnType<typeof macSession>>;
    }
  | { kind: "team"; id: string; row: ReturnType<typeof homeTeams>[number] }
  | { kind: "work"; id: string; group: string; row: WorkRow; divided: boolean }
  | {
      kind: "heading";
      id: string;
      name: string;
      more?: boolean;
      bots?: boolean;
      /** How many requests wait, beside Needs you. */
      count?: number;
    }
  | { kind: "needs-more"; id: string; hidden: number; open: boolean }
  | { kind: "places"; id: string }
  | { kind: "main"; id: string; row: BotRow; group: BotRow[]; pinned: boolean }
  | { kind: "row"; id: string; row: BotRow; group: BotRow[] }
  | { kind: "section"; id: string; name: string }
  | { kind: "hidden-toggle"; id: string }
  | { kind: "hidden"; id: string; row: BotRow }
  | { kind: "chat"; id: string; chat: ConversationRow }
  | { kind: "chats-more"; id: string; more: MoreRow };

function HomeInner({
  state,
  embedded = false,
  onSessionEnded,
  otherMachines,
  firstBot,
  work,
  showStatus = true,
  besideChat = false,
  selectedKey = null,
  onTaskGone = () => {},
  onOpenBeside,
  seen,
  now,
  kept,
  active = true,
  onOpenBot,
  onDuplicate,
  onOpenChat,
  onNewBot,
  onProfile,
  onNewTask,
  onSettings,
  onSearch,
  onRoutines,
  apps,
}: {
  state: ClawtrateState;
  embedded?: boolean;
  onSessionEnded?: (() => void) | undefined;
  otherMachines?: ReactNode;
  firstBot?: FirstBotFlow | undefined;
  work?: Work | undefined;
  showStatus?: boolean;
  besideChat?: boolean;
  selectedKey?: string | null;
  onTaskGone?: (key: string) => void;
  onOpenBeside?: ((task: Task) => void) | undefined;
  seen: SeenMap;
  now: number;
  /** The bot the person keeps open, listed even when F-562 would leave it out. */
  kept: string | null;
  active?: boolean;
  onOpenBot: (botId: string) => void;
  /** A held bot's Duplicate…: the sheet stays with the app, so folding the Duo keeps it open. */
  onDuplicate: (bot: Bot) => void;
  /** A chat listed under an unfolded bot, opened as from the bot's task list. */
  onOpenChat: (target: { botId: string; key: string }) => void;
  onNewBot?: () => void;
  onProfile: (botId: string) => void;
  /** A held bot's New task: its new task's chat. */
  onNewTask: (botId: string) => void;
  onSettings: () => void;
  /** The round button at the top right: Search, pushed over Home. */
  onSearch: () => void;
  onRoutines?: (() => void) | undefined;
  /** On an engine that keeps apps. `onAll`: absent where Apps has a place of its own, beside Bots. */
  apps?: { onAll: (() => void) | undefined; onOpen: (id: string) => void } | undefined;
}) {
  const runtime = useRuntime();
  const { redact, sample, drafts, send } = runtime;
  const machine = sharedMachineLabel(runtime);
  const stack = stacked(useWindowDimensions().fontScale);
  const multiple = !!machine;
  const reduceMotion = useReduceMotion(true);
  const [hosts] = useState(() => createStore<ReadonlyMap<string, TaskActions>>(new Map()));
  const { c } = useTheme();
  const actions = useBotActions({ state, kept, onNewTask, onProfile, onDuplicate, active });
  // The list's ref reports its removal after render. Stop following it in the render that
  // replaces it, even if iOS turns motion on in that same update.
  const refresh = useHomeRefresh<Entry>(
    active && !embedded && !actions.orderEditor && !firstBot?.first,
  );
  const navBar = useNavBar();
  // On the folded Duo iOS draws the system bar's items in the vertical bar: the rail is there
  // either way, and the list keeps clear of it.
  const rail = useVerticalBar();
  const vertical = rail && !navBar;
  const settingsValue = settingsButtonValue(state);
  const [opening, setOpening] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const pending = useRef<string | null>(null);
  useEffect(
    () => () => {
      pending.current = null;
    },
    [active, state.connection.gatewayId],
  );
  const openTeam = async ({ team, task, start }: ReturnType<typeof homeTeams>[number]) => {
    if (task) return onOpenChat(task);
    if (!start || pending.current) return;
    pending.current = team.id;
    setOpening(team.id);
    setFailed(null);
    try {
      const opened = await send({
        type: "openBotTeamChat",
        teamId: team.id,
        stamp: gatewayStamp(state.connection),
      });
      const matches = () => {
        const now = runtime.client.state;
        return (
          now.connection.gatewayId === state.connection.gatewayId &&
          now.botTeams?.some(
            (each) =>
              each.id === team.id && each.revision === team.revision && each.chatKey === opened.key,
          ) &&
          now.tasksByBot[opened.botId]?.some(
            (each) => each.key === opened.key && each.teamChat?.teamId === team.id,
          )
        );
      };
      await settled(runtime.client, () => !!matches());
      if (pending.current === team.id && matches()) onOpenChat(opened);
      else setFailed(team.id);
    } catch {
      setFailed(team.id);
    } finally {
      pending.current = null;
      setOpening(null);
    }
  };
  const model = homeModel(state, seen, now, kept, actions.arrangement);
  // The engine has no Main Bot: there Home starts with the list, as the sample bots' Home does.
  const mainId = state.connection.engine === true ? null : "clawtrate-main-bot";
  const mainGroup = [model.pinned, model.rows, ...model.sections.map(({ rows }) => rows)].find(
    (group) => group.some(({ bot }) => bot.id === mainId),
  );
  const main = mainGroup?.find(({ bot }) => bot.id === mainId);
  const [visible, setVisible] = useState<Set<string>>(() => new Set());
  const list = useRef<FlatList<Entry>>(null);
  const indicators = useSidePaneIndicators(besideChat, !work);
  const { ref: scenery } = refresh;
  // Pull-to-refresh attaches its scenery through the list's ref, so both go through one callback.
  const listRef = useCallback(
    (node: FlatList<Entry> | null) => {
      list.current = node;
      return scenery(node);
    },
    [scenery],
  );
  const onViewableItemsChanged = useCallback<
    NonNullable<FlatListProps<Entry>["onViewableItemsChanged"]>
  >(({ viewableItems }) => {
    setVisible(new Set(viewableItems.map(({ item }) => item.id)));
  }, []);
  // The row swiped open: one at a time, closed by a scroll or a tap on any row, and when its bot
  // leaves the rows, as one pinned or hidden on another device does.
  const [swiped, setSwiped] = useState<string | null>(null);
  const listedRows = [
    ...model.pinned,
    ...model.rows,
    ...model.sections.flatMap((section) => section.rows),
  ];
  if (swiped !== null && !listedRows.some((row) => row.bot.id === swiped)) setSwiped(null);
  // The task row swiped open, apart from the bots': its entry's id.
  const [swipedTask, setSwipedTask] = useState<string | null>(null);
  const closeSwipes = () => {
    setSwiped(null);
    setSwipedTask(null);
  };
  const [hiddenOpen, setHiddenOpen] = useState(false);
  const settledNeeds = useSettledNeeds(state);
  const [needsOpen, setNeedsOpen] = useState(false);
  // The section goes with its last bot, and comes back folded.
  if (hiddenOpen && model.hidden.length === 0) setHiddenOpen(false);
  const everyBotHidden =
    model.hidden.length > 0 &&
    model.pinned.length === 0 &&
    model.rows.length === 0 &&
    model.sections.length === 0;
  const sort = [model.pinned, model.rows, ...model.sections.map((s) => s.rows)].some(
    (group) => group.length > 1,
  )
    ? actions.sort
    : null;
  const open = (botId: string) => {
    if (swipedTask !== null) return setSwipedTask(null);
    if (swiped !== null) return setSwiped(null);
    onOpenBot(botId);
  };
  // The bots whose chats show under them, kept on this phone for the gateway's bots. Until the
  // gateway names itself there is nothing to keep them under: no chevrons.
  const settings = sample?.readsStore ?? READS_STORE;
  const gatewayId = state.connection.gatewayId;
  const [unfoldedKept, setUnfoldedKept] = useState(() => loadFolded(settings, UNFOLDED_KEY));
  const unfolded = new Set(
    (gatewayId === null ? [] : (unfoldedKept[gatewayId] ?? [])).filter((id) =>
      state.bots.some((bot) => bot.id === id),
    ),
  );
  const [chatsAll, setChatsAll] = useState<ReadonlySet<string>>(() => new Set());
  const animateNext = () => {
    // The rows below slide to their new place while the chats fade in or out.
    if (!reduceMotion)
      LayoutAnimation.configureNext({
        duration: CHATS_MS,
        create: { type: "easeInEaseOut", property: "opacity" },
        update: { type: "easeInEaseOut" },
        delete: { type: "easeInEaseOut", property: "opacity" },
      });
  };
  const toggleChats = (botId: string) => {
    if (gatewayId === null) return;
    animateNext();
    // Written with only the bots that still exist, so a deleted bot's id goes with this change.
    const kept = { ...loadFolded(settings, UNFOLDED_KEY), [gatewayId]: [...unfolded] };
    setUnfoldedKept(toggleFolded(settings, kept, gatewayId, botId, UNFOLDED_KEY));
  };
  const toggleChatsAll = (botId: string) => {
    // "Show less" below a bot's row out of view goes back to the row first, so the person isn't
    // left among another bot's chats.
    const index = entries.findIndex(({ id }) =>
      [`row:${botId}`, `main:${botId}`, `hidden:${botId}`].includes(id),
    );
    if (chatsAll.has(botId) && index >= 0 && !visible.has(entries[index]!.id))
      list.current?.scrollToIndex({ index, viewPosition: 0 });
    animateNext();
    setChatsAll((before) => {
      const after = new Set(before);
      if (!after.delete(botId)) after.add(botId);
      return after;
    });
  };
  const openChat = (chat: ConversationRow) => {
    if (swipedTask !== null) return setSwipedTask(null);
    if (swiped !== null) return setSwiped(null);
    if (!chat.selected) onOpenChat({ botId: chat.bot.id, key: chat.key });
  };
  const withToggle = (bot: Bot, drawn: ReactElement, key?: string) =>
    gatewayId === null ? (
      drawn
    ) : (
      <View key={key} style={{ flexDirection: "row" }}>
        <ChatsToggle bot={bot} open={unfolded.has(bot.id)} onToggle={() => toggleChats(bot.id)} />
        <View style={{ flex: 1 }}>{drawn}</View>
      </View>
    );
  // The guide line sits under the middle of the bot's avatar: past the chevron and the row's inset.
  const chatsInset = TOUCH.taskRow + (work ? S["space-3"] : 10) + TOUCH.avatarRow / 2;
  const selectedBot = (row: BotRow | undefined) =>
    !!row && selectedKey === botMainConversationKey(row.bot.id, state.tasksByBot[row.bot.id]);
  const listed = (row: BotRow, index: number, group: BotRow[], animate: boolean) => {
    const id = row.bot.id;
    const pinned = group === model.pinned;
    const before = group[index - 1];
    const swipe = actions.swipe(row.bot, () => setSwiped(null), pinned);
    const drawn = (key?: string) =>
      withToggle(
        row.bot,
        <Row
          key={key}
          compact={!!work}
          pinned={pinned}
          selected={selectedBot(row) && !unfolded.has(id)}
          divided={!!work && !!before && !selectedBot(before) && !selectedBot(row)}
          row={row}
          animate={animate}
          onOpen={() => open(id)}
          held={actions.held(row.bot, {
            pinned,
            hidden: false,
            moves: movesAt(index, group.length),
          })}
        />,
        key,
      );
    return swipe.length === 0 ? (
      drawn(id)
    ) : (
      <SwipeRow
        key={id}
        actions={swipe}
        open={swiped === id}
        onOpenChange={(opened) => {
          setSwiped(opened ? id : null);
          if (opened) setSwipedTask(null);
        }}
      >
        {drawn()}
      </SwipeRow>
    );
  };
  // No bots: loading, a failed read (never "No bots" then), or a gateway that has none.
  const makes = makesBots(state);
  // Named apart from the other computers: "Garden Mac 2" beside another Garden Mac.
  const note = listNote(
    state.bots.length,
    state.discovery,
    sharedMachineInside(runtime) ?? engineMachine(state.connection),
    makes,
  );
  const newBot =
    !!onNewBot &&
    canOperate(state.connection) &&
    state.connection.canManage &&
    makes &&
    (!multiple || state.connection.status === "connected");
  const pinnedApps = apps ? keptApps(state).filter((app) => app.pinnedAt !== null) : [];
  const entries: Entry[] = [];
  const all = work?.allTasks;
  const session = !all && macSession(state);
  if (session) {
    const { connection } = state;
    const runId = macRun(state, session.task.key, session.bot.name);
    entries.push({
      kind: "mac",
      runId,
      id: JSON.stringify([
        runtime.generation,
        shownStamp(connection),
        connection.hello,
        session.bot.id,
        session.task.key,
        runId,
      ]),
      session,
    });
  }
  const preset =
    work && canOperate(state.connection)
      ? newTaskBots(
          state,
          model.pinned.map((row) => row.bot),
          drafts.lastBot(state.connection.gatewayId),
        ).preset
      : undefined;
  const start = work && preset ? () => work.start(preset.id) : null;
  if (work) {
    const add = (group: string, rows: WorkRow[]) =>
      rows.forEach((row, i) => {
        entries.push({
          kind: "work",
          id: `${group}:${row.settled ?? row.card ?? row.key}`,
          row,
          group: row.settled ? "settled" : group,
          divided: i !== 0 && row.key !== selectedKey && rows[i - 1]?.key !== selectedKey,
        });
      });
    if (all) {
      entries.push({ kind: "heading", id: "all-heading", name: "All tasks" });
      add("all", work.all);
    } else {
      const needs = needsList(state, work.needs, settledNeeds.settled, needsOpen);
      if (needs.shown.length) {
        entries.push({
          kind: "heading",
          id: "needs",
          name: NEEDS_YOU,
          ...(work.needs.length > 0 && { count: work.needs.length }),
        });
        add("need", needs.shown);
        if (needs.folds)
          entries.push({
            kind: "needs-more",
            id: "needs-more",
            hidden: needs.hidden,
            open: needsOpen,
          });
      }
      if (onRoutines || apps?.onAll || (apps && pinnedApps.length))
        entries.push({ kind: "places", id: "places" });
      if (work.recent.length) {
        entries.push({ kind: "heading", id: "recent", name: "Recent", more: true });
        add("recent", work.recent);
      }
      if (state.botTeams?.length) {
        entries.push({ kind: "heading", id: "teams", name: "Bot teams" });
        for (const row of homeTeams(
          state,
          unreadSeenOnPhone(state, seen),
          drafts.list(state.connection.gatewayId),
        ))
          entries.push({ kind: "team", id: `team:${row.team.id}`, row });
      }
      // With no Recent, All tasks sits beside the Bots heading.
      if (state.bots.length || newBot)
        entries.push({
          kind: "heading",
          id: "bots",
          name: "Bots",
          bots: true,
          more: !work.recent.length && work.all.length > 0,
        });
    }
  }
  const addChats = (bot: Bot) => {
    if (!unfolded.has(bot.id)) return;
    for (const chat of conversationRows(state, [bot], seen, now, selectedKey, chatsAll))
      entries.push(
        "count" in chat
          ? { kind: "chats-more", id: `chats:${chat.key}`, more: chat }
          : { kind: "chat", id: `chats:${chat.key}`, chat },
      );
  };
  if (!all) {
    const addMain = (row: BotRow, group: BotRow[], pinned: boolean) =>
      entries.push({ kind: "main", id: `main:${row.bot.id}`, row, group, pinned });
    // With no saved position, show the Main Bot first. A pin or an edited order
    // gives it a place in its own group, like any other bot.
    const lifted = main && mainGroup !== model.pinned && !actions.arrangement?.order.length;
    if (lifted && main && mainGroup) addMain(main, mainGroup, false);
    if (model.pinned.length) {
      entries.push({ kind: "section", id: "pinned-caption", name: "Pinned" });
      for (const row of model.pinned) {
        entries.push({ kind: "row", id: `row:${row.bot.id}`, row, group: model.pinned });
        addChats(row.bot);
      }
      // Under the Bots heading the rest are "Other bots", so the screen never says Bots twice.
      if (model.rows.some((row) => row !== main || !lifted))
        entries.push({
          kind: "section",
          id: "bots-caption",
          name: entries.some((entry) => entry.id === "bots") ? "Other bots" : "Bots",
        });
    }
    const addRows = (group: BotRow[]) => {
      for (const row of group) {
        if (row !== main) {
          entries.push({ kind: "row", id: `row:${row.bot.id}`, row, group });
          addChats(row.bot);
        } else if (!lifted) addMain(row, group, false);
      }
    };
    addRows(model.rows);
    for (const section of model.sections) {
      if (lifted && section.rows.every((row) => row === main)) continue;
      entries.push({ kind: "section", id: `section:${section.name}`, name: section.name });
      addRows(section.rows);
    }
    if (model.hidden.length) entries.push({ kind: "hidden-toggle", id: "hidden-toggle" });
    if (hiddenOpen)
      for (const row of model.hidden) {
        entries.push({ kind: "hidden", id: `hidden:${row.bot.id}`, row });
        addChats(row.bot);
      }
  }
  if (swipedTask !== null && !entries.some((entry) => entry.id === swipedTask)) setSwipedTask(null);
  const hiddenUnread = !hiddenOpen && model.hidden.some((row) => row.unread);
  const hiddenToggle = (
    <View testID="hidden-section" style={{ marginTop: S["space-2"] }}>
      <Pressable
        testID="hidden-toggle"
        accessibilityRole="button"
        accessibilityLabel={`${hiddenToggleWords(everyBotHidden, hiddenOpen)}, ${model.hidden.length}${hiddenUnread ? ", unread" : ""}`}
        {...foldState(hiddenOpen)}
        onPress={() => setHiddenOpen((was) => !was)}
        style={({ pressed }) => ({
          minHeight: TOUCH.taskRow,
          flexDirection: "row",
          alignItems: "center",
          gap: S["space-2"],
          paddingHorizontal: 10,
          borderRadius: S["radius-sm"],
          backgroundColor: pressed ? c["bg-hover"] : "transparent",
        })}
      >
        <View style={{ transform: [{ rotate: hiddenOpen ? "90deg" : "0deg" }] }}>
          <ChevronIcon color={c["text-faint"]} />
        </View>
        <Txt size={S["text-base"]} color="text-muted">
          {hiddenToggleWords(everyBotHidden, hiddenOpen)}
        </Txt>
        <Txt size={S["text-sm"]} color="text-faint">
          {String(model.hidden.length)}
        </Txt>
        {hiddenUnread && <UnreadDot />}
      </Pressable>
    </View>
  );
  const botControls = (
    <>
      {sort && (
        <RoundButton label="Sort" testID="home-sort" onPress={sort}>
          <SortIcon color={c.text} />
        </RoundButton>
      )}
      {newBot && (
        <RoundButton label="New bot" testID="new-bot-open" onPress={onNewBot}>
          <PlusIcon color={c.text} />
        </RoundButton>
      )}
    </>
  );
  const link = gatewayState(state.connection);
  const { dot, label: status } = GATEWAY_APPEARANCE[link];
  const settingsDot = dotColor(c, settingsDotTone(state));
  const heading = machine && (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        flexWrap: "wrap",
        gap: S["space-2"],
        paddingHorizontal: S["space-3"],
        paddingVertical: S["space-2"],
      }}
    >
      <Txt
        accessibilityRole="header"
        size={S["text-lg"]}
        weight="strong"
        style={{ flexGrow: 1, flexShrink: 1 }}
      >
        {machine}
      </Txt>
      {/* Alone on its line at large text, the words wrap rather than run off the screen. */}
      <View
        style={{ flexDirection: "row", alignItems: "center", gap: S["space-1"], flexShrink: 1 }}
      >
        <Dot tone={dot === "disconnected" ? "off" : dot} />
        <Txt size={S["text-sm"]} color="text-muted" style={{ flexShrink: 1 }}>
          {onSessionEnded ? "Session ended" : status}
        </Txt>
      </View>
      {onSessionEnded ? (
        <Button
          small
          label="Options"
          spoken={`Session options for ${sharedMachineInside(runtime)}`}
          onPress={onSessionEnded}
        />
      ) : (
        (link === "trying" || dot === "error" || dot === "disconnected") && (
          <Button
            small
            label="Reconnect"
            spoken={`Reconnect to ${sharedMachineInside(runtime)}`}
            onPress={() => void send({ type: "retry" }).catch(() => {})}
          />
        )
      )}
    </View>
  );
  const taskHosts = (
    <BotTaskHosts
      bots={state.bots}
      hosts={hosts}
      state={state}
      now={now}
      openKey={selectedKey}
      onTaskGone={onTaskGone}
      onOpenBeside={onOpenBeside}
    />
  );
  if (actions.orderEditor) return actions.orderEditor;
  if (embedded)
    return (
      <>
        {actions.notice}
        {roster()}
        {taskHosts}
        {actions.sectionSheet}
        {actions.shareSheet}
        {actions.pictureAgain}
      </>
    );
  return (
    <ScreenFrame
      top={!navBar}
      rail={rail}
      pane={besideChat ? "list" : undefined}
      bottom={!!work}
      style={{ flex: 1, backgroundColor: c.bg }}
    >
      {vertical && (
        <VerticalBar
          actions={[
            ...(all && work
              ? [barBack("Back to Home", work.toggle)]
              : [
                  barAction(
                    "settings-button",
                    "slider.horizontal.3",
                    "Settings",
                    "leading",
                    onSettings,
                    {
                      label: sample ? "Settings" : settingsButtonLabel(state),
                      ...(!sample && settingsValue !== undefined && { value: settingsValue }),
                      ...(!sample && { badge: settingsDot }),
                    },
                  ),
                  ...(!work && sort
                    ? [barAction("home-sort", "line.3.horizontal.decrease", "Sort", "pinned", sort)]
                    : []),
                  ...(!work && newBot
                    ? [barAction("new-bot-open", "plus", "New bot", "pinned", () => onNewBot?.())]
                    : []),
                  barAction("search-button", "magnifyingglass", "Search", "pinned", onSearch),
                ]),
            ...(start
              ? [barAction("home-new-task", "square.and.pencil", "New task", "pinned", start)]
              : []),
          ]}
        />
      )}
      {navBar && (
        <NavBar
          title={all ? "All tasks" : "Home"}
          titleShown={false}
          leading={
            all
              ? []
              : [
                  {
                    id: "settings-button",
                    label: "Settings",
                    symbol: "slider.horizontal.3",
                    onPress: onSettings,
                    ...(!sample && {
                      spoken: [settingsButtonLabel(state), settingsValue]
                        .filter(Boolean)
                        .join(", "),
                      // The system's badge in place of the round button's dot.
                      badge: {
                        value: " ",
                        style: { backgroundColor: settingsDot },
                      },
                    }),
                  },
                ]
          }
          items={[
            ...(!work && sort
              ? [
                  {
                    id: "home-sort",
                    label: "Sort",
                    symbol: "line.3.horizontal.decrease",
                    onPress: sort,
                  },
                ]
              : []),
            ...(!work && newBot
              ? [
                  {
                    id: "new-bot-open",
                    label: "New bot",
                    symbol: "plus",
                    onPress: () => onNewBot?.(),
                  },
                ]
              : []),
            ...(all
              ? []
              : [
                  {
                    id: "search-button",
                    label: "Search",
                    symbol: "magnifyingglass",
                    onPress: onSearch,
                  },
                ]),
            ...(start
              ? [
                  {
                    id: "home-new-task",
                    label: "New task",
                    symbol: "square.and.pencil",
                    onPress: start,
                  },
                ]
              : []),
          ]}
        />
      )}
      <Top
        vertical={vertical || navBar}
        state={state}
        showStatus={showStatus}
        left={
          !vertical &&
          (all && work ? (
            <BackButton label="Back to Home" onPress={work.toggle} />
          ) : (
            <SettingsButton state={state} onPress={onSettings} showConnection={!sample} />
          ))
        }
        right={
          !vertical && (
            <View style={{ flexDirection: "row", alignItems: "center", gap: S["space-3"] }}>
              {!work && botControls}
              {!all && <SearchButton onPress={onSearch} />}
              {start && (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="New task"
                  testID="home-new-task"
                  onPress={() => start()}
                  hitSlop={2}
                  style={({ pressed }) => ({
                    minHeight: TOUCH.roundButton,
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "center",
                    gap: 6,
                    paddingHorizontal: S["space-4"],
                    borderRadius: 999,
                    backgroundColor: c["bg-inverse"],
                    opacity: pressed ? 0.7 : 1,
                  })}
                >
                  <ComposeIcon color={c["text-inverse"]} />
                  <Txt
                    weight="strong"
                    numberOfLines={1}
                    maxFontSizeMultiplier={1.4}
                    color="text-inverse"
                  >
                    New task
                  </Txt>
                </Pressable>
              )}
            </View>
          )
        }
      />
      {sample && (
        <View
          testID="sample-bots-strip"
          style={{
            flexDirection: "row",
            flexWrap: "wrap",
            alignItems: "center",
            justifyContent: "space-between",
            columnGap: S["space-2"],
            rowGap: S["space-1"],
            paddingHorizontal: S["space-3"],
            paddingVertical: S["space-2"],
            marginHorizontal: S["space-3"],
            marginBottom: S["space-2"],
            borderRadius: S["radius-sm"],
            // The pill's fill would not show on a raised fill: a hairline, no fill.
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: c.border,
          }}
        >
          <Txt size={S["text-sm"]} color="text-muted" style={{ flexShrink: 1 }}>
            Sample bots. Nothing here is real.
          </Txt>
          <Button
            label="Connect to your computer"
            small
            onPress={sample.leave}
            testID="leave-sample-bots"
          />
        </View>
      )}
      {/* A refused change, where it is seen however far Home is scrolled. */}
      {actions.notice && <View style={{ paddingHorizontal: S["space-2"] }}>{actions.notice}</View>}
      {firstBot?.first ? (
        <FirstBot state={state} first={firstBot.first} active={active} />
      ) : (
        roster()
      )}
      {/* Every bot's, not only those with rows: settling a bot's last row keeps its line with Undo. */}
      {taskHosts}
      {actions.sectionSheet}
      {actions.shareSheet}
      {actions.pictureAgain}
    </ScreenFrame>
  );

  function roster() {
    return (
      <HostedList<Entry>
        hosts={hosts}
        testID={all ? "all-tasks" : "home"}
        keyboardShouldPersistTaps={besideChat ? "handled" : "never"}
        {...indicators}
        accessibilityLabel={all ? "All tasks" : work ? "Home" : "Bots"}
        data={entries}
        keyExtractor={(entry) => entry.id}
        onViewableItemsChanged={onViewableItemsChanged}
        // Rows far above aren't drawn, so their place is the average row's.
        onScrollToIndexFailed={({ index, averageItemLength }) =>
          list.current?.scrollToOffset({ offset: index * averageItemLength })
        }
        onScrollBeginDrag={closeSwipes}
        // A tap on the status bar scrolls with no drag.
        onScrollToTop={closeSwipes}
        contentContainerStyle={{
          paddingHorizontal: embedded ? 0 : S["space-2"],
          paddingBottom: multiple ? S["space-4"] : S["space-8"],
        }}
        {...(!embedded && refresh)}
        ListHeaderComponent={
          <>
            {!embedded && refresh.ListHeaderComponent}
            {heading}
          </>
        }
        ref={listRef}
        botId={(item) =>
          item.kind === "work"
            ? item.row.bot.id
            : item.kind === "chat"
              ? item.chat.bot.id
              : undefined
        }
        renderRow={({ item, index }, host) => {
          const animate = active && visible.has(item.id);
          switch (item.kind) {
            case "mac":
              return (
                <MacSessionRow
                  {...item.session}
                  runId={item.runId}
                  connection={state.connection}
                  mac={
                    sharedMachineInside(runtime) ??
                    phoneMachine(state.connection, runtime.engineSession)
                  }
                  onOpen={onOpenChat}
                  onLost={actions.tell}
                />
              );
            case "heading":
              return (
                <View
                  style={{
                    flexDirection: "row",
                    flexWrap: "wrap",
                    alignItems: "center",
                    paddingHorizontal: S["space-3"],
                    marginTop: index ? S["space-6"] : 0,
                    minHeight: TOUCH.taskRow,
                    gap: S["space-2"],
                  }}
                >
                  <Txt
                    accessibilityRole="header"
                    testID={`home-${item.id}`}
                    weight="strong"
                    size={S["text-lg"]}
                    style={{ flexGrow: 1 }}
                  >
                    {item.name}
                  </Txt>
                  {item.count !== undefined && (
                    <Txt
                      testID={`home-${item.id}-count`}
                      accessibilityLabel={`${item.count} waiting`}
                      size={S["text-sm"]}
                      color="text-muted"
                      style={{ fontVariant: ["tabular-nums"] }}
                    >
                      {String(item.count)}
                    </Txt>
                  )}
                  {item.more && work && (
                    <Pressable
                      accessibilityRole="button"
                      testID="home-all"
                      onPress={() => work.toggle()}
                      style={({ pressed }) => ({
                        minHeight: TOUCH.taskRow,
                        justifyContent: "center",
                        backgroundColor: pressed ? c["bg-hover"] : "transparent",
                      })}
                    >
                      <Txt color="text-muted">All tasks</Txt>
                    </Pressable>
                  )}
                  {item.bots && botControls}
                </View>
              );
            case "places":
              return (
                <View style={{ marginTop: index ? S["space-4"] : 0, gap: S["space-3"] }}>
                  <View
                    style={{
                      flexDirection: stack ? "column" : "row",
                      gap: S["space-2"],
                      paddingHorizontal: S["space-3"],
                    }}
                  >
                    {apps?.onAll && (
                      <Place id="home-apps" name={APPS_WORDS.title} onPress={apps.onAll}>
                        <AppsIcon color={c.text} />
                      </Place>
                    )}
                    {onRoutines && (
                      <Place id="home-routines" name="Routines" onPress={onRoutines}>
                        <ClockIcon color={c.text} />
                      </Place>
                    )}
                  </View>
                  {apps && pinnedApps.length > 0 && (
                    <ScrollView
                      horizontal
                      testID="home-pinned-apps"
                      showsHorizontalScrollIndicator={false}
                    >
                      {pinnedApps.map((app) => (
                        <Pressable
                          key={app.id}
                          testID={`home-app-${app.id}`}
                          accessibilityRole="button"
                          accessibilityLabel={redact(app.name)}
                          onPress={() => apps.onOpen(app.id)}
                          style={({ pressed }) => ({
                            width: stack ? 120 : 76,
                            alignItems: "center",
                            gap: S["space-1"],
                            paddingVertical: S["space-1"],
                            borderRadius: S["radius-md"],
                            backgroundColor: pressed ? c["bg-hover"] : "transparent",
                          })}
                        >
                          <AppTile app={app} size={52} />
                          <Txt size={S["text-xs"]} numberOfLines={1}>
                            {redact(app.name)}
                          </Txt>
                        </Pressable>
                      ))}
                    </ScrollView>
                  )}
                </View>
              );
            case "needs-more":
              return (
                <Pressable
                  testID="home-needs-more"
                  accessibilityRole="button"
                  accessibilityState={{ expanded: item.open }}
                  onPress={() => setNeedsOpen((was) => !was)}
                  style={({ pressed }) => ({
                    minHeight: TOUCH.taskRow,
                    justifyContent: "center",
                    paddingHorizontal: S["space-3"],
                    borderRadius: S["radius-sm"],
                    backgroundColor: pressed ? c["bg-hover"] : "transparent",
                  })}
                >
                  <Txt size={S["text-md"]} color="text-muted">
                    {moreLine(item.hidden, item.open)}
                  </Txt>
                </Pressable>
              );
            case "work": {
              const row = item.row;
              const task = host && row.task;
              const swipe = task ? host.swipe(task, () => setSwipedTask(null)) : [];
              const drawn = (
                <WorkItem
                  row={row}
                  now={now}
                  divided={item.divided}
                  selected={row.key === selectedKey}
                  group={item.group}
                  held={task ? host.row(task, row.unread) : {}}
                  circle={task ? host.circle(task) : null}
                  onOpen={() => {
                    if (swipedTask !== null) return setSwipedTask(null);
                    if (row.settled) settledNeeds.dismiss(row.settled);
                    work?.open(row);
                  }}
                />
              );
              return swipe.length === 0 ? (
                drawn
              ) : (
                <SwipeRow
                  edge="leading"
                  full
                  actions={swipe}
                  open={swipedTask === item.id}
                  onOpenChange={(opened) => {
                    setSwipedTask(opened ? item.id : null);
                    if (opened) setSwiped(null);
                  }}
                >
                  {drawn}
                </SwipeRow>
              );
            }
            case "team": {
              const { team, bots, preview, unread, task, start } = item.row;
              const detail =
                opening === team.id
                  ? "Opening…"
                  : failed === team.id
                    ? "Check the team and try again."
                    : runtime.redactExcerpt(preview);
              const selected = !!task && selectedKey === task.key;
              return (
                <Pressable
                  testID={item.id}
                  accessibilityRole="button"
                  accessibilityLabel={[
                    redact(team.name),
                    ...bots.map((bot) => redact(bot.name)),
                    unread ? "Unread" : null,
                    detail,
                  ]
                    .filter(Boolean)
                    .join(", ")}
                  accessibilityState={{ selected }}
                  disabled={!task && (!start || !!opening)}
                  onPress={() => void openTeam(item.row)}
                  style={({ pressed }) => ({
                    flexDirection: "row",
                    alignItems: "center",
                    minHeight: TOUCH.taskRow,
                    padding: S["space-2"],
                    gap: S["space-2"],
                    borderRadius: S["radius-sm"],
                    backgroundColor: pressed
                      ? c["bg-hover"]
                      : selected
                        ? c["bg-selected"]
                        : "transparent",
                  })}
                >
                  <View style={{ flexDirection: "row" }}>
                    {bots.map((bot, i) => (
                      <View key={bot.id} style={{ marginLeft: i ? -12 : 0 }}>
                        <Avatar bot={bot} size={28} />
                      </View>
                    ))}
                  </View>
                  <View style={{ flex: 1 }}>
                    {/* Not `Name`, which cuts a word longer than its line. */}
                    <Txt
                      weight="strong"
                      size={S["text-base"]}
                      numberOfLines={stack ? undefined : 1}
                    >
                      {redact(team.name)}
                    </Txt>
                    <Txt size={S["text-md"]} color="text-muted" numberOfLines={stack ? 2 : 1}>
                      {detail}
                    </Txt>
                  </View>
                  {unread && <UnreadDot />}
                </Pressable>
              );
            }
            case "main":
              return (
                <Tile
                  row={item.row}
                  featured
                  pinned={item.pinned}
                  animate={animate}
                  onOpen={() => open(item.row.bot.id)}
                  held={actions.held(item.row.bot, {
                    pinned: item.pinned,
                    hidden: false,
                    moves: movesAt(item.group.indexOf(item.row), item.group.length),
                  })}
                />
              );
            case "row":
              return listed(item.row, item.group.indexOf(item.row), item.group, animate);
            case "section":
              return (
                <Txt
                  accessibilityRole="header"
                  testID={`section-${redact(item.name)}`}
                  size={S["text-sm"]}
                  color="text-faint"
                  style={{ marginTop: 14, marginBottom: 6, paddingHorizontal: 10 }}
                >
                  {redact(item.name)}
                </Txt>
              );
            case "hidden-toggle":
              return hiddenToggle;
            case "hidden": {
              const { row } = item;
              const unhide = actions.unhide(row.bot);
              return (
                <View style={{ flexDirection: "row", alignItems: "center", gap: S["space-2"] }}>
                  <View style={{ flex: 1 }}>
                    {withToggle(
                      row.bot,
                      <Row
                        selected={selectedBot(row) && !unfolded.has(row.bot.id)}
                        compact={!!work}
                        row={row}
                        animate={animate}
                        onOpen={() => open(row.bot.id)}
                        held={actions.held(row.bot, { pinned: false, hidden: true })}
                      />,
                    )}
                  </View>
                  {unhide && (
                    <Button
                      testID={`unhide-${redact(row.bot.id)}`}
                      label={BOT_ACTION_WORDS.unhide}
                      spoken={redact(`${BOT_ACTION_WORDS.unhide} ${row.name}`)}
                      style={{ minHeight: TOUCH.taskRow }}
                      onPress={unhide}
                    />
                  )}
                </View>
              );
            }
            case "chat": {
              const task = state.tasksByBot[item.chat.bot.id]?.find(
                (each) => each.key === item.chat.key,
              );
              return (
                <InlineChat
                  chat={item.chat}
                  inset={chatsInset}
                  onOpen={() => openChat(item.chat)}
                  circle={host && task ? host.circle(task) : null}
                  swipe={
                    host && task
                      ? {
                          actions: host.swipe(task, () => setSwipedTask(null)),
                          open: swipedTask === item.id,
                          onOpenChange: (opened) => {
                            setSwipedTask(opened ? item.id : null);
                            if (opened) setSwiped(null);
                          },
                        }
                      : null
                  }
                />
              );
            }
            case "chats-more":
              return (
                <MoreChats
                  more={item.more}
                  inset={chatsInset}
                  onToggle={() => toggleChatsAll(item.more.bot.id)}
                />
              );
          }
        }}
        ListFooterComponent={
          <>
            {firstBot?.starters && <StarterCard starters={firstBot.starters} />}
            {note && (
              <View
                testID={`list-note-${note.state}`}
                style={{ padding: S["space-5"], gap: S["space-1"] }}
                accessibilityState={{ busy: note.state === "loading" }}
              >
                <Txt weight="medium">{note.title}</Txt>
                <Txt size={S["text-sm"]} color="text-faint">
                  {redact(note.body)}
                </Txt>
              </View>
            )}
            {state.discovery.partial && (
              <Txt size={S["text-sm"]} color="text-faint" style={{ padding: 10 }}>
                {tasksToCome(state) && state.connection.status === "connected"
                  ? TASK_WORDS.loading
                  : LIST_WORDS.partial}
              </Txt>
            )}
            {otherMachines}
          </>
        }
      />
    );
  }
}

export const Home = memo(
  HomeInner,
  (prev, next) =>
    prev.active === false &&
    next.active === false &&
    !prev.besideChat &&
    !next.besideChat &&
    prev.state.connection.target === next.state.connection.target &&
    prev.state.connection.gatewayId === next.state.connection.gatewayId,
);
