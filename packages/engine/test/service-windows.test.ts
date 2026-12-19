// `clawtrate-engine service` on Windows (#2109). What reads and writes the task's definition and
// the launcher's arguments runs on every system. The commands run on Windows with a stand-in for
// Task Scheduler that keeps its one task in memory, in homes inside a temporary folder of the
// test's own that the real home check makes private, where the real launcher is built and removed.
// The launcher itself, and the script that stops a task's run and sees it end, run against real
// processes the test starts, with a stand-in for the task. Task Scheduler itself is asked only to
// check a definition, which registers nothing, and to look at a name nothing uses. With
// CLAWTRATE_WINDOWS_SERVICE_TESTS set, and on a disposable GitHub-hosted runner alone, tasks of the
// test's own run the engine, and are removed at the end, pass or fail.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { join, win32 } from "node:path";
import { Writable } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { ScriptedAgent } from "@clawtrate/agents";
import { beforeAll, describe, expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { buildEngine } from "../scripts/build.ts";
import { NoEngineError, type ControlAnswer } from "../src/control.ts";
import { askWindowsControl, CONTROL_FILE, runWindowsPowerShell } from "../src/control-windows.ts";
import { DEVICE_SCOPES } from "../src/devices/devices.ts";
import { checkWindowsHome } from "../src/home-windows.ts";
import { Refusal, refusalOf } from "../src/refusal.ts";
import { defaultServeHome, runPair, runServe } from "../src/serve.ts";
import {
  MARKER,
  runService,
  SERVICE_ENV,
  SERVICE_LOG,
  serviceStateOf,
  windowsLaunchers,
  type ServiceOptions,
} from "../src/service.ts";
import {
  holdWindowsLock,
  LAUNCHER_FILE,
  LAUNCHER_VERSION,
  launcherArgs,
  parseLauncherArgs,
  parseTaskLook,
  powerShellTasks,
  STOP_LINES,
  TASK_LINES,
  TASK_PREFIX,
  taskEnded,
  taskProgram,
  taskXml,
  windowsArg,
  windowsArgs,
  WINDOWS_KEPT,
  type LauncherSpec,
  type TaskDone,
  type TaskFound,
  type WindowsTasks,
} from "../src/service-windows.ts";
import { LAUNCHER_EXIT, launcherImage, launcherStandIn } from "../src/service-windows/launcher.ts";
import { startEngine } from "../src/start.ts";
import { PROJECTORS } from "../src/state.ts";
import { ENGINE_VERSION } from "../src/version.ts";
import { ENGINE_PROTOCOL, type StoredEvent } from "../src/wire/frames.ts";
import { createTask, sendMessage, taskIdOf, testRecord } from "./helpers.ts";
import { native, TOKEN_OF_NODE } from "./service-windows/launcher-probe.ts";
import { startScripted, witnessReply } from "./service-windows/reply.ts";
import { connect, owner, SECRET, type Frame, type Peer } from "./socket.ts";

const b64 = (text: string) => Buffer.from(text, "utf8").toString("base64");

describe("a task's arguments on Windows", () => {
  it("are read back by a program's start-up code as they were written", () => {
    const words = [
      "plain",
      "with space",
      "C:\\a folder\\",
      "C:\\",
      'a "quoted" word',
      'back\\\\"slash',
      "",
      "Zoë ü 東京 🙂",
      "tab\there",
    ];
    expect(windowsArgs(words.map(windowsArg).join(" "))).toEqual(words);
    expect(windowsArg("C:\\x y\\")).toBe('"C:\\x y\\\\"');
    expect(windowsArg("C:\\plain")).toBe("C:\\plain");
    // As Windows' own start-up code reads a line written by another program.
    expect(windowsArgs('a "b c" d\\"e f\\\\"g h" "i""j"')).toEqual([
      "a",
      "b c",
      'd"e',
      "f\\g h",
      'i"j',
    ]);
  });

  it("make a definition that names no user, with every value written as XML text", () => {
    const xml = taskXml(MARKER, {
      program: "C:\\h <1>\\clawtrate-service-00000000.exe",
      args: ["pQzpc", "a b"],
      folder: "C:\\Users\\Zoë & co",
    });
    expect(xml).toContain(`<Description>${MARKER}</Description>`);
    expect(xml).toContain('<Command>"C:\\h &lt;1&gt;\\clawtrate-service-00000000.exe"</Command>');
    expect(xml).toContain('<Arguments>pQzpc "a b"</Arguments>');
    expect(xml).toContain("<WorkingDirectory>C:\\Users\\Zoë &amp; co</WorkingDirectory>");
    // The person is named by the script, by SID: never by the definition.
    expect(xml).not.toContain("<UserId>");
    for (const line of [
      "<LogonType>InteractiveToken</LogonType>",
      "<RunLevel>LeastPrivilege</RunLevel>",
      "<MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>",
      "<ExecutionTimeLimit>PT0S</ExecutionTimeLimit>",
      "<AllowHardTerminate>true</AllowHardTerminate>",
      "<Interval>PT1M</Interval>",
      "<LogonTrigger>",
      "<DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>",
    ]) {
      expect(xml).toContain(line);
    }
    expect(taskProgram('"C:\\Program Files\\x.exe"', '"C:\\h 1\\x" serve')).toEqual([
      "C:\\Program Files\\x.exe",
      "C:\\h 1\\x",
      "serve",
    ]);
  });
});

describe("the launcher's arguments", () => {
  it("carry the exact program, its arguments, the names kept and the values given, in base64url alone", () => {
    const spec: LauncherSpec = {
      program: "C:\\Program Files\\nodejs\\node.exe",
      args: ["C:\\Zoë Q\\bin.ts", "serve", "--home", 'C:\\a "b"\\', ""],
      kept: ["SystemRoot", "TEMP"],
      values: {
        HOME: "C:\\Users\\Zoë",
        PATH: "C:\\a;C:\\b %X%\n# not a comment",
        [SERVICE_ENV]: "1",
      },
    };
    const args = launcherArgs(spec);
    for (const arg of args) expect(arg).toMatch(/^[pcke][A-Za-z0-9_-]*$/);
    // No quoting can change one: each is one word as Task Scheduler passes it on.
    expect(windowsArgs(args.map(windowsArg).join(" "))).toEqual(args);
    const text = (word: string) => Buffer.from(word.slice(1), "base64url").toString("utf8");
    // The program, its command line as its start-up code reads it back, then the environment's
    // entries in the order Windows keeps them, by name whatever the case.
    expect(text(args[0]!)).toBe(spec.program);
    expect(windowsArgs(text(args[1]!))).toEqual([spec.program, ...spec.args]);
    expect(args.slice(2).map((word) => `${word[0]}${text(word).split("=")[0]}`)).toEqual([
      `e${SERVICE_ENV}`,
      "eHOME",
      "ePATH",
      "kSystemRoot",
      "kTEMP",
    ]);
    expect(parseLauncherArgs(args)).toEqual({ ...spec, kept: ["SystemRoot", "TEMP"] });
    // A name given a value is not kept as well.
    expect(
      launcherArgs({ ...spec, kept: ["Path", "TEMP"] }).filter((word) => word.startsWith("k")),
    ).toEqual([`k${Buffer.from("TEMP").toString("base64url")}`]);
    // Anything else is no launcher's: another letter, padding, a value with no name, no program,
    // no command line, or a command line for another program.
    const word = (kind: string, value: string) =>
      `${kind}${Buffer.from(value).toString("base64url")}`;
    expect(parseLauncherArgs([...args, "xAA"])).toBeUndefined();
    expect(parseLauncherArgs(["pQQ=="])).toBeUndefined();
    expect(parseLauncherArgs([...args, word("e", "=x")])).toBeUndefined();
    expect(parseLauncherArgs(args.slice(1))).toBeUndefined();
    expect(parseLauncherArgs([args[0]!, ...args.slice(2)])).toBeUndefined();
    expect(
      parseLauncherArgs([args[0]!, word("c", "other.exe serve"), ...args.slice(2)]),
    ).toBeUndefined();
  });

  it("are read by a program of a few kilobytes with no console and no runtime, which says whose it is", () => {
    const image = launcherImage(MARKER, LAUNCHER_VERSION);
    // The same bytes each time, on every computer: nothing in it is stamped where it is made.
    expect(launcherImage(MARKER, LAUNCHER_VERSION).equals(image)).toBe(true);
    // The tests' stand-in, with no token check, is a smaller program than the launcher.
    expect(launcherStandIn(MARKER, LAUNCHER_VERSION).length).toBeLessThanOrEqual(image.length);
    expect(launcherStandIn(MARKER, LAUNCHER_VERSION).equals(image)).toBe(false);
    expect(LAUNCHER_VERSION).toBe(
      createHash("sha256")
        .update(launcherImage("", "0".repeat(16)))
        .digest("hex")
        .slice(0, 16),
    );
    expect(LAUNCHER_FILE).toBe(`clawtrate-service-${LAUNCHER_VERSION.slice(0, 8)}.exe`);
    expect(image.length).toBeLessThan(16 * 1024);
    const pe = image.readUInt32LE(0x3c);
    expect(image.toString("latin1", 0, 2)).toBe("MZ");
    expect(image.toString("latin1", pe, pe + 4)).toBe("PE\0\0");
    // x64; a 64-bit header; no console; it may move, and its data never runs.
    expect(image.readUInt16LE(pe + 4)).toBe(0x8664);
    expect(image.readUInt16LE(pe + 24)).toBe(0x20b);
    expect(image.readUInt16LE(pe + 24 + 68)).toBe(2);
    expect(image.readUInt16LE(pe + 24 + 70) & 0x0140).toBe(0x0140);
    // It takes only kernel32 and advapi32: no .NET runtime, which would read the person's
    // environment, and run what it names, before the launcher's own first instruction.
    const ascii = image.toString("latin1");
    expect(ascii.match(/[\w-]+\.dll/gi)).toEqual(["kernel32.dll", "advapi32.dll"]);
    expect(ascii).not.toMatch(/mscoree|clr|_CorExeMain/i);
    // Its version resource says it is ours, and which launcher it is, as install reads it.
    const wide = image.toString("utf16le");
    const odd = image.subarray(1).toString("utf16le");
    expect(wide.includes(MARKER) || odd.includes(MARKER)).toBe(true);
    expect(wide.includes(LAUNCHER_VERSION) || odd.includes(LAUNCHER_VERSION)).toBe(true);
  });
});

describe("what the task script prints", () => {
  const head = `me|S-1-5-21-1-2-3-1001\nname|${b64("Clawtrate engine S-1-5-21-1-2-3-1001")}\n`;

  it("is read as nothing, another's task, or ours with its state, result and program", () => {
    expect(parseTaskLook(`${head}task|none\r\n`)).toEqual({
      me: "S-1-5-21-1-2-3-1001",
      name: "Clawtrate engine S-1-5-21-1-2-3-1001",
      found: { kind: "none" },
      done: undefined,
    });
    expect(parseTaskLook(`${head}task|denied\n`)?.found).toEqual({ kind: "other", what: "denied" });
    expect(parseTaskLook(`${head}task|other\ndone|taken\n`)).toMatchObject({
      found: { kind: "other", what: "not-ours" },
      done: "taken",
    });
    const exec = `exec|${b64('"C:\\h ü\\clawtrate-service-00000000.exe"')}|${b64("pQQ aQg")}|${b64("C:\\Users\\p")}`;
    expect(
      parseTaskLook(
        `${head}task|ours\nstate|4\nenabled|1\nresult|267009\nactions|1\n${exec}\nsame|1\ndone|unsure\n`,
      ),
    ).toEqual({
      me: "S-1-5-21-1-2-3-1001",
      name: "Clawtrate engine S-1-5-21-1-2-3-1001",
      found: {
        kind: "ours",
        state: 4,
        enabled: true,
        result: 267009,
        program: ["C:\\h ü\\clawtrate-service-00000000.exe", "pQQ", "aQg"],
        folder: "C:\\Users\\p",
        actions: 1,
        same: true,
      },
      done: "unsure",
    });
  });

  it("is refused when it is not the script's: a line twice, a bad SID, a word it never prints", () => {
    expect(parseTaskLook(`${head}${head}task|none\n`)).toBeUndefined();
    expect(parseTaskLook(`me|nobody\nname|${b64("x")}\ntask|none\n`)).toBeUndefined();
    expect(parseTaskLook(`${head}task|maybe\n`)).toBeUndefined();
    expect(parseTaskLook(`${head}task|none\ndone|sure\n`)).toBeUndefined();
    expect(
      parseTaskLook(`${head}task|ours\nstate|x\nenabled|1\nresult|0\nactions|1\n`),
    ).toBeUndefined();
  });

  it("gives a run's exit code only once it has ended", () => {
    const ours = (state: number, result: number): TaskFound => ({
      kind: "ours",
      state,
      enabled: true,
      result,
      program: undefined,
      folder: undefined,
      actions: 1,
    });
    expect(taskEnded(ours(3, 3))).toBe(3);
    expect(taskEnded(ours(3, 0))).toBe(0);
    // Running, never run (0x41303), stopped by Task Scheduler (0x41306), or failed to start.
    expect(taskEnded(ours(4, 3))).toBeUndefined();
    expect(taskEnded(ours(3, 0x41303))).toBeUndefined();
    expect(taskEnded(ours(3, 0x41306))).toBeUndefined();
    expect(taskEnded(ours(3, -2147024894))).toBeUndefined();
    expect(taskEnded({ kind: "none" })).toBeUndefined();
  });
});

/** Text written to it, kept. */
function output() {
  const out = { text: "" };
  const stream = new Writable({
    write(chunk: Buffer, _encoding, done) {
      out.text += String(chunk);
      done();
    },
  });
  return Object.assign(out, { stream });
}

/**
 * How long a case on Windows may take: each runs Windows PowerShell several times, which takes
 * seconds on a slow computer.
 */
const WINDOWS_MS = 60_000;

const ME = "S-1-5-21-1111-2222-3333-1001";
const NAME = `${TASK_PREFIX}${ME}`;
const unXml = (value: string) =>
  value.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");

/** The task Task Scheduler keeps in the stand-in. */
interface StandTask {
  xml: string;
  enabled: boolean;
  running: boolean;
  result: number;
}

/**
 * A person's folders, a program and an engine's home in a folder of the test's own, with Task
 * Scheduler and the engine stood in. The launcher is this computer's: built, read and removed.
 */
function stand() {
  const base = join(realpathSync.native(tempDir("service-windows-")), "Zoë svc ü");
  const person = join(base, "person");
  const program = join(base, "prog ü");
  mkdirSync(person, { recursive: true });
  mkdirSync(program);
  const node = join(program, "node.exe");
  const entry = join(program, "bin ü.ts");
  writeFileSync(node, "");
  writeFileSync(entry, "");
  const out = output();
  let chain = Promise.resolve();
  const s = {
    base,
    person,
    node,
    entry,
    home: join(base, "engine home"),
    out,
    calls: [] as string[],
    task: undefined as StandTask | undefined,
    other: undefined as "denied" | "not-ours" | undefined,
    /** Whether a stop leaves the task running, past its wait. */
    stuck: false,
    /** Whether a run of the task can't be told apart from another program. */
    unsure: false,
    /** Whether something else takes the task's name just before it is put there. */
    takenOnPut: false,
    /** Whether another install or uninstall holds the service past the wait. */
    busy: false,
    /** Whether the person has no session the task could start in. */
    noSession: false,
    /** What Task Scheduler says when asked to start a run, when it refuses. */
    refusesStart: undefined as "no-scheduler" | "unstarted" | undefined,
    /** Whether `put` fails with no answer, before or after it registers the task. */
    putFails: undefined as "before" | "after" | undefined,
    /** How a run the stand-in starts goes: on, or ended with this exit code. */
    runs: "on" as "on" | number,
    answer: undefined as ControlAnswer | undefined,
    launcher(home?: string): string {
      return win32.join(home ?? s.home, LAUNCHER_FILE);
    },
    found(want?: string): TaskFound {
      if (s.other !== undefined) return { kind: "other", what: s.other };
      const task = s.task;
      if (task === undefined) return { kind: "none" };
      const field = (tag: string) => unXml(new RegExp(`<${tag}>(.*)</${tag}>`).exec(task.xml)![1]!);
      return {
        kind: "ours",
        state: !task.enabled ? 1 : task.running ? 4 : 3,
        enabled: task.enabled,
        result: task.result,
        program: taskProgram(field("Command"), field("Arguments")),
        folder: field("WorkingDirectory"),
        actions: 1,
        ...(want !== undefined && { same: task.xml === want }),
      };
    },
    run(task: StandTask): TaskDone {
      task.enabled = true;
      if (task.running) return "done";
      if (s.noSession) return "no-session";
      if (s.refusesStart !== undefined) return s.refusesStart;
      if (s.runs === "on") Object.assign(task, { running: true, result: 0x41301 });
      else Object.assign(task, { running: false, result: s.runs });
      return "done";
    },
    /** Stops a run as `Off` does: unsure or stuck leave it as it was. */
    off(): TaskDone | undefined {
      if (s.unsure) return "unsure";
      if (s.stuck && s.task?.running) return "stuck";
      if (s.task !== undefined) s.task.running = false;
      return undefined;
    },
    tasks: undefined as unknown as WindowsTasks,
    options(argv: readonly string[], change: Partial<ServiceOptions> = {}): ServiceOptions {
      return {
        argv,
        platform: "win32",
        personHome: person,
        node,
        entry,
        version: "2.0.0",
        path: "C:\\Windows\\System32;;C:\\tools ü;",
        env: {},
        unitFolder: join(base, "no units on Windows"),
        uid: -1,
        euid: -1,
        user: "person",
        starter: () => Promise.reject(new Error("no program runs on Windows")),
        tasks: s.tasks,
        watchMs: 0,
        stopWaitMs: 1000,
        ask: () =>
          s.answer === undefined
            ? Promise.reject(new NoEngineError("no control file"))
            : Promise.resolve(s.answer),
        stdout: out.stream,
        ...change,
      };
    },
  };
  s.tasks = {
    look: async (want) => {
      s.calls.push(want === undefined ? "look" : "look want");
      return { me: ME, name: NAME, found: s.found(want) };
    },
    put: async (want, mode) => {
      s.calls.push(`put ${mode}`);
      if (
        s.takenOnPut ||
        (mode === "create" ? s.task !== undefined || s.other !== undefined : s.task === undefined)
      ) {
        return "taken";
      }
      if (mode === "update") {
        const left = s.off();
        if (left !== undefined) return left;
      }
      if (s.putFails === "before") throw new Error("Task Scheduler did not answer.");
      s.task = { xml: want, enabled: true, running: false, result: s.task?.result ?? 0x41303 };
      if (s.putFails === "after") throw new Error("Task Scheduler did not answer.");
      return s.run(s.task);
    },
    start: async () => {
      s.calls.push("start");
      return s.task === undefined ? "gone" : s.run(s.task);
    },
    restart: async () => {
      s.calls.push("restart");
      if (s.task === undefined) return "gone";
      return s.off() ?? s.run(s.task);
    },
    remove: async () => {
      s.calls.push("remove");
      if (s.task === undefined) return "gone";
      const left = s.off();
      if (left !== undefined) return left;
      s.task = undefined;
      return "done";
    },
    hold: async () => {
      if (s.busy) return undefined;
      let release!: () => void;
      const before = chain;
      chain = new Promise<void>((resolve) => (release = resolve));
      await before;
      return async () => release();
    },
  };
  return s;
}

/** Every path under `root`, with each file's bytes. */
function treeHash(root: string, leaving: readonly string[] = []): string {
  const hash = createHash("sha256");
  const walk = (path: string): void => {
    if (leaving.includes(path)) return;
    const found = lstatSync(path);
    hash.update(`${path}\0${found.isDirectory()}\0`);
    if (found.isDirectory()) for (const name of readdirSync(path).sort()) walk(join(path, name));
    else if (found.isFile()) hash.update(readFileSync(path));
  };
  walk(root);
  return hash.digest("hex");
}

const refusedWith = (promise: Promise<unknown>) =>
  promise.then(
    () => "none",
    (error: unknown) => refusalOf(error),
  );

const running = (engineId = "e-1", version = "2.0.0"): ControlAnswer => ({
  ok: true,
  port: 4790,
  engineId,
  version,
  sharing: false,
  devices: 0,
});

/** The launcher `install` builds for the stand-in's home, as `serve --home` on it. */
function wantedSpec(s: ReturnType<typeof stand>, home = s.home): LauncherSpec {
  return {
    program: s.node,
    args: [s.entry, "serve", "--home", home],
    kept: WINDOWS_KEPT,
    values: { HOME: s.person, PATH: "C:\\Windows\\System32;C:\\tools ü", [SERVICE_ENV]: "1" },
  };
}

describe.runIf(process.platform === "win32")(
  "service install on Windows",
  { timeout: WINDOWS_MS },
  () => {
    it("registers a task for the person alone, running its launcher built in the private home it makes, and starts it", async () => {
      const s = stand();
      await runService(s.options(["install", "--home", s.home]));
      // Then a look at the run it started, as install watches it.
      expect(s.calls).toEqual(["look", "look want", "put create", "look"]);
      const launcher = s.launcher();
      expect(s.task?.xml).toBe(
        taskXml(MARKER, { program: launcher, args: launcherArgs(wantedSpec(s)), folder: s.person }),
      );
      expect(s.task).toMatchObject({ enabled: true, running: true });
      // Its launcher: the launcher's own bytes, never its stand-in's; ours, of this version, this
      // user's, with one name, reached through no link.
      expect(readFileSync(launcher).equals(launcherImage(MARKER, LAUNCHER_VERSION))).toBe(true);
      expect(await windowsLaunchers().look(launcher)).toMatchObject({
        kind: "file",
        ours: true,
        current: true,
        mine: true,
        links: 1,
      });
      // The home was made private, as serve makes it, and nothing else of the service is in it.
      expect(await checkWindowsHome(s.home, "serve")).toEqual({ home: s.home, found: "ready" });
      expect(readdirSync(s.home)).toEqual([LAUNCHER_FILE]);
      expect(s.out.text).toBe(
        [
          `The service is the task ${NAME} in Task Scheduler.`,
          `The engine is starting in ${s.home}, with no window; its log is ${join(s.home, SERVICE_LOG)}.`,
          `To let a device in, give the address a tunnel serves its port at, with: clawtrate-engine pair --home '${s.home}' --host <name>`,
          "It runs while you are logged in to this computer, and Task Scheduler starts it again within a minute when it stops.",
          "",
        ].join("\n"),
      );
    });

    it("changes nothing when the same task is installed and running, and starts it when it is not", async () => {
      const s = stand();
      await runService(s.options(["install", "--home", s.home]));
      const built = await windowsLaunchers().look(s.launcher());
      s.answer = running();
      s.calls = [];
      s.out.text = "";
      await runService(s.options(["install", "--home", s.home, "--json"]));
      expect(s.calls).toEqual(["look", "look want"]);
      expect(JSON.parse(s.out.text)).toEqual({ installed: true, running: true, unit: NAME });
      expect(await windowsLaunchers().look(s.launcher())).toEqual(built);

      // Stopped, as after a crash before its next minute, or turned off by hand: started, not rewritten.
      s.answer = undefined;
      for (const [change, line] of [
        [
          { running: false },
          `The task ${NAME} in Task Scheduler was not running; it is started again.`,
        ],
        [
          { running: false, enabled: false },
          `The task ${NAME} in Task Scheduler was turned off; it is turned on and started.`,
        ],
      ] as const) {
        Object.assign(s.task!, change);
        s.calls = [];
        s.out.text = "";
        await runService(s.options(["install", "--home", s.home]));
        expect(s.calls).toEqual(["look", "look want", "start", "look"]);
        expect(s.out.text.split("\n")[0]).toBe(line);
        expect(s.task).toMatchObject({ enabled: true, running: true });
      }
      expect(await windowsLaunchers().look(s.launcher())).toEqual(built);
    });

    it("#2109: installing the same Windows service retries a held engine once", async () => {
      const s = stand();
      await runService(s.options(["install", "--home", s.home]));
      const retry = async (answer: ControlAnswer | undefined, json = false) => {
        s.answer = answer;
        s.calls = [];
        s.out.text = "";
        await runService(s.options(json ? ["install", "--json"] : ["install"]));
        return s.calls;
      };
      const held = {
        ok: false,
        reason: "held",
        service: true,
        why: "failing",
        version: "2.0.0",
        failures: 3,
        schema: 1,
        reads: 2,
        detail: "Port in use.",
      } as const;
      const idle = ["look", "look want"];
      const restarted = [...idle, "restart", "look"];
      expect(await retry(held)).toEqual(restarted);
      expect(s.out.text.split("\n")[0]).toBe(
        `The engine was closed to apps. The task ${NAME} is started again to retry.`,
      );
      expect(await retry({ ...held, why: "no-copy", failures: 0, detail: "ENOSPC" }, true)).toEqual(
        restarted,
      );
      expect(JSON.parse(s.out.text)).toEqual({ installed: true, running: true, unit: NAME });

      // A different version in a settling reply is no reason to interrupt a migration.
      expect(
        await retry({ ok: false, reason: "settling", version: "1.9.0", start: "s-2", schema: 2 }),
      ).toEqual(idle);
      expect(await retry({ ...held, service: false })).toEqual(idle);
      expect(await retry({ ok: false, reason: "busy" })).toEqual(idle);
      expect(await retry(undefined)).toEqual(idle);
      expect(await retry(running("e-2"))).toEqual(idle);

      s.stuck = true;
      await expect(retry(held)).rejects.toThrow("was still running");
      expect(s.calls).toEqual([...idle, "restart"]);
      s.stuck = false;
      s.task!.running = false;
      await expect(retry(held)).rejects.toThrow("An engine is already running");
      expect(s.calls).toEqual(idle);
    });

    it("starts the same task again once when its engine runs another version", async () => {
      const s = stand();
      await runService(s.options(["install", "--home", s.home]));
      s.answer = running("e-1", "1.9.0");
      s.calls = [];
      s.out.text = "";
      await runService(s.options(["install", "--home", s.home]));
      expect(s.calls).toEqual(["look", "look want", "restart", "look"]);
      expect(s.out.text.split("\n")[0]).toBe(
        `The task ${NAME} in Task Scheduler ran version 1.9.0; it is started again on 2.0.0.`,
      );
    });

    it("writes nothing while an engine the service does not run holds the home", async () => {
      const s = stand();
      s.answer = running();
      await expect(runService(s.options(["install", "--home", s.home]))).rejects.toThrow(
        new Refusal(
          `An engine is already running in ${s.home}; stop it first, as a running engine and the service can't both hold its home.`,
          "engine-running",
        ),
      );
      expect(s.calls).toEqual(["look", "look want"]);
      expect(existsSync(s.launcher())).toBe(false);
      expect(s.task).toBeUndefined();
      // Nor starts the same task stopped while one holds it.
      s.answer = undefined;
      await runService(s.options(["install", "--home", s.home]));
      Object.assign(s.task!, { running: false });
      s.answer = running();
      s.calls = [];
      expect(await refusedWith(runService(s.options(["install", "--home", s.home])))).toBe(
        "engine-running",
      );
      expect(s.calls).toEqual(["look", "look want"]);
    });

    it("leaves a task it did not write, or can't read, at its name, and a launcher it did not write", async () => {
      for (const what of ["denied", "not-ours"] as const) {
        const s = stand();
        s.other = what;
        const line = `The task ${NAME} in Task Scheduler ${what === "denied" ? "can't be read" : "was not written by clawtrate-engine"}; it is left as it is.`;
        await expect(runService(s.options(["install", "--home", s.home]))).rejects.toThrow(
          new Refusal(line, "unit-not-ours"),
        );
        await expect(runService(s.options(["uninstall"]))).rejects.toThrow(
          new Refusal(line, "unit-not-ours"),
        );
        expect(s.calls).toEqual(["look", "look"]);
        expect(existsSync(s.home)).toBe(false);
        await runService(s.options(["status", "--json"]));
        expect(JSON.parse(s.out.text)).toEqual({ installed: false, running: false, unit: NAME });
      }
      const s = stand();
      mkdirSync(s.home);
      const theirs = s.launcher();
      writeFileSync(theirs, "MZ not ours");
      // Made private by the check first, as serve would find it.
      await checkWindowsHome(s.home, "serve");
      await expect(runService(s.options(["install", "--home", s.home]))).rejects.toThrow(
        new Refusal(
          `${theirs} was not written by clawtrate-engine; it is left as it is.`,
          "unit-not-ours",
        ),
      );
      expect(readFileSync(theirs, "utf8")).toBe("MZ not ours");
      expect(s.task).toBeUndefined();
    });

    it("rewrites a different task of ours and starts it again, moving its launcher when the home moves", async () => {
      const s = stand();
      await runService(s.options(["install", "--home", s.home]));
      const other = join(s.base, "other home");
      s.answer = running();
      s.calls = [];
      s.out.text = "";
      // The engine answering on the new home is not the service's: the service runs on the old one.
      expect(await refusedWith(runService(s.options(["install", "--home", other])))).toBe(
        "engine-running",
      );
      s.answer = undefined;
      s.calls = [];
      await runService(s.options(["install", "--home", other]));
      expect(s.calls).toEqual(["look", "look want", "put update", "look"]);
      expect(s.out.text.split("\n").slice(0, 2)).toEqual([
        `The service runs on ${s.home}; it moves to ${other}.`,
        `The task ${NAME} in Task Scheduler is rewritten.`,
      ]);
      expect(s.task?.xml).toBe(
        taskXml(MARKER, {
          program: s.launcher(other),
          args: launcherArgs(wantedSpec(s, other)),
          folder: s.person,
        }),
      );
      // The launcher in the home it left goes once its run has stopped; the home stays.
      expect(existsSync(s.launcher())).toBe(false);
      expect(existsSync(s.launcher(other))).toBe(true);
      expect(existsSync(s.home)).toBe(true);
      // With no --home, each command keeps the home the task names.
      s.out.text = "";
      await runService(s.options(["status"]));
      expect(s.out.text).toContain(`No engine answers in ${other}.`);
    });

    it("refuses what a task can't carry as it is, before anything is written", async () => {
      for (const [change, home] of [
        [{}, "C:\\100% sure"],
        [{}, "C:\\a\nb"],
        [{ path: "C:\\Windows;tools" }, undefined],
        [{ path: "C:\\Windows;.\\bin" }, undefined],
        [{ path: `C:\\${"long".repeat(9000)}` }, undefined],
        [{ node: "node.exe" }, undefined],
      ] as const) {
        const s = stand();
        const argv = ["install", "--home", home ?? s.home];
        expect(await refusedWith(runService(s.options(argv, change)))).toBe("unit-value");
        expect(s.calls).toEqual(["look"]);
        expect(existsSync(s.launcher())).toBe(false);
        expect(s.task).toBeUndefined();
      }
    });

    it("says when the person has no session to start it in, and keeps the task and launcher for their next login", async () => {
      const s = stand();
      s.noSession = true;
      await expect(runService(s.options(["install", "--home", s.home, "--json"]))).rejects.toThrow(
        new Refusal(
          "You are not logged in to this computer, so the service has no session to start in; it starts when you next log in.",
          "no-session",
        ),
      );
      expect(s.task).toMatchObject({ enabled: true, running: false });
      expect(existsSync(s.launcher())).toBe(true);
    });

    it("keeps the launcher while a registered task names it, when the start fails or no answer comes", async () => {
      for (const [refusesStart, line] of [
        [
          "unstarted",
          `The task ${NAME} is in Task Scheduler, but Task Scheduler did not start it now; its triggers start it within a minute.`,
        ],
        [
          "no-scheduler",
          `The task ${NAME} is in Task Scheduler, but Task Scheduler's service is not running, so it can't start now; it starts once that service runs again.`,
        ],
      ] as const) {
        const s = stand();
        s.refusesStart = refusesStart;
        await expect(runService(s.options(["install", "--home", s.home]))).rejects.toThrow(line);
        expect(s.task).toMatchObject({ enabled: true, running: false });
        expect(s.found()).toMatchObject({
          program: [s.launcher(), ...launcherArgs(wantedSpec(s))],
        });
        expect(existsSync(s.launcher())).toBe(true);
      }
      // No answer once the task is registered: it names the launcher, which stays.
      const after = stand();
      after.putFails = "after";
      await expect(runService(after.options(["install", "--home", after.home]))).rejects.toThrow(
        "Task Scheduler did not answer.",
      );
      expect(after.task).toBeDefined();
      expect(existsSync(after.launcher())).toBe(true);
      expect(after.calls).toEqual(["look", "look want", "put create", "look"]);
      // No answer before it is: no task names the launcher built for it, which goes.
      const before = stand();
      before.putFails = "before";
      await expect(runService(before.options(["install", "--home", before.home]))).rejects.toThrow(
        "Task Scheduler did not answer.",
      );
      expect(before.task).toBeUndefined();
      expect(existsSync(before.launcher())).toBe(false);
    });

    it("reads the home a command without --home is for only once another's move is done", async () => {
      const s = stand();
      await runService(s.options(["install", "--home", s.home]));
      const other = join(s.base, "other home");
      const outs = [output(), output(), output()];
      s.calls = [];
      // A move to another home, and an install and an uninstall that name none, all at once.
      await Promise.all([
        runService(s.options(["install", "--home", other], { stdout: outs[0]!.stream })),
        runService(s.options(["install", "--json"], { stdout: outs[1]!.stream })),
      ]);
      expect(outs[0]!.text.split("\n")[0]).toBe(
        `The service runs on ${s.home}; it moves to ${other}.`,
      );
      // The second found the task on the home it moved to, and left it there.
      expect(JSON.parse(outs[1]!.text)).toEqual({ installed: true, running: true, unit: NAME });
      expect(s.found()).toMatchObject({
        program: [s.launcher(other), ...launcherArgs(wantedSpec(s, other))],
      });
      expect(s.calls).toEqual(["look", "look want", "put update", "look", "look", "look want"]);
      await Promise.all([
        runService(s.options(["install", "--home", s.home], { stdout: outs[0]!.stream })),
        runService(s.options(["uninstall"], { stdout: outs[2]!.stream })),
      ]);
      expect(s.task).toBeUndefined();
      expect(outs[2]!.text).toContain(`The engine's home ${s.home} is left as it is`);
    });

    it("removes the launcher it built, and only that, when the task can't be put in place", async () => {
      const s = stand();
      s.takenOnPut = true;
      expect(await refusedWith(runService(s.options(["install", "--home", s.home])))).toBe(
        "unit-not-ours",
      );
      expect(s.calls).toEqual(["look", "look want", "put create"]);
      expect(existsSync(s.launcher())).toBe(false);
      // One that was there before stays.
      const before = await windowsLaunchers().build(s.launcher());
      expect(await refusedWith(runService(s.options(["install", "--home", s.home])))).toBe(
        "unit-not-ours",
      );
      expect(await windowsLaunchers().look(s.launcher())).toEqual(before);
    });

    it("serializes installs for two homes, and leaves the launcher of the home the service left behind", async () => {
      const s = stand();
      const other = join(s.base, "other home");
      const outs = [output(), output()];
      await Promise.all([
        runService(s.options(["install", "--home", s.home], { stdout: outs[0]!.stream })),
        runService(s.options(["install", "--home", other], { stdout: outs[1]!.stream })),
      ]);
      // One ran to its end before the other looked.
      expect(s.calls).toEqual([
        "look",
        "look want",
        "put create",
        "look",
        "look",
        "look want",
        "put update",
        "look",
      ]);
      expect(s.found()).toMatchObject({
        kind: "ours",
        program: [s.launcher(other), ...launcherArgs(wantedSpec(s, other))],
      });
      expect(existsSync(s.launcher())).toBe(false);
      expect(existsSync(s.launcher(other))).toBe(true);
      // Another one still holding it past the wait: nothing is done.
      s.busy = true;
      s.calls = [];
      expect(await refusedWith(runService(s.options(["install", "--home", s.home])))).toBe("busy");
      expect(await refusedWith(runService(s.options(["uninstall"])))).toBe("busy");
      expect(s.calls).toEqual(["look", "look"]);
    });

    it("says the port when the task's engine ends at once with exit 3, from the end of its log", async () => {
      const s = stand();
      s.runs = 3;
      mkdirSync(s.home);
      await checkWindowsHome(s.home, "serve");
      writeFileSync(
        join(s.home, SERVICE_LOG),
        "Port 4791 is in use by another program; the engine keeps its port. Stop that program, or start with --port to move.\n",
      );
      await runService(s.options(["install", "--home", s.home, "--json"]));
      expect(JSON.parse(s.out.text)).toEqual({
        installed: true,
        running: false,
        unit: NAME,
        refused: "port-in-use",
        port: 4791,
      });
    });
  },
);

describe.runIf(process.platform === "win32")(
  "service uninstall on Windows",
  { timeout: WINDOWS_MS },
  () => {
    it("stops and removes only its task and its launcher, leaving the home as it is", async () => {
      const s = stand();
      await runService(s.options(["install", "--home", s.home]));
      writeFileSync(join(s.home, "record.sqlite"), "the record");
      mkdirSync(join(s.home, "bots", "b-1"), { recursive: true });
      writeFileSync(join(s.home, "bots", "b-1", "MEMORY.md"), "remember");
      const launcher = s.launcher();
      const before = treeHash(s.home, [launcher]);
      s.calls = [];
      s.out.text = "";
      await runService(s.options(["uninstall"]));
      expect(s.calls).toEqual(["look", "remove"]);
      expect(s.task).toBeUndefined();
      expect(existsSync(launcher)).toBe(false);
      expect(treeHash(s.home)).toBe(before);
      expect(s.out.text).toBe(
        `The service is stopped and the task ${NAME} is removed from Task Scheduler.\nThe engine's home ${s.home} is left as it is, with its record and its bots.\n`,
      );
      s.out.text = "";
      await runService(s.options(["uninstall", "--json"]));
      expect(JSON.parse(s.out.text)).toEqual({ installed: false, unit: NAME, removed: false });
    });

    it("leaves the task and its launcher as they are when its run does not stop, or can't be told", async () => {
      const s = stand();
      await runService(s.options(["install", "--home", s.home]));
      s.stuck = true;
      await expect(runService(s.options(["uninstall", "--json"]))).rejects.toThrow(
        `The service could not be stopped, so the task ${NAME} is left as it is: it was still running 1 seconds after it was asked to stop.`,
      );
      expect(s.task).toMatchObject({ running: true });
      expect(existsSync(s.launcher())).toBe(true);
      s.stuck = false;
      s.unsure = true;
      await expect(runService(s.options(["uninstall"]))).rejects.toThrow(
        `A run of the task ${NAME} in Task Scheduler could not be told for certain, or its program could not be watched to its end; the task is left as it was.`,
      );
      expect(s.task).toMatchObject({ running: true });
      expect(existsSync(s.launcher())).toBe(true);
    });

    it("leaves a launcher it can reach only through a link, once a junction to a second home takes the place of the folder above its own", async () => {
      const s = stand();
      const first = join(s.base, "one", "engine home");
      await runService(s.options(["install", "--home", first]));
      const recorded = s.launcher(first);
      // A second home of the engine's, with its own launcher of ours; then the folder above the
      // first home moves aside, and a junction to the second home's folder takes its place.
      const second = join(s.base, "two", "engine home");
      mkdirSync(second, { recursive: true });
      await checkWindowsHome(second, "serve");
      const kept = await windowsLaunchers().build(s.launcher(second));
      renameSync(join(s.base, "one"), join(s.base, "one moved"));
      symlinkSync(join(s.base, "two"), join(s.base, "one"), "junction");
      onTestFinished(() => rmSync(join(s.base, "one"), { force: true }));
      expect(existsSync(recorded)).toBe(true);
      s.out.text = "";
      await runService(s.options(["uninstall"]));
      expect(s.task).toBeUndefined();
      expect(s.out.text.split("\n")[1]).toMatch(
        new RegExp(
          `^${recorded.replaceAll("\\", "\\\\")} is in a home the engine could not check: .*; it is left as it is\\.$`,
        ),
      );
      // Past the home's check, the handle's own path would still refuse it.
      expect(await windowsLaunchers().remove(recorded, recorded)).toEqual({
        why: "is reached through a link to another folder",
      });
      // The second home's launcher is there, the same file it was; the first home's too.
      expect(await windowsLaunchers().look(s.launcher(second))).toEqual(kept);
      expect(existsSync(join(s.base, "one moved", "engine home", LAUNCHER_FILE))).toBe(true);
    });
  },
);

describe.runIf(process.platform === "win32")(
  "service status on Windows",
  { timeout: WINDOWS_MS },
  () => {
    it("says installed or not, running or not, and whether the engine answers, with what repairs it", async () => {
      const s = stand();
      await runService(s.options(["status"]));
      const fallback = join(s.person, ".clawtrate-engine");
      expect(s.out.text).toBe(
        `The engine is not installed as a service.\nNo engine answers in ${fallback}.\n`,
      );
      await runService(s.options(["install", "--home", s.home]));
      const launcher = s.launcher();
      const shown = [s.node, s.entry, "serve", "--home", s.home].map(windowsArg).join(" ");
      const repair = `clawtrate-engine service install --home '${s.home}'`;
      const said = async (json = false) => {
        s.out.text = "";
        await runService(s.options(["status", ...(json ? ["--json"] : [])]));
        return json ? JSON.parse(s.out.text) : s.out.text;
      };
      s.answer = running("e-7");
      expect(await said()).toBe(
        `The task ${NAME} in Task Scheduler runs ${shown}; Task Scheduler says it is running.\nThe engine e-7 listens on 127.0.0.1:4790. Sharing is off.\n`,
      );
      expect(await said(true)).toEqual({ installed: true, running: true, unit: NAME });
      s.answer = undefined;
      s.task!.running = false;
      expect(await said()).toBe(
        `The task ${NAME} in Task Scheduler runs ${shown}; Task Scheduler says it is not running, and starts it again within a minute. To start it now: ${repair}\nNo engine answers in ${s.home}.\n`,
      );
      expect(await said(true)).toEqual({ installed: true, running: false, unit: NAME });
      s.task!.enabled = false;
      expect((await said()).split("\n")[0]).toBe(
        `The task ${NAME} in Task Scheduler is set to run ${shown}, but it is turned off. To turn it on: ${repair}`,
      );
      // Its launcher, or its program, gone: install again repairs it.
      for (const gone of [launcher, s.entry]) {
        const kept = readFileSync(gone);
        rmSync(gone);
        expect((await said()).split("\n")[0]).toBe(
          `The task ${NAME} in Task Scheduler is set to run ${shown}, but ${gone} is no longer there; install again to repair it: ${repair}`,
        );
        writeFileSync(gone, kept);
      }
    });
  },
);

describe("the service's state on Windows, as status asks for it when no engine answers", () => {
  it("is our task's for the home it runs, read without changing it: off, not running, running or not said", async () => {
    const s = stand();
    // Anything but a look fails: status changes nothing.
    const refuse = () => Promise.reject(new Error("status changes no task"));
    const tasks: WindowsTasks = {
      look: s.tasks.look,
      put: refuse,
      start: refuse,
      restart: refuse,
      remove: refuse,
      hold: refuse,
    };
    const asked = {
      platform: "win32" as const,
      unitFolder: join(s.base, "no units on Windows"),
      uid: -1,
      starter: refuse,
      tasks,
    };
    const stateOf = (home = s.home) => serviceStateOf(asked, home);
    expect(await stateOf()).toBeUndefined();
    // The task install writes for the home, which it names as Windows resolves it, with its
    // launcher in it. On a POSIX host `s.home` holds "/", which install never writes in a task.
    const home = win32.resolve(s.home);
    const xmlFor = (launcher: string) =>
      taskXml(MARKER, {
        program: launcher,
        args: launcherArgs(wantedSpec(s, home)),
        folder: s.person,
      });
    s.task = { xml: xmlFor(s.launcher(home)), enabled: true, running: false, result: 0 };
    expect(await stateOf()).toBe("stopped");
    s.task.running = true;
    expect(await stateOf()).toBe("running");
    Object.assign(s.task, { running: false, enabled: false });
    expect(await stateOf()).toBe("unloaded");
    // The same home in another case, or with a separator at its end, which Windows takes alike.
    expect(await stateOf(`${s.home.toUpperCase()}\\`)).toBe("unloaded");
    // Another home, or a task of ours whose launcher is not in the home it serves: no service of it.
    expect(await stateOf(join(s.base, "another home"))).toBeUndefined();
    s.task.xml = xmlFor(s.launcher(win32.dirname(home)));
    expect(await stateOf()).toBeUndefined();
    s.task.xml = xmlFor(s.launcher(home));
    // A task Task Scheduler gives with more than one action, or a state it did not say.
    const given = (change: Partial<Extract<TaskFound, { kind: "ours" }>>) =>
      serviceStateOf(
        {
          ...asked,
          tasks: {
            ...tasks,
            look: async () => ({
              me: ME,
              name: NAME,
              found: { ...s.found(), ...change } as TaskFound,
            }),
          },
        },
        s.home,
      );
    expect(await given({ actions: 2 })).toBeUndefined();
    expect(await given({ state: 0, enabled: true })).toBe("unknown");
    // A task this user can't read, or one not ours, at the name.
    for (const other of ["denied", "not-ours"] as const) {
      s.other = other;
      expect(await stateOf()).toBeUndefined();
    }
    s.other = undefined;
    // No Task Scheduler given: nothing to say. Task Scheduler not answering: the look's failure.
    const { platform, unitFolder, uid, starter } = asked;
    expect(await serviceStateOf({ platform, unitFolder, uid, starter }, s.home)).toBeUndefined();
    const silent = new Error("Task Scheduler did not answer as the engine expected.");
    await expect(
      serviceStateOf({ ...asked, tasks: { ...tasks, look: () => Promise.reject(silent) } }, s.home),
    ).rejects.toBe(silent);
    expect(new Set(s.calls)).toEqual(new Set(["look"]));
  });
});

describe.runIf(process.platform === "win32")("Task Scheduler's own check", () => {
  it("takes the definition for paths with spaces and other alphabets, registering nothing", async () => {
    const tasks = powerShellTasks(
      `Clawtrate engine test ${randomBytes(4).toString("hex")} `,
      MARKER,
      runWindowsPowerShell,
    );
    // Nothing is at a name of the test's own; the name ends with the person's SID.
    const look = await tasks.look();
    expect(look).toEqual({
      me: expect.stringMatching(/^S-1-5-[\d-]+$/),
      name: expect.stringMatching(/^Clawtrate engine test [0-9a-f]{8} S-1-5-[\d-]+$/),
      found: { kind: "none" },
    });
    expect(look.name.endsWith(look.me)).toBe(true);
    for (const home of ["C:\\Users\\Zoë Q\\.clawtrate-engine", "D:\\a & b <c>\\東京 home"]) {
      const spec: LauncherSpec = {
        program: "C:\\Program Files\\nodejs\\node.exe",
        args: ["C:\\x y\\bin.ts", "serve", "--home", home],
        kept: WINDOWS_KEPT,
        values: { HOME: "C:\\Users\\Zoë Q", PATH: "C:\\Windows\\System32", [SERVICE_ENV]: "1" },
      };
      await tasks.validate(
        taskXml(MARKER, {
          program: win32.join(home, LAUNCHER_FILE),
          args: launcherArgs(spec),
          folder: "C:\\Users\\Zoë Q",
        }),
      );
    }
    expect((await tasks.look()).found).toEqual({ kind: "none" });
  });
});

/**
 * Whether the process `pid` shows a window: a top-level one of its own, or the window of a console
 * it is attached to (`none` for no console, `windowless` for one with no window).
 */
async function windowOf(
  pid: number,
): Promise<{ main: boolean; console: string; sameSession: boolean }> {
  const said = await runWindowsPowerShell(
    [
      "$ErrorActionPreference = 'Stop'",
      "[Console]::Out.Flush()",
      "$native = [AppDomain]::CurrentDomain.DefineDynamicAssembly([Reflection.AssemblyName]::new('Windows'), 'Run').DefineDynamicModule('Windows').DefineType('Native', 'Public, Class')",
      native("kernel32.dll", "FreeConsole", "[Boolean]", ""),
      native("kernel32.dll", "AttachConsole", "[Boolean]", "[UInt32]"),
      native("kernel32.dll", "GetConsoleWindow", "[IntPtr]", ""),
      native("user32.dll", "IsWindowVisible", "[Boolean]", "[IntPtr]"),
      "$native = $native.CreateType()",
      "$process = [Diagnostics.Process]::GetProcessById([int]$env:CLAWTRATE_PID)",
      "$main = $process.MainWindowHandle -ne [IntPtr]::Zero",
      // A console is attached to, and a window found, only within one's own session.
      "$same = $process.SessionId -eq [Diagnostics.Process]::GetCurrentProcess().SessionId",
      "[void]$native::FreeConsole()",
      "$console = 'none'",
      "if ($native::AttachConsole([UInt32]$env:CLAWTRATE_PID)) {",
      "  $w = $native::GetConsoleWindow()",
      "  if ($w -eq [IntPtr]::Zero) { $console = 'windowless' } elseif ($native::IsWindowVisible($w)) { $console = 'visible' } else { $console = 'hidden' }",
      "  [void]$native::FreeConsole()",
      "}",
      "[Console]::Out.Write('window|' + [int]$main + '|' + $console + '|' + [int]$same)",
    ].join("\n"),
    { CLAWTRATE_PID: String(pid) },
  );
  const [, main, console, same] = said.trim().split("|");
  return { main: main === "1", console: console ?? said, sameSession: same === "1" };
}

/** The Windows subsystem a program's header names: 2 for one with no console, 3 for a console one. */
function subsystemOf(file: string): number {
  const bytes = readFileSync(file);
  return bytes.readUInt16LE(bytes.readUInt32LE(0x3c) + 24 + 68);
}

/** Whether a process with `pid` is still running. */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** A process `lowered` started: its PID, its exit code once it exits, and a way to end it. */
interface Lowered {
  pid: number;
  exited: Promise<number>;
  kill(): void;
}

/**
 * Starts `program` with `args`, inheriting `env`, with a basic user's token that Windows cuts from
 * this process's own. On a runner with UAC off, the administrator's cut token still reads as
 * elevated. Gives the process once it runs.
 */
async function lowered(
  program: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): Promise<Lowered> {
  const script = [
    "$PSModuleAutoLoadingPreference = 'None'",
    "$ErrorActionPreference = 'Stop'",
    "$native = [AppDomain]::CurrentDomain.DefineDynamicAssembly([Reflection.AssemblyName]::new('Lowered'), 'Run').DefineDynamicModule('Lowered').DefineType('Native', 'Public, Class')",
    native(
      "advapi32.dll",
      "SaferCreateLevel",
      "[Boolean]",
      "[UInt32], [UInt32], [UInt32], [IntPtr].MakeByRefType(), [IntPtr]",
    ),
    native(
      "advapi32.dll",
      "SaferComputeTokenFromLevel",
      "[Boolean]",
      "[IntPtr], [IntPtr], [IntPtr].MakeByRefType(), [UInt32], [IntPtr]",
    ),
    native(
      "advapi32.dll",
      "CreateProcessAsUserW",
      "[Boolean]",
      "[IntPtr], [String], [Text.StringBuilder], [IntPtr], [IntPtr], [Boolean], [UInt32], [IntPtr], [String], [byte[]], [byte[]]",
    ),
    native("kernel32.dll", "WaitForSingleObject", "[UInt32]", "[IntPtr], [UInt32]"),
    native("kernel32.dll", "GetExitCodeProcess", "[Boolean]", "[IntPtr], [UInt32].MakeByRefType()"),
    "$native = $native.CreateType()",
    // SAFER_SCOPEID_USER, SAFER_LEVELID_NORMALUSER, SAFER_LEVEL_OPEN.
    "$level = [IntPtr]::Zero",
    "if (-not $native::SaferCreateLevel(2, 0x20000, 1, [ref]$level, [IntPtr]::Zero)) { throw 'No basic user level.' }",
    "$token = [IntPtr]::Zero",
    "if (-not $native::SaferComputeTokenFromLevel($level, [IntPtr]::Zero, [ref]$token, 0, [IntPtr]::Zero)) { throw 'No basic user token.' }",
    "$si = [byte[]]::new(104); $si[0] = 104",
    "$pi = [byte[]]::new(24)",
    "$line = [Text.StringBuilder]::new($env:CLAWTRATE_LINE, 32768)",
    "if (-not $native::CreateProcessAsUserW($token, $env:CLAWTRATE_PROGRAM, $line, [IntPtr]::Zero, [IntPtr]::Zero, $false, 0, [IntPtr]::Zero, [NullString]::Value, $si, $pi)) { throw 'Not started.' }",
    "[Console]::Out.WriteLine('pid|' + [BitConverter]::ToInt32($pi, 16))",
    "[Console]::Out.Flush()",
    "$process = [IntPtr]::new([BitConverter]::ToInt64($pi, 0))",
    "[void]$native::WaitForSingleObject($process, [UInt32]::MaxValue)",
    "$code = [UInt32]0",
    "[void]$native::GetExitCodeProcess($process, [ref]$code)",
    "[Console]::Out.WriteLine('exit|' + $code)",
  ].join("\n");
  const shell = win32.join(
    process.env.SystemRoot ?? "C:\\Windows",
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
  );
  const helper = spawn(
    shell,
    [
      "-NoLogo",
      "-NoProfile",
      "-NonInteractive",
      "-EncodedCommand",
      Buffer.from(script, "utf16le").toString("base64"),
    ],
    {
      env: {
        ...env,
        CLAWTRATE_PROGRAM: program,
        CLAWTRATE_LINE: [program, ...args].map(windowsArg).join(" "),
      },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    },
  );
  let said = "";
  let failed = "";
  helper.stderr.on("data", (chunk: Buffer) => (failed += chunk.toString("utf8")));
  const line = (key: string) =>
    new Promise<number>((resolve, reject) => {
      const look = () => {
        const found = new RegExp(`^${key}\\|(\\d+)\\r?$`, "m").exec(said);
        if (found !== null) resolve(Number(found[1]));
      };
      helper.stdout.on("data", (chunk: Buffer) => {
        said += chunk.toString("utf8");
        look();
      });
      helper.once("close", () => {
        look();
        reject(
          new Error(`The launcher was not started with a basic user's token: ${said} ${failed}`),
        );
      });
    });
  const exited = line("exit");
  exited.catch(() => undefined);
  const pid = await line("pid");
  return {
    pid,
    exited,
    kill: () => {
      if (alive(pid)) process.kill(pid);
    },
  };
}

/**
 * What a case can start in place of the launcher at `launcher`: that launcher, or, where this
 * test's own token is elevated and no token cut from it reads otherwise, as on a GitHub-hosted
 * runner, the launcher's stand-in beside it, the same program without its token check, under the
 * launcher's own file name. The launcher itself is seen to start nothing there.
 */
async function runnable(launcher: string): Promise<string> {
  if (!(await ownToken()).elevated) return launcher;
  const standIn = join(win32.dirname(launcher), "stand-in", LAUNCHER_FILE);
  mkdirSync(win32.dirname(standIn));
  writeFileSync(standIn, launcherStandIn(MARKER, LAUNCHER_VERSION));
  console.log(`This test's own token is elevated, so the cases start ${standIn}.`);
  return standIn;
}

async function ownToken() {
  const said = await runWindowsPowerShell(TOKEN_OF_NODE, { CLAWTRATE_PID: String(process.pid) });
  const [sid, elevated] = said.trim().split("|");
  if (!sid || (elevated !== "0" && elevated !== "1")) throw new Error("Unreadable Node token.");
  return { sid, elevated: elevated === "1" };
}

// Process.Start with credentials uses CreateProcessWithLogonW. Its 1024-character limit
// includes the executable, which .NET always quotes, and the space before the arguments.
function accountLine(node: string, args: string[], stage: string) {
  const line = args.map(windowsArg).join(" ");
  const length = `"${node}" ${line}`.length;
  if (length >= 1024)
    throw new Error(`Command too long for Windows during ${stage} (${length} characters).`);
  return { line, length };
}

function probeCommand(probe: string, launcher: string, spec: LauncherSpec) {
  const hash = createHash("sha256").update(launcherImage(MARKER, LAUNCHER_VERSION)).digest("hex");
  return {
    args: [probe, "launch", launcher, hash],
    // Only the probe needs these words. Each is a letter and base64url, with no spaces.
    env: { CLAWTRATE_LAUNCH_WORDS: launcherArgs(spec).join(" ") },
  };
}

function accountJson(text: string, stage: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`Invalid JSON from the standard account during ${stage}.`);
  }
}

