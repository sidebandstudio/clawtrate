// The gateway's own computer in the Computer tab: OpenClaw's Host Desktop
// (`desktop.host`), an RFB stream the gateway relays from the computer it runs
// on. A device that already holds admin turns it on once (`config.patch` of
// `desktop.host.enabled` alone), then asks `desktop.observe` for a one-use
// ticket and opens the second socket the ticket names on the gateway's own
// origin. Watching is a `control: false` observer, Take control a
// `control: true` one; the viewer draws the stream with an RFB client.
//
// What stays here, never in the state: the ticket, the socket, the bytes on
// their way to the viewer, and the computer's sign-in, which goes only into
// the `desktop.observe` request and the host's secure store (`DesktopSignIns`).
// The state holds the row's status, whether the view controls, and the view's
// number. Nothing of it is logged.
//
// One observer per viewer, while its Computer tab is in front of the person
// (`ComputerViews.show` and `leave`): the row's thumbnail and the full view are
// one picture.

import { fromBase64, toBase64, utf8Bytes } from "./bytes.ts";
import { vncResponse } from "./des.ts";
import type { KeyValueStore, WebSocketLike } from "./host.ts";
import { asRecord } from "./mapping.ts";

export const DESKTOP_OBSERVE_METHOD = "desktop.observe";
export const DESKTOP_RELEASE_METHOD = "desktop.release";
export const DESKTOP_OBSERVE_PATH = "/desktop/observe";
/**
 * Bytes from the stream held for the viewer, a whole uncompressed 1080p picture; a viewer that
 * falls this far behind loses the view.
 */
export const MAX_DESKTOP_BUFFER = 8 * 1024 * 1024;
/** Bytes from the viewer held until the stream opens. */
export const MAX_DESKTOP_PENDING = 256 * 1024;
/**
 * The most stream bytes one read answers with: base64 of them fits a web host's result frame
 * (262,144 characters, apps/desktop/src/web-host/server.ts). The rest waits for the next read.
 */
export const DESKTOP_READ_BYTES = 180 * 1024;
/** A viewer's read waits at most this long, then answers with nothing. */
export const DESKTOP_READ_WAIT_MS = 15_000;
/** How long a turned-on Host Desktop may take to apply, read back every `READ_BACK_EVERY_MS`. */
const READ_BACK_MS = 10_000;
const READ_BACK_EVERY_MS = 250;
/**
 * The handshake the viewer gets once the computer has signed it in: the version (12 bytes), one
 * security type, none (2), and success (4); then the computer's size and name (24 bytes, the
 * name's length in the last four, then the name), then its first update. The stream is live there.
 */
const SIGNED_IN_BYTES = 18;
const NAME_LENGTH_AT = 38;
const SERVER_INIT_END = 42;
const RFB_VERSION_BYTES = utf8Bytes("RFB 003.008\n");
/** The longest account name and password the gateway passes on (the rest is cut). */
export const MAX_SIGN_IN_BYTES = 63;

// The state -------------------------------------------------------------------------------------

export type DesktopStatus =
  /** Not read yet, or not in front of the person. */
  | "unknown"
  | "checking"
  /** Host Desktop is off on the gateway: the row's press turns it on. */
  | "off"
  | "setting-up"
  /** The computer asks for its account name and password. */
  | "sign-in"
  | "connecting"
  | "live"
  /** The stream can't be reached, or setup didn't finish: a few words and Retry. */
  | "unreachable"
  /** This device doesn't hold admin on the gateway: nothing is read or written. */
  | "needs-admin"
  /** This connection can't send: nothing is read or written. */
  | "read-only"
  /** This app runs on the gateway's own computer: nothing is opened. */
  | "same-computer";

export type DesktopPane = {
  status: DesktopStatus;
  /**
   * What the computer's sign-in asks for, while `status` is `sign-in`: an Apple account's name and
   * password (the gateway signs in), or a VNC password alone (this host signs in).
   */
  asks: "account" | "password" | null;
  /** The open observer passes keyboard and pointer (Take control). */
  control: boolean;
  /** The computer refused the last sign-in: it was forgotten, and the form shows again. */
  refused: boolean;
  /** The open observer's number: the viewer reads and writes only it. 0 when starting without one. */
  n: number;
};

export const noDesktop: DesktopPane = {
  status: "unknown",
  asks: null,
  control: false,
  refused: false,
  n: 0,
};

