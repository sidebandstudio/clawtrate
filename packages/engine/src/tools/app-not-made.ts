// What a bot is told to do once its app couldn't be looked at (#6955), after the engine's own
// sentence. The person reads that sentence alone, on the call's row: these words are taken off
// before the call is recorded.
const NEXT = "Try once more. If it fails again, tell the person that the app couldn't be made.";
export const APP_NOT_MADE = `There is no app yet. ${NEXT}`;
export const APP_NOT_CHANGED = `The app stays as it was. ${NEXT}`;

/** A failed call's words as the person is shown them. */
export const withoutAppNext = (detail: string): string =>
  detail.replace(` ${APP_NOT_MADE}`, "").replace(` ${APP_NOT_CHANGED}`, "");
