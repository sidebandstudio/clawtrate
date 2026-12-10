// Keep running: the engine as the person's own service on the box, started through their login
// shell, then its own entry on Tailscale for the phone.
import { boxNamed, type Box } from "./box.ts";
import { callOptions, HOST_PATTERN, isWhole, portOf } from "./checks.ts";
import { lookUsable } from "./install.ts";
import {
  lastJsonObject,
  scriptCommand,
  SERVICE_INSTALL_SCRIPT,
  TUNNEL_ON_SCRIPT,
} from "./scripts.ts";
import type {
  KeepRunningResult,
  Looked,
  PhoneAddress,
  StopSignal,
  Transport,
} from "./transport.ts";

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
): Promise<
  Exclude<KeepRunningResult, { state: "running" }> | { state: "running"; lingering: "off" | null }
> {
  const answer = await box.run(
    scriptCommand(SERVICE_INSTALL_SCRIPT, []),
    callOptions(SERVICE_TIMEOUT_MS, signal),
  );
  if (!isWhole(answer) || answer.code === 255)
    return { state: "keep-running-failed", at: "no-answer" };
  const said = lastJsonObject(answer.stdout);
  if (said === null) return { state: "keep-running-failed", at: "no-answer" };
  if (said.refused === "no-session" || said.refused === "root") return { state: said.refused };
  if (said.refused !== undefined || said.installed !== true) {
    return { state: "keep-running-failed", at: "service" };
  }
  if (said.running !== true) return { state: "keep-running-failed", at: "not-running" };
  const lingering = looked.system === "linux" && said.lingering === "off" ? "off" : null;
  return { state: "running", lingering };
}

export async function keepRunning(
  transport: Transport,
  name: string,
  looked: Looked,
  options: { signal?: StopSignal } = {},
): Promise<KeepRunningResult> {
  const box = boxNamed(transport, name);
  if (box === null) return { state: "bad-name" };
  if (!lookUsable(looked)) return { state: "keep-running-failed", at: "look" };
  const service = await serviceInstall(box, looked, options.signal);
  if (service.state !== "running") return service;
  const phone = await tunnelOn(box, options.signal);
  return {
    state: "running",
    lingering: service.lingering,
    lingerCommand: service.lingering === "off" ? lingerCommandFor(looked.user) : null,
    phone,
  };
}

/** `tunnel on --json`: Tailscale's host and port for the engine, each checked, or null. */
async function tunnelOn(box: Box, signal: StopSignal | undefined): Promise<PhoneAddress | null> {
  const answer = await box.run(
    scriptCommand(TUNNEL_ON_SCRIPT, []),
    callOptions(TUNNEL_TIMEOUT_MS, signal),
  );
  if (!isWhole(answer) || answer.code !== 0) return null;
  const said = lastJsonObject(answer.stdout);
  if (said?.on !== true || typeof said.host !== "string" || !HOST_PATTERN.test(said.host))
    return null;
  const port = typeof said.port === "number" ? portOf(String(said.port)) : null;
  return port === null ? null : { host: said.host, port };
}
