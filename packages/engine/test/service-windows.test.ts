// `clawtrate-engine service` on Windows (#2109). What reads and writes the task's definition, its
// arguments and `service.env` runs on every system. The commands run on Windows with a stand-in for
// Task Scheduler that keeps its one task in memory, in homes inside a temporary folder of the
// test's own that the real home check makes private. Task Scheduler itself is asked only to check
// a definition, which registers nothing, and to look at a name nothing uses. With
// CLAWTRATE_WINDOWS_SERVICE_TESTS set, and on a disposable GitHub-hosted runner alone, a task of the
// test's own runs the engine with the scripted agent, and is removed at the end, pass or fail.
import { createHash, randomBytes } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { join, win32 } from "node:path";
import { Writable } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { ScriptedAgent } from "@clawtrate/agents";
import { describe, expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { NoEngineError, type ControlAnswer } from "../src/control.ts";
import { askWindowsControl, CONTROL_FILE, runWindowsPowerShell } from "../src/control-windows.ts";
import { DEVICE_SCOPES } from "../src/devices/devices.ts";
import { checkWindowsHome } from "../src/home-windows.ts";
import { Refusal, refusalOf } from "../src/refusal.ts";
import { runPair, runServe } from "../src/serve.ts";
import {
  applyWindowsServiceEnvironment,
  MARKER,
  runService,
  SERVICE_ENV,
  SERVICE_LOG,
  SERVICE_VALUE_NAMES,
  type ServiceOptions,
} from "../src/service.ts";
import {
  parseTaskLook,
  powerShellTasks,
  SERVICE_ENV_FILE,
  SERVICE_VALUES,
  serviceEnvOurs,
  serviceEnvText,
  serviceValues,
  TASK_PREFIX,
  taskEnded,
  taskProgram,
  taskXml,
  windowsArg,
  windowsArgs,
  windowsServiceEnvironment,
  type TaskDone,
  type TaskFound,
  type WindowsTasks,
} from "../src/service-windows.ts";
import { ENGINE_VERSION } from "../src/version.ts";
import { ENGINE_PROTOCOL } from "../src/wire/frames.ts";
import { connect, type Frame, type Peer } from "./socket.ts";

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
      "--env-file=C:\\Users\\Zoë Q\\.clawtrate-engine\\service.env",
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
      node: "C:\\Program Files\\node & co\\node.exe",
      args: ["--env-file=C:\\h <1>\\service.env", "C:\\e\\bin.ts", "serve", "--home", "C:\\h <1>"],
      folder: "C:\\Users\\Zoë",
    });
    expect(xml).toContain(`<Description>${MARKER}</Description>`);
    expect(xml).toContain('<Command>"C:\\Program Files\\node &amp; co\\node.exe"</Command>');
    expect(xml).toContain(
      '<Arguments>"--env-file=C:\\h &lt;1&gt;\\service.env" C:\\e\\bin.ts serve --home "C:\\h &lt;1&gt;"</Arguments>',
    );
    expect(xml).toContain("<WorkingDirectory>C:\\Users\\Zoë</WorkingDirectory>");
    // The person is named by the script, by SID: never by the definition.
    expect(xml).not.toContain("<UserId>");
    for (const line of [
      "<LogonType>InteractiveToken</LogonType>",
      "<RunLevel>LeastPrivilege</RunLevel>",
      "<MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>",
      "<ExecutionTimeLimit>PT0S</ExecutionTimeLimit>",
      "<Interval>PT1M</Interval>",
      "<LogonTrigger>",
      "<DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>",
    ]) {
      expect(xml).toContain(line);
    }
    expect(taskProgram('"C:\\Program Files\\node.exe"', '"C:\\h 1\\x" serve')).toEqual([
      "C:\\Program Files\\node.exe",
      "C:\\h 1\\x",
      "serve",
    ]);
  });
});

