// Setting up on this computer (docs/design/setup.md §3 to §7): what the
// host's look found and where the setup stands, as plain data for the
// interface. The host fills it (apps/desktop/src/setup); nothing in it is a
// credential, a raw program output or a path the host runs.

import type { PhoneCodeAnswer } from "./phone-code.ts";
import type { SetupCodeProblem } from "./setup-code.ts";
import type { PhoneStamp } from "./types.ts";

/** The OpenClaw version this build is tested against (`docs/decisions.md`). */
export const TESTED_OPENCLAW_VERSION = "2026.10.6";

/** The gateway protocol the pinned client speaks, for a host's synthetic gateway. */
export { PROTOCOL_VERSION as GATEWAY_PROTOCOL } from "@openclaw/gateway-client/browser";

/** Below this version Clawtrate doesn't offer automatic setup: Clawtrate's choice. */
export const OLDEST_OPENCLAW_VERSION = "2026.7.0";

/**
 * What the look found (§4, §6). `running` is a found gateway of the tested
 * version; `untested` and `too-old` are found gateways of another version;
 * `stopped` is a program and its gateway's config with nothing listening.
 */
export type LookOutcome =
  | "running"
  | "untested"
  | "too-old"
  | "not-token"
  | "stopped"
  | "program-missing"
  | "cant-tell"
  /** The program was found but couldn't be started. */
  | "cant-run"
  /**
   * Local connect: OpenClaw's settings name a port where something answers, but
   * Clawtrate couldn't match it to this account's OpenClaw profile (`reason`: which check
   * failed, `ProofRefusalKind`).
   */
  | "unverified"
  /** A named profile outside this Mac's automatic pairing routes has its own settings file. */
  | "named-profile"
  | "not-found"
  | "windows";

/** Why the look couldn't tell, each shown in fixed copy. */
export type CantTellReason =
  | "timeout"
  | "shape"
  | "no-answer"
  | "not-set-up"
  /** The status probed, or its RPC answered, somewhere other than this computer's loopback on the gateway's port. */
  | "endpoint"
  /**
   * The installed OpenClaw has no command Clawtrate has verified as read-only:
   * its launcher may repair its own installation before any command runs, so
   * the look runs nothing (docs/decisions.md, "What the look runs").
   */
  | "read-only"
  /** Local connect: OpenClaw's settings file can't be used here (its form, its sign-in, its rights). */
  | "settings"
  /** Local connect: the settings reader did not finish parsing. */
  | "settings-unfinished"
  /** Local connect: OpenClaw's settings turn TLS on, or don't certainly leave it off; it dials `ws://` only. */
  | "tls"
  | ProofRefusalKind;

/**
 * Why local connect's proof refused a socket, by the check that failed: who holds the
 * connection (another account's process, or none yet); matching what is listening to this
 * account's OpenClaw profile (its lock, its state database, the process the lock names); this
 * version's native module, where the app has a pin for it; OpenClaw's profile folder; that
 * folder replaced since its settings were read (another device or inode at its path); a
 * gateway whose lock names another settings file than the one read (`other-settings`); or the
 * check itself. A refusal says which check failed and no more: it never claims what program
 * holds the port.
 */
export type ProofRefusalKind =
  | "holder"
  | "not-gateway"
  | "not-published"
  | "folder"
  | "replaced"
  | "other-settings"
  | "unchecked";

/** Each refusal's words for the person, the same on a card and for a refused reconnect. */
export const PROOF_REFUSAL_LINES: Record<ProofRefusalKind, (port: number | null) => string> = {
  holder: (port) => `Clawtrate couldn't confirm who holds the connection at port ${port}.`,
  "not-gateway": (port) =>
    `Clawtrate couldn't match what is listening at port ${port} to this account's OpenClaw profile.`,
  "not-published": (port) =>
    `Clawtrate couldn't check this version's module for what is listening at port ${port}.`,
  folder: (port) =>
    `OpenClaw's profile folder on this Mac can be changed by others, or isn't where Clawtrate expects it, so Clawtrate doesn't check what is listening at port ${port}.`,
  replaced: (port) =>
    `OpenClaw's profile folder on this Mac was replaced since Clawtrate read its settings, so Clawtrate doesn't check what is listening at port ${port}.`,
  "other-settings": (port) =>
    `What is listening at port ${port} was started with another OpenClaw settings file than the one Clawtrate read, so Clawtrate can't tell how to connect to it.`,
  unchecked: (port) => `Clawtrate couldn't check what is listening at port ${port} on this Mac.`,
};

