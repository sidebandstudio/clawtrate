// "Show what runs": the exact texts the app shows a person as what runs on their machine for a
// step. They are built from the same constants the package runs, never a copy.
import { isName } from "./checks.ts";
import { installArgs } from "./install.ts";
import { LOOK_COMMAND, WINDOWS_PROBE } from "./look.ts";
import { TRUE_COMMAND } from "./reach.ts";
import {
  INSTALL_SCRIPT,
  PAIR_SCRIPT,
  PHONE_PAIR_SCRIPT,
  REMOVE_SCRIPT,
  scriptCommand,
  SERVICE_INSTALL_SCRIPT,
  SERVICE_UNINSTALL_SCRIPT,
  STATUS_SCRIPT,
  TUNNEL_OFF_SCRIPT,
  TUNNEL_ON_SCRIPT,
} from "./scripts.ts";
import {
  FORWARD_HOST,
  SSH_FORWARD_OPTIONS,
  SSH_SAFE_OPTIONS,
  type Looked,
  type StepId,
} from "./transport.ts";

/**
 * The forward as a person would read it, with the options the contract gives it
 * (`SSH_SAFE_OPTIONS`, `SSH_FORWARD_OPTIONS`) and placeholders for the app's socket path and the
 * engine's port, which only the app and the box know.
 */
export const shownForward = (name: string): string =>
  [
    "ssh",
    ...SSH_SAFE_OPTIONS,
    ...SSH_FORWARD_OPTIONS,
    "-L",
    `<socket>:${FORWARD_HOST}:<port>`,
    name,
  ].join(" ");

/**
 * Each command `ssh` runs for `step` on the box named `name`, as a person would type it: `ssh`, the
 * options that refuse an unknown or changed host key (`SSH_SAFE_OPTIONS`), the name and the
 * command. The options that only keep it silent (`SSH_QUIET_OPTIONS`, `SSH_RUN_OPTIONS`) and the
 * `--` before the name are left out.
 * - `connected`: the do-nothing command that proves the sign-in, the look's script, and the second
 *   probe a box with no `sh` gets.
 * - `installing`: the install script with its arguments (the version, the address, the size, the
 *   SHA-256, the target and the home: none is secret), given the look and the package; nothing
 *   without them.
 * - `keep-running`: `service install` through the person's shell, then `tunnel on`.
 * - `connect`: `status`, the forward (`shownForward`, its socket path and port as `<socket>` and
 *   `<port>`), then the pairing command. Never a code: the command is shown, not what it answers.
 * - `phone`: the pairing command for the box's Tailscale entry (`pair --tailscale`). Never a code.
 * - `remove`: `tunnel off`, `service uninstall`, `status`, then the remove script, which also
 *   reads whether lingering is on.
 * A name that is not one shows nothing.
 */
export function shownCommands(
  step: StepId,
  name: string,
  given: { looked?: Looked; pkg?: unknown } = {},
): string[] {
  if (!isName(name)) return [];
  const ssh = ["ssh", ...SSH_SAFE_OPTIONS, name].join(" ");
  const shown = (commands: readonly string[]) => commands.map((command) => `${ssh} ${command}`);
  switch (step) {
    case "connected":
      return shown([TRUE_COMMAND, LOOK_COMMAND, WINDOWS_PROBE]);
    case "installing": {
      if (given.looked === undefined) return [];
      const args = installArgs(given.looked, given.pkg);
      return Array.isArray(args) ? shown([scriptCommand(INSTALL_SCRIPT, args)]) : [];
    }
    case "keep-running":
      return shown([
        scriptCommand(SERVICE_INSTALL_SCRIPT, []),
        scriptCommand(TUNNEL_ON_SCRIPT, []),
      ]);
    case "connect":
      return [
        ...shown([scriptCommand(STATUS_SCRIPT, [])]),
        shownForward(name),
        ...shown([scriptCommand(PAIR_SCRIPT, [])]),
      ];
    case "phone":
      return shown([scriptCommand(PHONE_PAIR_SCRIPT, [])]);
    case "remove":
      return shown([
        scriptCommand(TUNNEL_OFF_SCRIPT, []),
        scriptCommand(SERVICE_UNINSTALL_SCRIPT, []),
        scriptCommand(STATUS_SCRIPT, []),
        scriptCommand(REMOVE_SCRIPT, []),
      ]);
  }
}
