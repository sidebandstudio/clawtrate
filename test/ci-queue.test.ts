import { expect, it, vi } from "vitest";
import { queueCandidates, plan, unitJobs, useQueueChecks } from "../.github/scripts/ci-plan.ts";
import { QUEUE_JOBS, passedQueueRun } from "../.github/scripts/queue-checks.ts";

const head = "b".repeat(40);
const base = "a".repeat(40);
const repo = "sidebandstudio/clawtrate";
const push = {
  GITHUB_SERVER_URL: "https://github.com",
  GITHUB_REPOSITORY: repo,
  GITHUB_EVENT_NAME: "push",
  GITHUB_REF: "refs/heads/main",
  GITHUB_SHA: head,
  PUSH_BASE: base,
  GITHUB_RUN_ATTEMPT: "1",
};
const checkout = () => `${head} ${base}`;
const engineJobs = ["macos", "windows", "engine", "older", "test", "e2e-engine"] as const;
const wanted = [...engineJobs, "visual"] as const;
const passed = { status: "completed", conclusion: "success", head_sha: head, run_attempt: 1 };
const run = {
  ...passed,
  id: 85,
  path: ".github/workflows/ci.yml",
  event: "merge_group",
  head_repository: { full_name: repo },
  head_branch: `gh-readonly-queue/main/pr-43-${base}`,
};
const names = ["changes", "check", ...wanted.flatMap((key) => [...QUEUE_JOBS[key]])];
const jobs = names.map((name) => {
  const unit = /^test \((\d+)\)$/.exec(name);
  const visual = /^visual-linux \((\d+)\)$/.exec(name);
  let command = "pnpm e2e:engine";
  if (name === "older-clients")
    command = 'bash packages/engine/test/older-clients-prepare.sh "$RUNNER_TEMP/older-clients"';
  if (visual) command = `pnpm visual --reporter=list,github (twinless ${visual[1]}/16)`;
  if (unit) command = `pnpm test --shard=${unit[1]}/8`;
  const steps = [{ name: "Run " + command, status: "completed", conclusion: "success" }];
  return { ...passed, name, run_id: run.id, steps };
});
const runs = { total_count: 1, workflow_runs: [run] };
const list = { total_count: jobs.length, jobs };

function actions(first: unknown = runs, second: unknown = list) {
  return vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(first))
    .mockResolvedValueOnce(Response.json(second));
}

it("#2761: main repeats small unit selections, single specs and unpaired visual changes", () => {
  const candidates = (files: string[] | null, event = "push") => {
    const input = { files, event };
    return queueCandidates(input, plan(input).plan);
  };
  const engine = ["packages/engine/src/index.ts"];
  expect(candidates(engine)).toEqual(engineJobs);
  expect(candidates(["packages/ui/src/App.tsx"])).toEqual(["client", "e2e-engine", "visual"]);
  expect(candidates(["apps/mobile/src/App.tsx"])).toEqual(["phone"]);
  expect(candidates(["apps/mobile/src/App.tsx", "docs/decisions.md"])).toEqual([]);
  expect(candidates(["visual/one.visual.spec.ts"])).toEqual([]);
  expect(candidates(["site/index.html"])).toEqual(["test"]);
  expect(candidates(["visual/baselines/linux/art-light-phone.aria.yml"])).toEqual([]);
  const dark = "visual/baselines/linux/art-dark-phone.aria.yml";
  const darkOnly = { event: "push", files: [dark] };
  expect(candidates([dark])).toEqual([]);
  expect(queueCandidates(darkOnly, plan(darkOnly).plan, (file) => file === dark)).toEqual([
    "visual",
  ]);
  expect(candidates(["visual/one.visual.spec.ts", "visual/two.visual.spec.ts"])).toEqual([
    "visual",
  ]);
  expect(candidates(["apps/mobile/test/render.test.ts"])).toEqual([]);
  expect(candidates(["packages/core/test/steer-record.test.ts"])).toEqual([]);
  expect(candidates(["README.md"])).toEqual([]);
  expect(candidates(["e2e-engine/example.spec.ts"])).toEqual([]);
  expect(candidates(["e2e-engine/one.spec.ts", "e2e-engine/two.spec.ts"])).toEqual(["e2e-engine"]);
  expect(candidates(["unrecognized/index.ts"])).toEqual([]);
  expect(candidates(null)).toEqual([]);
  for (const event of ["merge_group", "pull_request", "workflow_dispatch", "schedule"])
    expect(candidates(engine, event)).toEqual([]);
});

