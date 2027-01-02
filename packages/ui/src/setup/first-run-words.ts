// The words of the engine's first-run page, "What your bots run on". `where` is the computer the
// bots run on as the app says it: "this Mac", "this PC", or the computer's name.
import {
  DEFAULT_MODEL,
  type CatalogModel,
  type AgentInstallEnd,
  type EngineAgent,
  type EngineAgentKind,
  type InstallStep,
  type SignInAccount,
} from "@clawtrate/core";
import { atStart } from "../format.ts";

/** Whether the engine can start the sign-in of `row`'s agent, in any way. */
export const startsSignIn = (row: EngineAgent | undefined): boolean =>
  row !== undefined && (row.canSignIn || row.signsInBy !== undefined);

/**
 * An agent whose version there runs no bot, too old or not tried yet, or that doesn't start since
 * an update failed: nothing else of it counts.
 */
export const isOff = (row: EngineAgent): boolean =>
  (row.programNeeds === "runs" || row.programUntried !== undefined || row.updateBroke === true) &&
  row.state !== "not-found" &&
  row.state !== "looking";

/** The engine shows an install under way: its installer running, or its own step before or after. */
export const installs = (row: EngineAgent): boolean =>
  row.installing || row.installStep !== undefined;

type Failure = Extract<AgentInstallEnd, { result: "failed" }>["reason"];

/**
 * What each agent is, as the page names it. `needs`: the account it takes and whether that can be
 * free, as its maker says it, for a person who hasn't set it up yet.
 */
export const AGENT_FACTS: Readonly<
  Record<
    EngineAgentKind,
    { name: string; maker: string; plan: string; needs: string; account: string }
  >
> = {
  claude: {
    name: "Claude Code",
    maker: "Anthropic",
    plan: "Your Claude plan",
    needs: "Needs a paid Claude plan",
    account: "Claude account",
  },
  codex: {
    name: "Codex",
    maker: "OpenAI",
    plan: "Your ChatGPT plan",
    needs: "Works with any ChatGPT plan, even the free one",
    account: "ChatGPT account",
  },
  opencode: {
    name: "OpenCode",
    maker: "OpenCode",
    plan: "Your providers in OpenCode",
    needs: "Use OpenCode without an account or with your own provider",
    account: "OpenCode sign-in",
  },
  kiro: {
    name: "Kiro",
    maker: "Kiro",
    plan: "Your Kiro plan",
    needs: "Needs a Kiro account, free or paid",
    account: "Kiro sign-in",
  },
  copilot: {
    name: "GitHub Copilot",
    maker: "GitHub",
    plan: "Your Copilot plan",
    needs: "Needs a GitHub account with Copilot, free or paid",
    account: "GitHub account",
  },
};

/**
 * Whether an install's command is npm's on a Windows PC, which comes with Node.js. Only `npm.cmd`
 * says so: up to v0.2.243 an engine on a Mac or Linux gave a line that starts with `npm` too.
 */
export const usesNpm = (command: string): boolean => /^npm\.cmd /u.test(command);

/** Whether an install's command is for Windows' PowerShell: the row says nothing else of its system. */
export const onWindows = (command: string | null): boolean =>
  command !== null && /^(?:npm\.cmd|winget) |\| iex$/u.test(command);

/** An agent's program that is there and doesn't start, while nothing installs it. */
export const isBroken = (row: EngineAgent): boolean =>
  row.doesntStart === true && row.state === "unchecked" && !installs(row);

/** Above its command on Windows: which program it is, for one whose maker has a desktop app too. */
export const NOT_THE_APP: Partial<Record<EngineAgentKind, string>> = {
  claude:
    "Clawtrate uses Claude Code, not the Claude desktop app. Run this in PowerShell, then press Check again.",
  codex:
    "Clawtrate uses Codex, not the ChatGPT desktop app. Run this in PowerShell, then press Check again.",
};

/**
 * An agent that isn't there and whose row leads with its command: Claude Code, Codex and OpenCode on
 * Windows. The pages of the first two offer a desktop app first, which Clawtrate doesn't use.
 * OpenCode's is a list of loose files, which no look finds where a person unpacks them.
 */
export const leadsWithCommand = (
  row: Pick<EngineAgent, "agent" | "state" | "canInstall" | "installCommand">,
): boolean =>
  (row.agent in NOT_THE_APP || row.agent === "opencode") &&
  row.state === "not-found" &&
  !row.canInstall &&
  onWindows(row.installCommand);

