import { expect, it, vi } from "vitest";
import { NATIVE_JOBS, nativeQueueRun } from "../.github/scripts/queue-checks.ts";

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
const wanted = ["macos", "windows", "engine"] as const;
const passed = { status: "completed", conclusion: "success", head_sha: head, run_attempt: 1 };
const run = {
  ...passed,
  id: 85,
  path: ".github/workflows/ci.yml",
  event: "merge_group",
  head_repository: { full_name: repo },
  head_branch: `gh-readonly-queue/main/pr-43-${base}`,
};
const names = ["changes", "check", ...Object.values(NATIVE_JOBS).flat()];
const jobs = names.map((name) => ({ ...passed, name, run_id: run.id }));
const runs = { total_count: 1, workflow_runs: [run] };
const list = { total_count: jobs.length, jobs };

function actions(first: unknown = runs, second: unknown = list) {
  return vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(first))
    .mockResolvedValueOnce(Response.json(second));
}

it("#2761: main links the passing queue run for this commit and all selected native jobs", async () => {
  const request = actions();
  const url = await nativeQueueRun(push, wanted, request, checkout);
  expect(url).toBe(`https://github.com/${repo}/actions/runs/85`);
  const api = `https://api.github.com/repos/${repo}/actions`;
  const options = { signal: expect.any(AbortSignal), redirect: "error" };
  expect(request.mock.calls).toEqual([
    [`${api}/workflows/ci.yml/runs?event=merge_group&head_sha=${head}&per_page=2`, options],
    [`${api}/runs/85/jobs?per_page=100`, options],
  ]);
  const mac = jobs.filter((j) => ["changes", "check", "macos", "macos-package"].includes(j.name));
  const subset = actions(runs, { total_count: mac.length, jobs: mac });
  expect(await nativeQueueRun(push, ["macos"], subset, checkout)).toBe(url);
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
    expect(await nativeQueueRun({ ...push, ...change }, wanted, request, checkout)).toBeUndefined();
  await nativeQueueRun(push, [], request, checkout);
  await nativeQueueRun(push, wanted, request, () => `${head} ${base} ${head}`);
  await nativeQueueRun(push, wanted, request, () => `${base} ${head}`);
  expect(request).not.toHaveBeenCalled();
});

it("#2761: ambiguous runs and failures to read Actions keep all native checks", async () => {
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
    expect(await nativeQueueRun(push, wanted, actions(response), checkout)).toBeUndefined();
  const limited = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 403 }));
  const timeout = vi.fn<typeof fetch>().mockRejectedValue(new Error("timed out"));
  for (const request of [
    limited,
    timeout,
    actions(runs, {}),
    actions(runs, { ...list, total_count: 101 }),
  ])
    expect(await nativeQueueRun(push, wanted, request, checkout)).toBeUndefined();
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
      expect(await nativeQueueRun(push, wanted, request, checkout), job.name).toBeUndefined();
    }
  }
});
