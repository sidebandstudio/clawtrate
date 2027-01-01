// A bot's instructions, a page of its Settings: AGENTS.md typed in and saved through the bot's file write, a
// save that fails keeping what was typed, and what isn't the person's to edit drawn as text, never
// as a field. A file's preview is parsed in the background (held here until a test answers it), for
// anyone who can read the file. Mounted through the real component on a stand-in bridge. Every
// name is made up.
import { GUIDES_SECTION, type ClawtrateBridge, type InstructionRead } from "@clawtrate/core";
import type { MarkdownPreview } from "../src/work/markdown-preview.ts";
import { parseMarkdownTree } from "../src/work/markdown-tree.ts";
import { PART_ART } from "../src/work/art/PartArt.tsx";
import { createRequire } from "node:module";
import { createElement } from "react";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Instance = {
  type: unknown;
  props: Record<string, unknown> & { children?: unknown };
  findAll(test: (node: Instance) => boolean): Instance[];
};
type Renderer = { root: Instance; update(element: unknown): void; unmount(): void };
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown, options?: { createNodeMock(): unknown }): Renderer;
  act(work: () => Promise<void> | void): Promise<void>;
};
const GUIDE = "<!-- clawtrate:guides -->\nKeep keys out of files.\n<!-- /clawtrate:guides -->\n\n";
const read = (name: InstructionRead["name"], text: string, guide = ""): InstructionRead => ({
  name,
  missing: false,
  // Enough to tell two of these texts apart.
  hash: text.length.toString(16).padStart(64, "0"),
  guide,
  text,
  tooLong: false,
  lines: text.split("\n").length,
  updatedAt: null,
});
const connection = {
  status: "connected",
  gatewayId: "engine-a",
  target: 1,
  connectedAt: 1,
  canManage: true,
  engine: true,
  gatewayUrl: null,
  deviceId: null,
};
const state = {
  connection,
  bots: [{ id: "pip", name: "Pip", instructionsRev: 0 }],
  discovery: { botsRead: { gatewayId: "engine-a", target: 1, connectedAt: 1 } },
  accounts: { bindings: [] },
};
let guide = "";
let instructions = "Waters the beds.";
let soul = "Calm.";
let failWrite: string | null = null;
/** While set, a write waits for it before it answers. */
let held: Promise<void> | null = null;
/** While set, a read waits for it before it answers with what the files held when it began. */
let heldRead: Promise<void> | null = null;
/** The file as another writer left it, answered to a write as "changed". */
let changedTo: InstructionRead | null = null;
const writes: { name: string; content: string }[] = [];
const bridge = {
  invoke: async (command: { type: string; name?: InstructionRead["name"]; content?: string }) => {
    if (command.type === "readBotInstructions") {
      const files = [read("AGENTS.md", instructions, guide), read("SOUL.md", soul)];
      if (heldRead !== null) await heldRead;
      return files;
    }
    if (command.type === "writeBotInstruction") {
      await held;
      if (failWrite !== null) throw new Error(failWrite);
      if (changedTo !== null) return { outcome: "changed", file: changedTo };
      writes.push({ name: command.name!, content: command.content! });
      return { outcome: "written", file: read(command.name!, command.content!), at: 1 };
    }
    throw new Error(command.type);
  },
} as unknown as ClawtrateBridge;
vi.mock("../src/bridge.tsx", () => ({
  useBridge: () => bridge,
  useClawtrateState: () => state,
  useClawtrateSelector: (select: (state: unknown) => unknown) => select(state),
}));

// The preview's background parse: each one waits for the test's answer.
const parses: { text: string; answer: (result: MarkdownPreview) => void }[] = [];
vi.mock("../src/work/markdown-preview.ts", async (original) => ({
  ...(await original<object>()),
  readMarkdownPreview: (text: string) =>
    new Promise<MarkdownPreview>((answer) => parses.push({ text, answer })),
}));
const answer = (result: MarkdownPreview) => act(async () => parses.at(-1)!.answer(result));

const storage = new Map<string, string>();
vi.stubGlobal("localStorage", {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => void storage.set(key, value),
  removeItem: (key: string) => void storage.delete(key),
});
vi.stubGlobal("requestAnimationFrame", (run: () => void) => setTimeout(run, 0));
// A page with nothing focused. Markdown listens for copies on it.
vi.stubGlobal("document", { addEventListener: () => {}, activeElement: null });
vi.stubGlobal("window", { addEventListener: () => {} });
afterAll(() => vi.unstubAllGlobals());

