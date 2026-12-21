// Whether a bot can start tasks of its own, from the tools the agent reports for one of
// the bot's tasks (#532). The bot's settings say so when it can't, and change nothing.

// It imports nothing: `state-bounds.ts` imports its bound, so an import here could close a cycle.

/** The gateway's reason a task's bot can't start tasks (`toolAccess` labels, joined), at most. */
export const MAX_START_TASKS_REASON_CHARS = 256;

/** The gateway's tool a bot starts a task with. */
export const START_TASK_TOOL = "sessions_spawn";

/**
 * The tool OpenClaw 2026.11.10 adds for a task a person asks a bot to start: a visible task, as
 * `sessions_spawn {visible: true}` makes, under the gateway's same rules. 2026.10.6 has none.
 */
export const CREATE_TASK_TOOL = "sessions_create";

/**
 * Whether the task's bot has the tool, and when it hasn't, the gateway's reason: the labels
 * `toolAccess` gives it (for example "Not included in tools.allow"), or null when it gives none.
 */
export type StartTasks = { can: boolean; reason: string | null };

/**
 * What the bot's tasks say, preferring its main conversation: a task a bot started can lose
 * the tool at the gateway's depth limit, which says nothing about the bot. Null until one of
 * them has been read.
 */
export function botStartTasks(
  botId: string,
  transcripts: Readonly<
    Record<string, { startTasks?: StartTasks | null; loadedAt?: number | null }>
  >,
): StartTasks | null {
  const main = transcripts[`agent:${botId}:main`]?.startTasks;
  if (main) return main;
  let latest: { at: number; value: StartTasks } | null = null;
  for (const [key, transcript] of Object.entries(transcripts)) {
    if (!key.startsWith(`agent:${botId}:`) || !transcript.startTasks) continue;
    const at = transcript.loadedAt ?? 0;
    if (!latest || at > latest.at) latest = { at, value: transcript.startTasks };
  }
  return latest?.value ?? null;
}
