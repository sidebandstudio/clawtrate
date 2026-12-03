import { actionWords, type Thought } from "@clawtrate/core";
import { useContext, useEffect, useState } from "react";
import { Pressable, View } from "react-native";
import { thoughtRaw } from "../../../../packages/ui/src/actions/raw-content.ts";
import { useView, viewKeys } from "../../../../packages/ui/src/actions/view-state.ts";
import { DetailContext } from "../conversation-details.ts";
import { rawShown } from "../presentation/action-details.ts";
import { useRuntime } from "../runtime.ts";
import { S, TOUCH, useTheme } from "../theme/index.ts";
import type { ChatRow } from "../transcript.ts";
import { RawPanel, type ActionCards } from "./ActionCard.tsx";
import { ChevronIcon } from "./icons.tsx";
import { Button, Txt } from "./ui.tsx";

function ThoughtRaw({ thought, cards }: { thought: Thought; cards: ActionCards }) {
  const { redact } = useRuntime();
  // One reader per segment, so two missing payloads can be fetched and released independently.
  const [panels] = useState(() => new Map<string, RawPanel>());
  const raw = thoughtRaw(thought, {
    sessionKey: cards.sessionKey,
    rawState: (id) => {
      const panel = panels.get(id) ?? { asked: null };
      panels.set(id, panel);
      return cards.rawState(id, panel);
    },
  });
  useEffect(() => {
    if (raw.content.state === "loading") raw.load();
  }, [raw]);
  useEffect(
    () => () => {
      for (const panel of panels.values()) cards.release(panel);
    },
    [cards, panels],
  );
  return <RawPanel raw={rawShown(raw.content, redact)} />;
}

function RawDisclosure({
  thought,
  cards,
  onToggle,
}: {
  thought: Thought;
  cards: ActionCards;
  onToggle: (open: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        variant="quiet"
        label={open ? "Hide Raw" : "Raw"}
        testID="thought-raw-toggle"
        onPress={() => {
          onToggle(!open);
          setOpen(!open);
        }}
      />
      {open && <ThoughtRaw thought={thought} cards={cards} />}
    </>
  );
}

export function ThoughtLine({
  row,
  cards,
  onToggle,
}: {
  row: Extract<ChatRow, { kind: "thought" }>;
  cards: ActionCards;
  onToggle: (open: boolean) => void;
}) {
  const { c } = useTheme();
  const { commands } = useContext(DetailContext);
  const { thought } = row;
  const [open, setOpen] = useView<boolean>(
    cards.thoughtScope,
    viewKeys.thought(thought.id, row.revision),
    false,
  );
  const label = actionWords.thoughtFor(
    thought.ms === null ? null : actionWords.durationWords(thought.ms),
  );
  return (
    <View style={{ gap: S["space-1"] }}>
      <Pressable
        testID="thought-line"
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ expanded: open }}
        onPress={() => {
          onToggle(!open);
          setOpen(!open);
        }}
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: S["space-2"],
          minHeight: TOUCH.taskRow,
        }}
      >
        <Txt size={S["text-sm"]} color="text-muted">
          {label}
        </Txt>
        <View style={{ transform: [{ rotate: open ? "90deg" : "0deg" }] }}>
          <ChevronIcon color={c["text-faint"]} size={12} />
        </View>
      </Pressable>
      {open && (
        <View
          style={{
            gap: S["space-2"],
            paddingHorizontal: S["space-3"],
            paddingBottom: S["space-2"],
            borderLeftWidth: 2,
            borderColor: c.border,
          }}
        >
          {thought.segments.map((segment) => (
            <Txt key={segment.id} testID="thought-text" selectable color="text-muted">
              {segment.text}
            </Txt>
          ))}
          {commands && <RawDisclosure thought={thought} cards={cards} onToggle={onToggle} />}
        </View>
      )}
    </View>
  );
}
