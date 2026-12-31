// A note or file that can't be read when a bot comes over from a made-up OpenClaw home: it is that
// bot's alone, the list says it again on every look, and once it can be read it comes without
// bringing a chat twice or taking back a change made here.
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ScriptedAgent } from "@clawtrate/agents";
import { expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { makeHermesHome } from "../../import/test/hermes/make-hermes-home.ts";
import { makeHome, write } from "../../import/test/make-home.ts";
import { startEngine, type ImportRow } from "../src/index.ts";
import { owner, SECRET } from "./socket.ts";

type Listed = {
  source: string;
  name: string;
  left: Record<string, number>;
  new?: { files: number; chats: number };
};

/** An engine beside the made-up home at `root`, its bots listed and brought over when asked. */
async function engine(root: string, env: Record<string, string> = {}) {
  const home = join(tempDir("import-unreadable-"), "engine");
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
  const look = async () => {
    const { homes } = (await ask("read", "import.homes", {})) as { homes: { id: string }[] };
    const at = homes[0]!.id;
    const { bots } = (await ask("read", "import.preview", { home: at })) as { bots: Listed[] };
    return { home: at, bots };
  };
  return {
    list: async () => (await look()).bots,
    bringOver: async () => {
      const { home: at, bots } = await look();
      const start = { home: at, bots: bots.map((bot) => bot.source), agent: "codex" };
      const [importId] = (await ask("command", "import.start", start)) as string[];
      return vi.waitFor(
        async () => {
          const row = (await ask("read", "import.result", { importId })) as ImportRow;
          expect(row.status).toBe("done");
          return row.bots;
        },
        { timeout: 10_000, interval: 20 },
      );
    },
    inFolder: (botId: string | null, name: string) => join(home, "bots", String(botId), name),
  };
}

/** Keeps the file at `path` from being read, until the function given back lets it. */
function lock(path: string, mode = 0o644) {
  chmodSync(path, 0);
  const open = () => chmodSync(path, mode);
  onTestFinished(open);
  return open;
}

// An account that reads every file, and Windows, can't be kept from one this way.
const canLock = process.platform !== "win32" && process.getuid?.() !== 0;

it.runIf(canLock)(
  "#6691: a dated note that can't be read is its own bot's, before, after and on the next look, until it comes",
  async () => {
    const made = makeHome();
    const note = join(made.researchWorkspace, "memory/2026-06-02.md");
    write(note, "# 2026-06-02\n\nThe ferry leaves at nine.\n");
    const unlock = lock(note);
    const e = await engine(made.root, { OPENCLAW_STATE_DIR: made.dir });
    const lefts = async () => (await e.list()).map((bot) => bot.left.filesUnreadable);
    expect(await lefts()).toEqual([0, 1]);
    const [pebble, scout] = await e.bringOver();
    expect(pebble!.left.filesUnreadable).toBeUndefined();
    expect(scout!.left.filesUnreadable).toBe(1);

    // Still so on the next look, and nothing new to tick it for.
    expect(await lefts()).toEqual([0, 1]);
    expect((await e.list())[1]!.new).toMatchObject({ files: 0, chats: 0 });
    // Again while it can't be read: it says so again, and brings no chat a second time.
    const again = await e.bringOver();
    expect(again[1]!.left.filesUnreadable).toBe(1);
    expect(again[1]!.came.chats).toBeUndefined();

    // A note corrected here, and then the missing one can be read.
    const own = e.inFolder(scout!.botId, "MEMORY.md");
    writeFileSync(own, "# Memory\n\nCorrected here.\n");
    unlock();
    expect(await lefts()).toEqual([0, 0]);
    expect((await e.list())[1]!.new).toMatchObject({ files: 1, chats: 0 });
    const third = await e.bringOver();
    expect(third[1]!.left.filesUnreadable).toBeUndefined();
    expect(third[1]!.came).toEqual({ files: 1 });
    expect(readFileSync(e.inFolder(scout!.botId, "memory/2026-06-02.md"), "utf8")).toContain(
      "The ferry leaves at nine.",
    );
    expect(readFileSync(own, "utf8")).toContain("Corrected here.");
    expect((await e.list())[1]!.new).toMatchObject({ files: 0, chats: 0 });
  },
);

it.runIf(canLock)(
  "#6691: a Hermes bot's memory that can't be read is said on every look",
  async () => {
    const made = makeHermesHome();
    const unlock = lock(join(made.dir, "memories/MEMORY.md"));
    const e = await engine(made.root);
    expect((await e.list())[0]!.left.filesUnreadable).toBe(1);
    expect((await e.bringOver())[0]!.left.filesUnreadable).toBe(1);
    expect((await e.list())[0]!.left.filesUnreadable).toBe(1);
    unlock();
    expect((await e.list())[0]).toMatchObject({ left: { filesUnreadable: 0 }, new: { files: 1 } });
  },
);

it("#8737: a skill turned off in Hermes stays there and is named, until it is turned on", async () => {
  const made = makeHermesHome();
  const e = await engine(made.root);
  expect((await e.list())[0]).toMatchObject({ skills: 1, left: { skillsOff: 1, skillFolders: 1 } });
  const [atlas] = await e.bringOver();
  expect(atlas).toMatchObject({ came: { skills: 1 }, left: { skillsOff: 1, skillFolders: 1 } });
  expect(atlas!.items).toEqual(
    expect.arrayContaining([
      { code: "skillsOff", where: join("skills", "house", "tidy") },
      { code: "skillFolders", where: resolve("/opt/team-skills") },
    ]),
  );
  const tidy = e.inFolder(atlas!.botId, "skills/tidy");
  expect(existsSync(e.inFolder(atlas!.botId, "skills/brew"))).toBe(true);
  expect(existsSync(tidy)).toBe(false);

  writeFileSync(join(made.dir, "config.yaml"), "skills:\n  disabled: []\n");
  expect((await e.list())[0]).toMatchObject({ new: { skills: 1 }, left: { skillsOff: 0 } });
  expect((await e.bringOver())[0]!.came).toEqual({ skills: 1 });
  expect(existsSync(tidy)).toBe(true);
});

/** The folder at `path`, kept from being opened. */
function lockFolder(path: string) {
  mkdirSync(path, { recursive: true });
  return lock(path, 0o755);
}

it.runIf(canLock).each([
  ["workspace/memory/private", { filesUnreadable: 1 }],
  ["workspace/IDENTITY.md", { filesUnreadable: 1 }],
  // With the three of the later places: one of them may have the name of a skill in there.
  ["workspace/skills", { skillsUnreadable: 4 }],
  ["workspace/.agents", { skillsUnreadable: 3 }],
  ["workspace/skills/brew", { skillsUnreadable: 1 }],
  ["workspace", { workspacesNotFound: 1 }],
  ["agents/main", { unreadableStores: 2 }],
] as const)(
  "#8564: one part of an OpenClaw home that can't be opened (%s) keeps no other part back",
  async (rel, left) => {
    const made = makeHome();
    if (rel.endsWith(".md")) lock(join(made.dir, rel));
    else lockFolder(join(made.dir, rel));
    const e = await engine(made.root, { OPENCLAW_STATE_DIR: made.dir });
    expect((await e.list()).map((bot) => bot.name)).toEqual(["Pebble", "Scout"]);
    const [pebble, scout] = await e.bringOver();
    expect(pebble!.left).toMatchObject(left);
    expect(scout!.came.files).toBeGreaterThan(0);
  },
);

it.runIf(canLock).each([
  ["memories", { filesUnreadable: 2 }],
  ["skills/brew", { skillsUnreadable: 1 }],
  ["cron", { unreadableSchedules: 1 }],
] as const)(
  "#8564: one folder of a Hermes home that can't be opened (%s) keeps no other part back",
  async (rel, left) => {
    const made = makeHermesHome();
    lockFolder(join(made.dir, rel));
    const e = await engine(made.root);
    const [atlas, , writer] = await e.bringOver();
    expect(atlas!.left).toMatchObject(left);
    expect(atlas!.came).toMatchObject({ chats: 3 });
    expect(writer!.came.files).toBe(1);
  },
);
