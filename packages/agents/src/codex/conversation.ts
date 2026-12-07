// Starting a conversation with Codex, or resuming one; a resume of one Codex no longer has
// starts a new one in its place.

import type { OpenSessionInput } from "../adapter.ts";
import type { ThreadStartResponse } from "./protocol/v2/ThreadStartResponse.ts";
import { RpcError, type Rpc } from "./rpc.ts";

/** Codex settings every conversation gets, as the recordings show them. */
const THREAD_CONFIG = {
  "tools.update_plan.enabled": true,
  // Gives slow-starting tool servers time before the first model request.
  mcp_optional_startup_grace_ms: 10_000,
  "features.concurrent_reasoning_summaries": true,
};

export async function openConversation(
  rpc: Rpc,
  input: OpenSessionInput,
): Promise<{ readonly threadId: string; readonly gone: boolean }> {
  const { cwd, model, instructions, resumeSessionId } = input;
  const params = {
    config: THREAD_CONFIG,
    cwd,
    ...(model ? { model } : {}),
    ...(instructions ? { developerInstructions: instructions } : {}),
  };
  if (resumeSessionId) {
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
    if (resumed) return { threadId: resumed.thread.id, gone: false };
  }
  const { thread } = await rpc.request<ThreadStartResponse>("thread/start", params);
  return { threadId: thread.id, gone: Boolean(resumeSessionId) };
}

/** Codex's answer when the conversation to resume no longer exists. */
function conversationGone(error: unknown): boolean {
  return (
    error instanceof RpcError &&
    error.code === -32600 &&
    /^thread not found|no rollout found/i.test(error.message)
  );
}
