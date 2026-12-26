// Why an update of the engine wasn't made, by the word `clawtrate-engine update` refuses with: the
// reasons the app's update card (`packages/ui/src/engine-update.ts`), a bot's line in its chat
// (`asked-update.ts`) and `clawtrate-engine status` (`update-status.ts`) say in the same words. A bot
// calls the engine Clawtrate, so it has its own for those that name it. `status` is read later, so
// what may be otherwise by then it says in the past (`…Then`).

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

export const MAKE_ROOM = "Make some room, then try again.";

/** What blocks a start during an update, for both the app and `status`. */
export function startBlocked(detail: string | undefined): string | undefined {
  switch (detail) {
    case "note:ENOSPC":
      return "There isn't enough free space to finish the update. Free some space.";
    case "note:EBUSY":
    case "note:EPERM":
    case "note:EACCES":
      return "Clawtrate couldn't use a file it needs for the update. Another program may be using it. Close that program.";
    case "restore:ENOSPC":
      return "There isn't enough free space to put the records back as they were before the update. Free some space.";
    case "restore:EACCES":
    case "restore:EPERM":
    case "restore:EIO":
    case "restore:EBUSY":
      return "Clawtrate couldn't put the records back. Check that it can read the copy it made before the update and that no other program is using the files.";
    default:
      if (detail?.startsWith("note:")) {
        return "Clawtrate couldn't read or write a file it needs for the update. Check the disk.";
      }
      return detail?.startsWith("restore:")
        ? "Clawtrate couldn't put the records back as they were before the update."
        : undefined;
  }
}

/** `missing`: how many bytes more have to be free, where the engine said it. */
export const updateNoRoom = (on: string, missing: number | undefined): string =>
  `There isn't enough free space ${on} to back up your data before the update. ` +
  (missing === undefined ? MAKE_ROOM : `Free up ${about(missing)}, then try again.`);

export const updateNoRoomThen = (on: string, missing: number | undefined): string =>
  `There wasn't enough free space ${on} to back up your data before the update.` +
  (missing === undefined ? "" : ` It needed ${about(missing)} more.`);

export const updateDiskFull = (on: string): string =>
  `There isn't enough free space ${on} for the update.`;
export const updateDiskFullThen = (on: string): string =>
  `There wasn't enough free space ${on} for the update.`;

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
