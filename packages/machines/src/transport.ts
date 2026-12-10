// The transport: what the app's main process does for this package, and the results the package
// gives back. The app owns the SSH (it runs the system's own `ssh`, `ssh-keygen` and `tailscale`);
// the package owns every decision. The package itself reads no file, starts no program, opens no
// socket and reads no environment variable: everything it learns comes through a `Transport`.

/** A signal that ends a call early. A DOM or Node `AbortSignal` is one. */
export interface StopSignal {
  readonly aborted: boolean;
  addEventListener(type: "abort", listener: () => void, options?: { once?: boolean }): void;
  removeEventListener(type: "abort", listener: () => void): void;
}

/** How long a call may take, and what ends it early. */
export interface CallOptions {
  /** When it aborts, the call's process is ended and its promise rejects with the signal's reason. */
  readonly signal?: StopSignal;
  /** The call's time limit in milliseconds. Past it, the process is ended and `timedOut` is true. */
  readonly timeoutMs: number;
}

export interface RunOptions extends CallOptions {
  /** Written to the command's standard input, which is then closed. Without it, the input is empty. */
  readonly input?: string;
}

/**
 * The most bytes the transport keeps of each of `stdout` and `stderr`: 64 KiB. Past it, the
 * transport keeps the first `ANSWER_LIMIT_BYTES`, ends the process and sets `cut`. The package
 * never reads a cut answer as an answer: the step it was for fails.
 */
export const ANSWER_LIMIT_BYTES = 64 * 1024;

/**
 * One finished call. The transport resolves with an `Answer` for every outcome but an abort: a
 * program that could not be started is `code: null` with `timedOut` and `cut` false.
 */
export interface Answer {
  /**
   * The exit code: for `run`, the remote command's own, or 255 for `ssh`'s own failures (with its
   * words on `stderr`). null when the process was ended (a time-out or a cut) or never started.
   */
  readonly code: number | null;
  /** Standard output, read as UTF-8, at most `ANSWER_LIMIT_BYTES`. */
  readonly stdout: string;
  /** Standard error, read as UTF-8, at most `ANSWER_LIMIT_BYTES`. */
  readonly stderr: string;
  /** The time limit ended the call. Never said by a code. */
  readonly timedOut: boolean;
  /** An output went past `ANSWER_LIMIT_BYTES`. Never said by a code. */
  readonly cut: boolean;
}

/**
 * The options the transport gives `ssh` on every `run` and `forward`, in this order, before `--`,
 * the name and the command. These make it refuse what it would otherwise ask about; `shownCommands`
 * shows them in the line a person sees.
 * - `StrictHostKeyChecking=yes`: a host that is not already among the person's known hosts is
 *   refused, never added.
 * - `UpdateHostKeys=no`: no key the host offers is ever written to the known hosts.
 */
export const SSH_SAFE_OPTIONS = [
  "-o",
  "StrictHostKeyChecking=yes",
  "-o",
  "UpdateHostKeys=no",
] as const;

/**
 * The options that only keep `ssh` silent, given after `SSH_SAFE_OPTIONS`. `shownCommands` leaves
 * them out of the line a person sees.
 * - `BatchMode=yes`: no prompt of any kind; a sign-in that needs one fails.
 * - `PasswordAuthentication=no`, `KbdInteractiveAuthentication=no`: no password is ever tried.
 * - `ConnectTimeout=15`: a box that does not answer fails in 15 seconds.
 * - `-T`: no terminal is asked for.
 */
export const SSH_QUIET_OPTIONS = [
  "-o",
  "BatchMode=yes",
  "-o",
  "PasswordAuthentication=no",
  "-o",
  "KbdInteractiveAuthentication=no",
  "-o",
  "ConnectTimeout=15",
  "-T",
] as const;

/** A forward that is held: a free port on this computer's loopback leads to the box's loopback port. */
export interface Forward {
  readonly state: "forwarded";
  /** The local port, on the loopback address only. */
  readonly localPort: number;
  /** Resolves once with the `ssh` process's end, whether `close` ended it or it dropped. */
  readonly ended: Promise<Answer>;
  /** Ends the `ssh` process; resolves when it has exited. Closing twice is harmless. */
  close(): Promise<void>;
}

/** A forward that could not be held: the answer of the `ssh` that tried. */
export interface ForwardFailed {
  readonly state: "forward-failed";
  readonly answer: Answer;
}

/**
 * What the app's main process does for the package. Every method resolves; only an abort rejects.
 * The `name` argument is always one the package checked (a plain alias or `user@host`, never
 * starting with `-`); the transport passes it to `ssh` as an argument of its own, after `--`, and
 * never puts it inside a shell text. A `command` is always a fixed text of the package's; the
 * transport passes it to `ssh` unchanged, as one argument after the name.
 */
