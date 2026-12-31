// Unsaved instructions outlive a closed window and a reload (#2950, F-739): the bot's Settings'
// How it works page is mounted, typed in, and mounted again from a fresh copy of its modules on the
// same storage, the way a reload starts over. Mounted through the real component on a stand-in
// bridge. Every name is made up.
import type { ClawtrateBridge, InstructionRead } from "@clawtrate/core";
import { createRequire } from "node:module";
import { createElement } from "react";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Instance = {
  props: Record<string, unknown> & { children?: unknown };
  findAll(test: (node: Instance) => boolean): Instance[];
};
type Renderer = { root: Instance; unmount(): void };
// The renderer the phone app's tests use, taken from where it is installed.
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown, options?: { createNodeMock(node: Instance): unknown }): Renderer;
  act(work: () => Promise<void> | void): Promise<void>;
};
const read = (name: InstructionRead["name"], text: string): InstructionRead => ({
  name,
  missing: false,
  hash: "0".repeat(64),
  guide: "",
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
} as const;
const state = {
  connection,
  bots: [{ id: "pip", name: "Pip", createdAt: undefined as number | undefined }],
  discovery: { botsRead: { gatewayId: "engine-a", target: 1, connectedAt: 1 } },
  accounts: { bindings: [] },
};
const writes: string[] = [];
const announce = vi.fn();
const focus = vi.fn();
const bridge = {
  invoke: async (command: { type: string; name?: InstructionRead["name"]; content?: string }) => {
    if (command.type === "readBotInstructions")
      return [read("AGENTS.md", "Waters the beds."), read("SOUL.md", "Calm.")];
    if (command.type === "writeBotInstruction") {
      writes.push(command.content!);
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

const storage = new Map<string, string>();
vi.stubGlobal("localStorage", {
  get length() {
    return storage.size;
  },
  key: (at: number) => [...storage.keys()][at] ?? null,
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => void storage.set(key, value),
  removeItem: (key: string) => void storage.delete(key),
});
vi.stubGlobal("requestAnimationFrame", (run: () => void) => setTimeout(run, 0));
vi.stubGlobal("document", { activeElement: null });
afterAll(() => vi.unstubAllGlobals());

let tree: Renderer | null = null;
beforeEach(() => {
  storage.clear();
  writes.length = 0;
});
afterEach(async () => {
  if (tree) await act(async () => tree!.unmount());
  tree = null;
});

/** The page as a reload draws it: fresh modules, so nothing is left in their memory. */
async function open(createdAt?: number) {
  if (tree) await act(async () => tree!.unmount());
  state.bots[0]!.createdAt = createdAt;
  vi.resetModules();
  const { InstructionsTab } = await import("../src/work/InstructionsTab.tsx");
  const drafts = await import("../src/bots/Instructions.tsx");
  await act(async () => {
    tree = create(
      createElement(InstructionsTab, {
        botId: "pip",
        name: "Pip",
        file: "AGENTS.md",
        onBack: () => {},
        connection: connection as never,
        visible: true,
        announce,
      }),
      {
        createNodeMock: (node) => ({
          focus: node.props.id === "ins-AGENTS-md" ? focus : () => {},
          querySelector: () => null,
        }),
      },
    );
  });
  return drafts;
}
const field = () => tree!.root.findAll((node) => node.props.id === "ins-AGENTS-md")[0]!;
const button = (words: string) =>
  tree!.root.findAll(
    (node) => node.props.type === "button" && [node.props.children].flat().includes(words),
  )[0];
const type = (text: string) =>
  act(async () =>
    (field().props.onChange as (event: unknown) => void)({ target: { value: text } }),
  );
const press = (words: string) => act(async () => (button(words)!.props.onClick as () => void)());

describe("F-739: unsaved instructions are kept across a closed window and a reload", () => {
  it.each(["undo", "keep"])(
    "#8353: instructions survive the other window's edit after reload (%s)",
    async (action) => {
      await open(10);
      const second = tree!;
      tree = null;
      try {
        await open(10);
        await type("Plans my week.");
      } finally {
        if (tree) await act(async () => tree!.unmount());
        tree = second;
      }
      expect(field().props.value).toBe("Waters the beds.");
      await type("Waters the beds.x");
      if (action === "undo") await type("Waters the beds.");
      else await type("Waters the beds twice.");
      await open(10);
      expect(field().props.value).toBe("Plans my week.");
      if (action === "keep") {
        focus.mockClear();
        announce.mockClear();
        await press("Next draft");
        expect(field().props.value).toBe("Waters the beds twice.");
        expect(announce).toHaveBeenCalledWith("Switched to the next draft.");
        await vi.waitFor(() => expect(focus).toHaveBeenCalled());
        await press("Save");
        expect(writes).toEqual(["Waters the beds twice."]);
        await open(10);
        expect(field().props.value).toBe("Plans my week.");
      }
      expect(button("Next draft")).toBeUndefined();
    },
  );

  it("#8353: a refused edit of an older draft stays one draft through recovery and Cancel", async () => {
    const key = "clawtrate.instructions-draft.engine-a\npip";
    const old = { text: "Plans my week.", base: read("AGENTS.md", "Waters the beds.") };
    storage.set(key, JSON.stringify({ "AGENTS.md": old }));
    const page = await open(10);
    const full = vi.spyOn(localStorage, "setItem").mockImplementation(() => {
      throw new Error("Full");
    });
    try {
      await act(async () => page.adoptInstructions("engine-a", [{ id: "pip", createdAt: 10 }]));
      await type("Plans my month.");
      expect.soft(button("Next draft")).toBeUndefined();
    } finally {
      full.mockRestore();
    }
    await type("Plans my year.");
    await press("Cancel");
    await open(10);
    expect(field().props.value).toBe("Waters the beds.");
  });

  it.each([false, true])(
    "#8353: Cancel while full retires the old instructions beside Personality (next edit refused: %s)",
    async (refused) => {
      const key = "clawtrate.instructions-draft.engine-a\npip";
      await open(10);
      await type("Plans my week.");
      const personality = { text: "Friendly.", base: read("SOUL.md", "Calm."), createdAt: 10 };
      storage.set(
        key,
        JSON.stringify({ ...JSON.parse(storage.get(key)!), "SOUL.md": personality }),
      );
      await open(10);
      const full = vi.spyOn(localStorage, "setItem").mockImplementation(() => {
        throw new Error("Full");
      });
      try {
        await type("Plans my month.");
        await press("Cancel");
        if (refused) await type("Plans my y");
      } finally {
        full.mockRestore();
      }
      await type("Plans my year.");
      expect(JSON.parse(storage.get(key)!)).toEqual({
        "AGENTS.md": expect.objectContaining({ text: "Plans my year." }),
        "SOUL.md": personality,
      });
    },
  );

  it("#8353: switching between refused edits preserves the other window's latest instructions", async () => {
    const key = "clawtrate.instructions-draft.engine-a\npip";
    const other = (text: string) =>
      storage.set(
        key,
        JSON.stringify({
          "AGENTS.md": { text, base: read("AGENTS.md", "Waters the beds."), createdAt: 10 },
        }),
      );
    await open(10);
    const full = vi.spyOn(localStorage, "setItem").mockImplementation(() => {
      throw new Error("Full");
    });
    try {
      await type("Plans my week.");
      other("Waters the lawn.");
      await type("Plans my month.");
      await press("Next draft");
      expect(field().props.value).toBe("Waters the lawn.");
      await type("Waters the roses.");
      other("Waters the lawn twice.");
    } finally {
      full.mockRestore();
    }
    await type("Waters the roses daily.");
    await open(10);
    const texts = [field().props.value];
    for (let i = 0; i < 2; i++) {
      await press("Next draft");
      texts.push(field().props.value);
    }
    expect(texts.sort()).toEqual([
      "Plans my month.",
      "Waters the lawn twice.",
      "Waters the roses daily.",
    ]);
  });

  it("F-739: a reload opens on the draft with Save and Cancel on, and Cancel drops it", async () => {
    await open();
    await type("Plans my week.");
    const page = await open();
    expect(field().props.value).toBe("Plans my week.");
    expect(button("Save")!.props.disabled).toBe(false);
    expect(button("Cancel")!.props.disabled).toBe(false);
    expect(page.hasUnsaved("engine-a", "pip")).toBe(true);
    expect(page.hasUnsaved("engine-a", "pip", "AGENTS.md")).toBe(true);
    expect(page.hasUnsaved("engine-a", "pip", "SOUL.md")).toBe(false);

    await press("Cancel");
    expect(field().props.value).toBe("Waters the beds.");
    await open();
    expect(field().props.value).toBe("Waters the beds.");
    expect(button("Save")!.props.disabled).toBe(true);
    expect(button("Cancel")!.props.disabled).toBe(true);
  });

  it("#6988: instructions there is no room to keep are among what a quit loses, until they are kept", async () => {
    await open();
    const { followUnsent } = await import("../src/unsent-here.ts");
    let lost: readonly string[] = [];
    const page = new EventTarget() as Document;
    const stop = followUnsent((_unsent, now) => void (lost = now), page);
    const setItem = vi.spyOn(localStorage, "setItem").mockImplementation(() => {
      throw new Error("QuotaExceededError");
    });
    await type("Plans my week.");
    expect(lost).toEqual(["engine:engine-a|instructions:pip"]);
    setItem.mockRestore();
    await type("Plans my whole week.");
    expect(lost).toEqual([]);
    stop();
  });

  it("F-739: Save drops the kept draft once the save is read back", async () => {
    await open();
    await type("Plans my week.");
    await open();
    await press("Save");
    expect(writes).toEqual(["Plans my week."]);
    const page = await open();
    expect(page.hasUnsaved("engine-a", "pip")).toBe(false);
    expect(button("Save")!.props.disabled).toBe(true);
  });

  it.each([false, true])(
    "#7955: Save clears only the older draft adopted in memory when storage is full (newer edit: %s)",
    async (newer) => {
      const key = "clawtrate.instructions-draft.engine-a\npip";
      const old = { text: "Plans my week.", base: read("AGENTS.md", "Waters the beds.") };
      storage.set(key, JSON.stringify({ "AGENTS.md": old }));
      const page = await open(10);
      const full = vi.spyOn(localStorage, "setItem").mockImplementation(() => {
        throw new Error("Full");
      });
      try {
        await act(async () => page.adoptInstructions("engine-a", [{ id: "pip", createdAt: 10 }]));
        expect(full).toHaveBeenCalled();
        if (newer)
          storage.set(key, JSON.stringify({ "AGENTS.md": { ...old, text: "Plans my month." } }));
        await press("Save");
        expect(writes).toEqual(["Plans my week."]);
        expect(page.hasUnsaved("engine-a", "pip", "AGENTS.md", 10)).toBe(newer);
      } finally {
        full.mockRestore();
      }
      await open(10);
      expect(field().props.value).toBe(newer ? "Plans my month." : "Waters the beds.");
    },
  );

  it("F-739: a deleted bot's draft is dropped, and another machine's is its own", async () => {
    await open();
    await type("Plans my week.");
    const page = await open();
    expect(page.hasUnsaved("engine-b", "pip")).toBe(false);
    page.forgetInstructions("engine-a", "pip");
    expect((await open()).hasUnsaved("engine-a", "pip")).toBe(false);
    expect(field().props.value).toBe("Waters the beds.");
  });

  it.each(["Save", "Cancel"])(
    "#7971: %s in one window leaves the other window's newer How it works draft after reload",
    async (action) => {
      await open(10);
      await type("Plans my week.");
      const first = tree!;
      tree = null;
      try {
        await open(10);
        expect(field().props.value).toBe("Plans my week.");
        await type("Plans my month.");
      } finally {
        if (tree) await act(async () => tree!.unmount());
        tree = first;
      }
      await press(action);
      expect(writes).toEqual(action === "Save" ? ["Plans my week."] : []);
      await open(10);
      expect(field().props.value).toBe("Plans my month.");
      await press("Cancel");
      await open(10);
      expect(field().props.value).toBe("Waters the beds.");
    },
  );

  it.each(["Save", "Cancel"])(
    "#7971: %s of a draft held in memory leaves newer words on disk",
    async (action) => {
      const key = "clawtrate.instructions-draft.engine-a\npip";
      const page = await open(10);
      const full = vi.spyOn(localStorage, "setItem").mockImplementation(() => {
        throw new Error("Full");
      });
      try {
        await type("Plans my week.");
      } finally {
        full.mockRestore();
      }
      const newer = {
        text: "Plans my month.",
        base: read("AGENTS.md", "Waters the beds."),
        createdAt: 10,
      };
      storage.set(key, JSON.stringify({ "AGENTS.md": newer }));
      await press(action);
      expect(page.hasUnsaved("engine-a", "pip", "AGENTS.md", 10)).toBe(true);
      await open(10);
      expect(field().props.value).toBe("Plans my month.");
    },
  );

  it("#7971: Cancel after running out of space also drops this editor's last stored edit", async () => {
    await open(10);
    await type("Plans my week.");
    const full = vi.spyOn(localStorage, "setItem").mockImplementation(() => {
      throw new Error("Full");
    });
    try {
      await type("Plans my month.");
      await type("Plans my year.");
    } finally {
      full.mockRestore();
    }
    await press("Cancel");
    await open(10);
    expect(field().props.value).toBe("Waters the beds.");
  });

  it("#7518: saving after storage recovers clears the quit warning and keeps the other window's Personality draft", async () => {
    const key = "clawtrate.instructions-draft.engine-a\npip";
    await open(10);
    const { followUnsent } = await import("../src/unsent-here.ts");
    let lost: readonly string[] = [];
    const stop = followUnsent((_unsent, now) => void (lost = now), new EventTarget() as Document);
    const full = vi.spyOn(localStorage, "setItem").mockImplementation(() => {
      throw new Error("Full");
    });
    try {
      await type("Plans my week.");
      expect(lost).toEqual(["engine:engine-a|instructions:pip"]);
      full.mockRestore();
      const personality = { text: "Friendly.", base: read("SOUL.md", "Calm."), createdAt: 10 };
      storage.set(key, JSON.stringify({ "SOUL.md": personality }));
      await press("Save");
      expect(writes).toEqual(["Plans my week."]);
      expect(lost).toEqual([]);
      expect(JSON.parse(storage.get(key) ?? "{}")).toEqual({ "SOUL.md": personality });
    } finally {
      full.mockRestore();
      stop();
    }
  });

  it.each(["Save", "Cancel"])(
    "#7518: %s on How it works keeps another window's Personality draft",
    async (action) => {
      const name = "clawtrate.instructions-draft.engine-a\npip";
      await open(10);
      await type("Plans my week.");
      const personality = { text: "Friendly.", base: read("SOUL.md", "Calm."), createdAt: 10 };
      const elsewhere = (draft: typeof personality) =>
        storage.set(name, JSON.stringify({ ...JSON.parse(storage.get(name)!), "SOUL.md": draft }));
      elsewhere(personality);
      await type("Plans my month.");
      expect(JSON.parse(storage.get(name)!)["SOUL.md"]).toEqual(personality);
      const latest = { ...personality, text: "Friendly and precise." };
      elsewhere(latest);
      await press(action);
      const reopened = await open(10);
      expect(reopened.hasUnsaved("engine-a", "pip", "AGENTS.md", 10)).toBe(false);
      expect(reopened.hasUnsaved("engine-a", "pip", "SOUL.md", 10)).toBe(true);
      expect(JSON.parse(storage.get(name)!)).toEqual({ "SOUL.md": latest });
    },
  );

  it("#7518: typing in How it works never brings back Personality discarded in another window", async () => {
    const name = "clawtrate.instructions-draft.engine-a\npip";
    storage.set(
      name,
      JSON.stringify({
        "SOUL.md": { text: "Friendly.", base: read("SOUL.md", "Calm."), createdAt: 10 },
      }),
    );
    await open(10);
    storage.delete(name);
    await type("Plans my week.");
    expect((await open(10)).hasUnsaved("engine-a", "pip", "SOUL.md", 10)).toBe(false);
  });

  it("#7518: a write that fails keeps only this window's edit over the other page's latest words", async () => {
    const key = "clawtrate.instructions-draft.engine-a\npip";
    const page = await open(10);
    const personality = { text: "Friendly.", base: read("SOUL.md", "Calm."), createdAt: 10 };
    storage.set(key, JSON.stringify({ "SOUL.md": personality }));
    const full = vi.spyOn(localStorage, "setItem").mockImplementation(() => {
      throw new Error("Full");
    });
    try {
      await type("Plans my week.");
      storage.delete(key);
      expect(page.hasUnsaved("engine-a", "pip", "AGENTS.md", 10)).toBe(true);
      expect(page.hasUnsaved("engine-a", "pip", "SOUL.md", 10)).toBe(false);
    } finally {
      full.mockRestore();
    }
    await type("Plans my month.");
    expect(Object.keys(JSON.parse(storage.get(key)!))).toEqual(["AGENTS.md"]);
  });

  it.each([true, false])(
    "#7518: failed adoption cannot cover a later Personality draft (already present: %s)",
    async (both) => {
      const key = "clawtrate.instructions-draft.engine-a\npip";
      const old = { text: "Polite.", base: read("SOUL.md", "Calm.") };
      storage.set(
        key,
        JSON.stringify({
          "AGENTS.md": { text: "Plans my week.", base: read("AGENTS.md", "Waters the beds.") },
          ...(both && { "SOUL.md": old }),
        }),
      );
      const page = await open(10);
      const full = vi.spyOn(localStorage, "setItem").mockImplementation(() => {
        throw new Error("Full");
      });
      try {
        await act(async () => page.adoptInstructions("engine-a", [{ id: "pip", createdAt: 10 }]));
        expect(page.hasUnsaved("engine-a", "pip", "AGENTS.md", 20)).toBe(false);
      } finally {
        full.mockRestore();
      }
      const newer = { ...old, text: "Friendly.", createdAt: 10 };
      storage.set(key, JSON.stringify({ ...JSON.parse(storage.get(key)!), "SOUL.md": newer }));
      await type("Plans my month.");
      const reopened = await open(10);
      expect(reopened.hasUnsaved("engine-a", "pip", "SOUL.md", 10)).toBe(true);
      expect(JSON.parse(storage.get(key)!)["SOUL.md"]).toEqual(newer);
      expect(field().props.value).toBe("Plans my month.");
    },
  );

  it("#7413: a replacement bot with the same id and files never opens on the old draft", async () => {
    await open(10);
    await type("Plans my week.");
    const same = await open(10);
    expect(field().props.value).toBe("Plans my week.");
    expect(same.hasUnsaved("engine-a", "pip", "AGENTS.md", 10)).toBe(true);
    const replacement = await open(20);
    expect(field().props.value).toBe("Waters the beds.");
    expect(button("Save")!.props.disabled).toBe(true);
    expect(replacement.hasUnsaved("engine-a", "pip", "AGENTS.md", 20)).toBe(false);
    await type("Keeps a garden diary.");
    const { endGone } = await import("../src/bots/forget-typed.ts");
    await act(async () => endGone("engine-a", [{ id: "pip", createdAt: 20 }]));
    expect(replacement.hasUnsaved("engine-a", "pip", "AGENTS.md", 10)).toBe(false);
    await open(20);
    expect(field().props.value).toBe("Keeps a garden diary.");
    expect(writes).toEqual([]);
  });

  it("#7413: going back a version keeps instructions visible through cleanup, editing and another update", async () => {
    await open(20);
    await type("Plans my week.");
    // The released app discards everything whose whole suffix isn't a bot on its list.
    const prefix = "clawtrate.instructions-draft.engine-a\n";
    for (const key of storage.keys())
      if (key.startsWith(prefix) && key.slice(prefix.length) !== "pip") storage.delete(key);
    const old = prefix + "pip";
    const draft = JSON.parse(storage.get(old) ?? "{}")["AGENTS.md"];
    expect(draft).toMatchObject({ text: "Plans my week.", base: { name: "AGENTS.md" } });
    // An edit made in that version writes only the fields it knows.
    storage.set(
      old,
      JSON.stringify({ "AGENTS.md": { text: "Plans next week.", base: draft.base } }),
    );
    await open(20);
    const { endGone } = await import("../src/bots/forget-typed.ts");
    await act(async () => endGone("engine-a", [{ id: "pip", createdAt: 20 }]));
    expect(field().props.value).toBe("Plans next week.");
    await open(30);
    expect(field().props.value).toBe("Waters the beds.");
    expect(writes).toEqual([]);
  });

  it("#7413: the first bot list after an update keeps both undated drafts with that bot alone", async () => {
    const old = "clawtrate.instructions-draft.engine-a\npip";
    storage.set(
      old,
      JSON.stringify({
        "AGENTS.md": {
          text: "Plans my week.",
          base: { ...read("AGENTS.md", "Waters the beds."), updatedAt: 1 },
        },
        "SOUL.md": { text: "Cheerful.", base: read("SOUL.md", "Calm.") },
      }),
    );
    // An editor already on screen mounts before the shell's first list effect.
    const page = await open(20);
    expect(field().props.value).toBe("Plans my week.");
    expect(button("Save")!.props.disabled).toBe(false);
    const { endGone } = await import("../src/bots/forget-typed.ts");
    await act(async () => endGone("engine-a", [{ id: "pip", createdAt: 20 }]));
    expect(JSON.parse(storage.get(old)!)["SOUL.md"].createdAt).toBe(20);
    expect(page.hasUnsaved("engine-a", "pip", "SOUL.md", 20)).toBe(true);
    expect(page.hasUnsaved("engine-a", "pip")).toBe(false);
    await open(20);
    expect(field().props.value).toBe("Plans my week.");
    const replacement = await open(30);
    expect(field().props.value).toBe("Waters the beds.");
    expect(replacement.hasUnsaved("engine-a", "pip", "SOUL.md", 30)).toBe(false);
    expect(writes).toEqual([]);
  });

  it("#7413: an older draft stays with a bot whose clock is five minutes ahead", async () => {
    const old = "clawtrate.instructions-draft.engine-a\npip";
    const keptAt = 1_700_000_000_000;
    const createdAt = keptAt + 5 * 60_000;
    storage.set(
      old,
      JSON.stringify({
        "AGENTS.md": {
          text: "Plans my week.",
          base: read("AGENTS.md", "Waters the beds."),
          keptAt,
        },
      }),
    );
    await open(createdAt);
    const { endGone } = await import("../src/bots/forget-typed.ts");
    await act(async () => endGone("engine-a", [{ id: "pip", createdAt }]));
    expect(field().props.value).toBe("Plans my week.");
    expect(JSON.parse(storage.get(old)!)["AGENTS.md"].createdAt).toBe(createdAt);
    await open(createdAt + 1);
    expect(field().props.value).toBe("Waters the beds.");
    expect(writes).toEqual([]);
  });

  it("#7413: only a draft more than a day older than the bot is excluded on update", async () => {
    const old = "clawtrate.instructions-draft.engine-a\npip";
    const createdAt = 20 + 24 * 60 * 60_000;
    storage.set(
      old,
      JSON.stringify({
        "AGENTS.md": {
          text: "Plans my week.",
          base: read("AGENTS.md", "Waters the beds."),
          keptAt: 19,
        },
        "SOUL.md": { text: "Cheerful.", base: read("SOUL.md", "Calm."), keptAt: 20 },
      }),
    );
    const page = await open(createdAt);
    const { endGone } = await import("../src/bots/forget-typed.ts");
    await act(async () => endGone("engine-a", [{ id: "pip", createdAt }]));
    expect(JSON.parse(storage.get(old)!)["SOUL.md"].createdAt).toBe(createdAt);
    expect(field().props.value).toBe("Waters the beds.");
    expect(page.hasUnsaved("engine-a", "pip", "AGENTS.md", createdAt)).toBe(false);
    expect(page.hasUnsaved("engine-a", "pip", "SOUL.md", createdAt)).toBe(true);
    expect(writes).toEqual([]);
  });

  it("#7413: a full list adopts drafts for unopened bots and leaves unseen bots alone", async () => {
    const old = "clawtrate.instructions-draft.engine-a\n";
    const draft = JSON.stringify({
      "AGENTS.md": { text: "Plans my week.", base: read("AGENTS.md", "Waters the beds.") },
    });
    storage.set(old + "pip", draft);
    storage.set(old + "moss", draft);
    vi.resetModules();
    const { MAX_BOTS } = await import("@clawtrate/core");
    const { endGone } = await import("../src/bots/forget-typed.ts");
    const others = Array.from({ length: MAX_BOTS - 1 }, (_, n) => ({ id: `bot-${n}` }));
    endGone("engine-a", [{ id: "pip", createdAt: 20 }, ...others]);
    expect(JSON.parse(storage.get(old + "pip")!)["AGENTS.md"].createdAt).toBe(20);
    expect(storage.get(old + "moss")).toBe(draft);
    await open(30);
    expect(field().props.value).toBe("Waters the beds.");
    await open(20);
    expect(field().props.value).toBe("Plans my week.");
  });

  it("#1474: unsaved instructions of any number of bots all stay, the first typed too", async () => {
    await open();
    await type("Plans my week.");
    // The same page, typed in for forty more bots.
    const drafts = await open();
    const kept = storage.get("clawtrate.instructions-draft.engine-a\npip")!;
    for (let bot = 0; bot < 40; bot++)
      storage.set(`clawtrate.instructions-draft.engine-a\nbot-${bot}`, kept);
    for (let bot = 0; bot < 40; bot++)
      expect(drafts.hasUnsaved("engine-a", `bot-${bot}`)).toBe(true);
    await type("Plans my week and my garden.");
    const after = await open();
    expect(field().props.value).toBe("Plans my week and my garden.");
    for (let bot = 0; bot < 40; bot++)
      expect(after.hasUnsaved("engine-a", `bot-${bot}`)).toBe(true);
  });
});
