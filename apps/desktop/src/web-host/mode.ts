// Which runtime the web preview host serves: the engine, unless a gateway is asked for.

export type HostModeFlags = {
  gateway?: boolean;
  engine?: boolean;
  "dev-gateway"?: boolean;
  "no-access-token"?: boolean;
  "read-only"?: boolean;
  "setup-look"?: boolean;
  private?: boolean;
  "data-dir"?: string;
};

/**
 * The engine by default. A gateway only on `--gateway` or a flag that only a gateway takes.
 * `--engine` (or CLAWTRATE_ENGINE=1) asks for the default, and refuses a gateway's flags.
 */
export function hostMode(
  flags: HostModeFlags,
  env: Record<string, string | undefined>,
): "engine" | "gateway" {
  const gatewayOnly = (
    ["dev-gateway", "no-access-token", "read-only", "setup-look", "private", "data-dir"] as const
  )
    .filter((flag) => flags[flag] !== undefined && flags[flag] !== false)
    .map((flag) => `--${flag}`);
  if (flags.gateway) gatewayOnly.unshift("--gateway");
  const engineAsked = flags.engine === true || env.CLAWTRATE_ENGINE === "1";
  if (engineAsked && gatewayOnly.length > 0)
    throw new Error(`${gatewayOnly.join(", ")} cannot be used with the engine.`);
  return gatewayOnly.length > 0 ? "gateway" : "engine";
}