export type DesktopSignIn = { username: string; password: string };

/** The computer's sign-in, kept by the host for this gateway: in its secure store, or this session only. */
export type DesktopSignIns = {
  load(): Promise<DesktopSignIn | null>;
  save(signIn: DesktopSignIn): Promise<void>;
  clear(): Promise<void>;
};

/**
 * Where the computer's sign-in is kept: under the gateway's own identity (`gateway.identity.get`)
 * and this device, in a record of a device token's form, so the host's secure store seals it.
 */
export const desktopSignInKey = (gatewayId: string, deviceId: string) =>
  `deviceToken:${encodeURIComponent(`gateway:${gatewayId}`)}:${deviceId}:desktop-sign-in`;

/**
 * The computer's sign-in for the gateway connected now: sealed in the host's secure store, or on
 * a host without one, in this process only. It is bound to the identity of the gateway it was
 * typed for, never to an address, so another gateway at the same address never gets it; while
 * the identity isn't known, a sign-in is used once and kept nowhere.
 */
export function desktopSignIns(deps: {
  storage: KeyValueStore;
  secure(): Promise<boolean>;
  gatewayId(): string | null;
  deviceId(): string | null;
  /** Where a host without secure storage keeps one, in this process only: its owner's. */
  session: Map<string, DesktopSignIn>;
  /** The gateway's address now: a sign-in saved for it is found again by it when forgotten. */
  gatewayUrl(): string | null;
}): DesktopSignIns & {
  forget(gateway: { gatewayId: string | null; gatewayUrl: string | null }): Promise<void>;
  forgetSaved(
    url: string,
    gatewayIds: readonly string[],
    retainedIds: readonly string[] | null,
  ): Promise<void>;
} {
  const session = deps.session;
  const at = (gatewayId = deps.gatewayId()) => {
    const deviceId = deps.deviceId();
    return gatewayId && deviceId ? { key: desktopSignInKey(gatewayId, deviceId), gatewayId } : null;
  };
  /** Which gateway's sign-in was saved at an address: forgetting needs no identity learnt now. */
  const byAddress = (url: string | null) => {
    const deviceId = deps.deviceId();
    return url && deviceId
      ? `deviceToken:${encodeURIComponent(url)}:${deviceId}:desktop-sign-in-gateway`
      : null;
  };
  // One at a time, in the order asked: a forget waits for a save already under way, and a save
  // that a forget overtook writes nothing.
  let chain: Promise<unknown> = Promise.resolve();
  let forgets = 0;
  const serial = <T>(run: () => Promise<T>): Promise<T> => {
    const next = chain.then(run, run);
    chain = next.catch(() => undefined);
    return next;
  };
  const forgetAt = (
    url: string | null,
    gatewayIds: readonly (string | null)[],
    retainedIds: readonly string[] | null = [],
  ) => {
    const current = deps.gatewayId();
    if (retainedIds && (!current || !retainedIds.includes(current))) forgets += 1;
    return serial(async () => {
      const index = byAddress(url);
      // An unverified saved address can still belong to the indexed gateway.
      const indexed =
        index && retainedIds !== null ? await deps.storage.get(index).catch(() => null) : null;
      const erase = retainedIds ? new Set([...gatewayIds, indexed]) : [];
      for (const gatewayId of erase) {
        const place = gatewayId && !retainedIds?.includes(gatewayId) ? at(gatewayId) : null;
        if (!place) continue;
        session.delete(place.key);
        await deps.storage.delete(place.key);
      }
      if (index) await deps.storage.delete(index);
    });
  };
  return {
    load: async () => {
      const place = at();
      if (!place) return null;
      if (!(await deps.secure())) return session.get(place.key) ?? null;
      const raw = await deps.storage.get(place.key);
      let record: Record<string, unknown> | null;
      try {
        record = raw ? asRecord(JSON.parse(raw)) : null;
      } catch {
        record = null;
      }
      return record?.gatewayId === place.gatewayId &&
        typeof record.username === "string" &&
        typeof record.token === "string"
        ? { username: record.username, password: record.token }
        : null;
    },
    save: (signIn) => {
      const place = at();
      const index = byAddress(deps.gatewayUrl());
      const asked = forgets;
      return serial(async () => {
        if (!place) return;
        const secure = await deps.secure();
        // Forgotten since, or another gateway now: nothing is written.
        if (forgets !== asked || deps.gatewayId() !== place.gatewayId) return;
        if (!secure) {
          session.clear();
          session.set(place.key, signIn);
          return;
        }
        if (index) await deps.storage.set(index, place.gatewayId);
        await deps.storage.set(
          place.key,
          JSON.stringify({
            token: signIn.password,
            username: signIn.username,
            gatewayId: place.gatewayId,
          }),
        );
      });
    },
    clear: () => forgetAt(deps.gatewayUrl(), [deps.gatewayId()]),
    forget: ({ gatewayId, gatewayUrl }) => forgetAt(gatewayUrl, [gatewayId]),
    forgetSaved: forgetAt,
  };
}

