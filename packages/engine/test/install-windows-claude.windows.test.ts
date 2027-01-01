// Claude Code's install on a real Windows PC, in its own Windows PowerShell, with nothing of its
// maker's: nothing is fetched, and Node, which its own maker signed, stands in for the program. In
// a profile that no PowerShell ran in before, one can take half a minute on a hosted runner, so the
// cases run side by side, each with a profile of its own. Such a runner has administrator rights,
// which an install isn't given, so there the one line that refuses them is left out of all but its
// own case.
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import type { InstallerGet } from "../src/agents/install.ts";
import { claudeInstall, PUBLISHER } from "../src/agents/install-windows-claude.ts";
import { isJobGone, JOB_EMPTY, makeJob } from "../src/agents/install-windows-check.ts";
import { madeNotes } from "../src/agents/install-left.ts";
import {
  installOnWindows,
  windowsPlaces,
  type WindowsInstall,
  type WindowsLaunch,
} from "../src/agents/install-windows.ts";
import { spawnAwayProgram, spawnSetUpProgram, type AwayChild } from "../src/agents/setup.ts";

const SLOW = 300_000;
/** How long an installer may run here: a number that no other limit has. */
const LIMIT = SLOW - 1;
/** Who signed Node. */
const SIGNER = "OpenJS Foundation";

/** The file's own folder, with the profiles in it: a case that ends takes no other's with it. */
let root = "";
let node: Buffer;

/** What the maker's addresses answer when `program` is the newest, with `checksum` in its list. */
const maker =
  (program: Buffer, checksum: string): InstallerGet =>
  async (url) => {
    const listed = { checksum, size: program.length };
    const body = url.href.endsWith("/latest")
      ? Buffer.from("1.2.3")
      : url.href.endsWith("/manifest.json")
        ? Buffer.from(JSON.stringify({ platforms: { "win32-x64": listed, "win32-arm64": listed } }))
        : program;
    return {
      status: 200,
      location: null,
      body: (async function* () {
        yield body;
      })(),
      close: () => {},
    };
  };

/** Whether the tests run with administrator rights, as a hosted runner's do: at the high level. */
const asAdministrator = () =>
  /S-1-16-(?:12288|16384)\b/u.test(
    spawnSync(
      join(process.env.SystemRoot!, "System32", "whoami.exe"),
      ["/groups", "/fo", "csv", "/nh"],
      { encoding: "utf8" },
    ).stdout,
  );

/** `install` where each text PowerShell is given is `changed` first. */
const withText = (install: WindowsInstall, changed: (text: string) => string): WindowsInstall => ({
  ...install,
  async prepare(at) {
    const given = ({ command, args }: WindowsLaunch) => ({
      ...{ command, args: [...args.slice(0, -1), changed(args.at(-1)!)] },
    });
    const ready = await install.prepare({
      ...at,
      talk: (launch, pick) => at.talk(given(launch), pick),
    });
    return typeof ready === "string" ? ready : { ...ready, launch: given(ready.launch) };
  },
});
/**
 * Claude Code's install of a program `publisher` signed, for an administrator too. Windows isn't asked
 * whether the certificate was withdrawn, as that goes over the network: it's `withdrawn`'s to say.
 */