/** Agents with a separate setup row when the engine cannot start the next step. */
export const BY_HAND: readonly EngineAgentKind[] = ["opencode", "kiro", "copilot"];

/** Why there is no install yet, under its title. `during`: the last step its installer named. */
export const INSTALL_ENDS: Partial<
  Record<Failure, (name: string, where: string, during?: InstallStep) => string>
> = {
  "download-failed": (_name, where) =>
    `The download didn't finish. Check the internet connection on ${where}.`,
  "installer-failed": (_name, _where, during) =>
    `Its installer stopped with an error${
      during === "download"
        ? " while downloading"
        : during === "place"
          ? " while putting it in place"
          : ""
    }.`,
  "still-not-found": (name, where) =>
    `The installer finished, but ${name} still isn't on ${where}.`,
  "cannot-start": () => "The installer couldn't be started.",
  unfinished: () => "Its last install was cut off.",
  busy: () => "Try again in a few minutes.",
};

/** An older engine sends only the line shown under the model. A new look with no prices
 * overrides that line, which can still describe the last price the agent gave. */
export const modelPrice = (model: CatalogModel) =>
  model.price ?? (/^Free(?:\.|$)/u.test(model.note ?? "") ? "free" : "unknown");

export function openCodePrice(models: readonly CatalogModel[]) {
  const listed = models.filter((each) => each.provider === "opencode" && each.id !== DEFAULT_MODEL);
  if (listed.some((each) => modelPrice(each) === "paid")) return "paid";
  return listed.length > 0 && listed.every((each) => modelPrice(each) === "free")
    ? "free"
    : "unknown";
}

/** When the engine ends a sign-in on its own computer that nobody finished (`SIGN_IN_LIMIT_MS`). */
export const SIGN_IN_MINUTES = 10;

