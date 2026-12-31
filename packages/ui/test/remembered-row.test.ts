// A "Remembered" row in a chat beside the bot's open Memory page (#6687), both drawn on a real
// in-process engine whose bot saves with its own `remember` tool. The row is of the one entry its
// call saved, whatever that entry or another reads now. Every name and text is invented.
import type { ScriptStep } from "@clawtrate/agents";
import {
  initialState,
  type BridgeCommand,
  type ClawtrateBridge,
  type MemoryEntry,
} from "@clawtrate/core";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { bot, engine, peer, stamp, until } from "../../engine-client/test/engine.ts";
import { ActionEnvContext, ChangeLines, type ActionEnv } from "../src/actions/ActionCards.tsx";
import { setBotSettingsOpener } from "../src/bots/settings-request.ts";
import { BridgeProvider, useClawtrateState } from "../src/bridge.tsx";
import { EngineMemory } from "../src/memory/EngineMemory.tsx";
import { MemoryReceipts } from "../src/memory/MemoryReceipt.tsx";
import {
  act,
  bridgeFor,
  create,
  setUpRailWorld,
  type Instance,
  type Renderer,
} from "./rail-harness.ts";

setUpRailWorld();
vi.stubGlobal("cancelAnimationFrame", () => {});

const AMBER = "The parcel ribbon is amber.";
const BLUE = "The parcel ribbon is blue.";

const saves = (id: string, text: string, scope = "bot"): ScriptStep => ({
  type: "tool",
  id,
  tool: "remember",
  input: { scope, text },
});

/** The words drawn under `node`. */
function words(node: Instance | string): string {
  if (typeof node === "string") return node;
  const { children } = node as unknown as { children: (Instance | string)[] };
  return children.map(words).join("");
}

function Panel({ botId, asked }: { botId: string; asked: string | null }) {
  const { connection } = useClawtrateState();
  return createElement(EngineMemory, {
    connection,
    botId,
    missingFolder: undefined,
    visible: true,
    name: "Ada",
    announce: () => {},
    onBack: () => {},
    asked,
  });
}

it("#7497: Memory looks up chat names once and draws only the notes on screen", async () => {
  let names = 0;
  const tasks = Array.from({ length: 200 }, (_, i) => ({
    get key() {
      names++;
      return String(i);
    },
    title: `Chat ${i}`,
  }));
  let state = {
    ...initialState,
    connection: {
      ...initialState.connection,
      status: "connected",
      engine: true,
      gatewayId: "garden",
    },
    bots: [{ id: "ada", name: "Ada" }],
    tasksByBot: { ada: tasks },
  };
  const drawn = new Set<number>();
  const items = tasks.map((_, i) => ({
    id: String(i),
    text: `Note ${i}.`,
    scope: "bot",
    updatedAt: 1,
    get source() {
      drawn.add(i);
      return { by: "bot", botId: "ada", taskId: String(199 - i) };
    },
  }));
  const bridge = {
    getState: () => state,
    subscribe: () => () => {},
    invoke: async ({ type }: BridgeCommand) =>
      type === "listMemoryItems" ? { items, unread: [] } : { files: [] },
  } as unknown as ClawtrateBridge;
  const page = () =>
    createElement(BridgeProvider, {
      bridge,
      children: createElement(Panel, { botId: "ada", asked: null }),
    });
  let tree!: Renderer;
  await act(async () => {
    tree = create(page());
  });
  expect(words(tree.root)).toContain("Ada in Chat 199");
  expect(names).toBeLessThanOrEqual(2 * tasks.length);
  expect(drawn.size).toBe(10);
  names = 0;
  await act(async () => tree.update(page()));
  expect(names).toBe(0);
  state = {
    ...state,
    tasksByBot: { ada: [...tasks.slice(0, -1), { key: "199", title: "Garden" }] },
  };
  await act(async () => tree.update(page()));
  expect(words(tree.root)).toContain("Ada in Garden");
  const [more] = tree.root.findAll(
    (node) => node.type === "button" && words(node) === "Show all 200",
  );
  await act(async () => (more!.props.onClick as () => void)());
  expect(drawn.size).toBe(200);
  expect(words(tree.root)).toContain("Note 199.");
});

