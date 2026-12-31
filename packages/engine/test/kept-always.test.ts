// What Claude Code kept of "Always allow" in a bot's folder, listed and taken out one at a time
// (`bots/kept-always.ts`), on made-up folders and against a whole engine on the scripted agent.
import { ScriptedAgent } from "@clawtrate/agents";
import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import * as files from "../src/bots/files.ts";
import {
  allowEntries,
  keptAlways,
  removeKeptAlways,
  withoutEntry,
} from "../src/bots/kept-always.ts";
import { openRecord, startEngine } from "../src/index.ts";
import { botCallers, botReaders } from "../src/bots/work.ts";
import { CALL_SCOPES, READ_SCOPES } from "../src/wire/scopes.ts";
import { ENGINE_PROTOCOL } from "../src/index.ts";
import { addDevice, addPerson, testRecord } from "./helpers.ts";
import { connect, owner, SECRET, type Frame, type Peer } from "./socket.ts";

vi.mock("../src/bots/files.ts", async (actual) => {
  const real = await actual<typeof files>();
  return { ...real, writeFile: vi.fn(real.writeFile) };
});

/** A person's own file: its spacing, its other settings and the order of its keys are theirs. */
const SETTINGS = `{
    "model": "opus",
  "permissions": { "deny": ["Bash(rm *)"],
    "allow": [
      "Bash(npm test)",
      "WebFetch(domain:example.com)" ,
\t"Bash(echo \\"}],[\\")"
    ], "ask": [ ]
  },
  "hooks": {"allow": ["no", "rule"]},   "outputStyle": "caf\u00e9"
}

`;
const RULES = ["Bash(npm test)", "WebFetch(domain:example.com)", 'Bash(echo "}],[")'];

/** A bot's folder with `text` as its settings file. */
function folderWith(text?: string | Uint8Array) {
  const folder = join(tempDir("kept-always-"), "bot");
  mkdirSync(join(folder, ".claude"), { recursive: true });
  const file = join(folder, ".claude", "settings.local.json");
  if (text !== undefined) writeFileSync(file, text);
  return { folder, file };
}

