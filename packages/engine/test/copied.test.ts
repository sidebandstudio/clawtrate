// A home that was copied to another Mac (#7319): it runs nothing until the person says that its bots
// work here, and nothing it was copied with starts by itself after that. The serial numbers are made
// up, and every engine's home is a folder of the test.
import { cpSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { DatabaseSync } from "node:sqlite";
import { ScriptedAgent } from "@clawtrate/agents";
import { expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { COPIED_LINE, macSerial } from "../src/copied.ts";
import { openRecord, startEngine, type StartEngineOptions } from "../src/index.ts";
import { LAN_FOLDER, LAN_KEY_FILE } from "../src/lan/key.ts";
import { runCopied, runStatus } from "../src/serve.ts";
import { addDevice } from "./helpers.ts";
import { connect, owner, SECRET, type Frame, type Peer } from "./socket.ts";

const OLD_MAC = "SERIAL-OF-THE-OLD-MAC";
const NEW_MAC = "SERIAL-OF-THE-NEW-MAC";
const HOUR = 3_600_000;

/** An engine in `home` on the Mac `serial`, and what its agent was given. */
async function on(
  home: string,
  serial: string | undefined,
  more: Partial<StartEngineOptions> = {},
) {
  const agent = new ScriptedAgent({ turns: [[{ type: "say", pieces: ["Done."] }]] });
  const engine = await startEngine({
    ...{ home, ownerSecret: SECRET, agents: new Map([["codex", agent]]), env: {} },
    serial: async () => serial,
    ...more,
  });
  onTestFinished(() => engine.close());
  return { engine, given: () => agent.started.map(({ text }) => text) };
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
  db.prepare("UPDATE messages SET text = text || ?").run(` clawtrate://file/${engineId}/t/f`);
  const due = Date.now() - HOUR;
  db.prepare("UPDATE check_ins SET next_run_at = ?").run(due);
  db.prepare("UPDATE check_ins SET schedule_json = ? WHERE name = 'Send the report'").run(
    JSON.stringify({ kind: "once", at: due }),
  );
  record.close();
  db.close();
  return { home, engineId, taskId, token };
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
  const { engine, given } = await on(copy, NEW_MAC);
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
  expect(shell.bots).toHaveLength(1);
  // What waited says so, with nothing of it left to start, and its links lead to its own files.
  const chat = await snapshotOf(peer, taskId);
  expect(chat.turns).toMatchObject([
    { status: "failed", failureMessage: COPIED_LINE },
    { status: "failed", failureMessage: COPIED_LINE },
  ]);
  const texts = (chat.messages as Frame[]).map(({ text }) => String(text));
  expect(texts[0]).toBe(`Post the news clawtrate://file/${engine.engineId}/t/f`);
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
  expect(await peer.call("agents.look")).toMatchObject({ ok: false });
  expect(given()).toEqual([]);
  await engine.close();
  // Nor after another start, and a routine that is due stays as it was until the answer.
  const again = await on(copy, NEW_MAC);
  expect((await shellOf(await owner(again.engine.port))).copied).toBe("asking");
  expect(again.engine.engineId).toBe(engine.engineId);
  await again.engine.close();
  expect(again.given()).toEqual([]);
  expect(routines(copy)["Send the report"]).toMatchObject({ enabled: 1, last: null });
});

it("#7319: once its bots work here, what is sent runs, and nothing from before does", async () => {
  const { home, taskId } = await oldHome();
  const copy = copyOf(home);
  const { engine, given } = await on(copy, NEW_MAC);
  const peer = await owner(engine.port);
  await shellOf(peer);
  expect(await answer(peer, true)).toMatchObject({ ok: true });
  await until(peer, ({ t, copied }) => t === "shell" && copied === undefined);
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
  expect(every).toMatchObject({ enabled: 1, last: "skipped-missed" });
  expect(Number(every!.next)).toBeGreaterThan(Date.now());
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
  expect(await run((options) => runCopied(options, false))).toContain(
    "don't work on this computer",
  );
  await first.engine.close();
  const second = await on(copy, NEW_MAC, control);
  const peer = await owner(second.engine.port);
  expect((await shellOf(peer)).copied).toBe("not-here");
  expect(await run(runStatus)).not.toContain("not-here");
  expect(String((await command(peer, "task.create", { botId: "ada" })).reason)).toContain(
    "Settings › Computers",
  );
  expect(await run((options) => runCopied(options, true))).toContain("work on this computer now");
  await until(peer, ({ t, copied }) => t === "shell" && copied === undefined);
  await second.engine.close();
  expect(second.given()).toEqual([]);
  expect(routines(copy)["Send the report"]).toMatchObject({ last: "skipped-missed" });
});

it("#7319: a restart, another disk or folder, a repaired Mac and a Mac nobody can tell ask nothing", async () => {
  const { home, engineId } = await oldHome();
  for (const [what, at, serial] of [
    ["a restart", home, OLD_MAC],
    ["a repair of the same disk", home, NEW_MAC],
    ["a restart after it", home, NEW_MAC],
    ["a serial number that can't be read", copyOf(home), undefined],
    ["a new disk", copyOf(home), NEW_MAC],
  ] as const) {
    const { engine } = await on(at, serial);
    const peer = await owner(engine.port);
    const shell = await shellOf(peer);
    expect([shell.copied, shell.copiedFrom], what).toEqual([undefined, undefined]);
    expect(engine.engineId, what).toBe(engineId);
    await engine.close();
  }
});

it("#7319: a backup put back on the same Mac asks nothing, and does nothing again that came due since", async () => {
  const { home, engineId, token } = await oldHome();
  const backup = copyOf(home);
  const { engine, given } = await on(backup, OLD_MAC);
  expect(engine.engineId).toBe(engineId);
  const phone = await connect(engine.port);
  phone.send({ t: "hello", protocol: 1, credential: token });
  expect((await phone.next()).reason).not.toBe("credential");
  await engine.close();
  expect(given()).toEqual([]);
  expect(routines(backup)["Send the report"]).toMatchObject({ enabled: 0, last: "skipped-missed" });
  const failed = rows(backup, "SELECT status, failure_message AS why FROM turns");
  expect(failed.map(({ why }) => why)).toEqual([COPIED_LINE, COPIED_LINE]);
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

it("#7319: this Mac's serial number is read without asking anybody", async () => {
  // Never shown, whatever it is.
  const isRead = typeof (await macSerial()) === "string";
  expect(isRead).toBe(process.platform === "darwin");
});
