import {
  AVATAR_COLOR_NAMES,
  AVATAR_COLORS,
  AVATAR_FAMILIES,
  AVATAR_PARTS,
  avatarVariation,
  firstChoice,
  type AvatarChoice,
} from "@clawtrate/core";
import type { ReactNode } from "react";
import { Pressable, View } from "react-native";
import {
  COLOR_WORDS,
  FAMILY_WORDS,
  PART_WORDS,
  VALUE_WORDS,
} from "../../../../packages/ui/src/bots/avatar-words.ts";
import { useTheme } from "../theme/index.ts";
import { Creature } from "./Creature.tsx";
import { Txt } from "./ui.tsx";

export const PICKER_VARIATION = avatarVariation("preview");

export function CreaturePicker({
  choice,
  onChoose,
}: {
  choice: AvatarChoice;
  onChoose: (choice: AvatarChoice) => void;
}) {
  const { c } = useTheme();
  const radio = (
    id: string,
    label: string,
    checked: boolean,
    onPress: () => void,
    child: ReactNode,
  ) => (
    <Pressable
      key={id}
      testID={`creature-${id}`}
      accessibilityRole="radio"
      accessibilityLabel={label}
      accessibilityState={{ checked }}
      onPress={() => onPress()}
      style={{
        minWidth: 52,
        minHeight: 48,
        alignItems: "center",
        justifyContent: "center",
        borderRadius: 16,
        borderWidth: 1,
        borderColor: checked ? c["text-muted"] : "transparent",
        backgroundColor: checked ? c["bg-selected"] : c["bg-bubble"],
        paddingHorizontal: 4,
      }}
    >
      {child}
    </Pressable>
  );
  const group = (label: string, rows: ReactNode[]) => (
    <View key={label} accessibilityRole="radiogroup" accessibilityLabel={label} style={{ gap: 6 }}>
      <Txt accessibilityRole="header" color="text-faint" size={13} style={{ textAlign: "center" }}>
        {label}
      </Txt>
      {rows.map((row, index) => (
        <View key={index} style={{ flexDirection: "row", justifyContent: "center", gap: 8 }}>
          {row}
        </View>
      ))}
    </View>
  );
  const preview = (each: AvatarChoice, size: number) => (
    <Creature choice={each} variation={PICKER_VARIATION} size={size} animate={false} />
  );
  return (
    <>
      {group("Creature", [
        AVATAR_FAMILIES.map((family) => {
          const selected = choice.family === family;
          const next = selected ? choice : firstChoice(family, choice.color);
          return radio(
            family,
            FAMILY_WORDS[family],
            selected,
            () => onChoose(next),
            <>
              {preview(next, 52)}
              <Txt size={13} style={{ marginBottom: 6 }}>
                {FAMILY_WORDS[family]}
              </Txt>
            </>,
          );
        }),
      ])}
      {Object.entries(AVATAR_PARTS[choice.family]).map(([part, values]) =>
        group(PART_WORDS[part]!, [
          values.map((value: string) => {
            const next = { ...choice, [part]: value };
            const checked = choice[part as keyof AvatarChoice] === value;
            return radio(
              `${part}-${value}`,
              VALUE_WORDS[value]!,
              checked,
              () => onChoose(next),
              preview(next, 44),
            );
          }),
        ]),
      )}
      {group(
        "Colour",
        [AVATAR_COLOR_NAMES.slice(0, 4), AVATAR_COLOR_NAMES.slice(4)].map((row) =>
          row.map((color) =>
            radio(
              color,
              COLOR_WORDS[color]!,
              color === choice.color,
              () => onChoose({ ...choice, color }),
              <View
                style={{
                  width: 32,
                  height: 32,
                  borderRadius: 16,
                  backgroundColor: AVATAR_COLORS[color],
                }}
              />,
            ),
          ),
        ),
      )}
    </>
  );
}
