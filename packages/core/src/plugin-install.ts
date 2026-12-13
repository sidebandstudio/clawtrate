// Installs one of Clawtrate's own OpenClaw plugins on a gateway, from the tarball the desktop app
// carries, through the gateway's own methods (docs/design/plugins-install.md, section 3, with the
// resume rules of issue #832). This engine is the one sender of every `plugins.*` write and every
// `config.patch` the install makes; nothing calls it by itself yet.
//
// What it guarantees: from its first write until the final enable (step 7) the plugin's entry says
// `enabled: false`, so no stop, crash or lost reply before step 7 leaves the plugin's code loaded.
// It never uninstalls, never adds to `plugins.allow`, never takes anything out of `plugins.deny`,
// never acknowledges an install-policy warning and never asks for a scope. It writes only on a
// connection whose current, confirmed grant holds `operator.admin`, and only on the routes the
// design allows the local source on (this computer after one-click Connect's check, or SSH).
//
// The steps (3.4): 0 preconditions; 1 read and choose the mode; 2 off first; 3 stage; 4 verify the
// installed artifact; 5 grant; 6 the last check; 7 enable; 8 confirm. Before each write of steps
// 2, 3, 5 and 7 it reads the config, the plugin list and the sessions, requires the gateway's own
// policy to let the plugin in, the state the previous step leaves, and no run going. A difference
// is a stop; a code that may have run is turned off by the one write that skips those checks.
//
// Every write is numbered (`writes`), and each read and write carries the connection's epoch: an
// attempt begun on a connection that has since closed or changed sends nothing more.

/** The groups `plugins.inspect` reports in `declared`, on 2026.10.6 and 2026.11.10. */
export const DECLARED_GROUPS = [
  "channels",
  "providers",
  "tools",
  "contracts",
  "hooks",
  "mcpServers",
  "cliCommands",
  "cliBackends",
  "skills",
  "dangerousConfigFlags",
] as const;
export type DeclaredGroup = (typeof DECLARED_GROUPS)[number];

/**
 * The plugins Clawtrate carries, the only ones the engine installs, whatever a caller passes: a
 * pin of another id is refused before any gateway call.
 */
export const CARRIED_PLUGIN_IDS = ["clawtrate-voice"] as const;

/** One plugin the app carries, as its signed list pins it (section 3.3). */
export type PluginPin = {
  packageName: string;
  version: string;
  pluginId: string;
  integrity: string;
  declared: Record<DeclaredGroup, string[]>;
  /** The entry's fields that grant the plugin something, merged into its entry as they are. */
  grants: Record<string, unknown>;
  /** By OpenClaw version, `runtime.sourceDigests[<id>]` as that version reported it. */
  sourceDigests: Record<string, string>;
};

export type PluginMode = "install" | "add-again" | "turn-on" | "update";

/** Where the engine may write from (step 0): only these carry the local source. */
export type PluginRoute = "same-computer" | "ssh" | "other";

/** The device's record of the attempt it runs, one per gateway and plugin (3.3). */
export type PluginRecord = {
  mode: PluginMode;
  /** The pin's integrity the attempt installs. */
  integrity: string;
  /** The last step completed. */
  step: number;
  /** The write sent and not yet seen to apply, when its reply hasn't come. */
  pending: number | null;
  /** Turning the plugin off on a mismatch, until a read shows it off. */
  turningOff: boolean;
  /** Step 7's `runtime.sourceDigests[<id>]`, once it answered (#832, 2). */
  sourceDigest: string | null;
  /** Steps 6 and 7 run again after a lost step 7 reply: a second loss turns it off and stops. */
  again?: boolean;
  /** The config hash after this device's last write. */
  configHash: string | null;
  /**
   * The person's Take it off, kept before its first write: no later run resumes the install, and
   * the next attempt finishes the take-off before anything else (section 12).
   */
  takingOff?: boolean;
};

/**
 * The tarball the host hands the engine for a stage, checked by the host at that moment
 * (docs/design/plugins-install.md, 3.6, "The host's tarball").
 */
export type VerifiedArtifact = {
  /** Absolute, as the host resolved it: no symbolic link on the way, no `.` or `..` in it. */
  path: string;
  /** The folder of the app's own resources the host found it in, absolute and resolved too. */
  root: string;
  /** `sha512-<base64>` of the bytes the host read for this call: it must be the pin's. */
  integrity: string;
};

/** Why an attempt stopped: each is one of section 10's lines, chosen by the step 3 interface. */
export type PluginStop =
  | "no-admin"
  | "route"
  | "openclaw-version"
  | "bots-busy"
  | "gateway-busy"
  | "refused"
  | "policy-warning"
  | "mismatch"
  | "turned-off"
  | "lost"
  | "restart"
  | "owner-settings"
  | "owner-turned-on"
  | "not-listed-off"
  | "listed-off"
  | "other-copy"
  | "another-device"
  | "already-on"
  | "in-progress"
  | "connection-changed"
  | "not-carried"
  | "artifact"
  | "cancelled"
  | "taken-off-elsewhere"
  | "taking-off-later";

export type PluginOutcome =
  | { kind: "enabled" }
  | {
      kind: "stopped";
      stop: PluginStop;
      /** The gateway's own words, behind the line's "i". */
      gateway?: string;
      /** No read has shown the plugin off since a write that could have turned it on. */
      mayBeRunning: boolean;
      /** The source digest step 7 reported, when it wasn't the pin's. */
      reported?: string;
    }
  | { kind: "taken-off" }
  /** Take it off found no package installed: nothing was installed, so nothing to take off. */
  | { kind: "nothing-installed" };

export type PluginInstallContext = {
  /** `timeoutMs`, when given, is how long to wait for the answer in place of the host's own bound. */
  request(method: string, params: unknown, options?: { timeoutMs?: number }): Promise<unknown>;
  /** The connection's current, confirmed grant holds `operator.admin`, and this host may write. */
  admin(): boolean;
  /** `hello-ok` `server.version`. */
  serverVersion(): string | null;
  route(): PluginRoute;
  /** The gateway answered (a refusal), as opposed to a lost or unsent request. */
  answered(error: unknown): boolean;
  /** Moves on with each connection: an attempt begun on another one writes nothing more. */
  epoch(): number;
  sleep(ms: number): Promise<void>;
  now(): number;
  /** Resolves true at the next `plugins.changed`, false after `ms`. */
  changed(ms: number): Promise<boolean>;
  loadRecord(pluginId: string): Promise<PluginRecord | null>;
  saveRecord(pluginId: string, record: PluginRecord | null): Promise<void>;
  /** Releases this app's earlier versions shipped, for Update: each version and integrity. */
  shipped: readonly { version: string; integrity: string }[];
  /** The app's carried list, as the host read it from its own resources: the pins it may install. */
  carried: readonly PluginPin[];
  /**
   * The pin's tarball, checked by the host now (each stage asks again): its path resolved inside
   * the app's resources and its SHA-512 measured from the bytes. It throws when the file can't be
   * read or isn't the app's.
   */
  artifact(pin: PluginPin): Promise<VerifiedArtifact>;
};

/** The plugin's own read that step 8 calls, answering `{version}`. */
export type ConfirmCall = { method: string; params: unknown };

/**
 * Step 8's read for each carried plugin, fixed here: no caller chooses what the engine sends on
 * an admin connection after the enable.
 */
export const CONFIRM_CALLS: Record<(typeof CARRIED_PLUGIN_IDS)[number], ConfirmCall> = {
  "clawtrate-voice": { method: "clawtrate-voice.get", params: {} },
};

/** A frozen copy, all the way down: what the engine sends never changes under it. */
const frozen = <T>(value: T): T => {
  const copy = JSON.parse(JSON.stringify(value)) as T;
  const freeze = (item: unknown) => {
    if (item !== null && typeof item === "object") {
      Object.freeze(item);
      for (const child of Object.values(item)) freeze(child);
    }
  };
  freeze(copy);
  return copy;
};

/** The entry's shapes (3.3). */
export type Shape = "none" | "OFF" | "OFF+G" | "ON+G";

