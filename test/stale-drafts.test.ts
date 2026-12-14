// The decision behind .github/workflows/stale-drafts.yml (.github/scripts/stale-drafts.mjs): only
// the owner's open drafts, not kept open, with no commit, comment or label change for 14 days.
import { describe, expect, it } from "vitest";
import { COMMENT, decide } from "../.github/scripts/stale-drafts.mjs";

const NOW = Date.parse("2026-12-30T12:00:00Z");
const daysAgo = (days: number) => new Date(NOW - days * 86_400_000).toISOString();
const draft = (change: Record<string, unknown> = {}) => ({
  state: "open",
  draft: true,
  user: { login: "Whoisaldo" },
  labels: [] as { name: string }[],
  created_at: daysAgo(30),
  ...change,
});

describe("a stale draft", () => {
  it("is closed when the owner's draft has had no activity for 14 days", () => {
    expect(decide(draft(), [], NOW).close).toBe(true);
    expect(
      decide(draft(), [{ event: "committed", committer: { date: daysAgo(14) } }], NOW).close,
    ).toBe(true);
  });

  it.each([
    ["a commit", { event: "committed", committer: { date: daysAgo(2) } }],
    ["a push over its branch", { event: "head_ref_force_pushed", created_at: daysAgo(2) }],
    ["a comment", { event: "commented", created_at: daysAgo(13) }],
    ["a review", { event: "reviewed", submitted_at: daysAgo(1) }],
    ["a comment on a line", { event: "line-commented", comments: [{ created_at: daysAgo(1) }] }],
    ["a label", { event: "labeled", created_at: daysAgo(1) }],
    ["a label taken off", { event: "unlabeled", created_at: daysAgo(1) }],
    ["its reopening", { event: "reopened", created_at: daysAgo(1) }],
  ])("is kept after %s in the last 14 days", (_, event) => {
    expect(decide(draft(), [event], NOW).close).toBe(false);
  });

  it("is kept when opened in the last 14 days", () => {
    expect(decide(draft({ created_at: daysAgo(3) }), [], NOW).close).toBe(false);
  });

  it.each([
    ["someone else's", { user: { login: "someone" } }],
    ["ready for review", { draft: false }],
    ["closed", { state: "closed" }],
    ["labelled keep-open", { labels: [{ name: "keep-open" }] }],
  ])("is never closed when it is %s", (_, change) => {
    expect(decide(draft(change), [], NOW).close).toBe(false);
  });

  it("says so in one comment that keeps the branch", () => {
    expect(COMMENT).toBe(
      "Closed as a draft with no activity for 14 days. The branch is kept; reopen it to carry on.",
    );
  });
});
