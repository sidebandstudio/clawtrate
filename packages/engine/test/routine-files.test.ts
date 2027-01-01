// The files a routine keeps (#6571), on a whole engine with scripted agents: the exact copy the
// person confirmed goes with each run and on to another bot, across a restart, and one that is gone
// stops the routine until it is chosen again.
import {
  type AgentAdapter,
  type OpenSessionInput,
  ScriptedAgent,
  type TurnInput,
} from "@clawtrate/agents";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { namedFiles, newlyLost } from "../src/checkins/files.ts";
import type { ListedRun } from "../src/checkins/state.ts";
import { startEngine, type CheckIn } from "../src/index.ts";
import { ROUTINE_FILES_MIGRATION } from "../src/schema.ts";
import { CHANGED } from "../src/tools/asking.ts";
import type { FilesForRoutine } from "../src/wire/frames.ts";
import { BEFORE_ROUTINE_FILES, recordPath, testRecord as open } from "./helpers.ts";
import { keepFolderHelper, manualClock, owner, SECRET, type Frame, type Peer } from "./socket.ts";

keepFolderHelper();

const HOUR = 60 * 60_000;
const NAME = "Delivery.xlsx";
const FIRST = "first sheet, 290 in all";
const SECOND = "second sheet, 250 in all";
const HOURLY = { kind: "every", ms: HOUR, anchor: 0 };
const TEXT = `Ask Fern to count ${NAME} and report the total.`;
const MISSING = `${NAME} is missing. Choose it again.`;
const GONE = "A file chosen for this routine isn't here any more. Remove it and add it again.";

let ids = 0;
async function ask(peer: Peer, t: "command" | "call" | "read", kind: string, payload: Frame) {
  const id = `r-${++ids}`;
  peer.send({ t, id, kind, payload });
  for (;;) {
    const frame = await peer.next();
    if (frame.id === id && (frame.t === "result" || frame.t === "answer")) return frame;
  }
}
async function done(...asked: Parameters<typeof ask>): Promise<Frame> {
  const frame = await ask(...asked);
  expect(frame.ok, `${asked[2]}: ${JSON.stringify(frame)}`).toBe(true);
  return frame;
}
const read = async <T>(peer: Peer, kind: string, payload: Frame): Promise<T> =>
  (await done(peer, "read", kind, payload)).value as T;

/** An agent that keeps each turn and session it is given; with `hold`, no turn ends. */
function agent(hold = false) {
  const turns: TurnInput[] = [];
  const opened: OpenSessionInput[] = [];
  /** The session each turn was given in. */
  const sessions = new Map<TurnInput, OpenSessionInput>();
  const adapter: AgentAdapter = {
    kind: "scripted",
    capabilities: () => new ScriptedAgent({ turns: [] }).capabilities(),
    async openSession(input) {
      opened.push(input);
      const say = { type: "say" as const, pieces: ["Got it."] };
      const session = await new ScriptedAgent({
        turns: Array.from({ length: 9 }, () =>
          hold ? [{ type: "pause" as const, ms: 1 }, say] : [say],
        ),
        clock: { sleep: () => new Promise(() => {}) },
      }).openSession(input);
      return {
        subscribe: (listener) => session.subscribe(listener),
        startTurn(turn) {
          turns.push(turn);
          sessions.set(turn, input);
          return session.startTurn(turn);
        },
        steerTurn: (steer) => session.steerTurn(steer),
        interruptTurn: () => session.interruptTurn(),
        respond: (answer) => session.respond(answer),
        close: () => session.close(),
      };
    },
  };
  return { adapter, turns, opened, sessions };
}

