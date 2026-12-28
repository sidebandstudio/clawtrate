// Bringing a bot over again writes only in the bot's own folder, with real folders on a real engine
// with a scripted agent: the folder is put back, another one stands there, or it is swapped while
// the import runs. Windows moves folders by its own rules, so this runs there too.
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { ScriptedAgent } from "@clawtrate/agents";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import {
  makeAgentDatabase,
  makeStateDatabase,
  treeHash,
  write,
} from "../../import/test/make-home.ts";
import type * as Bots from "../src/bots/index.ts";
import { hashText } from "../src/bots/files.ts";
import type * as PlaceSkill from "../src/import/place-skill.ts";
import type * as Source from "../src/import/source.ts";
import { startEngine, type ImportRow } from "../src/index.ts";
import { heldOpen } from "./held-open.ts";
import { owner, SECRET } from "./socket.ts";

// Runs once as the import copies a bot's file: once its source is `read`, `before` the new file takes
// its place, or `after`. A skill's file is `added` before the skill takes its place, all at once.
const swap = vi.hoisted(() => ({
  at: undefined as
    | { file: string; when: "read" | "before" | "added" | "placing" | "after"; act: () => void }
    | undefined,
}));
vi.mock("../src/bots/index.ts", async (importOriginal) => {
  const original = await importOriginal<typeof Bots>();
  return {
    ...original,
    writeBotFile(...args: Parameters<typeof original.writeBotFile>) {
      const [root, id, name, text, hash, writing, own] = args;
      const at = swap.at?.file === name && swap.at.when !== "read" ? swap.at : undefined;
      if (at !== undefined) swap.at = undefined;
      const written = original.writeBotFile(
        root,
        id,
        name,
        text,
        hash,
        (write) => {
          writing?.(write);
          if (at?.when === "before") at.act();
        },
        own,
      );
      if (at?.when === "after") at.act();
      return written;
    },
  };
});
vi.mock("../src/import/place-skill.ts", async (importOriginal) => {
  const original = await importOriginal<typeof PlaceSkill>();
  return {
    ...original,
    newSkill(...args: Parameters<typeof original.newSkill>) {
      const skill = original.newSkill(...args);
      const then = (when: "added" | "placing" | "after", file?: string) => {
        const { at } = swap;
        if (at?.when !== when || !(file ?? at.file).startsWith(`skills/${args[1]}/`)) return;
        if (file !== undefined && at.file !== file) return;
        swap.at = undefined;
        at.act();
      };
      return {
        add(...file: Parameters<typeof skill.add>) {
          const added = skill.add(...file);
          then("added", ["skills", args[1], ...file[0]].join("/"));
          return added;
        },
        place() {
          then("placing");
          const has = skill.place();
          then("after");
          return has;
        },
      };
    },
  };
});
vi.mock("../src/import/source.ts", async (importOriginal) => {
  const original = await importOriginal<typeof Source>();
  return {
    ...original,
    async readSource(...args: Parameters<typeof original.readSource>) {
      const read = await original.readSource(...args);
      const at = swap.at;
      if (at?.when === "read" && args[0].endsWith(join("workspace", at.file))) {
        swap.at = undefined;
        at.act();
      }
      return read;
    },
  };
});
afterEach(() => void (swap.at = undefined));

const WAIT = { timeout: 40_000, interval: 20 };

