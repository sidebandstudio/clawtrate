// The pages put away with what is unfinished in them (#7990): how many, whose, and what is left of
// one that has to go. The frames are stand-ins that only know where they are.
import { initialState, type ClawtrateState } from "@clawtrate/core";
import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";
import { lostWords, whereLost } from "../../../apps/desktop/src/main/lost-words.ts";
import { followUnsent } from "../src/unsent-here.ts";
import { createKeptPages, MAX_PAGES_PUT_AWAY, type TypedField } from "../src/work/KeptPages.tsx";

class Box {
  isConnected = true;
  parentNode: Box | null = null;
  style = {};
  append(box: Box) {
    box.parentNode = this;
  }
  moveBefore(box: Box) {
    if (!moves) throw new Error("NotSupportedError");
    box.parentNode = this;
  }
  querySelector() {
    return { clientWidth: 600, clientHeight: 400 };
  }
  remove() {
    this.parentNode = null;
  }
  removeAttribute() {}
}
let moves = true;
vi.stubGlobal("Element", Box);
vi.stubGlobal("document", {
  createElement: () => new Box(),
  addEventListener: () => {},
  removeEventListener: () => {},
});
afterAll(() => vi.unstubAllGlobals());

const placeOf = (task: string, over: { home?: string; engine?: string; pairing?: string } = {}) =>
  JSON.stringify([
    ...[over.home ?? "here", over.engine ?? "e1", over.pairing ?? "p1"],
    ...[task, "file", "garden"],
  ]);
const now = (connection: object = {}, more: object = {}) =>
  ({
    botHomeId: "here",
    botHomes: [
      { id: "here", gatewayId: "e1" },
      { id: "studio", gatewayId: "e2" },
    ],
    apps: [{ id: "garden", botId: "otto" }],
    ...more,
    connection: {
      ...initialState.connection,
      ...{ status: "connected", gatewayId: "e1", pairingId: "p1" },
      ...connection,
    },
  }) as unknown as ClawtrateState;

let lot: Box;
let slot: HTMLElement;
let store: ReturnType<typeof createKeptPages>;
beforeEach(() => {
  moves = true;
  lot = new Box();
  slot = new Box() as unknown as HTMLElement;
  store = createKeptPages(() => lot as unknown as HTMLElement);
  store.follow(now());
});
const props = { source: "", title: "Garden", onClose() {}, onHeight() {} };
// The words waiting are counted for the whole window: a test leaves none for the next.
afterEach(() => {
  for (const page of store.pages()) store.forget(page.place);
  store.follow(now({}, { botHomes: [] }));
});
const open = (place: string, version = "1", more: object = {}) =>
  store.attach(slot, place, version, null, { ...props, ...more });
function type(place: string, words: string, version = "1", more: object = {}) {
  const page = open(place, version, more);
  store.typed(page, [["Idea", words, false]]);
  store.edited(page, true);
  return page;
}
const words = (place: string) => store.left(place)?.map((field: TypedField) => field[1]);

it("#7990: only a page with something unfinished is put away, and the same one comes back", () => {
  store.detach(open(placeOf("t1")));
  expect(store.pages()).toEqual([]);
  const page = type(placeOf("t1"), "beans");
  store.detach(page);
  expect(page.host.parentNode).toBe(lot);
  expect(page.view.drawn).toBe(false);
  expect(page.host.style).toEqual({ width: "600px", height: "400px" });
  const edited = vi.fn();
  expect(open(placeOf("t1"), "1", { onEdited: edited })).toBe(page);
  expect(page.host.parentNode).toBe(slot);
  store.edited(page, true);
  expect(edited).toHaveBeenCalledWith(true);
});

it("#7990: past the most pages the one left longest ago goes, and what was typed in it stays", () => {
  const places = Array.from({ length: MAX_PAGES_PUT_AWAY + 2 }, (_, n) => placeOf(`t${n}`));
  places.forEach((place, n) => {
    const page = type(place, `words ${n}`);
    // More than its frame can tell: it isn't the one to go.
    if (n === 0) store.typed(page, null);
    store.detach(page);
  });
  expect(store.pages()).toHaveLength(MAX_PAGES_PUT_AWAY);
  expect(places.filter((place) => !store.waiting(place))).toEqual([places[1], places[2]]);
  expect(words(places[1]!)).toEqual(["words 1"]);
  store.dismiss(places[1]!);
  expect(words(places[1]!)).toBeUndefined();
});

