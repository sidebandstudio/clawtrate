// A Clawtrate opened from Downloads runs from a hidden read-only place macOS makes for it
// (App Translocation), where no update can replace it (#5730). Clawtrate offers to copy itself to
// Applications and opens the copy. It makes the copy itself, and not with Electron's
// `moveToApplicationsFolder`: that asks for a password, compares no versions and deletes the
// original (docs/decisions.md, "Moving to Applications").
import { execFile, spawn } from "node:child_process";
import { constants, existsSync, lstatSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { access, lstat, mkdir, mkdtemp, readdir, rename } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import type { ClawtrateState } from "@clawtrate/core";
import { PRODUCT_NAME } from "./identity.ts";
import { asksForPassword } from "./mac-install.ts";
import { rm } from "./update-tree-fs.ts";
import { isNewer, parseVersion } from "./update/version.ts";

/** Whether macOS runs the app from its hidden place. The name of the folder it is in says nothing. */
export const translocated = (path: string): boolean => path.includes("/AppTranslocation/");

export const APPLICATIONS_PLACE = `/Applications/${PRODUCT_NAME}.app`;

/**
 * What can be done from the hidden place. `offer`: move there. `same` and `newer`: this version or a
 * newer one is there already, whole, and stays. `finder`: only the person can, in Finder:
 * Applications can't be written to without a password, or what is called Clawtrate there isn't this
 * app, can't be read, or isn't whole, as while Finder still copies it.
 */
export type Place = "offer" | "same" | "newer" | "finder";

/** Runs a program of macOS's own and gives what it printed; it rejects when the program fails. */
export type Run = (file: string, args: string[]) => Promise<string>;

const COPY_MS = 5 * 60_000;
export const macRun =
  (signal: AbortSignal): Run =>
  async (file, args) =>
    (await promisify(execFile)(file, args, { signal, timeout: COPY_MS })).stdout;

/** The mark macOS puts on a download. */
const MARK = "com.apple.quarantine";
/** In that mark: a person put the app where it is, in Finder, so macOS runs it from there. */
const PUT_THERE = 0x100;

const STAGE = ".clawtrate-move-";

export interface Mover {
  look(): Promise<Place>;
  /** Whether Applications holds a whole copy to open in place of this one. */
  arrived(): Promise<boolean>;
  /** Copies the app beside its place, checks the copy and puts it there, or changes nothing. */
  move(mayGo: () => boolean): Promise<"moved" | "stayed" | "failed">;
  /** Whether `move` put the one there in this start. */
  moved(): boolean;
  /** Removes what a move that was cut short left in Applications. */
  clear(): Promise<void>;
}

export function applicationsMover(options: {
  /** The running bundle, in the hidden place. */
  app: string;
  version: string;
  folder?: string;
  run: Run;
  trash(path: string): Promise<void>;
}): Mover {
  const { app, version, folder = "/Applications", run, trash } = options;
  const name = `${PRODUCT_NAME}.app`;
  const place = join(folder, name);

  let kept: string | undefined;
  /**
   * What macOS holds this app's signature to, which every later version of it meets too. Read once,
   * at the first look: the person may move the app itself while it is open.
   */
  const requirement = async () => {
    if (kept) return kept;
    const said = await run("/usr/bin/codesign", ["-d", "-r-", app]);
    const found = /^(?:# )?designated => (.+)$/m.exec(said)?.[1];
    if (!found) throw new Error("The running app has no requirement.");
    return (kept = found);
  };

  /**
   * Whether macOS would run the app at `path` from the hidden place as well, such as one a script
   * put in Applications: opening that one would only bring this start back.
   */
  const hiddenToo = async (path: string) => {
    const mark = await run("/usr/bin/xattr", ["-p", MARK, path]).catch(() => null);
    return mark !== null && (Number.parseInt(mark, 16) & PUT_THERE) === 0;
  };

  const there = (path: string) =>
    lstat(path).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });

  // Not `--strict`, which refuses what Finder adds to an app.
  const ifWhole = async (found: "same" | "newer") => {
    await run("/usr/bin/codesign", ["--verify", "--deep", `-R=${await requirement()}`, place]);
    return found;
  };

  const look = async (): Promise<Place> => {
    try {
      const same = `-R=${await requirement()}`;
      const current = await there(place);
      if (!current) {
        // Refused, it rejects.
        await access(folder, constants.W_OK);
        return "offer";
      }
      if (!current.isDirectory()) return "finder";
      // Its main program alone says whose it is; its files are read only where it would be opened.
      await run("/usr/bin/codesign", ["--verify", "--ignore-resources", same, place]);
      const plist = join(place, "Contents", "Info.plist");
      const read = ["-extract", "CFBundleShortVersionString", "raw", "-o", "-", plist];
      const installed = parseVersion((await run("/usr/bin/plutil", read)).trim());
      const own = parseVersion(version);
      if (!installed || !own) return "finder";
      if (isNewer(installed, own)) return await ifWhole("newer");
      if (!isNewer(own, installed) && !(await hiddenToo(place))) return await ifWhole("same");
      return asksForPassword(place) ? "finder" : "offer";
    } catch {
      return "finder";
    }
  };

  const arrived = async () => {
    const found = await look();
    return found === "same" || found === "newer";
  };

  const clear = async () => {
    const left = await readdir(folder).catch(() => []);
    for (const entry of left.filter((each) => each.startsWith(STAGE))) {
      const stage = join(folder, entry);
      const found = await lstat(stage).catch(() => null);
      if (!found?.isDirectory() || found.uid !== process.getuid?.()) continue;
      try {
        const old = join(stage, "old", name);
        if (await there(old)) await ((await there(place)) ? trash(old) : rename(old, place));
        await rm(stage, { recursive: true, force: true });
      } catch {
        // Left for the next start.
      }
    }
  };

  let moved = false;
  const move = async (mayGo: () => boolean) => {
    let stage: string | undefined;
    try {
      await clear();
      const same = `-R=${await requirement()}`;
      stage = await mkdtemp(join(folder, STAGE));
      const [copy, old] = [join(stage, "new", name), join(stage, "old", name)];
      await mkdir(join(stage, "new"));
      await mkdir(join(stage, "old"));
      await run("/usr/bin/ditto", [app, copy]);
      // With the mark a download carries, macOS would run the copy from the hidden place as well.
      await run("/usr/bin/xattr", ["-d", "-r", MARK, copy]).catch(() => {});
      const marked = await run("/usr/bin/xattr", ["-p", MARK, copy]).then(
        () => true,
        () => false,
      );
      if (marked) return "failed";
      await run("/usr/bin/codesign", ["--verify", "--deep", "--strict", same, copy]);
      // Copying takes a while, and so may an answer: a bot may have begun to work, and what is in
      // Applications may have changed. That is looked at last.
      if (!mayGo()) return "stayed";
      if ((await look()) !== "offer") return "failed";
      const replaces = (await there(place)) !== null;
      if (replaces) await rename(place, old);
      try {
        await rename(copy, place);
      } catch {
        if (replaces) await rename(old, place);
        return "failed";
      }
      moved = true;
      // Moved, whatever becomes of the old one: `clear` tries again at the next start.
      if (replaces) await trash(old).catch(() => {});
      return "moved";
    } catch {
      return "failed";
    } finally {
      // An app still in there is the person's own: only an emptied folder goes.
      if (stage && !(await there(join(stage, "old", name)).catch(() => true)))
        await rm(stage, { recursive: true, force: true }).catch(() => {});
    }
  };

  return { look, arrived, move, moved: () => moved, clear };
}