/** What a viewer's read gets: the stream's bytes, the view's end, or nothing within the wait. */
export type DesktopRead = { data: string } | { end: true } | null;

// Reading the gateway's answers -------------------------------------------------------------------

/**
 * The ticket's path when `desktop.observe` answered with the one asked for: an RFB stream on the
 * gateway's own observe path with a 48-digit hex token, the control asked for, and an expiry
 * ahead. Null for anything else, so no other address is ever opened.
 */
export function desktopTicket(answer: unknown, control: boolean, now: number): string | null {
  const a = asRecord(answer);
  if (!a || a.transport !== "rfb" || a.control !== control) return null;
  const wsPath = a.wsPath;
  if (typeof wsPath !== "string" || !/^\/desktop\/observe\?token=[0-9a-f]{48}$/.test(wsPath))
    return null;
  const expires = a.expiresAtMs;
  if (typeof expires !== "number" || !Number.isFinite(expires) || expires <= now) return null;
  return wsPath;
}

/** Whether `desktop.host.enabled` is on in a `config.get` answer, its hash, and whether it applied. */
export function readHostDesktop(
  response: unknown,
): { hash: string; enabled: boolean; applied: boolean } | null {
  const answer = asRecord(response);
  const config = asRecord(answer?.config);
  const hash = answer?.hash;
  if (!answer || !config || answer.valid === false || typeof hash !== "string" || hash === "")
    return null;
  const enabled = asRecord(asRecord(config.desktop)?.host)?.enabled === true;
  const saved = answer.configRevisionHash;
  return {
    hash,
    enabled,
    applied: typeof saved === "string" && answer.appliedConfigHash === saved,
  };
}

/** The only change setup writes: Host Desktop on, and nothing else of the gateway's config. */
export const HOST_DESKTOP_PATCH = JSON.stringify({ desktop: { host: { enabled: true } } });

// Watching sends no key or pointer -------------------------------------------------------------

// Ported from OpenClaw's view-only RFB client filter (`src/gateway/desktop/rfb-view-only-filter.ts`,
// MIT, see THIRD_PARTY_NOTICES.md): the gateway filters a `control: false` stream the same way;
// this keeps a viewer's keys, pointer, clipboard and resizes from leaving this host at all.
const RFB_VERSION = utf8Bytes("RFB 003.008\n");
const MAX_MESSAGE_BYTES = 65536;
const FIXED = { version: RFB_VERSION.length, security: 1, authResponse: 16, clientInit: 1 };
/** Pixel format, encodings, update requests, continuous updates and fences: nothing of the person's. */
const VIEW_ONLY_MESSAGES = new Set([0, 2, 3, 150, 248]);

