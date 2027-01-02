// The words of "Where your bots live": the first run's machines, adding one over SSH, its setup
// and what stopped it. A run's results reach the page only as these lines: each is chosen by a
// result's `state` (and `at`), and takes nothing of the result's but the machine's name, the SSH
// user it was reached as, the computer on the way (`via`), the port the package checked (`port`),
// a verified public key and its file name, and the commands the package builds (`lingerCommand`, `forget`).
// `here` is this computer as the app says it: "this Mac", or "this PC".
import {
  COMPUTERS_BUSY,
  type KeyFound,
  type MachineCall,
  type MachineResult,
  type MachineRun,
  removalLimitWords,
  removalStop,
} from "@clawtrate/core";
import { namesInLine } from "../bots/runs-on-words.ts";
import { JOIN_WORDS } from "../join-words.ts";

/** The engine's program as an install keeps it: the full path, which every computer finds. */
export const ENGINE_PROGRAM = "~/.local/bin/clawtrate-engine";

const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** Until when this computer's bots work: those in the app (`inApp`) stop with it too. */
const awake = (here: string, inApp: boolean) =>
  `${inApp ? "Clawtrate is open and " : ""}${here} is awake`;

// The app asking for a code can't tell whether the other computer has a team.
export const whereToMakeCode = (here: string) =>
  `On that computer, click Clawtrate in the ${here === "this PC" ? "tray" : "menu bar"}, then Connect a device. ` +
  "For a team, an Owner can choose that computer in Settings › Computers and click Make a code.";