const FINDER = "Quit Clawtrate and drag it to Applications in Finder.";
const DOCK = "If you opened it from your Dock, remove that icon and use the one in Applications.";
export type Question = { message: string; detail?: string; yes: string; no?: string };

/** What macOS's own dialog says, before and after a move. */
export const QUESTIONS = {
  offer: {
    message: "Move Clawtrate to Applications?",
    detail: "Updates need it there.",
    yes: "Move",
    no: "Not now",
  },
  newer: {
    message: "A newer Clawtrate is already in Applications.",
    detail: DOCK,
    yes: "Open it",
    no: "Not now",
  },
  same: {
    message: "Clawtrate is already in Applications.",
    detail: DOCK,
    yes: "Open it",
    no: "Not now",
  },
  finder: { message: FINDER, detail: "Updates need it there.", yes: "OK" },
  failed: { message: `Couldn't move it. ${FINDER}`, yes: "OK" },
} as const satisfies Record<string, Question>;

export interface MoveHost {
  /** Whether `yes` was pressed. */
  say(question: Question): Promise<boolean>;
  /** Clawtrate quits, or the Mac shuts down: nothing is asked, said or moved any more. */
  ending(): boolean;
  /**
   * Asks before stopping bots or losing unsaved work, once for the same work.
   * Calls `asks` just before showing the question.
   */
  mayGo(asks?: () => void): boolean;
  /** Shows that it moves, where no window says so, and gives what takes that away. */
  moving(): (() => void) | undefined;
  /** Quits, and opens the Clawtrate in Applications once this one is gone. */
  leave(moved: boolean): void;
}

