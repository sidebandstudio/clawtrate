import type { ClawtrateState } from "@clawtrate/core";
import { useState } from "react";
import { FlatList, Pressable, useWindowDimensions, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import type { SeenMap } from "../../../../packages/ui/src/unread.ts";
import { Avatar } from "../components/Avatar.tsx";
import { useBotActions } from "../components/BotActions.tsx";
import { PlusIcon, SearchIcon } from "../components/icons.tsx";
import { StateMark } from "../components/StateMark.tsx";
import { Button, RoundButton, Txt, UnreadDot } from "../components/ui.tsx";
import { homeModel } from "../lists.ts";
import { conversationRows } from "../presentation/conversation-list.ts";
import { useRuntime } from "../runtime.ts";
import { S, stacked, TOUCH, useTheme } from "../theme/index.ts";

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
  onOpen: (target: { botId: string; key: string }) => void;
  onSearch: () => void;
  onNew?: (() => void) | undefined;
  onNewTask: (botId: string) => void;
  onProfile: (botId: string) => void;
}) {
  const { c } = useTheme();
  const { redact } = useRuntime();
  const stack = stacked(useWindowDimensions().fontScale);
  const [showHidden, setShowHidden] = useState(false);
  const actions = useBotActions({ state, kept, onNewTask, onProfile });
  const model = homeModel(state, seen, now, kept, actions.arrangement);
  const rows = conversationRows(
    state,
    [
      ...model.pinned,
      ...model.rows,
      ...model.sections.flatMap(({ rows }) => rows),
      ...(showHidden ? model.hidden : []),
    ],
    seen,
    now,
    selectedKey,
  );
  return (
    <SafeAreaView edges={["left", "top", "bottom"]} style={{ flex: 1, backgroundColor: c.bg }}>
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
        testID="conversation-list"
        accessibilityLabel="Conversations"
        data={rows}
        keyExtractor={(row) => row.key}
        contentContainerStyle={{ paddingHorizontal: S["space-2"], paddingBottom: S["space-3"] }}
        renderItem={({ item }) => (
          <Pressable
            testID={
              item.nested ? `pane-task-${redact(item.key)}` : `pane-bot-${redact(item.bot.id)}`
            }
            accessibilityRole="button"
            accessibilityLabel={redact(
              item.nested ? `${item.spoken}, ${item.bot.name}` : item.spoken,
            )}
            accessibilityState={{ selected: item.selected }}
            onPress={() => onOpen({ botId: item.bot.id, key: item.key })}
            style={({ pressed }) => ({
              minHeight: TOUCH.row,
              flexDirection: "row",
              alignItems: stack ? "flex-start" : "center",
              gap: S["space-2"],
              paddingHorizontal: S["space-2"],
              paddingVertical: S["space-2"],
              marginLeft: item.nested ? S["space-4"] : 0,
              borderRadius: S["radius-sm"],
              backgroundColor: item.selected
                ? c["bg-selected"]
                : pressed
                  ? c["bg-hover"]
                  : "transparent",
            })}
          >
            <Avatar
              bot={item.bot}
              size={item.nested ? S["avatar-pill"] : TOUCH.avatarRow}
              primary={item.bot.isDefault}
              state={item.state === "done-with-failures" ? "done" : (item.state ?? "idle")}
            />
            <View style={{ flex: 1, gap: 2 }}>
              <View style={{ flexDirection: stack ? "column" : "row", gap: S["space-1"] }}>
                <Txt
                  size={TOUCH.bodyText}
                  weight="strong"
                  numberOfLines={stack ? undefined : 1}
                  style={{ flex: stack ? undefined : 1 }}
                >
                  {redact(item.title)}
                </Txt>
                {item.time !== "" && (
                  <Txt
                    size={S["text-xs"]}
                    color="text-faint"
                    style={{ fontVariant: ["tabular-nums"] }}
                  >
                    {item.time}
                  </Txt>
                )}
              </View>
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
            </View>
          </Pressable>
        )}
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
    </SafeAreaView>
  );
}
