// Assembles the website for GitHub Pages, with the newest published beta's feed:
//
//   node apps/desktop/packaging/site-feed.ts <site source> <output folder>
//
// It refuses a missing site source, which has to hold index.html, one that has
// its own updates/channel/beta/ or updates/beta/, which only ever hold the
// generated feeds, and an output folder that is not empty. It copies the
// source, reads the repository's releases from GitHub's API, takes the newest
// published beta that carries both Mac zips, feed.json and latest-mac.json,
// checks the two files against GitHub's digest of each, each other and the
// release's tag, and each zip against GitHub's size and digest, reads each zip
// from its release address, following only the redirect the app follows, to
// check the SHA-512 the app will check and the SHA-256 install.sh will check,
// both of the same download, and writes them to <output>/updates/channel/beta/,
// the folder builds read. It writes the same files to <output>/updates/beta/,
// the folder betas published before that one read, or, while LEGACY_BETA_PIN
// names a beta, that beta's files, checked the same way, and only when its
// feed records that its build reads the new folder. From the newest beta it
// fills the Mac download page (download/mac/index.html, a template) and
// requires install.sh to pin that beta's team. The page's "What's new" section
// is the newest betas' own lists: the "- " lines under "What's new:" on each
// release's page, as plain text, and the same lists go beside each feed as
// whats-new.json, which the app reads inside a check (F-554); beside a pinned
// legacy feed they stop at the pinned beta. It serves a Windows or a Linux
// beta's signed feed, and fills that system's download page, only once that
// beta's upgrade trial passed and GitHub says the trial made its record
// (trial-record.ts), and a Linux one only while LINUX_PUBLISHED is on, which it
// is not yet. With no published beta, a template
// token left, another team pinned or a pin it can't serve, it fails, so the
// workflow deploys nothing and the last deployment stays; it assembles in a
// temporary folder and copies the result to <output> only once every check has
// passed. The Site workflow runs it on every deploy, from main only;
// docs/development/releases.md has the flow.

import { createHash, createPublicKey, verify } from "node:crypto";
import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { UPDATE_KEYS } from "../../../packages/engine/src/update-keys.ts";
import { GITHUB_RELEASE_ASSETS, releaseAssetRedirect } from "../src/main/update/address.ts";
import { isNewer, parseVersion } from "../src/main/update/version.ts";
import {
  isTitle,
  MAX_WHATS_NEW_ITEMS,
  WHATS_NEW_FILE,
  WHATS_NEW_FORMAT,
} from "../src/main/update/whats-new.ts";
import { signedFeed } from "../src/main/update/windows-feed.ts";
import {
  BETA_FEED_URL,
  BETA_FOLDER,
  checkBetaFiles,
  LEGACY_BETA_FOLDER,
  LEGACY_BETA_PIN,
  releaseFolder,
  FEED_NAME,
  LATEST_MAC_NAME,
  MAC_ARCHITECTURES,
  REPOSITORY,
  type LatestMac,
} from "./beta-files.ts";
import { ENGINE_TARGETS } from "./engine-pins.ts";
import { artifactName } from "./feed.ts";
import {
  checkTrialRecord,
  NotReachable,
  proveTrialRecord,
  TRIAL_RECORD_NAME,
  TRIALS,
  type Prove,
} from "./trial-record.ts";
import {
  checkLinuxFeed,
  LINUX_ARCHITECTURES,
  LINUX_FEED_KEYS,
  LINUX_FEED_NAME,
  LINUX_FOLDER,
  LINUX_SIGNATURE_NAME,
  linuxPackageAddress,
  linuxPackageName,
} from "./linux-feed.ts";
import {
  checkWindowsFeed,
  WINDOWS_FEED_NAME,
  WINDOWS_FOLDER,
  WINDOWS_SIGNATURE_NAME,
  windowsInstallerAddress,
} from "./windows-feed.ts";
import { ENGINE_FEED_LIMIT, ENGINE_PACKAGE_LIMIT } from "./update-defines.ts";

export interface ReleaseRow {
  tag_name: string;
  draft: boolean;
  prerelease: boolean;
  target_commitish?: string;
  body?: string | null;
  assets: Array<{
    id?: number;
    name: string;
    size?: number;
    /** GitHub's digest of the uploaded file, `sha256:<hex>`. */
    digest?: string | null;
    state?: string;
    browser_download_url: string;
  }>;
}

/** One request, returning a redirect rather than following it. */
export type Get = (url: string, headers: Record<string, string>) => Promise<Response>;

/**
 * A published beta's version: a published prerelease tagged `v<version>`, in
 * the three numbers betas have from `0.2.0` on or the dated form before them.
 * Three numbers don't name Beta, so the release does (betaTag, beta-files.ts).
 */
function publishedBeta(row: ReleaseRow) {
  if (row.draft || !row.prerelease || !row.tag_name.startsWith("v")) return null;
  return parseVersion(row.tag_name.slice(1));
}

/** The newest release that is a published beta and carries all four files. */
export function newestBeta(rows: readonly ReleaseRow[]): ReleaseRow | null {
  let best: { row: ReleaseRow; version: NonNullable<ReturnType<typeof parseVersion>> } | null =
    null;
  for (const row of rows) {
    const version = publishedBeta(row);
    if (!version) continue;
    const names = row.assets.map((asset) => asset.name);
    const needed = [
      FEED_NAME,
      LATEST_MAC_NAME,
      ...Object.values(MAC_ARCHITECTURES).map((key) => artifactName(row.tag_name.slice(1), key)),
    ];
    if (!needed.every((name) => names.includes(name))) continue;
    if (!best || isNewer(version, best.version)) best = { row, version };
  }
  return best?.row ?? null;
}

const REDIRECTS = new Set([301, 302, 303, 307, 308]);

/** The release itself answers 404 for a file: it is not there, whatever the list of releases says. */
class NotThere extends Error {}

/**
 * A release file from its download address, by the desktop updater's rule
 * (`releaseAssetRedirect`): GitHub's one redirect to its asset host, and no
 * redirect after it, so the site never serves a feed whose files the app
 * would refuse to download.
 */
async function releaseFile(get: Get, url: string): Promise<Response> {
  let response = await get(url, {});
  if (response.status === 404) throw new NotThere(`${url} answered 404.`);
  if (REDIRECTS.has(response.status)) {
    await response.body?.cancel();
    const next = releaseAssetRedirect(
      new URL(url),
      response.headers.get("location") ?? undefined,
      GITHUB_RELEASE_ASSETS,
    );
    if (!next) throw new Error(`${url} redirects elsewhere than GitHub's asset host.`);
    response = await get(next.href, {});
    if (REDIRECTS.has(response.status)) {
      await response.body?.cancel();
      throw new Error(`${url} redirects more than once.`);
    }
  }
  if (!response.ok || !response.body) throw new Error(`${url} answered ${response.status}.`);
  return response;
}

