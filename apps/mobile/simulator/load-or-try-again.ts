import { CONVERSATION_WORDS } from "../src/presentation/conversation-words.ts";
import { lit, waitFor, type ReportLine, type Step } from "./harness.ts";

// Give the initial load and the single retry the same deadline.
export const LOAD_WAIT_MS = 90_000;
/** The flow that taps Try again when the task couldn't load, as Maestro's output names it. */
export const TRY_AGAIN_FLOW = "Try again when the task could not load";
/** The tap on Try again in that flow. */
const TRY_AGAIN_TAP = "Tap Try again, once";
/** The wait after it, where a second failure to load fails the steps. */
export const LOADED_AGAIN = "The task loads after Try again; a second failure ends here";

/**
 * Wait until the open task shows `shown` or says it could not load. On that failure, tap Try
 * again once and wait for `shown` (#843). A second failure fails the steps there. The steps find
 * Try again by its id alone, which it keeps whether it reads "Try again" or "Retrying…", and wait
 * only for `shown` after the tap, whether the chat shows it loading or keeps its failure meanwhile.
 */
export function loadOrTryAgain(shown: string): Step[] {
  return [
    waitFor(`(?:${shown}|${lit(CONVERSATION_WORDS.loadFailed)})`, LOAD_WAIT_MS),
    {
      runFlow: {
        when: { visible: { id: "chat-try-again" } },
        commands: [
          { tapOn: { id: "chat-try-again", label: TRY_AGAIN_TAP } },
          { extendedWaitUntil: { visible: shown, timeout: LOAD_WAIT_MS, label: LOADED_AGAIN } },
        ],
        label: TRY_AGAIN_FLOW,
      },
    },
  ];
}

/**
 * The run's notice when `loadOrTryAgain`'s steps, which passed with `output`, tapped Try again;
 * null when the task loaded at once. When Maestro's output says neither, a warning says so.
 */
export function triedAgain(output: string): ReportLine | null {
  if (output.includes(`${TRY_AGAIN_FLOW}... SKIPPED`)) return null;
  if (output.includes(`${TRY_AGAIN_TAP}... COMPLETED`))
    return {
      message:
        "F-020's first open: the task could not load in time, and one tap on Try again loaded it",
      type: "notice",
    };
  return {
    message: "Maestro's output didn't say whether F-020's first open needed Try again",
    type: "warning",
  };
}