/** Nova with two chats that each hold a different file of one name, and Fern, on one engine. */
async function twoChats(permissions: "ask" | "full" = "full") {
  const root = realpathSync.native(tempDir("engine-routine-files-"));
  const home = join(root, "home");
  // A folder of the person's no bot was given, with a file of that name too.
  mkdirSync(join(root, "elsewhere"));
  const other = join(root, "elsewhere", NAME);
  writeFileSync(other, "not this one");
  const before = statSync(other, { bigint: true });
  const untouched = () => {
    const now = statSync(other, { bigint: true });
    expect([now.mtimeNs, now.ctimeNs, now.atimeNs]).toEqual([
      before.mtimeNs,
      before.ctimeNs,
      before.atimeNs,
    ]);
  };
  const clock = manualClock();
  const start = async (hold = false) => {
    const nova = agent(hold);
    const fern = agent();
    const started = await startEngine({
      home,
      ownerSecret: SECRET,
      agents: new Map([
        ["codex", nova.adapter],
        ["claude", fern.adapter],
      ]),
      env: {},
      clock,
      // A start that migrates stays closed for a while on this clock, which only a test moves.
      closedMs: 0,
    });
    onTestFinished(() => started.close());
    return { started, peer: await owner(started.port), nova, fern };
  };
  const first = await start();
  const { peer, nova } = first;
  const bot = async (name: string, kind: string) => {
    const made = await done(peer, "command", "bot.create", {
      ...{ name, job: "", agent: kind, permissions },
    });
    return (made.made as string[])[0]!;
  };
  const novaId = await bot("Nova", "codex");
  const fernId = await bot("Fern", "claude");
  await vi.waitFor(async () => {
    const made = await ask(peer, "command", "task.create", { botId: fernId });
    expect(made.ok).toBe(true);
  });
  const put = async (taskId: string, text: string, to = peer, name = NAME, routine = false) => {
    const bytes = Buffer.from(text);
    const begun = await done(to, "call", "file.put.begin", {
      ...{ taskId, name, size: bytes.length, ...(routine && { routine }) },
    });
    const { uploadId } = begun.value as Frame;
    const piece = { uploadId, offset: 0, bytes: bytes.toString("base64") };
    await done(to, "call", "file.put.piece", piece);
    const ended = await done(to, "call", "file.put.end", { uploadId });
    return String((ended.value as Frame).fileId);
  };
  const chat = async (text: string) => {
    let taskId = "";
    await vi.waitFor(async () => {
      const made = await ask(peer, "command", "task.create", { botId: novaId });
      expect(made.ok).toBe(true);
      taskId = (made.made as string[])[0]!;
    });
    const fileId = await put(taskId, text);
    const before = nova.turns.length;
    await done(peer, "command", "message.send", { taskId, text: "Here.", files: [fileId] });
    await vi.waitFor(() => expect(nova.turns).toHaveLength(before + 1));
    return { taskId, fileId };
  };
  const a = await chat(FIRST);
  const b = await chat(SECOND);
  const stored = (text: string) =>
    join(home, "files", createHash("sha256").update(text).digest("hex"));
  return { home, clock, start, first, novaId, a, b, put, stored, untouched };
}

const create = async (peer: Peer, payload: Frame) =>
  (
    (
      await done(peer, "command", "checkin.create", {
        ...{ name: "Daily stock", text: TEXT, schedule: HOURLY, target: "new-task" },
        ...payload,
      })
    ).made as string[]
  )[0]!;
const routine = (peer: Peer, checkInId: string) =>
  read<CheckIn>(peer, "checkin.get", { checkInId });
const runs = async (peer: Peer, checkInId: string) =>
  (await read<{ runs: ListedRun[] }>(peer, "checkin.runs", { checkInId })).runs;
const given = (turn: TurnInput) =>
  (turn.files ?? []).map((file) => [file.name, readFileSync(file.path, "utf8")]);

/** The tools the agent was given in the session. */
async function toolsOf({ toolServer }: OpenSessionInput) {
  const mcp = new Client({ name: "test", version: "1" });
  await mcp.connect(
    new StreamableHTTPClientTransport(new URL(toolServer!.url), {
      requestInit: { headers: { Authorization: `Bearer ${toolServer!.bearerToken}` } },
    }),
  );
  onTestFinished(() => mcp.close());
  return mcp;
}

