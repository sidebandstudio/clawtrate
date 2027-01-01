// Claude Code's install on Windows: the program itself, downloaded from where its maker's own script
// takes it, and its own `install`. No script of theirs runs. The checksum comes from the same place
// as the program, so it only tells a broken download. That the program is Anthropic's is Windows'
// own word: its signature must be good and name them, and none of its certificates withdrawn. One
// PowerShell, in the install's job (`makeJob`), opens the program so that nothing can change, rename or
// delete it, checks it all, and runs it with the file still open. So what runs is what was checked:
// where that PowerShell ends before the start, nothing starts.
import { open } from "node:fs/promises";
import { join } from "node:path";
import { isFull } from "../record-copy.ts";
import {
  fetchInstaller,
  httpsGet,
  INSTALLER_FETCH_MS,
  INSTALLERS,
  type InstallerGet,
} from "./install.ts";
import {
  callsOf,
  CHECK_ENDS,
  FINISHED,
  inJob,
  JOB_CALLS,
  makeJob,
  NOT_CHECKED,
  NOT_HELD,
  OWN,
  POWERSHELL_ARGS,
  quoted,
  SETTLES,
  signedBy,
  WITHDRAWN_CALLS,
} from "./install-windows-check.ts";
import type { InstallReason, WindowsAttempt, WindowsInstall } from "./install-windows.ts";

/** The host its maker's script downloads from, and the folder of its versions there. */
const HOST = "downloads.claude.ai";
const VERSIONS = `https://${HOST}/claude-code-releases`;
/** What the program is called there and in the install's folder. */
const PROGRAM = "claude.exe";
/** Whom Windows must name as the program's signer. */
export const PUBLISHER = "Anthropic, PBC";

const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const CHECKSUM = /^[0-9a-f]{64}$/;
/** More than twice what the program is now. */
const MAX_BYTES = 1024 ** 3;
/** How long the download may bring nothing, and how long it may take in all. */
export const DOWNLOAD_STALL_MS = 60_000;
export const DOWNLOAD_LIMIT_MS = 60 * 60_000;

interface Program {
  readonly url: URL;
  readonly checksum: string;
  readonly size: number;
}

/** Throws once `limit` is there by the clock, also when the timer that says so comes late. */
function inTime(at: WindowsAttempt, limit: number): void {
  if (at.now() >= limit) throw new Error("it took too long");
}

/** The newest version's program for this PC, from its maker's two small files; a throw for any else. */
async function newest(at: WindowsAttempt): Promise<Program> {
  const text = async (path: string): Promise<string> => {
    const spec = { ...INSTALLERS.claude!, url: `${VERSIONS}/${path}`, hosts: [HOST] };
    const limit = at.now() + INSTALLER_FETCH_MS;
    // Asked for each address, those of a redirect too.
    const get: InstallerGet = (url, signal) => {
      inTime(at, limit);
      return (at.get ?? httpsGet)(url, signal);
    };
    const bytes = await fetchInstaller(spec, at.after, get, INSTALLER_FETCH_MS, at.over);
    inTime(at, limit);
    return new TextDecoder().decode(bytes);
  };
  const version = (await text("latest")).trim();
  if (!VERSION.test(version)) throw new Error("not a version");
  const platform = at.windows.env.PROCESSOR_ARCHITECTURE === "ARM64" ? "win32-arm64" : "win32-x64";
  const { platforms } = JSON.parse(await text(`${version}/manifest.json`)) as {
    platforms?: Record<string, { checksum?: unknown; size?: unknown }>;
  };
  const { checksum, size } = platforms?.[platform] ?? {};
  if (typeof checksum !== "string" || !CHECKSUM.test(checksum)) throw new Error("no checksum");
  if (!Number.isInteger(size) || (size as number) < 1 || (size as number) > MAX_BYTES)
    throw new Error("no size");
  const url = new URL(`${VERSIONS}/${version}/${platform}/${PROGRAM}`);
  return { url, checksum, size: size as number };
}