export const MACHINE_WORDS = {
  welcome: "Welcome to Clawtrate",
  lead: "Your bots work on a computer you choose, with your own plan or free models.",
  part: "Where your bots live",
  more: "You can add more later.",
  choose: (name: string) => `Use ${name}`,
  found: (from: readonly string[]) =>
    from.includes("ssh") && from.includes("tailscale")
      ? "Found on your Tailscale and in your SSH settings"
      : from.includes("tailscale")
        ? "Found on your Tailscale"
        : "Found in your SSH settings",
  here: (here: string) => sentence(here),
  hereLine: (here: string, inApp: boolean) => `Bots work while ${awake(here, inApp)}.`,
  windows: "Clawtrate can't run bots on Windows yet.",
  offline: "Not online right now.",
  another: "Another computer",
  anotherLine: "A server or another computer, over SSH or with a setup code",
  skip: "Skip for now",
  // The first launch of an install that connected to an OpenClaw gateway, in place of the welcome.
  gatewayTitle: "Clawtrate now runs your bots itself",
  gatewayLead: "Bring your bots over with their chats. Your OpenClaw stays as it is.",
  gatewayInfo: (version: string, until: string) =>
    `Clawtrate no longer connects to an OpenClaw gateway. It runs your bots itself, with the agent you have. Bringing bots over only reads OpenClaw, so your gateway and its bots keep running there until you stop them. Clawtrate ${version} still connects to an OpenClaw gateway, and stays available until ${until}.`,
  gatewayDownload: (version: string) => `Download ${version}`,
  /** The row of the machine the gateway ran on, first. */
  gatewayHere: "Your OpenClaw gateway is here.",
  // Add a machine.
  addTitle: "Add a computer",
  addLede: "The name you use with ssh, like homelab or you@server.example.com.",
  add: "Add",
  setupCode: "Have a setup code?",
  addFine: "Clawtrate uses your own SSH setup and keeps no keys or passwords.",
  badName: "That isn't a name ssh can use. Try one like homelab or you@server.example.com.",
  runsWindows: (name: string) => `${name} runs Windows. Clawtrate can't run bots on Windows yet.`,
  // Setup, a step at a time.
  step: (n: number) => `Step ${n} of 4`,
  /** Each step's title before it starts, while it runs, and once it is done. */
  steps: (name: string, here: string) => [
    { later: "Connect over SSH", now: "Connecting over SSH…", done: "Connected over SSH" },
    {
      later: `Install Clawtrate on ${name}`,
      now: `Installing Clawtrate on ${name}…`,
      done: `Installed on ${name}`,
    },
    { later: "Keep it running", now: "Setting it to keep running…", done: "Set to keep running" },
    {
      later: `Connect ${here}`,
      now: `Connecting ${here}…`,
      done: `${sentence(here)} is connected`,
    },
  ],
  connectingLine: "With your own SSH setup.",
  connectedLine: (user: string) => `As ${user}, with your own SSH setup.`,
  installingLine: "In your own folder there. Nothing needs admin rights.",
  keepRunningLine: (name: string) => `It starts with ${name} and keeps going.`,
  phone: "Where Tailscale is on, your phone can reach it too.",
  noSession: (name: string) => `Set up. It starts each time you sign in on ${name}.`,
  leave: "You can leave this page. Setup carries on.",
  back: "Back",
  tryAgain: "Try again",
  installAgain: "Install again",
  // Ready, on a Linux machine whose bots would stop at sign-out.
  ready: (name: string) => `${name} is ready`,
  linger: (name: string) =>
    `Your bots there stop when you sign out of ${name}, and ${name} didn't let Clawtrate change that. To keep them running, run this once on ${name}:`,
  // What stopped a run: one line, then the one thing to do.
  checkAgain: "Check again",
  checkSsh: "Check name and user",
  connectByCode: "Connect with a code",
  codeRequiresApp: "Clawtrate has to be running on that computer already.",
  checkInTerminal: "To check the sign-in in Terminal, run this command.",
  pressTryAgain: "Press Try again.",
  thenTryAgain: "Then press Try again.",
  // A computer whose key isn't known here: its window (`TrustComputer.tsx`), and what it leaves.
  // Whether it was ever connected before isn't kept: only that no key is known for it.
  trust: (name: string) => `Connect to ${name}?`,
  trustLine: (here: string, name: string) =>
    `${sentence(here)} doesn't know ${name} yet. Continue only if it's yours or you trust it.`,
  /** One already added: its key is gone here, or its name leads to another address by now. */
  trustAgain: (name: string) => `Connect to ${name} again?`,
  trustAgainLine: (here: string, name: string) =>
    `${sentence(here)} doesn't recognize ${name} at its current address, so it can't tell if it's the same computer. Continue only if it's yours or you trust it.`,
  showKey: "Show its key",
  cancel: "Cancel",
  connect: "Connect",
  notConnectedYet: (name: string) => `${name} isn't connected yet.`,
  /** One in use whose key isn't kept here any more: Connect asks. */
  waitsForOk: (name: string) => `${name} is waiting for your OK.`,
  waitsForOkLine: "Press Connect to check that it's still the same computer.",
  keyUnread: (name: string) => `Clawtrate couldn't check ${name}.`,
  keyUnreadLine: "Make sure it's on and online, then press Try again.",
  keyUnsaved: (here: string, name: string) =>
    `Clawtrate couldn't save ${name}'s key on ${here}, so it didn't connect.`,
  keySettings: (here: string, name: string) =>
    `${sentence(here)}'s own SSH settings don't let Clawtrate add ${name}.`,
  keyOnTheWay: (here: string, name: string, via: string | null) =>
    `${name} is reached through ${via ?? "another computer"}, which ${here} doesn't know yet.`,
  /** A computer that shows another key than the one kept: a stop, with nothing to accept. */
  otherKey: (name: string) => `This may not be ${name}.`,
  otherKeyWay: (name: string) => `This may not be the computer on the way to ${name}.`,
  otherKeyLine: (here: string) =>
    `It shows a different key than the one ${here} knows, so Clawtrate didn't connect.`,
  otherKeyWhy: (name: string) =>
    `Either ${name} was set up again, or another computer answers at its address.`,
  otherWays: "Other ways",
  runToAccept: (whose: string) =>
    `Run this once in Terminal and accept ${whose} key, then press Try again.`,
  runToForget: (name: string) =>
    `If you set ${name} up again, run this in Terminal to forget its old key, then press Try again.`,
  signInFailed: (name: string) => `${name} refused the sign-in.`,
  unreachable: (name: string) => `Can't reach ${name}.`,
  checkOnline: (name: string) => `Check the name, and that ${name} is on and online.`,
  /** The same for one already added: it has no name to check any more. */
  checkOn: (name: string) => `Check that ${name} is on and online.`,
  checkTailscale: (name: string) => `Check that ${name} is on and connected to Tailscale.`,
  sshFailed: "Clawtrate couldn't use your SSH setup.",
  // Two reasons `ssh` can't be used on Windows, the only system the package gives them on.
  // The steps: https://learn.microsoft.com/windows-server/administration/openssh/openssh_install_firstuse
  noSsh: (here: string) => `Clawtrate couldn't find OpenSSH on ${here}.`,
  noSshLine: "An administrator can add OpenSSH Client in Optional features.",
  noSshInfo: (here: string) =>
    `Clawtrate reaches other computers with OpenSSH, an optional part of Windows. Adding it takes an administrator of ${here}.`,
  unknownHere: (name: string, here: string) => `${name} doesn't know ${here} yet`,
  keyRefused: (name: string, here: string) => `${name} doesn't know ${here}'s SSH key yet.`,
  onlyKeys: (name: string, here: string) =>
    `It only takes SSH keys, and ${here}'s isn't there. Add it on ${name}, in your provider's console, or from a computer that still connects to it.`,
  noKeyYet: (here: string, name: string) => `${sentence(here)} has no SSH key for ${name} yet.`,
  cantCopyKey: (here: string) => `Clawtrate couldn't check ${here}'s SSH key.`,
  codeInstead: (name: string) =>
    `${name} only takes SSH keys. You can connect with a setup code instead.`,
  copyKey: (here: string) => `Copy ${here}'s key`,
  keyFile: (file: string) => `Public key file: ${file}`,
  keyWhere: "Where does it go?",
  keyPlace: (user: string, name: string) =>
    `On its own line in the file .ssh/authorized_keys in ${user}'s home folder on ${name}.`,
  keyCopyFailed: "Couldn't copy the key. Try again.",
  keyLocked: (name: string) => `Your SSH key for ${name} is locked`,
  keyLockedLine:
    "It needs its passphrase. Connect with a code instead, or unlock the key and press Check again.",
  // The steps: https://learn.microsoft.com/windows-server/administration/openssh/openssh_keymanagement
  unlockOnWindows:
    "To unlock the key, run this in PowerShell as an administrator. Then run ssh-add in a normal PowerShell window and type the passphrase. If your key's file has a name of its own, add its path after ssh-add.",
  agentOn: "Get-Service ssh-agent | Set-Service -StartupType Automatic; Start-Service ssh-agent",
  rootTitle: "Clawtrate doesn't run bots as root.",
  rootLine: (name: string) => `Sign in to ${name} as your own user, or add one.`,
  keyNotKept: (name: string) => `Can't check ${name}'s key`,
  keyNotKeptLine: (name: string) =>
    `SSH skips the key check for ${name}, so Clawtrate didn't connect.`,
  keyNotKeptInfo: (name: string) =>
    `Clawtrate needs SSH to check and keep the key for ${name}. Some virtual machines accept any key.`,
  unsupported: (name: string) => `Clawtrate can't run bots on ${name}'s system yet.`,
  /** The systems the engine has a program for, as the package's `TARGETS`, `MACOS_OLDEST` and `GLIBC_OLDEST` say. */
  systems:
    "Clawtrate runs on Macs with Apple silicon or Intel and macOS 13.5 or newer, and on 64-bit Linux (Intel or AMD, or Arm) with glibc 2.28 or newer.",
  lookFailed: (name: string) => `Couldn't tell what ${name} runs.`,
  lookFailedInfo: (name: string) => `This can happen when a sign-in script on ${name} prints text.`,
  noDownload: (name: string) => `${name} can't reach Clawtrate's download.`,
  noDownloadLine: (name: string) =>
    `Check that ${name} can reach the internet, then press Try again.`,
  checksum: (name: string) =>
    `The download on ${name} wasn't the right file, so Clawtrate didn't install it.`,
  checksumInfo: "Nothing was kept. A network that changes downloads can cause this.",
  installFailed: (name: string) => `Couldn't install Clawtrate on ${name}.`,
  installFull: (name: string) => `The disk is full on ${name}.`,
  installFullLine: (name: string) => `Make room on ${name}, then press Try again.`,
  installBusy: (name: string) => `Another install or update is already running on ${name}.`,
  /** The package's `INSTALL_LOCK_STALE_MINUTES`: from then on, Try again installs over one that broke off. */
  installBusyLine: "It can take up to 30 minutes. Then press Try again.",
  noPackage: "This build of Clawtrate can't set up other computers.",
  keepRunningFailed: (name: string) =>
    `Clawtrate is on ${name} but won't start again by itself after a restart.`,
  notInstalled: (name: string) => `Clawtrate isn't installed on ${name} any more.`,
  portInUse: (name: string, port: number) => `Something else on ${name} is using port ${port}.`,
  portInUseLine: "Clawtrate needs that port there. Close what's using it, then press Try again.",
  notRunningTitle: (name: string) => `Clawtrate isn't running on ${name}.`,
  notRunningLine: "Press Try again to start it there.",
  startingUp: (name: string) =>
    `Check that ${name} has finished starting up, then press Try again.`,
  signInThere: (name: string) =>
    `It starts when you sign in on ${name}. Sign in there, then press Try again.`,
  connectFailed: (here: string, name: string) => `Couldn't connect ${here} to ${name}.`,
  couldntSetUp: (name: string) => `Couldn't set up ${name}.`,
  otherVersion: (name: string) => `${name} runs another version`,
  otherVersionLine: "Update Clawtrate on both computers, then press Try again.",
} as const;

