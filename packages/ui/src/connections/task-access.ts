// Turning on what "Set up a task" listed: one command for each access, in the order shown.

import type { Bot, ClawtrateBridge, ClawtrateState, HelloStamp } from "@clawtrate/core";
import { fits, missingFor, shortOf, TASK_WORDS, type Job, type Missing } from "./task-words.ts";
import { ACCESS_WORDS, changeFailed } from "./words.ts";

/** How long an answered change may take to show in the list before the next isn't tried. */
const SHOWN_MS = 5000;

/** The list as the engine has it now, short; null when the job can't be set up there any more. */
function listNow(
  state: ClawtrateState,
  job: Job,
  accountId: string,
  bot: Pick<Bot, "id" | "name">,
) {
  const offer = state.connection.google;
  const account = state.connections?.accounts.find(({ id }) => id === accountId);
  return account && fits(account, job, offer)
    ? shortOf(missingFor(account, bot, job, offer))
    : null;
}

/**
 * Turns each on. The first is held to the engine's state as the owner saw the list (`seen`). Each
 * change moves that state on, so the next goes only once the list shows exactly what is left of
 * the one the owner saw, and is held to the state that shows it. Anything else ends it there, with
 * the rest not tried. Answers what went wrong, or null.
 */
export async function turnOn(
  bridge: Pick<ClawtrateBridge, "invoke" | "getState" | "subscribe">,
  {
    job,
    accountId,
    bot,
    missing,
    seen,
    stamp,
  }: {
    job: Job;
    accountId: string;
    bot: Pick<Bot, "id" | "name">;
    missing: readonly Missing[];
    seen: number;
    stamp: HelloStamp;
  },
): Promise<string | null> {
  let reviewed = seen;
  for (const [at, { ability }] of missing.entries()) {
    try {
      await bridge.invoke({
        type: "setGoogleAccess",
        connectionId: accountId,
        botId: bot.id,
        abilities: [ability],
        mode: "allow",
        reviewed,
        stamp,
      });
    } catch (failure) {
      return changeFailed(failure);
    }
    const left = missing.slice(at + 1);
    if (left.length === 0) return null;
    const before = shortOf(missing.slice(at));
    const state = await until(bridge, (now) => listNow(now, job, accountId, bot) !== before);
    // The connection dropped, or the change never showed.
    if (!state?.connections) return ACCESS_WORDS.unknown;
    if (listNow(state, job, accountId, bot) !== shortOf(left)) return TASK_WORDS.changed;
    reviewed = state.connections.reviewed;
  }
  return null;
}

/** The first state that is `ready`, or null after `SHOWN_MS`. */
function until(
  bridge: Pick<ClawtrateBridge, "getState" | "subscribe">,
  ready: (state: ClawtrateState) => boolean,
): Promise<ClawtrateState | null> {
  return new Promise((done) => {
    const now = bridge.getState();
    if (ready(now)) return done(now);
    const end = (state: ClawtrateState | null) => {
      clearTimeout(timer);
      stop();
      done(state);
    };
    const timer = setTimeout(() => end(null), SHOWN_MS);
    const stop = bridge.subscribe((state) => {
      if (ready(state)) end(state);
    });
  });
}