describe("a routine's own files", () => {
  it("#6571: a run after a restart, and the bot it asks, get the copy chosen in that chat", async () => {
    const e = await twoChats();
    const { peer } = e.first;
    const found = await read<FilesForRoutine>(peer, "checkin.files", {
      ...{ taskId: e.a.taskId, text: TEXT },
    });
    expect(found).toMatchObject({ uses: [{ id: e.a.fileId, name: NAME }], choose: [] });
    const id = await create(peer, { botId: e.novaId, files: [e.a.fileId] });
    expect(await routine(peer, id)).toMatchObject({ files: [{ name: NAME, size: FIRST.length }] });
    // The routine keeps its copy whatever becomes of the chat.
    await done(peer, "command", "task.delete", { taskId: e.a.taskId });
    await e.first.started.close();

    const { peer: again, nova, fern } = await e.start(true);
    e.clock.advance(HOUR);
    await vi.waitFor(() => expect(nova.turns).toHaveLength(1));
    expect(given(nova.turns[0]!)).toEqual([[NAME, FIRST]]);

    const mcp = await toolsOf(nova.opened[0]!);
    const path = nova.turns[0]!.files![0]!.path;
    const sent = await mcp.callTool({
      name: "message_bot",
      arguments: { bot: "Fern", message: "Count these.", files: [path] },
    });
    expect(sent.isError, JSON.stringify(sent)).not.toBe(true);
    await vi.waitFor(() => expect(fern.turns).toHaveLength(1));
    expect(given(fern.turns[0]!)).toEqual([[NAME, FIRST]]);
    expect((await runs(again, id)).map(({ status }) => status)).toEqual(["sent"]);
    e.untouched();
  });

  it("#9467: a bot is told that its routine doesn't run while its file is missing, listed or changed, and that it does once another is chosen", async () => {
    const e = await twoChats();
    const id = await create(e.first.peer, { botId: e.novaId, files: [e.a.fileId] });
    await e.first.started.close();
    // A held turn keeps the bot's tools open.
    const { peer, nova } = await e.start(true);
    await done(peer, "command", "message.send", { taskId: e.b.taskId, text: "Is it on?" });
    await vi.waitFor(() => expect(nova.turns).toHaveLength(1));
    const mcp = await toolsOf(nova.opened[0]!);
    const call = async (name: string, args: Frame = {}) => {
      const result = await mcp.callTool({ name, arguments: args });
      return (result.content as { text: string }[])[0]!.text;
    };
    const entry = async () => JSON.parse(await call("list_routines")).routines[0] as Frame;
    expect(await entry()).toMatchObject({ state: "on", next_run: expect.any(String) });
    expect(await entry()).not.toHaveProperty("missing_file");

    rmSync(e.stored(FIRST));
    e.clock.advance(HOUR);
    await vi.waitFor(async () => expect(await runs(peer, id)).toHaveLength(1));
    expect(await entry()).toMatchObject({ state: "on", next_run: null, missing_file: MISSING });
    expect(
      await call("change_routine_message", { routine_id: id, message: "Count it." }),
    ).toContain(`it is on, but doesn't run: ${MISSING} Only the person can, on the Routines page.`);

    const fileId = await e.put(e.b.taskId, "third sheet", peer, NAME, true);
    await done(peer, "command", "checkin.update", { checkInId: id, files: [fileId] });
    expect(await entry()).toMatchObject({ state: "on", next_run: expect.any(String) });
    expect(await entry()).not.toHaveProperty("missing_file");
  });

  it("#7940: two names for the same copy need one check per start", async () => {
    const path = join(tempDir("routine-copy-"), NAME);
    const stored = vi.fn(() => path);
    const hash = createHash("sha256").update(FIRST).digest("hex");
    const files = ["a", "b"].map((id) => ({
      id,
      name: id,
      checkInId: "stock",
      type: "text/plain",
      size: FIRST.length,
      hash,
    }));
    const { signal } = new AbortController();
    writeFileSync(path, FIRST);
    expect(await newlyLost(files, stored, signal)).toEqual([]);
    expect(stored).toHaveBeenCalledTimes(1);
    writeFileSync(path, FIRST.replace("290", "999"));
    expect(await newlyLost(files, stored, signal)).toEqual(["a", "b"]);
    expect(stored).toHaveBeenCalledTimes(2);
  });

  it("#7940: Run now and a scheduled run both refuse a shared copy changed without changing its size", async () => {
    const e = await twoChats();
    const { peer, nova } = e.first;
    const manual = await create(peer, { botId: e.novaId, files: [e.a.fileId] });
    const shared = (await routine(peer, manual)).files![0]!.id;
    const scheduled = await create(peer, { botId: e.novaId, files: [shared] });
    const turns = nova.turns.length;
    writeFileSync(e.stored(FIRST), FIRST.replace("290", "999"));

    expect(await ask(peer, "command", "checkin.run", { checkInId: manual })).toMatchObject({
      ok: false,
      reason: MISSING,
    });
    expect(await runs(peer, manual)).toEqual([]);
    e.clock.advance(HOUR);
    await vi.waitFor(async () =>
      expect(await runs(peer, scheduled)).toMatchObject([
        { status: "failed", reason: MISSING, taskId: null, turnId: null },
      ]),
    );
    for (const id of [manual, scheduled])
      expect((await routine(peer, id)).files).toMatchObject([{ lost: true }]);
    expect(nova.turns).toHaveLength(turns);

    // Replacing the bytes for one routine does not silently clear the other's warning.
    const replacement = await e.put(e.b.taskId, FIRST, peer, NAME, true);
    await done(peer, "command", "checkin.update", { checkInId: manual, files: [replacement] });
    await done(peer, "command", "checkin.run", { checkInId: manual });
    await vi.waitFor(() => expect(nova.turns).toHaveLength(turns + 1));
    expect(given(nova.turns.at(-1)!)).toEqual([[NAME, FIRST]]);
    expect((await routine(peer, scheduled)).files).toMatchObject([{ lost: true }]);
  });

  it("#6571: a missing file stops the routine once, by name, until another copy is chosen", async () => {
    const e = await twoChats();
    const { peer, nova } = e.first;
    const id = await create(peer, { botId: e.novaId, files: [e.a.fileId] });
    const kept = (await routine(peer, id)).files![0]!.id;
    const turns = nova.turns.length;
    rmSync(e.stored(FIRST));

    e.clock.advance(HOUR);
    await vi.waitFor(async () => expect(await runs(peer, id)).toHaveLength(1));
    expect((await runs(peer, id))[0]).toMatchObject({
      ...{ status: "failed", reason: MISSING, taskId: null, turnId: null },
    });
    // The times after it pass without another prompt, and Run now says the same.
    e.clock.advance(HOUR);
    await vi.waitFor(async () => expect((await routine(peer, id)).nextRunAt).toBe(3 * HOUR));
    expect(await runs(peer, id)).toHaveLength(1);
    expect(await ask(peer, "command", "checkin.run", { checkInId: id })).toMatchObject({
      ...{ ok: false, reason: MISSING },
    });
    expect(await routine(peer, id)).toMatchObject({ enabled: true, files: [{ lost: true }] });
    expect(nova.turns).toHaveLength(turns);

    // Its other words can change; the file stays missing, never its namesake in the other chat.
    await done(peer, "command", "checkin.update", { checkInId: id, name: "Stock" });
    expect((await routine(peer, id)).files).toMatchObject([{ id: kept, lost: true }]);

    const fileId = await e.put(e.b.taskId, "third sheet", peer, NAME, true);
    await done(peer, "command", "checkin.update", { checkInId: id, files: [fileId] });
    const files = (await routine(peer, id)).files!;
    expect(files).toEqual([
      { ...files[0], name: NAME, size: "third sheet".length, id: expect.not.stringMatching(kept) },
    ]);
    expect(files[0]).not.toHaveProperty("lost");
    // At its next time, not at once.
    expect(nova.turns).toHaveLength(turns);
    e.clock.advance(HOUR);
    await vi.waitFor(() => expect(nova.turns).toHaveLength(turns + 1));
    expect(given(nova.turns.at(-1)!)).toEqual([[NAME, "third sheet"]]);
    e.untouched();
  });

  it("#6571: a namesake the other bot was sent before is not what the routine's run hands on", async () => {
    const e = await twoChats();
    const id = await create(e.first.peer, {
      ...{ botId: e.novaId, target: "one-task", files: [e.a.fileId] },
    });
    await e.first.started.close();
    const { peer, nova, fern } = await e.start(true);
    // Fern's answers start turns of Nova's too, without a file.
    const withFile = (to: typeof nova) => to.turns.filter((turn) => given(turn).length > 0);
    const handOn = async (count: number) => {
      await vi.waitFor(() => expect(withFile(nova)).toHaveLength(count));
      const turn = withFile(nova).at(-1)!;
      const mcp = await toolsOf(nova.sessions.get(turn)!);
      const sent = await mcp.callTool({
        name: "message_bot",
        arguments: { bot: "Fern", message: "Count these.", files: [turn.files![0]!.path] },
      });
      expect(sent.isError, JSON.stringify(sent)).not.toBe(true);
      await vi.waitFor(() => expect(withFile(fern)).toHaveLength(count));
    };
    const { taskId } = e.b;
    const again = await e.put(taskId, SECOND, peer);
    await done(peer, "command", "message.send", { taskId, text: "This one.", files: [again] });
    await handOn(1);
    e.clock.advance(HOUR);
    await handOn(2);
    for (const bot of [nova, fern])
      expect(withFile(bot).map(given)).toEqual([[[NAME, SECOND]], [[NAME, FIRST]]]);
    expect((await runs(peer, id)).map(({ status }) => status)).toEqual(["sent"]);
    e.untouched();
  });

  it("#6571: with both files of a name in one chat, each run gets the chosen one, or doesn't start", async () => {
    const e = await twoChats();
    const { taskId, fileId } = e.a;
    const newer = await e.put(taskId, SECOND);
    await done(e.first.peer, "command", "message.send", { taskId, text: "Too.", files: [newer] });
    const id = await create(e.first.peer, {
      ...{ botId: e.novaId, target: "one-task", files: [fileId] },
    });
    await vi.waitFor(() => expect(e.first.nova.turns).toHaveLength(3));
    await e.first.started.close();

    const { peer, nova } = await e.start();
    for (const run of [1, 2]) {
      e.clock.advance(HOUR);
      await vi.waitFor(() => expect(nova.turns).toHaveLength(run));
      expect(given(nova.turns.at(-1)!)).toEqual([[NAME, FIRST]]);
      await vi.waitFor(async () =>
        expect((await runs(peer, id)).map(({ turn }) => turn?.state)).toEqual(
          Array.from({ length: run }, () => "done"),
        ),
      );
    }
    rmSync(e.stored(FIRST));
    for (const at of [4, 5]) {
      e.clock.advance(HOUR);
      await vi.waitFor(async () => expect((await routine(peer, id)).nextRunAt).toBe(at * HOUR));
    }
    const failed = (await runs(peer, id)).filter(({ status }) => status === "failed");
    expect(failed).toMatchObject([{ reason: MISSING, turnId: null }]);
    expect(nova.turns).toHaveLength(2);
  });

  it("#6571: a file chosen again leaves a routine the person paused as it is, and runs no time that passed", async () => {
    const e = await twoChats();
    const { peer, nova } = e.first;
    const id = await create(peer, { botId: e.novaId, files: [e.a.fileId] });
    const turns = nova.turns.length;
    rmSync(e.stored(FIRST));
    e.clock.advance(HOUR);
    await vi.waitFor(async () => expect(await runs(peer, id)).toHaveLength(1));
    await done(peer, "command", "checkin.disable", { checkInId: id });
    await done(peer, "command", "checkin.update", { checkInId: id, files: [e.b.fileId] });
    const paused = await routine(peer, id);
    expect(paused).toMatchObject({ enabled: false, pausedReason: "person" });
    expect(paused.files![0]).not.toHaveProperty("lost");
    e.clock.advance(3 * HOUR);
    await done(peer, "command", "checkin.enable", { checkInId: id });
    expect(await runs(peer, id)).toHaveLength(1);
    expect(nova.turns).toHaveLength(turns);
    e.clock.advance(HOUR);
    await vi.waitFor(() => expect(nova.turns).toHaveLength(turns + 1));
    expect(given(nova.turns.at(-1)!)).toEqual([[NAME, SECOND]]);
  });

  it("#6571: a file that went back to a draft stays there, and no routine is saved with it", async () => {
    const e = await twoChats();
    const { taskId } = e.a;
    const id = await create(e.first.peer, { botId: e.novaId, files: [e.a.fileId] });
    const kept = (await routine(e.first.peer, id)).files;
    await e.first.started.close();
    const { started, peer } = await e.start(true);
    // One run is under way, so the next message waits with its file, which a routine may be given.
    await done(peer, "command", "message.send", { taskId, text: "Wait." });
    const fileId = await e.put(taskId, "draft sheet", peer);
    const sent = await done(peer, "command", "message.send", {
      taskId,
      text: "Mine.",
      files: [fileId],
    });
    const { choose } = await read<FilesForRoutine>(peer, "checkin.files", { taskId, text: TEXT });
    expect(choose[0]!.files.map((file) => file.id)).toEqual([fileId, e.a.fileId]);

    // Another device takes the message back before the save.
    const other = await owner(started.port);
    await done(other, "command", "queued.take-back", { messageId: (sent.made as string[])[0] });
    const words = { botId: e.novaId, name: "Stock", text: TEXT, schedule: HOURLY };
    const saves: [string, Frame][] = [
      ["checkin.create", { ...words, files: [fileId] }],
      ["checkin.update", { checkInId: id, files: [fileId] }],
      [
        "checkin.update",
        { checkInId: id, name: "Other", files: [...kept!.map((f) => f.id), fileId] },
      ],
    ];
    for (const [kind, payload] of saves)
      expect(await ask(peer, "command", kind, payload), kind).toMatchObject({
        ...{
          ok: false,
          reason: `${NAME} isn't in this chat any more. Choose it again or remove it.`,
        },
      });
    expect(await routine(peer, id)).toMatchObject({ name: "Daily stock", files: kept });
    const { checkIns } = await read<{ checkIns: CheckIn[] }>(peer, "checkins.list", {});
    expect(checkIns.map((each) => each.id)).toEqual([id]);
    const gone = await read<FilesForRoutine>(peer, "checkin.files", { taskId, text: TEXT });
    expect(gone).toMatchObject({ uses: [{ id: e.a.fileId }], choose: [] });
    await started.close();

    // The draft still has it after a restart: the same id, the same bytes.
    const { peer: again, nova } = await e.start();
    await done(again, "command", "message.send", { taskId, text: "Mine.", files: [fileId] });
    await vi.waitFor(() => expect(nova.turns.flatMap(given)).toContainEqual([NAME, "draft sheet"]));
    expect((await routine(again, id)).files).toEqual(kept);
  });

  it("#6571: only a file added for a routine goes with its save, not one that waits for a message", async () => {
    const e = await twoChats();
    const { peer, nova } = e.first;
    const { taskId } = e.b;
    const waiting = await e.put(taskId, "for a message");
    const added = await e.put(taskId, "for the routine", peer, NAME, true);
    const words = { botId: e.novaId, name: "Stock", text: TEXT, schedule: HOURLY };
    expect(
      await ask(peer, "command", "checkin.create", { ...words, files: [added, waiting] }),
    ).toMatchObject({ ok: false });
    // Refused whole: the one added is still there for the next save.
    const id = await create(peer, { botId: e.novaId, files: [added] });
    const turns = nova.turns.length;
    e.clock.advance(HOUR);
    await vi.waitFor(() => expect(nova.turns).toHaveLength(turns + 1));
    expect(given(nova.turns.at(-1)!)).toEqual([[NAME, "for the routine"]]);
    expect((await routine(peer, id)).files).toMatchObject([{ from: added }]);
    await done(peer, "command", "message.send", { taskId, text: "And.", files: [waiting] });
    await vi.waitFor(() => expect(given(nova.turns.at(-1)!)).toEqual([[NAME, "for a message"]]));
  });

  it("#6571: Run now finds a file gone and names it, and the next time says nothing more", async () => {
    const e = await twoChats();
    const { peer, nova } = e.first;
    const id = await create(peer, { botId: e.novaId, files: [e.a.fileId] });
    const turns = nova.turns.length;
    rmSync(e.stored(FIRST));
    expect(await ask(peer, "command", "checkin.run", { checkInId: id })).toMatchObject({
      ...{ ok: false, reason: MISSING },
    });
    e.clock.advance(HOUR);
    await vi.waitFor(async () => expect((await routine(peer, id)).nextRunAt).toBe(2 * HOUR));
    expect(await runs(peer, id)).toEqual([]);
    expect(nova.turns).toHaveLength(turns);
  });

  it("#6571: a reviewed run is given the files it was reviewed with, and a file changed or gone since starts nothing", async () => {
    const e = await twoChats();
    const { peer, nova } = e.first;
    const id = await create(peer, { botId: e.novaId, files: [e.a.fileId] });
    const review = () =>
      read<CheckIn & { runGuard: string }>(peer, "checkin.get", { checkInId: id, review: true });
    const press = ({ runGuard }: { runGuard: string }) =>
      ask(peer, "command", "checkin.run.reviewed", { checkInId: id, runGuard });
    const turns = nova.turns.length;
    const before = await review();
    expect(before.files).toMatchObject([{ name: NAME, size: FIRST.length }]);

    // A file of the same name takes its place in another window, with not a word changed.
    await done(peer, "command", "checkin.update", { checkInId: id, files: [e.b.fileId] });
    expect(await press(before)).toMatchObject({
      ...{ ok: false, reason: "the routine has changed since." },
    });
    expect(nova.turns).toHaveLength(turns);
    expect(await press(await review())).toMatchObject({ ok: true, runOutcome: "sent" });
    await vi.waitFor(() => expect(nova.turns).toHaveLength(turns + 1));
    expect(given(nova.turns.at(-1)!)).toEqual([[NAME, SECOND]]);

    // Gone between the review and the press: named at that press, and at the next.
    await vi.waitFor(async () => expect((await runs(peer, id))[0]?.turn?.state).toBe("done"));
    const last = await review();
    rmSync(e.stored(SECOND));
    for (const reviewed of [last, await review()])
      expect(await press(reviewed)).toMatchObject({ ok: false, reason: MISSING });
    expect((await review()).files).toMatchObject([{ name: NAME, lost: true }]);
    expect(await press(await review())).toMatchObject({ ok: false, reason: MISSING });
    expect(nova.turns).toHaveLength(turns + 1);
    expect(await runs(peer, id)).toHaveLength(1);
  });

  it("#6571: two files of one name in a chat are the person's to tell apart", async () => {
    const e = await twoChats();
    const { peer } = e.first;
    const newer = await e.put(e.a.taskId, SECOND);
    await done(peer, "command", "message.send", {
      ...{ taskId: e.a.taskId, text: "And this.", files: [newer] },
    });
    const found = await read<FilesForRoutine>(peer, "checkin.files", {
      ...{ taskId: e.a.taskId, text: TEXT },
    });
    expect(found).toMatchObject({
      uses: [],
      choose: [{ name: NAME, files: [{ id: newer }, { id: e.a.fileId }] }],
    });
  });

  it("#6571: a routine its bot makes keeps the file its words name, and asks which of two", async () => {
    const e = await twoChats();
    await e.first.started.close();
    const { peer, nova } = await e.start(true);
    const { taskId } = e.a;
    await done(peer, "command", "message.send", { taskId, text: "Do that every day." });
    await vi.waitFor(() => expect(nova.turns).toHaveLength(1));
    const mcp = await toolsOf(nova.opened[0]!);
    const schedule = async (files?: string[]) => {
      const result = await mcp.callTool({
        name: "schedule_check_in",
        arguments: {
          text: TEXT,
          every_minutes: 60,
          new_task_each_time: true,
          ...(files && { files }),
        },
      });
      return { error: result.isError === true, text: JSON.stringify(result.content) };
    };
    expect(await schedule([e.b.fileId])).toMatchObject({ error: true });
    expect(await schedule()).toMatchObject({ error: false });
    const all = async () =>
      (await read<{ checkIns: { id: string }[] }>(peer, "checkins.list", { botId: e.novaId }))
        .checkIns;
    const [made] = await all();
    expect((await routine(peer, made!.id)).files).toMatchObject([{ from: e.a.fileId, name: NAME }]);

    // Another of that name comes into the chat: the bot is told to ask, and nothing is made.
    const newer = await e.put(taskId, SECOND, peer);
    await done(peer, "command", "message.send", { taskId, text: "And this.", files: [newer] });
    const unsure = await schedule();
    expect(unsure.error).toBe(true);
    for (const said of [newer, e.a.fileId, "Ask the person which one"])
      expect(unsure.text).toContain(said);
    expect(await all()).toHaveLength(1);
    expect(await schedule([newer])).toMatchObject({ error: false });
    const second = (await all()).find(({ id }) => id !== made!.id)!;
    expect((await routine(peer, second.id)).files).toMatchObject([{ from: newer }]);
  });

  it.each(["replaced", "added", "unchanged"])(
    "#7080: Allow covers just the files present when the bot asked to schedule a routine (queued file %s)",
    async (change) => {
      const e = await twoChats("ask");
      await e.first.started.close();
      const { peer, nova } = await e.start(true);
      const made = await done(peer, "command", "task.create", { botId: e.novaId });
      const taskId = (made.made as string[])[0]!;
      await done(peer, "command", "message.send", { taskId, text: "Do that every day." });
      await vi.waitFor(() => expect(nova.turns).toHaveLength(1));
      const mcp = await toolsOf(nova.opened[0]!);
      const queue = async (bytes: string) => {
        const fileId = await e.put(taskId, bytes, peer);
        const sent = await done(peer, "command", "message.send", {
          taskId,
          text: "For later.",
          files: [fileId],
        });
        return { fileId, messageId: (sent.made as string[])[0]! };
      };
      const back = (messageId: string) => done(peer, "command", "queued.take-back", { messageId });
      const first = change === "added" ? undefined : await queue(FIRST);
      const result = mcp.callTool({
        name: "schedule_check_in",
        arguments: { text: TEXT, every_minutes: 60, new_task_each_time: true },
      });
      peer.send({ t: "follow", stream: "shell" });
      let request: Frame | undefined;
      while (!request) {
        const frame = await peer.next();
        if (frame.t !== "shell") continue;
        const task = (frame.tasks as Frame[]).find(({ id }) => id === taskId);
        request = (task?.openRequests as Frame[] | undefined)?.[0];
      }
      peer.send({ t: "unfollow", stream: "shell" });

      if (change === "replaced") await back(first!.messageId);
      const waiting = change === "unchanged" ? first! : await queue(SECOND);
      await done(peer, "command", "request.answer", {
        ...request,
        answer: { optionId: "allow_once" },
      });
      const answer = await result;
      const { checkIns } = await read<{ checkIns: { id: string }[] }>(peer, "checkins.list", {});
      // Its file is still on the waiting message, which the person can take back.
      const found = await read<FilesForRoutine>(peer, "checkin.files", { taskId, text: TEXT });
      expect(found.uses).toMatchObject([{ id: waiting.fileId }]);
      await back(waiting.messageId);
      if (change === "unchanged") {
        expect(answer.isError).not.toBe(true);
        expect(checkIns).toHaveLength(1);
        expect((await routine(peer, checkIns[0]!.id)).files).toMatchObject([
          { from: first!.fileId },
        ]);
      } else {
        expect(checkIns).toEqual([]);
        expect(answer).toMatchObject({ isError: true, content: [{ text: CHANGED }] });
      }
    },
  );

  it("#6571: a copy of a routine, also one just deleted, keeps the same bytes", async () => {
    const e = await twoChats();
    const { peer, nova } = e.first;
    const id = await create(peer, { botId: e.novaId, files: [e.a.fileId] });
    const [kept] = (await routine(peer, id)).files!;
    expect(kept).toMatchObject({ from: e.a.fileId });
    await done(peer, "command", "checkin.remove", { checkInId: id });
    const copy = await create(peer, { botId: e.novaId, files: [kept!.id] });
    const turns = nova.turns.length;
    e.clock.advance(HOUR);
    await vi.waitFor(() => expect(nova.turns).toHaveLength(turns + 1));
    expect(given(nova.turns.at(-1)!)).toEqual([[NAME, FIRST]]);
    expect((await routine(peer, copy)).files).toMatchObject([{ from: kept!.id }]);
  });

  it("#6571: a routine from before is the same after the upgrade, with no files", async () => {
    const e = await twoChats();
    const id = await create(e.first.peer, { botId: e.novaId });
    const before = await routine(e.first.peer, id);
    await e.first.started.close();
    const db = new DatabaseSync(join(e.home, "record.sqlite"));
    db.exec(BEFORE_ROUTINE_FILES);
    db.prepare("UPDATE meta SET value = ? WHERE key = 'schema_version'").run(
      String(ROUTINE_FILES_MIGRATION - 1),
    );
    db.close();
    const { peer } = await e.start();
    expect(await routine(peer, id)).toEqual(before);
    expect(before).not.toHaveProperty("files");
  });

  it("#7062: a file added for a routine and saved over an hour later is refused with what to do, and added again it is kept", async () => {
    const e = await twoChats();
    const { peer } = e.first;
    const id = await create(peer, { botId: e.novaId, files: [e.a.fileId] });
    const [kept] = (await routine(peer, id)).files!;
    const add = () => e.put(e.b.taskId, "third sheet", peer, NAME, true);
    const added = await add();
    e.clock.advance(HOUR + 60_000);
    for (const [kind, payload] of [
      ["checkin.create", { botId: e.novaId, name: "Stock", text: TEXT, schedule: HOURLY }],
      ["checkin.update", { checkInId: id }],
    ] as const)
      expect(await ask(peer, "command", kind, { ...payload, files: [added] })).toMatchObject({
        ...{ ok: false, reason: GONE },
      });
    expect((await routine(peer, id)).files).toEqual([kept]);
    // A chat's message says what it did.
    expect(
      await ask(peer, "command", "message.send", {
        ...{ taskId: e.b.taskId, text: "Here.", files: [added] },
      }),
    ).toMatchObject({ ok: false, reason: "That file is not in this task." });

    await done(peer, "command", "checkin.update", { checkInId: id, files: [await add()] });
    expect((await routine(peer, id)).files).toMatchObject([{ size: "third sheet".length }]);
  });

  it("#6571: a routine takes only files of its bot's own chats, and none without them runs as before", async () => {
    const e = await twoChats();
    const { peer, nova } = e.first;
    const turns = nova.turns.length;
    const refused = await ask(peer, "command", "checkin.create", {
      ...{ botId: e.novaId, name: "Stock", text: TEXT, schedule: HOURLY },
      files: [join(e.home, "..", "elsewhere", NAME)],
    });
    expect(refused).toMatchObject({ ok: false, reason: GONE });
    const id = await create(peer, { botId: e.novaId, target: "one-task" });
    expect(await routine(peer, id)).not.toHaveProperty("files");
    e.clock.advance(HOUR);
    await vi.waitFor(() => expect(nova.turns).toHaveLength(turns + 1));
    expect(nova.turns.at(-1)!.files ?? []).toEqual([]);
  });
});

