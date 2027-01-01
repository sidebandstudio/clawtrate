// Duplicate, Export and Import a bot through the session, against a real engine in this process.
import { randomUUID } from "node:crypto";
import type * as Fs from "node:fs";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { AgentAdapter, AgentModel } from "@clawtrate/agents";
import {
  AttachmentStore,
  CHANGED_WHILE_CHOOSING,
  GIVEN_FILES_UNSHOWN,
  JOB_TOO_LONG,
  sha256Hex,
  utf8Bytes,
  validateAttachmentMeta,
  writeBotFile,
  type BotFile,
  type BridgeSession,
} from "@clawtrate/core";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { OutcomeUnknownError } from "../src/errors.ts";
import { createEngineSession, RETRY_FIRST_MS } from "../src/index.ts";
import { bot, engine, peer, stamp, until, type Peer } from "./engine.ts";

/** What a test does as the engine opens a file. */
const disk = vi.hoisted(() => ({
  onOpen: undefined as ((path: string) => void) | undefined,
  afterList: undefined as ((path: string) => void) | undefined,
  noLink: false,
}));
vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof Fs>();
  const openSync = ((...args: Parameters<typeof fs.openSync>) => {
    disk.onOpen?.(String(args[0]));
    return fs.openSync(...args);
  }) as typeof fs.openSync;
  const readdirSync = ((...args: Parameters<typeof fs.readdirSync>) => {
    const listed = fs.readdirSync(...args);
    disk.afterList?.(String(args[0]));
    return listed;
  }) as typeof fs.readdirSync;
  const linkSync: typeof fs.linkSync = (source, target) => {
    if (disk.noLink) throw Object.assign(new Error("Unsupported"), { code: "ENOTSUP" });
    fs.linkSync(source, target);
  };
  const mocked = { ...fs, openSync, readdirSync, linkSync };
  return { ...mocked, default: mocked };
});

const MODELS: AgentModel[] = [
  { id: "gpt-a", name: "GPT A", isDefault: true, efforts: ["low", "high"], fast: false },
];

/** The host's store of what a window attached. */
class HostStore extends AttachmentStore {
  constructor() {
    super({ newId: randomUUID, maxTotalBytes: 16 * 1024 * 1024 });
  }
  override check(meta: { fileName: unknown; mimeType: unknown }) {
    return validateAttachmentMeta(meta.fileName, meta.mimeType);
  }
}

async function setUp(
  options: Parameters<typeof peer>[1] = {},
  look: AgentAdapter["look"] = async () => ({ found: true, signedIn: true, models: MODELS }),
) {
  const { address, home } = await engine([], { look });
  const me = await peer(address, options);
  await until(me.client, (state) => state.accounts.models.some((each) => each.id === "gpt-a"));
  const store = new HostStore();
  return { me, home, store, session: createEngineSession(me.client, { attachments: store }) };
}

const read = (me: Peer) => ({
  ...stamp(me.client),
  connectedAt: me.client.state.connection.connectedAt,
});

/** A bot's two files, its record's settings, and that the screens list it. */
async function botNow(me: Peer, botId: string) {
  await until(me.client, (state) => state.bots.some((each) => each.id === botId));
  const files = await me.apply({ type: "readBotInstructions", botId, stamp: stamp(me.client) });
  const { label, model, effort, agent } = me.client.bot(botId)!;
  return { files: files.map((file) => [file.name, file.text]), label, model, effort, agent };
}

function attach(store: HostStore, file: BotFile): string {
  const bytes = Buffer.from(writeBotFile(file));
  return store.add({ fileName: "bot.json", mimeType: "application/json" }, bytes.byteLength, () =>
    bytes.toString("base64"),
  ).id;
}

const importOf = (session: BridgeSession, me: Peer, attachmentId: string, name: string) =>
  session.apply({ type: "importBot", attachmentId, stamp: read(me), name, job: "" });

/** The same, from a review that showed the files that come with the bot. */
const importShown = (session: BridgeSession, me: Peer, attachmentId: string, name: string) =>
  session.apply({
    type: "importBot",
    attachmentId,
    stamp: read(me),
    name,
    job: "",
    references: true,
  });

const TRIP = { name: "trip.txt", text: "Departs 9:15 AM.\n" };
const PRICES = { name: "Prices.csv", text: "\ufeffA,B\r\n1,2\n" };
const NOTES = { name: "notes.txt", text: "Bring the keys.\n" };

/** The names of the files the bot has of those it was given, in order. */
const has = async (me: Peer, botId: string) =>
  (await me.apply({ type: "listBotReferences", botId })).files
    .filter((file) => !file.missing)
    .map((file) => file.name)
    .sort();

async function replaceBot(me: Peer, botId: string, name: string) {
  const other = await peer(me.sockets[0]!.requested);
  await until(other.client, () => other.client.bot(botId)?.status === "ready");
  await other.client.command("bot.remove", { botId });
  await until(other.client, () => other.client.bot(botId)?.status === "removed");
  await other.client.command("bot.purge", { botId });
  await until(other.client, () => other.client.bot(botId) === undefined);
  expect(await bot(other, name, "A different job.")).toBe(botId);
  return other;
}

const FILE: BotFile = {
  writtenBy: "Clawtrate test",
  name: "Wren",
  label: null,
  picture: null,
  model: "codex/gpt-a",
  effort: "high",
  job: null,
  instructions: { "AGENTS.md": "Be brief.\n", "SOUL.md": "Keeps the garden.\n" },
};

/** A PNG that says it is this large, with nothing drawn in it. */
function headOf(width: number, height: number): string {
  const bytes = Buffer.alloc(33);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
  bytes.write("IHDR", 12, "latin1");
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return `data:image/png;base64,${bytes.toString("base64")}`;
}

it("#9021: a file in any language goes to the bot, into its Clawtrate file and to the bot imported from it", async () => {
  const { me, store, session } = await setUp();
  const botId = await bot(me);
  const resume = { name: "履歴書.txt", text: "Ten years at sea.\n" };
  await me.apply({ type: "addBotReference", botId, ...resume, stamp: stamp(me.client) });
  expect(await me.apply({ type: "readBotExport", botId })).toMatchObject({
    references: [{ name: resume.name }],
  });
  const id = attach(store, { ...FILE, references: [resume] });
  const outcome = await importShown(session, me, id, "Wren");
  if (outcome.kind !== "made") throw new Error(`not made: ${JSON.stringify(outcome)}`);
  expect(outcome).not.toHaveProperty("notAdded");
  expect(await has(me, outcome.plan.botId)).toEqual([resume.name]);
});

it("#8030: adding a file in Knowledge keeps a changed copy until its name is free", async () => {
  const { me, home } = await setUp();
  const botId = await bot(me);
  const folder = join(home, "bots", botId, "references");
  const path = join(folder, TRIP.name);
  const give = (name: string) =>
    me.apply({ type: "addBotReference", botId, name, text: TRIP.text, stamp: stamp(me.client) });
  await give(TRIP.name);
  const correction = "Departs at noon.";
  writeFileSync(path, correction);
  expect(await has(me, botId)).toEqual([]);
  for (const name of [TRIP.name, "Trip.txt"]) {
    await expect(give(name)).rejects.toThrow("Give yours another name.");
    expect(readFileSync(path, "utf8")).toBe(correction);
  }
  await give("new-trip.txt");
  expect(readFileSync(join(folder, "new-trip.txt"), "utf8")).toBe(TRIP.text);
  expect(readFileSync(path, "utf8")).toBe(correction);
  rmSync(path);
  await give(TRIP.name);
  expect(readFileSync(path, "utf8")).toBe(TRIP.text);
});