/** An engine beside a made-up OpenClaw home whose bot was brought over, with what is new since. */
async function broughtOnce(isNew = true, routines = true) {
  const root = tempDir("import-bot-folder-");
  const from = join(root, "openclaw");
  const workspace = join(from, "workspace");
  write(join(from, "openclaw.json"), "{}");
  write(join(workspace, "SOUL.md"), "# Soul\n");
  const home = join(root, "engine");
  const running = await startEngine({
    home,
    ownerSecret: SECRET,
    agents: new Map([["codex", new ScriptedAgent({ turns: [] })]]),
    env: {},
    importFrom: { home: root, env: { OPENCLAW_STATE_DIR: from } },
  });
  onTestFinished(() => running.close());
  const peer = await owner(running.port);
  let frames = 0;
  const ask = async (t: "read" | "command", kind: string, payload: object): Promise<unknown> => {
    const id = `ask-${++frames}`;
    peer.send({ t, id, kind, payload });
    for (;;) {
      const frame = await peer.next();
      if (frame.id !== id) continue;
      expect(frame).toMatchObject({ ok: true });
      return t === "command" ? frame.made : frame.value;
    }
  };
  const bringOver = async () => {
    const { homes } = (await ask("read", "import.homes", {})) as { homes: { id: string }[] };
    const picked = { home: homes[0]?.id };
    const { bots } = (await ask("read", "import.preview", picked)) as {
      bots: { source: string }[];
    };
    const start = { ...picked, bots: bots.map((bot) => bot.source), agent: "codex" };
    const [importId] = (await ask("command", "import.start", start)) as string[];
    const row = await vi.waitFor(async () => {
      const now = (await ask("read", "import.result", { importId })) as ImportRow;
      expect(now.status).toBe("done");
      return now;
    }, WAIT);
    return row.bots[0]!;
  };
  const botId = (await bringOver()).botId!;
  const folder = join(home, "bots", botId);
  const away = join(root, "away");

  if (isNew) {
    write(join(workspace, "SOUL.md"), "# Changed since\n");
    write(join(workspace, "memory/garden.md"), "Tomatoes.\n");
    write(join(workspace, "skills/brew/SKILL.md"), "---\nname: brew\ndescription: Coffee\n---\n");
    if (routines) makeStateDatabase(join(from, "state/openclaw.sqlite"));
    makeAgentDatabase(join(from, "agents/main/agent/openclaw-agent.sqlite"));
  }

  /** Moves the bot's folder away and puts another bot's at its path, with the same files. */
  const putAnother = () => {
    renameSync(folder, away);
    cpSync(away, folder, { recursive: true });
    const settings = JSON.parse(readFileSync(join(folder, "bot.json"), "utf8")) as object;
    writeFileSync(join(folder, "bot.json"), JSON.stringify({ ...settings, createdAt: 1 }));
  };
  const putBack = () => {
    rmSync(folder, { recursive: true });
    renameSync(away, folder);
  };
  const files = (of: string) =>
    Object.fromEntries(
      ["SOUL.md", "memory/garden.md", "skills/brew/SKILL.md"].flatMap((name) =>
        existsSync(join(of, name)) ? [[name, readFileSync(join(of, name), "utf8")]] : [],
      ),
    );
  return { bringOver, folder, away, putAnother, putBack, files, workspace };
}

const ALL = {
  "SOUL.md": "# Changed since\n",
  "memory/garden.md": "Tomatoes.\n",
  "skills/brew/SKILL.md": "---\nname: brew\ndescription: Coffee\n---\n",
};

it("#2112: a bot whose own folder was put back gets what is new, another bot's folder nothing", async () => {
  const e = await broughtOnce();
  e.putAnother();
  const before = treeHash(e.folder);
  const left = await e.bringOver();
  expect(left.came).toEqual({});
  expect(left.left).toMatchObject({ botReplaced: 1 });
  expect(treeHash(e.folder)).toEqual(before);

  e.putBack();
  const { came } = await e.bringOver();
  expect(came).toMatchObject({ files: 1, filesUpdated: 1, skills: 1 });
  expect([came.chats, came.schedules]).toEqual([expect.any(Number), expect.any(Number)]);
  expect(e.files(e.folder)).toEqual(ALL);
}, 120_000);

