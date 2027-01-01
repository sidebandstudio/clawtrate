// The transport: what the app's main process does for this package, and the results the package
// gives back. The app owns the SSH (it runs the system's own `ssh`, `ssh-keygen` and `tailscale`);
// the package owns every decision. The package itself reads no file, starts no program, opens no
// socket and reads no environment variable: everything it learns comes through a `Transport`.

/** A signal that ends a call early. A DOM or Node `AbortSignal` is one. */
export interface StopSignal {
  readonly aborted: boolean;
  /** Why it aborted: what an aborted call rejects with. */
  readonly reason?: unknown;
  addEventListener(type: "abort", listener: () => void, options?: { once?: boolean }): void;
  removeEventListener(type: "abort", listener: () => void): void;
}

/** How long a call may take, and what ends it early. */
export interface CallOptions {
  /**
   * When it aborts, the call's process is ended and its promise rejects with the signal's reason.
   * A signal that is already aborted when a call starts ends that call at once, the same as an
   * abort during it.
   */
  readonly signal?: StopSignal;
  /** The call's time limit in milliseconds. Past it, the process is ended and `timedOut` is true. */
  readonly timeoutMs: number;
  /**
   * Called with the link when `ssh` says Tailscale SSH holds the connection for a check in the
   * browser, as the app's transport reads its banner. The first one moves the call's time limit to
   * `CHECK_WAIT_MS` from then, once: a later link never moves it again. Such a call runs `ssh` with
   * `SSH_CHECK_OPTIONS`. The link is the caller's to hold for that call only: never logged or kept.
   */
  readonly onCheck?: (link: string) => void;
}

/** How long a call Tailscale SSH holds for a check waits for the person, from when it asked. */
export const CHECK_WAIT_MS = 10 * 60_000;

export interface RunOptions extends CallOptions {
  /**
   * Written to the command's standard input, which is then closed. Without it, the input is empty.
   * A string: in this version the box downloads the engine's program itself. Sending a file over the
   * connection will be a separate call of its own (`send(name, command, localFile, options)`), not
   * declared yet.
   */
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
  /**
   * On Windows only: the program is in none of the places the transport looks in. Never set for one
   * that is there and couldn't be started.
   */
  readonly missing?: true;
}

// The options the transport gives `ssh`, in four lists, so there is one place they are written.
// On `run`: `SSH_SAFE_OPTIONS`, `SSH_QUIET_OPTIONS`, `SSH_RUN_OPTIONS`, then `--`, the name and the
// command. On `forward`: `SSH_SAFE_OPTIONS`, `SSH_QUIET_OPTIONS`, `SSH_FORWARD_OPTIONS`, then `-L`
// and its argument, `--` and the name; on Windows `SSH_STREAM_OPTIONS`, then `-W` and its argument.
//
// What stays the person's own: their host aliases and what each resolves to (host name, user,
// port), a jump host or proxy command, their keys, identity files and agent. A jump host's hop is
// its own `ssh` with the person's settings for that host: it gets none of these options.

/**
 * The options that refuse what `ssh` would otherwise ask about, so a host key is only ever checked,
 * never taken. On `newKey`, after `SSH_NEW_KEY_OPTIONS`, whose own value for it stands.
 * - `StrictHostKeyChecking=yes`: a host that is not already among the person's known hosts is
 *   refused, never added. This, not the package's own lookup, is what keeps a key from being taken.
 * - `UpdateHostKeys=no`: no key the host offers is ever written to the known hosts.
 * - `VerifyHostKeyDNS=no`: a key is never taken from DNS.
 * - `NoHostAuthenticationForLocalhost=no`: the key is checked on this computer's own addresses too.
 *   A person's `NoHostAuthenticationForLocalhost yes` would otherwise skip the check for a loopback
 *   address whatever `StrictHostKeyChecking` says.
 */
export const SSH_SAFE_OPTIONS = [
  "-o",
  "StrictHostKeyChecking=yes",
  "-o",
  "UpdateHostKeys=no",
  "-o",
  "VerifyHostKeyDNS=no",
  "-o",
  "NoHostAuthenticationForLocalhost=no",
] as const;

/**
 * On `newKey` only, first of all: the one call that takes a key it doesn't know, into an empty file
 * of the app's own that nothing else reads (`UserKnownHostsFile=<that file>`, given beside these).
 * - `StrictHostKeyChecking=accept-new`: `ssh` writes the key it was shown to that file.
 * - `GlobalKnownHostsFile=/dev/null`, `CheckHostIP=no`: that file holds this one key and no other.
 * - `PreferredAuthentications=none`, `PubkeyAuthentication=no`: it offers the computer no key or
 *   password. `ssh`'s first request there still names the user, and a computer on the way is signed
 *   in to as ever. `-N`: no command runs there.
 */
