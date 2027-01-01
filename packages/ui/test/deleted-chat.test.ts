// In place of a chat deleted on another device (#7283): what wasn't sent, with Copy and Discard. It
// never holds an answer meant as a secret, nor a file added beside one. The real screen, over the
// real drafts. Every name and text is invented.
import { createElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Bot, ClawtrateState, Task } from "@clawtrate/core";
import { draftHome, followDraft, writeDraftTasks } from "../src/Composer.tsx";
import { writeDraftChips } from "../src/draft-chips.ts";
import { GONE_WORDS as W, type GoneChat } from "../src/gone-chat.ts";
import { DeletedChat, nothingUnsent, useUnsent } from "../src/DeletedChat.tsx";
import { keepWords, readDraft, writeDraft } from "../src/kept-drafts.ts";
import { attachedAs, keepFiles, keptFilesOf, type Attached } from "../src/kept-files.ts";
import { addQuote, quotesAt, removeQuote } from "../src/quotes.ts";
import { writeWords } from "../src/secret-draft.ts";
import { act, create, drawnText, setUpRailWorld, storage, textOf } from "./rail-harness.ts";

const copied = vi.hoisted(() => [] as string[]);
vi.mock("../src/clipboard.ts", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  copyText: async (text: string) => {
    copied.push(text);
    return "copied";
  },
}));

setUpRailWorld();
beforeEach(() => {
  storage.clear();
  copied.length = 0;
});

/** The chats the list holds beside the deleted one. */
const lists = {
  getState: () =>
    ({
      tasksByBot: {
        fern: [
          { key: "ferns", title: "Ferns" },
          { key: "moss", title: "Moss" },
        ],
      },
    }) as unknown as ClawtrateState,
};
/** An engine's id as one is made: a chat's link can be written only for such an id. */
const ENGINE = "5f0c6a52-3b1d-4e7a-9c84-2d6b8e1f7a30";
let chats = 0;
/** A chat of its own for each check, deleted; and where its unsent words are kept. */
function deleted(more: Partial<GoneChat> = {}) {
  const key = `beds-${++chats}`;
  const gone: GoneChat = {
    ...{ gatewayId: "shed", bot: { id: "fern", name: "Fern" } as Bot, how: "deleted" },
    ...{ listed: true, on: 1, read: true },
    task: { key, title: "Beds" } as Task,
    ...more,
  };
  return { key, at: `engine:${gone.gatewayId}|${key}`, gone };
}
const trees: ReturnType<typeof create>[] = [];
afterEach(() => act(() => trees.splice(0).forEach((tree) => tree.unmount())));
const focused = vi.fn();
/** The screen's own section, with its heading: what asks for the keyboard. */
const heading = { focus: focused };
const section = { querySelector: (what: string) => (what === "h1" ? heading : null) };
async function screen(gone: GoneChat) {
  const said: string[] = [];
  let tree!: ReturnType<typeof create>;
  focused.mockClear();
  // As the shell draws it, with its one reading of what is unsent there.
  const Shown = () =>
    createElement(DeletedChat, {
      ...{ gone, held: useUnsent(gone, lists), onBack() {} },
      onAnnounce: (text) => said.push(text),
    });
  await act(() => {
    tree = create(createElement(Shown), {
      createNodeMock: ({ type }: { type: string }) => (type === "section" ? section : null),
    });
  });
  trees.push(tree);
  const button = (name: string) =>
    tree.root.findAll((each) => each.type === "button" && textOf(each) === name)[0];
  return {
    said,
    pressAnswer: (name: string) =>
      act(async () => {
        const card = tree.root.findAllByProps({ className: "card request" })[0]!;
        const pressed = card.findAll((each) => each.type === "button" && textOf(each) === name)[0]!;
        await (pressed.props.onClick as () => unknown)();
      }),
    says: () => drawnText(tree.root),
    words: () => tree.root.findAllByProps({ "data-testid": "unsent-words" }).map(textOf)[0] ?? null,
    offers: (name: string) =>
      tree.root.findAll((each) => each.type === "button" && drawnText(each).includes(name)).length >
      0,
    press: (name: string) =>
      act(async () => {
        const found =
          button(name) ??
          tree.root.findAll((each) => each.type === "button" && drawnText(each).includes(name))[0]!;
        await (found.props.onClick as () => unknown)();
      }),
  };
}
const file = (id: string, more: Partial<Attached> = {}): Attached => ({
  ...attachedAs({ id, fileName: `${id}.txt`, mimeType: "text/plain", sizeBytes: 12 }),
  ...more,
});

