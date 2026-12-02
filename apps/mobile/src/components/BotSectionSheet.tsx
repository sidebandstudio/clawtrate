import {
  MAX_SECTION_NAME_CHARS,
  sectionName,
  type Bot,
  type SidebarSection,
} from "@clawtrate/core";
import { useRef, useState } from "react";
import { Modal, ScrollView, TextInput, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { BOT_ACTION_WORDS as W } from "../presentation/bot-actions.ts";
import { useRuntime } from "../runtime.ts";
import { FONTS, S, TOUCH, useTheme } from "../theme/index.ts";
import { useReduceMotion } from "./motion.ts";
import { Button, Txt } from "./ui.tsx";

export type SectionChoice = { kind: "existing" | "new" | "remove"; name: string };

export function BotSectionSheet({
  bot,
  sections,
  local,
  onCancel,
  onChoose,
}: {
  bot: Bot;
  sections: SidebarSection[];
  local: boolean;
  onCancel: () => void;
  onChoose: (choice: SectionChoice) => void;
}) {
  const { redact } = useRuntime();
  const { c, scheme } = useTheme();
  const reduce = useReduceMotion(true);
  const [name, setName] = useState("");
  const chosen = useRef(false);
  const current = sections.find((section) => section.bots.includes(bot.id));
  const choose = (choice: SectionChoice) => {
    if (chosen.current) return;
    chosen.current = true;
    onChoose(choice);
  };
  const create = () => {
    if (name.trim()) choose({ kind: "new", name: sectionName(name) });
  };
  return (
    <Modal
      visible
      presentationStyle="pageSheet"
      animationType={reduce ? "none" : "slide"}
      onRequestClose={onCancel}
    >
      <SafeAreaView edges={["bottom", "left", "right"]} style={{ flex: 1, backgroundColor: c.bg }}>
        <ScrollView
          keyboardShouldPersistTaps="handled"
          automaticallyAdjustKeyboardInsets
          contentContainerStyle={{ padding: S["space-4"], gap: S["space-3"] }}
        >
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              flexWrap: "wrap",
              justifyContent: "space-between",
            }}
          >
            <Txt
              accessibilityRole="header"
              weight="strong"
              size={TOUCH.bodyText}
              style={{ flexShrink: 1 }}
            >
              Move {redact(bot.name)} to
            </Txt>
            <Button label={W.cancel} variant="quiet" onPress={onCancel} />
          </View>
          {local && <Txt color="text-faint">{W.deviceOnly}</Txt>}
          {sections
            .filter((s) => s !== current)
            .map((s) => (
              <Button
                key={s.name}
                label={redact(s.name)}
                spoken={redact(`Move to ${s.name}`)}
                large
                onPress={() => choose({ kind: "existing", name: s.name })}
              />
            ))}
          {current && (
            <Button
              label={redact(`Remove from ${current.name}`)}
              large
              onPress={() => choose({ kind: "remove", name: current.name })}
            />
          )}
          <Txt size={S["text-sm"]} color="text-muted">
            New section
          </Txt>
          <TextInput
            testID="section-name"
            accessibilityLabel="Section name"
            placeholder="Section name"
            value={name}
            onChangeText={setName}
            maxLength={MAX_SECTION_NAME_CHARS}
            keyboardAppearance={scheme}
            autoCorrect={false}
            returnKeyType="done"
            onSubmitEditing={create}
            placeholderTextColor={c["text-faint"]}
            style={{
              minHeight: TOUCH.large,
              borderRadius: S["radius-md"],
              paddingHorizontal: S["space-3"],
              backgroundColor: c["bg-inset"],
              color: c.text,
              fontFamily: FONTS.regular,
              fontSize: TOUCH.bodyText,
            }}
          />
          <Button
            label="Create section"
            large
            variant="primary"
            disabled={!name.trim()}
            onPress={create}
          />
        </ScrollView>
      </SafeAreaView>
    </Modal>
  );
}