describe("service.env", () => {
  it("carries the marker, the service's variable and the values install chose, read back whole", () => {
    const values = { HOME: "C:\\Users\\Zoë", PATH: 'C:\\a;C:\\b "c"\\d;C:\\%X%\n# not a comment' };
    const text = serviceEnvText(MARKER, SERVICE_ENV, values);
    expect(text.split("\n")).toEqual([
      `# ${MARKER}`,
      `${SERVICE_ENV}=1`,
      expect.stringMatching(new RegExp(`^${SERVICE_VALUES}=[A-Za-z0-9_-]+$`)),
      "",
    ]);
    expect(serviceEnvOurs(MARKER, text)).toBe(true);
    expect(serviceEnvOurs(MARKER, "PATH=C:\\x\n")).toBe(false);
    const encoded = text.split("\n")[2]!.slice(SERVICE_VALUES.length + 1);
    expect(serviceValues(encoded, SERVICE_VALUE_NAMES)).toEqual(values);
    // Only the names install chooses, with text values, in base64url.
    const of = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
    expect(serviceValues(of({ NODE_OPTIONS: "--x" }), SERVICE_VALUE_NAMES)).toBeUndefined();
    expect(serviceValues(of({ PATH: 3 }), SERVICE_VALUE_NAMES)).toBeUndefined();
    expect(serviceValues(of(["PATH"]), SERVICE_VALUE_NAMES)).toBeUndefined();
    expect(serviceValues("not+base64url", SERVICE_VALUE_NAMES)).toBeUndefined();
    expect(serviceValues(undefined, SERVICE_VALUE_NAMES)).toBeUndefined();
  });

  it("is what serve keeps of the task's environment, with the names Windows needs and nothing else", () => {
    const chosen = { HOME: "C:\\Users\\p", PATH: "C:\\tools", OPENCLAW_STATE_DIR: "C:\\oc" };
    const encoded = Buffer.from(JSON.stringify(chosen)).toString("base64url");
    const given = {
      Path: "C:\\person's own path",
      SystemRoot: "C:\\Windows",
      USERPROFILE: "C:\\Users\\p",
      localappdata: "C:\\Users\\p\\AppData\\Local",
      NODE_OPTIONS: "--require C:\\x.js",
      SECRET_TOKEN: "kept out",
      [SERVICE_ENV]: "1",
      [SERVICE_VALUES]: encoded,
    };
    expect(windowsServiceEnvironment(given, SERVICE_ENV, SERVICE_VALUE_NAMES)).toEqual({
      SystemRoot: "C:\\Windows",
      USERPROFILE: "C:\\Users\\p",
      localappdata: "C:\\Users\\p\\AppData\\Local",
      ...chosen,
      [SERVICE_ENV]: "1",
    });
    const env: NodeJS.ProcessEnv = { ...given };
    expect(applyWindowsServiceEnvironment(env)).toBe(true);
    expect(env).toEqual({
      SystemRoot: "C:\\Windows",
      USERPROFILE: "C:\\Users\\p",
      localappdata: "C:\\Users\\p\\AppData\\Local",
      ...chosen,
      [SERVICE_ENV]: "1",
    });
    // Values that can't be read leave the environment as it was, and serve does not start.
    const garbled: NodeJS.ProcessEnv = { ...given, [SERVICE_VALUES]: "x!" };
    expect(applyWindowsServiceEnvironment(garbled)).toBe(false);
    expect(garbled).toEqual({ ...given, [SERVICE_VALUES]: "x!" });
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
    const exec = `exec|${b64('"C:\\n ü\\node.exe"')}|${b64('--env-file=C:\\h\\service.env "C:\\e f\\bin.ts" serve --home C:\\h')}|${b64("C:\\Users\\p")}`;
    expect(
      parseTaskLook(
        `${head}task|ours\nstate|4\nenabled|1\nresult|267009\nactions|1\n${exec}\nsame|1\n`,
      )?.found,
    ).toEqual({
      kind: "ours",
      state: 4,
      enabled: true,
      result: 267009,
      program: [
        "C:\\n ü\\node.exe",
        "--env-file=C:\\h\\service.env",
        "C:\\e f\\bin.ts",
        "serve",
        "--home",
        "C:\\h",
      ],
      folder: "C:\\Users\\p",
      actions: 1,
      same: true,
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

/** A person's folders, a program and an engine's home in a folder of the test's own, with Task Scheduler and the engine stood in. */
function stand() {
  const base = join(tempDir("service-windows-"), "Zoë svc ü");
  const person = join(base, "person");
  const program = join(base, "prog ü");
  mkdirSync(person, { recursive: true });
  mkdirSync(program);
  const node = join(program, "node.exe");
  const entry = join(program, "bin ü.ts");
  writeFileSync(node, "");
  writeFileSync(entry, "");
  const out = output();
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
    /** Whether the person has no session the task could start in. */
    noSession: false,
    /** How a run the stand-in starts goes: on, or ended with this exit code. */
    runs: "on" as "on" | number,
    answer: undefined as ControlAnswer | undefined,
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
      if (s.runs === "on") Object.assign(task, { running: true, result: 0x41301 });
      else Object.assign(task, { running: false, result: s.runs });
      return "done";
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
    put: async (want, mode, restart) => {
      s.calls.push(`put ${mode}${restart ? " restart" : ""}`);
      if (
        mode === "create" ? s.task !== undefined || s.other !== undefined : s.task === undefined
      ) {
        return "taken";
      }
      if (restart && s.task?.running && s.stuck) return "stuck";
      s.task = { xml: want, enabled: true, running: false, result: s.task?.result ?? 0x41303 };
      return s.run(s.task);
    },
    start: async () => {
      s.calls.push("start");
      return s.task === undefined ? "gone" : s.run(s.task);
    },
    restart: async () => {
      s.calls.push("restart");
      if (s.task === undefined) return "gone";
      if (s.stuck) return "stuck";
      s.task.running = false;
      return s.run(s.task);
    },
    remove: async () => {
      s.calls.push("remove");
      if (s.task === undefined) return "gone";
      if (s.stuck && s.task.running) return "stuck";
      s.task = undefined;
      return "done";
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

describe.runIf(process.platform === "win32")("service install on Windows", () => {
  it("registers a task for the person alone, with service.env in the private home it makes, and starts it", async () => {
    const s = stand();
    await runService(s.options(["install", "--home", s.home]));
    // Then a look at the run it started, as install watches it.
    expect(s.calls).toEqual(["look", "look want", "put create", "look"]);
    const envFile = win32.join(s.home, SERVICE_ENV_FILE);
    expect(s.task?.xml).toBe(
      taskXml(MARKER, {
        node: s.node,
        args: [`--env-file=${envFile}`, s.entry, "serve", "--home", s.home],
        folder: s.person,
      }),
    );
    expect(s.task).toMatchObject({ enabled: true, running: true });
    // Its environment: the PATH this command ran with, without its empty entries, and HOME.
    const text = readFileSync(envFile, "utf8");
    expect(text).toBe(
      serviceEnvText(MARKER, SERVICE_ENV, {
        HOME: s.person,
        PATH: "C:\\Windows\\System32;C:\\tools ü",
      }),
    );
    // The home was made private, as serve makes it.
    expect(await checkWindowsHome(s.home, "reach")).toEqual({ home: s.home, found: "ready" });
    expect(s.out.text).toBe(
      [
        `The service is the task ${NAME} in Task Scheduler.`,
        `The engine is starting in ${s.home}; its log is ${join(s.home, SERVICE_LOG)}.`,
        `To let a device in, give the address a tunnel serves its port at, with: clawtrate-engine pair --home '${s.home}' --host <name>`,
        "It runs while you are logged in to this computer, and Task Scheduler starts it again within a minute when it stops.",
        "",
      ].join("\n"),
    );
  });

  it("changes nothing when the same task is installed and running, and starts it when it is not", async () => {
    const s = stand();
    await runService(s.options(["install", "--home", s.home]));
    const written = readFileSync(join(s.home, SERVICE_ENV_FILE));
    s.answer = running();
    s.calls = [];
    s.out.text = "";
    await runService(s.options(["install", "--home", s.home, "--json"]));
    expect(s.calls).toEqual(["look", "look want"]);
    expect(JSON.parse(s.out.text)).toEqual({ installed: true, running: true, unit: NAME });
    expect(readFileSync(join(s.home, SERVICE_ENV_FILE))).toEqual(written);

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
    expect(existsSync(join(s.home, SERVICE_ENV_FILE))).toBe(false);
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

  it("leaves a task it did not write, or can't read, at its name, and a service.env it did not write", async () => {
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
    const theirs = join(s.home, SERVICE_ENV_FILE);
    writeFileSync(theirs, "PATH=C:\\theirs\n");
    // Made private by the check first, as serve would find it.
    await checkWindowsHome(s.home, "serve");
    await expect(runService(s.options(["install", "--home", s.home]))).rejects.toThrow(
      new Refusal(
        `${theirs} was not written by clawtrate-engine; it is left as it is.`,
        "unit-not-ours",
      ),
    );
    expect(readFileSync(theirs, "utf8")).toBe("PATH=C:\\theirs\n");
    expect(s.task).toBeUndefined();
  });

  it("rewrites a different task of ours and starts it again, saying when the home moves", async () => {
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
    expect(s.calls).toEqual(["look", "look want", "put update restart", "look"]);
    expect(s.out.text.split("\n").slice(0, 2)).toEqual([
      `The service runs on ${s.home}; it moves to ${other}.`,
      `The task ${NAME} in Task Scheduler is rewritten.`,
    ]);
    expect(s.found().kind === "ours" && s.found()).toMatchObject({
      program: expect.arrayContaining(["serve", "--home", other]),
    });
    // With no --home, each command keeps the home the task names.
    s.calls = [];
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
      [{ node: "node.exe" }, undefined],
    ] as const) {
      const s = stand();
      const argv = ["install", "--home", home ?? s.home];
      expect(await refusedWith(runService(s.options(argv, change)))).toBe("unit-value");
      expect(s.calls).toEqual(["look"]);
      expect(existsSync(s.home)).toBe(false);
    }
  });

  it("says when the person has no session to start it in, and keeps the task for their next login", async () => {
    const s = stand();
    s.noSession = true;
    await expect(runService(s.options(["install", "--home", s.home, "--json"]))).rejects.toThrow(
      new Refusal(
        "You are not logged in to this computer, so the service has no session to start in; it starts when you next log in.",
        "no-session",
      ),
    );
    expect(s.task).toMatchObject({ enabled: true, running: false });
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
});

describe.runIf(process.platform === "win32")("service uninstall on Windows", () => {
  it("stops and removes only its task and its service.env, leaving the home as it is", async () => {
    const s = stand();
    await runService(s.options(["install", "--home", s.home]));
    writeFileSync(join(s.home, "record.sqlite"), "the record");
    mkdirSync(join(s.home, "bots", "b-1"), { recursive: true });
    writeFileSync(join(s.home, "bots", "b-1", "MEMORY.md"), "remember");
    const envFile = join(s.home, SERVICE_ENV_FILE);
    const before = treeHash(s.home, [envFile]);
    s.calls = [];
    s.out.text = "";
    await runService(s.options(["uninstall"]));
    expect(s.calls).toEqual(["look", "remove"]);
    expect(s.task).toBeUndefined();
    expect(existsSync(envFile)).toBe(false);
    expect(treeHash(s.home)).toBe(before);
    expect(s.out.text).toBe(
      `The service is stopped and the task ${NAME} is removed from Task Scheduler.\nThe engine's home ${s.home} is left as it is, with its record and its bots.\n`,
    );
    s.out.text = "";
    await runService(s.options(["uninstall", "--json"]));
    expect(JSON.parse(s.out.text)).toEqual({ installed: false, unit: NAME, removed: false });
  });

  it("leaves the task and service.env as they are when the task does not stop", async () => {
    const s = stand();
    await runService(s.options(["install", "--home", s.home]));
    s.stuck = true;
    await expect(runService(s.options(["uninstall", "--json"]))).rejects.toThrow(
      `The service could not be stopped, so the task ${NAME} is left as it is: it was still running 1 seconds after it was asked to stop.`,
    );
    expect(s.task).toMatchObject({ running: true });
    expect(existsSync(join(s.home, SERVICE_ENV_FILE))).toBe(true);
  });
});

describe.runIf(process.platform === "win32")("service status on Windows", () => {
  it("says installed or not, running or not, and whether the engine answers, with what repairs it", async () => {
    const s = stand();
    await runService(s.options(["status"]));
    const fallback = join(s.person, ".clawtrate-engine");
    expect(s.out.text).toBe(
      `The engine is not installed as a service.\nNo engine answers in ${fallback}.\n`,
    );
    await runService(s.options(["install", "--home", s.home]));
    const envFile = join(s.home, SERVICE_ENV_FILE);
    const shown = [s.node, `--env-file=${envFile}`, s.entry, "serve", "--home", s.home]
      .map(windowsArg)
      .join(" ");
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
    // Its program, or its service.env, gone: install again repairs it.
    for (const gone of [envFile, s.entry]) {
      const kept = readFileSync(gone);
      rmSync(gone);
      expect((await said()).split("\n")[0]).toBe(
        `The task ${NAME} in Task Scheduler is set to run ${shown}, but ${gone} is no longer there; install again to repair it: ${repair}`,
      );
      writeFileSync(gone, kept);
    }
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
    for (const home of ["C:\\Users\\Zoë Q\\.clawtrate-engine", "D:\\a & b <c>\\東京 home\\"]) {
      await tasks.validate(
        taskXml(MARKER, {
          node: "C:\\Program Files\\nodejs\\node.exe",
          args: [
            `--env-file=${win32.join(home, SERVICE_ENV_FILE)}`,
            "C:\\x y\\bin.ts",
            "serve",
            "--home",
            home,
          ],
          folder: "C:\\Users\\Zoë Q",
        }),
      );
    }
    expect((await tasks.look()).found).toEqual({ kind: "none" });
  });
});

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
 * Fails, rather than skips, a case that makes a task in Task Scheduler anywhere but a GitHub-hosted
 * runner, which is thrown away after its job.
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

describe.runIf(ASKED)("the service in Task Scheduler on a disposable runner", () => {
  it(
    "keeps a paired device's bot in the background after its client leaves and after a crash, and uninstall keeps the home",
    { timeout: 420_000 },
    async () => {
      onlyOnADisposableRunner();
      const base = join(tempDir("service-task-"), "Zoë svc ü");
      const person = join(base, "person");
      const program = join(base, "prog ü");
      mkdirSync(person, { recursive: true });
      mkdirSync(program);
      // The program the task runs, at a path with a space and other alphabets.
      const node = join(program, "node ü.exe");
      copyFileSync(process.execPath, node);
      const entry = join(program, "entry ü.mjs");
      const real = fileURLToPath(new URL("service-entry.ts", import.meta.url));
      writeFileSync(entry, `import ${JSON.stringify(pathToFileURL(real).href)};\n`);
      const home = join(base, "engine home");
      const tasks = powerShellTasks(
        `Clawtrate engine test ${randomBytes(4).toString("hex")} `,
        MARKER,
        runWindowsPowerShell,
      );
      // Removed at the end, pass or fail.
      onTestFinished(async () => {
        await tasks.remove(30_000).catch(() => undefined);
      }, 90_000);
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
      const { name } = await tasks.look();
      expect(installed).toEqual({ installed: true, running: true, unit: name });
      const first = await answerWithin(home, 120_000);
      expect(await said(["status", "--json"])).toEqual({
        installed: true,
        running: true,
        unit: name,
      });
      expect(await said(["status"])).toContain("Task Scheduler says it is running.");
      // The same install again changes nothing: the engine that runs is the one that ran.
      const control = readFileSync(join(home, CONTROL_FILE), "utf8");
      expect(await said(["install", "--home", home, "--json"])).toEqual({
        installed: true,
        running: true,
        unit: name,
      });
      expect(readFileSync(join(home, CONTROL_FILE), "utf8")).toBe(control);

      // A device pairs, runs a bot's turn and leaves; the engine goes on without it.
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
      await until(phone, (frame) => frame.t === "task.snapshot");
      await made(phone, "message.send", { taskId, text: "Hello" });
      await until(
        phone,
        (frame) =>
          frame.t === "task.events" &&
          (frame.events as Frame[]).some((event) => event.kind === "turn.ended"),
      );
      phone.socket.close();
      await phone.closed;
      const back = async () => {
        const again = await connect(port, { host: HOST });
        again.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: token });
        expect(await again.next()).toMatchObject({ t: "welcome", scopes: DEVICE_SCOPES });
        again.send({ t: "follow", stream: "task", taskId });
        const snapshot = JSON.stringify(await until(again, (frame) => frame.t === "task.snapshot"));
        again.socket.close();
        await again.closed;
        return snapshot;
      };
      expect(await back()).toContain("Hello from the service.");

      // A crash: the engine ends without closing and leaves its control file. Task Scheduler starts
      // it again within its minute, and that start replaces the file the crash left.
      writeFileSync(join(base, "crash"), "");
      await answerWithin(home, 180_000, () => {
        try {
          return readFileSync(join(home, CONTROL_FILE), "utf8") !== control;
        } catch {
          return false;
        }
      });
      expect(await back()).toContain("Hello from the service.");
      expect(await said(["status", "--json"])).toEqual({
        installed: true,
        running: true,
        unit: name,
      });

      // Uninstall stops it and removes the task and service.env; the record and the bot stay.
      expect(await said(["uninstall", "--json"])).toEqual({
        installed: false,
        unit: name,
        removed: true,
      });
      expect((await tasks.look()).found).toEqual({ kind: "none" });
      expect(existsSync(join(home, SERVICE_ENV_FILE))).toBe(false);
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
    "leaves a task at its name that is not ours, whatever install, status and uninstall are asked",
    { timeout: 180_000 },
    async () => {
      onlyOnADisposableRunner();
      const prefix = `Clawtrate engine test ${randomBytes(4).toString("hex")} `;
      const theirs = powerShellTasks(prefix, "Someone else's task.", runWindowsPowerShell);
      const base = tempDir("service-theirs-");
      const xml = taskXml("Someone else's task.", {
        node: process.execPath,
        args: ["-e", "0"],
        folder: base,
      });
      onTestFinished(async () => {
        await theirs.remove(30_000).catch(() => undefined);
      }, 90_000);
      expect(await theirs.put(xml, "create", false, 30_000)).toBe("done");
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
