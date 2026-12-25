// The shell's top band (visual-language.md, sections 8 and 12): no bar, round
// controls that float, and in a bot's screens the title pill with its avatar
// and name between them; then the status strip.

import type { Bot, ClawtrateState } from "@clawtrate/core";
import { engineMachine } from "../../../../packages/ui/src/format.ts";
import { ENGINE_CONNECT_WORDS } from "../presentation/connect-words.ts";
import { engineRestarting, restartingOn } from "../presentation/engine-update.ts";
import { GATEWAY_APPEARANCE, stripState } from "../presentation/gateway-state.ts";
import { useEffect, useRef, type ComponentRef, type ReactNode } from "react";
import { AccessibilityInfo, Pressable, View, type ViewStyle } from "react-native";
import { S, TOUCH, useTheme } from "../theme/index.ts";
import { Avatar } from "./Avatar.tsx";
import { BackIcon, SearchIcon, SettingsIcon } from "./icons.tsx";
import { TASK_INFO_HINT } from "../presentation/vertical-bar.ts";
import { useRuntime } from "../runtime.ts";
import { StatusStrip } from "./Strip.tsx";
import { Dot, RoundButton, Txt, type DotTone } from "./ui.tsx";

const HEADER_BAND = 56;
// Single-line labels can grow within the fixed header band at accessibility sizes.
export const HEADER_FONT_SCALE_LIMIT = 2;

export function Top({
  state,
  left,
  right,
  bot,
  showStatus = true,
  onTaskInfo,
  taskInfoOpen = false,
  vertical = false,
}: {
  state: ClawtrateState;
  left?: ReactNode;
  vertical?: boolean;
  /** A round control at the top right: Home's Search. */
  right?: ReactNode;
  bot?: Bot;
  showStatus?: boolean;
  onTaskInfo?: (() => void) | undefined;
  taskInfoOpen?: boolean;
}) {
  return (
    <View
      style={{ paddingHorizontal: S["space-3"], gap: S["space-2"], paddingBottom: S["space-2"] }}
    >
      {(!vertical || bot) && (
        <View
          style={{
            height: HEADER_BAND,
            flexDirection: "row",
            alignItems: "center",
            gap: S["space-3"],
          }}
        >
          {left}
          {bot && (
            <TitlePill bot={bot} onPress={onTaskInfo} infoOpen={taskInfoOpen} leading={vertical} />
          )}
          {right && <View style={{ marginLeft: "auto" }}>{right}</View>}
        </View>
      )}
      {showStatus && <StatusStrip state={state} taskKey={null} />}
    </View>
  );
}

export function settingsButtonLabel(state: ClawtrateState): string {
  // On the engine the button is only "Settings"; its value says how the machine is.
  if (engineMachine(state.connection) !== undefined) return "Settings";
  const { label } = GATEWAY_APPEARANCE[stripState(state.connection)];
  return `Settings. Gateway ${label.toLowerCase()}.`;
}

/**
 * On the engine, what VoiceOver reads after "Settings": the connection to the machine, in the
 * connection screens' words (no ellipsis in speech), or the strip's while the engine restarts for
 * its update. Undefined on a gateway, whose label says it.
 */
export function settingsButtonValue(state: ClawtrateState): string | undefined {
  const machine = engineMachine(state.connection);
  if (machine === undefined) return undefined;
  if (engineRestarting(state)) return restartingOn(machine);
  switch (stripState(state.connection)) {
    case "connected":
      return `Connected to ${machine}`;
    case "connecting":
    case "pairing":
      return `Connecting to ${machine}`;
    default:
      return ENGINE_CONNECT_WORDS.cantReach(machine);
  }
}

/** The Settings button's dot: the strip's state, and grey as the strip is while the engine restarts. */
export function settingsDotTone(state: ClawtrateState): DotTone {
  if (engineRestarting(state)) return "off";
  const { dot } = GATEWAY_APPEARANCE[stripState(state.connection)];
  return dot === "disconnected" ? "off" : dot;
}

/** Home's round Settings button, with the gateway's presence on it as the dot. */
export function SettingsButton({
  state,
  onPress,
  showConnection = true,
}: {
  state: ClawtrateState;
  onPress: () => void;
  showConnection?: boolean;
}) {
  const { c, scheme } = useTheme();
  const dot = settingsDotTone(state);
  return (
    <View>
      <RoundButton
        label={showConnection ? settingsButtonLabel(state) : "Settings"}
        value={showConnection ? settingsButtonValue(state) : undefined}
        onPress={onPress}
        testID="settings-button"
        fill={scheme === "light" ? "button-fill" : "bg-raised"}
      >
        <SettingsIcon color={c.text} />
      </RoundButton>
      {showConnection && (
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
          <Dot tone={dot} />
        </View>
      )}
    </View>
  );
}

/** Home's round Search button, at its top right (search.md §11). */
export function SearchButton({ onPress }: { onPress: () => void }) {
  const { c, scheme } = useTheme();
  return (
    <RoundButton
      label="Search"
      onPress={onPress}
      testID="search-button"
      fill={scheme === "light" ? "button-fill" : "bg-raised"}
    >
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
      style={({ pressed }) => [
        style,
        {
          backgroundColor: c[pressed ? "bg-selected" : "button-fill"],
          ...(scheme === "light" && { borderColor: c["button-line"] }),
        },
      ]}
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
