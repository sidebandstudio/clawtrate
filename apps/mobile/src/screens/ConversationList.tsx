import { createStore, type Bot, type ClawtrateState, type Store, type Task } from "@clawtrate/core";
import {
  memo,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactElement,
  type Ref,
} from "react";
import {
  FlatList,
  Pressable,
  StyleSheet,
  useWindowDimensions,
  View,
  type FlatListProps,
  type ListRenderItemInfo,
} from "react-native";
import { BackButton } from "../components/Top.tsx";
import { ScreenFrame, useSidePaneIndicators } from "../components/ScreenFrame.tsx";
import { faceFor } from "../../../../packages/ui/src/run-state.ts";
import type { SeenMap } from "../../../../packages/ui/src/unread.ts";
import { Avatar } from "../components/Avatar.tsx";
import { useBotActions } from "../components/BotActions.tsx";
import { ChevronIcon, PinIcon, PlusIcon, SearchIcon } from "../components/icons.tsx";
import { PriorityRow, TaskTitleRow } from "../components/PriorityRow.tsx";
import { StateMark } from "../components/StateMark.tsx";
import { SwipeRow, type SwipeAction } from "../components/SwipeRow.tsx";
import {
  SettleCircle,
  useHostedTaskActions,
  useTaskNames,
  type Circle,
  type HeldRow,
} from "../components/TaskActions.tsx";
import { HeldMenu } from "../components/ChatMenuButton.tsx";
import { Button, Name, RoundButton, Txt, UnreadDot, foldState } from "../components/ui.tsx";
import { loadFolded, toggleFolded } from "../folded.ts";
import { homeArrangement } from "../lists.ts";
import {
  createConversationRows,
  type ConversationRow,
  type ListRow,
  type MoreRow,
} from "../presentation/conversation-list.ts";
import { createKept } from "../presentation/kept.ts";
import { prepareChat } from "../prepare-chat.ts";
import { READS_STORE } from "../reads-store.ts";
import { useRuntime } from "../runtime.ts";
import { S, stacked, TOUCH, useTheme } from "../theme/index.ts";

type OpenConversation = (target: { botId: string; key: string }) => void;
export type TaskActions = ReturnType<typeof useHostedTaskActions>;
type Swipe = { actions: SwipeAction[]; open: boolean; onOpenChange: (open: boolean) => void };

/** The line a bot's tasks hang off, under the middle of its avatar. */
function TreeLine() {
  const { c } = useTheme();
  return (
    <View
      style={{
        width: StyleSheet.hairlineWidth * 2,
        marginLeft: S["space-2"] + TOUCH.avatarRow / 2,
        marginRight: S["space-1"],
        backgroundColor: c.border,
      }}
    />
  );
}

