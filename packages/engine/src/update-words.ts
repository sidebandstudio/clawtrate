// Why an update of the engine wasn't made, by the word `clawtrate-engine update` refuses with: the
// reasons the app's update card (`packages/ui/src/engine-update.ts`) and a bot's line in its chat
// (`asked-update.ts`) say in the same words. The others name the engine, which a bot calls Clawtrate.

export const UPDATE_REASONS = {
  "no-feed": "Couldn't reach the update server.",
  "bad-signature": "The download wasn't signed by Clawtrate, so it wasn't installed.",
  "bad-feed": "The update server's answer couldn't be read.",
  "bad-download": "The download didn't finish intact.",
  "bad-package": "The download didn't pass its checks, so it wasn't installed.",
} as const;

/** `on`: "on mini-2". */
export const updateBusy = (on: string): string =>
  `Another install or update is already running ${on}.`;

/** "about 2 GB", "about 300 MB": rounded up, so that so much is enough. */
const about = (bytes: number): string =>
  bytes > 9e8 ? `about ${Math.ceil(bytes / 1e9)} GB` : `about ${Math.ceil(bytes / 1e8) * 100} MB`;

export const MAKE_ROOM = "Make some room, then try again.";

/** `missing`: how many bytes more have to be free, where the engine said it. */
export const updateNoRoom = (on: string, missing: number | undefined): string =>
  `There isn't enough free space ${on} to back up your data before the update. ` +
  (missing === undefined ? MAKE_ROOM : `Free up ${about(missing)}, then try again.`);

export const updateDiskFull = (on: string): string =>
  `There isn't enough free space ${on} for the update.`;

export const updateUnfinished = (on: string): string =>
  `An earlier update ${on} isn't finished. Try again in a minute.`;

/** The apps' own: a bot says it of the update there. */
export const updateUnexpected = (computer: string): string =>
  `Something went wrong while updating ${computer}. Try again in a minute.`;
