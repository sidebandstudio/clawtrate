import {
  emptyActivity,
  initialState,
  mapSessionRow,
  noDesktopUpdates,
  type ClawtrateState,
  type DraftPlace,
  type ThisMacUpdate,
  type ThisMacUpdates,
} from "@clawtrate/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { choseElsewhere } from "../src/chat-link-ready.ts";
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
beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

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
  vi.stubGlobal("window", doc);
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
  await vi.advanceTimersByTimeAsync(3000);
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
    await vi.advanceTimersByTimeAsync(3000);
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
  void next.withRestart(noDesktopUpdates).restart("ready", 1);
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
  void cancelled.withRestart(noDesktopUpdates).restart("ready", 1);
  stop();
  const next = await start();
  next.bind(box, key, false);
  next.show(live, task, true, open);
  expect(field.setSelectionRange).toHaveBeenCalledExactlyOnceWith(1, 7, "backward");
  expect(field.focus).not.toHaveBeenCalled();
});

const other = mapSessionRow({ key: "agent:otto:link", agentId: "otto" })!;
const loading = { ...live, tasksByBot: { otto: [task, other] }, transcripts: {} };

it("#8165: a chat opened by a link wins while the previous transcript loads", async () => {
  const { start, open, box, field } = await windowWithDraft();
  const next = await start();
  next.bind(box, key, false);
  next.show(loading, task, true, open);
  next.show(loading, other, true, open);
  next.show(live, other, true, open);
  next.show(live, task, true, open);
  expect(open).not.toHaveBeenCalled();
  expect(field.focus).not.toHaveBeenCalled();
  expect(field.setSelectionRange).not.toHaveBeenCalled();
});

it("#8165: a link can win before the host has even answered with the previous place", async () => {
  const { open, box, field, save } = await windowWithDraft();
  const place = save.mock.calls[0]![0];
  const answer = Promise.withResolvers<DraftPlace | null>();
  const next = draftReturn({ save, take: () => answer.promise });
  next.bind(box, key, false);
  next.show(loading, task, true, open);
  next.show(loading, other, true, open);
  answer.resolve(place);
  await answer.promise;
  next.show(live, other, true, open);
  expect(open).not.toHaveBeenCalled();
  expect(field.focus).not.toHaveBeenCalled();
  expect(field.setSelectionRange).not.toHaveBeenCalled();
});

it("#8165: the return can still open its own chat and select once when it loads", async () => {
  const { start, open, box, field } = await windowWithDraft();
  const next = await start();
  next.show(loading, other, true, open);
  expect(open).toHaveBeenCalledExactlyOnceWith(task.botId, task.key);
  next.bind(box, key, false);
  next.show(loading, task, true, open);
  next.show(live, task, true, open);
  expect(field.setSelectionRange).toHaveBeenCalledExactlyOnceWith(1, 7, "backward");
  expect(field.focus).toHaveBeenCalledOnce();
});

it("#8165: an assistive click, notification or other action ends the wait even in the same chat", async () => {
  for (const action of ["click", "notification", "keydown", "input", "drop", "pointerdown"]) {
    const { start, open, box, field } = await windowWithDraft();
    const next = await start();
    next.bind(box, key, false);
    next.show(loading, task, true, open);
    if (action === "notification") choseElsewhere();
    else window.dispatchEvent(new Event(action));
    next.show(live, task, true, open);
    expect(open, action).not.toHaveBeenCalled();
    expect(field.focus, action).not.toHaveBeenCalled();
    expect(field.setSelectionRange, action).not.toHaveBeenCalled();
  }
});

it("#8165: after fifteen seconds only the selection in the still open chat may return", async () => {
  for (const shown of [task, other]) {
    const { start, open, box, field } = await windowWithDraft();
    const next = await start();
    next.bind(box, key, false);
    await vi.advanceTimersByTimeAsync(15_000);
    next.show(live, shown, true, open);
    expect(open).not.toHaveBeenCalled();
    expect(field.focus).not.toHaveBeenCalled();
    if (shown === task)
      expect(field.setSelectionRange).toHaveBeenCalledExactlyOnceWith(1, 7, "backward");
    else expect(field.setSelectionRange).not.toHaveBeenCalled();
  }
});