/** A release's file, only if its bytes are the ones GitHub's digest names. */
async function releaseBytes(get: Get, tag: string, asset: ReleaseRow["assets"][number]) {
  return digestChecked(await downloaded(get, asset), tag, asset);
}

/** A release's file as its address serves it. */
async function downloaded(get: Get, asset: ReleaseRow["assets"][number]) {
  const response = await releaseFile(get, asset.browser_download_url);
  return Buffer.from(await response.arrayBuffer());
}

function digestChecked(bytes: Buffer, tag: string, asset: ReleaseRow["assets"][number]) {
  if (asset.digest !== `sha256:${createHash("sha256").update(bytes).digest("hex")}`)
    throw new Error(`${asset.name} on ${tag} is not the file GitHub's digest names.`);
  return bytes;
}

/** A release's JSON file as text, only if its bytes are the ones GitHub's digest names. */
async function releaseJson(get: Get, tag: string, asset: ReleaseRow["assets"][number]) {
  const bytes = await releaseBytes(get, tag, asset);
  // Exactly these bytes are written back: invalid UTF-8 is refused and a BOM is kept.
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
}

/**
 * The size, base64 SHA-512 (what the app checks) and hex SHA-256 (what
 * install.sh checks) of what an address serves, read once as a stream.
 */
async function streamedDigests(
  get: Get,
  url: string,
): Promise<{ size: number; sha512: string; sha256: string }> {
  const response = await releaseFile(get, url);
  const sha512 = createHash("sha512");
  const sha256 = createHash("sha256");
  let size = 0;
  for await (const chunk of response.body as AsyncIterable<Uint8Array>) {
    sha512.update(chunk);
    sha256.update(chunk);
    size += chunk.length;
  }
  return { size, sha512: sha512.digest("base64"), sha256: sha256.digest("hex") };
}

async function text(get: Get, url: string, headers: Record<string, string>): Promise<string> {
  const response = await get(url, headers);
  if (!response.ok) throw new Error(`${url} answered ${response.status}.`);
  return response.text();
}

/**
 * The pinned beta's release, by the rule the site takes any beta with: a
 * published prerelease of that tag carrying both Mac zips, feed.json and
 * latest-mac.json. Null when there is none. The publisher checks it with the
 * same rule before anything is created.
 */
export function pinnedBeta(rows: readonly ReleaseRow[], pin: string): ReleaseRow | null {
  return newestBeta(rows.filter((row) => row.tag_name === `v${pin}`));
}

/** The releases at or below the pinned version: what the legacy feed's lists are made from. */
function atOrBelow(rows: readonly ReleaseRow[], pin: string): ReleaseRow[] {
  const ceiling = parseVersion(pin)!;
  return rows.filter((row) => {
    const version = parseVersion(row.tag_name.slice(1));
    return version !== null && !isNewer(version, ceiling);
  });
}

/**
 * The repository's releases, as GitHub's API lists them, newest first: the
 * newest 1,000, and, while `pin` names a beta, on until its release is listed
 * and the betas at or below it give the legacy feed's lists their full five, or
 * the list ends, so neither an old pinned beta nor its lists are missed.
 */
async function releaseRows(
  get: Get,
  token: string | undefined,
  pin: string | null = null,
): Promise<ReleaseRow[]> {
  const api: Record<string, string> = {
    accept: "application/vnd.github+json",
    "x-github-api-version": "2022-11-28",
    ...(token ? { authorization: `Bearer ${token}` } : {}),
  };
  const rows: ReleaseRow[] = [];
  const found = () =>
    pin === null ||
    (rows.some((row) => row.tag_name === `v${pin}`) &&
      betaNotes(atOrBelow(rows, pin)).length >= WHATS_NEW_BETAS);
  for (let page = 1; page <= 10 || !found(); page++) {
    const url = `https://api.github.com/repos/${REPOSITORY}/releases?per_page=100&page=${page}`;
    const batch = JSON.parse(await text(get, url, api)) as ReleaseRow[];
    rows.push(...batch);
    if (batch.length < 100) break;
  }
  return rows;
}

/** The line a release page puts above its list of what the beta adds. */
export const WHATS_NEW_HEADING = "What's new:";

/**
 * What a release page says the beta adds, as plain text. The contract is
 * narrow on purpose: the last line reading "What's new:", then the lines that
 * begin "- " at the margin, up to the first line that is neither one of those
 * nor a blank before the list. The release tooling writes that block last.
 * Nothing else on the page is read, and it is not read as Markdown: a title
 * that is too long, or holds a character outside `TITLE`, is left out.
 */
export function whatsNew(body: string | null | undefined): string[] {
  const lines = (body ?? "").split(/\r\n?|\n/);
  let start = -1;
  lines.forEach((line, at) => {
    if (line.trim() === WHATS_NEW_HEADING) start = at;
  });
  if (start < 0) return [];
  const items: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (!line.startsWith("- ")) {
      if (line.trim() === "" && !items.length) continue;
      break;
    }
    // The app's own rule (isTitle), so the page and the app show the same lines.
    const item = line.slice(2).trim();
    if (isTitle(item)) items.push(item);
    if (items.length === MAX_WHATS_NEW_ITEMS) break;
  }
  return items;
}

