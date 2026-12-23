// Only the private Mac build reads a request from the signing worker.
// Ordinary commands must never pick up either setting from their parent.
export const PROOF_FLAG = "CLAWTRATE_MAC_COMPUTER_PROOF";
export const PROOF_ORIGIN = "CLAWTRATE_MAC_PROOF_ORIGIN";
/** Reserved for a dedicated Windows computer use trial build. No build reads it yet. */
export const WINDOWS_TRIAL = "CLAWTRATE_WINDOWS_COMPUTER_TRIAL";

/** Only a dedicated packaging entry receives the selected trial as an argument. */
export type ComputerTrial = Readonly<{
  kind: "desktop" | "engine-darwin";
  origin: string;
  version: string;
  team: string;
}>;

/** A bundle signed for `team` can connect the engine to the installed app. Without one, neither end
 * could check the other. */
export function computerDefines(team: string | null | undefined) {
  return { __CLAWTRATE_MAC_COMPUTER_LINK__: JSON.stringify(!!team) };
}

export function requireOrdinaryBuild(env: NodeJS.ProcessEnv): void {
  if (Object.hasOwn(env, PROOF_FLAG) || Object.hasOwn(env, PROOF_ORIGIN))
    throw new Error("An ordinary build cannot inherit a Mac computer use trial.");
  if (Object.hasOwn(env, WINDOWS_TRIAL))
    throw new Error("An ordinary build cannot inherit a Windows computer use trial.");
}
