// What a person typed over a file picked on a bot's Knowledge page, and over one of its skills, is
// there after Back and after a restart, and never takes the room of a message's draft (#5912). The
// real pages on a real in-process engine, over a browser storage of the size Chromium's has; a
// restart is a fresh copy of the page's modules. Every name is made up.
import { gatewayStamp, type BridgeCommand } from "@clawtrate/core";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { unsentWords } from "../../../apps/desktop/src/main/unsent-words.ts";
import { tempDir } from "../../../test/temp-dir.ts";
import { bot, engine, peer, until as untilState } from "../../engine-client/test/engine.ts";
import { act, bridgeFor, create, setUpRailWorld, type Instance } from "./rail-harness.ts";

setUpRailWorld();

/** As many characters as Chromium keeps for a page, names and values together. */
const ROOM = 5 * 1024 * 1024;
const items = new Map<string, string>();
const used = () => [...items].reduce((sum, [name, value]) => sum + name.length + value.length, 0);
beforeEach(() => {
  items.clear();
  vi.resetModules();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      get length() {
        return items.size;
      },
      key: (at: number) => [...items.keys()][at] ?? null,
      getItem: (name: string) => items.get(name) ?? null,
      removeItem: (name: string) => void items.delete(name),
      setItem(name: string, value: string) {
        const was = items.get(name);
        const more = value.length - (was?.length ?? -name.length);
        if (used() + more > ROOM) throw new Error("QuotaExceededError");
        items.set(name, value);
      },
    },
  });
});
/** Whether anything the browser keeps has these words. */
const isKept = (words: string) => [...items.values()].some((value) => value.includes(words));

const words = (node: Instance | string): string =>
  typeof node === "string"
    ? node
    : (node as unknown as { children: (Instance | string)[] }).children.map(words).join("");

/** Ada, on an engine of her own, and her pages: `open` draws one from what this start has. */
async function ada() {
  const { address, home } = await engine([[{ type: "say", pieces: ["Done."] }]]);
  const me = await peer(address);
  const botId = await bot(me, "Ada", "Helps with the garden.");
  const connection = me.client.state.connection;
  const stamp = gatewayStamp(connection);
  const folder = join(home, "bots", botId);
  const nothing = () => {};
  const shared = { botId, name: "Ada", admin: true, connection, announce: nothing };
  async function open(page: "knowledge" | "skill", hold?: (command: BridgeCommand) => unknown) {
    const { BridgeProvider } = await import("../src/bridge.tsx");
    const real = bridgeFor(me);
    const bridge = {
      ...real,
      invoke: async (command: BridgeCommand) => {
        await hold?.(command);
        return real.invoke(command);
      },
    } as typeof real;
    const drawn =
      page === "knowledge"
        ? createElement((await import("../src/bots/BotKnowledge.tsx")).KnowledgePage, {
            ...{ ...shared, usesProfile: true, visible: true, activity: "", show: null },
            ...{ changes: { by: () => null, gone: () => [] }, onBack: nothing, onShow: nothing },
          })
        : createElement((await import("../src/bots/BotSkills.tsx")).SkillPage, {
            ...{ ...shared, agent: "Codex", skill: "tides", unused: false },
            ...{ onBack: nothing, onRemoved: nothing },
          });
    let tree!: ReturnType<typeof create>;
    await act(async () => {
      tree = create(createElement(BridgeProvider, { bridge, children: drawn }));
    });
    let isOpen = true;
    const close = async () => {
      if (isOpen) await act(async () => tree.unmount());
      isOpen = false;
    };
    onTestFinished(close);
    const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 5)));
    const until = async <T>(read: () => T | undefined | false): Promise<T> => {
      for (let tries = 0; tries < 400; tries++) {
        const value = read();
        if (value) return value;
        await settle();
      }
      throw new Error(`never shown: ${words(tree.root)}`);
    };
    const button = (name: string) =>
      tree.root.findAll(
        (node) =>
          node.type === "button" && (node.props["aria-label"] === name || words(node) === name),
      )[0];
    const field = () => tree.root.findAll(({ type }) => type === "textarea")[0];
    return {
      close,
      until,
      button,
      text: () => words(tree.root),
      typed: () => field()?.props.value as string | undefined,
      type: (value: string) =>
        act(async () =>
          (field()!.props.onChange as (event: unknown) => void)({ target: { value } }),
        ),
      press: async (name: string) => {
        const found = await until(() => button(name));
        await act(async () => (found.props.onClick as () => void)());
      },
      pick: (name: string, holds: string) =>
        act(async () => {
          const [picker] = tree.root.findAll(({ props }) => props.type === "file");
          const files = [new File([holds], name)];
          await (picker!.props.onChange as (event: unknown) => unknown)({ target: { files } });
          await new Promise<void>((resolve) => setTimeout(resolve, 5));
        }),
    };
  }
  const restart = () => void vi.resetModules();
  const add = (text: string) =>
    me.apply({
      ...{ type: "addBotSkill", botId, name: "tides", description: "Read the tides" },
      ...{ text, stamp },
    } as BridgeCommand);
  const file = join(folder, "skills", "tides", "SKILL.md");
  return { me, botId, folder, stamp, open, restart, add, file, engineId: stamp.gatewayId! };
}