export const SSH_NEW_KEY_OPTIONS = [
  "-o",
  "StrictHostKeyChecking=accept-new",
  "-o",
  "GlobalKnownHostsFile=/dev/null",
  "-o",
  "CheckHostIP=no",
  "-o",
  "PreferredAuthentications=none",
  "-o",
  "PubkeyAuthentication=no",
  "-N",
] as const;

/**
 * Not shown; on every `run`, `forward` and `newKey`. They keep `ssh` silent and keep anything of this
 * computer's from going to the box.
 * - `BatchMode=yes`: no prompt of any kind; a sign-in that needs one fails.
 * - `PasswordAuthentication=no`, `KbdInteractiveAuthentication=no`: no password is ever tried.
 * - `ConnectTimeout=15`: a box that does not answer fails in 15 seconds.
 * - `-T`: no terminal is asked for.
 * - `ForwardAgent=no`, `ForwardX11=no`: the person's agent and display stay on this computer.
 * - `PermitLocalCommand=no`: no `LocalCommand` of the settings runs here.
 * - `RemoteCommand=none`: the settings' own remote command never replaces the package's.
 * - `ControlMaster=no`, `ControlPath=none`: a connection of its own, never one shared with a
 *   session the person has open.
 * - `LogLevel=ERROR`: only `ssh`'s errors reach `stderr`.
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
  "-o",
  "ForwardAgent=no",
  "-o",
  "ForwardX11=no",
  "-o",
  "PermitLocalCommand=no",
  "-o",
  "RemoteCommand=none",
  "-o",
  "ControlMaster=no",
  "-o",
  "ControlPath=none",
  "-o",
  "LogLevel=ERROR",
] as const;

/**
 * Not shown; first of all, on a call that passes `onCheck` only. `LogLevel=INFO`: the server's
 * sign-in banner reaches `stderr` too, as Tailscale SSH asks for its check in it and `ssh` drops it
 * below INFO. `ssh` takes the first value it is given for an option, so this comes before
 * `SSH_QUIET_OPTIONS`.
 */
export const SSH_CHECK_OPTIONS = ["-o", "LogLevel=INFO"] as const;

/**
 * Not shown; first of all, on `triedKeys` only. `LogLevel=DEBUG3`: `ssh` says what became of each
 * key. Below it, a key whose file is gone from its usual place looks like one that needs its
 * passphrase: `ssh` passes over both in silence.
 */
export const SSH_KEYS_OPTIONS = ["-o", "LogLevel=DEBUG3"] as const;

/**
 * Not shown; on `run` only. `ClearAllForwardings=yes`: no forward the settings name is opened. It
 * cannot go on `forward`, whose forward it would clear.
 */
export const SSH_RUN_OPTIONS = ["-o", "ClearAllForwardings=yes"] as const;

/**
 * Shown; on `forward` only, before its `-L`. `-N`: no command runs on the box, only the forward is
 * held. `ExitOnForwardFailure=yes`: `ssh` ends when the forward cannot be opened, rather than
 * staying signed in with no forward.
 */
export const SSH_FORWARD_OPTIONS = ["-N", "-o", "ExitOnForwardFailure=yes"] as const;

/**
 * Not shown; on Windows' `forward` only, before its `-W`. `-W` implies both, but the person's
 * settings could turn them off. Nothing newer than OpenSSH 8.1, which Windows 10 may have: `ssh`
 * refuses to start with an option it doesn't know.
 */
export const SSH_STREAM_OPTIONS = [...SSH_RUN_OPTIONS, "-o", "ExitOnForwardFailure=yes"] as const;

/** The longest socket path the package takes, in bytes: short enough for a socket on every system. */
export const SOCKET_PATH_LIMIT = 100;

/** Where on the box a forward leads: the loopback address the engine listens on. */
export const FORWARD_HOST = "127.0.0.1";

/**
 * How a forward is dialled: never through a local TCP port, which another local process, another
 * user's included, could take between its choice and its bind, or connect to afterwards.
 * - `socketPath`: a Unix socket of the app's own on this computer (see `Forward`).
 * - `dial`, on Windows: a stream of its own for each call, the private standard input and output
 *   of a fresh `ssh -W` (`SSH_STREAM_OPTIONS`), checked and signed in like every other. Nothing
 *   listens, so there is no path to keep closed. The stream is the host's own kind (a Node
 *   `Duplex`), which this package only hands on. It never throws: one that can't be opened closes.
 */
export type ForwardRoute =
  | { readonly socketPath: string; readonly dial?: never }
  | { readonly socketPath: null; readonly dial: () => object };

