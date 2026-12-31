// Another folder where a bot's own should be, such as that of a deleted bot whose name was used
// again (#8610). Its `bot.json` has the bot's id and another time it was made. No save may change it.
// A backup of the same bot has the same time, and takes its saves. On real files, through the calls
// an app makes; no agent runs.
import { cpSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ScriptedAgent, type AgentAdapter, type ScriptStep } from "@clawtrate/agents";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { GUIDES_SECTION } from "../../../core/src/guides.ts";
import { tempDir } from "../../../../test/temp-dir.ts";
import { hashText } from "../../src/bots/files.ts";
import { createBot } from "../../src/bots/index.ts";
import { createOwnSkills } from "../../src/bots/own-skills.ts";
import { botCallers, botEffectHandlers, botReaders } from "../../src/bots/work.ts";
import { retireGatewayGuides } from "../../src/import/work.ts";
import { startEngine } from "../../src/index.ts";
import { createLibrary } from "../../src/library/library.ts";
import { watchMemory } from "../../src/memory/index.ts";
import { moveLander, MOVED_LIMITS } from "../../src/move.ts";
import { createFileStore } from "../../src/tools/files.ts";
import { createTaskFiles } from "../../src/turns/files.ts";
import type { MemoryEntry } from "../../src/wire/frames.ts";
import { createTask, recordPath, taskIdOf, testAccess, testRecord } from "../helpers.ts";
import { owner, SECRET, type Frame } from "../socket.ts";

type Payload = Record<string, unknown>;
type Answer = { value: unknown } | { refused: string };

const TIDE = { name: "tide-table", description: "Read the tide table", text: "Steps." };
const IMPORTED = [{ name: "plans.txt", text: "Bakes." }];
const MADE = 0; // As the test record has its bot.

/** Every file below `folder`, by its path, with what it holds; a folder by its name alone. */
function everything(folder: string): Record<string, string> {
  const found: Record<string, string> = {};
  for (const entry of readdirSync(folder, { withFileTypes: true, recursive: true })) {
    const path = join(entry.parentPath, entry.name);
    found[path.slice(folder.length + 1)] = entry.isFile() ? readFileSync(path, "utf8") : "";
  }
  return found;
}

/** The test record's ready bot, with a skill, a removed skill, notes and a file it was given. */
function setUp() {
  const home = tempDir("replaced-folder-");
  const botsRoot = join(home, "bots");
  mkdirSync(botsRoot);
  const botId = "bot-1";
  const folder = join(botsRoot, botId);
  createBot(botsRoot, { id: botId, name: "Bot", job: "Plans.", agent: "claude", at: MADE });
  const db = recordPath();
  const record = testRecord(db);
  const options = { record, botsRoot, profile: join(home, "profile") };
  const calls = { ...botReaders(options), ...botCallers(options) } as unknown as Record<
    string,
    (payload: Payload) => Answer
  >;
  const call = (kind: string, payload: Payload = {}) => calls[kind]!({ botId, ...payload });
  const done = <T = Payload>(kind: string, payload: Payload = {}): T => {
    const answer = call(kind, payload);
    if ("refused" in answer) throw new Error(answer.refused);
    return answer.value as T;
  };
  writeFileSync(join(folder, "MEMORY.md"), "- Likes tea.\n- Runs on Fridays.\n");
  const { undo } = done("bot.memory.import", { notes: [{ name: "week.txt", text: "Naps." }] });
  done("bot.skill.add", TIDE);
  done("bot.skill.add", { ...TIDE, name: "old-notes" });
  const { archived } = done("bot.skill.remove", { name: "old-notes" });
  done("bot.reference.add", { name: "plan.md", text: "The first plan." });
  const listed = () =>
    done<{ items: MemoryEntry[] }>("bot.memory").items.map(({ id, revision }) => ({
      id,
      revision,
    }));
  const cut = done("bot.memory.remove", listed()[1]);
  const [tea] = listed();
  return {
    ...{
      home,
      botsRoot,
      botId,
      folder,
      db,
      record,
      call,
      archived: archived as string,
      tea,
      cut,
      undo,
    },
    /** Puts a folder with the same files in the bot's place, by default one made at another time. */
    replace(bot: Payload = { createdAt: 5 }) {
      const own = join(home, "own");
      renameSync(folder, own);
      cpSync(own, folder, { recursive: true, verbatimSymlinks: true });
      const settings = join(folder, "bot.json");
      const was = JSON.parse(readFileSync(settings, "utf8")) as Payload;
      writeFileSync(settings, JSON.stringify({ ...was, ...bot }));
      // One this bot was never given, whose name a new file can have.
      writeFileSync(join(folder, "references/list.md"), "An older list.");
      return everything(folder);
    },
  };
}
type Home = ReturnType<typeof setUp>;