const RUN_WAIT_MS = 5 * 60_000;
const RUN_POLL_MS = 5_000;
const OTHER_DEVICE_MS = 60_000;
/**
 * How long the stage's answer is waited for: as long as OpenClaw's own CLI waits for a plugin
 * change, since npm runs inside it and a client's timeout doesn't stop it (3.4, step 3; #1923).
 */
export const STAGE_MS = 10 * 60_000;
const BUSY_TRIES = 3;
const SESSION_PAGE = 200;
const BUSY_WAITS = [1_000, 2_000, 4_000];
const OFF_WAITS = [1_000, 2_000, 4_000, 8_000, 16_000, 30_000];
const OFF_EVERY_MS = 30_000;
/** At most this many disable tries while connected, about an hour. */
const MAX_OFF_TRIES = 126;

type Json = Record<string, unknown>;
const rec = (value: unknown): Json =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Json) : {};
const isRec = (value: unknown): value is Json =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const str = (value: unknown) => (typeof value === "string" ? value : null);
const deepEqual = (a: unknown, b: unknown): boolean => {
  if (Array.isArray(a) || Array.isArray(b))
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((value, i) => deepEqual(value, b[i]))
    );
  if (isRec(a) || isRec(b)) {
    if (!isRec(a) || !isRec(b)) return false;
    const keys = Object.keys(a);
    return (
      keys.length === Object.keys(b).length &&
      keys.every((key) => key in b && deepEqual(a[key], b[key]))
    );
  }
  return a === b;
};

/** A canonical `x.y.z`, as numbers, or null. */
export function canonicalVersion(text: unknown): [number, number, number] | null {
  const match = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/.exec(String(text ?? ""));
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}
const older = (a: string, b: string) => {
  const x = canonicalVersion(a);
  const y = canonicalVersion(b);
  if (!x || !y) return false;
  for (let i = 0; i < 3; i += 1) if (x[i] !== y[i]) return x[i]! < y[i]!;
  return false;
};

/** The entry's shape for this pin, or null when it has fields of the owner's. */
export function entryShape(entry: unknown, grants: Json): Shape | null {
  if (entry === undefined || entry === null) return "none";
  if (!isRec(entry)) return null;
  const { config, ...rest } = entry;
  if (config !== undefined && !deepEqual(config, {})) return null;
  if (deepEqual(rest, { enabled: false })) return "OFF";
  if (deepEqual(rest, { enabled: false, ...grants })) return "OFF+G";
  if (deepEqual(rest, { enabled: true, ...grants })) return "ON+G";
  return null;
}

/** What one before-write read saw. */
export type GatewayRead = {
  hash: string | null;
  shape: Shape | null;
  /** The entry says `enabled: true`, whatever else it holds. */
  enabledSet: boolean;
  /** The entry says `enabled: false`, whatever else it holds. */
  disabled: boolean;
  /** `plugins.deny` names it, or a non-empty `plugins.allow` leaves it out. */
  keptOut: boolean;
  /**
   * `loaded` is any runtime state but `unloaded` and `disabled`: both versions report a loaded
   * registry record as `active`, or `service-failed` when its service failed, so either may run
   * (`<1006>/dist/plugins-BwrCfcpt.mjs:282`, `<1110>/dist/plugins-D0Q0Y23Q.mjs:13`; the schema's
   * four states, `<1006>/dist/sessions-B6HQw2nf.mjs:433-438`, `<1110>/dist/plugins-baOaKyXV.mjs:17`).
   * A state missing or unknown counts as loaded.
   */
  listed: { version: string | null; active: boolean; unloaded: boolean; loaded: boolean } | null;
  busy: boolean;
};

type Expected = {
  listed: boolean;
  at?: "pin" | "older";
  state?: "active" | "unloaded";
  shapes: Shape[];
};

/** The state after each step, by mode (3.3's table). */
export function expectedAfter(mode: PluginMode, step: number): Expected {
  if (mode === "turn-on") {
    if (step <= 4) return { listed: true, at: "pin", state: "unloaded", shapes: ["OFF", "OFF+G"] };
    if (step <= 6) return { listed: true, at: "pin", state: "unloaded", shapes: ["OFF+G"] };
    return { listed: true, at: "pin", state: "active", shapes: ["ON+G"] };
  }
  if (mode === "update") {
    if (step <= 1) return { listed: true, at: "older", state: "active", shapes: ["ON+G"] };
    if (step === 2) return { listed: true, at: "older", state: "unloaded", shapes: ["OFF+G"] };
    if (step <= 6) return { listed: true, at: "pin", state: "unloaded", shapes: ["OFF+G"] };
    return { listed: true, at: "pin", state: "active", shapes: ["ON+G"] };
  }
  if (step <= 1) return { listed: false, shapes: [mode === "install" ? "none" : "OFF"] };
  if (step === 2) return { listed: false, shapes: ["OFF"] };
  if (step <= 4) return { listed: true, at: "pin", state: "unloaded", shapes: ["OFF"] };
  if (step <= 6) return { listed: true, at: "pin", state: "unloaded", shapes: ["OFF+G"] };
  return { listed: true, at: "pin", state: "active", shapes: ["ON+G"] };
}

class Stop extends Error {
  readonly stop: PluginStop;
  readonly gateway?: string;
  reported?: string;
  constructor(stop: PluginStop, gateway?: string) {
    super(stop);
    this.stop = stop;
    if (gateway !== undefined) this.gateway = gateway;
  }
}
/** A request whose reply didn't come: the state is unknown until a read shows it. */
class Lost extends Error {}
/** Step 2's patch on a stale base hash: back to step 1, once. */
class Stale extends Error {}
const staleHash = (error: unknown) => /config changed since last load/i.test(words(error));

/** The gateway's words of a refusal. */
const words = (error: unknown) => str(rec(error).message) ?? String(error);
const busyRefusal = (error: unknown) =>
  /already running/i.test(words(error)) && rec(error).retryable !== false;
/** A take-off write found already applied by the fresh read before it. */
class AlreadyApplied extends Error {}

/**
 * An absolute path's parts, split by its own system's separators: a Windows path (`C:\\a\\b`) on
 * `\\` and `/`, a POSIX one (`/a/b`) on `/` alone, where a backslash is part of a name. Null when
 * relative.
 */
const pathParts = (path: string): string[] | null => {
  if (/^[A-Za-z]:[\\/]/.test(path)) return path.slice(3).split(/[\\/]/);
  if (!path.startsWith("/")) return null;
  return path.slice(1).split("/");
};

/** What is wrong with the host's tarball for this pin, or null (3.6, "The host's tarball"). */
export function artifactProblem(artifact: VerifiedArtifact, pin: PluginPin): string | null {
  const path = pathParts(artifact.path);
  const root = pathParts(artifact.root);
  if (!path || !root) return "the tarball's path isn't absolute";
  if ([...path, ...root].some((part) => part === "" || part === "." || part === ".."))
    return "the tarball's path isn't resolved";
  const drive = (p: string) => (/^[A-Za-z]:/.test(p) ? p.slice(0, 1).toLowerCase() : "");
  if (
    drive(artifact.path) !== drive(artifact.root) ||
    path.length <= root.length ||
    root.some((part, i) => part !== path[i])
  )
    return "the tarball isn't in the app's resources";
  if (artifact.integrity !== pin.integrity) return "the tarball's bytes aren't the pin's";
  return null;
}

/** The record a Take it off keeps when no attempt left one. */
const takeOffRecord = (pin: PluginPin): PluginRecord => ({
  mode: "install",
  integrity: pin.integrity,
  step: 0,
  pending: null,
  turningOff: false,
  sourceDigest: null,
  configHash: null,
  takingOff: true,
});

/** A record whose plugin may be running: an enable sent or not confirmed, or a disable not seen. */
const tracksRunning = (record: PluginRecord) =>
  record.turningOff || record.pending === 7 || record.step >= 7;

/**
 * A record that can leave the plugin loaded: one that tracks it running, and an Update before its
 * disable is seen applied (at step 1, or with that disable pending), whose older copy may still
 * run. The one rule every place that finds a record goes by (#1401, 4).
 */
const mayLeaveRunning = (record: PluginRecord) =>
  tracksRunning(record) || (record.mode === "update" && (record.step < 2 || record.pending === 2));

