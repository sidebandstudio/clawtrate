// Claude Code's install on Windows (`agents/install-windows-claude.ts`), with a made-up maker and a
// made-up program on a made-up computer: what is fetched, and what of the check's words starts it.
// Whether Windows itself refuses and holds a file is in install-windows-claude.windows.test.ts.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  CHECK_MS,
  DOWNLOAD_LIMIT_MS,
  DOWNLOAD_STALL_MS,
  installClaude,
} from "../src/agents/install-windows-claude.ts";
import { INSTALL_LIMIT_MS } from "../src/agents/setup.ts";
import { ICACLS, POWERSHELL, windowsComputer } from "./windows-installs.ts";

const PROGRAM = Buffer.from("a made-up program, in a few parts");
const SUM = createHash("sha256").update(PROGRAM).digest("hex");
const RELEASES = "https://downloads.claude.ai/claude-code-releases";
const PLATFORM = process.arch === "arm64" ? "win32-arm64" : "win32-x64";
const AT = `${RELEASES}/9.8.7/${PLATFORM}/claude.exe`;
const manifest = (program: object) => JSON.stringify({ platforms: { [PLATFORM]: program } });

type Answer = string | AsyncIterable<Uint8Array> | { status: number; location?: string };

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

const computer = (made = maker()) =>
  Object.assign(windowsComputer({ installs: { claude: installClaude }, get: made.get }), { made });

/** What the install answers; or what it started, when that is `program`, which it never should. */
const unlessStarted = <Answer>(pc: ReturnType<typeof computer>, program: string, answer: Answer) =>
  Promise.race([
    answer,
    pc.begun(program).then(
      ({ launch }) => ({ started: launch.command }),
      () => answer,
    ),
  ]);

describe("Claude Code's install on Windows", () => {
  it("#2109: runs the maker's program itself, once Windows' check holds it, and lets go after its start", async () => {
    const pc = computer();
    const answer = pc.install("claude");
    const check = await pc.begun(POWERSHELL);
    expect(pc.made.asked).toEqual([`${RELEASES}/latest`, `${RELEASES}/9.8.7/manifest.json`, AT]);
    expect(pc.row("claude")).toMatchObject({ installStep: "check" });
    // It runs in the install's folder, and so names the program by its file's name alone.
    const folder = check.launch.cwd!;
    const path = join(folder, "claude.exe");
    expect(dirname(folder)).toBe(join(pc.cwd, "installs"));
    expect(readFileSync(path)).toEqual(PROGRAM);
    const code = check.launch.args.at(-1)!;
    expect(code).toContain(`-ne '${SUM}'`);
    expect(code).toContain("-cne 'Anthropic, PBC'");
    // Nothing in it that a command line or the check would read another way.
    expect(code).not.toMatch(/"|installs/u);
    // Nothing starts before it says so.
    expect(pc.started.map(({ launch }) => launch.command)).toEqual([ICACLS, POWERSHELL]);
    check.print("held\r");
    const program = await pc.begun(path);
    expect(program.launch.args).toEqual(["install", "latest"]);
    expect([check.written, check.ended]).toEqual([["\n"], 0]);
    pc.there.add("claude");
    program.exit(0);
    expect(await answer).toEqual({ result: "installed" });
    expect(pc.left()).toEqual([]);
  });

  it.each([
    ["broken", "download-failed"],
    ["not-theirs", "not-genuine"],
    ["something else", "blocked-by-policy"],
    [undefined, "blocked-by-policy"],
  ] as const)("#2109: when the check says %s, the program never runs: %s", async (word, reason) => {
    const pc = computer();
    const answer = pc.install("claude");
    const check = await pc.begun(POWERSHELL);
    if (word === undefined) check.exit(1);
    else check.print(word);
    expect(await unlessStarted(pc, "claude.exe", answer)).toEqual({ result: "failed", reason });
    expect(pc.started).toHaveLength(2);
    expect(pc.left()).toEqual([]);
  });

  it("#2109: a check that never ends is ended, and the program never runs", async () => {
    const pc = computer();
    const answer = pc.install("claude");
    const check = await pc.begun(POWERSHELL);
    pc.clock.advance(CHECK_MS);
    expect(await answer).toEqual({ result: "failed", reason: "blocked-by-policy" });
    expect(check.ended).toBeGreaterThan(0);
    expect(pc.started).toHaveLength(2);
  });

  it("#2109: when the check lets go of the program before its start, that never runs", async () => {
    const pc = computer();
    const looks = Promise.withResolvers<void>();
    const answer = pc.install("claude");
    const check = await pc.begun(POWERSHELL);
    // The last look goes on meanwhile.
    pc.computer.look = looks.promise;
    check.print("held");
    check.exit(1);
    looks.resolve();
    expect(await unlessStarted(pc, "claude.exe", answer)).toEqual({
      ...{ result: "failed", reason: "cannot-start" },
    });
    expect(pc.started).toHaveLength(2);
    expect(pc.left()).toEqual([]);
  });

  it("#2109: when Windows won't start the program it checked, whoever manages the PC has to allow it", async () => {
    const pc = computer();
    const answer = pc.install("claude");
    (await pc.begun(POWERSHELL)).print("held");
    (await pc.begun("claude.exe")).refuse();
    expect(await answer).toEqual({ result: "failed", reason: "blocked-by-policy" });
    expect(pc.left()).toEqual([]);
  });

  it("#2109: its installer's failure is said, and nothing is left", async () => {
    const pc = computer();
    const answer = pc.install("claude");
    const check = await pc.begun(POWERSHELL);
    check.print("held");
    const program = await pc.begun("claude.exe");
    // Also when the program is there after all.
    pc.there.add("claude");
    program.exit(3);
    expect(await answer).toEqual({ result: "failed", reason: "installer-failed" });
    expect(pc.left()).toEqual([]);
  });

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
    expect(await unlessStarted(pc, POWERSHELL, pc.install("claude"))).toEqual({
      ...{ result: "failed", reason: "download-failed" },
    });
    expect(pc.started.map(({ launch }) => launch.command)).toEqual([ICACLS]);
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
      expect(await unlessStarted(pc, POWERSHELL, pc.install("claude"))).toEqual({
        ...{ result: "failed", reason: "download-failed" },
      });
      expect(pc.made.asked).toEqual([`${RELEASES}/latest`, ...asked]);
      expect(pc.started.map(({ launch }) => launch.command)).toEqual([ICACLS]);
      expect(pc.left()).toEqual([]);
    },
  );

  it("#2109: shows how much of the download is there, and ends one that brings nothing for a minute", async () => {
    const pc = computer(maker({ [AT]: parts(new Promise(() => {})) }));
    const answer = pc.install("claude");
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
    const answer = pc.install("claude");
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

  it.each(["download", "check"])(
    "#2109: the engine's close during the %s ends it, and nothing starts",
    async (during) => {
      const waits = during === "download" ? new Promise<void>(() => {}) : undefined;
      const pc = computer(maker({ [AT]: parts(waits) }));
      const answer = pc.install("claude");
      await vi.waitFor(() => expect(pc.row("claude").installStep).toBe(during));
      const check = during === "check" ? await pc.begun(POWERSHELL) : undefined;
      await pc.work.close();
      check?.print("held");
      expect(await answer).toEqual({ refused: "The engine is closing." });
      expect(pc.started).toHaveLength(during === "check" ? 2 : 1);
      expect(check?.ended ?? 1).toBeGreaterThan(0);
      expect(pc.left()).toEqual([]);
    },
  );
});
