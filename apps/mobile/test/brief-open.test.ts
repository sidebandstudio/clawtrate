// The notification extension's Swift (F-724, config/briefs/Brief.swift) opens the brief the engine's
// own sealBrief made for the fixed vector (fixtures/brief-vector.json, checked against sealBrief in
// briefs.test.ts), and leaves one sealed to another key. It runs on CI's macOS job.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";

const vector = new URL("./fixtures/brief-vector.json", import.meta.url);

it.runIf(process.platform === "darwin" && process.env.CI)(
  "F-724: the extension opens the engine's sealed brief, and leaves one it can't open",
  () => {
    const source = readFileSync(new URL("../config/briefs/Brief.swift", import.meta.url), "utf8");
    const check = readFileSync(new URL("./fixtures/brief-open.swift", import.meta.url), "utf8");
    const result = execFileSync("xcrun", ["swift", "-", fileURLToPath(vector)], {
      input: `${source}\n${check}`,
      // Swift writes a TemporaryDirectory.* there; tempDir removes it when the test ends.
      env: { ...process.env, TMPDIR: tempDir("brief-open-") },
      encoding: "utf8",
      timeout: 120_000,
    });
    const { text } = JSON.parse(readFileSync(vector, "utf8")) as { text: string };
    expect(result.trim().split("\n")).toEqual([`opened ${text}`, "wrong key nil"]);
  },
  125_000,
);
