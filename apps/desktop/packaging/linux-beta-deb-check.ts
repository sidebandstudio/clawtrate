// The Linux beta build's run of the beta's own deb-check (.github/workflows/linux-beta.yml). It
// loads apps/desktop/packaging/deb-check.ts from the beta's checkout, which is the beta's own code,
// so it runs only in the build job, where that commit's packages are installed.
//
//   node .workflow/apps/desktop/packaging/linux-beta-deb-check.ts <deb-check.ts> <output folder> <version>
//
// With no <deb-check.ts>, the beta's commit has none, and it prints `result=absent`. Otherwise it
// takes the packages as `linux-beta.ts packages` does, runs the check's `checkDeb` on each with its
// architecture, and prints `result=passed` when it finds nothing wrong with either. A check with
// no `checkDeb`, an answer that is not a list of problems, or any problem stops the build.

import { appendFileSync, lstatSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { packageFacts, type DebCheck, type PackageFacts } from "./linux-beta.ts";

/** Where a beta's commit keeps its own check of a built package, if it has one. */
export const DEB_CHECK = "apps/desktop/packaging/deb-check.ts";

/**
 * Runs the beta's deb-check, the module at `module`, on each of `packages` in `dir`: `absent` when
 * there is no such module, `passed` when its `checkDeb` finds nothing wrong with any package.
 */
export async function runDebCheck(
  module: string,
  dir: string,
  packages: readonly Pick<PackageFacts, "arch" | "name">[],
  load: (path: string) => Promise<unknown> = (path) => import(pathToFileURL(path).href),
): Promise<DebCheck> {
  const found = lstatSync(module, { throwIfNoEntry: false });
  if (!found) return "absent";
  if (!found.isFile()) throw new Error(`The beta's ${module} is not a file.`);
  const { checkDeb } = (await load(resolve(module))) as { checkDeb?: unknown };
  if (typeof checkDeb !== "function")
    throw new Error(`The beta's ${module} has no checkDeb to check its packages with.`);
  const problems: string[] = [];
  for (const { arch, name } of packages) {
    const answer: unknown = await checkDeb(readFileSync(join(dir, name)), arch);
    if (!Array.isArray(answer) || answer.some((each) => typeof each !== "string"))
      throw new Error(`The beta's checkDeb did not answer with a list of problems for ${name}.`);
    problems.push(...answer.map((each: string) => `${name}: ${each}`));
  }
  if (problems.length)
    throw new Error(`The beta's deb-check refuses its packages:\n${problems.join("\n")}`);
  return "passed";
}

export async function main(argv: readonly string[], env: NodeJS.ProcessEnv): Promise<number> {
  if (argv.length !== 3) {
    console.error("usage: linux-beta-deb-check.ts <deb-check.ts> <output folder> <version>");
    return 2;
  }
  const [module, dir, version] = argv as [string, string, string];
  const result = await runDebCheck(module, dir, packageFacts(dir, version));
  if (result === "absent")
    console.log(
      `${env.GITHUB_ACTIONS === "true" ? "::notice::" : ""}The beta's commit has no ${module}, so only this workflow's checks of its packages follow.`,
    );
  else console.log(`The beta's deb-check passed each package.`);
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `result=${result}\n`);
  return 0;
}

if (import.meta.main) {
  try {
    process.exitCode = await main(process.argv.slice(2), process.env);
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 1;
  }
}
