// Duplicate, Export and Import a bot through the session, against a real engine in this process.
import { randomUUID } from "node:crypto";
import type * as Fs from "node:fs";
import { appendFileSync, existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentModel } from "@clawtrate/agents";
import {
  AttachmentStore,
  validateAttachmentMeta,
  writeBotFile,
  type BotFile,
  type BridgeSession,
} from "@clawtrate/core";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { OutcomeUnknownError } from "../src/errors.ts";
import { createEngineSession } from "../src/index.ts";
import { bot, engine, peer, stamp, until, type Peer } from "./engine.ts";

/** What a test does as the engine opens a file. */
const disk = vi.hoisted(() => ({ onOpen: undefined as ((path: string) => void) | undefined }));
vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof Fs>();
  const openSync = ((...args: Parameters<typeof fs.openSync>) => {
    disk.onOpen?.(String(args[0]));
    return fs.openSync(...args);
  }) as typeof fs.openSync;
  const mocked = { ...fs, openSync };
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

async function setUp(options: Parameters<typeof peer>[1] = {}) {
  const { address, home } = await engine([], {
    look: async () => ({ found: true, signedIn: true, models: MODELS }),
  });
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

describe("a bot copied, exported and imported on the engine", () => {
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
  ) {
    const { address, home } = await engine([]);
    const me = await peer(address, reshape && { reshape });
    const botId = await bot(me, "Ada", "Helps with the garden.");
    await me.client.call("bot.reference.add", { botId, name: "trip.txt", text: "Platform 4.\n" });
    const path = join(home, "bots", botId, "references", "trip.txt");
    disk.onOpen = (opened) => {
      if (opened === path) then(path);
    };
    onTestFinished(() => {
      disk.onOpen = undefined;
    });
    const duplicate = async () =>
      me.apply({
        type: "duplicateBot",
        botId,
        stamp: read(me),
        name: "Ada copy",
        copy: [],
        job: "",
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
    const { duplicate, names } = await givenAda((path) => {
      if (!changed) appendFileSync(path, "Or 5.\n");
      changed = true;
    });
    expect(await duplicate()).toEqual({
      kind: "not-sent",
      message: "trip.txt changed while Ada was being copied. Try again.",
    });
    expect(names()).toEqual(["Ada"]);
    expect(await duplicate()).toMatchObject({ kind: "made" });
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
    });
    const outcome = await importOf(session, me, id, "Ada two");
    if (outcome.kind !== "made") throw new Error(`not made: ${JSON.stringify(outcome)}`);
    expect(await botNow(me, outcome.plan.botId)).toEqual(await botNow(me, source));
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
      message: "This bot comes with files. Import it on your Mac.",
    });
    expect(me.client.state.bots).toHaveLength(before);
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