/** The program, written whole to a new file at `path`, or a throw. No redirect is followed. */
async function download(at: WindowsAttempt, { url, size }: Program, path: string): Promise<void> {
  const ended = new AbortController();
  const signal = AbortSignal.any([ended.signal, at.over]);
  const over = new Promise<never>((_, reject) =>
    signal.addEventListener("abort", () => reject(new Error("the download ended")), { once: true }),
  );
  over.catch(() => {});
  const cancel = at.after(DOWNLOAD_LIMIT_MS, () => ended.abort());
  const until = at.now() + DOWNLOAD_LIMIT_MS;
  /** What `next` brings, unless it takes too long. */
  const soon = async <Value>(next: Promise<Value>): Promise<Value> => {
    const limit = Math.min(until, at.now() + DOWNLOAD_STALL_MS);
    const stop = at.after(DOWNLOAD_STALL_MS, () => ended.abort());
    try {
      const brought = await Promise.race([next, over]);
      inTime(at, limit);
      return brought;
    } finally {
      stop();
    }
  };
  try {
    signal.throwIfAborted();
    const answer = await soon((at.get ?? httpsGet)(url, signal));
    try {
      if (answer.status !== 200) throw new Error(`it answered ${answer.status}`);
      const file = await open(path, "wx");
      try {
        const parts = answer.body[Symbol.asyncIterator]();
        let had = 0;
        for (;;) {
          const part = await soon(parts.next());
          if (part.done === true) break;
          had += part.value.byteLength;
          if (had > size) throw new Error("it is larger than its maker says");
          await file.writeFile(part.value);
          at.step("download", `${Math.floor((had / size) * 100)}%`);
        }
        if (had !== size) throw new Error("it was cut off");
      } finally {
        await file.close();
      }
    } finally {
      answer.close();
    }
    // The file's own end can take long too.
    signal.throwIfAborted();
    inTime(at, until);
  } finally {
    cancel();
    ended.abort();
  }
}

/** The program isn't what its maker's list says, and Windows wouldn't start it. */
const BROKEN = OWN + 80;
const NOT_STARTED = OWN + 86;
const ENDS: Readonly<Record<number, InstallReason | undefined>> = {
  ...CHECK_ENDS,
  [FINISHED]: undefined,
  [BROKEN]: "download-failed",
  // PowerShell doesn't say whether a policy keeps it from starting or something else does.
  [NOT_STARTED]: "could-not-check",
};

/**
 * The code that checks the program at `path` and runs it in the job `job`: fixed but for those, the
 * checksum and the publisher, with single quotes only. Whether the program leaves another running on
 * purpose isn't known, so what it leaves gets a moment to end.
 */
const installCode = (
  path: string,
  checksum: string,
  publisher: string,
  job: string,
  checked: string,
): string =>
  [
    "$ErrorActionPreference='Stop'",
    `try {${callsOf(...JOB_CALLS, ...WITHDRAWN_CALLS).join("\n")}} catch {exit ${NOT_HELD}}`,
    ...inJob(job),
    "try {",
    `$path=${quoted(path)}`,
    // Open until this PowerShell ends.
    "$open=[IO.File]::Open($path,'Open','Read','Read')",
    "$sum=[BitConverter]::ToString([Security.Cryptography.SHA256CryptoServiceProvider]::new().ComputeHash($open)).Replace('-','')",
    `if ($sum -ne '${checksum}') {exit ${BROKEN}}`,
    `} catch {exit ${NOT_CHECKED}}`,
    ...signedBy(publisher, checked),
    `try {& $path install latest} catch {exit ${NOT_STARTED}}`,
    "$ended=$LASTEXITCODE",
    `try {${SETTLES.join("\n")}} catch {}`,
    "$open.Close()",
    `if ($ended -eq 0) {exit ${FINISHED}}`,
    "exit 1",
  ].join("\n");

/** Its install, of a program `publisher` signed: only the tests name another. */
export const claudeInstall = (publisher: string): WindowsInstall => ({
  files: [PROGRAM],
  async prepare(at) {
    const job = await makeJob(at);
    if (typeof job === "string") return job;
    const path = join(at.folder, PROGRAM);
    let program: Program;
    try {
      program = await newest(at);
      await download(at, program, path);
    } catch (error) {
      if (isFull(error)) throw error;
      return "download-failed";
    }
    return {
      launch: {
        command: at.windows.powershell,
        args: [
          ...POWERSHELL_ARGS,
          installCode(path, program.checksum, publisher, job.name, at.checked),
        ],
      },
      job,
      failed: ({ code }) => (code !== null && code in ENDS ? ENDS[code] : "installer-failed"),
      // Node doesn't say why PowerShell didn't start either.
      notStarted: "could-not-check",
    };
  },
});

export const installClaude = claudeInstall(PUBLISHER);