export class PluginInstaller {
  private readonly ctx: PluginInstallContext;
  /** The writes sent, numbered: each write takes the next. */
  private writes = 0;
  /** The attempt under way, if any: one at a time, for every plugin. */
  private current: Promise<PluginOutcome> | null = null;
  /** The attempt under way's "may be running", for a call that finds it under way. */
  private live = false;
  /** A Take it off asked the attempt under way to stop, at its next check. */
  private cancelling = false;

  constructor(ctx: PluginInstallContext) {
    this.ctx = ctx;
  }

  /** How many writes this engine has sent. */
  get writesSent(): number {
    return this.writes;
  }

  // Each takes a pin from the app's carried list as it is, and works from the engine's own frozen
  // copy of that entry; the tarball comes from the host's `artifact`, checked at the moment of the
  // stage, and step 8's read is fixed in `CONFIRM_CALLS`: no caller hands the engine a path or a
  // method.

  /** First setup, or a person already paired: the plugin isn't listed and has no entry. */
  install(pin: PluginPin) {
    return this.one(() => this.attempt(pin, "install"));
  }
  /** The person's "Add again": not listed, entry `OFF`. */
  addAgain(pin: PluginPin) {
    return this.one(() => this.attempt(pin, "add-again"));
  }
  /** The person's "Turn on": listed `unloaded` at the pin, entry `OFF` or `OFF+G`. */
  turnOn(pin: PluginPin) {
    return this.one(() => this.attempt(pin, "turn-on"));
  }
  /** The person's "Update": listed `active` at an older shipped release, entry `ON+G`. */
  update(pin: PluginPin) {
    return this.one(() => this.attempt(pin, "update"));
  }
  /**
   * Goes on with this device's record, if it has one, toward on too: only from the person's own
   * press on this device. At a connection the host calls `settle`, never this (section 14).
   */
  resume(pin: PluginPin) {
    return this.one(() => this.attempt(pin, null));
  }

  /**
   * At every connection: only work toward off. A "taking off" record is finished, and a plugin a
   * record may have left running (an enable unconfirmed, "turning off", another pin's) is turned
   * off. Never a grant or an enable, whatever record it finds: an installation continues toward on
   * only from the person's press (`resume`, or the mode they chose). Null when there is nothing
   * to turn off.
   */
  async settle(pin: PluginPin): Promise<PluginOutcome | null> {
    let nothing = false;
    const outcome = await this.one(async () => {
      const settled = await this.settleNow(pin);
      nothing = settled === null;
      return settled ?? { kind: "nothing-installed" };
    });
    return nothing ? null : outcome;
  }

  private async settleNow(callerPin: PluginPin): Promise<PluginOutcome | null> {
    const epoch = this.ctx.epoch();
    let pin: PluginPin;
    try {
      pin = this.trustedPin(callerPin);
    } catch (error) {
      return this.stopped(error, false);
    }
    const record = await this.ctx.loadRecord(pin.pluginId);
    if (!record) return null;
    if (record.takingOff) return this.takeOffNow(pin);
    if (!mayLeaveRunning(record))
      return record.integrity === pin.integrity ? null : this.dropRecord(pin);
    // This pin's Update that hasn't turned its older copy off yet goes on only from a press.
    if (!tracksRunning(record) && record.integrity === pin.integrity) return null;
    try {
      if (!this.ctx.admin()) throw new Stop("no-admin");
      const route = this.ctx.route();
      if (route !== "same-computer" && route !== "ssh") throw new Stop("route");
      this.live = true;
      await this.ctx.saveRecord(pin.pluginId, { ...record, turningOff: true });
      if (!(await this.turnOffUntilApplied(epoch, pin))) throw new Stop("lost");
      // Off: the record goes, and a press starts afresh from what a read shows.
      this.live = false;
      await this.ctx.saveRecord(pin.pluginId, null);
      return { kind: "stopped", stop: "turned-off", mayBeRunning: false };
    } catch (error) {
      return this.stopped(error, true);
    }
  }

  private async dropRecord(pin: PluginPin): Promise<null> {
    await this.ctx.saveRecord(pin.pluginId, null);
    return null;
  }
  /**
   * "Take it off" (section 12): turned off, its grants removed, left installed. The cancellation
   * is saved in the device's record first, before any read, any scope check and any wait, so no
   * later run, on this connection or the next, after an exit or not, resumes the install. An
   * attempt under way is asked to stop at its next check and waited for; then the take-off runs.
   */
  async takeOff(callerPin: PluginPin): Promise<PluginOutcome> {
    let pin: PluginPin;
    try {
      pin = this.trustedPin(callerPin);
    } catch (error) {
      return this.stopped(error, false);
    }
    // Asked before the mark is loaded and saved: an attempt under way, or one that starts while
    // this saves its mark, stops at its next check and keeps the mark in every write of its record
    // (#1401, 10).
    this.cancelling = true;
    try {
      await this.markTakingOff(pin);
      if (this.current) await this.current;
    } finally {
      this.cancelling = false;
    }
    return this.one(() => this.takeOffNow(pin));
  }

  /** The device's record says "taking off", made if there was none; returns what it held. */
  private async markTakingOff(pin: PluginPin): Promise<PluginRecord | null> {
    const kept = await this.ctx.loadRecord(pin.pluginId);
    await this.ctx.saveRecord(pin.pluginId, { ...(kept ?? takeOffRecord(pin)), takingOff: true });
    return kept;
  }

  private async one(run: () => Promise<PluginOutcome>): Promise<PluginOutcome> {
    // Under way: what it last knew, never "not running" for a plugin it may have turned on.
    if (this.current) return { kind: "stopped", stop: "in-progress", mayBeRunning: this.live };
    this.live = false;
    const running = run().finally(() => {
      this.current = null;
    });
    this.current = running;
    return running;
  }

  /** The attempt under way stops here when a Take it off asked it to. */
  private checkCancel() {
    if (this.cancelling) throw new Stop("cancelled");
  }

  /**
   * The pin is one the app carries, as its list has it (anything else is refused, 3.6), and the
   * engine's frozen copy of the list's entry, the only pin used from here: the caller's object is
   * never read again.
   */
  private trustedPin(pin: PluginPin): PluginPin {
    const entry =
      (CARRIED_PLUGIN_IDS as readonly string[]).includes(pin.pluginId) &&
      this.ctx.carried.find((carried) => deepEqual(carried, pin));
    if (!entry) throw new Stop("not-carried");
    return frozen(entry);
  }

  /** The host's tarball for the pin, checked now; a problem is a stop before the stage. */
  private async verifiedArtifact(pin: PluginPin): Promise<VerifiedArtifact> {
    let artifact: VerifiedArtifact;
    try {
      artifact = await this.ctx.artifact(pin);
    } catch (error) {
      throw new Stop("artifact", words(error));
    }
    const problem = artifactProblem(artifact, pin);
    if (problem) throw new Stop("artifact", problem);
    return artifact;
  }

  // --- Requests -------------------------------------------------------------------------------

  /** A read or a write on the attempt's own connection; a lost reply throws `Lost`. */
  private async call(epoch: number, method: string, params: unknown): Promise<Json> {
    if (this.ctx.epoch() !== epoch) throw new Stop("connection-changed");
    try {
      return rec(
        await (method === "plugins.install"
          ? this.ctx.request(method, params, { timeoutMs: STAGE_MS })
          : this.ctx.request(method, params)),
      );
    } catch (error) {
      if (this.ctx.epoch() !== epoch) throw new Stop("connection-changed");
      if (!this.ctx.answered(error)) throw new Lost(words(error));
      throw error;
    }
  }

