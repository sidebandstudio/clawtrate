// An engine the Simulator checks run the app on, named as they name a development gateway
// (`dev-gateway.ts`): launch arguments (`-ClawtrateDevEngineURL ws://127.0.0.1:<port>/ws`,
// `-ClawtrateDevEngineCredential <secret>`), which iOS keeps in the app's user defaults for that
// launch only. Without both, the app runs on a gateway as always.

export type DevEngineHint = { url: string; credential: string };

export const DEV_ENGINE_URL_ARG = "ClawtrateDevEngineURL";
export const DEV_ENGINE_CREDENTIAL_ARG = "ClawtrateDevEngineCredential";

/** A test engine listens on loopback only. */
const LOOPBACK_URL = /^ws:\/\/127\.0\.0\.1:\d{1,5}\/ws$/;

/** The engine named by the launch arguments, when both are well formed. */
export function devEngineHint(read: (key: string) => unknown): DevEngineHint | null {
  const url = read(DEV_ENGINE_URL_ARG);
  const credential = read(DEV_ENGINE_CREDENTIAL_ARG);
  if (typeof url !== "string" || !LOOPBACK_URL.test(url)) return null;
  if (typeof credential !== "string" || credential === "") return null;
  return { url, credential };
}
