// The Linux feed beside a beta's packages: writing it, signing it and checking it. The app's side is
// src/main/update/windows-feed.ts, which reads the Windows and the Linux feed alike;
// docs/decisions.md, "Updates on Linux", has the rules and docs/development/releases.md the flow.
//
//   node apps/desktop/packaging/linux-feed.ts write <amd64.deb> <arm64.deb> <version> [--release-date <ISO time>] [--folder <URL>]
//   node apps/desktop/packaging/linux-feed.ts sign <feed> --key <private key PEM file>
//   node apps/desktop/packaging/linux-feed.ts check <feed> <signature> [--version <version>] [--package <deb>]... [--key <public key PEM file>] [--feed-url <URL>]
//
// `write` prints the feed for a three-number beta's two packages, one for each processor, named at
// that beta's release unless --folder names another place. `sign` prints the signature, one base64
// Ed25519 signature over the feed's exact bytes, as windows-feed.ts does. The release service signs
// with the release key, away from GitHub: a beta's feed, and the upgrade trial's staging feeds
// (linux-trial.ts). `check` refuses, and exits 1, unless one of the release keys (or the --key
// given) signed the feed, the app would take it, it names both packages, and it names the version
// and each package's size and SHA-512 given. Nothing here uploads or publishes anything.

import { createPrivateKey, createPublicKey, sign } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { basename } from "node:path";
import { parseArgs } from "node:util";
import { UPDATE_KEYS } from "../../../packages/engine/src/update-keys.ts";
import { APP_ID } from "../src/main/identity.ts";
import {
  FEED_FORMAT,
  parseFeed,
  parseReleaseDate,
  type LinuxKey,
} from "../src/main/update/feed.ts";
import { formatVersion, parseVersion } from "../src/main/update/version.ts";
import { LINUX_FEED_PLATFORM, readSignedFeed } from "../src/main/update/windows-feed.ts";
import { BETA_FOLDER, LINUX_BETA_FEED_URL, releaseFolder } from "./beta-files.ts";
import { sha512Base64 } from "./feed.ts";

export { LINUX_BETA_FEED_URL };
/** A beta's Linux feed and its signature, as its release carries them. */
export const LINUX_FEED_NAME = "linux-feed.json";
export const LINUX_SIGNATURE_NAME = "linux-feed.json.sig";
/** The site's folder for the Linux feed, where a Linux beta build reads it. */
export const LINUX_FOLDER = `${BETA_FOLDER}/linux`;

/** The processors a Linux beta is built for, by Debian's names, and each one's key in the feed. */
export const LINUX_ARCHITECTURES = ["amd64", "arm64"] as const;
export type LinuxArchitecture = (typeof LINUX_ARCHITECTURES)[number];
export const LINUX_FEED_KEYS: Readonly<Record<LinuxArchitecture, LinuxKey>> = {
  amd64: "linux-x64",
  arm64: "linux-arm64",
};

export interface LinuxFeed {
  format: number;
  product: string;
  platform: typeof LINUX_FEED_PLATFORM;
  track: "nightly";
  version: string;
  releaseDate: string;
  files: Record<LinuxKey, { url: string; size: number; sha512: string }>;
}

/** A Linux beta is numbered with three numbers, as the Mac beta it is built from. */
function betaVersion(text: string): string {
  const version = parseVersion(text);
  if (!version || version.length !== 3) throw new Error(`${text} is not a three-number beta.`);
  return formatVersion(version);
}

/** A package's file name, as the Linux packaging names it: `clawtrate_<version>_<arch>.deb`. */
export function linuxPackageName(version: string, arch: LinuxArchitecture): string {
  return `clawtrate_${betaVersion(version)}_${arch}.deb`;
}

/** A package's address on its beta's release. */
export function linuxPackageAddress(version: string, arch: LinuxArchitecture): string {
  return `${releaseFolder(`v${betaVersion(version)}`)}${linuxPackageName(version, arch)}`;
}