/** The gateway's service, as the status reports it for this gateway. `none`: it reports no matching unit. */
export type LookService =
  "launchagent" | "launchagent-stopped" | "systemd" | "systemd-stopped" | "none";

export type SetupLook = {
  outcome: LookOutcome;
  reason: CantTellReason | null;
  /** The running gateway's version, or the program's when nothing runs. */
  version: string | null;
  /** The profile's name: `default`, `clawtrate`, or a development instance's. */
  profile: string | null;
  /** The configured bind the status reported: `loopback` or `lan`; anything else is not reported. */
  listens: "loopback" | "lan" | null;
  service: LookService | null;
  /** A local Mac gateway did not answer and the host can ask its LaunchAgent to start. */
  canStart?: boolean;
  port: number | null;
  /** For `not-token`: the gateway's other sign-in. */
  authMode: "password" | "none" | "trusted-proxy" | null;
  /** Whether this device has a saved pairing for that address: `new` when it hasn't. */
  access: "new" | "paired" | null;
  /** Other OpenClaw services and profiles the look saw, named and never used. */
  others: string[];
  /** An earlier setup attempt of Clawtrate's that never reached onboarding is there, and setting up removes it first. */
  leftover?: boolean;
};

/** Where Connect, or the look, failed (§7), each in fixed copy. */
export type SetupFailureKind =
  /** `openclaw qr` didn't make a code; `exitCode` says how it ended. */
  | "code-failed"
  /** The gateway refused the one-time code (`AUTH_BOOTSTRAP_TOKEN_INVALID`). */
  | "code-refused"
  /** The gateway granted another role or other scopes than exactly read. */
  | "grant"
  /** Nothing answered on the gateway's port. */
  | "unreachable"
  /** The facts changed between the host's dialog and its answer, or the dialog expired. */
  | "changed"
  /** This host can't confirm a pairing (the web preview). */
  | "no-dialog"
  /** The look refused to run here (`docs/development/setup.md`); `reason` says why. */
  | "refused"
  /** Connected, but the bots couldn't be read. */
  | "bots"
  /** Back couldn't close the connection setup opened; Back tries again. */
  | "cleanup"
  /** Local connect couldn't match a socket to this account's OpenClaw profile: no credential went. */
  | "unverified"
  /**
   * Local connect matched the port to the profile, but the gateway there never answered as its
   * settings file says it would (on `ws://`): it may have stopped, or run on settings changed since
   * it started (TLS on, for one). Advanced, or a look again.
   */
  | "unanswered"
  /**
   * Local connect: Start OpenClaw asked its LaunchAgent to start, and nothing answered at its port
   * in time (or launchd refused).
   */
  | "not-started"
  /** Local connect: the gateway refused the token its settings file holds. */
  | "token-refused"
  /** The gateway refused the handshake for its protocol: it is too old, or newer, for this app. */
  | "protocol"
  /** The connection failed in another way; the connection state says how. */
  | "other";

/**
 * Why a run that must look in a sandbox couldn't (`docs/development/setup.md`):
 * it was given none; its description's place or shape; its home and working
 * folder; its development instance's state, ownership or config; or a pairing
 * its scenario doesn't offer.
 */
export type SetupRefusal = "missing" | "file" | "home" | "state" | "pairing";

export type SetupFailure = {
  kind: SetupFailureKind;
  exitCode: number | null;
  port: number | null;
  reason: SetupRefusal | ProofRefusalKind | "no-answer" | "gateway-older" | "client-older" | null;
};

