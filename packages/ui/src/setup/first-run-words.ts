// The words of the engine's first-run page, "What your bots run on". `where` is the computer the
// bots run on as the app says it: "this Mac", "this PC", or the computer's name.
import type { AgentInstallEnd, EngineAgentKind } from "@clawtrate/core";
import { SETUP_PAGE } from "../bots/claude-plan-parts.tsx";

type Failure = Extract<AgentInstallEnd, { result: "failed" }>["reason"];

/** What each agent is, as the page names it. */
export const AGENT_FACTS: Readonly<
  Record<
    EngineAgentKind,
    { name: string; maker: string; plan: string; account: string; mark: string; page: string }
  >
> = {
  claude: {
    name: "Claude Code",
    maker: "Anthropic",
    plan: "Your Claude plan",
    account: "Claude account",
    mark: "C",
    page: SETUP_PAGE,
  },
  codex: {
    name: "Codex",
    maker: "OpenAI",
    plan: "Your ChatGPT plan",
    account: "ChatGPT account",
    mark: "⌘",
    page: "https://developers.openai.com/codex/cli",
  },
};

/** How an install that didn't finish ended, first in its sentence. */
export const INSTALL_ENDS: Partial<Record<Failure, (name: string, where: string) => string>> = {
  "download-failed": () => "The download didn't finish.",
  "installer-failed": () => "Its installer stopped with an error.",
  "still-not-found": (name, where) =>
    `The installer finished, but ${name} still isn't on ${where}.`,
  "cannot-start": () => "The installer couldn't be started.",
};

export const FIRST_RUN_WORDS = {
  welcome: "Welcome to Clawtrate",
  lead: "Your bots run on Claude Code or Codex, on a plan you already pay for.",
  part: "What your bots run on",
  setUpBoth: "Set up both",
  looking: (where: string) => `Looking on ${where}…`,
  notHere: (where: string) => `Not on ${where}`,
  planNotHere: (plan: string, where: string) => `${plan}. Not on ${where}.`,
  notSignedIn: "Not signed in",
  unchecked: (where: string) => `Couldn't check ${where}.`,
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
  installingLine: (maker: string) =>
    `With ${maker}'s own installer. It keeps going if you leave this page.`,
  installed: "Installed",
  install: (name: string) => `Install ${name}`,
  cantInstall: (where: string, maker: string, shell: string) =>
    `Clawtrate can't install it on ${where} yet. Run ${maker}'s command in ${shell}, then press Check again.`,
  unfinished: (maker: string, shell: string) =>
    `Its last install didn't finish. Run ${maker}'s command in ${shell}, then press Check again.`,
  didntInstall: (name: string) => `${name} didn't finish installing.`,
  tryOrPage: "Try again, or install it from",
  thenCheck: ", then press Check again.",
  setupPage: (name: string) => `${name}'s setup page`,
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
  skip: "Skip for now",
  set: "You're set. Start makes your first bot.",
  start: "Start",
};