it("F-766: the account command fits Windows even when the launcher's arguments would overflow it", () => {
  const program = "C:\\Program Files\\Node 26\\node.exe";
  const probe = "C:\\Shared files\\launch test\\launcher-probe.mts";
  const home = "C:\\Test homes\\Zoë ü";
  const launcher = win32.join(home, ".clawtrate-engine", LAUNCHER_FILE);
  const args = [probe, "child", win32.join(win32.dirname(launcher), "launcher-probe.json")];
  const values = { HOME: home, PATH: "C:\\Windows\\System32", [SERVICE_ENV]: "1" };
  const command = probeCommand(probe, launcher, { program, args, kept: WINDOWS_KEPT, values });
  const words = command.env.CLAWTRATE_LAUNCH_WORDS.split(" ");
  expect(() => accountLine(program, [...command.args, ...words], "launcher probe")).toThrow(
    /too long/,
  );
  const { line } = accountLine(program, command.args, "launcher probe");
  expect(`"${program}" ${line}`.length).toBeLessThan(1024);
  expect(windowsArgs(line)).toEqual(command.args);
  expect(parseLauncherArgs(words)).toMatchObject({ program, args, values });
});

/** Run the unmodified launcher directly as this user. No Task Scheduler session is needed. */
async function checkDirectLaunch(
  folder: string,
  launcher: string,
  person: string,
  sid: string,
  runNode: (
    args: string[],
    env: Record<string, string>,
  ) => Promise<{ code: number | null; text: string }>,
) {
  const probe = join(folder, "launcher-probe.mts");
  copyFileSync(fileURLToPath(new URL("service-windows/launcher-probe.ts", import.meta.url)), probe);
  const path = win32.join(process.env.SystemRoot!, "System32");
  const command = probeCommand(probe, launcher, {
    program: process.execPath,
    args: [probe, "child", join(win32.dirname(launcher), "launcher-probe.json")],
    kept: WINDOWS_KEPT,
    values: { HOME: person, PATH: path, [SERVICE_ENV]: "1" },
  });
  const result = await runNode(command.args, command.env);
  expect(result.code, "The account could not check and run the installed launcher.").toBe(0);
  const { pid, code, seen } = accountJson(result.text, "launcher probe") as {
    pid: number;
    code: number;
    seen: {
      names: string[];
      identity: string;
      home: string;
      path: string;
      parent: number;
      marker: string;
      execArgv: string[];
    };
  };
  expect(code, "The production launcher or its Node child failed.").toBe(0);
  expect(pid).toBeGreaterThan(0);
  expect(seen.parent).toBe(pid);
  expect(seen.identity === `${sid}|0`, "Expected the target user's non-elevated child.").toBe(true);
  expect(seen.home === person && seen.path === path, "Unexpected child HOME or PATH.").toBe(true);
  expect(seen.marker).toBe("1");
  expect(isDeepStrictEqual(seen.execArgv, []), "Unexpected Node options in the child.").toBe(true);
  const kept = new Set(WINDOWS_KEPT.map((name) => name.toUpperCase()));
  expect(seen.names.filter((name) => !kept.has(name.toUpperCase())).sort()).toEqual(
    ["HOME", "PATH", SERVICE_ENV].sort(),
  );
}

