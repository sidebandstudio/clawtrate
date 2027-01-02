// The thread beside the menu bar icon, with a main thread that really stands still: each start here
// is a process of its own, whose icon is a wait nothing ends.
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import {
  bot,
  engine as scriptedEngine,
  peer,
  until,
} from "../../../packages/engine-client/test/engine.ts";
import {
  afterIconStood,
  HOLD_ICON_MS,
  holdForIcon,
  ICON_LATER_MS,
  iconCanStand,
  REOPEN_ICON_MS,
} from "../src/main/icon-watch.ts";
import { openAfterQuit } from "../src/main/open-after-quit.ts";

const SOURCE = join(import.meta.dirname, "../src/main");
const STANDS = "Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0)";

let dir: string;
let mark: string;
let starts: ChildProcess[];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "icon-watch-"));
  mark = join(dir, "icon-stood");
  starts = [];
});
afterEach(() => {
  for (const start of starts) if (start.exitCode === null) start.kill("SIGKILL");
  rmSync(dir, { recursive: true, force: true });
});

/** A start whose icon is `icon`; the thread's ten waits take `step` ms each. */
function start(icon: string, { step = 20, closed = false, kept = mark, app = "/There.app" } = {}) {
  const opened = join(dir, "opened");
  const open = join(dir, "open");
  const pid = join(dir, "pid");
  // What opens the app says whether the one before it is still there.
  writeFileSync(
    open,
    `#!/bin/sh\nif /bin/kill -0 "$(cat '${pid}')" 2>/dev/null; then echo "$1 beside it"; else echo "$1 alone"; fi >> '${opened}'\n`,
    { mode: 0o700 },
  );
  const watch = JSON.stringify({ app, mark: kept, closed, step, open });
  const entry = join(dir, "start.mjs");
  // A file, not `-e`: the thread would be given that option too.
  writeFileSync(
    entry,
    `import { makeIcon } from ${JSON.stringify(join(SOURCE, "icon-watch.ts"))};
makeIcon(() => { ${icon} }, ${watch}, ${JSON.stringify(join(SOURCE, "icon-watch-thread.ts"))});
console.log("made");`,
  );
  const child = spawn(process.execPath, ["--no-warnings", entry], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  writeFileSync(pid, String(child.pid));
  starts.push(child);
  let said = "";
  child.stdout!.on("data", (data) => (said += String(data)));
  const ended = new Promise<string>((resolve) =>
    child.on("close", (code, signal) => resolve(signal ?? String(code))),
  );
  return {
    child,
    ended,
    said: () => said,
    opened: () => (existsSync(opened) ? readFileSync(opened, "utf8") : ""),
  };
}

describe("a start that stands still while macOS makes its menu bar icon", () => {
  it("#9494: is ended and opened again, once, and only when it has gone", async () => {
    const app = start(STANDS);
    expect(await app.ended).toBe("SIGKILL");
    await vi.waitFor(() => expect(app.opened()).toBe("/There.app alone\n"), 5_000);
    expect(readFileSync(mark, "utf8")).toMatch(/^stood \d+$/);
    await sleep(300);
    expect(app.opened()).toBe("/There.app alone\n");
  });

  it("#9494: that was opened with no window comes back with none", async () => {
    await start(STANDS, { closed: true }).ended;
    expect(afterIconStood(mark)).toEqual({ reopened: true, closed: true, watch: false });
  });

  it("#9494: is left as it is when the next start couldn't be told", async () => {
    const app = start(STANDS, { kept: join(dir, "none", "icon-stood") });
    await sleep(1_500);
    expect([app.child.exitCode, app.child.signalCode]).toEqual([null, null]);
    expect(app.opened()).toBe("");
  });
});

describe("an icon that comes just as its start is being ended", () => {
  // The thread's ten waits are over after 200 ms, and the icon comes after 700.
  const LATE = `${STANDS.slice(0, -1)}, 700)`;
  /** The thread stops between its claim and the end, as it writes its mark, until this is read. */
  const holdsThread = () => execFileSync("mkfifo", [mark]);

  it("#9494: finds the app standing still until it has ended, so no bot starts", async () => {
    holdsThread();
    const app = start(LATE);
    await sleep(2_000);
    expect([app.child.exitCode, app.child.signalCode, app.said()]).toEqual([null, null, ""]);
    expect(readFileSync(mark, "utf8")).toMatch(/^stood \d+$/);
    expect(await app.ended).toBe("SIGKILL");
    expect(app.said()).toBe("");
  });

  it("#9494: goes on when nothing could open the app again", async () => {
    holdsThread();
    // No program can be started with this name.
    const app = start(LATE, { app: "/There\0.app" });
    await sleep(2_000);
    expect(app.said()).toBe("");
    readFileSync(mark);
    expect(await app.ended).toBe("0");
    expect(app.said()).toBe("made\n");
  });

  it("#9494: goes on when the next start couldn't be told", async () => {
    const app = start(LATE, { kept: join(dir, "none", "icon-stood") });
    expect(await app.ended).toBe("0");
    expect(app.said()).toBe("made\n");
    expect(app.opened()).toBe("");
  });
});

it("#9494: an app isn't opened again while the one before it is still there", async () => {
  const opened = join(dir, "opened");
  const open = join(dir, "open");
  writeFileSync(open, `#!/bin/sh\necho "$1" >> '${opened}'\n`, { mode: 0o700 });
  const before = spawn(process.execPath, ["-e", "setInterval(() => {}, 1_000)"]);
  starts.push(before);
  expect(openAfterQuit("/There.app", before.pid, open)).toBe(true);
  await sleep(1_000);
  expect(existsSync(opened)).toBe(false);
  before.kill("SIGKILL");
  await vi.waitFor(() => expect(readFileSync(opened, "utf8")).toBe("/There.app\n"), 5_000);
});

describe("a start that makes its menu bar icon", () => {
  it("#9494: goes on and ends by itself, with nothing opened and nothing kept", async () => {
    const app = start("", { step: 30_000 });
    expect(await app.ended).toBe("0");
    expect(app.said()).toBe("made\n");
    expect(app.opened()).toBe("");
    expect(existsSync(mark)).toBe(false);
  });

  it("#9494: late, but within the time it has, isn't ended", async () => {
    const app = start(`${STANDS.slice(0, -1)}, 500)`, { step: 200 });
    expect(await app.ended).toBe("0");
    expect(app.opened()).toBe("");
  });

  it("#9494: isn't ended for the time the Mac slept", async () => {
    // In short waits, so that most of the icon's own time is still to come when the Mac wakes.
    const waits = `for (let i = 0; i < 8; i++) ${STANDS.slice(0, -1)}, 100);`;
    const app = start(`console.log("asks"); ${waits}`, { step: 200 });
    await vi.waitFor(() => expect(app.said()).toContain("asks"), 5_000);
    await sleep(200);
    app.child.kill("SIGSTOP");
    await sleep(3_000);
    app.child.kill("SIGCONT");
    expect(await app.ended).toBe("0");
    expect(app.opened()).toBe("");
  });
});

describe("the starts after one that stood still", () => {
  const at = 1_800_000_000_000;

  it("#9494: the one that was opened makes no icon, and the next one makes it again", () => {
    writeFileSync(mark, `stood ${at}`);
    expect(afterIconStood(mark, at + 1_000)).toEqual({
      reopened: true,
      closed: false,
      watch: false,
    });
    expect(afterIconStood(mark, at + 2_000).reopened).toBe(false);
  });

  it("#9494: none is ended again within ten minutes, and one after them may be", () => {
    writeFileSync(mark, `stood ${at}`);
    afterIconStood(mark, at + 1_000);
    expect(afterIconStood(mark, at + REOPEN_ICON_MS - 1).watch).toBe(false);
    expect(afterIconStood(mark, at + REOPEN_ICON_MS).watch).toBe(true);
  });

  it("#9494: a mark that is old, from a clock set back, or not one counts as none", () => {
    const none = { reopened: false, closed: false, watch: true };
    expect(afterIconStood(mark, at)).toEqual(none);
    for (const kept of [`stood ${at - REOPEN_ICON_MS}`, `stood ${at + 1}`, "stood", ""]) {
      writeFileSync(mark, kept);
      expect(afterIconStood(mark, at), kept).toEqual(none);
    }
  });

  it("#9494: a mark that can't be changed leaves the icon out again", () => {
    // Read as a file, and no file can be written there.
    writeFileSync(mark, `stood ${Date.now()}`, { mode: 0o400 });
    if (process.getuid?.() === 0) return;
    expect(afterIconStood(mark).reopened).toBe(true);
    expect(afterIconStood(mark).reopened).toBe(true);
  });
});

describe("a start's bots and its menu bar icon", () => {
  const engine = (confirms = true) => {
    const asked: string[] = [];
    return {
      asked,
      pauseRuns: async (on: boolean) => (
        asked.push(on ? "hold" : "go on"),
        on ? confirms : undefined
      ),
      read: async () => (asked.push("read"), true),
    };
  };

  const no = () => false;
  const yes = () => true;
  const nextTurn = () => new Promise((resolve) => setImmediate(resolve));

  it("#9494: no run starts from the start until the turn that makes the icon is over", async () => {
    const own = engine();
    const mayEnd = holdForIcon(own, own.read, no, no);
    await sleep(50);
    expect(own.asked).toEqual(["hold", "read"]);
    expect(await mayEnd()).toBe(true);
    expect(own.asked).toEqual(["hold", "read"]);
    await nextTurn();
    expect(own.asked).toEqual(["hold", "read", "go on"]);
  });

  it("#9494: with one at work already the others go on at once, and the start is never ended", async () => {
    const own = engine();
    const mayEnd = holdForIcon(own, own.read, yes, no);
    await nextTurn();
    expect(own.asked).toEqual(["hold", "read", "go on"]);
    expect(await mayEnd()).toBe(false);
    await nextTurn();
    expect(own.asked).toEqual(["hold", "read", "go on"]);
  });

  it("#9494: one that is at work by the time of the icon keeps the start from being ended", async () => {
    const own = engine();
    let working = false;
    const mayEnd = holdForIcon(own, own.read, () => working, no);
    await nextTurn();
    working = true;
    expect(await mayEnd()).toBe(false);
  });

  it("#9494: with no word from the engine of what they do, they go on at once and the start is left as it is", async () => {
    const silent = engine();
    const unsure = engine(false);
    const broken = engine();
    const fails = () => Promise.reject(new Error("The engine is gone."));
    const holds = [
      holdForIcon(silent, async () => false, no, no),
      holdForIcon(unsure, unsure.read, no, no),
      holdForIcon(broken, fails, no, no),
    ];
    await nextTurn();
    for (const { asked } of [silent, unsure, broken]) expect(asked).toEqual(["hold", "go on"]);
    for (const mayEnd of holds) expect(await mayEnd()).toBe(false);
  });

  it("#9494: an engine that never answers holds neither them nor the icon longer than five seconds", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    onTestFinished(() => void vi.useRealTimers());
    const own = engine();
    const never = new Promise<boolean>(() => {});
    const mayEnd = holdForIcon(own, () => never, no, no);
    let said: boolean | undefined;
    vi.advanceTimersByTime(ICON_LATER_MS);
    void mayEnd().then((may) => (said = may));
    await nextTurn();
    vi.advanceTimersByTime(HOLD_ICON_MS - ICON_LATER_MS - 1);
    await nextTurn();
    expect([said, own.asked]).toEqual([undefined, ["hold"]]);
    vi.advanceTimersByTime(1);
    await nextTurn();
    expect([said, own.asked]).toEqual([false, ["hold", "go on"]]);
    expect(HOLD_ICON_MS).toBe(5_000);
  });

  it("#9494: an icon that is later than that finds them at work again, and its start isn't ended", async () => {
    const own = engine();
    const mayEnd = holdForIcon(own, own.read, no, no, 20);
    await vi.waitFor(() => expect(own.asked).toEqual(["hold", "read", "go on"]));
    expect(await mayEnd()).toBe(false);
  });

  it("#9494: held by an update, a quit or the end of the session, they stay held", async () => {
    const before = engine();
    expect(await holdForIcon(before, before.read, no, yes)()).toBe(false);
    const meanwhile = engine();
    let held = false;
    const mayEnd = holdForIcon(meanwhile, meanwhile.read, no, () => held);
    await nextTurn();
    held = true;
    expect(await mayEnd()).toBe(false);
    await nextTurn();
    expect(before.asked).toEqual([]);
    expect(meanwhile.asked).toEqual(["hold", "read"]);
  });

  it("#9494: a message sent before the icon is there goes by itself once it is, and only once", async () => {
    const local = await scriptedEngine([[{ type: "say", pieces: ["Done."] }]]);
    const me = await peer(local.address);
    const botId = await bot(me, "Ada");
    const own = {
      pauseRuns: async (on: boolean, starts?: boolean) => (local.pauseRuns!(on, starts), on),
    };
    const mayEnd = holdForIcon(own, async () => true, no, no);
    await me.apply({ type: "createTask", botId, text: "Hello", label: "Work" });
    // A round of the engine's work, in which a run could start.
    const round = () => me.apply({ type: "newTask", botId, label: null });
    await round();
    await round();
    expect(local.agent.started).toEqual([]);
    expect(await mayEnd()).toBe(true);
    await until(me.client, (state) =>
      (state.tasksByBot[botId] ?? []).some((task) => task.status === "done"),
    );
    await round();
    await round();
    expect(local.agent.started.map(({ text }) => text)).toEqual(["Hello"]);
  });
});

it("#9494: only macOS 26 and later make the icon the way that can stand still", () => {
  expect(iconCanStand("darwin", "26.6.2")).toBe(true);
  expect(iconCanStand("darwin", "27.0")).toBe(true);
  expect(iconCanStand("darwin", "15.7.9")).toBe(false);
  expect(iconCanStand("darwin", "")).toBe(false);
  expect(iconCanStand("win32", "26.0")).toBe(false);
});
