// The engine's one built file, run as a person's computer runs it: by a plain `node`, from a
// folder with no `node_modules`, with a PATH that holds no agent program and a home of its own.
// One build serves every test here.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { beforeAll, describe, expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { buildEngine, ENGINE_FILE } from "../scripts/build.ts";
import {
  CONTROL_FILE,
  CONTROL_FILE_NEW,
  controlFileText,
  controlKeys,
  helloLine,
  parseControlFile,
  sealAnswer,
} from "../src/control-windows.ts";
import { SCHEMA_VERSION } from "../src/schema.ts";
import { ENGINE_PROTOCOL } from "../src/wire/frames.ts";

const VERSION = "1.2.3-test.4";
const root = tempDir("built-");
const folder = join(root, "program");
/** Empty: the only folder on the built file's PATH. */
const bin = join(root, "bin");
let file = "";

beforeAll(async () => {
  mkdirSync(bin);
  file = await buildEngine(folder, VERSION);
}, 120_000);

interface Ran {
  code: number | null;
  stdout: string;
  stderr: string;
}

/**
 * Loaded before the built file with `stdin`: the first line written to the process names an event
 * it then raises on itself, as Node raises one when its console gives a signal.
 */
const RAISE = `data:text/javascript,${encodeURIComponent(
  'process.stdin.setEncoding("utf8").once("data", (line) => { process.stdin.destroy(); process.emit(line.trim()); });',
)}`;

/**
 * The built file with `args`, in its own folder, with `home` as HOME (USERPROFILE on Windows) and
 * nothing on PATH; with `stdin`, its first line raises the event it names (`RAISE`).
 */
function engine(args: readonly string[], home = root, { stdin = false } = {}) {
  const child = spawn(process.execPath, [...(stdin ? ["--import", RAISE] : []), file, ...args], {
    cwd: folder,
    env: { PATH: bin, HOME: home, USERPROFILE: home, TMPDIR: process.env.TMPDIR ?? root },
    stdio: [stdin ? "pipe" : "ignore", "pipe", "pipe"],
  });
  const out = { stdout: "", stderr: "" };
  child.stdout!.on("data", (chunk: Buffer) => (out.stdout += chunk.toString("utf8")));
  child.stderr!.on("data", (chunk: Buffer) => (out.stderr += chunk.toString("utf8")));
  const ended = new Promise<Ran>((resolve) =>
    child.once("close", (code) => resolve({ code, ...out })),
  );
  return { child, out, ended };
}

const run = (args: readonly string[], home?: string): Promise<Ran> => engine(args, home).ended;

/** A port nothing listens on now. */
const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });

/** The exit code of a `serve` whose port another program took (`PORT_TAKEN_EXIT`). */
const PORT_TAKEN = 3;

/**
 * `serve` in `home` on a port that was free a moment ago, once more on another if a program took
 * it in between; the port is the one `serve` says it listens on.
 */
async function serveIn(home: string, options: { stdin?: boolean } = {}) {
  for (let attempt = 0; ; attempt += 1) {
    const serving = engine(
      ["serve", "--home", home, "--port", String(await freePort())],
      home,
      options,
    );
    const listening = /It listens on 127\.0\.0\.1:(\d+)\./;
    let ended: Ran | undefined;
    try {
      ended = await Promise.race([
        serving.ended,
        expect
          .poll(() => listening.exec(serving.out.stdout), { timeout: 15_000 })
          .toBeTruthy()
          .then(() => undefined),
      ]);
    } catch (error) {
      // It never said it listens: ended and waited for before the failure is reported.
      serving.child.kill("SIGKILL");
      await serving.ended;
      throw error;
    }
    if (ended === undefined) {
      return { ...serving, port: Number(listening.exec(serving.out.stdout)![1]) };
    }
    if (ended.code !== PORT_TAKEN || attempt > 0) {
      throw new Error(`serve ended with ${ended.code}: ${ended.stderr}`);
    }
  }
}