/** Waits up to `ms` for `child` to exit, then gives its exit code and signal. */
async function exitOf(child: ChildProcess | Lowered, ms = 15_000) {
  if ("exited" in child) {
    return Promise.race([
      child.exited.then((code) => ({ code, signal: null })),
      sleep(ms).then(() => {
        throw new Error(`The process ${child.pid} did not exit within ${ms / 1000} seconds.`);
      }),
    ]);
  }
  if (child.exitCode !== null || child.signalCode !== null) {
    return { code: child.exitCode, signal: child.signalCode };
  }
  return Promise.race([
    new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) =>
      child.once("exit", (code, signal) => resolve({ code, signal })),
    ),
    sleep(ms).then(() => {
      throw new Error(`The process ${child.pid} did not exit within ${ms / 1000} seconds.`);
    }),
  ]);
}

describe.runIf(process.platform === "win32")(
  "the launcher on this computer",
  { timeout: WINDOWS_MS },
  () => {
    let folder = "";
    let launcher = "";
    /** What the cases start: the launcher, or its stand-in where this test's token is elevated. */
    let runs = "";
    beforeAll(async () => {
      folder = join(realpathSync.native(tempDir("service-launcher-")), "Zoë launch ü");
      mkdirSync(folder, { recursive: true });
      launcher = join(folder, LAUNCHER_FILE);
      const built = await windowsLaunchers().build(launcher);
      expect(built).toMatchObject({ kind: "file", ours: true, current: true, links: 1 });
      runs = await runnable(launcher);
    }, 120_000);

    /** Starts the launcher or its stand-in on `spec` with `env` as its own environment. */
    async function launch(spec: LauncherSpec, env: NodeJS.ProcessEnv = process.env) {
      const child = await lowered(runs, launcherArgs(spec), env);
      onTestFinished(() => {
        child.kill();
      });
      return child;
    }

    /** A Node program that writes what it was started with to `seen`, then runs until `stop` is there. */
    function program(dir: string) {
      const seen = join(dir, "seen.json");
      const stop = join(dir, "stop");
      const file = join(dir, "program.mjs");
      writeFileSync(
        file,
        [
          'import { existsSync, writeFileSync } from "node:fs";',
          `writeFileSync(${JSON.stringify(seen)}, JSON.stringify({ env: process.env, argv: process.argv.slice(2), execArgv: process.execArgv, pid: process.pid }));`,
          `setInterval(() => { if (existsSync(${JSON.stringify(stop)})) process.exit(7); }, 50);`,
        ].join("\n"),
      );
      const read = async () => {
        for (let tries = 0; tries < 200 && !existsSync(seen); tries++) await sleep(50);
        return JSON.parse(readFileSync(seen, "utf8")) as {
          env: Record<string, string>;
          argv: string[];
          execArgv: string[];
          pid: number;
        };
      };
      return { file, read, stop: () => writeFileSync(stop, "") };
    }

    it("has no console, and starts its program with only the names it keeps and the values it is given, before Node reads any", async () => {
      expect(subsystemOf(launcher)).toBe(2);
      const dir = join(folder, "env");
      mkdirSync(dir);
      const preloaded = join(dir, "preloaded");
      const preload = join(dir, "preload.cjs");
      writeFileSync(preload, `require("fs").writeFileSync(${JSON.stringify(preloaded)}, "yes");\n`);
      // The preload runs when Node itself is given it, its path in quotes as it holds a space.
      const nodeOptions = `--require ${JSON.stringify(preload)}`;
      spawnSync(process.execPath, ["-e", "0"], {
        env: { ...process.env, NODE_OPTIONS: nodeOptions },
      });
      expect(existsSync(preloaded)).toBe(true);
      rmSync(preloaded);
      const { file, read, stop } = program(dir);
      const args = [file, "a b", 'q"uote\\', "", "Zoë 東京"];
      const child = await launch(
        {
          program: process.execPath,
          args,
          kept: WINDOWS_KEPT,
          values: { HOME: "C:\\home here", PATH: "C:\\p1;C:\\p 2", [SERVICE_ENV]: "1" },
        },
        {
          ...process.env,
          // What the person's environment could hold: a preload, the marker set otherwise, a secret.
          NODE_OPTIONS: nodeOptions,
          [SERVICE_ENV]: "0",
          CLAWTRATE_ENGINE_SERVICE_ENV: "from the person's environment",
          SECRET_TOKEN: "kept out",
        },
      );
      const seen = await read();
      expect(existsSync(preloaded)).toBe(false);
      expect(seen.execArgv).toEqual([]);
      expect(seen.argv).toEqual(args.slice(1));
      const kept = new Set(WINDOWS_KEPT.map((name) => name.toUpperCase()));
      for (const name of Object.keys(seen.env)) {
        expect(kept.has(name.toUpperCase()) || ["HOME", "PATH", SERVICE_ENV].includes(name)).toBe(
          true,
        );
      }
      expect(seen.env).toMatchObject({
        HOME: "C:\\home here",
        PATH: "C:\\p1;C:\\p 2",
        [SERVICE_ENV]: "1",
      });
      // A name kept whatever its case in the launcher's own environment.
      const root = Object.entries(seen.env).find(([name]) => name.toUpperCase() === "SYSTEMROOT");
      expect(root?.[1]).toBe(process.env.SystemRoot);
      expect(seen.env.NODE_OPTIONS).toBeUndefined();
      expect(seen.env.SECRET_TOKEN).toBeUndefined();
      // Neither shows a window: the launcher has none, its program's console has none.
      expect(await windowOf(child.pid!)).toEqual({
        main: false,
        console: "none",
        sameSession: true,
      });
      const shown = await windowOf(seen.pid);
      expect(shown).toMatchObject({ main: false, sameSession: true });
      expect(["windowless", "hidden"]).toContain(shown.console);
      // It ends with its program's exit code.
      stop();
      expect(await exitOf(child)).toEqual({ code: 7, signal: null });
    });

    it("takes its program, and all that program started, with it when it is ended", async () => {
      const dir = join(folder, "job");
      mkdirSync(dir);
      const { file, read } = program(dir);
      const child = await launch({
        program: process.execPath,
        args: [file],
        kept: WINDOWS_KEPT,
        values: {},
      });
      const { pid } = await read();
      expect(alive(pid)).toBe(true);
      child.kill();
      await exitOf(child);
      for (let tries = 0; tries < 100 && alive(pid); tries++) await sleep(50);
      expect(alive(pid)).toBe(false);
    });

    it("ends with 120 for arguments it can't read and 121 for a program that can't start", async () => {
      const word = (kind: string, value: string | Buffer) =>
        `${kind}${Buffer.from(value).toString("base64url")}`;
      const node = word("p", process.execPath);
      const line = word("c", `"${process.execPath}" -e 0`);
      for (const args of [
        ["xAA"],
        ["pQQ=="],
        // No command line, or no program; one of them twice.
        [node],
        [line],
        [node, line, line],
        // A value with no name; text that is not UTF-8; base64url with bits left over.
        [node, line, word("e", "=x")],
        [node, line, word("e", Buffer.from([0x41, 0x3d, 0xff]))],
        [node, line, "eQR"],
        // A word of no text at all.
        [node, line, "k"],
      ]) {
        expect(await exitOf(await lowered(runs, args)), args.join(" ")).toEqual({
          code: LAUNCHER_EXIT.unreadable,
          signal: null,
        });
      }
      // Read as written, the same words run the program, which Node can't do without SystemRoot.
      expect(await exitOf(await lowered(runs, [node, line, word("k", "SystemRoot")]))).toEqual({
        code: 0,
        signal: null,
      });
      const missing = await launch({
        program: join(folder, "none.exe"),
        args: [],
        kept: [],
        values: {},
      });
      expect(await exitOf(missing)).toEqual({ code: LAUNCHER_EXIT.unstarted, signal: null });
    });

    it("starts nothing when its own token is elevated, or can't be read, and its program when it is not", async () => {
      const dir = join(folder, "elevated");
      mkdirSync(dir);
      const { file, read, stop } = program(dir);
      // Started as this process is: elevated where this process is, as on a GitHub-hosted runner.
      const { elevated, sid } = await ownToken();
      console.log(`This test's own token is ${elevated ? "" : "not "}elevated.`);
      const plain = spawn(
        launcher,
        launcherArgs({ program: process.execPath, args: [file], kept: WINDOWS_KEPT, values: {} }),
        { stdio: "ignore" },
      );
      onTestFinished(() => {
        plain.kill();
      });
      if (elevated) {
        expect(await exitOf(plain)).toEqual({ code: LAUNCHER_EXIT.elevated, signal: null });
        expect(existsSync(join(dir, "seen.json"))).toBe(false);
      } else {
        await read();
        stop();
        expect(await exitOf(plain)).toEqual({ code: 7, signal: null });
        await checkDirectLaunch(dir, launcher, dir, sid, async (args, env) => {
          const ran = spawnSync(process.execPath, args, {
            env: {
              ...env,
              SystemRoot: process.env.SystemRoot,
              USERPROFILE: dir,
              TEMP: dir,
              TMP: dir,
            },
            windowsHide: true,
            timeout: 45_000,
            encoding: "utf8",
          });
          if (ran.error) throw ran.error;
          return { code: ran.status, text: ran.stdout };
        });
      }
    });

    it("is removed only through a handle to the file of ours at the place asked, never through a link", async () => {
      const dir = join(folder, "remove");
      const real = join(dir, "real");
      mkdirSync(real, { recursive: true });
      const file = join(real, LAUNCHER_FILE);
      const built = await windowsLaunchers().build(file);
      if (built === "taken") throw new Error("taken");
      // Reached through a junction, it is not at the place asked, and stays.
      const link = join(dir, "link");
      symlinkSync(real, link, "junction");
      onTestFinished(() => rmSync(link, { force: true }));
      const through = join(link, LAUNCHER_FILE);
      const asked = join(link, LAUNCHER_FILE);
      expect(await windowsLaunchers().remove(through, asked)).toEqual({
        why: "is reached through a link to another folder",
      });
      // Another file than the one put there stays; so does a file that is not ours.
      expect(await windowsLaunchers().remove(file, built.final, "1:2:3")).toEqual({
        why: "is not the file the engine put there",
      });
      const theirs = join(real, "theirs.exe");
      writeFileSync(theirs, "MZ someone else's");
      expect(await windowsLaunchers().remove(theirs, theirs)).toEqual({
        why: "was not written by clawtrate-engine",
      });
      expect(await windowsLaunchers().remove(file, built.final, built.id)).toEqual({
        removed: true,
      });
      expect(existsSync(file)).toBe(false);
      expect(readFileSync(theirs, "utf8")).toBe("MZ someone else's");
    });
  },
);