it("#8030: a file that arrives after the final directory listing is neither replaced nor registered", async () => {
  const { me, home } = await setUp();
  const botId = await bot(me);
  const folder = join(home, "bots", botId, "references");
  const path = join(folder, TRIP.name);
  let staging = false;
  disk.onOpen = (file) => {
    if (file.startsWith(join(folder, ".trip.txt."))) staging = true;
  };
  disk.afterList = (dir) => {
    if (staging && dir === folder) {
      disk.afterList = undefined;
      writeFileSync(path, "The bot's correction.");
    }
  };
  try {
    await expect(
      me.apply({ type: "addBotReference", botId, ...TRIP, stamp: stamp(me.client) }),
    ).rejects.toThrow("Give yours another name.");
  } finally {
    disk.onOpen = undefined;
    disk.afterList = undefined;
  }
  expect(readFileSync(path, "utf8")).toBe("The bot's correction.");
  expect(readdirSync(folder)).toEqual([TRIP.name]);
  expect((await me.apply({ type: "listBotReferences", botId })).files).toEqual([]);
});

it("#8030: a disk without hard links refuses the new file and removes its temporary copy", async () => {
  const { me, home } = await setUp();
  const botId = await bot(me);
  disk.noLink = true;
  try {
    await expect(
      me.apply({ type: "addBotReference", botId, ...TRIP, stamp: stamp(me.client) }),
    ).rejects.toThrow("disk doesn't allow the link");
  } finally {
    disk.noLink = false;
  }
  expect(readdirSync(join(home, "bots", botId, "references"))).toEqual([]);
  expect((await me.apply({ type: "listBotReferences", botId })).files).toEqual([]);
});

it("#8030: Knowledge sends no file to an older engine that could overwrite another copy", async () => {
  let sends = 0;
  const { me } = await setUp({
    rewrite: (frame) => {
      if (frame.kind === "bot.created") frame.kind = "bot.unheard-of";
      if (frame.kind === "bot.reference.add") sends++;
    },
  });
  const botId = await bot(me);
  await expect(
    me.apply({ type: "addBotReference", botId, ...TRIP, stamp: stamp(me.client) }),
  ).rejects.toThrow("Update Clawtrate");
  expect(sends).toBe(0);
});