const installOf = (publisher: string, withdrawn = "good") =>
  withText(claudeInstall(publisher), (text) => {
    const asked = text.replace("$asks={param($k,$path)", `$&\nreturn '${withdrawn}'`);
    return asAdministrator()
      ? asked.replace(/^if \(\[Security\.Principal\.WindowsPrincipal\].*\n/mu, "")
      : asked;
  });

const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const sum = (program: Buffer) => createHash("sha256").update(program).digest("hex");

/**
 * The whole install in a new profile, of `program`. Node runs the profile's `install.js` as
 * `claude.exe install`: it says what it was started with, and whether its own file can be changed.
 */
async function installed({
  install,
  program = node,
  checksum = sum(program),
  outlasts,
}: {
  install: WindowsInstall;
  program?: Buffer;
  checksum?: string;
  /**
   * The program starts another, which goes on for ten minutes: the program itself ends, or goes on too
   * until the time limit, the engine's close or the end of what holds its job, which comes once both
   * run.
   */
  outlasts?: "its own end" | "the time limit" | "the engine's close" | "its job's holder";
}) {
  const home = realpathSync.native(mkdtempSync(join(root, "o'brien-")));
  const local = join(home, "AppData", "Local");
  mkdirSync(join(local, "Temp"), { recursive: true });
  const windows = windowsPlaces(
    { SYSTEMROOT: process.env.SystemRoot!, USERPROFILE: home, LOCALAPPDATA: local },
    home,
    existsSync,
  )!;
  const ran = join(home, "ran.json");
  const pids = join(home, "pids.txt");
  /** Calls `fn` once both programs run. */
  const onceBoth = (fn: () => void) => {
    const timer = setInterval(() => {
      if (!existsSync(pids)) return;
      clearInterval(timer);
      fn();
    }, 50);
    return () => clearInterval(timer);
  };
  let holder: AwayChild | undefined;
  const over = Promise.withResolvers<void>();
  const closing = new AbortController();
  if (outlasts === "the engine's close") onceBoth(() => closing.abort());
  // The installer runs in the home folder, where `install` is this file to Node.
  writeFileSync(
    join(home, "install.js"),
    `const fs = require("node:fs");
    let change = "changed";
    try { fs.closeSync(fs.openSync(process.execPath, "r+")); } catch (error) { change = error.code; }
    fs.writeFileSync(${JSON.stringify(ran)}, JSON.stringify({ args: process.argv.slice(2), change }));
    if (${outlasts !== undefined}) {
      const options = { detached: true, stdio: "ignore", windowsHide: true };
      const code = "setTimeout(() => {}, 600000)";
      const other = require("node:child_process").spawn(process.execPath, ["-e", code], options);
      other.unref();
      fs.writeFileSync(${JSON.stringify(`${pids}.new`)}, process.pid + " " + other.pid);
      fs.renameSync(${JSON.stringify(`${pids}.new`)}, ${JSON.stringify(pids)});
      if (${outlasts !== "its own end"}) setTimeout(() => {}, 600000);
    }`,
  );
  let fetched = false;
  const get: InstallerGet = (url, signal) => {
    fetched = true;
    return maker(program, checksum)(url, signal);
  };
  const result = await installOnWindows({
    ...{ agent: "claude", windows, home, install, get, notes: madeNotes(join(home, "left")) },
    start: (launch) => spawnSetUpProgram(launch),
    startTalk(launch, pick) {
      const helper = spawnAwayProgram(launch, pick);
      // The first of them holds the job.
      if (holder === undefined && outlasts === "its job's holder")
        onceBoth(() => void helper.end());
      holder ??= helper;
      return helper;
    },
    after(ms, fn) {
      if (ms === LIMIT && outlasts === "the time limit") return onceBoth(fn);
      const timer = setTimeout(fn, ms);
      return () => clearTimeout(timer);
    },
    closing: closing.signal,
    now: Date.now,
    step: () => {},
    pathLeft: () => {},
    isThere: async () => false,
    stopped: () => false,
    began: () => {},
    ended: () => {},
    endedLate: over.resolve,
    owns: () => {},
    limitMs: LIMIT,
  });
  // At once: none of them may still be there as the answer comes.
  const alive = existsSync(pids)
    ? readFileSync(pids, "utf8").split(" ").map(Number).filter(isAlive)
    : undefined;
  return {
    result,
    ran: existsSync(ran) ? (JSON.parse(readFileSync(ran, "utf8")) as unknown) : undefined,
    fetched,
    ...(alive && {
      alive,
      later: () => alive.filter(isAlive),
      /** What is left once Windows has said that the job is gone. */
      async cleared() {
        await over.promise;
        return readdirSync(join(local, "Temp"));
      },
    }),
    left: readdirSync(join(local, "Temp")),
  };
}

const TOGETHER = { concurrent: true };
describe.runIf(process.platform === "win32")(
  "Claude Code's install on real Windows",
  TOGETHER,
  () => {
    beforeAll(() => {
      root = realpathSync.native(tempDir("install-claude-"));
      node = readFileSync(process.execPath);
    });

    it(
      "#2109: runs the very file it checked: nothing can change, move or delete it or its folder from the check to its start, nor change it while it runs",
      async () => {
        const tried = join(root, "tried.txt");
        // From before the check and right before the start, each as another program would.
        const tries = (when: string) => `
foreach ($do in {[IO.File]::WriteAllText($path,'another program')},{[IO.File]::Move($path,$path+'.old')},{[IO.File]::Delete($path)},{$of=[IO.Path]::GetDirectoryName($path); [IO.Directory]::Move($of,$of+'.old')}) {
  $how=try {& $do; 'done'} catch {'refused'}
  [IO.File]::AppendAllText('${tried.replaceAll("'", "''")}','${when} '+$how+'|')
}`;
        const got = await installed({
          install: withText(installOf(SIGNER), (text) =>
            text
              .replace(/^\$open=.*$/mu, (line) => line + tries("opened"))
              .replace("\ntry {& $path", (line) => tries("checked") + line),
          ),
        });
        expect(readFileSync(tried, "utf8")).toBe(
          "opened refused|".repeat(4) + "checked refused|".repeat(4),
        );
        expect(got).toEqual({
          result: "ran",
          ran: { args: ["latest"], change: expect.stringMatching(/^E(?:BUSY|PERM|ACCES)$/u) },
          fetched: true,
          left: [],
        });
      },
      SLOW,
    );

    it(
      "#2109: a person with administrator rights gets no install, and nothing is fetched",
      async () => {
        const admin = asAdministrator();
        expect(await installed({ install: claudeInstall(SIGNER) })).toMatchObject({
          ...{ result: admin ? "as-administrator" : "ran", fetched: !admin, left: [] },
        });
      },
      SLOW,
    );

    it.each([
      ["its own end", "ran"],
      ["the time limit", "too-long"],
      ["the engine's close", "cannot-start"],
    ] as const)(
      "#2109: a program that the installer started goes on after %s, and the answer, the folder and the lock wait until Windows counts neither: %s",
      async (outlasts, result) => {
        const got = await installed({ install: installOf(SIGNER), outlasts });
        expect(got).toMatchObject({ result, ran: { args: ["latest"] }, alive: [], left: [] });
      },
      SLOW,
    );

    it(
      "#2109: when what holds the job dies, Windows ends all that is in it, and as nobody counted, the folder stays until Windows has the job no more",
      async () => {
        const got = await installed({ install: installOf(SIGNER), outlasts: "its job's holder" });
        expect(got).toMatchObject({ result: "timed-out", left: [expect.any(String)] });
        await vi.waitFor(() => expect(got.later!()).toEqual([]), { timeout: 30_000 });
        expect(await got.cleared!()).toEqual([]);
      },
      SLOW,
    );

    it(
      "#2109: a job that is there already is refused, and one that the installer can't join gets nothing started; what the PowerShell that holds one takes of memory",
      async ({ annotate }) => {
        const home = realpathSync.native(mkdtempSync(join(root, "job-")));
        const [local, memory] = [join(home, "AppData", "Local"), join(home, "memory.txt")];
        mkdirSync(join(local, "Temp"), { recursive: true });
        const windows = windowsPlaces(
          { SYSTEMROOT: process.env.SystemRoot!, USERPROFILE: home, LOCALAPPDATA: local },
          home,
          existsSync,
        )!;
        const name = randomBytes(16).toString("hex").toUpperCase();
        const own = "[BitConverter]::ToString($random).Replace('-','')";
        const asker: Parameters<typeof makeJob>[0] = {
          ...{
            windows,
            now: Date.now,
            after: () => () => {},
            over: new AbortController().signal,
          },
          talk({ command, args }, pick) {
            const text = args.at(-1)!;
            const changed = text
              .replace(own, `'${name}'`)
              .replace(/^if \(\[Security\.Principal\.WindowsPrincipal\].*\n/mu, "")
              .replace(
                "\n[void][Console]::In.ReadLine()",
                `\n$me=[Diagnostics.Process]::GetCurrentProcess(); [IO.File]::WriteAllText('${memory}','private '+[Math]::Round($me.PrivateMemorySize64/1MB)+' MB, working set '+[Math]::Round($me.WorkingSet64/1MB)+' MB')$&`,
              );
            const env = { ...windows.env };
            return spawnAwayProgram(
              { command, args: [...args.slice(0, -1), changed], env, cwd: home },
              pick,
            );
          },
        };
        const make = () => makeJob(asker);
        const job = await make();
        if (typeof job === "string") throw new Error(job);
        expect(job.name).toBe(`Local\\Clawtrate-${name}`);
        expect(await make()).toBe("cannot-start");
        const gone = () => isJobGone(asker, job.name, 5_000);
        expect(await gone()).toBe(false);
        await vi.waitFor(() => expect(existsSync(memory)).toBe(true), { timeout: 30_000 });
        job.holder.write("\n");
        expect((await job.holder.exited).code).toBe(JOB_EMPTY);
        expect(await gone()).toBe(true);
        await annotate(readFileSync(memory, "utf8"));
        // One that is gone by then, as when what held it died.
        const died = withText(installOf(SIGNER), (text) =>
          text.replace("'can '+$name", `'can Local\\Clawtrate-${name}'`),
        );
        expect(await installed({ install: died })).toMatchObject({
          ...{ result: "cannot-start", ran: undefined, left: [] },
        });
      },
      SLOW,
    );

    /** Node with one byte of its code another: its signature is there, and no longer good. */
    const altered = () => {
      const other = Buffer.from(node);
      const at = Math.floor(other.length / 2);
      other[at] = other[at]! ^ 0xff;
      return other;
    };
    it.each<[string, string, () => Parameters<typeof installed>[0]]>([
      ["another maker signed", "not-genuine", () => ({ install: installOf(PUBLISHER) })],
      [
        "was changed after it was signed",
        "not-genuine",
        () => ({ install: installOf(SIGNER), program: altered() }),
      ],
      [
        "isn't what its maker's list says",
        "download-failed",
        () => ({ install: installOf(SIGNER), checksum: "0".repeat(64) }),
      ],
      [
        "was signed with a certificate that was withdrawn",
        "not-genuine",
        () => ({ install: installOf(SIGNER, "withdrawn") }),
      ],
      [
        "has a certificate that couldn't be looked up",
        "check-too-long",
        () => ({ install: installOf(SIGNER, "unknown") }),
      ],
      [
        "has a signature that Windows doesn't trust after all",
        "could-not-check",
        () => ({ install: installOf(SIGNER, "other") }),
      ],
      [
        "nobody says was checked, as what checks it dies right before",
        "could-not-check",
        () => ({
          install: withText(installOf(SIGNER), (text) =>
            text.replace(
              "\ntry {[IO.File]::WriteAllText(",
              (next) => `\n[Diagnostics.Process]::GetCurrentProcess().Kill()${next}`,
            ),
          ),
        }),
      ],
      [
        "can't be checked, as a policy limits PowerShell's language",
        "blocked-by-policy",
        () => ({ install: limited() }),
      ],
    ])(
      "#2109: a program that %s never runs, and nothing is left: %s",
      async (_, result, given) => {
        expect(await installed(given())).toEqual({
          ...{ result, ran: undefined, left: [] },
          // Asked first, it says that a policy leaves it nothing to check with.
          fetched: result !== "blocked-by-policy",
        });
      },
      SLOW,
    );
  },
);

/** The install where PowerShell has only the language that such a policy leaves it. */
const limited = () =>
  withText(
    installOf(SIGNER),
    (text) => `$ExecutionContext.SessionState.LanguageMode='ConstrainedLanguage'\n${text}`,
  );