let tree: Renderer | null = null;
beforeEach(() => {
  storage.clear();
  writes.length = 0;
  failWrite = null;
  changedTo = null;
  guide = "";
  instructions = "Waters the beds.";
  soul = "Calm.";
  parses.length = 0;
  connection.canManage = true;
  connection.engine = true;
  backs = 0;
  held = null;
  heldRead = null;
  state.bots[0]!.instructionsRev = 0;
});
afterEach(async () => {
  if (tree) await act(async () => tree!.unmount());
  tree = null;
});

/** Back to settings, pressed. */
let backs = 0;
/** The page on `file`, opened from its row or, with `preview`, from "View personality". */
async function open(file: InstructionRead["name"] = "AGENTS.md", preview = false) {
  if (tree) await act(async () => tree!.unmount());
  vi.resetModules();
  const tab = await import("../src/work/InstructionsTab.tsx");
  await act(async () => {
    tree = create(
      createElement(tab.InstructionsTab, {
        botId: "pip",
        name: "Pip",
        file,
        connection: connection as never,
        visible: true,
        announce: () => {},
        onBack: () => void backs++,
        preview,
      }),
      { createNodeMock: () => ({ focus() {}, querySelector: () => null }) },
    );
  });
  return tab;
}
const all = (test: (node: Instance) => boolean) => tree!.root.findAll(test);
const fields = () => all((node) => node.type === "textarea");
const field = () => fields()[0]!;
const button = (words: string) =>
  all((node) => node.type === "button" && [node.props.children].flat().includes(words))[0];
const type = (text: string) =>
  act(async () =>
    (field().props.onChange as (event: unknown) => void)({ target: { value: text } }),
  );
const press = (words: string) => act(async () => (button(words)!.props.onClick as () => void)());
/** A node's own words, its icons left out. */
const text = (node: Instance): string =>
  [node.props.children]
    .flat()
    .filter((child) => typeof child === "string")
    .join("");

