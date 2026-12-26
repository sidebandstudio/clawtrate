import type { Bot, SidebarOrderGroup } from "@clawtrate/core";
import { impactAsync, ImpactFeedbackStyle, selectionAsync } from "expo-haptics";
import { useRef, useState } from "react";
import { ScrollView, View } from "react-native";
import { GestureDetector, usePanGesture } from "react-native-gesture-handler";
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  type SharedValue,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { ScreenFrame } from "./ScreenFrame.tsx";
import { SheetHeader } from "./SheetHeader.tsx";
import { botActionWords, BOT_ACTION_WORDS, movesAt } from "../presentation/bot-actions.ts";
import { useRuntime } from "../runtime.ts";
import { S, TOUCH, useTheme } from "../theme/index.ts";
import { Avatar } from "./Avatar.tsx";
import { HandleIcon } from "./icons.tsx";
import { Txt } from "./ui.tsx";

// Haptics reject on some devices; a missed tick isn't worth an unhandled rejection.
const impact = (style: ImpactFeedbackStyle) => void impactAsync(style).catch(() => {});
const tick = () => void selectionAsync().catch(() => {});

export type OrderGroup = Pick<SidebarOrderGroup, "section"> & { bots: Bot[] };

type Drag = { id: string; dy: number; target: string };

export function BotOrderEditor({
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
  const centers = useSharedValue<Record<string, number>>({});
  const drag = useSharedValue<Drag | null>(null);
  const move = (groupIndex: number, id: string, to: number) =>
    setDraft((was) => {
      const group = was[groupIndex]!;
      // A drop can come before the list draws the one before it, so the row's own index may be old.
      const from = group.bots.findIndex((bot) => bot.id === id);
      if (from === to) return was;
      const bots = [...group.bots];
      bots.splice(to, 0, bots.splice(from, 1)[0]!);
      return was.map((entry, index) => (index === groupIndex ? { ...group, bots } : entry));
    });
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
    <ScreenFrame
      testID="order-editor"
      onAccessibilityEscape={onCancel}
      style={{ flex: 1, backgroundColor: c.bg }}
    >
      <SheetHeader
        id="order"
        bodyID="order-body"
        title="Edit order"
        cancel={{ label: "Cancel", onPress: onCancel }}
        action={{ testID: "order-done", label: "Done", onPress: done }}
      />
      <ScrollView
        testID="order-body"
        contentContainerStyle={{ padding: S["space-3"], gap: S["space-4"] }}
      >
        {local && <Txt color="text-muted">{BOT_ACTION_WORDS.deviceOnly}</Txt>}
        {draft.map(({ bots, section }, groupIndex) => {
          const ids = bots.map((bot) => bot.id);
          return (
            <View key={groupIndex}>
              <Txt
                accessibilityRole="header"
                color="text-muted"
                size={S["text-sm"]}
                style={{ marginBottom: S["space-1"] }}
              >
                {section === undefined ? "Pinned" : section === null ? "Bots" : redact(section)}
              </Txt>
              {bots.map((bot, index) => (
                <OrderRow
                  key={bot.id}
                  bot={bot}
                  index={index}
                  ids={ids}
                  centers={centers}
                  drag={drag}
                  move={(to) => move(groupIndex, bot.id, to)}
                />
              ))}
            </View>
          );
        })}
      </ScrollView>
    </ScreenFrame>
  );
}

function OrderRow({
  bot,
  index,
  ids,
  centers,
  drag,
  move,
}: {
  bot: Bot;
  index: number;
  ids: string[];
  centers: SharedValue<Record<string, number>>;
  drag: SharedValue<Drag | null>;
  move: (to: number) => void;
}) {
  const { c } = useTheme();
  const { redact } = useRuntime();
  const id = bot.id;
  const moves = movesAt(index, ids.length);
  const targetAt = (dy: number) => {
    "worklet";
    const positions = centers.value;
    const center = positions[id];
    if (center === undefined) return index;
    let target = index;
    let nearest = Math.abs(dy);
    for (let i = 0; i < ids.length; i++) {
      const distance = Math.abs((positions[ids[i]!] ?? Infinity) - (center + dy));
      if (distance < nearest) {
        nearest = distance;
        target = i;
      }
    }
    return target;
  };
  const start = useSharedValue(0);
  const pan = usePanGesture({
    minDistance: 0,
    onBegin: ({ absoluteY }) => {
      start.set(absoluteY);
      drag.set({ id, dy: 0, target: id });
      scheduleOnRN(impact, ImpactFeedbackStyle.Medium);
    },
    onUpdate: ({ absoluteY }) => {
      const dy = absoluteY - start.value;
      const target = ids[targetAt(dy)]!;
      if (target !== drag.value?.target) scheduleOnRN(tick);
      drag.set({ id, dy, target });
    },
    onFinalize: ({ absoluteY, canceled }) => {
      if (!canceled) {
        scheduleOnRN(move, targetAt(absoluteY - start.value));
        scheduleOnRN(impact, ImpactFeedbackStyle.Light);
      }
      drag.set(null);
    },
  });
  const row = useAnimatedStyle(() => {
    const current = drag.value;
    const lifted = current?.id === id;
    return {
      backgroundColor: lifted ? c["bg-selected"] : c.bg,
      zIndex: lifted ? 1 : 0,
      transform: [{ translateY: lifted ? current.dy : 0 }],
    };
  });
  const line = useAnimatedStyle(() => ({
    opacity: drag.value?.target === id && drag.value.id !== id ? 1 : 0,
    top: (drag.value?.dy ?? 0) > 0 ? undefined : 0,
    bottom: (drag.value?.dy ?? 0) > 0 ? 0 : undefined,
  }));
  return (
    <Animated.View
      onLayout={({ nativeEvent: { layout } }) => {
        const center = layout.y + layout.height / 2;
        centers.modify((positions) => {
          "worklet";
          positions[id] = center;
          return positions;
        });
      }}
      style={[
        {
          minHeight: TOUCH.row,
          flexDirection: "row",
          alignItems: "center",
          paddingHorizontal: S["space-2"],
          gap: S["space-3"],
          borderRadius: S["radius-md"],
        },
        row,
      ]}
    >
      <Animated.View
        pointerEvents="none"
        style={[
          {
            position: "absolute",
            left: 0,
            right: 0,
            height: 2,
            backgroundColor: c["accent-line"],
          },
          line,
        ]}
      />
      <Avatar bot={bot} size={TOUCH.avatarRow} primary={bot.isDefault} animate={false} />
      <Txt style={{ flex: 1 }}>{redact(bot.name)}</Txt>
      {moves.length > 0 && (
        <GestureDetector gesture={pan}>
          <View
            testID={`order-handle-${redact(id)}`}
            accessible
            accessibilityRole="adjustable"
            accessibilityLabel={redact(`Reorder ${bot.name}`)}
            accessibilityValue={{ text: `${index + 1} of ${ids.length}` }}
            accessibilityActions={moves.map((action) => ({
              name: action === "move-up" ? "decrement" : "increment",
              label: botActionWords(action),
            }))}
            onAccessibilityAction={({ nativeEvent }) => {
              if (nativeEvent.actionName === "decrement" && index > 0) move(index - 1);
              if (nativeEvent.actionName === "increment" && index < ids.length - 1) move(index + 1);
            }}
            style={{
              width: TOUCH.roundButton,
              minHeight: TOUCH.roundButton,
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <HandleIcon color={c["text-muted"]} size={22} />
          </View>
        </GestureDetector>
      )}
    </Animated.View>
  );
}
