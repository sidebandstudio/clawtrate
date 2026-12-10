// "Show what runs": the exact texts the app shows a person as what runs on their machine for a
// step. They are built from the same constants the package runs, never a copy.
import { isName } from "./checks.ts";
import { LOOK_COMMAND, WINDOWS_PROBE } from "./look.ts";
import { TRUE_COMMAND } from "./reach.ts";
import { SSH_SAFE_OPTIONS, type StepId } from "./transport.ts";

/**
 * Each command `ssh` runs for `step` on the box named `name`, as a person would type it: `ssh`, the
 * options that refuse an unknown or changed host key (`SSH_SAFE_OPTIONS`), the name and the
 * command. The options that only keep it silent (`SSH_QUIET_OPTIONS`) and the `--` before the name
 * are left out. For `connected`: the do-nothing command that proves the sign-in, the look's script,
 * and the second probe a box with no `sh` gets. The steps not built yet show nothing; nor does a
 * name that is not one.
 */
export function shownCommands(step: StepId, name: string): string[] {
  if (!isName(name)) return [];
  const ssh = ["ssh", ...SSH_SAFE_OPTIONS, name].join(" ");
  switch (step) {
    case "connected":
      return [TRUE_COMMAND, LOOK_COMMAND, WINDOWS_PROBE].map((command) => `${ssh} ${command}`);
    case "installing":
    case "keep-running":
    case "connect":
      return [];
  }
}
