// Claude Code's install on Windows (`agents/install-windows-claude.ts`), with a made-up maker and a
// made-up program on a made-up computer: what is fetched, and what the one PowerShell is given that
// checks and runs it.
// Whether Windows itself refuses and holds a file is in install-windows-claude.windows.test.ts.
import type { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import type * as fsModule from "node:fs/promises";
import { dirname, join } from "node:path";
import { PassThrough } from "node:stream";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  DOWNLOAD_LIMIT_MS,
  DOWNLOAD_STALL_MS,
  installClaude,
} from "../src/agents/install-windows-claude.ts";
import { INSTALLER_FETCH_MS } from "../src/agents/install.ts";
import {
  FINISHED,
  MAY_INSTALL_MS,
  NOT_HELD,
  OWN,
  WITHDRAWN,
} from "../src/agents/install-windows-check.ts";
import { windowsPlaces } from "../src/agents/install-windows.ts";
import { awayStarter, INSTALL_LIMIT_MS } from "../src/agents/setup.ts";
import { tempDir } from "../../../test/temp-dir.ts";
import {
  ICACLS,
  JOB,
  passes,
  POWERSHELL,
  windowsComputer,
  type Started,
} from "./windows-installs.ts";

const PROGRAM = Buffer.from("a made-up program, in a few parts");
const SUM = createHash("sha256").update(PROGRAM).digest("hex");
const RELEASES = "https://downloads.claude.ai/claude-code-releases";
const PLATFORM = process.arch === "arm64" ? "win32-arm64" : "win32-x64";
const AT = `${RELEASES}/9.8.7/${PLATFORM}/claude.exe`;
const manifest = (program: object) => JSON.stringify({ platforms: { [PLATFORM]: program } });

type Answer =
  | string
  | AsyncIterable<Uint8Array>
  | { status: number; location?: string; wait?: Promise<void> };

/** The maker's addresses, with `changed` in place of what they answer, and what was asked of them. */
function maker(changed: Record<string, Answer> = {}) {
  const asked: string[] = [];
  const closed: string[] = [];
  const answers: Record<string, Answer> = {
    [`${RELEASES}/latest`]: "9.8.7\n",
    [`${RELEASES}/9.8.7/manifest.json`]: manifest({ checksum: SUM, size: PROGRAM.length }),
    [AT]: parts(),
    ...changed,
  };
  return {
    asked,
    closed,
    async get(url: URL) {
      asked.push(url.href);
      const answer = answers[url.href] ?? { status: 404 };
      const other = typeof answer === "object" && "status" in answer ? answer : undefined;
      await other?.wait;
      return {
        status: other?.status ?? 200,
        location: other?.location ?? null,
        body:
          typeof answer === "string"
            ? (async function* () {
                yield Buffer.from(answer);
              })()
            : other === undefined
              ? (answer as AsyncIterable<Uint8Array>)
              : parts(),
        close: () => void closed.push(url.href),
      };
    },
  };
}

/** The program in two parts, up to `end`, and with `wait` before the second. */
async function* parts(wait?: Promise<void>, end = PROGRAM.length) {
  yield PROGRAM.subarray(0, 15);
  await wait;
  yield PROGRAM.subarray(15, end);
}

/** A small file that comes only after `wait`. */
async function* late(text: string, wait: Promise<void>) {
  await wait;
  yield Buffer.from(text);
}

/** Where the made-up disk has no room, if anywhere, and what closing a file waits for. */
const disk = vi.hoisted(() => ({
  full: undefined as "open" | "writeFile" | "close" | undefined,
  closes: undefined as Promise<void> | undefined,
}));
vi.mock("node:fs/promises", async (original) => {
  const fs = await original<typeof fsModule>();
  const noRoom = (at: typeof disk.full) => {
    if (disk.full === at) throw Object.assign(new Error("made up"), { code: "ENOSPC" });
  };
  return {
    ...fs,
    async open(path: string, flags: string) {
      noRoom("open");
      const file = await fs.open(path, flags);
      const [write, close] = [file.writeFile.bind(file), file.close.bind(file)];
      return Object.assign(file, {
        async writeFile(part: Uint8Array) {
          noRoom("writeFile");
          await write(part);
        },
        async close() {
          await close();
          await disk.closes;
          noRoom("close");
        },
      });
    },
  };
});
beforeEach(() => void Object.assign(disk, { full: undefined, closes: undefined }));

