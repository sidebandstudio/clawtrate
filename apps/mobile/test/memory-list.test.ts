import {
  initialState,
  type BridgeCommand,
  type KeyValueStore,
  type MemoryEntry,
  type MemoryFile,
} from "@clawtrate/core";
import { createElement, type ComponentProps } from "react";
import { act, create, type ReactTestInstance } from "react-test-renderer";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { memoryEdits } from "../../../packages/ui/src/memory/memory-edits.ts";
import type { Runtime } from "../src/runtime.ts";
import { countedHolds } from "../src/holds.ts";
import { createDrafts, pageKey } from "../src/drafts.ts";
import { memoryEditor, MemoryList } from "../src/components/MemoryList.tsx";
import { folderWords } from "../../../packages/ui/src/live.ts";
import { connected, plainClient, plainBot } from "./fixtures/plain-state.ts";
import { run, said, task, transcript } from "./fixtures/run-model.ts";
import { mount } from "./fixtures/render.ts";
import { deferred, memoryStorage } from "./fixtures/waits.ts";
import { modifierOf } from "./expo-ui-modifiers.ts";

vi.mock("react-native", () => ({
  useWindowDimensions: () => ({ fontScale: 1 }),
  AccessibilityInfo: {
    announceForAccessibility: () => {},
    announceForAccessibilityWithOptions: () => {},
  },
}));

const item = (id: string, scope: MemoryEntry["scope"]): MemoryEntry => ({
  id,
  scope,
  file: scope === "personal" ? "USER.md" : "MEMORY.md",
  text: `Item ${id}`,
  source: { by: "person" },
  updatedAt: 1,
});

const items = [item("p1", "personal"), item("b1", "bot")];
const missing = folderWords({ name: "Otto", missingFolder: "/Volumes/Work/bots/otto" });

const list = (
  missingFolder: typeof missing,
  {
    files = [],
    open = () => {},
    ...more
  }: Partial<ComponentProps<typeof MemoryList>> & {
    files?: MemoryFile[];
    open?: (path: string) => void;
  } = {},
) =>
  createElement(MemoryList, {
    items,
    bot: {
      name: "Otto",
      usesProfile: true,
      missingFolder,
      files,
      unread: [],
      preview: () => {},
      open,
    },
    canEdit: true,
    visible: true,
    current: () => true,
    inRail: false,
    state: initialState,
    runtime: { redact: String, redactExcerpt: String } as unknown as Runtime,
    edits: memoryEdits(vi.fn(), "otto", initialState.connection),
    ...more,
  });

const buttons = (root: ReactTestInstance) =>
  root.findAll((node) => node.type === ("Button" as never));
const off = (node: ReactTestInstance) => modifierOf(node.props, "disabled") === true;
const words = (root: ReactTestInstance) =>
  root
    .findAll((node) => node.type === ("Text" as never))
    .map((node) => node.props.children as unknown);

it("F-762: memory on iPhone says the folder is missing and offers no change, Undo included, until it is back", async () => {
  let renderer!: ReturnType<typeof create>;
  await act(async () => {
    renderer = create(list(undefined));
  });
  const root = renderer.root;
  const forget = buttons(root).find((node) => node.props.label === "Forget")!;
  await act(async () => forget.props.onPress({ nativeEvent: {} }));
  expect(buttons(root).some(off)).toBe(false);
  expect(root.findAll((node) => node.props.testID === "memory-undo")).toHaveLength(1);

  await act(async () => renderer.update(list(missing)));
  expect(words(root)).toContain(
    "Otto's folder is missing. Put it back at /Volumes/Work/bots/otto, or remove Otto.",
  );
  // Edit and Forget on every row, each group's Add, and the past Forget's Undo.
  const all = buttons(root);
  expect(all.map((node) => node.props.label ?? node.props.testID)).toEqual(
    expect.arrayContaining(["Edit", "Forget", "Add", "Undo"]),
  );
  expect(all.every(off)).toBe(true);

  await act(async () => renderer.update(list(undefined)));
  expect(buttons(root).some(off)).toBe(false);
});

it("#8263: adding what a bot remembers happens at the top, where no keyboard covers it", async () => {
  let renderer!: ReturnType<typeof create>;
  await act(async () => {
    renderer = create(list(undefined));
  });
  const { root } = renderer;
  const order = () =>
    root
      .findAll((node) => ["memory-text", "memory-preview"].includes(node.props.testID as string))
      .map((node) => node.props.testID as string);
  const add = buttons(root).find((node) => node.props.testID === "memory-add-bot")!;
  await act(async () => add.props.onPress({ nativeEvent: {} }));
  expect(order()[0]).toBe("memory-text");
  expect(words(root)[0]).toBe("Otto remembers");
});