/** The processor a package file is for, by its name for `version`, or null for any other name. */
export function packageArchitecture(path: string, version: string): LinuxArchitecture | null {
  const name = basename(path);
  return LINUX_ARCHITECTURES.find((arch) => name === linuxPackageName(version, arch)) ?? null;
}

/**
 * The feed's text for `packages`, one non-empty file for each processor, at its release's address
 * or in `folder`. Its bytes are what gets signed, so it is written once and never reformatted.
 */
export function makeLinuxFeed(options: {
  packages: readonly string[];
  version: string;
  releaseDate: string;
  folder?: string;
}): string {
  const version = betaVersion(options.version);
  const releaseDate = parseReleaseDate(options.releaseDate);
  if (!releaseDate) throw new Error(`${options.releaseDate} is not an ISO time in UTC.`);
  const byArch = new Map<LinuxArchitecture, string>();
  for (const path of options.packages) {
    const arch = packageArchitecture(path, version);
    if (!arch)
      throw new Error(
        `${basename(path)} is not named ${LINUX_ARCHITECTURES.map((each) => linuxPackageName(version, each)).join(" or ")}.`,
      );
    if (byArch.has(arch)) throw new Error(`Two packages are for ${arch}.`);
    byArch.set(arch, path);
  }
  const files = {} as LinuxFeed["files"];
  for (const arch of LINUX_ARCHITECTURES) {
    const path = byArch.get(arch);
    if (!path) throw new Error(`A Linux beta names a package for each of amd64 and arm64.`);
    const stat = statSync(path);
    if (!stat.isFile() || stat.size === 0)
      throw new Error(`${basename(path)} must be a non-empty file.`);
    let url = linuxPackageAddress(version, arch);
    if (options.folder) {
      const base = new URL(options.folder);
      if (!base.pathname.endsWith("/")) base.pathname += "/";
      url = new URL(linuxPackageName(version, arch), base).href;
    }
    files[LINUX_FEED_KEYS[arch]] = { url, size: stat.size, sha512: sha512Base64(path) };
  }
  const feed: LinuxFeed = {
    format: FEED_FORMAT,
    product: APP_ID,
    platform: LINUX_FEED_PLATFORM,
    track: "nightly",
    version,
    releaseDate,
    files,
  };
  return JSON.stringify(feed, null, 2) + "\n";
}

/** The signature file's text for `feed`'s exact bytes. */
export function signLinuxFeed(feed: Buffer, privateKeyPem: string): string {
  return sign(null, feed, createPrivateKey(privateKeyPem)).toString("base64") + "\n";
}

/** A package as the caller expects the feed to name it. */
export interface ExpectedPackage {
  size: number;
  sha512: string;
}

/**
 * The feed, once checked as a Linux build checks it and against what the caller expects. Throws
 * naming the first thing that is not so.
 */
export function checkLinuxFeed(options: {
  feed: Buffer;
  signature: Buffer;
  keys?: readonly string[];
  /** The address the feed is served from; the app takes files only from there or a release. */
  feedUrl?: string;
  version?: string;
  packages?: Partial<Record<LinuxArchitecture, ExpectedPackage>>;
  /** The packages' addresses the feed must name; the release's by default. */
  urls?: Record<LinuxArchitecture, string>;
}): LinuxFeed {
  const keys = options.keys ?? UPDATE_KEYS;
  // The app's own check of the bytes, as a build for either processor reads them.
  let text = "";
  for (const arch of LINUX_ARCHITECTURES) {
    const read = readSignedFeed(options.feed, options.signature, keys, LINUX_FEED_KEYS[arch]);
    if (read.ok) {
      text = read.text;
      continue;
    }
    if (read.cause === "feed-signature-refused")
      throw new Error("The Linux feed is not signed by a key the app takes.");
    if (read.cause === "too-large") throw new Error("The Linux feed is larger than the app reads.");
    throw new Error(
      `The Linux feed must name ${APP_ID}, ${LINUX_FEED_PLATFORM} and its packages alone.`,
    );
  }
  const feedUrl = new URL(options.feedUrl ?? LINUX_BETA_FEED_URL);
  const loopback =
    feedUrl.protocol === "http:" && feedUrl.hostname === "127.0.0.1"
      ? { port: Number(feedUrl.port) }
      : undefined;
  for (const arch of LINUX_ARCHITECTURES) {
    const read = parseFeed(text, feedUrl, LINUX_FEED_KEYS[arch], loopback, "nightly");
    if (!read.ok) throw new Error(`The app would refuse the Linux feed: ${read.cause}.`);
  }
  const feed = JSON.parse(text) as LinuxFeed;
  const version = betaVersion(feed.version);
  if (options.version !== undefined && version !== betaVersion(options.version))
    throw new Error(`The Linux feed is for ${version}, not ${options.version}.`);
  for (const arch of LINUX_ARCHITECTURES) {
    const file = feed.files[LINUX_FEED_KEYS[arch]];
    if (!file) throw new Error(`The Linux feed names no package for ${arch}.`);
    const url =
      options.urls?.[arch] ?? (options.feedUrl ? undefined : linuxPackageAddress(version, arch));
    if (url !== undefined && file.url !== url)
      throw new Error(`The Linux feed names ${file.url}, not ${url}.`);
    const expected = options.packages?.[arch];
    if (expected && (file.size !== expected.size || file.sha512 !== expected.sha512))
      throw new Error(`The Linux feed does not name the ${arch} package's size and SHA-512.`);
  }
  return feed;
}