it("#7990: a new version, or a browser that can't move the frame, leaves the words to copy", () => {
  store.detach(type(placeOf("t1"), "beans"));
  open(placeOf("t1"), "2");
  expect(words(placeOf("t1"))).toEqual(["beans"]);
  moves = false;
  store.detach(type(placeOf("t2"), "peas"));
  expect(store.waiting(placeOf("t2"))).toBeUndefined();
  expect(words(placeOf("t2"))).toEqual(["peas"]);
});

it("#7990: words the page keeps itself aren't given back twice, and a page that stops gives its own", () => {
  const app = { values: () => [["draft", JSON.stringify({ idea: 'the "big" bed' })]] };
  store.detach(type(placeOf("t1"), 'the "big" bed', "1", { app }));
  open(placeOf("t1"), "2");
  expect(words(placeOf("t1"))).toBeUndefined();
  const page = type(placeOf("t2"), "peas");
  store.detach(page);
  store.edited(page, false);
  expect(words(placeOf("t2"))).toEqual(["peas"]);
});

it.each<[string, TypedField[]]>([
  ["short words that are part of another value", [["Food", "20", false]]],
  ["a choice beside a stored one", [["Paid by", "Card", true]]],
  [
    "every field, once one of them isn't stored",
    [
      ["Rent", "1200", false],
      ["Trips", "2", false],
    ],
  ],
])("#7990: a page that stores some of its fields leaves %s", (_, typed) => {
  const app = { values: () => [["budget", JSON.stringify({ rent: "1200", theme: "dark" })]] };
  const page = open(placeOf("t1"), "1", { app });
  store.typed(page, typed);
  store.edited(page, true);
  store.detach(page);
  open(placeOf("t1"), "2");
  expect(store.left(placeOf("t1"))).toEqual(typed);
});

it.each<[string, string[][], TypedField[], boolean]>([
  ["a switch the page stored since", [["deposit", "on"]], [["Deposit", "On", true]], false],
  [
    "a second switch it didn't store",
    [["deposit", "on"]],
    [
      ["Deposit", "On", true],
      ["Rain", "On", true],
    ],
    true,
  ],
  ["a switch like one stored before", [["music", "on"]], [["Rain", "On", true]], true],
  ["words like some stored before", [["music", "on"]], [["Note", "on", false]], true],
])("#7990: the list and %s", (_, stored, typed, listed) => {
  let values = [["music", "on"]];
  const page = open(placeOf("t1"), "1", { app: { values: () => values } });
  store.typed(page, []);
  values = [["music", "on"], ...stored];
  store.typed(page, typed);
  store.edited(page, true);
  store.detach(page);
  open(placeOf("t1"), "2");
  expect(store.left(placeOf("t1"))).toEqual(listed ? typed : undefined);
});

it("#8196: a page tells its place whether a new start drops what was typed, also as it comes back", () => {
  const onTyped = vi.fn();
  const page = open(placeOf("t1"), "1", { onTyped });
  const rain: TypedField[] = [["Rain", "On", true]];
  store.typed(page, rain, rain);
  expect(onTyped).toHaveBeenLastCalledWith(rain, rain);
  store.edited(page, true);
  store.detach(page);
  const back = vi.fn();
  expect(open(placeOf("t1"), "1", { onTyped: back })).toBe(page);
  expect(back).toHaveBeenLastCalledWith(rain, rain);
  store.typed(page, []);
  expect(back).toHaveBeenLastCalledWith([], []);
  expect(onTyped).toHaveBeenCalledTimes(1);
});