/** whats-new.json: the newest betas' lists, as the app reads them (update/whats-new.ts). */
export function whatsNewFile(rows: readonly ReleaseRow[]): string {
  // The download page links the pull request. In the app each change is plain text.
  const builds = betaNotes(rows).flatMap(({ version, items }) => {
    const titles = items
      .map((item) => item.replace(/(?:^| )\(#\d+\)$/, "").trimEnd())
      .filter(isTitle);
    return titles.length ? [{ version, items: titles }] : [];
  });
  const text = JSON.stringify({ format: WHATS_NEW_FORMAT, builds }, null, 2);
  // A title may name a template token. With the second "_" of each "__" written "\u005f"
  // it reads back the same and is not mistaken for a token left in the site. Only those:
  // each costs five bytes more, and the largest list must stay under the app's cap.
  return `${text.replaceAll("__", "_\\u005f")}\n`;
}

/** The newest published betas whose pages list what they add, newest first. */
/** How many betas' lists the site serves and shows. */
const WHATS_NEW_BETAS = 5;

export function betaNotes(
  rows: readonly ReleaseRow[],
  limit = WHATS_NEW_BETAS,
): Array<{ version: string; items: string[] }> {
  const betas = rows.flatMap((row) => {
    const version = publishedBeta(row);
    if (!version) return [];
    const items = whatsNew(row.body);
    return items.length ? [{ version, text: row.tag_name.slice(1), items }] : [];
  });
  betas.sort((a, b) =>
    isNewer(a.version, b.version) ? -1 : isNewer(b.version, a.version) ? 1 : 0,
  );
  return betas.slice(0, limit).map(({ text, items }) => ({ version: text, items }));
}

const HTML_ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};
const escapeHtml = (value: string) =>
  value
    .replace(/[&<>"']/g, (char) => HTML_ESCAPES[char]!)
    // A title may name a template token. Written with entities it shows as typed,
    // is not filled in, and is not mistaken for a token left in the page.
    .replaceAll("__", "&#95;&#95;");

/**
 * The download page's "What's new" section, which opens on a click: each
 * beta's list, with a change's closing "(#123)" linked to its pull request.
 * Empty when no beta has a list.
 */
export function whatsNewHtml(
  notes: ReadonlyArray<{ version: string; items: readonly string[] }>,
  current: string,
): string {
  if (!notes.length) return "";
  const item = (value: string) =>
    escapeHtml(value).replace(
      /\(#(\d{1,7})\)$/,
      `(<a href="https://github.com/${REPOSITORY}/pull/$1">#$1</a>)`,
    );
  const builds = notes.map(
    ({ version, items }) =>
      `<article class="whats-new-build"><h3>${escapeHtml(version)}${
        version === current ? ' <span class="whats-new-current">This beta</span>' : ""
      }</h3><ul>${items.map((value) => `<li>${item(value)}</li>`).join("")}</ul></article>`,
  );
  // Closed until the visitor opens it, so the downloads stay the page's first thing.
  return (
    '<details class="whats-new">' +
    "<summary><h2>What's new</h2></summary>" +
    '<p class="whats-new-note">What each beta added, newest first.</p>' +
    builds.join("") +
    "</details>"
  );
}

/**
 * A beta's feed.json and latest-mac.json, read from its release and checked:
 * against GitHub's digest of each, each other and the tag, and each zip they
 * name against GitHub's size and digest and the bytes it serves.
 */
async function checkedFiles(get: Get, release: ReleaseRow) {
  const tag = release.tag_name;
  const version = tag.slice(1);
  const asset = (name: string) => release.assets.find((candidate) => candidate.name === name)!;
  const files = checkBetaFiles(
    tag,
    await releaseJson(get, tag, asset(FEED_NAME)),
    await releaseJson(get, tag, asset(LATEST_MAC_NAME)),
  );
  // Each architecture's entries name the zip GitHub holds: its size and digest
  // as GitHub reports them, and the SHA-512 of the bytes it serves, which is
  // what the app checks. Both are checked before either file is written.
  const feed = JSON.parse(files.feed) as {
    files: Record<string, { size: number; sha512: string }>;
  };
  const latest = JSON.parse(files.latest) as LatestMac;
  for (const [arch, key] of Object.entries(MAC_ARCHITECTURES)) {
    const zip = asset(artifactName(version, key));
    const entry = feed.files[key]!;
    const sha256 = latest[arch as keyof typeof MAC_ARCHITECTURES].sha256;
    const mismatch = `${zip.name} on ${tag} is not the file its feed and latest-mac.json name.`;
    if (
      zip.state !== "uploaded" ||
      zip.browser_download_url !== `${releaseFolder(tag)}${zip.name}` ||
      zip.size !== entry.size ||
      zip.digest !== `sha256:${sha256}`
    )
      throw new Error(mismatch);
    // One download must satisfy both: the app's SHA-512 and install.sh's SHA-256.
    const served = await streamedDigests(get, zip.browser_download_url);
    if (served.size !== entry.size || served.sha512 !== entry.sha512 || served.sha256 !== sha256)
      throw new Error(mismatch);
  }
  return files;
}

/** The generated folders, which a site source may not hold. */
const FEED_FOLDERS = [BETA_FOLDER, LEGACY_BETA_FOLDER] as const;

/** One Beta feed folder: a beta's two files as its release holds them, and the lists beside them. */
function writeFeedFolder(
  folder: string,
  files: { feed: string; latest: string },
  whatsNew: string,
) {
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, FEED_NAME), files.feed);
  writeFileSync(join(folder, LATEST_MAC_NAME), files.latest);
  // What the newest betas add, for the app to read inside a check (F-554); the
  // two files above are written exactly as the release holds them.
  writeFileSync(join(folder, WHATS_NEW_FILE), whatsNew);
}

/**
 * Writes both Beta feed folders and returns the newest beta's tag, or null
 * when there is no beta. `rows` are the releases already read, when the caller
 * has them. The new folder serves the newest beta. The legacy folder, which
 * betas published before it read, serves the same files, or the pinned beta's
 * when `pin` names one; its lists then stop at that beta.
 */
export async function writeSiteFeed(
  site: string,
  get: Get,
  token: string | undefined,
  rows?: readonly ReleaseRow[],
  pin: string | null = LEGACY_BETA_PIN,
): Promise<string | null> {
  for (const name of FEED_FOLDERS)
    if (existsSync(join(site, name)))
      throw new Error(`${name}/ is a generated Beta feed's folder; the site may not have one.`);
  const all = rows ?? (await releaseRows(get, token, pin));
  const release = newestBeta(all);
  if (!release) return null;
  const files = await checkedFiles(get, release);
  const whatsNew = whatsNewFile(all);
  writeFeedFolder(join(site, BETA_FOLDER), files, whatsNew);
  if (pin === null) {
    writeFeedFolder(join(site, LEGACY_BETA_FOLDER), files, whatsNew);
    return release.tag_name;
  }
  if (!all.some((row) => row.tag_name === `v${pin}`))
    throw new Error(
      `The legacy Beta feed is pinned to ${pin}, but GitHub lists no release v${pin}, so nothing deploys.`,
    );
  const pinned = pinnedBeta(all, pin);
  if (!pinned)
    throw new Error(
      `The legacy Beta feed is pinned to ${pin}, which is not a published beta with its files, so nothing deploys.`,
    );
  // The newest beta's files are already checked when it is the pinned one.
  const pinnedFiles =
    pinned.tag_name === release.tag_name ? files : await checkedFiles(get, pinned);
  // The beta old copies update to must read the new folder, or they would stay here.
  if ((JSON.parse(pinnedFiles.feed) as { buildFeed?: unknown }).buildFeed !== BETA_FEED_URL)
    throw new Error(
      `The legacy Beta feed is pinned to ${pin}, whose release does not record that its build reads ${BETA_FEED_URL}, so nothing deploys.`,
    );
  writeFeedFolder(join(site, LEGACY_BETA_FOLDER), pinnedFiles, whatsNewFile(atOrBelow(all, pin)));
  return release.tag_name;
}

/** The site's folder for the engine's update feed, which the engine reads (packages/engine). */
export const ENGINE_FOLDER = "updates/engine";
/** A beta's engine files, as engine-package.ts names them on its release. */
export const ENGINE_FEED_NAME = "engine-feed.json";
export const ENGINE_SIGNATURE_NAME = "engine-feed.json.sig";
/**
 * Both in one file, as the site serves them beside `feed.json`: an engine and the Windows app read
 * this one, as the site's cache can hold a feed and a signature of two releases for some minutes.
 */
export const SIGNED_FEED = "feed.signed";
export const engineTarball = (version: string, target: string) =>
  `clawtrate-engine-${version}-${target}.tar.gz`;
const engineNames = (version: string) => [
  ENGINE_FEED_NAME,
  ENGINE_SIGNATURE_NAME,
  ...ENGINE_TARGETS.map((target) => engineTarball(version, target)),
];

/** The newest published beta that carries the engine's feed, its signature and four tarballs. */
export function newestEngine(rows: readonly ReleaseRow[]): ReleaseRow | null {
  let best: { row: ReleaseRow; version: NonNullable<ReturnType<typeof parseVersion>> } | null =
    null;
  for (const row of rows) {
    const version = publishedBeta(row);
    if (!version) continue;
    const names = row.assets.map((asset) => asset.name);
    if (!engineNames(row.tag_name.slice(1)).every((name) => names.includes(name))) continue;
    if (!best || isNewer(version, best.version)) best = { row, version };
  }
  return best?.row ?? null;
}

/**
 * Writes the newest engine-carrying beta's engine-feed.json and its signature, byte for byte, to
 * updates/engine/feed.json and feed.json.sig, and both in one file to feed.signed, and returns
 * that beta's tag; null, writing nothing, when no beta carries them. First it checks, refusing on
 * any difference: GitHub's digest of both files, the signature over the feed's exact bytes by one
 * of `keys` (the engine's own, update-keys.ts), the feed's version against the release's, and each
 * target's address, size and SHA-256 against that release's tarball as GitHub lists it.
 */
export async function writeEngineFeed(
  site: string,
  get: Get,
  rows: readonly ReleaseRow[],
  keys: readonly string[] = UPDATE_KEYS,
): Promise<string | null> {
  const release = newestEngine(rows);
  if (!release) return null;
  const tag = release.tag_name;
  const version = tag.slice(1);
  const asset = (name: string) => release.assets.find((candidate) => candidate.name === name)!;
  const refuse = (why: string): never => {
    throw new Error(`The engine feed of ${tag} ${why}, so nothing deploys.`);
  };
  const feed = await releaseBytes(get, tag, asset(ENGINE_FEED_NAME));
  const signature = await releaseBytes(get, tag, asset(ENGINE_SIGNATURE_NAME));
  // What the engine's update reads: no larger, and no byte-order mark, which its parse refuses.
  if (feed.length > ENGINE_FEED_LIMIT) refuse(`is larger than ${ENGINE_FEED_LIMIT} bytes`);
  if (feed[0] === 0xef && feed[1] === 0xbb && feed[2] === 0xbf)
    refuse("starts with a byte-order mark");
  const base64 = signature.toString("latin1").replace(/\n$/, "");
  const raw = Buffer.from(base64, "base64");
  if (
    !/^[A-Za-z0-9+/]+={0,2}$/.test(base64) ||
    raw.toString("base64") !== base64 ||
    raw.length !== 64
  )
    refuse("has a signature that is not one Ed25519 signature in base64");
  if (!keys.some((key) => verify(null, feed, createPublicKey(key), raw)))
    refuse("is not signed by a key the engine takes");
  let parsed: { format?: unknown; version?: unknown; files?: unknown };
  try {
    parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(feed)) as typeof parsed;
  } catch {
    return refuse("is not JSON");
  }
  if (parsed.format !== 1) refuse("is not format 1");
  if (parsed.version !== version) refuse(`is for ${String(parsed.version)}, not ${version}`);
  const files = parsed.files as Record<string, { url?: unknown; size?: unknown; sha256?: unknown }>;
  if (
    typeof files !== "object" ||
    files === null ||
    Object.keys(files).sort().join() !== [...ENGINE_TARGETS].sort().join()
  )
    refuse(`does not list exactly ${ENGINE_TARGETS.join(", ")}`);
  for (const target of ENGINE_TARGETS) {
    const tarball = asset(engineTarball(version, target));
    const entry = files[target]!;
    const address = `${releaseFolder(tag)}${tarball.name}`;
    if (entry.url !== address) refuse(`does not give ${target} at ${address}`);
    if (
      tarball.state !== "uploaded" ||
      tarball.browser_download_url !== address ||
      !Number.isSafeInteger(entry.size) ||
      (entry.size as number) > ENGINE_PACKAGE_LIMIT ||
      tarball.size !== entry.size ||
      typeof entry.sha256 !== "string" ||
      !/^[0-9a-f]{64}$/.test(entry.sha256) ||
      tarball.digest !== `sha256:${entry.sha256}`
    )
      refuse(`does not name ${tarball.name} as GitHub holds it`);
  }
  const folder = join(site, ENGINE_FOLDER);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "feed.json"), feed);
  writeFileSync(join(folder, "feed.json.sig"), signature);
  // The signature alone, one line break, then the feed: one line break too many would be the feed's.
  writeFileSync(join(folder, SIGNED_FEED), Buffer.concat([Buffer.from(`${base64}\n`), feed]));
  return tag;
}

