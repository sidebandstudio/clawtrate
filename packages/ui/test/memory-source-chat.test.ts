// From a memory back to the chat a bot saved it in (#6696), on a real in-process engine whose bot
// saves with its own `remember` tool. The shell's part, showing the chat, is a stand-in that keeps
// what it was asked for. Every name and text is invented.
import type { ScriptStep } from "@clawtrate/agents";
import type { BridgeCommand, ClawtrateBridge, MemoryEntry, MemoryItems } from "@clawtrate/core";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { bot, engine, peer, stamp, until, type Peer } from "../../engine-client/test/engine.ts";
import { BridgeProvider, useClawtrateState } from "../src/bridge.tsx";
import { EngineMemory } from "../src/memory/EngineMemory.tsx";
import {
  memorySourceLine,
  memorySourceParts,
  SOURCE_CHAT_GONE,
  SOURCE_NOT_FOUND,
} from "../src/memory/memory-groups.ts";
import { setChatOpener, type SourceChat } from "../src/memory/source-chat.ts";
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

const FACT = "The well is deep.";
const TITLE = "Garden plans";
const SAVES: ScriptStep[] = [
  { type: "tool", id: "save", tool: "remember", input: { scope: "bot", text: FACT } },
  { type: "say", pieces: ["Noted."] },
];
const TALKS: ScriptStep[] = [{ type: "say", pieces: ["Hello."] }];

function words(node: Instance | string): string {
  if (typeof node === "string") return node;
  const { children } = node as unknown as { children: (Instance | string)[] };
  return children.map(words).join("");
}

function Page({ botId, announce }: { botId: string; announce: (words: string) => void }) {
  const { connection } = useClawtrateState();
  return createElement(EngineMemory, {
    ...{ connection, botId, name: "Ada", missingFolder: undefined, visible: true },
    ...{ announce, onBack: () => {} },
  });
}

/** A bot that saved a fact in one chat, `more` messages before the last there, and another chat of that name. */
async function saved(more = 0) {
  const server = await engine([SAVES, ...Array.from({ length: more + 1 }, () => TALKS)]);
  const writer = await peer(server.address);
  const botId = await bot(writer);
  const ended = (key: string, runs: number) =>
    until(writer.client, (state) => {
      const all = state.transcripts[key]?.runs ?? [];
      return all.length === runs && all.at(-1)!.state === "completed";
    });
  const start = async (text: string) => {
    const task = { type: "createTask", botId, text, label: TITLE } as const;
    const { key } = await writer.apply(task);
    await writer.apply({ type: "openSession", key });
    await ended(key, 1);
    return key;
  };
  const key = await start("Remember the well.");
  for (let n = 1; n <= more; n += 1) {
    const text = `Entry ${n}`;
    await writer.apply({ type: "sendMessage", key, text, mode: "auto", attachmentIds: [] });
    await ended(key, n + 1);
  }
  const other = await start("Something else.");
  const asked = writer.client.record(key)!.messages[0]!;
  expect(asked.role).toBe("person");
  // Another window, which has read neither chat.
  const me = await peer(server.address);
  const file = join(server.home, "bots", botId, "MEMORY.md");
  return {
    me,
    writer,
    botId,
    key,
    other,
    asked: asked.id,
    memory: () => readFileSync(file, "utf8"),
  };
}

/**
 * The Memory page of `me`. `newest`: whether the press is still the newest choice once the chat is
 * read. `turnId`: the run the engine says saved each item, in place of its own.
 */
