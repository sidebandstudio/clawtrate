// A Copy says what its press came to (`CopySaid`, in `copied.tsx`), beside its button and to a
// screen reader. Mounted: a copy that didn't land, with its text on the screen and without. Then
// every Copy in the app's source: each uses `CopySaid`, or is listed with the words it has itself.
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

// The renderer the phone app's tests use, taken from where it is installed.
type Instance = {
  props: Record<string, unknown>;
  children: (Instance | string)[];
  findAll(test: (each: Instance) => boolean): Instance[];
};
type Renderer = { root: Instance; unmount(): void };
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(
    element: unknown,
    options: { createNodeMock: (element: { type: unknown }) => unknown },
  ): Renderer;
  act(work: () => Promise<void> | void): Promise<void>;
};

/** What the next copies give back, in turn. */
const results: string[] = [];
const selected: unknown[] = [];
vi.mock("../src/clipboard.ts", () => ({
  copyText: async () => results.shift(),
  selectContents: (element: unknown) => selected.push(element),
}));
const { CopySaid, useCopied } = await import("../src/copied.tsx");
const { Code } = await import("../src/setup/FirstRun.tsx");

let tree: Renderer | null = null;
const mount = (element: unknown) =>
  act(() => {
    tree = create(element, { createNodeMock: ({ type }) => type });
  });
afterEach(async () => {
  await act(() => tree?.unmount());
  tree = null;
  results.length = 0;
  selected.length = 0;
});
const press = async (result: "copied" | "manual") => {
  results.push(result);
  const [button] = tree!.root.findAll((each) => each.props.type === "button");
  await act(async () => (button!.props.onClick as () => void)());
};
/** The line beside the button: its words, and whether they show or are only heard. */
const line = () => {
  const [found] = tree!.root.findAll((each) => each.props["aria-live"] === "polite");
  return { words: found!.children.join(""), shows: found!.props.className === "copy-said" };
};

describe("a copy that didn't land", () => {
  it("#9272: says so beside the button, selects the text on the screen, and says it on each press", async () => {
    await mount(createElement(Code, { line: "npm install -g example" }));
    expect(line()).toEqual({ words: "", shows: false });
    await press("manual");
    const first = line();
    expect(first).toEqual({ words: "Couldn't copy. The text is selected.", shows: true });
    expect(selected).toEqual(["code"]);
    // A live region says words again only when they change.
    await press("manual");
    expect(line().words).not.toBe(first.words);
    expect(line().words.trim()).toBe(first.words);
    expect(line().shows).toBe(true);
    // One that lands takes the sentence away, and is heard each time.
    await press("copied");
    expect(line()).toEqual({ words: "Copied.", shows: false });
    await press("copied");
    expect(line()).toEqual({ words: "Copied.\u00a0", shows: false });
  });

  it("#9272: says only that it couldn't copy where the text isn't on the screen", async () => {
    const Hidden = () => {
      const { said, copy } = useCopied();
      return createElement(
        "div",
        null,
        createElement("button", { type: "button", onClick: () => void copy("a link") }),
        createElement(CopySaid, { said }),
      );
    };
    await mount(createElement(Hidden));
    await press("manual");
    expect(line()).toEqual({ words: "Couldn't copy.", shows: true });
    expect(selected).toEqual([]);
  });
});

/**
 * The Copies that say it in words of their own: how many a file has, and what it says when one
 * didn't land. A new Copy uses `CopySaid` and needs no line here.
 */
const OWN_WORDS: Record<string, [count: number, words: string]> = {
  "ConnectScreen.tsx": [1, "`Selected. Press ${shortcut} to copy.`"],
  "DeletedChat.tsx": [1, "W.notCopied"],
  "GetHelp.tsx": [1, "The report is selected. Copy it with your keyboard."],
  "LiveTurn.tsx": [1, "Couldn't copy. The text is selected."],
  "Messages.tsx": [1, "Couldn't copy."],
  "PictureViewer.tsx": [1, "Couldn't copy the image."],
  "Rail.tsx": [1, "Couldn't copy the link."],
  "Updates.tsx": [1, "Couldn't copy. The details are selected:"],
  "WaitingSends.tsx": [1, "Couldn't copy."],
  "bots/parts.tsx": [1, "The command is selected. Copy it with your keyboard."],
  "cards/DraftCard.tsx": [1, "RAW_WORDS.notCopiedSelected"],
  "cards/QuestionCard.tsx": [1, "Couldn't copy."],
  "cards/parts.tsx": [1, "RAW_WORDS.notCopied)"],
  "setup/WhereBotsLive.tsx": [1, "W.keyCopyFailed"],
  "setup/WorkMachines.tsx": [1, "Couldn’t copy the code. Try again."],
  "work/ArtifactReader.tsx": [1, "Couldn't copy."],
  "work/CodeBlock.tsx": [2, "Couldn't copy. The text is selected."],
  "work/PdfPages.tsx": [1, "The PDF text is ready. Copy again."],
  "work/Reader.tsx": [1, "Couldn't copy."],
  "work/TableView.tsx": [2, "Couldn't copy."],
};
/** The copying itself, and another `useCopied`: of a Mac that was copied to a new one. */
const NOT_A_COPY = ["clipboard.ts", "copied.tsx", "CopiedCard.tsx", "Shell.tsx"];
const COPY = /\b(?:useCopied|copyText)\(|\.clipboard\??\.write\w*\(|execCommand\("copy"\)/g;

describe("every Copy in the app", () => {
  it("#9272: says when it couldn't copy, with the shared line or words of its own", () => {
    const root = join(import.meta.dirname, "../src");
    const own: string[] = [];
    for (const entry of readdirSync(root, { recursive: true, encoding: "utf8" }).sort()) {
      const file = entry.replaceAll("\\", "/");
      if (!/\.tsx?$/.test(file) || NOT_A_COPY.includes(file)) continue;
      const source = readFileSync(join(root, entry), "utf8");
      const copies = source.match(COPY)?.length ?? 0;
      const [count, words] = OWN_WORDS[file] ?? [0, ""];
      if (count > 0) own.push(file);
      expect(source, `${file} no longer says when it couldn't copy`).toContain(words);
      expect(
        source.split("<CopySaid ").length - 1,
        `${file}: each Copy needs <CopySaid said={said} /> beside its button`,
      ).toBe(copies - count);
    }
    expect(own, "a file listed here is gone").toEqual(Object.keys(OWN_WORDS).sort());
  });
});
