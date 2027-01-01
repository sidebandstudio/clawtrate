// Settings shows the personal group alone. A bot's page also lists its own memories and notes.

import {
  createStore,
  type ClawtrateState,
  type MemoryEntry,
  type MemoryFile,
  type MemoryScope,
  type MemoryUnread,
  type Store,
} from "@clawtrate/core";
import {
  Button as UIButton,
  HStack,
  Image as UIImage,
  List,
  Section,
  Spacer,
  SwipeActions,
  Text as UIText,
  useNativeState,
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
  textSelection,
  scrollContentBackground,
  shapes,
  tint,
} from "@expo/ui/swift-ui/modifiers";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { AccessibilityInfo, useWindowDimensions } from "react-native";
import { noteMemoryChanged } from "../../../../packages/ui/src/memory/memory-changes.ts";
import {
  type memoryEdits,
  type MemoryDraft,
  notPutBack,
  sameItem,
  whoseMemory,
} from "../../../../packages/ui/src/memory/memory-edits.ts";
import { refusalWords } from "../presentation/composer.ts";
import { tasksToCome } from "../presentation/access.ts";
import { pageKey } from "../drafts.ts";
import { profileDrafts } from "../profile-drafts.ts";
import { profileWords } from "../profile-read.ts";
import type { Runtime } from "../runtime.ts";
import {
  ABOUT_YOU,
  ABOUT_YOU_LINE,
  ABOUT_YOU_CHANGED,
  ABOUT_YOU_FOOT,
  ADD_FACT,
  TOO_LARGE_TO_FORGET,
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
import { mainButton, MultilineField } from "./ui.tsx";
import { stacked, useTheme } from "../theme/index.ts";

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

type Edits = ReturnType<typeof memoryEdits>;
type Forgotten = Awaited<ReturnType<Edits["forget"]>>;

type Editing = {
  busy: boolean;
  draft: MemoryDraft | null;
  failure: string | null;
  forgotten: Forgotten | null;
  lost: { text: string; error: string } | null;
};

const blank: Editing = { busy: false, draft: null, failure: null, forgotten: null, lost: null };
const drafts = profileDrafts<Store<Editing>>();

/**
 * Keep the person's words across visits and launches, never an untouched source or a read still
 * out. Without `bot`, About you's.
 */
export function memoryEditor(
  { client, drafts: saved, redact }: Pick<Runtime, "client" | "drafts" | "redact">,
  key: string,
  bot?: { id: string; createdAt: number | undefined },
) {
  const kept = drafts(client);
  const existing = kept.get(key);
  if (existing) return existing;
  const store = createStore(blank);
  const place = pageKey("memory", client.store.get().connection, bot);
  let before: MemoryDraft | null = null;
  store.subscribe(({ draft }) => {
    const changed = draft && draft.text !== ("item" in draft ? draft.source : "");
    if (changed) kept.set(key, store);
    else if (kept.get(key) === store) kept.delete(key);
    if (place && draft !== before && (changed || before))
      saved.setPage(place, changed ? draft : null, redact);
    before = draft;
  });
  const restore = () => {
    const draft = place && saved.page<MemoryDraft>(place);
    if (draft && !store.get().draft) store.update((was) => ({ ...was, draft }));
  };
  if (saved.loaded()) restore();
  else void saved.ready.then(restore);
  return store;
}

function MemoryField({
  draft,
  busy,
  change,
}: {
  draft: MemoryDraft;
  busy: boolean;
  change: (next: MemoryDraft) => void;
}) {
  const field = useNativeState(draft.text);
  return (
    <MultilineField
      testID="memory-text"
      text={field}
      min={3}
      max={12}
      autoFocus
      placeholder="Memory text"
      onTextChange={(text) => change({ ...draft, text })}
      modifiers={[accessibilityLabel("Memory text"), disabled(busy)]}
    />
  );
}

export function MemoryList({
  items,
  visible,
  current,
  onChat,
  bot,
  canEdit,
  inRail,
  state,
  runtime,
  edits,
  held,
  problem,
  retry,
}: {
  items: readonly MemoryEntry[] | null;
  visible: boolean;
  current: () => boolean;
  onChat?: ((chat: SourceChat) => void) | undefined;
  bot?: {
    name: string;
    usesProfile: boolean;
    missingFolder: FolderWords | undefined;
    files: readonly MemoryFile[];
    /** The memory files the engine couldn't read, each with why. */
    unread: readonly MemoryUnread[];
    preview: () => void;
    open: (path: string) => void;
  };
  canEdit: boolean;
  inRail: boolean;
  state: Pick<ClawtrateState, "bots" | "tasksByBot" | "discovery">;
  runtime: Runtime;
  edits: Edits;
  held?: ReturnType<typeof memoryEditor> | undefined;
  problem?: string | null;
  retry?: (() => void) | undefined;
}) {
  const { c } = useTheme();
  const { missingFolder } = bot ?? {};
  const clean = (text: string, cut = false) => profileWords({ text, cut }, runtime);
  const names = {
    bot: (id: string) => {
      const each = state.bots.find((one) => one.id === id);
      return each ? clean(each.name, each.cut?.includes("name")) : null;
    },
    task: (id: string) => {
      const task = Object.values(state.tasksByBot)
        .flat()
        .find((each) => each.key === id);
      return task ? clean(task.title) : null;
    },
  };
  const chatGone = (id: string) => names.task(id) === null && !tasksToCome(state);
  const [store] = useState(() => held ?? createStore(blank));
  const { busy, draft, failure, forgotten, lost } = useSyncExternalStore(
    store.subscribe,
    store.get,
  );
  const set = (patch: Partial<Editing>) => store.update((was) => ({ ...was, ...patch }));
  const [trip, setTrip] = useState<{ item: MemoryEntry; line: string | null } | null>(null);
  const going = useRef<AbortController | null>(null);
  const handed = useRef<(() => void) | null>(null);
  const cancel = () => {
    going.current?.abort();
    going.current = null;
    setTrip(null);
  };
  const gone =
    trip?.line === null &&
    (!items?.some((item) => sameItem(item, trip.item)) ||
      (trip.item.source.by === "bot" && chatGone(trip.item.source.taskId)));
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
    if (!visible || !onChat || source.by !== "bot" || store.get().busy || store.get().draft) return;
    const { client, work, send, handOver } = runtime;
    const { store: chats } = client;
    const key = source.taskId;
    going.current?.abort();
    const mine = (going.current = new AbortController());
    setTrip({ item, line: null });
    let opened = false;
    let line = null;
    let messageId = null;
    try {
      if (!current() || !work) throw new Error("The connection was lost.");
      // Keep the unseen follow until the reader takes over, so history never reloads.
      work.follow(key, true);
      try {
        messageId = await findSource(
          { getState: chats.get, subscribe: chats.subscribe, send: () => work.loadEarlier(key) },
          key,
          source.turnId,
          mine.signal,
        );
        if (!mine.signal.aborted && current()) {
          await send({ type: "openSession", key });
          opened = true;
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
      Object.entries(chats.get().tasksByBot).find(([, tasks]) =>
        tasks.some((task) => task.key === key),
      ) ?? [];
    if (going.current === mine) {
      if (botId === undefined && current()) {
        line = null;
        AccessibilityInfo.announceForAccessibility(`${SOURCE_CHAT_GONE}.`);
      } else if (mine.signal.aborted) {
        line = null;
      } else if (botId !== undefined && line === null) {
        if (opened) {
          const release = handOver(key);
          // Settings unmounts before the chat takes its hold. Reclaim only an unclaimed hold.
          if (bot) handed.current = release;
          else setTimeout(release, 2_000);
        }
        opened = false;
        onChat({ botId, key, messageId, said: sourceShown(names.bot(source.botId) ?? "") });
        if (messageId === null) line = SOURCE_NOT_FOUND;
      }
      if (line) AccessibilityInfo.announceForAccessibilityWithOptions(line, { queue: true });
      setTrip(line ? { item, line } : null);
    }
    if (opened) void send({ type: "closeSession", key }).catch(() => {});
  }
  const stack = stacked(useWindowDimensions().fontScale);
  const Buttons = stack ? VStack : HStack;
  const active = useRef(false);
  useLayoutEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  useEffect(() => {
    const message = problem ?? failure ?? lost?.error;
    if (message) AccessibilityInfo.announceForAccessibilityWithOptions(message, { queue: true });
  }, [failure, lost, problem]);
  const locked = !canEdit || !!missingFolder || items === null || !!problem;
  const run = async <T,>(
    work: () => Promise<T>,
    done: (answer: T) => void,
    action: "edit" | "save" | "forget" | "undo",
  ) => {
    if (store.get().busy || !active.current || locked || (action !== "save" && store.get().draft))
      return;
    cancel();
    set({ busy: true, failure: null });
    let refresh = action !== "edit";
    try {
      done(await work());
    } catch (error) {
      refresh = active.current || action !== "edit";
      const reason = refusalWords(error, runtime.redactExcerpt);
      if (action === "undo" && forgotten) {
        set({
          lost: {
            text: forgotten.words,
            error: notPutBack(reason, whoseMemory(forgotten.item.scope, bot?.name)),
          },
          forgotten: null,
        });
      } else set({ failure: reason });
    } finally {
      set({ busy: false });
      if (refresh) noteMemoryChanged(runtime);
    }
  };
  const rows = [listRowBackground(c["bg-bubble"])];
  const off = disabled(busy || locked || !!draft);
  const groups = memoryGroups(items ?? [], bot?.usesProfile ?? true);
  const own = bot && !missingFolder ? ownNotes(bot.files) : [];
  const last = forgotten?.item;
  const unread = problem ? [] : (bot?.unread ?? []);
  const tasks = [...groups.tasks];
  for (const taskId of [last?.taskId, ...unread.map((file) => file.taskId)])
    if (taskId !== undefined && !tasks.some((t) => t.taskId === taskId))
      tasks.push({ taskId, items: [] });
  /** Why the group's files couldn't be read, with Try again; nothing when they all were. */
  const couldnt = (files: readonly MemoryUnread[]) =>
    files.length > 0 && (
      <>
        <Words color="danger">
          {clean([W.unread, ...new Set(files.map((file) => file.reason))].join(" "))}
        </Words>
        {retry && <UIButton label="Try again" onPress={retry} />}
      </>
    );
  const forget = (item: MemoryEntry) =>
    void run(
      () => edits.forget(item),
      (removed) => {
        set({ forgotten: removed });
        if (!active.current) return;
        AccessibilityInfo.announceForAccessibilityWithOptions(forgotLine(clean(item.text)), {
          queue: true,
        });
      },
      "forget",
    );
  const undoRow = (scope: MemoryScope, taskId?: string) =>
    forgotten &&
    forgotten.item.scope === scope &&
    forgotten.item.taskId === taskId && (
      <Buttons key="forgotten">
        <Words color="text-muted">{forgotLine(clean(forgotten.item.text))}</Words>
        {!stack && <Spacer />}
        <UIButton
          testID="memory-undo"
          label={W.undo}
          onPress={() =>
            void run(
              () => edits.putBack(forgotten),
              () => set({ forgotten: null }),
              "undo",
            )
          }
          modifiers={[buttonStyle("borderless"), off]}
        />
      </Buttons>
    );
  const begin = (next: MemoryDraft) => set({ draft: next, failure: null });
  const close = () => set({ draft: null, failure: null });
  const changed =
    draft && "item" in draft && items && !items.some((item) => sameItem(item, draft.item));
  // Stands at the top in a place of its own: a List only reveals the first line of a focused row,
  // not again for a taller keyboard, and a field that moves as the connection drops loses its cursor.
  const editor = draft && (
    <VStack key="editor" alignment="leading" spacing={8}>
      <MemoryField draft={draft} busy={busy} change={(next) => set({ draft: next })} />
      <Buttons>
        <UIButton
          label={W.cancel}
          onPress={close}
          modifiers={[buttonStyle("bordered"), disabled(busy)]}
        />
        <UIButton
          testID="memory-save"
          label={W.save}
          onPress={() => {
            if (!draft.text.trim() || changed || store.get().draft !== draft || store.get().busy)
              return;
            if ("item" in draft && draft.text === draft.source) close();
            else void run(() => edits.save(draft), close, "save");
          }}
          modifiers={[
            ...mainButton(c),
            disabled(locked || busy || !!changed || !draft.text.trim()),
          ]}
        />
      </Buttons>
      {changed && <Words color="text-muted">{ABOUT_YOU_CHANGED}</Words>}
      {failure && <Words color="danger">{failure}</Words>}
    </VStack>
  );
  const edit = (item: MemoryEntry) =>
    void run(
      () => edits.edit(item),
      (next) => {
        if (clean(next.source) !== next.source)
          set({ failure: "This note contains hidden text, so it can't be edited here." });
        else begin(next);
      },
      "edit",
    );
  const area = [
    fixedSize({ horizontal: false, vertical: true }),
    frame({ maxWidth: Infinity, minHeight: 44, alignment: "leading" }),
    contentShape(shapes.rectangle()),
  ];
  const row = (item: MemoryEntry) => {
    const key = item.revision ?? item.id;
    if (draft && "item" in draft && sameItem(item, draft.item)) return null;
    const text = clean(item.text);
    const { before, chat, after } = memorySourceParts(item, names);
    const here = trip && sameItem(item, trip.item);
    const missing = item.source.by === "bot" && chatGone(item.source.taskId);
    const source =
      clean(before + (chat ?? "") + after) +
      (missing ? ` · ${SOURCE_CHAT_GONE}` : here && trip.line === null ? ` · ${OPENING_CHAT}` : "");
    const linked = chat !== null && onChat;
    const editable = canEdit && !item.cantChange;
    const limit = editable && item.tooLarge ? `${TOO_LARGE_TO_FORGET} ${clean(item.file)}` : null;
    const words = (
      <VStack alignment="leading" spacing={2} modifiers={area}>
        <Words>{text}</Words>
        {!linked && (
          <Words style="subheadline" color="text-muted">
            {source}
          </Words>
        )}
        {limit && <Words color="text-muted">{limit}</Words>}
      </VStack>
    );
    const content = (
      <VStack key={key} alignment="leading" spacing={2}>
        {editable ? (
          <UIButton
            onPress={() => edit(item)}
            modifiers={[
              buttonStyle("plain"),
              off,
              accessibilityLabel([text, source, limit].filter(Boolean).join(", ")),
            ]}
          >
            {words}
          </UIButton>
        ) : (
          words
        )}
        {linked && (
          <UIButton
            onPress={() => void openSource(item)}
            modifiers={[
              buttonStyle("plain"),
              disabled(busy || !!draft),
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
    );
    if (!editable) return content;
    return (
      <SwipeActions key={key}>
        {content}
        <SwipeActions.Actions edge="leading">
          <UIButton
            label={W.edit}
            systemImage="pencil"
            onPress={() => edit(item)}
            modifiers={[off, tint(c.accent)]}
          />
        </SwipeActions.Actions>
        {!item.tooLarge && (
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
  ): ReactNode => {
    const failed = unread.filter((file) => file.scope === scope);
    return (
      <Section
        key={scope}
        modifiers={rows}
        header={header(bot ? [{ text: title, strong: true }, { text: line }] : [{ text: line }])}
        {...(!bot && { footer: header([{ text: ABOUT_YOU_FOOT }]) })}
      >
        {couldnt(failed)}
        {list.length === 0 && !problem && failed.length === 0 && (
          <Words color="text-muted">{W.nothing}</Words>
        )}
        {list.map(row)}
        {undoRow(scope)}
        {canEdit && !draft && !problem && (
          <UIButton
            testID={`memory-add-${scope}`}
            label={bot ? W.add : ADD_FACT}
            systemImage="plus"
            onPress={() => {
              cancel();
              begin({ scope, text: "" });
            }}
            modifiers={[off, accessibilityLabel(addTitle)]}
          />
        )}
      </Section>
    );
  };
  return (
    <List
      key={draft ? "editor" : "list"}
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
      {problem && (
        <Section modifiers={rows}>
          <Words color="danger">{problem}</Words>
          {retry && <UIButton label="Try again" onPress={retry} />}
        </Section>
      )}
      {items === null && !problem && (
        <Section modifiers={rows}>
          <Words color="text-muted">Loading memory…</Words>
        </Section>
      )}
      {items && failure && !draft && (
        <Section modifiers={rows}>
          <Words color="danger">{failure}</Words>
        </Section>
      )}
      {items && lost && (
        <Section modifiers={rows}>
          <Words color="danger">{lost.error}</Words>
          <UIText modifiers={[textSelection(true), foregroundStyle(c.text)]}>
            {clean(lost.text)}
          </UIText>
          <UIButton label="Dismiss" onPress={() => set({ lost: null })} />
        </Section>
      )}
      {draft && (
        <Section
          modifiers={rows}
          {...(bot &&
            "scope" in draft && {
              header: header([
                {
                  text: draft.scope === "personal" ? ABOUT_YOU : remembersGroup(bot.name),
                  strong: true,
                },
              ]),
            })}
        >
          {editor}
        </Section>
      )}
      {items && bot && !missingFolder && (
        <Section modifiers={rows}>
          <UIButton
            testID="memory-preview"
            onPress={() => {
              cancel();
              bot.preview();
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
      {items &&
        (groups.personal ? (
          group(
            "personal",
            ABOUT_YOU,
            ABOUT_YOU_LINE,
            groups.personal,
            bot ? W.addAboutYou : ADD_FACT,
          )
        ) : (
          <Section modifiers={rows}>
            <Words color="text-muted">{clean(profileOffLine(bot!.name))}</Words>
          </Section>
        ))}
      {items &&
        bot &&
        group(
          "bot",
          remembersGroup(bot.name),
          botGroupLine(bot.name),
          groups.bot,
          W.addRemembers(bot.name),
        )}
      {/* SwiftUI sections don't nest: the first conversation's header says who sees them all. */}
      {items &&
        bot &&
        tasks.map(({ taskId, items: notes }, index) => (
          <Section
            key={taskId}
            modifiers={rows}
            header={header([
              ...(index === 0
                ? [{ text: THIS_CONVERSATION, strong: true }, { text: conversationLine(bot.name) }]
                : []),
              { text: names.task(taskId) ?? W.aConversation, strong: index > 0 },
            ])}
          >
            {couldnt(unread.filter((file) => file.taskId === taskId))}
            {notes.map(row)}
            {undoRow("task", taskId)}
          </Section>
        ))}
      {items && bot && own.length > 0 && (
        <Section
          key="notes"
          modifiers={rows}
          header={header([{ text: NOTES, strong: true }, { text: notesLine(bot.name) }])}
        >
          {own.map(({ path, modifiedAt }) => {
            const name = clean(noteName(path));
            const day = modifiedAt === null ? null : noteTime(modifiedAt);
            return (
              <UIButton
                key={path}
                testID={`memory-note-${path}`}
                onPress={() => bot.open(path)}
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
  );
}
