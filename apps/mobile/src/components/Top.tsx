// The shell's top band (visual-language.md, sections 8 and 12): no bar, round
// controls that float, and in a bot's screens the title pill with its avatar
// and name between them; then the status strip.

import type { Bot, ClawtrateState } from "@clawtrate/core";
import { GATEWAY_APPEARANCE, gatewayState } from "../presentation/gateway-state.ts";
import { useEffect, useRef, type ComponentRef, type ReactNode } from "react";
import { AccessibilityInfo, Pressable, View, type ViewStyle } from "react-native";
import { S, TOUCH, useTheme } from "../theme/index.ts";
import { Avatar } from "./Avatar.tsx";
import { BackIcon, SearchIcon, SettingsIcon } from "./icons.tsx";
import { TASK_INFO_HINT } from "../presentation/vertical-bar.ts";
import { useRuntime } from "../runtime.ts";
import { StatusStrip, type TaskRetry } from "./Strip.tsx";
import { Dot, RoundButton, Txt } from "./ui.tsx";

/**
 * The protected band at the top of a chat (section 8): 56 points for the
 * floating controls, then 42 for the status strip, 98 in all. The transcript
 * starts below it at rest and scrolls under it.
 */
export const HEADER_BAND = 56;
export const STRIP_BAND = 42;
export const PROTECTED_BAND = HEADER_BAND + STRIP_BAND;
// Single-line labels can grow within the fixed header band at accessibility sizes.
export const HEADER_FONT_SCALE_LIMIT = 2;

export function Top({
  state,
  left,
  right,
  bot,
  taskKey,
  retry,
  onTaskInfo,
  taskInfoOpen = false,
  overlay = false,
  vertical = false,
}: {
  state: ClawtrateState;
  left?: ReactNode;
  vertical?: boolean;
  /** A round control at the top right: Home's Search. */
  right?: ReactNode;
  bot?: Bot;
  taskKey: string | null;
  /** The open task's Try again, shared with the chat: the strip offers it after a drop. */
  retry?: TaskRetry;
  /**
   * Float over the content below (the chat): the controls sit in the header
   * band, and the strip overlays the transcript under them without moving it.
   */
  overlay?: boolean;
  onTaskInfo?: (() => void) | undefined;
  taskInfoOpen?: boolean;
}) {
  const { c } = useTheme();
  if (overlay) {
    return (
      <View pointerEvents="box-none" style={{ position: "absolute", top: 0, left: 0, right: 0 }}>
        {(!vertical || bot) && (
          <View
            style={{
              height: HEADER_BAND,
              paddingHorizontal: S["space-3"],
              flexDirection: "row",
              alignItems: "center",
              gap: right ? S["space-2"] : S["space-3"],
              backgroundColor: c.bg,
            }}
          >
            {left}
            {bot && (
              <TitlePill
                bot={bot}
                onPress={onTaskInfo}
                infoOpen={taskInfoOpen}
                rightControl={!!right}
                leading={vertical}
              />
            )}
            {right}
          </View>
        )}
        <View pointerEvents="box-none" style={{ paddingHorizontal: S["space-3"], paddingTop: 2 }}>
          <StatusStrip state={state} taskKey={taskKey} retry={retry} />
        </View>
      </View>
    );
  }
  return (
    <View
      style={{ paddingHorizontal: S["space-3"], gap: S["space-2"], paddingBottom: S["space-2"] }}
    >
      {!vertical && (
        <View style={{ height: 56, flexDirection: "row", alignItems: "center", gap: S["space-3"] }}>
          {left}
          {bot && <TitlePill bot={bot} />}
          {right && <View style={{ marginLeft: "auto" }}>{right}</View>}
        </View>
      )}
      <StatusStrip state={state} taskKey={taskKey} retry={retry} />
    </View>
  );
}

export function settingsButtonLabel(state: ClawtrateState): string {
  const { label } = GATEWAY_APPEARANCE[gatewayState(state.connection)];
  return `Settings. Gateway ${label.toLowerCase()}.`;
}

