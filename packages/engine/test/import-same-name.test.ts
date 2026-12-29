// A bot brought over while another bot here has its name: the preview says so before anything is
// made, its label tells the two apart after, each keeps its own memory, and bringing it over again
// finds the right one.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ScriptedAgent } from "@clawtrate/agents";
import { expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { makeHermesHome } from "../../import/test/hermes/make-hermes-home.ts";
import { makeHome, write } from "../../import/test/make-home.ts";
import { startEngine, type ImportRow } from "../src/index.ts";
import { owner, SECRET } from "./socket.ts";

type Listed = { source: string; name: string; namesakeLabel?: string; botId?: string };

const WAIT = { timeout: 10_000, interval: 20 };

/** An engine beside the made-up home at `root`. */
async function engine(root: string, env: Record<string, string> = {}) {
  const home = join(tempDir("import-same-name-"), "engine");
  const running = await startEngine({
    home,
    ownerSecret: SECRET,
    agents: new Map([["codex", new ScriptedAgent({ turns: [] })]]),
    env: {},
    importFrom: { home: root, env },
  });
  onTestFinished(() => running.close());
  const peer = await owner(running.port);
  let frames = 0;
  const ask = async (t: "read" | "command", kind: string, payload: object) => {
    const id = `ask-${++frames}`;
    peer.send({ t, id, kind, payload });
    for (;;) {
      const frame = await peer.next();
      if (frame.id !== id) continue;
      expect(frame).toMatchObject({ ok: true });
      return (t === "command" ? frame.made : frame.value) as unknown;
    }
  };
  /** Its ready bots as the shell gives them, by id: the name and the label the bots list shows. */
  const bots = async () => {
    peer.send({ t: "follow", stream: "shell" });
    for (;;) {
      const frame = await peer.next();
      if (frame.t !== "shell") continue;
      peer.send({ t: "unfollow", stream: "shell" });
      const all = frame.bots as { id: string; name: string; label: unknown; status: string }[];
      const ready = all.filter((bot) => bot.status === "ready");
      return Object.fromEntries(ready.map(({ id, name, label }) => [id, [name, label]]));
    }
  };
  const look = async () => {
    const { homes } = (await ask("read", "import.homes", {})) as { homes: { id: string }[] };
    const at = homes[0]!.id;
    const { bots } = (await ask("read", "import.preview", { home: at })) as { bots: Listed[] };
    return { home: at, bots };
  };
  return {
    ...{ ask, bots, list: async () => (await look()).bots },
    /** A bot the person made here. */
    make: async (name: string) => {
      const [id] = (await ask("command", "bot.create", { name, job: "", agent: "codex" })) as [
        string,
      ];
      await vi.waitFor(async () => expect((await bots())[id]).toBeDefined(), WAIT);
      return id;
    },
    bringOver: async () => {
      const { home: at, bots } = await look();
      const start = { home: at, bots: bots.map((bot) => bot.source), agent: "codex" };
      const [importId] = (await ask("command", "import.start", start)) as string[];
      return vi.waitFor(async () => {
        const row = (await ask("read", "import.result", { importId })) as ImportRow;
        expect(row.status).toBe("done");
        return row.bots.map((bot) => String(bot.botId));
      }, WAIT);
    },
    memory: (botId: string) => join(home, "bots", botId, "MEMORY.md"),
  };
}

it("#6690: a bot with a name taken here is said before, labeled where it came from, and found again without a third", async () => {
  const made = makeHome();
  write(join(made.mainWorkspace, "MEMORY.md"), "# Memory\n\nThe ferry leaves at nine.\n");
  const e = await engine(made.root, { OPENCLAW_STATE_DIR: made.dir });
  expect((await e.list()).map((bot) => bot.namesakeLabel)).toEqual([undefined, undefined]);
  // Its own name in another case is the same name, as everywhere here.
  const mine = await e.make("pebble");
  writeFileSync(e.memory(mine), "# Memory\n\nWater the plants on Friday.\n");
  expect((await e.list()).map((bot) => [bot.name, bot.namesakeLabel])).toEqual([
    ["Pebble", "From OpenClaw"],
    ["Scout", undefined],
  ]);

  const [pebble, helper] = (await e.bringOver()) as [string, string];
  const after = {
    [mine]: ["pebble", null],
    [pebble]: ["Pebble", "From OpenClaw"],
    [helper]: ["Scout", null],
  };
  expect(await e.bots()).toEqual(after);
  expect(readFileSync(e.memory(mine), "utf8")).toContain("Water the plants");
  expect(readFileSync(e.memory(mine), "utf8")).not.toContain("ferry");
  expect(readFileSync(e.memory(pebble), "utf8")).toContain("ferry");

  // Here now: nothing is said of another bot to make, and a change there comes to the right one.
  expect((await e.list()).map((bot) => [bot.botId, bot.namesakeLabel])).toEqual([
    [pebble, undefined],
    [helper, undefined],
  ]);
  write(join(made.mainWorkspace, "MEMORY.md"), "# Memory\n\nThe ferry leaves at ten.\n");
  await e.ask("command", "bot.update", { botId: pebble, label: "The harbour one" });
  expect(await e.bringOver()).toEqual([pebble, helper]);
  expect(await e.bots()).toEqual({ ...after, [pebble]: ["Pebble", "The harbour one"] });
  expect(readFileSync(e.memory(pebble), "utf8")).toContain("at ten");
  expect(readFileSync(e.memory(mine), "utf8")).toContain("Water the plants");
});

it("#6690: its own label stays after where it came from, and a removed bot's name is free", async () => {
  const made = makeHome();
  const settings = join(made.dir, "openclaw.json");
  const own = readFileSync(settings, "utf8").replace(
    '"name":"Pebble"',
    '"name":"Pebble","theme":"Gardener"',
  );
  writeFileSync(settings, own);
  const e = await engine(made.root, { OPENCLAW_STATE_DIR: made.dir });
  const gone = await e.make("Scout");
  await e.make("Pebble");
  await e.ask("command", "bot.remove", { botId: gone });
  await vi.waitFor(async () => expect((await e.bots())[gone]).toBeUndefined(), WAIT);
  expect((await e.list()).map((bot) => bot.namesakeLabel)).toEqual([
    "From OpenClaw · Gardener",
    undefined,
  ]);
  const [pebble, helper] = (await e.bringOver()) as [string, string];
  expect((await e.bots())[pebble]).toEqual(["Pebble", "From OpenClaw · Gardener"]);
  expect((await e.bots())[helper]).toEqual(["Scout", null]);
});

it("#6690: one from Hermes says Hermes", async () => {
  const e = await engine(makeHermesHome().root);
  const { name } = (await e.list())[0]!;
  await e.make(name);
  expect((await e.list())[0]!.namesakeLabel).toBe("From Hermes");
  const [first] = await e.bringOver();
  expect((await e.bots())[first!]).toEqual([name, "From Hermes"]);
});