/** A filter of one viewer's RFB bytes: what may go on, or null once the stream is not one it knows. */
export function viewOnlyFilter(): (chunk: Uint8Array) => Uint8Array | null {
  let phase: "version" | "security" | "authResponse" | "clientInit" | "messages" = "version";
  let pending: Uint8Array = new Uint8Array(0);
  let failed = false;
  const u16 = (at: number) => (pending[at]! << 8) | pending[at + 1]!;
  const target = (): number | null => {
    if (phase !== "messages") return FIXED[phase];
    if (pending.length === 0) return 1;
    switch (pending[0]) {
      case 0:
        return 20;
      case 2:
        return pending.length < 4 ? 4 : 4 + u16(2) * 4;
      case 3:
        return 10;
      case 4:
        return 8;
      case 5:
        return pending.length < 2 ? 2 : (pending[1]! & 128) !== 0 ? 7 : 6;
      case 6: {
        if (pending.length < 8) return 8;
        const length = new DataView(pending.buffer, pending.byteOffset).getInt32(4);
        return 8 + Math.abs(length);
      }
      case 150:
        return 10;
      case 248:
        return pending.length < 9 ? 9 : 9 + pending[8]!;
      case 251:
        return 24;
      case 255:
        return 12;
      default:
        return null;
    }
  };
  const route = (out: Uint8Array[]): boolean => {
    const forward = phase !== "messages" || VIEW_ONLY_MESSAGES.has(pending[0]!);
    if (phase === "version") {
      if (!pending.every((byte, i) => byte === RFB_VERSION[i])) return false;
      phase = "security";
    } else if (phase === "security") {
      if (pending[0] === 1) phase = "clientInit";
      else if (pending[0] === 2) phase = "authResponse";
      else return false;
    } else if (phase === "authResponse") phase = "clientInit";
    else if (phase === "clientInit") {
      // Shared, always: watching never disconnects another viewer.
      pending = Uint8Array.of(1);
      phase = "messages";
    }
    if (forward) out.push(pending);
    pending = new Uint8Array(0);
    return true;
  };
  return (chunk) => {
    if (failed) return null;
    const out: Uint8Array[] = [];
    let offset = 0;
    while (offset < chunk.length) {
      const want = target();
      if (want === null || want > MAX_MESSAGE_BYTES) return ((failed = true), null);
      const take = Math.min(want - pending.length, chunk.length - offset);
      pending = concat([pending, chunk.subarray(offset, offset + take)]);
      offset += take;
      const now = target();
      if (now === null || now > MAX_MESSAGE_BYTES) return ((failed = true), null);
      if (pending.length < now) continue;
      if (!route(out)) return ((failed = true), null);
    }
    return concat(out);
  };
}

function concat(parts: readonly Uint8Array[]): Uint8Array {
  if (parts.length === 1) return parts[0]!;
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/** The stream's sockets are the host's own WebSockets, which send bytes as a binary message. */
const sendBytes = (socket: WebSocketLike, bytes: Uint8Array) =>
  (socket as unknown as { send(data: Uint8Array): void }).send(bytes);

function bytesOf(data: unknown): Uint8Array | null {
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data))
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  return null;
}

// A VNC password sign-in ---------------------------------------------------------------------------

type VncStep = {
  send: Uint8Array[];
  outcome: "ok" | "refused" | "failed" | null;
  rest: Uint8Array;
};

/**
 * The viewer's side of a computer's VNC password sign-in, done here so the password never leaves
 * this host: the version, the password's security type, the answer to its challenge
 * (`vncResponse`), then its result. The gateway relays such a stream as the computer sends it.
 */
function vncSignIn(password: string): (chunk: Uint8Array) => VncStep {
  let phase: "version" | "types" | "challenge" | "result" | "done" = "version";
  let held: Uint8Array = new Uint8Array(0);
  return (chunk) => {
    held = concat([held, chunk]);
    const send: Uint8Array[] = [];
    const take = (n: number) => {
      const out = held.subarray(0, n);
      held = held.subarray(n);
      return out;
    };
    for (;;) {
      if (phase === "version") {
        if (held.length < 12) break;
        take(12);
        send.push(RFB_VERSION_BYTES);
        phase = "types";
      } else if (phase === "types") {
        if (held.length < 1 || held.length < 1 + held[0]!) break;
        const types = take(1 + held[0]!).subarray(1);
        if (!types.includes(2)) return { send, outcome: "failed", rest: new Uint8Array(0) };
        send.push(Uint8Array.of(2));
        phase = "challenge";
      } else if (phase === "challenge") {
        if (held.length < 16) break;
        send.push(vncResponse(utf8Bytes(password), take(16)));
        phase = "result";
      } else if (phase === "result") {
        if (held.length < 4) break;
        const result = take(4);
        phase = "done";
        const ok = result.every((byte) => byte === 0);
        return { send, outcome: ok ? "ok" : "refused", rest: held };
      } else break;
    }
    return { send, outcome: null, rest: new Uint8Array(0) };
  };
}

// One viewer's observer --------------------------------------------------------------------------

export type DesktopContext = {
  request(method: string, params: unknown): Promise<unknown>;
  openStream(url: string): WebSocketLike;
  /** The stream's address for the ticket's path on the gateway's own origin, or null. */
  streamUrl(wsPath: string): string | null;
  /** The hello lists `desktop.observe`. */
  advertised(): boolean;
  canWrite(): boolean;
  /** Admin already held on this connection: never asked for here. */
  canAdmin(): boolean;
  /** This app runs on the gateway's own computer, as the host's local-connect proof says. */
  sameComputer(): boolean;
  signIns: DesktopSignIns;
  now(): number;
  get(): DesktopPane | null;
  set(pane: DesktopPane): void;
  log(level: "debug" | "info" | "warn" | "error", message: string): void;
};