const BREW = "skills/brew/SKILL.md";
it.each([
  // The files are copied by name: SOUL.md, then the memory. Then the skills, routines and chats.
  ["between two files", "SOUL.md", "after", { filesUpdated: 1 }],
  ["between a file's read and its write", "memory/garden.md", "read", { filesUpdated: 1 }],
  ["as a file takes its place", "memory/garden.md", "before", { filesUpdated: 1 }],
  ["between the files and the skills", "memory/garden.md", "after", { filesUpdated: 1, files: 1 }],
  ["between a skill's file and its place", BREW, "added", { filesUpdated: 1, files: 1 }],
  ["as a skill takes its place", BREW, "placing", { filesUpdated: 1, files: 1 }],
  ["between the files and the routines", BREW, "after", { filesUpdated: 1, files: 1, skills: 1 }],
  ["between the files and the chats", BREW, "after", { filesUpdated: 1, files: 1, skills: 1 }],
] as const)(
  "#2112: a bot's folder swapped %s gets nothing more, and the rest comes once its own is back",
  async (where, file, when, came) => {
    const routines = !where.endsWith("the chats");
    const e = await broughtOnce(true, routines);
    let before: string[] = [];
    swap.at = {
      file,
      when,
      act: () => {
        e.putAnother();
        before = treeHash(e.folder);
      },
    };
    const stopped = await e.bringOver();
    expect(before).not.toEqual([]);
    // What came before is counted, and nothing after it is, a routine or a chat among them.
    expect(stopped.came).toEqual(came);
    expect(stopped.left).toMatchObject({ folderReplaced: 1 });
    expect(stopped.left).not.toHaveProperty("skillsIncomplete");
    expect(treeHash(e.folder)).toEqual(before);

    e.putBack();
    expect(hashText(readFileSync(join(e.folder, "SOUL.md")))).toBe(hashText(ALL["SOUL.md"]));
    // What was written before is known as brought over, so what is newer there replaces it.
    const all = { ...ALL, "SOUL.md": "# Changed again\n" };
    write(join(e.workspace, "SOUL.md"), all["SOUL.md"]);
    const rest = await e.bringOver();
    expect(rest.came.filesUpdated).toBe(1);
    expect(rest.came.files ?? 0).toBe("files" in came ? 0 : 1);
    expect(rest.came.skills ?? 0).toBe("skills" in came ? 0 : 1);
    expect(rest.came.chats).toBeGreaterThan(0);
    expect((rest.came.schedules ?? 0) > 0).toBe(routines);
    expect(rest.left).not.toHaveProperty("folderReplaced");
    expect(e.files(e.folder)).toEqual(all);
  },
  120_000,
);

it("#2112: a bot's folder that takes another bot's settings between two files gets nothing more", async () => {
  const e = await broughtOnce();
  const settings = join(e.folder, "bot.json");
  const own = readFileSync(settings, "utf8");
  let before: string[] = [];
  swap.at = {
    file: "SOUL.md",
    when: "after",
    act: () => {
      writeFileSync(settings, JSON.stringify({ ...(JSON.parse(own) as object), createdAt: 1 }));
      before = treeHash(e.folder);
    },
  };
  const stopped = await e.bringOver();
  expect(stopped).toMatchObject({ came: { filesUpdated: 1 }, left: { folderReplaced: 1 } });
  expect(treeHash(e.folder)).toEqual(before);
}, 120_000);

it("#2112: a bot with nothing to copy is still listed when its folder is missing", async () => {
  const e = await broughtOnce(false);
  rmSync(join(e.workspace, "SOUL.md"));
  renameSync(e.folder, e.away);
  expect(await e.bringOver()).toMatchObject({ came: {}, left: { botMissing: 1 } });
  expect(existsSync(e.folder)).toBe(false);
}, 120_000);

it("#2112: a bot whose settings file can't be read gets nothing, and what is new once it can be", async () => {
  const e = await broughtOnce();
  const before = treeHash(e.folder);
  const settings = join(e.folder, "bot.json");
  // On Windows another program holds the file; elsewhere the engine has no permission to read it.
  const { mode } = statSync(settings);
  let release = async () => chmodSync(settings, mode);
  if (process.platform === "win32") ({ release } = await heldOpen(settings, "None"));
  else chmodSync(settings, 0);
  onTestFinished(release);
  expect(await e.bringOver()).toMatchObject({ came: {}, left: { botUnconfirmed: 1 } });
  await release();
  expect(treeHash(e.folder)).toEqual(before);
  expect((await e.bringOver()).came).toMatchObject({ files: 1, filesUpdated: 1, skills: 1 });
  expect(e.files(e.folder)).toEqual(ALL);
}, 120_000);

it.each([
  ["is gone", undefined],
  ["is damaged", '{"id":'],
])(
  "#2112: a bot whose settings file %s gets nothing, and what is new once that file is put back",
  async (_, damaged) => {
    const e = await broughtOnce();
    const settings = join(e.folder, "bot.json");
    const own = readFileSync(settings);
    if (damaged === undefined) rmSync(settings);
    else writeFileSync(settings, damaged);
    const before = treeHash(e.folder);
    expect(await e.bringOver()).toMatchObject({ came: {}, left: { botUnconfirmed: 1 } });
    expect(treeHash(e.folder)).toEqual(before);
    writeFileSync(settings, own);
    expect((await e.bringOver()).came).toMatchObject({ files: 1, filesUpdated: 1, skills: 1 });
    expect(e.files(e.folder)).toEqual(ALL);
  },
  120_000,
);