const NOW = new Date(2026, 11, 24, 12).getTime();
const file = (path: string, modifiedAt: number | null): MemoryFile => ({
  path,
  hash: "a1",
  modifiedAt,
});
// Each note's row, in order: its name and, when it has one, its day.
const noteRows = (root: ReactTestInstance) =>
  buttons(root)
    .filter((node) => String(node.props.testID).startsWith("memory-note-"))
    .map((node) =>
      node
        .findAll((each) => each.type === ("Text" as never))
        .map((each) => each.props.children as string),
    );

async function render(more: Parameters<typeof list>[1]) {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  onTestFinished(() => void vi.useRealTimers());
  let renderer!: ReturnType<typeof create>;
  await act(async () => {
    renderer = create(list(undefined, more));
  });
  return renderer.root;
}

describe("#1649: a bot's notes on iPhone", () => {
  const files = [
    file("memory/plans/week.md", new Date(2026, 10, 9).getTime()),
    file("memory/garden.md", NOW - 86_400_000),
    file("memory/tasks/t1/notes.md", NOW),
  ];

  it("#1649: the Notes group is the last of the bot's Memory, after This conversation", async () => {
    const root = await render({
      items: [...items, { ...item("t1", "task"), taskId: "t1" }],
      files,
    });
    const sections = root.findAll((node) => node.type === ("Section" as never));
    const last = sections.at(-1)!;
    expect(words(last).slice(0, 2)).toEqual(["Notes", "Files Otto wrote for itself."]);
    expect(words(sections.at(-2)!)).toContain("This conversation");
  });

  it("#1649: notes are listed newest first, each with its day, and a conversation's are left out", async () => {
    const root = await render({ files });
    expect(noteRows(root)).toEqual([
      ["garden", "Yesterday"],
      ["plans/week", "Nov 9"],
    ]);
  });

  it("#1649: an older engine's notes, with no day, come last and show none", async () => {
    const root = await render({
      files: [file("memory/old.md", null), ...files, file("memory/older.md", null)],
    });
    expect(noteRows(root)).toEqual([
      ["garden", "Yesterday"],
      ["plans/week", "Nov 9"],
      ["old"],
      ["older"],
    ]);
  });

  it("#1649: a bot without notes of its own has no Notes heading", async () => {
    for (const shown of [[], [file("memory/tasks/t1/notes.md", NOW)]]) {
      const root = await render({ files: shown });
      expect(words(root)).not.toContain("Notes");
      expect(noteRows(root)).toEqual([]);
    }
  });

  it("#1649: a tap on a note opens it, and a note has no Edit or Forget", async () => {
    const open = vi.fn();
    const root = await render({ files, open });
    const row = root.findByProps({ testID: "memory-note-memory/garden.md" });
    expect(row.findAll((node) => node.type === ("SwipeActions" as never))).toHaveLength(0);
    expect(row.parent!.type).not.toBe("SwipeActions");
    await act(async () => row.props.onPress({ nativeEvent: {} }));
    expect(open).toHaveBeenCalledWith("memory/garden.md");
  });
});

const chat = task({ key: "garden", botId: "ada", title: "Garden plans" });
const source = { by: "bot", botId: "ada", taskId: chat.key, turnId: "saved" } as const;
const saved = { ...item("shared", "personal"), source, revision: "one", updatedAt: NOW };
const asked = said("user", "first", "Remember the seeds", { messageId: "question" });
const page = transcript(chat.key, [asked], { runs: [run("saved", { anchorItemId: asked.id })] });

