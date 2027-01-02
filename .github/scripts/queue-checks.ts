// Only the first push run can reuse a complete job from the merge queue.
// A rerun always gives the maintainer a fresh build and tests.
import { execFileSync } from "node:child_process";

const REPO = "sidebandstudio/clawtrate";
export const NATIVE_JOBS = {
  macos: ["macos"],
  "macos-package": ["macos-package"],
  windows: ["windows", "windows-engine", "windows-probe"],
  "windows-package": ["windows-package"],
  engine: [
    "engine-package (linux-x64, ubuntu-24.04)",
    "engine-package (linux-arm64, ubuntu-24.04-arm)",
  ],
  "linux-package": [
    "linux-package",
    "linux-package-install (amd64)",
    "linux-package-install (arm64)",
  ],
  "linux-launch": ["linux-launch"],
} as const;
const shards = (id: string, length: number) => Array.from({ length }, (_, i) => `${id} (${i + 1})`);
const visualJobs = shards("visual-linux", 16);
const UNIT_JOBS = {
  test: shards("test", 8),
  client: shards("test", 5),
  desktop: shards("test", 4),
  phone: shards("test", 3),
  repository: shards("test", 1),
};
type UnitJob = keyof typeof UNIT_JOBS;
export const QUEUE_JOBS = {
  ...NATIVE_JOBS,
  older: ["older-clients"],
  ...UNIT_JOBS,
  "e2e-engine": shards("e2e-engine", 6),
  visual: visualJobs,
  twinless: visualJobs,
  lint: ["lint"],
  typecheck: ["typecheck"],
};
type QueueJob = keyof typeof QUEUE_JOBS;
const SHA = /^[0-9a-f]{40}$/;

// GitHub uses the first line of a multi-line command as the step name.
export const OLDER_STEP =
  'Run bash packages/engine/test/older-clients-prepare.sh "$RUNNER_TEMP/older-clients"';

function testStep(name: string, selection: UnitJob | undefined, themes: "all" | "twinless") {
  if (name === "typecheck") return "Run pnpm typecheck";
  if (name === "older-clients") return OLDER_STEP;
  if (QUEUE_JOBS["e2e-engine"].includes(name)) return "Run pnpm e2e:engine";
  if (selection) {
    const units = UNIT_JOBS[selection];
    const unit = units.indexOf(name);
    if (unit >= 0)
      return `Run pnpm test --shard=${unit + 1}/${units.length} (${selection === "test" ? "all" : selection})`;
  }
  const visual = QUEUE_JOBS.visual.indexOf(name);
  if (visual >= 0)
    return `Run pnpm visual --reporter=list,github (${themes} ${visual + 1}/${QUEUE_JOBS.visual.length})`;
}

const checkout = () =>
  execFileSync("git", ["show", "-s", "--format=%H %P", "HEAD"], { encoding: "utf8" }).trim();

function oneStep(steps: unknown, name: string, conclusion = "success") {
  if (!Array.isArray(steps)) return false;
  const found = steps.filter((s) => s.name === name);
  return (
    found.length === 1 && found[0].status === "completed" && found[0].conclusion === conclusion
  );
}

