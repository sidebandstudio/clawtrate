import {
  emptyActivity,
  initialState,
  mapSessionRow,
  type ClawtrateState,
  type DraftPlace,
} from "@clawtrate/core";
import { afterEach, expect, it, vi } from "vitest";
import { draftReturn } from "../src/draft-return.ts";
import { ENTRY, entryValue } from "../src/kept-drafts.ts";

const task = mapSessionRow({ key: "agent:otto:report", agentId: "otto" })!;
const key = "engine:machine|" + task.key;
const text = "مرحبا بالعالم";
const stamp = { target: 1, connectedAt: 1, gatewayId: "machine" };
const live: ClawtrateState = {
  ...initialState,
  botHomeId: "home",
  connection: {
    ...initialState.connection,
    ...stamp,
    engine: true,
    status: "connected",
    pairingId: "pair",
  },
  discovery: { ...initialState.discovery, status: "ready", tasksRead: stamp, botsRead: stamp },
  tasksByBot: { otto: [task] },
  transcripts: {
    [task.key]: {
      ...emptyActivity,
      sessionKey: task.key,
      status: "ready",
      items: [],
      error: null,
      hasMore: false,
      live: null,
      linkedRuns: {},
      interSession: [],
      mcpTools: {},
      loadedAt: 1,
    },
  },
};
afterEach(() => vi.unstubAllGlobals());

async function windowWithDraft() {
  const disk = new Map([[ENTRY + key, entryValue(text, null)]]);
  const setItem = vi.fn(),
    removeItem = vi.fn();
  const getItem = vi.fn((name: string) => disk.get(name) ?? null);
  vi.stubGlobal("localStorage", {
    getItem,
    setItem,
    removeItem,
  });
  const field = Object.assign(new EventTarget(), {
    tagName: "TEXTAREA",
    value: text,
    selectionStart: 1,
    selectionEnd: 7,
    selectionDirection: "backward",
    focus: vi.fn(),
    setSelectionRange: vi.fn(),
    isConnected: true,
    getClientRects: () => [{}],
    closest: () => null,
  });
  const box = field as unknown as HTMLTextAreaElement;
  const doc = Object.assign(new EventTarget(), {
    activeElement: box as HTMLTextAreaElement | null,
    body: {},
    querySelector: () => null,
  });
  vi.stubGlobal("document", doc);
  let note: DraftPlace | null = null;
  const save = vi.fn(async (value: DraftPlace | null) => {
    note = value;
    return true;
  });
  const open = vi.fn();
  const start = async () => {
    const session = draftReturn({
      save,
      take: async () => {
        const value = note;
        note = null;
        return value;
      },
    });
    await Promise.resolve();
    return session;
  };
  const first = await start();
  const stop = first.bind(box, key, false);
  first.show(live, task, true, open);
  field.dispatchEvent(new Event("select"));
  await Promise.resolve();
  expect(save).toHaveBeenCalledWith(
    expect.objectContaining({ direction: "backward", typing: true }),
  );
  stop();
  doc.activeElement = null;
  return { start, open, doc, box, field, disk, save, getItem, setItem, removeItem };
}

it("#8165: a computer away at startup returns to the right-to-left selection once after its own list arrives", async () => {
  const { start, open, box, field, setItem, removeItem } = await windowWithDraft();
  const next = await start();
  next.bind(box, key, false);
  next.show(
    { ...live, connection: { ...live.connection, status: "reconnecting" } },
    task,
    true,
    open,
  );
  expect(field.focus).not.toHaveBeenCalled();
  next.show(live, task, true, open);
  next.show(live, task, true, open);
  expect(field.setSelectionRange).toHaveBeenCalledExactlyOnceWith(1, 7, "backward");
  expect(field.focus).toHaveBeenCalledOnce();
  expect(setItem).not.toHaveBeenCalled();
  expect(removeItem).not.toHaveBeenCalled();
});

