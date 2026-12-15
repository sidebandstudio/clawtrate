// A subscription's own folder, which the engine makes inside its home when a person adds one and
// gives no folder: new for each subscription, and private to the person. When the subscription is
// removed the engine removes that folder only while it is empty and still, beyond doubt, the one it
// made at the one path it gives it. A folder that holds anything is kept whole, since nothing tells
// who put what is in it there; a folder the person gave, and an agent's own default home, are never
// touched. Nothing in a folder is ever opened or read.
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  realpathSync,
  rmdirSync,
  type BigIntStats,
} from "node:fs";
import { join, resolve } from "node:path";
import type { EffectHandler, EffectReport } from "../worker.ts";

/** The folder in the engine's home that holds the subscriptions' own folders. */
export const SUBSCRIPTIONS_FOLDER = "subscriptions";

/** An id that is one plain name in a path. */
const PLAIN_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

/** The engine's own home as the system names it; as given when it cannot be resolved. */
function realOrGiven(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    return resolve(path);
  }
}

/** The one path the engine gives subscription `id`'s own folder; undefined for an id that can't be one. */
export function madeHomePath(engineHome: string, id: string): string | undefined {
  if (!PLAIN_ID.test(id)) return undefined;
  return join(realOrGiven(engineHome), SUBSCRIPTIONS_FOLDER, id);
}

/**
 * Makes subscription `id`'s own folder, readable by the person alone, and answers its path. Its
 * parent is made too when there is none; a parent that is not a plain folder (a link, a file) and
 * anything already at the path are refused, as an `Error`: a folder is never taken over.
 */
