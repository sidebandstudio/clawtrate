// Everything a bot remembers, on a page of the bot's profile (docs/engine-v2.md, Memory): a system
// grouped list of the engine's items in the Mac's groups (`memoryGroups`), each with its source
// line. Tap or swipe to edit an item, swipe to forget it, with no confirmation but with Undo where it
// was, and add one to About you or the bot's own group. Edits and additions are the person's, in a system prompt.
// Last, the notes the bot wrote for itself, each opened to read.

import type { MemoryEntry, MemoryFile, MemoryScope } from "@clawtrate/core";
import {
  Button as UIButton,
  HStack,
  Host,
  Image as UIImage,
  List,
  Section,
  Spacer,
  SwipeActions,
  Text as UIText,
  VStack,
} from "@expo/ui/swift-ui";
import {
  accessibilityHidden,
  accessibilityLabel,
  background,
  buttonStyle,
  contentShape,
  disabled,
  fixedSize,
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
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { AccessibilityInfo, Alert } from "react-native";
import {
  ABOUT_YOU,
  ABOUT_YOU_LINE,
  botGroupLine,
  conversationLine,
  forgotLine,
  memoryGroups,
  memorySourceParts,
  noteName,
  NOTES,
  notesLine,
  noteTime,
  OPENING_CHAT,
  ownNotes,
  profileOffLine,
  remembersGroup,
  SOURCE_CHAT_GONE,
  SOURCE_NOT_FOUND,
  sourceShown,
  THIS_CONVERSATION,
} from "../../../../packages/ui/src/memory/memory-groups.ts";
import { PREVIEW_CONTEXT } from "../../../../packages/ui/src/memory/context-preview.ts";
import { findSource, type SourceChat } from "../../../../packages/ui/src/memory/source-chat.ts";
import type { FolderWords } from "../../../../packages/ui/src/live.ts";
import { MEMORY_WORDS as W } from "../presentation/memory.ts";
import { useRuntime } from "../runtime.ts";
import { useTheme } from "../theme/index.ts";

type Tone = "accent" | "text" | "text-muted" | "danger";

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
  visible,
  current,
  onChat,
  bot,
  usesProfile,
  canEdit,
  missingFolder,
  inRail,
  clean,
  botName,
  taskName,
  change,
  add,
  files,
  preview,
  open,
}: {
  items: readonly MemoryEntry[];
  visible: boolean;
  current: () => boolean;
  onChat?: ((chat: SourceChat) => void) | undefined;
  /** The bot's name, as the profile shows it. */
  bot: string;
  usesProfile: boolean;
  canEdit: boolean;
  /** Its words while the bot's folder is missing: every change stays shown but unusable, as on the Mac. */
  missingFolder: FolderWords | undefined;
  /** The page sits clear of the vertical bar already: the list takes no inset of its own for it. */
  inRail: boolean;
  /** A text the engine gave, as the profile shows such text. */
  clean: (text: string) => string;
  botName: (botId: string) => string | null;
  taskName: (taskId: string) => string | null;
  /** Saves an item's new text, or removes it for null. */
  change: (id: string, text: string | null) => Promise<void>;
  /** Adds an item to a scope, as the person's: a conversation's needs its `taskId`. */
  add: (scope: MemoryScope, text: string, taskId?: string) => Promise<void>;
  /** The bot's memory files, as the engine lists them. */
  files: readonly MemoryFile[];
  preview: () => void;
  /** Opens a note to read. */
  open: (path: string) => void;
}) {
  const { c, scheme } = useTheme();
  const runtime = useRuntime();
  const [trip, setTrip] = useState<{ item: MemoryEntry; line: string | null } | null>(null);
  const going = useRef<AbortController | null>(null);
  const handed = useRef<(() => void) | null>(null);
  const cancel = () => {
    going.current?.abort();
    going.current = null;
    setTrip(null);
  };
  const sameItem = (item: MemoryEntry) =>
    trip?.item.id === item.id && trip.item.revision === item.revision;
  const gone =
    trip?.line === null &&
    (!items.some(sameItem) ||
      (trip.item.source.by === "bot" && taskName(trip.item.source.taskId) === null));
  useLayoutEffect(() => {
    if (!visible) setTrip((was) => (was?.line === null ? null : was));
    else {
      handed.current?.();
      handed.current = null;
    }
    return () => {
      going.current?.abort();
      going.current = null;
    };
  }, [visible]);
  useEffect(() => () => handed.current?.(), []);
  useLayoutEffect(() => {
    if (gone) going.current?.abort();
  }, [gone]);
  async function openSource(item: MemoryEntry) {
    const { source } = item;
    if (!visible || !onChat || source.by !== "bot") return;
    const { client, work, send, handOver } = runtime;
    const { store } = client;
    const key = source.taskId;
    going.current?.abort();
    const mine = (going.current = new AbortController());
    setTrip({ item, line: null });
    let held = false;
    let line = null;
    let messageId = null;
    try {
      if (!current() || !work) throw new Error("The connection was lost.");
      // Keep the unseen follow until the reader takes over, so history never reloads.
      work.follow(key, true);
      try {
        messageId = await findSource(
          { getState: store.get, subscribe: store.subscribe, send: () => work.loadEarlier(key) },
          key,
          source.turnId,
          mine.signal,
        );
        if (!mine.signal.aborted && current()) {
          await send({ type: "openSession", key });
          held = true;
        }
      } finally {
        work.unfollow(key, true);
      }
      if (!current()) throw new Error("The connection was lost.");
    } catch (error) {
      line = clean(
        `Couldn't open this chat. ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    const [botId] =
      Object.entries(store.get().tasksByBot).find(([, tasks]) =>
        tasks.some((task) => task.key === key),
      ) ?? [];
    if (going.current === mine) {
      if (botId === undefined && current()) {
        line = null;
        AccessibilityInfo.announceForAccessibility(`${SOURCE_CHAT_GONE}.`);
      } else if (mine.signal.aborted) {
        line = null;
      } else if (botId !== undefined && line === null) {
        if (held) handed.current = handOver(key);
        held = false;
        onChat({ botId, key, messageId, said: sourceShown(botName(source.botId) ?? "") });
        if (messageId === null) line = SOURCE_NOT_FOUND;
      }
      if (line) AccessibilityInfo.announceForAccessibilityWithOptions(line, { queue: true });
      setTrip(line ? { item, line } : null);
    }
    if (held) void send({ type: "closeSession", key }).catch(() => {});
  }
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  // The engine deletes a forgotten item outright: Undo adds it back, as the person's, as on the Mac.
  const [forgotten, setForgotten] = useState<MemoryEntry | null>(null);
  useEffect(() => {
    if (failure) AccessibilityInfo.announceForAccessibilityWithOptions(failure, { queue: true });
  }, [failure]);
  const run = (work: Promise<void>) => {
    cancel();
    setBusy(true);
    setFailure(null);
    work
      .catch((error: unknown) => setFailure(error instanceof Error ? error.message : String(error)))
      .finally(() => setBusy(false));
  };
  const rows = [listRowBackground(c["bg-bubble"])];
  const off = disabled(busy || !canEdit || missingFolder !== undefined);
  const groups = memoryGroups(items, usesProfile);
  // As on the Mac, a missing folder has no notes to open.
  const own = missingFolder ? [] : ownNotes(files);
  // A conversation whose last note was forgotten keeps its section, for the Undo.
  const tasks =
    forgotten?.taskId !== undefined && !groups.tasks.some((t) => t.taskId === forgotten.taskId)
      ? [...groups.tasks, { taskId: forgotten.taskId, items: [] }]
      : groups.tasks;
  const forget = (item: MemoryEntry) => {
    setForgotten(null);
    run(
      change(item.id, null).then(() => {
        setForgotten(item);
        AccessibilityInfo.announceForAccessibility(forgotLine(clean(item.text)));
      }),
    );
  };
  const undoRow = (scope: MemoryScope, taskId?: string) =>
    forgotten?.scope === scope &&
    forgotten.taskId === taskId && (
      <HStack key="forgotten">
        <Words color="text-muted">{forgotLine(clean(forgotten.text))}</Words>
        <Spacer />
        <UIButton
          testID="memory-undo"
          label={W.undo}
          onPress={() =>
            run(
              add(forgotten.scope, forgotten.text, forgotten.taskId).then(() => setForgotten(null)),
            )
          }
          modifiers={[buttonStyle("borderless"), off]}
        />
      </HStack>
    );
  const names = { bot: botName, task: taskName };
  const edit = (item: MemoryEntry) => {
    cancel();
    ask(W.edit, clean(item.text), (text) => run(change(item.id, text)));
  };
  const area = [
    fixedSize({ horizontal: false, vertical: true }),
    frame({ maxWidth: Infinity, minHeight: 44, alignment: "leading" }),
    contentShape(shapes.rectangle()),
  ];
  const row = (item: MemoryEntry) => {
    const text = clean(item.text);
    const { before, chat, after } = memorySourceParts(item, names);
    const here = trip && sameItem(item);
    const missing = item.source.by === "bot" && chat === null;
    const source =
      clean(before + (chat ?? "") + after) +
      (missing ? ` · ${SOURCE_CHAT_GONE}` : here && trip.line === null ? ` · ${OPENING_CHAT}` : "");
    const linked = chat !== null && onChat;
    return (
      <SwipeActions key={item.revision ?? item.id}>
        <VStack alignment="leading" spacing={2}>
          <UIButton
            onPress={() => edit(item)}
            modifiers={[buttonStyle("plain"), off, accessibilityLabel(`${text}, ${source}`)]}
          >
            <VStack alignment="leading" spacing={2} modifiers={area}>
              <Words>{text}</Words>
              {!linked && (
                <Words style="subheadline" color="text-muted">
                  {source}
                </Words>
              )}
            </VStack>
          </UIButton>
          {linked && (
            <UIButton
              onPress={() => void openSource(item)}
              modifiers={[
                buttonStyle("plain"),
                disabled(busy),
                accessibilityLabel(`Open chat ${clean(chat)}`),
              ]}
            >
              <VStack alignment="leading" modifiers={area}>
                <Words style="subheadline" color="accent">
                  {source}
                </Words>
              </VStack>
            </UIButton>
          )}
          {here && trip.line && !missing && (
            <Words style="subheadline" color="danger">
              {trip.line}
            </Words>
          )}
        </VStack>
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
              onPress={() => forget(item)}
              modifiers={[off]}
            />
          </SwipeActions.Actions>
        )}
      </SwipeActions>
    );
  };
  const header = (lines: { text: string; strong?: boolean }[]) => (
    <VStack alignment="leading" spacing={2}>
      {lines.map(({ text, strong }) =>
        strong ? (
          <Words key={text} weight="semibold">
            {clean(text)}
          </Words>
        ) : (
          <Words key={text} style="footnote" color="text-muted">
            {clean(text)}
          </Words>
        ),
      )}
    </VStack>
  );
  /** About you or the bot's group: its items, or that there are none, and its Add. */
  const group = (
    scope: "personal" | "bot",
    title: string,
    line: string,
    list: MemoryEntry[],
    addTitle: string,
  ): ReactNode => (
    <Section
      key={scope}
      modifiers={rows}
      header={header([{ text: title, strong: true }, { text: line }])}
    >
      {list.length === 0 && <Words color="text-muted">{W.nothing}</Words>}
      {list.map(row)}
      {undoRow(scope)}
      {canEdit && (
        <UIButton
          testID={`memory-add-${scope}`}
          label={W.add}
          systemImage="plus"
          onPress={() => {
            cancel();
            ask(addTitle, "", (text) => run(add(scope, text)));
          }}
          modifiers={[off, accessibilityLabel(addTitle)]}
        />
      )}
    </Section>
  );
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
        {missingFolder && (
          <Section modifiers={rows}>
            <Words color="danger">{clean(`${missingFolder.title} ${missingFolder.reason}`)}</Words>
          </Section>
        )}
        {failure && (
          <Section modifiers={rows}>
            <Words color="danger">{failure}</Words>
          </Section>
        )}
        {!missingFolder && (
          <Section modifiers={rows}>
            <UIButton
              testID="memory-preview"
              onPress={() => {
                cancel();
                preview();
              }}
              modifiers={[disabled(busy), accessibilityLabel(PREVIEW_CONTEXT)]}
            >
              <HStack spacing={12} modifiers={area}>
                <Words>{PREVIEW_CONTEXT}</Words>
                <Spacer />
                <UIImage
                  systemName="chevron.right"
                  size={13}
                  color={c["text-faint"]}
                  modifiers={[accessibilityHidden()]}
                />
              </HStack>
            </UIButton>
          </Section>
        )}
        {groups.personal ? (
          group("personal", ABOUT_YOU, ABOUT_YOU_LINE, groups.personal, W.addAboutYou)
        ) : (
          <Section modifiers={rows}>
            <Words color="text-muted">{clean(profileOffLine(bot))}</Words>
          </Section>
        )}
        {group("bot", remembersGroup(bot), botGroupLine(bot), groups.bot, W.addRemembers(bot))}
        {/* SwiftUI sections don't nest: the first conversation's header says who sees them all. */}
        {tasks.map(({ taskId, items: notes }, index) => (
          <Section
            key={taskId}
            modifiers={rows}
            header={header([
              ...(index === 0
                ? [{ text: THIS_CONVERSATION, strong: true }, { text: conversationLine(bot) }]
                : []),
              { text: taskName(taskId) ?? W.aConversation, strong: index > 0 },
            ])}
          >
            {notes.map(row)}
            {undoRow("task", taskId)}
          </Section>
        ))}
        {own.length > 0 && (
          <Section
            key="notes"
            modifiers={rows}
            header={header([{ text: NOTES, strong: true }, { text: notesLine(bot) }])}
          >
            {own.map(({ path, modifiedAt }) => {
              const name = clean(noteName(path));
              const day = modifiedAt === null ? null : noteTime(modifiedAt);
              return (
                <UIButton
                  key={path}
                  testID={`memory-note-${path}`}
                  onPress={() => open(path)}
                  modifiers={[accessibilityLabel(day ? `${name}, ${day}` : name)]}
                >
                  <HStack spacing={12}>
                    <Words>{name}</Words>
                    <Spacer />
                    {day && <Words color="text-muted">{day}</Words>}
                    <UIImage
                      systemName="chevron.right"
                      size={13}
                      color={c["text-faint"]}
                      modifiers={[accessibilityHidden()]}
                    />
                  </HStack>
                </UIButton>
              );
            })}
          </Section>
        )}
      </List>
    </Host>
  );
}
