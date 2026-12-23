// Development instances: a name that keeps one development engine's home, its run records and its
// sandboxes apart from another's in the same checkout. It imports nothing, so the desktop
// host, the web host and the checks validate names with the same rules.

/** Lowercase letters, digits and inner hyphens, 1 to 24 characters. */
const INSTANCE_NAME_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,22}[a-z0-9])?$/;
const INSTANCE_ENV = "CLAWTRATE_DEV_INSTANCE";

export class InstanceNameError extends Error {
  constructor(raw: unknown, why: string) {
    super(
      `refusing instance name ${JSON.stringify(raw)}: ${why}. ` +
        "Use 1 to 24 lowercase letters, digits and inner hyphens.",
    );
    this.name = "InstanceNameError";
  }
}

/** The name, or throws. Called before any path is built from it. */
export function validateInstanceName(raw: unknown): string {
  if (typeof raw !== "string") throw new InstanceNameError(raw, "not a string");
  if (!INSTANCE_NAME_PATTERN.test(raw)) throw new InstanceNameError(raw, "invalid characters");
  return raw;
}

/**
 * The instance a command addresses: `--instance` or CLAWTRATE_DEV_INSTANCE,
 * otherwise the default instance (null). Both set to different names is an error.
 */
export function selectInstance(flag: string | undefined, env: NodeJS.ProcessEnv): string | null {
  const fromEnv = env[INSTANCE_ENV] === "" ? undefined : env[INSTANCE_ENV];
  if (flag !== undefined && fromEnv !== undefined && flag !== fromEnv) {
    throw new Error(
      `--instance ${JSON.stringify(flag)} and ${INSTANCE_ENV}=${JSON.stringify(fromEnv)} disagree`,
    );
  }
  const raw = flag ?? fromEnv;
  return raw === undefined ? null : validateInstanceName(raw);
}
