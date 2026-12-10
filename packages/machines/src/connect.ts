// Connect, and connect again: the engine on the box answers, a forward is held to it, and a pairing
// code for the box itself is made for the app to redeem through that forward.
import { boxNamed } from "./box.ts";
import { callOptions, isVersion, isWhole, noProgram, portOf } from "./checks.ts";
import { lastJsonObject, PAIR_SCRIPT, scriptCommand, STATUS_SCRIPT } from "./scripts.ts";
import {
  SOCKET_PATH_LIMIT,
  type ConnectResult,
  type StopSignal,
  type Transport,
} from "./transport.ts";

export const STATUS_TIMEOUT_MS = 30_000;
export const FORWARD_TIMEOUT_MS = 30_000;
export const PAIR_TIMEOUT_MS = 30_000;

/** An engine's id: a UUID, as its record makes one. */
export const ENGINE_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** A pairing code: 20 of the engine's code letters (A to Z and 2 to 7). */
export const CODE_PATTERN = /^[A-Z2-7]{20}$/;
/** When a code ends: an ISO 8601 time as `Date` writes it. */
export const EXPIRES_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/**
 * An abort, at any point, rejects with the signal's reason, as the transport's calls do; except
 * that when the forward dropped as well and that is seen first, the answer is `connect-failed` at
 * `forward`. Either way the forward is closed and no code is returned. A forward that ends before
 * `connected` is returned is never handed on, and the code made for it is dropped.
 */
export async function connect(
  transport: Transport,
  name: string,
  options: { signal?: StopSignal } = {},
): Promise<ConnectResult> {
  const { signal } = options;
  const box = boxNamed(transport, name);
  if (box === null) return { state: "bad-name" };
  stopIfAborted(signal);

  const status = await box.run(
    scriptCommand(STATUS_SCRIPT, []),
    callOptions(STATUS_TIMEOUT_MS, signal),
  );
  if (noProgram(status)) return { state: "not-installed" };
  if (!isWhole(status) || status.code === 255) return { state: "connect-failed", at: "status" };
  const said = lastJsonObject(status.stdout);
  if (said === null) return { state: "not-running" };
  if (said.running !== true) return { state: "not-running" };
  const enginePort = typeof said.port === "number" ? portOf(String(said.port)) : null;
  const engineId = typeof said.engineId === "string" ? said.engineId : "";
  if (enginePort === null || !ENGINE_ID_PATTERN.test(engineId)) {
    return { state: "connect-failed", at: "status" };
  }
  const version = typeof said.version === "string" && isVersion(said.version) ? said.version : null;

  // The forward first: a code is made only for a connection that is there to use it.
  const forward = await box.forward(enginePort, callOptions(FORWARD_TIMEOUT_MS, signal));
  if (forward.state !== "forwarded") return { state: "connect-failed", at: "forward" };

  // Set once `ended` settles, either way: a forward that ended is never handed on.
  let dropped = false;
  const droppedNow = (): null => {
    dropped = true;
    return null;
  };
  const ended = forward.ended.then(droppedNow, droppedNow);

  // Every way out but `connected` closes the forward, a rejection or an abort included.
  let handed = false;
  try {
    stopIfAborted(signal);
    if (!isSocketPath(forward.socketPath)) return { state: "connect-failed", at: "forward" };
    // `ended`'s handler has its turn first: a forward that had already ended gets no code made.
    await null;
    if (dropped) return { state: "connect-failed", at: "forward" };
    // Raced against the forward's end. A pairing command left running when the forward ends is
    // still handled by the race, and its code is dropped.
    const pair = await Promise.race([
      box.run(scriptCommand(PAIR_SCRIPT, []), callOptions(PAIR_TIMEOUT_MS, signal)),
      ended,
    ]);
    if (pair === null || dropped) return { state: "connect-failed", at: "forward" };
    const paired = isWhole(pair) && pair.code === 0 ? lastJsonObject(pair.stdout) : null;
    const code = typeof paired?.code === "string" ? paired.code : "";
    const expiresAt = typeof paired?.expiresAt === "string" ? paired.expiresAt : "";
    // The engine that made the code must be the one the forward leads to: the one `status` said.
    const pairPort = typeof paired?.port === "number" ? portOf(String(paired.port)) : null;
    const pairEngine = typeof paired?.engineId === "string" ? paired.engineId : "";
    if (
      !CODE_PATTERN.test(code) ||
      !EXPIRES_PATTERN.test(expiresAt) ||
      pairPort !== enginePort ||
      !ENGINE_ID_PATTERN.test(pairEngine) ||
      pairEngine !== engineId
    ) {
      return { state: "connect-failed", at: "pair" };
    }
    stopIfAborted(signal);
    // Nothing above waits after the race, so `dropped` is as it was read there.
    handed = true;
    return {
      state: "connected",
      socketPath: forward.socketPath,
      enginePort,
      ended: forward.ended,
      close: () => forward.close(),
      code,
      expiresAt,
      engineId,
      version,
    };
  } finally {
    if (!handed) await forward.close();
  }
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

/** Rejects as an aborted transport call does, with the signal's reason, when it has aborted. */
function stopIfAborted(signal: StopSignal | undefined): void {
  if (signal?.aborted !== true) return;
  throw signal.reason ?? new Error("The call was aborted.");
}
