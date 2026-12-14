// The decision behind .github/workflows/stale-drafts.yml: whether an open pull request is a draft
// of the owner's that has seen no activity for 14 days. The workflow passes in the pull request as
// GitHub lists it and its timeline's events.

export const OWNER = "whoisaldo";
export const KEEP_LABEL = "keep-open";
export const DAYS = 14;
export const COMMENT =
  "Closed as a draft with no activity for 14 days. The branch is kept; reopen it to carry on.";

/** When each kind of timeline event that counts as activity happened: commits, comments, labels. */
const ACTIVITY = {
  committed: (event) => [event.committer?.date],
  head_ref_force_pushed: (event) => [event.created_at],
  commented: (event) => [event.created_at],
  reviewed: (event) => [event.submitted_at],
  "line-commented": (event) => (event.comments ?? []).map((comment) => comment.created_at),
  labeled: (event) => [event.created_at],
  unlabeled: (event) => [event.created_at],
  // A pull request reopened after this closed it starts its 14 days again.
  reopened: (event) => [event.created_at],
};

/** Whether the pull request is one this may close at all: an open draft of the owner's, not kept. */
export function isCandidate(pr) {
  return (
    pr.state === "open" &&
    pr.draft === true &&
    pr.user?.login?.toLowerCase() === OWNER &&
    !(pr.labels ?? []).some((label) => label.name === KEEP_LABEL)
  );
}

/** The time of the pull request's last activity, in milliseconds; its opening when none since. */
export function lastActivity(pr, timeline) {
  let last = Date.parse(pr.created_at);
  for (const event of timeline) {
    for (const at of ACTIVITY[event.event]?.(event) ?? []) {
      const time = Date.parse(at ?? "");
      if (time > last) last = time;
    }
  }
  return last;
}

/** Whether to close it, and a line for the log. */
export function decide(pr, timeline, now) {
  if (!isCandidate(pr))
    return { close: false, why: "not an open draft of the owner's, or kept open" };
  const last = lastActivity(pr, timeline);
  const days = Math.floor((now - last) / 86_400_000);
  return {
    close: days >= DAYS,
    why: `last activity ${new Date(last).toISOString()}, ${days} days ago`,
  };
}
