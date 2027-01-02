// Why an update of the engine wasn't made, by the word `clawtrate-engine update` refuses with: the
// reasons the app's update card (`packages/ui/src/engine-update.ts`), a bot's line in its chat
// (`asked-update.ts`) and `clawtrate-engine status` (`update-status.ts`) say in the same words. A bot
// calls the engine Clawtrate, so it has its own for those that name it. `status` is read later, so
// what may be otherwise by then it says in the past (`…Then`).

/** How long the engine waits for runs to finish before restarting for an update. */
export const UPDATE_BOT_WAIT_MINUTES = 10;

/** `now`: Update now is offered beside it. */
export const updateWaits = (now: boolean): string =>
  `Waiting up to ${UPDATE_BOT_WAIT_MINUTES} minutes for runs to finish. The restart stops any runs still in progress.` +
  (now ? " Update now stops them immediately." : "");

export const UPDATE_REASONS = {
  "no-feed": "Couldn't reach the update server.",
  "bad-signature":
    "The update server's answer wasn't signed by Clawtrate. Try again in a few minutes.",
  "bad-feed": "The update server's answer couldn't be read.",
  "bad-download": "The download didn't finish intact.",
  "bad-package": "The download didn't pass its checks, so it wasn't installed.",
} as const;

/** Those that name the engine. */
export const ENGINE_REASONS = {
  "no-file": "There's no engine release for this kind of computer yet.",
  "not-newer": "The newest release is older than this engine.",
} as const;
export const UPDATE_REASONS_THEN = {
  "bad-signature": "The update server's answer wasn't signed by Clawtrate.",
  "no-file": "There was no engine release for this kind of computer yet.",
  "not-newer": "The newest release was older than this engine.",
} as const;

/** Older engines have no update call. An engine unable to start its updater may be current. */
export const updateTooOld = (on: string) =>
  `Clawtrate ${on} is too old to update from here. Open it there: it offers the update.`;

export const updateUnsupported = (on: string) =>
  `Clawtrate ${on} can't start its updater. Update it the way it was installed.`;

/** Of the desktop app's own engine, which is part of the app there. `at`: " on mini-2", or nothing. */
export const updatedByApp = (at: string): string => `The Clawtrate app${at} updates it.`;
export const UPDATE_THE_APP = "Update the app there.";

/** `on`: "on mini-2". */
export const updateFileKept = (on: string): string =>
  `A file of the engine's ${on} couldn't be changed.`;

export const updateBackSaid = (computer: string, version: string): string =>
  `The new engine didn't start, so ${computer} went back to ${version}.`;

export const updateBusy = (on: string): string =>
  `Another install or update is already running ${on}.`;
export const updateBusyThen = (on: string): string =>
  `Another install or update was already running ${on}.`;

/** "about 2 GB", "about 300 MB": rounded up, so that so much is enough. */
const about = (bytes: number): string =>
  bytes > 9e8 ? `about ${Math.ceil(bytes / 1e9)} GB` : `about ${Math.ceil(bytes / 1e8) * 100} MB`;

/**
 * What keeps `file` from the engine, as a person reads it, from the system's `code`. Windows gives
 * one code for a file another program holds and for one this user may not change.
 */
export function fileBlocked(code: unknown, file: string, platform: string): string {
  if (code === "EBUSY") return `Another program is using ${file}.`;
  if (code === "EACCES" || code === "EPERM" || code === "EROFS")
    return platform === "win32" && code !== "EROFS"
      ? `Another program is using ${file}, or Clawtrate isn't allowed to change it.`
      : `Clawtrate isn't allowed to open or change ${file}.`;
  return `Clawtrate couldn't read or write ${file}.`;
}

export const MAKE_ROOM = "Make some room, then try again.";

/** The bytes an update needs free, and the bytes that are, as a look found both. */
export interface UpdateRoomSaid {
  readonly needed: number;
  readonly free: number;
}
/** `value` as such a look that found too little; undefined for anything else. */
export function roomSaid(value: unknown): UpdateRoomSaid | undefined {
  const { needed, free } = (value ?? {}) as { needed?: unknown; free?: unknown };
  if (!Number.isSafeInteger(needed) || !Number.isSafeInteger(free)) return undefined;
  const room = { needed: needed as number, free: free as number };
  return room.free >= 0 && room.free < room.needed ? room : undefined;
}

/** A disk's bytes as Finder counts them: whole MB, or GB with one decimal from 1 GB. */
const diskSize = (bytes: number, round: (value: number) => number): string => {
  const mb = round(bytes / 1e6);
  return mb < 1000 ? `${mb} MB` : `${round(bytes / 1e8) / 10} GB`;
};
/** Both in words. What is needed is rounded up and what is free down, so they never read as enough. */
export const roomSizes = ({ needed, free }: UpdateRoomSaid) => ({
  needed: diskSize(needed, Math.ceil),
  free: diskSize(free, Math.floor),
});

/** Why a downloaded update of the app waits here. `stays`: the version that goes on. */
export const updateNeedsRoom = (
  room: UpdateRoomSaid & { readonly full?: true },
  stays: string,
): string => {
  if (room.full) return `${updateDiskFull("on this device")} ${MAKE_ROOM}`;
  const { needed, free } = roomSizes(room);
  return `This update needs ${needed} free. You have ${free}. Clawtrate stays on ${stays} until then.`;
};

/**
 * `room`: what the engine there needs and has, from an engine that says it. `missing`: how many
 * bytes more have to be free, where it says only that.
 */
export const updateNoRoom = (
  on: string,
  missing: number | undefined,
  room?: UpdateRoomSaid,
): string => {
  if (room === undefined)
    return (
      `There isn't enough free space ${on} to back up your data before the update. ` +
      (missing === undefined ? MAKE_ROOM : `Free up ${about(missing)}, then try again.`)
    );
  const { needed, free } = roomSizes(room);
  return `This update needs ${needed} free ${on}. Only ${free} is free. ${MAKE_ROOM}`;
};

export const updateNoRoomThen = (on: string, missing: number | undefined): string =>
  `There wasn't enough free space ${on} to back up your data before the update.` +
  (missing === undefined ? "" : ` It needed ${about(missing)} more.`);

export const updateDiskFull = (on: string): string =>
  `There isn't enough free space ${on} for the update.`;
export const updateDiskFullThen = (on: string): string =>
  `There wasn't enough free space ${on} for the update.`;

/** The desktop app there runs the engine, and updates it with itself. */
export const updateInApp = (on: string): string =>
  `Open Clawtrate ${on}: it offers its own updates.`;

export const updateUnfinished = (on: string): string =>
  `An earlier update ${on} isn't finished. Try again in a minute.`;

const wentWrong = (computer: string): string => `Something went wrong while updating ${computer}.`;
/** The apps' own: a bot says it of the update there. */
export const updateUnexpected = (computer: string): string =>
  `${wentWrong(computer)} Try again in a minute.`;
/** `status`'s: the apps send a person there for this one, so it names the step it was at. */
const AT_STEP: Readonly<Record<string, string>> = {
  download: "downloading the update",
  check: "checking the download",
  place: "putting the new version in place",
};
export const updateUnexpectedAt = (step: string | undefined, computer: string): string =>
  step !== undefined && Object.hasOwn(AT_STEP, step)
    ? `Something went wrong while ${AT_STEP[step]}.`
    : wentWrong(computer);
