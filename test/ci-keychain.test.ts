import { readFileSync, realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { expect, it } from "vitest";
import { prepareKeychain } from "../.github/scripts/test-keychain.ts";
import { tempDir } from "./temp-dir.ts";

function runner() {
  return {
    GITHUB_ACTIONS: "true",
    RUNNER_ENVIRONMENT: "github-hosted",
    RUNNER_OS: "macOS",
    RUNNER_TEMP: tempDir("workflow with spaces "),
  };
}

it("#3799: all three Mac checks put the disposable keychain first and keep whole paths in order", () => {
  for (const job of ["ci", "first-run", "real-update"]) {
    const workflow = readFileSync(
      join(import.meta.dirname, "../.github/workflows", job + ".yml"),
      "utf8",
    );
    expect(workflow, job).toContain("run: node .github/scripts/test-keychain.ts");
    expect(workflow, job).not.toContain("security create-keychain");
  }
  const env = runner();
  const old = [join(env.RUNNER_TEMP, "login keychain"), join(env.RUNNER_TEMP, "build [2]")];
  let created = "";
  let current = "";
  let list: string[] = [];
  const actual = prepareKeychain(env, (name, ...args) => {
    if (name === "create-keychain") created = args.at(-1)!;
    if (name === "list-keychains") {
      if (!args.includes("-s")) return old.map((p) => '    "' + p + '"\n').join("");
      list = args.slice(3);
    }
    if (name === "default-keychain") {
      if (!args.includes("-s")) return '    "' + current + '"\n';
      current = args.at(-1)!;
    }
    return "";
  });
  expect(dirname(actual)).toBe(realpathSync.native(env.RUNNER_TEMP));
  expect(basename(actual)).toMatch(/^clawtrate-check-[a-f0-9]{16}\.keychain-db$/);
  expect(actual).toBe(created);
  expect(list).toEqual([actual, ...old]);
});

it("#3799: local runs and unreadable search lists stop before creating a keychain", () => {
  const calls: string[] = [];
  const malformed = (command: string) => {
    calls.push(command);
    return "not a quoted path";
  };
  expect(() => prepareKeychain({}, malformed)).toThrow("GitHub-hosted Mac");
  expect(calls).toEqual([]);
  expect(() => prepareKeychain(runner(), malformed)).toThrow("read the keychain path");
  expect(calls).toEqual(["list-keychains"]);
});

it("#3799: a different default never goes to the packaged test or its cleanup", () => {
  const env = runner();
  const wrong = () => '"' + join(env.RUNNER_TEMP, "original") + '"';
  expect(() => prepareKeychain(env, wrong)).toThrow("did not become the default");
});