describe("#4443: what Claude Code kept in a bot's folder", () => {
  it("#4443: lists the texts under permissions.allow in the file's order, and nothing else of it", () => {
    expect(keptAlways(folderWith(SETTINGS).folder)?.rules).toEqual(RULES);
    expect(keptAlways(folderWith("{}").folder)?.rules).toEqual([]);
    expect(keptAlways(folderWith().folder)?.rules).toEqual([]);
  });

  it("#4443: taking one out leaves every other byte of the file, and the file's permissions", () => {
    const left = [
      ['      "Bash(npm test)",\n      "WebF', '      "WebF'],
      ['"WebFetch(domain:example.com)" ,\n\t"Bash', '"Bash'],
      [' ,\n\t"Bash(echo \\"}],[\\")"\n', "\n"],
    ];
    for (const [index, [was = "", is = ""]] of left.entries()) {
      const { folder, file } = folderWith(SETTINGS);
      chmodSync(file, 0o600);
      const { hash } = keptAlways(folder)!;
      const after = removeKeptAlways(folder, index, hash);
      expect(SETTINGS).toContain(was);
      expect(readFileSync(file, "utf8")).toBe(SETTINGS.replace(was, () => is));
      expect(after?.rules).toEqual(RULES.filter((_, at) => at !== index));
      if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
      expect(readdirSync(dirname(file))).toEqual(["settings.local.json"]);
    }
  });

  it("#4443: one press takes one entry, also of two that read the same, and the last leaves an empty list", () => {
    const { folder, file } = folderWith('{"permissions":{"allow":["Read","Read"]}}');
    const one = removeKeptAlways(folder, 1, keptAlways(folder)!.hash)!;
    expect(readFileSync(file, "utf8")).toBe('{"permissions":{"allow":["Read"]}}');
    expect(one.rules).toEqual(["Read"]);
    expect(removeKeptAlways(folder, 0, one.hash)?.rules).toEqual([]);
    expect(readFileSync(file, "utf8")).toBe('{"permissions":{"allow":[]}}');
  });

  it.each([
    ["a comment", '{"permissions":{"allow":["Read"]}} // mine'],
    ["a comma too many", '{"permissions":{"allow":["Read",]}}'],
    ["a key given twice", '{"permissions":{"allow":["Read"],"allow":["Glob"]}}'],
    [
      "a key given twice, once with an escape",
      '{"permissions":{"allow":["Read"]},"\\u0070ermissions":{}}',
    ],
    ["an entry that is no text", '{"permissions":{"allow":["Read",1]}}'],
    ["a list that is none", '{"permissions":{"allow":"Read"}}'],
    ["no settings", '["Read"]'],
    ["a mark ahead of it", '\ufeff{"permissions":{"allow":["Read"]}}'],
    ["nothing", ""],
  ])("#4443: a file with %s lists nothing, and nothing in it is changed", (_, text) => {
    const { folder, file } = folderWith(text);
    expect(allowEntries(text)).toBeUndefined();
    expect(withoutEntry(text, 0)).toBeUndefined();
    expect(keptAlways(folder)).toBeNull();
    const hash = files.hashText(readFileSync(file));
    expect(() => removeKeptAlways(folder, 0, hash)).toThrow(files.BotError);
    expect(readFileSync(file, "utf8")).toBe(text);
  });

  it("#4443: a file that is not whole text lists nothing", () => {
    const text = Buffer.from('{"permissions":{"allow":["Read"]},"note":"?"}');
    text[text.indexOf("?")] = 0xff;
    expect(keptAlways(folderWith(text).folder)).toBeNull();
  });

  it("#4443: an entry that isn't there, or a file changed since it was listed, takes nothing out", () => {
    const { folder, file } = folderWith(SETTINGS);
    const { hash } = keptAlways(folder)!;
    expect(() => removeKeptAlways(folder, 3, hash)).toThrow(files.BotError);
    expect(readFileSync(file, "utf8")).toBe(SETTINGS);
    const changed = SETTINGS.replace("npm test", "npm run");
    writeFileSync(file, changed);
    expect(() => removeKeptAlways(folder, 0, hash)).toThrow(files.BotError);
    expect(readFileSync(file, "utf8")).toBe(changed);
  });

  it("#4443: a file changed while the new one is written stays as it changed", async () => {
    const { folder, file } = folderWith(SETTINGS);
    const { hash } = keptAlways(folder)!;
    const real = await vi.importActual<typeof files>("../src/bots/files.ts");
    vi.mocked(files.writeFile).mockImplementationOnce((folders, name, data, before, mode) =>
      real.writeFile(
        folders,
        name,
        data,
        (write) => {
          writeFileSync(file, '{"mine":true}');
          if (typeof before === "function") before(write);
        },
        mode,
      ),
    );
    expect(() => removeKeptAlways(folder, 0, hash)).toThrow(files.BotError);
    expect(readFileSync(file, "utf8")).toBe('{"mine":true}');
    expect(readdirSync(dirname(file))).toEqual(["settings.local.json"]);
  });

  it.skipIf(process.platform === "win32")(
    "#4443: a link in the way, a second name of the file, or one its owner can't write lists nothing",
    () => {
      const elsewhere = folderWith(SETTINGS);
      const linked = folderWith();
      symlinkSync(elsewhere.file, linked.file);
      expect(keptAlways(linked.folder)).toBeNull();

      const byFolder = join(tempDir("kept-always-"), "bot");
      mkdirSync(byFolder);
      symlinkSync(dirname(elsewhere.file), join(byFolder, ".claude"));
      expect(keptAlways(byFolder)).toBeNull();

      const readOnly = folderWith(SETTINGS);
      chmodSync(readOnly.file, 0o400);
      expect(keptAlways(readOnly.folder)).toBeNull();

      const twice = folderWith();
      linkSync(elsewhere.file, twice.file);
      expect(keptAlways(twice.folder)).toBeNull();
      const { hash } = { hash: files.hashText(SETTINGS) };
      for (const { folder } of [linked, { folder: byFolder }, readOnly, twice]) {
        expect(() => removeKeptAlways(folder, 0, hash)).toThrow(files.BotError);
      }
      expect(readFileSync(elsewhere.file, "utf8")).toBe(SETTINGS);
    },
  );

  it("#4443: a repository above the folder may hold more, but not one at the folder or the home folder", () => {
    const { folder } = folderWith(SETTINGS);
    const above = dirname(folder);
    expect(keptAlways(folder)).not.toHaveProperty("more");
    mkdirSync(join(above, ".git"));
    expect(keptAlways(folder)).toMatchObject({ rules: RULES, more: true });
    vi.stubEnv("HOME", above);
    vi.stubEnv("USERPROFILE", above);
    onTestFinished(() => void vi.unstubAllEnvs());
    expect(keptAlways(folder)).not.toHaveProperty("more");
    vi.unstubAllEnvs();
    mkdirSync(join(folder, ".git"));
    expect(keptAlways(folder)).not.toHaveProperty("more");
  });
});