it("#7283: the unsent words stand there whole, and Copy takes them and leaves them there", async () => {
  const { at, gone } = deleted();
  writeDraft(at, "Water the beans\n\nThen the peas");
  const shown = await screen(gone);
  expect(shown.says()).toContain(W.deleted);
  expect(shown.says()).toContain(W.unsent);
  expect(shown.words()).toBe("Water the beans\n\nThen the peas");
  await shown.press(W.copy);
  expect(copied).toEqual(["Water the beans\n\nThen the peas"]);
  expect(shown.said).toEqual([W.copied]);
  expect(readDraft(at)).toBe("Water the beans\n\nThen the peas");
  expect(shown.words()).toBe("Water the beans\n\nThen the peas");
});

it("#7283: a keyboard that was in the chat is on the line in its place, and one that is elsewhere stays", async () => {
  const { activeElement, body } = document;
  const has = (element: unknown) => Object.assign(document, { activeElement: element });
  try {
    has(document.body);
    await screen(deleted().gone);
    expect(focused).toHaveBeenCalledOnce();
    has({ tagName: "BUTTON" });
    await screen(deleted().gone);
    expect(focused).not.toHaveBeenCalled();
  } finally {
    Object.assign(document, { activeElement, body });
  }
});

it("#7283: Discard takes only what was on the screen: words and files that came since stay, and are shown", async () => {
  const { key, at, gone } = deleted();
  writeDraft(at, "Water the beans");
  keepFiles("engine:shed", key, [file("plan")]);
  const shown = await screen(gone);
  // Another window writes on in the same chat, and adds a file, with nothing told here.
  writeDraft(at, "Water the beans, then the peas");
  keepFiles("engine:shed", key, [...keptFilesOf("engine:shed", key), file("map")]);
  await shown.press(W.discard);
  expect(readDraft(at)).toBe("Water the beans, then the peas");
  expect(keptFilesOf("engine:shed", key).map(({ name }) => name)).toEqual(["map.txt"]);
  expect(shown.words()).toBe("Water the beans, then the peas");
  expect(shown.says()).not.toContain("plan.txt");
  await shown.press(W.discard);
  expect([readDraft(at), keptFilesOf("engine:shed", key), shown.words()]).toEqual(["", [], null]);
});

it("#7283: with nothing unsent, the line stands alone", async () => {
  const shown = await screen(deleted().gone);
  expect(shown.says()).toContain(W.deleted);
  expect(shown.says()).not.toContain(W.unsent);
  for (const name of [W.copy, W.discard]) expect(shown.offers(name)).toBe(false);
});

it("#7283: a passage goes along with Copy, and files are named with what to do about them", async () => {
  const { key, at, gone } = deleted();
  writeDraft(at, "Is this right?");
  const place = { gatewayId: "shed", taskKey: key };
  const reply = { at: 0, messageId: "m1", comment: "Look here" };
  addQuote(place, {
    title: "Fern",
    text: "Left: beans\nRight: peas",
    where: null,
    cut: false,
    reply,
  });
  keepFiles("engine:shed", key, [file("plan")]);
  const shown = await screen(gone);
  expect(shown.words()).toBe("> Left: beans\n> Right: peas\n\nLook here\n\nIs this right?");
  expect(shown.says()).toContain("plan.txt");
  expect(shown.says()).toContain(W.filesNote);
  focused.mockClear();
  await shown.press(W.discard);
  expect([readDraft(at), keptFilesOf("engine:shed", key), quotesAt(place)]).toEqual(["", [], []]);
  expect(shown.says()).toContain(W.deleted);
  expect(shown.says()).not.toContain("plan.txt");
  // The button went with the press, and the keyboard is on the line in its place.
  expect(focused).toHaveBeenCalledOnce();
});