/** The Windows installer a beta's Windows feed names, as the site serves it. */
export interface WindowsBeta {
  tag: string;
  url: string;
  size: number;
  sha256: string;
  /** The trial run that lets the site offer it, and the commit of main that run was at. */
  trial: { run: string; commit: string };
}

/** How long to wait before the second and the third try of what GitHub did not answer. */
const TRY_AGAIN_AFTER = [10_000, 30_000];
const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * `ask`'s answer, asked up to three times. Then it is `NotReachable`, which stops the deploy, unless
 * the release itself said each time that the file is not there: that is an answer.
 */
async function threeTries<T>(
  what: string,
  ask: () => Promise<T>,
  wait: (ms: number) => Promise<void>,
): Promise<T> {
  let gone = true;
  for (let at = 0; ; at += 1) {
    try {
      return await ask();
    } catch (error) {
      gone &&= error instanceof NotThere;
      if (at === TRY_AGAIN_AFTER.length && gone)
        throw new Error(`${what} is not there, though GitHub lists it (404 three times)`, {
          cause: error,
        });
      if (at === TRY_AGAIN_AFTER.length)
        throw new NotReachable(
          `${what}: GitHub gave no clear answer in three tries, so nothing deploys and the site stays as it is. Run the Site workflow again. ${(error as Error).message}`,
          { cause: error },
        );
      await wait(TRY_AGAIN_AFTER[at]!);
    }
  }
}

