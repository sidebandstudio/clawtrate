// A bot that takes a name in the chat (F-552): the name it writes on its IDENTITY.md's
// `- Name:` line is applied at once by one device, kept in the record of changes on the gateway
// (`users.prefs`), and shown with Undo. The answers are as a development gateway gave them on
// OpenClaw 2026.10.6 and 2026.11.10: `agents.files.get` needs read, `agents.update` admin and
// stores a name with its runs of space collapsed, and `users.prefs.set` is a compare-and-set of
// one value of at most 4,096 bytes that any of the person's paired devices can replace.

import { describe, expect, it } from "vitest";
import { identityFile } from "../src/accounts-engine.ts";
import {
  BotNames,
  type BotNamesContext,
  type NameClaim,
  canUndoName,
  CLAIM_EXPIRY_MS,
  dayOf,
  fitNameRecord,
  identityName,
  judgeRename,
  MAX_BOT_NAME_CHARS,
  MAX_RECORD_BYTES,
  MAX_RECORD_CHANGES,
  MAX_RECORD_COUNTS,
  CLAIM_SEND_MS,
  MAX_LEGACY_DECLINES,
  MAX_NAME_CARDS,
  NAME_DECLINES_KEY,
  NAME_RECORD_KEY,
  nameWritten,
  namesInText,
  parseNameRecord,
  plainName,
  runTag,
  settled,
  shownChanges,
  UNDO_WINDOW_MS,
  type RunFacts,
  type RunStepFacts,
} from "../src/bot-names.ts";
import { LIVE_UPDATES_NOT_STARTED } from "../src/failure-words.ts";
import { sha256Hex, utf8Bytes } from "../src/bytes.ts";
import { utf8Length } from "../src/encoding.ts";
import { ADMIN_SCOPES } from "../src/scopes.ts";
import type { Bot, GatewayStamp, NameLine, NameRecordChange } from "../src/types.ts";
import { agentEvent, grantingGateway, openTask, URL_A } from "./client-harness.ts";
import { codeModeRun } from "./code-mode-history.ts";
import { deferred, guidesOff, memoryStorage, sleep, tokenKey, until } from "./fake-gateway.ts";

const NOW = 1_795_000_000_000;
const KEY = "agent:pip:main";
const STAMP: GatewayStamp = { gatewayId: "gw-a", target: 1 };
/** A direction override, which a name may not carry. */
const RLO = String.fromCharCode(0x202e);
const FILE_TAG = runTag("- **Name:** Juniper\n");
const bot = (id: string, name: string): Bot => ({
  id,
  name,
  emoji: null,
  avatarUrl: null,
  theme: null,
  model: null,
  isDefault: false,
});
const READ_OWN: RunStepFacts = { toolName: "read", args: '{"path":"IDENTITY.md"}', ok: true };
const EDIT_OWN: RunStepFacts = {
  toolName: "edit",
  args: JSON.stringify({
    path: "IDENTITY.md",
    edits: [{ oldText: "- **Name:** Pip", newText: "- **Name:** Juniper" }],
  }),
  ok: true,
};
const step = (toolName: string, args = "{}"): RunStepFacts => ({ toolName, args, ok: true });
const change = (patch: Partial<NameRecordChange> = {}): NameRecordChange => ({
  bot: "pip",
  field: "name",
  from: "Pip",
  to: "Juniper",
  at: NOW - 1_000,
  run: runTag("run-1"),
  whose: "person",
  source: null,
  file: FILE_TAG,
  ...patch,
});
const record = (patch: Record<string, unknown> = {}) => ({
  rev: 1,
  changes: [],
  declined: [],
  counts: [],
  claims: [],
  ...patch,
});

describe("F-552: whose ask a rename was", () => {
  const facts: RunFacts = {
    sentHere: true,
    text: "call yourself Juniper",
    attachments: false,
    steered: false,
    steps: [EDIT_OWN],
  };
  const judge = (patch: Partial<RunFacts>, name = "Juniper") =>
    judgeRename({ ...facts, ...patch }, name);

  it("F-552: the person's own ask only when every condition holds, each failing in turn", () => {
    expect(judge({})).toEqual({ whose: "person", source: null });
    expect(judge({ sentHere: false })).toEqual({ whose: "bot", source: null });
    expect(judge({ attachments: true })).toEqual({ whose: "bot", source: "attachment" });
    expect(judge({ steered: true })).toEqual({ whose: "bot", source: null });
    expect(judge({ text: "you choose a name" }).whose).toBe("bot");
    expect(judge({ steps: [step("web_fetch"), EDIT_OWN] })).toEqual({
      whose: "bot",
      source: "web",
    });
  });

  it("F-552: the name must be in the person's message as whole words, compared as names are", () => {
    expect(judge({ text: "call yourself   JUNIPER!" }).whose).toBe("person");
    expect(judge({ text: "call yourself Junipers" }).whose).toBe("bot");
    expect(judge({ text: "the junipersaurus" }).whose).toBe("bot");
    expect(namesInText("is Pippa there", "Pip")).toBe(false);
    expect(namesInText("Pip, then Pippa", "Pip")).toBe(true);
    expect(namesInText("name it Café Noir.", "café   noir")).toBe(true);
    // A hyphen joins words; a name with one is matched whole.
    expect(namesInText("my juniper-berry", "Juniper")).toBe(false);
    expect(namesInText("call yourself Juniper-Rose", "Juniper-Rose")).toBe(true);
    expect(namesInText("call yourself Juniper!", "Juniper")).toBe(true);
    // A message cut where the device stopped keeping it: its end is no word's end.
    expect(namesInText("call yourself Juniper", "Juniper", true)).toBe(false);
    expect(namesInText("call yourself Juniper! and", "Juniper", true)).toBe(true);
    expect(judge({ text: "call yourself Juniper", cut: true }).whose).toBe("bot");
  });

  it("F-552: reading the bot's own IDENTITY.md counts as reading a file, before the edit too", () => {
    expect(judge({ steps: [READ_OWN, EDIT_OWN] })).toEqual({ whose: "bot", source: "file" });
  });

  it("F-552: with no successful write of the bot's own file seen, the name is the file's, never the bot renaming itself", () => {
    for (const steps of [
      null,
      [],
      [READ_OWN],
      [{ ...EDIT_OWN, ok: false }],
      [step("edit", '{"path":"notes/IDENTITY.md"}')],
      [step("edit", '{"path":"notes.md","edits":[{"newText":"IDENTITY.md"}]}')],
    ])
      expect(judge({ steps }), JSON.stringify(steps)).toEqual({ whose: "file", source: null });
  });

  it("F-552: what counts as outside content before the last write, and what doesn't", () => {
    const before = (first: RunStepFacts) => judge({ steps: [first, EDIT_OWN] });
    expect(before(step("browser_navigate")).source).toBe("web");
    expect(before(step("read", '{"path":"notes/page.md"}')).source).toBe("file");
    expect(before(step("edit", '{"path":"notes.md"}')).source).toBe("file");
    expect(before(step("sessions_history")).source).toBe("conversation");
    expect(before(step("sessions_send")).source).toBe("conversation");
    expect(before(step("subagents")).source).toBe("conversation");
    expect(before(step("exec")).source).toBe("tool");
    expect(before(step("some_new_tool")).source).toBe("tool");
    for (const quiet of ["ask_user", "progress_card", "sessions_spawn"])
      expect(before(step(quiet)).whose, quiet).toBe("person");
    // F-628: Clawtrate's own reads hold text a bot may have written: they are outside content too.
    for (const read of ["clawtrate_bots", "clawtrate_tasks", "clawtrate_here"])
      expect(before(step(read)), read).toEqual({ whose: "bot", source: "tool" });
    // A reasoning step has no tool.
    expect(before({ toolName: null, args: null, ok: true }).whose).toBe("person");
    // The last write is the one judged: an earlier edit of the file, then a web read, then the edit.
    expect(judge({ steps: [EDIT_OWN, step("web_fetch"), EDIT_OWN] }).whose).toBe("bot");
    // A step after the last write isn't before it.
    expect(judge({ steps: [EDIT_OWN, step("web_search")] }).whose).toBe("person");
    const patch = step(
      "apply_patch",
      JSON.stringify({ input: "*** Begin Patch\n*** Update File: IDENTITY.md\n" }),
    );
    expect(judge({ steps: [patch] }).whose).toBe("person");
  });
});

describe("F-552: the record of changes", () => {
  it("F-552: a forged or malformed entry offers nothing: a name before a rename couldn't set, another field, a bad tag, too old, in the future", () => {
    const forged: Array<[string, Partial<NameRecordChange> | string]> = [
      ["another field", { field: "instructions" as "name" }],
      ["a direction override", { from: `Pip${RLO}` }],
      ["over 40 characters", { from: "x".repeat(MAX_BOT_NAME_CHARS + 1) }],
      // Both gateway versions collapse the spaces, so Undo couldn't put it back as it is.
      ["doubled spaces", { from: "Pip  the  First" }],
      ["a new name over 40", { to: "x".repeat(MAX_BOT_NAME_CHARS + 1) }],
      ["no change", { from: "Juniper" }],
      ["a bad run tag", { run: "zz" }],
      ["a bad file tag", { file: "nope" }],
      ["an unknown classification", { whose: "admin" as "person" }],
      ["too old", { at: NOW - UNDO_WINDOW_MS - 1 }],
      ["in the future", { at: NOW + 60 * 60 * 1000 }],
      ["a done time no date can hold", { done: 1e300 }],
      ["an undone time no date can hold", { undone: -1e300 }],
      ["not an entry", "not an entry"],
    ];
    for (const [what, patch] of forged)
      expect(
        parseNameRecord(
          record({ changes: [typeof patch === "string" ? patch : change(patch)] }),
          NOW,
        ).changes,
        what,
      ).toEqual([]);
    const parsed = parseNameRecord(
      record({
        rev: 3,
        changes: [change()],
        declined: [
          { bot: "pip", name: "Maple", file: FILE_TAG, at: NOW },
          { bot: "pip", name: "Maple", file: FILE_TAG, at: NOW - UNDO_WINDOW_MS - 1 },
          { bot: "pip", name: "Maple", at: NOW },
        ],
        claims: [
          { bot: "pip", op: "b".repeat(16), run: runTag("run-1"), at: NOW },
          { bot: "pip", op: "short", run: runTag("run-1"), at: NOW },
        ],
      }),
      NOW,
    );
    expect(parsed.rev).toBe(3);
    expect(parsed.changes).toEqual([change()]);
    expect(parsed.declined).toEqual([{ bot: "pip", name: "Maple", file: FILE_TAG, at: NOW }]);
    expect(parsed.claims).toEqual([
      { bot: "pip", op: "b".repeat(16), run: runTag("run-1"), at: NOW },
    ]);
    expect(parseNameRecord("junk", NOW)).toEqual({
      rev: 0,
      changes: [],
      declined: [],
      counts: [],
      claims: [],
    });
  });

  it("F-552: the record keeps the newest entries that fit the gateway's 4,096 bytes, and every claim", () => {
    const crab = String.fromCodePoint(0x1f980);
    const long = crab.repeat(MAX_BOT_NAME_CHARS);
    const changes = Array.from({ length: 12 }, (_, n) =>
      change({
        bot: "b".repeat(128),
        from: long,
        to: `${crab.repeat(MAX_BOT_NAME_CHARS - 2)}${n}`,
        run: runTag(`r${n}`),
      }),
    );
    const claims = [{ bot: "pip", op: "c".repeat(16), run: runTag("r11"), at: NOW }];
    const fitted = fitNameRecord({ rev: 1, changes, declined: [], counts: [], claims });
    expect(utf8Length(JSON.stringify(fitted))).toBeLessThanOrEqual(MAX_RECORD_BYTES);
    expect(fitted.changes.length).toBeLessThan(MAX_RECORD_CHANGES);
    expect(fitted.changes.at(-1)).toEqual(changes.at(-1));
    expect(fitted.claims).toEqual(claims);
  });

  it("F-552: Undo is offered only for the latest change of a bot still called what it made it, not undone, within seven days, putting back no other bot's name", () => {
    const bots = [bot("pip", "Juniper"), bot("otto", "Otto")];
    expect(canUndoName(change(), [change()], bots, NOW)).toBe(true);
    expect(canUndoName(change(), [change()], [bot("pip", "Maple")], NOW)).toBe(false);
    expect(canUndoName(change({ undone: NOW }), [change()], bots, NOW)).toBe(false);
    const later = change({ run: runTag("run-2"), from: "Juniper", to: "Juniper" });
    expect(canUndoName(change(), [change(), later], bots, NOW)).toBe(false);
    expect(canUndoName(change(), [change()], bots, NOW + UNDO_WINDOW_MS + 1)).toBe(false);
    // A forged name before that another bot has, compared as names are.
    const otto = change({ from: "OTTO" });
    expect(canUndoName(otto, [otto], bots, NOW)).toBe(false);
  });
});

/** A gateway's answers for the engine: one bot file, the bot list and the shared record. */
function gateway(options: { prefs?: "ok" | "none"; file?: string } = {}) {
  const state = {
    /** The time every device reads. */
    now: NOW,
    bots: [bot("pip", "Pip"), bot("otto", "Otto")],
    file: options.file ?? "- **Name:** Juniper\n",
    record: undefined as unknown,
    updates: [] as string[],
    /** Runs before the next `users.prefs.set` compares: another device's write, say. */
    meddle: null as null | (() => void),
    /** Runs after the next `users.prefs.set` is stored, before its answer arrives. */
    afterSet: null as null | (() => void),
    /**
     * How the next `agents.update` ends: refused (nothing written), written with its answer lost,
     * or lost before it was written.
     */
    update: "ok" as "ok" | "refused" | "lost" | "dropped",
    /** The next `agents.update` arrives, says so, and waits for this before it lands. */
    hold: null as null | Promise<void>,
    onUpdate: null as null | (() => void),
    /** How the gateway stores a name: runs of space collapsed and trimmed, as both versions do. */
    store: (name: string) => name.replace(/\s+/g, " ").trim(),
    /** `users.prefs.set` answers with an error from now on. */
    prefsDown: false,
    /** Every `users.prefs.set` the gateway was sent. */
    sets: 0,
    /** From this `users.prefs.set` on, the store refuses writes. */
    downAt: null as number | null,
    /** Every `agents.files.get` the gateway was sent. */
    reads: 0,
    /** Runs as each `users.prefs.get` arrives, with how many came before it. */
    onGet: null as null | ((before: number) => void),
    gets: 0,
    /** The picture in the bot's config, which `config.get` answers with each time it is asked. */
    picture: [] as Array<string | null>,
    /** Every `agents.files.set` the gateway was sent. */
    fileSets: [] as string[],
    /** Bots the gateway lists past the 32 the app keeps: only a fresh reply shows them. */
    extra: [] as Bot[],
    /** A bot's own IDENTITY.md, by id (undefined: missing); any other reads `file`. */
    others: {} as Record<string, string | undefined>,
    /** `file` is missing: the gateway answers `missing: true`. */
    missing: false,
    /** How the next `agents.files.set` ends: refused, or written with its answer lost. */
    fileSet: "ok" as "ok" | "refused" | "lost",
    /** Runs as the next `agents.files.set` arrives, before it compares: another writer, say. */
    onFileSet: null as null | (() => void),
    /** Every `agents.files.set`'s parameters. */
    fileParams: [] as Array<Record<string, unknown>>,
    /** Every `config.patch`'s patch. */
    patches: [] as unknown[],
    /** Names saved in the settings, by bot, where they differ from the list (`unapplied`). */
    saved: {} as Record<string, string>,
    /** A patch is saved but not applied: the list keeps the name it had. */
    unapplied: false,
    /** The settings changed for another reason: their hash with it. */
    configRev: 0,
    /** Bots the settings don't hold an entry for. */
    implicit: [] as string[],
    /** Every method the gateway was sent, in order. */
    methods: [] as string[],
    /** The workspace the files are in: a save that expects another one is refused (2026.11.10). */
    workspace: "/w",
    /**
     * Runs between the gateway's compare of the hash and its write: a writer outside its queue
     * (a bot's own edit tool), which the pinned gateway can't hold off.
     */
    between: null as null | (() => void),
  };
  // Every bot reads the one file unless the test gives it its own (or none: `missing`).
  const fileOf = (id: string) =>
    Object.hasOwn(state.others, id) ? state.others[id] : state.missing ? undefined : state.file;
  const savedName = (b: Bot) => state.saved[b.id] ?? b.name;
  const configOf = () => ({
    agents: {
      entries: Object.fromEntries(
        state.bots
          .filter((b) => !state.implicit.includes(b.id))
          .map((b) => [
            b.id,
            {
              name: savedName(b),
              identity: {
                name: savedName(b),
                ...(b.id === "pip" && state.picture.length > 0 ? { avatar: state.picture[0] } : {}),
              },
            },
          ]),
      ),
    },
  });
  const configHash = () => runTag(`${JSON.stringify(configOf())}\n${state.configRev}`);
  const request = async (method: string, raw: unknown): Promise<unknown> => {
    const params = raw as Record<string, unknown>;
    state.methods.push(method);
    if (method === "agents.files.get") {
      state.reads += 1;
      const content = fileOf(String(params.agentId));
      return content === undefined
        ? { workspace: `${state.workspace}/${params.agentId}`, file: { missing: true } }
        : {
            workspace: `${state.workspace}/${params.agentId}`,
            file: { missing: false, content, hash: sha256Hex(utf8Bytes(content)) },
          };
    }
    if (method === "config.get") return { hash: configHash(), config: configOf() };
    if (method === "agents.files.set") {
      state.onFileSet?.();
      state.onFileSet = null;
      if (state.fileSet === "refused") throw new Error("refused");
      const id = String(params.agentId);
      const now = fileOf(id);
      // As both versions compare: the hash of the bytes now, or exclusive creation.
      const stale =
        (params.expectedWorkspace !== undefined &&
          params.expectedWorkspace !== `${state.workspace}/${id}`) ||
        (params.expectedMissing === true
          ? now !== undefined
          : now === undefined || sha256Hex(utf8Bytes(now)) !== params.expectedHash);
      if (stale)
        throw Object.assign(new Error(`agent file "IDENTITY.md" changed since it was read`), {
          details: { type: "agent_file_conflict" },
        });
      state.between?.();
      state.between = null;
      state.fileSets.push(String(params.content));
      state.fileParams.push(params);
      if (Object.hasOwn(state.others, id)) state.others[id] = String(params.content);
      else {
        state.file = String(params.content);
        state.missing = false;
      }
      if (state.fileSet === "lost") throw new Error("no answer");
      return { ok: true };
    }
    if (method === "config.patch") {
      state.onUpdate?.();
      state.onUpdate = null;
      const hold = state.hold;
      state.hold = null;
      if (hold) await hold;
      if (state.update === "refused") throw new Error("refused");
      if (state.update === "dropped") throw new Error("no answer");
      if (params.baseHash !== configHash()) throw new Error("config changed since last load");
      const patch = JSON.parse(String(params.raw)) as {
        agents: { entries: Record<string, { name: string; identity: { name: string } }> };
      };
      state.patches.push(patch);
      for (const [id, entry] of Object.entries(patch.agents.entries)) {
        const name = state.store(entry.name);
        state.updates.push(name);
        state.saved[id] = name;
        if (!state.unapplied)
          state.bots = state.bots.map((b) => (b.id === id ? { ...b, name } : b));
      }
      if (state.update === "lost") throw new Error("no answer");
      return { ok: true };
    }
    if (options.prefs === "none") return { status: "no_durable_identity" };
    if (method === "users.prefs.get") {
      state.onGet?.(state.gets);
      state.gets += 1;
      return {
        status: "ok",
        entries: state.record === undefined ? {} : { [NAME_RECORD_KEY]: state.record },
      };
    }
    if (method === "users.prefs.set") {
      state.sets += 1;
      if (state.downAt !== null && state.sets >= state.downAt) state.prefsDown = true;
      if (state.prefsDown) return { status: "error" };
      state.meddle?.();
      state.meddle = null;
      const expected = (params.expectedEntries as Record<string, unknown>)[NAME_RECORD_KEY];
      if (JSON.stringify(expected ?? null) !== JSON.stringify(state.record ?? null))
        return { status: "conflict" };
      state.record = (params.entries as Record<string, unknown>)[NAME_RECORD_KEY];
      state.afterSet?.();
      state.afterSet = null;
      return { status: "ok" };
    }
    throw new Error(`unexpected ${method}`);
  };
  /** The record as stored, read as a device reads it. */
  const kept = () => parseNameRecord(state.record, state.now);
  return { state, request, kept };
}

/** One device's engine on that gateway. */
function device(
  gw: ReturnType<typeof gateway>,
  options: {
    admin?: boolean;
    steps?: RunStepFacts[] | null;
    steered?: boolean;
    claim?: () => Promise<void>;
    stamp?: () => GatewayStamp;
    generation?: () => string;
    /** The bot list as last read: it changes only when the engine reads it again. */
    cached?: boolean;
    /** Whether the task's history could be read at the run's end. */
    history?: boolean;
    /** Whether the run's message was stored as the owner's (default: it was). */
    owner?: boolean;
    /**
     * The name the run found in IDENTITY.md: by default the bot's name when its end is checked, as
     * a read when the run started would have found it; null for no start read at all.
     */
    start?: string | null;
    /** The gateway takes `expectedWorkspace` (OpenClaw 2026.11.10 and later). */
    expectedWorkspace?: boolean;
    /** The bot's folder as the task has it from the gateway (default: not known). */
    workspaceRoot?: string | null;
  } = {},
) {
  let lines: NameLine[] = [];
  let listed = gw.state.bots;
  /** File reads held now. */
  let slots = 0;
  const published: NameLine[][] = [];
  let shown: { changes: NameRecordChange[] } | null = null;
  const ctx: BotNamesContext = {
    request: gw.request,
    bots: () => (options.cached ? listed : gw.state.bots),
    canRename: () => options.admin ?? true,
    stamp: options.stamp ?? (() => STAMP),
    generation: options.generation ?? (() => "1:1"),
    sameGateway: async () => {},
    storage: memoryStorage(),
    takeRead: () => {
      slots += 1;
      let held = true;
      return () => {
        if (held) slots -= 1;
        held = false;
      };
    },
    refreshBots: async () => {
      listed = gw.state.bots;
      return [...gw.state.bots, ...gw.state.extra];
    },
    readHistory: async () => options.history ?? true,
    runFacts: () => ({
      // By default the run's own edit writes the file as it now is.
      steps:
        options.steps === undefined
          ? [
              {
                toolName: "edit",
                args: JSON.stringify({
                  path: "IDENTITY.md",
                  edits: [{ oldText: "- **Name:** Pip", newText: gw.state.file }],
                }),
                ok: true,
              },
            ]
          : options.steps,
      steered: options.steered ?? false,
      owner: options.owner ?? true,
      workspaceRoot: options.workspaceRoot ?? null,
    }),
    missingScope: () => false,
    certainRefusal: (error) => error instanceof Error && error.message === "refused",
    expectedWorkspace: () => options.expectedWorkspace ?? false,
    now: () => gw.state.now,
    waitToClaim: options.claim ?? (async () => {}),
    publishLines: (each) => {
      lines = each;
      published.push(each);
    },
    publishRecord: (each) => (shown = each),
    log: () => {},
  };
  const engine = new BotNames(ctx);
  // Each run's start as a read when it started found it, unless the test reads it itself.
  const afterRun = engine.afterRun.bind(engine);
  engine.afterRun = async (botId: string, sessionKey: string, runId?: string) => {
    const starts = engine["starts"] as Map<string, { botId: string; name: string | null }>;
    if (runId !== undefined && options.start !== null && !starts.has(runId))
      starts.set(runId, {
        botId,
        name: options.start ?? gw.state.bots.find((each) => each.id === botId)?.name ?? null,
      });
    return afterRun(botId, sessionKey, runId);
  };
  const line = (id = "pip") => lines.find((each) => each.botId === id);
  return {
    engine,
    ctx,
    lines: () => lines,
    line,
    published,
    record: () => shown,
    slots: () => slots,
  };
}