  /**
   * A write, numbered, waited on while the gateway says another change is running (it says so
   * with `mutationAccepted: false` on 2026.11.10): its `retryAfterMs`, else 1, 2 and 4 seconds,
   * three tries at most. `prepare` runs before every try, the first and each retry: it is the
   * step's before-write read, and gives the parameters from what it read (a fresh `baseHash`).
   * Only an admin connection writes.
   */
  private async write(
    epoch: number,
    method: string,
    prepare: () => Promise<unknown>,
    notApplied?: () => Promise<void>,
  ): Promise<Json> {
    try {
      return await this.writeTries(epoch, method, prepare);
    } catch (error) {
      // Never sent, or refused before it could start (a before-write read that stopped a retry,
      // three "already running", no admin): it didn't apply, so the write it marked as in flight
      // isn't. Anything else keeps its mark for a read to decide: a lost reply, a connection gone
      // mid-request, and an answered error too, which both versions can send after a change has
      // committed (plugins-install.md, 3.4, "An answered error").
      const neverSent = error instanceof Stop && error.stop !== "connection-changed";
      if (neverSent) await notApplied?.();
      throw error;
    }
  }

  private async writeTries(
    epoch: number,
    method: string,
    prepare: () => Promise<unknown>,
  ): Promise<Json> {
    for (let attempt = 0; ; attempt += 1) {
      const params = await prepare();
      this.checkCancel();
      if (!this.ctx.admin()) throw new Stop("no-admin");
      this.writes += 1;
      try {
        return await this.call(epoch, method, params);
      } catch (error) {
        if (error instanceof Stop || error instanceof Lost) throw error;
        if (/missing scope/i.test(words(error))) throw new Stop("no-admin", words(error));
        if (!busyRefusal(error)) throw error;
        if (attempt + 1 >= BUSY_TRIES) throw new Stop("gateway-busy", words(error));
        const after = rec(error).retryAfterMs;
        await this.ctx.sleep(typeof after === "number" && after > 0 ? after : BUSY_WAITS[attempt]!);
      }
    }
  }

  private async readGateway(epoch: number, pin: PluginPin): Promise<GatewayRead> {
    const [config, list, busy] = await Promise.all([
      this.call(epoch, "config.get", {}),
      this.call(epoch, "plugins.list", {}),
      this.anyRunGoing(epoch),
    ]);
    if (!Array.isArray(list.plugins) || !isRec(config.config))
      throw new Lost("a read missing a field");
    const plugins = rec(rec(config.config).plugins);
    const deny = Array.isArray(plugins.deny) ? plugins.deny : [];
    const allow = Array.isArray(plugins.allow) ? plugins.allow : [];
    const row = list.plugins.map(rec).find((p) => p.id === pin.pluginId);
    const state = str(rec(row?.runtime).state);
    return {
      hash: str(config.hash),
      shape: entryShape(rec(plugins.entries)[pin.pluginId], pin.grants),
      enabledSet: rec(rec(plugins.entries)[pin.pluginId]).enabled === true,
      disabled: rec(rec(plugins.entries)[pin.pluginId]).enabled === false,
      keptOut: deny.includes(pin.pluginId) || (allow.length > 0 && !allow.includes(pin.pluginId)),
      listed: row
        ? {
            version: str(row.version),
            active: state === "active",
            unloaded: state === "unloaded",
            loaded: state !== "unloaded" && state !== "disabled",
          }
        : null,
      busy,
    };
  }

  /**
   * Whether a run is going that a read can show (3.4, "No run going"): a session's, through the
   * gateway's own activity check, and a routine's, over `cron.list`, since `sessions.list` never
   * lists a routine's run on either version. `activeOnly` selects every session with running or
   * queued work before the list is paged (`<1006>/dist/session-utils-list-BEVv4eAk.mjs:547`, the
   * same option in 2026.11.13), with the global and unknown rows it leaves out by default, so any
   * row it gives is a run going. `cron.list` has no such check and no snapshot, so routines are
   * idle only on one page (#1401, 3).
   */
  private async anyRunGoing(epoch: number): Promise<boolean> {
    const sessions = this.onePage(
      epoch,
      "sessions.list",
      { limit: SESSION_PAGE, includeGlobal: true, includeUnknown: true, activeOnly: true },
      { rows: "sessions", key: "key", total: "totalCount" },
      () => true,
    );
    const routines = this.onePage(
      epoch,
      "cron.list",
      { includeDisabled: true, compact: true, limit: SESSION_PAGE },
      { rows: "jobs", key: "id", total: "total" },
      (job) => typeof job.runningAtMs === "number" && job.runningAtMs > 0,
    );
    const [session, routine] = await Promise.all([sessions, routines]);
    return session || routine;
  }

  /**
   * Whether `method`'s list shows a row `going`, from its first page alone. A list of more than one
   * page is busy: a row can move behind the offset between two pages while the total stays the
   * same (both versions apply the next offset to the list as it is then:
   * `<1006>/dist/session-utils-list-BEVv4eAk.mjs:395`, `<1006>/dist/service-Ct8asiQx.mjs:5196`,
   * `<1110>/dist/session-utils-list-CibNM9_J.mjs:9`, `<1110>/dist/service-BsZQ3nRe.mjs:83`), so
   * no pages read one after another prove that nothing is going. So is a page without a total, or
   * one whose rows aren't its total, each once.
   */
  private async onePage(
    epoch: number,
    method: string,
    params: Json,
    fields: { rows: string; key: string; total: string },
    going: (row: Json) => boolean,
  ): Promise<boolean> {
    const page = await this.call(epoch, method, params);
    const rows = page[fields.rows];
    if (!Array.isArray(rows)) throw new Lost("a read missing a field");
    if (rows.some((row) => going(rec(row)))) return true;
    if (page.hasMore === true) return true;
    const total = page[fields.total];
    const keys = new Set(rows.map((row) => str(rec(row)[fields.key])));
    return (
      typeof total !== "number" ||
      keys.has(null) ||
      keys.size !== rows.length ||
      total !== rows.length
    );
  }

  private async inspect(epoch: number, pin: PluginPin): Promise<Json> {
    try {
      return await this.call(epoch, "plugins.inspect", { pluginId: pin.pluginId });
    } catch (error) {
      if (error instanceof Stop || error instanceof Lost) throw error;
      throw new Stop("refused", words(error));
    }
  }

  // --- Checks ---------------------------------------------------------------------------------

  /** The gateway's config hash is still `hash`, a known one. */
  private async sameHash(epoch: number, hash: string | null): Promise<boolean> {
    const now = str((await this.call(epoch, "config.get", {})).hash);
    return hash !== null && now === hash;
  }

  /** The state matches what `mode` leaves after `step`. */
  private matches(
    read: GatewayRead,
    pin: PluginPin,
    mode: PluginMode,
    step: number,
    olderVersion?: string | null,
  ) {
    const want = expectedAfter(mode, step);
    if (read.shape === null || !want.shapes.includes(read.shape)) return false;
    if (!want.listed) return read.listed === null;
    if (!read.listed) return false;
    const version = want.at === "pin" ? pin.version : olderVersion;
    if (want.at === "older" && (olderVersion === undefined || olderVersion === null)) {
      if (!read.listed.version || !older(read.listed.version, pin.version)) return false;
    } else if (read.listed.version !== version) return false;
    return want.state === "active" ? read.listed.active : read.listed.unloaded;
  }

  /** The read before a write of steps 2, 3, 5 and 7: policy OK, the expected state, no run going. */
  private async beforeWrite(
    epoch: number,
    pin: PluginPin,
    mode: PluginMode,
    after: number,
    olderVersion?: string | null,
  ) {
    const started = this.ctx.now();
    for (;;) {
      this.checkCancel();
      const read = await this.readGateway(epoch, pin);
      if (read.keptOut || read.shape === null) throw new Stop(this.describe(read, pin));
      if (!this.matches(read, pin, mode, after, olderVersion))
        throw new Stop(this.describe(read, pin));
      if (!read.busy) return read;
      if (this.ctx.now() - started >= RUN_WAIT_MS) throw new Stop("bots-busy");
      await this.ctx.sleep(RUN_POLL_MS);
    }
  }

  /** A read with no run going, waited for as before a write; for Take it off, which acts on it. */
  private async idleRead(epoch: number, pin: PluginPin, seen?: (read: GatewayRead) => void) {
    const started = this.ctx.now();
    for (;;) {
      const read = await this.readGateway(epoch, pin);
      seen?.(read);
      if (!read.busy) return read;
      if (this.ctx.now() - started >= RUN_WAIT_MS) throw new Stop("bots-busy");
      await this.ctx.sleep(RUN_POLL_MS);
    }
  }