export const FIRST_RUN_WORDS = {
  welcome: "Welcome to Clawtrate",
  lead: "Your bots run on an agent on your computer.",
  leadOpenCode: "Use your own plan or use OpenCode without an account.",
  /** While none of the programs is on the computer, and until the first one set up is ready. */
  leadNone: (openCode: boolean, folded: readonly EngineAgentKind[]) =>
    openCode
      ? `Use your Claude or ChatGPT plan, or choose OpenCode${folded.includes("opencode") ? " under More agents" : ""}.`
      : "Your bots run on your own Claude or ChatGPT plan. Set up the one you have.",
  part: "What your bots run on",
  /** The row the agents that aren't on the computer fold under. */
  moreAgents: "More agents",
  setUpBoth: "Set up both",
  setUpPair: "Set up Claude Code and Codex",
  looking: (where: string) => `Looking on ${where}…`,
  notHere: (where: string) => `Not on ${where}.`,
  notYet: (where: string) =>
    `Not on ${where} yet. Install it with this command, then press Check again.`,
  signInByHand: "Not signed in yet. Sign in with this command, then press Check again.",
  notSignedIn: "Not signed in",
  /** `where`: the machine the agent runs on, as `notHere` names it. */
  unreachable: (name: string, where: string) =>
    `${atStart(where)} won't let Clawtrate reach ${name}'s sign-in.`,
  unchecked: (name: string) => `Couldn't check ${name}.`,
  /** The same, where the engine says its program ran out of time. */
  uncheckedInTime: (name: string) => `Couldn't check ${name}. It took too long to answer.`,
  untried: (name: string, version: number) => `${name} ${version} doesn't work with Clawtrate yet.`,
  updateFirst: (name: string, computer: string) => `${name} on ${computer} needs an update.`,
  update: "Update",
  /** Above Update, for a version whose chats the new one doesn't take over. */
  losesChats: (name: string, computer: string) =>
    `Any chats you had in ${name} itself won't show there after this update. Their files stay on ${computer}.`,
  updating: (name: string) => `Updating ${name}…`,
  /** While Update waits for bots at work on it, as the engine's own update says it. */
  updatesOnce: (name: string, bots: { who: string; one: boolean } | null) =>
    bots === null
      ? `${name} updates once the bots finish.`
      : `${name} updates once ${bots.who} ${bots.one ? "finishes" : "finish"}.`,
  /** Then, for the ones that go on only once somebody answers. */
  waitForAnswer: ({ who, one }: { who: string; one: boolean }) =>
    `${who} ${one ? "is" : "are"} waiting for an answer.`,
  didntUpdate: (name: string) => `${name} didn't update.`,
  brokeUpdating: (name: string) => `${name} didn't update, and now it doesn't start.`,
  updateByHand: "Run this command in Terminal, then press Check again.",
  updateInPowerShell: "Run this in PowerShell to update it, then press Check again.",
  /** Once Check again found the same copy as before, not updated or, not starting, not changed. */
  oldCopyFirst:
    "Clawtrate still finds the old copy first. Update it the way you installed it, or remove it.",
  /**
   * Once bots run on OpenCode 2, this becomes "Homebrew installed this copy, so it updates there."
   * with `brew upgrade opencode` under Other ways.
   */
  homebrewAhead:
    "Homebrew installed this copy, and it now only has OpenCode 2, which can't run a bot yet.",
  /** `later`: any later version will do too. */
  updateYourself: (name: string, version: string, later = false) =>
    `Clawtrate can't update this copy of ${name}. Update it to version ${version}${later ? " or later" : ""} the way you installed it, then press Check again.`,
  ready: "Ready",
  needsPlan: "Needs a paid plan",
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
  /** In place of `installing`, while the engine knows the step; `size` only when it is given. */
  installStep: {
    fetch: (_name, maker) => `Getting ${maker}'s installer…`,
    download: (name, _maker, size?: string) =>
      `Downloading ${name}${size === undefined ? "" : ` (${size})`}…`,
    place: (name) => `Putting ${name} in place…`,
    check: (name) => `Checking ${name}…`,
  } satisfies Record<InstallStep, (name: string, maker: string, size?: string) => string>,
  /** In place of `installingLine` once it has gone on for half a minute. */
  installingLong: "This can take a few minutes. It keeps going if you leave this page.",
  installed: "Installed",
  install: (name: string) => `Install ${name}`,
  get: (name: string) => `Get ${name}`,
  cantInstall: (where: string, _maker: string) => `Clawtrate can't install it on ${where}.`,
  /** On Windows, in its place where a launcher of the program's name is there and can't be started. */
  cantStartCopy: (name: string, where: string, maker: string) =>
    `Clawtrate found ${name} on ${where} but can't start this copy. Install ${name} from ${maker}, then press Check again.`,
  /** The same right above the command that installs it, whose own line says the rest. */
  cantStartFound: (name: string, where: string) =>
    `Clawtrate found ${name} on ${where} but can't start this copy.`,
  /** One that is there, starts and fails; above the command that installs that copy again. */
  doesntStart: (name: string) => `${name} is installed, but it doesn't start.`,
  installAgain: (row: EngineAgent) =>
    `Run this in ${onWindows(row.installCommand) ? "PowerShell" : "Terminal"} to install it again, then press Check again.`,
  didntInstall: (name: string) => `${name} didn't finish installing.`,
  /** Another copy of the app or another engine started it. */
  beingInstalled: (name: string) => `${name} is being installed already.`,
  otherWays: "Other ways",
  runCommand: (maker: string, shell: string) =>
    `Run ${maker}'s command in ${shell}, then press Check again.`,
  /** In its place for npm's command (`usesNpm`): this, `nodeSite`, then `afterNode`. */
  needsNode: "If you don't have Node.js, install it from",
  nodeSite: "nodejs.org",
  afterNode: (maker: string) =>
    `first. Then run ${maker}'s command in PowerShell and press Check again.`,
  /**
   * On Windows, once Check again found nothing: Clawtrate keeps the PATH it was started with. There
   * `computer` is "this PC", and elsewhere that computer's name, or "your computer".
   */
  openAgain: (computer: string) =>
    `If you just installed it, quit Clawtrate${computer === "this PC" ? "" : ` on ${computer}`} and open it again.`,
  /** OpenCode's own sign-in, which takes any provider. */
  anotherProvider: (_shell: string) => "After signing in to another provider, press Check again.",
  slow: "Installing is taking longer than usual.",
  /** The engine stopped waiting. `during`: the last step its installer named. */
  slowLine: (during?: InstallStep) =>
    `${
      during === "download"
        ? "The download hasn't finished yet."
        : during === "place"
          ? "It's still being put in place."
          : "Its installer is still running."
    } It may finish by itself.`,
  signInLater: (account: string) => `With your ${account}, in your browser.`,
  signInLine: (name: string) =>
    `${name} opens its sign-in page in your browser. Clawtrate never sees your sign-in.`,
  signingIn: (name: string) => `${name} is signing you in`,
  signingInLine: `Finish there within ${SIGN_IN_MINUTES} minutes. This turns to Ready when you're signed in.`,
  /** On a named subscription's page in Settings, which has no Ready to turn to (#4119). */
  signingInHereLine: `Finish there within ${SIGN_IN_MINUTES} minutes. This page shows Signed in when you're done.`,
  /** Above a named subscription's Sign in: the page signs in whichever account the browser has. */
  signInWithAccount: (name: string) => `Sign in with the account for ${name}.`,
  /** Another of the agent's subscriptions is signing in, by the name Settings gives it. */
  signingInFor: (subscription: string) =>
    `${subscription} is already signing in. Finish that first.`,
  waitingFor: (name: string) => `Waiting for ${name}`,
  /** Under that once it has waited a while: the page again, where its link is known. */
  noPageOpened: "No page opened?",
  openPageAgain: "Open the page again",
  copyLink: "Copy link",
  /** The system couldn't open it: said as it is pressed. */
  browserDidntOpen: "Couldn't open your browser. Copy the link and open it yourself.",
  /** A link that leads back to the program on this computer, as Codex's. */
  linkHereOnly: "The link works only in a browser on this computer.",
  /** Once the page was opened or its link copied, where it can end on a code. */
  codeFromPage: "If the page shows a code, paste it here.",
  startAgain: "Start again",
  signInWithCode: "Sign in with a code",
  runInstead: (shell: string) => `Run this in ${shell} instead.`,
  /** After Cancel on this computer, until the engine answers; then where no answer came. */
  stoppingSignIn: "Stopping the sign-in…",
  stopUnconfirmed: "Sign-in may still be running.",
  stopUnconfirmedLine: "Couldn't confirm that it stopped, so check again or cancel it again.",
  signInDidnt: "Sign-in didn't finish.",
  /** Under that, where signing in with the command ends the sign-in that waited, as Codex's does. */
  signingInByHand: "Signing in with the command? Finish there, then press Check again.",
  /** Under that, after the person's own Cancel. */
  youCancelledIt: "You cancelled it.",
  /** On home, after Skip for now: the same as the page says, by the program's name. */
  stoppingFor: (name: string) => `Stopping ${name}'s sign-in…`,
  mayStillRunFor: (name: string) => `${name}'s sign-in may still be running.`,
  youCancelled: (name: string) => `You cancelled ${name}'s sign-in.`,
  /** One the page itself starts: Try again opens the sign-in for `account`. */
  signInDidntOpens: (account: string) =>
    `Try again. Your browser opens a page where you sign in with your ${account}.`,
  /** The same on the iPhone, where the page opens from the sign-in's `button`. */
  signInDidntPress: (button: string, account: string) =>
    `Try again, then press ${button} and sign in with your ${account}.`,
  signInDidntLine: (name: string) => `Try again to start a new sign-in with ${name}.`,
  /** A named subscription's: signing in inside the program itself signs in the agent's own. */
  signInDidntNamedLine: "Try again. If you did finish in the browser, press Check again.",
  signInThere: (name: string) => `Clawtrate can't start ${name}'s sign-in here.`,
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
  /** The same where the page is opened with `openPageAgain`. */
  codeRefusedHere: "That code didn't work. Open the page again for a new one.",
  deviceStart: "Sign in with a code on OpenAI's page.",
  deviceLine: "Enter this code on OpenAI's page.",
  /** Before another sign-in takes the place of one whose page or code shows. */
  stopSigningIn: (name: string) => `Stop signing in to ${name}?`,
  stopSigningInLine: "Its code stops working, and the other sign-in starts.",
  keepSigningIn: "Keep signing in",
  stopAndSignIn: "Stop and start the other",
  /** Before the code, where the agent has to be told: with `SIGN_IN_ACCOUNTS`, a button each. */
  signInHow: (name: string) => `How do you sign in to ${name}?`,
  /** The program has no key store on the computer to keep a sign-in in. */
  noKeyStore: (name: string, where: string) =>
    `Clawtrate couldn't find a key store for ${name} on ${where}.`,
  // OpenCode without an account: the same consent at any price.
  priceUnknown: "No account needed. OpenCode doesn't say what these models cost.",
  priced: "No account needed. Some models cost money.",
  useOwnModels: "Use OpenCode's models",
  usesOwnModels: "Uses OpenCode's own models",
  freeNoAccount: "Free models, no account needed.",
  useFreeModels: "Use free models",
  freeModelsLine:
    "The companies behind these models may use your chats to improve them. " +
    "Don't send anything private.",
  noFreeModels: "Couldn't load OpenCode's models.",
  usesFreeModels: "Uses OpenCode's free models",
  openThePage: "Open the page",
  waitingForEntry: "Waiting for you to enter the code",
  expired: "This code has expired.",
  newCode: "Get a new code",
  // From a chat: a turn that ended because its agent is missing or signed out.
  cantAnswer: (bot: string) => `${bot} can't answer yet`,
  notSignedInOn: (name: string, where: string) => `${name} isn't signed in on ${where}.`,
  notOn: (name: string, where: string) => `${name} isn't on ${where}.`,
  // On another computer nothing here sets it up: what helps there.
  signInThenTry: (name: string, where: string) => `Sign in to ${name} on ${where}, then try again.`,
  installThenTry: (name: string, where: string) => `Install ${name} on ${where}, then try again.`,
  cantStartOn: (name: string, where: string) => `Clawtrate can't start ${name} on ${where}.`,
  // Its agent ready since: the turn can go again.
  readyOn: (name: string, where: string) => `${name} is ready on ${where}.`,
  // Settings' row that opens the page again, and its end once the first run is past.
  again: "What your bots run on",
  done: "Done",
  skip: "Skip for now",
  /** Home's button after Skip for now, while a sign-in waits. */
  resume: "Resume",
  set: "You're set.",
  start: "Set up your first bot",
};

