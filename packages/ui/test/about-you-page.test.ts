// Settings › General's About you row and its page, mounted in Settings on a real in-process engine:
// the row counts what the page lists, also on the way back; Undo puts a fact back; a list the engine
// refuses, or an older one doesn't know, has no row; one it can't read has a row with no number. The
// row is there as General opens, and the way back waits while a change is out.
import type { BridgeCommand, ClawtrateBridge, MemoryItems } from "@clawtrate/core";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { bot, engine, peer } from "../../engine-client/test/engine.ts";
import { BridgeProvider, useClawtrateState } from "../src/bridge.tsx";
import { ABOUT_YOU_DRAFT } from "../src/memory/EngineMemory.tsx";
import { Settings } from "../src/Settings.tsx";
import { AboutYouPage } from "../src/settings/AboutYouPage.tsx";
import type { SettingsSection } from "../src/settings-meta.ts";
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

const TEA = "Likes tea.";
const JAZZ = "Likes jazz.";

/** The words drawn under `node`, a line for each piece. */
function words(node: Instance | string): string {
  if (typeof node === "string") return node;
  const { children } = node as unknown as { children: (Instance | string)[] };
  return children.map(words).join("");
}

function Page({ section }: { section: SettingsSection }) {
  const state = useClawtrateState();
  return createElement(Settings, {
    connection: state.connection,
    info: { kind: "desktop", version: "1.0.0", readOnly: false } as never,
    accounts: state.accounts,
    bots: state.bots,
    waitingMessages: "",
    initialSection: section,
    updateReading: {
      snapshot: null,
      localChoice: null,
      working: false,
      message: null,
      pending: null,
    } as never,
    onClose: () => {},
  });
}

const nothing = () => {};
/** The page without Settings around it: there its Add button is drawn in a DOM node, here in place. */
function Alone() {
  const { connection } = useClawtrateState();
  return createElement(AboutYouPage, {
    connection,
    announce: nothing,
    onList: nothing,
    onBusy: nothing,
  });
}

/**
 * Settings on an engine whose profile holds `profile`; `refuse` answers for the engine, and `older`
 * lists as one from before #6382 does, and doesn't know Add's call (#6451).
 */
async function general(
  profile: string,
  refuse?: (command: BridgeCommand) => string | undefined | Promise<undefined>,
  section: SettingsSection = "general",
  older = false,
  page = createElement(Page, { section }),
) {
  const { address, home } = await engine([]);
  mkdirSync(join(home, "profile"), { recursive: true });
  const write = (text: string) => writeFileSync(join(home, "profile", "USER.md"), text);
  write(profile);
  const me = await peer(address, {
    rewrite: (frame) => {
      if (older && frame.kind === "profile.memory.write") frame.kind = "profile.memory.later";
    },
  });
  const botId = await bot(me, "Ada", "Helps with the garden.");
  writeFileSync(join(home, "bots", botId, "MEMORY.md"), "- Tomatoes by the wall.\n");
  const real = bridgeFor(me);
  const sent: string[] = [];
  const bridge = {
    ...real,
    invoke: async (command: BridgeCommand) => {
      sent.push(command.type);
      const reason = await refuse?.(command);
      if (reason !== undefined) throw new Error(reason);
      const answer = await real.invoke(command);
      if (!older || command.type !== "listProfileItems") return answer;
      const { items, unread } = answer as MemoryItems;
      return { items: items.map(({ revision: _revision, ...item }) => item), unread };
    },
  } as ClawtrateBridge;
  let drawn!: Renderer;
  await act(async () => {
    drawn = create(createElement(BridgeProvider, { bridge, children: page }));
  });
  onTestFinished(() => act(() => drawn.unmount()));
  /** Waits, letting React take what comes, until `read` gives something. */
  const shown = async <T>(read: () => T | undefined | null | false): Promise<T> => {
    for (let tries = 0; tries < 400; tries++) {
      const value = read();
      if (value) return value;
      await act(() => new Promise<void>((resolve) => setTimeout(resolve, 5)));
    }
    throw new Error(`never shown: ${words(drawn.root)}`);
  };
  const buttons = (test: (node: Instance) => boolean) =>
    drawn.root.findAll((node) => node.type === "button" && test(node));
  const editor = () => drawn.root.findAll((node) => node.type === "textarea")[0];
  const row = () => buttons((node) => node.props["data-testid"] === "about-you-row")[0];
  const press = async (test: (node: Instance) => boolean) => {
    const button = await shown(() => buttons(test)[0]);
    await act(async () => (button.props.onClick as () => void)());
  };
  return {
    write,
    sent,
    shown,
    row,
    /** The row's number, once the engine has answered `reads` lists. */
    count: async () => words(await shown(row)).replace(/^About youWhat .* chats\./, ""),
    open: () => press((node) => node.props["data-testid"] === "about-you-row"),
    back: () => press((node) => node.props["aria-label"] === "Back to General"),
    press: (name: string) => press((node) => words(node) === name),
    /** Whether the way back to General waits. */
    backWaits: () =>
      buttons((node) => node.props["aria-label"] === "Back to General")[0]!.props.disabled,
    facts: () =>
      drawn.root
        .findAll((node) => node.type === "li" && node.props.className === "b-note memory-item")
        .map((node) => words(node)),
    text: () => words(drawn.root),
    file: () => readFileSync(join(home, "profile", "USER.md"), "utf8"),
    /** What the open editor holds; undefined while none is open. */
    typed: () => editor()?.props.value as string | undefined,
    type: async (value: string) => {
      const change = editor()!.props.onChange as (event: unknown) => void;
      await act(async () => change({ target: { value } }));
    },
    save: async () => {
      const [form] = drawn.root.findAll((node) => node.type === "form");
      const submit = form!.props.onSubmit as (event: unknown) => void;
      await act(async () => submit({ preventDefault: () => {} }));
    },
  };
}

