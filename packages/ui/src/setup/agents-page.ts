// Opening the engine's first-run page from elsewhere: Settings' row, and a chat's card for a turn
// its agent couldn't run, which opens it with that agent's row open. The shell takes it. Opened
// from Providers' Sign in, it goes back to Providers when it closes, and closes by itself once the
// record shows that agent signed in.
import type { EngineAgent, EngineAgentKind } from "@clawtrate/core";

/** Where it was opened from, when closing it leads back there. */
export type AgentsPageFrom = "providers";

/** The page as the shell holds it: its agent's row open, `first` from the welcome. */
export type AgentsPage = { open: EngineAgentKind | null; first?: true; from?: AgentsPageFrom };

let handler: ((agent: EngineAgentKind | null, from: AgentsPageFrom | null) => void) | null = null;

/** How the shell takes a request to open the page; returns the way to forget it. */
export function setAgentsPageHandler(
  take: (agent: EngineAgentKind | null, from: AgentsPageFrom | null) => void,
): () => void {
  handler = take;
  return () => {
    if (handler === take) handler = null;
  };
}

/**
 * Opens the page, with `agent`'s row open when one is named and `from` where it goes back to; false
 * when no shell takes it.
 */
export function requestAgentsPage(
  agent: EngineAgentKind | null = null,
  from: AgentsPageFrom | null = null,
): boolean {
  if (!handler) return false;
  handler(agent, from);
  return true;
}

/** The page a request opens: `from` kept only when it says where to go back to. */
export const pageOf = (agent: EngineAgentKind | null, from: AgentsPageFrom | null): AgentsPage =>
  from === null ? { open: agent } : { open: agent, from };

/** Closed, it goes back to Settings › Providers only when it was opened from there. */
export const backToProviders = (page: AgentsPage | false | null): boolean =>
  page !== false && page !== null && page.from === "providers";

/** Opened from Providers at an agent the record now shows signed in: it closes by itself. */
export const signedInBack = (
  page: AgentsPage | false | null,
  agents: readonly Pick<EngineAgent, "agent" | "state">[],
): boolean =>
  backToProviders(page) &&
  page !== false &&
  page !== null &&
  page.open !== null &&
  agents.some((each) => each.agent === page.open && each.state === "ready");