describe("a bot copied, exported and imported on the engine", () => {
  it("#7248: Duplicate and Export stop at a new bot with the same id and creation time", async () => {
    const { me } = await setUp();
    const botId = await bot(me);
    const first = me.client.bot(botId)!;
    const source = {
      gatewayId: me.client.state.connection.gatewayId,
      createdAt: first.createdAt,
      botSequence: first.botSequence!,
    };
    const copy = await me.apply({ type: "readBotCopy", botId, source });
    await me.apply({ type: "readBotExport", botId, source });
    const other = await peer(me.sockets[0]!.requested);
    await until(other.client, () => other.client.bot(botId)?.status === "ready");
    await other.client.command("bot.remove", { botId });
    await until(other.client, () => other.client.bot(botId)?.status === "removed");
    await other.client.command("bot.purge", { botId });
    await until(other.client, () => other.client.bot(botId) === undefined);
    expect(await bot(other, "Ada", "Another job.", "full")).toBe(botId);
    await other.client.call("bot.reference.add", { botId, ...TRIP });
    const replacement = other.client.bot(botId)!;
    expect(replacement.createdAt).toBe(first.createdAt);
    expect(replacement.botSequence).not.toBe(first.botSequence);
    await until(me.client, () => me.client.bot(botId)?.botSequence === replacement.botSequence);
    const changed = "This bot was replaced. Close this window and choose the bot again.";
    expect(
      await me.apply({
        type: "duplicateBot",
        botId,
        source,
        stamp: copy.stamp,
        name: "Ada copy",
        copy: [],
        job: "",
      }),
    ).toMatchObject({ kind: "not-sent", message: changed });
    await expect(me.apply({ type: "readBotExport", botId, source })).rejects.toThrow(changed);
    await expect(
      me.apply({ type: "readBotReference", botId, source, name: TRIP.name }),
    ).rejects.toThrow(changed);
    // Even if the old sheet's request reached the engine before the new list reached the app.
    const guard = { botId, copySource: source };
    await expect(
      me.client.command("bot.duplicate", { ...guard, name: "Ada copy" }),
    ).rejects.toThrow("That bot was replaced");
    for (const kind of ["bot.picture", "bot.references", "bot.reference", "bot.file"]) {
      const name = kind === "bot.file" ? "SOUL.md" : TRIP.name;
      await expect(me.client.read(kind, { ...guard, name })).rejects.toThrow(
        "That bot was replaced",
      );
    }
    expect(me.client.state.bots.map((each) => each.name)).toEqual(["Ada"]);
    expect(me.client.state.bots[0]?.botSequence).toBe(replacement.botSequence);
  });

  it("#7248: a look after a lost Duplicate answer never opens a replacement of the copy", async () => {
    const { me } = await setUp();
    const copyOf = await bot(me);
    const commandId = "lost-copy";
    const {
      made: [botId],
    } = await me.client.commandOnce("bot.duplicate", { botId: copyOf, name: "Fern" }, commandId);
    if (!botId) throw new Error("Copy missing");
    await until(me.client, () => me.client.bot(botId)?.status === "ready");
    const look = () =>
      me.apply({ type: "readBotMade", commandId, copyOf, stamp: stamp(me.client) });
    const seq = me.client.bot(botId)!.botSequence;
    expect(await look()).toEqual({ kind: "made", botId, botSequence: seq });
    await me.client.command("bot.remove", { botId });
    await until(me.client, () => me.client.bot(botId)?.status === "removed");
    await me.client.command("bot.purge", { botId });
    await until(me.client, () => me.client.bot(botId) === undefined);
    expect(await bot(me, "Fern")).toBe(botId);
    expect(await look()).toEqual({ kind: "removed" });
  });

  it("#7248: a complete list without the copy ends a delayed lookup so it can be checked again", async () => {
    const { me } = await setUp();
    const copyOf = await bot(me);
    const commandId = "look-for-fern";
    const {
      made: [botId],
    } = await me.client.commandOnce("bot.duplicate", { botId: copyOf, name: "Fern" }, commandId);
    if (!botId) throw new Error("Copy missing");
    await until(me.client, () => me.client.bot(botId)?.status === "ready");
    const sent = me.sockets[0]!.sent;
    me.hold.when = (frame) =>
      sent.some((each) => each.kind === "bot.created" && each.id === frame.id);
    const look = () =>
      me.apply({ type: "readBotMade", commandId, copyOf, stamp: stamp(me.client) });
    const delayed = look();
    await vi.waitFor(() => expect(me.hold.frames).toHaveLength(1));
    me.hold.when = null;
    await me.client.command("bot.remove", { botId });
    await until(me.client, () => me.client.bot(botId)?.status === "removed");
    await me.client.command("bot.purge", { botId });
    await until(me.client, () => me.client.bot(botId) === undefined);
    me.hold.frames[0]!.deliver();
    expect(await delayed).toEqual({ kind: "unread" });
    expect(await look()).toEqual({ kind: "removed" });
  });

  it("#7248: checking a reviewed export reads no instructions", async () => {
    const { me, home } = await setUp();
    const botId = await bot(me);
    const original = me.client.bot(botId)!;
    const source = {
      gatewayId: me.client.state.connection.gatewayId,
      createdAt: original.createdAt,
      botSequence: original.botSequence!,
    };
    await me.apply({ type: "readBotExport", botId, source });
    const sent = me.sockets[0]!.sent;
    const before = sent.length;
    writeFileSync(join(home, "bots", botId, "AGENTS.md"), "a".repeat(2 * 1024 * 1024));
    await me.apply({ type: "checkBotReferences", botId, names: [], source });
    expect(sent.slice(before).filter((frame) => frame.t === "read")).toMatchObject([
      { kind: "bot.references.check", payload: { copySource: source, names: [] } },
    ]);
  });

  it("#7248: an older engine cannot copy a bot without checking the source", async () => {
    const { me } = await setUp({
      reshape(frame) {
        if (frame.t === "welcome") delete frame.copySource;
      },
    });
    const botId = await bot(me);
    const message = "Update Clawtrate on your bots' machine before duplicating or exporting a bot.";
    await expect(me.apply({ type: "readBotExport", botId })).rejects.toThrow(message);
    await expect(me.apply({ type: "readBotCopy", botId })).rejects.toThrow(message);
    expect(
      await me.apply({
        type: "duplicateBot",
        botId,
        stamp: read(me),
        name: "Ada copy",
        copy: [],
        job: "",
      }),
    ).toMatchObject({ kind: "not-sent", message });
    expect(me.sockets[0]!.sent.some((frame) => frame.kind === "bot.duplicate")).toBe(false);
  });

  it("#8876: what an older engine can't copy or import names the bots' machine, as an iPhone or another Mac says it too", async () => {
    const { me, store, session } = await setUp({
      reshape(frame) {
        if (frame.t === "welcome") {
          delete frame.copySource;
          delete frame.importFileTarget;
        }
      },
    });
    const botId = await bot(me);
    const where = "Update Clawtrate on your bots' machine before ";
    await expect(me.apply({ type: "readBotExport", botId })).rejects.toThrow(where);
    const id = attach(store, { ...FILE, references: [TRIP] });
    expect(await importShown(session, me, id, "Wren")).toMatchObject({
      message: expect.stringContaining(where),
    });
  });

  it("duplicates a bot with its instructions, job and settings", async () => {
    const { me } = await setUp();
    const source = await bot(me, "Ada", "Helps with the garden.");
    const at = stamp(me.client);
    const agents = { type: "writeBotInstruction", botId: source, name: "AGENTS.md" } as const;
    await me.apply({ ...agents, content: "Be brief.\n", expectedHash: null, stamp: at });
    await me.apply({
      type: "setBotLabel",
      botId: source,
      label: "Gardener",
      seen: null,
      stamp: at,
    });
    await me.apply({
      type: "setBotModel",
      botId: source,
      model: "gpt-a",
      effort: "low",
      stamp: at,
    });
    await until(me.client, () => me.client.bot(source)?.effort === "low");

    const copy = await me.apply({ type: "readBotCopy", botId: source });
    expect(copy).toMatchObject({ listed: true, name: "Ada", job: "Helps with the garden." });
    const outcome = await me.apply({
      type: "duplicateBot",
      botId: source,
      stamp: copy.stamp,
      name: "Ada copy",
      copy: [],
      job: "",
    });
    if (outcome.kind !== "made") throw new Error(`not made: ${JSON.stringify(outcome)}`);
    expect(outcome.plan.botId).not.toBe(source);
    expect(await botNow(me, outcome.plan.botId)).toEqual(await botNow(me, source));
    expect(me.client.bot(outcome.plan.botId)?.name).toBe("Ada copy");
  });

  /** A bot Ada given `trip.txt`, which does `then` as a copy opens it, and Ada duplicated. */
  async function givenAda(
    then: (path: string) => void,
    reshape?: (frame: Record<string, unknown>) => void,
    rewrite?: (frame: Record<string, unknown>) => void,
  ) {
    const { address, home } = await engine([]);
    const me = await peer(address, { ...(reshape && { reshape }), ...(rewrite && { rewrite }) });
    const botId = await bot(me, "Ada", "Helps with the garden.");
    await me.client.call("bot.reference.add", { botId, name: "trip.txt", text: "Platform 4.\n" });
    const path = join(home, "bots", botId, "references", "trip.txt");
    disk.onOpen = (opened) => {
      if (opened === path) then(path);
    };
    onTestFinished(() => {
      disk.onOpen = undefined;
    });
    const duplicate = async (commandId?: string) =>
      me.apply({
        type: "duplicateBot",
        botId,
        stamp: read(me),
        name: "Ada copy",
        copy: [],
        job: "",
        ...(commandId !== undefined && { commandId }),
      });
    const names = () => me.client.state.bots.map((each) => each.name);
    return { me, botId, duplicate, names };
  }
  const unreadable = () => {
    throw Object.assign(new Error("EACCES"), { code: "EACCES" });
  };

  it("#4243: a copy stopped by a file that can't be read names it and leaves no bot, and works once it is removed", async () => {
    const { me, botId, duplicate, names } = await givenAda(unreadable);
    expect(await duplicate()).toEqual({
      kind: "not-sent",
      message:
        "trip.txt can't be read, so Ada wasn't copied. Remove it from Ada's Knowledge, or try again.",
    });
    expect(names()).toEqual(["Ada"]);

    await me.client.call("bot.reference.remove", { botId, name: "trip.txt" });
    expect(await duplicate()).toMatchObject({ kind: "made", plan: { name: "Ada copy" } });
    await until(me.client, () => names().includes("Ada copy"));
  });

  it("#4243: a copy stopped by a file that changed names it and leaves no bot, and works when tried again", async () => {
    let changed = false;
    const { me, botId, duplicate, names } = await givenAda((path) => {
      if (!changed) appendFileSync(path, "Or 5.\n");
      changed = true;
    });
    const changedLine = "trip.txt changed while Ada was being copied. Try again.";
    expect(await duplicate("copy-1")).toEqual({ kind: "not-sent", message: changedLine });
    expect(names()).toEqual(["Ada"]);
    // #1458: a look at that copy later says the same.
    const looked = await me.apply({
      type: "readBotMade",
      commandId: "copy-1",
      stamp: stamp(me.client),
      copyOf: botId,
    });
    expect(looked).toEqual({ kind: "refused", message: changedLine });
    expect(await duplicate()).toMatchObject({ kind: "made" });
  });

  it("#1458: a copy that failed is never said to have been made and removed, also by an engine that can't look", async () => {
    let older = false;
    const { duplicate, names } = await givenAda(unreadable, undefined, (frame) => {
      if (older && frame.kind === "bot.created") frame.kind = "bot.unheard-of";
    });
    const line =
      "trip.txt can't be read, so Ada wasn't copied. Remove it from Ada's Knowledge, or try again.";
    expect(await duplicate("copy-1")).toEqual({ kind: "not-sent", message: line });
    expect(await duplicate("copy-1")).toEqual({ kind: "not-sent", message: line });
    older = true;
    expect(await duplicate("copy-1")).toMatchObject({ kind: "unconfirmed" });
    expect(names()).toEqual(["Ada"]);
  });

  it("#4243: the file a failed copy names is one plain line, cut to what a file's name may take", async () => {
    const { duplicate } = await givenAda(unreadable, (frame) => {
      if (frame.t === "bot.purged")
        frame.copy = { failure: "changed", file: `trip\u202e.txt\n${"x".repeat(200)}` };
    });
    expect(await duplicate()).toEqual({
      kind: "not-sent",
      message: `trip .txt ${"x".repeat(110)} changed while Ada was being copied. Try again.`,
    });
  });

  it("imports what it exported as an equal bot", async () => {
    const { me, store, session } = await setUp();
    const source = await bot(me, "Ada", "Helps with the garden.");
    const at = stamp(me.client);
    const agents = { type: "writeBotInstruction", botId: source, name: "AGENTS.md" } as const;
    await me.apply({ ...agents, content: "Be brief.\n", expectedHash: null, stamp: at });
    await me.apply({
      type: "setBotModel",
      botId: source,
      model: "gpt-a",
      effort: "high",
      stamp: at,
    });
    await until(me.client, () => me.client.bot(source)?.effort === "high");

    const exported = await me.apply({ type: "readBotExport", botId: source });
    expect(exported).toMatchObject({ name: "Ada", model: "codex/gpt-a", account: null });
    const text = (name: "AGENTS.md" | "SOUL.md") => {
      const file = exported.files[name];
      if (file.state !== "present") throw new Error(`${name} is ${file.state}`);
      return file.text;
    };
    const id = attach(store, {
      ...FILE,
      name: exported.name,
      model: exported.model,
      effort: exported.effort,
      job: exported.job,
      instructions: { "AGENTS.md": text("AGENTS.md"), "SOUL.md": text("SOUL.md") },
    });
    expect(
      await session.apply({ type: "checkBotImport", model: "codex/gpt-a", effort: "high" }),
    ).toEqual({
      model: "listed",
      effort: "offered",
      defaultModel: "Codex picks",
      today: "GPT A",
      runsOn: { agent: "codex", model: "gpt-a", effort: "high" },
    });
    const outcome = await importOf(session, me, id, "Ada two");
    if (outcome.kind !== "made") throw new Error(`not made: ${JSON.stringify(outcome)}`);
    expect(await botNow(me, outcome.plan.botId)).toEqual(await botNow(me, source));
  });

  it("#5908: a Personality of more than one paragraph is nowhere in the file until it is ticked", async () => {
    const { me } = await setUp();
    const source = await bot(me, "Ada", "Helps with the garden.");
    /** The whole file as Export writes it, with nothing ticked or with Personality. */
    const fileOf = async (ticked: boolean) => {
      const read = await me.apply({ type: "readBotExport", botId: source });
      const soul = read.files["SOUL.md"];
      const instructions =
        ticked && soul.state === "present"
          ? { "SOUL.md": soul.text }
          : ({} as BotFile["instructions"]);
      const { name, label, model, effort, job } = read;
      const file = { ...FILE, name, label, picture: null, model, effort, job, instructions };
      return new TextDecoder().decode(writeBotFile(file));
    };
    // One paragraph is the bot's job, and travels.
    expect(await fileOf(false)).toContain("Helps with the garden.");
    const personality = "Helps with the garden.\n\nThe spare key is under the marigolds.\n";
    const soul = { type: "writeBotInstruction", botId: source, name: "SOUL.md" } as const;
    const now = await me.apply({ type: "readBotExport", botId: source });
    const before = now.files["SOUL.md"];
    if (before.state !== "present") throw new Error(before.state);
    await me.apply({
      ...soul,
      content: personality,
      expectedHash: sha256Hex(utf8Bytes(before.text)),
      stamp: stamp(me.client),
    });
    const left = await fileOf(false);
    expect(left).not.toContain("marigolds");
    expect(left).not.toContain("garden");
    expect(await fileOf(true)).toContain("The spare key is under the marigolds.");
  });

  it("refuses an AGENTS.md past the engine's 1 MiB before anything is made", async () => {
    const { me, store, session } = await setUp();
    await bot(me);
    const before = me.client.state.bots.length;
    const creates = () =>
      me.sockets.flatMap((each) => each.sent).filter((frame) => frame.kind === "bot.create");
    const sent = creates().length;
    const big = "a".repeat(1024 * 1024 + 1);
    const outcome = await importOf(
      session,
      me,
      attach(store, { ...FILE, instructions: { "AGENTS.md": big } }),
      "Wren",
    );
    expect(outcome).toEqual({
      kind: "not-sent",
      why: "unsent",
      message:
        "Clawtrate can't read this file. Its AGENTS.md is larger than 1 MB. Nothing in it was used.",
    });
    expect(creates()).toHaveLength(sent);
    expect(me.client.state.bots).toHaveLength(before);
  });

  it("leaves out a model the agent doesn't list, and its effort with it", async () => {
    const { me, store, session } = await setUp();
    await bot(me);
    const file = { ...FILE, model: "codex/gpt-z", effort: "high" };
    expect(
      await session.apply({ type: "checkBotImport", model: file.model, effort: file.effort }),
    ).toEqual({
      model: "unlisted",
      effort: "refused",
      defaultModel: "Codex picks",
      today: "GPT A",
      runsOn: { agent: "codex", model: null, effort: null },
    });
    const outcome = await importOf(session, me, attach(store, file), "Wren");
    if (outcome.kind !== "made") throw new Error(`not made: ${JSON.stringify(outcome)}`);
    const made = await botNow(me, outcome.plan.botId);
    expect(made).toMatchObject({ agent: "codex", model: null, effort: null });
    // The file's SOUL.md is the new bot's job.
    expect(made.files).toEqual([
      ["AGENTS.md", "Be brief.\n"],
      ["SOUL.md", "Keeps the garden.\n"],
    ]);
  });

  it("#4240: checks a file's model by the subscription new bots start on, and makes the bot there", async () => {
    const work = realpathSync(tempDir("engine-client-work-"));
    const own: AgentModel = { ...MODELS[0]!, id: "gpt-c", name: "GPT C", efforts: ["max"] };
    const { me, store, session } = await setUp({}, async ({ home }) => ({
      ...{ found: true, signedIn: true },
      models: home === work ? [own] : MODELS,
    }));
    await bot(me);
    const added = { agent: "codex", name: "Work", home: work };
    const id = (await me.client.command("subscription.add", added)).made[0]!;
    await me.client.call("agents.look", { subscription: id });
    await me.client.command("subscription.default.set", { agent: "codex", subscription: id });
    await until(me.client, (state) =>
      state.accounts.accounts.some((each) => each.startsHere && each.models !== undefined),
    );
    const check = (model: string, effort: string) =>
      session.apply({ type: "checkBotImport", model, effort });
    expect(await check("codex/gpt-a", "high")).toMatchObject({ model: "unlisted", today: "GPT C" });
    expect(await check("codex/gpt-c", "max")).toMatchObject({ model: "listed", effort: "offered" });
    const file = attach(store, { ...FILE, model: "codex/gpt-c", effort: "max" });
    const outcome = await importOf(session, me, file, "Wren");
    if (outcome.kind !== "made") throw new Error(`not made: ${JSON.stringify(outcome)}`);
    expect(me.client.bot(outcome.plan.botId)).toMatchObject({
      ...{ subscription: id, model: "gpt-c", effort: "max" },
    });
  });

  it("#8490: an import with a job typed too long makes nothing and says how long one can be", async () => {
    const { me, store, session } = await setUp();
    const attachmentId = attach(store, { ...FILE, instructions: {} });
    const job = "Keeps the garden. ".repeat(40);
    const sent = () =>
      me.sockets.flatMap((each) => each.sent).filter((frame) => frame.kind === "bot.create");
    await expect(
      session.apply({ type: "importBot", attachmentId, stamp: read(me), name: "Wren", job }),
    ).resolves.toMatchObject({ kind: "not-sent", message: `${JOB_TOO_LONG} Nothing was made.` });
    expect(sent()).toEqual([]);
  });

  it("refuses, in its whole words, what the engine wouldn't take, before anything is made", async () => {
    const { me, store, session } = await setUp();
    await bot(me);
    const before = me.client.state.bots.length;
    const creates = () =>
      me.sockets.flatMap((each) => each.sent).filter((frame) => frame.kind === "bot.create");
    const sent = creates().length;
    const GIF = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
    const big = "a".repeat(1024 * 1024 + 1);
    // Each a byte on its own, two in a frame: within each file's bound, past the three together.
    const quoted = '"'.repeat(1_000_000);
    const refused = (reason: string) => ({
      kind: "not-sent",
      why: "unsent",
      message: `Clawtrate can't read this file. ${reason} Nothing in it was used.`,
    });
    for (const [file, reason] of [
      [
        { ...FILE, instructions: { "AGENTS.md": "Be \u0007brief." } },
        "Its AGENTS.md holds a character Clawtrate can't read.",
      ],
      [
        { ...FILE, instructions: { "SOUL.md": "Keeps \uD800 the garden." } },
        "Its SOUL.md holds a character Clawtrate can't read.",
      ],
      [{ ...FILE, instructions: { "SOUL.md": big } }, "Its SOUL.md is larger than 1 MB."],
      [
        { ...FILE, instructions: { "AGENTS.md": quoted, "SOUL.md": quoted } },
        "Its picture and instructions are too large together.",
      ],
      [{ ...FILE, picture: GIF }, "Its picture isn't a PNG, JPEG or WebP image."],
      // #1458: from its head alone, never decoded.
      [{ ...FILE, picture: headOf(60_000, 60_000) }, "Its picture is too large."],
      [{ ...FILE, picture: headOf(8193, 1) }, "Its picture is too large."],
      [{ ...FILE, picture: headOf(0, 128) }, "Its picture isn't a PNG, JPEG or WebP image."],
    ] as const) {
      const outcome = await importOf(session, me, attach(store, file), "Wren");
      expect(outcome, reason).toEqual(refused(reason));
    }
    expect(creates()).toHaveLength(sent);
    expect(me.client.state.bots).toHaveLength(before);
  });

  it("#1458: a picture larger than a file holds is handed over to be drawn smaller, but not past what a window takes", async () => {
    const { me, home, store, session } = await setUp();
    const botId = await bot(me);
    const small = headOf(128, 128);
    const at = stamp(me.client);
    await me.apply({ type: "setBotPicture", botId, avatar: small, expected: null, stamp: at });
    const exported = (of: BridgeSession) => of.apply({ type: "readBotExport", botId });
    expect((await exported(session)).picture).toEqual({ kind: "inline", url: small });
    // As a bot brought over keeps its own.
    const file = join(home, "bots", botId, "picture.png");
    const large = Buffer.concat([readFileSync(file), Buffer.alloc(300_000)]);
    writeFileSync(file, large);
    const url = `data:image/png;base64,${large.toString("base64")}`;
    expect((await exported(session)).picture).toEqual({ kind: "large", url });
    const window = createEngineSession(me.client, { attachments: store, maxResultChars: 262_144 });
    const read = await exported(window);
    expect(read.picture).toEqual({ kind: "unfit", tooLarge: true });
    expect(read.files["SOUL.md"]).toMatchObject({ state: "present" });
  });

  it("imports a label longer than the engine keeps cut to its 40 characters", async () => {
    const { me, store, session } = await setUp();
    await bot(me);
    const label = `${"Gardener ".repeat(5)}and more`;
    const outcome = await importOf(session, me, attach(store, { ...FILE, label }), "Wren");
    if (outcome.kind !== "made") throw new Error(`not made: ${JSON.stringify(outcome)}`);
    expect((await botNow(me, outcome.plan.botId)).label).toBe(label.slice(0, 40).trim());
  });

  it("#3870 #4289: a bot exported and imported keeps the two files its owner gave it, listed as imported, and not one it wrote itself", async () => {
    const { me, home, store, session } = await setUp();
    const source = await bot(me, "Ada", "Helps with the garden.");
    const folder = (botId: string) => join(home, "bots", botId, "references");
    for (const { name, text } of [TRIP, PRICES])
      await me.client.call("bot.reference.add", { botId: source, name, text });
    writeFileSync(join(folder(source), "own.txt"), "The bot's own.\n");

    const { references } = await me.apply({ type: "readBotExport", botId: source });
    expect(references?.map((file) => file.name).sort()).toEqual(["Prices.csv", "trip.txt"]);
    const texts = await Promise.all(
      references!.map(({ name }) =>
        me
          .apply({ type: "readBotReference", botId: source, name })
          .then(({ text }) => ({ name, text })),
      ),
    );
    const outcome = await importShown(
      session,
      me,
      attach(store, { ...FILE, references: texts }),
      "Wren",
    );
    if (outcome.kind !== "made") throw new Error(`not made: ${JSON.stringify(outcome)}`);
    expect(outcome.notAdded).toBeUndefined();
    const { botId } = outcome.plan;
    expect(await has(me, botId)).toEqual(["Prices.csv", "trip.txt"]);
    // They came with an import (#4289); the ones its owner gave the first bot didn't.
    const imported = async (botId: string) =>
      (await me.apply({ type: "listBotReferences", botId })).files.map((file) => file.imported);
    expect(await imported(botId)).toEqual([true, true]);
    expect(await imported(source)).toEqual([undefined, undefined]);
    // Export says so too.
    const again = await me.apply({ type: "readBotExport", botId });
    expect(again.references?.map((file) => file.imported)).toEqual([true, true]);
    expect(references?.map((file) => file.imported)).toEqual([undefined, undefined]);
    expect(readdirSync(folder(botId)).sort()).toEqual(["Prices.csv", "trip.txt"]);
    for (const { name, text } of [TRIP, PRICES])
      expect(readFileSync(join(folder(botId), name), "utf8")).toBe(text);
  });

  it("#3870: an export doesn't offer a given file that has changed since or is gone", async () => {
    const { me, home } = await setUp();
    const source = await bot(me);
    for (const { name, text } of [TRIP, PRICES])
      await me.client.call("bot.reference.add", { botId: source, name, text });
    appendFileSync(join(home, "bots", source, "references", TRIP.name), "Changed.\n");
    const { references } = await me.apply({ type: "readBotExport", botId: source });
    expect(references).toEqual([{ name: PRICES.name, size: Buffer.byteLength(PRICES.text) }]);
  });

  it("#3870: one bad entry refuses the whole file before a bot is made", async () => {
    const { me, home, store, session } = await setUp();
    await bot(me);
    const before = readdirSync(join(home, "bots")).sort();
    const { bot: fields, ...top } = JSON.parse(
      Buffer.from(writeBotFile({ ...FILE, references: [TRIP] })).toString("utf8"),
    );
    const bad = { ...fields, references: [TRIP, { name: "../../escape.txt", text: "Out.\n" }] };
    const bytes = Buffer.from(JSON.stringify({ ...top, bot: bad }));
    const { id } = store.add(
      { fileName: "bot.json", mimeType: "application/json" },
      bytes.byteLength,
      () => bytes.toString("base64"),
    );
    expect(await importShown(session, me, id, "Wren")).toEqual({
      kind: "not-sent",
      why: "unsent",
      message:
        "Clawtrate can't read this file. It has a file named “../../escape.txt”, a name Clawtrate can't use. Nothing in it was used.",
    });
    const sent = me.sockets.flatMap((each) => each.sent).map((frame) => frame.kind);
    expect(sent.filter((kind) => kind === "bot.create")).toHaveLength(1);
    expect(sent).not.toContain("bot.reference.add");
    expect(readdirSync(join(home, "bots")).sort()).toEqual(before);
    expect(existsSync(join(home, "escape.txt"))).toBe(false);
  });

  it("#3870: a review that doesn't show the files a bot comes with makes nothing, and says where to import it", async () => {
    const { me, store, session } = await setUp();
    await bot(me);
    const before = me.client.state.bots.length;
    const id = attach(store, { ...FILE, references: [TRIP] });
    expect(await importOf(session, me, id, "Wren")).toEqual({
      kind: "not-sent",
      why: "unsent",
      message: GIVEN_FILES_UNSHOWN,
    });
    expect(me.client.state.bots).toHaveLength(before);
  });

  it("#5951: a bot file with files, on an iPhone, says to import it on your computer, whichever that is", async () => {
    const { me, store, session } = await setUp();
    await bot(me);
    // As the iPhone sends it: its review doesn't show the files.
    const id = attach(store, { ...FILE, references: [TRIP] });
    const outcome = await importOf(session, me, id, "Wren");
    expect(outcome).toMatchObject({
      message: "This bot comes with files. Import it on your computer.",
    });
  });

  it("#3870: on an engine from before given files, an export offers none and an import names those it left out", async () => {
    // Such an engine knows neither the read nor the call.
    const { me, store, session } = await setUp({
      rewrite: (frame) => {
        if (String(frame.kind).startsWith("bot.reference")) frame.kind = "bot.unheard-of";
      },
    });
    const source = await bot(me);
    expect((await me.apply({ type: "readBotExport", botId: source })).references).toEqual([]);
    const id = attach(store, { ...FILE, references: [TRIP, NOTES] });
    const outcome = await importShown(session, me, id, "Wren");
    expect(outcome).toMatchObject({
      kind: "made",
      plan: { name: "Wren" },
      notAdded: ["trip.txt", "notes.txt"],
    });
    // Refused outright, so it is sure.
    expect(outcome).not.toHaveProperty("unsure");
  });

  it("#7247: replacing the bot between files stops the import and names the files left", async () => {
    const { me, store, session } = await setUp();
    await bot(me);
    const call = me.client.call.bind(me.client);
    const sent: string[] = [];
    vi.spyOn(me.client, "call").mockImplementation(async (kind, payload) => {
      if (kind === "bot.reference.add") {
        sent.push(String(payload.name));
        if (payload.name === NOTES.name) await replaceBot(me, String(payload.botId), "Wren");
      }
      return call(kind, payload);
    });
    const id = attach(store, { ...FILE, references: [TRIP, NOTES, PRICES] });
    const outcome = await importShown(session, me, id, "Wren");
    expect(outcome).toMatchObject({
      kind: "made",
      notAdded: [NOTES.name, PRICES.name],
      removed: true,
    });
    expect(sent).toEqual([TRIP.name, NOTES.name]);
    if (outcome.kind === "made") expect(await has(me, outcome.plan.botId)).toEqual([]);
  });

  it("#9021: an older engine gets no partial import when it cannot keep a file name", async () => {
    const { me, store, session } = await setUp({
      reshape(frame) {
        if (frame.t === "welcome") delete frame.givenNames;
      },
    });
    const id = attach(store, { ...FILE, references: [{ ...TRIP, name: "履歴書.txt" }] });
    expect(await importShown(session, me, id, "Wren")).toMatchObject({ kind: "not-sent" });
    expect(me.sockets.flatMap((each) => each.sent).map((frame) => frame.kind)).not.toContain(
      "bot.create",
    );
  });

  it("#7247: an engine without the file check gets neither the import nor its files", async () => {
    const { me, store, session } = await setUp({
      reshape(frame) {
        if (frame.t === "welcome") delete frame.importFileTarget;
      },
    });
    const id = attach(store, { ...FILE, references: [TRIP] });
    expect(await importShown(session, me, id, "Wren")).toMatchObject({
      kind: "not-sent",
      message: "Update Clawtrate on your bots' machine before importing a bot with files.",
    });
    const sent = me.sockets.flatMap((each) => each.sent).map((frame) => frame.kind);
    expect(sent).not.toContain("bot.create");
    expect(sent).not.toContain("bot.reference.add");
  });

  it("#3870: an import whose connection goes part way has made the bot, and names the files it may not have", async () => {
    const { me, home, store, session } = await setUp({
      withhold: (frame) =>
        frame.kind === "bot.reference.add" &&
        (frame.payload as { name: string }).name === NOTES.name,
      reconnect: false,
    });
    await bot(me);
    const id = attach(store, { ...FILE, references: [TRIP, NOTES, PRICES] });
    const importing = importShown(session, me, id, "Wren");
    // The second file never gets there: the connection ends with it on its way.
    await vi.waitFor(() =>
      expect(
        me.sockets[0]!.sent.filter((frame) => frame.kind === "bot.reference.add"),
      ).toHaveLength(2),
    );
    me.sockets[0]!.socket.terminate();
    const outcome = await importing;
    expect(outcome).toMatchObject({
      kind: "made",
      notAdded: ["notes.txt", "Prices.csv"],
      unsure: true,
    });
    if (outcome.kind !== "made") return;
    expect(readdirSync(join(home, "bots", outcome.plan.botId, "references"))).toEqual(["trip.txt"]);
  });

  it("#3870: a file whose answer was lost is not said to be missing when the bot's list can't be read", async () => {
    const { me, home, store, session } = await setUp({ reconnect: false });
    await bot(me);
    // The engine takes the file; the connection ends before its answer is read.
    const [{ sent }] = me.sockets as [Peer["sockets"][number]];
    me.hold.when = (frame) =>
      frame.t === "answer" &&
      sent.some((each) => each.kind === "bot.reference.add" && each.id === frame.id);
    me.hold.onHeld = () => me.sockets[0]!.socket.terminate();
    const id = attach(store, { ...FILE, references: [TRIP] });
    const outcome = await importShown(session, me, id, "Wren");
    expect(outcome).toMatchObject({ kind: "made", notAdded: ["trip.txt"], unsure: true });
    if (outcome.kind !== "made") return;
    expect(readdirSync(join(home, "bots", outcome.plan.botId, "references"))).toEqual(["trip.txt"]);
  });

  it("#3870: a file whose answer was lost is never looked for on another engine", async () => {
    const { me, store, session } = await setUp();
    await bot(me);
    const other = await engine([]);
    const call = me.client.call.bind(me.client);
    vi.spyOn(me.client, "call").mockImplementation(async (kind, payload) => {
      if (kind !== "bot.reference.add") return call(kind, payload);
      // The answer is lost, and the app is on another engine by the time that is known.
      me.client.suspend();
      await me.client.connect({ url: other.address });
      await until(me.client, (state) => state.connection.status === "connected");
      throw new OutcomeUnknownError();
    });
    const id = attach(store, { ...FILE, references: [TRIP] });
    const outcome = await importShown(session, me, id, "Wren");
    expect(outcome).toMatchObject({ kind: "made", notAdded: ["trip.txt"], unsure: true });
    expect(me.sockets.at(-1)!.requested).toBe(other.address);
    expect(me.sockets.at(-1)!.sent.map((frame) => frame.kind)).not.toContain("bot.references");
  });
});