  /** Step 4's comparison of `plugins.inspect` with the pin, every field required. */
  /**
   * The hook grants the gateway reports in `plugins.inspect`'s `grants.hooks`, as it resolved
   * them from the entry: each one the pin grants is in effect and configured as pinned, and
   * prompt injection isn't turned off for it. A plugin that isn't a bundle can't declare its
   * hooks (OpenClaw reports `declared.hooks: []`), so this is the gateway's one report about the
   * hook its code registers.
   */
  private hookGrantsInEffect(answer: Json, pin: PluginPin): boolean {
    const reported = rec(rec(answer.grants).hooks);
    const pinned = rec(pin.grants.hooks);
    if (rec(reported.allowPromptInjection).effective !== true) return false;
    return Object.entries(pinned).every(
      ([key, value]) =>
        rec(reported[key]).effective === value && rec(reported[key]).configured === value,
    );
  }

  private verified(answer: Json, pin: PluginPin): string | null {
    const plugin = rec(answer.plugin);
    const source = rec(answer.source);
    const declared = rec(answer.declared);
    const token = str(answer.reviewToken);
    const ok =
      plugin.id === pin.pluginId &&
      plugin.version === pin.version &&
      source.kind === "npm" &&
      source.packageName === pin.packageName &&
      source.spec === `${pin.packageName}@${pin.version}` &&
      source.integrity === pin.integrity &&
      source.integrityKind === "ssri" &&
      DECLARED_GROUPS.every(
        (group) =>
          Array.isArray(declared[group]) &&
          deepEqual([...(declared[group] as unknown[])].sort(), [...pin.declared[group]].sort()),
      ) &&
      Object.keys(declared).every((group) =>
        (DECLARED_GROUPS as readonly string[]).includes(group),
      ) &&
      token !== null &&
      token !== "";
    return ok ? token : null;
  }

  /** A read that can't show the plugin off: listed loaded in any state, or its entry enabled. */
  private mayRun(read: GatewayRead): boolean {
    return read.listed?.loaded === true || read.enabledSet;
  }

  /** The line for a state no step expected. */
  private describe(read: GatewayRead, pin: PluginPin): PluginStop {
    if (read.keptOut) return "owner-settings";
    if (read.shape === null) return read.enabledSet ? "owner-turned-on" : "owner-settings";
    if (!read.listed) {
      if (read.shape === "ON+G") return "owner-turned-on";
      if (read.shape === "OFF" || read.shape === "OFF+G") return "not-listed-off";
      return "refused";
    }
    if (read.listed.version !== pin.version) return "other-copy";
    if (read.listed.active) return read.shape === "ON+G" ? "already-on" : "owner-turned-on";
    return "listed-off";
  }

  // --- The attempt ----------------------------------------------------------------------------

  private async attempt(callerPin: PluginPin, wanted: PluginMode | null): Promise<PluginOutcome> {
    const epoch = this.ctx.epoch();
    let pin: PluginPin;
    try {
      // Only a pin the app carries, before anything else; from here the engine's frozen copy.
      pin = this.trustedPin(callerPin);
    } catch (error) {
      return this.stopped(error, false);
    }
    let record: PluginRecord | null = null;
    // A Take it off asked during this attempt is kept in every write of the record (section 12).
    const save = async (patch: Partial<PluginRecord>) => {
      record = { ...record!, ...patch, ...(this.cancelling ? { takingOff: true } : {}) };
      await this.ctx.saveRecord(pin.pluginId, record);
    };
    const drop = async () => {
      record = this.cancelling ? { ...(record ?? takeOffRecord(pin)), takingOff: true } : null;
      await this.ctx.saveRecord(pin.pluginId, record);
    };
    let mayBeRunning = false;
    const running = (value: boolean) => {
      mayBeRunning = value;
      this.live = value;
    };
    try {
      // The record first, before any preflight: a pending enable is never reported off, and its
      // record never lost, for want of full control, a tarball or a supported version (#832, 4).
      record = await this.ctx.loadRecord(pin.pluginId);
      if (record) running(mayLeaveRunning(record));
      if (record?.takingOff) {
        // The person's Take it off comes first: finished before anything else runs.
        const off = await this.takeOffNow(pin);
        if (off.kind === "stopped" || wanted === null) return off;
        record = null;
        running(false);
      }
      // Step 0: what every write needs.
      if (!this.ctx.admin()) throw new Stop("no-admin");
      const route = this.ctx.route();
      if (route !== "same-computer" && route !== "ssh") throw new Stop("route");
      if (record && record.integrity !== pin.integrity) {
        // Another pin's attempt. One that may have left the plugin running is finished first: its
        // plugin turned off, its record kept until a read shows that (#832, 4). That needs no
        // tarball and no supported version.
        if (mayLeaveRunning(record)) {
          running(true);
          await save({ turningOff: true });
          if (!(await this.turnOffUntilApplied(epoch, pin))) throw new Stop("lost");
          running(false);
        }
        await drop();
      }
      if (record?.turningOff) {
        // The emergency turn-off goes on, also without a tarball or a supported version.
        const off = await this.turnOffUntilApplied(epoch, pin);
        // Kept until a read shows it off, so the next connection goes on turning it off.
        if (off) {
          running(false);
          await drop();
        }
        return { kind: "stopped", stop: off ? "turned-off" : "lost", mayBeRunning: !off };
      }
      // Step 0: what an install needs.
      const openclaw = this.ctx.serverVersion() ?? "";
      const digest = pin.sourceDigests[openclaw];
      if (record?.pending === 7) {
        // An enable whose reply was lost goes on only where its resume can: without a supported
        // version or the app's tarball it is turned off here, before either check stops the
        // attempt with the enable still unconfirmed (#1401, the enable and its check).
        let blocked: Stop | null = digest ? null : new Stop("openclaw-version");
        if (!blocked)
          await this.verifiedArtifact(pin).catch((error: unknown) => {
            if (!(error instanceof Stop)) throw error;
            blocked = error;
          });
        if (blocked) {
          await save({ turningOff: true });
          if (!(await this.turnOffUntilApplied(epoch, pin))) throw new Stop("lost");
          running(false);
          await drop();
          throw blocked;
        }
      }
      if (!digest) throw new Stop("openclaw-version");
      await this.verifiedArtifact(pin);

      // A record left by this device: go on where it stopped, or stop. Until a read shows the
      // plugin off, a record whose write could have left it running says it may be (#832, 4).
      if (record) {
        const resumed = await this.resumeFrom(
          epoch,
          pin,
          record,
          (patch) => save(patch),
          () => drop(),
          running,
        );
        if (resumed.kind === "continue")
          return await this.steps(epoch, pin, record!, resumed.from, digest, save, drop, running);
        if (
          wanted === null ||
          resumed.outcome.kind !== "stopped" ||
          resumed.outcome.stop !== "taken-off-elsewhere"
        )
          return resumed.outcome;
        // The saved attempt was superseded. Recheck step 1 for the mode the person just chose.
        this.checkCancel();
      }
      if (wanted === null) return { kind: "stopped", stop: "lost", mayBeRunning: false };

      for (let tries = 0; ; tries += 1) {
        try {
          return await this.fromStepOne(
            epoch,
            pin,
            wanted,
            digest,
            (r) => (record = r),
            save,
            drop,
            running,
          );
        } catch (error) {
          if (!(error instanceof Stale) || tries > 0) throw error;
          await drop();
        }
      }
    } catch (error) {
      if (error instanceof Stale) return this.stopped(new Stop("another-device"), mayBeRunning);
      return this.stopped(error, mayBeRunning);
    }
  }

