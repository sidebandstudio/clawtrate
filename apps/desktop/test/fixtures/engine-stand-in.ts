// A stand-in for `pnpm engine:package` inside `pnpm release:beta`: it writes the engine's files as
// the real run lays them out, with made-up tarballs and signature, and records what it was given.
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  FEED_FILE,
  feedText,
  makeFeed,
  SIGNATURE_FILE,
  SUMS_FILE,
  sumsText,
  tarballName,
  type EngineSession,
} from "../../packaging/engine-package.ts";
import { releaseConnections } from "../../packaging/connections.ts";
import { ENGINE_TARGETS, isLinuxTarget, type EngineTarget } from "../../packaging/engine-pins.ts";
import { gzipFixed, writeTar } from "../../packaging/engine-tar.ts";
import type { PackEngine, Run } from "../../packaging/release-beta.ts";
import { enginePackage } from "../../packaging/update-defines.ts";

/** A stand-in connections.node carrying `settings`, as a compiled module holds its C string. */
export const connectionsModule = (settings = releaseConnections({})) =>
  Buffer.from(`module\0${settings}\0rest\0`, "latin1");

/**
 * Each target's made-up tarball. A Mac one is a real tarball holding only the stand-in
 * `lib/connections.node`, with sign-in off, as a release with no sign-in settings builds it.
 */
export const tarballBytes = (version: string, target: EngineTarget) =>
  isLinuxTarget(target)
    ? Buffer.from(`engine for ${target}\n`)
    : gzipFixed(
        writeTar(
          [
            {
              path: `${tarballName(version, target).replace(/\.tar\.gz$/, "")}/lib/connections.node`,
              mode: 0o755,
              data: connectionsModule(),
            },
          ],
          0,
        ),
      );

const written = (version: string) =>
  ENGINE_TARGETS.map((target) => ({
    target,
    size: tarballBytes(version, target).length,
    sha256: createHash("sha256").update(tarballBytes(version, target)).digest("hex"),
  }));

/** The engine-feed.json the stand-in writes for `version`. */
export const engineFeedText = (version: string) =>
  feedText(makeFeed(version, new Date("2026-12-10T00:00:00Z"), written(version)));

/** The package the app is built to carry for `version`, as the main bundle holds its JSON text. */
export const enginePackageText = (version: string) =>
  JSON.stringify(enginePackage(FEED_FILE, engineFeedText(version), version));

export interface Packed {
  runner: Run;
  version: string;
  out: string;
  session: EngineSession;
}

/** The stand-in, giving `team`; `seen` gets each call as it starts. */
export function standInEngine(team: string, seen: (packed: Packed) => void = () => {}): PackEngine {
  return async (runner, version, out, session) => {
    seen({ runner, version, out, session });
    mkdirSync(out, { recursive: true });
    for (const target of ENGINE_TARGETS)
      writeFileSync(join(out, tarballName(version, target)), tarballBytes(version, target));
    writeFileSync(join(out, FEED_FILE), engineFeedText(version));
    writeFileSync(join(out, SIGNATURE_FILE), "c2lnbmF0dXJl\n");
    writeFileSync(join(out, SUMS_FILE), sumsText(version, written(version)));
    return { team };
  };
}