export type SetupPhase =
  /** Nothing under way: the first screen. */
  | "idle"
  | "looking"
  /** The look's result is shown. */
  | "found"
  /** The host's dialog is open. */
  | "confirming"
  | "connecting"
  /** Local connect: Start OpenClaw asked its LaunchAgent to start, and waits for its port. */
  | "starting"
  /** Connected through setup: the app takes over. */
  | "done"
  | "failed"
  /** Setting OpenClaw up on this computer (§10): the steps run. */
  | "installing"
  /** A step of setting OpenClaw up failed, or the install couldn't start. */
  | "install-failed";

/** The pinned OpenClaw release used by the desktop installer. */
export const INSTALL_OPENCLAW_VERSION = "2026.11.13";

/**
 * Every OpenClaw version Clawtrate's setup installs or has installed, the pin among them: an
 * install whose records name one of these is Clawtrate's own after the pin moves on. A version
 * is never taken out. The next pin is added before the pin moves to it, so a Mac set up on it
 * is still recognised if that move is undone.
 */
export const INSTALL_OPENCLAW_VERSIONS: readonly string[] = [
  "2026.11.10",
  "2026.11.11",
  "2026.11.12",
  "2026.11.13",
];

/** The pinned Node.js that setup installs beside OpenClaw. */
export const INSTALL_NODE_VERSION = "24.22.1";

/**
 * The oldest macOS that setting OpenClaw up runs on: the oldest the pinned Node.js's official
 * macOS builds support (Node.js `BUILDING.md` at v24.22.1). Clawtrate itself runs on macOS 13.
 */
export const INSTALL_MACOS_MINIMUM = "13.5";

/** Whether a macOS version such as `13.4.1` may set OpenClaw up; one it can't read may not. */
export function macOSSetsUp(version: string): boolean {
  const read = (text: string) => {
    const match = /^(\d+)(?:\.(\d+))?(?:\.\d+)?$/.exec(text.trim());
    return match ? Number(match[1]) * 1000 + Number(match[2] ?? 0) : null;
  };
  const found = read(version);
  return found !== null && found >= read(INSTALL_MACOS_MINIMUM)!;
}

/**
 * Why setting OpenClaw up failed (§10), each in fixed copy.
 */
export type InstallFailureKind =
  /** A `clawtrate` folder, service or install record was there already. */
  | "exists"
  /** Clawtrate couldn't write a file of the install's (permission or space). */
  | "write"
  /** Linux: this session's systemd user manager can't be reached. */
  | "user-service"
  /** A download failed in transport, or answered other than 200. */
  | "download"
  /** A download ended before all its bytes arrived. */
  | "download-short"
  /** The disk ran out of space while a download was saved. */
  | "download-space"
  | "fingerprint"
  /** A checked download couldn't be unpacked. */
  | "unpack"
  /** The checked installer isn't the one this build was made for. */
  | "installer-changed"
  /** The installer stopped before it reported completion. */
  | "installer"
  /** The installed program couldn't be found, or isn't the checked one. */
  | "no-program"
  | "node-not-checked"
  | "onboard"
  /** Clawtrate couldn't confirm OpenClaw installed the profile's user service. */
  | "service"
  /**
   * A `clawtrate` service definition that doesn't run this install appeared
   * between the last check and OpenClaw's service install; it is left as it is.
   */
  | "service-appeared"
  | "not-answering"
  /** The facts changed between the look and the host's dialog, or before onboarding. */
  | "changed"
  /** After the host's dialog, the look's file checks couldn't be made or didn't finish in time. */
  | "unchecked"
  /** The host's dialog was answered after the prepared operation's two minutes. */
  | "expired"
  /** The unfinished profile could not be moved to the Trash. */
  | "trash"
  /** A saved setup could not be restored to its original folders. */
  | "restore"
  /** A program an earlier attempt started may still be running: nothing is made or moved yet. */
  | "running";

/**
 * What a failed attempt left: nothing made (`none`); removed and proven
 * removed (`removed`); a cleanup that couldn't be proven (`unproven`); files
 * intentionally kept after onboarding (`kept`); or a program the step started
 * that couldn't be ended, so nothing of the attempt was removed (`running`).
 */