describe("the built engine", () => {
  it("is one file of a fixed name", () => {
    expect(file).toBe(join(folder, ENGINE_FILE));
    expect(ENGINE_FILE).toBe("engine.mjs");
  });

  it("says its version, the wire's protocol and the record's schema", async () => {
    expect(await run(["--version"])).toEqual({
      code: 0,
      stdout: `clawtrate-engine ${VERSION}, protocol ${ENGINE_PROTOCOL}, record schema ${SCHEMA_VERSION}\n`,
      stderr: "",
    });
    const json = await run(["version", "--json"]);
    expect(json.code).toBe(0);
    expect(JSON.parse(json.stdout)).toEqual({
      version: VERSION,
      protocol: ENGINE_PROTOCOL,
      schema: SCHEMA_VERSION,
      team: null,
    });
  });

  it("refuses an argument it does not take, with --json as one object", async () => {
    expect(await run(["--version", "now"])).toEqual({
      code: 1,
      stdout: "",
      stderr: "Use: clawtrate-engine --version [--json]\n",
    });
    expect(await run(["--version", "now", "--json"])).toEqual({
      code: 1,
      stdout: '{"refused":"usage"}\n',
      stderr: "",
    });
  });

  it("updates only from a release package, and takes no feed, file or key from its arguments", async () => {
    // A built file with no package around it: refused before anything is fetched.
    expect(await run(["update", "--json"])).toEqual({
      code: 1,
      stdout: '{"refused":"not-packaged"}\n',
      stderr: "",
    });
    for (const option of ["--feed", "--file", "--key", "--url"]) {
      expect(await run(["update", option, "https://feed.example/x", "--json"])).toEqual({
        code: 1,
        stdout: '{"refused":"usage"}\n',
        stderr: "",
      });
    }
  });

  // A signal sent to a child on Windows ends it from outside, as the next test does on purpose.
  it.skipIf(process.platform === "win32")(
    "serves in its own home, answers status, pair and sharing off over its socket, and ends on its signal",
    async () => {
      const home = join(tempDir("built-home-"), "h");
      const serving = await serveIn(home);
      try {
        await servesAndEnds(home, serving);
      } finally {
        // Ended, and waited for, before the test's folders are removed: a failure half-way is
        // reported as itself, not as a home the engine still held.
        if (serving.child.exitCode === null && serving.child.signalCode === null) {
          serving.child.kill("SIGKILL");
        }
        await serving.ended;
      }
    },
  );

  it.runIf(process.platform === "win32")(
    "on Windows serves in a home it makes, answers over its channel, and starts again after an end from outside",
    async () => {
      const home = join(tempDir("built-home-"), "h");
      const serving = await serveIn(home);
      onTestFinished(() => endedFirst(serving));
      await servesOnWindows(home, serving);
    },
    60_000,
  );

  // Ctrl+C, Ctrl+Break and closing the console window reach Node as these events. A test can't
  // give a console's own without reaching the console it runs in, so the engine raises each on
  // itself (`RAISE`).
  it.runIf(process.platform === "win32")(
    "on Windows stops on its console's Ctrl+C, Ctrl+Break or closing, and leaves no control file",
    async () => {
      const home = join(tempDir("built-home-"), "h");
      for (const event of ["SIGINT", "SIGBREAK", "SIGHUP"]) {
        const serving = await serveIn(home, { stdin: true });
        onTestFinished(() => endedFirst(serving));
        expect(existsSync(join(home, CONTROL_FILE))).toBe(true);
        serving.child.stdin!.end(`${event}\n`);
        expect(await serving.ended).toMatchObject({ code: 0, stderr: "" });
        expect(readdirSync(home).filter((name) => name.startsWith(CONTROL_FILE))).toEqual([]);
        const none = await run(["status", "--home", home, "--json"], home);
        expect(none).toEqual({
          code: 1,
          stdout: `${JSON.stringify({ running: false, home })}\n`,
          stderr: "",
        });
      }
    },
    60_000,
  );
});

/**
 * Ended, and waited for, before the test's folders are removed, as the test above does. On
 * Windows, `kill` ends the child by its handle.
 */
async function endedFirst(serving: Awaited<ReturnType<typeof serveIn>>) {
  if (serving.child.exitCode === null && serving.child.signalCode === null) serving.child.kill();
  await serving.ended;
}

/**
 * On Windows: what the serving engine answers over its channel; then its end from outside, as
 * Task Manager's End task gives it, with another program on the port its file names; then the
 * next start in the same home. The codes' shapes alone are looked at.
 */