it("#8165: a changed draft, deleted chat, different home or new pairing consumes the note without opening or moving anything", async () => {
  for (const issue of [
    "changed",
    "purpose",
    "recipient",
    "gone",
    "home",
    "engine",
    "pairing",
    "secret",
    "password",
    "range",
  ]) {
    const { start, open, box, field, disk, getItem } = await windowWithDraft();
    const next = await start();
    if (issue === "changed") disk.set(ENTRY + key, entryValue(text + "!", null));
    if (issue === "purpose") disk.set(ENTRY + key, entryValue(text, "question"));
    if (issue === "recipient") disk.set("clawtrate.draft-hand-to." + key, "someone");
    if (issue === "password") field.tagName = "INPUT";
    if (issue === "range") field.value = "short";
    next.bind(box, key, issue === "secret");
    const state =
      issue === "gone"
        ? { ...live, tasksByBot: {} }
        : issue === "home"
          ? { ...live, botHomeId: "other" }
          : issue === "engine"
            ? {
                ...live,
                connection: { ...live.connection, gatewayId: "other" },
                discovery: { ...live.discovery, tasksRead: { ...stamp, gatewayId: "other" } },
              }
            : issue === "pairing"
              ? { ...live, connection: { ...live.connection, pairingId: "again" } }
              : live;
    getItem.mockClear();
    next.show(state, task, true, open);
    if (["home", "engine", "pairing", "gone"].includes(issue))
      expect(getItem, issue).not.toHaveBeenCalled();
    disk.delete("clawtrate.draft-hand-to." + key);
    disk.set(ENTRY + key, entryValue(text, null));
    field.value = text;
    next.show(live, task, true, open);
    expect(open, issue).not.toHaveBeenCalled();
    expect(field.setSelectionRange, issue).not.toHaveBeenCalled();
    expect(field.focus, issue).not.toHaveBeenCalled();
  }
});

it("#8165: secret answers and password fields never record a selection", async () => {
  const { start, open, doc, box, field, save } = await windowWithDraft();
  for (const secret of [true, false]) {
    const next = await start();
    doc.activeElement = box;
    field.tagName = secret ? "TEXTAREA" : "INPUT";
    save.mockClear();
    const stop = next.bind(box, key, secret);
    next.show(live, task, true, open);
    field.dispatchEvent(new Event("select"));
    await Promise.resolve();
    expect(save.mock.calls.filter(([value]) => value)).toHaveLength(0);
    stop();
  }
});

it("#8165: a busy disk or a refused quit leaves the live selection available once without writing the draft", async () => {
  const { start, open, box, field, doc, save, setItem, removeItem } = await windowWithDraft();
  const next = await start();
  next.bind(box, key, false);
  next.show(live, task, true, open);
  field.setSelectionRange.mockClear();
  field.focus.mockClear();
  field.selectionStart = field.selectionEnd = 4;
  doc.activeElement = box;
  save.mockRejectedValueOnce(new Error("disk full"));
  next.leaving();
  next.show(live, task, false, open);
  doc.activeElement = null;
  next.show(live, task, true, open);
  next.show(live, task, true, open);
  expect(field.setSelectionRange).toHaveBeenCalledExactlyOnceWith(4, 4, "backward");
  expect(field.focus).toHaveBeenCalledOnce();
  expect(setItem).not.toHaveBeenCalled();
  expect(removeItem).not.toHaveBeenCalled();
});

it("#8165: an unfocused draft stays unfocused and an intervening press cancels a late return", async () => {
  const { start, open, box, field, doc } = await windowWithDraft();
  const cancelled = await start();
  const stop = cancelled.bind(box, key, false);
  cancelled.show({ ...live, transcripts: {} }, task, true, open);
  doc.dispatchEvent(new Event("pointerdown"));
  cancelled.show(live, task, true, open);
  expect(field.setSelectionRange).not.toHaveBeenCalled();
  cancelled.leaving();
  stop();
  const next = await start();
  next.bind(box, key, false);
  next.show(live, task, true, open);
  expect(field.setSelectionRange).toHaveBeenCalledExactlyOnceWith(1, 7, "backward");
  expect(field.focus).not.toHaveBeenCalled();
});
