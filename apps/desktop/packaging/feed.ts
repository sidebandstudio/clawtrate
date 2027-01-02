// Writes the update feed for the artifacts in apps/desktop/dist. It uploads
// nothing: the owner publishes the feed and the files on one HTTPS host.
//
//   node packaging/feed.ts https://updates.example/clawtrate/
//
// The feed names each artifact of this version that exists in dist (the macOS
// zips and the Windows installer) at the given folder, with its size and
// SHA-512, and the release date from SOURCE_DATE_EPOCH or now. Give the build
// the same SOURCE_DATE_EPOCH. A Linux package never joins them: only the Linux
// feed names one. docs/decisions.md, "Updates and release signing", has the
// format.

import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildAddressProblem } from "../src/main/update/address.ts";
import {
  FEED_FORMAT,
  FILE_EXTENSION,
  MAC_WINDOWS_KEYS,
  type FileKey,
  type MacWindowsKey,
} from "../src/main/update/feed.ts";
import { formatVersion, parseVersion, versionTrack } from "../src/main/update/version.ts";
import type { UpdateTrack } from "@clawtrate/core";
// Not from config.ts: the site assembly imports this file and installs no packages.
import { PRODUCT_NAME } from "../src/main/identity.ts";
import { releaseDate, type Env } from "./update-defines.ts";

export interface FeedDocument {
  format: number;
  track: UpdateTrack;
  version: string;
  releaseDate: string;
  files: Partial<Record<MacWindowsKey, { url: string; size: number; sha512: string }>>;
}

/** The artifact's file name, as `artifactName` in config.ts makes it. */
export function artifactName(version: string, key: FileKey): string {
  const release = parseVersion(version);
  if (!release) throw new Error("Invalid artifact version");
  return `${PRODUCT_NAME}-${formatVersion(release)}-${key}.${FILE_EXTENSION[key]}`;
}

export function sha512Base64(path: string): string {
  return createHash("sha512").update(readFileSync(path)).digest("base64");
}

/**
 * The feed for the Mac and Windows artifacts of `version` found in `dir`, served
 * from `folder`. Its track is `track`, or the one the version's shape names:
 * three numbers don't name Beta, so a three-numbered beta passes it. A released
 * build refuses a feed that names a Linux package (src/main/update/feed.ts), so
 * one in `dir` is left out.
 */
export function makeFeed(options: {
  version: string;
  track?: UpdateTrack;
  releaseDate: string;
  folder: string;
  dir: string;
}): FeedDocument {
  const version = parseVersion(options.version);
  if (!version) throw new Error("Invalid release version");
  const base = new URL(options.folder);
  base.search = "";
  base.hash = "";
  if (!base.pathname.endsWith("/")) base.pathname += "/";
  const files: FeedDocument["files"] = {};
  for (const key of MAC_WINDOWS_KEYS) {
    const name = artifactName(options.version, key);
    const path = join(options.dir, name);
    if (!existsSync(path)) continue;
    const artifact = statSync(path);
    if (!artifact.isFile() || artifact.size === 0) {
      throw new Error(`${key} must be a non-empty artifact.`);
    }
    files[key] = {
      url: new URL(encodeURIComponent(name), base).href,
      size: artifact.size,
      sha512: sha512Base64(path),
    };
  }
  return {
    format: FEED_FORMAT,
    track: options.track ?? versionTrack(version),
    version: formatVersion(version),
    releaseDate: options.releaseDate,
    files,
  };
}

function main(argv: string[], env: Env): void {
  const folder = argv[0];
  const problem = folder ? buildAddressProblem(folder) : "is missing";
  if (!folder || problem) {
    console.error(
      `usage: node packaging/feed.ts <https address of the folder> (the address ${problem})`,
    );
    process.exit(2);
  }
  const appDir = join(import.meta.dirname, "..");
  const { version } = JSON.parse(readFileSync(join(appDir, "package.json"), "utf8")) as {
    version: string;
  };
  const dir = join(appDir, "dist");
  const feed = makeFeed({ version, releaseDate: releaseDate(env, new Date()), folder, dir });
  if (Object.keys(feed.files).length === 0) {
    console.error(
      `No artifacts of ${version} in dist. Run pnpm package:mac or pnpm package:win first.`,
    );
    process.exit(1);
  }
  const out = join(dir, "update-feed.json");
  writeFileSync(out, `${JSON.stringify(feed, null, 2)}\n`);
  console.log(`${out}: ${Object.keys(feed.files).join(", ")}`);
}

if (import.meta.main) main(process.argv.slice(2), process.env);
