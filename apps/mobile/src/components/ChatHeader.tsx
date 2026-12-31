import { WHILE_OPEN, type Bot } from "@clawtrate/core";
import {
  useCallback,
  useRef,
  useState,
  type ComponentProps,
  type ComponentRef,
  type ReactNode,
  type Ref,
} from "react";
import { AccessibilityInfo, Pressable, View, type ViewStyle } from "react-native";
import type { AvatarState } from "../../../../packages/ui/src/live.ts";
import { replyMotion } from "../presentation/avatar-motion.ts";
import { sharedMachineLabel } from "../machine.ts";
import { useRuntime } from "../runtime.ts";
import { S, useTheme } from "../theme/index.ts";
import { Avatar } from "./Avatar.tsx";
import { AvatarMotion } from "./AvatarMotion.tsx";
import type { Sidebar } from "../presentation/vertical-bar.ts";
import type { MenuActions } from "../presentation/chat-menu.ts";
import { ChatMenuButton } from "./ChatMenuButton.tsx";
import { SidebarIcon } from "./icons.tsx";
import { useInFront, useReduceMotion } from "./motion.ts";
import { BackButton, HEADER_FONT_SCALE_LIMIT } from "./Top.tsx";
import { Txt } from "./ui.tsx";

const FACE_SIZE = 76;
// With the task's name under it, the compact tile stays about as tall as Back and More.
const COMPACT_FACE_SIZE = 20;
const CONTROL_SIZE = 44;

function Control({
  label,
  id,
  onPress,
  place,
  buttonRef,
  expanded,
  children,
}: {
  label: string;
  id: string;
  onPress: () => void;
  place: Pick<ViewStyle, "left" | "right">;
  buttonRef?: Ref<ComponentRef<typeof Pressable>> | undefined;
  expanded?: boolean;
  children: ReactNode;
}) {
  const { c } = useTheme();
  return (
    <Pressable
      ref={buttonRef}
      testID={id}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={expanded === undefined ? undefined : { expanded }}
      onPress={() => onPress()}
      style={({ pressed }) => ({
        ...place,
        position: "absolute",
        top: S["space-2"],
        width: CONTROL_SIZE,
        height: CONTROL_SIZE,
        alignItems: "center",
        justifyContent: "center",
        borderRadius: CONTROL_SIZE / 2,
        backgroundColor: pressed ? c["bg-selected"] : "transparent",
      })}
    >
      {children}
    </Pressable>
  );
}

type FaceProps = {
  bot: Bot;
  pose: AvatarState;
  reply: string | null;
  ending: { id: string; state: "completed" | "failed" | "stopped" } | undefined;
  current: boolean;
  visible: boolean;
};

/** The bot's creature, which hops at a reply and an ended run while the chat is in front. */
function ChatFace({
  bot,
  pose,
  reply,
  ending,
  current,
  visible,
  size,
}: FaceProps & { size: number }) {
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
    <AvatarMotion
      name={moving ? reaction?.motion : undefined}
      unit={size / 40}
      repeat={false}
      sequence={reaction ?? undefined}
      onDone={clearReaction}
    >
      <View testID="chat-face" collapsable={false}>
        <Avatar
          bot={bot}
          size={size}
          centred
          state={reactionPose ?? pose}
          animate={moving && !reactionPose}
        />
      </View>
    </AvatarMotion>
  );
}

/** The bot's name and face, which open its profile. */
export function TitlePill({
  compact,
  onProfile,
  ...face
}: FaceProps & { compact: boolean; onProfile?: (() => void) | undefined }) {
  const { c, scheme } = useTheme();
  const runtime = useRuntime();
  const { redact } = runtime;
  const machine = sharedMachineLabel(runtime);
  return (
    <Pressable
      testID="title-pill"
      accessibilityRole="button"
      accessibilityLabel={[redact(face.bot.name), machine].filter(Boolean).join(", ")}
      accessibilityHint="Opens bot profile"
      disabled={!onProfile}
      // The compact tile is shorter than a 44pt touch target.
      hitSlop={compact ? { top: 10, bottom: 10 } : undefined}
      onPress={onProfile ? () => onProfile() : undefined}
      style={({ pressed }) => ({
        maxWidth: "100%",
        flexDirection: compact ? "row" : "column",
        gap: compact ? S["space-1"] : 0,
        alignItems: "center",
        paddingHorizontal: S["space-3"],
        paddingTop: compact ? 2 : 0,
        paddingBottom: compact ? 2 : S["space-2"],
        justifyContent: "center",
        borderRadius: 30,
        backgroundColor: c[pressed ? "bg-selected" : onProfile ? "button-fill" : "bg-raised"],
        borderWidth: 1,
        borderColor:
          scheme === "dark"
            ? "rgba(255, 255, 255, 0.07)"
            : onProfile
              ? c["button-line"]
              : "rgba(17, 18, 19, 0.06)",
      })}
    >
      <ChatFace {...face} size={compact ? COMPACT_FACE_SIZE : FACE_SIZE} />
      <Txt
        size={S["text-md"]}
        weight="medium"
        // Until when its engine runs is never cut: it takes a second line where one is too short.
        numberOfLines={!compact && machine?.endsWith(WHILE_OPEN) ? 2 : 1}
        ellipsizeMode={machine ? "middle" : "tail"}
        maxFontSizeMultiplier={HEADER_FONT_SCALE_LIMIT}
        style={{ flexShrink: 1 }}
      >
        {redact(face.bot.name)}
        {machine && <Txt size={S["text-xs"]} color="text-muted">{` · ${machine}`}</Txt>}
      </Txt>
    </Pressable>
  );
}