const ConversationCell = memo(function ConversationCell({
  item,
  stack,
  divided,
  onOpen,
  onFold,
  held: { context, ...held } = {},
  swipe,
  circle,
}: {
  item: ConversationRow;
  stack: boolean;
  divided: boolean;
  onOpen: OpenConversation;
  /** Absent until the gateway names itself: no chevron. */
  onFold?: ((botId: string) => void) | undefined;
  /** A task's row: its touch and hold, and VoiceOver's actions. */
  held?: HeldRow;
  swipe?: Swipe | null;
  /** A task's settle circle, at its left. */
  circle?: Circle | null;
}) {
  const { c } = useTheme();
  const runtime = useRuntime();
  const { redact } = runtime;
  const title = redact(item.title);
  // A task's title stays quiet until it has something new or is under way.
  const loud = !item.nested || item.unread || item.state === "working";
  const name = (
    <Name
      size={item.nested ? S["text-base"] : TOUCH.bodyText}
      weight={loud ? "strong" : "regular"}
      color={loud ? "text" : "text-muted"}
      numberOfLines={stack ? undefined : 1}
    >
      {title}
    </Name>
  );
  const pin =
    item.nested && item.pinned ? (
      <View testID={`pane-task-pin-${redact(item.key)}`} collapsable={false}>
        <PinIcon size={14} color={c["text-faint"]} />
      </View>
    ) : null;
  const time = item.time ? (
    <Txt
      size={S["text-xs"]}
      color="text-faint"
      numberOfLines={stack ? undefined : 1}
      style={{ fontVariant: ["tabular-nums"] }}
    >
      {item.time}
    </Txt>
  ) : null;
  const row = (
    <HeldMenu context={context} style={item.nested ? { flex: 1 } : undefined}>
      <Pressable
        testID={item.nested ? `pane-task-${redact(item.key)}` : `pane-bot-${redact(item.bot.id)}`}
        accessibilityRole="button"
        accessibilityLabel={redact(item.nested ? `${item.spoken}, ${item.bot.name}` : item.spoken)}
        accessibilityState={{ selected: item.selected }}
        {...held}
        onPressIn={() => prepareChat(runtime, { botId: item.bot.id, key: item.key })}
        onPress={() => onOpen({ botId: item.bot.id, key: item.key })}
        style={({ pressed }) => ({
          flex: !item.nested && item.fold && onFold ? 1 : undefined,
          minHeight: item.nested ? TOUCH.taskRow : TOUCH.row,
          flexDirection: "row",
          alignItems: stack ? "flex-start" : "center",
          gap: S["space-2"],
          paddingHorizontal: S["space-2"],
          ...(circle && { paddingLeft: TOUCH.taskRow }),
          paddingVertical: item.nested ? S["space-1"] : S["space-2"],
          borderRadius: S["radius-sm"],
          backgroundColor: item.selected
            ? c["bg-selected"]
            : pressed
              ? c["bg-hover"]
              : "transparent",
        })}
      >
        {item.nested && divided && (
          <View
            style={{
              position: "absolute",
              top: 0,
              left: S["space-2"] * 2 + 12,
              right: S["space-2"],
              height: StyleSheet.hairlineWidth,
              backgroundColor: c.border,
            }}
          />
        )}
        {item.nested ? (
          // A fixed space whether or not it has a state, so its title lines up with its neighbours'.
          <View style={{ width: 12, alignItems: "center" }}>
            {item.state && <StateMark state={item.state} />}
          </View>
        ) : (
          <Avatar
            bot={item.bot}
            size={TOUCH.avatarRow}
            primary={item.bot.isDefault}
            state={faceFor(item.state)}
          />
        )}
        <View style={{ flex: 1, gap: 2 }}>
          {stack ? (
            <View style={{ gap: S["space-1"] }}>
              {pin ? (
                <View style={{ flexDirection: "row", alignItems: "center", gap: S["space-1"] }}>
                  {pin}
                  <View style={{ flex: 1 }}>{name}</View>
                </View>
              ) : (
                name
              )}
              {time}
            </View>
          ) : item.nested ? (
            <TaskTitleRow name={name} pin={pin} time={time} gap={S["space-1"]} />
          ) : (
            <PriorityRow
              name={name}
              nameKey={title}
              time={time}
              gap={S["space-1"]}
              alignTimeRight
            />
          )}
          {!item.nested && (
            <View style={{ flexDirection: "row", alignItems: "center", gap: S["space-1"] }}>
              {item.state && <StateMark state={item.state} />}
              {item.preview && (
                <Txt
                  size={S["text-md"]}
                  color="text-muted"
                  numberOfLines={stack ? 2 : 1}
                  style={{ flex: 1 }}
                >
                  {redact(item.preview)}
                </Txt>
              )}
              {item.unread && <UnreadDot />}
            </View>
          )}
        </View>
        {item.nested && item.unread && <UnreadDot />}
      </Pressable>
    </HeldMenu>
  );
  if (item.nested) {
    const cell = circle ? (
      <View style={{ flex: 1 }}>
        {row}
        <SettleCircle circle={circle} />
      </View>
    ) : (
      row
    );
    return (
      <View style={{ flexDirection: "row" }}>
        <TreeLine />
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
  const bot =
    item.fold && onFold ? (
      <View style={{ flexDirection: "row", alignItems: "center" }}>
        {row}
        <Pressable
          testID={`pane-fold-${redact(item.bot.id)}`}
          accessibilityRole="button"
          accessibilityLabel={redact(`${item.bot.name}'s tasks`)}
          {...foldState(item.fold === "open")}
          onPress={() => onFold(item.bot.id)}
          style={({ pressed }) => ({
            width: TOUCH.taskRow,
            minHeight: TOUCH.row,
            alignItems: "center",
            justifyContent: "center",
            borderRadius: S["radius-sm"],
            backgroundColor: pressed ? c["bg-hover"] : "transparent",
          })}
        >
          <View style={{ transform: [{ rotate: item.fold === "open" ? "90deg" : "0deg" }] }}>
            <ChevronIcon size={12} color={c["text-faint"]} />
          </View>
        </Pressable>
      </View>
    ) : (
      row
    );
  return divided ? (
    <View
      style={{
        marginTop: S["space-2"],
        paddingTop: S["space-2"],
        borderTopWidth: StyleSheet.hairlineWidth,
        borderTopColor: c.border,
      }}
    >
      {bot}
    </View>
  ) : (
    bot
  );
});

/** A task's row with its bot's actions: held for its sheet, swiped or its circle tapped to settle. */
function TaskCell({
  item,
  divided,
  task,
  stack,
  actions,
  swiped,
  onSwiped,
  onOpen,
}: {
  item: ConversationRow;
  task: Task | undefined;
  divided: boolean;
  stack: boolean;
  actions: TaskActions | undefined;
  swiped: boolean;
  onSwiped: (key: string | null) => void;
  onOpen: OpenConversation;
}) {
  return (
    <ConversationCell
      item={item}
      stack={stack}
      divided={divided}
      onOpen={onOpen}
      {...(actions && task
        ? {
            held: actions.row(task, item.unread),
            circle: actions.circle(task),
            swipe: {
              actions: actions.swipe(task, () => onSwiped(null)),
              open: swiped,
              onOpenChange: (opened) => onSwiped(opened ? item.key : null),
            },
          }
        : {})}
    />
  );
}

/**
 * A bot's task actions, as its own task list has them: what its rows are given, published for
 * them, and its line after an action and its rename sheet, drawn here.
 */
const BotTaskHost = memo(function BotTaskHost({
  hosts,
  ...options
}: Parameters<typeof useHostedTaskActions>[0] & {
  hosts: Store<ReadonlyMap<string, TaskActions>>;
}) {
  const actions = useHostedTaskActions(options);
  const id = options.bot.id;
  useLayoutEffect(() => hosts.update((all) => new Map(all).set(id, actions)));
  useLayoutEffect(
    () => () =>
      hosts.update((all) => {
        const next = new Map(all);
        next.delete(id);
        return next;
      }),
    [hosts, id],
  );
  return (
    <>
      {actions.notice}
      {actions.sheet}
    </>
  );
});

export function BotTaskHosts({
  bots,
  ...options
}: Omit<Parameters<typeof BotTaskHost>[0], "bot" | "shared" | "nameRequests"> & {
  bots: readonly Bot[];
}) {
  const names = useTaskNames();
  return bots.map((bot) => <BotTaskHost key={bot.id} bot={bot} {...options} {...names(bot.id)} />);
}

/**
 * The list, drawn again when a bot's task actions change. It holds the one subscription for every
 * row, whatever the number of rows, and its drawing never draws the hosts that change them.
 */
export function HostedList<T extends object>({
  hosts,
  botId,
  renderRow,
  ...props
}: Omit<FlatListProps<T>, "renderItem"> & {
  ref?: Ref<FlatList<T>>;
  hosts: Store<ReadonlyMap<string, TaskActions>>;
  botId: (item: T) => string | undefined;
  renderRow: (info: ListRenderItemInfo<T>, actions: TaskActions | undefined) => ReactElement;
}) {
  const actions = useSyncExternalStore(hosts.subscribe, hosts.get);
  const [draw] = useState(() => createKept<T, ReactElement>());
  return (
    <FlatList
      {...props}
      extraData={actions}
      renderItem={(info) => {
        const id = botId(info.item);
        const host = id === undefined ? undefined : actions.get(id);
        return draw(info.item, renderRow, [info.index, host], () => renderRow(info, host));
      }}
    />
  );
}

function MoreCell({ item, onToggle }: { item: MoreRow; onToggle: (botId: string) => void }) {
  const { c } = useTheme();
  const { redact } = useRuntime();
  return (
    <View style={{ flexDirection: "row" }}>
      <TreeLine />
      <Pressable
        testID={`pane-more-${redact(item.bot.id)}`}
        accessibilityRole="button"
        accessibilityLabel={redact(
          item.all
            ? `Show fewer of ${item.bot.name}'s tasks`
            : `Show all ${item.count} of ${item.bot.name}'s tasks`,
        )}
        accessibilityState={{ expanded: item.all }}
        onPress={() => onToggle(item.bot.id)}
        style={({ pressed }) => ({
          flex: 1,
          minHeight: TOUCH.taskRow,
          flexDirection: "row",
          alignItems: "center",
          gap: S["space-1"],
          paddingHorizontal: S["space-2"],
          borderRadius: S["radius-sm"],
          backgroundColor: pressed ? c["bg-hover"] : "transparent",
        })}
      >
        <Txt size={S["text-md"]} color="text-muted">
          {item.all ? "Show fewer" : `Show all ${item.count}`}
        </Txt>
        <View style={{ transform: [{ rotate: item.all ? "90deg" : "0deg" }] }}>
          <ChevronIcon size={12} color={c["text-faint"]} />
        </View>
      </Pressable>
    </View>
  );
}

export function ConversationList({
  state,
  seen,
  now,
  kept,
  selectedKey,
  onOpen,
  onSearch,
  onBack,
  onNew,
  onNewTask,
  onProfile,
  onTaskGone = () => {},
  onOpenBeside,
}: {
  state: ClawtrateState;
  seen: SeenMap;
  now: number;
  kept: string | null;
  selectedKey: string | null;
  onOpen: OpenConversation;
  onSearch: () => void;
  onBack?: (() => void) | undefined;
  onNew?: (() => void) | undefined;
  onNewTask: (botId: string) => void;
  onProfile: (botId: string) => void;
  /** This phone archived or deleted the task whose chat is open. */
  onTaskGone?: (key: string) => void;
  onOpenBeside?: ((task: Task) => void) | undefined;
}) {
  const { c } = useTheme();
  const { sample } = useRuntime();
  const stack = stacked(useWindowDimensions().fontScale);
  const [showHidden, setShowHidden] = useState(false);
  const [showAll, setShowAll] = useState<ReadonlySet<string>>(() => new Set());
  const list = useRef<FlatList<ListRow>>(null);
  const indicators = useSidePaneIndicators(true);
  const actions = useBotActions({ state, kept, onNewTask, onProfile });
  const model = homeArrangement(state, kept, actions.arrangement);
  // Folded by hand, kept on this phone for the gateway's bots.
  // Until the gateway names itself there is nothing to keep them under: nothing folds.
  const settings = sample?.readsStore ?? READS_STORE;
  const gatewayId = state.connection.gatewayId;
  const [folds, setFolds] = useState(() => loadFolded(settings));
  const folded = useMemo(
    () => new Set(gatewayId === null ? [] : folds[gatewayId]),
    [folds, gatewayId],
  );
  const toggleFold = useCallback(
    (botId: string) => {
      if (gatewayId !== null) setFolds(toggleFolded(settings, folds, gatewayId, botId));
    },
    [settings, folds, gatewayId],
  );
  const [rowsFor] = useState(createConversationRows);
  const bots: Bot[] = [
    ...model.pinned,
    ...model.list,
    ...model.sections.flatMap(({ bots }) => bots),
    ...(showHidden ? model.hidden : []),
  ];
  const rows = rowsFor(state, bots, seen, now, selectedKey, showAll, folded);
  const [hosts] = useState(() => createStore<ReadonlyMap<string, TaskActions>>(new Map()));
  // The task row swiped open: one at a time, closed by a scroll or a tap on any row.
  const [swiped, setSwiped] = useState<string | null>(null);
  if (swiped !== null && !rows.some((row) => row.key === swiped)) setSwiped(null);
  // A tap closes a row swiped open, and opens nothing; the open chat's row opens nothing either.
  const open = useCallback<OpenConversation>(
    (target) => {
      if (swiped !== null) setSwiped(null);
      else if (target.key !== selectedKey) onOpen(target);
    },
    [swiped, onOpen, setSwiped, selectedKey],
  );
  // Show fewer takes away the rows between the bot and the press. A bot scrolled out of view comes
  // back to the top, so the person isn't left among another bot's tasks.
  const inView = useRef<ReadonlySet<string>>(new Set());
  const onViewableItemsChanged = useCallback<
    NonNullable<FlatListProps<ListRow>["onViewableItemsChanged"]>
  >(({ viewableItems }) => {
    inView.current = new Set(viewableItems.map(({ key }) => key));
  }, []);
  const toggleShowAll = useCallback(
    (botId: string) => {
      const index = rows.findIndex((row) => row.bot.id === botId);
      if (showAll.has(botId) && !inView.current.has(rows[index]!.key))
        list.current?.scrollToIndex({ index, viewPosition: 0 });
      setShowAll((before) => {
        const after = new Set(before);
        if (!after.delete(botId)) after.add(botId);
        return after;
      });
    },
    [rows, showAll],
  );
  const renderRow = useCallback(
    ({ item, index }: ListRenderItemInfo<ListRow>, actions: TaskActions | undefined) =>
      "count" in item ? (
        <MoreCell item={item} onToggle={toggleShowAll} />
      ) : item.nested ? (
        <TaskCell
          item={item}
          divided={!item.selected && rows[index - 1]?.key !== selectedKey}
          task={state.tasksByBot[item.bot.id]?.find((task) => task.key === item.key)}
          stack={stack}
          actions={actions}
          swiped={swiped === item.key}
          onSwiped={setSwiped}
          onOpen={open}
        />
      ) : (
        <ConversationCell
          item={item}
          stack={stack}
          divided={index > 0 && !item.selected && rows[index - 1]?.key !== selectedKey}
          onOpen={open}
          onFold={gatewayId === null ? undefined : toggleFold}
        />
      ),
    [
      open,
      stack,
      toggleShowAll,
      toggleFold,
      gatewayId,
      state.tasksByBot,
      swiped,
      setSwiped,
      rows,
      selectedKey,
    ],
  );
  return (
    <ScreenFrame rail pane="list" style={{ flex: 1, backgroundColor: c.bg }}>
      <View
        style={{
          flexDirection: "row",
          justifyContent: "flex-end",
          gap: S["space-2"],
          paddingHorizontal: S["space-3"],
          paddingVertical: S["space-2"],
        }}
      >
        {onBack && (
          <View style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: S["space-2"] }}>
            <BackButton label="Back to Home" onPress={onBack} />
            <Txt accessibilityRole="header" weight="strong" style={{ flex: 1 }}>
              All tasks
            </Txt>
          </View>
        )}
        <RoundButton testID="pane-search" label="Search" onPress={onSearch}>
          <SearchIcon color={c.text} />
        </RoundButton>
        {onNew && (
          <RoundButton testID="pane-new-task" label="New task" onPress={onNew}>
            <PlusIcon color={c.text} />
          </RoundButton>
        )}
      </View>
      <HostedList
        ref={list}
        hosts={hosts}
        botId={(item) => ("nested" in item && item.nested ? item.bot.id : undefined)}
        testID="conversation-list"
        keyboardShouldPersistTaps="handled"
        {...indicators}
        accessibilityLabel="Conversations"
        data={rows}
        keyExtractor={(row) => row.key}
        contentContainerStyle={{ paddingHorizontal: S["space-2"], paddingBottom: S["space-3"] }}
        renderRow={renderRow}
        onViewableItemsChanged={onViewableItemsChanged}
        onScrollBeginDrag={() => setSwiped(null)}
        // Rows far above aren't drawn, so their place is the average row's.
        onScrollToIndexFailed={({ index, averageItemLength }) =>
          list.current?.scrollToOffset({ offset: index * averageItemLength })
        }
        ListFooterComponent={
          model.hidden.length > 0 ? (
            <Button
              label={showHidden ? "Hide hidden bots" : "Show hidden bots"}
              variant="quiet"
              onPress={() => setShowHidden((shown) => !shown)}
            />
          ) : undefined
        }
      />
      <View style={{ paddingHorizontal: S["space-2"] }}>
        <BotTaskHosts
          bots={bots}
          hosts={hosts}
          state={state}
          now={now}
          openKey={selectedKey}
          onTaskGone={onTaskGone}
          onOpenBeside={onOpenBeside}
        />
      </View>
    </ScreenFrame>
  );
}