it("#7283: files alone are said without Copy, which has no words to take", async () => {
  const { key, gone } = deleted();
  keepFiles("engine:shed", key, [file("plan")]);
  const shown = await screen(gone);
  expect(shown.says()).toContain(W.onlyFiles);
  expect([shown.offers(W.copy), shown.offers(W.discard)]).toEqual([false, true]);
});

it("#7283: an answer meant as a secret is let go with the file beside it, and the message set aside for it is there", async () => {
  const { key, at, gone } = deleted();
  writeWords(at, "Water the beans", { answers: null });
  writeWords(at, "stand-in-ember-thistle", { answers: "q1" });
  keepFiles("engine:shed", key, [file("plan"), file("thistle", { besideSecret: true })]);
  const shown = await screen(gone);
  expect(shown.words()).toBe("Water the beans");
  for (const secret of ["ember", "thistle"]) expect(shown.says()).not.toContain(secret);
  expect(shown.says()).toContain("plan.txt");
  await shown.press(W.copy);
  expect(copied).toEqual(["Water the beans"]);
  expect(readDraft(at)).toBe("Water the beans");
});

it("#7283: a bot that went says so, and a moved one names its computer", async () => {
  const says = async (more: Partial<GoneChat>) => (await screen(deleted(more).gone)).says();
  expect(await says({ botToo: true })).toBe(W.botDeleted("Fern"));
  expect(await says({ botToo: true, movedTo: "Potting shed" })).toBe(
    "Fern was moved to Potting shed, and this chat with it.",
  );
  expect(await says({ botToo: true, unsure: true })).toBe(W.botGone("Fern"));
});

it("#7507: whether anything is unsent follows the chat's box, also what comes back to it later", async () => {
  const { key, gone } = deleted();
  const place = { gatewayId: "shed", taskKey: key };
  const quote = (text: string) => addQuote(place, { title: "Fern", text, where: null, cut: false });
  const seen: (string | null)[] = [];
  const Reads = ({ of }: { of: GoneChat | null }) => {
    const { unsent } = useUnsent(of, lists);
    seen.push(unsent && `${nothingUnsent(unsent)} ${unsent.text}`);
    return null;
  };
  quote("Beans");
  let tree!: ReturnType<typeof create>;
  await act(() => {
    tree = create(createElement(Reads, { of: gone }));
  });
  trees.push(tree);
  // Not known before it is read, then what is there.
  expect(seen[0]).toBeNull();
  expect(seen.at(-1)).toMatch(/^false [^]*Beans/);
  await act(() => removeQuote(place, quotesAt(place)[0]!.id));
  expect(seen.at(-1)).toBe("true ");
  await act(() => void quote("Peas"));
  expect(seen.at(-1)).toMatch(/^false [^]*Peas/);
  // Of another chat, nothing of this one's is said, not for a moment.
  const before = seen.length;
  await act(() => tree.update(createElement(Reads, { of: deleted().gone })));
  expect(seen.slice(before)).toEqual([null, "true "]);
  await act(() => tree.update(createElement(Reads, { of: null })));
  expect(seen.at(-1)).toBeNull();
});

it("#7507: a chat linked in the message goes along with Copy and with Discard, one the list has no more with neither", async () => {
  const { at, gone } = deleted({ gatewayId: ENGINE });
  storage.set(`clawtrate.draft-tasks.${at}`, JSON.stringify(["ferns", "went"]));
  const shown = await screen(gone);
  const link = `[Ferns](clawtrate://thread/${ENGINE}/ferns)`;
  expect(shown.words()).toBe(link);
  await shown.press(W.copy);
  expect(copied).toEqual([link]);
  await shown.press(W.discard);
  expect(shown.words()).toBeNull();
  expect(shown.says()).not.toContain(W.unsent);
  expect(storage.get(`clawtrate.draft-tasks.${at}`)).toBe('["went"]');
});