describe.runIf(process.platform === "win32")(
  "stopping a run of the task on this computer",
  { timeout: WINDOWS_MS },
  () => {
    let folder = "";
    let launcher = "";
    beforeAll(async () => {
      folder = join(realpathSync.native(tempDir("service-stop-")), "Zoë stop ü");
      mkdirSync(folder, { recursive: true });
      const built = join(folder, "built", LAUNCHER_FILE);
      mkdirSync(join(folder, "built"));
      await windowsLaunchers().build(built);
      launcher = await runnable(built);
    }, 120_000);

    /** The launcher running a Node program that runs until it is ended; gives both processes. */
    async function started() {
      const pidFile = join(folder, `${randomBytes(4).toString("hex")}.pid`);
      const child = await lowered(
        launcher,
        launcherArgs({
          program: process.execPath,
          args: [
            "-e",
            `require("fs").writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setInterval(() => {}, 1000);`,
          ],
          kept: WINDOWS_KEPT,
          values: {},
        }),
      );
      onTestFinished(() => {
        child.kill();
      });
      for (let tries = 0; tries < 200 && !existsSync(pidFile); tries++) await sleep(50);
      return { child, program: Number(readFileSync(pidFile, "utf8")) };
    }

    /**
     * `Off` from the task script, on a stand-in task whose one run has `pid` as its process while
     * that process runs (none for -1), and whose `Stop` does nothing, ends that process, or fails.
     */
    async function off(
      pid: number,
      stop: "nothing" | "kill" | "fail",
      waitMs = 6000,
      program = launcher,
    ) {
      const said = await runWindowsPowerShell(
        [
          "$ErrorActionPreference = 'Stop'",
          "$program = $env:CLAWTRATE_PROGRAM",
          "$wait = [int]$env:CLAWTRATE_WAIT",
          ...STOP_LINES,
          "$t = [PSCustomObject]@{ Enabled = $true; Id = [int]$env:CLAWTRATE_PID; Stops = 0; Kills = ($env:CLAWTRATE_STOP -ceq 'kill') }",
          "$t.PSObject.Methods.Add([Management.Automation.PSScriptMethod]::new('GetInstances', { param($flags) if ($this.Id -lt 0) { return ,@() }; $on = $this.Id -eq 0; if (-not $on) { try { $on = -not [Diagnostics.Process]::GetProcessById($this.Id).HasExited } catch { } }; if ($on) { ,@([PSCustomObject]@{ EnginePID = $this.Id; InstanceGuid = '{0}' }) } else { ,@() } }))",
          "$t.PSObject.Methods.Add([Management.Automation.PSScriptMethod]::new('Stop', { param($flags) $this.Stops++; if ($env:CLAWTRATE_STOP -ceq 'fail') { throw 'Task Scheduler refused the stop.' }; if ($this.Kills) { [Diagnostics.Process]::GetProcessById($this.Id).Kill() } }))",
          "$result = Off $t",
          "[Console]::Out.Write($result + '|' + [int][bool]$t.Enabled + '|' + $t.Stops)",
        ].join("\n"),
        {
          CLAWTRATE_PROGRAM: program,
          CLAWTRATE_WAIT: String(waitMs),
          CLAWTRATE_PID: String(pid),
          CLAWTRATE_STOP: stop,
        },
      );
      const [result, enabled, stops] = said.trim().split("|");
      return { result, enabled: enabled === "1", stops: Number(stops) };
    }

    it("sees the launcher and its program end when Task Scheduler's stop ends the run", async () => {
      const { child, program } = await started();
      expect(await off(child.pid!, "kill")).toEqual({ result: "done", enabled: false, stops: 1 });
      expect(alive(program)).toBe(false);
      await exitOf(child);
    });

    it("ends the run through the handle that holds it when the stop leaves it going, and sees it end", async () => {
      const { child, program } = await started();
      expect(await off(child.pid!, "nothing")).toEqual({
        result: "done",
        enabled: false,
        stops: 1,
      });
      expect(alive(program)).toBe(false);
      await exitOf(child);
    });

    it("never holds or ends a copy of the task's launcher that Task Scheduler does not list as its run", async () => {
      // Started by hand, before the stop: the same program, but no run of the task.
      const bystander = await started();
      expect(await off(-1, "nothing")).toEqual({ result: "done", enabled: false, stops: 0 });
      expect(alive(bystander.child.pid!)).toBe(true);
      expect(alive(bystander.program)).toBe(true);
    });

    it("ends only the listed run when another copy of the same launcher runs beside it", async () => {
      const run = await started();
      const bystander = await started();
      // Task Scheduler's stop leaves the run going, so it is ended through the handle at half the
      // wait; the copy beside it, and what that started, are not held, and go on.
      expect(await off(run.child.pid!, "nothing")).toEqual({
        result: "done",
        enabled: false,
        stops: 1,
      });
      expect(alive(run.program)).toBe(false);
      await exitOf(run.child);
      expect(alive(bystander.child.pid!)).toBe(true);
      expect(alive(bystander.program)).toBe(true);
    });

    it("ends nothing and turns the task back on when Task Scheduler refuses to stop a run it still lists", async () => {
      const run = await started();
      const bystander = await started();
      expect(await off(run.child.pid!, "fail")).toEqual({
        result: "stuck",
        enabled: true,
        stops: 1,
      });
      for (const pid of [run.child.pid!, run.program, bystander.child.pid!, bystander.program]) {
        expect(alive(pid)).toBe(true);
      }
    });

    it("changes nothing, and ends nothing, when a run's process is not the task's program or has none", async () => {
      // A process of this test's own, not the launcher, at the PID the run names.
      const other = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
        stdio: "ignore",
      });
      onTestFinished(() => {
        other.kill();
      });
      await sleep(500);
      expect(await off(other.pid!, "kill")).toEqual({ result: "unsure", enabled: true, stops: 0 });
      expect(alive(other.pid!)).toBe(true);
      expect(await off(0, "nothing")).toEqual({ result: "unsure", enabled: true, stops: 0 });
    });

    it("never looks for, or ends, a process of a program that runs elsewhere too, as Node does", async () => {
      // A task whose program is Node itself, as this test's own runner is: with no run listed,
      // nothing else of Node's is held, so nothing waits and nothing ends.
      const other = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
        stdio: "ignore",
      });
      onTestFinished(() => {
        other.kill();
      });
      await sleep(500);
      // Windows names a running program by its real path, as the task names its own.
      const node = realpathSync.native(process.execPath);
      expect(await off(-1, "nothing", 3000, node)).toEqual({
        result: "done",
        enabled: false,
        stops: 0,
      });
      expect(alive(other.pid!)).toBe(true);
      // Its run is waited for, but never ended through a handle: one that doesn't stop is left.
      expect(await off(other.pid!, "nothing", 3000, node)).toEqual({
        result: "stuck",
        enabled: true,
        stops: 1,
      });
      expect(alive(other.pid!)).toBe(true);
    });
  },
);

