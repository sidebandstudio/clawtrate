// A home that was copied to another Mac (#7319): it runs nothing until the person says that its bots
// work here, and nothing it was copied with starts by itself after that. The serial numbers are made
// up, and every engine's home is a folder of the test.
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { DatabaseSync } from "node:sqlite";
import { ScriptedAgent } from "@clawtrate/agents";
import { expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { COPIED_LINE, readSerial } from "../src/copied.ts";
import { openRecord, startEngine, type StartEngineOptions } from "../src/index.ts";
import { LAN_FOLDER, LAN_KEY_FILE } from "../src/lan/key.ts";
import { runCopied, runLanOn, runPair, runServe, runStatus } from "../src/serve.ts";
import { PortTakenError } from "../src/start.ts";
import { identityOf } from "../src/subscriptions/home.ts";
import { chatEngine, chatService, soon } from "./chat-service-stand-in.ts";
import { addDevice } from "./helpers.ts";
import { connect, freePort, listenOn, owner, SECRET, type Frame, type Peer } from "./socket.ts";

const OLD_MAC = "SERIAL-OF-THE-OLD-MAC";
const NEW_MAC = "SERIAL-OF-THE-NEW-MAC";
const HOUR = 3_600_000;

/** An engine in `home` on the Mac `serial`, and what its agent was given. */
async function on(
  home: string,
  serial: string | undefined,
  more: Partial<StartEngineOptions> = {},
) {
  // The old home can resume both queued messages in the same session.
  const reply = [{ type: "say", pieces: ["Done."] }] as const;
  const agent = new ScriptedAgent({ turns: [reply, reply] });
  let looks = 0;
  Object.assign(agent, { look: async () => ((looks += 1), { found: true, signedIn: true }) });
  const engine = await startEngine({
    ...{ home, ownerSecret: SECRET, agents: new Map([["codex", agent]]), env: {} },
    serial: async () => serial,
    ...more,
  });
  onTestFinished(() => engine.close());
  return {
    engine,
    given: () => agent.started.map(({ text }) => text),
    /** How often the agent's program was started to see how it is. */
    looks: () => looks,
  };
}

async function until(peer: Peer, match: (frame: Frame) => boolean): Promise<Frame> {
  for (;;) {
    const frame = await peer.next();
    if (match(frame)) return frame;
  }
}
let ids = 0;
async function command(peer: Peer, kind: string, payload: Frame): Promise<Frame> {
  const id = `c-${(ids += 1)}`;
  peer.send({ t: "command", id, kind, payload });
  return until(peer, (frame) => frame.t === "result" && frame.id === id);
}
const shellOf = async (peer: Peer): Promise<Frame> => {
  peer.send({ t: "follow", stream: "shell" });
  return until(peer, (frame) => frame.t === "shell");
};
const snapshotOf = async (peer: Peer, taskId: string): Promise<Frame> => {
  peer.send({ t: "follow", stream: "task", taskId });
  return until(peer, (frame) => frame.t === "task.snapshot" && frame.taskId === taskId);
};

/** Rows of a home's record, read while no engine holds it. */
function rows(home: string, sql: string): Frame[] {
  const db = new DatabaseSync(join(home, "record.sqlite"), { readOnly: true });
  try {
    return db.prepare(sql).all() as Frame[];
  } finally {
    db.close();
  }
}

/**
 * A home of the old Mac with a bot, a chat, a paired phone, two messages that wait, a routine that runs
 * once and one that runs every hour, both due an hour ago. Nothing runs in it.
 */
async function oldHome() {
  const home = join(tempDir("copied-"), "home");
  const { engine } = await on(home, OLD_MAC);
  const { engineId } = engine;
  const peer = await owner(engine.port);
  const made = async (kind: string, payload: Frame) =>
    ((await command(peer, kind, payload)).made as string[])[0]!;
  const botId = await made("bot.create", { name: "Ada", job: "Helps.", agent: "codex" });
  peer.send({ t: "follow", stream: "shell" });
  await until(
    peer,
    ({ t, bots }) => t === "shell" && (bots as Frame[]).some(({ status }) => status === "ready"),
  );
  const taskId = await made("task.create", { botId, title: "Plan" });
  const next = Date.now() + HOUR;
  for (const [name, schedule] of [
    ["Send the report", { kind: "once", at: next }],
    ["Water the beds", { kind: "every", ms: HOUR, anchor: next }],
  ] as const)
    await made("checkin.create", { botId, name, text: name, schedule });
  await engine.close();
  const db = new DatabaseSync(join(home, "record.sqlite"));
  const record = openRecord(join(home, "record.sqlite"));
  for (const text of ["Post the news", "And tell Sam"])
    record.commit({
      ...{ id: `waits-${text}`, kind: "message.send", payload: { taskId, text }, at: Date.now() },
    });
  const token = addDevice(record, db, null, ["read", "operate"]);
  db.exec("UPDATE devices SET name = 'iPhone'");
  db.prepare("UPDATE messages SET text = text || ?").run(
    ` clawtrate://file/${engineId}/t/f clawtrate://chat?bot=ada&gateway=${engineId}&task=t` +
      ` https://example.com/?gateway=${engineId} and the id ${engineId}`,
  );
  const due = Date.now() - HOUR;
  db.prepare("UPDATE check_ins SET next_run_at = ?").run(due);
  db.prepare("UPDATE check_ins SET schedule_json = ? WHERE name = 'Send the report'").run(
    JSON.stringify({ kind: "once", at: due }),
  );
  record.close();
  db.close();
  return { home, engineId, taskId, token, next };
}
/** The same home, as another folder. */
function copyOf(home: string): string {
  const to = join(tempDir("copied-"), "home");
  cpSync(home, to, { recursive: true, preserveTimestamps: true });
  return to;
}
const answer = (peer: Peer, here: boolean) => peer.call("copied.answer", { here });
const routines = (home: string) =>
  Object.fromEntries(
    rows(home, "SELECT name, enabled, next_run_at AS next, last_status AS last FROM check_ins").map(
      ({ name, ...row }) => [String(name), row],
    ),
  );

it("#7319: a copy on another Mac runs nothing, can be read, refuses the rest in words, and asks", async () => {
  const { home, engineId, taskId, token } = await oldHome();
  const copy = copyOf(home);
  const { engine, given, looks } = await on(copy, NEW_MAC);
  // Never taken for the engine it was copied from, by any of its devices or by its key.
  expect(engine.engineId).not.toBe(engineId);
  const key = (at: string) => readFileSync(join(at, LAN_FOLDER, LAN_KEY_FILE), "utf8");
  expect(key(copy)).not.toBe(key(home));
  const phone = await connect(engine.port);
  phone.send({ t: "hello", protocol: 1, credential: token });
  expect((await phone.next()).t).toBe("refused");

  const peer = await owner(engine.port);
  const shell = await shellOf(peer);
  expect(shell.copied).toBe("asking");
  // Its own app kept what was typed by the first one's id.
  expect(shell.copiedFrom).toBe(engineId);
  expect(shell.copiedPhones).toBe(true);
  expect(shell.bots).toHaveLength(1);
  // What waited says so, with nothing of it left to start, and its links lead to its own files.
  const chat = await snapshotOf(peer, taskId);
  expect(chat.turns).toMatchObject([
    { status: "failed", failureMessage: COPIED_LINE },
    { status: "failed", failureMessage: COPIED_LINE },
  ]);
  const texts = (chat.messages as Frame[]).map(({ text }) => String(text));
  // Only Clawtrate's own links: other words that name the first engine say what they said.
  const own = engine.engineId;
  expect(texts[0]).toBe(
    `Post the news clawtrate://file/${own}/t/f clawtrate://chat?bot=ada&gateway=${own}&task=t` +
      ` https://example.com/?gateway=${engineId} and the id ${engineId}`,
  );
  for (const [kind, payload] of [
    ["message.send", { taskId, text: "Are you there?" }],
    ["task.create", { botId: "ada", title: "Another" }],
    ["checkin.run", { checkInId: "any" }],
  ] as const) {
    const refused = await command(peer, kind, payload);
    expect(refused, kind).toMatchObject({ ok: false });
    expect(String(refused.reason), kind).toContain("Clawtrate was copied to");
    expect(String(refused.reason), kind).toContain("update Clawtrate");
  }
  // No program is started to see how it is either, and Get help answers with what is known.
  expect(await peer.call("agents.look")).toMatchObject({ ok: false });
  peer.send({ t: "read", id: "help", kind: "help.check", payload: { fresh: true } });
  expect(await until(peer, ({ id }) => id === "help")).toMatchObject({ ok: true });
  expect([given(), looks()]).toEqual([[], 0]);
  await engine.close();
  // Nor after another start, and what the last one left lying about is there until the answer.
  const left = join(copy, "uploads");
  mkdirSync(left);
  const again = await on(copy, NEW_MAC);
  expect((await shellOf(await owner(again.engine.port))).copied).toBe("asking");
  expect(again.engine.engineId).toBe(engine.engineId);
  await again.engine.close();
  expect(again.given()).toEqual([]);
  expect(existsSync(left)).toBe(true);
  for (const routine of Object.values(routines(copy)))
    expect(routine).toMatchObject({ enabled: 1, last: null });
  expect(rows(copy, "SELECT id FROM turns WHERE status IN ('queued', 'running')")).toEqual([]);
});

it("#7319: a copy misses the past runs, switches off the one-time routine and keeps the next hourly slot", async () => {
  const { home, taskId, next } = await oldHome();
  const copy = copyOf(home);
  mkdirSync(join(copy, "uploads"));
  const { engine, given, looks } = await on(copy, NEW_MAC);
  const peer = await owner(engine.port);
  await shellOf(peer);
  expect(looks()).toBe(0);
  expect(await answer(peer, true)).toMatchObject({ ok: true });
  await until(peer, ({ t, copied }) => t === "shell" && copied === undefined);
  // The look and the clearing up that waited for the answer come by themselves.
  await expect.poll(looks).toBeGreaterThan(0);
  await expect.poll(() => existsSync(join(copy, "uploads"))).toBe(false);
  // Said twice, as by two windows: it is so already.
  expect(await answer(peer, true)).toMatchObject({ ok: true });
  expect(await answer(peer, false)).toMatchObject({ ok: false });
  expect(await command(peer, "message.send", { taskId, text: "Are you there?" })).toMatchObject({
    ok: true,
  });
  for (;;) {
    const { turns } = await snapshotOf(peer, taskId);
    if ((turns as Frame[]).at(-1)?.status === "finished") break;
    await until(peer, (frame) => frame.t === "task.events" && frame.taskId === taskId);
  }
  await engine.close();
  expect(given()).toHaveLength(1);
  expect(given()[0]).toContain("Are you there?");
  const { "Send the report": once, "Water the beds": every } = routines(copy);
  expect(once).toEqual({ enabled: 0, next: null, last: "skipped-missed" });
  expect(every).toEqual({ enabled: 1, next, last: "skipped-missed" });
});

it("#7319: a no is kept over a restart and can be changed, for an engine with no window too", async () => {
  const { home } = await oldHome();
  const copy = copyOf(home);
  const platform = process.platform;
  const control = { control: { platform } };
  const first = await on(copy, NEW_MAC, control);
  const run = async (what: (options: Parameters<typeof runStatus>[0]) => Promise<unknown>) => {
    const stdout = new PassThrough();
    await what({ argv: ["--home", copy], personHome: home, platform, stdout });
    return String(stdout.read());
  };
  expect(await run(runStatus)).toContain("clawtrate-engine copied not-here");
  // In the Terminal too nothing opens it to others, but for the app that asks, over SSH.
  await expect(run(runLanOn)).rejects.toThrow(/was copied to/);
  await expect(
    run((options) => runPair({ ...options, argv: [...options.argv, "--host", "a.example.com"] })),
  ).rejects.toThrow(/was copied to/);
  expect(
    await run((options) => runPair({ ...options, argv: [...options.argv, "--here"] })),
  ).toContain("clawtrate://pair?");
  expect(await run((options) => runCopied(options, false))).toContain(
    "don't work on this computer",
  );
  await first.engine.close();
  const second = await on(copy, NEW_MAC, control);
  const peer = await owner(second.engine.port);
  expect((await shellOf(peer)).copied).toBe("not-here");
  expect(await run(runStatus)).not.toContain("not-here");
  expect(String((await command(peer, "task.create", { botId: "ada" })).reason)).toContain(
    "until you let them work there",
  );
  expect(await run((options) => runCopied(options, true))).toContain("work on this computer now");
  await until(peer, ({ t, copied }) => t === "shell" && copied === undefined);
  await second.engine.close();
  expect(second.given()).toEqual([]);
  expect(routines(copy)["Send the report"]).toMatchObject({ last: "skipped-missed" });
});

it("#7319: a restart, another disk or folder, a repaired Mac and a Mac nobody can tell ask nothing", async () => {
  const { home, engineId } = await oldHome();
  for (const [what, moved, serial] of [
    ["a restart", false, OLD_MAC],
    ["a repair of the same disk", false, NEW_MAC],
    ["a restart after it", false, NEW_MAC],
    ["a serial number that can't be read", true, undefined],
    ["a new disk", true, NEW_MAC],
  ] as const) {
    // Copy only after the repair has recorded the new computer.
    const { engine } = await on(moved ? copyOf(home) : home, serial);
    const peer = await owner(engine.port);
    const shell = await shellOf(peer);
    expect([shell.copied, shell.copiedFrom], what).toEqual([undefined, undefined]);
    expect(engine.engineId, what).toBe(engineId);
    await engine.close();
  }
  // The same home does ask once both are others, so the looks above found something to compare.
  const { engine } = await on(copyOf(home), OLD_MAC);
  expect((await shellOf(await owner(engine.port))).copied).toBe("asking");
});

it("#7319: a start that ended before the copy was an engine of its own goes on with it, whatever it can read", async () => {
  const { home, engineId } = await oldHome();
  const copy = copyOf(home);
  const db = new DatabaseSync(join(copy, "record.sqlite"));
  // As that start left it: found, and its key gone already.
  db.exec("INSERT INTO meta (key, value) VALUES ('copied', 'found')");
  db.close();
  rmSync(join(copy, LAN_FOLDER), { recursive: true });
  const { engine, given } = await on(copy, undefined);
  expect(engine.engineId).not.toBe(engineId);
  expect((await shellOf(await owner(engine.port))).copied).toBe("asking");
  expect(given()).toEqual([]);
});

it("#7319: the first engine's port, taken by another program here, doesn't keep a copy from asking", async () => {
  const { home } = await oldHome();
  const port = await freePort();
  const taken = (await listenOn(port))!;
  onTestFinished(() => void taken.close());
  const db = new DatabaseSync(join(home, "record.sqlite"));
  db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('port', ?)").run(port);
  db.close();
  const { engine } = await on(copyOf(home), NEW_MAC);
  expect(engine.port).not.toBe(port);
  expect((await shellOf(await owner(engine.port))).copied).toBe("asking");
});

/** Rows long past their time, of each kind a start or its timers clear away, in a closed home. */
function addPast(home: string, taskId: string): void {
  const db = new DatabaseSync(join(home, "record.sqlite"));
  const [hash, bot] = ["0".repeat(64), "(SELECT bot_id FROM tasks WHERE id = 'T')"];
  const notes = `'bot/' || ${bot} || '/memory/tasks/gone.md'`;
  db.exec(
    `INSERT INTO files (id, task_id, name, type, size, hash, created_at)
       VALUES ('past', 'T', 'Plan.pdf', 'application/pdf', 1, '${hash}', 1);
     INSERT INTO apps (id, bot_id, name, icon, tint, saved, collections_json, version, updated_at,
       removed_at) VALUES ('past', ${bot}, 'Plan', 'list', 'blue', 1, '[]', 1, 1, 1);
     INSERT INTO memory_files (file, hash) VALUES (${notes}, '');
     INSERT INTO meta (key, value) SELECT 'remove-notes:' || ${notes}, bot_sequence || ':archive'
       FROM bots WHERE id = ${bot};
     INSERT INTO unknown_account_log (bot_id, bot_sequence, agent, capability, occurred_at)
       SELECT id, bot_sequence, agent, 'read', 1 FROM bots WHERE id = ${bot};
     INSERT INTO library_skills (id, name, version_id) VALUES ('past', 'plan', 'now');
     INSERT INTO library_versions (id, skill_id, sequence, change, name, hash, size, at)
       VALUES ('before', 'past', 1, 'made', 'plan', '${hash}', 1, 1),
         ('now', 'past', 2, 'edited', 'plan', '${hash}', 1, 2);
     INSERT INTO library_files (version_id, path, hash, size, executable)
       VALUES ('before', 'SKILL.md', '${hash}', 1, 0);`.replaceAll("'T'", `'${taskId}'`),
  );
  db.close();
}
/** Which of them a closed home still has. */
const past = (home: string): string[] =>
  Object.entries({
    attachment: "files WHERE id = 'past'",
    app: "apps WHERE id = 'past'",
    notes: "memory_files WHERE file LIKE '%/gone.md'",
    access: "unknown_account_log",
    skill: "library_files WHERE version_id = 'before'",
  }).flatMap(([kind, from]) => (rows(home, `SELECT 1 FROM ${from}`).length > 0 ? [kind] : []));

it("#7319: nothing that is cleared away with its time goes before the answer, nor after a no", async () => {
  const { home, taskId } = await oldHome();
  addPast(home, taskId);
  const every = ["attachment", "app", "notes", "access", "skill"];
  expect(past(home)).toEqual(every);
  const copy = copyOf(home);
  // The same home on its own Mac: a start clears all of it away.
  await (await on(home, OLD_MAC)).engine.close();
  expect(past(home)).toEqual([]);

  /** A start of the copy, up to the answer `here`, if one is given. */
  const started = async (here?: boolean) => {
    const { engine } = await on(copy, NEW_MAC);
    const peer = await owner(engine.port);
    if (here !== undefined) expect(await answer(peer, here)).toMatchObject({ ok: true });
    await shellOf(peer);
    await engine.close();
    return past(copy);
  };
  expect(await started(), "before the answer").toEqual(every);
  expect(await started(false), "after a no").toEqual(every);
  expect(await started(), "at a start after a no").toEqual(every);
  expect(await started(true), "after a yes").toEqual([]);
});

it("#7319: a copy with no window takes a free port when the usual one is taken, and keeps it", async () => {
  const { home } = await oldHome();
  const copy = copyOf(home);
  const defaultPort = await freePort();
  const taken = (await listenOn(defaultPort))!;
  onTestFinished(() => void taken.close());
  const serve = async (at: string, serial: string, more: readonly string[] = []) => {
    const stop = new AbortController();
    const { engine, closed } = await runServe({
      ...{ argv: ["--home", at, ...more], env: {}, personHome: tempDir("copied-person-") },
      agents: new Map([["codex", new ScriptedAgent({ turns: [] })]]),
      platform: process.platform,
      setUp: {
        home: at,
        platform: "linux",
        start: () => {
          throw new Error("Nothing is set up here.");
        },
      },
      ...{ stdout: new PassThrough(), stop: stop.signal, serial: async () => serial, defaultPort },
    });
    const end = async () => {
      stop.abort();
      await closed;
    };
    onTestFinished(end);
    return { engine, end };
  };
  // Not a copy, or on a port it was given: a taken one is said, as devices may look for it there.
  await expect(serve(home, OLD_MAC)).rejects.toThrow(PortTakenError);
  const first = await serve(copy, NEW_MAC);
  expect(first.engine.port).not.toBe(defaultPort);
  // The standalone engine makes its own owner secret. Ask its local control socket.
  const stdout = new PassThrough();
  await runStatus({
    argv: ["--home", copy, "--json"],
    personHome: home,
    platform: process.platform,
    stdout,
  });
  expect(JSON.parse(String(stdout.read()))).toMatchObject({
    port: first.engine.port,
    copied: "asking",
  });
  await first.end();
  await expect(serve(copy, NEW_MAC, ["--port", String(defaultPort)])).rejects.toThrow(
    PortTakenError,
  );
  const again = await serve(copy, NEW_MAC);
  expect(again.engine.port).toBe(first.engine.port);
});

it("#7319: only the folders that came with the home count as the ones they were, at their new path", async () => {
  const { home } = await oldHome();
  const elsewhere = tempDir("copied-own-");
  const first = await on(home, OLD_MAC);
  const me = await owner(first.engine.port);
  const made = async (kind: string, payload: Frame) =>
    ((await command(me, kind, payload)).made as string[])[0]!;
  const work = await made("subscription.add", { agent: "codex", name: "Work" });
  await made("subscription.add", { agent: "codex", name: "Mine", home: realpathSync(elsewhere) });
  const botId = await made("bot.create", {
    ...{ name: "Bo", job: "Helps.", agent: "codex", subscription: work },
  });
  me.send({ t: "follow", stream: "shell" });
  await until(
    me,
    ({ t, bots }) =>
      t === "shell" &&
      (bots as Frame[]).some(({ id, status }) => id === botId && status === "ready"),
  );
  const taskId = await made("task.create", { botId, title: "Plan" });
  await first.engine.close();
  const named = (of: string, name: string) =>
    rows(
      of,
      `SELECT home, home_identity AS identity, home_changed AS changed FROM subscriptions
         WHERE name = '${name}'`,
    )[0]!;
  const before = named(home, "Work");
  // Another folder stands at the same place on the new Mac, with another sign-in in it.
  const db = new DatabaseSync(join(home, "record.sqlite"));
  db.exec("UPDATE subscriptions SET home_identity = '1:1' WHERE name = 'Mine'");
  db.close();
  const copy = copyOf(home);
  // The first Mac's path leads nowhere here, as where the account has another name.
  rmSync(home, { recursive: true });
  const { engine, given } = await on(copy, NEW_MAC);
  const peer = await owner(engine.port);
  await answer(peer, true);
  expect(await command(peer, "message.send", { taskId, text: "Are you there?" })).toMatchObject({
    ok: true,
  });
  await expect.poll(() => given().join("\n")).toContain("Are you there?");
  await engine.close();
  const at = join(realpathSync(copy), "subscriptions", work);
  expect(named(copy, "Work")).toEqual({
    ...{ home: at, identity: identityOf(statSync(at, { bigint: true })), changed: 0 },
  });
  expect(before.home).not.toBe(at);
  expect(named(copy, "Mine")).toMatchObject({ home: realpathSync(elsewhere), identity: "1:1" });
});

it("#9203: a copy stays off the chat service until its bots work here, and is an engine of its own there", async () => {
  const service = await chatService();
  const old = await chatEngine(service, { serial: OLD_MAC });
  await old.link();
  await old.close();
  const [first] = service.signedIn;
  const times = service.signedIn.length;

  const copy = await chatEngine(service, { home: copyOf(old.home), serial: NEW_MAC });
  await expect(copy.call("start", { service: "slack" })).rejects.toThrow("was copied to");
  copy.clock.advance(HOUR);
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(service.signedIn).toHaveLength(times);

  // The service knows this engine for nobody's: the links stay with the one it was copied from.
  service.ready = { links: [] };
  const calls = service.calls.length;
  expect((await copy.ask("call", "copied.answer", { here: true })).ok).toBe(true);
  await soon(() => expect(service.signedIn).toHaveLength(times + 1));
  expect(service.signedIn.at(-1)).not.toBe(first);
  await soon(() => expect(copy.links()?.links).toMatchObject([{ trouble: "ended" }]));
  expect(service.calls.slice(calls)).toEqual([]);
  expect(service.links.size).toBe(1);
});

it("#7319: a home that is another folder on the same Mac is the same engine: what waited in it runs", async () => {
  const { home, engineId, token, taskId } = await oldHome();
  const moved = copyOf(home);
  const { engine, given } = await on(moved, OLD_MAC);
  expect(engine.engineId).toBe(engineId);
  const phone = await connect(engine.port);
  phone.send({ t: "hello", protocol: 1, credential: token });
  expect((await phone.next()).t).toBe("welcome");
  const peer = await owner(engine.port);
  await expect
    .poll(async () => {
      const { turns } = await snapshotOf(peer, taskId);
      return (turns as Frame[]).map(({ status }) => status);
    })
    .toEqual(["finished", "finished"]);
  expect(given().join("\n")).toContain("Post the news");
  expect(given().join("\n")).toContain("And tell Sam");
  await engine.close();
  expect(rows(moved, "SELECT id FROM turns WHERE failure_message IS NOT NULL")).toEqual([]);
  expect(routines(moved)["Send the report"]).not.toMatchObject({ last: "skipped-missed" });
});

it("#7319: the first start with this keeps the marks and asks nothing, on a home copied before too", async () => {
  const { home, engineId } = await oldHome();
  const db = new DatabaseSync(join(home, "record.sqlite"));
  db.exec("DELETE FROM meta WHERE key = 'computer-marks'");
  db.close();
  const copy = copyOf(home);
  const first = await on(copy, NEW_MAC);
  expect(first.engine.engineId).toBe(engineId);
  expect(await shellOf(await owner(first.engine.port))).not.toHaveProperty("copied");
  await first.engine.close();
  // From then on it is known where it is.
  const next = await on(copyOf(copy), OLD_MAC);
  expect((await shellOf(await owner(next.engine.port))).copied).toBe("asking");
});

it("#7319: the Mac's serial number is kept only as a hash, and nothing an app is sent has either", async () => {
  const { home } = await oldHome();
  const copy = copyOf(home);
  const { engine } = await on(copy, NEW_MAC, { control: { platform: process.platform } });
  const peer = await owner(engine.port);
  await shellOf(peer);
  await peer.call("agents.look");
  peer.send({ t: "read", id: "help", kind: "help.check", payload: {} });
  await until(peer, ({ id }) => id === "help");
  await engine.close();
  const marks = String(rows(copy, "SELECT value FROM meta WHERE key = 'computer-marks'")[0]!.value);
  const { salt, computer, folder } = JSON.parse(marks) as Record<string, string>;
  for (const each of [NEW_MAC, OLD_MAC, salt!, computer!, folder!])
    expect(peer.texts.join("\n")).not.toContain(each);
  for (const name of ["record.sqlite", "record.sqlite-wal"]) {
    const path = join(copy, name);
    if (existsSync(path)) expect(readFileSync(path).includes("SERIAL-OF-THE")).toBe(false);
  }
});

it("#7319: the serial number is taken from what macOS says, and is none where it says nothing of it", async () => {
  const said = (stdout: string) => readSerial(async () => ({ stdout }));
  const entry = `    "IOPlatformUUID" = "11111111-2222"\n    "IOPlatformSerialNumber" = "${NEW_MAC}"\n`;
  expect(await said(entry)).toBe(NEW_MAC);
  for (const none of ["", '"IOPlatformSerialNumber" = ""', '"IOPlatformUUID" = "11111111-2222"'])
    expect(await said(none), none).toBeUndefined();
  expect(await readSerial(() => Promise.reject(new Error("no such program")))).toBeUndefined();
});