export type InstallCleanup = "none" | "removed" | "unproven" | "kept" | "running";

/** Onboarding's failure class, as its JSON names it, or the service it couldn't install. */
export type OnboardClassification =
  | "auth-mismatch"
  | "module-missing"
  | "service-missing"
  | "service-stopped"
  | "startup-blocked"
  | "not-listening"
  | "systemd-user-unavailable";

export type InstallFailure = {
  kind: InstallFailureKind;
  /** The step that failed, from 0; -1 when the install stopped before its first step. */
  step: number;
  exitCode: number | null;
  classification: OnboardClassification | null;
  /**
   * Whether Try again can start a new installation immediately. The host
   * confirmed the previous attempt’s files were removed.
   */
  retry: boolean;
  cleanup: InstallCleanup;
};

/** Where setting OpenClaw up stands (§10). */
export type InstallAction = "continue" | "replace";
export type InstallRecovery = InstallAction | "inspect" | "staged" | "finish";
export type InstallLocation = "profile" | "program" | "record" | "service" | "staging";

export type SetupInstall = {
  /** Inspect marks an incomplete attempt without enough evidence to continue or remove it. */
  recovery?: InstallRecovery;
  /** The previous unfinished setup folders are in the system Trash. */
  foldersTrashed?: boolean;
  /** A location containing files from an earlier setup. */
  recoveryLocation?: InstallLocation;
  /**
   * The OpenClaw version an earlier attempt's records name, while these steps are that attempt's;
   * absent for a new attempt, which installs `INSTALL_OPENCLAW_VERSION`.
   */
  version?: string;
  /** The step under way, from 0; 4 once every step is done. */
  step: number;
  /** The installer reported that it used the checked Node.js. */
  nodeChecked: boolean;
  failure: InstallFailure | null;
};

/**
 * The OpenClaw Clawtrate set up on this computer, by its records (F-514): what Settings offers
 * to remove. `unfinished`: an earlier removal of it stopped part way. `profileLeft`: after that
 * removal, the profile's folder is still there, the one the record names by its identity.
 */
export type InstalledOpenClaw = { version: string; unfinished: boolean; profileLeft: boolean };

/** One thing a removal deals with, in the order the report lists them. */
export type RemovalItem =
  /** The profile's service, which starts the gateway at login. */
  | "service"
  /** macOS: the service's file, which OpenClaw moves to the Trash rather than deleting. */
  | "service-file"
  /** The profile's folder: the gateway's settings, bots and conversations. */
  | "profile"
  | "program"
  | "record"
  /** macOS: the service's log file, which nothing of the removal owns. */
  | "log"
  /** Clawtrate's connection to the gateway removed, when it couldn't be forgotten. */
  | "gateway";

/** Every item a removal's report can list, once each. */
export const MAX_REMOVAL_ITEMS = 7;

/** Where an item stands after a removal: gone, kept by choice, still there, or in the Trash. */
/** `unknown`: no look found it, and a look failed, so neither there nor gone is known. */
export type RemovalItemState = "removed" | "kept" | "left" | "trash" | "unknown";

/**
 * Why a removal refused before it changed anything: Clawtrate's record, the program folder, the
 * profile's folder or its service doesn't prove the same install; something couldn't be read;
 * setting OpenClaw up or another removal is under way; the install's lock couldn't be taken
 * (`lock`); or the install is another one than the person confirmed (`replaced`).
 */
export type RemovalRefusal =
  "record" | "program" | "profile" | "service" | "unreadable" | "busy" | "lock" | "replaced";

/**
 * Why a removal stopped part way: OpenClaw's uninstall failed; it failed twice on its own log
 * folder (`logs`); the service was still there after it; the program folder or Clawtrate's
 * record couldn't be removed; a folder that isn't the program is where the program is set
 * aside (`aside`), and is left alone; the profile's folder couldn't be deleted (`profile`); it
 * was to be deleted and is there, with the program already gone, so OpenClaw's uninstall can't
 * run first (`data`); or, kept, it couldn't be put back from where an earlier removal set it aside
 * (`restore`), or where it would be set aside couldn't be read (`unconfirmed`).
 */