const W = MACHINE_WORDS;

/** The steps, in the package's order (`StepId`). */
export const MACHINE_STEPS = ["connected", "installing", "keep-running", "connect"] as const;

/**
 * How a key is made on a computer added with a setup code: no device may ask for that from here. A
 * Mac whose bots run without the app has no button for it either.
 */
export const keyByHand = (name: string) => ({
  line: `If Clawtrate on ${name} has no Make a new key, set ${name} up here over SSH and make it from its page. Or run this in Terminal on ${name}:`,
  code: `${ENGINE_PROGRAM} pair --new-key`,
});

/**
 * A listed computer whose engine didn't show the key the app knows it by: `list`, at its row's end;
 * `words`, on its page and wherever the app says why it isn't connected; `sheet`, for a setup code.
 */
export const KEY_FOUND = {
  list: { other: "Key changed", none: "No key" },
  /** `atStart`: the name as listed, for the head of a sentence. */
  words: (found: KeyFound, name: string, ssh: boolean, atStart = name, here = "this Mac") =>
    found === "other"
      ? {
          title: `${atStart} shows a new key`,
          line: `Clawtrate checks a computer's key before it signs in, and this isn't the one it knows. If a new key was made on ${name}, ${ssh ? "press Connect again." : `get a new setup code. ${whereToMakeCode(here)}`} ${ssh ? "If not" : "If no new key was made"}, another computer may be answering at its address, so don't connect.`,
        }
      : {
          title: `${atStart} has no key to show`,
          ...(ssh
            ? {
                line: `Clawtrate checks a computer's key before it signs in. Update and restart Clawtrate on ${name} first, then press Connect again. If that doesn't help, make a new key.`,
                newKey: true as const,
              }
            : {
                line: `Clawtrate checks a computer's key before it signs in. Update and restart Clawtrate on ${name} first. If that doesn't help, make a new key there, in Settings › Computers. Then paste a new setup code here.`,
                others: keyByHand(name),
              }),
        },
  /** The same where a computer is added, away from the page that has Make a new key. */
  adding: (name: string) =>
    `Clawtrate checks a computer's key before it signs in. Update and restart Clawtrate on ${name} first. If that doesn't help, open ${name} in Settings › Computers and press Make a new key.`,
  sheet: {
    other: (host: string, here: string) => ({
      line: `${host} shows another key than the one in this code.`,
      reason: `The code wasn't sent. ${whereToMakeCode(here)}`,
    }),
    none: (host: string, here: string) => ({
      line: `${host} has no key to show.`,
      reason: `The code wasn't sent. Update and restart Clawtrate there first. ${whereToMakeCode(here)}`,
    }),
  },
} as const;

