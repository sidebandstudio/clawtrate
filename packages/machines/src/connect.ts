// Connect, and connect again: the engine on the box answers, a forward is held to it, and a pairing
// code for the box itself is made for the app to redeem through that forward.
import { boxNamed } from "./box.ts";
import { answered, callOptions, isVersion, isWhole, noProgram, portOf } from "./checks.ts";
import { phoneAddressOf } from "./keep.ts";
import {
  ENGINE_KEY_SCRIPT,
  CHECKED_PAIR,
  lastJsonObject,
  PAIR_SCRIPT,
  PHONE_PAIR_SCRIPT,
  REMOVAL_STATUS_SCRIPT,
  scriptCommand,
  STATUS_SCRIPT,
  UNSETTLED,
} from "./scripts.ts";
import {
  SOCKET_PATH_LIMIT,
  type ConnectFailed,
  type ConnectResult,
  type PairCode,
  type PhoneCodeResult,
  type StopSignal,
  type Transport,
} from "./transport.ts";

export const STATUS_TIMEOUT_MS = 30_000;
export const FORWARD_TIMEOUT_MS = 30_000;
export const PAIR_TIMEOUT_MS = 30_000;
/**
 * How long `pair --tailscale --json` may take: past the engine's own waits for its status, its turn
 * on Tailscale and the code, each at most its control socket's wait (`CONTROL_WAIT_MS`).
 */
export const PHONE_CODE_TIMEOUT_MS = 3 * 60_000;
/** How long the app waits for the engine to renew its key. */
export const ENGINE_KEY_TIMEOUT_MS = 60_000;

/** An engine's id: a UUID, as its record makes one. */
export const ENGINE_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** A pairing code's id: a UUID, as the engine makes one for each code. */
export const CODE_ID_PATTERN = ENGINE_ID_PATTERN;
/** The engine's key's pin, as the engine writes it (`PIN_PATTERN` in `packages/engine`). */
export const KEY_PATTERN = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;
/** A pairing code: 20 of the engine's code letters (A to Z and 2 to 7). */
export const CODE_PATTERN = /^[A-Z2-7]{20}$/;
/** When a code ends: an ISO 8601 time as `Date` writes it. */
export const EXPIRES_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/**
 * Whether `status` on the box itself says that no engine runs there, none is starting and no update
 * goes on, whose engine may not answer yet. False for everything else, SSH that doesn't get in
 * included. `onCheck` and an abort are as in `connect`.
 */
export async function saysStopped(
  transport: Transport,
  name: string,
  options: { signal?: StopSignal; onCheck?: (link: string | null) => void } = {},
): Promise<boolean> {
  const { signal, onCheck } = options;
  const box = boxNamed(transport, name);
  if (box === null) return false;
  const status = await box.run(
    scriptCommand(STATUS_SCRIPT, []),
    callOptions(STATUS_TIMEOUT_MS, signal, onCheck),
  );
  answered(status, onCheck);
  const said = isWhole(status) && status.code !== 255 ? lastJsonObject(status.stdout) : null;
  const update = said?.lastUpdate as { result?: unknown } | null | undefined;
  return said?.running === false && said.starting !== true && update?.result !== "running";
}

/**
 * `onCheck` hears each page Tailscale SSH asks the person to verify at, and null once the call
 * that asked has come back whole, as its check was answered, before its answer is read.
 *
 * An abort, at any point, rejects with the signal's reason, as the transport's calls do; except
 * that when the forward dropped as well and that is seen first, the answer is `connect-failed` at
 * `forward`. Either way the forward is closed and no code is returned. A forward that ends before
 * `connected` is returned is never handed on, and the code made for it is dropped.
 *
 * `code: false`, for a caller that has a code: none is made. Over streams none is, until the caller
 * asks (`ConnectRoute`). For removal check the saved id before even asking for a code or a forward.
 * The removal status script also looks up a stopped engine's id in its own record.
 */