/**
 * Writes the Windows feed and its signature, byte for byte, to updates/channel/beta/windows/, and
 * both in one file, from the newest published beta whose Windows files all check out, and returns that beta's installer;
 * null, writing nothing, when no beta has them. A beta's Windows files are its feed, its signature,
 * the installer and its trial's record: GitHub's digest of each, the signature by one of `keys`, the
 * feed as the app takes it, for the release's version, naming the installer's release address and
 * the size and SHA-512 of the bytes it serves, and the record of a passed trial of that installer
 * (`checkTrialRecord`), which `prove` says the trial itself made. A beta whose files fall short is
 * passed over for the one before it, so a missing or partial Windows upload never stops the site
 * and never moves the Windows feed. One thing does stop it: no clear answer from GitHub, in three
 * tries, about one of the four files or the record's proof. Passing that beta over could take a good
 * one off the site. A file the release says is not there, or that arrives and is wrong, is an answer.
 */
export async function writeWindowsFeed(
  site: string,
  get: Get,
  rows: readonly ReleaseRow[],
  keys: readonly string[] = UPDATE_KEYS,
  warn: (line: string) => void = console.warn,
  prove: Prove = proveTrialRecord,
  wait: (ms: number) => Promise<void> = pause,
): Promise<WindowsBeta | null> {
  const betas = rows
    .map((row) => ({ row, version: publishedBeta(row) }))
    .filter((each) => each.version?.length === 3)
    .sort((a, b) =>
      isNewer(a.version!, b.version!) ? -1 : isNewer(b.version!, a.version!) ? 1 : 0,
    );
  for (const { row } of betas) {
    const tag = row.tag_name;
    const version = tag.slice(1);
    const asset = (name: string) => row.assets.find((candidate) => candidate.name === name);
    const feedAsset = asset(WINDOWS_FEED_NAME);
    const signatureAsset = asset(WINDOWS_SIGNATURE_NAME);
    const installer = asset(artifactName(version, "win-x64"));
    const recordAsset = asset(TRIAL_RECORD_NAME);
    if (!feedAsset && !signatureAsset && !installer && !recordAsset) continue;
    try {
      if (!feedAsset || !signatureAsset || !installer)
        throw new Error("it does not carry the installer, its feed and the feed's signature");
      if (recordAsset?.state !== "uploaded" || !recordAsset.digest?.startsWith("sha256:"))
        throw new Error(`it carries no trial record, ${TRIAL_RECORD_NAME}`);
      const url = windowsInstallerAddress(version);
      if (
        installer.state !== "uploaded" ||
        installer.browser_download_url !== url ||
        !installer.digest?.startsWith("sha256:")
      )
        throw new Error(`it does not hold ${installer.name} at ${url}`);
      const bytes = async (file: ReleaseRow["assets"][number]) =>
        digestChecked(
          await threeTries(`${file.name} on ${tag}`, () => downloaded(get, file), wait),
          tag,
          file,
        );
      const feed = await bytes(feedAsset);
      const signature = await bytes(signatureAsset);
      const checked = checkWindowsFeed({ feed, signature, keys, version });
      const record = await bytes(recordAsset);
      checkTrialRecord(record, {
        tag,
        version,
        installer: {
          name: installer.name,
          size: installer.size!,
          sha256: installer.digest.slice("sha256:".length),
        },
      });
      const served = await threeTries(
        `${installer.name} on ${tag}`,
        () => streamedDigests(get, url),
        wait,
      );
      const named = checked.files["win-x64"];
      if (
        served.size !== named.size ||
        served.sha512 !== named.sha512 ||
        installer.size !== named.size ||
        installer.digest !== `sha256:${served.sha256}`
      )
        throw new Error("it serves an installer other than the one its Windows feed names");
      // Last, so that GitHub's silence stops the site only for a beta it would offer.
      const proof = await threeTries(
        `GitHub's proof of the trial record of ${tag}`,
        () => prove(record, served.sha256, "windows"),
        wait,
      );
      if (!proof.proven) throw new Error(proof.why);
      const folder = join(site, WINDOWS_FOLDER);
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, "feed.json"), feed);
      writeFileSync(join(folder, "feed.json.sig"), signature);
      writeFileSync(join(folder, SIGNED_FEED), signedFeed(feed, signature));
      // What the betas add, as beside the Mac feed, for the app to read inside a check (F-554).
      const notes = join(site, BETA_FOLDER, WHATS_NEW_FILE);
      if (existsSync(notes)) cpSync(notes, join(folder, WHATS_NEW_FILE));
      const trial = { run: proof.run, commit: proof.commit };
      return { tag, url, size: named.size, sha256: served.sha256, trial };
    } catch (error) {
      if (error instanceof NotReachable) throw error;
      warn(`The Windows files of ${tag} are passed over: ${(error as Error).message}.`);
    }
  }
  return null;
}

/**
 * Whether the site offers a Linux beta. Off until it is decided that there is a Linux download:
 * while it is off, a beta's Linux packages can be signed and tried, and the site still serves no
 * Linux feed and its Linux page says there is no Linux app yet. Turning it on is a change to this
 * line, reviewed like any other.
 */
export const LINUX_PUBLISHED: boolean = false;

/** A beta's Linux packages, one `.deb` for each processor, as the site serves them. */
export interface LinuxBeta {
  tag: string;
  packages: Record<
    (typeof LINUX_ARCHITECTURES)[number],
    { name: string; url: string; size: number; sha256: string }
  >;
  /** The trial run that lets the site offer it, and the commit of main that run was at. */
  trial: { run: string; commit: string };
}

/**
 * Writes the Linux feed and its signature, byte for byte, to updates/channel/beta/linux/, and both
 * in one file, from the newest published beta whose Linux files all check out, and returns that
 * beta's packages; null, writing nothing, when no beta has them. A beta's Linux files are its feed,
 * its signature, a package for each of amd64 and arm64 and its trial's record: GitHub's digest of
 * each, the signature by one of `keys`, the feed as a Linux build takes it, for the release's
 * version, naming each package's release address and the size and SHA-512 of the bytes it serves,
 * and the record of a passed Linux trial of those packages (`checkTrialRecord`), which `prove` says
 * the trial itself made. As for Windows, a beta whose files fall short is passed over for the one
 * before it, and only no clear answer from GitHub, in three tries, stops the site.
 */
