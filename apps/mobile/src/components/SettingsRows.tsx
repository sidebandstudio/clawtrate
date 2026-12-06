import type { ComponentRef, ReactNode, Ref } from "react";
import { Pressable, StyleSheet, View, useWindowDimensions } from "react-native";
import { S, stacked, TOUCH, useTheme } from "../theme/index.ts";
import type { ColorToken } from "../theme/tokens.ts";
import { ChevronIcon } from "./icons.tsx";
import { Dot, Txt, type DotTone } from "./ui.tsx";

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
  value,
  valueID,
  valueDot,
  onPress,
  testID,
  disabled = false,
  busy = false,
  tone = "text",
  valueTone = "text-muted",
  strong = false,
  navigates = true,
  wrapValue = false,
  rowRef,
}: {
  label: string;
  value?: string;
  valueID?: string;
  valueDot?: DotTone;
  onPress?: (() => void) | undefined;
  testID: string;
  disabled?: boolean;
  busy?: boolean;
  tone?: ColorToken;
  valueTone?: ColorToken;
  strong?: boolean;
  navigates?: boolean;
  wrapValue?: boolean;
  rowRef?: Ref<ComponentRef<typeof Pressable>>;
}) {
  const { c } = useTheme();
  const { fontScale, width } = useWindowDimensions();
  const below = stacked(fontScale) || width < 350;
  const wrapRow = wrapValue && !below;
  const name = (
    <Txt
      color={tone}
      weight={strong ? "strong" : "regular"}
      style={wrapRow ? { flexGrow: 1, flexShrink: 0 } : undefined}
    >
      {label}
    </Txt>
  );
  const valueLabel = value && (
    <Txt
      testID={valueID}
      size={S["text-sm"]}
      color={valueTone}
      style={
        valueDot
          ? { flexShrink: 1 }
          : below
            ? undefined
            : { flexShrink: 0, ...(wrapValue && { maxWidth: "100%" }) }
      }
    >
      {value}
    </Txt>
  );
  const valueText =
    valueLabel && valueDot ? (
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: S["space-1"],
          ...(wrapRow && { maxWidth: "100%" }),
        }}
      >
        <Dot tone={valueDot} {...(valueID && { testID: `${valueID}-dot` })} />
        {valueLabel}
      </View>
    ) : (
      valueLabel
    );
  const content = (
    <>
      {wrapRow ? (
        name
      ) : (
        <View style={{ flex: 1, gap: 2 }}>
          {name}
          {below && valueText}
        </View>
      )}
      {!below && valueText}
    </>
  );
  if (!onPress)
    return (
      <View
        testID={testID}
        accessible
        accessibilityLabel={value ? `${label}, ${value}` : label}
        style={[settingsRowStyle, wrapValue && { flexWrap: "wrap", rowGap: 2 }]}
      >
        {content}
      </View>
    );
  return (
    <Pressable
      ref={rowRef}
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={value ? `${label}, ${value}` : label}
      accessibilityState={{ disabled, busy }}
      disabled={disabled}
      onPress={() => onPress()}
      style={({ pressed }) => ({
        ...settingsRowStyle,
        ...(wrapValue && { flexWrap: "wrap", rowGap: 2 }),
        ...(pressed && { backgroundColor: c["bg-selected"] }),
      })}
    >
      {content}
      {navigates && <ChevronIcon color={c["text-faint"]} size={14} />}
    </Pressable>
  );
}