describe.runIf(process.platform === "win32")(
  "changing the task on this computer",
  { timeout: WINDOWS_MS },
  () => {
    /**
     * `Act` from the task script on stand-ins for Task Scheduler's folder and a task of ours with
     * no run, enabled as `enabled` says: `Run`, `RegisterTaskDefinition` and `DeleteTask` succeed,
     * or throw a COM error with the HRESULT given; `GetInstances` throws from its call `failsAt`
     * on. Gives what `Act` gave, or `threw`, then whether the task is on and what was called.
     */
    async function act(
      what: "put" | "remove" | "restart",
      {
        mode = "create",
        enabled = true,
        run,
        register,
        remove,
        failsAt = 0,
      }: {
        mode?: "create" | "update";
        enabled?: boolean;
        run?: number;
        register?: number;
        remove?: number;
        failsAt?: number;
      } = {},
    ) {
      const fails = (code: number | undefined) =>
        code === undefined
          ? ""
          : `throw [Runtime.InteropServices.COMException]::new('refused', ${code})`;
      const said = await runWindowsPowerShell(
        [
          "$ErrorActionPreference = 'Stop'",
          "function Codes($e) { $codes = @(); $x = $e.Exception; while ($null -ne $x) { $codes += $x.HResult; $x = $x.InnerException }; $codes }",
          "$program = ''",
          "$wait = 3000",
          ...STOP_LINES,
          ...TASK_LINES,
          "function Want() { 'wanted' }",
          "$calls = [Collections.Generic.List[string]]::new()",
          "$task = [PSCustomObject]@{ Enabled = ($env:CLAWTRATE_ENABLED -ceq '1'); Looks = 0 }",
          `$task.PSObject.Methods.Add([Management.Automation.PSScriptMethod]::new('GetInstances', { param($flags) $this.Looks++; if ([int]$env:CLAWTRATE_FAILS_AT -gt 0 -and $this.Looks -ge [int]$env:CLAWTRATE_FAILS_AT) { throw 'lost' }; ,@() }))`,
          `$task.PSObject.Methods.Add([Management.Automation.PSScriptMethod]::new('Run', { param($p) $calls.Add('run'); ${fails(run)} }))`,
          "$root = [PSCustomObject]@{}",
          `$root.PSObject.Methods.Add([Management.Automation.PSScriptMethod]::new('RegisterTaskDefinition', { param($n, $d, $flags, $u, $p, $l, $s) $calls.Add('register ' + $flags); ${fails(register)} }))`,
          "$root.PSObject.Methods.Add([Management.Automation.PSScriptMethod]::new('GetTask', { param($n) $task }))",
          `$root.PSObject.Methods.Add([Management.Automation.PSScriptMethod]::new('DeleteTask', { param($n, $f) $calls.Add('delete'); ${fails(remove)} }))`,
          "$name = 'Clawtrate engine test'",
          "$do = $env:CLAWTRATE_DO",
          "$ours = $env:CLAWTRATE_MODE -ceq 'update' -or $do -cne 'put'",
          "$kind = 'none'",
          "if ($ours) { $kind = 'ours' }",
          "try { $result = Act } catch { $result = 'threw' }",
          "[Console]::Out.Write($result + '|' + [int][bool]$task.Enabled + '|' + ($calls -join ','))",
        ].join("\n"),
        {
          CLAWTRATE_DO: what,
          CLAWTRATE_TASK_MODE: mode,
          CLAWTRATE_MODE: mode,
          CLAWTRATE_ENABLED: enabled ? "1" : "0",
          CLAWTRATE_FAILS_AT: String(failsAt),
        },
      );
      const [result, on, calls] = said.trim().split("|");
      return { result, enabled: on === "1", calls: calls === "" ? [] : calls!.split(",") };
    }

    it("says what came of a start once the task is registered, whatever Task Scheduler said", async () => {
      expect(await act("put")).toEqual({
        result: "done",
        enabled: true,
        calls: ["register 2", "run"],
      });
      // SCHED_E_USER_NOT_LOGGED_ON and ERROR_REQUEST_REFUSED: nobody logged in to start it for.
      for (const code of [0x80041320 | 0, 0x800710e0 | 0]) {
        expect(await act("put", { run: code })).toMatchObject({
          result: "no-session",
          enabled: true,
        });
      }
      // SCHED_E_SERVICE_NOT_RUNNING is Task Scheduler's own service, not the person's session.
      expect(await act("put", { run: 0x80041315 | 0 })).toMatchObject({
        result: "no-scheduler",
        enabled: true,
      });
      expect(await act("put", { run: 0x80070005 | 0, mode: "update" })).toEqual({
        result: "unstarted",
        enabled: true,
        calls: ["register 4", "run"],
      });
    });

    it("turns the task back as it was when registering, removing or seeing its run end fails", async () => {
      for (const enabled of [true, false]) {
        expect(await act("put", { mode: "update", enabled, register: 0x80070005 | 0 })).toEqual({
          result: "threw",
          enabled,
          calls: ["register 4"],
        });
        expect(await act("remove", { enabled, remove: 0x80070005 | 0 })).toEqual({
          result: "threw",
          enabled,
          calls: ["delete"],
        });
        // Task Scheduler stops answering while the run is seen to end.
        expect(await act("remove", { enabled, failsAt: 2 })).toEqual({
          result: "threw",
          enabled,
          calls: [],
        });
      }
      // A name something else took in between: nothing is registered over it.
      expect(await act("put", { register: 0x800700b7 | 0 })).toEqual({
        result: "taken",
        enabled: true,
        calls: ["register 2"],
      });
      expect(await act("remove")).toEqual({ result: "done", enabled: false, calls: ["delete"] });
    });
  },
);