export function main(argv: readonly string[], print: (text: string) => void): number {
  const [command, ...rest] = argv;
  const { values, positionals } = parseArgs({
    args: rest,
    allowPositionals: true,
    options: {
      "release-date": { type: "string" },
      folder: { type: "string" },
      key: { type: "string" },
      version: { type: "string" },
      package: { type: "string", multiple: true },
      "feed-url": { type: "string" },
    },
  });
  if (command === "write" && positionals.length === 3) {
    print(
      makeLinuxFeed({
        packages: positionals.slice(0, 2),
        version: positionals[2]!,
        releaseDate: values["release-date"] ?? new Date().toISOString(),
        ...(values.folder && { folder: values.folder }),
      }),
    );
    return 0;
  }
  if (command === "sign" && positionals.length === 1 && values.key) {
    print(signLinuxFeed(readFileSync(positionals[0]!), readFileSync(values.key, "utf8")));
    return 0;
  }
  if (command === "check" && positionals.length === 2) {
    const feedText = readFileSync(positionals[0]!);
    const version =
      values.version ?? (JSON.parse(feedText.toString("utf8")) as { version?: string }).version;
    const packages: Partial<Record<LinuxArchitecture, ExpectedPackage>> = {};
    for (const path of values.package ?? []) {
      const arch = version ? packageArchitecture(path, version) : null;
      if (!arch) throw new Error(`${basename(path)} is not a package of ${version ?? "the feed"}.`);
      packages[arch] = { size: statSync(path).size, sha512: sha512Base64(path) };
    }
    const feed = checkLinuxFeed({
      feed: feedText,
      signature: readFileSync(positionals[1]!),
      ...(values.key && {
        keys: [
          createPublicKey(readFileSync(values.key, "utf8"))
            .export({ type: "spki", format: "pem" })
            .toString(),
        ],
      }),
      ...(values["feed-url"] && { feedUrl: values["feed-url"] }),
      ...(values.version && { version: values.version }),
      packages,
    });
    print(
      `The Linux feed for ${feed.version} is signed and names ${LINUX_ARCHITECTURES.map((arch) => feed.files[LINUX_FEED_KEYS[arch]].url).join(" and ")}.\n`,
    );
    return 0;
  }
  console.error(
    "usage: linux-feed.ts write <amd64.deb> <arm64.deb> <version> [--release-date <ISO>] [--folder <URL>]\n" +
      "       linux-feed.ts sign <feed> --key <private key PEM>\n" +
      "       linux-feed.ts check <feed> <signature> [--version <v>] [--package <deb>]... [--key <public key PEM>] [--feed-url <URL>]",
  );
  return 2;
}

if (import.meta.main) {
  try {
    process.exitCode = main(process.argv.slice(2), (text) => process.stdout.write(text));
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 1;
  }
}
