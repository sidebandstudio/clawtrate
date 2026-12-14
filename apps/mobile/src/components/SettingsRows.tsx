import type { ComponentRef, ReactNode, Ref } from "react";
import { Pressable, StyleSheet, View, useWindowDimensions } from "react-native";
import { S, stacked, TOUCH, useTheme } from "../theme/index.ts";
import type { ColorToken } from "../theme/tokens.ts";
import { ChevronIcon } from "./icons.tsx";
import { NameValueRow, StateValue } from "./NameValueRow.tsx";
import { ClockRow } from "./ScreenFrame.tsx";
import { Txt, type DotTone } from "./ui.tsx";

export const settingsColumn = {
  alignSelf: "center",
  width: "100%",
  maxWidth: 560,
  paddingHorizontal: S["space-4"],
} as const;

/** `top`: its buttons start level with the top of a title on more than one line (UI rule 24). */
export function SettingsHeader({ children, top = false }: { children: ReactNode; top?: boolean }) {
  return (
    <ClockRow>
      <View
        style={{
          ...settingsColumn,
          flexDirection: "row",
          alignItems: top ? "flex-start" : "center",
          paddingVertical: S["space-4"],
          gap: S["space-3"],
        }}
      >
        {children}
      </View>
    </ClockRow>
  );
}

export function SettingsGroup({ title, children }: { title?: string; children: ReactNode }) {
  const { c } = useTheme();
  return (
    <View style={{ gap: 6 }}>
      {title && (
        <Txt
          accessibilityRole="header"
          size={S["text-sm"]}
          color="text-muted"
          weight="medium"
          style={{ marginHorizontal: S["space-4"] }}
        >
          {title}
        </Txt>
      )}
      <View style={{ backgroundColor: c["bg-bubble"], borderRadius: 16, overflow: "hidden" }}>
        {children}
      </View>
    </View>
  );
}

export function SettingsDivider() {
  const { c } = useTheme();
  return (
    <View
      style={{
        marginHorizontal: S["space-4"],
        height: StyleSheet.hairlineWidth,
        backgroundColor: c.border,
      }}
    />
  );
}

export const settingsRowStyle = {
  minHeight: TOUCH.taskRow,
  flexDirection: "row",
  alignItems: "center",
  gap: S["space-3"],
  paddingHorizontal: S["space-4"],
  paddingVertical: 10,
} as const;

export function SettingsRow({
  label,
  line,
  lineID,
  value,
  valueID,
  valueDot,
  onPress,
  testID,
  disabled = false,
  busy = false,
  tone = "text",
  valueTone = "text-muted",
  lineTone = "text-muted",
  strong = false,
  navigates = true,
  wrapValue = false,
  rowRef,
}: {
  label: string;
  line?: string;
  lineID?: string;
  value?: string;
  valueID?: string;
  valueDot?: DotTone;
  onPress?: (() => void) | undefined;
  testID: string;
  disabled?: boolean;
  busy?: boolean;
  tone?: ColorToken;
  valueTone?: ColorToken;
  lineTone?: ColorToken | undefined;
  strong?: boolean;
  navigates?: boolean;
  wrapValue?: boolean;
  rowRef?: Ref<ComponentRef<typeof Pressable>>;
}) {
  const { c } = useTheme();
  const { fontScale, width } = useWindowDimensions();
  const below = stacked(fontScale) || width < 350;
  const labelProps = { color: tone, weight: strong ? "strong" : "regular" } as const;
  const valueProps = { testID: valueID, color: valueTone } as const;
  const state = value && valueDot ? { label: value, tone: valueDot } : undefined;
  const valueText = state ? (
    <StateValue state={state} valueProps={valueProps} gap={S["space-1"]} />
  ) : (
    value && (
      <Txt {...valueProps} size={S["text-sm"]} style={below ? undefined : { flexShrink: 0 }}>
        {value}
      </Txt>
    )
  );
  const content = wrapValue ? (
    <View style={{ flex: 1 }}>
      <NameValueRow
        label={label}
        value={value}
        state={state}
        labelProps={labelProps}
        valueProps={valueProps}
      />
    </View>
  ) : (
    <>
      <View style={{ flex: 1, gap: 2 }}>
        <Txt {...labelProps}>{label}</Txt>
        {line && (
          <Txt testID={lineID} size={S["text-sm"]} color={lineTone}>
            {line}
          </Txt>
        )}
        {below && valueText}
      </View>
      {!below && valueText}
    </>
  );
  if (!onPress)
    return (
      <View
        testID={testID}
        accessible
        accessibilityLabel={[label, line, value].filter(Boolean).join(", ")}
        style={settingsRowStyle}
      >
        {content}
      </View>
    );
  return (
    <Pressable
      ref={rowRef}
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={[label, line, value].filter(Boolean).join(", ")}
      accessibilityState={{ disabled, busy }}
      disabled={disabled}
      onPress={() => onPress()}
      style={({ pressed }) => ({
        ...settingsRowStyle,
        ...(pressed && { backgroundColor: c["bg-selected"] }),
      })}
    >
      {content}
      {navigates && <ChevronIcon color={c["text-faint"]} size={14} />}
    </Pressable>
  );
}