let ids = 0;
async function ask(peer: Peer, t: "read" | "call" | "command", kind: string, payload: Frame) {
  const id = `k-${++ids}`;
  peer.send({ t, id, kind, payload });
  for (;;) {
    const frame = await peer.next();
    if (frame.id === id) return frame;
  }
}

/** An engine with a bot whose record says that Claude Code kept something, and one with nothing. */
async function engineWithKept() {
  const home = join(tempDir("engine-kept-always-"), "home");
  const agent = new ScriptedAgent({
    turns: [1, 2, 3].map(() => [{ type: "say", pieces: ["Done."] }]),
    capabilities: { canResumeAfterRestart: true },
    sessionId: "conversation-1",
  });
  const start = async () => {
    const engine = await startEngine({
      ...{ home, ownerSecret: SECRET, env: {} },
      agents: new Map([["claude", agent]]),
    });
    onTestFinished(() => engine.close());
    return { engine, peer: await owner(engine.port) };
  };
  const first = await start();
  const make = async (kind: string, payload: Frame) =>
    ((await ask(first.peer, "command", kind, payload)).made as string[])[0]!;
  const bot = (name: string) => make("bot.create", { name, job: "Plans.", agent: "claude" });
  const [botId, other] = [await bot("Otto"), await bot("Pip")];
  await vi.waitFor(() => expect(existsSync(join(home, "bots", other, "bot.json"))).toBe(true));
  const taskId = await make("task.create", { botId, title: "Chores" });
  await first.engine.close();
  const db = new DatabaseSync(join(home, "record.sqlite"));
  db.prepare("UPDATE bots SET kept_always_json = ? WHERE id = ?").run('["claude"]', botId);
  db.close();
  for (const id of [botId, other]) {
    mkdirSync(join(home, "bots", id, ".claude"), { recursive: true });
    writeFileSync(join(home, "bots", id, ".claude", "settings.local.json"), SETTINGS);
  }
  return { ...(await start()), home, agent, botId, other, taskId };
}