export async function connect(
  transport: Transport,
  name: string,
  options: {
    signal?: StopSignal;
    onCheck?: (link: string | null) => void;
    code?: false;
    expectedEngineId?: string;
    removing?: string | null;
  } = {},
): Promise<ConnectResult> {
  const { signal, onCheck } = options;
  const box = boxNamed(transport, name);
  if (box === null) return { state: "bad-name" };
  stopIfAborted(signal);

  const status = await box.run(
    scriptCommand(options.removing !== undefined ? REMOVAL_STATUS_SCRIPT : STATUS_SCRIPT, []),
    callOptions(STATUS_TIMEOUT_MS, signal, onCheck),
  );
  answered(status, onCheck);
  if (noProgram(status)) return { state: "not-installed" };
  if (!isWhole(status) || status.code === 255) return { state: "connect-failed", at: "status" };
  const said = lastJsonObject(status.stdout);
  const engineId = typeof said?.engineId === "string" ? said.engineId : "";
  if (options.removing !== undefined) {
    if (status.code === UNSETTLED) return { state: "installation-unverified", at: "unsettled" };
    if (status.code !== 0 || !ENGINE_ID_PATTERN.test(engineId) || engineId !== options.removing)
      return { state: "installation-unverified" };
    if (said?.running === false) return { state: "not-running", engineId };
  }
  if (said?.running !== true) return { state: "not-running" };
  const enginePort = typeof said.port === "number" ? portOf(String(said.port)) : null;
  if (enginePort === null || !ENGINE_ID_PATTERN.test(engineId)) {
    return { state: "connect-failed", at: "status" };
  }
  if (options.expectedEngineId !== undefined && engineId !== options.expectedEngineId)
    return { state: "other-installation" };
  const version = typeof said.version === "string" && isVersion(said.version) ? said.version : null;

  // The forward first: a code is made only for a connection that is there to use it.
  const forward = await box.forward(enginePort, callOptions(FORWARD_TIMEOUT_MS, signal, onCheck));
  if (forward.state !== "forwarded") return { state: "connect-failed", at: "forward" };
  onCheck?.(null);

  // Set once `ended` settles, either way: a forward that ended is never handed on.
  let dropped = false;
  const droppedNow = (): null => {
    dropped = true;
    return null;
  };
  const ended = forward.ended.then(droppedNow, droppedNow);

  const lost = { state: "connect-failed", at: "forward" } as const;
  /** `pair` on the box: its code, once every part of the answer is checked, or why there is none. */
  const makeCode = async (): Promise<(PairCode & { state: "made" }) | ConnectFailed> => {
    // Raced against the forward's end. A pairing command left running when the forward ends is
    // stopped, its code dropped and its rejection handled here.
    const pairing = stopper(signal);
    const running = box.run(
      options.removing === undefined
        ? scriptCommand(PAIR_SCRIPT, [])
        : scriptCommand(CHECKED_PAIR, [engineId, "running"]),
      callOptions(PAIR_TIMEOUT_MS, pairing.signal, onCheck),
    );
    running.catch(() => {});
    const pair = await Promise.race([running, ended]).finally(pairing.release);
    if (pair !== null) answered(pair, onCheck);
    if (pair === null || dropped) {
      pairing.stop(new Error("The forward ended."));
      return lost;
    }
    const paired = isWhole(pair) && pair.code === 0 ? lastJsonObject(pair.stdout) : null;
    const code = typeof paired?.code === "string" ? paired.code : "";
    const expiresAt = typeof paired?.expiresAt === "string" ? paired.expiresAt : "";
    // The engine that made the code must be the one the forward leads to: the one `status` said.
    const pairPort = typeof paired?.port === "number" ? portOf(String(paired.port)) : null;
    const pairEngine = typeof paired?.engineId === "string" ? paired.engineId : "";
    const key = typeof paired?.key === "string" ? paired.key : "";
    if (
      !CODE_PATTERN.test(code) ||
      !EXPIRES_PATTERN.test(expiresAt) ||
      (paired?.key !== undefined && !KEY_PATTERN.test(key)) ||
      pairPort !== enginePort ||
      !ENGINE_ID_PATTERN.test(pairEngine) ||
      pairEngine !== engineId
    ) {
      return { state: "connect-failed", at: "pair" };
    }
    stopIfAborted(signal);
    return { state: "made", code, expiresAt, ...(key !== "" && { key }) };
  };

  // Every way out but `connected` closes the forward, a rejection or an abort included.
  let handed = false;
  try {
    stopIfAborted(signal);
    const { socketPath, dial } = forward;
    if (socketPath !== null && !isSocketPath(socketPath)) return lost;
    // `ended`'s handler has its turn first: a forward that had already ended gets no code made.
    await null;
    if (dropped) return lost;
    const connected = {
      state: "connected",
      enginePort,
      ended: forward.ended,
      close: () => forward.close(),
      engineId,
      version,
    } as const;
    if (socketPath === null) {
      stopIfAborted(signal);
      handed = true;
      return { ...connected, socketPath, dial, pair: makeCode };
    }
    if (options.code === false) {
      stopIfAborted(signal);
      handed = true;
      return { ...connected, socketPath, code: "", expiresAt: "" };
    }
    const made = await makeCode();
    if (made.state !== "made") return made;
    if (dropped) return lost;
    handed = true;
    const { state: _, ...code } = made;
    return { ...connected, socketPath, ...code };
  } finally {
    if (!handed) await forward.close();
  }
}

