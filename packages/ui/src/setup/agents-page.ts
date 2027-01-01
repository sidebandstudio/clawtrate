// Opening the engine's first-run page from elsewhere: Settings' row, and a chat's card for a turn
// its agent couldn't run, which opens it with that agent's row open. The shell takes it. Opened
// from Providers' Sign in, it goes back to Providers when it closes, and closes by itself once the
// record shows that agent turn signed in while it is open. Opened from New bot's Set up, it goes
// back to New bot when it closes. Switching computers closes the page.
import type { EngineAgent, EngineAgentKind } from "@clawtrate/core";

/** Where it was opened from, when closing it leads back there. */
export type AgentsPageFrom = "providers" | "new-bot";

/**
 * The page as the shell holds it: its agent's row open, `first` from the welcome. `on` is the
 * engine it was opened on, and `seenOut` says, from Providers, that the record has shown its agent
 * not signed in while it is open.
 */
export type AgentsPage = {
  open: EngineAgentKind | null;
  first?: true;
  from?: AgentsPageFrom;
  on?: string | null;
  seenOut?: true;
};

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
export const pageOf = (
  agent: EngineAgentKind | null,
  from: AgentsPageFrom | null,
  on: string | null,
): AgentsPage => (from === null ? { open: agent, on } : { open: agent, from, on });

/** Closed, it goes back to Settings › Providers only when it was opened from there. */
export const backToProviders = (page: AgentsPage | false | null): boolean =>
  page !== false && page !== null && page.from === "providers";

type Rows = readonly Pick<EngineAgent, "agent" | "state">[];

/**
 * Keep the original computer through an empty list so a later switch still closes setup. Opened
 * before any computer answered, it takes the first one that does as its own.
 */
export function settledPage(
  page: AgentsPage | false | null,
  on: string | null,
  agents: Rows,
): AgentsPage | false | null {
  if (!page || page.first) return page;
  if (on !== null && page.on !== on) return page.on === null ? { ...page, on } : false;
  if (agents.length === 0) {
    if (page.from === undefined) return page;
    const { from: _from, seenOut: _seenOut, ...rest } = page;
    return rest;
  }
  if (page.from === undefined || page.seenOut) return page;
  const state = agents.find((each) => each.agent === page.open)?.state;
  return state !== undefined && state !== "ready" ? { ...page, seenOut: true } : page;
}

/**
 * Opened from Providers, its agent shown not signed in while it was open, and now signed in: it
 * closes by itself. Never on opening, whatever the record said then.
 */
export const signedInBack = (page: AgentsPage | false | null, agents: Rows): boolean =>
  page !== false &&
  page !== null &&
  backToProviders(page) &&
  page.seenOut === true &&
  page.open !== null &&
  agents.some((each) => each.agent === page.open && each.state === "ready");