it("#7507: files that stayed at a new bot's first chat with its words are named, and Discard takes them", async () => {
  const { key, at, gone } = deleted();
  const [standIn, scope] = [`agent:fern-${key}:main`, "engine:shed"];
  writeDraft(`${scope}|${standIn}`, "Water the beans");
  keepFiles(scope, standIn, [file("plan")]);
  // The browser has no room under the chat's own name, so its draft stays where it was begun.
  const { setItem } = globalThis.localStorage;
  globalThis.localStorage.setItem = (name, value) => {
    if (name.endsWith(at)) throw new Error("QuotaExceededError");
    setItem(name, value);
  };
  try {
    followDraft(scope, "shed", standIn, key);
  } finally {
    globalThis.localStorage.setItem = setItem;
  }
  expect(draftHome(at)).toBe(`${scope}|${standIn}`);
  const shown = await screen(gone);
  expect(shown.words()).toBe("Water the beans");
  expect(shown.says()).toContain("plan.txt");
  await shown.press(W.discard);
  expect([shown.words(), keptFilesOf(scope, standIn)]).toEqual([null, []]);
});

it("#7507: Discard leaves a chat that another window linked since, and it is shown", async () => {
  const { at, gone } = deleted({ gatewayId: ENGINE });
  writeDraftTasks(at, ["ferns"]);
  const shown = await screen(gone);
  const link = (key: string, title: string) => `[${title}](clawtrate://thread/${ENGINE}/${key})`;
  expect(shown.words()).toBe(link("ferns", "Ferns"));
  // Another window's own write, with nothing told here.
  storage.set(`clawtrate.draft-tasks.${at}`, JSON.stringify(["ferns", "moss"]));
  await shown.press(W.discard);
  expect(storage.get(`clawtrate.draft-tasks.${at}`)).toBe('["moss"]');
  expect(shown.words()).toBe(link("moss", "Moss"));
  await shown.press(W.discard);
  expect([storage.has(`clawtrate.draft-tasks.${at}`), shown.words()]).toEqual([false, null]);
});

it("#7507: Discard of a skill that storage had no room for leaves the one another window kept, and it is shown", async () => {
  const { at, gone } = deleted();
  const skill = (name: string) => ({
    ...{ kind: "skill" as const, name, insert: `/${name}`, description: null },
  });
  const kept = JSON.stringify([{ kind: "skill", name: "weed", insert: "/weed" }]);
  storage.set(`clawtrate.draft-chips.${at}`, kept);
  const { setItem } = globalThis.localStorage;
  globalThis.localStorage.setItem = () => {
    throw new Error("QuotaExceededError");
  };
  try {
    writeDraftChips(at, [skill("water")]);
    const shown = await screen(gone);
    expect(shown.words()).toContain("/water");
    expect(shown.words()).not.toContain("/weed");
    await shown.press(W.discard);
    expect(storage.get(`clawtrate.draft-chips.${at}`)).toBe(kept);
    expect(shown.words()).toContain("/weed");
    await shown.press(W.discard);
    expect([storage.has(`clawtrate.draft-chips.${at}`), shown.words()]).toEqual([false, null]);
  } finally {
    globalThis.localStorage.setItem = setItem;
  }
});

it("#7949: after deletion, Copy and Discard act on the ordinary answer apart from the message", async () => {
  const { at, gone } = deleted();
  const words = (own: string) => JSON.stringify({ answer: { picked: [], own } });
  writeDraft(at, "Water the beans");
  keepWords(at + "|q1|question", words("Before dusk"));
  keepWords(at + "|q2|question", words("Hidden answer"), true);
  const shown = await screen(gone);
  expect(shown.says()).toContain("Before dusk");
  expect(shown.says()).not.toContain("Hidden answer");
  await shown.pressAnswer(W.copy);
  expect(copied).toEqual(["Before dusk"]);
  await shown.pressAnswer(W.discard);
  expect(shown.says()).not.toContain("Before dusk");
  expect(shown.words()).toBe("Water the beans");
  await shown.press(W.copy);
  expect(copied).toEqual(["Before dusk", "Water the beans"]);
});

it("#7949: the deleted chat of someone else never offers an answer", async () => {
  const { at, gone } = deleted();
  keepWords(at + "|q1|question", JSON.stringify({ answer: { picked: [], own: "Before dusk" } }));
  const shown = await screen({ ...gone, task: { ...gone.task, cantWrite: true } });
  expect(shown.says()).not.toContain("Before dusk");
  expect(shown.offers(W.discard)).toBe(false);
});