export function ChatHeader({
  bot,
  pose,
  reply,
  ending,
  current,
  visible,
  vertical,
  inBar = false,
  duo = false,
  compact = false,
  back,
  onBack,
  backMenu,
  onProfile,
  more,
  sidebar,
  task,
}: FaceProps & {
  vertical: boolean;
  /** Under the system's navigation bar, which holds Back, the pill and More. */
  inBar?: boolean;
  duo?: boolean;
  compact?: boolean;
  back: string;
  onBack: () => void;
  backMenu?: MenuActions | undefined;
  onProfile?: (() => void) | undefined;
  more?: Omit<ComponentProps<typeof ChatMenuButton>, "style" | "tint">;
  sidebar?: Sidebar | undefined;
  /** The task's name, kept in view under the bot's; none in the bot's main conversation. */
  task?: string | undefined;
}) {
  const { c } = useTheme();
  const { redact } = useRuntime();
  const sidebarButton = useRef<ComponentRef<typeof Pressable>>(null);
  const focusSidebar = () => {
    if (sidebarButton.current)
      AccessibilityInfo.sendAccessibilityEvent(sidebarButton.current, "focus");
  };
  const face = { bot, pose, reply, ending, current, visible };
  const edge = S["space-2"];
  const controlSpace = vertical || inBar ? 0 : duo && !sidebar ? CONTROL_SIZE * 2 : CONTROL_SIZE;
  return (
    <View
      testID="chat-header"
      pointerEvents="box-none"
      style={{
        alignItems: "center",
        paddingHorizontal: edge + controlSpace,
        paddingTop: S["space-2"],
        paddingBottom: S["space-2"],
      }}
    >
      {!vertical && !inBar && !sidebar && backMenu && (
        <ChatMenuButton
          round
          back
          buttonLabel={back}
          tint={c.text}
          focus={false}
          menu={backMenu.menu}
          onChoose={({ nativeEvent }) =>
            nativeEvent.id === "back" ? onBack() : backMenu.choose(nativeEvent)
          }
          style={{
            position: "absolute",
            top: edge,
            ...(duo ? { right: edge + CONTROL_SIZE } : { left: edge }),
            width: CONTROL_SIZE,
            height: CONTROL_SIZE,
          }}
        />
      )}
      {!vertical && !inBar && !sidebar && !backMenu && (
        <View
          style={{
            position: "absolute",
            top: edge,
            ...(duo ? { right: edge + CONTROL_SIZE } : { left: edge }),
            width: CONTROL_SIZE,
            height: CONTROL_SIZE,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <BackButton label={back} onPress={onBack} />
        </View>
      )}
      {!vertical && sidebar && (
        <Control
          id="conversation-list-toggle"
          buttonRef={sidebarButton}
          label={sidebar.hidden ? "Show list" : "Hide list"}
          expanded={!sidebar.hidden}
          place={{ left: edge }}
          onPress={() => sidebar.toggle(focusSidebar)}
        >
          <SidebarIcon color={c.text} />
        </Control>
      )}
      {!inBar && <TitlePill {...face} compact={compact} onProfile={onProfile} />}
      {inBar && !compact && <ChatFace {...face} size={FACE_SIZE} />}
      {task !== undefined && (
        <Txt
          testID="task-line"
          accessibilityRole="header"
          size={compact ? S["text-sm"] : S["text-base"]}
          weight="medium"
          numberOfLines={compact ? 1 : 2}
          maxFontSizeMultiplier={HEADER_FONT_SCALE_LIMIT}
          style={{ textAlign: "center", marginTop: compact ? 2 : S["space-2"] }}
        >
          {redact(task)}
        </Txt>
      )}
      {!vertical && !inBar && more && (
        <ChatMenuButton
          {...more}
          round
          tint={c.text}
          style={{
            position: "absolute",
            right: edge,
            top: edge,
            width: CONTROL_SIZE,
            height: CONTROL_SIZE,
          }}
        />
      )}
    </View>
  );
}
