import type { Bot, SidebarOrderGroup } from "@clawtrate/core";
import { useRef, useState } from "react";
import { Modal, ScrollView, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { botActionWords, BOT_ACTION_WORDS, movesAt } from "../presentation/bot-actions.ts";
import { useRuntime } from "../runtime.ts";
import { S, TOUCH, useTheme } from "../theme/index.ts";
import { Avatar } from "./Avatar.tsx";
import { HandleIcon } from "./icons.tsx";
import { Button, Txt } from "./ui.tsx";

export type OrderGroup = Pick<SidebarOrderGroup, "section"> & { bots: Bot[] };

export function BotOrderSheet({
  groups,
  local,
  onCancel,
  onDone,
}: {
  groups: OrderGroup[];
  local: boolean;
  onCancel: () => void;
  onDone: (changes: SidebarOrderGroup[]) => void;
}) {
  const { c } = useTheme();
  const { redact } = useRuntime();
  const finished = useRef(false);
  const [draft, setDraft] = useState(groups);
  const centers = useRef(new Map<string, number>());
  const start = useRef<{ id: string; pageY: number } | null>(null);
  const [drag, setDrag] = useState<{ id: string; dy: number; target: string } | null>(null);
  const endDrag = () => {
    start.current = null;
    setDrag(null);
  };
  const move = (groupIndex: number, from: number, to: number) => {
    if (from === to) return;
    setDraft((was) => {
      const group = was[groupIndex]!;
      const bots = [...group.bots];
      bots.splice(to, 0, bots.splice(from, 1)[0]!);
      return was.map((entry, index) => (index === groupIndex ? { ...group, bots } : entry));
    });
  };
  const done = () => {
    if (finished.current) return;
    finished.current = true;
    const changes: SidebarOrderGroup[] = [];
    draft.forEach(({ bots, ...group }, index) => {
      const before = groups[index]!.bots;
      if (bots.some((bot, i) => bot.id !== before[i]?.id))
        changes.push({
          ...group,
          from: before.map((bot) => bot.id),
          to: bots.map((bot) => bot.id),
        });
    });
    onDone(changes);
  };
  return (
    <Modal visible presentationStyle="fullScreen" animationType="none" onRequestClose={onCancel}>
      <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }}>
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            flexWrap: "wrap",
            padding: S["space-2"],
          }}
        >
          <Button label="Cancel" variant="quiet" onPress={onCancel} />
          <Txt accessibilityRole="header" weight="strong" size={TOUCH.bodyText}>
            Edit order
          </Txt>
          <Button testID="order-done" label="Done" variant="primary" onPress={done} />
        </View>
        <ScrollView
          scrollEnabled={drag === null}
          contentContainerStyle={{ padding: S["space-3"], gap: S["space-4"] }}
        >
          {local && <Txt color="text-muted">{BOT_ACTION_WORDS.deviceOnly}</Txt>}
          {draft.map(({ bots, section }, groupIndex) => (
            <View key={groupIndex}>
              <Txt
                accessibilityRole="header"
                color="text-muted"
                size={S["text-sm"]}
                style={{ marginBottom: S["space-1"] }}
              >
                {section === undefined ? "Pinned" : section === null ? "Bots" : redact(section)}
              </Txt>
              {bots.map((bot, index) => {
                const id = bot.id;
                const moves = movesAt(index, bots.length);
                const targetAt = (pageY: number) => {
                  const origin = start.current;
                  if (!origin || origin.id !== id) return null;
                  const center = centers.current.get(id);
                  if (center === undefined) return null;
                  const dy = pageY - origin.pageY;
                  const distance = (other: Bot) =>
                    Math.abs((centers.current.get(other.id) ?? Infinity) - (center + dy));
                  const target = bots.reduce(
                    (closest, other) => (distance(other) < distance(closest) ? other : closest),
                    bot,
                  );
                  return { id, dy, target: target.id };
                };
                const lifted = drag?.id === id;
                const target = drag?.target === id && !lifted;
                return (
                  <View
                    key={id}
                    onLayout={({ nativeEvent: { layout } }) =>
                      centers.current.set(id, layout.y + layout.height / 2)
                    }
                    style={{
                      minHeight: TOUCH.row,
                      flexDirection: "row",
                      alignItems: "center",
                      paddingHorizontal: S["space-2"],
                      gap: S["space-3"],
                      backgroundColor: lifted ? c["bg-selected"] : c.bg,
                      borderRadius: S["radius-md"],
                      zIndex: lifted ? 1 : 0,
                      transform: [{ translateY: lifted ? drag.dy : 0 }],
                    }}
                  >
                    {target && (
                      <View
                        pointerEvents="none"
                        style={{
                          position: "absolute",
                          left: 0,
                          right: 0,
                          height: 2,
                          backgroundColor: c["accent-line"],
                          ...(drag.dy > 0 ? { bottom: 0 } : { top: 0 }),
                        }}
                      />
                    )}
                    <Avatar
                      bot={bot}
                      size={TOUCH.avatarRow}
                      primary={bot.isDefault}
                      animate={false}
                    />
                    <Txt style={{ flex: 1 }}>{redact(bot.name)}</Txt>
                    {moves.length > 0 && (
                      <View
                        testID={`order-handle-${redact(id)}`}
                        accessible
                        accessibilityRole="adjustable"
                        accessibilityLabel={redact(`Reorder ${bot.name}`)}
                        accessibilityValue={{ text: `${index + 1} of ${bots.length}` }}
                        accessibilityActions={moves.map((action) => ({
                          name: action === "move-up" ? "decrement" : "increment",
                          label: botActionWords(action),
                        }))}
                        onAccessibilityAction={({ nativeEvent }) => {
                          if (nativeEvent.actionName === "decrement" && index > 0)
                            move(groupIndex, index, index - 1);
                          if (nativeEvent.actionName === "increment" && index < bots.length - 1)
                            move(groupIndex, index, index + 1);
                        }}
                        onStartShouldSetResponder={() => true}
                        onResponderGrant={({ nativeEvent }) => {
                          start.current = { id, pageY: nativeEvent.pageY };
                          setDrag({ id, dy: 0, target: id });
                        }}
                        onResponderMove={({ nativeEvent }) => setDrag(targetAt(nativeEvent.pageY))}
                        onResponderRelease={({ nativeEvent }) => {
                          const drop = targetAt(nativeEvent.pageY);
                          endDrag();
                          if (drop)
                            move(
                              groupIndex,
                              index,
                              bots.findIndex((each) => each.id === drop.target),
                            );
                        }}
                        onResponderTerminationRequest={() => false}
                        onResponderTerminate={endDrag}
                        style={{
                          width: TOUCH.roundButton,
                          minHeight: TOUCH.roundButton,
                          alignItems: "center",
                          justifyContent: "center",
                        }}
                      >
                        <HandleIcon color={c["text-muted"]} size={22} />
                      </View>
                    )}
                  </View>
                );
              })}
            </View>
          ))}
        </ScrollView>
      </SafeAreaView>
    </Modal>
  );
}