async function memories() {
  const client = plainClient(
    connected({
      bots: [plainBot("ada", "Ada"), plainBot("otto", "Otto")],
      tasksByBot: { ada: [chat], otto: [task({ ...chat, key: "other", botId: "otto" })] },
    }),
  );
  const onChat = vi.fn();
  const send = vi.fn(async (_command: BridgeCommand) => {});
  const work = { follow: vi.fn(), unfollow: vi.fn(), loadEarlier: vi.fn(async () => {}) };
  const { apply, handOver } = countedHolds(async (command) => {
    await send(command);
    return undefined as never;
  });
  const runtime = {
    client,
    send: apply,
    handOver,
    work,
    redact: String,
    redactExcerpt: String,
  } as unknown as Runtime;
  const draw = (more: Partial<ComponentProps<typeof MemoryList>> = {}) =>
    list(undefined, {
      items: [saved],
      onChat,
      state: client.state,
      runtime,
      edits: memoryEdits(
        vi.fn().mockResolvedValue({ text: saved.text }),
        "otto",
        client.state.connection,
      ),
      current: () =>
        client.state.connection.status === "connected" &&
        client.state.connection.gatewayId === "gateway-test",
      ...more,
    });
  const view = await mount(draw());
  const update = async (more?: Partial<ComponentProps<typeof MemoryList>>) =>
    act(async () => view.update(draw(more)));
  const link = () =>
    buttons(view.root).find(
      (button) => modifierOf(button.props, "accessibilityLabel") === "Open chat Garden plans",
    );
  const press = () =>
    act(async () => {
      link()!.props.onPress({ nativeEvent: {} });
    });
  const read = (value = page) =>
    client.store.update((now) => ({ ...now, transcripts: { [chat.key]: value } }));
  return {
    client,
    onChat,
    send,
    apply,
    work,
    update,
    link,
    press,
    read,
    root: view.root,
    text: () => words(view.root).join(" "),
  };
}

it("#8198: a shared memory opens its own bot's exchange after reading earlier messages, even after a reread", async () => {
  const m = await memories();
  await m.press();
  expect(m.text()).toMatch(/Ada in Garden plans · .+ · Opening…/);
  expect(m.work.follow).toHaveBeenCalledWith(chat.key, true);
  expect(m.send).not.toHaveBeenCalled();
  await m.update({ items: [{ ...saved, revision: "two" }, { ...saved }] });
  expect(m.text().split("Opening…")).toHaveLength(2);
  await act(async () =>
    m.read(transcript(chat.key, [said("user", "later", "Later")], { hasMore: true })),
  );
  expect(m.work.loadEarlier).toHaveBeenCalledWith(chat.key);
  await act(async () => m.read());
  expect(m.onChat).toHaveBeenCalledWith({
    key: chat.key,
    botId: "ada",
    messageId: "question",
    said: "Showing where Ada saved this.",
  });
  expect(m.send).toHaveBeenCalledBefore(m.work.unfollow);
  await m.apply({ type: "openSession", key: chat.key });
  expect(m.send.mock.calls).toEqual([[{ type: "openSession", key: chat.key }]]);
  await m.apply({ type: "closeSession", key: chat.key });
  expect(m.text()).not.toContain("Opening…");
});

it("#8198: the source is a separate wrapping 44 point button even without edit access", async () => {
  const m = await memories();
  await m.update({ canEdit: false });
  const button = m.link()!;
  expect(off(button)).toBe(false);
  expect(modifierOf(button.props, "buttonStyle")).toBe("plain");
  const area = button.find((node) => modifierOf(node.props, "frame") !== undefined);
  expect(modifierOf(area.props, "frame")).toMatchObject({ minHeight: 44, maxWidth: Infinity });
  expect(modifierOf(area.props, "fixedSize")).toEqual({ horizontal: false, vertical: true });
  expect(button.findAll((node) => modifierOf(node.props, "lineLimit") !== undefined)).toHaveLength(
    0,
  );
  expect(
    buttons(m.root).filter((other) => other !== button && buttons(other).includes(button)),
  ).toHaveLength(0);
  expect(words(button).join("")).toMatch(/Ada in Garden plans · /);
  expect(buttons(m.root).some((node) => node.props.label === "Forget")).toBe(false);
});

it("#8198: settled and deleted chats say so once, and only the same chat returning restores the link", async () => {
  const m = await memories();
  const before = m.client.state;
  m.client.store.set({ ...before, tasksByBot: { otto: before.tasksByBot.otto! } });
  await m.update({
    items: [saved, ...items, { ...item("old", "bot"), source: { by: "earlier" } }],
  });
  expect(m.text().split("Its chat is settled or deleted")).toHaveLength(2);
  expect(m.link()).toBeUndefined();
  m.client.store.set(before);
  await m.update();
  expect(m.link()).toBeDefined();
  expect(m.send).not.toHaveBeenCalled();
});

it("#8767: a chat still to come isn't said to be settled or deleted", async () => {
  const m = await memories();
  const before = m.client.state;
  m.client.store.set({
    ...before,
    discovery: { ...before.discovery, status: "loading", partial: true, tasksRead: null },
    tasksByBot: { otto: before.tasksByBot.otto! },
  });
  await m.update({ state: m.client.state });
  expect(m.text()).not.toContain("Its chat is settled or deleted");
  expect(m.link()).toBeUndefined();
});