const { giveButton } = await import("../src/bots/knowledge-words.ts");
const { NOT_KEPT } = await import("../src/bots/page-drafts.ts");
const { SKILLS_WORDS: W } = await import("../src/settings/skills-words.ts");
const GIVE = giveButton("file", "Ada");

it.each(["clear", "keep"])(
  "#8353: both windows can correct files independently across a restart (%s)",
  async (action) => {
    const s = await ada();
    const { clearFile } = await import("../src/bots/knowledge-words.ts");
    const one = await s.open("knowledge");
    s.restart();
    const two = await s.open("knowledge");
    await one.pick("beds.txt", "Beans.");
    await one.type("Broad beans.");
    await one.close();
    await two.pick("pond.txt", "Fish.");
    await two.type("Goldfish.");
    if (action === "clear") {
      await two.press(clearFile("pond.txt"));
      await two.press("Clear file");
    }
    await two.close();
    s.restart();
    const page = await s.open("knowledge");
    expect(page.typed()).toBe("Broad beans.");
    expect(page.text()).toContain("beds.txt");
    if (action === "keep") {
      await page.press("Next draft");
      expect(page.text()).toContain("pond.txt");
      expect(page.typed()).toBe("Goldfish.");
      await page.press(GIVE);
      await page.until(() => page.typed() === "");
      await page.close();
      s.restart();
      expect((await s.open("knowledge")).typed()).toBe("Broad beans.");
    }
    expect(isKept("Goldfish.")).toBe(false);
  },
);

it("#5912: a correction to a picked file is there after a restart, with its file, until it is given", async () => {
  const s = await ada();
  let page = await s.open("knowledge");
  await page.pick("beds.txt", "Bed one: beans.");
  // As it is, it can be picked again: only what the person did to it is kept.
  expect(isKept("beans")).toBe(false);
  await page.type("Bed one: broad beans.");
  await page.close();
  s.restart();
  page = await s.open("knowledge");
  expect(page.typed()).toBe("Bed one: broad beans.");
  expect(page.text()).toContain("beds.txt");
  await page.press(GIVE);
  await page.until(() => page.typed() === "");
  expect(readFileSync(join(s.folder, "references", "beds.txt"), "utf8")).toBe(
    "Bed one: broad beans.",
  );
  expect(items.size).toBe(0);
});