export async function writeLinuxFeed(
  site: string,
  get: Get,
  rows: readonly ReleaseRow[],
  keys: readonly string[] = UPDATE_KEYS,
  warn: (line: string) => void = console.warn,
  prove: Prove = proveTrialRecord,
  wait: (ms: number) => Promise<void> = pause,
): Promise<LinuxBeta | null> {
  const betas = rows
    .map((row) => ({ row, version: publishedBeta(row) }))
    .filter((each) => each.version?.length === 3)
    .sort((a, b) =>
      isNewer(a.version!, b.version!) ? -1 : isNewer(b.version!, a.version!) ? 1 : 0,
    );
  for (const { row } of betas) {
    const tag = row.tag_name;
    const version = tag.slice(1);
    const asset = (name: string) => row.assets.find((candidate) => candidate.name === name);
    const feedAsset = asset(LINUX_FEED_NAME);
    const signatureAsset = asset(LINUX_SIGNATURE_NAME);
    const recordAsset = asset(TRIALS.linux.record);
    const packageAssets = LINUX_ARCHITECTURES.map((arch) => asset(linuxPackageName(version, arch)));
    if (!feedAsset && !signatureAsset && !recordAsset && packageAssets.every((each) => !each))
      continue;
    try {
      if (!feedAsset || !signatureAsset || packageAssets.some((each) => !each))
        throw new Error("it does not carry both packages, its Linux feed and the feed's signature");
      if (recordAsset?.state !== "uploaded" || !recordAsset.digest?.startsWith("sha256:"))
        throw new Error(`it carries no trial record, ${TRIALS.linux.record}`);
      for (const [at, arch] of LINUX_ARCHITECTURES.entries()) {
        const each = packageAssets[at]!;
        const url = linuxPackageAddress(version, arch);
        if (
          each.state !== "uploaded" ||
          each.browser_download_url !== url ||
          !each.digest?.startsWith("sha256:")
        )
          throw new Error(`it does not hold ${each.name} at ${url}`);
      }
      const bytes = async (file: ReleaseRow["assets"][number]) =>
        digestChecked(
          await threeTries(`${file.name} on ${tag}`, () => downloaded(get, file), wait),
          tag,
          file,
        );
      const feed = await bytes(feedAsset);
      const signature = await bytes(signatureAsset);
      const checked = checkLinuxFeed({ feed, signature, keys, version });
      const record = await bytes(recordAsset);
      checkTrialRecord(record, {
        platform: "linux",
        tag,
        version,
        packages: LINUX_ARCHITECTURES.map((arch, at) => ({
          arch,
          name: packageAssets[at]!.name,
          size: packageAssets[at]!.size!,
          sha256: packageAssets[at]!.digest!.slice("sha256:".length),
        })),
      });
      const packages = {} as LinuxBeta["packages"];
      for (const [at, arch] of LINUX_ARCHITECTURES.entries()) {
        const each = packageAssets[at]!;
        const url = linuxPackageAddress(version, arch);
        const served = await threeTries(
          `${each.name} on ${tag}`,
          () => streamedDigests(get, url),
          wait,
        );
        const named = checked.files[LINUX_FEED_KEYS[arch]];
        if (
          served.size !== named.size ||
          served.sha512 !== named.sha512 ||
          each.size !== named.size ||
          each.digest !== `sha256:${served.sha256}`
        )
          throw new Error(`it serves a ${arch} package other than the one its Linux feed names`);
        packages[arch] = { name: each.name, url, size: named.size, sha256: served.sha256 };
      }
      // Last, so that GitHub's silence stops the site only for a beta it would offer.
      const proof = await threeTries(
        `GitHub's proof of the Linux trial record of ${tag}`,
        () => prove(record, packages.amd64.sha256, "linux"),
        wait,
      );
      if (!proof.proven) throw new Error(proof.why);
      const folder = join(site, LINUX_FOLDER);
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, "feed.json"), feed);
      writeFileSync(join(folder, "feed.json.sig"), signature);
      writeFileSync(join(folder, SIGNED_FEED), signedFeed(feed, signature));
      // What the betas add, as beside the Mac feed, for the app to read inside a check (F-554).
      const notes = join(site, BETA_FOLDER, WHATS_NEW_FILE);
      if (existsSync(notes)) cpSync(notes, join(folder, WHATS_NEW_FILE));
      return { tag, packages, trial: { run: proof.run, commit: proof.commit } };
    } catch (error) {
      if (error instanceof NotReachable) throw error;
      warn(`The Linux files of ${tag} are passed over: ${(error as Error).message}.`);
    }
  }
  return null;
}

/** The site's public origin, used when generating sitemap.xml. */
export const SITE_ORIGIN = "https://clawtrate.dev";
/** The generated sitemap file, which a site source may not hold. */
export const SITEMAP_FILE = "sitemap.xml";
/** The Mac download page, a template the assembly fills from the beta it serves. */
export const DOWNLOAD_PAGE = join("download", "mac", "index.html");
/** The Windows download page, a template the assembly fills from the Windows beta it serves. */
export const WINDOWS_DOWNLOAD_PAGE = join("download", "windows", "index.html");
/** The Linux download page, a template the assembly fills from the Linux beta it serves. */
export const LINUX_DOWNLOAD_PAGE = join("download", "linux", "index.html");

/** `text` without each part between `<!-- name -->` and `<!-- /name -->`, nor their lines. */
const drop = (name: string, text: string) =>
  text.replace(new RegExp(`[ \\t]*<!-- ${name} -->[\\s\\S]*?<!-- /${name} -->\\n?`, "g"), "");
/** `text` with each part between `<!-- name -->` and `<!-- /name -->` kept, without the two. */
const keep = (name: string, text: string) =>
  text.replace(new RegExp(`[ \\t]*<!-- /?${name} -->\\n?`, "g"), "");

/**
 * Fill the download page and install guide with the installer the Windows feed names. Each part
 * between `<!-- windows-installer -->` and `<!-- /windows-installer -->` names the installer and
 * stays only when there is one; each part between `<!-- windows-none -->` and
 * `<!-- /windows-none -->` says there is none and stays only when there is none. So a site with no
 * Windows beta still deploys, with a page that says so.
 */
export function fillWindowsPage(html: string, windows: WindowsBeta | null): string {
  if (!windows) return keep("windows-none", drop("windows-installer", html));
  return keep("windows-installer", drop("windows-none", html))
    .replaceAll("__CLAWTRATE_WINDOWS_VERSION__", windows.tag.slice(1))
    .replaceAll("__CLAWTRATE_WINDOWS_INSTALLER__", windows.url)
    .replaceAll(
      "__CLAWTRATE_WINDOWS_RELEASE_PAGE__",
      `https://github.com/${REPOSITORY}/releases/tag/${windows.tag}`,
    )
    .replaceAll("__CLAWTRATE_WINDOWS_SHA256__", windows.sha256)
    .replaceAll("__CLAWTRATE_WINDOWS_SIZE__", String(Math.round(windows.size / 1e6)));
}

/**
 * The names a Linux package may have: letters, digits, dots, plus signs, hyphens and underscores,
 * starting with a letter, digit or underscore and ending in `.deb`. The page puts a name unquoted into the lines a
 * person copies into Terminal, so a space, a quote or `$` there could run something else.
 */
