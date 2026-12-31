// `CLAWTRATE_APPS` in the engine's built file: what the file says of itself, and the words by which
// the packaging tells a build without apps from one with them.
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { buildEngine } from "../scripts/build.ts";
import { APPS_OFF_TEXT } from "../src/apps/on.ts";

/** An engine built with `apps`: what it says of itself, and whether it holds a build without apps' words. */
async function built(apps?: string) {
  const chat = { origin: undefined, discordKey: undefined };
  const out = tempDir("apps-built-");
  const none = undefined;
  const file = await buildEngine(out, "1.2.3", none, none, none, none, chat, apps);
  const { stdout } = await promisify(execFile)(process.execPath, [file, "--version", "--json"], {
    env: { HOME: out },
  });
  return {
    said: JSON.parse(stdout) as { version: string; apps?: string },
    holds: readFileSync(file, "utf8").includes(APPS_OFF_TEXT),
  };
}

it("an engine built with CLAWTRATE_APPS=off says so and carries its words, and any other does neither", async () => {
  const off = await built("off");
  expect(off).toMatchObject({ said: { version: "1.2.3", apps: "off" }, holds: true });
  const on = await built();
  expect(on).toMatchObject({ said: { version: "1.2.3" }, holds: false });
  expect(on.said).not.toHaveProperty("apps");
  await expect(built("of")).rejects.toThrow("CLAWTRATE_APPS is neither on nor off");
}, 120_000);