async function servesOnWindows(home: string, serving: Awaited<ReturnType<typeof serveIn>>) {
  const { port } = serving;
  const status = await run(["status", "--home", home], home);
  expect(status).toMatchObject({ code: 0, stderr: "" });
  expect(status.stdout).toMatch(
    new RegExp(`^The engine \\S+ listens on 127\\.0\\.0\\.1:${port}\\.\\nSharing is off\\.\\n$`),
  );
  const json = await run(["status", "--home", home, "--json"], home);
  expect(json).toMatchObject({ code: 0, stderr: "" });
  expect(JSON.parse(json.stdout)).toMatchObject({
    running: true,
    home,
    port,
    version: VERSION,
    sharing: false,
    devices: 0,
  });
  const paired = await run(
    ["pair", "--home", home, "--host", "box.tailnet.example", "--json"],
    home,
  );
  expect(paired).toMatchObject({ code: 0, stderr: "" });
  expect(JSON.parse(paired.stdout)).toEqual({
    code: expect.stringMatching(/^[A-Z2-7]{20}$/),
    codeId: expect.stringMatching(/^[0-9a-f-]{36}$/),
    host: "box.tailnet.example",
    expiresAt: expect.any(String),
  });
  const pair = await run(["pair", "--home", home, "--host", "box.tailnet.example"], home);
  expect(pair.code).toBe(0);
  expect(pair.stdout).toMatch(
    /^Code: \S+\nGood once, until .+\.\nAddress: box\.tailnet\.example\n/,
  );
  expect(await run(["sharing", "off", "--home", home], home)).toEqual({
    code: 0,
    stdout: "Sharing is off. Every device has to pair again.\n",
    stderr: "",
  });
  // A second `serve` in the same home, as another console starts one: refused, with the running
  // engine's file and answers as they were.
  const file = join(home, CONTROL_FILE);
  const written = readFileSync(file, "utf8");
  const second = await run(["serve", "--home", home, "--port", String(await freePort())], home);
  expect(second).toEqual({
    code: 1,
    stdout: "",
    stderr: `Another engine is running in ${home}.\n`,
  });
  expect(readFileSync(file, "utf8")).toBe(written);
  expect(existsSync(join(home, CONTROL_FILE_NEW))).toBe(false);
  expect(await run(["status", "--home", home], home)).toEqual(status);
  // Nothing printed shows the channel's key, and `serve` shows no code `pair` made.
  const key = parseControlFile(written)!.key.toString("base64url");
  const code = JSON.parse(paired.stdout).code as string;
  for (const printed of [status, json, paired, pair, second]) {
    expect(`${printed.stdout}${printed.stderr}`).not.toContain(key);
  }
  expect(`${serving.out.stdout}${serving.out.stderr}`).not.toContain(key);
  expect(`${serving.out.stdout}${serving.out.stderr}`).not.toContain(code);
  // What Windows does not have yet is refused in one line each, before anything is changed, and so
  // is a service command the program does not have, before Task Scheduler is asked anything.
  for (const [args, line] of [
    [["lan", "on"], "The local network is not available on Windows yet."],
    [
      ["service", "start"],
      "Use: clawtrate-engine service install|uninstall|status [--home <folder>] [--json]",
    ],
  ] as const) {
    expect(await run([...args, "--home", home], home)).toEqual({
      code: 1,
      stdout: "",
      stderr: `${line}\n`,
    });
  }
  expect(readFileSync(file, "utf8")).toBe(written);
  // Tailscale is refused in one line, with no command to run by hand; `tunnel off` takes no
  // `--json` on any system.
  for (const args of [
    ["tunnel", "on"],
    ["tunnel", "off"],
    ["pair", "--tailscale"],
  ]) {
    expect(await run([...args, "--home", home], home)).toEqual({
      code: 1,
      stdout: "",
      stderr: "The engine does not use Tailscale on this system.\n",
    });
    if (args[1] === "off") continue;
    expect(await run([...args, "--home", home, "--json"], home)).toEqual({
      code: 1,
      stdout: '{"refused":"tunnel"}\n',
      stderr: "",
    });
  }

  serving.child.kill();
  await serving.ended;
  // Its control file stays, and a command finds nothing behind it.
  const left = parseControlFile(readFileSync(join(home, CONTROL_FILE), "utf8"))!;
  const none = await run(["status", "--home", home], home);
  expect(none.code).toBe(1);
  expect(none.stderr).toContain(`No engine is running in ${home}`);
  // Another program on the port it names, with a challenge and an answer of its own: still none,
  // and nothing it sent is shown.
  const forged = sealAnswer(controlKeys(randomBytes(32)), randomBytes(32), "", '{"ok":true}');
  const squatter = createServer((socket) => {
    socket.on("error", () => {});
    socket.write(`${helloLine(randomBytes(32))}\n`);
    socket.once("data", () => socket.end(`${forged}\n`));
  });
  await new Promise<void>((resolve) => squatter.listen(0, "127.0.0.1", resolve));
  onTestFinished(() => void squatter.close());
  const held = (squatter.address() as { port: number }).port;
  writeFileSync(join(home, CONTROL_FILE), controlFileText({ port: held, key: left.key }));
  expect(await run(["status", "--home", home, "--json"], home)).toEqual({
    code: 1,
    stdout: `${JSON.stringify({ running: false, home })}\n`,
    stderr: "",
  });
  expect(
    await run(["pair", "--home", home, "--host", "box.tailnet.example", "--json"], home),
  ).toEqual({ code: 1, stdout: '{"refused":"no-engine"}\n', stderr: "" });

  // The next start replaces the file and serves.
  const again = await serveIn(home);
  onTestFinished(() => endedFirst(again));
  expect(parseControlFile(readFileSync(join(home, CONTROL_FILE), "utf8"))?.port).not.toBe(held);
  const here = await run(["pair", "--home", home, "--here", "--json"], home);
  expect(here).toMatchObject({ code: 0, stderr: "" });
  expect(JSON.parse(here.stdout)).toEqual({
    code: expect.stringMatching(/^[A-Z2-7]{20}$/),
    codeId: expect.stringMatching(/^[0-9a-f-]{36}$/),
    expiresAt: expect.any(String),
    port: again.port,
    engineId: expect.any(String),
  });
  again.child.kill();
  await again.ended;
  expect(existsSync(join(home, CONTROL_FILE))).toBe(true);
}

