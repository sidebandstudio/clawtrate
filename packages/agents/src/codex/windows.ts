// Finding Codex on Windows, so that it is started directly, never through cmd.exe and never from
// the current folder or a bot's.
import { win32 } from "node:path";
import {
  endsWith,
  isInside,
  isProgramImage,
  isQualified,
  launchedFile,
  windowsPathFolders,
  type WindowsFiles,
} from "../find.ts";

/** Codex as a start takes it: its program, and what its own launcher would have said of it. */
export interface CodexProgram {
  readonly path: string;
  /**
   * When npm's or pnpm's `codex.cmd` led to the program: the real folder of Codex's own package,
   * and which of them installed it. Codex's launcher passes both on (`codexStartEnv`).
   */
  readonly managed?: { readonly root: string; readonly by: "npm" | "pnpm" };
}

/** The target Codex's package has a Windows program for, by Node's name for the processor. */
const WINDOWS_TARGETS: Readonly<Record<string, string>> = {
  x64: "x86_64-pc-windows-msvc",
  arm64: "aarch64-pc-windows-msvc",
};

/** Codex's launcher below `node_modules`, the Node script npm's and pnpm's `codex.cmd` start. */
const CODEX_SCRIPT = ["node_modules", "@openai", "codex", "bin", "codex.js"];

/**
 * The program Codex's launcher (`bin/codex.js` of `@openai/codex`, as 0.180.0 has it) would start
 * on a `arch` Windows computer, found as it finds it: in the platform package `@openai/codex-win32-
 * <arch>` of its package's own `node_modules`, else in the one beside its package, else in its
 * package's own `vendor` folder when neither package is there. That launcher looks further up its
 * folders too; this look never does. The program is at `vendor\<target>\bin\codex.exe` in the
 * package it is in, where the file system resolves it through any link or junction; inside the
 * launcher's `fences`; and starts as a Windows program does. Undefined otherwise.
 */
async function launchedCodex(
  launcher: string,
  arch: string,
  files: WindowsFiles,
): Promise<CodexProgram | undefined> {
  const target = WINDOWS_TARGETS[arch];
  if (target === undefined) return undefined;
  const script = await launchedFile(launcher, "script", files);
  if (script === undefined || !endsWith(script.real, CODEX_SCRIPT)) return undefined;
  const root = win32.dirname(win32.dirname(script.real));
  const platform = `codex-win32-${arch}`;
  let own: string | undefined;
  for (const folder of [
    win32.join(root, "node_modules", "@openai", platform),
    win32.join(win32.dirname(root), platform),
  ]) {
    if (await files.isFile(win32.join(folder, "package.json"))) {
      own = folder;
      break;
    }
  }
  const inPackage = ["vendor", target, "bin", "codex.exe"];
  const packageFolder = await files.real(own ?? root);
  const real = await files.real(win32.join(own ?? root, ...inPackage));
  if (
    packageFolder === undefined ||
    real === undefined ||
    real.toLowerCase() !== win32.join(packageFolder, ...inPackage).toLowerCase() ||
    !script.fences.some((fence) => isInside(fence, real)) ||
    !(await files.isFile(real)) ||
    !(await isProgramImage(real, files))
  )
    return undefined;
  return { path: real, managed: { root, by: script.by } };
}

/**
 * The Codex Windows would start, looked for with no shell. `codexPath`, when it names its drive or
 * share and is a file named `….exe`. Otherwise on each folder of the PATH that names its drive or share
 * (`windowsPathFolders`), in order, `codex.exe` as it is, then `codex.cmd` when it is npm's or
 * pnpm's launcher of Codex's own package, the program that leads to (`launchedCodex`). A launcher
 * that leads nowhere it should is passed over for the next. Never a folder relative to the current
 * one, so never a bot's folder; and never `codex.bat`, `codex.com` or another `PATHEXT` name. Once
 * `signal` aborts, no further folder is read.
 */
export async function codexOnWindows(
  env: Readonly<Record<string, string>>,
  codexPath: string | undefined,
  arch: string,
  files: WindowsFiles,
  signal?: AbortSignal,
): Promise<CodexProgram | undefined> {
  if (codexPath !== undefined)
    return isQualified(codexPath) && /\.exe$/iu.test(codexPath) && (await files.isFile(codexPath))
      ? { path: codexPath }
      : undefined;
  for (const folder of windowsPathFolders(env)) {
    signal?.throwIfAborted();
    const direct = win32.join(folder, "codex.exe");
    if (await files.isFile(direct)) return { path: direct };
    const launcher = win32.join(folder, "codex.cmd");
    const found = (await files.isFile(launcher))
      ? await launchedCodex(launcher, arch, files)
      : undefined;
    if (found !== undefined) return found;
  }
  return undefined;
}
