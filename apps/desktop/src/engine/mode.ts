// Which the desktop app runs on. Read by the main process and by the packaged checks, which walk
// the app as it starts.

/** The app runs on its engine. The gateway's path stays in the code, not taken, until it goes. */
export const ON_ENGINE: boolean = true;