  /** Steps 1 to 8 for an attempt this device starts. */
  private async fromStepOne(
    epoch: number,
    pin: PluginPin,
    wanted: PluginMode,
    digest: string,
    keep: (record: PluginRecord) => void,
    save: (patch: Partial<PluginRecord>) => Promise<void>,
    drop: () => Promise<void>,
    running: (value: boolean) => void,
  ): Promise<PluginOutcome> {
    // Step 1.
    let read = await this.readGateway(epoch, pin);
    let olderVersion: string | null = null;
    const mode = this.chooseMode(read, pin);
    if (mode !== wanted) {
      if (read.shape === "OFF" || read.shape === "OFF+G") {
        // Another device's attempt, most likely, finishing: wait for it before saying anything.
        if (await this.ctx.changed(OTHER_DEVICE_MS)) read = await this.readGateway(epoch, pin);
        this.checkCancel();
      }
      throw new Stop(this.describe(read, pin));
    }
    if (mode === "update") {
      olderVersion = read.listed!.version;
      await this.requireShipped(epoch, pin, olderVersion);
    }
    const record: PluginRecord = {
      mode,
      integrity: pin.integrity,
      step: 1,
      pending: null,
      turningOff: false,
      sourceDigest: null,
      configHash: read.hash,
    };
    keep(record);
    await save({});
    return await this.steps(epoch, pin, record, 2, digest, save, drop, running, olderVersion);
  }

  /** Update's copy is a release this app shipped, of its package, older than the pin. */
  private async requireShipped(epoch: number, pin: PluginPin, version: string | null) {
    const source = rec((await this.inspect(epoch, pin)).source);
    const shipped = this.ctx.shipped.some(
      (r) => r.version === version && r.integrity === source.integrity,
    );
    if (
      !shipped ||
      source.packageName !== pin.packageName ||
      !version ||
      !older(version, pin.version)
    )
      throw new Stop("other-copy");
  }

  private chooseMode(read: GatewayRead, pin: PluginPin): PluginMode | null {
    if (read.keptOut || read.shape === null) return null;
    if (!read.listed) {
      if (read.shape === "none") return "install";
      if (read.shape === "OFF") return "add-again";
      return null;
    }
    if (
      read.listed.unloaded &&
      read.listed.version === pin.version &&
      (read.shape === "OFF" || read.shape === "OFF+G")
    )
      return "turn-on";
    if (
      read.listed.active &&
      read.shape === "ON+G" &&
      read.listed.version &&
      older(read.listed.version, pin.version)
    )
      return "update";
    return null;
  }

  private stopped(error: unknown, mayBeRunning: boolean): PluginOutcome {
    if (error instanceof Stop)
      return {
        kind: "stopped",
        stop: error.stop,
        ...(error.gateway ? { gateway: error.gateway } : {}),
        mayBeRunning,
        ...(error.reported ? { reported: error.reported } : {}),
      };
    if (error instanceof Lost)
      return { kind: "stopped", stop: "lost", gateway: error.message, mayBeRunning };
    return { kind: "stopped", stop: "refused", gateway: words(error), mayBeRunning };
  }

  /**
   * At a connection with a record. The state after the pending write means that write applied,
   * and the attempt goes on after it. The state after the record's last step goes on from the next
   * only when no write was in flight and the config hash is still the one this device's own last
   * write left; otherwise nothing is put back (3.3, "Resume"). A pending step 7 whose entry is
   * still `OFF+G` is a stop, never a retry: the owner may have turned it off (#832, 1).
   */
  private async resumeFrom(
    epoch: number,
    pin: PluginPin,
    record: PluginRecord,
    save: (patch: Partial<PluginRecord>) => Promise<void>,
    drop: () => Promise<void>,
    running: (value: boolean) => void,
  ): Promise<{ kind: "continue"; from: number } | { kind: "done"; outcome: PluginOutcome }> {
    // A state the record can't go on from. A plugin the read shows loaded, or an entry that says
    // enabled, keeps the record and the warning: no read has shown it off (#832, 4). A record
    // another device's change superseded is dropped whatever the read shows: its own write never
    // turned anything on.
    const stopHere = async (read: GatewayRead, superseded = false) => {
      const risky = this.mayRun(read);
      if (!risky || superseded) await drop();
      running(risky);
      return {
        kind: "done" as const,
        outcome: {
          kind: "stopped" as const,
          stop: superseded ? ("taken-off-elsewhere" as const) : this.describe(read, pin),
          mayBeRunning: risky,
        },
      };
    };
    const read = await this.readGateway(epoch, pin);
    const mode = record.mode;
    const pending = record.pending;
    if (pending === 7) {
      if (read.shape === "ON+G" && record.again) {
        // Steps 6 and 7 already ran again once: turn it off and stop, never a third enable.
        await save({ turningOff: true });
        const off = await this.turnOffUntilApplied(epoch, pin);
        if (off) await drop();
        return {
          kind: "done",
          outcome: { kind: "stopped", stop: off ? "turned-off" : "lost", mayBeRunning: !off },
        };
      }
      if (read.shape === "ON+G") {
        // Step 7 applied but its answer was lost: turn it off, then steps 6 and 7 again for the digest.
        await save({ turningOff: true });
        if (!(await this.turnOffUntilApplied(epoch, pin))) throw new Stop("lost");
        running(false);
        await save({ turningOff: false, step: 6, pending: null, sourceDigest: null, again: true });
        return { kind: "continue", from: 6 };
      }
      if (this.mayRun(read)) return await stopHere(read);
      // It reads off, but an enable whose reply timed out may still be under way on the gateway
      // and publish after this read. A disable the gateway accepts runs under the same lifecycle
      // lease, which that enable holds until it has published or failed (3.3, "A lost enable"), so
      // once one is accepted and a read shows the plugin off, nothing of it can still turn on.
      // Then a stop, never a retry: the entry may be the owner's disable (#832, 1).
      await save({ turningOff: true });
      if (!(await this.turnOffUntilApplied(epoch, pin))) throw new Stop("lost");
      running(false);
      await drop();
      return {
        kind: "done",
        outcome: { kind: "stopped", stop: this.describe(read, pin), mayBeRunning: false },
      };
    }
    if (record.step === 7 && record.sourceDigest !== null && this.matches(read, pin, mode, 7))
      return { kind: "continue", from: 8 };
    if (pending !== null && this.matches(read, pin, mode, pending)) {
      // A stage doesn't move the config hash (ran, both versions): a moved one is someone else's.
      if (pending === 3 && read.hash !== record.configHash) return await stopHere(read, true);
      // The hash the read that found it applied confirms: a later resume compares with this one
      // (#1401, 5), never the hash from before a patch that committed with its reply lost.
      await save({ step: pending, pending: null, configHash: read.hash });
      return { kind: "continue", from: pending + 1 };
    }
    if (pending !== null && this.matches(read, pin, mode, record.step)) {
      // The lost write didn't apply, or another device undid it: another's Take it off leaves what
      // this device's last step left, with the same config hash (the gateway's hash is of the
      // content). Either way it is never sent again.
      return await stopHere(read, true);
    }
    if (pending === null && this.matches(read, pin, mode, record.step)) {
      if (read.hash !== record.configHash) return await stopHere(read, true);
      return { kind: "continue", from: record.step + 1 };
    }
    return await stopHere(read);
  }