it("#2761: a partial unit run needs every shard of the expected selection on the same attempt", async () => {
  for (const [key, file, count] of [
    ["client", "packages/engine-client/test/helper.ts", 4],
    ["phone", "apps/mobile/src/App.tsx", 6],
  ] as const) {
    const files = [file];
    const input = { files, event: "push" };
    const decided = plan(input);
    const selected = queueCandidates(input, decided.plan);
    expect(selected).toEqual([key]);
    expect(decided.remainingUnits).toBeUndefined();
    const units = unitJobs({ event: "merge_group", files });
    const batch = jobs
      .filter((job) => ["changes", "check", ...QUEUE_JOBS[key]].includes(job.name))
      .map((job) => ({
        ...job,
        steps: job.steps.map((step) => ({
          ...step,
          name: step.name.replace("/8", "/" + units.shards.length),
        })),
      }));
    const proof = (records: typeof jobs) =>
      passedQueueRun(
        push,
        selected,
        actions(runs, { jobs: records, total_count: records.length }),
        checkout,
      );
    const url = await proof(batch);
    expect(url).toBeDefined();
    useQueueChecks(decided, selected, url!);
    expect(decided.plan.test).toBe(true);
    expect(decided.why.test).toContain(url!);
    expect(decided.remainingUnits!.shards).toHaveLength(count);
    if (key === "client") {
      expect(decided.remainingUnits!.paths).toEqual([]);
      expect(decided.remainingUnits!.exclude).toEqual(units.paths);
    }
    expect(await proof(jobs)).toBeUndefined();
    expect(await proof(batch.slice(0, -1))).toBeUndefined();
    for (const job of batch.slice(2)) {
      const replace = (step: Partial<(typeof job.steps)[number]>) =>
        batch.map((j) => (j === job ? { ...j, steps: [{ ...j.steps[0]!, ...step }] } : j));
      expect(await proof(replace({ conclusion: "skipped" }))).toBeUndefined();
      expect(
        await proof(replace({ name: job.steps[0]!.name.replace(/\/\d+$/, "/8") })),
      ).toBeUndefined();
      expect(
        await proof(batch.map((j) => (j === job ? { ...j, run_attempt: 2 } : j))),
      ).toBeUndefined();
    }
  }
});

it("#2761: even a complete queue run leaves the remaining light scenes required on main", () => {
  const input = { event: "push", files: ["packages/ui/src/App.tsx"] };
  const decided = plan(input);
  expect(decided.remainingLight).toBeUndefined();
  useQueueChecks(decided, queueCandidates(input, decided.plan), "queue-run");
  expect(decided.remainingLight).toBe(true);
  expect(decided.plan.visual).toBe(true);
  expect(decided.plan["e2e-engine"]).toBe(false);
  expect(decided.plan.test).toBe(true);
  expect(decided.why.visual).toContain("queue-run");
});

it("#2761: main uses the queue's released-client checks only for the first verified push", async () => {
  const input = { event: "push", files: ["packages/engine/test/older-releases.json"] };
  const decided = plan(input);
  const jobs = queueCandidates(input, decided.plan);
  expect(jobs).toContain("older");
  const url = await passedQueueRun(push, jobs, actions(), checkout);
  expect(url).toBeDefined();
  useQueueChecks(decided, jobs, url!);
  expect(decided.plan.older).toBe(false);
  expect(decided.why.older).toContain(url!);
  for (const event of ["pull_request", "merge_group", "schedule", "workflow_dispatch"])
    expect(plan({ ...input, event }).plan.older, event).toBe(true);
});

