// Opening the engine's first-run page from elsewhere: Settings' row, and a chat's card for a turn
// its agent couldn't run, which opens it with that agent's row open. The shell takes it. Opened
// from Providers' Sign in, it goes back to Providers when it closes, and closes by itself once the
// record shows that agent turn signed in while it is open. Opened from New bot's Set up, it goes
// back to New bot when it closes. Another engine, or none, forgets the way back.
import type { EngineAgent, EngineAgentKind } from "@clawtrate/core";

/** Where it was opened from, when closing it leads back there. */
export type AgentsPageFrom = "providers" | "new-bot";

/**
 * The page as the shell holds it: its agent's row open, `first` from the welcome. Opened from
 * Providers: the engine it was opened on (`on`), and `seenOut` once the record has shown its agent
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
export const pageOf = (agent: EngineAgentKind | null, from: AgentsPageFrom | null): AgentsPage =>
  from === null ? { open: agent } : { open: agent, from };

/** Closed, it goes back to Settings › Providers only when it was opened from there. */
export const backToProviders = (page: AgentsPage | false | null): boolean =>
  page !== false && page !== null && page.from === "providers";

type Rows = readonly Pick<EngineAgent, "agent" | "state">[];

/**
 * The page as the record now leaves it, the same page when nothing changes. Opened from Providers,
 * it keeps the engine it was opened on, `on`, and notes when its agent shows not signed in; on
 * another engine, or with no agents' rows, the way back is forgotten.
 */
export function settledPage(
  page: AgentsPage | false | null,
  on: string | null,
  agents: Rows,
): AgentsPage | false | null {
  if (page === false || page === null || page.from === undefined) return page;
  if (agents.length === 0 || (page.on !== undefined && page.on !== on)) {
    const { from: _from, on: _on, seenOut: _seenOut, ...rest } = page;
    return rest;
  }
  const state = agents.find((each) => each.agent === page.open)?.state;
  const out = page.seenOut === true || (state !== undefined && state !== "ready");
  if (page.on !== undefined && out === (page.seenOut === true)) return page;
  return { ...page, on: page.on === undefined ? on : page.on, ...(out ? { seenOut: true } : {}) };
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
