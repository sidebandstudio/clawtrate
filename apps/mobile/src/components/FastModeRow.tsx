import { FAST_MODE_LABEL } from "@clawtrate/core";
import * as Haptics from "expo-haptics";
import { useState } from "react";
import { Switch, View } from "react-native";
import { S, TOUCH, useTheme } from "../theme/index.ts";
import { Txt } from "./ui.tsx";

export function FastModeRow({
  id,
  label = FAST_MODE_LABEL,
  on,
  line,
  failure,
  disabled,
  onSwitch,
}: {
  id: string;
  label?: string;
  on: boolean;
  line: string | null;
  failure?: string | undefined;
  disabled: boolean;
  onSwitch: (on: boolean) => void;
}) {
  const { c } = useTheme();
  const [calls, setCalls] = useState("");
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        minHeight: TOUCH.taskRow,
        gap: S["space-3"],
      }}
    >
      <View style={{ flex: 1, gap: 2 }}>
        <Txt accessibilityElementsHidden>{label}</Txt>
        {(failure ?? line) && (
          <Txt
            testID={`${id}-line`}
            accessibilityRole={failure ? "alert" : undefined}
            size={S["text-sm"]}
            color="text-muted"
          >
            {failure ?? line}
          </Txt>
        )}
      </View>
      <Switch
        testID={id}
        accessibilityLabel={calls ? `${label} [DBG${calls}]` : label}
        accessibilityRole="switch"
        accessibilityState={{ checked: on, disabled }}
        value={on}
        disabled={disabled}
        onValueChange={(next) => {
          setCalls((was) => `${was} call(${next},on=${on},disabled=${disabled})`);
          if (next !== on) void Haptics.selectionAsync().catch(() => {});
          onSwitch(next);
        }}
        trackColor={{ false: c["border-strong"], true: c["bg-inverse"] }}
        ios_backgroundColor={c["border-strong"]}
        thumbColor={on ? c["text-inverse"] : undefined}
      />
    </View>
  );
}