/**
 * Has the engine on the box make a new key, where the one devices check is gone or can't be read.
 * True once its program said it has one. False says only that nothing here heard so: when `ssh` was
 * cut off, the key may have been made all the same. `onCheck` and an abort are as in `connect`.
 */
export async function makeEngineKey(
  transport: Transport,
  name: string,
  engineId: string,
  options: { signal?: StopSignal; onCheck?: (link: string | null) => void } = {},
): Promise<boolean> {
  const { signal, onCheck } = options;
  const box = boxNamed(transport, name);
  if (box === null || !ENGINE_ID_PATTERN.test(engineId)) return false;
  stopIfAborted(signal);
  const answer = await box.run(
    scriptCommand(ENGINE_KEY_SCRIPT, [engineId]),
    callOptions(ENGINE_KEY_TIMEOUT_MS, signal, onCheck),
  );
  answered(answer, onCheck);
  stopIfAborted(signal);
  return isWhole(answer) && answer.code === 0;
}

/** The engine's own HTTPS port, which a host it gives without a port is served on. */
const HTTPS_PORT = 443;

/**
 * A pairing code for a phone, made by the engine on the box for the address its own Tailscale
 * entry serves it at (`pair --tailscale --json`: the entry `keepRunning` turned on, never a host
 * kept from an earlier `pair --host`). The engine's refusals, as `pair --json` prints them
 * (`{ refused }`, exit 1), read here: `tunnel` (Tailscale is not there, not signed in, too slow or
 * refused the entry) and `no-address` (no host) are `no-phone`, as is a code for no host
 * (`host: null`); `no-engine` is `not-running`; `key-gone` and `key-unreadable` are `no-key`, and
 * `mark-unconfirmable` and `mark-not-administrator` are `no-mark`, each with `why`. Every other word (`busy`, `root`, `platform`,
 * `settings`, `failed` and the rest) is `phone-code-failed` at `pair`. The host the engine
 * gives is `<name>` or `<name>:<port>`, as its tunnel writes it: 443 when no port is given.
 * The code is returned in `made` alone; the caller shows it and keeps it nowhere. `made` carries
 * the code's `codeId` when the engine gave one that is a UUID, which the engine's `device.paired`
 * names when the code is redeemed; an older engine gives none, and the code is still made. An
 * abort rejects with the signal's reason, and no code is returned.
 */
