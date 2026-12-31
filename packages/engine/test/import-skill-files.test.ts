import {
  chmodSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import type * as Sync from "node:fs";
import type * as Files from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { ScriptedAgent } from "@clawtrate/agents";
import type * as Import from "@clawtrate/import";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { DECOY, makeHome, treeHash, write } from "../../import/test/make-home.ts";
import { makeHermesHome } from "../../import/test/hermes/make-hermes-home.ts";
import { AGENT_TABLES } from "../../import/test/openclaw-tables.ts";
import { startEngine, type ImportFrom, type ImportRow } from "../src/index.ts";
import type * as Keys from "../src/key-files/index.ts";
import { databaseOf, keyBlock, madeUp, zipOf, zipOfOne } from "./key-files-made-up.ts";
import { owner, SECRET } from "./socket.ts";

// What another program does to the home while it is copied: once the home was read, and just
// before and just after the import opens the file at `path`; `first` is the same for the open as the
// home itself is read.
const during = vi.hoisted(() => ({
  read: undefined as (() => void) | undefined,
  first: undefined as { path: string; when: "before" | "after"; act: () => void } | undefined,
  open: undefined as { path: string; when: "before" | "after"; act: () => void } | undefined,
}));
// Every file the import opened, and every folder it listed.
const opened = vi.hoisted(() => [] as string[]);
const listed = vi.hoisted(() => [] as string[]);
vi.mock("node:fs", async (importOriginal) => {
  const original = await importOriginal<typeof Sync>();
  return {
    ...original,
    openSync(...args: Parameters<typeof original.openSync>) {
      const step = during.first?.path === args[0] ? during.first : undefined;
      if (step) during.first = undefined;
      if (step?.when === "before") step.act();
      const fd = original.openSync(...args);
      if (step?.when === "after") step.act();
      return fd;
    },
    readdirSync: ((...args: Parameters<typeof original.readdirSync>) => {
      listed.push(String(args[0]));
      return original.readdirSync(...args);
    }) as typeof original.readdirSync,
  };
});
vi.mock("node:fs/promises", async (importOriginal) => {
  const original = await importOriginal<typeof Files>();
  return {
    ...original,
    async open(...args: Parameters<typeof original.open>) {
      opened.push(String(args[0]));
      const step = during.open?.path === args[0] ? during.open : undefined;
      if (step) during.open = undefined;
      if (step?.when === "before") step.act();
      const handle = await original.open(...args);
      if (step?.when === "after") step.act();
      return handle;
    },
  };
});
// What the check for a key said of each file named rows.yaml, in order.
const checked = vi.hoisted(() => [] as unknown[]);
vi.mock("../src/key-files/index.ts", async (importOriginal) => {
  const original = await importOriginal<typeof Keys>();
  return {
    ...original,
    async keyKindOf(...args: Parameters<typeof original.keyKindOf>) {
      const said = await original.keyKindOf(...args);
      if (args[0].at(-1) === "rows.yaml") checked.push(said);
      return said;
    },
  };
});
vi.mock("@clawtrate/import", async (importOriginal) => {
  const original = await importOriginal<typeof Import>();
  return {
    ...original,
    readOpenClawHome(...args: Parameters<typeof original.readOpenClawHome>) {
      const home = original.readOpenClawHome(...args);
      const act = during.read;
      during.read = undefined;
      act?.();
      return home;
    },
  };
});
afterEach(() => {
  during.read = during.first = during.open = undefined;
  opened.length = listed.length = checked.length = 0;
});

/** An engine that finds the made-up home, and a run of its import to the end. */
async function engine(importFrom: ImportFrom) {
  const home = join(tempDir("import-skill-files-"), "engine");
  const running = await startEngine({
    home,
    ownerSecret: SECRET,
    agents: new Map([["codex", new ScriptedAgent({ turns: [] })]]),
    env: {},
    importFrom,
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
  /** Starts to bring every bot over; `meanwhile` is set once the bots were listed. */
  const start = async (meanwhile: Partial<typeof during> = {}): Promise<string> => {
    const { homes } = (await ask("read", "import.homes", {})) as { homes: { id: string }[] };
    const from = homes[0]?.id;
    const { bots } = (await ask("read", "import.preview", { home: from })) as {
      bots: { source: string }[];
    };
    Object.assign(during, meanwhile);
    const [importId] = (await ask("command", "import.start", {
      home: from,
      bots: bots.map((bot) => bot.source),
      agent: "codex",
    })) as string[];
    return String(importId);
  };
  const result = async (importId: string) =>
    (await ask("read", "import.result", { importId })) as ImportRow;
  /** The run `importId` once it has the status `status`. */
  const ended = (importId: string, status = "done"): Promise<ImportRow> =>
    vi.waitFor(
      async () => {
        const row = await result(importId);
        expect(row.status).toBe(status);
        return row;
      },
      { timeout: 10_000, interval: 20 },
    );
  const stop = (importId: string) => ask("command", "import.stop", { importId });
  const bringOver = async (meanwhile: Partial<typeof during> = {}) => ended(await start(meanwhile));
  return { home, start, result, ended, stop, bringOver };
}

/** The files under `folder`, each by its path with `/` between its parts. */
const filesUnder = (folder: string): string[] =>
  readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(folder, join(entry.parentPath, entry.name)).replaceAll(sep, "/"))
    .sort();

/** What a run left behind for its first bot, as `code place`, a skill's things alone. */
const left = (row: ImportRow): string[] =>
  (row.bots[0]?.items ?? [])
    .filter((item) => /^skill/.test(item.code))
    .map((item) => `${item.code} ${item.where.replaceAll(sep, "/")}`)
    .sort();

/** An engine beside a made-up OpenClaw home whose first bot has a skill named brew. */
async function withBrew(files: Record<string, string | Buffer> = {}) {
  const made = makeHome();
  const brew = join(made.mainWorkspace, "skills/brew");
  for (const [name, content] of Object.entries(files)) write(join(brew, name), content);
  const e = await engine({ home: made.root, env: { OPENCLAW_STATE_DIR: made.dir } });
  /** The bot's own copy of its skills. */
  const skills = (row: ImportRow) => join(e.home, "bots", String(row.bots[0]?.botId), "skills");
  const copied = (row: ImportRow) => filesUnder(join(skills(row), "brew"));
  return { ...e, made, brew, copied, skills };
}

/** Puts another folder, holding `files`, in the place of the one at `path`. */
function replaceFolder(path: string, files: Record<string, string>): void {
  renameSync(path, `${path}-before`);
  for (const [name, content] of Object.entries(files)) write(join(path, name), content);
}

describe("a skill's files when bots come over", () => {
  it("#2112: a key file in a skill's folder stays behind and is named, and the rest of the skill comes over", async () => {
    const keys: Record<string, string | Buffer> = {
      "token.json.txt": JSON.stringify({ token: DECOY }),
      "backup/openclaw.json": JSON.stringify({ gateway: { auth: { token: DECOY } } }),
      "backup/bot.db": databaseOf(
        `${AGENT_TABLES}; CREATE TABLE decoy (a TEXT DEFAULT '${DECOY}');`,
      ),
      "certs/server.txt": `${keyBlock()}${DECOY}\n`,
      "old/garden-1a2b3c.json": JSON.stringify({
        type: "service_account",
        private_key: keyBlock(),
        note: DECOY,
      }),
      "settings.json": JSON.stringify({ url: "https://example.com", password: DECOY }),
      "vars.txt": `HOST=example.com\nAPI_KEY=${DECOY}\n`,
      "home.zip": zipOf({ "home/.env": `KEY=${DECOY}\n` }),
    };
    const { made, home, bringOver, copied } = await withBrew({ ...keys, "notes.md": "Grind.\n" });
    const before = treeHash(made.root);
    const first = await bringOver();
    expect(treeHash(made.root)).toEqual(before);
    expect(copied(first)).toEqual(["SKILL.md", "notes.md"]);
    expect(left(first)).toEqual(
      Object.keys(keys)
        .map((name) => `skillSecretFiles workspace/skills/brew/${name}`)
        .sort(),
    );
    // Nothing of what is in them is kept or said anywhere the engine writes.
    for (const file of filesUnder(home)) {
      expect(readFileSync(join(home, file)).includes(DECOY), file).toBe(false);
    }
    // The skill is here: another run leaves it as it is.
    const again = await bringOver();
    expect(again.bots[0]?.came.skills).toBeUndefined();
    expect(left(again)).toEqual([]);
    expect(copied(again)).toEqual(["SKILL.md", "notes.md"]);
  });

  it("#2112: a key file known by its name is never opened", async () => {
    const { bringOver, brew } = await withBrew({
      "id_ed25519.txt": "a\n",
      "sub/credentials/work.txt": "b\n",
      "notes.md": "Grind.\n",
    });
    const row = await bringOver();
    expect(left(row)).toHaveLength(2);
    const inBrew = opened.filter((path) => path.startsWith(brew + sep));
    expect(inBrew.sort()).toEqual([join(brew, "SKILL.md"), join(brew, "notes.md")]);
  });

  it("#2112: everything in a folder for sign-ins stays behind and is named, and none of it is opened", async () => {
    const kept = [
      ...["secrets/README.md", "secrets/rotate.sh", "scripts/credentials/refresh.ts"],
      ...["creds/step1.png", "Passwords/2026/policy.pdf"],
    ];
    const { bringOver, brew, copied } = await withBrew({
      ...Object.fromEntries(kept.map((name) => [name, "Ask Sam.\n"])),
      "scripts/run.sh": "#!/bin/sh\n",
    });
    const row = await bringOver();
    expect(left(row)).toEqual(
      kept.map((name) => `skillSecretFiles workspace/skills/brew/${name}`).sort(),
    );
    expect(copied(row)).toEqual(["SKILL.md", "scripts/run.sh"]);
    const inBrew = opened.filter((path) => path.startsWith(brew + sep));
    expect(inBrew.sort()).toEqual([join(brew, "SKILL.md"), join(brew, "scripts", "run.sh")]);
  });

  // Windows has no mark that says a file may be run.
  it.skipIf(process.platform === "win32")(
    "#8905: a skill's script that could be run can be run by the bot that got it, and no other file",
    async () => {
      const { bringOver, brew, skills } = await withBrew({
        "scripts/run.sh": "#!/bin/sh\n",
        "notes.md": "Grind.\n",
      });
      chmodSync(join(brew, "scripts/run.sh"), 0o755);
      const at = join(skills(await bringOver()), "brew");
      const runs = (name: string) => (statSync(join(at, name)).mode & 0o111) !== 0;
      expect(["scripts/run.sh", "notes.md", "SKILL.md"].map(runs)).toEqual([true, false, false]);
    },
  );

  it("#2112: a program's own folder for sign-ins is named once as one, and not looked into", async () => {
    const { bringOver, brew, copied } = await withBrew({
      ".ssh/config": "Host garden\n",
      ".ssh/keys/work.txt": "Ask Sam.\n",
      "docs/.aws/README.md": "Ask Sam.\n",
      "docs/notes.md": "Grind.\n",
      ".github/notes.md": "Ask Sam.\n",
    });
    const row = await bringOver();
    expect(left(row)).toEqual([
      "skillOtherFiles workspace/skills/brew/.github",
      "skillSecretFiles workspace/skills/brew/.ssh",
      "skillSecretFiles workspace/skills/brew/docs/.aws",
    ]);
    expect(row.bots[0]?.left).toMatchObject({ skillSecretFiles: 2, skillOtherFiles: 1 });
    expect(copied(row)).toEqual(["SKILL.md", "docs/notes.md"]);
    const inBrew = [...opened, ...listed].filter((path) => path.startsWith(brew + sep));
    expect(inBrew.sort()).toEqual(
      ["SKILL.md", "docs", "docs/notes.md"].map((name) => join(brew, name)).sort(),
    );
  });

  it("#2112: a key file in a Hermes skill stays behind the same way", async () => {
    const made = makeHermesHome();
    write(join(made.dir, "skills/brew/cookies.txt"), `${DECOY}\n`);
    write(join(made.dir, "skills/brew/data/export.txt"), `password=${DECOY}\n`);
    const e = await engine({ home: made.root, env: {} });
    const row = await e.bringOver();
    expect(left(row)).toEqual([
      `skillFolders ${resolve("/opt/team-skills").replaceAll(sep, "/")}`,
      "skillSecretFiles skills/brew/cookies.txt",
      "skillSecretFiles skills/brew/data/export.txt",
      "skillsOff skills/house/tidy",
    ]);
    const skills = join(e.home, "bots", String(row.bots[0]?.botId), "skills");
    expect(filesUnder(join(skills, "brew"))).toEqual(["SKILL.md"]);
  });

  it("#2112: an ordinary skill comes over whole, its .env.example with it", async () => {
    const files: Record<string, string> = {
      ".env.example": "API_KEY=\nDB_PASSWORD=\n",
      "config.json": JSON.stringify({ model: "gpt-5.5", max_tokens: 4096 }),
      "docs/auth.md": `Your key looks like this:\n\n    -----BEGIN ${"PRIVATE"} KEY-----\n    MIIEvQ...\n`,
      "scripts/token.py": 'import os\ntoken = os.environ["API_TOKEN"]\nsecret = load("mail")\n',
      "templates/mail.html": "<p>Dear {{name}}</p>\n",
      "tests/data.json": JSON.stringify({ token: "test-token-1", password: "hunter22" }),
    };
    const { bringOver, brew, copied, skills } = await withBrew(files);
    const row = await bringOver();
    expect(left(row)).toEqual([]);
    expect(copied(row)).toEqual(["SKILL.md", ...Object.keys(files)].sort());
    for (const name of Object.keys(files))
      expect(readFileSync(join(skills(row), "brew", name))).toEqual(readFileSync(join(brew, name)));
  });

  it("#2112: a filled-in .env.example stays behind", async () => {
    const { bringOver, copied } = await withBrew({ ".env.example": `API_KEY=${madeUp(32)}\n` });
    const row = await bringOver();
    expect(left(row)).toEqual(["skillSecretFiles workspace/skills/brew/.env.example"]);
    expect(copied(row)).toEqual(["SKILL.md"]);
  });

  it("#2112: a skill whose SKILL.md holds a key stays behind, and comes over once the key is out", async () => {
    const { home, bringOver, brew, copied, skills } = await withBrew({ "a.md": "Grind.\n" });
    const plain = readFileSync(join(brew, "SKILL.md"), "utf8");
    const key = madeUp(32);
    write(join(brew, "SKILL.md"), `${plain}\nAPI_KEY=${key}\n`);
    const first = await bringOver();
    // Said once, and as something the person can mend, not as a skill the next import finishes.
    expect(left(first)).toEqual(["skillsWithKey workspace/skills/brew"]);
    for (const file of filesUnder(home))
      expect(readFileSync(join(home, file)).includes(key), file).toBe(false);
    expect(readdirSync(skills(first)).sort()).toEqual(["notes", "weather"]);
    write(join(brew, "SKILL.md"), plain);
    const second = await bringOver();
    expect(second.bots[0]?.came.skills).toBe(1);
    expect(copied(second)).toEqual(["SKILL.md", "a.md"]);
  });

  it("#2112: a skill about a tool comes over whole, whatever its folders are named", async () => {
    const files = {
      "docker/Dockerfile": "FROM node:26\nRUN npm ci\n",
      "docker/compose.yml": "services:\n  web:\n    image: node\n",
      "docker/entrypoint.sh": "#!/bin/sh\nexec node .\n",
      "kube/deploy.yaml": "kind: Deployment\nmetadata:\n  name: app\n",
      "kube/serviceaccount.yaml": "kind: ServiceAccount\nmetadata:\n  name: app\n",
      "references/aws/lambda.md": "# Lambda\n",
      "ssh/README.md": "# SSH\n",
    };
    const { bringOver, copied } = await withBrew(files);
    const row = await bringOver();
    expect(left(row)).toEqual([]);
    expect(copied(row)).toEqual(["SKILL.md", ...Object.keys(files)].sort());
  });
});

describe("a skill's file that can't be checked", () => {
  /** A zip archive that opens only with a password. */
  const locked = () => {
    const zip = zipOf({ "a.txt": "Hi\n" });
    zip.writeUInt16LE(1, zip.lastIndexOf(Buffer.from([0x50, 0x4b, 1, 2])) + 8);
    return zip;
  };

  it("#2112: a locked archive stays behind under a reason of its own, and the rest comes over", async () => {
    const { bringOver, copied } = await withBrew({ "data.zip": locked(), "notes.md": "Grind.\n" });
    const row = await bringOver();
    expect(left(row)).toEqual(["skillFilesUnchecked workspace/skills/brew/data.zip"]);
    expect(copied(row)).toEqual(["SKILL.md", "notes.md"]);
  });

  it("#2112: a skill whose SKILL.md can't be checked stays behind", async () => {
    const { bringOver, skills } = await withBrew({ "SKILL.md": locked() });
    const row = await bringOver();
    expect(left(row)).toEqual(["skillsUnchecked workspace/skills/brew"]);
    expect(readdirSync(skills(row)).sort()).toEqual(["notes", "weather"]);
  });

  it("#2112: an archive whose files are all the same bytes is named, and the engine answers meanwhile", async () => {
    const data = zipOfOne(5000, 7 * 1024 * 1024);
    const { brew, start, result, ended, copied } = await withBrew({ "data.zip": data });
    const importId = await start();
    await vi.waitFor(() => expect(opened).toContain(join(brew, "data.zip")), 10_000);
    const asked = performance.now();
    expect((await result(importId)).bots).toBeDefined();
    expect(performance.now() - asked).toBeLessThan(2000);
    const row = await ended(importId);
    expect(left(row)).toEqual(["skillFilesUnchecked workspace/skills/brew/data.zip"]);
    expect(copied(row)).toEqual(["SKILL.md"]);
  });

  /** A list that takes the check a while: a million short lines. */
  const rows = "a: b\n".repeat(1_000_000);

  it("#2112: the engine answers while it checks a file, and one it can't finish is named", async () => {
    const e = await withBrew({ "rows.yaml": rows, "zebra.md": "Grind.\n" });
    // The check's own clock: past its limit on that file once the engine has answered.
    const now = performance.now.bind(performance);
    let answered = false;
    let ahead = 0;
    performance.now = () => {
      if (answered && opened.at(-1) === join(e.brew, "rows.yaml")) ahead += 1000;
      return now() + ahead;
    };
    onTestFinished(() => void Reflect.deleteProperty(performance, "now"));
    const importId = await e.start();
    await vi.waitFor(() => expect(opened).toContain(join(e.brew, "rows.yaml")), 10_000);
    expect((await e.result(importId)).status).toBe("running");
    answered = true;
    const row = await e.ended(importId);
    expect(left(row)).toEqual(["skillFilesUnchecked workspace/skills/brew/rows.yaml"]);
    expect(e.copied(row)).toEqual(["SKILL.md", "zebra.md"]);
  });

  it("#2112: a skill whose files take more than a minute together comes over with those checked by then, and the rest are named", async () => {
    const names = Array.from({ length: 60 }, (_, at) => `docs/${String(at).padStart(2, "0")}.md`);
    const e = await withBrew(Object.fromEntries(names.map((name) => [name, "Grind.\n"])));
    // A clock on which each of brew's files takes a few seconds.
    const now = performance.now.bind(performance);
    let ahead = 0;
    performance.now = () => {
      if (opened.at(-1)?.startsWith(join(e.brew, "docs"))) ahead += 200;
      return now() + ahead;
    };
    onTestFinished(() => void Reflect.deleteProperty(performance, "now"));
    const row = await e.bringOver();
    const came = e.copied(row).filter((name) => name !== "SKILL.md");
    expect(came.length).toBeGreaterThan(5);
    expect(came.length).toBeLessThan(names.length);
    expect(left(row)).toEqual(
      names
        .filter((name) => !came.includes(name))
        .map((name) => `skillFilesUnchecked workspace/skills/brew/${name}`),
    );
    expect(ahead).toBeGreaterThan(60_000);
    // It is brought over, and the skills after it have a minute of their own.
    expect(row.bots[0]?.came.skills).toBe(3);
  });

  it("#2112: Stop ends an import in the middle of checking a file, which stays behind until the next import checks it whole", async () => {
    // Its key is on the last line, far past where the check is as it stops.
    const long = `${rows.slice(0, rows.length / 4)}token: ${DECOY}\n`;
    const e = await withBrew({ "rows.yaml": long });
    const importId = await e.start();
    await vi.waitFor(() => expect(opened).toContain(join(e.brew, "rows.yaml")), 10_000);
    await e.stop(importId);
    const row = await e.ended(importId, "stopped");
    expect(checked).toEqual(["stopped"]);
    expect(row.bots[0]?.came.skills).toBeUndefined();
    expect(left(row)).toEqual([]);
    for (const file of filesUnder(e.home)) expect(file).not.toMatch(/rows\.yaml$/);

    const next = await e.bringOver();
    expect(checked).toEqual(["stopped", expect.any(String)]);
    expect(checked[1]).not.toBe("stopped");
    expect(next.bots[0]?.came.skills).toBe(3);
    expect(left(next)).toEqual(["skillSecretFiles workspace/skills/brew/rows.yaml"]);
    expect(e.copied(next)).toEqual(["SKILL.md"]);
  });
});

describe("a skill's folder is checked again as it is copied", () => {
  const OTHER = { "SKILL.md": `# ${DECOY}\n`, "notes.md": `${DECOY}\n` };
  const none = async (e: Awaited<ReturnType<typeof withBrew>>, row: ImportRow) => {
    for (const file of filesUnder(e.home))
      expect(readFileSync(join(e.home, file)).includes(DECOY), file).toBe(false);
    // With the home at rest, the next run brings what is there now.
    expect(row.bots[0]?.came.skills).toBe(2);
    expect((await e.bringOver()).bots[0]?.came.skills).toBe(1);
  };

  it.each(["another folder", "a link"])(
    "#2112: when %s is in its place once the home was read, none of it comes over that time",
    async (what) => {
      const e = await withBrew({ "notes.md": "Grind.\n" });
      const elsewhere = tempDir("elsewhere-");
      for (const [name, content] of Object.entries(OTHER)) write(join(elsewhere, name), content);
      const row = await e.bringOver({
        read() {
          if (what === "another folder") return replaceFolder(e.brew, OTHER);
          renameSync(e.brew, `${e.brew}-before`);
          symlinkSync(elsewhere, e.brew);
        },
      });
      expect(left(row)).toEqual(["skillsUnreadable workspace/skills/brew"]);
      expect(readdirSync(e.skills(row)).sort()).toEqual(["notes", "weather"]);
      for (const file of filesUnder(e.home))
        expect(readFileSync(join(e.home, file)).includes(DECOY), file).toBe(false);
    },
  );

  it.each(["before", "after"] as const)(
    "#2112: when a folder in it is replaced just %s a file is opened, that file stays behind and the next import finishes the skill",
    async (when) => {
      const e = await withBrew({ "docs/notes.md": "Grind.\n" });
      const docs = join(e.brew, "docs");
      const act = () => replaceFolder(docs, { "notes.md": `${DECOY}\n` });
      const row = await e.bringOver({ open: { path: join(docs, "notes.md"), when, act } });
      expect(left(row)).toEqual([
        "skillFilesChanged workspace/skills/brew/docs/notes.md",
        "skillsIncomplete workspace/skills/brew",
      ]);
      expect(e.copied(row)).toEqual(["SKILL.md"]);
      renameSync(docs, `${docs}-other`);
      renameSync(`${docs}-before`, docs);
      writeFileSync(join(`${docs}-other`, "notes.md"), "Another.\n");
      await none(e, row);
    },
  );

  it("#2112: a listed file that is in another folder at the same path by then stays behind", async () => {
    const e = await withBrew({ "docs/notes.md": "Grind.\n" });
    const docs = join(e.brew, "docs");
    const act = () => {
      renameSync(docs, `${docs}-before`);
      mkdirSync(docs);
      renameSync(join(`${docs}-before`, "notes.md"), join(docs, "notes.md"));
    };
    const row = await e.bringOver({ open: { path: join(docs, "notes.md"), when: "before", act } });
    expect(left(row)).toContain("skillFilesChanged workspace/skills/brew/docs/notes.md");
    expect(e.copied(row)).toEqual(["SKILL.md"]);
  });

  it.each(["another file", "a link"])(
    "#2112: when %s takes a listed file's place, it stays behind and is named",
    async (what) => {
      const e = await withBrew({ "notes.md": "Grind.\n" });
      const notes = join(e.brew, "notes.md");
      const row = await e.bringOver({
        open: {
          path: notes,
          when: "before",
          act() {
            renameSync(notes, join(e.brew, "../notes-before.md"));
            const other = join(tempDir("elsewhere-"), "other.md");
            write(what === "a link" ? other : notes, `${DECOY}\n`);
            if (what === "a link") symlinkSync(other, notes);
          },
        },
      });
      const code = what === "a link" ? "skillFilesNotPlain" : "skillFilesChanged";
      expect(left(row)).toEqual([
        `${code} workspace/skills/brew/notes.md`,
        "skillsIncomplete workspace/skills/brew",
      ]);
      expect(e.copied(row)).toEqual(["SKILL.md"]);
    },
  );
});

describe("what is replaced while the home is first read", () => {
  it("#2112: a bot's file saved again is named, and the next import brings it", async () => {
    const e = await withBrew();
    const soul = join(e.made.mainWorkspace, "SOUL.md");
    const act = () => {
      write(`${soul}.new`, "# Another\n");
      renameSync(`${soul}.new`, soul);
    };
    const row = await e.bringOver({ first: { path: soul, when: "after", act } });
    expect(row.bots[0]?.items).toContainEqual({
      code: "filesChanged",
      where: join("workspace", "SOUL.md"),
    });
    const next = await e.bringOver();
    const own = join(e.home, "bots", String(next.bots[0]?.botId), "SOUL.md");
    expect(readFileSync(own, "utf8")).toBe("# Another\n");
  });

  it("#2112: a skill is named, none of the same name takes its place, and the next import brings it", async () => {
    const e = await withBrew({ "notes.md": "Grind.\n" });
    const act = () => replaceFolder(e.brew, { "SKILL.md": `# ${DECOY}\n` });
    const row = await e.bringOver({
      first: { path: join(e.brew, "SKILL.md"), when: "before", act },
    });
    expect(left(row)).toEqual(["skillsUnreadable workspace/skills/brew"]);
    expect(readdirSync(e.skills(row)).sort()).toEqual(["notes", "weather"]);
    renameSync(e.brew, join(e.made.root, "other"));
    renameSync(`${e.brew}-before`, e.brew);
    const next = await e.bringOver();
    expect(e.copied(next)).toEqual(["SKILL.md", "notes.md"]);
  });
});

describe("a bot's own file is checked again as it is copied", () => {
  it("#2112: when its folder is another by then, it stays behind and the next import brings what is there", async () => {
    const e = await withBrew();
    const memory = join(e.made.mainWorkspace, "memory");
    write(join(memory, "garden.md"), "Tomatoes.\n");
    const row = await e.bringOver({
      read() {
        renameSync(memory, join(dirname(memory), "memory-before"));
        mkdirSync(memory);
        writeFileSync(join(memory, "garden.md"), "Roses.\n");
      },
    });
    const items = row.bots[0]?.items ?? [];
    expect(items).toContainEqual({
      code: "filesChanged",
      where: join("workspace", "memory", "garden.md"),
    });
    const own = join(e.home, "bots", String(row.bots[0]?.botId), "memory/garden.md");
    expect(() => readFileSync(own)).toThrow("ENOENT");
    await e.bringOver();
    expect(readFileSync(own, "utf8")).toBe("Roses.\n");
  });
});