export function makeHome(engineHome: string, id: string): string {
  const folder = madeHomePath(engineHome, id);
  if (folder === undefined) throw new Error("That subscription's folder can't be named.");
  const parent = join(folder, "..");
  try {
    mkdirSync(parent, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  if (!lstatSync(parent).isDirectory()) {
    throw new Error("The app's folder for subscriptions isn't a folder.");
  }
  mkdirSync(folder, { mode: 0o700 });
  // The mode a mask may have narrowed, set as it is meant.
  chmodSync(folder, 0o700);
  return folder;
}

/**
 * How the removal of a subscription's own folder ended, as the record keeps it: `deleted`, it was
 * empty and is removed; `gone`, nothing was at its path; `kept`, left whole; `unchecked`, the
 * system would not let it be checked, so it is left as it is.
 */
export type MadeHomeEnd = "deleted" | "gone" | "kept" | "unchecked";

/**
 * Why it was left: `holds-files`, something is in it; `not-the-folder`, what is at its path is not
 * beyond doubt the folder the engine made (another folder, a link, a parent that is a link, a
 * folder confirmed in its place, or one the system gives no birth time to prove it by);
 * `unreachable`, it or its parent can't be reached, or a sign-in on it would not end, so it was
 * not looked at.
 */
export type MadeHomeReason = "holds-files" | "not-the-folder" | "unreachable";

/** How a removal ended, and why when it left the folder. */
export type MadeHomeResult = { end: MadeHomeEnd; reason?: MadeHomeReason };

const KEPT = (reason: MadeHomeReason): MadeHomeResult => ({
  end: reason === "unreachable" ? "unchecked" : "kept",
  reason,
});

/**
 * Removes a subscription's own folder when it is empty: only at the path the engine gives it, only
 * while it is beyond doubt the very folder the engine made (`made`, its identity when it was made,
 * which a confirm never changes; `sameFolder`) under a plain parent, never through a link. One
 * removal of an empty folder, never of anything in it: a folder that holds anything, even
 * something that appears while this runs, is kept whole.
 */
export function removeMadeHome(
  engineHome: string,
  subscriptionId: string,
  home: string,
  made: string | null,
): MadeHomeResult {
  const folder = madeHomePath(engineHome, subscriptionId);
  if (folder === undefined || home !== folder || made === null) return KEPT("not-the-folder");
  const parent = lstatOrCode(join(folder, ".."));
  if (typeof parent === "string")
    return parent === "ENOENT" ? { end: "gone" } : KEPT("unreachable");
  if (!parent.isDirectory()) return KEPT("not-the-folder");
  const found = lstatOrCode(folder);
  if (typeof found === "string") return found === "ENOENT" ? { end: "gone" } : KEPT("unreachable");
  // A link, a file, another folder put at the path, or one that can't be proven the one the engine
  // made, is not it.
  if (!found.isDirectory() || !sameFolder(made, found)) return KEPT("not-the-folder");
  try {
    // The folder alone: the system refuses it when anything is in it.
    rmdirSync(folder);
    return { end: "deleted" };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return { end: "gone" };
    // Something is in it, or came into it: kept whole, with whatever it holds.
    return KEPT(code === "ENOTEMPTY" || code === "EEXIST" ? "holds-files" : "unreachable");
  }
}

/** `removeMadeHome`'s end alone. */
export const deleteMadeHome = (
  engineHome: string,
  subscriptionId: string,
  home: string,
  made: string | null,
): MadeHomeEnd => removeMadeHome(engineHome, subscriptionId, home, made).end;

/** What is at `path`, not following a link; the system's code when it won't say. */
function lstatOrCode(path: string): BigIntStats | string {
  try {
    return lstatSync(path, { bigint: true });
  } catch (error) {
    return (error as NodeJS.ErrnoException).code ?? "unknown";
  }
}

/**
 * Whether a birth time this system gives is the folder's own even where it equals the change time.
 * A Mac always gives the folder's own. On Linux, Node reads it with `statx`, which gives the
 * folder's own or 0 where the file system keeps none; only where `statx` can't be used does it
 * give the change time in its place, and then for every read. So one read whose birth time is not
 * its change time proves it: `/proc`, which keeps no birth time, read without following a link
 * (`look`). Where that can't be read or proves nothing, and on any other system, it is not.
 */
export function birthTimesOwn(
  platform: NodeJS.Platform = process.platform,
  look: () => Pick<BigIntStats, "birthtimeNs" | "ctimeNs"> = () =>
    lstatSync("/proc", { bigint: true }),
): boolean {
  if (platform === "darwin") return true;
  if (platform !== "linux") return false;
  try {
    const found = look();
    return found.birthtimeNs !== found.ctimeNs;
  } catch {
    return false;
  }
}

let ownHere: boolean | undefined;
/** `birthTimesOwn` of this system, read once. */
const birthTimesOwnHere = (): boolean => (ownHere ??= birthTimesOwn());

/**
 * Which folder this is beyond its path: its inode, and its birth time, which tells apart a folder
 * made later that the file system gave the same inode. Not its device, which a remount, a restore
 * or a new computer changes for the person's own folder. Where the system keeps no birth time,
 * Node gives 0, or the change time, which moves as files are made inside: so unless the birth time
 * is known to be the folder's own (`own`, `birthTimesOwn`), one equal to the change time is kept as
 * 0, and a 0 leaves the inode. The folder's own stays as files are made inside, so it is kept as it
 * is.
 */
export const identityOf = (
  found: Pick<BigIntStats, "ino" | "birthtimeNs" | "ctimeNs">,
  own: boolean = birthTimesOwnHere(),
): string => {
  const unknown = found.birthtimeNs === found.ctimeNs && !own;
  return `${found.ino}:${unknown ? 0n : found.birthtimeNs}`;
};

/**
 * Whether `found` is, beyond doubt, the folder whose identity was kept: the same inode and the
 * same birth time, known both when it was kept and now. The kept identity's last two parts, so one
 * kept with its device in front, as one once was, compares the same. With no birth time to go by,
 * kept or read, it is not proven, whatever the inode.
 */
export function sameFolder(kept: string, found: Pick<BigIntStats, "ino" | "birthtimeNs">): boolean {
  const [ino, birth] = kept.split(":").slice(-2);
  return ino === String(found.ino) && found.birthtimeNs > 0n && birth === String(found.birthtimeNs);
}

/**
 * The identity of a folder the engine has just made, kept for its removal alone: its birth time as
 * the system gives it, even where that may be the change time. It is removed only while that time
 * reads the same, so a change time that has moved since keeps it; no birth time at all is a 0.
 */
export const madeIdentityOf = (found: Pick<BigIntStats, "ino" | "birthtimeNs">): string =>
  `${found.ino}:${found.birthtimeNs > 0n ? found.birthtimeNs : 0n}`;

export interface SubscriptionEffectOptions {
  /**
   * Ends the sign-in the engine started for a subscription, and waits a while for its program to
   * end: true once it has, or when none ran; false when it had not by the end of that wait.
   */
  readonly endSignIn?: (subscriptionId: string) => Promise<boolean>;
}

/**
 * The effect a removal of a subscription whose folder the engine made queues: a sign-in the engine
 * started for it ended first, then that folder removed when it is empty, once. A sign-in whose
 * program would not end leaves the folder unlooked at, `unchecked`. How it ended is reported, so
 * the record says so after the subscription is gone; it is never tried again.
 */
export function subscriptionEffectHandlers(
  engineHome: string,
  options: SubscriptionEffectOptions = {},
): Record<string, EffectHandler> {
  return {
    async "subscription.home.remove"(effect): Promise<EffectReport> {
      const { subscriptionId, home, made } = effect.payload;
      const id = String(subscriptionId);
      let result: MadeHomeResult;
      try {
        const ended = (await options.endSignIn?.(id)) ?? true;
        result = ended
          ? removeMadeHome(engineHome, id, String(home), typeof made === "string" ? made : null)
          : KEPT("unreachable");
      } catch {
        result = KEPT("unreachable");
      }
      return { kind: "subscription.home.cleaned", payload: { subscriptionId: id, ...result } };
    },
  };
}
