import type { ComponentProps } from "react";
import { View, type ViewStyle } from "react-native";
import { S } from "../theme/index.ts";
import { Dot, Txt, type DotTone } from "./ui.tsx";

type TextProps = Omit<ComponentProps<typeof Txt>, "children">;
export type RowState = { label: string; tone: DotTone };

export function StateValue({
  state,
  valueProps,
  testID,
  gap = S["space-2"],
  style,
}: {
  state: RowState;
  valueProps?: TextProps | undefined;
  testID?: string | undefined;
  gap?: number;
  style?: ViewStyle | undefined;
}) {
  return (
    <View testID={testID} style={[{ flexDirection: "row", alignItems: "center", gap }, style]}>
      <Dot tone={state.tone} {...(valueProps?.testID && { testID: `${valueProps.testID}-dot` })} />
      <Txt
        size={S["text-sm"]}
        color="text-muted"
        {...valueProps}
        style={[{ flexShrink: 1 }, valueProps?.style]}
      >
        {state.label}
      </Txt>
    </View>
  );
}

/** A wrapped flex line starts at the name's left edge without measuring the window. */
export function NameValueRow({
  label,
  value,
  state,
  labelProps,
  valueProps,
  stateID,
  testID,
  style,
}: {
  label: string;
  value?: string | undefined;
  state?: RowState | undefined;
  labelProps?: TextProps;
  valueProps?: TextProps;
  stateID?: string;
  testID?: string;
  style?: ViewStyle;
}) {
  const trailingStyle = { flexShrink: 0, maxWidth: "100%" } as const;
  return (
    <View
      testID={testID}
      style={[
        {
          flexDirection: "row",
          flexWrap: "wrap",
          alignItems: "center",
          columnGap: S["space-3"],
          rowGap: 2,
        },
        style,
      ]}
    >
      <Txt
        {...labelProps}
        style={[labelProps?.style, { flexGrow: 1, flexShrink: 0, maxWidth: "100%" }]}
      >
        {label}
      </Txt>
      {state ? (
        <StateValue state={state} valueProps={valueProps} testID={stateID} style={trailingStyle} />
      ) : value ? (
        <View style={trailingStyle}>
          <Txt
            size={S["text-sm"]}
            color="text-muted"
            {...valueProps}
            style={[{ flexShrink: 1 }, valueProps?.style]}
          >
            {value}
          </Txt>
        </View>
      ) : null}
    </View>
  );
}
