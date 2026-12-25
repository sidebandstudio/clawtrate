// Whether a Linux computer has a key store a program can keep its sign-in in: the desktop's own
// service for it, by its name on the person's message bus, running or started when it is asked for.
// Only the list of names is read; no key store is opened.

import { constants } from "node:fs";
import { access } from "node:fs/promises";
import type { LookInput } from "../adapter.ts";
import { runProgram, withDeadline, type StartProgram } from "../name.ts";

/** systemd's own tool, by its full path. */
const BUSCTL = "/usr/bin/busctl";
const KEY_STORE = "org.freedesktop.secrets";
const LIST_DEADLINE_MS = 5_000;

/**
 * True only when it is known that there is none: the names on the bus don't have it, or the person's
 * programs have no such bus. False on any other system, and where it can't be told.
 */
export async function lacksKeyStore(
  start: StartProgram,
  input: LookInput,
  platform: NodeJS.Platform,
  tool = BUSCTL,
): Promise<boolean> {
  if (platform !== "linux") return false;
  try {
    await access(tool, constants.X_OK);
    const call = {
      command: tool,
      args: ["--user", "--no-pager", "--no-legend", "list"],
      cwd: input.cwd,
      env: input.env,
      stdin: "",
    };
    const limits = { deadlineMs: LIST_DEADLINE_MS, signal: input.signal };
    const { code, stdout } = await withDeadline("busctl", limits, (signal) =>
      runProgram(start, call, "busctl", signal),
    );
    if (code !== 0) return true;
    return !stdout.split("\n").some((line) => line.trimStart().split(/\s/u)[0] === KEY_STORE);
  } catch {
    return false;
  }
}
