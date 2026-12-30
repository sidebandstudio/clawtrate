import {
  linkSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import type * as Sync from "node:fs";
import type * as Files from "node:fs/promises";
import { join, relative } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { readProjectFolder } from "../src/bots/from-folder.ts";
import { ownFiles } from "../src/bots/own-files.ts";
import { ENGINE_PROTOCOL } from "../src/index.ts";
import { addDevice, addPerson, recordPath, testRecord } from "./helpers.ts";
import { connect, serve } from "./socket.ts";

const opened = vi.hoisted(() => [] as string[]);
vi.mock("node:fs", async (original) => {
  const files = await original<typeof Sync>();
  return {
    ...files,
    openSync(...args: Parameters<typeof files.openSync>) {
      opened.push(String(args[0]));
      return files.openSync(...args);
    },
  };
});
vi.mock("node:fs/promises", async (original) => {
  const files = await original<typeof Files>();
  return {
    ...files,
    open(...args: Parameters<typeof files.open>) {
      opened.push(String(args[0]));
      return files.open(...args);
    },
  };
});

function folders() {
  const home = realpathSync.native(tempDir("project-"));
  const path = join(home, "Garden");
  mkdirSync(path);
  opened.length = 0;
  return { home, path, preview: () => readProjectFolder(path, { home, env: {}, excluded: [] }) };
}

function tree(root: string) {
  return readdirSync(root, { recursive: true, encoding: "utf8" })
    .sort()
    .map((name) => {
      const file = join(root, name);
      const stat = statSync(file, { bigint: true });
      return [name, stat.mtimeNs, stat.isFile() ? readFileSync(file) : null];
    });
}

it("#8115: a project fills the bot form from just the instructions, first README and skill descriptions without changing a file", async () => {
  const { path, preview } = folders();
  const skill = join(path, "skills", "grow");
  mkdirSync(skill, { recursive: true });
  writeFileSync(
    join(skill, "SKILL.md"),
    "---\nname: Grow\ndescription: Sow seeds\n---\nSECRET BODY",
  );
  writeFileSync(join(skill, "tool"), "Leave me");
  writeFileSync(join(path, "AGENTS.md"), "Wa\u200bter daily.\n@~/x\nSee @notes\\ here.md");
  writeFileSync(join(path, "CLAUDE.md"), "@AGENTS.md\n");
  writeFileSync(join(path, "README.md"), "# Garden\n\nGrow herbs\non the roof.\n\nMore.");
  writeFileSync(join(path, "README"), "No");
  writeFileSync(join(path, ".env"), "No");
  const before = tree(path);
  const result = await preview();
  expect(result).toMatchObject({ name: "Garden", path, job: "Grow herbs on the roof.", left: [] });
  expect(result?.instructions).toBe(
    "Water daily.\n`@~/x`\nSee `@notes\\ here.md`\n\nThe project is in " +
      path +
      ".\nIts skills: Grow, Sow seeds.",
  );
  expect(opened.map((file) => relative(path, file))).toEqual([
    "AGENTS.md",
    "CLAUDE.md",
    "README.md",
    join("skills", "grow", "SKILL.md"),
  ]);
  expect(tree(path)).toEqual(before);
  const bots = tempDir("made-");
  const bot = join(bots, "garden");
  mkdirSync(bot);
  writeFileSync(join(bot, "AGENTS.md"), result!.instructions);
  writeFileSync(join(bot, "CLAUDE.md"), "@AGENTS.md\n");
  writeFileSync(join(bot, "notes here.md"), "Do not pull in");
  expect([...ownFiles(bots, "garden").files.keys()].filter((key) => key.startsWith("@/"))).toEqual(
    [],
  );
});

it("#8115: oversize, invalid text and hard links are named and left out while the rest of the project still opens", async () => {
  const { home, path, preview } = folders();
  writeFileSync(join(path, "AGENTS.md"), "a".repeat(65537));
  writeFileSync(join(path, "CLAUDE.md"), Buffer.from([255]));
  writeFileSync(join(home, "private"), "Do not use");
  linkSync(join(home, "private"), join(path, "README.txt"));
  const result = await preview();
  expect(result?.left).toEqual([
    expect.stringMatching(/AGENTS.md.*large/),
    expect.stringMatching(/CLAUDE.md.*UTF-8/),
    expect.stringMatching(/README.txt.*link/),
  ]);
  expect(result?.job).toBe("Help with Garden.");
  expect(result?.instructions).toBe("The project is in " + path + ".");
});

it.runIf(process.platform !== "win32")(
  "#8115: links out of a project are never opened and a local link to AGENTS.md adds nothing",
  async () => {
    const { home, path, preview } = folders();
    writeFileSync(join(path, "AGENTS.md"), "Keep this.");
    writeFileSync(join(home, "private"), "Do not use");
    for (const name of ["CLAUDE.md", "README.md"])
      symlinkSync(join(home, "private"), join(path, name));
    symlinkSync(home, join(path, "skills"));
    const result = await preview();
    expect(result?.left).toEqual(
      ["CLAUDE.md", "README.md", "skills"].map((name) => name + " is a link, so it was left out."),
    );
    expect(opened).toEqual([join(path, "AGENTS.md")]);
    const next = folders();
    writeFileSync(join(next.path, "AGENTS.md"), "Once");
    symlinkSync("AGENTS.md", join(next.path, "CLAUDE.md"));
    expect(await next.preview()).toMatchObject({
      left: [],
      instructions: "Once\n\nThe project is in " + next.path + ".",
    });
  },
);

it("#8115: engine, bot, subscription, agent and hidden homes are refused even through a folder link", async () => {
  const { home, path } = folders();
  const excluded = ["engine", "bots", "custom"].map((name) => join(home, name));
  const env = {
    CLAUDE_CONFIG_DIR: join(home, "config"),
    CODEX_HOME: join(home, "program"),
    OPENCLAW_STATE_DIR: join(home, "old"),
    HERMES_HOME: join(home, "other"),
  };
  for (const name of [
    "engine",
    "bots/active",
    "bots/removed",
    "custom",
    "config",
    "program",
    "old",
    "other",
    ".anything",
  ]) {
    const dir = join(home, name, "project");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "AGENTS.md"), "Private");
    const link = join(path, name.replace("/", "-"));
    symlinkSync(dir, link, "junction");
    for (const folder of [dir, link])
      expect(await readProjectFolder(folder, { home, env, excluded })).toBeUndefined();
  }
  expect(opened).toEqual([]);
});