/** The successful queue run and the jobs it proves. Never use a PR run or a branch tip. */
export async function passedQueueRun(
  env: NodeJS.ProcessEnv,
  wanted: readonly QueueJob[],
  request = fetch,
  revision = checkout,
): Promise<{ url: string; jobs: QueueJob[] } | undefined> {
  const { GITHUB_SHA: head, PUSH_BASE: base } = env;
  if (
    !wanted.length ||
    env.GITHUB_EVENT_NAME !== "push" ||
    env.GITHUB_REF !== "refs/heads/main" ||
    env.GITHUB_RUN_ATTEMPT !== "1" ||
    env.GITHUB_SERVER_URL !== "https://github.com" ||
    env.GITHUB_REPOSITORY !== REPO ||
    !head ||
    !SHA.test(head) ||
    !base ||
    !SHA.test(base)
  )
    return;

  // Public metadata only. Bound both requests together. A rate limit, missing
  // page, changed response or any other ambiguity keeps the original plan.
  const signal = AbortSignal.timeout(5000);
  const read = async (path: string) => {
    const response = await request(`https://api.github.com/repos/${REPO}/actions/${path}`, {
      signal,
      redirect: "error",
    });
    if (!response.ok) throw new Error(`Actions returned ${response.status}`);
    return response.json();
  };
  try {
    if (revision() !== `${head} ${base}`) return;
    const runs = await read(`workflows/ci.yml/runs?event=merge_group&head_sha=${head}&per_page=2`);
    if (
      runs.total_count !== 1 ||
      !Array.isArray(runs.workflow_runs) ||
      runs.workflow_runs.length !== 1
    )
      return;
    const run = runs.workflow_runs[0];
    if (
      !Number.isSafeInteger(run.id) ||
      run.id <= 0 ||
      run.path !== ".github/workflows/ci.yml" ||
      run.head_repository?.full_name !== REPO ||
      run.event !== "merge_group" ||
      run.head_sha !== head ||
      typeof run.head_branch !== "string" ||
      !new RegExp(`^gh-readonly-queue/main/pr-[0-9]+-${base}$`).test(run.head_branch) ||
      run.status !== "completed" ||
      run.conclusion !== "success" ||
      run.run_attempt !== 1
    )
      return;

    // A green workflow can have skipped jobs. Check every required leg of the
    // matrix, the planner and the final check from that same run and attempt.
    const { total_count, jobs } = await read(`runs/${run.id}/jobs?per_page=100`);
    if (!Array.isArray(jobs) || jobs.length !== total_count) return;
    const selections = wanted.filter((key): key is UnitJob => Object.hasOwn(UNIT_JOBS, key));
    if (selections.length > 1) return;
    const [selection] = selections;
    if (
      selection &&
      jobs.filter((job) => job.name.startsWith("test (")).length !== UNIT_JOBS[selection].length
    )
      return;
    const filtered = wanted.includes("twinless");
    if (filtered && wanted.includes("visual")) return;
    const visualCount = jobs.filter((job) => job.name.startsWith("visual-linux (")).length;
    const confirmed = (name: string) => {
      if (visualJobs.includes(name) && visualCount !== visualJobs.length) return false;
      const matches = jobs.filter((job) => job.name === name);
      if (matches.length !== 1) return false;
      const [job] = matches;
      if (
        job.run_id !== run.id ||
        job.run_attempt !== 1 ||
        job.head_sha !== head ||
        job.status !== "completed" ||
        job.conclusion !== "success"
      )
        return false;
      // Only main can save these tools. Leave lint on main after a cold install.
      if (name === "lint")
        return (
          oneStep(job.steps, "Run actions/cache/restore@v6") &&
          oneStep(
            job.steps,
            "Run pnpm install --filter . --frozen-lockfile --ignore-scripts",
            "skipped",
          ) &&
          oneStep(job.steps, "Run node tools/lint.ts")
        );
      // The job can pass even if a step was skipped. Verify the command on
      // every shard, including which tests it selected.
      const step = testStep(name, selection, filtered ? "twinless" : "all");
      return !step || oneStep(job.steps, step);
    };
    if (!confirmed("changes") || !confirmed("check")) return;
    const verified: QueueJob[] = [];
    for (const key of wanted) {
      if (QUEUE_JOBS[key].every(confirmed)) verified.push(key);
      // Keep independent results when one of these jobs needs to run again.
      else if (key !== "lint" && key !== "typecheck" && key !== "visual") return;
    }
    if (!verified.length) return;
    return { url: `https://github.com/${REPO}/actions/runs/${run.id}`, jobs: verified };
  } catch {
    return;
  }
}