async function draw(
  me: Peer,
  botId: string,
  { newest = true, turnId }: { newest?: boolean; turnId?: string | null } = {},
) {
  const opened: SourceChat[] = [];
  const done: string[] = [];
  const said: string[] = [];
  onTestFinished(
    setChatOpener({
      begin: () => () => newest,
      open: (chat) => void opened.push(chat),
      done: (key) => void done.push(key),
    }),
  );
  const sent: BridgeCommand[] = [];
  let refuse: (command: BridgeCommand) => string | undefined = () => undefined;
  /** Runs before the engine is asked to open a chat, which waits for it. */
  let meanwhile = async () => {};
  const real = bridgeFor(me);
  const through = async (command: BridgeCommand) => {
    sent.push(command);
    const why = refuse(command);
    if (why !== undefined) throw new Error(why);
    if (command.type === "openSession") await meanwhile();
    const answer = await real.invoke(command);
    if (command.type !== "listMemoryItems" || turnId === undefined) return answer;
    const { items, unread } = answer as MemoryItems;
    const other = ({ source }: MemoryEntry) =>
      source.by === "bot" ? { source: { ...source, turnId } } : {};
    return { items: items.map((item) => ({ ...item, ...other(item) })), unread };
  };
  const bridge = { ...real, invoke: through, send: through } as unknown as ClawtrateBridge;
  let tree!: Renderer;
  await act(async () => {
    const announce = (words: string) => void said.push(words);
    const children = createElement(Page, { botId, announce });
    tree = create(createElement(BridgeProvider, { bridge, children }));
  });
  onTestFinished(() => act(() => tree.unmount()));
  const shown = async <T>(read: () => T | undefined | false): Promise<T> => {
    for (let tries = 0; tries < 1000; tries++) {
      const value = read();
      if (value) return value;
      await act(() => new Promise<void>((resolve) => setTimeout(resolve, 5)));
    }
    throw new Error(`never shown: ${words(tree.root)}`);
  };
  const row = () =>
    tree.root.findAll((node) => node.type === "li" && words(node).includes(FACT))[0];
  const link = () => row()?.findAll((node) => node.props["aria-label"] === `Open chat ${TITLE}`)[0];
  await shown(row);
  return {
    opened,
    done,
    said,
    sent,
    shown,
    link,
    text: () => words(row()!),
    press: async () => {
      const button = await shown(link);
      await act(async () => (button.props.onClick as () => void)());
    },
    refuses: (next: typeof refuse) => (refuse = next),
    meanwhile: (next: typeof meanwhile) => (meanwhile = next),
  };
}

