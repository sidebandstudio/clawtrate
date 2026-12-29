import {
  AVATAR_ALL_COLOR_NAMES,
  AVATAR_COLORS,
  AVATAR_EDGE,
  AVATAR_FAMILIES,
  AVATAR_PARTS,
  avatarVariation,
  firstChoice,
  type AvatarChoice,
} from "@clawtrate/core";
import type { ReactNode, Ref } from "react";
import { Pressable, useWindowDimensions, View } from "react-native";
import {
  COLOR_WORDS,
  FAMILY_WORDS,
  PART_WORDS,
  VALUE_WORDS,
} from "../../../../packages/ui/src/bots/avatar-words.ts";
import type Svg from "react-native-svg";
import { PICTURE_FAILED } from "../presentation/new-bot.ts";
import { useTheme } from "../theme/index.ts";
import { Creature } from "./Creature.tsx";
import { Txt } from "./ui.tsx";

export const PICKER_VARIATION = avatarVariation("preview");

/** The native SVG stays near 128 pixels at every display scale. */
export function PictureForCapture({
  choice,
  size,
  svg,
}: {
  choice: AvatarChoice;
  size: number;
  svg: Ref<Svg>;
}) {
  const points = 128 / useWindowDimensions().scale;
  return (
    <View style={{ height: size, justifyContent: "center", alignItems: "center" }}>
      <View style={{ transform: [{ scale: size / points }] }}>
        <Creature
          choice={choice}
          variation={PICKER_VARIATION}
          size={points}
          animate={false}
          svgRef={svg}
        />
      </View>
    </View>
  );
}

/** The drawing as base64; at `side` points, else at the size the view was last drawn on screen. */
export function capturePicture(svg: Svg | null, side?: number): Promise<string> {
  return new Promise((resolve, reject) => {
    if (!svg) return reject(new Error(PICTURE_FAILED));
    // The native module may return without a callback if the view goes away.
    const timer = setTimeout(() => reject(new Error(PICTURE_FAILED)), 2500);
    try {
      svg.toDataURL(
        (base64) => {
          clearTimeout(timer);
          resolve(base64 ?? "");
        },
        side === undefined ? undefined : { width: side, height: side },
      );
    } catch (error) {
      clearTimeout(timer);
      reject(error);
    }
  });
}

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
        <View
          key={index}
          style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "center", gap: 8 }}
        >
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
          // Keep what this bot already wears when choosing another family.
          const { head, face, neck, trim } = choice;
          const next = selected
            ? choice
            : {
                ...firstChoice(family, choice.color),
                ...(head && { head }),
                ...(face && { face }),
                ...(neck && { neck }),
                ...(trim && { trim }),
              };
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
      {group("Color", [
        AVATAR_ALL_COLOR_NAMES.map((color) =>
          radio(
            color,
            color === "grey" ? "Gray" : COLOR_WORDS[color]!,
            color === choice.color,
            () => onChoose({ ...choice, color }),
            <View
              style={{
                width: 32,
                height: 32,
                borderRadius: 16,
                backgroundColor: AVATAR_COLORS[color],
                borderColor: AVATAR_EDGE[color],
                borderWidth: AVATAR_EDGE[color] ? 1 : 0,
              }}
            />,
          ),
        ),
      ])}
    </>
  );
}