it("#7990: saved out of sight, or given up, a page leaves nothing", () => {
  const page = type(placeOf("t1"), "beans");
  store.detach(page);
  store.typed(page, []);
  store.edited(page, false);
  const other = type(placeOf("t2"), "peas");
  store.forget(placeOf("t2"));
  store.detach(other);
  expect(store.pages()).toEqual([]);
  expect([words(placeOf("t1")), words(placeOf("t2"))]).toEqual([undefined, undefined]);
});

it.each<[string, ClawtrateState, boolean]>([
  ["the connection drops", now({ status: "reconnecting", gatewayId: null }), true],
  ["the welcome has no pairing yet", now({ pairingId: undefined }), true],
  ["another computer is used", now({ gatewayId: "e2" }, { botHomeId: "studio" }), true],
  ["the engine has no apps to list", now({}, { apps: undefined }), true],
  ["it was paired again", now({ pairingId: "p2" }), false],
  ["another engine is there", now({ gatewayId: "e3" }, { botHomes: undefined }), false],
  ["the app was removed", now({}, { apps: [] }), false],
  ["the computer was removed", now({}, { botHomes: [] }), false],
])("#7990: a page put away, once %s", (_, state, stays) => {
  store.detach(type(placeOf("t1"), "beans"));
  store.detach(type(placeOf("t2"), "peas"));
  open(placeOf("t2"), "2");
  store.follow(state);
  expect(!!store.waiting(placeOf("t1"))).toBe(stays);
  expect(words(placeOf("t2"))).toEqual(stays ? ["peas"] : undefined);
});

it("#7990: the same chat and file on another computer or pairing get none of it", () => {
  const page = type(placeOf("t1"), "beans");
  store.detach(page);
  expect(open(placeOf("t1", { home: "studio", engine: "e2" }))).not.toBe(page);
  expect(open(placeOf("t1", { pairing: "p2" }))).not.toBe(page);
  expect(store.waiting(placeOf("t1"))).toBe(page);
});

it("#7990: what was typed in a page saved as an app is listed in the app's card", () => {
  const card = placeOf("t1");
  const was = JSON.stringify([...JSON.parse(card).slice(0, 5), null]);
  store.detach(type(was, "beans"));
  open(card);
  expect(words(card)).toEqual(["beans"]);
  expect(store.waiting(was)).toBeUndefined();
});

it("#7990: a quit doesn't ask about words a page kept as an app has stored", () => {
  let lost: readonly string[] = [];
  const stop = followUnsent((_unsent, keys) => void (lost = keys));
  let values: string[][] = [];
  const page = open(placeOf("t1"), "1", { app: { keepsValues: true, values: () => values } });
  store.typed(page, []);
  store.typed(page, [["Note", "beans", false]]);
  expect(lost).toHaveLength(1);
  values = [["note", "beans"]];
  store.typed(page, [["Note", "beans", false]]);
  expect(lost).toEqual([]);
  stop();
});

it("#7990: a quit asks about what was typed, shown, put away or left, and says in which chat", () => {
  const state = {
    connection: { ...initialState.connection, gatewayId: "e1" },
    bots: [{ id: "otto", name: "Otto" }],
    tasksByBot: { otto: [{ key: "t1", title: "Garden plan" }] },
  } as unknown as ClawtrateState;
  let lost: readonly string[] = [];
  const stop = followUnsent((_unsent, keys) => void (lost = keys));
  const page = type(placeOf("t1"), "beans");
  const where = () => whereLost(lostWords(lost, state));
  expect(where()).toBe("They're in Otto's task “Garden plan”.");
  store.detach(page);
  expect(lost).toHaveLength(1);
  open(placeOf("t1"), "2");
  expect(lost).toHaveLength(1);
  store.dismiss(placeOf("t1"));
  expect(lost).toEqual([]);
  // A switch turned on is no words.
  store.typed(open(placeOf("t1"), "2"), [["Rain", "On", true]]);
  expect(lost).toEqual([]);
  stop();
});