describe("#6696: the chat a memory was saved in", () => {
  it("#6696: has its name apart in the source line, and any other source is one whole line", () => {
    const names = {
      bot: (id: string) => (id === "ada" ? "Ada" : null),
      task: (id: string) => (id === "plans" ? TITLE : null),
    };
    const parts = (source: MemoryEntry["source"]) => {
      const item = { id: "x", scope: "bot", file: "MEMORY.md", text: FACT, source, updatedAt: 1 };
      const entry = item as MemoryEntry;
      const { before, chat, after } = memorySourceParts(entry, names, 2);
      expect(`${before}${chat ?? ""}${after}`).toBe(memorySourceLine(entry, names, 2));
      return { before, chat, after };
    };
    const by = { by: "bot", botId: "ada", turnId: null } as const;
    expect(parts({ ...by, taskId: "plans" })).toMatchObject({ before: "Ada in ", chat: TITLE });
    expect(parts({ ...by, botId: "gone", taskId: "plans" })).toMatchObject({
      ...{ before: "A removed bot in ", chat: TITLE },
    });
    for (const source of [{ ...by, taskId: "gone" }, { by: "person" }, { by: "earlier" }] as const)
      expect(parts(source)).toMatchObject({ chat: null, after: "" });
  });

  it("#6696: opens that very chat at the message it was saved after, though another has its name, and changes nothing", async () => {
    const { me, botId, key, other, asked, memory } = await saved();
    const before = memory();
    const page = await draw(me, botId);
    expect(page.text()).toMatch(/Ada in Garden plans · \d/);
    await page.press();
    await page.shown(() => page.opened.length > 0);
    expect(page.opened).toEqual([
      { botId, key, messageId: asked, said: "Showing where Ada saved this." },
    ]);
    expect(key).not.toBe(other);
    expect(page.done).toEqual([]);
    expect(memory()).toBe(before);
    expect(new Set(page.sent.map(({ type }) => type))).toEqual(
      new Set(["listMemoryItems", "listMemory", "openSession"]),
    );
    expect(page.text()).not.toContain("Opening");
  });

  it("#6696: reads back to the exchange in a long chat before it opens", async () => {
    const { me, botId, key, asked } = await saved(60);
    const page = await draw(me, botId);
    await page.press();
    expect(page.text()).toContain("Opening…");
    await page.shown(() => page.opened.length > 0);
    expect(page.opened).toMatchObject([{ key, messageId: asked }]);
    expect(page.sent.some(({ type }) => type === "loadEarlier")).toBe(true);
  }, 40_000);

  it.each([
    ["settled", { type: "archiveTask", stop: false }],
    ["deleted", { type: "deleteTask" }],
  ] as const)(
    "#6696: says that a %s chat can't be opened, and offers no other of its name",
    async (_what, command) => {
      const { me, writer, botId, key } = await saved();
      const page = await draw(me, botId);
      await page.shown(page.link);
      await writer.apply({ ...command, key, stamp: stamp(writer.client) });
      await page.shown(() => page.text().includes(SOURCE_CHAT_GONE));
      expect(page.link()).toBeUndefined();
      expect(page.text()).not.toContain(TITLE);
      expect(page.opened).toEqual([]);
    },
  );

  it("#6696: opens that very chat again once it is reopened, and never reopens one itself", async () => {
    const { me, writer, botId, key, asked, memory } = await saved();
    const before = memory();
    const page = await draw(me, botId);
    await page.shown(page.link);
    const at = stamp(writer.client);
    await writer.apply({ type: "archiveTask", key, stop: false, stamp: at });
    await page.shown(() => page.text().includes(SOURCE_CHAT_GONE));
    // The other chat of that name is still there, and is never offered for it.
    expect(page.link()).toBeUndefined();
    await writer.apply({ type: "restoreTask", key, stamp: at });
    await page.press();
    await page.shown(() => page.opened.length > 0);
    expect(page.opened).toMatchObject([{ botId, key, messageId: asked }]);
    expect(page.text()).not.toContain(SOURCE_CHAT_GONE);
    expect(memory()).toBe(before);
    expect(page.sent.filter(({ type }) => /restore|archive|delete/i.test(type))).toEqual([]);
  });

  it.each([
    ["settled", { type: "archiveTask", stop: false }],
    ["deleted", { type: "deleteTask" }],
  ] as const)(
    "#6696: a chat %s while it is being opened stays so, and no other opens",
    async (_what, command) => {
      const { me, writer, botId, key } = await saved();
      const page = await draw(me, botId);
      page.meanwhile(async () => {
        await writer.apply({ ...command, key, stamp: stamp(writer.client) });
        await until(
          me.client,
          ({ tasksByBot }) => !tasksByBot[botId]!.some((each) => each.key === key),
        );
      });
      await page.press();
      await page.shown(() => page.done.length > 0 && !page.text().includes("Opening"));
      // Once, in its row, and read out.
      expect(page.text().split(SOURCE_CHAT_GONE)).toHaveLength(2);
      expect(page.said).toEqual([`${SOURCE_CHAT_GONE}.`]);
      expect(page.text()).not.toContain("Couldn't open");
      expect([page.opened, page.done]).toEqual([[], [key]]);
      const listed = me.client.state.tasksByBot[botId]!.map((each) => each.key);
      expect(listed).not.toContain(key);
      expect(page.sent.filter(({ type }) => /restore|archive|delete/i.test(type))).toEqual([]);
    },
  );

  it("#6696: says why a chat couldn't be read, opens none, and the next press can", async () => {
    const { me, botId, key } = await saved();
    const page = await draw(me, botId);
    page.refuses(({ type }) => (type === "openSession" ? "The disk is full." : undefined));
    await page.press();
    await page.shown(() => page.text().includes("Couldn't open this chat. The disk is full."));
    expect(page.opened).toEqual([]);
    expect(page.done).toEqual([key]);
    page.refuses(() => undefined);
    await page.press();
    await page.shown(() => page.opened.length === 1);
    expect(page.text()).not.toContain("Couldn't open");
  });

  it("#6696: never opens over a newer choice, and lets go of the chat it read", async () => {
    const { me, botId, key } = await saved();
    const page = await draw(me, botId, { newest: false });
    await page.press();
    await page.shown(() => page.done.length > 0);
    expect(page.done).toEqual([key]);
    expect(page.opened).toEqual([]);
    expect(page.text()).not.toContain("Opening");
  });

  it.each([
    ["the run isn't in it any more", "no-such-run"],
    ["which run saved it isn't known", null],
  ])("#6696: opens the chat at its latest, and says so, when %s", async (_why, turnId) => {
    const { me, botId, key } = await saved();
    const page = await draw(me, botId, { turnId });
    await page.press();
    await page.shown(() => page.text().includes(SOURCE_NOT_FOUND));
    expect(page.opened).toMatchObject([{ botId, key, messageId: null }]);
  });
});
