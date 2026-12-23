import { HStack, Spacer, Text as UIText, Toggle, VStack } from "@expo/ui/swift-ui";
import {
  accessibilityAddTraits,
  accessibilityElement,
  accessibilityHidden,
  accessibilityLabel,
  disabled,
  font,
  foregroundStyle,
  labelsHidden,
} from "@expo/ui/swift-ui/modifiers";
import * as Haptics from "expo-haptics";
import { createContext, useContext, useEffect } from "react";
import { AccessibilityInfo } from "react-native";
import { useTheme } from "../theme/index.ts";

type Tone = "text" | "text-muted" | "danger";

export function Words({
  children,
  color = "text",
  sub = false,
  header = false,
  testID,
}: {
  children: string;
  color?: Tone;
  sub?: boolean;
  header?: boolean;
  testID?: string;
}) {
  const { c } = useTheme();
  const heading = header ? [accessibilityAddTraits(["isHeader"])] : [];
  const text = (
    <UIText
      modifiers={[
        font({ textStyle: sub ? "subheadline" : "body" }),
        foregroundStyle(c[color]),
        ...(testID ? [] : heading),
      ]}
    >
      {children}
    </UIText>
  );
  // A SwiftUI text drops its own id in a list row; a stack around it keeps the id, and its label
  // makes the id and the words one element.
  return testID ? (
    <HStack
      testID={testID}
      modifiers={[accessibilityElement("ignore"), accessibilityLabel(children), ...heading]}
    >
      {text}
    </HStack>
  ) : (
    text
  );
}

/** A setting's name, a heading for VoiceOver's Headings rotor (#1947), and its value. */
export function ValueRow({
  name,
  value,
  nameId,
  valueId,
}: {
  name: string;
  value?: string;
  nameId?: string;
  valueId?: string;
}) {
  return (
    <HStack>
      <Words header {...(nameId ? { testID: nameId } : {})}>
        {name}
      </Words>
      <Spacer />
      {value === undefined ? null : (
        <Words color="text-muted" {...(valueId ? { testID: valueId } : {})}>
          {value}
        </Words>
      )}
    </HStack>
  );
}

/** Whether the profile is on screen and not under one of its pages. */
export const Uncovered = createContext(true);

// SwiftUI text has no alert role. A problem under another page is read when the page closes.
export function useFormAlert(text: string | undefined) {
  const uncovered = useContext(Uncovered);
  useEffect(() => {
    if (text && uncovered)
      AccessibilityInfo.announceForAccessibilityWithOptions(text, { queue: true });
  }, [text, uncovered]);
}

export function FormSwitch({
  id,
  label,
  line,
  on,
  held,
  onSwitch,
}: {
  id: string;
  label: string;
  line: string;
  on: boolean;
  held: boolean;
  onSwitch: (on: boolean) => void;
}) {
  // VoiceOver reads the switch by its name, so the name beside it is hidden.
  return (
    <HStack spacing={12}>
      <VStack alignment="leading" spacing={2}>
        <HStack modifiers={[accessibilityHidden(true)]}>
          <Words>{label}</Words>
        </HStack>
        <Words sub color="text-muted" testID={`${id}-line`}>
          {line}
        </Words>
      </VStack>
      <Spacer />
      <Toggle
        testID={id}
        isOn={on}
        onIsOnChange={(next) => {
          if (next !== on) void Haptics.selectionAsync().catch(() => {});
          onSwitch(next);
        }}
        modifiers={[labelsHidden(), accessibilityLabel(label), disabled(held)]}
      />
    </HStack>
  );
}
