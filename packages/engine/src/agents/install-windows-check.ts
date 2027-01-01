// What the installs on Windows ask Windows PowerShell, and the lines of its own text for that. Those
// have single quotes only, as a double one would be cut up on its way through a command line.
import { isFull } from "../record-copy.ts";
import type { WindowsAttempt } from "./install-windows.ts";
import type { AwayChild } from "./setup.ts";

/** How a PowerShell is started with a text of its own after these. */
export const POWERSHELL_ARGS = ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command"] as const;

/**
 * Starts PowerShell with `code`, in the install's folder: the first line it says within `ms`, and
 * none when Windows won't start it.
 */
export async function ask(at: WindowsAttempt, code: string, ms: number) {
  const until = at.now() + ms;
  const launch = {
    command: at.windows.powershell,
    args: [...POWERSHELL_ARGS, code],
  };
  let program: AwayChild;
  try {
    program = at.talk(launch, (line) => line.trim() || undefined);
  } catch (error) {
    if (isFull(error) || at.over.aborted) throw error;
    return {};
  }
  let cancel = (): void => {};
  // Settled before the program is told to end: what it says after that counts for nothing.
  const over = new Promise<undefined>((resolve) => {
    const end = (): void => resolve(undefined);
    at.over.addEventListener("abort", end, { once: true });
    cancel = at.after(ms, () => {
      end();
      void program.end().catch(() => {});
    });
  });
  const said = await Promise.race([over, program.address]);
  cancel();
  // Its time counts by the clock too, as the timer can come late.
  return { said: at.now() < until ? said : undefined, program };
}

/** How long the first question may take: PowerShell's first start for a person can be half a minute. */
export const MAY_INSTALL_MS = 2 * 60_000;

/**
 * Asked before anything is downloaded. An installer isn't given an administrator's rights. And a
 * policy that limits PowerShell's language leaves it nothing to check one with.
 */
const MAY_INSTALL = [
  "$ErrorActionPreference='Stop'",
  "if ($ExecutionContext.SessionState.LanguageMode -ne 'FullLanguage') {'limited'; exit}",
  "$me=[Security.Principal.WindowsIdentity]::GetCurrent()",
  "if ([Security.Principal.WindowsPrincipal]::new($me).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {'administrator'; exit}",
  "$null=Get-Command Get-AuthenticodeSignature",
  "'can'",
].join("\n");

/** Why no agent can be installed here as it is; undefined when one can. */
export async function whyNot(at: WindowsAttempt) {
  const { said } = await ask(at, MAY_INSTALL, MAY_INSTALL_MS);
  if (said === "can") return undefined;
  if (said === "administrator") return "as-administrator";
  return said === "limited" ? "blocked-by-policy" : "could-not-check";
}