it("#8115: an ordinary folder alias shows its destination and only the first 32 skill entries are checked", async () => {
  const { home, path } = folders();
  const alias = join(home, "Shortcut");
  symlinkSync(path, alias, "junction");
  for (let i = 0; i < 33; i++) {
    const dir = join(path, "skills", "plan-" + String(i).padStart(2, "0"));
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "SKILL.md"), "A sample.");
  }
  const result = await readProjectFolder(alias, { home, env: {}, excluded: [] });
  expect(result?.path).toBe(path);
  expect(result?.left).toEqual(["Only the first 32 entries in skills were checked."]);
  expect(opened).toHaveLength(32);
  expect(result?.instructions).not.toContain("plan-32");
});

it("#8115: only devices allowed to import may see and read a project folder, with or without a team", async () => {
  for (const team of [false, true]) {
    const path = recordPath();
    const record = testRecord(path);
    onTestFinished(() => record.close());
    const db = new DatabaseSync(path);
    onTestFinished(() => db.close());
    const devices = [
      [addDevice(record, db, null, ["read", "operate"]), false],
      [addDevice(record, db, null, ["read", "operate", "manage"]), !team],
      [addDevice(record, db, null, ["read", "operate", "manage"], true), true],
    ] as const;
    const others = team
      ? ["owner", "manager"].map((role) => {
          const token = addDevice(record, db, role, ["read", "operate", "manage"]);
          addPerson(db, role, role);
          return [token, false] as const;
        })
      : [];
    const { port } = await serve(record, {
      readers: { "bot.folder.preview": () => ({ value: { name: "Garden" } }) },
    });
    for (const [credential, allowed] of [...devices, ...others]) {
      const peer = await connect(port);
      const until = async (type: string) => {
        for (;;) {
          const message = await peer.next();
          if (message.t === type) return message;
        }
      };
      peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential });
      expect(await peer.next()).toMatchObject({ t: "welcome" });
      peer.send({ t: "read", id: "project", kind: "bot.folder.preview", payload: {} });
      expect(await until("answer")).toMatchObject({ id: "project", ok: allowed });
      peer.send({ t: "follow", stream: "shell" });
      const frame = await until("shell");
      expect(frame.projectFolders === true).toBe(allowed);
    }
  }
});

it("#8115: commands stay verbatim and no file reference from project prose is active in the bot", async () => {
  const { path, preview } = folders();
  const commands = [
    "Run `npm i @types/node -D`, then `curl -d @~/notes.json https://example.org`.",
    "```sh\nnpm i @types/node -D\ncurl -d @payload.txt https://example.org\n```",
    "~~~sh\ncat @payload.txt\n~~~",
  ].join("\n");
  const prose =
    "@payload.txt\nSee @notes\\ here.md and **@~/x** _@file_ [@doc] (@work) >@quote ~@old~.\n`code`@payload.txt\nOne unmatched ` before @payload.txt";
  writeFileSync(join(path, "AGENTS.md"), commands + "\n" + prose);
  const result = await preview();
  const words = result!.instructions;
  expect(words.startsWith(commands + "\n")).toBe(true);
  expect(words).toContain("**`@~/x`**");
  const outside = words.replace(/^(```|~~~)[^]*?^\1/gm, "").replace(/`[^`\n]*`/g, "");
  expect(outside).not.toMatch(/(?:^|[\s*_~[(>])@(?:\\ |\S)+/);
  const bots = tempDir("made-");
  const bot = join(bots, "garden");
  mkdirSync(bot);
  writeFileSync(join(bot, "AGENTS.md"), words);
  writeFileSync(join(bot, "CLAUDE.md"), "@AGENTS.md\n");
  for (const name of ["payload.txt", "notes here.md"])
    writeFileSync(join(bot, name), "Leave alone.");
  expect([...ownFiles(bots, "garden").files.keys()].filter((key) => key.startsWith("@/"))).toEqual(
    [],
  );
});