const LINUX_PACKAGE_NAME = /^[A-Za-z0-9_][A-Za-z0-9._+-]*\.deb$/;

/**
 * Why a beta's Linux packages can't go on the page, or null when they can: each name must be plain
 * (`LINUX_PACKAGE_NAME`), each address the release's own download of that name, each digest 64
 * lowercase hex digits and each size a whole number of bytes.
 */
function linuxBetaProblem(linux: Omit<LinuxBeta, "trial">): string | null {
  if (!/^v/.test(linux.tag) || !parseVersion(linux.tag.slice(1)))
    return `${JSON.stringify(linux.tag)} is not a beta's tag`;
  for (const architecture of LINUX_ARCHITECTURES) {
    const { name, url, size, sha256 } = linux.packages[architecture];
    if (!LINUX_PACKAGE_NAME.test(name))
      return `the ${architecture} package's name ${JSON.stringify(name)} is not plain`;
    if (url !== `${releaseFolder(linux.tag)}${name}`)
      return `the ${architecture} package is not at ${releaseFolder(linux.tag)}${name}`;
    if (!/^[0-9a-f]{64}$/.test(sha256))
      return `the ${architecture} package's SHA-256 is not 64 lowercase hex digits`;
    if (!Number.isSafeInteger(size) || size <= 0)
      return `the ${architecture} package's size is not a number of bytes`;
  }
  return null;
}

/**
 * Fill the Linux download page with a beta's packages, as `fillWindowsPage` fills the Windows one.
 * Each part between `<!-- linux-package -->` and `<!-- /linux-package -->` names a package and
 * stays only when there is one; each part between `<!-- linux-none -->` and `<!-- /linux-none -->`
 * says there is no Linux build and what to use meanwhile, and stays only when there is none. It
 * refuses a beta `linuxBetaProblem` names a problem with. The assembly passes the Linux beta
 * `writeLinuxFeed` serves, or null.
 */
export function fillLinuxPage(html: string, linux: Omit<LinuxBeta, "trial"> | null): string {
  if (!linux) return keep("linux-none", drop("linux-package", html));
  const problem = linuxBetaProblem(linux);
  if (problem) throw new Error(`The Linux page can't offer ${linux.tag}: ${problem}.`);
  let page = keep("linux-package", drop("linux-none", html));
  // A value goes in as text: escaped, and by a function, since in a replacement string "$&" is a
  // pattern.
  const fill = (token: string, value: string) => {
    page = page.replaceAll(`__CLAWTRATE_LINUX_${token}__`, () => escapeHtml(value));
  };
  fill("VERSION", linux.tag.slice(1));
  fill("RELEASE_PAGE", `https://github.com/${REPOSITORY}/releases/tag/${linux.tag}`);
  for (const architecture of LINUX_ARCHITECTURES) {
    const { name, url, size, sha256 } = linux.packages[architecture];
    const key = architecture.toUpperCase();
    fill(`${key}_DEB`, url);
    fill(`${key}_FILE`, name);
    fill(`${key}_SHA256`, sha256);
    fill(`${key}_SIZE`, String(Math.round(size / 1e6)));
  }
  return page;
}

/** The install script, whose pinned team must be the beta's. */
export const INSTALL_SCRIPT = "install.sh";
/** What the install script holds until the owner pins the real team. */
export const TEAM_PLACEHOLDER = "APPLE_CLAWTRATE_TEAM_ID";
const TEMPLATE_TOKEN = /__CLAWTRATE_[A-Z0-9_]+__/;

/** Every file under `dir`, as paths relative to it. */
function filesUnder(dir: string, prefix = ""): string[] {
  return readdirSync(join(dir, prefix), { withFileTypes: true }).flatMap((entry) => {
    const path = join(prefix, entry.name);
    return entry.isDirectory() ? filesUnder(dir, path) : [path];
  });
}

/**
 * Builds sitemap.xml for the indexable pages under `dir`: every `index.html`
 * outside `updates/` that is neither a meta-refresh redirect nor marked
 * `noindex`, sorted with the home page first.
 */