/** One viewer's Host Desktop observer: started while its tab is shown, closed when it is left. */
export class DesktopView {
  private readonly ctx: DesktopContext;
  private shown = false;
  /** Raised by every start and every stop: an answer for an earlier one changes nothing. */
  private turn = 0;
  private static next = 0;
  private socket: WebSocketLike | null = null;
  /** A ticket minted and not yet used: given back when the view goes first. */
  private unused: string | null = null;
  private filter: ((chunk: Uint8Array) => Uint8Array | null) | null = null;
  private readonly chunks: Uint8Array[] = [];
  private buffered = 0;
  private pending: Uint8Array[] = [];
  private pendingBytes = 0;
  /** Bytes given to the viewer, read until its first update makes the stream live. */
  private seen = 0;
  private nameLength = 0;
  private live = false;
  /** This host's VNC password sign-in, until it is done; the viewer's bytes wait for it. */
  private signing: ((chunk: Uint8Array) => VncStep) | null = null;
  /**
   * While this host signs in: the viewer's own handshake, answered here a step at a time, as the
   * gateway answers it (an RFB client reads each step only after it answered the one before):
   * the version, then the one security type, then success once both sides are done. Its version
   * and choice stop here; `swallow` counts what of them is still to come.
   */
  private greeting: "version" | "choice" | "done" | null = null;
  private swallow = 0;
  private early: Uint8Array = new Uint8Array(0);
  private ended = false;
  private waiter: {
    resolve: (read: DesktopRead) => void;
    timer: ReturnType<typeof setTimeout>;
  } | null = null;

  constructor(ctx: DesktopContext) {
    this.ctx = ctx;
  }

  private patch(change: Partial<DesktopPane>): void {
    const pane = this.ctx.get();
    if (pane) this.ctx.set({ ...pane, ...change });
  }

  private status(): DesktopStatus {
    return this.ctx.get()?.status ?? "unknown";
  }

  /** The tab is in front of the person: say what the gateway's computer is, and watch it once it can be. */
  show(): void {
    if (this.shown) return;
    this.shown = true;
    void this.start();
  }

  /** The tab, the task or the window was left: the observer closes and nothing starts again. */
  hide(): void {
    this.shown = false;
    this.close();
    this.patch({ status: "unknown", control: false });
  }

  /** The connection went, or another gateway was chosen: the observer closes until the next hello. */
  drop(): void {
    this.close();
    this.patch({ status: "unknown", control: false });
  }

  /** What the row says, read again: Retry, a new hello, or admin gained. */
  async start(): Promise<void> {
    if (!this.shown) return;
    this.close();
    const turn = this.turn;
    if (!this.ctx.advertised()) return this.patch({ ...noDesktop, n: this.ctx.get()?.n ?? 0 });
    if (this.ctx.sameComputer()) return this.patch({ status: "same-computer", control: false });
    if (!this.ctx.canWrite()) return this.patch({ status: "read-only", control: false });
    if (!this.ctx.canAdmin()) return this.patch({ status: "needs-admin", control: false });
    this.patch({ status: "checking", control: false });
    const read = await this.ctx.request("config.get", {}).then(readHostDesktop, () => null);
    if (turn !== this.turn) return;
    if (!read) return this.patch({ status: "unreachable" });
    if (!read.enabled) return this.patch({ status: "off" });
    await this.observe(false);
  }

