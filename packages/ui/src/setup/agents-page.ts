// Opening the engine's first-run page from elsewhere: Settings' row, and a chat's card for a turn
// its agent couldn't run, which opens it with that agent's row open. The shell takes it.
import type { EngineAgentKind } from "@clawtrate/core";

let handler: ((agent: EngineAgentKind | null) => void) | null = null;

/** How the shell takes a request to open the page; returns the way to forget it. */
export function setAgentsPageHandler(take: (agent: EngineAgentKind | null) => void): () => void {
  handler = take;
  return () => {
    if (handler === take) handler = null;
  };
}

/** Opens the page, with `agent`'s row open when one is named; false when no shell takes it. */
export function requestAgentsPage(agent: EngineAgentKind | null = null): boolean {
  if (!handler) return false;
  handler(agent);
  return true;
}
