import { STARTER_BOTS, type StarterBotId } from "@clawtrate/core";
import { useRef, useState } from "react";
import { Pressable, StyleSheet, TextInput, useWindowDimensions, View } from "react-native";
import type Svg from "react-native-svg";
import { STARTERS_HEADING } from "../../../../packages/ui/src/bots/starter-make.ts";
import type { FirstBotFlow } from "../presentation/first-bot.ts";
import { FONTS, S, stacked, TOUCH, useTheme } from "../theme/index.ts";
import { capturePicture, PictureForCapture } from "./CreaturePicker.tsx";
import { CheckIcon } from "./icons.tsx";
import { Button, Txt, useSpoken } from "./ui.tsx";

type Row = NonNullable<NonNullable<FirstBotFlow["starters"]>["rows"][StarterBotId]>;

const stateWords = (row: Row) =>
  row.at === "creating" ? "Adding…" : row.at === "added" ? "Added" : "Couldn't add";

const failedWords = (row: Row, name: string) =>
  row.at !== "failed"
    ? null
    : row.confirm
      ? `Type ${name} to remove its failed setup and try again.`
      : row.reason;

export function StarterCard({ starters }: { starters: NonNullable<FirstBotFlow["starters"]> }) {
  const { c } = useTheme();
  const [typed, setTyped] = useState<Partial<Record<StarterBotId, string>>>({});
  const stack = stacked(useWindowDimensions().fontScale);
  const pictures = useRef(new Map<StarterBotId, Svg>());
  const capture = (id: StarterBotId) => capturePicture(pictures.current.get(id) ?? null);
  const { rows, taken, ticked, working, tick, add, dismiss } = starters;
  const started = Object.keys(rows).length > 0;
  useSpoken(
    ...STARTER_BOTS.map(({ id, name }) => {
      const row = rows[id];
      return row && [name, stateWords(row), failedWords(row, name)].filter(Boolean).join(". ");
    }),
  );
  return (
    <View
      testID="starters"
      style={{
        margin: S["space-2"],
        padding: S["space-3"],
        borderRadius: S["radius-lg"],
        backgroundColor: c["bg-bubble"],
        gap: S["space-2"],
      }}
    >
      <Txt accessibilityRole="header" weight="strong">
        {STARTERS_HEADING}
      </Txt>
      <Txt size={S["text-sm"]} color="text-muted">
        These bots use {starters.agent} like {starters.name} and wait for your first message.
      </Txt>
      {STARTER_BOTS.map((starter) => {
        const { id, name, picture } = starter;
        const hasName = taken.includes(id);
        const line = hasName ? `Another bot is already called ${name}.` : starter.line;
        const checked = ticked.includes(id);
        if (started && !checked) return null;
        const row = rows[id];
        return (
          <View
            key={id}
            style={{ borderTopWidth: StyleSheet.hairlineWidth, borderColor: c.border }}
          >
            <Pressable
              testID={`starter-${id}`}
              accessible={!started}
              accessibilityRole="checkbox"
              accessibilityLabel={`${name}, ${line}`}
              accessibilityState={{ checked, disabled: hasName }}
              disabled={started || working || hasName}
              onPress={() => tick(id, !checked)}
              style={({ pressed }) => ({
                minHeight: TOUCH.row,
                flexDirection: stack ? "column" : "row",
                alignItems: stack ? "flex-start" : "center",
                padding: S["space-2"],
                gap: S["space-2"],
                borderRadius: S["radius-sm"],
                backgroundColor: pressed
                  ? c["bg-hover"]
                  : checked && !started
                    ? c["bg-selected"]
                    : undefined,
              })}
            >
              <PictureForCapture
                choice={picture}
                size={TOUCH.avatarSearch}
                svg={(svg) => {
                  if (svg) pictures.current.set(id, svg);
                  else pictures.current.delete(id);
                }}
              />
              <View style={!stack && { flex: 1 }}>
                <Txt weight="medium">{name}</Txt>
                <Txt color="text-muted" size={S["text-sm"]}>
                  {line}
                </Txt>
              </View>
              {started ? (
                row && (
                  <Txt
                    accessibilityLiveRegion="polite"
                    color={row.at === "failed" ? "danger" : "text-muted"}
                    size={S["text-sm"]}
                  >
                    {stateWords(row)}
                  </Txt>
                )
              ) : (
                <View
                  style={{
                    width: S["space-6"],
                    height: S["space-6"],
                    borderRadius: S["space-1"],
                    borderWidth: 1,
                    borderColor: c["text-muted"],
                    alignItems: "center",
                    justifyContent: "center",
                  }}
                >
                  {checked && <CheckIcon color={c.text} />}
                </View>
              )}
            </Pressable>
            {row?.at === "failed" && (
              <View style={{ alignItems: "flex-start", gap: S["space-2"] }}>
                <Txt accessibilityRole="alert" color="text-muted" size={S["text-sm"]}>
                  {failedWords(row, name)}
                </Txt>
                {row.confirm && (
                  <TextInput
                    testID={`starter-confirm-${id}`}
                    accessibilityLabel={`Type ${name} to confirm removal`}
                    value={typed[id] ?? ""}
                    onChangeText={(value) => setTyped((before) => ({ ...before, [id]: value }))}
                    editable={!working}
                    autoCorrect={false}
                    style={{
                      alignSelf: "stretch",
                      minHeight: S["tap-min"],
                      paddingHorizontal: S["space-3"],
                      backgroundColor: c["bg-inset"],
                      borderRadius: S["radius-sm"],
                      color: c.text,
                      fontFamily: FONTS.regular,
                      fontSize: TOUCH.bodyText,
                    }}
                  />
                )}
                <Button
                  testID={`starter-retry-${id}`}
                  label="Try again"
                  spoken={`Try again to add ${name}`}
                  disabled={working || (!!row.confirm && typed[id]?.trim() !== name)}
                  onPress={() => {
                    void add(capture, id, typed[id]);
                    setTyped((before) => ({ ...before, [id]: "" }));
                  }}
                />
              </View>
            )}
          </View>
        );
      })}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: S["space-2"] }}>
        {!started && (
          <Button
            testID="starters-add"
            variant="primary"
            label={
              ticked.length
                ? `Add ${ticked.length} ${ticked.length === 1 ? "bot" : "bots"}`
                : "Add bots"
            }
            disabled={!ticked.length || working}
            onPress={() => void add(capture)}
          />
        )}
        <Button
          testID="starters-dismiss"
          label={started ? "Done" : "Not now"}
          disabled={working}
          onPress={dismiss}
        />
      </View>
    </View>
  );
}
