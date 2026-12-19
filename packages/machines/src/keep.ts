// Keep running: the engine as the person's own service on the box, started through their login
// shell, then its own entry on Tailscale for the phone.
import { boxNamed, type Box } from "./box.ts";
import { answered, callOptions, isWhole, noProgram, portOf } from "./checks.ts";
import { lookUsable } from "./install.ts";
import {
  lastJsonObject,
  scriptCommand,
  SERVICE_INSTALL_SCRIPT,
  TUNNEL_ON_SCRIPT,
} from "./scripts.ts";
import type {
  KeepRunningResult,
  Lingering,
  Looked,
  PhoneAddress,
  StopSignal,
  Transport,
} from "./transport.ts";

/** A host label: a lower-case letter or digit at each end, letters, digits and `-` between; at most 63. */
const LABEL = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";

/**
 * The phone's host: a Tailscale name, the machine's label and the tailnet's, then `ts.net`, all
 * lower case. Never an address, `localhost` or another domain.
 */
export const PHONE_HOST_PATTERN = new RegExp(`^${LABEL}\\.${LABEL}\\.ts\\.net$`);

/** The ports the engine's tunnel serves it on (`TUNNEL_PORTS` in the engine's `tunnel/tunnel.ts`). */
export const PHONE_PORTS: readonly number[] = [443, 8443, 10_000];

/** How long `service install` may take: it starts the service and waits for it. */
export const SERVICE_TIMEOUT_MS = 2 * 60_000;
/** How long `tunnel on` may take: Tailscale is asked and its answer waited for. */
export const TUNNEL_TIMEOUT_MS = 60_000;

/** The line an administrator runs on the box to keep the service running after a logout. */
export const lingerCommandFor = (user: string): string => `sudo loginctl enable-linger ${user}`;

/** `service install`, read: what `keepRunning` and `update` share. */
export async function serviceInstall(
  box: Box,
  looked: Looked,
  signal: StopSignal | undefined,
  onCheck?: (link: string | null) => void,
): Promise<
  | Exclude<KeepRunningResult, { state: "running" }>
  | { state: "running"; lingering: Lingering | null }
> {
  const answer = await box.run(
    scriptCommand(SERVICE_INSTALL_SCRIPT, []),
    callOptions(SERVICE_TIMEOUT_MS, signal, onCheck),
  );
  answered(answer, onCheck);
  if (noProgram(answer)) return { state: "not-installed" };
  if (!isWhole(answer) || answer.code === 255)
    return { state: "keep-running-failed", at: "no-answer" };
  const said = lastJsonObject(answer.stdout);
  if (said === null) return { state: "keep-running-failed", at: "no-answer" };
  if (said.refused === "no-session" || said.refused === "root") return { state: said.refused };
  const port = typeof said.port === "number" ? portOf(String(said.port)) : null;
  if (said.refused === "port-in-use" && port !== null) return { state: "port-in-use", port };
  if (said.refused !== undefined || said.installed !== true) {
    return { state: "keep-running-failed", at: "service" };
  }
  if (said.running !== true) return { state: "keep-running-failed", at: "not-running" };
  // A Mac has no lingering; on Linux, only the engine's own "on" or "off" is taken as said.
  const lingering =
    looked.system !== "linux"
      ? null
      : said.lingering === "on" || said.lingering === "off"
        ? said.lingering
        : "unknown";
  return { state: "running", lingering };
}

export async function keepRunning(
  transport: Transport<unknown>,
  name: string,
  looked: Looked,
  options: { signal?: StopSignal; onCheck?: (link: string | null) => void } = {},
): Promise<KeepRunningResult> {
  const box = boxNamed(transport, name);
  if (box === null) return { state: "bad-name" };
  if (!lookUsable(looked)) return { state: "keep-running-failed", at: "look" };
  const service = await serviceInstall(box, looked, options.signal, options.onCheck);
  if (service.state !== "running") return service;
  const phone = await tunnelOn(box, options.signal, options.onCheck);
  return {
    state: "running",
    lingering: service.lingering,
    lingerCommand:
      service.lingering === "off" || service.lingering === "unknown"
        ? lingerCommandFor(looked.user)
        : null,
    phone,
  };
}

/** `tunnel on --json`: Tailscale's host and port for the engine, each checked, or null. */
async function tunnelOn(
  box: Box,
  signal: StopSignal | undefined,
  onCheck?: (link: string | null) => void,
): Promise<PhoneAddress | null> {
  const answer = await box.run(
    scriptCommand(TUNNEL_ON_SCRIPT, []),
    callOptions(TUNNEL_TIMEOUT_MS, signal, onCheck),
  );
  answered(answer, onCheck);
  if (!isWhole(answer) || answer.code !== 0) return null;
  const said = lastJsonObject(answer.stdout);
  if (said?.on !== true) return null;
  return phoneAddressOf(said.host, said.port);
}

/**
 * The phone's address from what an engine said, or null: a host that passes `PHONE_HOST_PATTERN`
 * and a port in `PHONE_PORTS`. What `keepRunning`'s `phone` and `phoneCode` both check.
 */
export function phoneAddressOf(host: unknown, port: unknown): PhoneAddress | null {
  if (typeof host !== "string" || typeof port !== "number") return null;
  if (!PHONE_HOST_PATTERN.test(host) || !PHONE_PORTS.includes(port)) return null;
  return { host, port };
}