/**
 * A forward that is held: it leads to the engine's port on the box's loopback.
 *
 * On Windows nothing is held between two dials, so there is nothing that drops: `ended` resolves
 * once `close` was called, and a stream that ends is the caller's to see. What follows is of a
 * socket.
 *
 * The socket's path is in `ssh`'s arguments, so every local user can read it in the process list.
 * The path is no secret: the socket's folder is what keeps the forward the app's own. The
 * transport makes and keeps that folder so:
 * - Its parent is private to the app's user: a per-user folder no other user can write into, never
 *   a shared temporary folder such as `/tmp`.
 * - It is made fresh for each forward, closed (mode 0700) from its creation, with nothing else in
 *   it; `ssh` creates the socket inside it.
 * - It stays, the app's own and closed, until `close()` is called, also when `ssh` ends on its own.
 *   Once `forward()` has answered `forwarded`, only `close()` removes it, and the socket. So a path
 *   the package handed on can never be taken by someone else while a caller may still dial it.
 * - When `forward()` settles with anything but `forwarded` (a `forward-failed` answer, or a
 *   rejection on an abort), the transport has removed the folder itself before it settles.
 *
 * Another program of the app's own user can reach the forward, as it can the folder; it cannot
 * reach the pairing code, which only `connect`'s caller is given.
 */
export type Forward = HeldForward & ForwardRoute;

export interface HeldForward {
  /**
   * "forwarded" means `ssh`'s own socket is there; on Windows, that the engine answered through a
   * first `ssh -W`. The folder's privacy, its owner and what already is at the path are the
   * transport's alone to guarantee: the package cannot see them. The package checks the path's text
   * only, and refuses (closing the forward) one that is not absolute, holds a character that is not
   * printable ASCII, is longer than `SOCKET_PATH_LIMIT` bytes, has a `.`, `..` or empty part (`//`),
   * ends with `/`, or holds a `:` (which separates the parts of `ssh`'s `-L` argument).
   */
  readonly state: "forwarded";
  /**
   * Resolves once with the `ssh` process's end, whether `close` ended it or it dropped. The
   * package takes a rejection for an end as well.
   *
   * `ssh` exits 0 when the app itself closes the forward, as it may when it drops. So the
   * transport remembers that `close()` ended it, and reports that end as its own close, with
   * `code: null`, never as a drop. Text on `ssh`'s `stderr` is never read as a failure (macOS
   * prints a `setsockopt TCP_NODELAY` line on a socket forward even with `LogLevel=ERROR`): only
   * the process's exit and the socket being there count.
   */
  readonly ended: Promise<Answer>;
  /**
   * Ends the `ssh` process if it still runs, then removes the socket and its folder; resolves when
   * both are done. On Windows, ends the `ssh` of every dial, and no dial after it opens. Closing
   * twice is harmless.
   */
  close(): Promise<void>;
}

/** A forward that could not be held: the answer of the `ssh` that tried. */
export interface ForwardFailed {
  readonly state: "forward-failed";
  readonly answer: Answer;
}

/** One of the person's SSH settings files. */
export interface SettingsFile {
  /** Where the transport read it. The package never opens a path. */
  readonly path: string;
  readonly text: string;
  /**
   * The `Include` line that names it: the file at `file` in the list, before this one, and the
   * line counted from 0 as `text.split("\n")` gives them. Absent for `~/.ssh/config`.
   */
  readonly from?: { readonly file: number; readonly line: number };
}

/** The most bytes of Tailscale's status the transport hands over: 1 MiB. Past it, `peersText` is null. */
export const PEERS_LIMIT_BYTES = 1024 * 1024;

/** A single public key, without its comment or the path of the identity. */
export type PublicIdentity = { line: string; file?: string };

/**
 * What the app's main process does for the package. Every method resolves; only an abort rejects.
 * **The transport keeps and logs nothing of a `run`'s output**: one of them carries a pairing code.
 * The `name` argument is always one the package checked (a plain alias or `user@host`, never
 * starting with `-`, never digits alone); the transport passes it to `ssh` as an argument of its
 * own, after `--`, and never puts it inside a shell text. A `command` is always a fixed text of the
 * package's; the transport passes it to `ssh` unchanged, as one argument after the name.
 */