describe("#4658: About you in Settings › General", () => {
  it("#4658: the row counts the page's list, also after a Forget and its Undo, and never a bot's own memory", async () => {
    const page = await general(`- ${TEA}\n- ${JAZZ}\n`);
    expect(await page.count()).toBe("2 facts");
    await page.open();
    await page.shown(() => page.facts().length === 2);
    expect(page.text()).toContain("Shared with every bot that uses your profile.");
    expect(page.text()).not.toContain("Tomatoes");

    await page.press("Forget");
    await page.shown(() => page.facts().length === 1);
    await page.back();
    // At once, from what the page last listed.
    expect(words(page.row()!)).toContain("1 fact");
    expect(await page.count()).toBe("1 fact");

    await page.open();
    await page.shown(() => page.facts().length === 1);
    await page.press("Forget");
    await page.shown(() => page.text().includes("Nothing saved yet."));
    await page.press("Undo");
    const [fact] = await page.shown(() => page.facts().length === 1 && page.facts());
    // Back as it was: nothing says who wrote it first, and Undo doesn't make it theirs (#6390).
    expect(fact).toMatch(/^Likes jazz\.Earlier/);
    await page.back();
    expect(await page.count()).toBe("1 fact");
  });

  it("#4658: General reads the count again on the way back, so a change from elsewhere shows too", async () => {
    const page = await general("");
    expect(await page.count()).toBe("None yet");
    await page.open();
    await page.shown(() => page.text().includes("Nothing saved yet."));
    page.write(`- ${TEA}\n`);
    await page.back();
    await page.shown(() => words(page.row()!).includes("1 fact"));
  });

  it("#4658: the row is there as General opens, from a read as Settings opened, and stays on another visit", async () => {
    const page = await general(`- ${TEA}\n`, undefined, "appearance");
    await page.shown(() => page.sent.includes("listProfileItems"));
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)));
    for (let visit = 0; visit < 2; visit++) {
      await page.press("General");
      expect(words(page.row()!)).toContain("1 fact");
      await page.press("Appearance");
      expect(page.row()).toBeUndefined();
    }
    // Read again on each visit to General, and not on leaving it.
    expect(page.sent.filter((type) => type === "listProfileItems")).toHaveLength(3);
  });

  it("#4658: Back waits while a Forget is out, so its Undo is there after", async () => {
    let answer!: () => void;
    const held = new Promise<undefined>((resolve) => (answer = () => resolve(undefined)));
    const page = await general(`- ${TEA}\n`, (command) =>
      command.type === "removeMemoryItem" ? held : undefined,
    );
    await page.open();
    await page.shown(() => page.facts().length === 1);
    expect(page.backWaits()).toBe(false);
    await page.press("Forget");
    expect(page.backWaits()).toBe(true);
    await act(async () => answer());
    await page.shown(() => page.text().includes("Undo"));
    expect(page.backWaits()).toBe(false);
  });

  it("#4658: a list refused while its page is open takes the facts off it, and the row with them", async () => {
    let refused = false;
    const page = await general(`- ${TEA}\n- ${JAZZ}\n`, (command) =>
      refused && command.type === "listProfileItems"
        ? "Only the owner can see their profile."
        : undefined,
    );
    await page.open();
    await page.shown(() => page.facts().length === 2);
    refused = true;
    // The list is read again after a change.
    await page.press("Forget");
    await page.shown(() => page.text().includes("Only the owner can see their profile."));
    expect(page.facts()).toEqual([]);
    expect(page.text()).not.toContain(JAZZ);
    await page.back();
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)));
    expect(page.row()).toBeUndefined();
  });

  it("#4658: there is no row where the engine refuses the list, or doesn't know it", async () => {
    for (const reason of ["Only the owner can see their profile.", "unknown command"]) {
      const page = await general(`- ${TEA}\n`, (command) =>
        command.type === "listProfileItems" ? reason : undefined,
      );
      await page.shown(() => page.sent.includes("listProfileItems"));
      await act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)));
      expect(page.row()).toBeUndefined();
      expect(page.text()).not.toMatch(/About you|Personalization|fact/);
      expect(page.text()).toContain("Stop a reply that runs longer than");
    }
  });

  it("#4658: a profile that can't be read has a row with no number, and the page says why", async () => {
    const page = await general(`- ${TEA}\n`.repeat(100_000));
    expect(await page.count()).toBe("");
    await page.open();
    await page.shown(() => page.text().includes("Couldn't read this. The file is too large."));
    expect(page.text()).not.toContain("Nothing saved yet.");
  });
});

