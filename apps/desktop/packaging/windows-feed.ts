// The Windows feed beside a beta's installer: writing it, signing it and checking it. The app's
// side is src/main/update/windows-feed.ts; docs/decisions.md, "Updates and release signing", has
// the rules and docs/development/releases.md the flow.
//
//   node apps/desktop/packaging/windows-feed.ts write <installer.exe> <version> [--release-date <ISO time>] [--folder <URL>]
//   node apps/desktop/packaging/windows-feed.ts sign <feed> --key <private key PEM file>
//   node apps/desktop/packaging/windows-feed.ts check <feed> <signature> [--version <version>] [--installer <installer.exe>] [--key <public key PEM file>] [--feed-url <URL>]
//
// `write` prints the feed for one x64 installer of a three-number beta, named at that beta's
// release unless --folder names another place. `sign` prints the signature, one base64 Ed25519
// signature over the feed's exact bytes. The release service signs with the release key, away
// from GitHub: a beta's feed, and the upgrade trial's staging feeds (windows-trial.ts). `check` refuses, and
// exits 1, unless one of the release keys (or the --key given) signed the feed, the app would
// take it, and it names the version and the installer's size and SHA-512 given. Nothing here
// uploads or publishes anything.

import { createPrivateKey, createPublicKey, sign } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { basename } from "node:path";
import { parseArgs } from "node:util";
import { MAX_DOWNLOAD_BYTES } from "../../../packages/engine/src/desktop-transfer.ts";
import { UPDATE_KEYS } from "../../../packages/engine/src/update-keys.ts";
import { APP_ID } from "../src/main/identity.ts";
import { parseFeed, parseReleaseDate, FEED_FORMAT } from "../src/main/update/feed.ts";
import { formatVersion, parseVersion } from "../src/main/update/version.ts";
import { readWindowsFeed, WINDOWS_FEED_PLATFORM } from "../src/main/update/windows-feed.ts";
import { BETA_FOLDER, releaseFolder } from "./beta-files.ts";
import { artifactName, sha512Base64 } from "./feed.ts";

/** A beta's Windows feed and its signature, as its release carries them. */
export const WINDOWS_FEED_NAME = "windows-feed.json";
export const WINDOWS_SIGNATURE_NAME = "windows-feed.json.sig";
/** The site's folder for the Windows feed, and where a Windows beta build reads it. */
export const WINDOWS_FOLDER = `${BETA_FOLDER}/windows`;
export const WINDOWS_BETA_FEED_URL = `https://clawtrate.dev/${WINDOWS_FOLDER}/feed.json`;

export interface WindowsFeed {
  format: number;
  product: string;
  platform: typeof WINDOWS_FEED_PLATFORM;
  track: "nightly";
  version: string;
  releaseDate: string;
  files: { [WINDOWS_FEED_PLATFORM]: { url: string; size: number; sha512: string } };
}

/** A Windows beta is numbered with three numbers, as the Mac beta it is built beside. */
function betaVersion(text: string): string {
  const version = parseVersion(text);
  if (!version || version.length !== 3) throw new Error(`${text} is not a three-number beta.`);
  return formatVersion(version);
}

/** The installer's name and address on its beta's release. */
export function windowsInstallerAddress(version: string): string {
  const name = artifactName(betaVersion(version), "win-x64");
  return `${releaseFolder(`v${betaVersion(version)}`)}${name}`;
}

function checkInstallerSize(size: number): void {
  if (size > MAX_DOWNLOAD_BYTES) throw new Error("The installer exceeds the app's download limit.");
}

/**
 * The feed's text for `installer`, a non-empty file, at its release's address or in `folder`.
 * Its bytes are what gets signed, so it is written once and never reformatted.
 */
export function makeWindowsFeed(options: {
  installer: string;
  version: string;
  releaseDate: string;
  folder?: string;
}): string {
  const version = betaVersion(options.version);
  const releaseDate = parseReleaseDate(options.releaseDate);
  if (!releaseDate) throw new Error(`${options.releaseDate} is not an ISO time in UTC.`);
  const stat = statSync(options.installer);
  if (!stat.isFile() || stat.size === 0) throw new Error("The installer must be a non-empty file.");
  checkInstallerSize(stat.size);
  if (basename(options.installer) !== artifactName(version, "win-x64"))
    throw new Error(`The installer must be named ${artifactName(version, "win-x64")}.`);
  let url = windowsInstallerAddress(version);
  if (options.folder) {
    const base = new URL(options.folder);
    if (!base.pathname.endsWith("/")) base.pathname += "/";
    url = new URL(artifactName(version, "win-x64"), base).href;
  }
  const feed: WindowsFeed = {
    format: FEED_FORMAT,
    product: APP_ID,
    platform: WINDOWS_FEED_PLATFORM,
    track: "nightly",
    version,
    releaseDate,
    files: {
      [WINDOWS_FEED_PLATFORM]: { url, size: stat.size, sha512: sha512Base64(options.installer) },
    },
  };
  return JSON.stringify(feed, null, 2) + "\n";
}

