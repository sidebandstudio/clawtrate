// The engine real update check's workflow and summary (e2e-packaged/engine-real-update/). The check
// itself runs only on GitHub-hosted Macs: these cases read its workflow and run its summary and the
// step that picks the rounds' artifacts.

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { endedWithout, saidEnd, tornFeed } from "../e2e-packaged/engine-real-update/last-update.ts";
import { roundVerdict, runVerdict } from "../e2e-packaged/engine-real-update/summary.ts";

const ROOT = resolve(import.meta.dirname, "..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");
const workflow = read(".github/workflows/engine-real-update.yml");
const check = read("e2e-packaged/engine-real-update/check.ts");
const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** The `run:` script of the workflow step whose `id` is `id`, as a shell would get it. */
function stepScript(id: string): string {
  const at = workflow.indexOf(`      - id: ${id}\n`);
  expect(at).toBeGreaterThan(-1);
  const from = workflow.indexOf("        run: |\n", at) + "        run: |\n".length;
  const lines: string[] = [];
  for (const line of workflow.slice(from).split("\n")) {
    if (!line.startsWith("          ")) break;
    lines.push(line.slice(10));
  }
  return lines.join("\n");
}

describe("which round results the summary reads", () => {
  it("are the artifacts this attempt's round jobs uploaded, by the IDs they gave, never by name", () => {
    // Each round job gives its upload's ID as an output named for the round.
    expect(workflow).toContain("      idle: ${{ steps.artifact.outputs.idle }}");
    expect(workflow).toContain("      busy: ${{ steps.artifact.outputs.busy }}");
    expect(workflow).toContain("ID: ${{ steps.upload.outputs.artifact-id }}");
    expect(workflow).toContain('run: echo "$ROUND=$ID" >> "$GITHUB_OUTPUT"');
    // The summary downloads by those IDs; no download by a name or a pattern is left.
    const summary = workflow.slice(workflow.indexOf("  summary:\n"));
    expect(summary).toContain("artifact-ids: ${{ steps.ids.outputs.ids }}");
    expect(summary).not.toMatch(/^\s+(pattern|name): engine-real-update-(\*|idle|busy)/m);
  });

  it("picks the retry's artifact on a run whose busy round ran again, and leaves out a round with none", () => {
    const script = stepScript("ids");
    const ids = (idle: string, busy: string) => {
      const dir = mkdtempSync(join(tmpdir(), "engine-real-update-ids-"));
      made.push(dir);
      const output = join(dir, "output");
      writeFileSync(output, "");
      const ran = spawnSync("bash", ["-c", script], {
        env: { PATH: process.env.PATH, IDLE: idle, BUSY: busy, GITHUB_OUTPUT: output },
        encoding: "utf8",
      });
      expect(ran.status).toBe(0);
      return readFileSync(output, "utf8");
    };
    // Run 49984736789's second attempt: idle kept from the first, busy the retry's own. The first
    // attempt's busy artifact, 17084436614, has the same name and is never read.
    expect(ids("17084826980", "17083419948")).toBe("ids=17084826980,17083419948\n");
    expect(ids("17084826980", "")).toBe("ids=17084826980\n");
    expect(ids("", "")).toBe("ids=\n");
  });

  it("counts a round that left no result as failed, and fails the run", () => {
    const run = (rounds: Record<string, string>) => {
      const dir = mkdtempSync(join(tmpdir(), "engine-real-update-summary-"));
      made.push(dir);
      for (const [round, verdict] of Object.entries(rounds)) {
        mkdirSync(join(dir, "results", `engine-real-update-${round}`), { recursive: true });
        writeFileSync(
          join(dir, "results", `engine-real-update-${round}`, `${round}.json`),
          JSON.stringify({ verdict }),
        );
      }
      const ran = spawnSync(
        process.execPath,
        [join(ROOT, "e2e-packaged/engine-real-update/summary.ts"), "results"],
        { cwd: dir, encoding: "utf8", env: { PATH: process.env.PATH } },
      );
      const summary = JSON.parse(
        readFileSync(join(dir, "engine-real-update-summary.json"), "utf8"),
      );
      return { code: ran.status, summary };
    };
    expect(run({ idle: "passed", busy: "passed" })).toMatchObject({
      code: 0,
      summary: { verdict: "passed", rounds: { idle: "passed", busy: "passed" } },
    });
    expect(run({ idle: "passed" })).toMatchObject({
      code: 1,
      summary: { verdict: "failed", rounds: { idle: "passed", busy: "failed" } },
    });
    expect(run({ idle: "skipped", busy: "skipped" }).summary.verdict).toBe("skipped");
    expect(run({ idle: "passed", busy: "inconclusive" })).toMatchObject({
      code: 0,
      summary: { verdict: "inconclusive" },
    });
  });

  it("reads each verdict as the round wrote it, anything else failed", () => {
    expect(roundVerdict('{"verdict":"passed"}')).toBe("passed");
    expect(roundVerdict('{"verdict":"maybe"}')).toBe("failed");
    expect(roundVerdict("not json")).toBe("failed");
    expect(roundVerdict(undefined)).toBe("failed");
    expect(runVerdict({ idle: "passed", busy: "skipped" })).toBe("passed");
  });
});

describe("the busy round", () => {
  it("starts its turn only once the feed offers the release, so the turn never waits on the feed", () => {
    const offered = check.indexOf("= await offer(device);");
    const turn = check.indexOf('device.command("message.send"');
    expect(offered).toBeGreaterThan(-1);
    expect(turn).toBeGreaterThan(-1);
    expect(offered).toBeLessThan(turn);
    // The offer is asked for once, for both rounds.
    expect(check.split("await offer(").length - 1).toBe(1);
  });
});

describe("how the updater ended without the new version", () => {
  const asked = 1_000;
  const run = { from: "0.2.1", home: "/h", begunAt: 1_500, endedAt: 1_900, result: "failed" };
  const left = (more: object) => JSON.stringify({ ...run, ...more });

  it("is read from its own note with the reason and the step, so the check stops at once and says why", () => {
    const end = endedWithout(left({ reason: "no-room", step: "download", missing: 5 }), asked)!;
    expect(saidEnd(end)).toBe("failed, no-room, at download");
    expect(tornFeed(end)).toBe(false);
    expect(saidEnd(endedWithout(left({ result: "rolled-back", to: "0.2.2" }), asked)!)).toBe(
      "rolled-back",
    );
  });

  it("is a press to repeat only for a feed and a signature that don't go together", () => {
    const torn = endedWithout(left({ reason: "bad-signature", step: "look" }), asked)!;
    expect(tornFeed(torn)).toBe(true);
    expect(tornFeed({ ...torn, step: "check" })).toBe(false);
    expect(tornFeed({ ...torn, reason: "no-feed" })).toBe(false);
  });

  it.each([
    ["no note", undefined],
    ["a cut one", "{"],
    ["one that holds nothing", "null"],
    ["an earlier run's", left({ begunAt: 999, reason: "no-feed", step: "look" })],
    ["a run still going", JSON.stringify({ from: "0.2.1", begunAt: 1_500 })],
    ["one that went well", left({ result: "updated", to: "0.2.2" })],
  ])("isn't said of %s", (_which, text) => {
    expect(endedWithout(text, asked)).toBeUndefined();
  });
});