describe("#6382: a fact edited in About you", () => {
  const PLAN = "See [the plan](https://example.com/plan).";
  const PROFILE = `- ${PLAN}\n- ${JAZZ}\n`;

  it("#6382: Save keeps the link, and a refused edit keeps the draft", async () => {
    const page = await general(PROFILE);
    await page.open();
    await page.shown(() => page.facts().length === 2);
    expect(page.text()).toContain("See the plan.");

    // Nothing typed: Save closes the editor and asks the engine for nothing.
    await page.press("Edit");
    expect(await page.shown(page.typed)).toBe(PLAN);
    await page.save();
    expect(page.typed()).toBeUndefined();
    expect(page.sent).not.toContain("editMemoryItemSource");
    expect(page.file()).toBe(PROFILE);

    await page.press("Edit");
    await page.shown(page.typed);
    await page.type(PLAN.replace("See", "Read"));
    await page.save();
    await page.shown(() => page.text().includes("Read the plan."));
    const saved = PROFILE.replace("See", "Read");
    expect(page.file()).toBe(saved);

    // One that would be two facts is refused, and what was typed stays.
    await page.press("Edit");
    await page.shown(page.typed);
    const two = "Read it first.\n- Likes tea.";
    await page.type(two);
    await page.save();
    await page.shown(() =>
      page.text().includes("That would become more than one note, so it wasn't saved."),
    );
    expect(page.typed()).toBe(two);
    expect(page.file()).toBe(saved);

    // Only the address changed meanwhile: that change stays, and so does the text.
    const elsewhere = saved.replace("/plan)", "/plan-2)");
    page.write(elsewhere);
    await page.type("See my plan.");
    await page.save();
    await page.shown(() => page.text().includes("That memory changed since it was listed."));
    await page.shown(() =>
      page.text().includes("This changed while you were editing. Your text is kept here."),
    );
    expect(page.typed()).toBe("See my plan.");
    expect(page.file()).toBe(elsewhere);
  });

  it("#6556: an edit that reads like another fact says so and stays there to correct", async () => {
    const page = await general(PROFILE);
    await page.open();
    await page.shown(() => page.facts().length === 2);
    await page.press("Edit");
    await page.shown(page.typed);
    await page.type(JAZZ);
    await page.save();
    await page.shown(() =>
      page
        .text()
        .includes("Another note already says this. Change the words, or forget one of the two."),
    );
    expect(page.typed()).toBe(JAZZ);
    expect(page.file()).toBe(PROFILE);

    await page.type(`${PLAN} And jazz.`);
    await page.save();
    await page.shown(() => page.text().includes("See the plan. And jazz."));
    expect(page.typed()).toBeUndefined();
    expect(page.file()).toBe(PROFILE.replace(PLAN, `${PLAN} And jazz.`));
  });

  it("#6382: an editor whose page closed before its fact was read doesn't open on the next visit", async () => {
    let answer!: () => void;
    const held = new Promise<undefined>((resolve) => (answer = () => resolve(undefined)));
    const page = await general(PROFILE, (command) =>
      command.type === "readMemoryItemSource" ? held : undefined,
    );
    await page.open();
    await page.shown(() => page.facts().length === 2);
    await page.press("Edit");
    await page.back();
    await act(async () => answer());
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)));
    await page.open();
    await page.shown(() => page.facts().length === 2);
    expect(page.typed()).toBeUndefined();
  });

  it("#6382: a kept draft holds what the person typed, and no copy of their file", () => {
    const item = {
      id: "plan",
      revision: "one",
      scope: "personal",
      file: "USER.md",
      text: "See the plan.",
      source: { by: "earlier" },
      updatedAt: 1,
    } as const;
    const { typed, stored, parse } = ABOUT_YOU_DRAFT;
    expect(typed({ item, source: PLAN, text: PLAN })).toBe(false);
    expect(stored!({ item, source: PLAN, text: PLAN })).toBeNull();
    const kept = stored!({ item, source: PLAN, text: "See it." });
    expect(kept).toEqual({ item, source: null, text: "See it." });
    expect(typed(kept)).toBe(true);
    expect(parse({ ...kept })).toEqual(kept);
    // One an older app kept began as the page's plain words: it is told apart.
    expect(parse({ item, text: "See it." })).toEqual({ item, text: "See it." });
  });

  it("#6382: with an engine from before, Edit says what to update and opens nothing", async () => {
    const page = await general(PROFILE, undefined, "general", true);
    await page.open();
    await page.shown(() => page.facts().length === 2);
    await page.press("Edit");
    await page.shown(() => /Update Clawtrate on .+ to make this change\./.test(page.text()));
    expect(page.typed()).toBeUndefined();
    expect(page.sent).not.toContain("changeProfileItem");
  });
});