/** A part of a stop's line: words, or the machine's command to run in Terminal, in its face. */
export type LinePart = string | { command: string };

/** A refused sign-in or a failure without a known cause, never a change of key. */
export function sshProblem(title: string, target: string) {
  return {
    title,
    line: [`Clawtrate tried ${target} over SSH.`],
    checkSsh: target,
    others: { line: MACHINE_WORDS.checkInTerminal, code: `ssh ${target}` },
  };
}

/** A locked key, as an add and a lost connection say it. `here` is the computer that holds the key. */
export const passphraseWords = (name: string, here: string) => ({
  title: MACHINE_WORDS.keyLocked(name),
  line: [MACHINE_WORDS.keyLockedLine],
  byCode: true as const,
  button: "checkAgain" as const,
  ...(here === "this PC" && {
    others: { line: MACHINE_WORDS.unlockOnWindows, code: MACHINE_WORDS.agentOn },
  }),
});

/** What a stopped run says: its one line, then the one thing to do. */
export type StopWords = {
  title: string;
  line?: LinePart[];
  sshKey?: { line: string; label: string; place: string; file?: string };
  /** A command to run once, with Copy. */
  code?: string;
  /** The explanation behind an "i". */
  info?: LinePart[];
  /** The SSH name to check, which may differ from the name in Computers. */
  checkSsh?: string;
  /** A setup code is the first way on. */
  byCode?: true;
  /** What a person who knows why can do in Terminal, behind Other ways. */
  others?: { line: string; code: string };
  /** Its engine has no key to show: its page has Make a new key, which asks first. */
  newKey?: true;
  /** It stopped where its window asks (`TrustComputer.tsx`): that was cancelled, or is still to come. */
  asked?: true;
  button?: "tryAgain" | "checkAgain" | "installAgain" | "connect";
  /**
   * Said under Add a machine's field instead, where another name can be typed: `refused`, a name
   * ssh can't use; `said`, a machine Clawtrate can't run bots on, which isn't a wrong name.
   */
  field?: "refused" | "said";
};

/** The package's word in `at`, when a result has one. */
const atOf = (result: MachineResult) => {
  const at = (result as { at?: unknown }).at;
  return typeof at === "string" ? at : null;
};

/** The computer on the way, when the settings name it. */
const viaOf = (result: MachineResult) => {
  const { via } = result as { via?: unknown };
  return typeof via === "string" ? via : null;
};

/** Each call's results that let a run go on. */
const ON: Record<MachineCall, readonly string[]> = {
  reach: ["reached"],
  look: ["ready-to-install", "installed"],
  install: ["installed"],
  keepRunning: ["running", "no-session"],
  connect: ["connected"],
};
const CALLS: readonly MachineCall[] = ["reach", "look", "install", "keepRunning", "connect"];

/** The result a stopped run stopped at, when one did. */
export function stoppedAt(run: MachineRun): { call: MachineCall; result: MachineResult } | null {
  for (const call of CALLS) {
    const result = run.results[call];
    if (result !== undefined && !ON[call].includes(result.state)) return { call, result };
  }
  return null;
}

/** What a run that stopped says when the table has no line for why: it couldn't set it up. */
export const unknownStop = (name: string): StopWords => ({
  title: W.couldntSetUp(name),
  line: [W.pressTryAgain],
  button: "tryAgain",
});

/**
 * The desk's words for the result a run stopped at; `unknownStop`'s for a state the table has none
 * for. `tailscale`: the name is one ssh reaches over Tailscale. `added`: the machine is one already
 * added, connecting again. `name`: what the machine is called here; a command, and a line about the
 * SSH settings, go by the name ssh knows (`run.name`).
 */
