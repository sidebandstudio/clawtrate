// Connect, and connect again: the engine on the box answers, a forward is held to it, and a pairing
// code for the box itself is made for the app to redeem through that forward.
import { boxNamed } from "./box.ts";
import { callOptions, isVersion, isWhole, portOf } from "./checks.ts";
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

export async function connect(
  transport: Transport,
  name: string,
  options: { signal?: StopSignal } = {},
): Promise<ConnectResult> {
  const { signal } = options;
  const box = boxNamed(transport, name);
  if (box === null) return { state: "bad-name" };

  const status = await box.run(
    scriptCommand(STATUS_SCRIPT, []),
    callOptions(STATUS_TIMEOUT_MS, signal),
  );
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

  // Every way out but `connected` closes the forward, a rejection or an abort included.
  let handed = false;
  try {
    if (!isSocketPath(forward.socketPath)) return { state: "connect-failed", at: "forward" };
    const pair = await box.run(
      scriptCommand(PAIR_SCRIPT, []),
      callOptions(PAIR_TIMEOUT_MS, signal),
    );
    const paired = isWhole(pair) && pair.code === 0 ? lastJsonObject(pair.stdout) : null;
    const code = typeof paired?.code === "string" ? paired.code : "";
    const expiresAt = typeof paired?.expiresAt === "string" ? paired.expiresAt : "";
    if (!CODE_PATTERN.test(code) || !EXPIRES_PATTERN.test(expiresAt)) {
      return { state: "connect-failed", at: "pair" };
    }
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
 * bytes), at most `SOCKET_PATH_LIMIT`.
 */
export function isSocketPath(path: unknown): path is string {
  return (
    typeof path === "string" &&
    path.startsWith("/") &&
    path.length <= SOCKET_PATH_LIMIT &&
    [...path].every((character) => character >= " " && character <= "~")
  );
}
