// Settings shows the personal group alone. A bot's page also lists its own memories and notes.

import {
  createStore,
  type ClawtrateState,
  type MemoryEntry,
  type MemoryFile,
  type MemoryScope,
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
  TextField,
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
  font,
  foregroundStyle,
  frame,
  ignoreSafeArea,
  listRowBackground,
  listStyle,
  lineLimit,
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
  memorySourceLine,
  noteName,
  NOTES,
  notesLine,
  noteTime,
  ownNotes,
  profileOffLine,
  remembersGroup,
  THIS_CONVERSATION,
} from "../../../../packages/ui/src/memory/memory-groups.ts";
import type { FolderWords } from "../../../../packages/ui/src/live.ts";
import { MEMORY_WORDS as W } from "../presentation/memory.ts";
import { mainButton } from "./ui.tsx";
import { stacked, useTheme } from "../theme/index.ts";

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
const drafts = new WeakMap<Runtime["client"], Map<string, Store<Editing>>>();

/** Keep the person's words across visits, never an untouched source or a read still out. */
export function memoryEditor(client: Runtime["client"], key: string) {
  const kept = drafts.get(client) ?? new Map<string, Store<Editing>>();
  const existing = kept.get(key);
  if (existing) return existing;
  drafts.set(client, kept);
  const store = createStore(blank);
  store.subscribe(({ draft }) => {
    if (draft && draft.text !== ("item" in draft ? draft.source : "")) kept.set(key, store);
    else if (kept.get(key) === store) kept.delete(key);
  });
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
    <TextField
      testID="memory-text"
      text={field}
      axis="vertical"
      autoFocus
      placeholder="Memory text"
      onTextChange={(text) => change({ ...draft, text })}
      modifiers={[
        accessibilityLabel("Memory text"),
        lineLimit({ min: 3, max: 12 }),
        disabled(busy),
      ]}
    />
  );
}

export function MemoryList({
  items,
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
  bot?: {
    name: string;
    usesProfile: boolean;
    missingFolder: FolderWords | undefined;
    files: readonly MemoryFile[];
    open: (path: string) => void;
  };
  canEdit: boolean;
  inRail: boolean;
  state: Pick<ClawtrateState, "bots" | "tasksByBot">;
  runtime: Pick<Runtime, "redact" | "redactExcerpt">;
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
  const [store] = useState(() => held ?? createStore(blank));
  const { busy, draft, failure, forgotten, lost } = useSyncExternalStore(
    store.subscribe,
    store.get,
  );
  const set = (patch: Partial<Editing>) => store.update((was) => ({ ...was, ...patch }));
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
  const tasks =
    last?.taskId !== undefined && !groups.tasks.some((t) => t.taskId === last.taskId)
      ? [...groups.tasks, { taskId: last.taskId, items: [] }]
      : groups.tasks;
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
  const typed = draft && ("scope" in draft || draft.text !== draft.source);
  const editor = draft && (
    <VStack key="editor" alignment="leading" spacing={8}>
      {/* The keyboard leaves only the line being typed in view: what follows the field is under it. */}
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
      <MemoryField draft={draft} busy={busy} change={(next) => set({ draft: next })} />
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
  const row = (item: MemoryEntry) => {
    const key = item.revision ?? item.id;
    if (draft && "item" in draft && sameItem(item, draft.item)) return editor;
    const text = clean(item.text);
    const source = clean(memorySourceLine(item, names));
    const editable = canEdit && !item.cantChange;
    const limit = editable && item.tooLarge ? `${TOO_LARGE_TO_FORGET} ${clean(item.file)}` : null;
    const words = (
      <VStack
        key={key}
        alignment="leading"
        spacing={2}
        modifiers={[
          frame({ maxWidth: Infinity, alignment: "leading" }),
          contentShape(shapes.rectangle()),
        ]}
      >
        <Words>{text}</Words>
        <Words style="subheadline" color="text-muted">
          {source}
        </Words>
        {limit && <Words color="text-muted">{limit}</Words>}
      </VStack>
    );
    if (!editable) return words;
    return (
      <SwipeActions key={key}>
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
  ): ReactNode => (
    <Section
      key={scope}
      modifiers={rows}
      header={header(bot ? [{ text: title, strong: true }, { text: line }] : [{ text: line }])}
      {...(!bot && { footer: header([{ text: ABOUT_YOU_FOOT }]) })}
    >
      {list.length === 0 && !problem && !(draft && "scope" in draft && draft.scope === scope) && (
        <Words color="text-muted">{W.nothing}</Words>
      )}
      {list.map(row)}
      {undoRow(scope)}
      {draft && "scope" in draft && draft.scope === scope && editor}
      {canEdit && !draft && !problem && (
        <UIButton
          testID={`memory-add-${scope}`}
          label={bot ? W.add : ADD_FACT}
          systemImage="plus"
          onPress={() => begin({ scope, text: "" })}
          modifiers={[off, accessibilityLabel(addTitle)]}
        />
      )}
    </Section>
  );
  return (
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
      {(changed || (items === null && typed)) && <Section modifiers={rows}>{editor}</Section>}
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