describe("F-772: the Instructions tab", () => {
  it("AGENTS.md is typed in, then saved through the bot's file write", async () => {
    await open();
    expect(field().props["aria-label"]).toBe("Edit AGENTS.md");
    expect(field().props.value).toBe("Waters the beds.");
    expect(button("Save")!.props.disabled).toBe(true);
    await type("Plans my week.");
    expect(button("Save")!.props.disabled).toBe(false);
    expect(button("Cancel")!.props.disabled).toBe(false);
    await press("Save");
    expect(writes).toEqual([{ name: "AGENTS.md", content: "Plans my week." }]);
    expect(button("Save")!.props.disabled).toBe(true);
    const status = all((node) => node.props.role === "status" && node.type === "span");
    expect(status.map(text).join("")).toContain("Saved");
  });

  it("Cancel drops what was typed, and a reopened tab shows the file as read", async () => {
    await open();
    await type("Plans my week.");
    await press("Cancel");
    expect(field().props.value).toBe("Waters the beds.");
    await open();
    expect(field().props.value).toBe("Waters the beds.");
  });

  it("what was typed stays when the tab closes and opens again, unsaved", async () => {
    const before = await open();
    await type("Plans my week.");
    expect(before.FILE_ABOUT["AGENTS.md"]).toBe("Applies to all tasks");
    await open();
    expect(field().props.value).toBe("Plans my week.");
    expect(button("Save")!.props.disabled).toBe(false);
  });

  it("a save that fails says so and keeps the text typed", async () => {
    await open();
    await type("Plans my week.");
    failWrite = "The engine refused the write.";
    await press("Save");
    expect(writes).toEqual([]);
    expect(field().props.value).toBe("Plans my week.");
    const alert = all((node) => node.props.role === "alert")[0]!;
    expect([alert.props.children].flat().join("")).toContain("The engine refused the write.");
    expect(button("Save")!.props.disabled).toBe(false);
  });

  it("without admin access the file is text, read only, with no field and no Save", async () => {
    connection.canManage = false;
    await open();
    expect(fields()).toHaveLength(0);
    expect(button("Save")).toBeUndefined();
    const lock = all((node) => node.props.className === "ins-lock")[0]!;
    expect(lock).toBeDefined();
  });

  it("Clawtrate's own part of the file is read only, apart from the field, and never saved over", async () => {
    guide = GUIDE;
    await open();
    // The field holds only the person's text.
    expect(field().props.value).toBe("Waters the beds.");
    const guidance = all((node) => node.props["data-testid"] === "instructions-guidance")[0]!;
    expect(guidance).toBeDefined();
    await act(async () =>
      (guidance.findAll((node) => node.type === "button")[0]!.props.onClick as () => void)(),
    );
    const shown = guidance.findAll((node) => node.type === "pre")[0]!;
    expect(String(shown.props.children)).toContain("Keep keys out of files.");
    expect(guidance.findAll((node) => node.type === "textarea")).toHaveLength(0);
    // A save writes Clawtrate's part back in front of the person's text, as it was read.
    await type("Plans my week.");
    await press("Save");
    expect(writes).toEqual([{ name: "AGENTS.md", content: `${GUIDE}Plans my week.` }]);
  });

  it("Clawtrate's part reads as formatted text, without its markers or notice", async () => {
    guide = `${GUIDES_SECTION}\n`;
    await open();
    const guidance = all((node) => node.props["data-testid"] === "instructions-guidance")[0]!;
    await act(async () =>
      (guidance.findAll((node) => node.type === "button")[0]!.props.onClick as () => void)(),
    );
    const words = (node: Instance): string =>
      typeof node === "string"
        ? node
        : ((node as unknown as { children?: unknown[] }).children ?? [])
            .map((child) => words(child as Instance))
            .join("");
    const text = words(guidance);
    expect(text).toContain("Clawtrate keeps this part of AGENTS.md separate from your edits.");
    expect(text).not.toContain("<!--");
    expect(text).not.toContain("clawtrate:guides");
    expect(guidance.findAll((node) => node.type === "pre")).toHaveLength(0);
    const heading = guidance.findAll((node) => node.type === "h2")[0]!;
    expect(words(heading)).toBe("How you talk to your person");
    expect(guidance.findAll((node) => node.type === "textarea")).toHaveLength(0);
  });

  it("with no part of Clawtrate's in the file (as on the engine), nothing read only is shown", async () => {
    await open();
    expect(all((node) => node.props["data-testid"] === "instructions-guidance")).toHaveLength(0);
  });

  it("Personality is SOUL.md in its own sheet, with Back to settings", async () => {
    await open("SOUL.md");
    expect(field().props["aria-label"]).toBe("Edit SOUL.md");
    expect(field().props.value).toBe("Calm.");
    expect(all((node) => node.props["data-testid"] === "instructions-guidance")).toHaveLength(0);
    await act(async () =>
      (
        all((node) => node.props["aria-label"] === "Back to settings")[0]!.props
          .onClick as () => void
      )(),
    );
    expect(backs).toBe(1);
  });

  it("#3599: Back to settings waits for a save still out, so its answer settles the draft", async () => {
    await open();
    await type("Plans my week.");
    let release = () => {};
    held = new Promise((done) => (release = done));
    await press("Save");
    const back = () => all((node) => node.props["aria-label"] === "Back to settings")[0]!;
    expect(back().props.disabled).toBe(true);
    await act(async () => release());
    expect(writes).toEqual([{ name: "AGENTS.md", content: "Plans my week." }]);
    expect(back().props.disabled).toBe(false);
  });

  it("#4202: a read that began before a save is ignored when it arrives, and the files are read again", async () => {
    await open();
    // The bot changes its instructions from a chat: the page reads them again, and that read waits.
    let release = () => {};
    heldRead = new Promise((done) => (release = done));
    state.bots[0]!.instructionsRev = 1;
    await type("Plans my week.");
    heldRead = null;
    await press("Save");
    expect(writes).toEqual([{ name: "AGENTS.md", content: "Plans my week." }]);
    expect(field().props.value).toBe("Plans my week.");
    // The bot adds to what was saved, and the older read arrives with the text the save replaced.
    instructions = "Plans my week and the garden.";
    await act(async () => release());
    expect(field().props.value).toBe("Plans my week and the garden.");
    expect(button("Save")!.props.disabled).toBe(true);
  });

  it("#7955: reopening recognises a saved Personality after a lost reply and keeps the other draft", async () => {
    await open();
    await type("Plan the week.");
    await open("SOUL.md");
    await type("Answer briefly.");
    failWrite = "Connection lost.";
    await press("Save");
    expect(button("Save")!.props.disabled).toBe(false);

    soul = "Answer briefly.";
    await open("SOUL.md");
    expect(field().props.value).toBe(soul);
    expect(button("Save")!.props.disabled).toBe(true);
    expect(button("Save mine over it")).toBeUndefined();
    const { hasUnsaved } = await import("../src/bots/Instructions.tsx");
    expect(hasUnsaved("engine-a", "pip", "SOUL.md")).toBe(false);
    expect(hasUnsaved("engine-a", "pip", "AGENTS.md")).toBe(true);
    soul = "A later change.";
    await open("SOUL.md");
    expect(field().props.value).toBe(soul);
    expect(writes).toEqual([]);
  });

  it.each(["new words", "new base", "storage full"])(
    "#7955: a retry keeps both drafts from another window (%s)",
    async (scenario) => {
      await open("SOUL.md");
      if (scenario === "storage full")
        vi.spyOn(localStorage, "setItem").mockImplementationOnce(() => {
          throw new Error("Full");
        });
      await type("Answer briefly.");
      vi.restoreAllMocks();
      const first = tree;
      tree = null;
      const later = scenario === "new base" ? "Answer briefly." : "Include examples.";
      try {
        if (scenario === "new base") soul = "Friendly.";
        await open("SOUL.md");
        if (scenario === "new base") await press("Cancel");
        await type(later);
        await open();
        await type("Plan the week.");
      } finally {
        await act(async () => tree?.unmount());
        tree = first;
      }
      const other = new Map(storage);
      changedTo = read("SOUL.md", "Answer briefly.");
      await press("Save");
      expect(button("Cancel")!.props.disabled).toBe(true);
      expect(storage).toEqual(other);
      await open("SOUL.md");
      expect(field().props.value).toBe(later);
      await open();
      expect(field().props.value).toBe("Plan the week.");
    },
  );

  it("#7955: retrying Save accepts a complete match without asking to replace it", async () => {
    await open("SOUL.md");
    await type("Answer briefly.");
    changedTo = { ...read("SOUL.md", "Answer briefly."), hash: "1".repeat(64) };
    await press("Save");
    expect(button("Save mine over it")).toBeUndefined();
    expect(button("Cancel")!.props.disabled).toBe(true);
    expect(storage.size).toBe(0);
    await type("Another edit.");
    await press("Cancel");
    expect(field().props.value).toBe("Answer briefly.");
  });

  it("#7955: a matching preview or different guidance cannot confirm a save", async () => {
    await open();
    await type("Plan the week.");
    changedTo = { ...read("AGENTS.md", "Plan the week."), tooLong: true };
    await press("Save");
    expect(button("Save mine over it")!.props.disabled).toBe(true);
    instructions = "Plan the week.";
    guide = GUIDE;
    await open();
    expect(button("Save")!.props.disabled).toBe(false);
    changedTo = read("AGENTS.md", instructions, guide);
    await press("Save");
    expect(button("Save mine over it")!.props.disabled).toBe(false);
    expect(field().props.value).toBe(instructions);
  });

  it("#7955: a matching read or retry that arrives after another edit leaves the later words", async () => {
    await open("SOUL.md");
    let release = () => {};
    heldRead = new Promise((done) => (release = done));
    soul = "Answer briefly.";
    state.bots[0]!.instructionsRev++;
    await type(soul);
    await type("Give examples.");
    await act(async () => release());
    expect(field().props.value).toBe("Give examples.");
    heldRead = null;
    held = new Promise((done) => (release = done));
    changedTo = read("SOUL.md", "Give examples.");
    await press("Save");
    await type("Give two examples.");
    await act(async () => release());
    expect(button("Save mine over it")).toBeUndefined();
    await open("SOUL.md");
    expect(field().props.value).toBe("Give two examples.");
    expect(button("Save")!.props.disabled).toBe(false);
  });

  it("#7955: an earlier read of matching words cannot dismiss a newer conflict", async () => {
    await open("SOUL.md");
    let release = () => {};
    heldRead = new Promise((done) => (release = done));
    soul = "Answer briefly.";
    state.bots[0]!.instructionsRev++;
    await type(soul);
    changedTo = read("SOUL.md", "Include details.");
    await press("Save");
    await act(async () => release());
    expect(field().props.value).toBe(soul);
    expect(button("Save mine over it")!.props.disabled).toBe(false);
  });

  it("#7549: Cancel after a conflict shows the newer instructions, with no second save", async () => {
    await open();
    await type("Plan my week.");
    changedTo = { ...read("AGENTS.md", "Check the forecast."), hash: "1".repeat(64) };
    await press("Save");
    expect(field().props.value).toBe("Plan my week.");
    expect(button("Save")!.props.disabled).toBe(true);
    expect(button("Save mine over it")!.props.disabled).toBe(false);
    await press("Cancel");
    expect(field().props.value).toBe("Check the forecast.");
    expect(button("Save mine over it")).toBeUndefined();
    await type("Look ahead.");
    await press("Cancel");
    expect(field().props.value).toBe("Check the forecast.");
    expect(writes).toEqual([]);
  });

  it("#4202: Cancel after a save puts the saved text back, not the text before it", async () => {
    await open();
    await type("Plans my week.");
    await press("Save");
    await type("Plans my month.");
    await press("Cancel");
    expect(field().props.value).toBe("Plans my week.");
    expect(button("Save")!.props.disabled).toBe(true);
  });

  it("F-040: instructions over the save limit warn before saving, disable Save, and keep what was typed", async () => {
    await open();
    const oversized = "a".repeat(80_000);
    await type(oversized);
    const alerts = all((node) => node.props.role === "alert");
    expect(alerts.map((node) => node.props.children)).toContain(
      "These instructions are too long to save. Shorten them by about a fifth.",
    );
    expect(button("Save")!.props.disabled).toBe(true);
    expect(field().props.value).toBe(oversized);
    expect(writes).toEqual([]);
    await type("Short enough.");
    expect(all((node) => node.props.role === "alert")).toEqual([]);
    expect(button("Save")!.props.disabled).toBe(false);
  });

  it("#3160: a conflict measures the draft against the file as it is now, so a disabled Save mine over it says why", async () => {
    await open();
    // Fits the file as it was opened, with no section of Clawtrate's; not the one written since.
    const draft = "a".repeat(64 * 1024 - 10);
    await type(draft);
    changedTo = { ...read("AGENTS.md", "Waters the beds.", GUIDE), hash: "1".repeat(64) };
    await press("Save");
    expect(writes).toEqual([]);
    expect(button("Save mine over it")!.props.disabled).toBe(true);
    const alerts = () =>
      all((node) => node.props.role === "alert").map((node) => node.props.children);
    expect(alerts()).toEqual(["These instructions are too long to save. Shorten them a little."]);
    await type("Short enough.");
    expect(alerts()).toEqual([]);
    expect(button("Save mine over it")!.props.disabled).toBe(false);
  });
});