export interface Transport {
  /**
   * `ssh <SSH_SAFE_OPTIONS> <SSH_QUIET_OPTIONS> <SSH_RUN_OPTIONS> -- <name> <command>`: runs
   * `command` on the box named `name` through the system's `ssh`, with the person's own settings
   * and known hosts. It answers no prompt, uses no password and adds no key.
   */
  run(name: string, command: string, options: RunOptions): Promise<Answer>;
  /**
   * On a Mac and on Windows: `run` with `SSH_KEYS_OPTIONS`. Add asks on the original call.
   * Never forward its diagnostic output to a window.
   */
  triedKeys?(name: string, command: string, options: RunOptions): Promise<Answer>;
  /** Match the first offer against local public keys only. Settings come from resolve. */
  publicIdentity?(
    settings: string,
    fingerprint: string,
    call: CallOptions,
    agent?: boolean,
  ): Promise<PublicIdentity | null>;
  /**
   * `ssh -G -- <name>`: what the person's SSH settings resolve `name` to, one `key value` a line
   * (`hostname`, `user`, `port`, `hostkeyalias`, `userknownhostsfile`, `globalknownhostsfile` and
   * `nohostauthenticationforlocalhost` among them). Nothing is dialled. It runs with none of the
   * options of the lists above, so every line is the person's own settings as they wrote them,
   * never what a forced option makes of them: the package reads the person's own
   * `nohostauthenticationforlocalhost` from it.
   */
  resolve(name: string, options: CallOptions): Promise<Answer>;
  /**
   * Whether the host is among the person's known hosts: `ssh-keygen -F <host> -f <file>` for each
   * of `files`, `<host>` being `hostName` when `port` is 22 and `[hostName]:port` otherwise. `files`
   * are the paths `resolve`'s `userknownhostsfile` and `globalknownhostsfile` lines name, as given;
   * each is handed to the lookup as its own argument, a leading `~/` meaning the person's home as
   * `ssh` reads it. Code 0 when any file holds the host, 1 when none does, and 255 when none that
   * could be read does and one couldn't. A file that is not there is "not found" in it, never a
   * failure. Nothing is added or changed. The package passes the host
   * key alias as `hostName` when the settings set one.
   */
  known(
    hostName: string,
    port: number,
    files: readonly string[],
    options: CallOptions,
  ): Promise<Answer>;
  /**
   * `ssh <SSH_NEW_KEY_OPTIONS> -o UserKnownHostsFile=<file> <SSH_SAFE_OPTIONS> <SSH_QUIET_OPTIONS>
   * <SSH_RUN_OPTIONS> -- <name>`: the known-hosts text `ssh` wrote of the key the computer named
   * `name` shows, reached as `run` reaches it, and what `ssh-keygen -l -E sha256 -f <file>` says of
   * it; null when it wrote none in time, or `ssh-keygen -F <host> -f <file>` doesn't find `host` there,
   * as `ssh` writes it (`[host]:port` off port 22): the line may name it by a hash. `file` is empty, in a folder the transport made fresh and
   * closed, and is gone once this settles. `ssh` is ended as soon as the key is there: it offers no key or
   * password, and runs nothing there.
   */
  newKey(name: string, host: string, options: CallOptions): Promise<ShownText | null>;
  /**
   * Adds `line` at the end of the known-hosts file `file` (as `resolve` names it, a leading `~/`
   * meaning the person's home) in one write, on a line of its own: whether it did. Nothing in the
   * file is read past its last byte, changed or removed. A file that isn't there is made, closed to
   * others, and so is `~/.ssh`, as `ssh` makes both.
   */
  keepKey(file: string, line: string): Promise<boolean>;
  /**
   * `ssh <SSH_SAFE_OPTIONS> <SSH_QUIET_OPTIONS> <SSH_FORWARD_OPTIONS>
   * -L <socketPath>:<FORWARD_HOST>:<remotePort> -- <name>`: `ssh` creates the Unix socket at
   * `socketPath`, in a folder the transport made fresh and closed, inside a parent private to the
   * app's user, and keeps until `close()`, also after `ssh` ends (see `Forward`). Resolves once the
   * socket is there, or with why it is not. When it settles with anything but `forwarded` (a
   * failed answer, a time-out, or a rejection on an abort), the transport has removed the folder
   * itself before it settles; once `forwarded` is answered, only `close()` removes it. Once it is
   * held, `ssh`'s `stderr` decides nothing: an end the app's own `close()` made is reported as that
   * close (`code: null`), never as a drop, though `ssh` exits 0 for both (see `Forward.ended`).
   *
   * On Windows: `ssh <SSH_SAFE_OPTIONS> <SSH_QUIET_OPTIONS> <SSH_STREAM_OPTIONS>
   * -W <FORWARD_HOST>:<remotePort> -- <name>`, for a first request that changes nothing there, and
   * again for each dial. `forwarded` once the engine answered that request. Each dial has the call's
   * own limits until the engine answers in it: its `timeoutMs`, and `onCheck` with its wait.
   */
  forward(name: string, remotePort: number, options: CallOptions): Promise<Forward | ForwardFailed>;
  /**
   * The person's SSH settings files: `~/.ssh/config` first, then each file its `Include` lines
   * name, followed as `ssh` follows them, in the order it reads them, each with the line that
   * includes it (`from`). A file included from two lines is listed twice. An empty list when there
   * is none. The package only parses the texts.
   */
  settingsText(options: CallOptions): Promise<readonly SettingsFile[]>;
  /**
   * `tailscale status --json`'s text when Tailscale is installed on this computer; null when it is
   * not, the call failed, or the text is over `PEERS_LIMIT_BYTES`.
   */
  peersText(options: CallOptions): Promise<string | null>;
  /**
   * This computer's account name, the user `ssh` signs in as when the settings name none. Without
   * it, a name with no `User` is listed apart from one whose `User` is this account.
   */
  readonly localUser?: string;
  /**
   * This account's home, as the system says it: `ssh` names its own known hosts by it. Without it,
   * only `~/.ssh/known_hosts` is known as those.
   */
  readonly localHome?: string;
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
  /**
   * Every name of the machine, the row's name first: the settings' names for it and their
   * `HostName`s, then Tailscale's short name, full name and addresses.
   */
  readonly names: readonly string[];
  /** Each place it was found, `ssh` first. */
  readonly from: readonly FoundFrom[];
  /** Tailscale says its system is Windows; false for a machine no Tailscale device is. */
  readonly windows: boolean;
  /**
   * Tailscale says it is online now; null for a machine no Tailscale device is, even when a
   * device shares its short name while its `HostName` leads elsewhere: that device is another box.
   */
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
 * Why `reach` stopped. It checks the name, resolves it, refuses a root user, then runs `true`;
 * only when `ssh` itself fails does it read whether the name resolved, then look the host up in
 * the known hosts.
 * - `bad-name`: the name is not a plain alias or `user@host` of allowed characters; nothing ran.
 * - `root`: the settings sign in as `root`; refused before anything is dialled.
 * - `host-unknown`: `ssh` refused the host because it is not among the person's known hosts. `key`:
 *   the one it shows, read on a connection of its own, for the person to say yes to (`trust.ts`).
 *   `why`, when there is none to say yes to: it couldn't be read (`unread`) or kept (`unsaved`), the
 *   person's settings keep their keys where the package can't look or add (`settings`), or it was a
 *   computer on the way that `ssh` doesn't know (`jump`; `via`, its name, when the settings name
 *   one). Neither, when nobody asked for the key.
 * - `key-not-kept`: as `host-unknown`, but the machine's own settings keep no key, so running `ssh`
 *   once cannot help: the known-hosts file `ssh` adds keys to (the first `userknownhostsfile`) is
 *   `/dev/null` or `none`, or the host is `localhost` or a loopback address, reached directly (no
 *   `ProxyJump` or `ProxyCommand`), with no host key alias, and the person's settings say
 *   `NoHostAuthenticationForLocalhost yes`. No command.
 * - `sign-in-failed`: the box refused the sign-in. `passphrase`, on a Mac and on Windows: it takes a
 *   key of the person's that `ssh` couldn't open, as the key has a passphrase and no agent holds it.
 *   Add distinguishes a refusal listing only keys from one offering another method as well.
 * - `unreachable`: the box could not be reached (its name included: one that does not resolve), or
 *   did not answer in time.
 * - `ssh-failed`: any other failure, including an answer that could not be read. `hostKey`: `ssh`
 *   refused the key of a host it knows, as when that key changed, so only the person can go on.
 *   `revoked`: that key was taken back. `forget`: the line that removes the known key, for a person
 *   who knows why it changed. `jump`: the
 *   key is that of a computer on the way. `no-ssh`, on Windows only: this computer has no `ssh`.
 */
