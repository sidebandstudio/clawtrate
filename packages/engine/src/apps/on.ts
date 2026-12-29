// Whether this build has apps. It does, unless it was packaged with `CLAWTRATE_APPS=off`: then the
// welcome says nothing of them, a client's `app.*` commands and reads are refused, and a bot has
// none of their tools and is told of none. Nothing in the record depends on it: the apps, their
// entries and their pins stay as they are. No setting of a running engine changes it.
declare const __CLAWTRATE_APPS_OFF__: string | undefined;

/** What a build without apps carries, and one with them doesn't: so the packaging can tell them apart. */
export const APPS_OFF_TEXT = "Apps are off in this version of Clawtrate.";

/** What a client's command or read of an app is answered while they are off; undefined while on. */
export const APPS_OFF: string | undefined =
  typeof __CLAWTRATE_APPS_OFF__ === "string" && __CLAWTRATE_APPS_OFF__ !== ""
    ? __CLAWTRATE_APPS_OFF__
    : undefined;

/** Whether `CLAWTRATE_APPS` asks for a build without apps. Any word but `on` or `off` stops it. */
export function appsAskedOff(asked: string | undefined): boolean {
  const word = asked?.trim() || "on";
  if (word !== "on" && word !== "off")
    throw new Error(`CLAWTRATE_APPS is neither on nor off: ${JSON.stringify(asked)}.`);
  return word === "off";
}

/** What a build carries of `CLAWTRATE_APPS`, checked. */
export const appsDefines = (asked: string | undefined): Record<string, string> => ({
  __CLAWTRATE_APPS_OFF__: JSON.stringify(appsAskedOff(asked) ? APPS_OFF_TEXT : ""),
});