describe("F-040: a file's preview", () => {
  const PERSONALITY = "# Garden guide\n\nBe clear and exact.";
  const named = (name: string) => all((node) => node.props["aria-label"] === name)[0];
  /** Every word drawn under a node, its children's included. */
  const words = (node: Instance): string =>
    typeof node === "string"
      ? node
      : ((node as unknown as { children?: unknown[] }).children ?? [])
          .map((child) => words(child as Instance))
          .join("");
  const statusWords = () =>
    all((node) => node.props.role === "status" && node.type === "p").map(words);
  /** Edit, after its icon. */
  const edit = () =>
    act(async () =>
      (
        all((node) => node.type === "button" && text(node).trim() === "Edit")[0]!.props
          .onClick as () => void
      )(),
    );

  it("a structured Personality on the engine opens on its preview, prepared in the background; a plain one opens on its field", async () => {
    soul = PERSONALITY;
    await open("SOUL.md");
    expect(fields()).toHaveLength(0);
    expect(statusWords()).toEqual(["Preparing preview…"]);
    expect(parses.map((each) => each.text)).toEqual([PERSONALITY]);
    await answer({ tree: parseMarkdownTree(PERSONALITY) });
    expect(words(all((node) => node.type === "h1")[0]!)).toBe("Garden guide");
    expect(statusWords()).toEqual([]);
    await edit();
    expect(field().props["aria-label"]).toBe("Edit SOUL.md");
    expect(field().props.value).toBe(PERSONALITY);

    soul = "Calm.";
    await open("SOUL.md");
    expect(field().props.value).toBe("Calm.");
    // Away from the engine a structured file opens on its field too, as Settings showed it.
    soul = PERSONALITY;
    connection.engine = false;
    await open("SOUL.md");
    expect(field().props.value).toBe(PERSONALITY);
  });

  it("AGENTS.md's preview is the same background one, and one that can't be drawn says to choose Edit", async () => {
    await open();
    await act(async () => (named("Preview formatting")!.props.onClick as () => void)());
    expect(fields()).toHaveLength(0);
    expect(statusWords()).toEqual(["Preparing preview…"]);
    expect(parses.map((each) => each.text)).toEqual(["Waters the beds."]);
    await answer({ why: "failed" });
    expect(statusWords()).toEqual(["Couldn't show the preview. Choose Edit to read the text."]);
    await edit();
    expect(field().props.value).toBe("Waters the beds.");
  });

  it("without admin the preview still shows, from a pressed toggle, and one that can't be drawn is the file's text", async () => {
    connection.canManage = false;
    await open();
    const eye = () => named("Preview formatting")!;
    expect(eye().props["aria-pressed"]).toBe(false);
    await act(async () => (eye().props.onClick as () => void)());
    expect(eye().props["aria-pressed"]).toBe(true);
    expect(statusWords()).toEqual(["Preparing preview…"]);
    await answer({ tree: parseMarkdownTree("Waters **the beds**.") });
    expect(all((node) => node.type === "strong").map(words)).toEqual(["AGENTS.md", "the beds"]);
    expect(all((node) => node.type === "button" && text(node).trim() === "Edit")).toHaveLength(0);
    await act(async () => (eye().props.onClick as () => void)());
    expect(all((node) => node.type === "pre").map(words)).toEqual(["Waters the beds."]);

    // A structured Personality opens on its preview without admin as well.
    soul = PERSONALITY;
    await open("SOUL.md");
    expect(statusWords()).toEqual(["Preparing preview…"]);
    await answer({ why: "too-deep" });
    expect(statusWords()).toEqual([]);
    expect(all((node) => node.type === "pre").map(words)).toEqual([PERSONALITY]);
    expect(fields()).toHaveLength(0);
  });

  it("View personality opens Personality on its preview, and Back goes to Settings", async () => {
    await open("SOUL.md", true);
    expect(words(all((node) => node.type === "h3")[0]!)).toBe("Personality");
    // Even a plain Personality opens on its preview when it was asked for.
    expect(fields()).toHaveLength(0);
    expect(parses.map((each) => each.text)).toEqual(["Calm."]);
    await answer({ tree: parseMarkdownTree("Calm.") });
    await edit();
    await type("Calm and brief.");
    await act(async () => (named("Back to settings")!.props.onClick as () => void)());
    expect(backs).toBe(1);
    // Opened from its row afterwards, a plain Personality is its field again, the draft kept.
    await open("SOUL.md");
    expect(field().props.value).toBe("Calm and brief.");
  });

  it("F-739: a Personality draft kept on this device before opens in the tab, unsaved", async () => {
    storage.set(
      "clawtrate.instructions-draft.engine-a\npip",
      JSON.stringify({ "SOUL.md": { text: "Brisk and exact.", base: read("SOUL.md", "Calm.") } }),
    );
    const page = await open("SOUL.md");
    expect(page.FILE_ABOUT["SOUL.md"]).toBe("Tone and style");
    expect(field().props.value).toBe("Brisk and exact.");
    expect(button("Save")!.props.disabled).toBe(false);
  });
});

