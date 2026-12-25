import { execFileSync, spawnSync } from "node:child_process";
import {
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { requireOrdinaryBuild } from "../../../packages/engine/scripts/computer-build.ts";
import { FILE_KEYS, type FileKey } from "../src/main/update/feed.ts";
import { parseVersion } from "../src/main/update/version.ts";
import { artifactName, sha512Base64 } from "./feed.ts";
import { releaseDate } from "./update-defines.ts";
import { requireUnsignedEnvironment } from "./unsigned-environment.ts";
import { signingPlan } from "./signing.ts";
import { buildTrack, compiledAddresses } from "./candidate-addresses.ts";
import { takeConnections } from "./connections.ts";
import { packageOutput } from "./output.ts";
import { freshReservation } from "./reservation.ts";

const app = fileURLToPath(new URL("../", import.meta.url));
/** build.ts's line for `key`'s app, under the output's label (output.ts). */
export function macReadback(log: string, key: FileKey, label = "dist") {
  const prefix =
    `Signature of ${label}/` + (key === "mac-arm64" ? "mac-arm64" : "mac") + "/Clawtrate.app: ";
  const lines = log.split(/\r?\n/).filter((line) => line.startsWith(prefix));
  if (lines.length !== 1) return "unknown";
  if (lines[0] === prefix + "ad hoc.") return "ad hoc";
  if (lines[0] === prefix + "none.") return "none";
  if (lines[0] === prefix + "certificate.") return "certificate";
  return "unknown";
}

function build(dir: string, version: string) {
  // Only packaging for the Mac is handed the sign-in settings: nothing compiles them on Windows.
  const given = takeConnections(process.env);
  const parsed = parseVersion(version);
  if (!parsed || !process.env.SOURCE_DATE_EPOCH)
    throw new Error("Expected candidate version and epoch.");
  const feedAddresses = compiledAddresses(buildTrack(parsed, process.env), process.env);
  const buildDate = releaseDate(process.env, new Date());
  const commit = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  const manifest = join(app, "package.json");
  const original = readFileSync(manifest, "utf8");
  // A beta release builds into its own output folder (output.ts) and
  // reserves the staging folder first (release-beta.ts), naming its
  // reservation: the build starts from it only while it holds nothing but
  // that run's marker.
  const output = packageOutput(process.env, app);
  const dist = output.path;
  const reservation = process.env.CLAWTRATE_RELEASE_RESERVATION;
  if (
    execFileSync("git", ["status", "--porcelain"], { encoding: "utf8" }).trim() ||
    existsSync(dist)
  )
    throw new Error(`Start from a clean checkout and an absent ${output.label} folder.`);
  const win = process.platform === "win32";
  if (!win && process.platform !== "darwin") throw new Error("Build on macOS or Windows.");
  // How the Windows build is signed: a later signing job refuses a build not made to be signed.
  const windowsSigning = win ? signingPlan(process.env).windows : null;
  if (!freshReservation(dir, reservation)) mkdirSync(dir);
  const temp = mkdtempSync(join(tmpdir(), "clawtrate-pack-"));
  const log = join(temp, "pack.log");
  const fd = openSync(log, "wx", 0o600);
  let keepLog = false;
  try {
    writeFileSync(manifest, JSON.stringify({ ...JSON.parse(original), version }, null, 2) + "\n");
    const start = (command: string, args: string[], cwd?: string, env = process.env) =>
      spawnSync(command, args, {
        cwd,
        env,
        stdio: ["ignore", fd, process.env.GITHUB_ACTIONS === "true" ? "inherit" : fd],
      });
    let result: ReturnType<typeof start>;
    if (win) result = start("cmd.exe", ["/d", "/c", "pnpm package:win"]);
    else {
      // The two steps of `pnpm package:mac`, without pnpm and its shell between, so that only the
      // second is handed the settings. electron-builder finds the workspace by the name pnpm gives.
      result = start(process.execPath, ["packaging/bundle.ts"], app);
      if (result.status === 0)
        result = start(process.execPath, ["packaging/build.ts", "mac"], app, {
          ...given,
          npm_config_user_agent: "pnpm",
        });
    }
    if (result.status !== 0) {
      keepLog = true;
      const reason = result.error?.message ?? result.signal ?? `exit ${result.status}`;
      throw new Error(`Packaging failed (${reason}). Build log: ${log}`);
    }
    const keys = FILE_KEYS.filter((key) => key.startsWith(win ? "win-" : "mac-"));
    const names = keys.map((key) => artifactName(version, key));
    if (readdirSync(dist).some((name) => /\.(zip|exe)$/i.test(name) && !names.includes(name)))
      throw new Error("Unexpected update artifact.");
    for (const key of keys) {
      const name = artifactName(version, key);
      const path = join(dir, name);
      copyFileSync(join(dist, name), path);

      const receipt = {
        commit,
        buildDate,
        name,
        sha512: sha512Base64(path),
        packagerReadback: win ? null : macReadback(readFileSync(log, "utf8"), key, output.label),
        feedAddresses,
        ...(win && { windowsSigning }),
      };
      writeFileSync(join(dir, key + ".json"), JSON.stringify(receipt, null, 2) + "\n");
    }
  } finally {
    closeSync(fd);
    writeFileSync(manifest, original);
    if (!keepLog) rmSync(temp, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  requireOrdinaryBuild(process.env);
  const [dir, version, mode] = process.argv.slice(2);
  if (!dir || !version) throw new Error("Usage: candidate-build.ts NEW_FOLDER VERSION");
  if (mode === "--unsigned-only" || process.env.GITHUB_ACTIONS === "true")
    requireUnsignedEnvironment(process.env);
  build(dir, version);
}
