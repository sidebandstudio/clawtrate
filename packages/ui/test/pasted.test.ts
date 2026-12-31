// What a paste brings when the clipboard holds files (#7026): each case is a clipboard as a program
// leaves it, by its files and its plain text.
import { initialState, type ClawtrateBridge, type ClawtrateState } from "@clawtrate/core";
import { createElement, type ComponentProps } from "react";
import { expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { Composer } from "../src/Composer.tsx";
import { pastedFrom } from "../src/pasted.ts";
import { ThreadLinksContext } from "../src/ThreadLink.tsx";
import { act, create, setUpRailWorld, textOf } from "./rail-harness.ts";

setUpRailWorld();

const TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  pdf: "application/pdf",
};
const file = (name: string) =>
  new File(["held"], name, { type: TYPES[name.split(".").at(-1)!] ?? "" });
/** A clipboard with these files and this plain text. */
const clipboard = (names: string[], text = "") => ({
  files: names.map(file) as unknown as FileList,
  getData: (type: string) => (type === "text/plain" ? text : ""),
});

it.each<[string, string[], string, string[], boolean]>([
  // The clipboard, its files and its text; the files added, and whether the text is pasted.
  ["text alone", [], "Water the beds", [], true],
  ["a spreadsheet's cells and their picture", ["image.png"], "Beds\t12\nPots\t30", [], true],
  ["one cell and its picture", ["image.png"], "12", [], true],
  ["words of a slide and their picture", ["image.jpg"], "Our garden", [], true],
  ["a screenshot", ["image.png"], "", ["image.png"], false],
  ["a web page's picture, only HTML around it", ["image.png"], "", ["image.png"], false],
  ["empty cells and their picture", ["image.png"], "\t\n\t", ["image.png"], false],
  ["a note's picture, its placeholder as text", ["image.png"], "\uFFFC\n", ["image.png"], false],
  ["a file copied in Finder", ["plan.pdf"], "plan.pdf", ["plan.pdf"], false],
  ["a picture file copied in Finder", ["beds.png"], "beds.png", ["beds.png"], false],
  ["a file whose ending Finder hides", ["plan.pdf"], "plan", ["plan.pdf"], false],
  ["a file with a slash in its name", ["May:June.pdf"], "May/June.pdf", ["May:June.pdf"], false],
  ["a name with an accent in two parts", ["Café.pdf"], "Cafe\u0301.pdf", ["Café.pdf"], false],
  ["several files", ["a.png", "b.pdf"], "a.png\rb.pdf", ["a.png", "b.pdf"], false],
  ["files with their folders", ["a.png", "b.pdf"], "/x/a.png\n/x/b.pdf", ["a.png", "b.pdf"], false],
  // The clipboard doesn't tell: both arrive.
  ["a file and other words", ["plan.pdf"], "See the plan", ["plan.pdf"], true],
  ["a named picture and other words", ["beds.png"], "In May", ["beds.png"], true],
  ["files, their names and a line more", ["a.pdf"], "a.pdf\nfor May", ["a.pdf"], true],
  ["a picture and its web address", ["image.png"], "https://x.test/a", ["image.png"], true],
  ["a picture and its own name", ["image.png"], "image.png", ["image.png"], true],
])("#7026: %s", (_, names, text, added, pasted) => {
  const from = pastedFrom(clipboard(names, text));
  expect(from.files.map(({ name }) => name)).toEqual(added);
  expect(from.text).toBe(pasted);
});

it("#7406: a note's embedded picture comes with its words, while a copied table stays text", () => {
  const note = pastedFrom(clipboard(["image.png"], "Check this line\n\uFFFC"));
  expect(note.text).toBe(true);
  expect(note.files.map((each) => each.name)).toEqual(["image.png"]);
  expect(pastedFrom(clipboard(["image.png"], "Beds\t12\nPots\t30"))).toEqual({
    files: [],
    text: true,
  });
});

it("#7026: the message box leaves copied cells to the browser's paste, and adds a copied file itself", async () => {
  vi.stubGlobal("requestAnimationFrame", () => 1);
  vi.stubGlobal("cancelAnimationFrame", () => {});
  const none = () => {};
  const connection = { ...initialState.connection, status: "connected", engine: true };
  const state = { ...initialState, connection } as unknown as ClawtrateState;
  const bridge = {
    ...{ getState: () => state, subscribe: () => none, info: { kind: "desktop" } },
    ...{ invoke: async () => [], send: async () => ({}), attach: () => new Promise(none) },
  } as unknown as ClawtrateBridge;
  let tree!: ReturnType<typeof create>;
  await act(
    () =>
      void (tree = create(
        createElement(BridgeProvider, {
          bridge,
          children: createElement(ThreadLinksContext, {
            value: { engine: true, gatewayId: null, tasks: [], bot: none } as never,
            children: createElement(Composer, {
              ...{ bot: { id: "ada", name: "Ada" }, gateway: "engine:pasted", gatewayId: null },
              ...{ taskKey: "t1", connected: true, canAnswer: true, notesHost: {}, notices: [] },
              ...{ focusRef: { current: null }, limits: null, onReview: none, onNotice: none },
              ...{ onAnnounce: none, onDismissNotice: none, onClearNotices: none },
            } as unknown as ComponentProps<typeof Composer>),
          }),
        }),
      )),
  );
  /** Pastes, and says whether the browser's own paste was stopped. */
  const paste = async (clipboardData: ReturnType<typeof clipboard>) => {
    const [field] = tree.root.findAllByProps({ "data-testid": "composer-input" });
    const preventDefault = vi.fn();
    const { onPaste } = field!.props as unknown as { onPaste(event: unknown): void };
    await act(() => onPaste({ clipboardData, preventDefault }));
    return preventDefault.mock.calls.length > 0;
  };
  const chips = () =>
    tree.root.findAll(({ type, props }) => type === "li" && props.className === "chip").map(textOf);

  expect(await paste(clipboard(["image.png"], "Beds\t12\nPots\t30"))).toBe(false);
  expect(chips()).toEqual([]);
  expect(await paste(clipboard(["plan.pdf"], "plan.pdf"))).toBe(true);
  expect(chips()).toEqual([expect.stringContaining("plan.pdf")]);
  await act(() => tree.unmount());
  vi.unstubAllGlobals();
});
