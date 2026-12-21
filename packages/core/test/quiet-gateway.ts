// A gateway for the quiet-line reads (F-560, F-590): a task list and histories the test writes
// into as the gateway does. A row written moves its task's `updatedAt` after it and becomes its
// preview, but no `sessions.changed` says so; the list is read again on the next event
// (docs/research/skill-notes.md). The rows are the shape development gateways return.

export const PIP_KEY = "agent:pip:trail";
/** The gateway's clock: rows and the list are its times. */
export const T = 1_790_000_000_000;
const REVIEW = "0357efcc-6ce0-4f3f-9f39-c9cd6905189a";
const NOTE_KEY = `skill-workshop-notice:skill-workshop-review:${REVIEW}`;
export const NOTE_TEXT =
  '💾 Learned: created `trail-check` (check the trail before a hike). Say "undo" to revert this skill change.';
/** The gateway's preview of the note: its code marks taken off. */
export const NOTE_LISTED =
  '💾 Learned: created trail-check (check the trail before a hike). Say "undo" to revert this skill change.';

/** The note as OpenClaw 2026.11.10 writes it, with the skill workshop's mark, unless `marked` is false. */
export const note = (at: number, marked = true) => ({
  role: "assistant",
  content: [{ type: "text", text: NOTE_TEXT }],
  api: "openclaw-transcript",
  provider: "openclaw",
  model: "delivery-mirror",
  stopReason: "stop",
  timestamp: at,
  idempotencyKey: NOTE_KEY,
  __openclaw: { id: `n-${at}`, idempotencyKey: NOTE_KEY, recordTimestampMs: at },
  ...(marked
    ? {
        openclawDeliveryMirror: {
          kind: "plugin-notice",
          pluginId: "skill-workshop",
          type: "skills-changed",
          data: {
            agentId: "pip",
            runId: `skill-workshop-review:${REVIEW}`,
            skills: [
              { name: "trail-check", action: "created", summary: "check the trail before a hike" },
            ],
          },
        },
      }
    : {}),
});

export const reply = (text: string, at: number) => ({
  role: "assistant",
  content: [{ type: "text", text }],
  api: "openai-completions",
  provider: "scripted",
  model: "dev-1",
  timestamp: at,
  __openclaw: { id: `a-${at}`, runId: `r-${at}`, recordTimestampMs: at },
});

/** An update this device's press made and followed, whose notice the gateway wrote (F-590). */
export const RUN = "3f2b8c1d-4e5a-4b6c-8d7e-9f0a1b2c3d4e";
export const UPDATE_TEXT = "✅ OpenClaw updated.";
export const updateNotice = (at: number) => ({
  role: "assistant",
  content: [{ type: "text", text: UPDATE_TEXT }],
  api: "openclaw-transcript",
  provider: "openclaw",
  model: "delivery-mirror",
  stopReason: "stop",
  timestamp: at,
  idempotencyKey: `update-run-finished:${RUN}`,
  __openclaw: { id: `u-${at}`, idempotencyKey: `update-run-finished:${RUN}` },
});