/** Puts a copy of `folder` in its place, as `replace` does, for a bot some other part made. */
function putOlder(folder: string) {
  renameSync(folder, `${folder}-own`);
  cpSync(`${folder}-own`, folder, { recursive: true, verbatimSymlinks: true });
  const settings = join(folder, "bot.json");
  const was = JSON.parse(readFileSync(settings, "utf8")) as Payload;
  writeFileSync(settings, JSON.stringify({ ...was, createdAt: 5 }));
}

const file = (name: string) => (e: Home) => {
  const hash = hashText(readFileSync(join(e.folder, name), "utf8"));
  return e.call("bot.file.write", { name, text: "Changed.\n", hash });
};
/** What a person saves in a bot's folder. */
const SAVES: [string, (e: Home) => Answer][] = [
  ["its instructions", file("AGENTS.md")],
  ["its job", file("SOUL.md")],
  ["its memory file", file("MEMORY.md")],
  ["a skill's steps", file("skills/tide-table/SKILL.md")],
  ["a new note", (e) => e.call("bot.memory.write", { scope: "bot", text: "Bakes." })],
  ["a remembered passage", (e) => e.call("bot.memory.add", { scope: "bot", text: "Bakes." })],
  ["a note's text", (e) => e.call("bot.memory.edit", { ...e.tea, text: "Likes milk." })],
  ["a note changed by an older app", (e) => e.call("bot.memory.item", { ...e.tea, text: null })],
  ["a note's removal", (e) => e.call("bot.memory.remove", { ...e.tea })],
  ["a note put back", (e) => e.call("bot.memory.put-back", e.cut)],
  ["notes from a file", (e) => e.call("bot.memory.import", { notes: IMPORTED })],
  ["an import's Undo", (e) => e.call("bot.memory.undo-import", { undo: e.undo })],
  ["a new skill", (e) => e.call("bot.skill.add", { ...TIDE, name: "new-notes" })],
  ["a skill's removal", (e) => e.call("bot.skill.remove", { name: TIDE.name })],
  ["a skill put back", (e) => e.call("bot.skill.undo", { archived: e.archived })],
  ["a file they add", (e) => e.call("bot.reference.add", { name: "list.md", text: "Eggs." })],
  ["a file's removal", (e) => e.call("bot.reference.remove", { name: "plan.md" })],
];

/** Those that write a bot's own file, which is held to the folder that was checked. */
const HELD_SAVES = SAVES.slice(0, 12);

const missing = (e: Home) => ({
  refused: `Bot's folder is missing. Put it back at ${e.folder}, or remove Bot.`,
});

