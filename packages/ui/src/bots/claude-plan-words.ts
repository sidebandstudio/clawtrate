// The words of "Your Claude plan" (#1657), in one place so a test reads each exactly. They
// say plainly what it is: the person's own Claude plan, used through Claude Code on the Mac that
// runs their gateway. Neither name is the name of a Clawtrate feature, and nothing here suggests
// that either company stands behind Clawtrate.

import type { ClaudeCodeSetUpCause, ClaudeCodeUndo, ClaudePlanName } from "@clawtrate/core";

const capitalised = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);

export const CLAUDE_PLAN_WORDS = {
  /** Settings' row and its page, and the offer's card: one name, the tile's. */
  title: "Your Claude plan",
  /** Under the title of the tile's card, checked on this Mac: one grey sentence (rule 20). */
  entryLine: "Runs Claude Code on the Mac that runs your gateway.",
  /** Behind the "i" of every face of a card checked on this Mac (the desk's words). */
  planLimits: "Uses your Claude plan and its limits.",
  lead: "A bot can answer through Claude Code on the Mac that runs your gateway, on your own Claude plan. Clawtrate asks Claude Code whether it is signed in; it never sees or keeps the sign-in.",
  /** Until the host has answered: nothing of this Mac, a plan or a check (the desk's words). */
  checking: "Checking…",
  signedIn: (plan: ClaudePlanName | null) =>
    plan
      ? `Claude Code on this Mac is signed in to your Claude ${capitalised(plan)} plan.`
      : "Claude Code on this Mac is signed in to your Claude plan.",
  otherSignIn: "Claude Code on this Mac is signed in another way, not with a Claude plan.",
  unknown: "Couldn't check sign-in.",
  unavailable: "This works in Clawtrate for Mac, for a gateway on the same Mac.",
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
  /** The move confirmed by reading the config back: the setting, and nothing about a reply. */
  setToRun: (name: string, plan: ClaudePlanName | null) =>
    plan
      ? `${name} is set to run on your Claude ${capitalised(plan)} plan, through Claude Code on this Mac.`
      : `${name} is set to run on your Claude plan, through Claude Code on this Mac.`,
  tryIt: "Send a message to try it.",
  message: (name: string) => `Message ${name}`,
  notApplied: (name: string) => `The gateway took the change to ${name} but hasn't applied it yet.`,
  unknownApplied: (name: string) =>
    `The gateway took the change to ${name}, but Clawtrate couldn't read whether it applied.`,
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
  // The state first, then in grey what to do (the product desk's words, rule 9).
  offerNotFound: "Claude Code wasn't found on this Mac.",
  offerNotFoundHint:
    "To use your Claude plan, install Claude Code and sign in to it, then press Check again.",
  offerSignedOut: "Claude Code on this Mac isn't signed in.",
  offerOtherHint:
    "To use your plan, sign in with your Claude account in Claude Code itself, then press Check again.",
  /**
   * Sign in, where Claude Code is installed and signed out (the product desk's words, rule 10): it
   * starts Claude Code's own sign-in, which opens its page in the browser; the card says only what
   * the app can know.
   */
  signIn: "Sign in",
  /** One grey sentence on the card (rule 20); the second behind its "i". */
  signInHint: "Sign in opens its sign-in page in your browser.",
  signInPrivate: "Clawtrate never sees your sign-in.",
  signInWaiting: "Finish the sign-in in your browser. If no page opened, press Cancel.",
  cancel: "Cancel",
  signInUnfinished: "Sign-in didn't finish.",
  signInUnfinishedHint:
    "Try again, or sign in with your Claude account in Claude Code itself, then press Check again.",
  /**
   * Set up, where Claude Code isn't found (the product desk's words, rule 10): it installs Claude
   * Code from Anthropic, an install that keeps going if the person leaves; the card says only
   * what the app can know of its end.
   */
  setUpHint: "Set up installs it from Anthropic, to use your Claude plan.",
  setUp: "Set up",
  installing: "Installing Claude Code…",
  installingHint: "It keeps going if you leave this page.",
  setUpUnfinished: "Claude Code didn't finish installing.",
  setUpRetryHint: "Try again, or install it from Claude Code's setup page, then press Check again.",
  setUpNoRetryHint: "Install it from Claude Code's setup page, then press Check again.",
  /** Behind the "i" of a download that failed, since the card's grey line holds one sentence (rule 20). */
  setUpNetworkCheck: "Check this Mac's internet connection.",
  tryAgain: "Try again",
  /** The cause, in plain words, when the end the app saw gave one (provisional, rule 10). */
  setUpCause: (cause: ClaudeCodeSetUpCause): string =>
    cause.kind === "network"
      ? "The installer couldn't be downloaded."
      : cause.kind === "room"
        ? "This Mac doesn't have enough free space for the install."
        : "This Mac didn't allow the installer to start.",
  /** Claude's tile among the plans, where the host can look; it opens the card (rule 11). */
  tileName: "Your Claude plan",
  backToProviders: "Back to providers",
  offerSetupLink: "Claude Code's setup page",
  offerSignInLink: "Signing in to Claude Code",
  /** Said beside each link: where it goes, and that it leaves Clawtrate. */
  offerWhere: "code.claude.com, opens in your browser",
  /**
   * Undo of a bot made on the plan: it never ran any other way, so it isn't "as before". It is
   * off Claude Code, with no account that can answer yet; nothing of it is removed.
   */
  undoneMade: (name: string) =>
    `${name} is no longer on your Claude plan, and has no account that can answer yet.`,
  /** Undo of a bot made on the plan, where the gateway's own default still routes its model. */
  undoneMadeDefault: (name: string) =>
    `${name} no longer has its own setting for your Claude plan. It still runs through Claude Code, because that is this gateway's default.`,
  /** A bot made on the plan that was never moved onto it (the plan gone before the move). */
  madeNotMoved: (name: string) =>
    `${name} isn't on your Claude plan, and has no account that can answer yet.`,
  /** The plan chosen as the account of a bot not made yet (first-bot setup, New bot): a row. */
  planChosen: (plan: ClaudePlanName | null) =>
    plan ? `Your Claude ${capitalised(plan)} plan` : "Your Claude plan",
  planChosenLine: "Through Claude Code on this Mac.",
  /** The plan found, first on the page where a bot has no account: its row's grey line and button. */
  foundLine: "Ready through Claude Code on this Mac.",
  useFound: "Use",
  connectAccount: "Connect an account",
  deleteBot: "Delete bot…",
  /**
   * A gateway the desktop app can't prove is on this Mac (F-681, the product desk's words): it
   * can't check Claude Code there, says so, and moves a bot unchecked. Nothing here says "this
   * Mac", names a plan, or claims the bot runs free of per-token charges.
   */
  elsewhere: {
    /** Under the title, and the Settings row's grey line. */
    line: "Runs Claude Code on the computer that runs your gateway.",
    card: "Clawtrate can't check Claude Code on the gateway's computer.",
    hint: "If Claude Code is installed and signed in there, a bot can run on it.",
    use: "Use",
    setToRun: (name: string) =>
      `${name} is set to run through Claude Code on the computer that runs your gateway.`,
    /** The card after Use: one grey sentence (rule 20), and what it costs behind its "i". */
    signedWith: "It uses whatever Claude Code is signed in with there.",
    costs: "A Claude plan uses the plan's limits; an API key is billed per token.",
    /** The "i"'s name, said by a screen reader as "About what it costs". */
    costsAbout: "what it costs",
    /** The plan chosen as the account of a bot not made yet: its row's grey line. */
    chosenLine: "Through Claude Code on the computer that runs your gateway.",
    /** First-bot setup's and New bot's outcomes where nothing was checked (the desk's words). */
    undoneMade: (name: string) =>
      `${name} is no longer set to run through Claude Code, and has no account that can answer yet.`,
    undoneMadeDefault: (name: string) =>
      `${name} no longer has its own setting for Claude Code. It is still set to run through Claude Code, because that is this gateway's default.`,
    madeNotMoved: (name: string) =>
      `${name} isn't set to run through Claude Code, and has no account that can answer yet.`,
  },
} as const;
