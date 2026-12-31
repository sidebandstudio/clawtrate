// Whether bots brought over ask before changes: as the person chose for the run, also for those made
// after a restart, and never a change to a bot that is here. The homes are made up and no agent is
// asked anything.
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { makeHome, treeHash } from "../../import/test/make-home.ts";
import {
  botEffectHandlers,
  checkBots,
  checkImports,
  importEffectHandlers,
  importReaders,
  type ImportFrom,
  type ImportRow,
} from "../src/index.ts";
import { openTestRecord } from "./helpers.ts";

type Asks = "ask" | "full";
type Listed = { source: string; name: string }[];

const madeUp = () => {
  const { root, dir } = makeHome();
  return { root, from: { home: root, env: { OPENCLAW_STATE_DIR: dir } } as ImportFrom };
};

/** The engine's record, bots and imports in `home`, opened as a start opens them. */
function open(from: ImportFrom, home = tempDir("import-asks-")) {
  const record = openTestRecord(join(home, "record.sqlite"), { newId: randomUUID });
  const botsRoot = join(home, "bots");
  mkdirSync(botsRoot, { recursive: true });
  checkBots({ record, botsRoot });
  checkImports({ record });
  const options = { record, botsRoot, importFrom: from, engineHome: home };
  const read = (kind: string, payload: object) =>
    (importReaders(options)[kind]!(payload as never) as { value: unknown }).value;
  const id = (read("import.homes", {}) as { homes: { id: string }[] }).homes[0]!.id;
  const listed = (read("import.preview", { home: id }) as { bots: Listed }).bots;
  let worker: ReturnType<typeof record.startWorker> | undefined;
  return {
    ...{ home, record },
    /** Starts bringing over the bots named, each as the page sends it with `permissions` chosen. */
    start(permissions: Asks, names = listed.map((bot) => bot.name)) {
      const sources = listed.filter((bot) => names.includes(bot.name)).map((bot) => bot.source);
      const seen = {
        ...{ engine: "engine", agent: "codex", subscription: "codex", model: null },
        ...{ effort: null, permissions },
      };
      const agent = Object.fromEntries(sources.map((source) => [source, seen]));
      const payload = { home: id, bots: sources, agent };
      const at = Date.now();
      const { receipt } = record.commit({ id: randomUUID(), kind: "import.start", payload, at });
      expect(receipt.error).toBeNull();
      return receipt.made[0]!;
    },
    work: () =>
      (worker ??= record.startWorker({
        handlers: { ...botEffectHandlers(record, botsRoot), ...importEffectHandlers(options) },
      })),
    result: (importId: string) => read("import.result", { importId }) as ImportRow,
    asks: () =>
      Object.fromEntries(record.shell().bots.map(({ name, permissions }) => [name, permissions])),
  };
}

it.each(["ask", "full"] as const)(
  "#5850: every bot of a run is made with what was chosen for it, also after a restart half-way: %s",
  async (chosen) => {
    const { root, from } = madeUp();
    const before = treeHash(root);
    const first = open(from);
    // The process ends right after the first bot is made.
    const closed = new Promise<void>((resolve) => {
      const stop = first.record.subscribe((event) => {
        if (event.kind !== "import.bot") return;
        stop();
        queueMicrotask(() => {
          first.record.close();
          resolve();
        });
      });
    });
    const importId = first.start(chosen);
    first.work();
    await closed;

    const e = open(from, first.home);
    expect(e.result(importId).status).toBe("stopped");
    expect(e.asks()).toEqual({ Pebble: chosen });
    e.start(chosen);
    await e.work().drain();
    expect(e.asks()).toEqual({ Pebble: chosen, Scout: chosen });
    expect(treeHash(root)).toEqual(before);
  },
);

it("#5850: a bot that is already here keeps its own setting, whatever is chosen for the new ones", async () => {
  const { from } = madeUp();
  const e = open(from);
  e.start("ask", ["Pebble"]);
  await e.work().drain();
  e.start("full");
  await e.work().drain();
  expect(e.asks()).toEqual({ Pebble: "ask", Scout: "full" });
  // Brought over again, with nothing new to make.
  for (const chosen of ["ask", "full"] as const) {
    e.start(chosen);
    await e.work().drain();
    expect(e.asks()).toEqual({ Pebble: "ask", Scout: "full" });
  }
});
