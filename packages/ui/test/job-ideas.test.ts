import { cleanJob, MAX_BOT_JOB_CHARS } from "@clawtrate/core";
import { expect, it } from "vitest";
import { chooseJob, JOB_IDEAS } from "../src/bots/job-ideas.ts";

it("#3631: all four ready-made jobs fit the job field and keep the user's wording", () => {
  expect(JOB_IDEAS.map((idea) => idea.title)).toEqual([
    "Inbox triage",
    "Meeting prep",
    "Research",
    "Daily brief",
  ]);
  for (const idea of JOB_IDEAS) {
    const draft = chooseJob({ job: "An idea" }, idea.title);
    expect(draft.job).toBe(idea.job);
    expect(cleanJob(idea.job)).toBe(idea.job);
    expect(idea.job.length).toBeLessThanOrEqual(MAX_BOT_JOB_CHARS);
    expect(chooseJob(draft, "").job).toBe("An idea");
  }
});

it("#3631: trying other jobs keeps edits to each job, even when the person cleared the field", () => {
  const inbox = chooseJob({ job: "My own job" }, "Inbox triage");
  const meeting = chooseJob({ ...inbox, job: "Only flag urgent mail" }, "Meeting prep");
  const own = chooseJob({ ...meeting, job: "" }, "");
  expect(own.job).toBe("My own job");
  expect(chooseJob(own, "Inbox triage").job).toBe("Only flag urgent mail");
  expect(chooseJob(own, "Meeting prep").job).toBe("");
});
