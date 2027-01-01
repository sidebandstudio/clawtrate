// Why the last install of an agent wasn't allowed to run on this PC (`ShellAgent.installRefused`),
// kept through a restart. It is in a small file beside the attempts of the engine's installs and
// not in the record, which can be copied to a computer that allows them.
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { BotAgent, InstallRefusal } from "../wire/frames.ts";

const REFUSALS: readonly string[] = [
  "blocked-by-policy",
  "could-not-check",
  "check-too-long",
] satisfies InstallRefusal[];
export const isRefusal = (reason: string): reason is InstallRefusal => REFUSALS.includes(reason);

/**
 * The reasons kept in `folder`. One that is there and can't be read, or says nothing known here, is
 * `could-not-check`. One is written whole or not at all. A write or removal may throw.
 */
export const keptRefusals = (folder: string) => {
  const file = (agent: BotAgent): string => join(folder, `${agent}-refused`);
  return {
    read(agent: BotAgent): InstallRefusal | undefined {
      try {
        const reason = readFileSync(file(agent), "utf8");
        return isRefusal(reason) ? reason : "could-not-check";
      } catch (error) {
        const { code } = error as { code?: unknown };
        return code === "ENOENT" || code === "ENOTDIR" ? undefined : "could-not-check";
      }
    },
    keep(agent: BotAgent, reason: InstallRefusal): void {
      mkdirSync(folder, { recursive: true, mode: 0o700 });
      const fresh = `${file(agent)}.new`;
      try {
        writeFileSync(fresh, reason, { mode: 0o600, flush: true });
        renameSync(fresh, file(agent));
      } catch (error) {
        rmSync(fresh, { force: true });
        throw error;
      }
    },
    remove: (agent: BotAgent): void => rmSync(file(agent), { force: true }),
  };
};