it("#2761: a green job must have run the full test command", async () => {
  for (const name of ["older-clients", "test (2)", "e2e-engine (5)", "visual-linux (7)"]) {
    const job = jobs.find((j) => j.name === name)!;
    const step = job.steps[0]!;
    for (const steps of [
      undefined,
      [],
      [step, step],
      [{ ...step, name: "Run pnpm test --shard=2/5" }],
      [{ ...step, name: "Run pnpm visual --reporter=list,github (twinless 7/8)" }],
      [{ ...step, name: "Run pnpm visual --reporter=list,github (twins 7/16)" }],
      [{ ...step, conclusion: "skipped" }],
      [{ ...step, status: "in_progress" }],
    ]) {
      const changed = jobs.map((j) => (j === job ? { ...job, steps } : j));
      const request = actions(runs, { ...list, jobs: changed });
      expect(await passedQueueRun(push, wanted, request, checkout)).toBeUndefined();
    }
  }
});

it("#2761: main links the passing queue run for this commit and every selected job", async () => {
  const request = actions();
  const url = await passedQueueRun(push, wanted, request, checkout);
  expect(url).toBe(`https://github.com/${repo}/actions/runs/85`);
  const api = `https://api.github.com/repos/${repo}/actions`;
  const options = { signal: expect.any(AbortSignal), redirect: "error" };
  expect(request.mock.calls).toEqual([
    [`${api}/workflows/ci.yml/runs?event=merge_group&head_sha=${head}&per_page=2`, options],
    [`${api}/runs/85/jobs?per_page=100`, options],
  ]);
  const mac = jobs.filter((j) => ["changes", "check", "macos", "macos-package"].includes(j.name));
  const subset = actions(runs, { total_count: mac.length, jobs: mac });
  expect(await passedQueueRun(push, ["macos"], subset, checkout)).toBe(url);
});

it("#2761: PRs, merge groups, reruns and mismatched checkouts never look up queue results", async () => {
  const request = actions();
  for (const change of [
    ...["pull_request", "merge_group", "workflow_dispatch", "schedule"].map(
      (GITHUB_EVENT_NAME) => ({ GITHUB_EVENT_NAME }),
    ),
    { GITHUB_RUN_ATTEMPT: "2" },
    { GITHUB_REPOSITORY: "fork/clawtrate" },
    { GITHUB_REF: "refs/heads/other" },
    { GITHUB_SERVER_URL: "" },
    { GITHUB_SHA: "not a commit" },
    { PUSH_BASE: "" },
  ])
    expect(await passedQueueRun({ ...push, ...change }, wanted, request, checkout)).toBeUndefined();
  await passedQueueRun(push, [], request, checkout);
  await passedQueueRun(push, wanted, request, () => `${head} ${base} ${head}`);
  await passedQueueRun(push, wanted, request, () => `${base} ${head}`);
  expect(request).not.toHaveBeenCalled();
});

it("#2761: ambiguous runs and failures to read Actions keep all checks", async () => {
  for (const response of [
    {},
    { ...runs, total_count: 2 },
    { ...runs, workflow_runs: [run, run] },
    ...[
      { path: ".github/workflows/other.yml" },
      { event: "pull_request" },
      { head_repository: { full_name: "fork/clawtrate" } },
      { head_sha: base },
      { head_branch: run.head_branch.replace(base, head) },
      { head_branch: "main" },
      { run_attempt: 2 },
      { conclusion: "failure" },
      { status: "in_progress" },
      { id: "85" },
    ].map((change) => ({ ...runs, workflow_runs: [{ ...run, ...change }] })),
  ])
    expect(await passedQueueRun(push, wanted, actions(response), checkout)).toBeUndefined();
  const limited = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 403 }));
  const timeout = vi.fn<typeof fetch>().mockRejectedValue(new Error("timed out"));
  for (const request of [
    limited,
    timeout,
    actions(runs, {}),
    actions(runs, { ...list, total_count: 101 }),
  ])
    expect(await passedQueueRun(push, wanted, request, checkout)).toBeUndefined();
});

it("#2761: a skipped, missing, repeated or stale job cannot stand in for a fresh build", async () => {
  for (const job of jobs) {
    const other = jobs.filter((j) => j !== job);
    for (const replacements of [
      [],
      [job, job],
      [{ ...job, conclusion: "skipped" }],
      [{ ...job, status: "queued" }],
      [{ ...job, head_sha: base }],
      [{ ...job, run_id: 86 }],
      [{ ...job, run_attempt: 2 }],
    ]) {
      const result = [...other, ...replacements];
      const request = actions(runs, { total_count: result.length, jobs: result });
      expect(await passedQueueRun(push, wanted, request, checkout), job.name).toBeUndefined();
    }
  }
});
