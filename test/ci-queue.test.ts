import { expect, it, vi } from "vitest";
import { queueCandidates, plan, unitJobs, useQueueChecks } from "../.github/scripts/ci-plan.ts";
import { NATIVE_JOBS, QUEUE_JOBS, passedQueueRun } from "../.github/scripts/queue-checks.ts";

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
const engineJobs = [
  "macos",
  "macos-package",
  "windows",
  "windows-package",
  "engine",
  "older",
  "test",
  "e2e-engine",
] as const;
const wanted = [...engineJobs, "twinless"] as const;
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
  if (unit) command = `pnpm test --shard=${unit[1]}/8 (all)`;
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

it("#2761: main distinguishes full and filtered visual suites from single specs", () => {
  const candidates = (files: string[] | null, event = "push") => {
    const input = { files, event };
    return queueCandidates(input, plan(input).plan);
  };
  const engine = ["packages/engine/src/index.ts"];
  expect(candidates(engine)).toEqual([...engineJobs, "lint", "typecheck"]);
  expect(candidates(["e2e-updates/updates.spec.ts"])).toEqual([
    "macos",
    "windows",
    "repository",
    "lint",
    "typecheck",
  ]);
  expect(candidates(["e2e-packaged/console-close.spec.ts"])).toEqual([
    "macos-package",
    "windows-package",
    "repository",
    "lint",
    "typecheck",
  ]);
  expect(candidates(["packages/ui/src/App.tsx"])).toEqual([
    "desktop",
    "e2e-engine",
    "twinless",
    "lint",
    "typecheck",
  ]);
  expect(candidates(["apps/mobile/src/App.tsx"])).toEqual(["phone", "lint", "typecheck"]);
  expect(candidates(["apps/mobile/src/App.tsx", "docs/decisions.md"])).toEqual([
    "lint",
    "typecheck",
  ]);
  expect(candidates(["visual/one.visual.spec.ts"])).toEqual(["repository", "lint", "typecheck"]);
  expect(candidates(["site/index.html"])).toEqual(["test", "lint"]);
  expect(candidates(["visual/baselines/linux/art-light-phone.aria.yml"])).toEqual([
    "repository",
    "visual",
    "lint",
  ]);
  const dark = "visual/baselines/linux/art-dark-phone.aria.yml";
  const darkOnly = { event: "push", files: [dark] };
  expect(candidates([dark])).toEqual(["repository", "visual", "lint"]);
  expect(queueCandidates(darkOnly, plan(darkOnly).plan, (file) => file === dark)).toEqual([
    "repository",
    "twinless",
    "lint",
  ]);
  expect(candidates(["visual/one.visual.spec.ts", "visual/two.visual.spec.ts"])).toEqual([
    "repository",
    "twinless",
    "lint",
    "typecheck",
  ]);
  expect(candidates(["apps/mobile/test/render.test.ts"])).toEqual(["lint", "typecheck"]);
  expect(candidates(["packages/core/test/steer-record.test.ts"])).toEqual(["lint", "typecheck"]);
  expect(candidates(["README.md"])).toEqual(["lint"]);
  expect(candidates(["e2e-engine/example.spec.ts"])).toEqual(["repository", "lint", "typecheck"]);
  expect(candidates(["e2e-engine/one.spec.ts", "e2e-engine/two.spec.ts"])).toEqual([
    "repository",
    "e2e-engine",
    "lint",
    "typecheck",
  ]);
  expect(candidates(["unrecognized/index.ts"])).toEqual([]);
  expect(candidates(null)).toEqual([]);
  for (const event of ["merge_group", "pull_request", "workflow_dispatch", "schedule"])
    expect(candidates(engine, event)).toEqual([]);
});

