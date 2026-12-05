import type { Bot } from "@clawtrate/core";
import { useCallback, useRef, useState, type ComponentRef, type Ref } from "react";
import { AccessibilityInfo, Pressable, View } from "react-native";
import type { AvatarState } from "../../../../packages/ui/src/live.ts";
import { replyMotion } from "../presentation/avatar-motion.ts";
import { useRuntime } from "../runtime.ts";
import { S, useTheme } from "../theme/index.ts";
import { Avatar } from "./Avatar.tsx";
import { AvatarMotion } from "./AvatarMotion.tsx";
import { SidebarIcon } from "./icons.tsx";
import { useInFront, useReduceMotion } from "./motion.ts";
import { BackButton, HEADER_FONT_SCALE_LIMIT } from "./Top.tsx";
import { RoundButton, Txt } from "./ui.tsx";

const FACE_SIZE = 76;

export function ChatHeader({
  bot,
  pose,
  reply,
  ending,
  current,
  visible,
  vertical,
  back,
  onBack,
  onProfile,
  onMore,
  moreRef,
  sidebar,
}: {
  bot: Bot;
  pose: AvatarState;
  reply: string | null;
  ending: { id: string; state: "completed" | "failed" | "stopped" } | undefined;
  current: boolean;
  visible: boolean;
  vertical: boolean;
  back: string;
  onBack: () => void;
  onProfile?: (() => void) | undefined;
  onMore: () => void;
  moreRef?: Ref<ComponentRef<typeof Pressable>> | undefined;
  sidebar?: { hidden: boolean; toggle: (after: () => void) => void } | undefined;
}) {
  const { c, scheme } = useTheme();
  const { redact } = useRuntime();
  const sidebarButton = useRef<ComponentRef<typeof Pressable>>(null);
  const focusSidebar = () => {
    if (sidebarButton.current)
      AccessibilityInfo.sendAccessibilityEvent(sidebarButton.current, "focus");
  };
  const front = useInFront(visible);
  const reduce = useReduceMotion(front);
  const moving = front && !reduce;
  const runId = ending?.id ?? null;
  const [seen, setSeen] = useState({ current, moving, reply, runId });
  const [reaction, setReaction] = useState<{
    motion: "hop" | "bob";
    pose: AvatarState | undefined;
  } | null>(null);
  if (
    seen.current !== current ||
    seen.moving !== moving ||
    seen.reply !== reply ||
    seen.runId !== runId
  ) {
    setSeen({ current, moving, reply, runId });
    if (!moving || !current) {
      setReaction(null);
    } else if (seen.current) {
      const end = ending && ending.id !== seen.runId ? ending.state : null;
      const motion = replyMotion(reply !== null && seen.reply !== reply, end, moving);
      if (motion)
        setReaction({
          motion,
          pose: end === "completed" ? "done" : (end ?? undefined),
        });
    }
  }
  const clearReaction = useCallback(() => setReaction(null), []);
  const reactionPose = pose === "idle" && moving ? reaction?.pose : undefined;
  return (
    <View
      testID="chat-header"
      style={{
        flexDirection: "row",
        alignItems: "flex-start",
        paddingHorizontal: S["space-3"],
        paddingTop: S["space-2"],
        paddingBottom: S["space-2"],
        gap: S["space-2"],
      }}
    >
      {!vertical && <BackButton label={back} onPress={onBack} />}
      {sidebar && (
        <RoundButton
          ref={sidebarButton}
          testID="conversation-list-toggle"
          label={sidebar.hidden ? "Show conversations" : "Hide conversations"}
          expanded={!sidebar.hidden}
          onPress={() => sidebar.toggle(focusSidebar)}
        >
          <SidebarIcon color={c.text} />
        </RoundButton>
      )}
      <Pressable
        testID="title-pill"
        accessibilityRole="button"
        accessibilityLabel={redact(bot.name)}
        accessibilityHint="Opens bot profile"
        disabled={!onProfile}
        onPress={onProfile ? () => onProfile() : undefined}
        style={({ pressed }) => ({
          flexShrink: 1,
          alignItems: "center",
          marginHorizontal: "auto",
          paddingHorizontal: S["space-3"],
          paddingBottom: S["space-2"],
          borderRadius: 30,
          backgroundColor: pressed ? c["bg-selected"] : c["bg-raised"],
          borderWidth: 1,
          borderColor: scheme === "dark" ? "rgba(255, 255, 255, 0.07)" : "rgba(17, 18, 19, 0.06)",
        })}
      >
        <AvatarMotion
          name={moving ? reaction?.motion : undefined}
          unit={FACE_SIZE / 40}
          repeat={false}
          sequence={reaction ?? undefined}
          onDone={clearReaction}
        >
          <View testID="chat-face" collapsable={false}>
            <Avatar
              bot={bot}
              size={FACE_SIZE}
              state={reactionPose ?? pose}
              animate={moving && !reactionPose}
            />
          </View>
        </AvatarMotion>
        <Txt
          size={S["text-md"]}
          weight="medium"
          numberOfLines={1}
          maxFontSizeMultiplier={HEADER_FONT_SCALE_LIMIT}
        >
          {redact(bot.name)}
        </Txt>
      </Pressable>
      {!vertical && (
        <RoundButton ref={moreRef} label="More chat actions" testID="chat-more" onPress={onMore}>
          <Txt weight="strong" size={20} maxFontSizeMultiplier={1} accessibilityElementsHidden>
            …
          </Txt>
        </RoundButton>
      )}
    </View>
  );
}