/** The signature file's text for `feed`'s exact bytes. */
export function signWindowsFeed(feed: Buffer, privateKeyPem: string): string {
  return sign(null, feed, createPrivateKey(privateKeyPem)).toString("base64") + "\n";
}

/**
 * The feed, once checked as the app checks it and against what the caller expects. Throws
 * naming the first thing that is not so.
 */
export function checkWindowsFeed(options: {
  feed: Buffer;
  signature: Buffer;
  keys?: readonly string[];
  /** The address the feed is served from; the app takes files only from there or a release. */
  feedUrl?: string;
  version?: string;
  installer?: { size: number; sha512: string };
  /** The installer's address the feed must name; the release's by default. */
  url?: string;
}): WindowsFeed {
  const keys = options.keys ?? UPDATE_KEYS;
  // The app's own check of the bytes (windows-feed.ts, readWindowsFeed).
  const windows = readWindowsFeed(options.feed, options.signature, keys);
  if (!windows.ok) {
    if (windows.cause === "feed-signature-refused")
      throw new Error("The Windows feed is not signed by a key the app takes.");
    if (windows.cause === "too-large")
      throw new Error("The Windows feed is larger than the app reads.");
    throw new Error(
      `The Windows feed must name ${APP_ID}, ${WINDOWS_FEED_PLATFORM} and that file alone.`,
    );
  }
  const text = windows.text;
  const feedUrl = new URL(options.feedUrl ?? WINDOWS_BETA_FEED_URL);
  const loopback =
    feedUrl.protocol === "http:" && feedUrl.hostname === "127.0.0.1"
      ? { port: Number(feedUrl.port) }
      : undefined;
  const read = parseFeed(text, feedUrl, "win-x64", loopback, "nightly");
  if (!read.ok) throw new Error(`The app would refuse the Windows feed: ${read.cause}.`);
  const feed = JSON.parse(text) as WindowsFeed;
  const version = betaVersion(feed.version);
  if (options.version !== undefined && version !== betaVersion(options.version))
    throw new Error(`The Windows feed is for ${version}, not ${options.version}.`);
  const file = feed.files[WINDOWS_FEED_PLATFORM];
  checkInstallerSize(file.size);
  const url = options.url ?? (options.feedUrl ? undefined : windowsInstallerAddress(version));
  if (url !== undefined && file.url !== url)
    throw new Error(`The Windows feed names ${file.url}, not ${url}.`);
  if (
    options.installer &&
    (file.size !== options.installer.size || file.sha512 !== options.installer.sha512)
  )
    throw new Error("The Windows feed does not name this installer's size and SHA-512.");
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
      installer: { type: "string" },
      "feed-url": { type: "string" },
    },
  });
  if (command === "write" && positionals.length === 2) {
    print(
      makeWindowsFeed({
        installer: positionals[0]!,
        version: positionals[1]!,
        releaseDate: values["release-date"] ?? new Date().toISOString(),
        ...(values.folder && { folder: values.folder }),
      }),
    );
    return 0;
  }
  if (command === "sign" && positionals.length === 1 && values.key) {
    print(signWindowsFeed(readFileSync(positionals[0]!), readFileSync(values.key, "utf8")));
    return 0;
  }
  if (command === "check" && positionals.length === 2) {
    const installer = values.installer;
    const feed = checkWindowsFeed({
      feed: readFileSync(positionals[0]!),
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
      ...(installer && {
        installer: { size: statSync(installer).size, sha512: sha512Base64(installer) },
      }),
    });
    print(
      `The Windows feed for ${feed.version} is signed and names ${feed.files[WINDOWS_FEED_PLATFORM].url}.\n`,
    );
    return 0;
  }
  console.error(
    "usage: windows-feed.ts write <installer> <version> [--release-date <ISO>] [--folder <URL>]\n" +
      "       windows-feed.ts sign <feed> --key <private key PEM>\n" +
      "       windows-feed.ts check <feed> <signature> [--version <v>] [--installer <file>] [--key <public key PEM>] [--feed-url <URL>]",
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