describe("F-772: the editor's width", () => {
  it("Expand editor asks for the wide pane, and Restore width gives it back", async () => {
    const asked: boolean[] = [];
    vi.resetModules();
    const tab = await import("../src/work/InstructionsTab.tsx");
    const draw = (wide: boolean) =>
      createElement(tab.InstructionsTab, {
        botId: "pip",
        name: "Pip",
        file: "AGENTS.md",
        onBack: () => {},
        connection: connection as never,
        visible: true,
        announce: () => {},
        wide,
        onWide: (next: boolean) => void asked.push(next),
      });
    await act(async () => {
      tree = create(draw(false), {
        createNodeMock: () => ({ focus() {}, querySelector: () => null }),
      });
    });
    const named = (name: string) => all((node) => node.props["aria-label"] === name)[0];
    await act(async () => (named("Expand editor")!.props.onClick as () => void)());
    expect(asked).toEqual([true]);
    await act(async () => (tree as unknown as { update(e: unknown): void }).update(draw(true)));
    expect(named("Restore width")!.props["aria-pressed"]).toBe(true);
    await act(async () => (named("Restore width")!.props.onClick as () => void)());
    expect(asked).toEqual([true, false]);
  });
});

describe("F-772: the sheet's status line", () => {
  it("says read only first, then saving, unsaved, saved, and what to do", async () => {
    const { sheetStatus } = await import("../src/work/InstructionsTab.tsx");
    const base = {
      canEdit: true,
      tooLong: false,
      unsaved: false,
      saving: false,
      saved: false,
      preview: false,
    };
    expect(sheetStatus({ ...base, canEdit: false, unsaved: true })).toBe("Read only");
    expect(sheetStatus({ ...base, tooLong: true })).toBe("Read only");
    expect(sheetStatus({ ...base, saving: true, unsaved: true })).toBe("Saving…");
    expect(sheetStatus({ ...base, unsaved: true, saved: true })).toBe("Unsaved changes");
    expect(sheetStatus({ ...base, saved: true })).toBe("Saved");
    expect(sheetStatus({ ...base, preview: true })).toBe("Preview");
    expect(sheetStatus(base)).toBe("Type to edit");
  });
});