it("#7993: a refused entry warns once through a reset and a changed page", () => {
  const place = placeOf("t1");
  const app = JSON.stringify(["here", "e1", "p1", "", "", "garden"]);
  let count = 0;
  const stop = followUnsent((_, lost, entries) => {
    count = lost.length + entries;
  });
  const page = type(place, "beans");
  const fields = page.typed!;
  store.entry(app, fields)("Too many entries are waiting to be saved.");
  expect(count).toBe(1);
  store.typed(page, []);
  store.edited(page, false);
  store.detach(page);
  expect(count).toBe(1);
  open(place, "2", { app: { values: () => [["note", "newer"]] } });
  expect(store.refused(app)?.[0]?.fields).toEqual(fields);
  for (const other of ["here", "e1", "p1", "garden"])
    expect(store.refused(app.replace(other, "different"))).toBeUndefined();
  store.entry(app, [["Choice", "beans", true]])(undefined);
  expect(count).toBe(1);
  store.entry(app, [["Idea", "peas", false]])(undefined);
  expect(count).toBe(1);
  store.entry(app, fields)(undefined);
  expect(count).toBe(0);
  expect(store.refused(app)).toBeUndefined();
  store.entry(app, fields)("Not saved.");
  store.follow(now({ pairingId: "p2" }));
  expect(store.refused(app)).toBeUndefined();
  expect(count).toBe(0);
  stop();
});

it("#7993: copies survive another refusal, and a late success only clears its own copy", () => {
  const app = JSON.stringify(["here", "e1", "p1", "", "", "garden"]);
  const first: TypedField[] = [["Idea", "beans", false]];
  const next: TypedField[] = [["Code", "peas", false, true]];
  store.entry(app, first)("Not saved.");
  const answer = store.entry(app, first);
  store.entry(app, next)("Not saved.");
  answer(undefined);
  expect(store.refused(app)?.[0]?.fields).toEqual(next);
  store.dismiss(app);
  expect(store.refused(app)).toBeUndefined();
});

const garden = JSON.stringify(["here", "e1", "p1", "", "", "garden"]);
const inApps = (place: string) =>
  store.attach(slot, place, "1", store.about(place), { ...props, fills: true }, true);

it("#7947: a form opened in Apps is the one from the chat, and the chat has it back", () => {
  const page = type(placeOf("t1"), "beans");
  // Not before its chat lets go of it, and only once the person opened the app from there.
  expect(store.hand(placeOf("t1"))).toBe(true);
  expect(store.handed(garden)).toBeUndefined();
  store.detach(page);
  expect(store.handed(garden)).toBe(placeOf("t1"));
  expect(inApps(placeOf("t1"))).toBe(page);
  expect(store.handed(garden)).toBe(placeOf("t1"));
  store.typed(page, [["Idea", "beans and peas", false]]);
  store.detach(page);
  expect(open(placeOf("t1"))).toBe(page);
  expect(page.view.props.fills).toBeUndefined();
  expect(page.typed).toEqual([["Idea", "beans and peas", false]]);
  expect(store.handed(garden)).toBeUndefined();
  expect(words(placeOf("t1"))).toBeUndefined();
});

it("#7947: a form Apps wasn't opened from stays with its chat", () => {
  store.detach(type(placeOf("t1"), "beans"));
  expect(store.handed(garden)).toBeUndefined();
  // Nothing is unfinished in this one, so nothing goes along.
  const page = open(placeOf("t2"));
  expect(store.hand(placeOf("t2"))).toBe(true);
  store.detach(page);
  expect(store.handed(garden)).toBeUndefined();
});

it("#7947: other unfinished words in Apps keep the chat's form in the chat", () => {
  const done = store.holdOwn(garden);
  const page = type(placeOf("t1"), "beans");
  expect(store.hand(placeOf("t1"))).toBe(false);
  store.detach(page);
  expect(store.handed(garden)).toBeUndefined();
  expect(open(placeOf("t1"))).toBe(page);
  done();
  expect(store.hand(placeOf("t1"))).toBe(true);
  store.detach(page);
  // Another chat's form for the same app is as unfinished as one begun in Apps.
  const other = type(placeOf("t2"), "peas");
  expect(store.hand(placeOf("t2"))).toBe(false);
  store.detach(other);
  expect(store.handed(garden)).toBe(placeOf("t1"));
});