/** `Transport.newKey`'s: the line `ssh` wrote of a key, and `ssh-keygen`'s own of the same file. */
export interface ShownText {
  readonly line: string;
  readonly print: string;
}

/** A computer's key as a person sees it: its kind and fingerprint, as `ssh` itself writes them. */
export interface ShownKey {
  readonly type: string;
  readonly fingerprint: string;
}

export type ReachFailure =
  | { readonly state: "bad-name" }
  | { readonly state: "root" }
  | {
      readonly state: "host-unknown";
      readonly key?: ShownKey;
      readonly why?: "unread" | "unsaved" | "settings" | "jump";
      readonly via?: string;
    }
  | { readonly state: "key-not-kept" }
  | { readonly state: "sign-in-failed"; readonly why?: "passphrase" | "other-methods" }
  | {
      readonly state: "sign-in-failed";
      readonly why: "keys-only";
      readonly identity: "none" | "unavailable";
    }
  | {
      readonly state: "sign-in-failed";
      readonly why: "keys-only";
      readonly user: string;
      readonly identity: PublicIdentity;
    }
  | { readonly state: "unreachable" }
  | {
      readonly state: "ssh-failed";
      readonly hostKey?: true;
      readonly forget?: string;
      readonly revoked?: true;
      readonly why?: "jump" | "no-ssh";
      readonly via?: string;
    };

