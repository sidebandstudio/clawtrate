// The ready-made bots first setup offers (#1879, F-676): each job is saved as written, within the
// job's limit, and no two starters share a name or an id.

import { describe, expect, it } from "vitest";
import { cleanJob, MAX_BOT_JOB_CHARS } from "../src/bot-job.ts";
import { STARTER_BOTS } from "../src/starter-bots.ts";

describe("F-676: the starter bots", () => {
  it("F-676: every starter's job survives cleanJob unchanged and fits the limit", () => {
    expect(STARTER_BOTS.length).toBe(4);
    for (const starter of STARTER_BOTS) {
      expect(cleanJob(starter.job)).toBe(starter.job);
      expect(Array.from(starter.job).length).toBeLessThanOrEqual(MAX_BOT_JOB_CHARS);
      expect(starter.job.length).toBeGreaterThan(0);
    }
  });

  it('F-676: every starter\'s line opens with "Ask it", so its empty conversation can name it', () => {
    for (const starter of STARTER_BOTS) expect(starter.line, starter.name).toMatch(/^Ask it\b/);
  });

  it("F-676: starters have unique names and ids", () => {
    const names = STARTER_BOTS.map((starter) => starter.name.toLowerCase());
    const ids = STARTER_BOTS.map((starter) => starter.id);
    expect(new Set(names).size).toBe(names.length);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