  /**
   * The row's one press while Host Desktop is off: turn it on, held to the hash of the read it
   * was built from, and read it back until the running gateway applied it; then watch.
   */
  async setUp(): Promise<void> {
    if (!this.shown || this.status() !== "off") return;
    if (!this.ctx.canWrite() || !this.ctx.canAdmin() || this.ctx.sameComputer()) return;
    this.close();
    const turn = this.turn;
    this.patch({ status: "setting-up" });
    const fail = () => {
      if (turn === this.turn) this.patch({ status: "unreachable" });
    };
    const before = await this.ctx.request("config.get", {}).then(readHostDesktop, () => null);
    if (turn !== this.turn) return;
    if (!before) return fail();
    // Switched on and applied already: watched at once. Else read back until it applies, after
    // switching it on here, or as another client switched it on.
    if (!before.enabled || !before.applied) {
      // A lost answer may have been taken: the read back below says which.
      if (!before.enabled)
        await this.ctx
          .request("config.patch", { raw: HOST_DESKTOP_PATCH, baseHash: before.hash })
          .catch(() => undefined);
      const started = this.ctx.now();
      for (;;) {
        if (turn !== this.turn) return;
        const after = await this.ctx.request("config.get", {}).then(readHostDesktop, () => null);
        if (turn !== this.turn) return;
        if (after?.enabled && after.applied) break;
        if (this.ctx.now() - started >= READ_BACK_MS) return fail();
        await new Promise<void>((resolve) => setTimeout(resolve, READ_BACK_EVERY_MS));
      }
    }
    await this.observe(false);
  }

  /** The computer's account name and password, from the row's form: kept by the host, then watched. */
  async signIn(signIn: DesktopSignIn): Promise<void> {
    if (!this.shown || this.status() !== "sign-in") return;
    this.close();
    const turn = this.turn;
    this.patch({ status: "connecting", asks: null, refused: false, n: 0 });
    await this.ctx.signIns.save(signIn).catch(() => undefined);
    if (turn !== this.turn) return;
    await this.observe(false, signIn);
  }

  /** Watching or Take control: the open observer gives way to one of the other kind. */
  async setControl(control: boolean): Promise<void> {
    if (!this.shown) return;
    const status = this.status();
    if (status !== "live" && status !== "connecting") return;
    if ((this.ctx.get()?.control ?? false) === control) return;
    this.close();
    await this.observe(control);
  }

  private async observe(control: boolean, given?: DesktopSignIn): Promise<void> {
    const turn = this.turn;
    const n = ++DesktopView.next;
    this.ended = false;
    this.patch({ status: "connecting", asks: null, control, n });
    const signIn = given ?? (await this.ctx.signIns.load().catch(() => null));
    if (turn !== this.turn) return;
    let answer: unknown;
    try {
      answer = await this.ctx.request(DESKTOP_OBSERVE_METHOD, {
        source: { kind: "host" },
        control,
        // An Apple account's sign-in, which the gateway does; a VNC password stays here.
        ...(signIn?.username
          ? { credentials: { username: signIn.username, password: signIn.password } }
          : {}),
      });
    } catch (error) {
      if (turn !== this.turn) return;
      const record = asRecord(error);
      const details = asRecord(record?.details);
      const message = typeof record?.message === "string" ? record.message : "";
      if (details?.code === "DESKTOP_CREDENTIALS_REQUIRED")
        return this.patch({ status: "sign-in", asks: "account", control: false });
      if (/desktop is disabled/i.test(message))
        return this.patch({ status: "off", control: false });
      const code = record?.gatewayCode ?? record?.code;
      if (code === "FORBIDDEN" || /missing scope/i.test(message))
        return this.patch({ status: "needs-admin", control: false });
      this.ctx.log("warn", "The gateway's computer couldn't be opened.");
      return this.patch({ status: "unreachable", control: false });
    }
    const wsPath = desktopTicket(answer, control, this.ctx.now());
    const url = wsPath ? this.ctx.streamUrl(wsPath) : null;
    if (turn !== this.turn) {
      if (wsPath) this.release(wsPath);
      return;
    }
    if (!wsPath || !url) {
      if (wsPath) this.release(wsPath);
      return this.patch({ status: "unreachable", control: false });
    }
    // A computer that signs in with a VNC password the gateway doesn't hold: this host signs in,
    // with the gateway's own password file's, or the one the person gave.
    const record = asRecord(answer);
    let password: string | null = null;
    if (record?.auth === "vnc-password" && record.preauthenticated !== true) {
      // A password the person typed for it wins over the gateway's own, which may be out of
      // date; an account's kept password is tried last.
      const typed = signIn && !signIn.username ? signIn.password : null;
      password =
        typed ??
        (typeof record.vncPassword === "string" ? record.vncPassword : null) ??
        signIn?.password ??
        null;
      if (!password) {
        this.release(wsPath);
        return this.patch({ status: "sign-in", asks: "password", control: false });
      }
    }
    this.unused = wsPath;
    this.open(url, control, turn, password);
  }