it("#2761: main verifies whole-tree lint and the full type check independently", async () => {
  const input = { event: "push", files: ["packages/engine/src/index.ts"] };
  const decided = plan(input);
  const candidates = queueCandidates(input, decided.plan);
  const step = (name: string, conclusion = "success") => ({
    name,
    status: "completed",
    conclusion,
  });
  const restore = step("Run actions/cache/restore@v6");
  const install = step("Run pnpm install --filter . --frozen-lockfile --ignore-scripts", "skipped");
  const lint = step("Run node tools/lint.ts");
  const job = { ...passed, run_id: run.id, name: "lint", steps: [restore, install, lint] };
  const proof = (...extra: unknown[]) => {
    const records = [...jobs, ...extra];
    return passedQueueRun(
      push,
      candidates,
      actions(runs, { total_count: records.length, jobs: records }),
      checkout,
    );
  };
  const checked = await proof(job);
  expect(checked?.jobs).toEqual([...engineJobs, "lint"]);
  useQueueChecks(decided, checked!.jobs, checked!.url);
  expect(decided.plan.lint).toBe(false);
  expect(decided.why.lint).toContain(checked!.url);
  expect(decided.plan.typecheck).toBe(true);

  const command = step("Run pnpm typecheck");
  const types = { ...job, name: "typecheck", steps: [command] };
  const typed = await proof(types);
  expect(typed?.jobs).toEqual([...engineJobs, "typecheck"]);
  useQueueChecks(decided, typed!.jobs, typed!.url);
  expect(decided.plan.typecheck).toBe(false);
  expect(decided.why.typecheck).toContain(typed!.url);
  expect((await proof(job, types))?.jobs).toEqual(candidates);
  for (const steps of [
    undefined,
    [],
    [command, command],
    [step("Run pnpm typecheck tsconfig.json")],
    [{ ...command, status: "in_progress" }],
    [step(command.name, "skipped")],
    [step(command.name, "failure")],
  ])
    expect((await proof(job, { ...types, steps }))?.jobs).toEqual(checked!.jobs);
  expect((await proof(types, types))?.jobs).toEqual(engineJobs);
  expect((await proof({ ...types, head_sha: base }))?.jobs).toEqual(engineJobs);

  // A cold cache or missing lint evidence must not discard verified test and package results.
  for (const extra of [
    [],
    [job, job],
    [{ ...job, head_sha: base }],
    [{ ...job, run_attempt: 2 }],
    [{ ...job, run_id: 22 }],
    [{ ...job, conclusion: "skipped" }],
    [{ ...job, steps: null }],
  ])
    expect((await proof(...extra))?.jobs).toEqual(engineJobs);
  for (const part of job.steps) {
    const rest = job.steps.filter((s) => s !== part);
    const opposite = part === install ? "success" : "skipped";
    for (const steps of [
      rest,
      [...job.steps, part],
      [...rest, { ...part, status: "in_progress" }],
      [...rest, { ...part, conclusion: opposite }],
    ])
      expect((await proof({ ...job, steps }))?.jobs).toEqual(engineJobs);
  }
  // Filtered steps cannot prove both themes, but the same run still proves the other jobs.
  const records = [...jobs, job];
  const mixed = await passedQueueRun(
    push,
    [...candidates, "visual"],
    actions(runs, { jobs: records, total_count: records.length }),
    checkout,
  );
  expect(mixed?.jobs).toEqual([...engineJobs, "lint"]);
  for (const file of ["package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", ".npmrc"]) {
    const change = { ...input, files: [...input.files, file] };
    expect(queueCandidates(change, plan(change).plan)).not.toContain("lint");
  }
  for (const event of ["pull_request", "merge_group", "schedule", "workflow_dispatch"])
    expect(plan({ ...input, event }).plan.lint, event).toBe(true);
});

it("#2761: a partial unit run needs every shard of the expected selection on the same attempt", async () => {
  expect(await passedQueueRun(push, ["test", "repository"], actions(), checkout)).toBeUndefined();
  for (const [key, file, count] of [
    ["desktop", "apps/desktop/test/helper.ts", 5],
    ["client", "packages/engine-client/test/helper.ts", 4],
    ["phone", "apps/mobile/src/App.tsx", 6],
    ["repository", "e2e-engine/tasks.spec.ts", 7],
  ] as const) {
    const files = [file];
    const input = { files, event: "push" };
    const decided = plan(input);
    const selected = queueCandidates(input, decided.plan);
    expect(selected).toEqual([key, "lint", "typecheck"]);
    expect(decided.remainingUnits).toBeUndefined();
    const units = unitJobs({ event: "merge_group", files });
    const batch = jobs
      .filter((job) => ["changes", "check", ...QUEUE_JOBS[key]].includes(job.name))
      .map((job) => ({
        ...job,
        steps: job.steps.map((step) => ({
          ...step,
          name: step.name.replace("/8 (all)", `/${units.shards.length} (${key})`),
        })),
      }));
    const proof = (records: typeof jobs) =>
      passedQueueRun(
        push,
        selected,
        actions(runs, { jobs: records, total_count: records.length }),
        checkout,
      );
    const checked = await proof(batch);
    expect(checked?.jobs).toEqual([key]);
    useQueueChecks(decided, checked!.jobs, checked!.url);
    expect(decided.plan.lint).toBe(true);
    expect(decided.plan.test).toBe(true);
    expect(decided.why.test).toContain(checked!.url);
    expect(decided.remainingUnits!.shards).toHaveLength(count);
    if (key !== "phone") {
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
        await proof(replace({ name: job.steps[0]!.name.replace(key, "focused") })),
      ).toBeUndefined();
      expect(await proof(replace({ name: job.steps[0]!.name.split(" (")[0]! }))).toBeUndefined();
      expect(
        await proof(replace({ name: job.steps[0]!.name.replace(/\/\d+ /, "/8 ") })),
      ).toBeUndefined();
      expect(
        await proof(batch.map((j) => (j === job ? { ...j, run_attempt: 2 } : j))),
      ).toBeUndefined();
    }
  }
});

