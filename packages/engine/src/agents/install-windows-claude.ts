// Claude Code's install on Windows: the program itself, downloaded from where its maker's own script
// takes it, and its own `install`. No script of theirs runs. The checksum comes from the same place
// as the program, so it only tells a broken download. That the program is Anthropic's is Windows'
// own word: its signature must be good and name them. A PowerShell command checks both with the file
// open so that nothing can change, rename or delete it, and holds it so until it has started. If the
// hold ended before that, nothing starts.
import { open } from "node:fs/promises";
import { join } from "node:path";
import { fetchInstaller, httpsGet, INSTALLER_FETCH_MS, INSTALLERS } from "./install.ts";
import type { WindowsAttempt, WindowsInstall } from "./install-windows.ts";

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
/** How long the check may take: it reads the whole program, and so does what looks for viruses. */
export const CHECK_MS = 3 * 60_000;

interface Program {
  readonly url: URL;
  readonly checksum: string;
  readonly size: number;
}

/** The newest version's program for this PC, from its maker's two small files; a throw for any else. */
async function newest(at: WindowsAttempt): Promise<Program> {
  const text = async (path: string): Promise<string> => {
    const spec = { ...INSTALLERS.claude!, url: `${VERSIONS}/${path}`, hosts: [HOST] };
    const bytes = await fetchInstaller(spec, at.after, at.get, INSTALLER_FETCH_MS, at.closing);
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
  const signal = AbortSignal.any([ended.signal, at.closing]);
  const over = new Promise<never>((_, reject) =>
    signal.addEventListener("abort", () => reject(new Error("the download ended")), { once: true }),
  );
  over.catch(() => {});
  const cancel = at.after(DOWNLOAD_LIMIT_MS, () => ended.abort());
  /** What `next` brings, unless it takes too long. */
  const soon = async <Value>(next: Promise<Value>): Promise<Value> => {
    const stop = at.after(DOWNLOAD_STALL_MS, () => ended.abort());
    try {
      return await Promise.race([next, over]);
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
  } finally {
    cancel();
    ended.abort();
  }
}

/** The check's word for a program it checked and holds. */
const HELD = "held";
/**
 * The words it says for a reason. Without a word, or with any other, nothing is known of the
 * program: this PC didn't let it be checked, and whoever manages the PC has to allow that.
 */
const REFUSED = new Map([
  ["broken", "download-failed"],
  ["not-theirs", "not-genuine"],
] as const);

/**
 * The check's code, run in the install's folder: fixed text but for the checksum, with single quotes
 * only and no path in it, as a folder can have any name. An error ends it without a word, and so does
 * a policy that limits PowerShell's language, as that leaves it nothing to check with. Its input ends
 * when the engine does, however that ends, and then it lets go.
 */
export const checkCode = (publisher: string, checksum: string): string =>
  [
    "$ErrorActionPreference='Stop'",
    "if ($ExecutionContext.SessionState.LanguageMode -ne 'FullLanguage') {exit}",
    `$file=[IO.Path]::Combine([Environment]::CurrentDirectory,'${PROGRAM}')`,
    "$open=[IO.File]::Open($file,'Open','Read','Read')",
    "$sum=[BitConverter]::ToString([Security.Cryptography.SHA256CryptoServiceProvider]::new().ComputeHash($open)).Replace('-','')",
    `if ($sum -ne '${checksum}') {'broken'; exit}`,
    "$signed=Get-AuthenticodeSignature -LiteralPath $file",
    `if ($signed.Status -ne 'Valid' -or $signed.SignerCertificate.GetNameInfo('SimpleName',$false) -cne '${publisher}') {'not-theirs'; exit}`,
    `'${HELD}'`,
    "[void][Console]::In.ReadLine()",
  ].join("\n");

/** Its install, of a program `publisher` signed: only the tests name another. */
export const claudeInstall = (publisher: string): WindowsInstall => ({
  files: [PROGRAM],
  async prepare(at) {
    const path = join(at.folder, PROGRAM);
    let program: Program;
    try {
      program = await newest(at);
      await download(at, program, path);
    } catch {
      return "download-failed";
    }
    at.step("check");
    const code = checkCode(publisher, program.checksum);
    const check = at.talk(
      {
        command: at.windows.powershell,
        args: ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", code],
      },
      (line) => line.trim() || undefined,
    );
    let holds = true;
    void check.exited.then(() => (holds = false));
    const cancel = at.after(CHECK_MS, () => void check.end());
    const said = await check.address;
    cancel();
    if (said !== HELD) return REFUSED.get(said as "broken") ?? "blocked-by-policy";
    return {
      launch: { command: path, args: ["install", "latest"] },
      failed: ({ code: ended }) => (ended === 0 ? undefined : "installer-failed"),
      isHeld: () => holds,
      // It was just checked, so what keeps it from starting is this PC.
      notStarted: "blocked-by-policy",
      release: () => void check.write("\n"),
    };
  },
});

export const installClaude = claudeInstall(PUBLISHER);
