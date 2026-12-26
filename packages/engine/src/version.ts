// The engine's version: fixed by the build (`scripts/build.ts`) from `CLAWTRATE_ENGINE_VERSION`.
// A build given none is `unversioned`, and a run from source, which no build has touched, `source`.
// `CLAWTRATE_ENGINE_TEAM_ID`, given to the build the same way, is the team whose signature an
// update's Node program must carry on macOS; a build given none skips that check.
declare const __CLAWTRATE_ENGINE_VERSION__: string | undefined;
declare const __CLAWTRATE_ENGINE_TEAM_ID__: string | undefined;
declare const __CLAWTRATE_ENGINE_FEED__: string | undefined;

/** A release's version, `unversioned` for a build given none, or `source` for a run from source. */
export const ENGINE_VERSION: string =
  typeof __CLAWTRATE_ENGINE_VERSION__ === "string" ? __CLAWTRATE_ENGINE_VERSION__ : "source";

/** The publisher's signing team on macOS, or undefined for a build given none. */
export const ENGINE_TEAM_ID: string | undefined =
  typeof __CLAWTRATE_ENGINE_TEAM_ID__ === "string" && __CLAWTRATE_ENGINE_TEAM_ID__ !== ""
    ? __CLAWTRATE_ENGINE_TEAM_ID__
    : undefined;

/**
 * The release feed when a build names none. Beside it are its signature, at the same address with
 * `.sig`, and `feed.signed`, which holds both.
 */
export const DEFAULT_FEED = "https://clawtrate.dev/updates/engine/feed.json";

/**
 * The feed `update` reads: the one the build was given (`CLAWTRATE_ENGINE_FEED_URL`, checked by the
 * build), else `DEFAULT_FEED`. A run from source, which no build has touched, uses the default.
 * Nothing at run time changes it: no environment variable and no argument.
 */
export const ENGINE_FEED: string =
  typeof __CLAWTRATE_ENGINE_FEED__ === "string" && __CLAWTRATE_ENGINE_FEED__ !== ""
    ? __CLAWTRATE_ENGINE_FEED__
    : DEFAULT_FEED;

/** A release's version as the build takes it: numbers with dots, then an optional `-` or `+` part. */
export const VERSION_PATTERN = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]+)?$/;

/** An Apple team identifier: ten capital letters and digits. */
export const TEAM_ID_PATTERN = /^[A-Z0-9]{10}$/;

/** Numbers first, by value; then words, by their characters; a number comes before a word. */
const comparePart = (a: string, b: string): number => {
  const [numberA, numberB] = [/^\d+$/.test(a), /^\d+$/.test(b)];
  if (numberA && numberB) {
    const [x, y] = [BigInt(a), BigInt(b)];
    return x < y ? -1 : x > y ? 1 : 0;
  }
  if (numberA !== numberB) return numberA ? -1 : 1;
  return a < b ? -1 : a > b ? 1 : 0;
};

/**
 * The version order, the one place it is written: below 0 when `a` comes before `b`, above when
 * after, 0 when neither does. `1.4.0-beta.2` < `1.4.0-beta.10` < `1.4.0` < `1.4.1`: a version with
 * a `-` part comes before the same numbers without one, and a `+` part is not compared.
 */
export function compareVersions(a: string, b: string): number {
  const split = (version: string) => {
    const plain = version.split("+")[0]!;
    const dash = plain.indexOf("-");
    const core = (dash === -1 ? plain : plain.slice(0, dash)).split(".");
    return { core, pre: dash === -1 ? undefined : plain.slice(dash + 1).split(".") };
  };
  const [x, y] = [split(a), split(b)];
  for (let at = 0; at < 3; at += 1) {
    const order = comparePart(x.core[at]!, y.core[at]!);
    if (order !== 0) return order;
  }
  if (x.pre === undefined || y.pre === undefined) {
    return x.pre === y.pre ? 0 : x.pre === undefined ? 1 : -1;
  }
  for (let at = 0; at < Math.min(x.pre.length, y.pre.length); at += 1) {
    const order = comparePart(x.pre[at]!, y.pre[at]!);
    if (order !== 0) return order;
  }
  return x.pre.length - y.pre.length;
}
