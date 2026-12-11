import type { ClawtrateState } from "@clawtrate/core";
import { memo, useCallback, useRef, useState } from "react";
import {
  FlatList,
  Pressable,
  StyleSheet,
  useWindowDimensions,
  View,
  type FlatListProps,
  type ListRenderItem,
} from "react-native";
import { ScreenFrame } from "../components/ScreenFrame.tsx";
import type { SeenMap } from "../../../../packages/ui/src/unread.ts";
import { Avatar } from "../components/Avatar.tsx";
import { useBotActions } from "../components/BotActions.tsx";
import { ChevronIcon, PlusIcon, SearchIcon } from "../components/icons.tsx";
import { PriorityRow, TaskTitleRow } from "../components/PriorityRow.tsx";
import { StateMark } from "../components/StateMark.tsx";
import { Button, Name, RoundButton, Txt, UnreadDot } from "../components/ui.tsx";
import { homeArrangement } from "../lists.ts";
import {
  createConversationRows,
  type ConversationRow,
  type ListRow,
  type MoreRow,
} from "../presentation/conversation-list.ts";
import { useRuntime } from "../runtime.ts";
import { S, stacked, TOUCH, useTheme } from "../theme/index.ts";

type OpenConversation = (target: { botId: string; key: string }) => void;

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
}: {
  item: ConversationRow;
  stack: boolean;
  /** A bot's row after another bot's group: a hairline sets the groups apart. */
  divided: boolean;
  onOpen: OpenConversation;
}) {
  const { c } = useTheme();
  const { redact } = useRuntime();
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
    <Pressable
      testID={item.nested ? `pane-task-${redact(item.key)}` : `pane-bot-${redact(item.bot.id)}`}
      accessibilityRole="button"
      accessibilityLabel={redact(item.nested ? `${item.spoken}, ${item.bot.name}` : item.spoken)}
      accessibilityState={{ selected: item.selected }}
      onPress={() => {
        if (!item.selected) onOpen({ botId: item.bot.id, key: item.key });
      }}
      style={({ pressed }) => ({
        flex: item.nested ? 1 : undefined,
        minHeight: item.nested ? TOUCH.taskRow : TOUCH.row,
        flexDirection: "row",
        alignItems: stack ? "flex-start" : "center",
        gap: S["space-2"],
        paddingHorizontal: S["space-2"],
        paddingVertical: item.nested ? S["space-1"] : S["space-2"],
        borderRadius: S["radius-sm"],
        backgroundColor: item.selected ? c["bg-selected"] : pressed ? c["bg-hover"] : "transparent",
      })}
    >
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
          state={item.state === "done-with-failures" ? "done" : (item.state ?? "idle")}
        />
      )}
      <View style={{ flex: 1, gap: 2 }}>
        {stack ? (
          <View style={{ gap: S["space-1"] }}>
            {name}
            {time}
          </View>
        ) : item.nested ? (
          <TaskTitleRow name={name} time={time} gap={S["space-1"]} />
        ) : (
          <PriorityRow name={name} nameKey={title} time={time} gap={S["space-1"]} alignTimeRight />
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
  );
  if (item.nested)
    return (
      <View style={{ flexDirection: "row" }}>
        <TreeLine />
        {row}
      </View>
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
      {row}
    </View>
  ) : (
    row
  );
});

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
  onNew,
  onNewTask,
  onProfile,
}: {
  state: ClawtrateState;
  seen: SeenMap;
  now: number;
  kept: string | null;
  selectedKey: string | null;
  onOpen: OpenConversation;
  onSearch: () => void;
  onNew?: (() => void) | undefined;
  onNewTask: (botId: string) => void;
  onProfile: (botId: string) => void;
}) {
  const { c } = useTheme();
  const stack = stacked(useWindowDimensions().fontScale);
  const [showHidden, setShowHidden] = useState(false);
  const [showAll, setShowAll] = useState<ReadonlySet<string>>(() => new Set());
  const list = useRef<FlatList<ListRow>>(null);
  const actions = useBotActions({ state, kept, onNewTask, onProfile });
  const model = homeArrangement(state, kept, actions.arrangement);
  const [rowsFor] = useState(createConversationRows);
  const rows = rowsFor(
    state,
    [
      ...model.pinned,
      ...model.list,
      ...model.sections.flatMap(({ bots }) => bots),
      ...(showHidden ? model.hidden : []),
    ],
    seen,
    now,
    selectedKey,
    showAll,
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
  const renderItem = useCallback<ListRenderItem<ListRow>>(
    ({ item, index }) =>
      "count" in item ? (
        <MoreCell item={item} onToggle={toggleShowAll} />
      ) : (
        <ConversationCell
          item={item}
          stack={stack}
          divided={index > 0 && !item.nested}
          onOpen={onOpen}
        />
      ),
    [onOpen, stack, toggleShowAll],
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
        <RoundButton testID="pane-search" label="Search" onPress={onSearch}>
          <SearchIcon color={c.text} />
        </RoundButton>
        {onNew && (
          <RoundButton testID="pane-new-task" label="New task" onPress={onNew}>
            <PlusIcon color={c.text} />
          </RoundButton>
        )}
      </View>
      <FlatList
        ref={list}
        testID="conversation-list"
        accessibilityLabel="Conversations"
        data={rows}
        keyExtractor={(row) => row.key}
        contentContainerStyle={{ paddingHorizontal: S["space-2"], paddingBottom: S["space-3"] }}
        renderItem={renderItem}
        onViewableItemsChanged={onViewableItemsChanged}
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
    </ScreenFrame>
  );
}
