// A stand-in for `pnpm engine:package` inside `pnpm release:beta`: it writes the engine's files as
// the real run lays them out, with made-up tarballs and signature, and records what it was given.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  DEPS,
  FEED_FILE,
  feedText,
  makeFeed,
  SIGNATURE_FILE,
  SUMS_FILE,
  sumsText,
  tarballName,
  type EngineSession,
} from "../../packaging/engine-package.ts";
import { buildConnections, releaseConnections } from "../../packaging/connections.ts";
import { ENGINE_TARGETS, isLinuxTarget, type EngineTarget } from "../../packaging/engine-pins.ts";
import { gzipFixed, writeTar } from "../../packaging/engine-tar.ts";
import type { PackEngine, Run } from "../../packaging/release-beta.ts";
import { enginePackage } from "../../packaging/update-defines.ts";

/** One stand-in slice of connections.node carrying `settings`, as compiled code holds its C string. */
export const connectionsModule = (settings = releaseConnections({})) =>
  Buffer.from(`module\0${settings}\0rest\0`, "latin1");

const CPU_TYPES = { arm64: 0x0100000c, x86_64: 0x01000007 } as const;

/** A universal (fat) module of `slices`, laid out as lipo does: a header, then each slice on its own page. */
export function universalModule(slices: ReadonlyArray<[keyof typeof CPU_TYPES, Buffer]>): Buffer {
  const PAGE = 4096;
  const header = Buffer.alloc(PAGE);
  header.writeUInt32BE(0xcafebabe, 0);
  header.writeUInt32BE(slices.length, 4);
  const parts = [header];
  let offset = PAGE;
  slices.forEach(([arch, bytes], index) => {
    const at = 8 + index * 20;
    header.writeUInt32BE(CPU_TYPES[arch], at);
    header.writeUInt32BE(offset, at + 8);
    header.writeUInt32BE(bytes.length, at + 12);
    header.writeUInt32BE(12, at + 16);
    const padded = Buffer.alloc(Math.ceil(bytes.length / PAGE) * PAGE);
    bytes.copy(padded);
    parts.push(padded);
    offset += padded.length;
  });
  return Buffer.concat(parts);
}

/** A stand-in universal connections.node: its arm64 and x86_64 slices, both sign-in off by default. */
export const universalConnections = (arm64 = connectionsModule(), x86_64 = arm64) =>
  universalModule([
    ["arm64", arm64],
    ["x86_64", x86_64],
  ]);

/**
 * Each target's made-up tarball. A Mac one is a real tarball holding only `connections` as
 * `lib/connections.node`: by default universal with sign-in off, as a release with no sign-in
 * settings builds it.
 */
export const tarballBytes = (
  version: string,
  target: EngineTarget,
  connections = universalConnections(),
) =>
  isLinuxTarget(target)
    ? Buffer.from(`engine for ${target}\n`)
    : gzipFixed(
        writeTar(
          [
            {
              path: `${tarballName(version, target).replace(/\.tar\.gz$/, "")}/lib/connections.node`,
              mode: 0o755,
              data: connections,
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

/**
 * The stand-in, whose Mac tarballs carry connections.node as the engine's packaging compiles it from
 * the settings it is given, with `xcrun` for the compiler. Then it submits a program to the notary.
 * The feed and the sums stay those of the stand-in's own tarballs, which the app's stand-in carries
 * too: it is for tests that end once the release is staged, and publishing refuses it.
 */
export function compiledEngine(team: string, xcrun: string): PackEngine {
  return async (runner, version, out, session, given) => {
    const made = await standInEngine(team)(runner, version, out, session, given);
    const file = join(session.folder, "connections.node");
    await buildConnections(file, DEPS(given).connections, xcrun);
    for (const target of ENGINE_TARGETS.filter((each) => !isLinuxTarget(each)))
      writeFileSync(
        join(out, tarballName(version, target)),
        tarballBytes(version, target, readFileSync(file)),
      );
    await session.submit(["notarytool", "submit"], 10_000);
    return made;
  };
}
