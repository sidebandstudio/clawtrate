// The packaged checks share a fresh keychain for the lifetime of their hosted Mac.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFileSync, realpathSync } from "node:fs";
import { isAbsolute, join } from "node:path";

// security prints one quoted path per line. Refuse a partial list before changing it.
function paths(output: string) {
  return output
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => {
      const path = /^"([^"]+)"$/.exec(line.trim())?.[1];
      if (!path || !isAbsolute(path)) throw new Error("Could not read the keychain path.");
      return path;
    });
}

export function prepareKeychain(
  env: Readonly<Record<string, string | undefined>>,
  security: (...args: string[]) => string,
): string {
  const temp = env.RUNNER_TEMP;
  if (
    env.GITHUB_ACTIONS !== "true" ||
    env.RUNNER_ENVIRONMENT !== "github-hosted" ||
    env.RUNNER_OS !== "macOS" ||
    !temp ||
    !isAbsolute(temp) ||
    /[\r\n]/.test(temp)
  )
    throw new Error("The disposable keychain needs a GitHub-hosted Mac.");

  const existing = paths(security("list-keychains", "-d", "user"));
  const path = join(
    realpathSync.native(temp),
    "clawtrate-check-" + randomBytes(8).toString("hex") + ".keychain-db",
  );
  const password = randomBytes(24).toString("hex");
  security("create-keychain", "-p", password, path);
  security("set-keychain-settings", "-lut", "3600", path);
  security("unlock-keychain", "-p", password, path);
  security("list-keychains", "-d", "user", "-s", path, ...existing);
  security("default-keychain", "-d", "user", "-s", path);

  const current = paths(security("default-keychain", "-d", "user"));
  if (current.length !== 1 || current[0] !== path)
    throw new Error("The disposable keychain did not become the default.");
  return path;
}

if (import.meta.main) {
  const output = process.env.GITHUB_OUTPUT;
  if (!output) throw new Error("Missing workflow output file.");
  const path = prepareKeychain(process.env, (...args) => {
    const result = spawnSync("/usr/bin/security", args, { encoding: "utf8", timeout: 30_000 });
    // The arguments can include the temporary password.
    if (result.status !== 0) throw new Error("Could not run security " + args[0]);
    return result.stdout;
  });
  appendFileSync(output, "path=" + path + "\n");
}
