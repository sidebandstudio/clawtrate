// Install: the release's package for the box's system, downloaded, checked and put in place by one
// constant script on the box.
import { boxNamed } from "./box.ts";
import { answered, callOptions, isHome, isVersion, isWhole, USER_PATTERN } from "./checks.ts";
import { readLines } from "./look.ts";
import { checkPackage } from "./package.ts";
import { INSTALL_SCRIPT, scriptCommand } from "./scripts.ts";
import type {
  EngineTarget,
  InstallResult,
  InstallStep,
  Looked,
  StopSignal,
  Transport,
} from "./transport.ts";

/** How long the install's script may take: its download has 15 minutes of it. */
export const INSTALL_TIMEOUT_MS = 20 * 60_000;

const INSTALL_STEPS: readonly InstallStep[] = [
  "root",
  "home",
  "folder",
  "busy",
  "current",
  "temp",
  "space",
  "no-hash-tool",
  "unpack",
  "contents",
  "start",
  "version",
  "move",
  "link",
  "bin-link",
  "check",
  "stopped",
];

/** A look `install`, `keepRunning` and `update` may act on: its own fields, each checked again. */
export function lookUsable(looked: Looked): boolean {
  return (
    (looked.state === "ready-to-install" || looked.state === "installed") &&
    (looked.system === "darwin" || looked.system === "linux") &&
    (looked.arch === "arm64" || looked.arch === "x64") &&
    USER_PATTERN.test(looked.user) &&
    isHome(looked.home)
  );
}

/** The arguments of the install script, each checked: version, URL, size, hash, target, home. */
export function installArgs(looked: Looked, pkg: unknown): readonly string[] | InstallResult {
  const checked = checkPackage(pkg);
  if (checked === null) return { state: "no-package" };
  if (!lookUsable(looked)) return { state: "install-failed", at: "look" };
  const target: EngineTarget = `${looked.system}-${looked.arch}`;
  const file = checked.files[target];
  if (file === undefined) return { state: "unsupported-system" };
  return [checked.version, file.url, String(file.size), file.sha256, target, looked.home];
}

export async function install(
  transport: Transport<unknown>,
  name: string,
  looked: Looked,
  pkg: unknown,
  options: { signal?: StopSignal; onCheck?: (link: string | null) => void } = {},
): Promise<InstallResult> {
  const box = boxNamed(transport, name);
  if (box === null) return { state: "bad-name" };
  const args = installArgs(looked, pkg);
  if (!Array.isArray(args)) return args as InstallResult;
  const version = args[0]!;
  // A box that says it has this version is believed only for "nothing to download".
  if (looked.engine?.version === version) return { state: "installed", version };
  const answer = await box.run(
    scriptCommand(INSTALL_SCRIPT, args),
    callOptions(INSTALL_TIMEOUT_MS, options.signal, options.onCheck),
  );
  answered(answer, options.onCheck);
  if (!isWhole(answer) || answer.code === 255) return { state: "install-failed", at: "no-answer" };
  const lines = readLines(answer.stdout);
  const result = lines?.get("result");
  if (result === "installed" && isVersion(version)) return { state: "installed", version };
  if (result === "no-download" || result === "checksum-mismatch") return { state: result };
  const at = lines?.get("at");
  if (result === "install-failed" && INSTALL_STEPS.includes(at as InstallStep)) {
    return { state: "install-failed", at: at as InstallStep };
  }
  return { state: "install-failed", at: "no-answer" };
}
