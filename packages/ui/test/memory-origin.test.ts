// A bot's Memory page after it was brought over (#6692), drawn on a real in-process engine from a
// made-up OpenClaw home: what came says so, and what is written here since keeps its own source.
import { appendFileSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { expect, it, onTestFinished, vi } from "vitest";
import { engine, peer, until } from "../../engine-client/test/engine.ts";
import { makeHome } from "../../import/test/make-home.ts";
import { BridgeProvider, useClawtrateState } from "../src/bridge.tsx";
import { EngineMemory } from "../src/memory/EngineMemory.tsx";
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

function words(node: Instance | string): string {
  if (typeof node === "string") return node;
  const { children } = node as unknown as { children: (Instance | string)[] };
  return children.map(words).join("");
}

function Page({ botId }: { botId: string }) {
  const { connection } = useClawtrateState();
  return createElement(EngineMemory, {
    ...{ connection, botId, name: "Pebble", missingFolder: undefined, visible: true },
    ...{ announce: () => {}, onBack: () => {} },
  });
}

it("#6692: Memory says which facts and notes came from OpenClaw and when, also in an open note, and keeps a new fact's own source", async () => {
  const made = makeHome();
  writeFileSync(join(made.mainWorkspace, "MEMORY.md"), "- The gate opens at six.\n");
  const save = { scope: "bot", text: "The well is deep." };
  const server = await engine(
    [
      [
        { type: "tool", id: "save", tool: "remember", input: save },
        { type: "say", pieces: ["Noted."] },
      ],
    ],
    { importFrom: { home: made.root, env: { OPENCLAW_STATE_DIR: made.dir } } },
  );
  // The files are written at the computer's time, so the engine's clock has to tell it too.
  const { clock } = server;
  clock.step(Date.now() - clock.now());
  const ticking = setInterval(() => clock.advance(Math.max(0, Date.now() - clock.now())), 2);
  onTestFinished(() => clearInterval(ticking));
  const me = await peer(server.address);
  const [home] = await me.apply({ type: "importHomes" });
  const { bots } = await me.apply({ type: "importPreview", home: home!.id });
  const { importId } = await me.apply({
    ...{ type: "importStart", home: home!.id, bots: bots.map(({ source }) => source) },
    agent: "codex",
  });
  await until(me.client, (state) => state.engineImport === undefined);
  const botId = (await me.apply({ type: "importResult", importId: importId! })).bots[0]!.botId!;
  const { key } = await me.apply({
    ...{ type: "createTask", botId, text: "Remember the well.", label: "The well" },
  });
  await me.apply({ type: "openSession", key });
  await until(me.client, (state) => state.transcripts[key]?.runs[0]?.state === "completed");
  // One note of its own, and one brought over that something was added to since.
  const memory = join(server.home, "bots", botId, "memory");
  writeFileSync(join(memory, "own.md"), "Mine.\n");
  appendFileSync(join(memory, "projects/garden.md"), "Beans.\n");
  const later = new Date(Date.now() + 1000);
  utimesSync(join(memory, "projects/garden.md"), later, later);

  let tree!: Renderer;
  await act(async () => {
    tree = create(
      createElement(BridgeProvider, {
        bridge: bridgeFor(me),
        children: createElement(Page, { botId }),
      }),
    );
  });
  onTestFinished(() => act(() => tree.unmount()));
  const shown = async <T>(read: () => T | undefined | false): Promise<T> => {
    for (let tries = 0; tries < 400; tries++) {
      const value = read();
      if (value) return value;
      await act(() => new Promise<void>((resolve) => setTimeout(resolve, 5)));
    }
    throw new Error(`never shown: ${words(tree.root)}`);
  };
  const group = (name: string) => tree.root.findAllByProps({ "data-group": name })[0];
  const notes = () => group("notes")?.findAll((node) => node.type === "button") ?? [];
  await shown(() => group("bot") && notes().length === 3);
  const facts = group("bot")!
    .findAll((node) => node.type === "li")
    .map((row) => row.findAll((node) => node.type === "small").map(words)[0]);
  expect(facts).toEqual([
    expect.stringMatching(/^From OpenClaw · Brought over \d/),
    expect.stringMatching(/^Pebble in The well · \d/),
  ]);
  const lines = Object.fromEntries(
    notes().map((row) => {
      const [name, ...rest] = row
        .findAll((node) => ["span", "small"].includes(String(node.type)))
        .filter((node) => !node.findAll((each) => each !== node).length)
        .map(words);
      return [name, rest];
    }),
  );
  expect(lines).toEqual({
    own: [expect.stringMatching(/^\d/)],
    "projects/garden": [expect.stringMatching(/^From OpenClaw · Changed \d/)],
    "2026-11-30": [expect.stringMatching(/^From OpenClaw · Brought over \d/)],
  });
  expect(words(group("notes")!)).toContain("Files in Pebble's memory.");

  const dated = notes().find((row) => words(row).startsWith("2026-11-30"))!;
  const button = { getBoundingClientRect: () => ({}), focus: () => {} };
  await act(async () =>
    (dated.props.onClick as (event: unknown) => void)({ currentTarget: button }),
  );
  const meta = await shown(() => {
    const [line] = tree.root.findAllByProps({ className: "reader-meta" });
    return line && words(line).includes("·") && words(line);
  });
  expect(meta).toMatch(/ · From OpenClaw · Brought over Today \d/);
});
