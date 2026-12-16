// The words of the engine's first-run page, "What your bots run on". `where` is the computer the
// bots run on as the app says it: "this Mac", "this PC", or the computer's name.
import type { AgentInstallEnd, EngineAgentKind } from "@clawtrate/core";
import { atStart } from "../format.ts";

type Failure = Extract<AgentInstallEnd, { result: "failed" }>["reason"];

/** What each agent is, as the page names it. */
export const AGENT_FACTS: Readonly<
  Record<EngineAgentKind, { name: string; maker: string; plan: string; account: string }>
> = {
  claude: {
    name: "Claude Code",
    maker: "Anthropic",
    plan: "Your Claude plan",
    account: "Claude account",
  },
  codex: {
    name: "Codex",
    maker: "OpenAI",
    plan: "Your ChatGPT plan",
    account: "ChatGPT account",
  },
  opencode: {
    name: "OpenCode",
    maker: "OpenCode",
    plan: "Your providers in OpenCode",
    account: "OpenCode sign-in",
  },
  kiro: {
    name: "Kiro",
    maker: "Kiro",
    plan: "Your Kiro plan",
    account: "Kiro sign-in",
  },
  copilot: {
    name: "GitHub Copilot",
    maker: "GitHub",
    plan: "Your Copilot plan",
    account: "GitHub account",
  },
};

/**
 * The agents a person installs and signs in to in a terminal of their own: their row shows the
 * command to run and Check again.
 */
export const BY_HAND: readonly EngineAgentKind[] = ["opencode", "kiro", "copilot"];

/** Each publisher's own Windows setup instructions, for an installer PowerShell won't run. */
export const WINDOWS_HELP: Partial<Record<EngineAgentKind, string>> = {
  claude: "https://code.claude.com/docs/en/setup#install-on-native-windows",
  codex: "https://developers.openai.com/codex/cli",
};

/** How an install that didn't finish ended, first in its sentence. */
export const INSTALL_ENDS: Partial<Record<Failure, (name: string, where: string) => string>> = {
  "download-failed": () => "The download didn't finish.",
  "installer-failed": () => "Its installer stopped with an error.",
  "still-not-found": (name, where) =>
    `The installer finished, but ${name} still isn't on ${where}.`,
  "cannot-start": () => "The installer couldn't be started.",
  "blocked-by-policy": (_name, where) =>
    `The PowerShell policy on ${where} didn't let the installer run.`,
};

