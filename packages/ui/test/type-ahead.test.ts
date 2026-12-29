// First letters in the app's menus: which row they go to, and a menu and a closed field that take them.
import { createElement } from "react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { Select } from "../src/bots/parts.tsx";
import { Menu, type MenuEntry } from "../src/Menu.tsx";
import { typedOn, typedRow } from "../src/type-ahead.ts";
import { act, create, type Renderer } from "./rail-harness.ts";

const JOBS = ["Write my own", "Inbox triage", "Meeting prep", "Research", "Éclairs", "Reading"];
const row = (from: number, text: string) => JOBS[typedRow(JOBS, from, text)];

describe("the row first letters go to", () => {
  it("#5148: a letter goes to the next row it starts, and round again", () => {
    expect(row(0, "r")).toBe("Research");
    expect(row(3, "rr")).toBe("Reading");
    expect(row(5, "rrr")).toBe("Research");
    // The only row it fits keeps the keyboard.
    expect(row(1, "i")).toBe("Inbox triage");
  });

  it("#5148: letters typed on are one word, which stays on a row it still fits", () => {
    expect(row(3, "re")).toBe("Research");
    expect(row(3, "rea")).toBe("Reading");
    expect(row(0, "write m")).toBe("Write my own");
  });

  it("#5148: case and accents don't matter, and letters no row starts with go nowhere", () => {
    expect(row(0, "E")).toBe("Éclairs");
    expect(row(0, "é")).toBe("Éclairs");
    expect(typedRow(JOBS, 2, "x")).toBe(-1);
    expect(typedRow([], -1, "x")).toBe(-1);
    // An accent typed alone is no word.
    expect(typedRow(JOBS, 2, "\u0301")).toBe(-1);
  });

  it("#5148: a name with an emoji first is found by its first letter", () => {
    const reactions = ["👍 Thumbs up", "❤️ Heart", "🎉 Tada", "👀 Eyes"];
    expect(typedRow(reactions, 0, "h")).toBe(1);
    expect(typedRow(reactions, 0, "t")).toBe(2);
    expect(typedRow(reactions, 0, "thumbs u")).toBe(0);
  });

  it("#5148: a pause starts a new word, and a space is part of a word but never its start", () => {
    const first = typedOn(null, "m", 100);
    expect(typedOn(first, "y", 900)).toEqual({ text: "my", at: 900 });
    expect(typedOn(first, " ", 900)).toEqual({ text: "m ", at: 900 });
    expect(typedOn(first, "y", 5000)).toEqual({ text: "y", at: 5000 });
    expect(typedOn(first, " ", 5000)).toBeNull();
    expect(typedOn(null, " ", 100)).toBeNull();
  });
});

type Row = { getAttribute(name: string): string | null; textContent: string; focus(): void };
let focused: Row | null = null;
/** The menu's rows as the page has them, for a tree drawn without one. */
const page = (labels: string[], checked: string | null = null) => {
  const rows = labels.map((label): Row => {
    const each: Row = {
      getAttribute: (name) => (name === "aria-checked" && label === checked ? "true" : null),
      textContent: label,
      focus: () => void (focused = each),
    };
    return each;
  });
  const menu = {
    querySelectorAll: () => rows,
    querySelector: (selector: string) =>
      selector === ".menu-item"
        ? rows[0]
        : (rows.find((each) => each.getAttribute("aria-checked")) ?? null),
    contains: () => true,
    matches: () => false,
    style: {},
    getBoundingClientRect: () => ({ top: 0, height: 0 }),
  };
  return { createNodeMock: (element: { type: string }) => (element.type === "ul" ? menu : null) };
};

beforeAll(() => {
  vi.stubGlobal("innerHeight", 900);
  vi.stubGlobal("innerWidth", 1440);
  vi.stubGlobal("document", {
    get activeElement() {
      return focused;
    },
    addEventListener: () => {},
    removeEventListener: () => {},
  });
});

const key = (key: string, timeStamp: number, held: object = {}) => {
  const event = {
    ...{ key, timeStamp, metaKey: false, ctrlKey: false, altKey: false, ...held },
    ...{ taken: false, preventDefault: () => void (event.taken = true), stopPropagation() {} },
  };
  return event;
};

