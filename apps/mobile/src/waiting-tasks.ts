import type { ClawtrateState } from "@clawtrate/core";
import type { EngineClient } from "@clawtrate/engine-client";
import { useEffect, useRef } from "react";

/**
 * Follows each task that runs or waits, so the app can show its state. These follows only watch
 * it: a reply there is marked unread unless its chat is open (#4268).
 */
export function useWaitingTasks(
  state: ClawtrateState,
  workClient: Pick<EngineClient, "follow" | "unfollow"> | undefined,
) {
  const following = useRef(new Set<string>());

  // A task can have several requests, including an older one while a newer turn runs.
  // The engine client counts these follows separately from the viewer's open chats.
  useEffect(() => {
    if (!workClient) return;
    const keys = new Set(
      Object.values(state.tasksByBot).flatMap((tasks) =>
        tasks.filter((t) => ["waiting", "running", "queued"].includes(t.status)).map((t) => t.key),
      ),
    );
    for (const key of following.current) if (!keys.has(key)) workClient.unfollow(key, true);
    for (const key of keys) if (!following.current.has(key)) workClient.follow(key, true);
    following.current = keys;
  }, [state.tasksByBot, workClient]);
  useEffect(
    () => () => {
      for (const key of following.current) workClient?.unfollow(key, true);
      following.current.clear();
    },
    [workClient],
  );
}
