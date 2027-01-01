// Claude Code's install on Windows: the program itself, downloaded from where its maker's own script
// takes it, and its own `install`. No script of theirs runs. The checksum comes from the same place
// as the program, so it only tells a broken download. That the program is Anthropic's is Windows'
// own word: its signature must be good and name them. A PowerShell command checks both with the file
// open so that nothing can change, rename or delete it, and holds it so until it has started. If the
// hold ended before that, nothing starts.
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
import type { WindowsAttempt, WindowsInstall } from "./install-windows.ts";
import type { AwayChild } from "./setup.ts";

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
/** How long the first question may take: PowerShell's first start for a person can be half a minute. */
export const CAN_CHECK_MS = 2 * 60_000;
/** How long the check may take: it reads the whole program, and so does what looks for viruses. */
export const CHECK_MS = 3 * 60_000;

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

/** The check's word for a program it checked and holds. */
const HELD = "held";
/**
 * The words it says for a reason. Without a word, or with any other, nothing is known of the
 * program.
 */
const REFUSED = new Map([
  ["broken", "download-failed"],
  ["not-theirs", "not-genuine"],
] as const);

/**
 * The check's code, run in the install's folder: fixed text but for the checksum, with single quotes
 * only and no path in it, as a folder can have any name. An error ends it without a word. Its
 * input ends when the engine does, however that ends, and then it lets go.
 */
export const checkCode = (publisher: string, checksum: string): string =>
  [
    "$ErrorActionPreference='Stop'",
    `$file=[IO.Path]::Combine([Environment]::CurrentDirectory,'${PROGRAM}')`,
    "$open=[IO.File]::Open($file,'Open','Read','Read')",
    "$sum=[BitConverter]::ToString([Security.Cryptography.SHA256CryptoServiceProvider]::new().ComputeHash($open)).Replace('-','')",
    `if ($sum -ne '${checksum}') {'broken'; exit}`,
    "$signed=Get-AuthenticodeSignature -LiteralPath $file",
    `if ($signed.Status -ne 'Valid' -or [string]::CompareOrdinal($signed.SignerCertificate.GetNameInfo('SimpleName',$false),'${publisher}') -ne 0) {'not-theirs'; exit}`,
    `'${HELD}'`,
    "[void][Console]::In.ReadLine()",
  ].join("\n");

/**
 * Asked before the download: whether that check can be made here at all. A policy that limits
 * PowerShell's language leaves it nothing to check with.
 */
const CAN_CHECK = [
  "$ErrorActionPreference='Stop'",
  "if ($ExecutionContext.SessionState.LanguageMode -ne 'FullLanguage') {'limited'; exit}",
  "$null=Get-Command Get-AuthenticodeSignature",
  "'can'",
].join("\n");

/**
 * Starts PowerShell with `code`, in the install's folder: the first line it says within `ms`, and
 * none when Windows won't start it.
 */
async function ask(at: WindowsAttempt, code: string, ms: number) {
  const until = at.now() + ms;
  const launch = {
    command: at.windows.powershell,
    args: ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", code],
  };
  let program: AwayChild;
  try {
    program = at.talk(launch, (line) => line.trim() || undefined);
  } catch (error) {
    if (isFull(error) || at.over.aborted) throw error;
    return {};
  }
  let cancel = (): void => {};
  // Settled before the program is told to end: what it says after that counts for nothing.
  const over = new Promise<undefined>((resolve) => {
    const end = (): void => resolve(undefined);
    at.over.addEventListener("abort", end, { once: true });
    cancel = at.after(ms, () => {
      end();
      void program.end().catch(() => {});
    });
  });
  const said = await Promise.race([over, program.address]);
  cancel();
  // Its time counts by the clock too, as the timer can come late.
  return { said: at.now() < until ? said : undefined, program };
}

/** Its install, of a program `publisher` signed: only the tests name another. */
export const claudeInstall = (publisher: string): WindowsInstall => ({
  files: [PROGRAM],
  async prepare(at) {
    const first = await ask(at, CAN_CHECK, CAN_CHECK_MS);
    if (first.said !== "can")
      return first.said === "limited" ? "blocked-by-policy" : "could-not-check";
    const path = join(at.folder, PROGRAM);
    let program: Program;
    try {
      program = await newest(at);
      await download(at, program, path);
    } catch (error) {
      if (isFull(error)) throw error;
      return "download-failed";
    }
    at.step("check");
    const { said, program: check } = await ask(
      at,
      checkCode(publisher, program.checksum),
      CHECK_MS,
    );
    if (said !== HELD) return REFUSED.get(said as "broken") ?? "could-not-check";
    return {
      launch: { command: path, args: ["install", "latest"] },
      failed: ({ code: ended }) => (ended === 0 ? undefined : "installer-failed"),
      isHeld: () => check?.isRunning?.() === true,
      // Node doesn't say whether a policy keeps it from starting or something else does.
      notStarted: "could-not-check",
      release: () => void check?.write("\n"),
    };
  },
});

export const installClaude = claudeInstall(PUBLISHER);