export function stopWords(
  run: MachineRun,
  stop: { call: MachineCall; result: MachineResult },
  here: string,
  tailscale: boolean,
  added = false,
  name = run.name,
): StopWords {
  const { call, result } = stop;
  const tryAgain = { button: "tryAgain" } as const;
  const notRunning = W.notRunningTitle(name);
  const nobody = JOIN_WORDS.nobody.there(name, `press ${W.tryAgain}`);
  switch (result.state) {
    case "bad-name":
      return { title: W.badName, field: "refused" };
    case "windows":
      return { title: W.runsWindows(name), field: "said" };
    case "root":
      return { title: W.rootTitle, line: [W.rootLine(name)] };
    case "host-unknown": {
      const { key, why } = result as { key?: unknown; why?: unknown };
      // Its window asks (`TrustComputer.tsx`): this is what stays once that was closed, or where
      // nobody was there to ask, as for a bot's.
      if (key !== undefined || why === undefined)
        return { title: W.notConnectedYet(name), asked: true, button: "connect" };
      if (why === "unsaved") return { title: W.keyUnsaved(here, name), ...tryAgain };
      const accept = (whose: string) => ({
        others: { line: W.runToAccept(whose), code: `ssh ${run.name}` },
      });
      if (why === "settings")
        return { title: W.keySettings(here, name), ...accept(`${name}'s`), ...tryAgain };
      if (why === "jump") {
        const via = viaOf(result);
        const whose = via === null ? "its" : `${via}'s`;
        return { title: W.keyOnTheWay(here, name, via), ...accept(whose), ...tryAgain };
      }
      return { title: W.keyUnread(name), line: [W.keyUnreadLine], ...tryAgain };
    }
    case "sign-in-failed": {
      const { why, user, identity } = result as {
        why?: string;
        user?: string;
        identity?: "none" | "unavailable" | { line: string; file?: string };
      };
      if (why === "passphrase") return passphraseWords(name, here);
      const computer = name === run.name ? name.slice(name.indexOf("@") + 1) : name;
      if (why === "other-methods")
        return {
          title: W.signInFailed(computer),
          line: [W.keyRefused(computer, here)],
          checkSsh: run.name,
          ...tryAgain,
        };
      if (why === "keys-only" && identity) {
        const retry = { button: "checkAgain", checkSsh: run.name } as const;
        if (typeof identity === "string" || !user)
          return {
            ...retry,
            byCode: true,
            title: identity === "none" ? W.noKeyYet(here, computer) : W.cantCopyKey(here),
            line: [W.codeInstead(computer)],
          };
        return {
          ...retry,
          title: W.unknownHere(computer, here),
          line: [W.onlyKeys(computer, here)],
          sshKey: {
            line: identity.line,
            label: W.copyKey(here),
            place: W.keyPlace(user, computer),
            ...(identity.file && { file: W.keyFile(identity.file) }),
          },
        };
      }
      return { ...sshProblem(W.signInFailed(name), run.name), ...tryAgain };
    }
    case "unreachable": {
      const online = added ? W.checkOn(name) : W.checkOnline(run.name);
      return {
        title: W.unreachable(name),
        line: [tailscale ? W.checkTailscale(name) : online, " ", W.thenTryAgain],
        ...tryAgain,
      };
    }
    case "ssh-failed":
      if ((result as { hostKey?: unknown }).hostKey === true) {
        const { why, forget, revoked } = result as Record<string, unknown>;
        const way = why === "jump";
        return {
          title: way ? W.otherKeyWay(name) : W.otherKey(name),
          // A key taken back is refused too: it may be the very one that was known.
          ...(revoked !== true && {
            line: [W.otherKeyLine(here), ...(way ? [] : [" ", W.otherKeyWhy(name)])],
          }),
          ...(typeof forget === "string" && {
            others: { line: W.runToForget(name), code: forget },
          }),
          ...tryAgain,
        };
      }
      if ((result as { why?: unknown }).why === "no-ssh")
        return {
          title: W.noSsh(here),
          line: [W.noSshLine],
          info: [W.noSshInfo(here)],
          byCode: true,
          ...tryAgain,
        };
      return { ...sshProblem(W.sshFailed, run.name), ...tryAgain };
    case "key-not-kept":
      return {
        title: W.keyNotKept(name),
        line: [W.keyNotKeptLine(run.name)],
        info: [W.keyNotKeptInfo(run.name)],
        byCode: true,
        ...tryAgain,
      };
    case "unsupported-system":
      return { title: W.unsupported(name), info: [W.systems] };
    case "look-failed":
      return {
        title: W.lookFailed(name),
        info: [W.lookFailedInfo(name)],
        byCode: true,
        ...tryAgain,
      };
    case "no-download":
      return { title: W.noDownload(name), line: [W.noDownloadLine(name)], ...tryAgain };
    case "checksum-mismatch":
      return {
        title: W.checksum(name),
        line: [W.pressTryAgain],
        info: [W.checksumInfo],
        ...tryAgain,
      };
    case "install-failed":
      if (atOf(result) === "space")
        return { title: W.installFull(name), line: [W.installFullLine(name)], ...tryAgain };
      if (atOf(result) === "busy")
        return { title: W.installBusy(name), line: [W.installBusyLine], ...tryAgain };
      return {
        title: W.installFailed(name),
        line: [W.pressTryAgain],
        ...tryAgain,
      };
    case "no-package":
      return { title: W.noPackage };
    case "keep-running-failed":
      // The package couldn't start it: said as not running, with what to check.
      if (atOf(result) === "not-running")
        return { title: notRunning, line: [W.startingUp(name)], ...tryAgain };
      return { title: W.keepRunningFailed(name), line: [W.pressTryAgain], ...tryAgain };
    case "port-in-use": {
      const port = (result as { port?: unknown }).port;
      if (typeof port !== "number") return unknownStop(name);
      return { title: W.portInUse(name, port), line: [W.portInUseLine], ...tryAgain };
    }
    case "not-installed":
      return { title: W.notInstalled(name), button: "installAgain" };
    case "not-running":
      // A Mac with nobody signed in: it starts at the next sign-in there.
      if (call === "connect" && run.results.keepRunning?.state === "no-session")
        return { title: notRunning, line: [W.signInThere(name)], ...tryAgain };
      return { title: notRunning, line: [W.notRunningLine], ...tryAgain };
    // Connect again's own (`KeptMachineEntry.failed`).
    case "no-session":
      return { title: notRunning, line: [W.signInThere(name)], ...tryAgain };
    case "key": {
      const { found } = result as MachineResult & { found: KeyFound };
      const { line, ...words } = KEY_FOUND.words(found, name, true);
      if (found === "none" && !added) return { title: words.title, line: [KEY_FOUND.adding(name)] };
      return { ...words, line: [line] };
    }
    case "other-version":
      return { title: W.otherVersion(name), line: [W.otherVersionLine], ...tryAgain };
    case "check-ended":
      return {
        title: MACHINES_WORDS.checkEnded(name),
        line: [MACHINES_WORDS.checkEndedLine],
        ...tryAgain,
      };
    case "removals-full": {
      const words = removalLimitWords(result);
      return words ? { title: words.title, line: [words.line], ...tryAgain } : unknownStop(name);
    }
    case "connect-failed":
      return { title: W.connectFailed(here, name), line: [W.pressTryAgain], ...tryAgain };
    case "join-nobody":
      return { title: nobody.title, line: [nobody.line], ...tryAgain };
    // How its wait for a yes there ended.
    case "join-declined":
    case "join-expired":
    case "join-closed": {
      const end = result.state.slice("join-".length) as keyof typeof JOIN_WORDS.ended;
      return { title: W.connectFailed(here, name), line: [JOIN_WORDS.ended[end]], ...tryAgain };
    }
    default:
      return unknownStop(name);
  }
}