/** The Mac offers Get beside Check again. Other screens need the steps in words. */
export const UPDATE_WITH_GET = {
  updateByHand: "After the update, press Check again.",
  homebrewAhead: "Homebrew offers OpenCode 2, but bots need OpenCode 1.",
  updateYourself: (name: string, version: string, later = false) =>
    `Clawtrate can't update this copy of ${name} to version ${version}${later ? " or later" : ""}.`,
};

/**
 * Under an agent to set up, on the first-run page and in Settings' Providers: the account it takes
 * and, once the engine has looked (`where`), that it isn't on the computer, or can't be started
 * there (`refused`).
 */
export function toSetUp(agent: EngineAgentKind, where?: string, refused = false): string {
  const { needs } = AGENT_FACTS[agent];
  if (where === undefined) return `${needs}.`;
  return `${needs}. ${refused ? `Clawtrate can't start the copy on ${where}.` : FIRST_RUN_WORDS.notHere(where)}`;
}

/** An open row's step, with what `toSetUp` said before for the one that needs a paid plan. */
export const stepLine = (agent: EngineAgentKind, n: number): string =>
  `${FIRST_RUN_WORDS.step(n)}${agent === "claude" ? ` · ${AGENT_FACTS.claude.needs}` : ""}`;

/** Under Claude Code's sign-in that waits or didn't finish, beside Codex's row: the way without one. */
export const NO_PAID_PLAN = `No paid Claude plan? Codex ${AGENT_FACTS.codex.needs.replace("Works", "works")}.`;

/** Before the code of a sign-in that has one: whose page it goes in. */
export const DEVICE_START: Partial<Record<EngineAgentKind, string>> = {
  codex: FIRST_RUN_WORDS.deviceStart,
  kiro: "Sign in with a code on Amazon's page, which Kiro uses.",
  copilot: "Sign in with a code on GitHub's page.",
};

/** The kinds of account a sign-in can be told, by their own names. */
export const SIGN_IN_ACCOUNTS: Readonly<Record<SignInAccount, string>> = {
  google: "Google",
  github: "GitHub",
  "builder-id": "AWS Builder ID",
};

/** Beside the code. */
export const DEVICE_LINE: Partial<Record<EngineAgentKind, string>> = {
  codex: FIRST_RUN_WORDS.deviceLine,
  kiro: "Enter this code on Amazon's page.",
  copilot: "Enter this code on GitHub's page.",
};
