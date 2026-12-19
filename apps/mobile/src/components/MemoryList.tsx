// Everything a bot remembers, on a page of the bot's profile (docs/engine-v2.md, Memory): a system
// grouped list of the engine's items in their groups (`memoryGroups`), each with its source line.
// Tap or swipe to edit an item, swipe to forget it, with no confirmation, and add one to the
// bot's own group. Edits and additions are the person's, in a system prompt.

import type { MemoryEntry } from "@clawtrate/core";
import {
  Button as UIButton,
  Host,
  List,
  Section,
  SwipeActions,
  Text as UIText,
  VStack,
} from "@expo/ui/swift-ui";
import {
  accessibilityLabel,
  background,
  buttonStyle,
  contentShape,
  disabled,
  font,
  foregroundStyle,
  frame,
  ignoreSafeArea,
  listRowBackground,
  listStyle,
  scrollContentBackground,
  shapes,
  tint,
} from "@expo/ui/swift-ui/modifiers";
import { useEffect, useState } from "react";
import { AccessibilityInfo, Alert } from "react-native";
import { MEMORY_WORDS as W, memoryGroups, sourceLine } from "../presentation/memory.ts";
import { useTheme } from "../theme/index.ts";

type Tone = "text" | "text-muted" | "danger";

function Words({
  children,
  color = "text",
  style = "body",
  weight,
}: {
  children: string;
  color?: Tone;
  style?: "body" | "subheadline" | "footnote";
  weight?: "semibold";
}) {
  const { c } = useTheme();
  return (
    <UIText
      modifiers={[
        font({ textStyle: style, ...(weight ? { weight } : {}) }),
        foregroundStyle(c[color]),
      ]}
    >
      {children}
    </UIText>
  );
}

/** A system prompt with one line to write in; Save hands over the trimmed text, if any. */
function ask(title: string, value: string, save: (text: string) => void) {
  Alert.prompt(
    title,
    undefined,
    [
      { text: W.cancel, style: "cancel" },
      {
        text: W.save,
        isPreferred: true,
        onPress: (text?: string) => {
          if (text?.trim()) save(text.trim());
        },
      },
    ],
    "plain-text",
    value,
  );
}

export function MemoryList({
  items,
  bot,
  usesProfile,
  canEdit,
  inRail,
  clean,
  botName,
  taskName,
  change,
  add,
}: {
  items: readonly MemoryEntry[];
  /** The bot's name, as the profile shows it. */
  bot: string;
  usesProfile: boolean;
  canEdit: boolean;
  /** The page sits clear of the vertical bar already: the list takes no inset of its own for it. */
  inRail: boolean;
  /** A text the engine gave, as the profile shows such text. */
  clean: (text: string) => string;
  botName: (botId: string) => string | null;
  taskName: (taskId: string) => string | null;
  /** Saves an item's new text, or removes it for null. */
  change: (id: string, text: string | null) => Promise<void>;
  /** Adds an item to the bot's own memory. */
  add: (text: string) => Promise<void>;
}) {
  const { c, scheme } = useTheme();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  useEffect(() => {
    if (failure) AccessibilityInfo.announceForAccessibilityWithOptions(failure, { queue: true });
  }, [failure]);
  const run = (work: Promise<void>) => {
    setBusy(true);
    setFailure(null);
    work
      .catch((error: unknown) => setFailure(error instanceof Error ? error.message : String(error)))
      .finally(() => setBusy(false));
  };
  const rows = [listRowBackground(c["bg-bubble"])];
  const off = disabled(busy || !canEdit);
  const groups = memoryGroups(items, bot, usesProfile, taskName);
  const edit = (item: MemoryEntry) =>
    ask(W.edit, clean(item.text), (text) => run(change(item.id, text)));
  return (
    <Host style={{ flex: 1 }} colorScheme={scheme}>
      <List
        testID="memory-list"
        modifiers={[
          listStyle("insetGrouped"),
          scrollContentBackground("hidden"),
          background(c.bg),
          tint(c.accent),
          ...(inRail ? [ignoreSafeArea({ regions: "container", edges: "horizontal" })] : []),
        ]}
      >
        {failure && (
          <Section modifiers={rows}>
            <Words color="danger">{failure}</Words>
          </Section>
        )}
        {!usesProfile && (
          <Section modifiers={rows}>
            <Words color="text-muted">{W.profileOff(bot)}</Words>
          </Section>
        )}
        {groups.map((group) => (
          <Section
            key={group.key}
            modifiers={rows}
            header={
              <VStack alignment="leading" spacing={2}>
                <Words weight="semibold">{clean(group.title)}</Words>
                <Words style="footnote" color="text-muted">
                  {clean(group.line)}
                </Words>
              </VStack>
            }
          >
            {group.items.length === 0 && <Words color="text-muted">{W.nothing}</Words>}
            {group.items.map((item) => {
              const text = clean(item.text);
              const source = sourceLine(item, botName, taskName);
              return (
                <SwipeActions key={item.id}>
                  <UIButton
                    onPress={() => edit(item)}
                    modifiers={[
                      buttonStyle("plain"),
                      off,
                      accessibilityLabel(`${text}, ${clean(source)}`),
                    ]}
                  >
                    <VStack
                      alignment="leading"
                      spacing={2}
                      modifiers={[
                        frame({ maxWidth: Infinity, alignment: "leading" }),
                        contentShape(shapes.rectangle()),
                      ]}
                    >
                      <Words>{text}</Words>
                      <Words style="subheadline" color="text-muted">
                        {clean(source)}
                      </Words>
                    </VStack>
                  </UIButton>
                  {canEdit && (
                    <SwipeActions.Actions edge="leading">
                      <UIButton
                        label={W.edit}
                        systemImage="pencil"
                        onPress={() => edit(item)}
                        modifiers={[off, tint(c.accent)]}
                      />
                    </SwipeActions.Actions>
                  )}
                  {canEdit && (
                    <SwipeActions.Actions edge="trailing">
                      <UIButton
                        label={W.forget}
                        systemImage="trash"
                        role="destructive"
                        onPress={() => run(change(item.id, null))}
                        modifiers={[off]}
                      />
                    </SwipeActions.Actions>
                  )}
                </SwipeActions>
              );
            })}
            {group.scope === "bot" && canEdit && (
              <UIButton
                testID="memory-add"
                label={W.add}
                systemImage="plus"
                onPress={() => ask(W.addTitle(clean(group.title)), "", (text) => run(add(text)))}
                modifiers={[off]}
              />
            )}
          </Section>
        ))}
      </List>
    </Host>
  );
}