/**
 * Settings › Machines on the engine: where the bots live, the other machines, a machine's page and
 * removing one. `here` is this computer as the app says it.
 */
export const MACHINES_WORDS = {
  name: "Computers",
  /** Settings' own row to it: the code sheet of the computer the bots live on. */
  yourPhone: "Your iPhone",
  line: "Where your bots live, other computers, and phones",
  /** What else search finds the section by. */
  foundBy: ["computer", "machine", "server", "SSH", "phone", "iPhone", "pair", "devices"],
  yourBots: "Your bots",
  /** The grey line of the computer whose bots Settings shows now, first in the list. */
  liveHere: "Your bots live here",
  how: { ssh: "over SSH", tailscale: "over Tailscale", code: "with a setup code" },
  connected: (how: string) => `Connected · ${how}`,
  /** The words at a row's end, as the rail says them. */
  connectedWord: "Connected",
  notConnected: "Not connected",
  /** This computer's own line: where the bots live, and where they don't yet (its row ends it). */
  hereOn: (here: string, inApp: boolean) => `Bots work while ${awake(here, inApp)}.`,
  /** In its place where this computer's bots came with a copy and don't work here (`CopiedRow`). */
  hereOff: (here: string, inApp: boolean) => `Bots here work while ${awake(here, inApp)}`,
  /** A machine added over SSH that the app isn't working with, and that didn't let it go. */
  notInUse: "Not in use",
  switch: "Switch",
  add: "Add a computer",
  addLine: "To run your bots, or over SSH",
  phonesLine: (name: string) => `Connect a phone to ${name}`,
  /** The phone row while a setup run holds the machine: why Make a code waits. */
  phoneSettingUp: (name: string) => `Setting up ${name}. Make a code once it's done.`,
  iphone: "Get the iPhone app on TestFlight",
  showDownload: "Show QR code",
  hideDownload: "Hide QR code",
  downloadQr: "QR code for Clawtrate on TestFlight",
  scanDownload: "Scan with your iPhone camera to open TestFlight.",
  testFlightFirst: "First install TestFlight, Apple's app for early versions. Then Clawtrate.",
  /** Said as a thing the engine doesn't have yet. */
  phoneLater: "Connecting a phone",
  // A phone's code from a machine added over SSH, when its engine made none.
  noPhone: (name: string) =>
    `Your other devices can't reach ${name} yet. Check that Tailscale is on and signed in on ${name}, then press Try again.`,
  phoneFailed: "Couldn't make a code. Press Try again.",
  details: "Details",
  /** What another computer is called here, with Rename; and its own name under one of the person's. */
  nameRow: "Name",
  ownName: (name: string) => `Its own name is ${name}.`,
  endedLine: "It was removed there, or went unused for 30 days.",
  /** The same, once the app saw that another engine answers there. */
  replacedLine: "Another Clawtrate answers there now.",
  /** Said once, after a press connected to a computer whose engine is another one now. */
  newEngine: (here: string, name: string) =>
    `Clawtrate on ${name} isn't the one ${here} knew, so its bots and chats may be different.`,
  connectAgain: "Connect again",
  /** Tailscale holds the connection for a check in the browser; the check ended unanswered. */
  checkTitle: (name: string) => `Verify access to ${name}`,
  checkLine: "Tailscale needs you to verify access to this computer.",
  checkWaiting: (name: string) => `Tailscale needs you to verify access to ${name}.`,
  verify: "Verify with Tailscale",
  verifyShow: "Verify",
  later: "Later",
  checkEnded: (name: string) => `Tailscale's check for ${name} ended`,
  checkEndedLine: "Try again to get a new one.",
  checkAgain: "Try again",
  // Removing a machine added over SSH.
  removeSsh: (name: string) => `Remove Clawtrate from ${name}…`,
  removeSshTitle: (name: string) => `Remove Clawtrate from ${name}?`,
  removeSshLine: (name: string, here: string) =>
    `Clawtrate and its bots stop there, including any bot that's working. They can't be reached from ${here}, a phone or another computer any more. Your bots, their files and any accounts you connected stay on ${name}. Install again to bring them back.`,
  remove: "Remove",
  removing: "Removing…",
  cancel: "Cancel",
  removedSsh: (name: string) =>
    `Clawtrate was removed from ${name}, but your bots and their files stay there.`,
  lingering: "Other programs may depend on lingering. ",
  /** The removed line when the engine's record still held an entry on Tailscale. */
  removedSshTailscale: (name: string) =>
    `Clawtrate was removed from ${name}, but your bots, their files and possibly its Tailscale address remain.`,
  /** A port in the old record does not prove the address still belongs to Clawtrate. */
  tailscaleOff: (name: string, _several: boolean) =>
    `Another program on ${name} may now use this address. Check before removing it. `,
  unverified: (name: string, unsettled: boolean) =>
    `Couldn't confirm that Clawtrate on ${name} is the same installation. Nothing was removed.` +
    (unsettled ? " If it's the right computer, restart it and sign in there, then try again." : ""),
  cantReach: (name: string) => `Couldn't reach ${name} to remove Clawtrate.`,
  cantRemove: (name: string) =>
    `Couldn't remove Clawtrate from ${name}. It's still installed there, and your bots keep running.`,
  /** The service there is off, and what was left of the removal failed. */
  halfRemoved: (name: string) =>
    `Clawtrate was stopped on ${name} but couldn't be deleted. Bots there aren't running.`,
  /** No answer came: it may be removed, or not. */
  unconfirmed: (name: string) => `Couldn't confirm that ${name} was removed.`,
  tryAgain: "Try again",
  onlyHere: (here: string) => `Only remove it from ${here}`,
  /** `unsure`: nobody knows whether it is still there (`removalUnsure`). */
  onlyHereInfo: (name: string, unsure: boolean) =>
    `Clawtrate ${unsure ? "may still be" : "stays"} on ${name}. Add it again to remove it from there.`,
  // Removing a computer added with a setup code.
  removeCode: (name: string, here: string) => `Remove ${name} from ${here}…`,
  removeCodeTitle: (name: string, here: string) => `Remove ${name} from ${here}?`,
  removeCodeLine: (name: string) => `Clawtrate and your bots keep running on ${name}.`,
  removedCode: (name: string, here: string) => `Removed ${name} from ${here}.`,
  /** Under what any of these removals does, while something typed for its bots goes with it (#6468). */
  removeTyped: (
    { chats, entries, unsaved }: { chats: number; entries: number; unsaved: boolean },
    from: string,
  ) => {
    const what = [
      ...(chats === 0
        ? []
        : [`unsent words or files in ${chats} ${chats === 1 ? "chat" : "chats"}`]),
      ...(entries === 0 ? [] : [`${entries} unsaved app ${entries === 1 ? "entry" : "entries"}`]),
      ...(unsaved ? ["unsaved changes for its bots"] : []),
    ];
    const last = what.pop()!;
    const all = what.length === 0 ? last : `${what.join(", ")} and ${last}`;
    return `${all[0]!.toUpperCase()}${all.slice(1)} will be deleted from ${from}. To keep any, go back and copy them first.`;
  },
  removeWithTyped: "Delete and remove",
  /**
   * This Mac's background engine (#4124): its row's grey line, and what Remove says of it, which
   * takes it from this app, not from this Mac.
   */
  keepsWorking: "Bots here keep working after you quit Clawtrate",
  phonesWhile: (here: string, inApp: boolean) =>
    `Connect a phone to ${here}. Works while ${awake(here, inApp)}.`,
  thisApp: "this app",
  removeThisMacLine: "Its bots keep working. This app stops showing them and notifying you.",
  /** Under it, where a device that joins waits for a yes. */
  removeThisMacBack: (here: string) =>
    `To come back, it needs a yes on another device, or the administrator's command on ${here}.`,
  /** Add a computer, or Remove, pressed while another window's setup runs: nothing else happens. */
  setupElsewhere: "A computer is being set up in another window.",
  /** The same, pressed while a removal runs, or a setup in this window. */
  busy: COMPUTERS_BUSY,
  /** A removal whose write to the list failed: nothing else changed. */
  saveFailed: (name: string) => `Couldn't update the list of computers. ${name} is still on it.`,
  /**
   * A setup code pasted on `name`'s page that was for `other`: added now, connected already, or
   * listed and not connected until now.
   */
  codeAdded: (other: string, name: string) =>
    `That code was for ${other}, so ${other} was added. ${name} still isn't connected.`,
  codeConnected: (other: string, name: string) =>
    `That code was for ${other}, which is already connected. ${name} still isn't.`,
  codeReconnected: (other: string, name: string) =>
    `That code was for ${other}, so ${other} is connected again. ${name} still isn't.`,
  /** For one listed already whose connection isn't up yet: nothing is said of that here. */
  codeUsed: (other: string, name: string) =>
    `That code was used for ${other}. ${name} still isn't connected.`,
  /** The same four, for another one that goes by the same name. */
  codeAddedAlike: (name: string) =>
    `That code was for another Clawtrate, also called ${name}. It was added to the list. This one still isn't connected.`,
  codeConnectedAlike: (name: string) =>
    `That code was for another Clawtrate, also called ${name}, which is already connected. This one still isn't.`,
  codeReconnectedAlike: (name: string) =>
    `That code was for another Clawtrate, also called ${name}. It's connected again. This one still isn't.`,
  codeUsedAlike: (name: string) =>
    `That code was used for another Clawtrate, also called ${name}. This one still isn't connected.`,
  /** A Remove for a computer the list no longer has. */
  gone: (name: string) => `${name} isn't on this list anymore.`,
  // A computer that joined the engine with a code to run its bots.
  workHere: (names: readonly string[]) =>
    names.length === 0
      ? "No bots work here yet"
      : `${namesInLine(names)} ${names.length === 1 ? "works" : "work"} here`,
  botsHere: "Bots that work here",
  /**
   * Under a bot that works there: whether it asks, or that its agent `decides`, and how many of its
   * routines are on, if any. `ruled`: it has a rule to ask, which holds with asking off too.
   */
  botLine: (
    permissions: "full" | "ask" | undefined,
    routines = 0,
    decides?: string,
    ruled = false,
  ) =>
    [
      decides !== undefined
        ? `${decides} decides by itself when it asks`
        : permissions &&
          (permissions === "ask"
            ? "Asks before changes"
            : `Works without asking${ruled ? ", but a rule can still make it ask" : ""}`),
      routines > 0 && `${routines} ${routines === 1 ? "routine" : "routines"} on`,
    ]
      .filter(Boolean)
      .join(" · "),
  noBotsHere: "No bots work here yet.",
  /** Remove's sheet: the bots that start no work on the home until a subscription is chosen. */
  needSubscription: (names: readonly string[], home: string) =>
    names.length === 1
      ? `${names[0]} needs a subscription on ${home} before it can work there.`
      : `${namesInLine(names)} need a subscription on ${home} before they can work there.`,
  foldersStay: (bots: number, name: string) =>
    bots === 1 ? `Its working folder stays on ${name}.` : `Their working folders stay on ${name}.`,
  /** Two computers have connected as `name`: everywhere its connection is spoken of. */
  twoConnected: (name: string) => `Two computers have connected as ${name}`,
  /** Said by the kind of this computer, `here`: the engine isn't told what `name` is. */
  twoConnectedLine: (name: string, here: string) =>
    `That can happen after a ${here === "this PC" ? "PC" : "Mac"} is copied to a new one. Remove ${name} here, then connect the one you want to keep.`,
  foldersOnBoth: (bots: number) =>
    `${bots === 1 ? "Its working folder stays" : "Their working folders stay"} on both computers, and each may hold work the other doesn't. Check both before you erase one.`,
  noBotsThere: (name: string, home: string) => `${name} stops running bots for ${home}.`,
  noSubscription: "No subscription chosen",
  removeWorkFailed: (name: string) => `Couldn't remove ${name}. Press Try again.`,
  /** Remove's sheet, first: the bots with a run in progress on `name`; `maybe`, one that may be. */
  runsThere: (bots: readonly string[], name: string, maybe: boolean) =>
    `${namesInLine(bots)} ${bots.length === 1 ? "has a run" : "have runs"} in progress${maybe ? ", which may be" : ""} on ${name}. Removing that computer can interrupt ${bots.length === 1 ? "it" : "them"}.`,
  /** The same where Remove stops the engine on `name` itself, so every run of its bots. */
  runsStopped: (bots: readonly string[], name: string) =>
    `${namesInLine(bots)} ${bots.length === 1 ? "has a run" : "have runs"} in progress. Removing ${name} can interrupt ${bots.length === 1 ? "it" : "them"}.`,
  stopUnknown: (name: string) =>
    `Clawtrate can't tell right now if a run is in progress on ${name}. Removing that computer can interrupt one.`,
  runsUnknown: (name: string) =>
    `Clawtrate isn't connected to your bots right now, so it can't tell if a run is in progress on ${name}. Removing that computer can interrupt one.`,
  // Add a computer: a code for one to join, and setting one up over SSH.
  workTitle: "Run your bots on another computer",
  workLine: (home: string) =>
    `Your bots stay on ${home}. Make a code here, then use it on the other computer.`,
  makeCode: "Make a code",
  making: "Making a code…",
  goodOnce: (time: string) => `Good once, until ${time}.`,
  /** The same warning the person accepting a work invitation sees. */
  controls: (home: string) =>
    `Whoever controls ${home} can then do anything on the other computer that you can.`,
  joinThere:
    "On the other Mac, open Add computer and paste this in the Setup code field. For a computer without a screen, choose Set up over SSH here.",
  noAddress: (home: string) =>
    `${home} has no address another computer can reach yet, over Tailscale or the same Wi-Fi.`,
  codeFailed: "Couldn't make a code. Press Try again.",
  sshTitle: "Set up over SSH",
  sshLine: "Or connect one with a setup code. Its bots live there.",
} as const;

/**
 * What a removal that failed says, by where it stopped (`removalStop`). `atStart`: the name at the
 * head of a sentence.
 */
export const removeFailed = (result: MachineResult, name: string, atStart = name) =>
  result.state === "installation-unverified"
    ? MACHINES_WORDS.unverified(name, atOf(result) === "unsettled")
    : {
        list: () => MACHINES_WORDS.saveFailed(atStart),
        unknown: MACHINES_WORDS.unconfirmed,
        reach: MACHINES_WORDS.cantReach,
        half: MACHINES_WORDS.halfRemoved,
        there: MACHINES_WORDS.cantRemove,
      }[removalStop(result)](name);
