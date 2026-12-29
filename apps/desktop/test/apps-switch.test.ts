// `CLAWTRATE_APPS` through the packaging: a release passes it to the app's build, every package is
// compared with what was asked for, and the Windows beta takes it from the beta it is built from.
import { createPackage } from "@electron/asar";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { APPS_OFF_TEXT } from "../../../packages/engine/src/apps/on.ts";
import { tempDir } from "../../../test/temp-dir.ts";
import { appsProblem } from "../packaging/app-scripts.ts";
import { buildEnvironment, requireCompiledApps } from "../packaging/release-beta.ts";

/** An app whose engine, a script beside the main bundle, was built with apps or without. */
async function app(apps: "on" | "off"): Promise<string> {
  const dir = tempDir("apps-switch-");
  const main = join(dir, "source", "out", "main");
  mkdirSync(main, { recursive: true });
  writeFileSync(join(main, "index.js"), "export {};\n");
  // As the minified bundle has it.
  writeFileSync(join(main, "engine.js"), apps === "off" ? `let o=\`${APPS_OFF_TEXT}\`;\n` : "\n");
  const resources = join(dir, "Clawtrate.app", "Contents", "Resources");
  mkdirSync(resources, { recursive: true });
  await createPackage(join(dir, "source"), join(resources, "app.asar"));
  return join(dir, "Clawtrate.app");
}

describe("CLAWTRATE_APPS in a release", () => {
  const signing = { keychain: "/k/release.keychain-db", identity: "0".repeat(40), teamId: "T" };

  it("reaches the app's build as it was given, and is left out when it wasn't", () => {
    const env = { PATH: "/usr/bin", OTHER: "ignored" };
    expect(buildEnvironment({ ...env, CLAWTRATE_APPS: "off" }, signing, 1)).toMatchObject({
      CLAWTRATE_APPS: "off",
    });
    expect(buildEnvironment(env, signing, 1)).not.toHaveProperty("CLAWTRATE_APPS");
  });

  it("stops at an app whose own engine isn't the one asked for, either way", async () => {
    const [on, off] = [await app("on"), await app("off")];
    expect(() => requireCompiledApps(on, undefined)).not.toThrow();
    expect(() => requireCompiledApps(on, "on")).not.toThrow();
    expect(() => requireCompiledApps(off, "off")).not.toThrow();
    expect(() => requireCompiledApps(on, "off")).toThrow(
      /its own engine was built with apps on, and CLAWTRATE_APPS asks for them off/,
    );
    expect(() => requireCompiledApps(off, undefined)).toThrow(
      /its own engine was built with apps off, and CLAWTRATE_APPS asks for them on/,
    );
    const archive = join(on, "Contents", "Resources", "app.asar");
    expect(() => appsProblem(archive, "of")).toThrow("CLAWTRATE_APPS is neither on nor off");
  });
});

it("the Windows beta's build and its check of the installed app take what the beta's own engine says", () => {
  const yaml = createRequire(import.meta.url)("js-yaml") as { load: (text: string) => unknown };
  const file = join(import.meta.dirname, "../../../.github/workflows/windows-beta.yml");
  type Job = {
    env?: object;
    outputs?: object;
    steps: { id?: string; env?: object; run?: string }[];
  };
  const flow = yaml.load(readFileSync(file, "utf8")) as {
    on: { workflow_dispatch: { inputs: object } };
    jobs: Record<"select" | "build" | "installed", Job>;
  };
  // Nothing to set by hand, so nothing to forget.
  expect(Object.keys(flow.on.workflow_dispatch.inputs)).toEqual(["tag"]);
  const { select, build, installed } = flow.jobs;
  const at = (id: string) => select.steps.findIndex((step) => step.id === id);
  // Only once the feed that names the package is checked.
  expect(at("select")).toBeGreaterThanOrEqual(0);
  expect(at("apps")).toBeGreaterThan(at("select"));
  expect(select.steps[at("apps")]!.run).toContain('-D "$RUNNER_TEMP/engine"');
  expect(select.steps[at("apps")]!.run).toContain('windows-beta.ts apps "$VERSION"');
  expect(select.outputs).toMatchObject({ apps: "${{ steps.apps.outputs.apps }}" });
  const said = "${{ needs.select.outputs.apps }}";
  expect(build.env).toMatchObject({ CLAWTRATE_APPS: said });
  const check = installed.steps.find(({ id }) => id === "check")!;
  expect(check.env).toMatchObject({ APPS: said });
  expect(check.run).toContain('--apps "$env:APPS"');
});
