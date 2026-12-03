// The words of "Use an existing sign-in" (#1657), in one place so a test reads each exactly. They
// say plainly what it is: the person's own Claude plan, used through Claude Code on the Mac that
// runs their gateway. Neither name is the name of a Clawtrate feature, and nothing here suggests
// that either company stands behind Clawtrate.

import { REPLY_CHECK_LABEL, type ClaudeCodeUndo } from "@clawtrate/core";

const capitalised = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);

export const CLAUDE_PLAN_WORDS = {
  title: "Use an existing sign-in",
  entryLine:
    "Runs Claude Code on the Mac that runs your gateway. Uses your Claude plan and its limits.",
  lead: "A bot can answer through Claude Code on the Mac that runs your gateway, on your own Claude plan. Clawtrate asks Claude Code whether it is signed in; it never sees or keeps the sign-in.",
  checking: "Looking for Claude Code on this Mac…",
  signedIn: (plan: string | null) =>
    plan
      ? `Claude Code on this Mac is signed in to your Claude plan (${capitalised(plan)}).`
      : "Claude Code on this Mac is signed in to your Claude plan.",
  notFound: "Claude Code wasn't found on the Mac that runs this gateway.",
  install: "Install it as Anthropic describes, sign in with your Claude account, then check again.",
  signedOut: "Sign in to Claude Code on the gateway Mac to use your plan.",
  otherSignIn: "Claude Code on this Mac is signed in another way, not with a Claude plan.",
  signIn:
    "In Terminal on this Mac, run claude auth login and sign in with your Claude account, then check again.",
  unknown: "Couldn't check sign-in.",
  unavailable: "This works in Clawtrate for Mac, for a gateway on the same Mac.",
  setupLink: "Anthropic's setup instructions",
  signInLink: "Signing in to Claude Code",
  checkAgain: "Check again",
  changesTitle: "What changes for the bot",
  changes: [
    "It answers through Claude Code on this Mac, using your plan and its limits.",
    "Tools that need their own API key, such as making pictures, won't work for it.",
    "It answers only while this Mac is on and Claude Code stays signed in.",
    "Its routines run on your plan too.",
  ],
  botLabel: "Bot",
  use: "Use this sign-in",
  needsAdmin: "Changing a bot's account needs admin access.",
  noBots: "There is no bot to use it for yet.",
  pointing: (name: string) => `Pointing ${name} at Claude Code…`,
  asking: (name: string) => `Asking ${name} for a first reply…`,
  replied: (name: string) => `${name} answered through your Claude plan.`,
  noReply: (name: string) => `${name} didn't answer through Claude Code.`,
  unclear: (name: string) =>
    `Clawtrate can't tell whether ${name}'s reply came through your Claude plan: the gateway changed.`,
  unconfirmed: (name: string) =>
    `${name} replied, but the gateway didn't say what answered, so Clawtrate can't confirm it was your Claude plan.`,
  otherRuntime: (name: string) =>
    `${name} replied, but the gateway says it didn't answer through Claude Code. Its settings may have been changed since.`,
  notApplied: (name: string) =>
    `The gateway took the change to ${name} but hasn't applied it yet, so no reply was asked for.`,
  unknownApplied: (name: string) =>
    `The gateway took the change to ${name}, but Clawtrate couldn't read whether it applied.`,
  notAsked: (name: string) =>
    `${name} now runs through Claude Code, but its first reply couldn't be asked for.`,
  where: (name: string, replied: boolean) =>
    replied
      ? `The reply is in a new task under ${name}, "${REPLY_CHECK_LABEL}".`
      : `The new task under ${name}, "${REPLY_CHECK_LABEL}", says why.`,
  undo: "Undo",
  undone: (name: string, undo: ClaudeCodeUndo) =>
    undo.kept.length > 0
      ? `Put back what was still as it was left. ${name}'s ${undo.kept.includes("model") ? "model" : "way of running its model"} was changed since, so it stays as it is.`
      : undo.restored
        ? `Put back. ${name} runs as it did before.`
        : `Sent back, but Clawtrate couldn't read ${name}'s settings to confirm they are as before.`,
  back: "Back",
  // Where a person with no account that can answer is stuck (first-bot setup, New bot, and the
  // Connect page a message that couldn't run leads to): the same choice, and one plain sentence
  // for what they do when Claude Code isn't there or isn't signed in.
  offerNotFound:
    "To use your Claude plan instead, install Claude Code on this Mac and sign in to it there, then come back and press Check again.",
  offerSignedOut:
    "To use your Claude plan instead, sign in to Claude Code on this Mac, in Claude Code itself, then come back and press Check again.",
  offerOther:
    "Claude Code on this Mac is signed in another way, not with a Claude plan. To use your plan instead, sign in to it with your Claude account, in Claude Code itself, then come back and press Check again.",
  offerSetupLink: "Claude Code's setup page",
  offerSignInLink: "Signing in to Claude Code",
  /** Said beside each link: where it goes, and that it leaves Clawtrate. */
  offerWhere: "code.claude.com, opens in your browser",
  making: (name: string) => `Making ${name} and pointing it at Claude Code…`,
  notWhole: (name: string) =>
    `${name} was made, but not finished, so it wasn't pointed at Claude Code. Finish it first.`,
  open: (name: string) => `Open ${name}`,
} as const;
