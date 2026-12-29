// Addresses the build or the engine's environment names, checked one way: https only. Kept out of
// `version.ts`, which a package built with no Node or browser types imports.
// `CLAWTRATE_ENGINE_PUSH_URL`, given to the build of the engine (`scripts/build.ts`) or of the desktop
// app with its own (`update-defines.ts` there), fixes `ENGINE_PUSH`.
declare const __CLAWTRATE_ENGINE_PUSH__: string | undefined;

/**
 * The sender that notifies a closed device, as the build was given it (`CLAWTRATE_ENGINE_PUSH_URL`,
 * checked by the build); undefined for a build given none and for a run from source. The same
 * setting in the environment of a running engine takes its place.
 */
export const ENGINE_PUSH: string | undefined =
  typeof __CLAWTRATE_ENGINE_PUSH__ === "string" && __CLAWTRATE_ENGINE_PUSH__ !== ""
    ? __CLAWTRATE_ENGINE_PUSH__
    : undefined;

/** The longest address a build or the environment may name. */
export const ADDRESS_MAX_CHARS = 2048;

/**
 * Why `value` can't be an address the build or the environment names, or undefined when it can: an
 * `https://` address of ordinary URL characters, at most `ADDRESS_MAX_CHARS` long, with a host and
 * no user, password or fragment.
 */
export function httpsAddressProblem(value: string): string | undefined {
  if (value.length > ADDRESS_MAX_CHARS) return `is longer than ${ADDRESS_MAX_CHARS} characters`;
  if (!value.startsWith("https://")) return "is not an https:// address";
  if (!/^[A-Za-z0-9\-._~%!$&'()*+,;=:@/?]+$/.test(value)) {
    return "holds a character an address does not";
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return "is not an address";
  }
  if (url.username !== "" || url.password !== "") return "names a user or a password";
  if (url.hash !== "" || value.includes("#")) return "has a fragment";
  if (url.hostname === "") return "names no host";
  return undefined;
}