export const FIRST_RUN_WORDS = {
  welcome: "Welcome to Clawtrate",
  lead: "Your bots run on an agent you already have, on your own plan.",
  part: "What your bots run on",
  /** The row the agents that aren't on the computer fold under. */
  moreAgents: "More agents",
  setUpBoth: "Set up both",
  looking: (where: string) => `Looking on ${where}…`,
  notHere: (where: string) => `Not on ${where}.`,
  notYet: (where: string) =>
    `Not on ${where} yet. Install it with this command, then press Check again.`,
  signInByHand: "Not signed in yet. Sign in with this command, then press Check again.",
  planNotHere: (plan: string, where: string) => `${plan}. Not on ${where}.`,
  notSignedIn: "Not signed in",
  /** `where`: the machine the agent runs on, as `notHere` names it. */
  unreachable: (name: string, where: string) =>
    `${atStart(where)} won't let Clawtrate reach ${name}'s sign-in.`,
  unchecked: (name: string) => `Couldn't check ${name}.`,
  ready: "Ready",
  setUp: "Set up",
  signIn: "Sign in",
  checkAgain: "Check again",
  tryAgain: "Try again",
  cancel: "Cancel",
  copy: "Copy",
  showCommand: "Show command",
  hideCommand: "Hide command",
  step: (n: number) => `Step ${n} of 2`,
  installing: (name: string) => `Installing ${name}…`,
  checking: (name: string) => `Checking ${name}…`,
  installingLine: (maker: string) =>
    `With ${maker}'s own installer. It keeps going if you leave this page.`,
  installed: "Installed",
  install: (name: string) => `Install ${name}`,
  cantInstall: (where: string, maker: string, shell: string) =>
    `Clawtrate can't install it on ${where} yet. Run ${maker}'s command in ${shell}, then press Check again.`,
  unfinished: (maker: string, shell: string) =>
    `Its last install didn't finish. Run ${maker}'s command in ${shell}, then press Check again.`,
  didntInstall: (name: string) => `${name} didn't finish installing.`,
  tryOrRun: (name: string, shell: string) =>
    `Try again, or run ${name}'s command in ${shell}, then press Check again.`,
  otherInstall: "Another copy started the installer. Check again when it finishes.",
  installTimedOut: "The installer took too long.",
  // A saved PowerShell installer on Windows, set up by hand: its file, how to run it, and the
  // publisher's own instructions for when PowerShell won't.
  byHandWindows: (maker: string) =>
    `To set it up yourself, download ${maker}'s install.ps1, open PowerShell in the folder you saved it to and run the command below. If PowerShell won't run it, follow ${maker}'s Windows instructions instead. Then press Check again.`,
  // After that policy refused the saved file: the publisher's way, never one around the policy.
  blockedWindows: (name: string, maker: string) =>
    `Clawtrate doesn't change that setting. Follow ${maker}'s Windows instructions to install ${name}, then press Check again.`,
  downloadInstaller: (maker: string) => `Download ${maker}'s install.ps1`,
  windowsHelp: (maker: string) => `${maker}'s Windows instructions`,
  noAnswer: "Set up's answer didn't arrive",
  noAnswerLine:
    "The connection dropped before the engine answered, so the installer may still be running. Press Check again to see where it is.",
  slow: "Installing is taking longer than usual.",
  slowLine: "It may still finish by itself. Press Check again in a minute.",
  signInLater: (account: string) => `With your ${account}, in your browser.`,
  signInLine: (name: string) =>
    `${name} opens its sign-in page in your browser. Clawtrate never sees your sign-in.`,
  signingIn: (name: string) => `${name} is signing you in`,
  signingInLine: "Finish there. This turns to Ready when you're signed in.",
  waitingFor: (name: string) => `Waiting for ${name}`,
  signInDidnt: "Sign-in didn't finish.",
  signInDidntLine: (name: string) =>
    `Try again, or sign in inside ${name} itself, then press Check again.`,
  signInThere: (name: string) => `Sign in inside ${name} itself, then press Check again.`,
  // On another computer (a paired app): its name, and the sign-in by code.
  on: (where: string) => `On ${where}`,
  installedOn: (where: string) => `Installed on ${where}`,
  signInOn: (where: string) => `Sign in on ${where}`,
  pasteLine: (name: string) =>
    `${name}'s sign-in page opens here. Sign in, then paste the code it shows.`,
  openSignInPage: "Open sign-in page",
  pasteCode: "Paste the code",
  waitingForCode: "Waiting for the code",
  codeRefused: "That code didn't work. Open the sign-in page again for a new one.",
  deviceStart: "Sign in with a code on OpenAI's page.",
  deviceLine: "Enter this code on OpenAI's page.",
  openThePage: "Open the page",
  waitingForEntry: "Waiting for you to enter the code",
  expired: "This code has expired.",
  newCode: "Get a new code",
  // From a chat: a turn that ended because its agent is missing or signed out.
  cantAnswer: (bot: string) => `${bot} can't answer yet`,
  notSignedInOn: (name: string, where: string) => `${name} isn't signed in on ${where}.`,
  notOn: (name: string, where: string) => `${name} isn't on ${where}.`,
  // Its agent ready since: the turn can go again.
  readyOn: (name: string, where: string) => `${name} is ready on ${where}.`,
  // Settings' row that opens the page again, and its end once the first run is past.
  again: "What your bots run on",
  done: "Done",
  skip: "Skip for now",
  set: "You're set. Start makes your first bot.",
  start: "Start",
};