it("#8165: a burst of typing reads and saves the final place only after a pause", async () => {
  const { start, open, doc, box, field, disk, save, getItem } = await windowWithDraft();
  const next = await start();
  next.bind(box, key, false);
  next.show(live, task, true, open);
  doc.activeElement = box;
  save.mockClear();
  getItem.mockClear();
  for (const letter of "hello") {
    field.value += letter;
    field.selectionStart = field.selectionEnd = field.value.length;
    field.dispatchEvent(new Event("input"));
    await Promise.resolve();
    disk.set(ENTRY + key, entryValue(field.value, null));
    field.dispatchEvent(new Event("selectionchange"));
    await vi.advanceTimersByTimeAsync(500);
  }
  expect(getItem).not.toHaveBeenCalled();
  expect(save).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(3000);
  expect(save).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ end: field.value.length }),
  );
});

it("#8165: only asking for restart saves immediately and a slow save never delays it", async () => {
  const { start, open, doc, box, field, save } = await windowWithDraft();
  const next = await start();
  next.bind(box, key, false);
  next.show(live, task, true, open);
  doc.activeElement = box;
  save.mockClear();
  field.selectionStart = field.selectionEnd = 3;
  field.dispatchEvent(new Event("select"));
  next.leaving();
  next.show(live, task, false, open);
  expect(save).not.toHaveBeenCalled();
  const restart = vi.fn(noDesktopUpdates.restart);
  save.mockImplementationOnce(() => new Promise<boolean>(() => {}));
  const answer = next.withRestart({ ...noDesktopUpdates, restart }).restart("ready", 1);
  expect(restart).toHaveBeenCalledExactlyOnceWith("ready", 1);
  expect(answer).toBe(restart.mock.results[0]?.value);
  await vi.advanceTimersByTimeAsync(5000);
  expect(save).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ end: 3 }));
});

it("#9097: a cursor moved while the restart asks is kept at once, and after Cancel only once it rests", async () => {
  const { start, open, box, field, doc, save } = await windowWithDraft();
  const next = await start();
  next.bind(box, key, false);
  next.show(live, task, true, open);
  doc.activeElement = box;
  let tell: ((now: ThisMacUpdate) => void) | undefined;
  const thisMac = { subscribe: (listener: typeof tell) => ((tell = listener), () => {}) };
  next.withRestart({ ...noDesktopUpdates, thisMac: thisMac as unknown as ThisMacUpdates });
  const at = (step: ThisMacUpdate["step"]) => tell!({ step } as ThisMacUpdate);
  const move = (to: number) => {
    field.selectionStart = field.selectionEnd = to;
    field.dispatchEvent(new Event("selectionchange"));
  };
  at({ kind: "asking" });
  save.mockClear();
  move(3);
  await vi.advanceTimersByTimeAsync(250);
  expect(save).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ start: 3, end: 3 }));
  at({ kind: "waiting", for: "bots" });
  move(4);
  await vi.advanceTimersByTimeAsync(250);
  expect(save).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(2500);
  expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ start: 4, end: 4 }));
});

it("#9097: a restart that begins by itself once the bots finished keeps the place first", async () => {
  const { start, open, box, field, doc, save } = await windowWithDraft();
  const next = await start();
  next.bind(box, key, false);
  next.show(live, task, true, open);
  doc.activeElement = box;
  save.mockClear();
  let tell: ((now: ThisMacUpdate) => void) | undefined;
  const thisMac = { subscribe: (listener: typeof tell) => ((tell = listener), () => {}) };
  next.withRestart({ ...noDesktopUpdates, thisMac: thisMac as unknown as ThisMacUpdates });
  const at = (step: ThisMacUpdate["step"]) => tell!({ step } as ThisMacUpdate);
  field.selectionStart = field.selectionEnd = 5;
  at({ kind: "waiting", for: "bots" });
  expect(save).not.toHaveBeenCalled();
  at({ kind: "restarting", version: "0.2.258" });
  at({ kind: "restarting", version: "0.2.258" });
  expect(save).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ start: 5, end: 5 }));
});