export type RemovalFailure =
  | "uninstall"
  | "logs"
  | "service"
  | "program"
  | "record"
  | "aside"
  | "profile"
  | "data"
  | "restore"
  | "unconfirmed";

/** Removing the OpenClaw Clawtrate set up (F-514), while it runs and after it. */
export type SetupRemoval = {
  phase: "removing" | "refused" | "failed" | "done";
  /** The step under way, from 0: checking, the service and profile, the program, the record. */
  step: number;
  keepData: boolean;
  refusal: RemovalRefusal | null;
  failure: RemovalFailure | null;
  /** What is left, item by item, once it has stopped or finished. */
  report: Array<{ item: RemovalItem; state: RemovalItemState }>;
  /** The gateway it removed, while that couldn't be forgotten: the report's Forget tries again. */
  forget?: string;
};

export type SetupState = {
  phase: SetupPhase;
  /** The step under way while looking or connecting, from 0. */
  step: number;
  /** Set after 8 s of looking (§4). */
  slow: boolean;
  /**
   * A look the host started by itself, before the person chose anything: with local connect,
   * at start (setup-effortless.md §3). The interface shows it on the first screen.
   */
  unasked: boolean;
  look: SetupLook | null;
  failure: SetupFailure | null;
  /** Setting OpenClaw up, while it runs or after it failed; absent otherwise. */
  install?: SetupInstall | null;
  /** A pasted setup code being used (§13, F-508); absent otherwise. Never the code itself. */
  code?: SetupCodeUse | null;
  /** Removing the OpenClaw Clawtrate set up (F-514), until its report is closed; absent otherwise. */
  removal?: SetupRemoval | null;
};

/**
 * Why the host didn't do a pasted code's command, without a word of anyone's: `elsewhere`, it
 * didn't come from the app's own page; `gone`, that page went before the answer; `failed`,
 * anything else, this host taking no codes included.
 */
export type SetupCodeRefusal = "elsewhere" | "gone" | "failed";

/**
 * What the host found in a pasted setup code (§13), before anything is sent: the one address it
 * leads to (its host, with the port when it isn't 443) and when it expires, as the code itself says
 * them, or why it can't be used. Never the code or its token. `readId`: the host's own random name
 * for this read, which Connect must name to use this code.
 */
export type SetupCodeRead =
  | { kind: "ready"; host: string; expiresAtMs: number; readId: string }
  | { kind: SetupCodeProblem }
  | { kind: SetupCodeRefusal };

/**
 * What a pasted code's Connect or Cancel came to; the screen follows `SetupState.code`.
 * `connected`, `cancelled`, `ended` (it ended without a pairing, as `SetupState.code` says);
 * `no-code`, no code is held for the read Connect named; `busy`, a code is already connecting.
 */
export type SetupCodeAnswer =
  { kind: "connected" | "cancelled" | "ended" | "no-code" | "busy" } | { kind: SetupCodeRefusal };

/** Why a pasted code's connect ended without a pairing, each said in fixed copy. */
export type SetupCodeFailure =
  /** Refused by the gateway: invalid, expired, revoked and used all answer alike. */
  | "code-refused"
  /** This code was already used for an attempt in this run of the app. */
  | "used-here"
  | "expired"
  | "unreachable"
  | "pairing-ended"
  | "too-old"
  | "failed";

/** The most a pasted setup code may be, as text: the parser's own limit (`setup-code.ts`). */
export const MAX_SETUP_CODE_TEXT_CHARS = 8192;

/** The longest host name a pasted code's screen keeps (DNS's own limit). */
export const MAX_SETUP_CODE_HOST_CHARS = 253;

/** A pasted code's connect, as the screen shows it (§13). */
export type SetupCodeUse = {
  phase: "connecting" | "waiting" | "failed";
  /** The address's host name, as read from the code. */
  host: string;
  failure: SetupCodeFailure | null;
};