it("#8198: a chat gone during a read stays closed and releases its hold", async () => {
  const m = await memories();
  await m.press();
  m.client.store.update((now) => ({ ...now, tasksByBot: {} }));
  await m.update();
  expect(m.text()).toContain("Its chat is settled or deleted");
  expect(m.text()).not.toContain("Opening…");
  expect(m.work.unfollow).toHaveBeenCalledWith(chat.key, true);
  expect(m.onChat).not.toHaveBeenCalled();
});

it("#8198: a refusal stays by the reread item and a retry opens the chat", async () => {
  const m = await memories();
  m.read();
  m.send.mockRejectedValueOnce(new Error("Computer away."));
  await m.press();
  await m.update({ items: [{ ...saved }] });
  expect(m.text()).toContain("Couldn't open this chat. Computer away.");
  expect(m.onChat).not.toHaveBeenCalled();
  await m.press();
  await act(async () => m.read());
  expect(m.text()).not.toContain("Couldn't open");
  expect(m.onChat).toHaveBeenCalledOnce();
});

it.each(["gone", null])(
  "#8198: an unavailable run (%s) opens at latest and explains why",
  async (turnId) => {
    const m = await memories();
    m.read();
    await m.update({ items: [{ ...saved, source: { ...source, turnId } }] });
    await m.press();
    expect(m.onChat).toHaveBeenCalledWith(
      expect.objectContaining({ key: chat.key, messageId: null }),
    );
    expect(m.text()).toContain("Opened the chat, but couldn't find where this was saved in it.");
  },
);

it.each(["covered", "edit", "add", "machine"])(
  "#8198: a slow read cannot take over after %s",
  async (choice) => {
    const m = await memories();
    m.read();
    const wait = deferred<void>();
    m.send.mockReturnValueOnce(wait.promise);
    await m.press();
    if (choice === "covered") await m.update({ visible: false });
    if (choice === "machine")
      m.client.store.update((now) => ({
        ...now,
        connection: { ...now.connection, gatewayId: "other" },
      }));
    if (choice === "edit" || choice === "add") {
      const button = buttons(m.root).find(
        (node) => node.props.label === (choice === "edit" ? "Edit" : "Add"),
      )!;
      await act(async () => button.props.onPress({ nativeEvent: {} }));
      expect(m.root.findByProps({ testID: "memory-text" }).props.text.value).toBe(
        choice === "edit" ? saved.text : "",
      );
    }
    await act(async () => wait.resolve());
    expect(m.onChat).not.toHaveBeenCalled();
    expect(m.send).toHaveBeenCalledWith({ type: "closeSession", key: chat.key });
    expect(m.work.unfollow).toHaveBeenCalledWith(chat.key, true);
  },
);

it("#8198: a newer press takes over from a slow read and opens the chat once", async () => {
  const m = await memories();
  m.read();
  const wait = deferred<void>();
  m.send.mockReturnValueOnce(wait.promise);
  await m.press();
  await m.update({ items: [{ ...saved, source: { ...source, turnId: null } }] });
  await m.press();
  expect(m.onChat).not.toHaveBeenCalled();
  await act(async () => wait.resolve());
  expect(m.onChat).toHaveBeenCalledOnce();
  expect(m.onChat).toHaveBeenCalledWith(expect.objectContaining({ messageId: null }));
});

it("#8198: a memory that names no message says why its chat can't open", async () => {
  const m = await memories();
  await m.update({ items: [{ ...saved, source: { ...source, turnId: null } }] });
  m.send.mockRejectedValueOnce(new Error("Close another chat first."));
  await m.press();
  expect(m.text()).toContain("Couldn't open this chat. Close another chat first.");
  expect(m.onChat).not.toHaveBeenCalled();
  await m.press();
  expect(m.onChat).toHaveBeenCalledOnce();
});

it("#8198: a refused reader beside Memory leaves no hold behind when the preview closes", async () => {
  const m = await memories();
  await m.press();
  const open = { type: "openSession", key: chat.key } as const;
  m.send.mockRejectedValueOnce(new Error("Busy."));
  await expect(m.apply(open)).rejects.toThrow("Busy.");
  expect(m.text()).toContain("Opening…");
  await m.update({ visible: false });
  m.send.mockClear();
  await m.apply(open);
  expect(m.send).toHaveBeenCalledWith(open);
  await m.apply({ type: "closeSession", key: chat.key });
});