  /** Steps `from` to 8. */
  private async steps(
    epoch: number,
    pin: PluginPin,
    record: PluginRecord,
    from: number,
    digest: string,
    save: (patch: Partial<PluginRecord>) => Promise<void>,
    drop: () => Promise<void>,
    running: (value: boolean) => void,
    olderVersionAtStart?: string | null,
  ): Promise<PluginOutcome> {
    const mode = record.mode;
    const id = pin.pluginId;
    let olderVersion = olderVersionAtStart ?? null;
    const entry = (value: Json) => JSON.stringify({ plugins: { entries: { [id]: value } } });
    const patch = async (after: number, value: Json, step: number) => {
      for (let attempt = 0; ; attempt += 1) {
        let base: string | null = null;
        try {
          const answer = await this.write(
            epoch,
            "config.patch",
            async () => {
              const read = await this.beforeWrite(epoch, pin, mode, after, olderVersion);
              await save({ pending: step });
              base = read.hash;
              return { baseHash: read.hash, raw: entry(value) };
            },
            () => save({ pending: null }),
          );
          await save({ configHash: str(answer.hash) ?? base });
          return;
        } catch (error) {
          if (error instanceof Stop || error instanceof Lost || !staleHash(error)) throw error;
          // A stale base hash: step 2's goes back to step 1, a later one to the read before it, once.
          if (step === 2) throw new Stale();
          if (attempt === 0) continue;
          throw error;
        }
      }
    };
    const disable = async (
      reason: PluginStop = "turned-off",
      reported?: string,
      said?: string,
    ): Promise<never> => {
      running(true);
      await save({ turningOff: true });
      const off = await this.turnOffUntilApplied(epoch, pin);
      if (off) {
        running(false);
        await drop();
      }
      const stop = new Stop(off ? reason : "lost", said);
      if (reported) stop.reported = reported;
      throw stop;
    };
    let token: string | null = null;
    let stepDigest: string | null = record.sourceDigest;
    // Step 7 needs step 6's inspect, for its review token (#832, 3).
    for (let step = from === 7 ? 6 : from; step <= 8; step += 1) {
      this.checkCancel();
      if (step === 2) {
        if (mode === "install") await patch(1, { enabled: false }, 2);
        else if (mode === "update") {
          if (!olderVersion)
            olderVersion = (await this.readGateway(epoch, pin)).listed?.version ?? null;
          // On a resume too: the copy it turns off and replaces is a release this app shipped.
          await this.requireShipped(epoch, pin, olderVersion);
          running(true);
          try {
            await this.write(
              epoch,
              "plugins.setEnabled",
              async () => {
                await this.beforeWrite(epoch, pin, mode, 1, olderVersion);
                // Again after the idle wait: a copy replaced during it, even at the same version,
                // isn't this app's to turn off (#1401, 6).
                await this.requireShipped(epoch, pin, olderVersion);
                await save({ pending: 2 });
                return { pluginId: id, enabled: false, allowlistPolicy: "preserve" };
              },
              () => save({ pending: null }),
            );
          } catch (error) {
            if (error instanceof Lost) throw new Stop("lost", error.message);
            if (error instanceof Stop) throw error;
            // Answered, which is no proof either way: a read decides. Still on, it didn't apply.
            const read = await this.readGateway(epoch, pin);
            if (!this.matches(read, pin, mode, 2, olderVersion)) {
              if (this.matches(read, pin, mode, 1, olderVersion)) await save({ pending: null });
              throw new Stop("refused", words(error));
            }
          }
          const read = await this.readGateway(epoch, pin);
          if (!this.matches(read, pin, mode, 2, olderVersion))
            throw new Stop(this.describe(read, pin));
          running(false);
          // The hash this device's disable left, which a resume compares (3.3, "Resume").
          await save({ configHash: read.hash });
        }
        await save({ step: 2, pending: null });
      } else if (step === 3) {
        if (mode === "turn-on") continue;
        let answer: Json;
        try {
          answer = await this.write(
            epoch,
            "plugins.install",
            async () => {
              await this.beforeWrite(epoch, pin, mode, 2, olderVersion);
              // The disabled older copy an Update stages over is still this app's release, also
              // after the idle wait (#1401, 6).
              if (mode === "update") await this.requireShipped(epoch, pin, olderVersion);
              // The host's tarball, checked for this try after the idle wait, immediately before
              // the send: its path and bytes the pin's.
              const artifact = await this.verifiedArtifact(pin);
              await save({ pending: 3 });
              return {
                source: "npm-pack",
                archivePath: artifact.path,
                enable: false,
                ...(mode === "update" ? { mode: "update" } : {}),
              };
            },
            () => save({ pending: null }),
          );
        } catch (error) {
          if (error instanceof Stop || error instanceof Lost) throw error;
          const text = words(error);
          if (/already exists/i.test(text)) throw new Stop("another-device", text);
          if (/connection from the Gateway host/i.test(text)) throw new Stop("route", text);
          if (
            /install_policy_warning/i.test(text) ||
            /install_policy_warning/i.test(JSON.stringify(rec(error).details ?? ""))
          )
            throw new Stop("policy-warning", text);
          // Any other answered error is no proof the stage didn't commit: both versions answer
          // one after a committed change (3.4, "An answered error"). Until a read decides, the
          // warning and the record's mark stay (#1401, 7).
          running(true);
          let read: GatewayRead;
          try {
            read = await this.readGateway(epoch, pin);
          } catch (readError) {
            if (readError instanceof Stop) throw readError;
            throw new Stop("lost", text);
          }
          if (read.listed?.loaded) {
            // A loaded copy: only this app's own, by what the gateway says it installed, is the
            // engine's to turn off.
            const source = rec((await this.inspect(epoch, pin)).source);
            if (read.listed.version === pin.version && source.integrity === pin.integrity)
              await disable("refused", undefined, text);
            throw new Stop("mismatch", text);
          }
          if (read.enabledSet) throw new Stop(this.describe(read, pin), text);
          running(false);
          // Not staged: it didn't apply. Staged and off: the mark stays, and a resume goes on.
          if (this.matches(read, pin, mode, 2, olderVersion)) await save({ pending: null });
          throw new Stop("refused", text);
        }
        const plugin = rec(answer.plugin);
        const runtime = rec(answer.runtime);
        if (id in rec(runtime.sourceDigests) || id in rec(runtime.selectedEntries)) {
          running(true);
          await disable();
        }
        if (plugin.id !== id || plugin.packageName !== pin.packageName) {
          // The gateway staged another package than the one the host checked: never the engine's
          // to turn on or off. Its code may run if an entry of its own says so.
          const ran = [rec(runtime.sourceDigests), rec(runtime.selectedEntries)].some(
            (map) => Object.keys(map).length > 0,
          );
          running(ran);
          throw new Stop("mismatch", `the gateway staged ${String(plugin.id)}`);
        }
        if (answer.restartRequired === true) throw new Stop("restart");
        if (
          answer.ok !== true ||
          answer.restartRequired !== false ||
          plugin.id !== id ||
          plugin.packageName !== pin.packageName ||
          plugin.version !== pin.version ||
          plugin.enabled !== false ||
          !isRec(runtime.sourceDigests) ||
          !isRec(runtime.selectedEntries)
        )
          throw new Stop("lost", "the stage's answer is missing a field");
        await save({ step: 3, pending: null });
      } else if (step === 4) {
        const read = await this.readGateway(epoch, pin);
        if (!this.matches(read, pin, mode, 3, olderVersion))
          throw new Stop(this.describe(read, pin));
        token = this.verified(await this.inspect(epoch, pin), pin);
        if (token === null) throw new Stop("mismatch");
        await save({ step: 4 });
      } else if (step === 5) {
        const read = await this.readGateway(epoch, pin);
        if (read.shape === "OFF") {
          await patch(4, { enabled: false, ...pin.grants }, 5);
          const after = await this.readGateway(epoch, pin);
          if (!this.matches(after, pin, mode, 5)) throw new Stop(this.describe(after, pin));
        }
        await save({ step: 5, pending: null });
      } else if (step === 6) {
        await this.beforeWrite(epoch, pin, mode, 5);
        const inspected = await this.inspect(epoch, pin);
        // The token comes from this inspect, on a resume too (#832, 3).
        token = this.verified(inspected, pin);
        if (token === null || !this.hookGrantsInEffect(inspected, pin)) throw new Stop("mismatch");
        await save({ step: 6 });
      } else if (step === 7) {
        if (token === null) throw new Stop("lost", "no review token");
        const reviewToken = token;
        let answer: Json;
        try {
          answer = await this.write(
            epoch,
            "plugins.setEnabled",
            async () => {
              await this.beforeWrite(epoch, pin, mode, 6);
              await save({ pending: 7 });
              running(true);
              return {
                pluginId: id,
                enabled: true,
                allowlistPolicy: "preserve",
                acknowledgeCapabilities: { reviewToken },
              };
            },
            async () => {
              running(false);
              await save({ pending: null });
            },
          );
        } catch (error) {
          if (error instanceof Lost && record.again) await disable("lost");
          if (error instanceof Stop || error instanceof Lost) throw error;
          const text = words(error);
          const reason: PluginStop = /blocked by (allowlist|denylist)/i.test(text)
            ? "owner-settings"
            : /not installed/i.test(text)
              ? "not-listed-off"
              : "refused";
          // Answered, which is no proof the enable didn't apply: both versions answer an error
          // after a committed runtime change (3.4, "An answered error"). A read decides; until it
          // does, the mark and the warning stay.
          const read = await this.readGateway(epoch, pin);
          const off = read.disabled && !read.listed?.loaded;
          if (!off) await disable(reason, undefined, text);
          // Off, and the attempt ends here for good: the person's Turn on picks it up from this
          // state, with a record of its own (3.3, "The device's record").
          running(false);
          await drop();
          throw new Stop(reason, text);
        }
        const got = str(rec(rec(answer.runtime).sourceDigests)[id]);
        if (answer.restartRequired === true) throw new Stop("restart");
        if (answer.ok !== true || answer.restartRequired !== false || got !== digest)
          await disable("turned-off", got ?? undefined);
        stepDigest = got;
        await save({ step: 7, pending: null, sourceDigest: got });
      } else if (step === 8) {
        // The plugin's own read first, then the reads the result is decided from.
        let reported: string | null = null;
        try {
          const confirm = CONFIRM_CALLS[pin.pluginId as keyof typeof CONFIRM_CALLS];
          reported = str(rec(await this.call(epoch, confirm.method, confirm.params)).version);
        } catch (error) {
          if (error instanceof Stop || error instanceof Lost) throw error;
        }
        // The config can change between the read and the inspect, and the inspect still match: the
        // result is decided only from a read whose hash is the same after the inspect, looked at
        // twice at most (#1401, 8).
        let read = await this.readGateway(epoch, pin);
        let inspected = await this.inspect(epoch, pin);
        let unchanged = await this.sameHash(epoch, read.hash);
        if (!unchanged) {
          read = await this.readGateway(epoch, pin);
          inspected = await this.inspect(epoch, pin);
          unchanged = await this.sameHash(epoch, read.hash);
        }
        const ok =
          unchanged &&
          stepDigest === digest &&
          read.shape === "ON+G" &&
          !read.keptOut &&
          read.listed?.active === true &&
          read.listed.version === pin.version &&
          rec(inspected.source).integrity === pin.integrity &&
          this.hookGrantsInEffect(inspected, pin) &&
          reported === pin.version;
        if (!ok)
          await disable(read.keptOut || read.shape === null ? "owner-settings" : "turned-off");
        running(false);
        await drop();
      }
    }
    return { kind: "enabled" };
  }

