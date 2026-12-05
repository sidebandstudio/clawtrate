import { FAST_MODE_LABEL } from "@clawtrate/core";
import { Switch, View } from "react-native";
import { S, TOUCH, useTheme } from "../theme/index.ts";
import { Txt } from "./ui.tsx";

export function FastModeRow({
  id,
  on,
  line,
  failure,
  disabled,
  onSwitch,
}: {
  id: string;
  on: boolean;
  line: string | null;
  failure?: string | undefined;
  disabled: boolean;
  onSwitch: (on: boolean) => void;
}) {
  const { c } = useTheme();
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
        <Txt accessibilityElementsHidden>{FAST_MODE_LABEL}</Txt>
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
        accessibilityLabel={FAST_MODE_LABEL}
        accessibilityRole="switch"
        accessibilityState={{ checked: on, disabled }}
        value={on}
        disabled={disabled}
        onValueChange={onSwitch}
        trackColor={{ false: c["border-strong"], true: c["bg-inverse"] }}
        ios_backgroundColor={c["border-strong"]}
        thumbColor={on ? c["text-inverse"] : undefined}
      />
    </View>
  );
}