it("#8198: overlapping memory opens share a refusal, stop opening and can retry", async () => {
  const m = await memories();
  m.read();
  const opening = deferred<void>();
  m.send.mockReturnValueOnce(opening.promise);
  await m.press();
  await m.press();
  await act(async () => opening.reject(new Error("Busy.")));
  expect(m.text()).toContain("Couldn't open this chat. Busy.");
  expect(m.text()).not.toContain("Opening…");
  expect(m.onChat).not.toHaveBeenCalled();
  expect(m.send).toHaveBeenCalledOnce();
  await m.press();
  expect(m.onChat).toHaveBeenCalledOnce();
});

it("#8198: the last reader closes while Memory still holds its unread preview", async () => {
  const m = await memories();
  await m.press();
  await m.apply({ type: "openSession", key: chat.key });
  const close = { type: "closeSession", key: chat.key } as const;
  await m.apply(close);
  expect(m.send).toHaveBeenLastCalledWith(close);
  expect(m.work.unfollow).not.toHaveBeenCalled();
  await m.update({ visible: false });
  expect(m.work.unfollow).toHaveBeenCalledWith(chat.key, true);
});

it("#8198: replacing a memory with a person's revision stops the original lookup", async () => {
  const m = await memories();
  await m.press();
  await m.update({ items: [{ ...saved, revision: "two", source: { by: "person" } }] });
  await act(async () => m.read());
  expect(m.onChat).not.toHaveBeenCalled();
  expect(m.work.unfollow).toHaveBeenCalledWith(chat.key, true);
});

it("#8962: editing a memory opens with the cursor after its last word, and only once", async () => {
  const { root } = await memories();
  const edit = buttons(root).find((node) => node.props.label === "Edit")!;
  await act(async () => edit.props.onPress({ nativeEvent: {} }));
  const { props } = root.find((node) => node.type === ("TextField" as never));
  const appear = modifierOf(props, "onAppear") as () => void;
  appear();
  // The native field cuts a place past the end to the end.
  const { start, end } = props.selection.value;
  expect(start).toBeGreaterThanOrEqual(props.text.value.length);
  expect(end).toBe(start);
  // Scrolled away and back, the field appears again, and the person's own place stays.
  props.selection.value = { start: 2, end: 2 };
  appear();
  expect(props.selection.value).toEqual({ start: 2, end: 2 });
});

describe("a memory that couldn't be saved", () => {
  const phone = (storage: KeyValueStore, redact = String as (text: string) => string) => {
    const client = plainClient(
      connected({ connection: { ...initialState.connection, gatewayId: "studio" } }),
    );
    const drafts = createDrafts(storage, client.store);
    return { client, drafts, redact } as unknown as Runtime;
  };
  const otto = { id: "otto", createdAt: 1 };

  it("#9318: comes back in its form after iOS closes the app, for its own bot only, until it is saved", async () => {
    const storage = memoryStorage();
    const first = phone(storage);
    await first.drafts.ready;
    memoryEditor(first, "page", otto).update((was) => ({
      ...was,
      draft: { scope: "bot", text: "Feeds at dusk" },
    }));
    const edited = { item: items[0]!, text: "Likes tea", source: "Likes coffee" };
    memoryEditor(first, "about").update((was) => ({ ...was, draft: edited }));
    await first.drafts.saveBeforePairing();

    const again = phone(storage);
    // Opened before the Keychain answered.
    const early = memoryEditor(again, "page", otto);
    expect(early.get().draft).toBeNull();
    await again.drafts.ready;
    await vi.waitFor(() =>
      expect(early.get().draft).toEqual({ scope: "bot", text: "Feeds at dusk" }),
    );
    expect(memoryEditor(again, "about").get().draft).toEqual(edited);
    expect(memoryEditor(again, "new", { ...otto, createdAt: 2 }).get().draft).toBeNull();

    early.update((was) => ({ ...was, draft: null }));
    await again.drafts.saveBeforePairing();
    const last = phone(storage);
    await last.drafts.ready;
    expect(memoryEditor(last, "page", otto).get().draft).toBeNull();
    expect(memoryEditor(last, "about").get().draft).toEqual(edited);
  });

  it("#9318: words with a secret in them are not stored", async () => {
    const storage = memoryStorage();
    const first = phone(storage, (text) => text.replace("hunter2", "…"));
    await first.drafts.ready;
    memoryEditor(first, "page", otto).update((was) => ({
      ...was,
      draft: { scope: "bot", text: "The password is hunter2" },
    }));
    await first.drafts.saveBeforePairing();
    const again = phone(storage);
    await again.drafts.ready;
    expect(again.drafts.page(pageKey("memory", { gatewayId: "studio" }, otto)!)).toBeNull();
  });
});