const says = async (host: MoveHost, question: Question) =>
  !host.ending() && (await host.say(question));

/** A quicker move shows nothing: it would only flash. */
export const MOVING_AFTER_MS = 500;

/** Moves, or says why it couldn't. True: the app is quitting. */
async function moves(mover: Mover, host: MoveHost): Promise<boolean> {
  let away: (() => void) | undefined;
  const late = setTimeout(() => {
    if (!host.ending()) away = host.moving();
  }, MOVING_AFTER_MS);
  // It never stands beside a question.
  const gone = () => {
    clearTimeout(late);
    away?.();
    away = undefined;
  };
  const mayGo = () => host.mayGo(gone);
  const result = await mover.move(mayGo);
  // A bot may have begun to work meanwhile. A person who stays opens the copy later (`watchArrival`).
  if (result === "moved" && (host.ending() || mayGo())) {
    // What shows by now stays until the app is gone.
    clearTimeout(late);
    host.leave(true);
    return true;
  }
  gone();
  if (result !== "failed") return false;
  // One that came to Applications meanwhile is offered: this one dragged there would replace it.
  const place = await mover.look();
  if (place === "same" || place === "newer") return opensThatOne(place, mover, host);
  await says(host, QUESTIONS.failed);
  return false;
}

/** Offers the Clawtrate that is in Applications already. True: the app is quitting. */
async function opensThatOne(
  place: "same" | "newer",
  mover: Mover,
  host: MoveHost,
): Promise<boolean> {
  if (!(await says(host, QUESTIONS[place])) || !host.mayGo()) return false;
  host.leave(mover.moved());
  return true;
}

/**
 * What a start by hand asks, before the engine starts. Moving is offered once (`asked`); a Clawtrate
 * of this version or a newer one in Applications is said at every start. True: the app is quitting.
 */
export async function askAtStart(
  place: Place,
  mover: Mover,
  host: MoveHost,
  asked: { added(): boolean; mark(): boolean },
): Promise<boolean> {
  if (place === "same" || place === "newer") return opensThatOne(place, mover, host);
  if (asked.added()) return false;
  const yes = (await says(host, QUESTIONS[place])) && place === "offer";
  if (yes && (await moves(mover, host))) return true;
  // Cut short, it wasn't answered: the next start asks again.
  if (!host.ending()) asked.mark();
  return false;
}

/**
 * Move to Applications, pressed in Settings › Updates or in the update notice. `arrived`: the
 * button was Quit and open, which has asked already, but not to move one that is gone again.
 */
