// The scripted agent behind a session that has to start anew before it takes its first message, as
// Codex does once its settings changed (#6335): the program before is still ending, or the new one
// says nothing yet. A Stop meanwhile ends the start as an adapter does: the turn stops with
// nothing given, and the session stays open.
import type { AgentAdapter, AgentEvent, ScriptedAgent } from "@clawtrate/agents";

/** `agent` takes its first message once `anew` resolves; `program.starting` says it waits for that. */
export function startsAnew(agent: ScriptedAgent, anew: Promise<void>) {
  const program = { starting: false };
  let first = true;
  const adapter: AgentAdapter = {
    kind: "scripted",
    capabilities: () => agent.capabilities(),
    async openSession(input) {
      const session = await agent.openSession(input);
      const listeners = new Set<(event: AgentEvent) => void>();
      const stop = new AbortController();
      return {
        subscribe(listener) {
          listeners.add(listener);
          const off = session.subscribe(listener);
          return () => {
            listeners.delete(listener);
            off();
          };
        },
        async startTurn(turn) {
          if (first) {
            first = false;
            program.starting = true;
            const stopped = new Promise((resolve) =>
              stop.signal.addEventListener("abort", resolve),
            );
            await Promise.race([anew, stopped]);
            program.starting = false;
            if (stop.signal.aborted) {
              const ended = {
                type: "turn_ended",
                turnId: turn.turnId,
                outcome: "stopped",
              } as const;
              for (const listener of [...listeners]) listener(ended);
              return;
            }
          }
          return session.startTurn(turn);
        },
        steerTurn: (steer) => session.steerTurn(steer),
        async interruptTurn() {
          if (program.starting) stop.abort();
          else await session.interruptTurn();
        },
        respond: (answer) => session.respond(answer),
        close: () => session.close(),
      };
    },
  };
  return { adapter, program };
}