export async function phoneCode(
  transport: Transport,
  name: string,
  options: { signal?: StopSignal } = {},
): Promise<PhoneCodeResult> {
  const { signal } = options;
  const box = boxNamed(transport, name);
  if (box === null) return { state: "bad-name" };
  stopIfAborted(signal);
  const answer = await box.run(
    scriptCommand(PHONE_PAIR_SCRIPT, []),
    callOptions(PHONE_CODE_TIMEOUT_MS, signal),
  );
  stopIfAborted(signal);
  if (noProgram(answer)) return { state: "not-installed" };
  if (!isWhole(answer) || answer.code === 255) return { state: "phone-code-failed", at: "status" };
  const said = lastJsonObject(answer.stdout);
  if (answer.code !== 0) {
    if (said?.refused === "no-engine") return { state: "not-running" };
    if (said?.refused === "tunnel" || said?.refused === "no-address") return { state: "no-phone" };
    if (said?.refused === "key-gone") return { state: "no-key", why: "gone" };
    if (said?.refused === "key-unreadable") return { state: "no-key", why: "unreadable" };
    if (said?.refused === "mark-unconfirmable") return { state: "no-mark", why: "unconfirmable" };
    if (said?.refused === "mark-not-administrator")
      return { state: "no-mark", why: "not-administrator" };
    return { state: "phone-code-failed", at: "pair" };
  }
  if (said?.host === null) return { state: "no-phone" };
  const code = typeof said?.code === "string" ? said.code : "";
  const expiresAt = typeof said?.expiresAt === "string" ? said.expiresAt : "";
  const phone = typeof said?.host === "string" ? phoneOfHost(said.host) : null;
  if (!CODE_PATTERN.test(code) || !EXPIRES_PATTERN.test(expiresAt) || phone === null) {
    return { state: "phone-code-failed", at: "pair" };
  }
  const codeId = typeof said?.codeId === "string" ? said.codeId : "";
  if (said?.codeId !== undefined && !CODE_ID_PATTERN.test(codeId)) {
    return { state: "phone-code-failed", at: "pair" };
  }
  const key = typeof said?.key === "string" ? said.key : "";
  if (said?.key !== undefined && !KEY_PATTERN.test(key)) {
    return { state: "phone-code-failed", at: "pair" };
  }
  return {
    state: "made",
    code,
    expiresAt,
    phone,
    ...(codeId !== "" && { codeId }),
    ...(key !== "" && { key }),
    ...(said?.waitsForMark === true && { waitsForMark: true }),
  };
}

/** `<name>` or `<name>:<port>`, as the engine's tunnel writes its host, checked by `phoneAddressOf`. */
function phoneOfHost(host: string): ReturnType<typeof phoneAddressOf> {
  const at = host.lastIndexOf(":");
  if (at === -1) return phoneAddressOf(host, HTTPS_PORT);
  return phoneAddressOf(host.slice(0, at), portOf(host.slice(at + 1)));
}

/**
 * A socket path the transport may hand back: absolute, printable ASCII only (so its length is its
 * bytes), at most `SOCKET_PATH_LIMIT`, with no `.`, `..` or empty part, no trailing `/` and no `:`
 * (which separates the parts of `ssh`'s `-L` argument).
 */
export function isSocketPath(path: unknown): path is string {
  return (
    typeof path === "string" &&
    path.startsWith("/") &&
    path.length <= SOCKET_PATH_LIMIT &&
    [...path].every((character) => character >= " " && character <= "~" && character !== ":") &&
    path
      .slice(1)
      .split("/")
      .every((part) => part !== "" && part !== "." && part !== "..")
  );
}

/**
 * A signal that stops when `outer` does or on `stop`, for a call that may be left running;
 * `release` stops following `outer`.
 */
function stopper(outer: StopSignal | undefined) {
  const listeners = new Set<() => void>();
  const signal = {
    aborted: false,
    reason: undefined as unknown,
    addEventListener: (_: "abort", listener: () => void) => void listeners.add(listener),
    removeEventListener: (_: "abort", listener: () => void) => void listeners.delete(listener),
  };
  const stop = (reason: unknown) => {
    if (signal.aborted) return;
    signal.aborted = true;
    signal.reason = reason;
    for (const listener of [...listeners]) listener();
    listeners.clear();
  };
  const followed = () => stop(outer?.reason);
  outer?.addEventListener("abort", followed, { once: true });
  if (outer?.aborted) followed();
  return {
    signal: signal as StopSignal,
    stop,
    release: () => outer?.removeEventListener("abort", followed),
  };
}

/** Rejects as an aborted transport call does, with the signal's reason, when it has aborted. */
function stopIfAborted(signal: StopSignal | undefined): void {
  if (signal?.aborted !== true) return;
  throw signal.reason ?? new Error("The call was aborted.");
}