  /** Both sides of this host's sign-in are done: the viewer hears it, and what it sent goes on. */
  private signedIn(socket: WebSocketLike): void {
    this.greeting = null;
    this.toViewer(new Uint8Array(4));
    if (this.early.length > 0) this.toViewer(this.early);
    this.early = new Uint8Array(0);
    for (const held of this.pending) sendBytes(socket, held);
    this.pending = [];
    this.pendingBytes = 0;
  }

  /** Bytes for the viewer; the first update after the computer's name makes the stream live. */
  private toViewer(bytes: Uint8Array): void {
    this.buffered += bytes.length;
    this.chunks.push(bytes);
    for (let i = 0; !this.live && i < bytes.length; i++, this.seen++) {
      if (this.seen >= NAME_LENGTH_AT && this.seen < SERVER_INIT_END)
        this.nameLength = this.nameLength * 256 + bytes[i]!;
      else if (this.seen >= SERVER_INIT_END && this.seen === SERVER_INIT_END + this.nameLength) {
        this.live = true;
        if (this.status() === "connecting") this.patch({ status: "live", refused: false });
      }
    }
    this.give();
  }

  private open(url: string, control: boolean, turn: number, password: string | null): void {
    let socket: WebSocketLike;
    try {
      socket = this.ctx.openStream(url);
    } catch {
      return this.patch({ status: "unreachable", control: false });
    }
    this.socket = socket;
    this.filter = control ? null : viewOnlyFilter();
    this.seen = 0;
    this.nameLength = 0;
    this.live = false;
    this.signing = password === null ? null : vncSignIn(password);
    this.greeting = null;
    this.swallow = 0;
    this.early = new Uint8Array(0);
    this.ended = false;
    const mine = () => this.socket === socket && turn === this.turn;
    socket.onopen = () => {
      if (!mine()) return;
      this.unused = null;
      // Signing in here: the viewer gets the handshake of a stream that needs no sign-in, as the
      // gateway gives one, and its own version and choice stop here.
      if (this.signing) {
        this.greeting = "version";
        this.swallow = RFB_VERSION_BYTES.length;
        this.toViewer(RFB_VERSION_BYTES);
        return;
      }
      for (const bytes of this.pending) sendBytes(socket, bytes);
      this.pending = [];
      this.pendingBytes = 0;
    };
    socket.onmessage = (event) => {
      if (!mine()) return;
      const data = bytesOf(event.data);
      if (!data) return;
      // Copied: a socket may reuse what it handed over.
      const bytes: Uint8Array = data.slice();
      if (this.signing) {
        const step = this.signing(bytes);
        for (const each of step.send) sendBytes(socket, each);
        if (step.outcome === "refused") {
          this.close();
          void this.ctx.signIns.clear().catch(() => undefined);
          return this.patch({ status: "sign-in", asks: "password", control: false, refused: true });
        }
        if (step.outcome === "failed") {
          this.close();
          return this.patch({ status: "unreachable", control: false });
        }
        if (step.outcome === null) return;
        this.signing = null;
        // Anything the computer sent past its success waits for the viewer's handshake too.
        this.early = step.rest;
        if (this.greeting === "done") this.signedIn(socket);
        return;
      }
      if (this.greeting !== null) {
        if (this.early.length + bytes.length > MAX_DESKTOP_BUFFER) {
          this.close();
          return this.patch({ status: "unreachable", control: false });
        }
        this.early = concat([this.early, bytes]);
        return;
      }
      if (this.buffered + bytes.length > MAX_DESKTOP_BUFFER) {
        this.close();
        return this.patch({ status: "unreachable", control: false });
      }
      this.toViewer(bytes);
    };
    socket.onclose = (event) => {
      if (!mine()) return;
      const signedIn = this.seen >= SIGNED_IN_BYTES;
      this.socket = null;
      // An upgrade refused before it opened (by a proxy, say) leaves its ticket unused: given back.
      if (this.unused) this.release(this.unused);
      this.unused = null;
      // The screen's bytes no one read yet go with the stream, and the sign-in with it.
      this.chunks.length = 0;
      this.buffered = 0;
      this.signing = null;
      this.greeting = null;
      this.swallow = 0;
      this.early = new Uint8Array(0);
      this.end();
      // The computer refused the sign-in: it is forgotten, and the form shows again.
      if (event.code === 1008 && !signedIn && /denied|authentication/i.test(event.reason)) {
        void this.ctx.signIns.clear().catch(() => undefined);
        return this.patch({ status: "sign-in", asks: "account", control: false, refused: true });
      }
      this.patch({ status: "unreachable", control: false });
    };
    socket.onerror = () => {};
  }

