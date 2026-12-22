// The accounts engine: reads and writes of bots.md sections 3 to 11, run by
// the client on its connection. Its state is `ClawtrateState.accounts`. The
// collections it keeps are its own properties, registered in `owners.ts`.
//
// What the person types into a sign-in or the API key path is an argument of
// one request and is kept nowhere: not in the state, not in a field here, not
// in an error.

import { type MissingStep, type SignInState } from "./accounts.ts";

/** A write needs admin; the access bar asks for it (bots.md section 2). */
export class AdminNeededError extends Error {
  constructor(what: string) {
    super(`${what} needs admin access.`);
    this.name = "AdminNeededError";
  }
}

/** The picture write never went out, or the gateway denied it before publication. */
export class PictureSaveRefused extends Error {
  constructor(reason: unknown) {
    super(errorText(reason), { cause: reason });
    this.name = "PictureSaveRefused";
  }
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** A sign-in still under way on the gateway. */
export function isActive(signIn: SignInState): boolean {
  return (
    ["starting", "waiting", "entering", "checking"].includes(signIn.stage) && signIn.result === null
  );
}

/** A bot the gateway made, and what of its creation did not land. */
export type CreatedBot = {
  botId: string;
  missing: MissingStep[];
  /** On the engine, when it made the bot: with its id, which bot this is (#3734). */
  createdAt?: number;
  /**
   * The account, model and effort the first bot's account check left it on, which may differ
   * from those asked for. Given here because the bot list that shows them can reach an interface
   * after this result.
   */
  confirmed?: { account: string | null; provider: string; model: string; effort: string | null };
};