/** An engine whose bot made `calls` in one turn, its files holding `own` and the profile `yours`. */
async function setUp(calls: ScriptStep[], { own = "", yours = "" } = {}) {
  const server = await engine([[...calls, { type: "say", pieces: ["Noted."] }]]);
  const me = await peer(server.address);
  const botId = await bot(me);
  const file = join(server.home, "bots", botId, "MEMORY.md");
  const profile = join(server.home, "profile", "USER.md");
  mkdirSync(join(server.home, "profile"), { recursive: true });
  if (own) writeFileSync(file, own);
  if (yours) writeFileSync(profile, yours);
  const { key } = await me.apply({ type: "createTask", botId, text: "Remember.", label: null });
  await me.apply({ type: "openSession", key });
  await until(me.client, (state) => state.transcripts[key]?.runs[0]?.state === "completed");
  const at = stamp(me.client);
  const items = async () => (await me.apply({ type: "listMemoryItems", botId })).items;
  const entry = async (text: string, scope?: string): Promise<MemoryEntry> => {
    const found = (await items()).filter(
      (each) => each.text === text && (scope === undefined || each.scope === scope),
    );
    expect(found).toHaveLength(1);
    return found[0]!;
  };
  const sent: string[] = [];
  const requests: BridgeCommand[] = [];
  /** Answers in place of the engine: an engine from before, or one a command never reaches. */
  let refuse: (command: BridgeCommand) => string | undefined = () => undefined;
  const real = bridgeFor(me);
  const bridge = {
    ...real,
    invoke: async (command: BridgeCommand) => {
      sent.push(command.type);
      requests.push(command);
      const reason = refuse(command);
      if (reason !== undefined) throw new Error(reason);
      return real.invoke(command);
    },
  } as ClawtrateBridge;

  /** Draws the chat's rows, beside the Memory page unless `panel` is false. */
  const draw = async ({ panel = true, readOnly = false, asked = null as string | null } = {}) => {
    const run = me.client.state.transcripts[key]!.runs[0]!;
    const env: ActionEnv = {
      taskKey: key,
      sessionKey: key,
      ctx: { quiet: true },
      stepOf: (call) => {
        const step = run.steps.find((each) => each.toolCallId === call.id);
        return step && { step, runId: run.id };
      },
      rawState: () => {
        throw new Error("Nothing is opened.");
      },
      lost: false,
      readOnly,
      effort: null,
      arriving: () => "first",
      drew: () => {},
      on: "this Mac",
    };
    let tree!: Renderer;
    await act(async () => {
      const rows = createElement(
        ActionEnvContext.Provider,
        { value: env },
        createElement(ChangeLines, { run }),
        createElement(MemoryReceipts, { run }),
      );
      const page = panel ? createElement(Panel, { botId, asked }) : null;
      const children = createElement("main", null, rows, page);
      tree = create(createElement(BridgeProvider, { bridge, children }));
    });
    let gone = false;
    const leave = async () => {
      if (gone) return;
      gone = true;
      await act(() => tree.unmount());
    };
    onTestFinished(leave);
    const tick = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 5)));
    const shown = async <T>(read: () => T | undefined | null | false): Promise<T> => {
      for (let tries = 0; tries < 400; tries++) {
        const value = read();
        if (value) return value;
        await tick();
      }
      throw new Error(`never shown: ${words(tree.root)}`);
    };
    const lines = () =>
      tree.root.findAll(
        (node) => node.type === "details" && node.props["data-testid"] === "memory-line",
      );
    const own = (n: number) => lines()[n]!;
    const buttons = (within: Instance, name: string) =>
      within.findAll((node) => node.type === "button" && words(node) === name);
    const press = async (button: Instance) => {
      await act(async () => (button.props.onClick as () => void)());
    };
    const row = (n: number) => ({
      text: () => words(own(n)),
      /** Opens the row, or folds it. */
      open: (open = true) =>
        act(async () =>
          (own(n).props.onToggle as (event: unknown) => void)({ currentTarget: { open } }),
        ),
      has: (name: string) => buttons(own(n), name).length > 0,
      shows: (text: string) => shown(() => words(own(n)).includes(text)),
      offers: (name: string) => shown(() => buttons(own(n), name)[0]),
      press: async (name: string) => press(await shown(() => buttons(own(n), name)[0])),
    });
    const page = () => tree.root.findAllByProps({ "data-testid": "memory-page" })[0]!;
    const editor = () => page().findAll((node) => node.type === "textarea")[0];
    return {
      row,
      receipt: (state: string) =>
        shown(
          () =>
            tree.root.findAllByProps({ "data-testid": "memory-receipt", "data-state": state })[0],
        ),
      rows: () => lines().length,
      /** What the Memory page's open editor holds. */
      editing: async () => (await shown(editor)).props.value,
      typeAndSave: async (text: string) => {
        const change = editor()!.props.onChange as (event: unknown) => void;
        await act(async () => change({ target: { value: text } }));
        const submit = page().findAll((node) => node.type === "form")[0]!.props.onSubmit;
        await act(async () => (submit as (event: unknown) => void)({ preventDefault: () => {} }));
      },
      leave,
      tick,
      /** Presses Forget on the Memory page's row `n`. */
      forget: async (n: number, previous?: Instance) => {
        const button = await shown(() => {
          const current = buttons(page(), "Forget")[n];
          return current !== previous && current;
        });
        await press(button);
        return button;
      },
      says: (text: string) => shown(() => words(page()).includes(text)),
      /** What the Memory page lists, once it lists `count`. */
      panel: (count: number) =>
        shown(() => {
          const rows = page().findAll(
            (node) => node.type === "li" && node.props.className === "b-note memory-item",
          );
          return rows.length === count && rows.map((each) => words(each.findAll(isText)[0]!));
        }),
    };
  };
  return {
    me,
    botId,
    key,
    sent,
    requests,
    draw,
    items,
    entry,
    refuse: (by: typeof refuse) => void (refuse = by),
    file: () => readFileSync(file, "utf8"),
    profile: () => readFileSync(profile, "utf8"),
    write: (text: string) => writeFileSync(file, text),
    edit: async (from: string, to: string, scope?: string) => {
      const { id, revision } = await entry(from, scope);
      await me.apply({
        type: "editMemoryItemSource",
        botId,
        id,
        revision: revision!,
        text: to,
        stamp: at,
      });
    },
    add: (scope: "personal" | "bot", text: string) =>
      me.apply({ type: "addMemoryItem", botId, scope, text, typed: true, stamp: at }),
    remove: async (text: string, scope?: string) => {
      const { id, revision } = await entry(text, scope);
      return me.apply({
        type: "removeMemoryItem",
        botId,
        id,
        revision: revision!,
        stamp: at,
      });
    },
  };
}
const isText = (node: Instance) => node.type === "p";

