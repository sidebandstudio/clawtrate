import { actionWords, type Thought } from "@clawtrate/core";
import { useEffect, useState } from "react";
import { Pressable, View } from "react-native";
import { thoughtRaw } from "../../../../packages/ui/src/actions/raw-content.ts";
import { RAW_WORDS } from "../../../../packages/ui/src/cards/raw-format.ts";
import { actionKey, useView, viewKeys } from "../../../../packages/ui/src/actions/view-state.ts";
import { rawShown } from "../presentation/action-details.ts";
import { useMachine } from "../machine.ts";
import { useRuntime } from "../runtime.ts";
import { S, TOUCH, useTheme } from "../theme/index.ts";
import type { ChatRow } from "../transcript.ts";
import { RawPanel, type ActionCards } from "./ActionCard.tsx";
import { ChevronIcon } from "./icons.tsx";
import { Txt } from "./ui.tsx";

function ThoughtRaw({
  thought,
  cards,
  viewKey,
}: {
  thought: Thought;
  cards: ActionCards;
  viewKey: string;
}) {
  const { redact } = useRuntime();
  const on = useMachine();
  // One reader per segment, so two missing payloads can be fetched and released independently.
  const [panels] = useState(() => new Map<string, RawPanel>());
  const raw = thoughtRaw(thought, {
    sessionKey: cards.sessionKey,
    on,
    rawState: (id, runId) => {
      const panel = panels.get(id) ?? { asked: null };
      panels.set(id, panel);
      return cards.rawState(id, panel, runId);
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
  return (
    <RawPanel
      taskKey={cards.thoughtScope}
      viewKey={viewKey}
      raw={rawShown(raw.content, redact, on)}
    />
  );
}

/** Words that unfold in place, with a chevron that turns (design standard rule 10). */
function Disclosure({
  label,
  testID,
  open,
  onPress,
}: {
  label: string;
  testID: string;
  open: boolean;
  onPress: () => void;
}) {
  const { c } = useTheme();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ expanded: open }}
      onPress={() => onPress()}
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
  const { thought } = row;
  const viewKey = viewKeys.thought(actionKey(thought.segments[0]!), row.revision);
  const [open, setOpen] = useView<boolean>(cards.thoughtScope, viewKey, false);
  const [rawOpen, setRawOpen] = useView<boolean>(cards.thoughtScope, `raw:${viewKey}`, false);
  const label = actionWords.thoughtFor(
    thought.ms === null ? null : actionWords.durationWords(thought.ms),
  );
  return (
    <View style={{ gap: S["space-1"] }}>
      <Disclosure
        label={label}
        testID="thought-line"
        open={open}
        onPress={() => {
          onToggle(!open);
          setOpen(!open);
        }}
      />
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
          <Disclosure
            label={RAW_WORDS.raw}
            testID="thought-raw-toggle"
            open={rawOpen}
            onPress={() => {
              onToggle(!rawOpen);
              setRawOpen(!rawOpen);
            }}
          />
          {rawOpen && <ThoughtRaw thought={thought} cards={cards} viewKey={viewKey} />}
        </View>
      )}
    </View>
  );
}
