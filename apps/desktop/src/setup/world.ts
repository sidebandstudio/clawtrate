// What the look on this computer may see (docs/design/setup.md §4): the
// home folder, the fixed places of the `openclaw` program, the profiles it
// considers, the environment and working folder its programs get and the
// ports it may use. Production resolves them from the real computer, for a
// packaged app nothing automates. Every run that must be sandboxed
// (`mustSandbox`) looks only in a sandbox the host computes itself
// (`sandbox.ts`), whose answers come from the host's own stand-in: such a run
// never starts a program of OpenClaw's.

import { userInfo } from "node:os";
import { dirname, isAbsolute } from "node:path";
import type { SetupRefusal } from "@clawtrate/core";

/** The system's own program folders, the start of every program's PATH. */
const SYSTEM_PATH = ["/usr/bin", "/bin", "/usr/sbin", "/sbin"];

/** Each refusal's line in the host's log: fixed words, never a path or an error's text. */
const REFUSAL_LINES: Record<SetupRefusal, string> = {
  missing: "this run must look in a sandbox and was given none",
  file: "the sandbox's description is not in a private folder of the account's under the system's temporary root, reached without links, or has the wrong shape",
  home: "the sandbox's home and working folder must be outside the account's home",
  state:
    "the development instance's state folder, its run or its config did not pass the run's checks",
  pairing: "this sandbox's scenario does not pair",
};

export class SetupRefusedError extends Error {
  readonly reason: SetupRefusal;
  constructor(reason: SetupRefusal) {
    super(`The look on this computer refused to start: ${REFUSAL_LINES[reason]}.`);
    this.name = "SetupRefusedError";
    this.reason = reason;
  }
}

/** The variables that mark a run that must be sandboxed: present at all, an empty value too. */
export const SANDBOX_MARKERS = [
  "CLAWTRATE_E2E_RUN",
  "CLAWTRATE_AUTOMATED",
  "CLAWTRATE_SCREENSHOT",
  "CLAWTRATE_SETUP_SANDBOX",
  "VITEST",
  "CI",
] as const;

/** The switches that mark a driven app. */
export const SANDBOX_SWITCHES = [
  "remote-debugging-port",
  "remote-debugging-pipe",
  "inspect",
  "inspect-brk",
  "clawtrate-setup-sandbox",
  // A packaged launch check's own Keychain name (`keychainCheckName`).
  "clawtrate-keychain-check",
  // Chromium's in-memory stand-in for the Keychain: anything sealed under it is gone at exit.
  "use-mock-keychain",
] as const;

/**
 * Whether this run must be sandboxed: a development build, any marker
 * variable present at all, any of the switches, or a sandbox file named by
 * the environment. A packaged app started with none of these is a person's
 * and looks at the real computer.
 */
export function mustSandbox(options: {
  packaged: boolean;
  env: NodeJS.ProcessEnv;
  switches: (name: string) => boolean;
}): boolean {
  return (
    !options.packaged ||
    SANDBOX_MARKERS.some((key) => Object.hasOwn(options.env, key)) ||
    SANDBOX_SWITCHES.some((name) => options.switches(name))
  );
}

/**
 * The real home folder, from the account, never from an environment a test
 * may have changed. Null when the account can't be read: the caller refuses.
 */
export function accountHome(lookup: () => { homedir: string } = userInfo): string | null {
  try {
    const home = lookup().homedir;
    return typeof home === "string" && isAbsolute(home) ? home : null;
  } catch {
    return null;
  }
}

/** The PATH a program gets: its own folder, then the system's. */
export function programPath(program: string): string {
  return [dirname(program), ...SYSTEM_PATH].join(":");
}