export const initialSetupState: SetupState = {
  phase: "idle",
  step: 0,
  slow: false,
  unasked: false,
  look: null,
  failure: null,
};

/** Names of other services or profiles the look keeps, and their length. */
export const MAX_LOOK_OTHERS = 5;
export const MAX_LOOK_OTHER_CHARS = 96;

/** What a host that sets up on its own computer offers its viewers (`BridgePolicy.setup`). */
export type SetupHost = {
  /** Start the look on this computer, ending one under way. */
  look(): Promise<void>;
  /** End the look or the connect under way; the host ends its programs by PID. */
  cancel(): void;
  /**
   * Ask the host to pair with what the last look found. The host shows its own
   * dialog and runs nothing unless that dialog's answer is yes; with local
   * connect, this request is the consent (`SetupOffer.local`).
   */
  connect(): Promise<void>;
  /**
   * Ask macOS to start a stopped local gateway with its existing LaunchAgent, then look again.
   */
  start(): Promise<void>;
  /**
   * Ask the host to set OpenClaw up on this computer, after a look found
   * nothing, or to try again after a failed attempt. The host shows its own
   * dialog and downloads and runs nothing unless that dialog's answer is yes;
   * once the gateway answers, the host connects to it by itself.
   */
  install(action?: InstallAction): Promise<void>;
  /**
   * The OpenClaw Clawtrate set up on this computer, by its records, or null (F-514). Reads files
   * only. Absent where the host doesn't set OpenClaw up.
   */
  installed?(): Promise<InstalledOpenClaw | null>;
  /**
   * Remove the OpenClaw Clawtrate set up, after the page's confirmation (F-514): ownership is
   * proved first, and `SetupState.removal` follows it. With `keepData`, the profile's folder stays.
   */
  remove?(keepData: boolean): Promise<void>;
  /** Close a removal's report or refusal. */
  closeRemoval?(): void;
  /** Back to the first screen. */
  reset(): void;
  /**
   * Connect a phone (F-506): the host's own dialog says what holding a code means; only on yes,
   * and only while `caller` (the page that asked) is still there, does it ask for a limited code
   * on the connection `stamp` names. It answers a value, never throws. Absent where the host has
   * no dialog.
   */
  phoneCode?(stamp: PhoneStamp, caller?: () => boolean): Promise<PhoneCodeAnswer>;
  /**
   * A pasted setup code (§13): read and checked in the host, and held there, in memory only,
   * for one Connect, until it is used, cancelled, replaced or expires; the answer says where it
   * leads and when it expires, never its token. Every one of the three answers a value and never
   * throws; `caller` is whether the page that asked is still the app's own.
   */
  readCode?(text: string, caller?: () => boolean): Promise<SetupCodeRead>;
  /**
   * Connect with the code the read `readId` found, only if it is still the one held, checking
   * `caller` with no wait before each socket, the frame that carries the code and the pairing's
   * point of no return, just before its first write: its request waits for the gateway's owner.
   */
  connectCode?(readId: string, caller?: () => boolean): Promise<SetupCodeAnswer>;
  /** Stop that connect and drop the code held: nothing it began is kept. */
  cancelCode?(): Promise<SetupCodeAnswer>;
};

/**
 * Whether the screens of setup are offered, and which: `look` runs on the
 * host's computer, `pair` needs a native dialog of the host's. `local`: the
 * host proves this computer's gateway itself (local connect), so Connect is
 * the consent and no dialog follows it. `install`: the host may set OpenClaw up here.
 */
export type SetupOffer = {
  look: boolean;
  pair: boolean;
  platform: string;
  local?: boolean;
  /** A person's packaged app that may set OpenClaw up on this computer (§10). */
  install?: boolean;
  /** This Mac's macOS is older than setting OpenClaw up needs (`INSTALL_MACOS_MINIMUM`). */
  macOSTooOld?: boolean;
  /** The host makes codes for phones after its own dialog (`SetupHost.phoneCode`, F-506). */
  phone?: boolean;
  /** The host takes a pasted setup code (`SetupHost.readCode`, §13, F-508). */
  code?: boolean;
};
