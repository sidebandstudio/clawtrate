// The Mac teardown of the launch check says what an app that doesn't quit is doing
// (e2e-packaged/quit-report.ts).
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { quitReport } from "../e2e-packaged/quit-report.ts";

it.runIf(process.platform === "darwin")(
  "#9355: an app that doesn't quit leaves the end of its log and what its processes are doing",
  { timeout: 40_000 },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "clawtrate-quit-"));
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
    const log = join(dir, "app.log");
    const lines = Array.from({ length: 150 }, (_, at) => `line ${at + 1}.`);
    writeFileSync(log, `${lines.join("\n")}\n${homedir()}/app-data\n`);
    const script =
      "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000); console.log('up')";
    const app = spawn(process.execPath, ["-e", script], { stdio: ["ignore", "pipe", "ignore"] });
    onTestFinished(() => void app.kill("SIGKILL"));
    await once(app.stdout, "data");

    const report = await quitReport([app.pid!], log);

    expect(report).toMatch(new RegExp(`^ *${app.pid} +${process.pid} .*setInterval`, "m"));
    // The loop it waits in, by the system's own name for the call.
    expect(report).toContain("com.apple.main-thread");
    expect(report).toContain("kevent");
    expect(report).not.toContain("line 51.");
    expect(report).toContain("line 52.");
    expect(report).toContain("~/app-data");
    expect(report).not.toContain(homedir());
  },
);