it("#5912: a correction goes when its file is cleared, its bot deleted or its computer removed", async () => {
  const s = await ada();
  const { clearFile } = await import("../src/bots/knowledge-words.ts");
  const correct = async () => {
    s.restart();
    const page = await s.open("knowledge");
    expect(page.typed()).toBe("");
    await page.pick("beds.txt", "Beans.");
    await page.type("Broad beans.");
    expect(isKept("Broad beans.")).toBe(true);
    return page;
  };
  const cleared = await correct();
  await cleared.press(clearFile("beds.txt"));
  expect(cleared.text()).toContain("Clear this file?");
  expect(isKept("Broad beans.")).toBe(true);
  await cleared.press("Clear file");
  expect(items.size).toBe(0);
  await cleared.close();
  for (const way of ["bot", "computer"] as const) {
    const page = await correct();
    await page.close();
    const { forgetBot, forgetComputer } = await import("../src/bots/forget-typed.ts");
    if (way === "bot") forgetBot(s.engineId, s.botId, []);
    else forgetComputer(s.engineId);
    expect(items.size, way).toBe(0);
  }
  await (await correct()).close();
});

it("#5912: a correction too long to keep says so, holds a restart back, and leaves a message's draft its room", async () => {
  const s = await ada();
  const page = await s.open("knowledge");
  const { writeDraft } = await import("../src/kept-drafts.ts");
  const { followUnsent } = await import("../src/unsent-here.ts");
  const told: unknown[] = [];
  onTestFinished(followUnsent((unsent) => told.push(unsent), undefined));
  const chat = `engine:${s.engineId}|beds`;
  const CHAT = `clawtrate.draft.${chat}`;
  writeDraft(chat, "Water at dawn");
  await page.pick("beds.txt", "Beans.");
  await page.type(`Broad beans. ${"x".repeat(900_000)}`);
  expect(isKept("Broad beans.")).toBe(false);
  expect(page.text()).toContain(NOT_KEPT);
  expect(told.at(-1)).not.toBe(false);
  // The page may close: the text is still in this window, and still said to be.
  await page.close();
  expect(told.at(-1)).not.toBe(false);
  const again = await s.open("knowledge");
  expect(again.typed()).toContain("Broad beans.");
  // Its bot deleted, it goes from here too.
  const { forgetBot } = await import("../src/bots/forget-typed.ts");
  await act(async () => forgetBot(s.engineId, s.botId, []));
  expect([again.typed(), told.at(-1)]).toEqual(["", false]);
  await again.pick("beds.txt", "Beans.");
  await again.type(`Broad beans. ${"x".repeat(900_000)}`);
  expect(again.text()).toContain(NOT_KEPT);
  // Cut to what fits, it is kept, and nothing is held back.
  const LONGEST = `Broad beans. ${'"\n'.repeat(120_000)}`;
  await again.type(LONGEST);
  expect(isKept("Broad beans.")).toBe(true);
  expect(again.text()).not.toContain(NOT_KEPT);
  expect(told.at(-1)).toBe(false);
  // Beside the longest that is kept, a draft of four million characters still has room, in the
  // storage and in the second copy on the disk.
  const draft = "Water at dawn ".repeat(300_000);
  writeDraft(chat, draft);
  expect(items.get(CHAT)).toBe(draft);
  const dir = tempDir("unsent-words-");
  const copy = unsentWords(dir, () => {});
  copy.replace({ id: "one", drafts: [...items], aside: false });
  const read = await unsentWords(dir, () => {}).copy();
  expect(new Map(read?.drafts).get(CHAT)).toBe(draft);
});

it("#7830: a quit asks about a correction too long to be kept, and no update installs over it", async () => {
  const s = await ada();
  const page = await s.open("knowledge");
  const { followUnsent } = await import("../src/unsent-here.ts");
  const told: [unsent: unknown, lost: readonly string[]][] = [];
  onTestFinished(followUnsent((unsent, lost) => told.push([unsent, lost]), undefined));
  await page.pick("beds.txt", "Beans.");
  await page.type(`Broad beans. ${"x".repeat(900_000)}`);
  expect(told.at(-1)).toEqual([true, [`engine:${s.engineId}|knowledge:${s.botId}`]]);
  // Cut to what fits, it is kept.
  await page.type("Broad beans.");
  expect(told.at(-1)).toEqual([false, []]);
});