it("#6571: every file the words name is given, and what is past the most is counted", () => {
  const path = recordPath();
  const record = open(path);
  const db = new DatabaseSync(path);
  onTestFinished(() => db.close());
  const { made } = record.commit({
    ...{ id: "task", kind: "task.create", payload: { botId: "bot-1" }, at: 1 },
  }).receipt;
  const taskId = made[0]!;
  db.prepare(
    `INSERT INTO messages (id, task_id, role, text, status, created_at, ordinal)
     VALUES ('m', ?, 'person', 'Here.', 'sent', 1, 99)`,
  ).run(taskId);
  const add = db.prepare(
    `INSERT INTO files (id, task_id, message_id, name, type, size, hash, created_at)
     VALUES (?, ?, 'm', ?, 'text/plain', 1, ?, 1)`,
  );
  /** `each` different files of every name from `from` to `to`. */
  const files = (kind: string, from: number, to: number, each = 1) => {
    for (let n = from; n < to; n += 1)
      for (let k = 0; k < each; k += 1)
        add.run(`${kind}${n}-${k}`, taskId, `${kind}${n}.csv`, `${n}${k}`);
  };
  const names = (kind: string, count: number) =>
    Array.from({ length: count }, (_, n) => `${kind}${n}.csv`).join(" ");
  const named = (text: string) => {
    const answer = record.readers()["checkin.files"]!({ taskId, text });
    if ("refused" in answer) throw new Error(answer.refused);
    return answer.value as FilesForRoutine;
  };
  files("a", 0, 11);
  files("b", 0, 11, 2);
  const eleven = named(`${names("a", 11)} ${names("b", 11)}`);
  expect(eleven.uses.map(({ name }) => name)).toEqual(names("a", 11).split(" "));
  expect(eleven.choose.map(({ name }) => name)).toEqual(names("b", 11).split(" "));
  expect(eleven).not.toHaveProperty("more");

  // Bounded, and never silently: names left out, and older files of a name.
  files("a", 11, 70);
  files("c", 0, 12, 25);
  const many = named(names("a", 70));
  expect(many.uses).toHaveLength(50);
  expect(many.more).toBe(20);
  const groups = named(names("c", 12));
  expect(groups.choose.flatMap((group) => group.files).length).toBeLessThanOrEqual(200);
  expect(groups.choose[0]).toMatchObject({ more: 5 });
  expect(groups.choose.length + (groups.more ?? 0)).toBe(12);
  expect(groups.choose.every((group) => group.files.length > 1)).toBe(true);
});