function computer(made = maker()) {
  const pc = windowsComputer({ installs: { claude: installClaude }, get: made.get });
  return Object.assign(pc, {
    made,
    /** Its install begins, and PowerShell says that it can check a program. */
    async begins() {
      const answer = pc.install("claude");
      const first = await pc.begun(POWERSHELL);
      first.print(`can ${JOB}`);
      return { answer, first };
    },
    /** The PowerShell that checks the program and runs it, once it has started. */
    program: () =>
      vi.waitFor(() => {
        const [, found] = pc.started.filter(({ launch }) => launch.command === POWERSHELL);
        expect(found).toBeDefined();
        return found!;
      }),
  });
}

/** What the install answers; or that `wrong` started, which it never should. */
const unlessStarted = (answer: Promise<unknown>, wrong: Promise<Started>) =>
  Promise.race([
    answer,
    wrong.then(
      ({ launch }) => ({ started: launch.command }),
      () => answer,
    ),
  ]);

describe("Claude Code's install on Windows", () => {
  it("#2109: one PowerShell in the install's job checks the maker's program and runs it, with the file open from before the check", async () => {
    const pc = computer();
    const { answer, first } = await pc.begins();
    const { launch, exit } = await pc.program();
    expect(pc.made.asked).toEqual([`${RELEASES}/latest`, `${RELEASES}/9.8.7/manifest.json`, AT]);
    expect(pc.started.map(({ launch }) => launch.command)).toEqual([
      ...[ICACLS, ICACLS, POWERSHELL, POWERSHELL],
    ]);
    const path = join(pc.started[0]!.launch.args[0]!, "claude.exe");
    expect(dirname(dirname(path))).toBe(pc.temp);
    expect(readFileSync(path)).toEqual(PROGRAM);
    expect(launch.cwd).toBe(pc.home);
    const code = launch.args.at(-1)!;
    // In this order: in the job, which it keeps no hold on, then the file is open and stays so.
    const order = [
      `OpenJobObjectW(1,$false,'${JOB}')`,
      "$k::CloseHandle($job)",
      `$path='${path}'`,
      "$open=[IO.File]::Open($path,'Open','Read','Read')",
      ".ComputeHash($open)",
      `if ($sum -ne '${SUM}') {exit ${OWN + 80}}`,
      WITHDRAWN.join("\n"),
      "'Anthropic, PBC','Ordinal')) {exit",
      `[IO.File]::WriteAllText('${join(dirname(path), "checked")}','')`,
      "\ntry {& $path install latest}",
      "$open.Close()",
    ].map((text) => code.indexOf(text));
    expect(order).not.toContain(-1);
    expect(order.toSorted((a, b) => a - b)).toEqual(order);
    expect(code.match(/\$open\b/gu)).toHaveLength(3);
    // Nothing in it that a command line would read another way, and the line may be 32,767 long.
    expect(code).not.toContain('"');
    expect(code.length).toBeLessThan(30_000);
    expect([first.ended, first.written]).toEqual([0, []]);
    pc.there.add("claude");
    exit(FINISHED);
    expect(await answer).toEqual({ result: "installed" });
    // The job's holder is asked to end what is left in it, and never ended itself.
    expect([first.ended, first.written]).toEqual([0, ["\n"]]);
    expect(pc.left()).toEqual([]);
  });

  it.each([
    ["limited", "blocked-by-policy"],
    ["something else", "could-not-check"],
    [undefined, "could-not-check"],
    ["can", "could-not-check"],
    ["can Local\\Clawtrate-1'; exit", "could-not-check"],
    ["no-job", "cannot-start"],
    ["nothing for two minutes", "check-too-long"],
    ["can, after two minutes", "check-too-long"],
  ] as const)(
    "#2109: PowerShell is asked first whether it can check a program: when it says %s, nothing is fetched or run: %s",
    async (word, reason) => {
      const pc = computer();
      const answer = pc.install("claude");
      const first = await pc.begun(POWERSHELL);
      expect(pc.made.asked).toEqual([]);
      if (word === undefined) first.exit(1);
      else if (word === "nothing for two minutes") pc.clock.advance(MAY_INSTALL_MS);
      else if (word === "can, after two minutes") {
        // As when the timers come late: the time has passed, and none was called.
        pc.clock.jump(MAY_INSTALL_MS);
        first.print(`can ${JOB}`);
      } else first.print(word);
      expect(await unlessStarted(answer, pc.program())).toEqual({ result: "failed", reason });
      expect(pc.made.asked).toEqual([]);
      expect(pc.left()).toEqual([]);
    },
  );

  it.each(["open", "writeFile", "close"] as const)(
    "#2109: with no room for the download at %s, the person reads that the disk is full, and nothing is checked or run",
    async (at) => {
      disk.full = at;
      const pc = computer();
      expect(await unlessStarted((await pc.begins()).answer, pc.program())).toEqual({
        ...{ result: "failed", reason: "disk-full" },
      });
      expect(pc.left()).toEqual([]);
    },
  );

  it.each(["advance", "jump"] as const)(
    "#2109: an hour that passes while the file closes ends the download too, by its timer or the clock: %s",
    async (passes) => {
      const closes = Promise.withResolvers<void>();
      disk.closes = closes.promise;
      const pc = computer();
      const { answer } = await pc.begins();
      await vi.waitFor(() => expect(pc.row("claude")).toMatchObject({ installSize: "100%" }));
      await new Promise((resolve) => setTimeout(resolve, 20));
      pc.clock[passes](DOWNLOAD_LIMIT_MS);
      closes.resolve();
      expect(await unlessStarted(answer, pc.program())).toEqual({
        ...{ result: "failed", reason: "download-failed" },
      });
    },
  );

  it.each(["x64", "arm64"])(
    "#2109: on a PC with %s the program for it is fetched, whatever runs this test",
    async (arch) => {
      const yes = () => true;
      const local = { LOCALAPPDATA: "/made-up/AppData/Local" };
      const windows = windowsPlaces(local, "/made-up", yes, yes, arch)!;
      const list = { checksum: SUM, size: PROGRAM.length };
      const made = maker({
        [`${RELEASES}/9.8.7/manifest.json`]: JSON.stringify({
          platforms: { "win32-x64": list, "win32-arm64": list },
        }),
        [AT]: { status: 404 },
      });
      const child = {
        ...{ exited: new Promise<never>(() => {}), end: async () => {}, write: () => true },
        address: Promise.resolve(`can ${JOB}`),
      };
      const answer = await installClaude.prepare({
        checked: "",
        ...{ folder: tempDir("arch-"), windows, get: made.get, step: () => {}, pathLeft: () => {} },
        ...{ after: () => () => {}, now: () => 0, over: new AbortController().signal },
        help: () => child,
        talk: () => child,
      });
      expect(answer).toBe("download-failed");
      expect(made.asked.at(-1)).toBe(`${RELEASES}/9.8.7/win32-${arch}/claude.exe`);
      expect(windowsPlaces(local, "/made-up", yes, yes, "ia32")).toBeUndefined();
    },
  );

  it("#2109: a program the engine talks with is known to have ended before its output has closed", async () => {
    let alive = true;
    const process = Object.assign(new EventEmitter(), {
      ...{ pid: 1, stdin: new PassThrough(), stdout: new PassThrough(), kill: () => alive },
    });
    const program = awayStarter((() => process) as unknown as typeof spawn)(
      { command: "made-up", args: [], env: {}, cwd: "." },
      (line) => line,
    );
    process.stdout.write("held\n");
    expect([await program.address, program.isRunning?.()]).toEqual(["held", true]);
    // First only the system knows it, then Node does too.
    alive = false;
    expect(program.isRunning?.()).toBe(false);
    alive = true;
    process.emit("exit", 1, null);
    await Promise.resolve();
    expect(program.isRunning?.()).toBe(false);
    expect(await Promise.race([program.exited, "its output is open"])).toBe("its output is open");
    process.stdout.destroy();
    await program.exited;
  });

  it("#2109: when Windows won't start that PowerShell, the answer is that it can't be told whether the PC allows it", async () => {
    const pc = computer();
    const { answer } = await pc.begins();
    (await pc.program()).refuse();
    expect(await answer).toEqual({ result: "failed", reason: "could-not-check" });
    expect(pc.left()).toEqual([]);
  });

  it.each([
    [1, "installer-failed"],
    // What a PowerShell that something else ended can say. Without the mark of a passed check, see
    // install-refused.test.ts.
    [0, "installer-failed"],
    [NOT_HELD, "cannot-start"],
    [OWN + 80, "download-failed"],
    [OWN + 82, "not-genuine"],
    [OWN + 83, "could-not-check"],
    [OWN + 85, "check-too-long"],
    [OWN + 86, "could-not-check"],
  ])(
    "#2109: that PowerShell's end %i is answered with %s, and nothing is left",
    async (code, reason) => {
      const pc = computer();
      const { answer } = await pc.begins();
      const program = await pc.program();
      passes(program);
      // Also when the program is there after all.
      pc.there.add("claude");
      program.exit(code);
      expect(await answer).toEqual({ result: "failed", reason });
      expect(pc.left()).toEqual([]);
    },
  );

  const sized = (size: unknown, checksum: unknown = SUM) => ({
    [`${RELEASES}/9.8.7/manifest.json`]: manifest({ checksum, size }),
  });
  it.each<[string, Record<string, Answer>, asked: number]>([
    ["no version", { [`${RELEASES}/latest`]: "../../elsewhere" }, 1],
    ["no list", { [`${RELEASES}/9.8.7/manifest.json`]: "<html>" }, 2],
    ["none for this PC", { [`${RELEASES}/9.8.7/manifest.json`]: "{}" }, 2],
    ["no checksum", sized(PROGRAM.length, "none"), 2],
    ["no size", sized("33"), 2],
    ["a size no program has", sized(2 ** 40), 2],
    ["less than its size", { [AT]: parts(undefined, 20) }, 3],
    ["more than its size", sized(PROGRAM.length - 1), 3],
  ])("#2109: with %s, nothing is checked or run", async (_, changed, asked) => {
    const pc = computer(maker(changed));
    expect(await unlessStarted((await pc.begins()).answer, pc.program())).toEqual({
      ...{ result: "failed", reason: "download-failed" },
    });
    expect(pc.started.map(({ launch }) => launch.command)).toEqual([ICACLS, ICACLS, POWERSHELL]);
    // It asked no further, and nobody else.
    expect(pc.made.asked).toHaveLength(asked);
    expect(pc.made.asked.filter((url) => !url.startsWith(RELEASES))).toEqual([]);
    expect(pc.left()).toEqual([]);
  });

  const away = { status: 302, location: "https://elsewhere.example/claude" };
  const open = { status: 302, location: "http://downloads.claude.ai/claude-code-releases/other" };
  const LIST = `${RELEASES}/9.8.7/manifest.json`;
  it.each<[string, string, Record<string, Answer>, asked: string[]]>([
    ["newest version", "another host", { [`${RELEASES}/latest`]: away }, []],
    ["newest version", "http", { [`${RELEASES}/latest`]: open }, []],
    ["list", "another host", { [LIST]: away }, [LIST]],
    ["list", "http", { [LIST]: open }, [LIST]],
    ["program", "another host", { [AT]: away }, [LIST, AT]],
    ["program", "http", { [AT]: open }, [LIST, AT]],
    [
      "list, after a redirect to its maker's own address,",
      "another host",
      {
        [LIST]: { status: 302, location: `${RELEASES}/moved.json` },
        [`${RELEASES}/moved.json`]: away,
      },
      [LIST, `${RELEASES}/moved.json`],
    ],
  ])(
    "#2109: a %s that redirects to %s isn't followed there, and nothing is checked or run",
    async (_, _to, changed, asked) => {
      const pc = computer(maker(changed));
      expect(await unlessStarted((await pc.begins()).answer, pc.program())).toEqual({
        ...{ result: "failed", reason: "download-failed" },
      });
      expect(pc.made.asked).toEqual([`${RELEASES}/latest`, ...asked]);
      expect(pc.started.map(({ launch }) => launch.command)).toEqual([ICACLS, ICACLS, POWERSHELL]);
      expect(pc.left()).toEqual([]);
    },
  );

  const LATEST = `${RELEASES}/latest`;
  it.each<[string, string, (wait: Promise<void>) => Answer, asked: string[]]>([
    ["newest version comes", LATEST, (wait) => late("9.8.7\n", wait), [LATEST]],
    [
      ...(["list comes", LIST] as const),
      (wait) => late(manifest({ checksum: SUM, size: PROGRAM.length }), wait),
      [LATEST, LIST],
    ],
    [
      ...(["newest version leads elsewhere", LATEST] as const),
      (wait) => ({ status: 302, location: `${RELEASES}/moved`, wait }),
      [LATEST],
    ],
  ])(
    "#2109: when the %s after its time is up by the clock, nothing more is fetched, checked or run",
    async (_, url, answers, asked) => {
      const wait = Promise.withResolvers<void>();
      const pc = computer(maker({ [url]: answers(wait.promise) }));
      const { answer } = await pc.begins();
      await vi.waitFor(() => expect(pc.made.asked).toEqual(asked));
      await new Promise((resolve) => setTimeout(resolve, 20));
      pc.clock.jump(INSTALLER_FETCH_MS);
      wait.resolve();
      expect(await unlessStarted(answer, pc.program())).toEqual({
        ...{ result: "failed", reason: "download-failed" },
      });
      expect(pc.made.asked).toEqual(asked);
      expect(pc.left()).toEqual([]);
    },
  );

  it.each([
    ["first PowerShell", 1, "UNKNOWN", "could-not-check"],
    ["one that runs the program", 2, "UNKNOWN", "could-not-check"],
    ["one that runs the program", 2, "ENOSPC", "disk-full"],
  ] as const)(
    "#2109: when the start of the %s throws at once (%i, %s), the answer is %s",
    async (_, which, code, reason) => {
      const pc = computer();
      let starts = 0;
      pc.computer.refuses = ({ command }) => {
        if (command !== ICACLS) starts += 1;
        return starts === which ? Object.assign(new Error("made up"), { code }) : undefined;
      };
      const answer = which === 1 ? pc.install("claude") : (await pc.begins()).answer;
      expect(await answer).toEqual({ result: "failed", reason });
      expect(pc.made.asked).toHaveLength(which === 1 ? 0 : 3);
      expect(pc.left()).toEqual([]);
    },
  );

  it("#2109: shows how much of the download is there, and ends one that brings nothing for a minute", async () => {
    const pc = computer(maker({ [AT]: parts(new Promise(() => {})) }));
    const { answer } = await pc.begins();
    await vi.waitFor(() =>
      expect(pc.row("claude")).toMatchObject({ installStep: "download", installSize: "45%" }),
    );
    pc.clock.advance(DOWNLOAD_STALL_MS - 1);
    expect(pc.left()).not.toEqual([]);
    pc.clock.advance(1);
    expect(await answer).toEqual({ result: "failed", reason: "download-failed" });
    expect(pc.made.closed).toContain(AT);
    expect(pc.left()).toEqual([]);
  });

  it("#2109: a part of the download that comes after that minute by the clock doesn't count", async () => {
    const wait = Promise.withResolvers<void>();
    const pc = computer(maker({ [AT]: parts(wait.promise) }));
    const { answer } = await pc.begins();
    await vi.waitFor(() => expect(pc.row("claude")).toMatchObject({ installSize: "45%" }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    pc.clock.jump(DOWNLOAD_STALL_MS);
    wait.resolve();
    expect(await unlessStarted(answer, pc.program())).toEqual({
      ...{ result: "failed", reason: "download-failed" },
    });
  });

  it("#2109: a slow download may take longer than an installer, and no longer than an hour", async () => {
    let waits = 0;
    const slow = (async function* () {
      for (;;) {
        yield Buffer.alloc(1);
        await new Promise<void>((resolve) => {
          pc.clock.after(DOWNLOAD_STALL_MS / 2, resolve);
          waits += 1;
        });
      }
    })();
    const pc = computer(maker({ [AT]: slow, ...sized(100_000) }));
    const { answer } = await pc.begins();
    const until = DOWNLOAD_LIMIT_MS / (DOWNLOAD_STALL_MS / 2);
    for (let step = 1; step < until; step++) {
      await vi.waitFor(() => expect(waits).toBe(step), { interval: 1 });
      pc.clock.advance(DOWNLOAD_STALL_MS / 2);
    }
    expect(DOWNLOAD_LIMIT_MS).toBeGreaterThan(INSTALL_LIMIT_MS);
    await vi.waitFor(() => expect(waits).toBe(until));
    expect(pc.left()).not.toEqual([]);
    pc.clock.advance(DOWNLOAD_STALL_MS / 2);
    expect(await answer).toEqual({ result: "failed", reason: "download-failed" });
  });

  it("#2109: the engine's close during the download ends it, and nothing starts", async () => {
    const pc = computer(maker({ [AT]: parts(new Promise<void>(() => {})) }));
    const { answer } = await pc.begins();
    await vi.waitFor(() => expect(pc.row("claude").installStep).toBe("download"));
    await pc.work.close();
    expect(await answer).toEqual({ refused: "The engine is closing." });
    expect(pc.started).toHaveLength(3);
    expect(pc.left()).toEqual([]);
  });
});