it("#5912: corrections of several bots share one room, and none is kept once drafts have half of all of it", async () => {
  const s = await ada();
  const page = await s.open("knowledge");
  await page.pick("beds.txt", "Beans.");
  const typed = async (text: string) => {
    await page.type(text);
    return isKept(text);
  };
  expect(await typed(`a${"x".repeat(200_000)}`)).toBe(true);
  // Another bot's, from another window.
  items.set("clawtrate.draft.engine:e2|knowledge:moss", "y".repeat(400_000));
  expect(await typed(`b${"x".repeat(200_000)}`)).toBe(false);
  expect(page.text()).toContain(NOT_KEPT);
  items.delete("clawtrate.draft.engine:e2|knowledge:moss");
  expect(await typed(`c${"x".repeat(200_000)}`)).toBe(true);
  items.set("clawtrate.draft.engine:e2|beds", "z".repeat(2_700_000));
  expect(await typed("Broad beans.")).toBe(false);
});

it("#5912: a change to a skill is there after Back and after a restart, and Cancel or Save ends it", async () => {
  const s = await ada();
  await s.add("High water first.");
  let page = await s.open("skill");
  await page.until(() => page.typed() !== undefined);
  expect(page.button(W.cancel)).toBeUndefined();
  await page.type("Low water first.");
  await page.close();
  page = await s.open("skill");
  await page.until(() => page.typed() === "Low water first.");
  await page.close();
  s.restart();
  page = await s.open("skill");
  await page.until(() => page.typed() === "Low water first.");
  // The one place Settings › Skills keeps it, too.
  const at = `clawtrate.draft.engine:${s.engineId}|skill-edit:${s.botId}/tides`;
  expect([...items.keys()]).toEqual([at]);
  await page.press(W.cancel);
  expect(page.typed()).toBe("High water first.\n");
  expect(page.button(W.cancel)).toBeUndefined();
  expect(items.size).toBe(0);
  await page.type("Springs first.");
  await page.press("Save");
  await page.until(
    () => page.button("Save")?.props.disabled && page.typed() === "Springs first.\n",
  );
  expect(items.size).toBe(0);
  expect(readFileSync(s.file, "utf8")).toContain("Springs first.");
});

it("#5912: what is typed while a skill is saved stays, over what was saved", async () => {
  const s = await ada();
  await s.add("High water first.");
  let go = () => {};
  const page = await s.open("skill", ({ type }) =>
    type === "saveBotSkill" ? new Promise<void>((resolve) => (go = resolve)) : undefined,
  );
  await page.until(() => page.typed() !== undefined);
  await page.type("Low water first.");
  await page.press("Save");
  await page.type("Low water first. Then high.");
  go();
  await page.until(() => page.button("Save")?.props.disabled === false);
  expect(page.typed()).toBe("Low water first. Then high.");
  expect(page.text()).not.toContain(W.changedSince);
  expect(readFileSync(s.file, "utf8")).not.toContain("Then high.");
  await page.press("Save");
  go();
  await page.until(() => page.button(W.cancel) === undefined);
  expect(readFileSync(s.file, "utf8")).toContain("Then high.");
});

it("#8107: leaving the bot’s skill during Save keeps an edit back to the original instructions", async () => {
  const s = await ada();
  await s.add("High water first.");
  const reply = Promise.withResolvers<void>();
  const page = await s.open("skill", ({ type }) =>
    type === "saveBotSkill" ? reply.promise : undefined,
  );
  await page.until(() => page.typed() === "High water first.\n");
  await page.type("Low water first.");
  await page.press("Save");
  await page.type("High water first.\n");
  await page.close();
  reply.resolve();
  const at = `clawtrate.draft.engine:${s.engineId}|skill-edit:${s.botId}/tides`;
  await vi.waitFor(() => {
    expect(readFileSync(s.file, "utf8")).toContain("Low water first.");
    expect(JSON.parse(items.get(at) ?? "null")).toMatchObject({
      base: { text: "Low water first.\n" },
      text: "High water first.\n",
    });
  });
  s.restart();
  const again = await s.open("skill");
  await again.until(() => again.typed() !== undefined);
  expect(again.typed()).toBe("High water first.\n");
  expect(again.button("Save")?.props.disabled).toBe(false);
});