it("#6571: a file is named by its whole name alone, the longer of two first", () => {
  const files = [{ name: "plan.pdf" }, { name: "Old plan.pdf" }, { name: "sum.xlsx" }];
  const uses = (text: string) => namedFiles(text, files).uses.map(({ name }) => name);
  expect(uses("Read Old plan.pdf.")).toEqual(["Old plan.pdf"]);
  expect(uses('Use "SUM.XLSX", then plan.pdf')).toEqual(["sum.xlsx", "plan.pdf"]);
  expect(uses("my-plan.pdf, plan.pdf.bak, docs/plan.pdf and the plan")).toEqual([]);
});

it("#6571: a moved routine keeps the file name and only a type this engine serves", () => {
  const record = open(recordPath());
  const files = [
    { name: "a".repeat(255), type: "unknown/" + "x".repeat(600), size: Number.MAX_SAFE_INTEGER },
    { name: "book.pdf", type: "application/pdf", size: 125 },
  ];
  const source = "moved:routine:stock";
  const { receipt } = record.commit({
    id: "effect:import:1:schedule:a",
    kind: "checkin.create",
    payload: {
      botId: "bot-1",
      name: "Stock",
      text: TEXT,
      schedule: HOURLY,
      target: "new-task",
      source,
      lostFiles: files,
    },
    at: 1,
  });
  expect(receipt.error).toBeNull();
  expect(record.view((state) => state.checkInOfSource(source))?.files).toMatchObject([
    { ...files[0], type: "application/octet-stream", size: 0, lost: true },
    { ...files[1], lost: true },
  ]);
});