export async function moveWhenAsked(mover: Mover, host: MoveHost, arrived = false): Promise<void> {
  const place = await mover.look();
  if (arrived && (place === "same" || place === "newer")) {
    if (host.mayGo()) host.leave(mover.moved());
  } else if (place === "same" || place === "newer") await opensThatOne(place, mover, host);
  else if (place === "finder") await says(host, QUESTIONS.finder);
  else if ((!arrived || (await says(host, QUESTIONS.offer))) && host.mayGo())
    await moves(mover, host);
}

export const LOOK_AGAIN_MS = 3_000;

/**
 * For somebody who moves Clawtrate to Applications in Finder while it is open: opening it there only
 * brings this one forward. Call what this gives each time macOS does. It looks at most once every
 * three seconds and never twice at a time, makes up for a call in between with one more look, and
 * says once that a copy `arrived`.
 */
export function watchArrival(look: () => Promise<boolean>, arrived: () => void): () => void {
  let resting = false;
  let again = false;
  let done = false;
  const forward = () => {
    if (done) return;
    if (resting) {
      again = true;
      return;
    }
    resting = true;
    again = false;
    const looked = look().then(
      (found) => {
        done = found;
        if (found) arrived();
      },
      () => {},
    );
    const rested = new Promise((resolve) => setTimeout(resolve, LOOK_AGAIN_MS));
    void Promise.all([looked, rested]).then(() => {
      resting = false;
      if (again) forward();
    });
  };
  return forward;
}

/** Opens `app` once the process `pid` has ended: before that, macOS would bring this one forward. */
export function openAfterQuit(app: string, pid = process.pid): void {
  const wait =
    'while /bin/kill -0 "$1" 2>/dev/null; do /bin/sleep 0.1; done; exec /usr/bin/open "$2"';
  spawn("/bin/sh", ["-c", wait, "sh", String(pid), app], { detached: true, stdio: "ignore" })
    .on("error", () => {})
    .unref();
}

/** Kept in the data folder for the copy in Applications: that it was moved, and opened at login. */
export function keepMoved(path: string, atLogin: boolean): boolean {
  try {
    writeFileSync(path, atLogin ? "login" : "", { mode: 0o600 });
    return true;
  } catch {
    return false;
  }
}

/**
 * Whether this start follows a move, said once. `openAtLogin` adds the login item again, before what
 * `keepMoved` kept goes: a start cut short in between tries again.
 */
export function takeMoved(path: string, openAtLogin: () => void): boolean {
  if (!existsSync(path)) return false;
  try {
    if (readFileSync(path, "utf8") === "login") openAtLogin();
    rmSync(path, { force: true });
    return true;
  } catch {
    return false;
  }
}

/**
 * Keeps the link this copy was opened with and hasn't shown for the one in Applications, just before
 * it quits. In a file only this person can read: a link can carry a pairing code, and every user of
 * the Mac can read a command line.
 */
export function keepLink(path: string, link: string | null): void {
  try {
    rmSync(path, { force: true });
    if (link !== null) writeFileSync(path, link, { mode: 0o600, flag: "wx" });
  } catch {
    // The copy opens without it.
  }
}

const LINK_MS = 60_000;

/** That link, gone from the disk before it is used; unread for any other copy, or once a minute old. */
export function takeLink(path: string, inApplications: boolean): string | null {
  try {
    const age = Math.abs(Date.now() - lstatSync(path).mtimeMs);
    const link = inApplications && age < LINK_MS ? readFileSync(path, "utf8") : null;
    rmSync(path, { force: true });
    return link;
  } catch {
    return null;
  }
}

/**
 * What is said once after the move. `joined`: this Mac has a background engine, whose bots can use
 * the Mac only while one Clawtrate is on it. One that doesn't answer may have such a bot.
 */
export function movedLine(
  joined: boolean,
  background: Pick<ClawtrateState, "connection" | "bots"> | null,
): string {
  const uses =
    joined &&
    (background?.connection.status !== "connected" || background.bots.some((bot) => bot.canUseMac));
  return uses
    ? "Clawtrate is in Applications now. Delete the other copy, or your bots can't use this Mac."
    : "Clawtrate is in Applications now. You can delete the other copy.";
}