it("#2112: a bot's folder put back with a skill link that leads out of it gets nothing on Windows", async () => {
  const e = await broughtOnce();
  renameSync(e.folder, e.away);
  // The import finds the folder gone, so the engine holds the bot missing until it is checked.
  expect((await e.bringOver()).left).toMatchObject({ botMissing: 1 });
  const outside = join(e.workspace, "..", "outside");
  write(join(outside, "SKILL.md"), "Someone's.\n");
  const place = join(e.away, ".agents", "skills");
  mkdirSync(place, { recursive: true });
  symlinkSync(outside, join(place, "outside"), "junction");
  renameSync(e.away, e.folder);
  const [before, there] = [e.files(e.folder), treeHash(outside)];
  const { came, left } = await e.bringOver();
  expect(treeHash(outside)).toEqual(there);
  if (process.platform !== "win32") {
    // Only on Windows is a folder's place for skills checked before the bot is ready again.
    expect(e.files(e.folder)).toEqual(ALL);
    return;
  }
  expect(came).toEqual({});
  expect(left).toMatchObject({ botReplaced: 1 });
  expect(e.files(e.folder)).toEqual(before);
  unlinkSync(join(e.folder, ".agents", "skills", "outside"));
  expect((await e.bringOver()).came).toMatchObject({ files: 1, filesUpdated: 1, skills: 1 });
  expect(e.files(e.folder)).toEqual(ALL);
}, 120_000);

it("#2112: a bot's folder swapped between two files of a skill gets none of it, in either folder", async () => {
  const e = await broughtOnce(false);
  write(join(e.workspace, BREW), ALL[BREW]);
  write(join(e.workspace, "skills/brew/more.md"), "Beans.\n");
  let before: string[] = [];
  swap.at = {
    file: BREW,
    when: "added",
    act: () => {
      e.putAnother();
      before = treeHash(e.folder);
    },
  };
  expect(await e.bringOver()).toMatchObject({ came: {}, left: { botReplaced: 1 } });
  expect(treeHash(e.folder)).toEqual(before);
  expect(existsSync(join(e.away, "skills/brew"))).toBe(false);
  e.putBack();
  expect((await e.bringOver()).came).toMatchObject({ skills: 1 });
  expect(readdirSync(join(e.folder, "skills"))).toEqual(["brew"]);
  expect(readdirSync(join(e.folder, "skills/brew")).sort()).toEqual(["SKILL.md", "more.md"]);
}, 120_000);

it("#2112: a bot's folder swapped once it got a skill alone is said to have got some of it", async () => {
  const e = await broughtOnce(false);
  write(join(e.workspace, BREW), ALL[BREW]);
  // A chat to come after it.
  makeAgentDatabase(join(e.workspace, "../agents/main/agent/openclaw-agent.sqlite"));
  swap.at = { file: BREW, when: "after", act: e.putAnother };
  expect(await e.bringOver()).toMatchObject({ came: { skills: 1 }, left: { folderReplaced: 1 } });
}, 120_000);

it("#2112: a bot's folder swapped once it got part of a skill alone is said to have got some of it", async () => {
  const e = await broughtOnce(false);
  write(join(e.workspace, BREW), ALL[BREW]);
  // A file that can't come: on Windows another program holds it, elsewhere Windows can't have its name.
  const onWindows = process.platform === "win32";
  const more = join(e.workspace, "skills/brew", onWindows ? "more.md" : "aux.md");
  write(more, "Beans.\n");
  if (onWindows) await heldOpen(more, "None");
  // A chat to come after it.
  makeAgentDatabase(join(e.workspace, "../agents/main/agent/openclaw-agent.sqlite"));
  swap.at = { file: BREW, when: "after", act: e.putAnother };
  const { came, left } = await e.bringOver();
  expect(came).toEqual({});
  expect(left).toMatchObject({ skillsIncomplete: 1, folderReplaced: 1 });
  expect(left).not.toHaveProperty("botReplaced");
  expect(existsSync(join(e.away, BREW))).toBe(true);
}, 120_000);
