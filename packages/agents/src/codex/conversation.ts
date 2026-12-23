// Starting a conversation with Codex, or resuming one; a resume of one Codex no longer has
// starts a new one in its place.

import type { OpenSessionInput, SessionEvent } from "../adapter.ts";
import type { ThreadStartResponse } from "./protocol/v2/ThreadStartResponse.ts";
import { RpcError, type Rpc } from "./rpc.ts";

/** How long a conversation's first model request waits for tool servers still starting. */
export const TOOL_SERVERS_GRACE_MS = 10_000;

/** Codex settings every conversation gets, as the recordings show them. */
const THREAD_CONFIG = {
  "tools.update_plan.enabled": true,
  // Gives slow-starting tool servers time before the first model request.
  mcp_optional_startup_grace_ms: TOOL_SERVERS_GRACE_MS,
  "features.concurrent_reasoning_summaries": true,
};

/** The conversation's id, and what Codex said it runs on: its model, effort and service tier. */
export interface Opened {
  readonly threadId: string;
  readonly gone: boolean;
  readonly ran: Pick<SessionEvent, "model" | "effort" | "tier">;
}

const ranOn = (answer: ThreadStartResponse): Opened["ran"] => ({
  ...(answer.model ? { model: answer.model } : {}),
  ...(answer.reasoningEffort ? { effort: answer.reasoningEffort } : {}),
  ...(answer.serviceTier ? { tier: answer.serviceTier } : {}),
});

export async function openConversation(rpc: Rpc, input: OpenSessionInput): Promise<Opened> {
  const { cwd, model, instructions, resumeSessionId } = input;
  const params = {
    config: THREAD_CONFIG,
    cwd,
    ...(model ? { model } : {}),
    ...(instructions ? { developerInstructions: instructions } : {}),
  };
  if (resumeSessionId) {
    input.beforeActing?.();
    const resumed = await rpc
      .request<ThreadStartResponse>("thread/resume", {
        ...params,
        threadId: resumeSessionId,
        excludeTurns: true,
      })
      .catch((error: unknown) => {
        if (conversationGone(error)) return null;
        throw error;
      });
    if (resumed) return { threadId: resumed.thread.id, gone: false, ran: ranOn(resumed) };
  }
  input.beforeActing?.();
  const started = await rpc.request<ThreadStartResponse>("thread/start", params);
  return { threadId: started.thread.id, gone: Boolean(resumeSessionId), ran: ranOn(started) };
}

/** Codex's answer when the conversation to resume no longer exists. */
function conversationGone(error: unknown): boolean {
  return (
    error instanceof RpcError &&
    error.code === -32600 &&
    /^thread not found|no rollout found/i.test(error.message)
  );
}