it("#7493: editing a bot's correction in Memory takes Undo off the open chat receipt", async () => {
  const input = { scope: "bot", item: AMBER, text: BLUE };
  const e = await setUp([{ type: "tool", id: "replace", tool: "replace_memory", input }], {
    own: `- ${AMBER}\n`,
  });
  const { entryId } = await e.entry(BLUE);
  const chat = await e.draw({ asked: entryId! });
  expect(words(await chat.receipt("done"))).toContain("Undo");
  expect(await chat.editing()).toBe(BLUE);
  const newer = "The parcel ribbon is green.";
  await chat.typeAndSave(newer);
  const changed = await chat.receipt("changed");
  expect(words(changed)).toContain(newer);
  expect(words(changed)).not.toContain("Undo");
  await chat.forget(0);
  expect(words(await chat.receipt("gone"))).not.toContain("Undo");
  expect(e.sent).not.toContain("undoMemoryChange");
});

it("#7309: Memory says when an open chat gets a change and what stays as it was", async () => {
  const e = await setUp([saves("amber", AMBER)]);
  const chat = await e.draw();
  await chat.says("Ada uses changes from its next run on, also in an open chat.");
  await chat.says("A run in progress can still use the old text.");
});

describe("#6687: a Remembered row is of the one entry its call saved", () => {
  it("#6687: after the entry was edited and its old words put in About you, Forget takes the edited entry and never the other", async () => {
    const e = await setUp([saves("amber", AMBER)]);
    await e.edit(AMBER, BLUE);
    await e.add("personal", AMBER);
    const chat = await e.draw();
    expect(await chat.panel(2)).toEqual([AMBER, BLUE]);
    await chat.row(0).open();
    await chat.row(0).press("Forget");
    await chat.row(0).shows("Forgot");
    expect(e.profile()).toBe(`- ${AMBER}\n`);
    expect(e.file()).not.toContain(BLUE);
    // The open page no longer lists it, with nothing pressed there.
    expect(await chat.panel(1)).toEqual([AMBER]);
  });

  it("#6687: an edited entry's row shows what it reads now, after leaving the chat too, and Undo puts it back", async () => {
    const e = await setUp([saves("amber", AMBER)]);
    await e.edit(AMBER, BLUE);
    await (await e.draw()).leave();
    const chat = await e.draw();
    await chat.row(0).open();
    await chat.row(0).shows(`It now says “${BLUE}”.`);
    const before = e.file();
    const { source, updatedAt, entryId } = await e.entry(BLUE);
    await chat.row(0).press("Forget");
    expect(await chat.panel(0)).toEqual([]);
    // Folded and opened again, its Undo is still there.
    await chat.row(0).open(false);
    await chat.row(0).open();
    await chat.row(0).press("Undo");
    await chat.row(0).shows("Put back.");
    expect(e.file()).toBe(before);
    expect(await e.entry(BLUE)).toMatchObject({ source, updatedAt, entryId });
    expect(await chat.panel(1)).toEqual([BLUE]);
    await chat.row(0).offers("Forget");
  });

  it("#6687: with the same words in two places, each row forgets its own, and Undo keeps its link and place", async () => {
    const own = "- First.\n";
    const e = await setUp([saves("mine", AMBER), saves("yours", AMBER, "personal")], {
      own,
      yours: "- Likes tea.\n",
    });
    await e.edit(AMBER, "The [parcel ribbon](https://example.com/a) is amber.", "bot");
    await e.add("bot", "Last.");
    const [file, profile] = [e.file(), e.profile()];
    const chat = await e.draw();
    await chat.row(1).open();
    await chat.row(1).press("Forget");
    await chat.row(1).offers("Undo");
    expect([e.file(), e.profile().includes(AMBER)]).toEqual([file, false]);
    await chat.row(0).open();
    await chat.row(0).press("Forget");
    await chat.row(0).offers("Undo");
    expect(e.file()).not.toContain("example.com");
    await chat.row(0).press("Undo");
    await chat.row(0).shows("Put back.");
    expect(e.file()).toBe(file);
    await chat.row(1).press("Undo");
    await chat.row(1).shows("Put back.");
    expect(e.profile()).toBe(profile);
  });

  it("#6687: once its entry was removed the row says so with nothing to press, also when the same words were saved again there", async () => {
    const e = await setUp([saves("amber", AMBER)]);
    const chat = await e.draw({ panel: false });
    await chat.row(0).open();
    await chat.row(0).offers("Forget");
    await e.remove(AMBER);
    await e.add("bot", AMBER);
    await chat.row(0).open(false);
    await chat.row(0).open();
    await chat.row(0).shows("This was already removed.");
    for (const name of ["Forget", "Edit", "Undo", "Open Memory"])
      expect(chat.row(0).has(name)).toBe(false);
    expect(e.file()).toContain(AMBER);
  });

  it("#6687: where the engine can't tell the entry, the row only opens Memory", async () => {
    const e = await setUp([saves("amber", AMBER)]);
    e.refuse(({ type }) => (type === "readRememberedEntry" ? "Unknown read." : undefined));
    const opened: string[] = [];
    onTestFinished(setBotSettingsOpener((id) => void opened.push(id)));
    const chat = await e.draw({ panel: false });
    await chat.row(0).open();
    await chat.row(0).press("Open Memory");
    expect(opened).toEqual([e.botId]);
    expect(chat.row(0).has("Forget") || chat.row(0).has("Edit")).toBe(false);
    expect(e.sent).toEqual(["readRememberedEntry"]);
  });

  it("#6687: Edit opens the editor of that very entry, though another reads the same", async () => {
    const e = await setUp([saves("amber", AMBER)]);
    await e.add("personal", AMBER);
    const asked: (string | undefined)[] = [];
    const chat = await e.draw({ panel: false });
    await chat.row(0).open();
    await chat.row(0).press("Edit");
    asked.push((await e.entry(AMBER, "bot")).entryId, (await e.entry(AMBER, "personal")).entryId);
    expect(asked).toEqual([expect.any(String), expect.any(String)]);
    expect(asked[0]).not.toBe(asked[1]);
    const page = await e.draw({ asked: asked[0]! });
    expect(await page.editing()).toBe(AMBER);
    await page.typeAndSave(BLUE);
    await page.panel(2);
    expect([e.file(), e.profile()]).toEqual([`- ${BLUE}\n`, `- ${AMBER}\n`]);
  });

  it("#6687: a device that may only look gets the words and no actions, and one found already there has no row", async () => {
    const e = await setUp([saves("amber", AMBER), saves("again", AMBER)]);
    await e.edit(AMBER, BLUE);
    const chat = await e.draw({ panel: false, readOnly: true });
    expect(chat.rows()).toBe(1);
    await chat.row(0).open();
    await chat.row(0).shows(BLUE);
    expect(chat.row(0).has("Forget") || chat.row(0).has("Edit")).toBe(false);
  });

  it("#6687: when the file changed before Undo, nothing is written over and the words stay to copy", async () => {
    const e = await setUp([saves("amber", AMBER)], { own: "- First.\n" });
    const chat = await e.draw();
    await chat.row(0).open();
    await chat.row(0).press("Forget");
    await chat.row(0).offers("Undo");
    e.write("- Another.\n");
    await chat.row(0).press("Undo");
    await chat.row(0).shows("changed in the meantime, so this note wasn't put back");
    await chat.row(0).offers("Copy");
    expect(e.file()).toBe("- Another.\n");
    await chat.row(0).press("Dismiss");
    await chat.row(0).shows("This was already removed.");
  });

  it.each(["bot", "personal"] as const)(
    "#6687: a row left open spares the same words a person saved in the entry's place, in %s",
    async (scope) => {
      const e = await setUp([saves("amber", AMBER, scope)]);
      const chat = await e.draw({ panel: false });
      const row = chat.row(0);
      await row.open();
      await row.offers("Forget");
      const original = await e.entry(AMBER, scope);
      // From another window: this one hears nothing of it.
      await e.remove(AMBER, scope);
      await e.add(scope, AMBER);
      const replacement = await e.entry(AMBER, scope);
      expect(replacement.source.by).toBe("person");
      expect(replacement.entryId).not.toBe(original.entryId);
      await row.press("Forget");
      await row.shows("This was already removed.");
      for (const name of ["Forget", "Edit", "Undo"]) expect(row.has(name)).toBe(false);
      expect((await e.items()).filter((each) => each.scope === scope)).toEqual([replacement]);
    },
  );

  it.each(["bot", "personal"] as const)(
    "#6687: an editor left open spares the same words saved in the entry's place, and keeps the draft, in %s",
    async (scope) => {
      const e = await setUp([saves("amber", AMBER, scope)]);
      const { entryId } = await e.entry(AMBER, scope);
      const page = await e.draw({ asked: entryId! });
      expect(await page.editing()).toBe(AMBER);
      await e.remove(AMBER, scope);
      await e.add(scope, AMBER);
      const replacement = await e.entry(AMBER, scope);
      await page.typeAndSave(BLUE);
      await page.panel(1);
      expect(await page.editing()).toBe(BLUE);
      expect(await e.entry(AMBER, scope)).toEqual(replacement);
    },
  );

  it("#6687: Memory's own Forget, left open, spares the same words saved in the entry's place", async () => {
    const e = await setUp([]);
    await e.add("bot", AMBER);
    const page = await e.draw();
    await page.panel(1);
    await e.remove(AMBER);
    await e.add("bot", AMBER);
    const first = await page.forget(0);
    await page.says("That memory changed since it was listed.");
    expect(e.file()).toBe(`- ${AMBER}\n`);
    // The refusal can appear before the list refreshes. The words are identical, but
    // the row is keyed by revision, so its replacement has a new Forget button.
    await page.forget(0, first);
    expect(await page.panel(0)).toEqual([]);
  });

  it("#6687: a row left open while its entry was edited elsewhere forgets nothing, then shows what it reads", async () => {
    const e = await setUp([saves("amber", AMBER)]);
    const chat = await e.draw({ panel: false });
    await chat.row(0).open();
    await chat.row(0).offers("Forget");
    await e.edit(AMBER, BLUE);
    await chat.row(0).press("Forget");
    await chat.row(0).shows(`It now says “${BLUE}”.`);
    expect(e.file()).toBe(`- ${BLUE}\n`);
    await chat.row(0).press("Forget");
    await chat.row(0).offers("Undo");
    expect(e.file()).toBe("");
  });

  it("#6687: Forget and Edit name the entry by its own id, and of two pressed at once one is refused", async () => {
    const e = await setUp([saves("amber", AMBER)]);
    const { id, revision, entryId } = await e.entry(AMBER);
    const about = { botId: e.botId, id, revision: revision!, stamp: stamp(e.me.client) };
    await expect(
      e.me.apply({ type: "removeMemoryItem", ...about, entryId: "another" }),
    ).rejects.toThrow("changed since it was listed");
    expect(e.file()).toBe(`- ${AMBER}\n`);
    const both = await Promise.allSettled([
      e.me.apply({ type: "removeMemoryItem", ...about, entryId: entryId! }),
      e.me.apply({ type: "editMemoryItemSource", ...about, entryId: entryId!, text: BLUE }),
    ]);
    expect(both.map(({ status }) => status)).toEqual(["fulfilled", "rejected"]);
    expect(e.file()).toBe("");
    const f = await setUp([saves("amber", AMBER)]);
    const chat = await f.draw({ panel: false });
    await chat.row(0).open();
    await chat.row(0).press("Forget");
    await chat.row(0).offers("Undo");
    const own = f.requests.filter(({ type }) => type === "removeMemoryItem");
    expect(own).toEqual([expect.objectContaining({ entryId: expect.any(String) })]);
  });
});

it("#7492: folding a Forgot line keeps its confirmed Undo separate from the next line", async () => {
  const e = await setUp(
    [
      { type: "tool", id: "first", tool: "forget", input: { scope: "bot", item: AMBER } },
      { type: "tool", id: "second", tool: "forget", input: { scope: "bot", item: BLUE } },
    ],
    { own: `- ${AMBER}\n- ${BLUE}\n` },
  );
  const chat = await e.draw({ panel: false });
  const row = chat.row(1);
  await row.open();
  await row.press("Undo");
  await row.shows("Put back.");
  await row.open(false);
  await row.open();
  expect(row.has("Undo")).toBe(false);
  expect(row.text()).toContain("Put back.");
  await chat.row(0).open();
  expect(chat.row(0).has("Undo")).toBe(true);
  expect(e.sent.filter((type) => type === "undoForgottenMemory")).toHaveLength(1);
});