export type ReachResult = Reached | ReachFailure;

/** The engine found on the box. */
export interface EngineFound {
  /**
   * Its version, checked against the version pattern; null when its `--version --json` answer
   * could not be read. The engine is there all the same, and an install must not write over it.
   */
  readonly version: string | null;
  /** What its `status --json` says of `running`; null when that answer could not be read. */
  readonly running: boolean | null;
}

/** `look`: a box the engine can run on. */
export interface Looked {
  /** `installed` when the engine's program is there, whether or not it answered; else `ready-to-install`. */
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

/** The steps the app shows. */
export type StepId = "connected" | "installing" | "keep-running" | "connect";

// ---------------------------------------------------------------------------------------------
// The release package the app hands `install` and `update`: made by the app's own release, and
// still checked by the package before anything is run (`checkPackage`).

/** The systems and machine types a release has a package for. */
export type EngineTarget = "darwin-arm64" | "darwin-x64" | "linux-x64" | "linux-arm64";

/** One target's tarball. */
export interface PackageFile {
  /** An https address of allowed characters only. */
  readonly url: string;
  /** Its size in bytes: a whole number, at most `PACKAGE_SIZE_LIMIT`. */
  readonly size: number;
  /** Its SHA-256: 64 lower-case hex characters. */
  readonly sha256: string;
}

/** The release's package: its version, and a tarball for each target it has. */
export interface ReleasePackage {
  readonly version: string;
  readonly files: Readonly<Partial<Record<EngineTarget, PackageFile>>>;
}

/**
 * Where an install stopped, for the app's log, never the box's text:
 * - `look`: the look handed in is not one of a box the engine can go on.
 * - `root`, `home`: the script ran as root, or not in the look's home.
 * - `folder`, `temp`: the program folder or its temporary folder could not be made (or is a link).
 * - `busy`: another install holds the box's install lock.
 * - `space`: the download or the unpack could not be written: the box's disk is full (or a quota).
 * - `current`: `current` is there and is not a link; nothing was downloaded.
 * - `no-hash-tool`: neither `shasum` nor `sha256sum` is there, so nothing could be checked.
 * - `unpack`, `contents`: the tarball did not unpack, or did not hold the one expected folder and
 *   its files as plain files.
 * - `start`: the unpacked program did not run at all: its `--version --json` exited with a status
 *   other than 0 (one the system cannot run, a missing library, a crash).
 * - `version`: the unpacked program ran (exit 0) and did not answer the package's version.
 * - `move`, `link`, `bin-link`: the version's folder, `current` or `~/.local/bin`'s link.
 * - `check`: after the swap, `current`, the version's folder or the link was not what was made.
 * - `stopped`: the script was ended by a signal.
 * - `no-answer`: the script's answer could not be read (it timed out, was cut or said nothing known).
 */
export type InstallStep =
  | "look"
  | "root"
  | "home"
  | "folder"
  | "busy"
  | "current"
  | "temp"
  | "space"
  | "no-hash-tool"
  | "unpack"
  | "contents"
  | "start"
  | "version"
  | "move"
  | "link"
  | "bin-link"
  | "check"
  | "stopped"
  | "no-answer";

/**
 * `install`:
 * - `installed`: the version is in `~/.clawtrate-engine/program/<version>`, `current` names it and
 *   `~/.local/bin/clawtrate-engine` leads to it; or the look found that version already there.
 * - `no-download`: no download tool, or the download failed: the box cannot reach the address.
 * - `checksum-mismatch`: the download's size or SHA-256 is not the package's.
 * - `install-failed`: anything else, with `at`.
 * - `no-package`: the app has no package, or it failed its checks.
 * - `unsupported-system`: the package has no tarball for the box's system and machine type.
 * - `bad-name`: the name is not one; nothing ran.
 */
export type InstallResult =
  | { readonly state: "installed"; readonly version: string }
  | { readonly state: "no-download" }
  | { readonly state: "checksum-mismatch" }
  | { readonly state: "install-failed"; readonly at: InstallStep }
  | { readonly state: "no-package" }
  | { readonly state: "unsupported-system" }
  | { readonly state: "bad-name" };

/** Where keeping the engine running stopped: its `service install`, or an answer not read. */
export type KeepRunningStep = "look" | "service" | "not-running" | "no-answer";

/** Where the phone can reach the engine on the box: Tailscale's host for it, and its port. */
export interface PhoneAddress {
  readonly host: string;
  readonly port: number;
}

/**
 * Whether the person's services outlive their logout on a Linux box, as `loginctl` says: `"on"`,
 * `"off"`, or `"unknown"` when the system did not say. Never `"on"` unless it said so.
 */
export type Lingering = "on" | "off" | "unknown";

/**
 * `keepRunning`:
 * - `running`: the engine runs on the box as the person's own service. `lingering` as the engine
 *   said it on Linux, or null on a Mac, which has none. With `"off"` or `"unknown"`,
 *   `lingerCommand` is the line an administrator runs to turn it on (built by the package from the
 *   look's checked user); otherwise null. `phone` is where Tailscale serves it, or null when
 *   Tailscale can't.
 * - `no-session`: a Mac with nobody at its screen; the service is written and starts at the next
 *   login.
 * - `root`: the engine refused to run as root.
 * - `port-in-use`: the service is installed, but its engine can't start, as another program on the
 *   box holds its `port` (checked as a whole number from 1 to 65535).
 * - `not-installed`: the box has no engine's program to run (`sh` found none: exit 127).
 * - `keep-running-failed`: anything else, with `at`.
 * - `bad-name`: the name is not one; nothing ran.
 */
export type KeepRunningResult =
  | {
      readonly state: "running";
      readonly lingering: Lingering | null;
      readonly lingerCommand: string | null;
      readonly phone: PhoneAddress | null;
    }
  | { readonly state: "no-session" }
  | { readonly state: "root" }
  | { readonly state: "port-in-use"; readonly port: number }
  | { readonly state: "not-installed" }
  | { readonly state: "keep-running-failed"; readonly at: KeepRunningStep }
  | { readonly state: "bad-name" };

/** Where a connect stopped: the engine's status, the forward, or the pairing code. */
export type ConnectStep = "status" | "forward" | "pair";
export type ConnectFailed = { readonly state: "connect-failed"; readonly at: ConnectStep };

/** A pairing code made on the box. */
export interface PairCode {
  /** Empty, as `expiresAt` is, when none was asked for. */
  readonly code: string;
  /** When the code ends, as an ISO 8601 time. */
  readonly expiresAt: string;
  /** The pin of the engine's key, as `pair` said it with the code; none from an engine that has none. */
  readonly key?: string;
}

/**
 * How `connected` is dialled, and its code. Over a socket the code comes with it. Over streams each
 * dial signs in for itself and may wait for a check, longer than a code lasts, so none is made until
 * the app needs one and calls `pair`: it makes a new one at each call, on the same terms, with the
 * signal and `onCheck` that `connect` was given.
 */
export type ConnectRoute =
  | ({ readonly socketPath: string; readonly dial?: never; readonly pair?: never } & PairCode)
  | {
      readonly socketPath: null;
      readonly dial: () => object;
      readonly code?: never;
      readonly key?: never;
      pair(): Promise<(PairCode & { readonly state: "made" }) | ConnectFailed>;
    };

/**
 * `connect`, for a machine set up now or before:
 * - `connected`: a forward is held to the engine on the box, from the Unix socket at `socketPath` on
 *   this computer, and `code` is a pairing code good once until `expiresAt`; on Windows it is dialled
 *   by `dial`, with a code from `pair` (`ConnectRoute`). The app's client dials it and redeems the
 *   code at once through it, sending the `Host` header of the engine's own loopback name and
 *   `enginePort` (the engine answers only to that), and keeps the device's credential as for any
 *   engine. **The code is in this field, or in what `pair` answers, and nowhere else**: the package
 *   keeps nothing, and puts it in no other field or error.
 * - `not-installed`: the box has no engine's program at all (`sh` found none: exit 127).
 * - `not-running`: the engine is installed and does not answer. On removal, includes its checked id.
 * - `installation-unverified`: the installation could not be matched to the saved one for removal.
 * - `other-installation`: the expected engine id differs. No forward or code was requested.
 * - `connect-failed`: with `at`.
 * - `bad-name`: the name is not one; nothing ran.
 */
export type ConnectResult =
  | ({
      readonly state: "connected";
      readonly enginePort: number;
      /** Resolves once with the forward's end. */
      readonly ended: Promise<Answer>;
      /** Ends the forward. */
      close(): Promise<void>;
      /** The engine's id, checked as a UUID. */
      readonly engineId: string;
      /** The engine's version, or null when it is not a release's. */
      readonly version: string | null;
    } & ConnectRoute)
  | { readonly state: "other-installation" }
  | { readonly state: "not-installed" }
  | { readonly state: "installation-unverified"; readonly at?: "unsettled" }
  | { readonly state: "not-running"; readonly engineId?: string }
  | ConnectFailed
  | { readonly state: "bad-name" };

/**
 * Where a phone code stopped: `status`, the command gave no whole answer (`ssh` failed, or it timed
 * out or was cut); `pair`, the engine's answer was not a good code for a Tailscale address.
 */
export type PhoneCodeStep = "status" | "pair";

/**
 * `phoneCode`, for a phone to pair with the engine on the box:
 * - `made`: `code` is a pairing code good once until `expiresAt`, for the engine at `phone`, the
 *   box's own Tailscale address (checked as `keepRunning`'s `phone` is). **The caller shows the
 *   code to the person, for their phone, and keeps it nowhere**: the package keeps nothing, and
 *   puts it in no other field or error.
 * - `no-phone`: the engine has no address a phone can reach (Tailscale can't serve it); no code.
 * - `no-key`: the engine's own key, which devices check, is `gone` or `unreadable`; no code.
 * - `no-mark`: several people use it, and no device can be marked as the owner's there; no code.
 * - `not-installed`: the box has no engine's program at all (`sh` found none: exit 127).
 * - `not-running`: the engine is installed and does not answer on the box.
 * - `phone-code-failed`: with `at`.
 * - `bad-name`: the name is not one; nothing ran.
 */
export type PhoneCodeResult =
  | {
      readonly state: "made";
      readonly code: string;
      /** When the code ends, as an ISO 8601 time. */
      readonly expiresAt: string;
      readonly phone: PhoneAddress;
      /**
       * The code's id, as the engine's `device.paired` names it when the code is redeemed; absent
       * when the engine is too old to give one.
       */
      readonly codeId?: string;
      /** The engine's own key's pin, for the phone to check; absent when the engine names none. */
      readonly key?: string;
      /** A phone that joins with it shows nothing until it is marked as the owner's. */
      readonly waitsForMark?: true;
    }
  | { readonly state: "no-phone" }
  | { readonly state: "no-key"; readonly why: "gone" | "unreadable" }
  | { readonly state: "no-mark"; readonly why: "unconfirmable" | "not-administrator" }
  | { readonly state: "not-installed" }
  | { readonly state: "not-running" }
  | { readonly state: "phone-code-failed"; readonly at: PhoneCodeStep }
  | { readonly state: "bad-name" };

/**
 * `update`, as the engine's own `update --json` answered: `updated`; `current`, nothing newer is out;
 * or `refused`, for one of its words, `missing` how many bytes more have to be free, and `room` how
 * many have to be and are. `cut-off`: it ended before it answered. `no-answer`: it began, and the
 * connection ended first, so it may go on there. `not-reached`: `ssh` never got in, and nothing was
 * started.
 */
export type UpdateResult =
  | { readonly state: "updated"; readonly from: string; readonly to: string }
  | { readonly state: "current"; readonly version: string }
  | {
      readonly state: "refused";
      readonly reason: string;
      readonly missing?: number;
      readonly room?: { readonly needed: number; readonly free: number };
    }
  | { readonly state: "cut-off" | "no-answer" | "not-reached" | "not-installed" | "bad-name" };

/** Where a removal stopped: at `reach`, `ssh` never got in, and nothing was removed. */
export type RemoveStep =
  | "reach"
  | "service"
  | "running"
  | "root"
  | "home"
  | "link"
  | "program"
  | "no-answer";

/**
 * `remove`: `removed` once the service is uninstalled and `~/.clawtrate-engine/program` and the
 * `~/.local/bin` link into it are gone. `remove-failed` at `running` when an engine still answers
 * after the service is uninstalled (one a person started by hand): then nothing is removed. Everything else under `~/.clawtrate-engine`, the bots
 * included, is left. `installation-unverified` when a command cannot confirm the saved id.
 * `remove-failed` with `at`; `bad-name` when the name is not one.
 *
 * `removed` says whether lingering is still on for the user, as `loginctl show-user` says after the
 * removal: `lingering` is `"on"`, `"off"` or `"unknown"` on Linux, null on a Mac. With `"on"`,
 * `lingerOffCommand` is the line an administrator may run to turn it off (`loginctl disable-linger
 * <user>`, built by the package from the user the script read and checked); otherwise null.
 * Remove never turns lingering off itself.
 *
 * `tailscaleOffCommands`, only when there are any, is what the engine's record of Tailscale still
 * held once the engine was stopped: an entry `tunnel off` could not remove, or an add Tailscale may
 * still finish. Each is the command that removes one entry by hand on the box. Remove runs none of
 * them, and nothing on Tailscale keeps it from going on.
 */
export type RemoveResult =
  | {
      readonly state: "removed";
      readonly lingering: Lingering | null;
      readonly lingerOffCommand: string | null;
      readonly tailscaleOffCommands?: readonly string[];
    }
  | { readonly state: "remove-failed"; readonly at: RemoveStep }
  | { readonly state: "installation-unverified" }
  | { readonly state: "bad-name" };
