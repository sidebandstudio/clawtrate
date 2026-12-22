// Only the private Mac build reads a request from the signing worker.
// Ordinary commands must never pick up either setting from their parent.
export const PROOF_FLAG = "CLAWTRATE_MAC_COMPUTER_PROOF";
export const PROOF_ORIGIN = "CLAWTRATE_MAC_PROOF_ORIGIN";

/** Only a dedicated packaging entry receives the selected trial as an argument. */
export type ComputerTrial = Readonly<{
  kind: "desktop" | "engine-darwin";
  origin: string;
  version: string;
  team: string;
}>;

export function computerDefines(proof?: ComputerTrial) {
  return { __CLAWTRATE_MAC_COMPUTER_LINK__: JSON.stringify(!!proof) };
}

export function requireOrdinaryBuild(env: NodeJS.ProcessEnv): void {
  if (Object.hasOwn(env, PROOF_FLAG) || Object.hasOwn(env, PROOF_ORIGIN))
    throw new Error("An ordinary build cannot inherit a Mac computer use trial.");
}
