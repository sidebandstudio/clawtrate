import { execFileSync } from "node:child_process";
import { lstatSync, realpathSync } from "node:fs";
import { join } from "node:path";

function mappedFiles(pid: number) {
  // This walk runs with developer tools removed. Keep all paths and errors on the runner.
  return execFileSync("/usr/sbin/lsof", ["-nP", "-p", String(pid), "-Fpn"], {
    encoding: "utf8",
    stdio: "pipe",
    timeout: 5_000,
  });
}

/** The packaged main process loads the trackpad module at startup. Seeing that module
 * in this process makes the absence of the computer connection meaningful. */
export function computerLinkIdle(app: string, pid: number, list = mappedFiles): boolean {
  const helpers = realpathSync(join(app, "Contents", "Helpers"));
  const link = "ClawtrateLink.node";
  if (!lstatSync(join(helpers, link), { throwIfNoEntry: false })?.isFile()) return false;
  const lines = list(pid).split("\n");
  return (
    lines[0] === `p${pid}` &&
    lines.includes(`n${join(helpers, "ClawtrateHaptics.node")}`) &&
    !lines.some((line) => line.startsWith("n") && line.includes(link))
  );
}
