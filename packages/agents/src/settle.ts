import type { AgentEvent, MessageEvent, RequestEvent, WorkItemEvent } from "./adapter.ts";

/**
 * Remembers what a turn left open, so every ending of a turn can close it. An adapter passes each
 * event it emits through `track`, and emits what `settle` returns before its `turn_ended`.
 */
export class OpenWork {
  #open = new Map<string, MessageEvent | WorkItemEvent | RequestEvent>();

  track(event: AgentEvent): void {
    if (event.type !== "message" && event.type !== "work_item" && event.type !== "request") return;
    const key = `${event.type}:${event.id}`;
    if (isOpen(event)) this.#open.set(key, event);
    else this.#open.delete(key);
  }

  /**
   * The events that close what the turn left open: a streaming message stops streaming, a running
   * work item is interrupted, an open request is dismissed, an approval as `unanswered`.
   */
  settle(turnId: string): AgentEvent[] {
    const closing: AgentEvent[] = [];
    for (const [key, event] of this.#open) {
      if (event.turnId !== turnId) continue;
      this.#open.delete(key);
      if (event.type === "message") closing.push({ ...event, streaming: false, unfinished: true });
      else if (event.type === "work_item") closing.push({ ...event, status: "interrupted" });
      else {
        const unanswered = event.kind === "approval" && { unanswered: true as const };
        closing.push({ ...event, status: "dismissed", ...unanswered });
      }
    }
    return closing;
  }
}

function isOpen(event: MessageEvent | WorkItemEvent | RequestEvent): boolean {
  if (event.type === "message") return event.streaming;
  if (event.type === "work_item") return event.status === "running";
  return event.status === "open";
}