describe.runIf(process.platform === "win32")(
  "one install or uninstall at a time on this computer",
  { timeout: WINDOWS_MS },
  () => {
    it("is held by the first, waited for by the next, and taken by the next once it is let go", async () => {
      const prefix = `Clawtrate engine test ${randomBytes(4).toString("hex")} `;
      const first = await holdWindowsLock(prefix, 5000);
      expect(first).toBeTypeOf("function");
      expect(await holdWindowsLock(prefix, 300)).toBeUndefined();
      const next = holdWindowsLock(prefix, 20_000);
      await sleep(500);
      await first!();
      const third = await next;
      expect(third).toBeTypeOf("function");
      await third!();
      // Another task's name is another hold.
      const elsewhere = await holdWindowsLock(`${prefix}other `, 300);
      expect(elsewhere).toBeTypeOf("function");
      await elsewhere!();
    });
  },
);

/** A port nothing listens on just now. */
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  await new Promise((resolve) => server.close(resolve));
  return port;
}

describe.runIf(process.platform === "win32")("serve under the service on Windows", () => {
  it("writes its log to service.log in its home, with why a start failed, and nothing to its own output", async () => {
    const root = tempDir("service-log-");
    const person = join(root, "person");
    mkdirSync(person);
    const home = join(root, "home");
    const port = await freePort();
    const out = output();
    const serve = (stop: AbortSignal) =>
      runServe({
        argv: ["--home", home, "--port", String(port)],
        agents: new Map([["codex", new ScriptedAgent({ turns: [] })]]),
        env: { [SERVICE_ENV]: "1" },
        personHome: person,
        platform: "win32",
        setUp: {
          home: person,
          platform: "win32",
          start: () => {
            throw new Error("nothing is started in a test");
          },
          canRun: () => false,
        },
        stdout: out.stream,
        stop,
      });
    const stop = new AbortController();
    const serving = await serve(stop.signal);
    onTestFinished(async () => {
      stop.abort();
      await serving.closed;
    });
    const log = join(home, SERVICE_LOG);
    expect(readFileSync(log, "utf8")).toContain(
      `The engine is running in ${home}.\nIt listens on 127.0.0.1:${port}.\n`,
    );
    stop.abort();
    await serving.closed;
    // Its port held by another program: the start fails, and says why in the log.
    const holder = createServer();
    await new Promise<void>((resolve) => holder.listen(port, "127.0.0.1", resolve));
    onTestFinished(() => new Promise<void>((resolve) => holder.close(() => resolve())));
    await expect(serve(new AbortController().signal)).rejects.toThrow(
      `Port ${port} is in use by another program; the engine keeps its port for its devices.`,
    );
    expect(readFileSync(log, "utf8")).toMatch(
      new RegExp(
        `\\nPort ${port} is in use by another program; the engine keeps its port for its devices\\.\\n$`,
      ),
    );
    expect(out.text).toBe("");
  });
});

/** Asked for by CI's windows job, which sets the variable. */
const ASKED = process.platform === "win32" && process.env.CLAWTRATE_WINDOWS_SERVICE_TESTS === "1";

/**
 * Fails, rather than skips, a case that makes a task in Task Scheduler, or changes the account's
 * own environment, anywhere but a GitHub-hosted runner, which is thrown away after its job.
 */
function onlyOnADisposableRunner(): void {
  if (process.env.GITHUB_ACTIONS === "true" && process.env.RUNNER_ENVIRONMENT === "github-hosted") {
    return;
  }
  throw new Error(
    "A task in Task Scheduler is made only on a GitHub-hosted runner, which is thrown away after its job.",
  );
}

const HOST = "box.tailnet.example";

/** The first frame `peer` is sent that `match` takes, skipping the others. */
async function until(peer: Peer, match: (frame: Frame) => boolean): Promise<Frame> {
  for (;;) {
    const frame = await peer.next();
    if (match(frame)) return frame;
  }
}

let commands = 0;
/** The id the engine gave what `kind` made, once it is answered. */
async function made(peer: Peer, kind: string, payload: Frame): Promise<string> {
  const id = `service-windows-${++commands}`;
  peer.send({ t: "command", id, kind, payload });
  const result = await until(peer, (frame) => frame.t === "result" && frame.id === id);
  expect(result).toMatchObject({ ok: true });
  return (result.made as string[])[0]!;
}

/** The first reply identifies the turn the device left. The second must be in that turn. */
function checkReply(
  snapshot: unknown,
  {
    botId,
    taskId,
    messageId,
    turnId,
  }: { botId: string; taskId: string; messageId: string; turnId: string },
): void {
  const bot = { taskId, turnId, role: "bot", status: "whole" };
  expect(snapshot).toMatchObject({
    task: { id: taskId, botId },
    turns: [{ id: turnId, taskId, messageId, status: "finished" }],
    messages: [
      { id: messageId, taskId, role: "person", text: "Hello" },
      { ...bot, text: "Working on it." },
      { ...bot, text: "Hello from the service." },
    ],
  });
}

async function leaveMidTurn(phone: Peer, base: string) {
  phone.send({ t: "follow", stream: "shell" });
  const botId = await made(phone, "bot.create", { name: "Ada", job: "Helps.", agent: "codex" });
  await until(
    phone,
    (frame) =>
      frame.t === "shell" &&
      (frame.bots as Frame[]).some((bot) => bot.id === botId && bot.status === "ready"),
  );
  phone.send({ t: "unfollow", stream: "shell" });
  const taskId = await made(phone, "task.create", { botId, title: "Plan" });
  phone.send({ t: "follow", stream: "task", taskId });
  await until(phone, (frame) => frame.t === "task.snapshot" && frame.taskId === taskId);
  const messageId = await made(phone, "message.send", { taskId, text: "Hello" });
  const first = (frame: Frame) =>
    (frame.events as StoredEvent[]).find(
      (event) => event.kind === "bot.message" && event.payload.text === "Working on it.",
    );
  const working = await until(
    phone,
    (frame) => frame.t === "task.events" && frame.taskId === taskId && first(frame) !== undefined,
  );
  const turnId = first(working)?.payload.turnId;
  if (typeof turnId !== "string") throw new Error("The first reply did not identify its turn.");
  phone.socket.close();
  await phone.closed;

  const file = join(base, "reply.json");
  const release = join(base, "release");
  expect(existsSync(file), "The turn ended before the device released it.").toBe(false);
  writeFileSync(release, "", { flag: "wx" });
  const deadline = Date.now() + 60_000;
  while (!lstatSync(file, { throwIfNoEntry: false })) {
    if (Date.now() >= deadline) {
      const stage = existsSync(release) ? "release still pending" : "release taken";
      throw new Error(`No committed end for task ${taskId}, turn ${turnId} within 60s, ${stage}.`);
    }
    await sleep(100);
  }
  expect(existsSync(release)).toBe(false);
  const ids = { botId, taskId, messageId, turnId };
  checkReply(JSON.parse(readFileSync(file, "utf8")), ids);
  return ids;
}

it(
  "F-766: the scripted engine commits the reply with its only client disconnected",
  { timeout: 90_000 },
  async () => {
    const base = tempDir("service-reply-");
    const engine = await startScripted(base, (agents) =>
      startEngine({
        home: join(base, "home"),
        ownerSecret: SECRET,
        agents,
        env: {},
        runsOnItsOwn: true,
      }),
    );
    onTestFinished(() => engine.close());
    const ids = await leaveMidTurn(await owner(engine.port), base);
    const back = await owner(engine.port);
    back.send({ t: "follow", stream: "task", taskId: ids.taskId });
    checkReply(await until(back, (frame) => frame.t === "task.snapshot"), ids);
  },
);

it("F-766: a finished turn and a reply event without a saved reply do not pass", () => {
  const base = tempDir("service-missing-reply-");
  const record = testRecord(join(base, "record.sqlite"), {
    projectors: {
      "bot.message"(db, event) {
        if (event.payload.messageId !== "reply") PROJECTORS["bot.message"]!(db, event);
      },
    },
  });
  witnessReply(record, base);
  const taskId = taskIdOf(createTask(record));
  const sent = sendMessage(record, taskId, "send");
  const turnId = String(sent.events[0]!.payload.startsTurn);
  const messageId = sent.receipt.made[0]!;
  record.commit({ id: "begin", kind: "turn.begin", at: 3000, payload: { turnId } });
  record.commit({
    id: "first",
    kind: "turn.message",
    at: 3500,
    payload: { turnId, messageId: "first", text: "Working on it.", whole: true },
  });
  const reply = record.commit({
    id: "reply",
    kind: "turn.message",
    at: 4000,
    payload: { turnId, messageId: "reply", text: "Hello from the service.", whole: true },
  });
  expect(reply.events[0]?.kind).toBe("bot.message");
  record.commit({ id: "end", kind: "turn.end", at: 5000, payload: { turnId, status: "finished" } });
  const saved: unknown = JSON.parse(readFileSync(join(base, "reply.json"), "utf8"));
  expect(saved).toMatchObject({
    turns: [{ status: "finished" }],
    messages: [{ role: "person" }, { role: "bot", text: "Working on it." }],
  });
  expect(() => checkReply(saved, { botId: "bot-1", taskId, messageId, turnId })).toThrow();
});

/** Asks the engine on `home` as `bin.ts` asks it on Windows. */
async function askHome(home: string): Promise<ControlAnswer> {
  const checked = await checkWindowsHome(home, "reach");
  if (checked.found === "missing") throw new NoEngineError(`${home} is not there.`);
  return askWindowsControl(checked.home, { request: "status" });
}

/** The engine's answer on `home` once `ready` takes it, looking every half second for `ms`. */
async function answerWithin(
  home: string,
  ms: number,
  ready: (answer: ControlAnswer) => boolean = () => true,
): Promise<ControlAnswer> {
  const deadline = Date.now() + ms;
  for (;;) {
    const answer = await askHome(home).catch(() => undefined);
    if (answer !== undefined && ready(answer)) return answer;
    if (Date.now() > deadline)
      throw new Error(`No engine answered in ${home} within ${ms / 1000} seconds.`);
    await sleep(500);
  }
}

/** The control file's text in `home`, or undefined while none is there. */
const controlOf = (home: string): string | undefined => {
  try {
    return readFileSync(join(home, CONTROL_FILE), "utf8");
  } catch {
    return undefined;
  }
};

/**
 * Each running process of `launcher`, with each process it started: its PID, whether its token is
 * elevated and of which type (1 default, 2 full, 3 limited), and its children's PIDs and programs.
 */
