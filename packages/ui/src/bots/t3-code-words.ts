import {
  signedIn,
  type T3AddressProblem,
  type T3CodeState,
  type T3CodeView,
  type T3Outcome,
} from "@clawtrate/core";

export const T3_ADDRESS_WORDS: Record<T3AddressProblem, string> = {
  empty: "Enter T3 Code's MCP URL.",
  "own-port": "A development build never uses T3 Code's own port.",
  "too-long": "That address is too long.",
  "not-an-address": "That isn't an address the gateway can use.",
  "not-secure": "Use an https address, or http on the gateway's own machine.",
  "not-plain": "Use the address alone, with no name, password, ? or #.",
};

/** The desktop's words for an address, which names it as a person sees it, not by its path. */
export const T3_DESKTOP_ADDRESS_WORDS: Record<T3AddressProblem, string> = {
  ...T3_ADDRESS_WORDS,
  empty: "Enter T3 Code's address.",
};

/** What a refused write says, in a person's words. */
export function t3Refusal(
  outcome: Extract<T3Outcome, { status: "refused" }>,
  words: Record<T3AddressProblem, string> = T3_ADDRESS_WORDS,
): string {
  switch (outcome.reason) {
    case "address":
      return outcome.problem ? words[outcome.problem] : words.empty;
    case "theirs":
      return "A T3 Code server Clawtrate didn't add is on the gateway. Nothing changed.";
    case "nothing":
      return "T3 Code isn't on the gateway. Nothing changed.";
    case "no-hash":
      return "The gateway didn't say which version of its settings it read, so nothing was written.";
    case "no-receipts":
      return "This connection keeps no preferences on the gateway, so Clawtrate can't keep its record of T3 Code. Nothing changed.";
    case "gateway":
      return `The gateway refused it: ${outcome.message ?? "no reason given"}. Nothing changed.`;
  }
}

/** How this run's last attempt ended, when it ended without a sign-in. */
export type T3Ended = T3CodeState["ended"];

export type T3Shown =
  | "not-connected"
  | "approving"
  | "on"
  | "connected"
  | "expired"
  | "not-completed"
  | "unreachable"
  | "needs-update"
  | "unapplied"
  | "theirs";

/**
 * The part's one state. An open sign-in window has its own state while the server is on.
 */
export function t3Shown(
  view: T3CodeView,
  now: number,
  approving: boolean,
  ended: T3Ended,
): T3Shown {
  if (view.on) return approving && view.entry === "ours" ? "approving" : "on";
  if (view.entry === "theirs") return "theirs";
  if (view.entry === "ours" && !view.applied) return "unapplied";
  if (view.entry === "ours" && view.signedInAt !== null)
    return signedIn(view, now) ? "connected" : "expired";
  if (view.linkSignIn === false) return "needs-update";
  return ended ?? "not-connected";
}

/** The desktop card's waiting line: it stands alone under the steps, so it names T3 Code. The phone's row says the rest. */
export const T3_CARD_WAITING = "T3 Code is on at this gateway for the sign-in.";

export const T3_STATE_WORDS: Record<T3Shown, string> = {
  "not-connected": "Not connected",
  approving: "On at this gateway for the sign-in",
  on: "On",
  connected: "Connected",
  expired: "Sign-in expired",
  "not-completed": "Sign-in wasn't completed",
  unreachable:
    "The gateway couldn't start the sign-in at this address. Check that the address opens T3 Code on the gateway's computer.",
  "needs-update": "OpenClaw needs an update for this",
  unapplied: "Saved, not applied yet",
  theirs: "Added outside Clawtrate",
};