describe("#8610: another folder in a bot's place stays as it is", () => {
  it.each(SAVES)("#8610: saving %s changes nothing there and says why", (_what, save) => {
    const e = setUp();
    const before = e.replace();
    const answer = save(e);
    expect(everything(e.folder)).toEqual(before);
    expect(answer).toEqual(missing(e));
    expect(e.record.view((state) => state.bot(e.botId)?.failure)).toBe("missing");
    // Said again the next time, also once the bot is known to miss its folder.
    expect(save(e)).toEqual(missing(e));
    expect(everything(e.folder)).toEqual(before);
  });

  it.each(SAVES)("#8610: saving %s still works in the bot's own folder", (_what, save) => {
    const e = setUp();
    const before = everything(e.folder);
    expect(save(e)).toEqual({ value: expect.anything() });
    expect(everything(e.folder)).not.toEqual(before);
  });

  it.each(HELD_SAVES)(
    "#8610: a folder replaced after the check isn't changed by %s",
    (_what, save) => {
      const e = setUp();
      let before: Record<string, string> | undefined;
      // What the engine looks at next, between the check and the write.
      const late = e.record.lateLooks.bind(e.record);
      vi.spyOn(e.record, "lateLooks").mockImplementation((botId) => {
        before ??= e.replace();
        return late(botId);
      });
      expect(save(e)).toEqual({ refused: expect.any(String) });
      expect(before).toBeDefined();
      expect(everything(e.folder)).toEqual(before);
    },
  );

  it("#8610: a backup of the same bot, made at the same time, still takes a save", () => {
    const e = setUp();
    e.replace({});
    expect(file("AGENTS.md")(e)).toEqual({ value: expect.anything() });
    expect(everything(e.folder)).toMatchObject({ "AGENTS.md": "Changed.\n" });
    expect(e.record.view((state) => state.bot(e.botId)?.status)).toBe("ready");
  });

  it("#8610: a refused save ends the bot's account access and its chat links", () => {
    const e = setUp();
    const access = testAccess(e.record, e.db, e.botId);
    expect(access()).toEqual({ connection_grants: 1, chat_links: 1 });
    e.replace();
    expect(file("AGENTS.md")(e)).toEqual(missing(e));
    expect(access()).toEqual({ connection_grants: 0, chat_links: 0 });
  });

  it("#8610: every call about a bot is refused there, also one added later", () => {
    const e = setUp();
    const before = e.replace();
    const kinds = Object.keys(botCallers(e)).filter((kind) => kind.startsWith("bot."));
    expect(kinds.length).toBeGreaterThan(15);
    for (const kind of kinds) expect.soft(e.call(kind), kind).toEqual(missing(e));
    expect(everything(e.folder)).toEqual(before);
  });

  it.each([
    ["another bot's", { id: "bot-2", createdAt: MADE }],
    ["a deleted bot's of the same name, made later", { createdAt: 1e12 }],
  ])("#8610: %s folder stays as it is", (_what, bot) => {
    const e = setUp();
    const before = e.replace(bot);
    expect(file("AGENTS.md")(e)).toEqual(missing(e));
    expect(everything(e.folder)).toEqual(before);
  });

  it("#8610: a folder whose settings don't say when it was made is refused as before", () => {
    const e = setUp();
    const before = e.replace({ createdAt: undefined });
    expect(file("AGENTS.md")(e)).toEqual({ refused: "Not a bot." });
    expect(everything(e.folder)).toEqual(before);
    expect(e.record.view((state) => state.bot(e.botId)?.status)).toBe("ready");
  });

  it("#8610: the bot removing or putting back a skill of its own changes nothing there", () => {
    const e = setUp();
    const own = createOwnSkills({
      ...{ record: e.record, botsRoot: e.botsRoot, moved() {} },
      shared: { isShared: () => false, tookOut: () => false, waiting: () => [] },
    });
    const before = e.replace();
    expect(own.remove(e.botId, TIDE.name, { from: undefined })).toEqual(missing(e));
    expect(own.putBack(e.botId, e.archived, { from: undefined })).toEqual(missing(e));
    expect(everything(e.folder)).toEqual(before);
  });

  it("#8610: files another bot sent don't go there", () => {
    const e = setUp();
    const store = createFileStore(e.home);
    const bytes = Buffer.from("Boats at six.");
    const from = { name: "boats.txt", type: "text/plain", hash: store.hold(bytes), size: 13 };
    const files = createTaskFiles(e.home, e.record, store, e.botsRoot);
    vi.spyOn(e.record, "readers").mockReturnValue({ "file.stored": () => ({ value: from }) });
    expect(files.receive("task-1", e.botId, ["file-1"], false)).toHaveLength(1);
    expect(everything(e.folder)).toHaveProperty("received/boats.txt");
    const before = e.replace();
    expect(() => files.receive("task-1", e.botId, ["file-2"], false)).toThrow();
    expect(everything(e.folder)).toEqual(before);
  });

  it("#8610: deleting a chat leaves its notes there", () => {
    const e = setUp();
    const [gone, kept] = ["first", "second"].map((id) => taskIdOf(createTask(e.record, id)));
    const notes = (taskId: string) => `memory/tasks/${taskId}.md`;
    for (const taskId of [gone!, kept!])
      e.call("bot.memory.write", { scope: "task", taskId, text: "Bring rope." });
    onTestFinished(watchMemory(e, () => 3000));
    const remove = (taskId: string) =>
      e.record.commit({ id: taskId, kind: "task.delete", payload: { taskId }, at: 3000 });
    remove(gone!);
    expect(everything(e.folder)).not.toHaveProperty([notes(gone!)]);
    const before = e.replace();
    expect(before).toHaveProperty([notes(kept!)]);
    remove(kept!);
    expect(everything(e.folder)).toEqual(before);
  });

  it("#8610: a start doesn't take an older import's guide out of the instructions there", () => {
    const e = setUp();
    const text = `${GUIDES_SECTION}\n# Mine\n`;
    writeFileSync(join(e.folder, "AGENTS.md"), text);
    const files = { "AGENTS.md": hashText(text) };
    const payload = { botId: e.botId, files };
    e.record.commit({ id: "brought", kind: "import.files", payload, at: 1 });
    const before = e.replace();
    retireGatewayGuides(e.record, e.botsRoot, 2);
    expect(everything(e.folder)).toEqual(before);
  });

  it("#8610: a shared skill isn't put there as a run starts", async () => {
    const e = setUp();
    const library = createLibrary({
      ...{ record: e.record, botsRoot: e.botsRoot, now: () => 1000 },
      store: createFileStore(e.home, { under: "library" }),
    });
    onTestFinished(() => library.close());
    const moon = { ...TIDE, name: "moon", botIds: [e.botId] };
    expect(library.callers["library.share"]!(moon)).toHaveProperty("value");
    const before = e.replace();
    await library.copies.place(e.botId, "turn-1", false);
    expect(everything(e.folder)).toEqual(before);
  });

  it("#8610: a bot moving in from another computer puts nothing there", async () => {
    const e = setUp();
    const worker = e.record.startWorker({ handlers: botEffectHandlers(e.record, e.botsRoot) });
    onTestFinished(() => worker.stop());
    const land = moveLander({ record: e.record, botsRoot: e.botsRoot });
    const part = (body: Payload) =>
      land(
        "machine-1",
        { from: "pip", born: 1, ...body },
        ["codex"],
        () => true,
        () => true,
      );
    const bot = {
      ...{ name: "Pip", label: null, picture: null, agent: "codex", model: null, effort: null },
      ...{ fast: false, permissions: "full", usesProfile: true, rules: null },
    };
    const made = await part({ part: "bot", bot, tasks: [], limits: MOVED_LIMITS });
    const sent = (text: string) => ({
      ...{ part: "file", name: "MEMORY.md" },
      bytes: Buffer.from(text).toString("base64"),
    });
    await part(sent("- First.\n"));
    const folder = join(e.botsRoot, String((made as Payload).botId));
    expect(everything(folder)).toMatchObject({ "MEMORY.md": "- First.\n" });
    putOlder(folder);
    const before = everything(folder);
    await expect(part(sent("- Second.\n"))).rejects.toThrow();
    await expect(
      part({ part: "reference", name: "plan.md", text: "Plan.", addedAt: 1 }),
    ).rejects.toThrow();
    expect(everything(folder)).toEqual(before);
  });

  it("#8610: a run going as the folder is replaced saves nothing there", async () => {
    const home = join(tempDir("replaced-in-run-"), "home");
    const tool = (name: string, input: Payload): ScriptStep => ({
      ...{ type: "tool", id: name, tool: name, input, tell: true },
    });
    const steps = [
      tool("set_instructions", { text: "Mine now." }),
      tool("set_job", { job: "Sails." }),
      tool("remember", { scope: "bot", text: "Likes boats." }),
    ];
    let before: Record<string, string> = {};
    let folder = "";
    const adapter: AgentAdapter = {
      kind: "scripted",
      capabilities: () => new ScriptedAgent({ turns: [] }).capabilities(),
      async openSession(input) {
        const session = await new ScriptedAgent({ turns: [steps] }).openSession(input);
        return {
          subscribe: (listener) => session.subscribe(listener),
          startTurn(turn) {
            // Its session is open: nothing looks at the folder again before the tools do.
            putOlder(folder);
            // A skill with no link yet, which the end of a run makes in the bot's own folder.
            mkdirSync(join(folder, "skills/sails"), { recursive: true });
            writeFileSync(join(folder, "skills/sails/SKILL.md"), "Steps.");
            before = everything(folder);
            return session.startTurn(turn);
          },
          steerTurn: (steer) => session.steerTurn(steer),
          interruptTurn: () => session.interruptTurn(),
          respond: (answer) => session.respond(answer),
          close: () => session.close(),
        };
      },
    };
    const engine = await startEngine({
      ...{ home, ownerSecret: SECRET, agents: new Map([["claude", adapter]]), env: {} },
    });
    onTestFinished(() => engine.close());
    const peer = await owner(engine.port);
    const until = async (match: (frame: Frame) => unknown) => {
      for (;;) {
        const frame = await peer.next();
        if (match(frame)) return frame;
      }
    };
    const send = async (kind: string, payload: Payload) => {
      peer.send({ t: "command", id: kind, kind, payload });
      return ((await until(({ id }) => id === kind)).made as string[])[0]!;
    };
    const create = { name: "Ada", job: "Plans.", agent: "claude", permissions: "full" };
    const botId = await send("bot.create", create);
    folder = join(home, "bots", botId);
    peer.send({ t: "follow", stream: "shell" });
    await until(
      ({ t, bots }) => t === "shell" && (bots as Frame[]).some(({ status }) => status === "ready"),
    );
    peer.send({ t: "unfollow", stream: "shell" });
    const taskId = await send("task.create", { botId, title: "Chores" });
    await send("message.send", { taskId, text: "Go." });
    let shown: Frame;
    do {
      await new Promise((resolve) => setTimeout(resolve, 5));
      peer.send({ t: "follow", stream: "task", taskId });
      shown = await until(({ t }) => t === "task.snapshot");
      peer.send({ t: "unfollow", stream: "task", taskId });
    } while (!(shown.turns as Frame[]).some(({ endedAt }) => endedAt != null));
    // Its last step, the skills' links, has ended too.
    await engine.close();
    const refused = (shown.items as Frame[]).filter(({ status }) => status === "failed");
    expect(refused.map(({ detail }) => detail)).toEqual(
      steps.map(() => expect.stringContaining("Ada's folder is missing. Put it back at ")),
    );
    expect(everything(folder)).toEqual(before);
  });
});
