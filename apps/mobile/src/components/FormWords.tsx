import { HStack, Spacer, Text as UIText } from "@expo/ui/swift-ui";
import {
  accessibilityAddTraits,
  accessibilityElement,
  accessibilityLabel,
  font,
  foregroundStyle,
} from "@expo/ui/swift-ui/modifiers";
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