export function sitemapXml(dir: string, lastmod: string, origin = SITE_ORIGIN): string {
  const urls = filesUnder(dir)
    .map((file) => file.replaceAll("\\", "/"))
    .filter(
      (file) =>
        (file === "index.html" || file.endsWith("/index.html")) && !file.startsWith("updates/"),
    )
    .filter((file) => {
      const html = readFileSync(join(dir, file), "utf8");
      if (/<meta\b[^>]*http-equiv\s*=\s*["']?refresh\b/i.test(html)) return false;
      if (
        /<meta\b[^>]*name\s*=\s*["']?robots["']?[^>]*content\s*=\s*["'][^"']*\bnoindex\b/i.test(
          html,
        )
      )
        return false;
      if (
        /<meta\b[^>]*content\s*=\s*["'][^"']*\bnoindex\b[^>]*name\s*=\s*["']?robots\b/i.test(html)
      )
        return false;
      return true;
    })
    .map((file) => (file === "index.html" ? "/" : `/${file.slice(0, -"index.html".length)}`))
    .sort((a, b) => (a === "/" ? -1 : b === "/" ? 1 : a.localeCompare(b)));
  const entries = urls
    .map(
      (path) =>
        `  <url>\n    <loc>${escapeHtml(`${origin}${path}`)}</loc>\n    <lastmod>${escapeHtml(lastmod)}</lastmod>\n  </url>`,
    )
    .join("\n");
  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
    (entries ? `${entries}\n` : "") +
    "</urlset>\n"
  );
}

/**
 * Copies the site source into `output`, adds the Beta feed, fills the Mac
 * download page from the same beta, the Windows and Linux pages from the
 * Windows and Linux betas it serves, and writes `sitemap.xml`. It looks for a
 * Linux beta only when `linuxPublished` (`LINUX_PUBLISHED`) is on. Refuses, so
 * nothing deploys, a missing source, a source with either feed folder, the
 * engine feed folder or a hand-written `sitemap.xml`, an output that is not
 * empty, no beta to fill the page from, a template token left anywhere, an
 * install script whose pinned team is the placeholder or not the beta's, and a
 * Windows or Linux beta GitHub gives no clear answer about.
 */
export async function assembleSite(
  source: string,
  output: string,
  get: Get,
  token: string | undefined,
  pin: string | null = LEGACY_BETA_PIN,
  keys: readonly string[] = UPDATE_KEYS,
  now: Date = new Date(),
  prove: Prove = proveTrialRecord,
  wait: (ms: number) => Promise<void> = pause,
  linuxPublished: boolean = LINUX_PUBLISHED,
): Promise<{
  tag: string;
  engine: string | null;
  windows: WindowsBeta | null;
  linux: LinuxBeta | null;
}> {
  if (!existsSync(join(source, "index.html")))
    throw new Error(`${source}/index.html does not exist: there is no site to deploy.`);
  for (const name of FEED_FOLDERS)
    if (existsSync(join(source, name)))
      throw new Error(`${source}/${name}/ is reserved for a generated Beta feed.`);
  if (existsSync(join(source, ENGINE_FOLDER)))
    throw new Error(`${source}/${ENGINE_FOLDER}/ is reserved for the generated engine feed.`);
  if (existsSync(join(source, SITEMAP_FILE)))
    throw new Error(`${source}/${SITEMAP_FILE} is reserved for the generated sitemap.`);
  for (const required of [DOWNLOAD_PAGE, INSTALL_SCRIPT])
    if (!existsSync(join(source, required)))
      throw new Error(`${source}/${required} does not exist: there is no site to deploy.`);
  // Copying over an earlier assembly would keep pages since removed from the source.
  if (existsSync(output) && readdirSync(output).length)
    throw new Error(`${output} is not empty: assemble the site into a new folder.`);
  // Assembled aside, so a refusal leaves <output> as it was and a rerun can use it.
  const work = mkdtempSync(join(tmpdir(), "clawtrate-site-"));
  try {
    cpSync(source, work, { recursive: true });
    // Read once: the feed comes from the newest beta, the page's list from the newest few.
    const rows = await releaseRows(get, token, pin);
    const tag = await writeSiteFeed(work, get, token, rows, pin);
    if (!tag)
      throw new Error("No published beta: the download page cannot be filled, so nothing deploys.");
    const engine = await writeEngineFeed(work, get, rows, keys);
    const windows = await writeWindowsFeed(work, get, rows, keys, console.warn, prove, wait);
    const linux = linuxPublished
      ? await writeLinuxFeed(work, get, rows, keys, console.warn, prove, wait)
      : null;
    const latest = JSON.parse(
      readFileSync(join(work, BETA_FOLDER, LATEST_MAC_NAME), "utf8"),
    ) as LatestMac;

    const page = join(work, DOWNLOAD_PAGE);
    const filled = readFileSync(page, "utf8")
      .replaceAll("__CLAWTRATE_BETA_VERSION__", tag.slice(1))
      .replaceAll("__CLAWTRATE_ARM64_ZIP__", latest.arm64.url)
      .replaceAll("__CLAWTRATE_X64_ZIP__", latest.x86_64.url)
      .replaceAll(
        "__CLAWTRATE_RELEASE_PAGE__",
        `https://github.com/${REPOSITORY}/releases/tag/${tag}`,
      )
      // A function, so the section goes in as written: in a replacement string
      // a title's "$&" or "$`" would be read as a pattern.
      .replaceAll("__CLAWTRATE_WHATS_NEW__", () => whatsNewHtml(betaNotes(rows), tag.slice(1)));
    writeFileSync(page, filled);
    for (const relative of [WINDOWS_DOWNLOAD_PAGE, join("docs", "index.html")]) {
      const file = join(work, relative);
      if (existsSync(file))
        writeFileSync(file, fillWindowsPage(readFileSync(file, "utf8"), windows));
    }
    const linuxPage = join(work, LINUX_DOWNLOAD_PAGE);
    if (existsSync(linuxPage))
      writeFileSync(linuxPage, fillLinuxPage(readFileSync(linuxPage, "utf8"), linux));
    writeFileSync(join(work, SITEMAP_FILE), sitemapXml(work, now.toISOString().slice(0, 10)));
    for (const file of filesUnder(work)) {
      const left = TEMPLATE_TOKEN.exec(readFileSync(join(work, file), "latin1"));
      if (left) throw new Error(`${file} still holds ${left[0]}, so nothing deploys.`);
    }

    const pins = [
      ...readFileSync(join(work, INSTALL_SCRIPT), "utf8").matchAll(
        /^CLAWTRATE_TEAM_ID="([^"]*)"$/gm,
      ),
    ];
    if (pins.length !== 1)
      throw new Error(
        `${INSTALL_SCRIPT} must pin CLAWTRATE_TEAM_ID exactly once, so nothing deploys.`,
      );
    const team = pins[0]![1]!;
    if (team === TEAM_PLACEHOLDER)
      throw new Error(
        `${INSTALL_SCRIPT} still pins the placeholder ${TEAM_PLACEHOLDER}, so nothing deploys.`,
      );
    if (team !== latest.teamIdentifier)
      throw new Error(
        `${INSTALL_SCRIPT} pins team ${team}, but ${tag} is signed by ${latest.teamIdentifier}, so nothing deploys.`,
      );
    mkdirSync(output, { recursive: true });
    cpSync(work, output, { recursive: true });
    return { tag, engine, windows, linux };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** The command: assembles the site and, in Actions, passes the beta's tag on to the deploy job. */
export async function main(
  argv: readonly string[],
  env: NodeJS.ProcessEnv,
  get: Get,
  pin: string | null = LEGACY_BETA_PIN,
): Promise<number> {
  const [source, output] = argv;
  if (!source || !output) {
    console.error("usage: node apps/desktop/packaging/site-feed.ts <site source> <output folder>");
    return 2;
  }
  const { tag, engine, windows, linux } = await assembleSite(
    source,
    output,
    get,
    env.GITHUB_TOKEN,
    pin,
  );
  const pinned = pin === null ? "" : `v${pin}`;
  // The deploy job checks every beta served is still published before deploying them.
  if (env.GITHUB_OUTPUT)
    appendFileSync(
      env.GITHUB_OUTPUT,
      `tag=${tag}\npinned=${pinned}\nengine=${engine ?? ""}\nwindows=${windows?.tag ?? ""}\nlinux=${linux?.tag ?? ""}\n`,
    );
  console.log(
    pinned
      ? `The site, its Beta feed and its download page are from ${tag}. The legacy Beta feed is pinned to ${pinned}.`
      : `The site, both Beta feeds and its download page are from ${tag}.`,
  );
  console.log(
    engine ? `The engine feed is from ${engine}.` : "No beta carries the engine: no engine feed.",
  );
  console.log(
    windows
      ? `The Windows feed is from ${windows.tag}. Its trial is ${windows.trial.run}, at commit ${windows.trial.commit}.`
      : "No beta carries checked Windows files: no Windows feed.",
  );
  console.log(
    linux
      ? `The Linux feed is from ${linux.tag}. Its trial is ${linux.trial.run}, at commit ${linux.trial.commit}.`
      : LINUX_PUBLISHED
        ? "No beta carries checked Linux files: no Linux feed."
        : "The site offers no Linux beta yet (LINUX_PUBLISHED): no Linux feed.",
  );
  return 0;
}

if (import.meta.main) {
  process.exitCode = await main(process.argv.slice(2), process.env, (url, headers) =>
    fetch(url, { headers, redirect: "manual", signal: AbortSignal.timeout(60_000) }),
  );
}