it("#2761: main accepts both themes only when all sixteen queue shards ran both", async () => {
  const input = { event: "push", files: ["visual/baselines/linux/art-light-phone.aria.yml"] };
  const decided = plan(input);
  const selected = queueCandidates(input, decided.plan);
  expect(selected).toEqual(["repository", "visual", "lint"]);
  const both = jobs
    .filter((job) => !job.name.startsWith("test (") || job.name === "test (1)")
    .map((job) => ({
      ...job,
      steps: job.steps.map((step) => ({
        ...step,
        name: step.name.replace("twinless", "all").replace("1/8 (all)", "1/1 (repository)"),
      })),
    }));
  const proof = (batch: typeof jobs) =>
    passedQueueRun(
      push,
      selected,
      actions(runs, { jobs: batch, total_count: batch.length }),
      checkout,
    );
  const visual = both.filter((job) => job.name.startsWith("visual-linux ("));
  expect(visual).toHaveLength(16);
  expect(await passedQueueRun(push, ["twinless", "visual"], actions(), checkout)).toBeUndefined();
  for (const shard of visual) {
    const filtered = jobs.find((job) => job.name === shard.name)!;
    expect((await proof(both.filter((job) => job !== shard)))?.jobs).toEqual(["repository"]);
    expect((await proof(both.map((job) => (job === shard ? filtered : job))))?.jobs).toEqual([
      "repository",
    ]);
  }
  expect((await proof([...both, { ...visual[0]!, name: "visual-linux (17)" }]))?.jobs).toEqual([
    "repository",
  ]);
  const checked = await proof(both);
  expect(checked?.jobs).toEqual(["repository", "visual"]);
  useQueueChecks(decided, checked!.jobs, checked!.url);
  expect(decided.remainingUnits?.shards).toHaveLength(7);
  expect(decided.plan.visual).toBe(false);
  expect(decided.remainingLight).toBeUndefined();
  expect(decided.why.visual).toContain(checked!.url);
});

it("#2761: a filtered queue run leaves the remaining light scenes required on main", () => {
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
  const checked = await passedQueueRun(push, jobs, actions(), checkout);
  expect(checked).toBeDefined();
  useQueueChecks(decided, checked!.jobs, checked!.url);
  expect(decided.plan.older).toBe(false);
  expect(decided.why.older).toContain(checked!.url);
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
      [{ ...step, name: "Run pnpm visual --reporter=list,github (all 7/16)" }],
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
  const url = `https://github.com/${repo}/actions/runs/85`;
  expect(await passedQueueRun(push, wanted, request, checkout)).toEqual({ url, jobs: wanted });
  const api = `https://api.github.com/repos/${repo}/actions`;
  const options = { signal: expect.any(AbortSignal), redirect: "error" };
  expect(request.mock.calls).toEqual([
    [`${api}/workflows/ci.yml/runs?event=merge_group&head_sha=${head}&per_page=2`, options],
    [`${api}/runs/85/jobs?per_page=100`, options],
  ]);
});

it("#312: main can reuse Windows checks only if both halves and the probe passed in the queue", async () => {
  for (const name of ["windows", "windows-engine", "windows-probe"]) {
    const rest = jobs.filter((job) => job.name !== name);
    for (const conclusion of ["skipped", "cancelled", "failure", undefined]) {
      const result = conclusion ? [...rest, { ...passed, name, run_id: run.id, conclusion }] : rest;
      const request = actions(runs, { total_count: result.length, jobs: result });
      expect(await passedQueueRun(push, ["windows"], request, checkout), name).toBeUndefined();
    }
  }
});

it("#6985: main reuses the queue's linux-keyring check instead of running it again", async () => {
  const input = { event: "push", files: ["apps/desktop/src/main/secret-box.ts"] };
  const decided = plan(input);
  expect(decided.plan["linux-keyring"]).toBe(true);
  const candidates = queueCandidates(input, decided.plan);
  expect(candidates).toContain("linux-keyring");
  const keyring = { ...passed, name: "linux-keyring", run_id: run.id, steps: [] };
  const records = [...jobs.filter((job) => ["changes", "check"].includes(job.name)), keyring];
  const read = (list: unknown[]) => actions(runs, { total_count: list.length, jobs: list });
  const checked = await passedQueueRun(push, ["linux-keyring"], read(records), checkout);
  expect(checked?.jobs).toEqual(["linux-keyring"]);
  useQueueChecks(decided, checked!.jobs, checked!.url);
  expect(decided.plan["linux-keyring"]).toBe(false);
  expect(decided.why["linux-keyring"]).toContain(checked!.url);
  // A keyring check the queue skipped or failed proves nothing, so main runs its own.
  for (const conclusion of ["skipped", "failure"]) {
    const other = records.map((job) => (job === keyring ? { ...keyring, conclusion } : job));
    expect(await passedQueueRun(push, ["linux-keyring"], read(other), checkout)).toBeUndefined();
  }
});

it("#2761: a native test result cannot stand in for an installer or vice versa", async () => {
  for (const os of ["macos", "windows"] as const) {
    const installer = `${os}-package` as const;
    for (const name of [os, installer]) {
      const own: string[] = [...NATIVE_JOBS[name]];
      const subset = jobs.filter((job) => ["changes", "check", ...own].includes(job.name));
      const read = () => actions(runs, { total_count: subset.length, jobs: subset });
      expect((await passedQueueRun(push, [name], read(), checkout))?.jobs).toEqual([name]);
      expect(await passedQueueRun(push, [os, installer], read(), checkout)).toBeUndefined();
    }
  }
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