describe("#6451: a fact added in About you", () => {
  it("#6451: an engine from before that can't keep its link says so, and the draft stays", async () => {
    const profile = "- See [the plan](https://example.com/one).\n";
    const page = await general(profile, undefined, "general", true, createElement(Alone));
    await page.shown(() => page.facts().length === 1);
    await page.press("Add fact");
    await page.shown(() => page.typed() === "");
    const text = "See [the plan](https://example.com/two).";
    await page.type(text);
    await page.save();
    await page.shown(() =>
      page
        .text()
        .includes(
          "Update Clawtrate on your bots' machine to keep line breaks, spacing, links and formatting.",
        ),
    );
    expect(page.typed()).toBe(text);
    expect(page.file()).toBe(profile);

    await page.type("Likes tea.");
    await page.save();
    await page.shown(() => page.facts().length === 2);
    expect(page.typed()).toBeUndefined();
    expect(page.file()).toBe(`${profile}\n- Likes tea.\n`);
  });
});

describe("#6390: Undo of a Forget in About you", () => {
  const PLAN = "- See [the plan](https://example.com/plan).\n";

  it("#6390: the exact fact is back in its place, as whoever saved it", async () => {
    const profile = `${PLAN}- ${JAZZ}\n`;
    const page = await general(profile);
    await page.open();
    const before = await page.shown(() => page.facts().length === 2 && page.facts());
    await page.press("Forget");
    await page.shown(() => page.facts().length === 1);
    expect(page.file()).toBe(`- ${JAZZ}\n`);
    await page.press("Undo");
    await page.shown(() => page.facts().length === 2);
    expect(page.file()).toBe(profile);
    expect(page.facts()).toEqual(before);
  });

  it("#6390: a fact too large to forget says so and names its file before anyone tries", async () => {
    const page = await general(`- ${"a".repeat(48 * 1024)}\n- ${JAZZ}\n`);
    await page.open();
    const [large, jazz] = await page.shown(() => page.facts().length === 2 && page.facts());
    expect(large).toMatch(
      /This note is too large to forget here\. Edit the original file to remove it\. USER\.mdEdit$/,
    );
    expect(large).not.toContain("Forget");
    expect(large).toContain("Edit");
    expect(jazz).toContain("Forget");
    expect(jazz).not.toContain("too large");
  });

  it("#6390: when the file changed since, it stays, and the forgotten fact is there to copy", async () => {
    const page = await general(`${PLAN}- ${JAZZ}\n`);
    await page.open();
    await page.shown(() => page.facts().length === 2);
    await page.press("Forget");
    await page.shown(() => page.facts().length === 1);
    page.write(`- ${TEA}\n`);
    await page.press("Undo");
    const why =
      "Your profile changed in the meantime, so this note wasn't put back. You can still copy it.";
    await page.shown(() => page.text().includes(why));
    expect(page.typed()).toBe("See [the plan](https://example.com/plan).");
    expect(page.file()).toBe(`- ${TEA}\n`);
    // It stays until it is dismissed, also once it was copied.
    const writeText = vi.fn(async (_text: string) => {});
    vi.stubGlobal("isSecureContext", true);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    await page.press("Copy");
    await page.shown(() => writeText.mock.calls.length === 1);
    expect(writeText).toHaveBeenCalledWith("See [the plan](https://example.com/plan).");
    expect(page.text()).toContain(why);
    await page.press("Dismiss");
    expect(page.typed()).toBeUndefined();
  });

  it("#6390: with an engine from before, Forget and Undo go on as they were", async () => {
    const page = await general(`${PLAN}- ${JAZZ}\n`, undefined, "general", true);
    await page.open();
    await page.shown(() => page.facts().length === 2);
    await page.press("Forget");
    await page.shown(() => page.facts().length === 1);
    expect(page.file()).toBe(`- ${JAZZ}\n`);
    await page.press("Undo");
    await page.shown(() => page.facts().length === 2);
    expect(page.file()).toContain("See the plan.");
    expect(page.sent).not.toContain("removeMemoryItem");
  });
});