async function launched(launcher: string) {
  const said = await runWindowsPowerShell(
    [
      "$ErrorActionPreference = 'Stop'",
      "$native = [AppDomain]::CurrentDomain.DefineDynamicAssembly([Reflection.AssemblyName]::new('Token'), 'Run').DefineDynamicModule('Token').DefineType('Native', 'Public, Class')",
      native("kernel32.dll", "OpenProcess", "[IntPtr]", "[UInt32], [Boolean], [UInt32]"),
      native(
        "advapi32.dll",
        "OpenProcessToken",
        "[Boolean]",
        "[IntPtr], [UInt32], [IntPtr].MakeByRefType()",
      ),
      native(
        "advapi32.dll",
        "GetTokenInformation",
        "[Boolean]",
        "[IntPtr], [Int32], [byte[]], [Int32], [Int32].MakeByRefType()",
      ),
      native("kernel32.dll", "CloseHandle", "[Boolean]", "[IntPtr]"),
      "$native = $native.CreateType()",
      "function Token([int]$id, [int]$kind) {",
      "  $p = $native::OpenProcess(0x1000, $false, $id); $t = [IntPtr]::Zero; $b = [byte[]]::new(4); $n = 0",
      "  if ($p -ne [IntPtr]::Zero -and $native::OpenProcessToken($p, 8, [ref]$t)) { [void]$native::GetTokenInformation($t, $kind, $b, 4, [ref]$n); [void]$native::CloseHandle($t) }",
      "  if ($p -ne [IntPtr]::Zero) { [void]$native::CloseHandle($p) }",
      "  [BitConverter]::ToInt32($b, 0)",
      "}",
      "foreach ($p in ([wmisearcher]'SELECT ProcessId, ExecutablePath FROM Win32_Process').Get()) {",
      "  if (-not [string]::Equals([string]$p.ExecutablePath, $env:CLAWTRATE_LAUNCHER, [StringComparison]::OrdinalIgnoreCase)) { continue }",
      "  $id = [int]$p.ProcessId",
      "  $kids = foreach ($c in ([wmisearcher]('SELECT ProcessId, ExecutablePath FROM Win32_Process WHERE ParentProcessId = ' + $id)).Get()) { '' + $c.ProcessId + '=' + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([string]$c.ExecutablePath)) }",
      "  'run|' + $id + '|' + (Token $id 20) + '|' + (Token $id 18) + '|' + (@($kids) -join ',')",
      "}",
    ].join("\n"),
    { CLAWTRATE_LAUNCHER: launcher },
  );
  return said
    .split(/\r?\n/)
    .filter((line) => line.startsWith("run|"))
    .map((line) => {
      const [, pid, elevated, type, kids] = line.split("|");
      return {
        pid: Number(pid),
        elevated: elevated === "1",
        type: Number(type),
        children: (kids ?? "")
          .split(",")
          .filter((kid) => kid !== "")
          .map((kid) => {
            const [id, program] = kid.split("=");
            return {
              pid: Number(id),
              program: Buffer.from(program ?? "", "base64").toString("utf8"),
            };
          }),
      };
    });
}

/** The account's own value of `name`, then `value` in its place (none for undefined). */
async function setOwnVariable(
  name: string,
  value: string | undefined,
): Promise<string | undefined> {
  const said = await runWindowsPowerShell(
    [
      "$ErrorActionPreference = 'Stop'",
      "$was = [Environment]::GetEnvironmentVariable($env:CLAWTRATE_NAME, 'User')",
      "$value = $null",
      "if ($env:CLAWTRATE_SET -ceq '1') { $value = $env:CLAWTRATE_VALUE }",
      "[Environment]::SetEnvironmentVariable($env:CLAWTRATE_NAME, $value, 'User')",
      "if ($null -eq $was) { 'none' } else { 'was|' + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($was)) }",
    ].join("\n"),
    {
      CLAWTRATE_NAME: name,
      CLAWTRATE_SET: value === undefined ? "0" : "1",
      ...(value !== undefined && { CLAWTRATE_VALUE: value }),
    },
  );
  const line = said.trim();
  return line.startsWith("was|")
    ? Buffer.from(line.slice(4), "base64").toString("utf8")
    : undefined;
}

/**
 * Who the registered task `name` runs as and how, with each user as a SID: its principal's user,
 * logon type (3 interactive token) and run level (0 least privilege), the users whose logon starts
 * it, and the repetition of each time trigger.
 */
async function registered(name: string) {
  const said = await runWindowsPowerShell(
    [
      "$ErrorActionPreference = 'Stop'",
      "function Sid([string]$user) { if ($user -match '^S-1-[0-9-]+$') { $user } else { [Security.Principal.NTAccount]::new($user).Translate([Security.Principal.SecurityIdentifier]).Value } }",
      "$service = [Activator]::CreateInstance([Type]::GetTypeFromProgID('Schedule.Service'))",
      "$service.Connect()",
      "$d = $service.GetFolder('\\').GetTask($env:CLAWTRATE_NAME).Definition",
      "'user|' + (Sid $d.Principal.UserId)",
      "'logonType|' + [int]$d.Principal.LogonType",
      "'runLevel|' + [int]$d.Principal.RunLevel",
      "foreach ($t in $d.Triggers) { if ($t.Type -eq 9) { 'logon|' + (Sid $t.UserId) } elseif ($t.Type -eq 1) { 'repeat|' + $t.Repetition.Interval } }",
    ].join("\n"),
    { CLAWTRATE_NAME: name },
  );
  const lines = said.split(/\r?\n/).map((line) => line.split("|"));
  const one = (key: string) => lines.find(([each]) => each === key)?.[1];
  const all = (key: string) => lines.filter(([each]) => each === key).map(([, value]) => value);
  return {
    user: one("user"),
    logonType: Number(one("logonType")),
    runLevel: Number(one("runLevel")),
    logonUsers: all("logon"),
    repeats: all("repeat"),
  };
}

/**
 * What `tasks` finds once its last run has ended, when `installed` says the engine is not running:
 * a run Task Scheduler starts again in between shows no result until it ends too.
 */
async function settled(tasks: WindowsTasks, installed: unknown) {
  let look = await tasks.look();
  const stopped = (installed as { running?: unknown } | null)?.running === false;
  for (let tries = 0; stopped && tries < 20 && taskEnded(look.found) === undefined; tries++) {
    await sleep(500);
    look = await tasks.look();
  }
  return look;
}

/**
 * On a runner whose tasks Task Scheduler runs elevated, as it runs every task of an administrator
 * when User Account Control is off: what install said, and that the launcher started nothing.
 * Then the launcher's stand-in, the same program without its token check, takes its place, so
 * that Task Scheduler's next start runs the engine, elevated, for the rest of the case.
 */
async function refusedElevated({
  installed,
  name,
  me,
  home,
  launcher,
  nothingRan,
}: {
  installed: unknown;
  name: string;
  me: string;
  home: string;
  launcher: string;
  nothingRan: readonly string[];
}): Promise<void> {
  console.log(
    `Task Scheduler ran the task ${name} elevated, so its launcher ended with ${LAUNCHER_EXIT.elevated} and started nothing; its stand-in takes its place.`,
  );
  expect(installed).toEqual({ installed: true, running: false, unit: name });
  for (const file of nothingRan) expect(existsSync(file), file).toBe(false);
  await expect(askHome(home)).rejects.toThrow();
  expect(await registered(name)).toEqual({
    user: me,
    logonType: 3,
    runLevel: 0,
    logonUsers: [me],
    repeats: ["PT1M"],
  });
  // A start Task Scheduler makes in between holds the file for a moment.
  for (let tries = 0; ; tries++) {
    try {
      rmSync(launcher);
      break;
    } catch (error) {
      if (tries >= 50) throw error;
      await sleep(200);
    }
  }
  writeFileSync(launcher, launcherStandIn(MARKER, LAUNCHER_VERSION), { flag: "wx" });
}

