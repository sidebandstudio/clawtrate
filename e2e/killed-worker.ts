// A test worker as e2e/dev-gateway-path.spec.ts runs one, for that spec's check of a worker
// killed mid-run: it records its run, gives the tool a home of its own, starts its instance there
// (unseeded), prints what it started and waits for the spec to kill it. Run only by that spec:
// `node e2e/killed-worker.ts <records folder>`.
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { newRunId, ownIdentity } from "../tools/dev-gateway/src/state-guard.ts";
import { saveRecord, TEMP_PREFIX, type RunRecord } from "./run-record.ts";

const ROOT = join(import.meta.dirname, "..");
const CLI = join(ROOT, "tools/dev-gateway/src/cli.ts");
const records = process.argv[2];
if (!records) throw new Error("usage: node e2e/killed-worker.ts <records folder>");

const run = randomBytes(4).toString("hex");
const name = `e2e-${run}-path`;
const runId = newRunId();
const home = mkdtempSync(join(tmpdir(), TEMP_PREFIX));
const record: RunRecord = {
  run,
  runner: { pid: process.pid, identity: ownIdentity() },
  instances: [{ name, runId, home }],
  host: null,
  dirs: [home],
};
saveRecord(records, record);
const env: NodeJS.ProcessEnv = { ...process.env, HOME: home };
delete env.CLAWTRATE_DEV_INSTANCE;
execFileSync(process.execPath, [CLI, "start", "--no-seed", "--run-id", runId, "--instance", name], {
  cwd: ROOT,
  env,
  stdio: ["ignore", "ignore", "inherit"],
});
process.stdout.write(`${JSON.stringify({ run, name, runId, home })}\n`);
setInterval(() => {}, 60_000);