it("#5912: a skill changed on the machine meanwhile is shown beside what was typed, and Save goes over it", async () => {
  const s = await ada();
  await s.add("High water first.");
  let page = await s.open("skill");
  await page.until(() => page.typed() !== undefined);
  await page.type("Low water first.");
  writeFileSync(s.file, readFileSync(s.file, "utf8").replace("High water", "Neaps"));
  // Not seen yet: Save refuses, and shows both.
  await page.press("Save");
  await page.until(() => page.text().includes(W.changedSince));
  expect(page.text()).toContain("Neaps first.");
  expect(page.typed()).toBe("Low water first.");
  expect(readFileSync(s.file, "utf8")).toContain("Neaps");
  await page.close();
  s.restart();
  page = await s.open("skill");
  await page.until(() => page.text().includes(W.changedSince));
  await page.press("Save");
  await page.until(() => page.button(W.cancel) === undefined);
  expect(readFileSync(s.file, "utf8")).toContain("Low water first.");
  expect(page.text()).not.toContain("Neaps");
});

it("#5912: a change stays when another skill has the name, and the page says so", async () => {
  const s = await ada();
  await s.add("High water first.");
  let page = await s.open("skill");
  await page.until(() => page.typed() !== undefined);
  await page.type("Low water first.");
  await page.close();
  rmSync(join(s.folder, "skills", "tides"), { recursive: true });
  await new Promise((resolve) => setTimeout(resolve, 20));
  await s.add("Springs and neaps.");
  page = await s.open("skill");
  await page.until(() => page.text().includes(W.anotherSince));
  expect(page.text()).toContain("Springs and neaps.");
  expect(page.typed()).toBe("Low water first.");
  expect(isKept("Low water first.")).toBe(true);
  await page.press(W.cancel);
  expect(page.typed()).toBe("Springs and neaps.\n");
});

it("#5912: a shared skill saved anew is the same skill, changed, once the bot's run brought it", async () => {
  const s = await ada();
  await s.add("High water first.");
  const { skillId } = await s.me.apply({
    type: "shareSkill",
    ...{ name: "tides", from: { botId: s.botId }, botIds: [], stamp: s.stamp },
  });
  let page = await s.open("skill");
  await page.until(() => page.typed() !== undefined);
  await page.type("Low water first.");
  await page.close();
  const { versionId } = await s.me.apply({ type: "readSharedSkill", skillId });
  await s.me.apply({
    type: "saveSharedSkill",
    ...{ skillId, versionId, description: "Read the tides", text: "Neaps first.", stamp: s.stamp },
  });
  const { botId } = s;
  const { key } = await s.me.apply({ type: "createTask", botId, text: "Go on", label: "Go on" });
  await untilState(s.me.client, (state) =>
    state.tasksByBot[botId]?.some((task) => task.key === key && task.status === "done"),
  );
  expect(readFileSync(s.file, "utf8")).toContain("Neaps first.");
  page = await s.open("skill");
  await page.until(() => page.text().includes("Neaps first."));
  expect(page.text()).toContain(W.changedSince);
  expect(page.text()).not.toContain(W.anotherSince);
  expect(page.typed()).toBe("Low water first.");
});

it("#7071 #5912: Save doesn't go unseen over another folder with the same words", async () => {
  const s = await ada();
  await s.add("High water first.");
  const page = await s.open("skill");
  await page.until(() => page.typed() !== undefined);
  await page.type("Low water first.");
  const text = readFileSync(s.file, "utf8");
  rmSync(join(s.folder, "skills", "tides"), { recursive: true });
  await new Promise((resolve) => setTimeout(resolve, 20));
  mkdirSync(join(s.folder, "skills", "tides"));
  writeFileSync(s.file, text);
  await page.press("Save");
  await page.until(() => page.text().includes(W.changedSince));
  expect(readFileSync(s.file, "utf8")).toBe(text);
  expect(page.typed()).toBe("Low water first.");
  // Seen now: only this press puts the typed text in its place.
  await page.press("Save");
  await page.until(() => page.button(W.cancel) === undefined);
  expect(readFileSync(s.file, "utf8")).toContain("Low water first.");
});