/** What the serving engine answers over its socket, then its end by its pid. */
async function servesAndEnds(home: string, serving: Awaited<ReturnType<typeof serveIn>>) {
  const { port } = serving;
  const status = await run(["status", "--home", home], home);
  expect(status.code).toBe(0);
  expect(status.stdout).toMatch(
    new RegExp(`^The engine \\S+ listens on 127\\.0\\.0\\.1:${port}\\.\\nSharing is off\\.\\n$`),
  );

  const json = await run(["status", "--home", home, "--json"], home);
  expect(json).toMatchObject({ code: 0, stderr: "" });
  expect(JSON.parse(json.stdout)).toEqual({
    running: true,
    home,
    port,
    engineId: expect.any(String),
    version: VERSION,
    sharing: false,
    devices: 0,
    tunnel: { available: false, on: false, command: expect.any(String) },
    lan: { on: false, listening: false, addresses: [] },
  });

  const paired = await run(
    ["pair", "--home", home, "--host", "box.tailnet.example", "--json"],
    home,
  );
  expect(paired).toMatchObject({ code: 0, stderr: "" });
  expect(JSON.parse(paired.stdout)).toEqual({
    code: expect.any(String),
    codeId: expect.stringMatching(/^[0-9a-f-]{36}$/),
    host: "box.tailnet.example",
    expiresAt: expect.any(String),
  });

  const pair = await run(["pair", "--home", home, "--host", "box.tailnet.example"], home);
  expect(pair.code).toBe(0);
  expect(pair.stdout).toMatch(
    /^Code: \S+\nGood once, until .+\.\nAddress: box\.tailnet\.example\n/,
  );

  expect(await run(["sharing", "off", "--home", home], home)).toEqual({
    code: 0,
    stdout: "Sharing is off. Every device has to pair again.\n",
    stderr: "",
  });

  serving.child.kill("SIGTERM");
  expect((await serving.ended).code).toBe(0);
  expect(serving.out.stderr).toBe("");
  // Gone with it: nothing answers in its home any more.
  const after = await run(["status", "--home", home], home);
  expect(after.code).toBe(1);
  expect(after.stderr).toContain(`No engine is running in ${home}`);
  expect(await run(["status", "--home", home, "--json"], home)).toEqual({
    code: 1,
    stdout: `${JSON.stringify({ running: false, home })}\n`,
    stderr: "",
  });
  expect(
    await run(["pair", "--home", home, "--host", "box.tailnet.example", "--json"], home),
  ).toEqual({
    code: 1,
    stdout: '{"refused":"no-engine"}\n',
    stderr: "",
  });
}