/** Home's round Settings button, with the gateway's presence on it as the dot. */
export function SettingsButton({ state, onPress }: { state: ClawtrateState; onPress: () => void }) {
  const { c } = useTheme();
  const { dot } = GATEWAY_APPEARANCE[gatewayState(state.connection)];
  return (
    <View>
      <RoundButton label={settingsButtonLabel(state)} onPress={onPress} testID="settings-button">
        <SettingsIcon color={c.text} />
      </RoundButton>
      <View
        testID={`connection-dot-${dot}`}
        pointerEvents="none"
        style={{
          position: "absolute",
          top: 1,
          right: 1,
          padding: 2,
          borderRadius: 7,
          backgroundColor: c.bg,
        }}
      >
        <Dot tone={dot === "disconnected" ? "off" : dot} />
      </View>
    </View>
  );
}

/** Home's round Search button, at its top right (search.md §11). */
export function SearchButton({ onPress }: { onPress: () => void }) {
  const { c } = useTheme();
  return (
    <RoundButton label="Search" onPress={onPress} testID="search-button">
      <SearchIcon color={c.text} />
    </RoundButton>
  );
}

export function BackButton({ label, onPress }: { label: string; onPress: () => void }) {
  const { c } = useTheme();
  return (
    <RoundButton label={label} onPress={onPress} testID="back">
      <BackIcon color={c.text} />
    </RoundButton>
  );
}

/** The title pill: the bot's avatar and name, centred between the floating controls. */
function TitlePill({
  bot,
  onPress,
  infoOpen = false,
  rightControl = false,
  leading = false,
}: {
  bot: Bot;
  onPress?: (() => void) | undefined;
  infoOpen?: boolean;
  rightControl?: boolean;
  leading?: boolean;
}) {
  const { c, scheme } = useTheme();
  const { redact } = useRuntime();
  const name = redact(bot.name);
  const button = useRef<ComponentRef<typeof Pressable>>(null);
  const wasOpen = useRef(false);
  useEffect(() => {
    if (wasOpen.current && !infoOpen && button.current)
      AccessibilityInfo.sendAccessibilityEvent(button.current, "focus");
    wasOpen.current = infoOpen;
  }, [infoOpen]);
  const style: ViewStyle = {
    flexDirection: "row",
    alignItems: "center",
    gap: S["space-2"],
    minHeight: onPress ? TOUCH.taskRow : 36,
    paddingLeft: 7,
    paddingRight: S["space-4"],
    borderRadius: 999,
    backgroundColor: c["bg-raised"],
    borderWidth: 1,
    borderColor: scheme === "dark" ? "rgba(255, 255, 255, 0.07)" : "rgba(17, 18, 19, 0.06)",
    maxWidth: 240,
    flexShrink: 1,
    marginLeft: leading ? 0 : "auto",
    marginRight: "auto",
    ...(rightControl || leading
      ? {}
      : { transform: [{ translateX: -(TOUCH.roundButton + S["space-3"]) / 2 }] }),
  };
  const title = (
    <>
      <Avatar bot={bot} size={S["avatar-pill"]} />
      <Txt
        size={S["text-md"]}
        weight="medium"
        numberOfLines={1}
        maxFontSizeMultiplier={HEADER_FONT_SCALE_LIMIT}
        style={{ flexShrink: 1 }}
      >
        {name}
      </Txt>
    </>
  );
  return onPress ? (
    <Pressable
      ref={button}
      testID="title-pill"
      accessibilityRole="button"
      accessibilityLabel={name}
      accessibilityHint={TASK_INFO_HINT}
      onPress={() => onPress()}
      style={style}
    >
      {title}
    </Pressable>
  ) : (
    <View
      testID={leading ? undefined : "title-pill"}
      accessible
      accessibilityLabel={name}
      style={style}
    >
      {title}
    </View>
  );
}