/** Whether a device shows a line for the bot's current name with an Undo that can work. */
const undoable = (d: ReturnType<typeof device>, gw: ReturnType<typeof gateway>) => {
  const line = d.line();
  const changes = d.record()?.changes ?? [];
  const entry = changes.find((each) => each.run === line?.run);
  return (
    line?.status === "renamed" &&
    line.to === gw.state.bots[0]!.name &&
    !!entry &&
    entry.from === line.from &&
    canUndoName(entry, changes, gw.state.bots, gw.state.now)
  );
};

describe("F-552: a bot that takes a name is renamed, with Undo", () => {
  it("F-552: the person's ask is renamed at once, recorded with the name before, counted once confirmed, and the line says so", async () => {
    const gw = gateway();
    const me = device(gw);
    me.engine.sent(KEY, "run-1", "call yourself Juniper");
    await me.engine.afterRun("pip", KEY, "run-1");
    expect(gw.state.updates).toEqual(["Juniper"]);
    expect(me.line()).toMatchObject({ from: "Pip", to: "Juniper", whose: "person" });
    expect(me.line()!.status).toBe("renamed");
    const kept = gw.kept();
    expect(kept.changes).toEqual([change({ at: NOW, done: NOW })]);
    expect(kept.counts).toEqual([{ bot: "pip", day: dayOf(NOW), n: 1 }]);
    expect(kept.claims).toEqual([]);
  });

  it("F-552: a run this device didn't send waits before it applies, and is the bot's own doing", async () => {
    const gw = gateway();
    let waited = false;
    const other = device(gw, {
      claim: async () => {
        waited = true;
      },
    });
    await other.engine.afterRun("pip", KEY, "run-1");
    expect(waited).toBe(true);
    expect(other.line()).toMatchObject({ whose: "bot", status: "renamed" });
  });

  it("F-552: with two devices open, the one that sent the run applies it, and the other shows the sender's line from the record", async () => {
    const gw = gateway();
    const sender = device(gw);
    const other = device(gw);
    sender.engine.sent(KEY, "run-1", "call yourself Juniper");
    await Promise.all([
      other.engine.afterRun("pip", KEY, "run-1"),
      sender.engine.afterRun("pip", KEY, "run-1"),
    ]);
    await other.engine.onPrefsChanged([NAME_RECORD_KEY]);
    expect(gw.state.updates).toEqual(["Juniper"]);
    expect(other.line()).toMatchObject({ status: "renamed", whose: "person" });
    expect(undoable(other, gw)).toBe(true);
  });

  it("F-552: two devices that didn't send the run both try to claim it from the same record: one renames, both show it as the bot's own", async () => {
    const gw = gateway();
    const a = device(gw);
    const b = device(gw);
    await Promise.all([
      a.engine.afterRun("pip", KEY, "run-1"),
      b.engine.afterRun("pip", KEY, "run-1"),
    ]);
    for (const each of [a, b]) await each.engine.onPrefsChanged([NAME_RECORD_KEY]);
    expect(gw.state.updates).toEqual(["Juniper"]);
    for (const each of [a, b]) {
      expect(each.line()).toMatchObject({ to: "Juniper", status: "renamed", whose: "bot" });
      expect(undoable(each, gw)).toBe(true);
    }
  });

  it("F-552: while another writer's claim on the bot stands, nothing is renamed and nothing is shown", async () => {
    const gw = gateway();
    gw.state.record = record({
      changes: [change({ at: NOW, whose: "bot" })],
      claims: [{ bot: "pip", op: "e".repeat(16), run: runTag("run-1"), at: NOW - 1_000 }],
    });
    const a = device(gw);
    await a.engine.afterRun("pip", KEY, "run-1");
    expect(gw.state.updates).toEqual([]);
    expect(a.lines()).toEqual([]);
  });

  it("F-552: a rename the gateway refused takes its entry and claim back and counts nothing; one whose answer was lost keeps both until the claim expires, then the bot's name settles it", async () => {
    const refused = gateway();
    refused.state.update = "refused";
    const r = device(refused);
    await r.engine.afterRun("pip", KEY, "run-1");
    expect(r.line()).toMatchObject({ status: "failed" });
    expect(refused.kept()).toMatchObject({ changes: [], counts: [], claims: [] });

    // Its answer lost, but the bot list shows the name: confirmed, counted, the claim let go.
    const lost = gateway();
    lost.state.update = "lost";
    const l = device(lost);
    await l.engine.afterRun("pip", KEY, "run-1");
    expect(l.line()).toMatchObject({ status: "renamed" });
    expect(lost.kept()).toMatchObject({
      counts: [{ bot: "pip", day: dayOf(NOW), n: 1 }],
      claims: [],
    });
    expect(lost.kept().changes[0]!.done).toBe(NOW);

    // Lost before it landed: the entry and the claim stay, nothing is counted, and once the claim
    // expires the bot's name settles it: taken back.
    const dropped = gateway();
    dropped.state.update = "dropped";
    const d = device(dropped);
    await d.engine.afterRun("pip", KEY, "run-1");
    expect(d.line()).toMatchObject({ status: "failed" });
    expect(dropped.kept()).toMatchObject({ counts: [] });
    expect(dropped.kept().changes).toHaveLength(1);
    expect(dropped.kept().claims).toHaveLength(1);
    expect(settled(dropped.kept(), dropped.state.bots, NOW + 1_000).claims).toHaveLength(1);
    expect(settled(dropped.kept(), dropped.state.bots, NOW + CLAIM_EXPIRY_MS)).toMatchObject({
      changes: [],
      claims: [],
      counts: [],
    });
  });

  it("F-552: an abandoned claim whose rename never landed expires, is taken back, and doesn't keep the run from being applied", async () => {
    const gw = gateway();
    gw.state.record = record({
      changes: [change({ at: NOW - CLAIM_EXPIRY_MS - 1, whose: "bot" })],
      counts: [],
      claims: [
        {
          bot: "pip",
          op: "e".repeat(16),
          run: runTag("run-1"),
          at: NOW - CLAIM_EXPIRY_MS - 1,
        },
      ],
    });
    const me = device(gw);
    await me.engine.afterRun("pip", KEY, "run-1");
    expect(gw.state.updates).toEqual(["Juniper"]);
    const kept = gw.kept();
    expect(kept.changes).toHaveLength(1);
    expect(kept.changes[0]!.done).toBe(NOW);
    expect(kept.counts).toEqual([{ bot: "pip", day: dayOf(NOW), n: 1 }]);
    expect(kept.claims).toEqual([]);
  });

  it("F-552: a rename whose confirmation couldn't be saved counts nothing, stays listed with Undo while the bot has its name", async () => {
    const gw = gateway();
    const me = device(gw);
    // The claim is written; the next write, its confirmation, isn't.
    gw.state.downAt = 2;
    await me.engine.afterRun("pip", KEY, "run-1");
    expect(gw.state.bots[0]!.name).toBe("Juniper");
    const kept = gw.kept();
    expect(kept.changes[0]!.done).toBeUndefined();
    expect(kept.counts).toEqual([]);
    expect(shownChanges(kept.changes, gw.state.bots)).toHaveLength(1);
    expect(canUndoName(kept.changes[0]!, kept.changes, gw.state.bots, NOW)).toBe(true);
    gw.state.downAt = null;
    gw.state.prefsDown = false;
    await me.engine.undo("pip", runTag("run-1"), "Pip", STAMP);
    expect(gw.state.bots[0]!.name).toBe("Pip");
  });

  it("F-552: a record request is made only on the gateway and the connection the operation began on", async () => {
    for (const move of ["gateway", "reconnect"] as const) {
      const gw = gateway();
      let stamp = STAMP;
      let generation = 1;
      const me = device(gw, { stamp: () => stamp, generation: () => `1:${generation}` });
      gw.state.meddle = () => {
        // Another device wrote first, and this one has moved on before it retries.
        gw.state.record = record({ rev: 9 });
        if (move === "gateway") stamp = { gatewayId: "gw-b", target: 2 };
        // A reconnect to the same gateway: a new socket, the stamp unchanged.
        else generation += 1;
      };
      await me.engine.afterRun("pip", KEY, "run-1");
      expect(gw.state.sets, move).toBe(1);
      expect(gw.state.updates, move).toEqual([]);
    }
  });

  it("F-552: the connection changing as the claim's answer arrives: the claim is taken again on the new one before the rename leaves, and it is confirmed", async () => {
    const gw = gateway();
    let generation = 1;
    const setsOn: number[] = [];
    const me = device(gw, { generation: () => `1:${generation}` });
    const request = gw.request;
    me.engine["ctx"].request = (method, params) => {
      if (method === "users.prefs.set") setsOn.push(generation);
      return request(method, params);
    };
    gw.state.afterSet = () => (generation += 1);
    let sentOn: number | null = null;
    gw.state.onUpdate = () => (sentOn = generation);
    me.engine.sent(KEY, "run-1", "call yourself Juniper");
    await me.engine.afterRun("pip", KEY, "run-1");
    expect(gw.state.updates).toEqual(["Juniper"]);
    // The first claim on the old connection, the claim again and the confirmation on the new one.
    expect(setsOn).toEqual([1, 2, 2]);
    expect(sentOn).toBe(2);
    expect(gw.kept().changes[0]!.done).toBe(NOW);
    expect(gw.kept().claims).toEqual([]);
    expect(undoable(me, gw)).toBe(true);
  });

  it("F-552: two runs, one paused after its claim: the other renames nothing, and the last name has a true line with Undo on both devices", async () => {
    const gw = gateway();
    const a = device(gw);
    const b = device(gw);
    a.engine.sent(KEY, "run-1", "call yourself Juniper");
    b.engine.sent(KEY, "run-2", "call yourself Maple");
    const hold = deferred<void>();
    let arrived = false;
    gw.state.hold = hold.promise;
    gw.state.onUpdate = () => (arrived = true);
    const first = a.engine.afterRun("pip", KEY, "run-1");
    await until(() => arrived);
    gw.state.file = "- **Name:** Maple\n";
    await b.engine.afterRun("pip", KEY, "run-2");
    hold.resolve();
    await first;
    for (const each of [a, b]) await each.engine.onPrefsChanged([NAME_RECORD_KEY]);
    expect(gw.state.updates).toEqual(["Juniper"]);
    for (const each of [a, b]) {
      expect(each.line()).toMatchObject({ to: "Juniper", whose: "person", status: "renamed" });
      expect(undoable(each, gw)).toBe(true);
    }
    await b.engine.undo("pip", runTag("run-1"), "Pip", STAMP);
    expect(gw.state.bots[0]!.name).toBe("Pip");
  });

  it("F-552: an Undo paused at its outgoing update while another device renames: the rename waits out the claim, and every device says what the name is", async () => {
    const gw = gateway();
    const a = device(gw);
    const b = device(gw);
    a.engine.sent(KEY, "run-1", "call yourself Juniper");
    await a.engine.afterRun("pip", KEY, "run-1");
    const hold = deferred<void>();
    let arrived = false;
    gw.state.hold = hold.promise;
    gw.state.onUpdate = () => (arrived = true);
    const undo = a.engine.undo("pip", runTag("run-1"), "Pip", STAMP);
    await until(() => arrived);
    gw.state.file = "- **Name:** Maple\n";
    b.engine.sent(KEY, "run-2", "call yourself Maple");
    await b.engine.afterRun("pip", KEY, "run-2");
    hold.resolve();
    await undo;
    for (const each of [a, b]) await each.engine.onPrefsChanged([NAME_RECORD_KEY]);
    expect(gw.state.updates).toEqual(["Juniper", "Pip"]);
    for (const each of [a, b])
      expect(each.line()).toMatchObject({ run: runTag("run-1"), status: "undone", after: "Pip" });
    expect(gw.kept().changes[0]!.undone).toBe(NOW);
  });

  it("F-552: holding the claim, the bot is read again: renamed meanwhile by a writer outside Clawtrate, nothing is sent and the claim goes", async () => {
    const gw = gateway();
    const me = device(gw, { cached: true });
    // Renamed elsewhere as the claim is written: seen only by reading the bot list again.
    gw.state.afterSet = () => (gw.state.bots = [bot("pip", "Maple"), bot("otto", "Otto")]);
    await me.engine.afterRun("pip", KEY, "run-1");
    expect(gw.state.updates).toEqual([]);
    expect(gw.kept()).toMatchObject({ changes: [], claims: [], counts: [] });
    expect(me.lines()).toEqual([]);
  });

  it("F-552: holding the claim, Undo reads the bot again: renamed meanwhile, nothing is sent", async () => {
    const gw = gateway();
    const me = device(gw, { cached: true });
    await me.engine.afterRun("pip", KEY, "run-1");
    gw.state.afterSet = () => (gw.state.bots = [bot("pip", "Maple"), bot("otto", "Otto")]);
    await expect(me.engine.undo("pip", runTag("run-1"), "Pip", STAMP)).rejects.toThrow(
      "can no longer be undone",
    );
    expect(gw.state.updates).toEqual(["Juniper"]);
    expect(gw.kept().claims).toEqual([]);
  });

  it("F-552: a write that would drop a count for today isn't made: long ids, or more bots renamed today than the record keeps", async () => {
    for (const [what, counts] of [
      [
        "long ids",
        Array.from({ length: 24 }, (_, n) => ({
          bot: `${n}`.padEnd(128, "x"),
          day: dayOf(NOW),
          n: 1,
        })),
      ],
      [
        "many bots",
        Array.from({ length: 32 }, (_, n) => ({ bot: `other-${n}`, day: dayOf(NOW), n: 1 })),
      ],
    ] as const) {
      const gw = gateway();
      gw.state.record = record({ counts: [...counts] });
      const me = device(gw);
      await me.engine.afterRun("pip", KEY, "run-1");
      expect(me.line(), what).toMatchObject({ status: "not-done", reason: "full" });
      expect(gw.state.updates, what).toEqual([]);
      expect(gw.kept().counts, what).toEqual(counts);
    }
  });

  it("F-552: a confirmed rename keeps a later day's counts that a device past midnight wrote", async () => {
    const gw = gateway();
    const tomorrow = dayOf(NOW + 24 * 60 * 60 * 1000);
    gw.state.record = record({ counts: [{ bot: "otto", day: tomorrow, n: 3 }] });
    await device(gw).engine.afterRun("pip", KEY, "run-1");
    expect(gw.kept().counts).toEqual([
      { bot: "otto", day: tomorrow, n: 3 },
      { bot: "pip", day: dayOf(NOW), n: 1 },
    ]);
  });

  it("F-552: a confirmed rename keeps every bot's count for today and drops other days'", async () => {
    const gw = gateway();
    const others = Array.from({ length: 8 }, (_, n) => ({
      bot: `other-${n}`,
      day: dayOf(NOW),
      n: 1,
    }));
    gw.state.record = record({ counts: [{ bot: "old", day: "2026-01-01", n: 2 }, ...others] });
    await device(gw).engine.afterRun("pip", KEY, "run-1");
    expect(gw.kept().counts).toEqual([...others, { bot: "pip", day: dayOf(NOW), n: 1 }]);
  });

  it("F-552: not done, and said: no admin, a name another bot has, three confirmed renames today, no record, or a name before a rename couldn't set again", async () => {
    const noAdmin = device(gateway(), { admin: false });
    await noAdmin.engine.afterRun("pip", KEY, "run-1");
    expect(noAdmin.line()).toMatchObject({ status: "not-done", reason: "no-admin" });

    const taken = gateway({ file: "- Name: otto\n" });
    const t = device(taken);
    await t.engine.afterRun("pip", KEY, "run-1");
    expect(t.line()).toMatchObject({ status: "not-done", reason: "taken" });

    const busy = gateway();
    busy.state.record = record({
      changes: [1, 2, 3].map((n) =>
        change({ run: runTag(`old-${n}`), at: NOW - n * 1000, done: NOW - n * 1000 }),
      ),
    });
    const limited = device(busy);
    await limited.engine.afterRun("pip", KEY, "run-1");
    expect(limited.line()).toMatchObject({ status: "not-done", reason: "limit" });
    // Claims that never landed count for nothing.
    const unconfirmed = gateway();
    unconfirmed.state.record = record({
      changes: [1, 2, 3].map((n) => change({ run: runTag(`old-${n}`), at: NOW - n * 1000 })),
    });
    await device(unconfirmed).engine.afterRun("pip", KEY, "run-1");
    expect(unconfirmed.state.updates).toEqual(["Juniper"]);
    // The day's count outlasts the changes other bots' renames push out of the record.
    const evicted = gateway();
    evicted.state.record = record({ counts: [{ bot: "pip", day: dayOf(NOW), n: 3 }] });
    const e = device(evicted);
    await e.engine.afterRun("pip", KEY, "run-1");
    expect(e.line()).toMatchObject({ status: "not-done", reason: "limit" });

    const none = gateway({ prefs: "none" });
    const n = device(none);
    await n.engine.afterRun("pip", KEY, "run-1");
    expect(n.line()).toMatchObject({ status: "not-done", reason: "no-record" });

    const spaced = gateway();
    spaced.state.bots = [bot("pip", "Pip  the  First "), bot("otto", "Otto")];
    const s = device(spaced);
    await s.engine.afterRun("pip", KEY, "run-1");
    expect(s.line()).toMatchObject({ status: "not-done", reason: "no-record" });
    expect([taken, busy, evicted, none, spaced].flatMap((g) => g.state.updates)).toEqual([]);
  });

  it("F-552: Undo puts back the name it named, reads it back and marks the change undone, with no decline entry", async () => {
    const gw = gateway();
    const me = device(gw);
    await me.engine.afterRun("pip", KEY, "run-1");
    await me.engine.undo("pip", runTag("run-1"), "Pip", STAMP);
    expect(gw.state.updates).toEqual(["Juniper", "Pip"]);
    expect(me.line()).toMatchObject({ status: "undone", after: "Pip", error: null });
    const kept = gw.kept();
    expect(kept.changes[0]!.undone).toBe(NOW);
    // A decline entry would stop nothing: none is written.
    expect(kept.declined).toEqual([]);
    expect(kept.claims).toEqual([]);
    // Undo counts as no rename.
    expect(kept.counts).toEqual([{ bot: "pip", day: dayOf(NOW), n: 1 }]);
  });

  it("F-552: the line says the name is back only when the name read back is the one Undo put back", async () => {
    const gw = gateway();
    const me = device(gw);
    await me.engine.afterRun("pip", KEY, "run-1");
    gw.state.store = () => "Pip the Second";
    await me.engine.undo("pip", runTag("run-1"), "Pip", STAMP);
    expect(me.line()).toMatchObject({ status: "undone", after: "Pip the Second" });
    // Not marked undone, nothing declined: the change didn't come back as promised.
    expect(gw.kept().changes[0]!.undone).toBeUndefined();
    expect(gw.kept().declined).toEqual([]);
    expect(gw.kept().claims).toEqual([]);
  });

  it("F-552: Undo refuses a name changed again, another name than its button showed, a forged name before, one too old, and one another device undid", async () => {
    const renamedAgain = gateway();
    const a = device(renamedAgain);
    await a.engine.afterRun("pip", KEY, "run-1");
    renamedAgain.state.bots = [bot("pip", "Maple"), bot("otto", "Otto")];
    await expect(a.engine.undo("pip", runTag("run-1"), "Pip", STAMP)).rejects.toThrow(
      "can no longer be undone",
    );

    const otherName = gateway();
    const o = device(otherName);
    await o.engine.afterRun("pip", KEY, "run-1");
    await expect(o.engine.undo("pip", runTag("run-1"), "Mallory", STAMP)).rejects.toThrow(
      "now puts back Pip, not Mallory",
    );

    for (const from of [
      "Otto",
      "x".repeat(MAX_BOT_NAME_CHARS + 1),
      "Pip  the  First",
      "<b>x</b>\n",
    ]) {
      const forged = gateway();
      forged.state.bots = [bot("pip", "Juniper"), bot("otto", "Otto")];
      forged.state.record = record({ changes: [change({ from })] });
      await expect(
        device(forged).engine.undo("pip", runTag("run-1"), from, STAMP),
        from,
      ).rejects.toThrow("can no longer be undone");
      expect(forged.state.updates, from).toEqual([]);
    }

    const old = gateway();
    old.state.bots = [bot("pip", "Juniper")];
    old.state.record = record({ changes: [change({ at: NOW - UNDO_WINDOW_MS - 1 })] });
    await expect(device(old).engine.undo("pip", runTag("run-1"), "Pip", STAMP)).rejects.toThrow();

    const shared = gateway();
    const mine = device(shared);
    await mine.engine.afterRun("pip", KEY, "run-1");
    await device(shared).engine.undo("pip", runTag("run-1"), "Pip", STAMP);
    await mine.engine.onPrefsChanged([NAME_RECORD_KEY]);
    expect(mine.line()).toMatchObject({ status: "undone", after: "Pip" });
    await expect(mine.engine.undo("pip", runTag("run-1"), "Pip", STAMP)).rejects.toThrow();
    // The name the button didn't show is never sent.
    expect(otherName.state.updates).toEqual(["Juniper"]);
    for (const each of [renamedAgain, otherName, old])
      expect(each.state.updates.filter((name) => name === "Pip")).toEqual([]);
    expect(shared.state.updates).toEqual(["Juniper", "Pip"]);
  });

  it("F-552: the device that applied a rename keeps its own copy, and its Undo prefers it to a record another device replaced", async () => {
    const gw = gateway();
    const me = device(gw);
    await me.engine.afterRun("pip", KEY, "run-1");
    // Another of the person's devices rewrites the entry with another name before, a valid one.
    gw.state.record = record({ rev: 5, changes: [change({ from: "Mallory", done: NOW })] });
    const observer = device(gw);
    await Promise.all([me, observer].map((each) => each.engine.onPrefsChanged([NAME_RECORD_KEY])));
    // Each says truthfully what its Undo would set.
    expect(me.record()!.changes[0]!.from).toBe("Pip");
    expect(observer.record()!.changes[0]!.from).toBe("Mallory");
    await me.engine.undo("pip", runTag("run-1"), "Pip", STAMP);
    expect(gw.state.updates).toEqual(["Juniper", "Pip"]);
  });

  it("F-552: a read-only sender while a follower applies: the sender's refusal is replaced by the follower's line, as the bot's own, without Undo there", async () => {
    const gw = gateway();
    const sender = device(gw, { admin: false });
    const followers = [device(gw), device(gw)];
    sender.engine.sent(KEY, "run-1", "call yourself Juniper");
    await sender.engine.afterRun("pip", KEY, "run-1");
    expect(sender.line()).toMatchObject({ status: "not-done", reason: "no-admin" });
    await Promise.all(followers.map((each) => each.engine.afterRun("pip", KEY, "run-1")));
    for (const each of [sender, ...followers]) await each.engine.onPrefsChanged([NAME_RECORD_KEY]);
    expect(gw.state.updates).toEqual(["Juniper"]);
    for (const each of [sender, ...followers])
      expect(each.line()).toMatchObject({ to: "Juniper", status: "renamed", whose: "bot" });
    // Undo works only where the connection may change bots.
    await expect(sender.engine.undo("pip", runTag("run-1"), "Pip", STAMP)).rejects.toThrow(
      "needs admin",
    );
    expect(undoable(followers[0]!, gw)).toBe(true);
  });

  it("F-552: a slow sender and a late observer still get the line once the bot has its new name", async () => {
    const gw = gateway();
    const sender = device(gw);
    const follower = device(gw);
    const late = device(gw);
    sender.engine.sent(KEY, "run-1", "call yourself Juniper");
    // The follower's wait ran out before the sender read the file.
    await follower.engine.afterRun("pip", KEY, "run-1");
    await sender.engine.loadRecord();
    await sender.engine.afterRun("pip", KEY, "run-1");
    await late.engine.loadRecord();
    await late.engine.afterRun("pip", KEY, "run-1");
    expect(gw.state.updates).toEqual(["Juniper"]);
    for (const each of [sender, follower, late]) {
      expect(each.line()).toMatchObject({ to: "Juniper", status: "renamed", whose: "bot" });
      expect(undoable(each, gw)).toBe(true);
    }
  });

  it("F-552: a line this device set after the record's latest change stays: a later refusal isn't replaced by an older rename", async () => {
    const gw = gateway();
    const a = device(gw);
    await a.engine.afterRun("pip", KEY, "run-1");
    // Later, Pip writes Otto's name: refused here.
    gw.state.now += 60_000;
    gw.state.file = "- **Name:** Otto\n";
    await a.engine.afterRun("pip", KEY, "run-2");
    expect(a.line()).toMatchObject({ run: runTag("run-2"), reason: "taken" });
    await a.engine.onPrefsChanged([NAME_RECORD_KEY]);
    a.engine.onBots(gw.state.bots);
    expect(a.line()).toMatchObject({ run: runTag("run-2"), reason: "taken" });
  });

  it("F-552: a refusal for a change another device later undid is replaced by the undone line", async () => {
    const gw = gateway();
    const sender = device(gw, { admin: false });
    sender.engine.sent(KEY, "run-1", "call yourself Juniper");
    await sender.engine.afterRun("pip", KEY, "run-1");
    const follower = device(gw);
    await follower.engine.afterRun("pip", KEY, "run-1");
    await follower.engine.undo("pip", runTag("run-1"), "Pip", STAMP);
    await sender.engine.onPrefsChanged([NAME_RECORD_KEY]);
    expect(sender.line()).toMatchObject({ status: "undone", after: "Pip" });
  });

  it("F-552: after a restart the line comes back with the record, as well as the settings; one closed here stays closed", async () => {
    const gw = gateway();
    const before = device(gw);
    before.engine.sent(KEY, "run-1", "call yourself Juniper");
    await before.engine.afterRun("pip", KEY, "run-1");
    const restarted = device(gw);
    await restarted.engine.loadRecord();
    expect(restarted.line()).toMatchObject({ to: "Juniper", whose: "person", status: "renamed" });
    expect(restarted.record()!.changes).toHaveLength(1);
    expect(undoable(restarted, gw)).toBe(true);
    restarted.engine.dismiss("pip", runTag("run-1"), STAMP);
    await restarted.engine.onPrefsChanged([NAME_RECORD_KEY]);
    restarted.engine.onBots(gw.state.bots);
    expect(restarted.lines()).toEqual([]);
  });

  it("F-552: after a restart, a later claim still under way doesn't hide the line of the rename before it; once it lands, its line replaces that one", async () => {
    const gw = gateway();
    gw.state.bots = [bot("pip", "Juniper"), bot("otto", "Otto")];
    const maple = change({ run: runTag("run-2"), from: "Juniper", to: "Maple", at: NOW - 500 });
    gw.state.record = record({
      changes: [change({ done: NOW - 900 }), { ...maple, whose: "bot" }],
      claims: [{ bot: "pip", op: runTag("op-2"), run: maple.run, at: NOW - 500 }],
    });
    const restarted = device(gw);
    await restarted.engine.loadRecord();
    expect(restarted.line()).toMatchObject({ from: "Pip", to: "Juniper", status: "renamed" });
    // The list showing Maple doesn't confirm it while its claim stands; its holder marking it
    // done does, and its line replaces Juniper's.
    gw.state.bots = [bot("pip", "Maple"), bot("otto", "Otto")];
    restarted.engine.onBots(gw.state.bots);
    expect(restarted.line()).toMatchObject({ from: "Pip", to: "Juniper" });
    gw.state.record = record({
      rev: 2,
      changes: [change({ done: NOW - 900 }), { ...maple, whose: "bot", done: NOW }],
    });
    await restarted.engine.onPrefsChanged([NAME_RECORD_KEY]);
    expect(restarted.line()).toMatchObject({ from: "Juniper", to: "Maple", whose: "bot" });
  });

  it("F-552: a rename whose claim still stands isn't confirmed from the bot list kept on the device: no line, not listed, no Undo", async () => {
    const gw = gateway();
    // The device last read Juniper; the gateway's rename never landed and it lists Pip.
    gw.state.bots = [bot("pip", "Juniper"), bot("otto", "Otto")];
    const other = device(gw, { cached: true });
    gw.state.bots = [bot("pip", "Pip"), bot("otto", "Otto")];
    gw.state.record = record({
      changes: [change({ at: NOW - 500 })],
      claims: [{ bot: "pip", op: runTag("op-1"), run: runTag("run-1"), at: NOW - 500 }],
    });
    await other.engine.loadRecord();
    expect(other.line()).toBeUndefined();
    expect(other.record()?.changes).toEqual([]);
    expect(gw.state.sets).toBe(0);
  });

  it("F-552: after Undo, the file picked up again with no write of a run's changes nothing; a fresh request for the same name is applied, with its line", async () => {
    const gw = gateway();
    const me = device(gw);
    me.engine.sent(KEY, "run-1", "call yourself Juniper");
    await me.engine.afterRun("pip", KEY, "run-1");
    await me.engine.undo("pip", runTag("run-1"), "Pip", STAMP);
    // The file as it was, put back by another writer and picked up again by a run that wrote
    // nothing: nothing done or said.
    gw.state.file = "- **Name:** Juniper\n";
    const quiet = device(gw, { steps: [] });
    await quiet.engine.afterRun("pip", KEY, "run-2");
    expect(gw.state.updates).toEqual(["Juniper", "Pip"]);
    // The undone name isn't offered: the device shows the record's Undo, as any device does.
    expect(quiet.lines().map((each) => each.status)).toEqual(["undone"]);
    // The person asks again: a fresh edit, applied, with its line.
    gw.state.file = "- **Name:** Juniper\n";
    me.engine.sent(KEY, "run-3", "Juniper after all, please");
    await me.engine.afterRun("pip", KEY, "run-3");
    expect(gw.state.updates).toEqual(["Juniper", "Pip", "Juniper"]);
    expect(me.line()).toMatchObject({ run: runTag("run-3"), whose: "person", status: "renamed" });
  });

  it("F-552: an Undo whose record couldn't be kept says so, and is recorded before this device's next rename", async () => {
    const gw = gateway();
    const me = device(gw);
    await me.engine.afterRun("pip", KEY, "run-1");
    // Undo's claim is written; the write that marks it undone and declines the edit isn't.
    gw.state.downAt = gw.state.sets + 2;
    await me.engine.undo("pip", runTag("run-1"), "Pip", STAMP);
    expect(me.line()).toMatchObject({ status: "undone", after: "Pip" });
    expect(me.line()!.error).toMatch(/couldn't save this Undo/);
    gw.state.prefsDown = false;
    gw.state.downAt = null;
    // The next rename here records the Undo first.
    gw.state.file = "- **Name:** Maple\n";
    await me.engine.afterRun("pip", KEY, "run-3");
    expect(gw.state.updates).toEqual(["Juniper", "Pip", "Maple"]);
    expect(gw.kept().changes.find((each) => each.run === runTag("run-1"))!.undone).toBe(NOW);
  });

  it("F-552: the line's forms through the engine: a read of the bot's own file first; and no write of the run's, or history unread, changes nothing", async () => {
    const read = gateway();
    const r = device(read, { steps: [READ_OWN, EDIT_OWN] });
    r.engine.sent(KEY, "run-1", "call yourself Juniper");
    await r.engine.afterRun("pip", KEY, "run-1");
    expect(r.line()).toMatchObject({ whose: "bot", source: "file" });

    // No write of the name among the run's steps: not shown to be this run's change, so nothing.
    const none = gateway();
    const n = device(none, { steps: [] });
    n.engine.sent(KEY, "run-1", "call yourself Juniper");
    await n.engine.afterRun("pip", KEY, "run-1");
    // Nothing renamed: the one line offers the name the file gives (never silent).
    expect(n.lines().map((each) => each.status)).toEqual(["found"]);
    expect(none.state.updates).toEqual([]);

    const steered = gateway();
    const s = device(steered, { steered: true });
    s.engine.sent(KEY, "run-1", "call yourself Juniper");
    await s.engine.afterRun("pip", KEY, "run-1");
    expect(s.line()).toMatchObject({ whose: "bot" });

    // No read of the file as the run started (no read free, the task opened mid-run): nothing.
    const unstarted = gateway();
    const v = device(unstarted, { start: null });
    v.engine.sent(KEY, "run-1", "call yourself Juniper");
    await v.engine.afterRun("pip", KEY, "run-1");
    expect(v.lines().map((each) => each.status)).toEqual(["found"]);
    expect(unstarted.state.updates).toEqual([]);

    // History unread at the run's end: who sent the run isn't known, so nothing is done.
    const unread = gateway();
    const u = device(unread, { history: false });
    u.engine.sent(KEY, "run-1", "call yourself Juniper");
    await u.engine.afterRun("pip", KEY, "run-1");
    expect(u.lines().map((each) => each.status)).toEqual(["found"]);
    expect(unread.state.updates).toEqual([]);

    const files = gateway();
    const f = device(files);
    f.engine.sent(KEY, "run-1", "call yourself Juniper", true);
    await f.engine.afterRun("pip", KEY, "run-1");
    expect(f.line()).toMatchObject({ whose: "bot", source: "attachment" });
  });

  it("F-552: the file read's slot goes once the read settles, not after the wait and the rename", async () => {
    const gw = gateway();
    let during = -1;
    const other = device(gw, { claim: async () => void (during = other.slots()) });
    await other.engine.afterRun("pip", KEY, "run-1");
    expect(during).toBe(0);
    expect(gw.state.updates).toEqual(["Juniper"]);
  });

  it("F-552: a bot renamed during the wait before the claim keeps that name: nothing is sent", async () => {
    const gw = gateway();
    const other = device(gw, {
      claim: async () => void (gw.state.bots = [bot("pip", "Maple"), bot("otto", "Otto")]),
    });
    await other.engine.afterRun("pip", KEY, "run-1");
    expect(gw.state.updates).toEqual([]);
    expect(gw.kept()).toMatchObject({ changes: [], claims: [] });
  });

  it("F-552: an Undo whose answer was lost reads the name back: back if the gateway lists it, said as it is if not", async () => {
    const landed = gateway();
    const a = device(landed);
    await a.engine.afterRun("pip", KEY, "run-1");
    landed.state.update = "lost";
    await a.engine.undo("pip", runTag("run-1"), "Pip", STAMP);
    expect(a.line()).toMatchObject({ status: "undone", after: "Pip", error: null });
    expect(landed.kept().changes[0]!.undone).toBe(NOW);

    const lost = gateway();
    const b = device(lost);
    await b.engine.afterRun("pip", KEY, "run-1");
    lost.state.update = "dropped";
    await b.engine.undo("pip", runTag("run-1"), "Pip", STAMP);
    // Still the name the change gave: Undo stays offered, and says it didn't land.
    expect(b.line()).toMatchObject({ status: "renamed", to: "Juniper" });
    expect(b.line()!.error).toContain("still lists");
    expect(undoable(b, lost)).toBe(true);
    expect(lost.kept().changes[0]!.undone).toBeUndefined();
    expect(lost.kept().claims).toEqual([]);

    // The bot list can't be read again, or not on the connection Undo was sent on (it changed
    // before the read, or during it): nothing is confirmed, nothing declined, and the claim stays
    // for the record to settle by the name listed.
    for (const how of ["refused", "reconnected before", "reconnected during"] as const) {
      const unread = gateway();
      let generation = "1:1";
      const c = device(unread, { generation: () => generation });
      await c.engine.afterRun("pip", KEY, "run-1");
      unread.state.update = "lost";
      const listed = c.ctx.refreshBots;
      unread.state.onUpdate = () => {
        if (how === "reconnected before") generation = "2:1";
        // The client's read returns, applying nothing, when its connection changed meanwhile.
        else
          c.ctx.refreshBots = async () => {
            if (how === "refused") throw new Error("no answer");
            generation = "2:1";
            return null;
          };
      };
      await c.engine.undo("pip", runTag("run-1"), "Pip", STAMP);
      // Not known to have landed: the line keeps its Undo, and says so.
      expect(c.line()).toMatchObject({ status: "renamed", to: "Juniper" });
      expect(c.line()!.error).toContain("isn't confirmed");
      expect(unread.kept().declined).toEqual([]);
      expect(unread.kept().claims).toHaveLength(1);
      // The record confirms the Undo later: its line replaces the one this device couldn't confirm.
      c.ctx.refreshBots = listed;
      const kept = unread.kept();
      unread.state.record = {
        ...kept,
        changes: kept.changes.map((each) => ({ ...each, undone: NOW })),
        claims: [],
      };
      await c.engine.onPrefsChanged([NAME_RECORD_KEY]);
      expect(c.line()).toMatchObject({ status: "undone", after: "Pip", error: null });
    }
  });

  it("F-552: an Undo this device couldn't record is kept and written after a reconnect to the same gateway", async () => {
    const gw = gateway();
    let stamp = STAMP;
    const me = device(gw, { stamp: () => stamp });
    await me.engine.afterRun("pip", KEY, "run-1");
    // Undo's claim is written; the write that declines the edit isn't.
    gw.state.downAt = gw.state.sets + 2;
    await me.engine.undo("pip", runTag("run-1"), "Pip", stamp);
    // Connected again to the same gateway: the host's target is new.
    stamp = { gatewayId: "gw-a", target: 2 };
    me.engine.reset();
    // Another device cleared the record meanwhile: only this device's copy holds the decline.
    gw.state.record = undefined;
    gw.state.prefsDown = false;
    gw.state.downAt = null;
    // The next rename on that gateway writes it first.
    gw.state.file = "- **Name:** Maple\n";
    await me.engine.afterRun("pip", KEY, "run-3");
    expect(gw.state.updates).toEqual(["Juniper", "Pip", "Maple"]);
    // Written on that gateway's record, under the new target: nothing is left pending here.
    expect(me.engine["unrecorded"].size).toBe(0);
  });

  it("F-552: an Undo this device couldn't record is written with the next rename: its change marked undone, then let go", async () => {
    const gw = gateway();
    gw.state.record = record({
      changes: [change({ bot: "otto", from: "Otto", to: "Maple", run: runTag("r0"), done: NOW })],
    });
    const me = device(gw);
    const pending = me.engine["unrecorded"];
    pending.set("gw-a\notto", {
      stamp: STAMP,
      botId: "otto",
      name: "Maple",
      run: runTag("r0"),
      file: FILE_TAG,
      op: runTag("o0"),
    });
    await me.engine.afterRun("pip", KEY, "run-1");
    expect(gw.kept().changes.find((each) => each.run === runTag("r0"))!.undone).toBe(NOW);
    expect(gw.kept().declined).toEqual([]);
    expect(pending.size).toBe(0);
  });

  it("F-552: one Undo recorded doesn't clear a later Undo of the same bot still waiting to be", async () => {
    const gw = gateway();
    const me = device(gw);
    const pending = me.engine["unrecorded"];
    const entry = (name: string, op: string) => ({
      stamp: STAMP,
      botId: "otto",
      name,
      run: runTag(name),
      file: FILE_TAG,
      op: runTag(op),
    });
    pending.set("gw-a\notto", entry("Maple", "a"));
    // A later Undo of Otto takes the key while the first decline's write is answered.
    gw.state.afterSet = () => pending.set("gw-a\notto", entry("Thistle", "b"));
    await me.engine.afterRun("pip", KEY, "run-1");
    expect([...pending.values()].map((each) => each.name)).toEqual(["Thistle"]);
  });

  it("F-552: a rename that would push out a count of the day before or a later day, which a device on the other side of midnight counts on, isn't made", async () => {
    for (const offset of [24, -24]) {
      const gw = gateway();
      const day = dayOf(NOW + offset * 60 * 60 * 1000);
      const counts = Array.from({ length: MAX_RECORD_COUNTS }, (_, n) => ({
        bot: `bot-${n}`,
        day,
        n: 3,
      }));
      gw.state.record = record({ counts });
      const me = device(gw);
      await me.engine.afterRun("pip", KEY, "run-1");
      expect(gw.state.updates).toEqual([]);
      expect(me.line()).toMatchObject({ status: "not-done", reason: "full" });
      expect(gw.kept().counts).toEqual(counts);
    }
  });

  it("F-552: a claim too old to outlast the rename's request sends nothing; it is taken again first", async () => {
    for (const what of ["rename", "undo"] as const) {
      const gw = gateway();
      const me = device(gw);
      if (what === "undo") await me.engine.afterRun("pip", KEY, "run-1");
      let claimAt: number | undefined;
      gw.state.onUpdate = () => (claimAt = gw.kept().claims[0]?.at);
      // Time passes between the claim and the send.
      gw.state.afterSet = () => (gw.state.now += CLAIM_SEND_MS);
      if (what === "rename") await me.engine.afterRun("pip", KEY, "run-1");
      else await me.engine.undo("pip", runTag("run-1"), "Pip", STAMP);
      expect(claimAt).toBe(NOW + CLAIM_SEND_MS);
      expect(gw.state.updates).toEqual(what === "rename" ? ["Juniper"] : ["Juniper", "Pip"]);
    }
  });

  it("F-552: a rename whose entry another device settled away while it was sent is recorded again once it lands", async () => {
    const gw = gateway();
    const me = device(gw);
    // Another device took the claim for abandoned and took its entry back.
    gw.state.onUpdate = () =>
      (gw.state.record = { ...gw.kept(), changes: [], claims: [] } as unknown);
    await me.engine.afterRun("pip", KEY, "run-1");
    expect(gw.state.updates).toEqual(["Juniper"]);
    expect(gw.kept().changes).toEqual([change({ at: NOW, done: NOW, whose: "bot" })]);
    expect(gw.kept().counts).toEqual([{ bot: "pip", day: dayOf(NOW), n: 1 }]);
    expect(gw.kept().claims).toEqual([]);
  });

  it("F-552: a device past midnight keeps the counts of a device still before it", async () => {
    const gw = gateway();
    // The device before midnight has renamed Pip three times today.
    gw.state.record = record({ counts: [{ bot: "pip", day: dayOf(NOW), n: 3 }] });
    // The device past midnight renames Otto.
    gw.state.now = NOW + 24 * 60 * 60 * 1000;
    await device(gw).engine.afterRun("otto", KEY, "run-1");
    expect(gw.state.updates).toEqual(["Juniper"]);
    expect(gw.kept().counts).toContainEqual({ bot: "pip", day: dayOf(NOW), n: 3 });
    // Back on the earlier day, Pip's fourth rename is refused.
    gw.state.now = NOW;
    gw.state.file = "- **Name:** Maple\n";
    const before = device(gw);
    await before.engine.afterRun("pip", KEY, "run-2");
    expect(gw.state.updates).toEqual(["Juniper"]);
    expect(before.line()).toMatchObject({ status: "not-done", reason: "limit" });
  });

  it("F-552: room for a rename counts the renames still under way: with one place left, a second claim isn't made", async () => {
    const gw = gateway();
    const yesterday = dayOf(NOW - 24 * 60 * 60 * 1000);
    const counts = Array.from({ length: MAX_RECORD_COUNTS - 1 }, (_, n) => ({
      bot: `bot-${n}`,
      day: yesterday,
      n: 1,
    }));
    gw.state.record = record({ counts });
    // Pip's rename holds its claim, paused at its update.
    const held = deferred<void>();
    gw.state.hold = held.promise;
    const first = device(gw);
    const pip = first.engine.afterRun("pip", KEY, "run-1");
    await until(() => gw.kept().claims.length === 1);
    // Another device's rename of Otto meanwhile: no place is left once Pip's is counted.
    gw.state.file = "- **Name:** Maple\n";
    const second = device(gw);
    await second.engine.afterRun("otto", KEY, "run-2");
    expect(second.line()).toBeUndefined();
    expect(second.lines()).toEqual([
      expect.objectContaining({ botId: "otto", status: "not-done", reason: "full" }),
    ]);
    held.resolve();
    await pip;
    expect(gw.state.updates).toEqual(["Juniper"]);
    expect(gw.kept().counts).toHaveLength(MAX_RECORD_COUNTS);
    expect(gw.kept().counts).toContainEqual({ bot: "pip", day: dayOf(NOW), n: 1 });
  });

  it("F-552: a rename whose connection changed after its update is neither read back nor confirmed on the new one", async () => {
    const gw = gateway();
    let generation = "1:1";
    const me = device(gw, { generation: () => generation });
    // Connected again just after the update was sent; the bot list isn't read on the new socket.
    let reads = 0;
    gw.state.onUpdate = () => {
      generation = "2:1";
      const refresh = me.ctx.refreshBots;
      me.ctx.refreshBots = async () => {
        reads += 1;
        return refresh();
      };
    };
    const sets = () => gw.state.sets;
    await me.engine.afterRun("pip", KEY, "run-1");
    expect(gw.state.updates).toEqual(["Juniper"]);
    // The claim and its entry stay, unconfirmed, for the record to settle by the name listed.
    expect(gw.kept().claims).toHaveLength(1);
    expect(gw.kept().changes[0]!.done).toBeUndefined();
    expect(gw.kept().counts).toEqual([]);
    expect(sets()).toBe(1);
    expect(me.line()).toMatchObject({ status: "failed" });
    expect(reads).toBe(0);
  });

  it("F-552: room for a rename counts a rename under way on the day its own device took it: claims on either side of midnight", async () => {
    const gw = gateway();
    // Two devices seconds apart, on either side of midnight.
    const beforeMidnight = Date.parse(`${dayOf(NOW)}T23:59:58Z`);
    const afterMidnight = beforeMidnight + 4000;
    const dayA = dayOf(beforeMidnight);
    expect(dayOf(afterMidnight)).not.toBe(dayA);
    // 31 counts on day A, Pip's among them.
    const counts = Array.from({ length: MAX_RECORD_COUNTS - 1 }, (_, n) => ({
      bot: n === 0 ? "pip" : `bot-${n}`,
      day: dayA,
      n: 1,
    }));
    gw.state.record = record({ counts });
    // A device already on day B claims Pip's rename and pauses at its update.
    gw.state.now = afterMidnight;
    const held = deferred<void>();
    gw.state.hold = held.promise;
    const later = device(gw);
    const pip = later.engine.afterRun("pip", KEY, "run-1");
    await until(() => gw.kept().claims.length === 1);
    // A device still on day A claims Otto's: Pip's count would need a place on day B.
    gw.state.now = beforeMidnight;
    gw.state.file = "- **Name:** Maple\n";
    const earlier = device(gw);
    await earlier.engine.afterRun("otto", KEY, "run-2");
    expect(earlier.lines()).toEqual([
      expect.objectContaining({ botId: "otto", status: "not-done", reason: "full" }),
    ]);
    held.resolve();
    await pip;
    expect(gw.state.updates).toEqual(["Juniper"]);
  });

  it("F-552: a rename claimed before midnight and confirmed after it, its claim expired, is counted on its claim's day", async () => {
    const gw = gateway();
    const beforeMidnight = Date.parse(`${dayOf(NOW)}T23:59:50Z`);
    const dayA = dayOf(beforeMidnight);
    // Day A is full, Pip's count among it.
    const counts = Array.from({ length: MAX_RECORD_COUNTS }, (_, n) => ({
      bot: n === 0 ? "pip" : `bot-${n}`,
      day: dayA,
      n: 1,
    }));
    gw.state.record = record({ counts });
    gw.state.now = beforeMidnight;
    // The rename lands, but its answer and the clean-up after it take past midnight and the
    // claim's expiry.
    const held = deferred<void>();
    gw.state.hold = held.promise;
    const me = device(gw);
    const pip = me.engine.afterRun("pip", KEY, "run-1");
    await until(() => gw.kept().claims.length === 1);
    gw.state.now = beforeMidnight + CLAIM_EXPIRY_MS + 60_000;
    expect(dayOf(gw.state.now)).not.toBe(dayA);
    held.resolve();
    await pip;
    expect(gw.state.updates).toEqual(["Juniper"]);
    expect(me.line()).toMatchObject({ status: "renamed", error: null });
    // Counted on day A, where its claim was: nothing dropped, no place taken on day B.
    expect(gw.kept().counts).toHaveLength(MAX_RECORD_COUNTS);
    expect(gw.kept().counts).toContainEqual({ bot: "pip", day: dayA, n: 2 });
  });

  it("F-552: a rename recorded again after its entry was settled away is counted on its claim's day, past midnight too", async () => {
    const gw = gateway();
    const beforeMidnight = Date.parse(`${dayOf(NOW)}T23:59:50Z`);
    gw.state.now = beforeMidnight;
    // Another device settled the claim and its entry away while the update was on its way, and
    // it is past midnight when the rename is confirmed.
    gw.state.onUpdate = () => {
      gw.state.record = { ...gw.kept(), changes: [], claims: [] } as unknown;
      gw.state.now = beforeMidnight + 30_000;
    };
    await device(gw).engine.afterRun("pip", KEY, "run-1");
    expect(gw.kept().counts).toEqual([{ bot: "pip", day: dayOf(beforeMidnight), n: 1 }]);
  });

  it("F-552: a rename whose claim is written past midnight is listed and counted on that day, not the day it was read", async () => {
    const gw = gateway();
    const beforeMidnight = Date.parse(`${dayOf(NOW)}T23:59:59Z`);
    const dayA = dayOf(beforeMidnight);
    // Pip was renamed twice on day A.
    gw.state.bots = [bot("pip", "Birch"), bot("otto", "Otto")];
    gw.state.record = record({
      changes: [
        change({
          from: "Pip",
          to: "Ash",
          run: runTag("a1"),
          at: beforeMidnight - 60_000,
          done: beforeMidnight - 59_000,
        }),
        change({
          from: "Ash",
          to: "Birch",
          run: runTag("a2"),
          at: beforeMidnight - 30_000,
          done: beforeMidnight - 29_000,
        }),
      ],
      counts: [{ bot: "pip", day: dayA, n: 2 }],
    });
    gw.state.now = beforeMidnight;
    // The claim's write reads the record just after midnight.
    gw.state.onGet = (before) => {
      if (before === 1) gw.state.now = beforeMidnight + 2_000;
    };
    await device(gw).engine.afterRun("pip", KEY, "run-1");
    gw.state.onGet = null;
    expect(gw.state.updates).toEqual(["Juniper"]);
    const kept = gw.kept().changes.find((each) => each.run === runTag("run-1"))!;
    expect(dayOf(kept.at)).not.toBe(dayA);
    // A device still on day A sees two renames of Pip that day, and may make a third.
    gw.state.now = beforeMidnight;
    gw.state.file = "- **Name:** Maple\n";
    const earlier = device(gw);
    await earlier.engine.afterRun("pip", KEY, "run-2");
    expect(gw.state.updates).toEqual(["Juniper", "Maple"]);
  });

  it("F-552: an entry recorded again after it was settled away carries its claim's time", async () => {
    const gw = gateway();
    const beforeMidnight = Date.parse(`${dayOf(NOW)}T23:59:59Z`);
    gw.state.now = beforeMidnight;
    // The claim is written just past midnight; another device then settles its entry away.
    gw.state.onGet = (before) => {
      if (before === 1) gw.state.now = beforeMidnight + 2_000;
    };
    gw.state.onUpdate = () =>
      (gw.state.record = { ...gw.kept(), changes: [], claims: [] } as unknown);
    await device(gw).engine.afterRun("pip", KEY, "run-1");
    const dayB = dayOf(beforeMidnight + 2_000);
    expect(dayOf(gw.kept().changes[0]!.at)).toBe(dayB);
    expect(gw.kept().counts).toEqual([{ bot: "pip", day: dayB, n: 1 }]);
  });

  it("F-552: the day's limit counts a rename on its claim's day, not the day it was confirmed", async () => {
    const gw = gateway();
    const beforeMidnight = Date.parse(`${dayOf(NOW)}T23:59:00Z`);
    const dayA = dayOf(beforeMidnight);
    // Three renames of Pip claimed on day A, confirmed just after midnight, counted on day A.
    const names = ["Pip", "Ash", "Birch", "Cedar"];
    gw.state.bots = [bot("pip", "Cedar"), bot("otto", "Otto")];
    gw.state.record = record({
      changes: [0, 1, 2].map((n) =>
        change({
          from: names[n]!,
          to: names[n + 1]!,
          run: runTag(`r${n}`),
          at: beforeMidnight + n * 10_000,
          done: beforeMidnight + 70_000 + n * 1_000,
        }),
      ),
      counts: [{ bot: "pip", day: dayA, n: 3 }],
    });
    // A rename on day B is its first that day.
    gw.state.now = beforeMidnight + 5 * 60_000;
    const me = device(gw);
    await me.engine.afterRun("pip", KEY, "run-4");
    expect(gw.state.updates).toEqual(["Juniper"]);
  });

  it("F-552: room for a rename counts each rename under way on its own claim's day, across midnight", async () => {
    const beforeMidnight = Date.parse(`${dayOf(NOW)}T23:59:30Z`);
    const dayA = dayOf(beforeMidnight);
    const gw = gateway();
    // 31 places on day A, none of them Pip's or Otto's.
    gw.state.record = record({
      counts: Array.from({ length: MAX_RECORD_COUNTS - 1 }, (_, n) => ({
        bot: `bot-${n}`,
        day: dayA,
        n: 1,
      })),
    });
    // Pip's claim before midnight takes the last place, on day A.
    gw.state.now = beforeMidnight;
    const held = deferred<void>();
    gw.state.hold = held.promise;
    const pip = device(gw).engine.afterRun("pip", KEY, "run-1");
    await until(() => gw.kept().claims.length === 1);
    // Past midnight, Otto's needs a place on day B, and Pip's still needs its own on day A.
    gw.state.now = beforeMidnight + 40_000;
    gw.state.file = "- **Name:** Maple\n";
    const second = device(gw);
    await second.engine.afterRun("otto", KEY, "run-2");
    expect(second.lines()).toEqual([
      expect.objectContaining({ botId: "otto", status: "not-done", reason: "full" }),
    ]);
    held.resolve();
    await pip;
    expect(gw.kept().counts).toContainEqual({ bot: "pip", day: dayA, n: 1 });
  });

  it("#1646: a bot's own rename leaves its file alone, a picture line equal to its settings' included; nothing is cleaned up after", async () => {
    const PICTURE = "data:image/png;base64,AAAA";
    const gw = gateway({ file: `- Name: Juniper\n- Avatar: ${PICTURE}\n` });
    gw.state.picture = [PICTURE];
    await device(gw).engine.afterRun("pip", KEY, "run-1");
    expect(gw.state.updates).toEqual(["Juniper"]);
    expect(gw.state.file).toBe(`- Name: Juniper\n- Avatar: ${PICTURE}\n`);
    expect(gw.state.fileSets).toEqual([]);
  });

  it("F-552: a connection that may not change bots writes nothing to the record, an unsaved decline included", async () => {
    const gw = gateway();
    const me = device(gw, { admin: false });
    me.engine["unrecorded"].set("gw-a\npip", {
      stamp: STAMP,
      botId: "pip",
      name: "Juniper",
      run: runTag("r0"),
      file: FILE_TAG,
      op: runTag("o0"),
    });
    await me.engine.afterRun("pip", KEY, "run-1");
    expect(gw.state.sets).toBe(0);
    expect(me.line()).toMatchObject({ status: "not-done", reason: "no-admin" });
  });

  it("F-552: a rename whose confirmation couldn't be saved says so in its line", async () => {
    const gw = gateway();
    const me = device(gw);
    // The claim is saved; the write that confirms the rename isn't.
    gw.state.downAt = 2;
    await me.engine.afterRun("pip", KEY, "run-1");
    expect(gw.state.updates).toEqual(["Juniper"]);
    expect(me.line()).toMatchObject({ status: "renamed", to: "Juniper" });
    expect(me.line()!.error).toContain("couldn't save this rename");
  });

  it("F-552: an earlier build's Not now carries over: the bot doesn't take that name again by itself; the person can ask for it", async () => {
    // As an earlier build kept it on this device: gateway and bot, the name declined.
    const legacy = JSON.stringify({ "gw-a\npip": "Juniper" });

    // The file still names Juniper; an unrelated run writes the file and leaves the name.
    const kept = gateway();
    const a = device(kept, { start: "Juniper" });
    await a.ctx.storage.set(NAME_DECLINES_KEY, legacy);
    await a.engine.afterRun("pip", KEY, "run-1");
    expect(kept.state.updates).toEqual([]);
    expect(await a.ctx.storage.get(NAME_DECLINES_KEY)).toBe(legacy);

    // The bot writes the declined name in a run of its own: not applied, nothing said.
    const itself = gateway();
    const b = device(itself);
    await b.ctx.storage.set(NAME_DECLINES_KEY, legacy);
    await b.engine.afterRun("pip", KEY, "run-1");
    expect(itself.state.updates).toEqual([]);
    expect(b.lines()).toEqual([]);

    // The person asks for it in their own words: applied, with its line.
    const asked = gateway();
    const c = device(asked);
    await c.ctx.storage.set(NAME_DECLINES_KEY, legacy);
    c.engine.sent(KEY, "run-1", "call yourself Juniper");
    await c.engine.afterRun("pip", KEY, "run-1");
    expect(asked.state.updates).toEqual(["Juniper"]);
    expect(c.line()).toMatchObject({ whose: "person", status: "renamed" });
  });

  it("F-552: nothing is sent into a name clash the final read shows: the new name, or the one before, now another bot's", async () => {
    // Another bot takes the new name as the claim is written.
    const taken = gateway();
    taken.state.afterSet = () => (taken.state.bots = [bot("pip", "Pip"), bot("otto", "Juniper")]);
    const a = device(taken);
    await a.engine.afterRun("pip", KEY, "run-1");
    expect(taken.state.updates).toEqual([]);
    expect(a.line()).toMatchObject({ status: "not-done", reason: "taken" });
    expect(taken.kept()).toMatchObject({ changes: [], claims: [] });

    // Another bot takes the name before as the claim is written: Undo couldn't put it back.
    const shared = gateway();
    shared.state.afterSet = () => (shared.state.bots = [bot("pip", "Pip"), bot("otto", "Pip")]);
    const b = device(shared);
    await b.engine.afterRun("pip", KEY, "run-1");
    expect(shared.state.updates).toEqual([]);
    expect(b.line()).toMatchObject({ status: "not-done", reason: "shared" });
    expect(shared.kept()).toMatchObject({ changes: [], claims: [] });
  });

  it("F-552: a bot whose name another bot has too isn't renamed: its Undo couldn't give the name back", async () => {
    const gw = gateway();
    gw.state.bots = [bot("pip", "Pip"), bot("otto", "pip")];
    const me = device(gw);
    await me.engine.afterRun("pip", KEY, "run-1");
    expect(gw.state.updates).toEqual([]);
    expect(me.line()).toMatchObject({ status: "not-done", reason: "shared" });
    // Said before any claim is taken: the record isn't written.
    expect(gw.state.sets).toBe(0);
  });

  it("F-552: a bot list read refused while the claim is held sends nothing and lets the claim go, for a rename and for Undo", async () => {
    const gw = gateway();
    const me = device(gw);
    const refresh = me.ctx.refreshBots;
    let reads = 0;
    let refused = 1;
    me.ctx.refreshBots = async () => {
      reads += 1;
      if (reads === refused) throw new Error("the gateway was busy");
      return refresh();
    };
    me.engine.sent(KEY, "run-1", "call yourself Juniper");
    await me.engine.afterRun("pip", KEY, "run-1");
    expect(gw.state.updates).toEqual([]);
    expect(me.line()).toMatchObject({ status: "failed", error: "the gateway was busy" });
    expect(gw.kept()).toMatchObject({ changes: [], claims: [] });
    // Applied, then Undo's read after its claim (its second) is refused.
    me.engine.sent(KEY, "run-2", "call yourself Juniper");
    await me.engine.afterRun("pip", KEY, "run-2");
    expect(gw.state.updates).toEqual(["Juniper"]);
    reads = 0;
    refused = 2;
    const { run } = me.line()!;
    await expect(me.engine.undo("pip", run, "Pip", STAMP)).rejects.toThrow("the gateway was busy");
    expect(gw.state.updates).toEqual(["Juniper"]);
    expect(gw.kept().claims).toEqual([]);
  });

  it("F-552: a rename is confirmed only from the bot list its own read back returned: with that reply set aside, it isn't, and its claim stays", async () => {
    const gw = gateway();
    const me = device(gw);
    const refresh = me.ctx.refreshBots;
    // The read back's reply is set aside; the bots kept here already show the new name.
    me.ctx.refreshBots = async () => (gw.state.updates.length > 0 ? null : refresh());
    me.engine.sent(KEY, "run-1", "call yourself Juniper");
    await me.engine.afterRun("pip", KEY, "run-1");
    expect(gw.state.updates).toEqual(["Juniper"]);
    expect(me.line()).toMatchObject({
      status: "failed",
      error:
        "Rename was sent, but Clawtrate couldn't read the bot list again, so it isn't confirmed.",
    });
    const kept = gw.kept();
    expect(kept.changes.map((each) => each.done)).toEqual([undefined]);
    expect(kept.claims).toHaveLength(1);
    expect(kept.counts).toEqual([]);
  });

  it("F-552: a gateway identity check that fails while the claim is held sends nothing and lets the claim go, for a rename and for Undo", async () => {
    const gw = gateway();
    const me = device(gw);
    let fails = true;
    me.ctx.sameGateway = async () => {
      if (fails) throw new Error("This is no longer the gateway Clawtrate read.");
    };
    me.engine.sent(KEY, "run-1", "call yourself Juniper");
    await me.engine.afterRun("pip", KEY, "run-1");
    expect(gw.state.updates).toEqual([]);
    expect(me.line()).toMatchObject({ status: "failed" });
    expect(gw.kept()).toMatchObject({ changes: [], claims: [] });
    // Applied, then Undo's identity check fails.
    fails = false;
    me.engine.sent(KEY, "run-2", "call yourself Juniper");
    await me.engine.afterRun("pip", KEY, "run-2");
    expect(gw.state.updates).toEqual(["Juniper"]);
    fails = true;
    const { run } = me.line()!;
    await expect(me.engine.undo("pip", run, "Pip", STAMP)).rejects.toThrow("no longer the gateway");
    expect(gw.state.updates).toEqual(["Juniper"]);
    expect(gw.kept().claims).toEqual([]);
  });

  it("F-552: Undo sends nothing when the final read shows another bot with the name it puts back", async () => {
    const gw = gateway();
    const me = device(gw);
    await me.engine.afterRun("pip", KEY, "run-1");
    // Otto is renamed Pip as Undo's claim is written.
    gw.state.afterSet = () => (gw.state.bots = [bot("pip", "Juniper"), bot("otto", "Pip")]);
    await expect(me.engine.undo("pip", runTag("run-1"), "Pip", STAMP)).rejects.toThrow(
      "Another bot is called Pip now",
    );
    expect(gw.state.updates).toEqual(["Juniper"]);
    expect(gw.kept().claims).toEqual([]);
  });

  it("F-552: another device's Undo is confirmed only from a bot list fetched after its claim", async () => {
    const gw = gateway();
    // B's and C's bot lists are from before the rename: they still show Pip.
    const b = device(gw, { cached: true });
    const c = device(gw, { cached: true });
    const a = device(gw);
    await a.engine.afterRun("pip", KEY, "run-1");
    // A has claimed its Undo, which hasn't landed: the gateway lists Juniper.
    const kept = gw.kept();
    gw.state.record = {
      ...kept,
      claims: [{ bot: "pip", op: runTag("undo-a"), run: runTag("run-1"), at: NOW, undo: true }],
    } as unknown;
    // B writes the record for a rename of its own.
    gw.state.file = "- **Name:** Maple\n";
    await b.engine.afterRun("otto", KEY, "run-2");
    expect(gw.state.updates).toEqual(["Juniper", "Maple"]);
    const after = gw.kept();
    expect(after.changes.find((each) => each.bot === "pip")!.undone).toBeUndefined();
    expect(after.declined).toEqual([]);
    expect(after.claims.some((each) => each.undo)).toBe(true);

    // The list can't be fetched as the record is written: C's own, from before, confirms nothing.
    const refresh = c.ctx.refreshBots;
    let fails = 1;
    c.ctx.refreshBots = async () => {
      if (fails-- > 0) throw new Error("no answer");
      return refresh();
    };
    gw.state.file = "- **Name:** Thistle\n";
    await c.engine.afterRun("otto", KEY, "run-3");
    expect(gw.kept().changes.find((each) => each.bot === "pip")!.undone).toBeUndefined();

    // A's Undo lands: a list fetched now shows it, and the next write here confirms it.
    gw.state.bots = gw.state.bots.map((each) =>
      each.id === "pip" ? { ...each, name: "Pip" } : each,
    );
    gw.state.file = "- **Name:** Birch\n";
    await c.engine.afterRun("otto", KEY, "run-4");
    expect(gw.kept().changes.find((each) => each.bot === "pip")!.undone).toBe(NOW);
  });

  it("F-552: two devices cannot rename different bots to the same name while the first update is in flight", async () => {
    const gw = gateway();
    const first = device(gw);
    const second = device(gw);
    const arrived = deferred<void>();
    const finish = deferred<void>();
    gw.state.onUpdate = () => arrived.resolve();
    gw.state.hold = finish.promise;
    const rename = first.engine.afterRun("pip", KEY, "run-1");
    try {
      await arrived.promise;
      gw.state.file = "- Name: juniper";
      await second.engine.afterRun("otto", KEY, "run-2");
      expect(second.line("otto")).toMatchObject({ status: "not-done", reason: "claimed" });
      expect(gw.state.updates).toEqual([]);
    } finally {
      finish.resolve();
      await rename;
    }
    expect(gw.state.updates).toEqual(["Juniper"]);
  });

  it("F-552: a device whose bot list is out of date doesn't settle a rename in flight and free its name, and a settings change meanwhile ends that rename", async () => {
    const gw = gateway();
    gw.state.bots = [...gw.state.bots, bot("fern", "Fern")];
    const first = device(gw);
    const stale = device(gw, { cached: true });
    const third = device(gw);
    // The stale device last read the list while Pip was called Juniper (before an Undo, say).
    gw.state.bots = gw.state.bots.map((each) =>
      each.id === "pip" ? { ...each, name: "Juniper" } : each,
    );
    await stale.ctx.refreshBots();
    gw.state.bots = gw.state.bots.map((each) =>
      each.id === "pip" ? { ...each, name: "Pip" } : each,
    );
    const arrived = deferred<void>();
    const finish = deferred<void>();
    gw.state.onUpdate = () => arrived.resolve();
    gw.state.hold = finish.promise;
    const rename = first.engine.afterRun("pip", KEY, "run-1");
    try {
      await arrived.promise;
      // The stale device writes the record for a rename of its own while Pip's is on its way.
      gw.state.file = "- **Name:** Maple\n";
      await stale.engine.afterRun("otto", KEY, "run-2");
      expect(gw.kept().claims.some((each) => each.bot === "pip")).toBe(true);
      // A third device can't take Juniper for another bot.
      gw.state.file = "- **Name:** Juniper\n";
      await third.engine.afterRun("fern", KEY, "run-3");
      expect(third.line("fern")).toMatchObject({ status: "not-done", reason: "claimed" });
    } finally {
      finish.resolve();
      await rename;
    }
    // Otto's rename changed the settings while Pip's waited to be written: Pip's is held to the
    // settings it read, so it ends there, and no bot has Juniper.
    expect(gw.state.updates).toEqual(["Maple"]);
    expect(first.line()).toMatchObject({
      status: "failed",
      error: "The gateway's settings changed meanwhile, so nothing was changed.",
    });
    expect(gw.state.bots.some((each) => each.name === "Juniper")).toBe(false);
    expect(gw.kept().claims).toEqual([]);
  });

  it("F-552: Undo cannot restore a name another bot is taking", async () => {
    const gw = gateway();
    const first = device(gw);
    const second = device(gw, {
      steps: [
        step(
          "edit",
          JSON.stringify({ path: "IDENTITY.md", oldText: "- Name: Otto", newText: "- Name: Pip" }),
        ),
      ],
    });
    await first.engine.afterRun("pip", KEY, "run-1");
    gw.state.file = "- Name: Pip";
    const arrived = deferred<void>();
    const finish = deferred<void>();
    gw.state.onUpdate = () => arrived.resolve();
    gw.state.hold = finish.promise;
    const rename = second.engine.afterRun("otto", KEY, "run-2");
    try {
      await arrived.promise;
      await expect(first.engine.undo("pip", runTag("run-1"), "Pip", STAMP)).rejects.toThrow(
        "Another bot is taking the name Pip",
      );
      expect(gw.state.updates).toEqual(["Juniper"]);
    } finally {
      finish.resolve();
      await rename;
    }
    expect(gw.state.updates).toEqual(["Juniper", "Pip"]);
  });

  it("F-552: a rename cannot take the destination of an Undo in flight", async () => {
    const gw = gateway();
    const first = device(gw);
    const second = device(gw, {
      steps: [
        step(
          "edit",
          JSON.stringify({
            path: "IDENTITY.md",
            oldText: "- Name: Otto",
            newText: "- Name: Pip",
          }),
        ),
      ],
    });
    await first.engine.afterRun("pip", KEY, "run-1");
    const arrived = deferred<void>();
    const finish = deferred<void>();
    gw.state.onUpdate = () => arrived.resolve();
    gw.state.hold = finish.promise;
    const undo = first.engine.undo("pip", runTag("run-1"), "Pip", STAMP);
    try {
      await arrived.promise;
      gw.state.file = "- Name: Pip";
      await second.engine.afterRun("otto", KEY, "run-2");
      expect(second.line("otto")).toMatchObject({ status: "not-done", reason: "claimed" });
      expect(gw.state.updates).toEqual(["Juniper"]);
    } finally {
      finish.resolve();
      await undo;
    }
    expect(gw.state.updates).toEqual(["Juniper", "Pip"]);
  });

  it("F-552: Undo of a change superseded as it is claimed, even by a change back to the same name, sends nothing", async () => {
    const gw = gateway();
    const me = device(gw);
    await me.engine.afterRun("pip", KEY, "run-1");
    // As Undo takes its claim, another device renames Juniper to Maple and back to Juniper.
    gw.state.meddle = () => {
      const raw = gw.state.record as { rev: number; changes: NameRecordChange[] };
      const first = raw.changes[0];
      gw.state.record = {
        ...raw,
        rev: raw.rev + 1,
        changes: [
          ...raw.changes,
          { ...first, run: runTag("run-2"), from: "Juniper", to: "Maple", done: NOW },
          { ...first, run: runTag("run-3"), from: "Maple", to: "Juniper", done: NOW },
        ],
      };
    };
    await expect(me.engine.undo("pip", runTag("run-1"), "Pip", STAMP)).rejects.toThrow(
      "can no longer be undone",
    );
    expect(gw.state.updates).toEqual(["Juniper"]);
    expect(gw.kept().claims).toEqual([]);
  });

  it("F-552: a rename that lets go of its claim takes back only the entry that claim wrote", async () => {
    const gw = gateway();
    const me = device(gw);
    const listed = me.ctx.refreshBots;
    // Holding its claim, the rename reads the bot list; meanwhile its claim was settled away and
    // another device took the same bot and run, and the reply is set aside.
    me.ctx.refreshBots = async () => {
      const raw = gw.state.record as
        | { rev: number; changes: NameRecordChange[]; claims: NameClaim[] }
        | undefined;
      if (!raw?.claims.length) return listed();
      gw.state.record = {
        ...raw,
        rev: raw.rev + 1,
        changes: raw.changes.map((each) => ({ ...each, at: NOW + 1 })),
        claims: raw.claims.map((each) => ({ ...each, op: runTag("other-device"), at: NOW + 1 })),
      };
      return null;
    };
    await me.engine.afterRun("pip", KEY, "run-1");
    expect(gw.state.updates).toEqual([]);
    expect(gw.kept().changes).toMatchObject([{ bot: "pip", to: "Juniper", at: NOW + 1 }]);
    expect(gw.kept().claims).toMatchObject([{ op: runTag("other-device") }]);
  });

  it("F-552: an Undo is settled only by a bot list a reply gave, never by one read before its claim", async () => {
    const gw = gateway();
    // C's list was read before the rename: it shows Pip.
    const c = device(gw, { cached: true });
    const a = device(gw);
    await a.engine.afterRun("pip", KEY, "run-1");
    const raw = gw.state.record as {
      rev: number;
      changes: NameRecordChange[];
      claims: NameClaim[];
    };
    // A's Undo holds its claim, not yet sent.
    gw.state.record = {
      ...raw,
      rev: raw.rev + 1,
      claims: [{ bot: "pip", op: runTag("undo-a"), run: raw.changes[0]!.run, at: NOW, undo: true }],
    };
    // C writes the record, and the replies to its list reads are set aside.
    c.ctx.refreshBots = async () => null;
    gw.state.file = "- **Name:** Thistle\n";
    await c.engine.afterRun("otto", KEY, "run-2");
    expect(gw.kept().changes.find((each) => each.bot === "pip")!.undone).toBeUndefined();
    expect(gw.kept().claims.some((each) => each.undo)).toBe(true);
  });

  it("F-552: an Undo whose read-back reply was set aside isn't said to have failed: its claim stays", async () => {
    const gw = gateway();
    const me = device(gw, { cached: true });
    await me.engine.afterRun("pip", KEY, "run-1");
    // The update lands; the list read after it is set aside, and the list kept still shows Juniper.
    gw.state.onUpdate = () => (me.ctx.refreshBots = async () => null);
    await me.engine.undo("pip", runTag("run-1"), "Pip", STAMP);
    expect(gw.state.updates).toEqual(["Juniper", "Pip"]);
    expect(me.line()).toMatchObject({
      status: "renamed",
      error: expect.stringContaining("isn't confirmed"),
    });
    expect(gw.kept().claims.some((each) => each.undo)).toBe(true);
  });

  it("F-552: Undo can be pressed again: after a refusal its claim is let go, and after an unread outcome it takes its own claim again", async () => {
    // Refused: nothing written, the claim goes, and a second press works.
    const refused = gateway();
    const a = device(refused);
    await a.engine.afterRun("pip", KEY, "run-1");
    refused.state.update = "refused";
    await expect(a.engine.undo("pip", runTag("run-1"), "Pip", STAMP)).rejects.toThrow();
    expect(refused.kept().claims).toEqual([]);
    refused.state.update = "ok";
    await a.engine.undo("pip", runTag("run-1"), "Pip", STAMP);
    expect(refused.state.updates).toEqual(["Juniper", "Pip"]);

    // No answer and no list: the claim stays, and pressing again takes it, not "busy".
    const unread = gateway();
    const b = device(unread);
    await b.engine.afterRun("pip", KEY, "run-1");
    unread.state.update = "dropped";
    const listed = b.ctx.refreshBots;
    unread.state.onUpdate = () =>
      (b.ctx.refreshBots = async () => {
        throw new Error("no answer");
      });
    await b.engine.undo("pip", runTag("run-1"), "Pip", STAMP);
    expect(unread.kept().claims).toHaveLength(1);
    b.ctx.refreshBots = listed;
    unread.state.update = "ok";
    await b.engine.undo("pip", runTag("run-1"), "Pip", STAMP);
    expect(unread.state.updates).toEqual(["Juniper", "Pip"]);
    expect(b.line()).toMatchObject({ status: "undone", after: "Pip" });
    expect(unread.kept().claims).toEqual([]);
  });

  it("F-552: the owner's turn that wrote only another line of IDENTITY.md doesn't adopt a name someone else wrote meanwhile", async () => {
    const gw = gateway();
    // The run found Pip; another task wrote Juniper while it ran; the run edited only Creature.
    const creature: RunStepFacts = {
      toolName: "edit",
      args: JSON.stringify({
        path: "IDENTITY.md",
        edits: [{ oldText: "- **Creature:** owl", newText: "- **Creature:** heron" }],
      }),
      ok: true,
    };
    const me = device(gw, { steps: [creature], start: "Pip" });
    me.engine.sent(KEY, "run-1", "call yourself Juniper");
    await me.engine.afterRun("pip", KEY, "run-1");
    expect(gw.state.updates).toEqual([]);
    // Nothing renamed: the one line offers the name the file gives (never silent).
    expect(me.lines().map((each) => each.status)).toEqual(["found"]);
  });

  it("F-552: what a write puts on the Name line, by tool", () => {
    const own = (toolName: string, args: unknown, ok = true): RunStepFacts => ({
      toolName,
      args: JSON.stringify(args),
      ok,
    });
    const named = "- **Name:** Juniper\n";
    expect(nameWritten([own("write", { path: "IDENTITY.md", content: named })], "Juniper")).toBe(
      true,
    );
    expect(
      nameWritten(
        [own("edit", { path: "IDENTITY.md", oldText: "- Name: Pip", newText: "- Name: Juniper" })],
        "Juniper",
      ),
    ).toBe(true);
    const patch =
      "*** Begin Patch\n*** Update File: IDENTITY.md\n-- Name: Pip\n+- Name: Juniper\n*** End Patch";
    expect(nameWritten([own("apply_patch", { input: patch })], "Juniper")).toBe(true);
    // Not this name, another file, a failed write, an unreadable argument, a read.
    expect(nameWritten([own("write", { path: "IDENTITY.md", content: named })], "Maple")).toBe(
      false,
    );
    expect(nameWritten([own("write", { path: "notes/x.md", content: named })], "Juniper")).toBe(
      false,
    );
    expect(
      nameWritten([own("write", { path: "IDENTITY.md", content: named }, false)], "Juniper"),
    ).toBe(false);
    expect(
      nameWritten(
        [{ toolName: "write", args: '{"path":"IDENTITY.md","cont', ok: true }],
        "Juniper",
      ),
    ).toBe(false);
    expect(nameWritten([own("read", { path: "IDENTITY.md" })], "Juniper")).toBe(false);
    // A value-only edit doesn't show it changed the Name line.
    expect(
      nameWritten(
        [own("edit", { path: "IDENTITY.md", oldText: "Pip", newText: "Juniper" })],
        "Juniper",
      ),
    ).toBe(false);
    expect(nameWritten([own("edit", { path: "IDENTITY.md", newText: named })], "Juniper")).toBe(
      false,
    );
    // An edit of another line whose text before already named it: someone else wrote that name.
    const spans = {
      oldText: "- Name: Juniper\n- Creature: owl",
      newText: "- Name: Juniper\n- Creature: fox",
    };
    expect(nameWritten([own("edit", { path: "IDENTITY.md", ...spans })], "Juniper")).toBe(false);
    expect(
      nameWritten(
        [
          own("edit", {
            path: "IDENTITY.md",
            edits: [{ oldText: "- Creature: owl", newText: "x" }, spans],
          }),
        ],
        "Juniper",
      ),
    ).toBe(false);
    expect(
      nameWritten(
        [
          own("edit", {
            path: "IDENTITY.md",
            edits: [spans, { old_string: "- Name: Pip", new_string: "- Name: Juniper" }],
          }),
        ],
        "Juniper",
      ),
    ).toBe(true);
    const kept =
      "*** Begin Patch\n*** Update File: IDENTITY.md\n-- Name: Juniper\n-- Creature: owl\n+- Name: Juniper\n+- Creature: fox\n*** End Patch";
    expect(nameWritten([own("apply_patch", { input: kept })], "Juniper")).toBe(false);
    // Only the run's last change of the Name line counts: after Pip to Juniper, then Juniper to
    // Maple, Juniper put back by another writer isn't the run's. Edits of other lines after it, or
    // of lines around a Name line left as it was, don't take it away.
    const rename = (from: string, to: string) =>
      own("edit", { path: "IDENTITY.md", oldText: `- Name: ${from}`, newText: `- Name: ${to}` });
    const both = [rename("Pip", "Juniper"), rename("Juniper", "Maple")];
    const other = own("edit", {
      path: "IDENTITY.md",
      oldText: "- Vibe: calm",
      newText: "- Vibe: odd",
    });
    expect(nameWritten(both, "Juniper")).toBe(false);
    expect(nameWritten([...both, other], "Maple")).toBe(true);
    expect(nameWritten([rename("Pip", "Juniper"), other], "Juniper")).toBe(true);
    const around = own("edit", { path: "IDENTITY.md", ...spans });
    expect(nameWritten([rename("Pip", "Juniper"), around], "Juniper")).toBe(true);
    // A later write that took the Name line away leaves the run no name, whatever puts Juniper
    // back: an edit of the line to text without one, a whole file without it, a patch removing it.
    const removed = [
      own("edit", { path: "IDENTITY.md", oldText: "- Name: Juniper\n", newText: "" }),
      own("write", { path: "IDENTITY.md", content: "- Creature: owl\n" }),
      own("apply_patch", {
        input: "*** Begin Patch\n*** Update File: IDENTITY.md\n-- Name: Juniper\n*** End Patch",
      }),
    ];
    for (const removal of removed)
      expect(nameWritten([rename("Pip", "Juniper"), removal], "Juniper")).toBe(false);
  });

  it("F-552: all 64 of an earlier build's Not now answers carry over: the oldest of a full record still holds", async () => {
    // The earlier build's record at its limit: Pip's Juniper first, then 63 newer answers.
    const full: Record<string, string> = { "gw-a\npip": "Juniper" };
    for (let n = 1; n < MAX_LEGACY_DECLINES; n += 1) full[`gw-a\nbot-${n}`] = `Name ${n}`;
    expect(Object.keys(full)).toHaveLength(64);
    const gw = gateway();
    const me = device(gw);
    await me.ctx.storage.set(NAME_DECLINES_KEY, JSON.stringify(full));
    await me.engine.afterRun("pip", KEY, "run-1");
    expect(gw.state.updates).toEqual([]);
    expect(me.lines()).toEqual([]);
  });

  it("F-552: the final clash check reads every bot the gateway's reply lists, past the 32 the app keeps", async () => {
    // The 33rd bot in the reply is already called Juniper; the app's own list doesn't show it.
    const rename = gateway();
    rename.state.extra = [bot("bot-33", "Juniper")];
    const a = device(rename);
    await a.engine.afterRun("pip", KEY, "run-1");
    expect(rename.state.updates).toEqual([]);
    expect(a.line()).toMatchObject({ status: "not-done", reason: "taken" });

    // Undo: the 33rd bot is called Pip by the time Undo holds its claim.
    const undo = gateway();
    const b = device(undo);
    await b.engine.afterRun("pip", KEY, "run-1");
    undo.state.extra = [bot("bot-33", "Pip")];
    await expect(b.engine.undo("pip", runTag("run-1"), "Pip", STAMP)).rejects.toThrow(
      "Another bot is called Pip now",
    );
    expect(undo.state.updates).toEqual(["Juniper"]);
    expect(undo.kept().claims).toEqual([]);
  });

  it("F-552: Undo never waits on its own claim: kept through a retry while the record can't be written, and through a refusal whose release failed", async () => {
    // An unread Undo, pressed again while preference writes fail, then again once they work.
    const unread = gateway();
    const a = device(unread);
    await a.engine.afterRun("pip", KEY, "run-1");
    unread.state.update = "dropped";
    const listed = a.ctx.refreshBots;
    unread.state.onUpdate = () =>
      (a.ctx.refreshBots = async () => {
        throw new Error("no answer");
      });
    await a.engine.undo("pip", runTag("run-1"), "Pip", STAMP);
    a.ctx.refreshBots = listed;
    unread.state.prefsDown = true;
    await expect(a.engine.undo("pip", runTag("run-1"), "Pip", STAMP)).rejects.toThrow(
      "couldn't hold this Undo",
    );
    unread.state.prefsDown = false;
    unread.state.update = "ok";
    await a.engine.undo("pip", runTag("run-1"), "Pip", STAMP);
    expect(unread.state.updates).toEqual(["Juniper", "Pip"]);

    // A refusal whose release write fails: the claim stays, and the next press takes it.
    const refused = gateway();
    const b = device(refused);
    await b.engine.afterRun("pip", KEY, "run-1");
    refused.state.update = "refused";
    refused.state.downAt = refused.state.sets + 2;
    await expect(b.engine.undo("pip", runTag("run-1"), "Pip", STAMP)).rejects.toThrow();
    expect(refused.kept().claims).toHaveLength(1);
    refused.state.prefsDown = false;
    refused.state.downAt = null;
    refused.state.update = "ok";
    await b.engine.undo("pip", runTag("run-1"), "Pip", STAMP);
    expect(refused.state.updates).toEqual(["Juniper", "Pip"]);
    expect(refused.kept().claims).toEqual([]);
  });

  it("F-552: checks under way are bounded on their own, bots that left the roster included", async () => {
    const gw = gateway();
    const me = device(gw);
    // 32 checks still under way, for bots no longer listed.
    const reading = me.engine["reading"] as Map<string, object>;
    for (let n = 0; n < MAX_NAME_CARDS; n += 1) reading.set(`gone-${n}`, {});
    await me.engine.afterRun("pip", KEY, "run-1");
    expect(gw.state.reads).toBe(0);
    expect(reading.size).toBe(MAX_NAME_CARDS);
  });

  it("F-552: a rename whose file names another name just before its send sends nothing, and its claim goes", async () => {
    const gw = gateway();
    const held = deferred<void>();
    let waiting = false;
    const other = device(gw, {
      claim: async () => {
        waiting = true;
        await held.promise;
      },
    });
    // The run wrote Juniper; while its check waits before it claims, another writer puts Maple in.
    const check = other.engine.afterRun("pip", KEY, "run-1");
    await until(() => waiting);
    gw.state.file = "- **Name:** Maple\n";
    held.resolve();
    await check;
    expect(gw.state.updates).toEqual([]);
    expect(gw.state.file).toBe("- **Name:** Maple\n");
    expect(other.line()).toBeUndefined();
    expect(gw.kept()).toMatchObject({ changes: [], claims: [] });
  });

  it("F-552: with no file read free for the read just before the send, nothing is sent and the claim goes", async () => {
    const gw = gateway();
    const me = device(gw);
    const take = me.ctx.takeRead;
    let takes = 0;
    // The end's own read has a place; the one just before the send doesn't.
    me.ctx.takeRead = () => (++takes >= 2 ? null : take());
    me.engine.sent(KEY, "run-1", "call yourself Juniper");
    await me.engine.afterRun("pip", KEY, "run-1");
    expect(gw.state.updates).toEqual([]);
    expect(gw.kept()).toMatchObject({ changes: [], claims: [] });
    expect(me.lines()).toEqual([]);
  });

  it("F-552: a gateway switched to while a rename lets its claim go keeps its own line", async () => {
    const gw = gateway();
    let stamp = STAMP;
    const me = device(gw, { stamp: () => stamp });
    const take = me.ctx.takeRead;
    let takes = 0;
    me.ctx.takeRead = () => (++takes >= 2 ? null : take());
    const theirs: NameLine = {
      botId: "pip",
      from: "Pip",
      to: "Fern",
      stamp: { gatewayId: "gw-b", target: 2 },
      run: runTag("their-run"),
      whose: "person",
      source: null,
      status: "renamed",
      reason: null,
      after: null,
      error: null,
    };
    // The claim is written; as its release is written, the host moves to another gateway, which
    // shows a line of its own for its bot of the same id.
    gw.state.afterSet = () => {
      gw.state.meddle = () => {
        me.engine.reset();
        stamp = theirs.stamp;
        (me.engine["setLine"] as (line: NameLine) => void).call(me.engine, theirs);
      };
    };
    me.engine.sent(KEY, "run-1", "call yourself Juniper");
    await me.engine.afterRun("pip", KEY, "run-1");
    expect(gw.state.updates).toEqual([]);
    expect(me.line()).toEqual(theirs);
  });

  it("F-552: a bot renamed or a name taken while the file is read just before the send: nothing is sent, and the claim goes", async () => {
    for (const meanwhile of ["renamed", "taken"] as const) {
      const gw = gateway();
      const me = device(gw);
      const request = me.ctx.request;
      const held = deferred<void>();
      let reads = 0;
      let arrived = false;
      me.ctx.request = async (method, params) => {
        if (method === "agents.files.get" && ++reads === 2) {
          arrived = true;
          await held.promise;
        }
        return request(method, params);
      };
      me.engine.sent(KEY, "run-1", "call yourself Juniper");
      const check = me.engine.afterRun("pip", KEY, "run-1");
      await until(() => arrived);
      // The person renames Pip to Maple, or another bot takes Juniper, while the read is out.
      gw.state.bots =
        meanwhile === "renamed"
          ? [bot("pip", "Maple"), bot("otto", "Otto")]
          : [bot("pip", "Pip"), bot("otto", "Juniper")];
      held.resolve();
      await check;
      expect(gw.state.updates, meanwhile).toEqual([]);
      expect(gw.kept(), meanwhile).toMatchObject({ changes: [], claims: [] });
      if (meanwhile === "taken")
        expect(me.line()).toMatchObject({ status: "not-done", reason: "taken" });
    }
  });

  it("F-552: a claim each attempt found too old to send on is let go when the attempts run out", async () => {
    const gw = gateway();
    const me = device(gw);
    const request = me.ctx.request;
    let reads = 0;
    // Each read just before the send takes as long as a claim may be sent on.
    me.ctx.request = async (method, params) => {
      if (method === "agents.files.get" && ++reads >= 2) gw.state.now += CLAIM_SEND_MS;
      return request(method, params);
    };
    me.engine.sent(KEY, "run-1", "call yourself Juniper");
    await me.engine.afterRun("pip", KEY, "run-1");
    expect(reads).toBe(4);
    expect(gw.state.updates).toEqual([]);
    expect(gw.kept()).toMatchObject({ changes: [], claims: [] });
  });

  it("F-552: a record write that can't read the bot list again doesn't show another device's claimed rename as done from the list kept here", async () => {
    const gw = gateway();
    // Another device's claim on Pip to Juniper stands; the list kept here already says Juniper,
    // the gateway still lists Pip.
    gw.state.record = record({
      changes: [change({ at: NOW - 500 })],
      claims: [{ bot: "pip", op: runTag("op-1"), run: runTag("run-1"), at: NOW - 500 }],
    });
    gw.state.bots = [bot("pip", "Juniper"), bot("otto", "Otto")];
    const me = device(gw, { cached: true });
    gw.state.bots = [bot("pip", "Pip"), bot("otto", "Otto")];
    me.ctx.refreshBots = async () => null;
    // A rename of Otto writes the record, with no fresh list to settle Pip's claim by.
    await me.engine.apply(
      "otto",
      "Maple",
      { whose: "bot", source: null, run: runTag("run-9"), file: FILE_TAG },
      STAMP,
    );
    expect(gw.state.sets).toBeGreaterThan(0);
    expect(me.line("pip")).toBeUndefined();
    expect(me.record()!.changes.some((each) => each.bot === "pip")).toBe(false);
    expect(gw.kept().changes.some((each) => each.bot === "pip")).toBe(true);
  });

  it("F-552: a claim's entry is never the one the record's room drops", () => {
    const changes = Array.from({ length: 9 }, (_, n) =>
      change({ bot: `bot-${n}`, run: runTag(`r${n}`), done: NOW }),
    );
    // The paused rename's entry: claimed, not yet confirmed.
    const held = change({ bot: "bot-0", run: runTag("r0") });
    const fitted = fitNameRecord({
      rev: 1,
      changes: [held, ...changes.slice(1)],
      declined: [],
      counts: [],
      claims: [{ bot: "bot-0", op: "c".repeat(16), run: runTag("r0"), at: NOW }],
    });
    expect(fitted.changes).toHaveLength(MAX_RECORD_CHANGES);
    expect(fitted.changes[0]).toEqual(held);
    expect(fitted.changes.map((each) => each.bot)).not.toContain("bot-1");
  });

  it("F-552: Close puts away only the line it was pressed on", async () => {
    const gw = gateway();
    const me = device(gw);
    await me.engine.afterRun("pip", KEY, "run-1");
    me.engine.dismiss("pip", runTag("another run"), STAMP);
    expect(me.line()).toMatchObject({ run: runTag("run-1") });
    me.engine.dismiss("pip", runTag("run-1"), STAMP);
    expect(me.lines()).toEqual([]);
  });

  it("F-552: a Close pressed before the target changed doesn't put away the same change's line read again after it", async () => {
    const gw = gateway();
    let stamp = STAMP;
    const me = device(gw, { stamp: () => stamp });
    await me.engine.afterRun("pip", KEY, "run-1");
    // Connected again: the record brings back the same change's line under the new target.
    stamp = { gatewayId: "gw-a", target: 2 };
    me.engine.reset();
    await me.engine.onPrefsChanged([NAME_RECORD_KEY]);
    me.engine.onBots(gw.state.bots);
    expect(me.line()).toMatchObject({ run: runTag("run-1"), stamp });
    const sent = gw.state.sets;
    me.engine.dismiss("pip", runTag("run-1"), STAMP);
    expect(me.line()).toMatchObject({ run: runTag("run-1") });
    me.engine.dismiss("pip", runTag("run-1"), stamp);
    expect(me.lines()).toEqual([]);
    expect(gw.state.sets).toBe(sent);
  });

  it("F-552: the default bot is never read", async () => {
    const gw = gateway();
    gw.state.bots = [{ ...bot("pip", "Pip"), isDefault: true }];
    const me = device(gw);
    await me.engine.afterRun("pip", KEY, "run-1");
    expect(me.lines()).toEqual([]);
    expect(gw.state.updates).toEqual([]);
    expect(gw.state.reads).toBe(0);
  });

  it("F-552: names are read as the gateway reads them, and made plain and bounded as a rename saves them", () => {
    expect(identityName("- **Name:** Johnny\n- Name: (pick something you like)\n")).toBe("Johnny");
    expect(identityName(identityFile("New bot", false))).toBe("New bot");
    expect(plainName(`  <b>Jo</b>${String.fromCharCode(0)}\n${RLO}X  `)).toBe("<b>Jo</b> X");
    expect(Array.from(plainName("y".repeat(10_000))!)).toHaveLength(MAX_BOT_NAME_CHARS);
  });
});

describe("F-552: through the client", () => {
  /** A client with one New bot whose IDENTITY.md the test writes, and the gateway's record. */
  async function namingClient(options: { identityFails?: number; owner?: boolean } = {}) {
    const files = { content: "- **Name:** New bot\n" };
    const held = ADMIN_SCOPES;
    const storage = guidesOff(
      memoryStorage({
        connection: JSON.stringify({ url: URL_A, token: null }),
        [tokenKey(URL_A)]: JSON.stringify({
          token: "device-token",
          grantedScopes: held,
          heldScopes: held.filter((scope) => scope !== "operator.admin"),
          adminHeld: true,
        }),
      }),
    );
    const gw = grantingGateway();
    let fails = options.identityFails ?? 0;
    gw.handlers["gateway.identity.get"] = () => {
      if (fails > 0) {
        fails -= 1;
        throw new Error("the gateway was busy");
      }
      return { deviceId: "gw-a" };
    };
    // The gateway runs a message under its idempotency key (`chat-send-handler`, both versions),
    // and stores it with `senderIsOwner` when the sender holds admin; history returns those rows.
    const sent: Array<{ message: string; key: string; at: number }> = [];
    gw.handlers["chat.send"] = (params) => {
      const { message, idempotencyKey } = params as { message: string; idempotencyKey: string };
      sent.push({ message, key: idempotencyKey, at: Date.now() });
      return { runId: idempotencyKey, status: "started" };
    };
    /** Rows of the runs, after the person's messages: what the gateway stored of each run. */
    const later: unknown[] = [];
    gw.handlers["chat.history"] = () => ({
      messages: [
        ...sent.map((each, n) => ({
          role: "user",
          content: each.message,
          timestamp: each.at,
          __openclaw: {
            id: `u-${n}`,
            seq: n + 1,
            idempotencyKey: each.key,
            ...((options.owner ?? true) ? { senderIsOwner: true } : {}),
          },
        })),
        ...later,
      ],
    });
    // The bot's folder, as the gateway lists its files (`workspaceRoot`).
    gw.handlers["agents.files.list"] = () => ({ workspace: "/w/new-bot", files: [] });
    const bots = { name: "New bot" };
    // With a failing identity read, a record kept from before: what Recent changes would list.
    let stored: unknown = options.identityFails
      ? record({
          changes: [
            change({
              bot: "new-bot",
              from: "Old bot",
              to: "New bot",
              at: Date.now(),
              done: Date.now(),
            }),
          ],
        })
      : undefined;
    gw.handlers["agents.list"] = () => ({
      defaultId: "main",
      agents: [{ id: "main" }, { id: "new-bot", name: bots.name, identity: { name: bots.name } }],
    });
    const hashOf = (text: string) => sha256Hex(utf8Bytes(text));
    gw.handlers["agents.files.get"] = () => ({
      workspace: "/w/new-bot",
      file: { missing: false, content: files.content, hash: hashOf(files.content) },
    });
    // The bot's picture is in its config, and the same picture in its own file's Avatar line.
    const picture = `data:image/png;base64,${"A".repeat(3_000)}`;
    let revision = 0;
    gw.handlers["config.get"] = () => ({
      hash: `rev-${revision}`,
      config: {
        agents: {
          entries: {
            "new-bot": { name: bots.name, identity: { name: bots.name, avatar: picture } },
          },
        },
      },
    });
    gw.handlers["config.patch"] = (params) => {
      const { raw, baseHash } = params as { raw: string; baseHash: string };
      if (baseHash !== `rev-${revision}`) throw new Error("config changed since last load");
      const entry = (JSON.parse(raw) as { agents: { entries: Record<string, { name: string }> } })
        .agents.entries["new-bot"]!;
      bots.name = entry.name;
      revision += 1;
      return { ok: true };
    };
    gw.handlers["agents.files.set"] = (params) => {
      const { content, expectedHash } = params as { content: string; expectedHash?: string };
      if (expectedHash !== hashOf(files.content))
        throw new Error('agent file "IDENTITY.md" changed since it was read');
      files.content = content;
      return { ok: true };
    };
    gw.handlers["users.prefs.get"] = () => ({
      status: "ok",
      entries: stored === undefined ? {} : { [NAME_RECORD_KEY]: stored },
    });
    gw.handlers["users.prefs.set"] = (params) => {
      stored = (params as { entries: Record<string, unknown> }).entries[NAME_RECORD_KEY];
      return { status: "ok" };
    };
    const { client } = await openTask({
      gateway: gw,
      storage,
      held,
      key: "agent:new-bot:main",
      // Reads asked again at once: a failing one settles within the test.
      client: { nameClaimDelayMs: 0, readAgainMs: 1 },
    });
    /** The bot edits its file's name line in the run `id`, as the scripted model does. */
    const edit = (id: string, name: string, seq = 1) => {
      const args = {
        path: "IDENTITY.md",
        edits: [{ oldText: "- **Name:** New bot", newText: `- **Name:** ${name}` }],
      };
      gw.emit(
        "agent",
        agentEvent(
          id,
          seq,
          "tool",
          { phase: "start", name: "edit", toolCallId: `e-${id}`, args },
          "agent:new-bot:main",
        ),
      );
      files.content = `- **Name:** ${name}\n`;
      gw.emit(
        "agent",
        agentEvent(
          id,
          seq + 1,
          "tool",
          {
            phase: "result",
            name: "edit",
            toolCallId: `e-${id}`,
            isError: false,
            result: { content: [{ type: "text", text: "Successfully replaced 1 block(s)." }] },
          },
          "agent:new-bot:main",
        ),
      );
    };
    /** The run `id` starts, and its IDENTITY.md is read as the run finds it. */
    const begin = async (id: string) => {
      const reads = gw.calls("agents.files.get").length;
      gw.emit("agent", agentEvent(id, 1, "lifecycle", { phase: "start" }, "agent:new-bot:main"));
      await until(() => gw.calls("agents.files.get").length > reads);
      await sleep(20);
    };
    // Each name check the client begins, with its run: a test waits for the one it asserts on.
    const names = client["botNames"];
    const checks: Array<{ runId: string | undefined; done: Promise<void> }> = [];
    const afterRun = names.afterRun.bind(names);
    names.afterRun = (botId: string, sessionKey: string, runId?: string) => {
      const done = afterRun(botId, sessionKey, runId);
      checks.push({ runId, done });
      return done;
    };
    /** The name check of run `id` has begun and ended, as has any begun meanwhile. */
    const checked = async (id: string) => {
      await until(() => checks.some((each) => each.runId === id), 10_000);
      for (let n = 0; n < checks.length; n += 1) await checks[n]!.done;
    };
    return { client, gw, files, bots, edit, begin, sent, checked, later };
  }

  it("F-552: a name the bot writes in a run this device sent is the person's ask, applied with its file left as the bot wrote it, and Undo puts back the name it names in the Name line alone", async () => {
    const { client, gw, files, bots, edit, begin } = await namingClient();
    try {
      const id = client.sendMessage("agent:new-bot:main", "call yourself Johnny");
      await until(() => gw.calls("chat.send").length === 1);
      await begin(id);
      edit(id, "Johnny", 2);
      gw.emit("agent", agentEvent(id, 4, "lifecycle", { phase: "end" }, "agent:new-bot:main"));
      await until(() => client.state.botNames?.[0]?.status === "renamed");
      expect(client.state.botNames![0]).toMatchObject({
        from: "New bot",
        to: "Johnny",
        whose: "person",
      });
      expect(client.state.botNameRecord?.changes).toHaveLength(1);
      // The bot's own file, as it wrote it: nothing of the settings is copied in.
      expect(files.content).toBe("- **Name:** Johnny\n");
      expect(gw.calls("agents.files.set")).toEqual([]);
      expect(gw.calls("agents.update")).toEqual([]);
      // The bot writes its own picture, theme and emoji, with Windows line ends.
      const picture = `data:image/png;base64,${"A".repeat(3_000)}`;
      files.content = `- **Name:** Johnny\r\n- Theme: tidy\r\n- Emoji: 🦀\r\n- Avatar: ${picture}\r\n`;
      const line = client.state.botNames![0]!;
      await client.undoBotName("new-bot", line.run, "New bot", line.stamp);
      expect(bots.name).toBe("New bot");
      expect(client.state.botNames![0]).toMatchObject({ status: "undone", after: "New bot" });
      expect(files.content).toBe(
        `- **Name:** New bot\r\n- Theme: tidy\r\n- Emoji: 🦀\r\n- Avatar: ${picture}\r\n`,
      );
      expect(gw.calls("agents.update")).toEqual([]);
    } finally {
      client.stop();
    }
  });

  it("F-552: a Code Mode cell's edit of the bot's IDENTITY.md by its absolute path, kept only in history, is the person's rename", async () => {
    const { client, gw, files, begin, later, checked } = await namingClient();
    try {
      await until(
        () => client.state.transcripts["agent:new-bot:main"]?.workspaceRoot === "/w/new-bot",
      );
      const id = client.sendMessage("agent:new-bot:main", "call yourself Johnny");
      await until(() => gw.calls("chat.send").length === 1);
      await begin(id);
      // Live, the stream shows the cell; the call its code made is kept only as history's row.
      gw.emit(
        "agent",
        agentEvent(
          id,
          2,
          "tool",
          { phase: "start", name: "exec", toolCallId: "cell-1", args: { code: "await edit()" } },
          "agent:new-bot:main",
        ),
      );
      files.content = "- **Name:** Johnny\n";
      const edit = {
        id: "cell-1:edit",
        name: "edit",
        args: {
          path: "/w/new-bot/IDENTITY.md",
          edits: [{ oldText: "- **Name:** New bot", newText: "- **Name:** Johnny" }],
        },
      };
      const rows = codeModeRun(id, "call yourself Johnny", [{ cell: "cell-1", calls: [edit] }]);
      // The person's message is the client's own row; the run's rows follow it.
      later.push(...rows.slice(1).map((row) => ({ ...(row as object), timestamp: Date.now() })));
      gw.emit(
        "agent",
        agentEvent(
          id,
          3,
          "tool",
          {
            phase: "result",
            name: "exec",
            toolCallId: "cell-1",
            isError: false,
            result: { content: [] },
          },
          "agent:new-bot:main",
        ),
      );
      gw.emit("agent", agentEvent(id, 4, "lifecycle", { phase: "end" }, "agent:new-bot:main"));
      await checked(id);
      await until(() => client.state.botNames?.[0]?.status === "renamed");
      expect(client.state.botNames![0]).toMatchObject({
        from: "New bot",
        to: "Johnny",
        whose: "person",
      });
      // The conversation draws what it drew before: the cell (Code Mode's calls are the rename's).
      const steps = client.state.transcripts["agent:new-bot:main"]!.runs.find(
        (r) => r.id === id,
      )!.steps;
      expect(steps.map((step) => step.toolCallId)).toEqual(["cell-1"]);
    } finally {
      client.stop();
    }
  });

  it("F-552: a Code Mode cell's edit whose result is an error renames nothing", async () => {
    const { client, gw, files, begin, later, checked } = await namingClient();
    try {
      await until(
        () => client.state.transcripts["agent:new-bot:main"]?.workspaceRoot === "/w/new-bot",
      );
      const id = client.sendMessage("agent:new-bot:main", "call yourself Johnny");
      await until(() => gw.calls("chat.send").length === 1);
      await begin(id);
      files.content = "- **Name:** Johnny\n";
      const edit = {
        id: "cell-1:edit",
        name: "edit",
        isError: true,
        args: {
          path: "/w/new-bot/IDENTITY.md",
          edits: [{ oldText: "- **Name:** New bot", newText: "- **Name:** Johnny" }],
        },
      };
      const rows = codeModeRun(id, "call yourself Johnny", [{ cell: "cell-1", calls: [edit] }]);
      later.push(...rows.slice(1).map((row) => ({ ...(row as object), timestamp: Date.now() })));
      gw.emit("agent", agentEvent(id, 2, "lifecycle", { phase: "end" }, "agent:new-bot:main"));
      await checked(id);
      await sleep(50);
      // Nothing renamed: the one line offers the name the file gives (never silent).
      await until(() => client.state.botNames?.[0]?.status === "found");
      expect(client.state.botNames!.map((each) => each.status)).toEqual(["found"]);
      expect(gw.calls("agents.update")).toEqual([]);
    } finally {
      client.stop();
    }
  });

  it("F-552: a run whose message the gateway didn't store as the owner's renames nothing", async () => {
    const { client, gw, edit, begin, checked } = await namingClient({ owner: false });
    try {
      const id = client.sendMessage("agent:new-bot:main", "call yourself Johnny");
      await until(() => gw.calls("chat.send").length === 1);
      await begin(id);
      edit(id, "Johnny", 2);
      gw.emit("agent", agentEvent(id, 4, "lifecycle", { phase: "end" }, "agent:new-bot:main"));
      await checked(id);
      expect(gw.calls("agents.update")).toEqual([]);
      // Nothing renamed: the one line offers the name the file gives (never silent).
      await until(() => client.state.botNames?.[0]?.status === "found");
      expect(client.state.botNames!.map((each) => each.status)).toEqual(["found"]);
    } finally {
      client.stop();
    }
  });

  it("F-552: a start read served after the run wrote the file finds the run's own name: nothing is renamed", async () => {
    const { client, gw, edit, checked } = await namingClient();
    try {
      const id = client.sendMessage("agent:new-bot:main", "call yourself Johnny");
      await until(() => gw.calls("chat.send").length === 1);
      // The start read is answered only after the run's edit of the file began.
      const read = gw.handlers["agents.files.get"]!;
      const held = deferred<void>();
      gw.handlers["agents.files.get"] = async (params) => {
        await held.promise;
        return read(params);
      };
      gw.emit("agent", agentEvent(id, 1, "lifecycle", { phase: "start" }, "agent:new-bot:main"));
      await until(() => gw.calls("agents.files.get").length === 1);
      edit(id, "Johnny", 2);
      await sleep(20);
      gw.handlers["agents.files.get"] = read;
      held.resolve();
      await sleep(20);
      gw.emit("agent", agentEvent(id, 4, "lifecycle", { phase: "end" }, "agent:new-bot:main"));
      await checked(id);
      expect(gw.calls("agents.update")).toEqual([]);
      // Nothing renamed: the one line offers the name the file gives (never silent).
      await until(() => client.state.botNames?.[0]?.status === "found");
      expect(client.state.botNames!.map((each) => each.status)).toEqual(["found"]);
    } finally {
      client.stop();
    }
  });

  it("F-552: a name another writer put in the file before the run started isn't this run's change", async () => {
    const { client, gw, files, edit, begin, checked } = await namingClient();
    try {
      // Someone else wrote Johnny into the file; the bot's own name is still New bot.
      files.content = "- **Name:** Johnny\n";
      const id = client.sendMessage("agent:new-bot:main", "call yourself Johnny");
      await until(() => gw.calls("chat.send").length === 1);
      await begin(id);
      // The run writes the file, leaving the name as it found it.
      edit(id, "Johnny", 2);
      gw.emit("agent", agentEvent(id, 4, "lifecycle", { phase: "end" }, "agent:new-bot:main"));
      await checked(id);
      expect(gw.calls("agents.update")).toEqual([]);
    } finally {
      client.stop();
    }
  });

  it("F-552: the record is read once the gateway is named, when its first identity read failed", async () => {
    const { client, gw } = await namingClient({ identityFails: 1 });
    try {
      await until(() => client.state.connection.gatewayId === "gw-a", 5_000);
      await until(() => client.state.botNameRecord?.stamp.gatewayId === "gw-a", 5_000);
      expect(client.state.botNameRecord!.changes).toHaveLength(1);
      expect(gw.calls("users.prefs.get").length).toBeGreaterThan(0);
    } finally {
      client.stop();
    }
  });

  it("F-552: a person's message another device sent within the run makes the rename the bot's own", async () => {
    const { client, gw, edit, begin } = await namingClient();
    try {
      const id = client.sendMessage("agent:new-bot:main", "call yourself Johnny");
      await until(() => gw.calls("chat.send").length === 1);
      await begin(id);
      // History, read again as the gateway says a message arrived: this device's message, then
      // one from another device while the run was running.
      const row = (n: number, content: string, extra: Record<string, unknown> = {}) => ({
        role: "user",
        content,
        timestamp: 1_000 + n,
        __openclaw: { id: `u-${n}`, seq: n, ...extra },
      });
      gw.handlers["chat.history"] = () => ({
        messages: [
          row(1, "call yourself Johnny", { idempotencyKey: id, senderIsOwner: true }),
          row(2, "or anything you like"),
        ],
        inFlightRun: { runId: id },
      });
      // The gateway has the other device's message, but no history read has brought it here yet:
      // the run's end reads it before its rename is judged.
      edit(id, "Johnny", 2);
      gw.emit("agent", agentEvent(id, 4, "lifecycle", { phase: "end" }, "agent:new-bot:main"));
      await until(() => client.state.botNames?.[0]?.status === "renamed");
      expect(client.state.botNames![0]).toMatchObject({ to: "Johnny", whose: "bot" });
    } finally {
      client.stop();
    }
  });

  it("F-552: a queued history read cannot confirm a ready snapshot after its socket drops", async () => {
    const { client, gw } = await namingClient();
    const key = "agent:new-bot:main";
    const first = deferred<void>();
    const second = deferred<void>();
    let requests = 0;
    try {
      gw.handlers["chat.history"] = async () => {
        await (++requests === 1 ? first.promise : second.promise);
        return { messages: [] };
      };
      const pending = client["loadTranscript"](key, false, null);
      await until(() => requests === 1);
      const current = client["botNames"]["ctx"].readHistory(key);
      first.resolve();
      await until(() => requests === 2);
      expect(client.state.transcripts[key]?.status).toBe("ready");
      gw.sockets.at(-1)!.close(1006);
      expect(await current).toBe(false);
      await pending;
    } finally {
      first.resolve();
      second.resolve();
      client.stop();
    }
  });

  it("F-552: history places an untimed steer inside the rename run", async () => {
    const { client, gw, edit, begin } = await namingClient();
    const key = "agent:new-bot:main";
    try {
      const id = client.sendMessage(key, "call yourself Johnny");
      await until(() => gw.calls("chat.send").length === 1);
      await begin(id);
      const reply = (seq: number, text: string) => ({
        role: "assistant",
        content: [{ type: "text", text }],
        __openclaw: { id: `a-${seq}`, seq, runId: id },
      });
      gw.handlers["chat.history"] = () => ({
        messages: [
          {
            role: "user",
            content: "call yourself Johnny",
            timestamp: 1001,
            __openclaw: { id: "start", seq: 1, idempotencyKey: id, senderIsOwner: true },
          },
          reply(2, "I can do that."),
          { role: "user", content: "or anything you like", __openclaw: { id: "steer", seq: 3 } },
          reply(4, "Johnny it is."),
        ],
      });
      edit(id, "Johnny", 2);
      gw.emit("agent", agentEvent(id, 4, "lifecycle", { phase: "end" }, key));
      await until(() => client.state.botNames?.[0]?.status === "renamed");
      expect(client.state.transcripts[key]?.items.find((item) => item.steered)).toMatchObject({
        role: "user",
        timestamp: null,
      });
      expect(client.state.botNames![0]).toMatchObject({ to: "Johnny", whose: "bot" });
    } finally {
      client.stop();
    }
  });

  it("F-552: a timed steer into a later run, in the same history read, leaves the rename the person's", async () => {
    const { client, gw, edit, begin } = await namingClient();
    const key = "agent:new-bot:main";
    try {
      const id = client.sendMessage(key, "call yourself Johnny");
      await until(() => gw.calls("chat.send").length === 1);
      await begin(id);
      const reply = (seq: number, runId: string, text: string) => ({
        role: "assistant",
        content: [{ type: "text", text }],
        __openclaw: { id: `a-${seq}`, seq, runId },
      });
      const user = (seq: number, content: string, timestamp: number, extra = {}) => ({
        role: "user",
        content,
        timestamp,
        __openclaw: { id: `u-${seq}`, seq, ...extra },
      });
      // The read at the rename run's end catches up with a later run, steered after this one ended.
      gw.handlers["chat.history"] = () => ({
        messages: [
          user(1, "call yourself Johnny", 1001, { idempotencyKey: id, senderIsOwner: true }),
          reply(2, id, "Johnny it is."),
          user(3, "what's the weather", 5_000),
          reply(4, "later", "Looking."),
          user(5, "in Paris", 5_010),
          reply(6, "later", "Sunny."),
        ],
      });
      edit(id, "Johnny", 2);
      gw.emit("agent", agentEvent(id, 4, "lifecycle", { phase: "end" }, key));
      await until(() => client.state.botNames?.[0]?.status === "renamed");
      expect(client.state.transcripts[key]?.items.find((item) => item.steered)).toMatchObject({
        role: "user",
        timestamp: 5_010,
      });
      expect(client.state.botNames![0]).toMatchObject({ to: "Johnny", whose: "person" });
    } finally {
      client.stop();
    }
  });

  it("F-552: a run whose history can't be read at its end renames nothing: who sent it isn't known", async () => {
    const { client, gw, edit, begin, checked } = await namingClient();
    try {
      const id = client.sendMessage("agent:new-bot:main", "call yourself Johnny");
      await until(() => gw.calls("chat.send").length === 1);
      await begin(id);
      edit(id, "Johnny", 2);
      gw.handlers["chat.history"] = () => {
        throw new Error("the gateway was busy");
      };
      gw.emit("agent", agentEvent(id, 4, "lifecycle", { phase: "end" }, "agent:new-bot:main"));
      await checked(id);
      await sleep(300);
      expect(gw.calls("agents.update")).toEqual([]);
      // Nothing renamed: the one line offers the name the file gives (never silent).
      await until(() => client.state.botNames?.[0]?.status === "found");
      expect(client.state.botNames!.map((each) => each.status)).toEqual(["found"]);
    } finally {
      client.stop();
    }
  });

  it("F-552: a task without live updates has no history read shown to cover the run's end: it renames nothing", async () => {
    const { client, gw, edit, begin, checked } = await namingClient();
    const key = "agent:new-bot:main";
    try {
      // A read fails, and Try again can't start the task's live updates: a read at the run's end
      // then can't be told from a failed one.
      gw.handlers["sessions.messages.subscribe"] = () => {
        throw new Error("the gateway was busy");
      };
      const history = gw.handlers["chat.history"];
      gw.handlers["chat.history"] = () => {
        throw new Error("the gateway was busy");
      };
      client.reloadSession(key);
      await until(() => client.state.transcripts[key]?.status === "error");
      if (history) gw.handlers["chat.history"] = history;
      else delete gw.handlers["chat.history"];
      client.reloadSession(key);
      await until(() => client.state.transcripts[key]?.error === LIVE_UPDATES_NOT_STARTED);
      const id = client.sendMessage(key, "call yourself Johnny");
      await until(() => gw.calls("chat.send").length === 1);
      await begin(id);
      edit(id, "Johnny", 2);
      gw.emit("agent", agentEvent(id, 4, "lifecycle", { phase: "end" }, key));
      await checked(id);
      expect(gw.calls("agents.update")).toEqual([]);
      // Nothing renamed: the one line offers the name the file gives (never silent).
      await until(() => client.state.botNames?.[0]?.status === "found");
      expect(client.state.botNames!.map((each) => each.status)).toEqual(["found"]);
    } finally {
      client.stop();
    }
  });

  it("F-552: a history read that failed and was tried again at once isn't read: it renames nothing", async () => {
    const { client, gw, edit, begin, checked } = await namingClient();
    const key = "agent:new-bot:main";
    let stop = () => {};
    let tries = 0;
    try {
      const id = client.sendMessage(key, "call yourself Johnny");
      await until(() => gw.calls("chat.send").length === 1);
      await begin(id);
      edit(id, "Johnny", 2);
      // A read already on its way when the run ends, answered only after the history read began.
      const history = gw.handlers["chat.history"]!;
      const held = deferred<void>();
      let reads = 0;
      gw.handlers["chat.history"] = async (params) => {
        reads += 1;
        if (reads === 1) {
          await held.promise;
          return history(params);
        }
        // The read asked for at the run's end fails.
        throw new Error("the gateway was busy");
      };
      client.reloadSession(key);
      await until(() => reads === 1);
      gw.emit("agent", agentEvent(id, 4, "lifecycle", { phase: "end" }, key));
      // The history read is queued behind the one on its way.
      await until(() => (client["loads"].get(key)?.again ?? null) !== null);
      // Try again, pressed as soon as the failure shows, sets the task loading.
      stop = client.store.subscribe((state) => {
        if (state.transcripts[key]?.status !== "error") return;
        stop();
        tries += 1;
        client.reloadSession(key);
      });
      held.resolve();
      await checked(id);
      await until(() => !client["loads"].has(key));
      expect(tries).toBe(1);
      expect(gw.calls("agents.update")).toEqual([]);
      // Nothing renamed: the one line offers the name the file gives (never silent).
      await until(() => client.state.botNames?.[0]?.status === "found");
      expect(client.state.botNames!.map((each) => each.status)).toEqual(["found"]);
    } finally {
      stop();
      client.stop();
    }
  });

  it("F-552: a steer this device sent into the run makes the rename the bot's own", async () => {
    const { client, gw, edit, begin } = await namingClient();
    try {
      const key = "agent:new-bot:main";
      const id = client.sendMessage(key, "call yourself Johnny");
      const history = gw.handlers["chat.history"]!;
      gw.handlers["chat.history"] = async (params) => ({
        ...((await history(params)) as object),
        inFlightRun: { runId: id },
      });
      await until(() => gw.calls("chat.send").length === 1);
      await begin(id);
      // Exercise the refresh that can arrive before a steer on a busy runner.
      const loaded = client.state.transcripts[key]?.loadedAt;
      client.reloadSession(key);
      await until(() => client.state.transcripts[key]?.loadedAt !== loaded);
      expect(client.state.transcripts[key]?.runs[0]?.state).toBe("running");
      client.sendMessage(key, "actually, any name you like");
      await until(() => gw.calls("chat.send").length === 2);
      gw.handlers["chat.history"] = history;
      edit(id, "Johnny", 2);
      gw.emit("agent", agentEvent(id, 4, "lifecycle", { phase: "end" }, key));
      await until(() => client.state.botNames?.[0]?.status === "renamed");
      expect(client.state.botNames![0]).toMatchObject({ to: "Johnny", whose: "bot" });
    } finally {
      client.stop();
    }
  });
});

describe("F-026, F-038: a name the person types, through the same rename path", () => {
  it("F-026: a typed name is renamed through the record: the file's Name and the two name fields of the settings, the person's change with the name before, and the line offers Undo", async () => {
    const gw = gateway();
    const me = device(gw);
    await me.engine.rename("pip", "  Maple   Leaf ", "Pip", STAMP);
    expect(gw.state.updates).toEqual(["Maple Leaf"]);
    const kept = gw.kept();
    expect(kept.changes).toHaveLength(1);
    expect(kept.changes[0]).toMatchObject({
      bot: "pip",
      from: "Pip",
      to: "Maple Leaf",
      whose: "person",
      source: null,
    });
    expect(kept.changes[0]!.done).toBe(NOW);
    expect(kept.claims).toEqual([]);
    expect(me.line()).toMatchObject({ status: "renamed", from: "Pip", to: "Maple Leaf" });
    expect(undoable(me, gw)).toBe(true);
    // The file's Name value alone, and only the two name fields of this bot's settings.
    expect(gw.state.file).toBe("- **Name:** Maple Leaf\n");
    expect(gw.state.patches).toEqual([
      { agents: { entries: { pip: { name: "Maple Leaf", identity: { name: "Maple Leaf" } } } } },
    ]);
    expect(gw.state.methods).not.toContain("agents.update");
  });

  it("F-038: Undo puts the name before back, as for a bot's own rename", async () => {
    const gw = gateway();
    const me = device(gw);
    await me.engine.rename("pip", "Maple", "Pip", STAMP);
    const run = gw.kept().changes[0]!.run;
    await me.engine.undo("pip", run, "Pip", STAMP);
    expect(gw.state.updates).toEqual(["Maple", "Pip"]);
    expect(me.line()).toMatchObject({ status: "undone", after: "Pip" });
  });

  it("F-038: a bot renamed elsewhere before the send is said to the field, nothing is sent, and the claim goes", async () => {
    const gw = gateway();
    const me = device(gw, { cached: true });
    // Another writer renames it while the person types: the list this device holds is older.
    gw.state.bots = [bot("pip", "Plum"), bot("otto", "Otto")];
    await expect(me.engine.rename("pip", "Maple", "Pip", STAMP)).rejects.toThrow(
      "Pip was renamed to Plum elsewhere. Press Enter to use yours.",
    );
    expect(gw.state.updates).toEqual([]);
    expect(gw.kept().claims).toEqual([]);
    expect(gw.kept().changes).toEqual([]);
    expect(me.lines()).toEqual([]);
  });

  it("F-038: a field that started from a name the bot no longer has sends nothing", async () => {
    const gw = gateway();
    const me = device(gw);
    await expect(me.engine.rename("pip", "Maple", "Pipkin", STAMP)).rejects.toThrow(
      "Pipkin was renamed to Pip elsewhere. Press Enter to use yours.",
    );
    expect(gw.state.updates).toEqual([]);
    expect(gw.state.sets).toBe(0);
  });

  it("F-026: a name another bot has is refused with the reason, and nothing is sent", async () => {
    const gw = gateway();
    const me = device(gw);
    await expect(me.engine.rename("pip", "otto", "Pip", STAMP)).rejects.toThrow(
      "Another bot is called otto.",
    );
    expect(gw.state.updates).toEqual([]);
  });

  it("F-026: the day's limit on a bot renaming itself doesn't stop the person", async () => {
    const gw = gateway();
    gw.state.record = record({ counts: [{ bot: "pip", day: dayOf(NOW), n: 3 }] });
    const me = device(gw);
    await me.engine.rename("pip", "Maple", "Pip", STAMP);
    expect(gw.state.updates).toEqual(["Maple"]);
    expect(gw.kept().changes[0]).toMatchObject({ to: "Maple", done: NOW });
  });

  it("F-038: a refusal says the gateway's reason, takes the claim back and leaves the conversation's line as it was", async () => {
    const gw = gateway();
    const me = device(gw);
    gw.state.fileSet = "refused";
    await expect(me.engine.rename("pip", "Maple", "Pip", STAMP)).rejects.toThrow("refused");
    expect(gw.kept().claims).toEqual([]);
    expect(gw.kept().changes).toEqual([]);
    expect(me.lines()).toEqual([]);
    expect(gw.state.patches).toEqual([]);
  });

  it("F-038: without admin access nothing is sent", async () => {
    const gw = gateway();
    const me = device(gw, { admin: false });
    await expect(me.engine.rename("pip", "Maple", "Pip", STAMP)).rejects.toThrow(
      "Renaming a bot needs admin access.",
    );
    expect(gw.state.updates).toEqual([]);
    expect(gw.state.sets).toBe(0);
  });

  it("F-026: a field read on another gateway is refused before anything is read or sent", async () => {
    const gw = gateway();
    const me = device(gw);
    await expect(
      me.engine.rename("pip", "Maple", "Pip", { gatewayId: "gw-b", target: 1 }),
    ).rejects.toThrow("This bot was read on another gateway, so nothing was sent.");
    expect(gw.state.gets).toBe(0);
    expect(gw.state.updates).toEqual([]);
  });

  it("F-038: an answer that comes after a switch to another gateway is dropped: no line is left for it", async () => {
    const gw = gateway();
    const me = device(gw);
    let release!: () => void;
    gw.state.hold = new Promise<void>((resolve) => (release = resolve));
    let arrived!: () => void;
    const sent = new Promise<void>((resolve) => (arrived = resolve));
    gw.state.onUpdate = () => arrived();
    const renaming = me.engine.rename("pip", "Maple", "Pip", STAMP);
    await sent;
    me.engine.reset();
    release();
    await expect(renaming).rejects.toThrow();
    expect(me.lines()).toEqual([]);
  });

  it("F-038: a rename typed by hand belongs to the connection it was pressed on: after a reconnect nothing is sent on the new one", async () => {
    const gw = gateway();
    let generation = "1:1";
    const me = device(gw, { generation: () => generation });
    // The claim is written on the first connection; then the socket is replaced.
    gw.state.afterSet = () => (generation = "2:1");
    await expect(me.engine.rename("pip", "Maple", "Pip", STAMP)).rejects.toThrow(
      "The connection changed, so nothing was sent.",
    );
    expect(gw.state.updates).toEqual([]);
    expect(me.lines()).toEqual([]);
  });

  it("F-026: the stamp is checked as each request leaves: a gateway that changed after the claim is sent no rename", async () => {
    const gw = gateway();
    let stamp: GatewayStamp = STAMP;
    const me = device(gw, { stamp: () => stamp });
    gw.state.afterSet = () => (stamp = { gatewayId: "gw-b", target: 1 });
    await expect(me.engine.rename("pip", "Maple", "Pip", STAMP)).rejects.toThrow(
      "The connection changed, so nothing was sent.",
    );
    expect(gw.state.updates).toEqual([]);
  });

  it("F-026: the same name, or an empty one, sends nothing", async () => {
    const gw = gateway();
    const me = device(gw);
    await me.engine.rename("pip", " Pip ", "Pip", STAMP);
    await expect(me.engine.rename("pip", "   ", "Pip", STAMP)).rejects.toThrow(
      "A bot needs a name.",
    );
    expect(gw.state.gets).toBe(0);
    expect(gw.state.updates).toEqual([]);
  });
});

describe("#1646: a rename and its Undo keep the bot's own IDENTITY.md", () => {
  const PICTURE = "data:image/png;base64,AAAA";
  /** A file the bot wrote: CRLF, a bold Name, its own Theme and Emoji, a data-URL Avatar. */
  const authored = (name: string, avatar = PICTURE) =>
    `# IDENTITY.md\r\n\r\n- **Name:** ${name}\r\n- Theme: tidy\r\n- Emoji: 🦀\r\n- Avatar: ${avatar}\r\n`;
  /** The settings as the gateway holds them, without the hash. */
  const settings = (gw: ReturnType<typeof gateway>) =>
    gw.request("config.get", {}).then((each) => (each as { config: unknown }).config);
  const HALF = (to: string, listed: string, why: string, hint: string) =>
    `Its identity file names ${to}, but ${why}the gateway still lists it as ${listed}. ${hint}`;

  it("F-026, F-038: a rename by hand and its Undo change only the Name's value and the two name fields, an Avatar equal to the settings' included; the other bot and siblings untouched; one confirmed entry", async () => {
    const gw = gateway({ file: authored("Vale") });
    // Its settings carry the same picture its own file does.
    gw.state.picture = [PICTURE];
    const before = await settings(gw);
    const me = device(gw);
    await me.engine.rename("pip", "Maple", "Pip", STAMP);
    expect(gw.state.file).toBe(authored("Maple"));
    expect(gw.state.patches).toEqual([
      { agents: { entries: { pip: { name: "Maple", identity: { name: "Maple" } } } } },
    ]);
    const after = (await settings(gw)) as { agents: { entries: Record<string, unknown> } };
    const was = before as { agents: { entries: Record<string, unknown> } };
    expect(after.agents.entries.otto).toEqual(was.agents.entries.otto);
    expect(after.agents.entries.pip).toEqual({
      name: "Maple",
      identity: { name: "Maple", avatar: PICTURE },
    });
    expect(gw.kept().changes).toEqual([
      expect.objectContaining({ from: "Pip", to: "Maple", done: NOW }),
    ]);
    expect(shownChanges(gw.kept().changes, gw.state.bots)).toHaveLength(1);
    // The save was held to the file's own hash, read just before.
    expect(gw.state.fileParams[0]).toMatchObject({
      expectedHash: sha256Hex(utf8Bytes(authored("Vale"))),
    });
    expect(gw.state.fileParams[0]).not.toHaveProperty("expectedMissing");

    const run = gw.kept().changes[0]!.run;
    await me.engine.undo("pip", run, "Pip", STAMP);
    expect(gw.state.file).toBe(authored("Pip"));
    expect(gw.state.bots[0]!.name).toBe("Pip");
    expect(me.line()).toMatchObject({ status: "undone", after: "Pip", error: null });
    expect(gw.state.methods).not.toContain("agents.update");
  });

  it("F-038: an independent avatar path in the file, and settings with no picture, both stay as they were", async () => {
    const gw = gateway({ file: authored("Vale", "avatars/me.png") });
    await device(gw).engine.rename("pip", "Maple", "Pip", STAMP);
    expect(gw.state.file).toBe(authored("Maple", "avatars/me.png"));
    expect(
      ((await settings(gw)) as { agents: { entries: { pip: unknown } } }).agents.entries.pip,
    ).toEqual({
      name: "Maple",
      identity: { name: "Maple" },
    });
  });

  it("F-038: a missing file is created with its Name only, and only after the gateway said it is missing", async () => {
    const gw = gateway();
    gw.state.missing = true;
    await device(gw).engine.rename("pip", "Maple", "Pip", STAMP);
    expect(gw.state.fileParams).toEqual([
      expect.objectContaining({ content: "- **Name:** Maple\n", expectedMissing: true }),
    ]);
    expect(gw.state.fileParams[0]).not.toHaveProperty("expectedHash");
    expect(gw.state.bots[0]!.name).toBe("Maple");
  });

  it("F-038: a malformed read, duplicate Name lines, or a bot the settings don't hold: refused plainly, nothing written, the claim and its entry gone", async () => {
    const cases: Array<[string, (gw: ReturnType<typeof gateway>) => void, string]> = [
      [
        "malformed",
        (gw) => {
          const read = gw.request;
          gw.request = async (method, params) => {
            const answer = await read(method, params);
            if (method !== "agents.files.get") return answer;
            const file = (answer as { file: Record<string, unknown> }).file;
            return { ...(answer as object), file: { ...file, hash: "b".repeat(64) } };
          };
        },
        "Clawtrate couldn't read this bot's identity file exactly as it is, so nothing was changed.",
      ],
      [
        "duplicate",
        (gw) => (gw.state.file = "- Name: Vale\n- **Name:** Vale\n"),
        "This bot's identity file gives its name on more than one line, so Clawtrate didn't change it.",
      ],
      [
        "implicit",
        (gw) => (gw.state.implicit = ["pip"]),
        "This bot isn't in the gateway's settings, so it can't be renamed here.",
      ],
    ];
    for (const [what, set, said] of cases) {
      const gw = gateway();
      set(gw);
      const before = gw.state.file;
      await expect(device(gw).engine.rename("pip", "Maple", "Pip", STAMP), what).rejects.toThrow(
        said,
      );
      expect(gw.state.file, what).toBe(before);
      expect(gw.state.fileSets, what).toEqual([]);
      expect(gw.state.patches, what).toEqual([]);
      expect(gw.kept(), what).toMatchObject({ changes: [], claims: [] });
    }
  });

  it("F-038: another gateway save after the read: the newer bytes survive, the rename says the file changed, and the settings are left alone", async () => {
    const gw = gateway({ file: authored("Vale") });
    gw.state.onFileSet = () => (gw.state.file = authored("Vale").replace("tidy", "neat"));
    await expect(device(gw).engine.rename("pip", "Maple", "Pip", STAMP)).rejects.toThrow(
      "The bot's identity file changed meanwhile, so nothing was changed.",
    );
    expect(gw.state.file).toBe(authored("Vale").replace("tidy", "neat"));
    expect(gw.state.patches).toEqual([]);
    expect(gw.state.methods).not.toContain("config.patch");
    expect(gw.kept()).toMatchObject({ changes: [], claims: [] });
  });

  it("F-038: on OpenClaw 2026.11.10 the save names the workspace it was read from, and a move meanwhile refuses it; 2026.10.6 is sent no such field", async () => {
    const newer = gateway();
    newer.state.onFileSet = () => (newer.state.workspace = "/moved");
    await expect(
      device(newer, { expectedWorkspace: true }).engine.rename("pip", "Maple", "Pip", STAMP),
    ).rejects.toThrow("The bot's identity file changed meanwhile, so nothing was changed.");
    expect(newer.state.patches).toEqual([]);
    const older = gateway();
    await device(older).engine.rename("pip", "Maple", "Pip", STAMP);
    expect(older.state.fileParams[0]).not.toHaveProperty("expectedWorkspace");
    const kept = gateway();
    await device(kept, { expectedWorkspace: true }).engine.rename("pip", "Maple", "Pip", STAMP);
    expect(kept.state.fileParams[0]).toMatchObject({ expectedWorkspace: "/w/pip" });
  });

  it("F-038: an unrelated settings change after the file was saved: said as half made, kept in the record, said again after a restart, and pressing Enter again writes only the settings", async () => {
    const gw = gateway({ file: authored("Vale") });
    // Another writer changes the settings between the file's save and the patch.
    gw.state.onUpdate = () => (gw.state.configRev += 1);
    const me = device(gw);
    await expect(me.engine.rename("pip", "Maple", "Pip", STAMP)).rejects.toThrow(
      HALF(
        "Maple",
        "Pip",
        "the gateway's settings changed meanwhile, so ",
        "Press Enter to finish.",
      ),
    );
    expect(gw.state.file).toBe(authored("Maple"));
    expect(gw.state.bots[0]!.name).toBe("Pip");
    expect(gw.kept().claims).toEqual([]);
    expect(gw.kept().changes).toEqual([expect.objectContaining({ to: "Maple", step: "settings" })]);
    expect(gw.kept().changes[0]!.done).toBeUndefined();
    // Not a change the settings list, with no Undo.
    expect(shownChanges(gw.kept().changes, gw.state.bots)).toEqual([]);

    // After a restart, another device reads the record and says it as it is.
    const later = device(gw);
    await later.engine.loadRecord();
    expect(later.line()).toMatchObject({
      status: "failed",
      to: "Maple",
      error: HALF("Maple", "Pip", "", "Rename it again to finish."),
    });

    // Enter again: the file already names it, so only the settings are written.
    const writes = gw.state.fileSets.length;
    await me.engine.rename("pip", "Maple", "Pip", STAMP);
    expect(gw.state.fileSets).toHaveLength(writes);
    expect(gw.state.bots[0]!.name).toBe("Maple");
    expect(gw.state.file).toBe(authored("Maple"));
  });

  it("F-038: a lost answer to the file's save: nothing more is sent, what each place shows is said, and the claim stays for the record to settle", async () => {
    const gw = gateway({ file: authored("Vale") });
    gw.state.fileSet = "lost";
    await expect(device(gw).engine.rename("pip", "Maple", "Pip", STAMP)).rejects.toThrow(
      "Rename was sent, but it doesn't all show yet. Now its identity file names Maple, its settings name Pip, and the gateway lists it as Pip. Wait a moment, then look again.",
    );
    expect(gw.state.fileSets).toHaveLength(1);
    expect(gw.state.methods).not.toContain("config.patch");
    expect(gw.kept().claims).toEqual([expect.objectContaining({ step: "file" })]);
  });

  it("F-038: a lost answer to the settings' patch is read back: the file, the saved settings and the list all name it, so it is done", async () => {
    const gw = gateway({ file: authored("Vale") });
    gw.state.update = "lost";
    const me = device(gw);
    await me.engine.rename("pip", "Maple", "Pip", STAMP);
    expect(gw.state.patches).toHaveLength(1);
    expect(gw.kept().changes[0]).toMatchObject({ to: "Maple", done: NOW });
    expect(me.line()).toMatchObject({ status: "renamed" });
  });

  it("F-038: the list alone doesn't confirm a rename by hand: a file that names another name when read back is said, and it isn't called done", async () => {
    const gw = gateway({ file: authored("Vale") });
    // The bot puts its old name back in its file just after the save.
    gw.state.onUpdate = () => (gw.state.file = authored("Vale"));
    await expect(device(gw).engine.rename("pip", "Maple", "Pip", STAMP)).rejects.toThrow(
      "Rename was sent, but it doesn't all show yet. Now its identity file names Vale, its settings name Maple, and the gateway lists it as Maple. Wait a moment, then look again.",
    );
    expect(gw.kept().changes[0]!.done).toBeUndefined();
  });

  it("F-038: settings saved but not applied yet: the list doesn't show it, and it isn't called done", async () => {
    const gw = gateway({ file: authored("Vale") });
    gw.state.unapplied = true;
    await expect(device(gw).engine.rename("pip", "Maple", "Pip", STAMP)).rejects.toThrow(
      "Rename was sent, but the gateway's bot list doesn't show Maple yet.",
    );
    expect(gw.kept().changes[0]!.done).toBeUndefined();
    expect(gw.kept().claims).toHaveLength(1);
  });

  it("F-038: two renames pressed at once on two devices: one is written, the other sends nothing", async () => {
    const gw = gateway({ file: authored("Vale") });
    const a = device(gw);
    const b = device(gw);
    const results = await Promise.allSettled([
      a.engine.rename("pip", "Maple", "Pip", STAMP),
      b.engine.rename("pip", "Fern", "Pip", STAMP),
    ]);
    expect(results.filter((each) => each.status === "fulfilled")).toHaveLength(1);
    expect(gw.state.fileSets).toHaveLength(1);
    expect(gw.state.patches).toHaveLength(1);
    expect(gw.state.file).toBe(authored(gw.state.bots[0]!.name));
  });

  it("F-038: Undo whose settings were refused after its file landed stays offered, and pressed again writes only the settings", async () => {
    const gw = gateway({ file: authored("Vale") });
    const me = device(gw);
    await me.engine.rename("pip", "Maple", "Pip", STAMP);
    const run = gw.kept().changes[0]!.run;
    gw.state.onUpdate = () => (gw.state.configRev += 1);
    await expect(me.engine.undo("pip", run, "Pip", STAMP)).rejects.toThrow(
      HALF(
        "Pip",
        "Maple",
        "the gateway's settings changed meanwhile, so ",
        "Press Undo again to finish.",
      ),
    );
    expect(gw.state.file).toBe(authored("Pip"));
    expect(undoable(me, gw)).toBe(true);
    const writes = gw.state.fileSets.length;
    await me.engine.undo("pip", run, "Pip", STAMP);
    expect(gw.state.fileSets).toHaveLength(writes);
    expect(gw.state.bots[0]!.name).toBe("Pip");
    expect(me.line()).toMatchObject({ status: "undone", after: "Pip" });
  });

  it("F-552: a claim expired with only the list matching settles by how far its write got; a claim of an earlier build by the list, as before", () => {
    const claim = (step?: "file" | "settings") => ({
      bot: "pip",
      op: "c".repeat(16),
      run: runTag("run-1"),
      at: NOW - CLAIM_EXPIRY_MS,
      ...(step ? { step } : {}),
    });
    const entry = (step?: "file" | "settings") =>
      change({ at: NOW - CLAIM_EXPIRY_MS, ...(step ? { step } : {}) });
    const of = (step: "file" | "settings" | undefined, name: string) =>
      settled(
        parseNameRecord(record({ changes: [entry(step)], claims: [claim(step)] }), NOW),
        [bot("pip", name)],
        NOW,
      );
    // The list shows the new name.
    expect(of(undefined, "Juniper").changes[0]!.done).toBe(NOW);
    expect(of("settings", "Juniper").changes[0]!.done).toBe(NOW);
    // The file wasn't known to name it: the list alone doesn't make it done.
    expect(of("file", "Juniper")).toMatchObject({ claims: [], counts: [] });
    expect(of("file", "Juniper").changes).toEqual([entry("file")]);
    // The list shows the old name: taken back, unless its file was written (half made).
    expect(of(undefined, "Pip").changes).toEqual([]);
    expect(of("file", "Pip").changes).toEqual([]);
    expect(of("settings", "Pip").changes).toEqual([entry("settings")]);
    // History lists a change by the list alone only where its file was known to name it.
    expect(shownChanges([entry("file")], [bot("pip", "Juniper")])).toEqual([]);
    expect(shownChanges([entry()], [bot("pip", "Juniper")])).toHaveLength(1);
    expect(shownChanges([entry("settings")], [bot("pip", "Juniper")])).toHaveLength(1);
    // A record entry of an earlier build keeps its meaning.
    expect(
      parseNameRecord(record({ changes: [change({ step: "nope" as "file" })] }), NOW).changes,
    ).toEqual([change()]);
  });

  it("#1646 (the pinned limit): a writer outside the gateway's queue that lands between its compare and its write is overwritten, and the save still answers ok", async () => {
    // Recorded as the limit, not as a promise: only a host whose conditional replace every
    // writer respects would keep the outside write.
    const gw = gateway({ file: authored("Vale") });
    gw.state.between = () => (gw.state.file = authored("Vale").replace("tidy", "neat"));
    await device(gw).engine.rename("pip", "Maple", "Pip", STAMP);
    expect(gw.state.file).toBe(authored("Maple"));
  });
});

describe("F-552: a bot's own edit of its IDENTITY.md, from every runtime", () => {
  const ROOT = "/w/pip";
  const DIFF = "@@ -1,2 +1,2 @@\n-- **Name:** Pip\n+- **Name:** Juniper\n - **Creature:** owl\n";
  /** A patch as some runtimes send it: a list of changes, each with its path and diff. */
  const changes = (...list: Array<{ path: string; diff?: string }>): RunStepFacts => ({
    toolName: "apply_patch",
    args: JSON.stringify({
      changes: list.map(({ path, diff }) => ({
        path,
        kind: "update",
        stat: { added: 1, removed: 1 },
        diff: diff ?? DIFF,
      })),
    }),
    ok: true,
  });
  const run = async (steps: RunStepFacts[], workspaceRoot: string | null = ROOT) => {
    const gw = gateway();
    const me = device(gw, { steps, workspaceRoot });
    await me.engine.afterRun("pip", KEY, "run-1");
    return { gw, me };
  };
  const renamed = async (steps: RunStepFacts[], workspaceRoot: string | null = ROOT) => {
    const { gw, me } = await run(steps, workspaceRoot);
    return gw.state.updates.length === 1 && me.line()?.status === "renamed";
  };

  it("F-552: a list of changes whose path is the bot's IDENTITY.md under its folder renames it, as the bot's own doing", async () => {
    const { gw, me } = await run([changes({ path: `${ROOT}/IDENTITY.md` })]);
    expect(gw.state.updates).toEqual(["Juniper"]);
    expect(me.line()).toMatchObject({
      from: "Pip",
      to: "Juniper",
      whose: "bot",
      status: "renamed",
    });
  });

  it("F-552: a list of changes with the bare IDENTITY.md renames it, with or without the folder known", async () => {
    expect(await renamed([changes({ path: "IDENTITY.md" })])).toBe(true);
    expect(await renamed([changes({ path: "IDENTITY.md" })], null)).toBe(true);
  });

  it("F-552: a change that moves IDENTITY.md elsewhere is not the bot's own write; an update with no move is", async () => {
    const moved = (kind: unknown): RunStepFacts => ({
      toolName: "apply_patch",
      args: JSON.stringify({
        changes: [{ path: `${ROOT}/IDENTITY.md`, kind, diff: DIFF }],
      }),
      ok: true,
    });
    expect(await renamed([moved({ type: "update", move_path: `${ROOT}/OLD.md` })])).toBe(false);
    expect(await renamed([moved({ type: "update", movePath: `${ROOT}/OLD.md` })])).toBe(false);
    expect(await renamed([moved({ type: "update", move_path: null })])).toBe(true);
    // In a patch's text too.
    const text = `*** Begin Patch\n*** Update File: IDENTITY.md\n*** Move to: OLD.md\n@@\n-- **Name:** Pip\n+- **Name:** Juniper\n*** End Patch`;
    expect(
      await renamed([{ toolName: "apply_patch", args: JSON.stringify({ input: text }), ok: true }]),
    ).toBe(false);
  });

  it("F-552: an absolute path is the bot's own file only as exactly its folder and /IDENTITY.md", async () => {
    for (const path of [
      // Another bot's folder.
      "/w/otto/IDENTITY.md",
      // A path that only ends with the bot's folder and file.
      `/srv${ROOT}/IDENTITY.md`,
      `${ROOT}/notes/IDENTITY.md`,
      // Never resolved: a way round, a doubled or trailing slash, another case.
      `${ROOT}/notes/../IDENTITY.md`,
      `${ROOT}/./IDENTITY.md`,
      `${ROOT}//IDENTITY.md`,
      `${ROOT}/IDENTITY.md/`,
      `${ROOT}/identity.md`,
      `/W/pip/IDENTITY.md`,
    ])
      expect(await renamed([changes({ path })]), path).toBe(false);
  });

  it("F-552: with the bot's folder not known, an absolute path is not its own file", async () => {
    expect(await renamed([changes({ path: `${ROOT}/IDENTITY.md` })], null)).toBe(false);
    const edit = {
      ...EDIT_OWN,
      args: JSON.stringify({ ...JSON.parse(EDIT_OWN.args!), path: `${ROOT}/IDENTITY.md` }),
    };
    expect(await renamed([edit], null)).toBe(false);
  });

  it("F-552: a list of changes that also changes another file is not the bot's rename", async () => {
    const two: RunStepFacts = {
      toolName: "apply_patch",
      args: JSON.stringify({
        changes: [
          { path: `${ROOT}/IDENTITY.md`, kind: "update", diff: DIFF },
          { path: `${ROOT}/notes.md`, kind: "update", diff: "@@\n-a\n+b\n" },
        ],
      }),
      ok: true,
    };
    expect(await renamed([two])).toBe(false);
    // Nor an empty list, nor a change without a path.
    expect(await renamed([changes()])).toBe(false);
    expect(
      await renamed([
        { toolName: "apply_patch", args: '{"changes":[{"diff":"+- Name: Juniper"}]}', ok: true },
      ]),
    ).toBe(false);
  });

  it("F-552: a change whose diff leaves the Name line as it was names nothing", async () => {
    const other =
      "@@ -1,2 +1,2 @@\n - **Name:** Juniper\n-- **Creature:** owl\n+- **Creature:** fox\n";
    expect(await renamed([changes({ path: `${ROOT}/IDENTITY.md`, diff: other })])).toBe(false);
    const kept =
      "@@\n-- **Name:** Juniper\n-- Creature: owl\n+- **Name:** Juniper\n+- Creature: fox\n";
    expect(await renamed([changes({ path: `${ROOT}/IDENTITY.md`, diff: kept })])).toBe(false);
    expect(nameWritten([changes({ path: `${ROOT}/IDENTITY.md` })], "Juniper", ROOT)).toBe(true);
    expect(nameWritten([changes({ path: `${ROOT}/IDENTITY.md` })], "Juniper")).toBe(false);
  });

  it("F-552: edit and write with the absolute path of the bot's IDENTITY.md rename it", async () => {
    const edit: RunStepFacts = {
      toolName: "edit",
      args: JSON.stringify({
        path: `${ROOT}/IDENTITY.md`,
        oldText: "- **Name:** Pip",
        newText: "- **Name:** Juniper",
      }),
      ok: true,
    };
    const write: RunStepFacts = {
      toolName: "write",
      args: JSON.stringify({ file_path: `${ROOT}/IDENTITY.md`, content: "- **Name:** Juniper\n" }),
      ok: true,
    };
    expect(await renamed([edit])).toBe(true);
    expect(await renamed([write])).toBe(true);
    // Under another bot's folder, neither.
    const elsewhere = (each: RunStepFacts) => ({
      ...each,
      args: each.args!.replace(ROOT, "/w/otto"),
    });
    expect(await renamed([elsewhere(edit)])).toBe(false);
    expect(await renamed([elsewhere(write)])).toBe(false);
  });

  it("F-552: the person's own ask in a list of changes is still the person's", async () => {
    const gw = gateway();
    const me = device(gw, {
      steps: [changes({ path: `${ROOT}/IDENTITY.md` })],
      workspaceRoot: ROOT,
    });
    me.engine.sent(KEY, "run-1", "call yourself Juniper");
    await me.engine.afterRun("pip", KEY, "run-1");
    expect(me.line()).toMatchObject({ whose: "person", status: "renamed" });
    expect(
      judgeRename(
        {
          sentHere: true,
          text: "call yourself Juniper",
          attachments: false,
          steered: false,
          steps: [changes({ path: `${ROOT}/IDENTITY.md` })],
          workspaceRoot: ROOT,
        },
        "Juniper",
      ),
    ).toEqual({ whose: "person", source: null });
  });
});

describe("F-552: an identity file that names the bot otherwise is never silent", () => {
  /** Pip's run ended with Juniper in its file and no write of it seen: the steps show none. */
  const quiet = (options: Parameters<typeof device>[1] = {}) => {
    const gw = gateway();
    const me = device(gw, { steps: [], ...options });
    return { gw, me };
  };
  const found = { botId: "pip", from: "Pip", to: "Juniper", status: "found", whose: "file" };

  it("F-552: the line offers the name once, and nothing is renamed by itself", async () => {
    const { gw, me } = quiet();
    await me.engine.afterRun("pip", KEY, "run-1");
    expect(me.line()).toMatchObject(found);
    expect(gw.state.updates).toEqual([]);
    // Another run with the same name: the same line, still once.
    await me.engine.afterRun("pip", KEY, "run-2");
    expect(me.lines()).toHaveLength(1);
    // Closed, it doesn't come back for that name.
    me.engine.dismiss("pip", me.line()!.run, STAMP);
    await me.engine.afterRun("pip", KEY, "run-3");
    expect(me.lines()).toEqual([]);
    // A run whose history this device couldn't read, nor its start: the same.
    const other = quiet({ history: false });
    await other.me.engine.afterRun("pip", KEY, "run-1");
    expect(other.me.line()).toMatchObject(found);
    const unstarted = quiet({ start: null });
    await unstarted.me.engine.afterRun("pip", KEY, "run-1");
    expect(unstarted.me.line()).toMatchObject(found);
  });

  it("F-552: pressed, it is a rename by hand: one write, then Renamed to with Undo", async () => {
    const { gw, me } = quiet();
    await me.engine.afterRun("pip", KEY, "run-1");
    const line = me.line()!;
    await me.engine.rename("pip", line.to, line.from, line.stamp);
    expect(me.line()).toMatchObject({
      from: "Pip",
      to: "Juniper",
      status: "renamed",
      whose: "person",
    });
    expect(undoable(me, gw)).toBe(true);
    // The file already names it: the settings are the one write.
    expect(gw.state.updates).toEqual(["Juniper"]);
    expect(gw.state.fileSets).toEqual([]);
    // It closed with the press: the next run doesn't offer it again.
    await me.engine.afterRun("pip", KEY, "run-2");
    expect(me.line()?.status).toBe("renamed");
  });

  it("F-552: pressed while another bot has the name, it says the hand rename's refusal", async () => {
    const { gw, me } = quiet();
    await me.engine.afterRun("pip", KEY, "run-1");
    gw.state.bots = gw.state.bots.map((b) => (b.id === "otto" ? { ...b, name: "Juniper" } : b));
    const line = me.line()!;
    await expect(me.engine.rename("pip", line.to, line.from, line.stamp)).rejects.toThrow(
      "Another bot is called Juniper.",
    );
    expect(gw.state.updates).toEqual([]);
  });

  it("F-552: it closes when the bot is renamed some other way, and when the file's name goes back", async () => {
    const renamed = quiet();
    await renamed.me.engine.afterRun("pip", KEY, "run-1");
    renamed.gw.state.bots = renamed.gw.state.bots.map((b) =>
      b.id === "pip" ? { ...b, name: "Maple" } : b,
    );
    renamed.me.engine.onBots(renamed.gw.state.bots);
    expect(renamed.me.lines()).toEqual([]);
    const back = quiet();
    await back.me.engine.afterRun("pip", KEY, "run-1");
    expect(back.me.line()).toMatchObject(found);
    back.gw.state.file = "- **Name:** Pip\n";
    await back.me.engine.afterRun("pip", KEY, "run-2");
    expect(back.me.lines()).toEqual([]);
  });

  it("F-552: never for the gateway's default bot, nor for a name the person undid or declined", async () => {
    const main = quiet();
    main.gw.state.bots = main.gw.state.bots.map((b) =>
      b.id === "pip" ? { ...b, isDefault: true } : b,
    );
    await main.me.engine.afterRun("pip", KEY, "run-1");
    expect(main.me.lines()).toEqual([]);
    const undone = quiet();
    undone.gw.state.record = record({
      changes: [change({ at: NOW - 5_000, done: NOW - 5_000, undone: NOW - 2_000 })],
    });
    await undone.me.engine.loadRecord();
    await undone.me.engine.afterRun("pip", KEY, "run-1");
    expect(undone.me.lines().filter((each) => each.status === "found")).toEqual([]);
    const declined = quiet();
    declined.gw.state.record = record({
      declined: [{ bot: "pip", name: "Juniper", file: FILE_TAG, at: NOW - 1_000 }],
    });
    await declined.me.engine.loadRecord();
    await declined.me.engine.afterRun("pip", KEY, "run-1");
    expect(declined.me.lines()).toEqual([]);
  });
});