describe.runIf(ASKED)("the service in Task Scheduler on a disposable runner", () => {
  it(
    "F-766: runs the engine with no window and none of the person's environment, keeps a paired device's bot working through a disconnect mid-turn, a crash and a clean exit, and uninstall keeps the home",
    { timeout: 600_000 },
    async () => {
      onlyOnADisposableRunner();
      const base = join(realpathSync.native(tempDir("service-task-")), "Zoë svc ü");
      const person = join(base, "person");
      const program = join(base, "prog ü");
      mkdirSync(person, { recursive: true });
      mkdirSync(program);
      // The program the task's launcher runs, at a path with a space and other alphabets.
      const node = join(program, "node ü.exe");
      copyFileSync(process.execPath, node);
      const entry = join(program, "entry ü.mjs");
      const real = fileURLToPath(new URL("service-entry.ts", import.meta.url));
      writeFileSync(entry, `import ${JSON.stringify(pathToFileURL(real).href)};\n`);
      const home = join(base, "engine home");
      const prefix = `Clawtrate engine test ${randomBytes(4).toString("hex")} `;
      const tasks = powerShellTasks(prefix, MARKER, runWindowsPowerShell);
      // Removed at the end, pass or fail.
      onTestFinished(async () => {
        await tasks.remove(30_000).catch(() => undefined);
      }, 90_000);

      // What the account's own environment could hold, which Task Scheduler gives a task: a
      // preload and the service's marker set otherwise. A plain task of the test's own sees them.
      const preloaded = join(base, "preloaded");
      const preload = join(base, "preload.cjs");
      writeFileSync(preload, `require("fs").writeFileSync(${JSON.stringify(preloaded)}, "yes");\n`);
      // In quotes, each backslash written twice, as Node reads a path with spaces in NODE_OPTIONS.
      const nodeOptions = `--require ${JSON.stringify(preload)}`;
      const was = {
        NODE_OPTIONS: await setOwnVariable("NODE_OPTIONS", nodeOptions),
        [SERVICE_ENV]: await setOwnVariable(SERVICE_ENV, "0"),
      };
      onTestFinished(async () => {
        for (const [name, value] of Object.entries(was)) await setOwnVariable(name, value);
      });
      const witness = powerShellTasks(
        `${prefix}witness `,
        "The test's witness.",
        runWindowsPowerShell,
      );
      onTestFinished(async () => {
        await witness.remove(30_000).catch(() => undefined);
      }, 90_000);
      const saw = join(base, "witness.txt");
      expect(
        await witness.put(
          taskXml("The test's witness.", {
            program: process.execPath,
            args: [
              "-e",
              `require("fs").writeFileSync(${JSON.stringify(saw)}, String(process.env.NODE_OPTIONS))`,
            ],
            folder: base,
          }),
          "create",
          30_000,
        ),
      ).toBe("done");
      for (let tries = 0; tries < 120 && !existsSync(saw); tries++) await sleep(250);
      expect(existsSync(saw), "The witness task wrote nothing within 30 seconds.").toBe(true);
      expect(readFileSync(saw, "utf8")).toBe(nodeOptions);
      expect(existsSync(preloaded)).toBe(true);
      rmSync(preloaded);
      expect(await witness.remove(30_000)).toBe("done");

      const out = output();
      const options = (argv: string[]): ServiceOptions => ({
        argv,
        platform: "win32",
        personHome: person,
        node,
        entry,
        version: ENGINE_VERSION,
        path: win32.join(process.env.SystemRoot ?? "C:\\Windows", "System32"),
        env: {},
        unitFolder: base,
        uid: -1,
        euid: -1,
        user: "runner",
        starter: () => Promise.reject(new Error("no program runs on Windows")),
        tasks,
        ask: askHome,
        watchMs: 60_000,
        stopWaitMs: 30_000,
        stdout: out.stream,
      });
      const said = async (argv: string[]) => {
        out.text = "";
        await runService(options(argv));
        return argv.includes("--json")
          ? (JSON.parse(out.text) as Record<string, unknown>)
          : out.text;
      };

      const installed = await said(["install", "--home", home, "--json"]);
      const { name, me, found } = await settled(tasks, installed);
      const launcher = join(home, LAUNCHER_FILE);
      const standIn = taskEnded(found) === LAUNCHER_EXIT.elevated;
      if (standIn) {
        await refusedElevated({
          installed,
          name,
          me,
          home,
          launcher,
          nothingRan: [join(base, "seen.json"), preloaded],
        });
      } else {
        expect(installed).toEqual({ installed: true, running: true, unit: name });
      }
      // The stand-in waits for Task Scheduler's next start, within its minute.
      const first = await answerWithin(home, standIn ? 180_000 : 120_000);

      // The engine got the launcher's environment alone: no preload ran, the marker is the service's.
      const seen = JSON.parse(readFileSync(join(base, "seen.json"), "utf8")) as {
        names: string[];
        execArgv: string[];
      };
      const kept = new Set(WINDOWS_KEPT.map((each) => each.toUpperCase()));
      expect(seen.names.filter((each) => !kept.has(each.toUpperCase()))).toEqual(
        ["HOME", "PATH", SERVICE_ENV].sort(),
      );
      expect(seen.execArgv).toEqual([]);
      expect(existsSync(preloaded)).toBe(false);

      // No window: the launcher is a program with none, and the engine's console has none.
      expect(subsystemOf(launcher)).toBe(2);
      const [run] = await launched(launcher);
      expect(run).toBeDefined();
      const engine = run!.children.find(
        (child) => child.program.toLowerCase() === node.toLowerCase(),
      );
      expect(engine).toBeDefined();
      const launcherWindow = await windowOf(run!.pid);
      const engineWindow = await windowOf(engine!.pid);
      console.log(
        `The launcher shows ${JSON.stringify(launcherWindow)}, the engine ${JSON.stringify(engineWindow)}.`,
      );
      expect(launcherWindow).toMatchObject({ main: false, console: "none" });
      expect(engineWindow.main).toBe(false);
      // Its console is seen only from the session it runs in, which the task's is when this
      // runner's own process is in the person's session too.
      expect(engineWindow.sameSession ? ["windowless", "hidden"] : ["none"]).toContain(
        engineWindow.console,
      );
      // The check sees a console window where one shows: Node started with one of its own.
      const shown = Number(
        await runWindowsPowerShell(
          [
            "$ErrorActionPreference = 'Stop'",
            "$start = [Diagnostics.ProcessStartInfo]::new($env:CLAWTRATE_NODE, '-e \"setTimeout(() => {}, 20000)\"')",
            "$start.UseShellExecute = $true",
            "[Console]::Out.Write([Diagnostics.Process]::Start($start).Id)",
          ].join("\n"),
          { CLAWTRATE_NODE: process.execPath },
        ),
      );
      onTestFinished(() => {
        if (alive(shown)) process.kill(shown);
      });
      await sleep(1000);
      const visible = await windowOf(shown);
      console.log(`A Node started with a console of its own shows ${JSON.stringify(visible)}.`);
      expect(visible.main || visible.console === "visible").toBe(true);
      process.kill(shown);
      // Never an elevated token, whatever the runner's account is: the launcher starts nothing
      // then. Its stand-in, with no token check, runs elevated where the runner's tasks do.
      console.log(`The service's run has token type ${run!.type}, elevated: ${run!.elevated}.`);
      expect(run!.elevated).toBe(standIn);
      expect(run!.type).not.toBe(2);

      // Registered for this person alone, at their logon and every minute, never elevated.
      expect(await registered(name)).toEqual({
        user: me,
        logonType: 3,
        runLevel: 0,
        logonUsers: [me],
        repeats: ["PT1M"],
      });

      expect(await said(["status", "--json"])).toEqual({
        installed: true,
        running: true,
        unit: name,
      });
      expect(await said(["status"])).toContain("Task Scheduler says it is running.");
      // The same install again changes nothing: the engine that runs is the one that ran.
      const control = controlOf(home);
      const built = await windowsLaunchers().look(launcher);
      expect(await said(["install", "--home", home, "--json"])).toEqual({
        installed: true,
        running: true,
        unit: name,
      });
      expect(controlOf(home)).toBe(control);
      expect(await windowsLaunchers().look(launcher)).toEqual(built);

      // A device pairs, and its bot's turn is under way when it leaves; the engine finishes it.
      const pairOut = output();
      await runPair({
        argv: ["--home", home, "--host", HOST, "--json"],
        personHome: person,
        platform: "win32",
        stdout: pairOut.stream,
      });
      const { code } = JSON.parse(pairOut.text) as { code: string };
      const port = first.ok ? (first.port as number) : 0;
      const phone = await connect(port, { host: HOST });
      phone.send({ t: "hello", protocol: ENGINE_PROTOCOL, pair: { code, name: "Phone" } });
      const welcome = await phone.next();
      expect(welcome).toMatchObject({ t: "welcome", scopes: DEVICE_SCOPES });
      const { token } = (welcome as { device: { token: string } }).device;
      const ids = await leaveMidTurn(phone, base);
      /** The task's snapshot as a device that comes back with its token sees it. */
      const back = async () => {
        const again = await connect(port, { host: HOST });
        again.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: token });
        expect(await again.next()).toMatchObject({ t: "welcome", scopes: DEVICE_SCOPES });
        again.send({ t: "follow", stream: "task", taskId: ids.taskId });
        const snapshot = await until(
          again,
          (frame) => frame.t === "task.snapshot" && frame.taskId === ids.taskId,
        );
        again.socket.close();
        await again.closed;
        return snapshot;
      };
      checkReply(await back(), ids);

      // A crash: the engine ends without closing and leaves its control file. Task Scheduler starts
      // the launcher again within its minute, and that start replaces the file the crash left.
      writeFileSync(join(base, "crash"), "");
      await answerWithin(home, 180_000, () => {
        const now = controlOf(home);
        return now !== undefined && now !== control;
      });
      checkReply(await back(), ids);
      expect(await said(["status", "--json"])).toEqual({
        installed: true,
        running: true,
        unit: name,
      });

      // A clean exit: the engine closes, removing its control file, and exits 0. Task Scheduler
      // starts it again within its minute all the same.
      const crashed = controlOf(home);
      writeFileSync(join(base, "exit"), "");
      for (let tries = 0; tries < 120 && controlOf(home) === crashed; tries++) await sleep(250);
      await answerWithin(home, 180_000, () => {
        const now = controlOf(home);
        return now !== undefined && now !== crashed;
      });
      checkReply(await back(), ids);
      const [last] = await launched(launcher);
      const lastEngine = last?.children.find(
        (child) => child.program.toLowerCase() === node.toLowerCase(),
      );
      expect(lastEngine).toBeDefined();

      // Uninstall stops it, sees the launcher and the engine end, and removes the task and the
      // launcher; the record and the bot stay.
      expect(await said(["uninstall", "--json"])).toEqual({
        installed: false,
        unit: name,
        removed: true,
      });
      expect((await tasks.look()).found).toEqual({ kind: "none" });
      expect(existsSync(launcher)).toBe(false);
      expect(await launched(launcher)).toEqual([]);
      expect(alive(lastEngine!.pid)).toBe(false);
      expect(existsSync(join(home, "record.sqlite"))).toBe(true);
      expect(readdirSync(join(home, "bots"))).not.toEqual([]);
      expect(await said(["status", "--home", home])).toBe(
        `The engine is not installed as a service.\nNo engine answers in ${home}.\n`,
      );
      // Its log holds what the engine said, and no code or token.
      const log = readFileSync(join(home, SERVICE_LOG), "utf8");
      expect(log).toContain(`The engine is running in ${home}.`);
      expect(log).not.toContain(code);
      expect(log).not.toContain(token);
    },
  );

  it(
    "the built engine's own service install, status and uninstall run it in the background, start it again after it is ended from outside, and keep its home",
    { timeout: 420_000 },
    async () => {
      onlyOnADisposableRunner();
      const base = join(realpathSync.native(tempDir("service-built-")), "Zoë built ü");
      const person = join(base, "person");
      mkdirSync(person, { recursive: true });
      const file = await buildEngine(join(base, "program"), "1.2.3-test.5");
      const home = join(base, "engine home");
      const real = powerShellTasks(TASK_PREFIX, MARKER, runWindowsPowerShell);
      expect((await real.look()).found).toEqual({ kind: "none" });
      onTestFinished(async () => {
        await real.remove(30_000).catch(() => undefined);
      }, 90_000);
      const system32 = win32.join(process.env.SystemRoot ?? "C:\\Windows", "System32");
      const cli = async (args: string[]) => {
        const child = spawn(process.execPath, [file, ...args], {
          cwd: base,
          env: {
            PATH: system32,
            HOME: person,
            USERPROFILE: person,
            SystemRoot: process.env.SystemRoot,
          },
          stdio: ["ignore", "pipe", "pipe"],
        });
        let stdout = "";
        child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString("utf8")));
        const { code } = await exitOf(child, 180_000);
        return { code, json: JSON.parse(stdout.trim().split("\n").at(-1) ?? "null") as unknown };
      };
      const { name, me } = await real.look();
      const install = await cli(["service", "install", "--home", home, "--json"]);
      const standIn =
        taskEnded((await settled(real, install.json)).found) === LAUNCHER_EXIT.elevated;
      if (standIn) {
        expect(install.code).toBe(0);
        await refusedElevated({
          installed: install.json,
          name,
          me,
          home,
          launcher: join(home, LAUNCHER_FILE),
          nothingRan: [],
        });
      } else {
        expect(install).toEqual({ code: 0, json: { installed: true, running: true, unit: name } });
      }
      const first = await answerWithin(home, standIn ? 180_000 : 120_000);
      expect(first).toMatchObject({ ok: true, version: "1.2.3-test.5" });
      expect(await cli(["service", "status", "--home", home, "--json"])).toEqual({
        code: 0,
        json: { installed: true, running: true, unit: name },
      });
      // Again: nothing changes.
      const control = controlOf(home);
      expect(await cli(["service", "install", "--home", home, "--json"])).toEqual({
        code: 0,
        json: { installed: true, running: true, unit: name },
      });
      expect(controlOf(home)).toBe(control);

      // Ended from outside, as Task Manager ends it: Task Scheduler starts it again in its minute.
      const launcher = join(home, LAUNCHER_FILE);
      const [run] = await launched(launcher);
      const engine = run?.children.find(
        (child) =>
          child.program.toLowerCase() === realpathSync.native(process.execPath).toLowerCase(),
      );
      expect(engine).toBeDefined();
      process.kill(engine!.pid);
      await answerWithin(home, 180_000, () => {
        const now = controlOf(home);
        return now !== undefined && now !== control;
      });

      expect(await cli(["service", "uninstall", "--json"])).toEqual({
        code: 0,
        json: { installed: false, unit: name, removed: true },
      });
      expect((await real.look()).found).toEqual({ kind: "none" });
      expect(existsSync(launcher)).toBe(false);
      expect(await launched(launcher)).toEqual([]);
      expect(existsSync(join(home, "record.sqlite"))).toBe(true);
      await expect(askHome(home)).rejects.toThrow();
    },
  );

  it(
    "F-766: a standard account installs its own task, runs the production launcher directly and removes the task",
    { timeout: 300_000 },
    async () => {
      onlyOnADisposableRunner();
      const system32 = win32.join(process.env.SystemRoot ?? "C:\\Windows", "System32");
      // An ordinary account of the test's own, in the Users group alone, removed at the end.
      const account = `ctsvc${randomBytes(3).toString("hex")}`;
      // 13 characters: for a password over 14, net user stops to ask whether to go on, and with no
      // one to answer it fails.
      const password = `Ct!${randomBytes(6).toString("base64url")}9a`;
      // Neither the command nor its output belongs in a failure message.
      const net = (args: string[]) =>
        new Promise<number | null>((resolve) => {
          const child = spawn(win32.join(system32, "net.exe"), args, {
            stdio: "ignore",
          });
          child.once("error", () => resolve(null));
          child.once("close", resolve);
        });
      const added = await net(["user", account, password, "/add"]);
      expect(added, "Could not create the disposable standard account.").toBe(0);
      onTestFinished(async () => {
        await net(["user", account, "/delete"]);
      });
      // The built engine where that account can read it.
      const publicDir = process.env.PUBLIC ?? "C:\\Users\\Public";
      const shared = join(publicDir, `ct-std-${randomBytes(3).toString("hex")}`);
      const file = await buildEngine(shared, "1.2.3-test.6");
      onTestFinished(() => rmSync(shared, { recursive: true, force: true }));
      /** Node as the disposable account, with its own profile. */
      const nodeAsAccount = async (
        stage: string,
        args: string[],
        env: Record<string, string> = {},
      ) => {
        const { line, length } = accountLine(process.execPath, args, stage);
        const said = await runWindowsPowerShell(
          [
            "$ErrorActionPreference = 'Stop'",
            "$secret = [Security.SecureString]::new()",
            "foreach ($c in $env:CLAWTRATE_PASSWORD.ToCharArray()) { $secret.AppendChar($c) }",
            "$start = [Diagnostics.ProcessStartInfo]::new($env:CLAWTRATE_NODE)",
            "$start.Arguments = $env:CLAWTRATE_LINE",
            "$start.UserName = $env:CLAWTRATE_ACCOUNT",
            "$start.Password = $secret",
            "$start.Domain = $env:COMPUTERNAME",
            "$start.LoadUserProfile = $true",
            "$start.UseShellExecute = $false",
            "$start.RedirectStandardOutput = $true",
            "$start.StandardOutputEncoding = [Text.Encoding]::UTF8",
            "$start.WorkingDirectory = $env:CLAWTRATE_SHARED",
            // The account's own profile, which its first logon here makes.
            "$folder = [IO.Path]::Combine([IO.Path]::GetDirectoryName($env:PUBLIC), $env:CLAWTRATE_ACCOUNT)",
            "foreach ($name in @('USERPROFILE', 'HOME')) { $start.EnvironmentVariables[$name] = $folder }",
            "foreach ($name in @('TEMP', 'TMP')) { $start.EnvironmentVariables[$name] = [IO.Path]::Combine($folder, 'AppData', 'Local', 'Temp') }",
            "$start.EnvironmentVariables['LOCALAPPDATA'] = [IO.Path]::Combine($folder, 'AppData', 'Local')",
            "$start.EnvironmentVariables['APPDATA'] = [IO.Path]::Combine($folder, 'AppData', 'Roaming')",
            "$start.EnvironmentVariables['PATH'] = $env:CLAWTRATE_PATH",
            "$start.EnvironmentVariables.Remove('CLAWTRATE_PASSWORD')",
            "$start.EnvironmentVariables.Remove('CLAWTRATE_LINE')",
            "try { $p = [Diagnostics.Process]::Start($start) } catch {",
            "  [Console]::Out.Write('start|' + $_.Exception.GetBaseException().NativeErrorCode)",
            "  exit",
            "}",
            "$reading = $p.StandardOutput.ReadToEndAsync()",
            "if (-not $p.WaitForExit(50000)) { $p.Kill(); [Console]::Out.Write('timeout'); exit }",
            "$out = $reading.GetAwaiter().GetResult()",
            "[Console]::Out.Write('ran|' + $p.ExitCode + '|' + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($out)))",
          ].join("\n"),
          {
            ...env,
            CLAWTRATE_PASSWORD: password,
            CLAWTRATE_ACCOUNT: account,
            CLAWTRATE_NODE: process.execPath,
            CLAWTRATE_LINE: line,
            CLAWTRATE_SHARED: shared,
            CLAWTRATE_PATH: system32,
            PUBLIC: publicDir,
            COMPUTERNAME: process.env.COMPUTERNAME ?? ".",
          },
        ).catch(() => {
          // execFile's error includes the encoded script.
          throw new Error(`PowerShell failed during ${stage}.`);
        });
        const [kind, code, out] = said.trim().split("|");
        if (kind === "start") {
          throw new Error(
            `Process.Start failed during ${stage} (Win32 ${Number(code)}, ${length} characters).`,
          );
        }
        if (kind === "timeout") throw new Error(`Standard account timed out during ${stage}.`);
        if (kind !== "ran" || out === undefined) throw new Error(`Missing result during ${stage}.`);
        const text = Buffer.from(out, "base64").toString("utf8");
        return { code: Number(code), text };
      };
      const asAccount = async (action: "install" | "status" | "uninstall") => {
        const { code, text } = await nodeAsAccount(action, [file, "service", action, "--json"]);
        return accountJson(
          text.trim().split("\n").at(-1) ?? "",
          `${action} (exit ${code})`,
        ) as Record<string, unknown>;
      };
      const sid = (
        await runWindowsPowerShell(
          "[Console]::Out.Write([Security.Principal.NTAccount]::new($env:CLAWTRATE_ACCOUNT).Translate([Security.Principal.SecurityIdentifier]).Value)",
          { CLAWTRATE_ACCOUNT: account },
        ).catch(() => {
          throw new Error("Could not resolve the disposable account's SID.");
        })
      ).trim();
      const name = `${TASK_PREFIX}${sid}`;
      onTestFinished(async () => {
        await asAccount("uninstall").catch(() => undefined);
      }, 120_000);
      // Registered by that account for itself. Task Scheduler can't start it now, as the account
      // has never logged in: it says so and keeps the task for that account's next login.
      const installed = await asAccount("install");
      expect(
        installed.refused === "no-session" ||
          (installed.installed === true && installed.unit === name),
        "Unexpected service install result for the standard account.",
      ).toBe(true);
      const task = await registered(name).catch(() => {
        throw new Error("Could not read the standard account's task.");
      });
      expect(
        isDeepStrictEqual(task, {
          user: sid,
          logonType: 3,
          runLevel: 0,
          logonUsers: [sid],
          repeats: ["PT1M"],
        }),
        "Unexpected task registration for the standard account.",
      ).toBe(true);
      // Its status, as that account reads it.
      const status = await asAccount("status");
      expect(status.installed === true && status.unit === name, "Unexpected service status.").toBe(
        true,
      );
      // This account has no interactive session. Check the very file install wrote by starting
      // it directly, with a short Node probe in place of the long-running engine.
      const person = join(win32.dirname(publicDir), account);
      const launcher = join(defaultServeHome(person), LAUNCHER_FILE);
      try {
        await checkDirectLaunch(shared, launcher, person, sid, (args, env) =>
          nodeAsAccount("launcher probe", args, env),
        );
      } finally {
        expect(
          isDeepStrictEqual(await asAccount("uninstall"), {
            installed: false,
            unit: name,
            removed: true,
          }),
          "Unexpected service uninstall result.",
        ).toBe(true);
        await expect(registered(name).then(() => "still registered")).rejects.toThrow();
      }
    },
  );

  it(
    "leaves a task at its name that is not ours, whatever install, status and uninstall are asked",
    { timeout: 180_000 },
    async () => {
      onlyOnADisposableRunner();
      const prefix = `Clawtrate engine test ${randomBytes(4).toString("hex")} `;
      const theirs = powerShellTasks(prefix, "Someone else's task.", runWindowsPowerShell);
      const base = realpathSync.native(tempDir("service-theirs-"));
      const xml = taskXml("Someone else's task.", {
        program: process.execPath,
        args: ["-e", "0"],
        folder: base,
      });
      onTestFinished(async () => {
        await theirs.remove(30_000).catch(() => undefined);
      }, 90_000);
      expect(await theirs.put(xml, "create", 30_000)).toBe("done");
      const ours = powerShellTasks(prefix, MARKER, runWindowsPowerShell);
      const before = await theirs.look(xml);
      expect(before.found).toMatchObject({ kind: "ours", same: true });
      const out = output();
      const options = (argv: string[]): ServiceOptions => ({
        argv,
        platform: "win32",
        personHome: base,
        node: process.execPath,
        entry: fileURLToPath(new URL("service-entry.ts", import.meta.url)),
        version: ENGINE_VERSION,
        path: win32.join(process.env.SystemRoot ?? "C:\\Windows", "System32"),
        env: {},
        unitFolder: base,
        uid: -1,
        euid: -1,
        user: "runner",
        starter: () => Promise.reject(new Error("no program runs on Windows")),
        tasks: ours,
        ask: askHome,
        stdout: out.stream,
      });
      const home = join(base, "home");
      for (const argv of [["install", "--home", home], ["uninstall"]]) {
        expect(await refusedWith(runService(options(argv)))).toBe("unit-not-ours");
      }
      await runService(options(["status", "--json"]));
      expect(JSON.parse(out.text)).toEqual({ installed: false, running: false, unit: before.name });
      expect((await theirs.look(xml)).found).toMatchObject({ kind: "ours", same: true });
      expect(existsSync(home)).toBe(false);
    },
  );
});