describe("#1458 a bot whose making stopped half way", () => {
  /** Add Bot's press for `file`, and each try of it: the same request under the same id. */
  const press = (at: Awaited<ReturnType<typeof setUp>>, file: BotFile, name = "Robin") => {
    const { me, store, session } = at;
    const commandId = `press-${randomUUID()}`;
    return {
      /** `again`: a try after one without an answer. `on`: the connection the app took it for. */
      add: (again = false, on = read(me)) =>
        session.apply({
          type: "importBot",
          attachmentId: attach(store, file),
          stamp: on,
          name,
          job: "",
          commandId,
          ...(again && { again }),
          runsOn: { agent: "codex", model: null, effort: null },
          references: true,
        }),
      look: () => session.apply({ type: "readBotMade", commandId, stamp: stamp(me.client) }),
      give: (botId: string) =>
        session.apply({
          type: "giveBotFiles",
          commandId,
          botId,
          stamp: stamp(me.client),
          attachmentId: attach(store, file),
        }),
    };
  };
  const LOST = { kind: "unconfirmed", name: "Robin", listed: null, botId: null };
  const named = (me: Peer, name = "Robin") =>
    me.client.state.bots.filter((each) => each.name === name);
  const creates = (me: Peer) =>
    me.sockets.flatMap((each) => each.sent).filter((frame) => frame.kind === "bot.create");

  /** Once the connection is lost: a new one to the same engine. */
  async function back(me: Peer) {
    await until(me.client, (state) => state.connection.status !== "connected");
    me.clock.advance(RETRY_FIRST_MS);
    await until(me.client, (state) => state.connection.status === "connected");
  }

  it("#1458: a connection that ends after the engine made the bot and before its answer leaves it unknown, and a look finds that one bot", async () => {
    const at = await setUp();
    const { me } = at;
    await bot(me);
    const { add, look } = press(at, FILE);
    me.hold.when = (frame) =>
      frame.t === "result" && creates(me).some((each) => each.id === frame.id);
    me.hold.onHeld = () => me.sockets.at(-1)!.socket.terminate();
    expect(await add()).toEqual(LOST);
    me.hold.when = null;
    await back(me);

    const became = await look();
    expect(became).toEqual({ kind: "made", botId: named(me)[0]?.id });
    // Tried again all the same, it is that bot.
    expect(await add()).toMatchObject({ kind: "made", plan: { botId: named(me)[0]!.id } });
    expect(named(me)).toHaveLength(1);
  });

  it("#1458: a request that arrives after a look found nothing, and Try again, make one bot", async () => {
    let kept: Record<string, unknown> | undefined;
    const at = await setUp({
      withhold: (frame) => {
        if (kept !== undefined || JSON.stringify(frame.payload)?.includes("Robin") !== true)
          return false;
        kept = frame;
        return true;
      },
    });
    const { me } = at;
    await bot(me);
    const { add, look } = press(at, FILE);
    const adding = add();
    await vi.waitFor(() => expect(kept).toBeDefined());
    me.sockets.at(-1)!.socket.terminate();
    expect(await adding).toEqual(LOST);
    await back(me);
    expect(await look()).toEqual({ kind: "none" });

    me.sockets.at(-1)!.socket.send(JSON.stringify(kept));
    const again = await add();
    expect(again).toMatchObject({ kind: "made" });
    me.sockets.at(-1)!.socket.send(JSON.stringify(kept));
    expect(await look()).toEqual({ kind: "made", botId: named(me)[0]!.id });
    expect(named(me)).toHaveLength(1);
  });

  it("#1458: a bot of the same name that someone else made isn't taken for it", async () => {
    let cut = true;
    const at = await setUp({
      withhold: (frame) =>
        cut && frame.kind === "bot.create" && JSON.stringify(frame.payload).includes("garden.\\n"),
    });
    const { me } = at;
    await bot(me);
    const { add, look } = press(at, FILE);
    const adding = add();
    await vi.waitFor(() => expect(creates(me)).toHaveLength(2));
    me.sockets.at(-1)!.socket.terminate();
    expect(await adding).toEqual(LOST);
    await back(me);
    cut = false;
    const theirs = await bot(me, "Robin", "Counts the trains.");

    expect(await look()).toEqual({ kind: "none" });
    const refused = "Another bot is already called Robin.";
    expect(await add()).toEqual({ kind: "not-sent", message: refused });
    // The refusal is that press's own from then on.
    expect(await look()).toEqual({ kind: "refused", message: refused });
    expect(named(me).map((each) => each.id)).toEqual([theirs]);
  });

  /** A press for a file that comes with `references`, whose answer is lost with the bot made. */
  async function lostWith(
    references: { name: string; text: string }[],
    options: Parameters<typeof setUp>[0] = {},
  ) {
    const at = await setUp(options);
    const { me, home } = at;
    await bot(me);
    const { add, look, give } = press(at, { ...FILE, references });
    me.hold.when = (frame) =>
      frame.t === "result" && creates(me).some((each) => each.id === frame.id);
    me.hold.onHeld = () => me.sockets.at(-1)!.socket.terminate();
    expect(await add()).toEqual(LOST);
    me.hold.when = null;
    await back(me);
    const botId = await until(me.client, () => named(me)[0]?.id);
    const path = (name: string) => join(home, "bots", botId, "references", name);
    /** The bot writes a file of its own there, as in one of its turns. */
    const writes = (name: string, text: string) => {
      mkdirSync(join(home, "bots", botId, "references"), { recursive: true });
      writeFileSync(path(name), text);
    };
    const text = (name: string) => readFileSync(path(name), "utf8");
    return { me, add, look, give, botId, writes, text };
  }

  it("#7247: recovering a lost answer never counts or writes a replacement's files", async () => {
    const { me, look, give, botId } = await lostWith([TRIP, NOTES]);
    expect(await look()).toEqual({ kind: "made", botId });
    const other = await replaceBot(me, botId, "Robin");
    await other.client.call("bot.reference.add", { botId, ...TRIP });
    expect(await look()).toEqual({ kind: "removed" });
    expect(await give(botId)).toEqual({ notAdded: [TRIP.name, NOTES.name], removed: true });
    expect(await has(other, botId)).toEqual([TRIP.name]);
  });

  it("#1458: a file the bot was given and somebody edited since stays as it is, found or tried again", async () => {
    const { me, add, look, give, botId, writes, text } = await lostWith([TRIP, NOTES]);
    expect(await look()).toEqual({ kind: "made", botId });
    expect(await give(botId)).toEqual({ notAdded: [] });
    expect(await has(me, botId)).toEqual(["notes.txt", "trip.txt"]);
    const edited = `${TRIP.text}Seat 12.\n`;
    writes(TRIP.name, edited);
    expect(await has(me, botId)).toEqual(["notes.txt"]);

    expect(await give(botId)).toEqual({ notAdded: [] });
    const again = await add(true);
    expect(again).toMatchObject({ kind: "made", plan: { botId } });
    expect(again).not.toHaveProperty("notAdded");
    expect(text(TRIP.name)).toBe(edited);
  });

  it("#1458: a file the bot wrote itself by then stays as it is, found or tried again", async () => {
    const { add, look, give, botId, writes, text } = await lostWith([TRIP, NOTES]);
    expect(await look()).toEqual({ kind: "made", botId });
    writes(NOTES.name, "Written by the bot.\n");
    expect(await give(botId)).toEqual({ notAdded: [] });
    expect(text(NOTES.name)).toBe("Written by the bot.\n");
    expect(text(TRIP.name)).toBe(TRIP.text);
    expect(await add(true)).not.toHaveProperty("notAdded");
    expect(text(NOTES.name)).toBe("Written by the bot.\n");
  });

  it("#1458: on an engine that would write over them, Try again gives none that could be there, and says so", async () => {
    // Such an engine knows neither the look nor `onlyNew`.
    const { me, add, botId, writes, text } = await lostWith([TRIP, NOTES, PRICES], {
      rewrite: (frame) => {
        if (frame.kind === "bot.created") frame.kind = "bot.unheard-of";
        delete (frame.payload as { onlyNew?: true } | undefined)?.onlyNew;
      },
    });
    await me.client.call("bot.reference.add", { botId, ...TRIP });
    const edited = `${TRIP.text}Seat 12.\n`;
    writes(TRIP.name, edited);
    writes(NOTES.name, "Written by the bot.\n");
    expect(await add(true)).toMatchObject({
      kind: "made",
      plan: { botId },
      notAdded: ["notes.txt", "Prices.csv"],
      unsure: true,
    });
    expect(text(TRIP.name)).toBe(edited);
    expect(text(NOTES.name)).toBe("Written by the bot.\n");
  });

  it("#1458: a try the app stops before it goes says it never went, unlike one the engine refuses", async () => {
    const at = await setUp();
    const { me } = at;
    await bot(me);
    const { add } = press(at, FILE);
    const before = creates(me).length;
    const on = read(me);
    // Brought back to the same engine as a new target, before the try gets there.
    expect(await add(true, { ...on, target: on.target + 1 })).toEqual({
      kind: "not-sent",
      message: CHANGED_WHILE_CHOOSING,
      why: "unsent",
    });
    expect(creates(me)).toHaveLength(before);
  });

  it("#1458: a connection that goes before the bot is ready ends the wait at once, as no answer", async () => {
    const at = await setUp();
    const { me } = at;
    await bot(me);
    const { add, look } = press(at, FILE);
    // The answer comes, and the list that shows the bot never does.
    me.hold.when = (frame) => JSON.stringify(frame).includes('"Robin"') && frame.t !== "result";
    let gone = false;
    me.hold.onHeld = () => {
      if (!gone) me.sockets.at(-1)!.socket.terminate();
      gone = true;
    };
    // Nothing has brought the connection back yet.
    expect(await add()).toMatchObject({ kind: "unconfirmed", name: "Robin" });
    expect(me.client.state.connection.status).toBe("reconnecting");
    me.hold.when = null;
    await back(me);
    expect(await look()).toEqual({ kind: "made", botId: named(me)[0]!.id });
    expect(named(me)).toHaveLength(1);
  });

  it("#1458: a bot found afterwards is given only the files it misses, never over one it has by then", async () => {
    const { me, look, give, botId, text } = await lostWith([TRIP, NOTES]);
    expect(await look()).toEqual({ kind: "made", botId });
    expect(await has(me, botId)).toEqual([]);

    const mine = { name: TRIP.name, text: "Leaves at noon.\n" };
    await me.client.call("bot.reference.add", { botId, ...mine });
    expect(await give(botId)).toEqual({ notAdded: [] });
    expect(await has(me, botId)).toEqual(["notes.txt", "trip.txt"]);
    expect(text(TRIP.name)).toBe(mine.text);
    expect(text(NOTES.name)).toBe(NOTES.text);
  });

  it("#1458: an engine from before the look says so, and Try again opens the bot it made", async () => {
    const at = await setUp({
      rewrite: (frame) => {
        if (frame.kind === "bot.created") frame.kind = "bot.unheard-of";
      },
    });
    const { me } = at;
    await bot(me);
    const { add, look } = press(at, FILE);
    const first = await add();
    expect(first).toMatchObject({ kind: "made" });
    expect(await look()).toEqual({ kind: "older" });
    expect(await add()).toEqual(first);
    expect(named(me)).toHaveLength(1);
  });

  it("#1458: with no connection nothing is sent, and that is said; a bot made and removed since is too", async () => {
    const at = await setUp();
    const { me } = at;
    await bot(me);
    const { add, look } = press(at, FILE);
    const outcome = await add();
    if (outcome.kind !== "made") throw new Error(`not made: ${JSON.stringify(outcome)}`);
    const { botId } = outcome.plan;
    await me.client.command("bot.remove", { botId });
    await until(me.client, () => me.client.bot(botId)?.status === "removed");
    expect(await look()).toEqual({ kind: "removed" });
    expect(await add()).toMatchObject({ kind: "not-sent", why: "removed" });

    const other = press(at, FILE, "Wren");
    const before = creates(me).length;
    me.sockets.at(-1)!.socket.terminate();
    await until(me.client, (state) => state.connection.status !== "connected");
    expect(await other.add()).toMatchObject({ kind: "not-sent", why: "offline" });
    expect(await other.look()).toEqual({ kind: "unread" });
    expect(creates(me)).toHaveLength(before);
  });

  it("#1458: Add Bot makes the bot on what the review showed, whatever the list says by then", async () => {
    const { me, store, session } = await setUp();
    await bot(me);
    const shown = await session.apply({
      type: "checkBotImport",
      model: "codex/gpt-a",
      effort: "high",
    });
    expect(shown.runsOn).toEqual({ agent: "codex", model: "gpt-a", effort: "high" });
    const outcome = await session.apply({
      type: "importBot",
      attachmentId: attach(store, FILE),
      stamp: read(me),
      name: "Robin",
      job: "",
      commandId: "as-shown",
      // The review had no list to check the file's model by.
      runsOn: { agent: "codex", model: null, effort: null },
    });
    if (outcome.kind !== "made") throw new Error(`not made: ${JSON.stringify(outcome)}`);
    expect(me.client.bot(outcome.plan.botId)).toMatchObject({ model: null, effort: null });
  });

  it("a bot from a file asks before changes, and has full access only where the person chose it", async () => {
    const { me, store, session } = await setUp();
    const add = async (name: string, chosen: { permissions?: "full" }) => {
      const outcome = await session.apply({
        ...{ type: "importBot", attachmentId: attach(store, FILE), stamp: read(me), name, job: "" },
        ...chosen,
      });
      if (outcome.kind !== "made") throw new Error(`not made: ${JSON.stringify(outcome)}`);
      return me.client.bot(outcome.plan.botId)?.permissions;
    };
    expect(await add("Robin", {})).toBe("ask");
    expect(await add("Finch", { permissions: "full" })).toBe("full");
  });

  it("#1458: while the agent has given no list of its models, a file's model can't be checked", async () => {
    const { address } = await engine([], { look: async () => ({ found: true, signedIn: true }) });
    const me = await peer(address);
    await bot(me);
    const check = (model: string) => me.apply({ type: "checkBotImport", model, effort: "high" });
    expect(await check("codex/gpt-a")).toMatchObject({
      model: "unknown",
      effort: "unknown",
      runsOn: { agent: "codex", model: null, effort: null },
    });
    // An agent that isn't offered here has no list to wait for.
    expect(await check("nobody/gpt-a")).toMatchObject({ model: "unlisted", effort: "refused" });
  });
});