export interface Transport {
  /**
   * `ssh <SSH_SAFE_OPTIONS> <SSH_QUIET_OPTIONS> -- <name> <command>`: runs `command` on the box named
   * `name` through the system's `ssh`, with the person's own settings and known hosts. It answers
   * no prompt, uses no password and adds no key.
   */
  run(name: string, command: string, options: RunOptions): Promise<Answer>;
  /**
   * `ssh -G -- <name>`: what the person's SSH settings resolve `name` to, one `key value` a line
   * (`hostname`, `user`, `port`, `hostkeyalias` among them). Nothing is dialled.
   */
  resolve(name: string, options: CallOptions): Promise<Answer>;
  /**
   * `ssh-keygen -F <host>` against the person's known hosts files: `<host>` is `hostName` when
   * `port` is 22 and `[hostName]:port` otherwise. Code 0 when found, 1 when not. Nothing is added
   * or changed. The package passes the host key alias as `hostName` when the settings set one.
   */
  known(hostName: string, port: number, options: CallOptions): Promise<Answer>;
  /**
   * `ssh <SSH_SAFE_OPTIONS> <SSH_QUIET_OPTIONS> -N -o ExitOnForwardFailure=yes -L <local>:<remote>
   * -- <name>`, both ends on the loopback address, `<local>` a free port the transport picks.
   * Resolves once the forward is listening, or with why it is not.
   */
  forward(name: string, remotePort: number, options: CallOptions): Promise<Forward | ForwardFailed>;
  /**
   * The texts of the person's SSH settings: `~/.ssh/config` first, then each file its `Include`
   * lines name, in the order `ssh` reads them. An empty list when there is none. The package only
   * parses them.
   */
  settingsText(options: CallOptions): Promise<readonly string[]>;
  /**
   * `tailscale status --json`'s text when Tailscale is installed on this computer, or null when it
   * is not or the call failed.
   */
  peersText(options: CallOptions): Promise<string | null>;
}

// ---------------------------------------------------------------------------------------------
// The results. Every state is a fixed word; the app writes the sentences. Nothing a box printed
// is in a result beyond the values named here, each checked against its pattern.

/** Where a found machine was found. */
export type FoundFrom = "ssh" | "tailscale";

/** A machine the person may pick: listed only, never reached. */
export interface FoundMachine {
  /** The name as the person's SSH settings write it, else Tailscale's short name. */
  readonly name: string;
  /** Each place it was found, `ssh` first. */
  readonly from: readonly FoundFrom[];
  /** Tailscale says its system is Windows. false when only the SSH settings name it. */
  readonly windows: boolean;
  /** Tailscale says it is online now; null when only the SSH settings name it. */
  readonly online: boolean | null;
}

/** `reach`: the box answered a do-nothing command as the person's own user. */
export interface Reached {
  readonly state: "reached";
  /** The user the person's SSH settings sign in as. */
  readonly user: string;
  /** The host name the person's SSH settings dial. */
  readonly hostName: string;
  readonly port: number;
}

/**
 * Why `reach` stopped, in the order it checks:
 * - `bad-name`: the name is not a plain alias or `user@host` of allowed characters; nothing ran.
 * - `root`: the settings sign in as `root`; refused before anything is dialled.
 * - `host-unknown`: the host is not among the person's known hosts; `runOnce` is the line to run
 *   once in a terminal.
 * - `sign-in-failed`: the box refused the sign-in.
 * - `unreachable`: the box could not be reached, or did not answer in time.
 * - `ssh-failed`: any other failure, including an answer that could not be read.
 */
export type ReachFailure =
  | { readonly state: "bad-name" }
  | { readonly state: "root" }
  | { readonly state: "host-unknown"; readonly runOnce: string }
  | { readonly state: "sign-in-failed" }
  | { readonly state: "unreachable" }
  | { readonly state: "ssh-failed" };

export type ReachResult = Reached | ReachFailure;

/** The engine found on the box. */
export interface EngineFound {
  /** Its version, checked against the version pattern. */
  readonly version: string;
  /** Its `status --json` says it is running. */
  readonly running: boolean;
}

/** `look`: a box the engine can run on. */
export interface Looked {
  /** `installed` when the engine is there, else `ready-to-install`. */
  readonly state: "ready-to-install" | "installed";
  readonly system: "darwin" | "linux";
  readonly arch: "arm64" | "x64";
  /** The user's name on the box, checked against the user pattern. */
  readonly user: string;
  /** The user's home folder on the box, checked against the home pattern. */
  readonly home: string;
  readonly engine: EngineFound | null;
}

/**
 * Why `look` stopped:
 * - `bad-name`: the name is not one (as `reach`'s); nothing ran.
 * - `windows`: the box is Windows.
 * - `root`: the user's id on the box is 0, whatever its name.
 * - `unsupported-system`: any other system or machine type, or a Linux whose C library is not one
 *   the engine's program runs on.
 * - `look-failed`: the answer could not be read.
 */
export type LookFailure =
  | { readonly state: "bad-name" }
  | { readonly state: "windows" }
  | { readonly state: "root" }
  | { readonly state: "unsupported-system" }
  | { readonly state: "look-failed" };

export type LookResult = Looked | LookFailure;

/** The steps the app shows, each with its "Show what runs". */
export type StepId = "connected" | "installing" | "keep-running" | "connect";

// ---------------------------------------------------------------------------------------------
// Not built yet: the next piece's results, so the screens can be built against them. A state may
// be added to these before they are built.

/** Not built yet. `install`: the engine's program put under the person's home on the box. */
export type InstallResult =
  { readonly state: "installed"; readonly version: string } | { readonly state: "install-failed" };

/** Not built yet. `keepRunning`: the engine kept running on the box as the person's own service. */
export type KeepRunningResult =
  { readonly state: "running" } | { readonly state: "keep-running-failed" };

/** Not built yet. `connect`: a forward held to the engine on the box, and the app paired with it. */
export type ConnectResult =
  { readonly state: "connected"; readonly forward: Forward } | { readonly state: "connect-failed" };

/** Not built yet. `update`: the engine on the box brought to the app's version. */
export type UpdateResult =
  { readonly state: "updated"; readonly version: string } | { readonly state: "update-failed" };

/** Not built yet. `remove`: the engine and its service taken off the box; the person's bots kept. */
export type RemoveResult = { readonly state: "removed" } | { readonly state: "remove-failed" };
