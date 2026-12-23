// Settings › General's About you row and its page, mounted in Settings on a real in-process engine:
// the row counts what the page lists, also on the way back; Undo puts a fact back; a list the engine
// refuses, or an older one doesn't know, has no row; one it can't read has a row with no number. The
// row is there as General opens, and the way back waits while a change is out.
import type { BridgeCommand, ClawtrateBridge } from "@clawtrate/core";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { bot, engine, peer } from "../../engine-client/test/engine.ts";
import { BridgeProvider, useClawtrateState } from "../src/bridge.tsx";
import { Settings } from "../src/Settings.tsx";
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

/** Settings on an engine whose profile holds `profile`; `refuse` answers for the engine. */
async function general(
  profile: string,
  refuse?: (command: BridgeCommand) => string | undefined | Promise<undefined>,
  section: SettingsSection = "general",
) {
  const { address, home } = await engine([]);
  mkdirSync(join(home, "profile"), { recursive: true });
  const write = (text: string) => writeFileSync(join(home, "profile", "USER.md"), text);
  write(profile);
  const me = await peer(address);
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
      return real.invoke(command);
    },
  } as ClawtrateBridge;
  let drawn!: Renderer;
  await act(async () => {
    drawn = create(
      createElement(BridgeProvider, { bridge, children: createElement(Page, { section }) }),
    );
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
    expect(fact).toMatch(/^Likes jazz\.You · /);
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
      command.type === "changeProfileItem" ? held : undefined,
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