  /** The viewer's bytes for the open observer; watching passes nothing of the person's. */
  write(n: number, data: string): void {
    if (n !== this.ctx.get()?.n || this.ended) return;
    const raw = fromBase64(data);
    if (!raw || raw.length === 0) return;
    let bytes: Uint8Array | null = raw;
    if (this.filter) {
      bytes = this.filter(raw);
      if (bytes === null) {
        this.close();
        return this.patch({ status: "unreachable", control: false });
      }
      if (bytes.length === 0) return;
    }
    while (this.swallow > 0 && bytes.length > 0) {
      const dropped = Math.min(this.swallow, bytes.length);
      this.swallow -= dropped;
      bytes = bytes.subarray(dropped);
      if (this.swallow === 0 && this.greeting === "version") {
        this.greeting = "choice";
        this.swallow = 1;
        this.toViewer(Uint8Array.of(1, 1));
      } else if (this.swallow === 0 && this.greeting === "choice") {
        this.greeting = "done";
        if (!this.signing && this.socket) this.signedIn(this.socket);
      }
    }
    if (bytes.length === 0) return;
    const socket = this.socket;
    if (socket && socket.readyState === 1 && !this.signing && this.greeting === null)
      sendBytes(socket, bytes);
    else if (socket && this.pendingBytes + bytes.length <= MAX_DESKTOP_PENDING) {
      this.pending.push(bytes);
      this.pendingBytes += bytes.length;
    }
  }

  /** The stream's bytes the viewer hasn't had, once there are some; its end once it ended. */
  read(n: number): Promise<DesktopRead> {
    if (n === 0 || n !== this.ctx.get()?.n) return Promise.resolve({ end: true });
    if (this.chunks.length > 0) return Promise.resolve(this.take());
    if (this.ended) return Promise.resolve({ end: true });
    // One reader: an earlier read waiting gives way.
    this.waiter?.resolve(null);
    if (this.waiter) clearTimeout(this.waiter.timer);
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (this.waiter?.timer === timer) this.waiter = null;
        resolve(null);
      }, DESKTOP_READ_WAIT_MS);
      this.waiter = { resolve, timer };
    });
  }

  private take(): DesktopRead {
    const out: Uint8Array[] = [];
    let size = 0;
    while (this.chunks.length > 0 && size < DESKTOP_READ_BYTES) {
      const chunk = this.chunks[0]!;
      const room = DESKTOP_READ_BYTES - size;
      if (chunk.length <= room) {
        out.push(chunk);
        this.chunks.shift();
        size += chunk.length;
      } else {
        out.push(chunk.subarray(0, room));
        this.chunks[0] = chunk.subarray(room);
        size += room;
      }
    }
    this.buffered -= size;
    return { data: toBase64(concat(out)) };
  }

  private give(): void {
    const waiter = this.waiter;
    if (!waiter) return;
    this.waiter = null;
    clearTimeout(waiter.timer);
    waiter.resolve(this.chunks.length > 0 ? this.take() : this.ended ? { end: true } : null);
  }

  private end(): void {
    this.ended = true;
    this.give();
  }

  private release(wsPath: string): void {
    void this.ctx.request(DESKTOP_RELEASE_METHOD, { wsPath }).catch(() => undefined);
  }

  /** The open observer goes: its socket closes, an unused ticket is given back, its reader ends. */
  close(): void {
    this.turn += 1;
    const socket = this.socket;
    this.socket = null;
    if (socket) {
      socket.onopen = socket.onmessage = socket.onclose = null;
      // Kept until the socket is gone: `ws` emits an error for a socket closed while it connects,
      // and an error nobody listens for would end the host.
      socket.onerror = () => {};
      try {
        socket.close(1000, "closed");
      } catch {
        // Already closed.
      }
    }
    if (this.unused) this.release(this.unused);
    this.unused = null;
    this.filter = null;
    // The sign-in under way (it holds the password) and what came before the viewer was ready.
    this.signing = null;
    this.greeting = null;
    this.swallow = 0;
    this.early = new Uint8Array(0);
    this.pending = [];
    this.pendingBytes = 0;
    this.chunks.length = 0;
    this.buffered = 0;
    this.end();
  }
}
