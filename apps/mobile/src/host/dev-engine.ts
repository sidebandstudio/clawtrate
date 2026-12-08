// An engine the Simulator checks run the app on, instead of a gateway. Only in the iOS Simulator,
// as the app itself reports it, and only from the environment `simctl launch` gives the app
// (`SIMCTL_CHILD_CLAWTRATE_ENGINE_URL`, `SIMCTL_CHILD_CLAWTRATE_ENGINE_CREDENTIAL`): never from
// launch arguments or saved settings. Without both, the app runs on a gateway as always.

export type DevEngineHint = { url: string; credential: string };

/** What the app's native side says about where it runs (modules/clawtrate-fetch). */
export type SimulatorCheck = {
  isSimulator(): boolean;
  simulatorEnvironment(name: string): string | null | undefined;
};

export const DEV_ENGINE_URL = "CLAWTRATE_ENGINE_URL";
export const DEV_ENGINE_CREDENTIAL = "CLAWTRATE_ENGINE_CREDENTIAL";

/** A test engine listens on loopback only. */
const LOOPBACK_URL = /^ws:\/\/127\.0\.0\.1:\d{1,5}\/ws$/;

/** The engine the Simulator's environment names, when the app runs there and both are well formed. */
export function devEngineHint(device: SimulatorCheck): DevEngineHint | null {
  if (!device.isSimulator()) return null;
  const url = device.simulatorEnvironment(DEV_ENGINE_URL);
  const credential = device.simulatorEnvironment(DEV_ENGINE_CREDENTIAL);
  if (typeof url !== "string" || !LOOPBACK_URL.test(url)) return null;
  if (typeof credential !== "string" || credential === "") return null;
  return { url, credential };
}