describe("#4443: on the engine", { timeout: 30_000 }, () => {
  it("#4443: a person who may change the bot lists them and takes one out, and the next run opens a new session in the same conversation", async () => {
    const { peer, home, agent, botId, taskId } = await engineWithKept();
    expect([READ_SCOPES["bot.kept-always"], CALL_SCOPES["bot.kept-always.remove"]]).toEqual([
      "manage",
      "manage",
    ]);
    const run = async (count: number) => {
      await ask(peer, "command", "message.send", { taskId, text: "Go on" });
      await vi.waitFor(async () => {
        peer.send({ t: "follow", stream: "task", taskId });
        let shown: Frame;
        do shown = await peer.next();
        while (shown.t !== "task.snapshot");
        peer.send({ t: "unfollow", stream: "task", taskId });
        const ended = (shown.turns as Frame[]).filter((turn) => turn.status === "finished");
        expect(ended).toHaveLength(count);
      });
    };
    await run(1);
    await run(2);
    expect(agent.opened).toHaveLength(1);

    const listed = await ask(peer, "read", "bot.kept-always", { botId });
    expect(listed).toMatchObject({ ok: true, value: { rules: RULES } });
    const { hash } = listed.value as { hash: string };
    const removed = await ask(peer, "call", "bot.kept-always.remove", { botId, index: 0, hash });
    expect(removed).toMatchObject({ ok: true, value: { rules: RULES.slice(1) } });
    const file = join(home, "bots", botId, ".claude", "settings.local.json");
    expect(allowEntries(readFileSync(file, "utf8"))?.map((each) => each.text)).toEqual(
      RULES.slice(1),
    );
    await run(3);
    expect(agent.opened.map((each) => each.resumeSessionId)).toEqual([undefined, "conversation-1"]);

    // Pressed again from a page that shows the file as it was, and a call that names no entry.
    for (const payload of [
      { botId, index: 0, hash },
      { botId, hash: (removed.value as { hash: string }).hash },
    ]) {
      expect(await ask(peer, "call", "bot.kept-always.remove", payload)).toMatchObject({
        ok: false,
      });
    }
    expect(allowEntries(readFileSync(file, "utf8"))).toHaveLength(2);
  });

  it("#4443: a bot that works on another computer lists nothing here, and nothing is taken out", async () => {
    const { engine, home, botId } = await engineWithKept();
    await engine.close();
    const path = join(home, "record.sqlite");
    const record = openRecord(path);
    onTestFinished(() => record.close());
    const on = { record, botsRoot: join(home, "bots") };
    const listed = () => botReaders(on)["bot.kept-always"]!({ botId }, AbortSignal.any([]));
    expect(listed()).toMatchObject({ value: { rules: RULES } });
    const db = new DatabaseSync(path);
    db.prepare("UPDATE bots SET works_on = 'machine-1' WHERE id = ?").run(botId);
    db.close();
    expect(listed()).toEqual({ value: null });
    const file = join(home, "bots", botId, ".claude", "settings.local.json");
    const payload = { botId, index: 0, hash: files.hashText(readFileSync(file)) };
    expect(botCallers(on)["bot.kept-always.remove"]!(payload)).toEqual({ refused: "stale" });
    expect(readFileSync(file, "utf8")).toBe(SETTINGS);
  });

  it("#4443: a bot whose record says nothing was kept lists nothing, whatever its file says, and nothing is taken out", async () => {
    const { peer, home, other } = await engineWithKept();
    expect(await ask(peer, "read", "bot.kept-always", { botId: other })).toMatchObject({
      ...{ ok: true, value: null },
    });
    const file = join(home, "bots", other, ".claude", "settings.local.json");
    const payload = { botId: other, index: 0, hash: files.hashText(readFileSync(file)) };
    expect(await ask(peer, "call", "bot.kept-always.remove", payload)).toMatchObject({
      ok: false,
    });
    expect(readFileSync(file, "utf8")).toBe(SETTINGS);
  });

  it("#4443: with a team only the original owner lists and ends them, and everyone else is told they can't be told, and sent none of the text", async () => {
    const made = await engineWithKept();
    const { home, botId, taskId } = made;
    await made.engine.close();
    const path = join(home, "record.sqlite");
    const record = testRecord(path);
    const open = () => new DatabaseSync(path, { enableForeignKeyConstraints: false });
    const db = open();
    const all = ["read", "operate", "manage"] as const;
    const others = {
      owner: addDevice(record, db, "noor", [...all]),
      manager: addDevice(record, db, "kit", [...all]),
      member: addDevice(record, db, "sam", [...all]),
      unmarked: addDevice(record, db, null, [...all]),
    };
    const marked = addDevice(record, db, null, [...all], true);
    // The bot changed the file in a chat, so that chat lists it among its files too.
    const kept = ".claude/settings.local.json";
    db.prepare(
      `INSERT INTO task_changes (task_id, path, outside, change, turn_id, changed_at)
       VALUES (?, ?, 0, 'changed', 'turn-1', 1)`,
    ).run(taskId, kept);
    db.close();
    record.close();
    writeFileSync(join(home, "bots", botId, ".claude", "other.json"), "{}");
    const start = async () => {
      const engine = await startEngine({
        ...{ home, ownerSecret: SECRET, env: {} },
        agents: new Map([["claude", made.agent]]),
      });
      onTestFinished(() => engine.close());
      return engine;
    };
    let engine = await start();

    /** Every frame a connection was sent, and the bot as its latest list has it. */
    const app = async (credential: string) => {
      const peer = await connect(engine.port);
      const sent: Frame[] = [];
      const next = async (match: (frame: Frame) => boolean) => {
        for (;;) {
          sent.push(await peer.next());
          if (match(sent.at(-1)!)) return sent.at(-1)!;
        }
      };
      peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential });
      await next((frame) => frame.t === "welcome");
      peer.send({ t: "follow", stream: "shell" });
      peer.send({ t: "follow", stream: "task", taskId });
      await next((frame) => frame.t === "task.snapshot");
      const request = (t: "read" | "call", kind: string, payload: Frame) => {
        const id = `k-${++ids}`;
        peer.send({ t, id, kind, payload });
        return next((frame) => frame.id === id);
      };
      const list = () => request("read", "bot.kept-always", { botId });
      const file = (name: string) =>
        request("read", "bot.workspace.file", { botId, path: name, offset: 0 });
      const changed = () => request("read", "task.files.file", { taskId, path: kept, offset: 0 });
      const remove = (hash: string) =>
        request("call", "bot.kept-always.remove", { botId, index: 0, hash });
      const bot = () => {
        const shell = sent.findLast((frame) => frame.t === "shell")!;
        return (shell.bots as Frame[]).find((each) => each.id === botId)!;
      };
      const texts = () => {
        const files = sent.flatMap(({ value }) => (value as Frame | null)?.bytes ?? []);
        const read = files.map((bytes) => Buffer.from(String(bytes), "base64").toString());
        return [JSON.stringify(sent), ...read].join("\n");
      };
      return { list, file, changed, remove, bot, texts, next };
    };
    type App = Awaited<ReturnType<typeof app>>;
    const reads = async (who: App) => {
      expect(await who.list()).toMatchObject({ ok: true, value: { rules: RULES } });
      expect(await who.file(kept)).toMatchObject({ ok: true });
      expect(await who.changed()).toMatchObject({ ok: true });
      expect(who.bot()).toMatchObject({ keptAlways: ["claude"] });
      expect(who.texts()).toContain("WebFetch(domain:example.com)");
    };

    // No team yet: whoever could, still can.
    for (const credential of [SECRET, marked, ...Object.values(others)])
      await reads(await app(credential));

    await engine.close();
    const team = open();
    addPerson(team, "noor", "owner");
    addPerson(team, "kit", "manager");
    addPerson(team, "sam", "member");
    team.close();
    engine = await start();
    await reads(await app(SECRET));
    const mine = await app(marked);
    await reads(mine);
    const file = join(home, "bots", botId, ...kept.split("/"));
    const hash = files.hashText(readFileSync(file));
    const theirs: App[] = [];
    for (const [role, credential] of Object.entries(others)) {
      const who = await app(credential);
      theirs.push(who);
      const refused = { ok: false, reason: "Only the owner can do this." };
      const bare = role === "member" ? { ok: false, reason: "not allowed" } : refused;
      // As where it can't be told what was kept, which a page of any version has a line for.
      const untold = role === "member" ? bare : { ok: true, value: null };
      expect(await who.list(), role).toMatchObject(untold);
      expect(await who.remove(hash), role).toMatchObject(bare);
      expect(await who.file(kept), role).toMatchObject(refused);
      expect(await who.changed(), role).toMatchObject(refused);
      expect(await who.file(".Claude/SETTINGS.local.json"), role).toMatchObject({ ok: false });
      // That one file alone: the rest of the folder reads as before.
      expect(await who.file(".claude/other.json"), role).toMatchObject({ ok: true });
      expect(who.bot(), role).toMatchObject({ name: "Otto", keptAlways: ["claude"] });
    }
    expect(readFileSync(file, "utf8")).toBe(SETTINGS);
    expect(await mine.remove(hash)).toMatchObject({ ok: true, value: { rules: RULES.slice(1) } });
    for (const who of theirs) {
      await who.file(".claude/other.json");
      expect(who.texts()).not.toMatch(/npm test|example\.com|echo/);
    }
  });

  it("#4443: an older app's plain request is told, with a team, that it can't be told to anyone but the original owner, and with one person the entries as they are", async () => {
    const { engine, home, agent, botId } = await engineWithKept();
    await engine.close();
    const path = join(home, "record.sqlite");
    const record = testRecord(path);
    const db = new DatabaseSync(path, { enableForeignKeyConstraints: false });
    const kit = addDevice(record, db, "kit", ["read", "operate", "manage"]);
    db.close();
    record.close();
    /** What each is answered by an engine on that record, saying nothing of itself but the hello. */
    const answers = async () => {
      const { port, close } = await startEngine({
        ...{ home, ownerSecret: SECRET, env: {} },
        agents: new Map([["claude", agent]]),
      });
      onTestFinished(() => close());
      const answer = async (credential: string) => {
        const peer = await connect(port);
        peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential });
        const { ok, value } = await ask(peer, "read", "bot.kept-always", { botId });
        expect(ok).toBe(true);
        return (value as { rules: string[] } | null)?.rules ?? value;
      };
      const both = [await answer(SECRET), await answer(kit)];
      await close();
      return both;
    };
    expect(await answers()).toEqual([RULES, RULES]);
    const team = new DatabaseSync(path);
    addPerson(team, "kit", "manager");
    team.close();
    expect(await answers()).toEqual([RULES, null]);
  });
});