it("#7947: a form saved in Apps goes once it is out of view, and one started over there stays there", () => {
  const page = type(placeOf("t1"), "beans");
  store.hand(placeOf("t1"));
  store.detach(page);
  inApps(placeOf("t1"));
  store.forget(placeOf("t1"));
  store.detach(page);
  expect(store.pages()).toEqual([]);
  const again = inApps(placeOf("t1"));
  expect(store.handed(garden)).toBe(placeOf("t1"));
  store.typed(again, []);
  store.edited(again, false);
  expect(store.handed(garden)).toBe(placeOf("t1"));
  store.detach(again);
  expect(store.handed(garden)).toBeUndefined();
  expect(words(placeOf("t1"))).toBeUndefined();
});

const note = (words: string): TypedField[] => [["Note", words, false]];

it("#7993: editing one form replaces its copy and a late save leaves its next refusal alone", () => {
  const frame = Symbol();
  const submit = (words: string, form = 1) => store.entry(garden, note(words), { frame, form });
  let count = 0;
  const stop = followUnsent((_, _lost, entries) => {
    count = entries;
  });
  submit("pea")("First");
  const late = submit("peas");
  submit("pease")("Second");
  submit("pease pudding")("Third");
  late(undefined);
  expect(count).toBe(1);
  expect(store.refused(garden)?.[0]?.fields).toEqual(note("pease pudding"));
  submit("peas")(undefined);
  expect(count).toBe(0);
  submit("same")("First");
  submit("same", 2)("Second");
  expect(count).toBe(2);
  submit("same", 3)(undefined);
  expect(count).toBe(2);
  stop();
});

it("#7993: a note the app prefixes on each edit counts once until the next edit", () => {
  const page = type(placeOf("t1"), "peas");
  let count = 0;
  const stop = followUnsent((_, lost, entries) => {
    count = lost.length + entries;
  });
  store.entry(
    garden,
    [["", "Plan: peas", false, true]],
    { frame: Symbol(), form: 1 },
    page.typed![0],
  )("Full");
  expect(count).toBe(1);
  store.typed(page, note("newer"));
  expect(count).toBe(2);
  stop();
});

it("#7993: a trimmed save matches a copy across designs regardless of a choice, never by the choice alone", () => {
  store.entry(garden, [...note("beans "), ["Area", "Legs", true]])("Full");
  store.entry(garden, [["Area", "Legs", true]])(undefined);
  expect(store.refused(garden)).toHaveLength(1);
  store.entry(garden, [...note("beans"), ["Area", "legs", true]])(undefined);
  expect(store.refused(garden)).toBeUndefined();
});

it("#7993: the copy limit keeps the oldest and newest entries whole and says it is full", () => {
  for (let i = 0; i < 200; i++) store.entry(garden, note(String(i)))("Full");
  expect(store.full(garden)).toBe(true);
  store.entry(garden, note("one too many"))("Full");
  expect(store.refused(garden)?.[0]?.fields).toEqual(note("0"));
  expect(store.refused(garden)).toHaveLength(200);
  expect(store.refused(garden)?.at(-1)?.fields).toEqual(note("199"));
  expect(store.full(garden)).toBe(true);
  store.dismiss(garden);
  expect(store.full(garden)).toBe(false);
  const last = "x".repeat(999996);
  store.entry(garden, note(last))("Long");
  expect(store.full(garden)).toBe(true);
  store.dismiss(garden);
  const big = "x".repeat(600000);
  store.entry(garden, note(big))("Long");
  store.entry(garden, note(big + "!"))("Long");
  expect(store.refused(garden)).toHaveLength(1);
  expect(store.refused(garden)?.[0]?.fields).toEqual(note(big));
  expect(store.full(garden)).toBe(true);
});

it("#7993: deleting the bot leaves the copy with its saved app until the app is removed", () => {
  store.entry(garden, note("before"))("Full");
  store.follow(now({}, { apps: [{ id: "garden", botId: "", saved: true }] }));
  expect(store.refused(garden)?.[0]?.fields).toEqual(note("before"));
  store.follow(now({}, { apps: [] }));
  expect(store.refused(garden)).toBeUndefined();
});