describe("#9397: AGENTS.md saved on another device while its page is open", () => {
  /** The bot's list says the file changed, and the page reads it again. */
  async function elsewhere(tab: Awaited<ReturnType<typeof open>>, words: string) {
    instructions = words;
    state.bots[0]!.instructionsRev += 1;
    await act(async () =>
      tree!.update(
        createElement(tab.InstructionsTab, {
          botId: "pip",
          name: "Pip",
          file: "AGENTS.md",
          connection: connection as never,
          visible: true,
          announce: () => {},
          onBack: () => {},
        }),
      ),
    );
  }
  const status = () =>
    all((node) => node.props.role === "status" && node.type === "span")
      .map(text)
      .join("");

  it("the page no longer says Saved", async () => {
    const tab = await open();
    await type("Plans my week.");
    await press("Save");
    expect(status()).toBe("Saved");
    await elsewhere(tab, "Feeds the two cats.");
    expect(field().props.value).toBe("Feeds the two cats.");
    expect(status()).toBe("Type to edit");
  });

  it("undoing what was typed shows the file as it is now", async () => {
    const tab = await open();
    await type("Waters the beds. ");
    await elsewhere(tab, "Feeds the two cats.");
    expect(field().props.value).toBe("Waters the beds. ");
    await type("Waters the beds.");
    expect(field().props.value).toBe("Feeds the two cats.");
  });

  it("undoing what was typed takes the warning of a refused save away", async () => {
    await open();
    await type("Waters the beds. ");
    changedTo = read("AGENTS.md", "Feeds the two cats.");
    await press("Save");
    expect(button("Save mine over it")).toBeDefined();
    await type("Waters the beds.");
    expect(button("Save mine over it")).toBeUndefined();
    expect(field().props.value).toBe("Feeds the two cats.");
    expect(button("Cancel")!.props.disabled).toBe(true);
  });
});

describe("the instructions pages' pictures", () => {
  const pictures = () => all((node) => node.type === "img");

  it("a clipboard beside AGENTS.md, not spoken", async () => {
    await open();
    const sheet = all((node) => node.props["data-testid"] === "instructions-AGENTS.md")[0]!;
    const header = sheet.findAll((node) => node.type === "header")[0]!;
    expect(header.findAll((node) => node.type === "img").map((node) => node.props.src)).toEqual([
      PART_ART["AGENTS.md"],
    ]);
    expect(pictures().map((node) => [node.props.alt, node.props.width, node.props.height])).toEqual(
      [["", 33, 33]],
    );
  });

  it("Personality's own sheet carries the masks beside SOUL.md", async () => {
    await open("SOUL.md");
    expect(pictures().map((node) => [node.props.src, node.props.alt])).toEqual([
      [PART_ART["SOUL.md"], ""],
    ]);
  });
});