describe("first letters in a menu", () => {
  it("#5148: a menu goes to the row typed, keeps a space inside a word from choosing, and leaves a row's own key and a command alone", async () => {
    let tree: Renderer;
    const entries: MenuEntry[] = [
      { kind: "item", label: "Rename", hint: "F2", onSelect: () => {} },
      { kind: "item", label: "Move to…", onSelect: () => {} },
      { kind: "item", label: "Mark as unread", onSelect: () => {} },
    ];
    await act(() => {
      tree = create(
        createElement(Menu, { label: "Garden plan", entries, onClose: () => {} }),
        page(["RenameF2", "Move to…", "Mark as unread"]),
      );
    });
    const press = (...pressed: Parameters<typeof key>) => {
      const event = key(...pressed);
      const list = tree.root.findAll((node) => node.type === "ul")[0]!;
      (list.props.onKeyDown as (event: object) => void)(event);
      return [event.taken, focused?.textContent];
    };
    expect(focused?.textContent).toBe("RenameF2");
    expect(press("m", 100)).toEqual([true, "Move to…"]);
    expect(press("a", 200)).toEqual([true, "Mark as unread"]);
    expect(press("r", 300)).toEqual([true, "Mark as unread"]);
    expect(press("k", 400)).toEqual([true, "Mark as unread"]);
    expect(press(" ", 500)).toEqual([true, "Mark as unread"]);
    // After a pause a space chooses the row again, and other keys were never letters.
    expect(press(" ", 9000)).toEqual([false, "Mark as unread"]);
    expect(press("F2", 9100)).toEqual([false, "Mark as unread"]);
    expect(press("r", 9200, { metaKey: true })).toEqual([false, "Mark as unread"]);
    // An arrow ends the word: "r" after it looks for "r".
    expect(press("m", 9300)).toEqual([true, "Move to…"]);
    expect(press("ArrowDown", 9400)).toEqual([true, "Mark as unread"]);
    expect(press("r", 9500)).toEqual([true, "RenameF2"]);
    // A space straight after letters no row starts with, or a row's name doesn't go on with it,
    // chooses the row.
    expect(press("x", 20000)).toEqual([true, "RenameF2"]);
    expect(press(" ", 20100)).toEqual([false, "RenameF2"]);
    expect(press("m", 30000)).toEqual([true, "Move to…"]);
    expect(press(" ", 30100)).toEqual([false, "Move to…"]);
    await act(() => tree.unmount());
  });

  it("#5148: a letter or Arrow Up on a closed field opens its list, on the row typed or the one chosen", async () => {
    let tree: Renderer;
    const chosen: string[] = [];
    await act(() => {
      tree = create(
        createElement(Select, {
          label: "Choose a job",
          labelShown: false,
          value: "Inbox triage",
          choices: JOBS.map((label) => ({ value: label, label })),
          onChoose: (value: string) => chosen.push(value),
        }),
        page(JOBS, "Inbox triage"),
      );
    });
    const field = () =>
      tree.root.findAll(
        (node) => node.type === "button" && node.props["aria-haspopup"] === "menu",
      )[0]!.props;
    const element = {
      getBoundingClientRect: () => ({ top: 100, bottom: 130, left: 40, width: 120 }),
      closest: () => null,
      focus: () => {},
    };
    const press = async (...pressed: Parameters<typeof key>) => {
      const event = Object.assign(key(...pressed), { currentTarget: element });
      await act(() => (field().onKeyDown as (event: object) => void)(event));
      return event.taken;
    };
    // Space and Enter are the button's own.
    expect(await press(" ", 100)).toBe(false);
    expect(field()["aria-expanded"]).toBe(false);
    expect(await press("ArrowUp", 200)).toBe(true);
    expect(field()["aria-expanded"]).toBe(true);
    expect(focused?.textContent).toBe("Inbox triage");
    await act(() => (field().onClick as (event: object) => void)({ currentTarget: element }));
    expect(field()["aria-expanded"]).toBe(false);
    expect(await press("r", 300)).toBe(true);
    expect(field()["aria-expanded"]).toBe(true);
    expect(focused?.textContent).toBe("Research");
    expect(chosen).toEqual([]);
    await act(() => tree.unmount());
  });

  it("#5159: a choice that can't be made is reached by its letter, is announced as unavailable with why, and isn't chosen", async () => {
    let tree: Renderer;
    const chosen: string[] = [];
    await act(() => {
      tree = create(
        createElement(Select, {
          label: "Account",
          value: "desk",
          choices: [
            { value: "desk", label: "desk@example.com" },
            { value: "club", label: "club@example.com", disabled: true, note: "Sign in again" },
          ],
          onChoose: (value: string) => chosen.push(value),
        }),
        page(["desk@example.com", "club@example.com"], "desk@example.com"),
      );
    });
    const field = () =>
      tree.root.findAll(
        (node) => node.type === "button" && node.props["aria-haspopup"] === "menu",
      )[0]!.props;
    const element = {
      getBoundingClientRect: () => ({ top: 100, bottom: 130, left: 40, width: 120 }),
      closest: () => null,
      focus: () => {},
    };
    const event = Object.assign(key("c", 100), { currentTarget: element });
    await act(() => (field().onKeyDown as (event: object) => void)(event));
    expect(focused?.textContent).toBe("club@example.com");
    const club = tree!.root.findAll(
      (node) => node.type === "button" && node.props["aria-label"] === "club@example.com",
    )[0]!.props;
    expect(club).toMatchObject({ "aria-disabled": true, "aria-description": "Sign in again" });
    await act(() => (club.onClick as (() => void) | undefined)?.());
    expect(chosen).toEqual([]);
    expect(field()["aria-expanded"]).toBe(true);
    await act(() => tree.unmount());
  });
});
