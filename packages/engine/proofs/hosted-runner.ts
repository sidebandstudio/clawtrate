// The one check every proof makes before it does anything: that it runs on a GitHub-hosted runner,
// a computer thrown away after one job, and nowhere else.
import { realpathSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { join } from "node:path";

/** Why this computer is not one a proof may run on; undefined on a GitHub-hosted runner. */
export function notARunner(): string | undefined {
  const env = process.env;
  if (env.GITHUB_ACTIONS !== "true") return "not GitHub Actions";
  if (env.RUNNER_ENVIRONMENT !== "github-hosted") return "not a GitHub-hosted runner";
  const user = userInfo().username;
  if (user !== "runner") return "not the runner's own account";
  const homes = process.platform === "darwin" ? "/Users" : "/home";
  if (realpathSync(homedir()) !== join(homes, user)) return "not the runner's own home";
  return undefined;
}