it("#7149 #5912: Remove takes the very copy of a shared skill that was read, and leaves what is typed when it is another", async () => {
  const s = await ada();
  await s.add("High water first.");
  await s.me.apply({
    type: "shareSkill",
    ...{ name: "tides", from: { botId: s.botId }, botIds: [], stamp: s.stamp },
  });
  const removals: BridgeCommand[] = [];
  const page = await s.open("skill", (command) => {
    if (command.type === "removeBotSkill") removals.push(command);
  });
  await page.until(() => page.typed() !== undefined);
  await page.type("Low water first.");
  // The same words in another folder.
  const text = readFileSync(s.file, "utf8");
  rmSync(join(s.folder, "skills", "tides"), { recursive: true });
  await new Promise((resolve) => setTimeout(resolve, 20));
  mkdirSync(join(s.folder, "skills", "tides"));
  writeFileSync(s.file, text);
  await page.press("Remove");
  await page.until(() => page.text().includes("changed"));
  expect(existsSync(s.file)).toBe(true);
  expect(page.typed()).toBe("Low water first.");
  await page.press("Remove");
  await page.until(() => !existsSync(s.file));
  const [first, second] = removals as { hash?: string; made?: string }[];
  expect(second!.hash).toBe(first!.hash);
  expect(second!.made).not.toBe(first!.made);
});

it("#5912: what the bot changes in a skill as it is saved is shown, and the next Save doesn't take it unseen", async () => {
  const s = await ada();
  await s.add("High water first.");
  let saves = 0;
  const page = await s.open("skill", ({ type }) => {
    if (type === "saveBotSkill") saves += 1;
    // Its save is through, and the page is about to read it.
    if (type !== "readBotSkill" || saves !== 1) return;
    saves += 1;
    writeFileSync(s.file, readFileSync(s.file, "utf8").replace("Low water", "Neaps"));
  });
  await page.until(() => page.typed() !== undefined);
  await page.type("Low water first.");
  await page.press("Save");
  await page.until(() => page.text().includes(W.changedSince));
  expect(page.text()).toContain("Neaps first.");
  expect(page.typed()).toBe("Low water first.");
  expect(isKept("Low water first.")).toBe(true);
});

it("#5912: a change to a long skill counts by what is typed, not with the text it is over", async () => {
  const s = await ada();
  await s.add(`High water first. ${"x".repeat(270_000)}`);
  const page = await s.open("skill");
  await page.until(() => page.typed() !== undefined);
  await page.type(`Low water first. ${"x".repeat(270_000)}`);
  expect(isKept("Low water first.")).toBe(true);
  expect(page.text()).not.toContain(NOT_KEPT);
  await page.type(`Low water first. ${"x".repeat(530_000)}`);
  expect(isKept("Low water first.")).toBe(false);
  expect(page.text()).toContain(NOT_KEPT);
});

it("#5912: a change to a skill that is now where the agent keeps its own can be read and cancelled", async () => {
  const s = await ada();
  await s.add("High water first.");
  let page = await s.open("skill");
  await page.until(() => page.typed() !== undefined);
  await page.type("Low water first.");
  await page.close();
  const agents = join(s.folder, ".claude", "skills");
  mkdirSync(agents, { recursive: true });
  for (const place of [agents, join(s.folder, ".agents", "skills")])
    rmSync(join(place, "tides"), { recursive: true, force: true });
  renameSync(join(s.folder, "skills", "tides"), join(agents, "tides"));
  page = await s.open("skill");
  await page.until(() => page.typed() === "Low water first.");
  expect(page.button("Save")).toBeUndefined();
  await page.press(W.cancel);
  expect(page.typed()).toBe("High water first.\n");
  expect(page.button(W.cancel)).toBeUndefined();
  expect(items.size).toBe(0);
});
