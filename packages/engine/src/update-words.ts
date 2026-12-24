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