  /**
   * The one write that skips the checks: `setEnabled false` whatever is running and whatever the
   * state, tried again after 1, 2, 4, 8, 16 and 30 seconds and then every 30 while connected,
   * until a read shows the entry `enabled: false` and the plugin `unloaded`. False when the
   * connection went first: the record keeps "turning off" for the next.
   */
  private async turnOffUntilApplied(
    epoch: number,
    pin: PluginPin,
    whenIdle = false,
  ): Promise<boolean> {
    for (let attempt = 0; attempt < MAX_OFF_TRIES; attempt += 1) {
      // Without a confirmed admin grant nothing is sent: the record keeps "turning off". A Take
      // it off asking the attempt to stop takes the turning off over.
      if (this.ctx.epoch() !== epoch || !this.ctx.admin() || this.cancelling) return false;
      // Take it off's ordinary turn-off waits for no run going before every try (a busy stop after
      // five minutes); only the emergency one, of a plugin that may be running unconfirmed, sends
      // whatever is running (3.3).
      if (whenIdle) {
        await this.idleRead(epoch, pin);
        // Again after the wait: a host that withdrew write permission during it sends nothing
        // (#1401, 11).
        if (this.ctx.epoch() !== epoch || !this.ctx.admin() || this.cancelling) return false;
      }
      let accepted = false;
      try {
        this.writes += 1;
        await this.call(epoch, "plugins.setEnabled", {
          pluginId: pin.pluginId,
          enabled: false,
          allowlistPolicy: "preserve",
        });
        accepted = true;
      } catch (error) {
        if (error instanceof Stop) return false;
      }
      try {
        const read = await this.readGateway(epoch, pin);
        // Off once a read shows it after a disable the gateway accepted: that disable ran under
        // the plugin lifecycle lease, so no change begun before it can still publish (3.3, "A
        // lost enable"). A plugin not listed has nothing to load.
        if (read.disabled && (!read.listed || (!read.listed.loaded && accepted))) return true;
      } catch (error) {
        if (error instanceof Stop) return false;
      }
      await this.ctx.sleep(OFF_WAITS[attempt] ?? OFF_EVERY_MS);
    }
    return false;
  }

  /**
   * Take it off (section 12), its record marked first. On a connection with full control and an
   * allowed route: with no run going before every try, the plugin turned off until a read shows
   * it unloaded (the emergency turn-off when the record says an enable may be unconfirmed), then
   * its grants written `null` under the hash of the same read that found them. That leaves the
   * entry `OFF` and the plugin installed. The record goes only once a read shows that; until
   * then every attempt finishes the take-off first.
   */
  private async takeOffNow(pin: PluginPin): Promise<PluginOutcome> {
    const epoch = this.ctx.epoch();
    const id = pin.pluginId;
    let mayBeRunning = false;
    const saw = (read: GatewayRead) => {
      if (this.mayRun(read)) mayBeRunning = true;
      else if (read.disabled) mayBeRunning = false;
      this.live = mayBeRunning;
    };
    try {
      // Marked before any read or scope check (it may be marked already).
      const kept = await this.markTakingOff(pin);
      // No read yet: running unless the record says every write so far left it off.
      const unconfirmed = kept !== null && tracksRunning(kept);
      mayBeRunning =
        kept === null ||
        kept.step === 0 ||
        unconfirmed ||
        (kept.mode === "update" && kept.step < 2);
      // Without full control or an allowed route it is taken off at the next such connection.
      const route = this.ctx.route();
      if (!this.ctx.admin() || (route !== "same-computer" && route !== "ssh"))
        throw new Stop("taking-off-later");
      // An enable the record leaves unresolved (sent with its reply lost, or a turn-off not yet seen
      // applied) is settled first, whatever is running: a busy gateway never holds it back. The
      // idle wait is for removing the grant and for an ordinary turn-off (#1401, 9).
      if (kept !== null && (kept.pending === 7 || kept.turningOff)) {
        if (!(await this.turnOffUntilApplied(epoch, pin))) throw new Stop("lost");
        mayBeRunning = false;
        this.live = false;
      }

      const read = await this.idleRead(epoch, pin, saw);
      if (read.shape === null || read.keptOut) throw new Stop(this.describe(read, pin));
      // Not installed but its entry on: the owner's, and nothing a disable can reach.
      if (!read.listed && read.enabledSet) throw new Stop(this.describe(read, pin));
      if (read.listed && this.mayRun(read)) {
        mayBeRunning = true;
        if (!(await this.turnOffUntilApplied(epoch, pin, !unconfirmed))) throw new Stop("lost");
        mayBeRunning = false;
      }
      const raw = JSON.stringify({
        plugins: {
          entries: {
            [id]: {
              enabled: false,
              ...Object.fromEntries(Object.keys(pin.grants).map((key) => [key, null])),
            },
          },
        },
      });
      if (Object.keys(pin.grants).length > 0) {
        for (let attempt = 0; ; attempt += 1) {
          try {
            await this.write(epoch, "config.patch", async () => {
              // One fresh read checks the entry and gives the hash the patch is sent under.
              const now = await this.idleRead(epoch, pin, saw);
              if (now.shape === "OFF" || now.shape === "none") throw new AlreadyApplied();
              if (now.shape !== "OFF+G" || now.listed?.loaded)
                throw new Stop(this.describe(now, pin));
              return { baseHash: now.hash, raw };
            });
            break;
          } catch (error) {
            if (error instanceof AlreadyApplied) break;
            if (error instanceof Stop || error instanceof Lost) throw error;
            if (!staleHash(error) || attempt > 0) throw error;
          }
        }
      }
      const after = await this.readGateway(epoch, pin);
      saw(after);
      if ((after.shape !== "OFF" && after.shape !== "none") || after.listed?.loaded)
        throw new Stop(this.describe(after, pin));
      // Done: the record, the take-off's and any attempt's before it, is over.
      await this.ctx.saveRecord(id, null);
      this.live = false;
      return after.listed ? { kind: "taken-off" } : { kind: "nothing-installed" };
    } catch (error) {
      return this.stopped(error, mayBeRunning);
    }
  }
}
