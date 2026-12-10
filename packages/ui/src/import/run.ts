// Bringing bots over, without React's drawing: what the engine found, what each bot runs on, and
// the run itself, held by the shell so it carries on after the sheet is closed. The engine takes one
// agent a run, so bots on two agents go over as two runs, one after the other.
import type {
  ClawtrateBridge,
  EngineAgent,
  EngineAgentKind,
  EngineImport,
  ImportBotPreview,
  ImportProduct,
  ImportResult,
} from "@clawtrate/core";
import { useCallback, useEffect, useRef, useState } from "react";

/** A home the engine found, with its bots once read; `bots` is null for one it couldn't read. */
export type FoundHome = {
  id: string;
  product: ImportProduct;
  bots: ImportBotPreview[] | null;
};

export type Found = { status: "idle" | "looking" | "ready"; homes: FoundHome[] };

/** The agents' order, as the screens list them. */
const ORDER: readonly EngineAgentKind[] = ["claude", "codex"];

/** The agents signed in on the engine's computer, in order. */
export const readyAgents = (agents: readonly EngineAgent[]): EngineAgentKind[] =>
  ORDER.filter((agent) => agents.some((each) => each.agent === agent && each.state === "ready"));

/**
 * What a bot runs on, chosen for the person: its old model's maker decides (OpenAI's to Codex,
 * Anthropic's to Claude Code) when that agent is signed in here, else the first one that is.
 */
export function runsOn(
  model: string | undefined,
  ready: readonly EngineAgentKind[],
): EngineAgentKind | null {
  const named = model?.toLowerCase() ?? "";
  const maker: EngineAgentKind | null = /openai|gpt|codex|^o\d/.test(named)
    ? "codex"
    : /anthropic|claude/.test(named)
      ? "claude"
      : null;
  if (maker !== null && ready.includes(maker)) return maker;
  return ready[0] ?? null;
}

/** Whether a bot is ticked at first: every new one, and one already here only with something new. */
export function tickedAtFirst(bot: ImportBotPreview): boolean {
  if (!bot.before) return true;
  const since = bot.new;
  return since !== undefined && since.chats + since.skills + since.schedules + since.files > 0;
}

/** The homes' bots the first run counts, by product: readable homes only, zeros left out. */
export function foundByProduct(found: Found): { product: ImportProduct; bots: number }[] {
  const by = new Map<ImportProduct, number>();
  for (const home of found.homes) {
    const count = home.bots?.filter((bot) => !bot.before).length ?? 0;
    if (count > 0) by.set(home.product, (by.get(home.product) ?? 0) + count);
  }
  return [...by].map(([product, bots]) => ({ product, bots }));
}

/** Reads what the engine found once `enabled`, and again on `again`. */
export function useFound(bridge: ClawtrateBridge, enabled: boolean) {
  const [found, setFound] = useState<Found>({ status: "idle", homes: [] });
  const reads = useRef(0);
  const read = useCallback(async () => {
    const at = ++reads.current;
    let homes: FoundHome[] = [];
    try {
      const listed = await bridge.invoke({ type: "importHomes" });
      homes = await Promise.all(
        listed.map(async ({ id, product, readable }): Promise<FoundHome> => {
          if (!readable) return { id, product, bots: null };
          try {
            const preview = await bridge.invoke({ type: "importPreview", home: id });
            return { id, product, bots: preview.bots };
          } catch {
            return { id, product, bots: null };
          }
        }),
      );
    } catch {
      // Nowhere to look, or no answer: nothing found.
    }
    if (at === reads.current) setFound({ status: "ready", homes });
  }, [bridge]);
  const again = useCallback(() => {
    setFound((was) => ({ ...was, status: "looking" }));
    void read();
  }, [read]);
  const looked = useRef(false);
  useEffect(() => {
    if (!enabled || looked.current) return;
    looked.current = true;
    void read();
  }, [enabled, read]);
  return { found, again };
}

/** One bringing over, from its press to its end; `results` of each run that ended. */
export type BringRun = {
  home: string;
  product: ImportProduct;
  /** The bots chosen, in the home's order, each with what it runs on. */
  bots: (ImportBotPreview & { agent: EngineAgentKind })[];
  /** The agents whose runs are still to start. */
  queue: EngineAgentKind[];
  imports: string[];
  /** The run under way; null once all ended. */
  current: string | null;
  stopped: boolean;
  results: ImportResult[];
  /** Undo is removing the bots it made. */
  undoing: boolean;
};

/** Where each chosen bot is: here, under way with its chats read so far, or next. */
export function botStates(
  run: BringRun,
  running: EngineImport | undefined,
): ("here" | "next" | { done: number; total: number })[] {
  const landed = new Set(
    run.results.flatMap((result) =>
      result.bots.filter((bot) => bot.botId !== null).map((bot) => bot.source),
    ),
  );
  const ended = new Set(run.results.flatMap((result) => result.bots.map((bot) => bot.source)));
  const group = run.current === null ? [] : run.bots.filter((bot) => bot.agent === groupAgent(run));
  const live = running !== undefined && running.id === run.current ? running : undefined;
  return run.bots.map((bot) => {
    if (landed.has(bot.source)) return "here";
    if (ended.has(bot.source) || live === undefined) return "next";
    const at = group.indexOf(bot);
    if (at < 0 || at > live.bots.done) return "next";
    if (at < live.bots.done) return "here";
    const before = group.slice(0, at).reduce((total, each) => total + each.chats, 0);
    return { done: Math.max(0, Math.min(bot.chats, live.chats.done - before)), total: bot.chats };
  });
}

/** The agent of the run under way: the one before the queue's. */
const groupAgent = (run: BringRun): EngineAgentKind | undefined => {
  const started = ORDER.filter(
    (agent) => run.bots.some((bot) => bot.agent === agent) && !run.queue.includes(agent),
  );
  return started.at(-1);
};

/**
 * The shell's hold on a bringing over: start, stop, undo and clear, and the run itself, which goes
 * on to its next agent's run when one ends, whether or not the sheet is open.
 */
export function useBringOver(bridge: ClawtrateBridge, running: EngineImport | undefined) {
  const [run, setRun] = useState<BringRun | null>(null);
  const held = useRef<BringRun | null>(null);
  const checking = useRef(false);
  const put = useCallback((next: BringRun | null) => {
    held.current = next;
    setRun(next);
  }, []);

  /** Starts the queue's next agent's run, or ends the bringing over when none is left. */
  const next = useCallback(
    async (was: BringRun) => {
      const [agent, ...queue] = was.queue;
      if (agent === undefined || was.stopped) return put({ ...was, queue: [], current: null });
      const bots = was.bots.filter((bot) => bot.agent === agent).map((bot) => bot.source);
      try {
        const { importId } = await bridge.invoke({
          type: "importStart",
          home: was.home,
          bots,
          agent,
        });
        put({ ...was, queue, imports: [...was.imports, importId], current: importId });
      } catch {
        put({ ...was, queue: [], current: null });
      }
    },
    [bridge, put],
  );

  /** Whether the run under way has ended; if so, its result is kept and the next one starts. */
  const check = useCallback(async () => {
    const was = held.current;
    if (was?.current == null || checking.current) return;
    checking.current = true;
    try {
      const result = await bridge.invoke({ type: "importResult", importId: was.current });
      if (result.status === "running" || held.current !== was) return;
      await next({ ...was, results: [...was.results, result], current: null });
    } catch {
      // Asked again with the next shell.
    } finally {
      checking.current = false;
    }
  }, [bridge, next]);

  useEffect(() => {
    if (run?.current != null && running?.id !== run.current) void check();
  }, [running, run, check]);

  const start = useCallback(
    (home: string, product: ImportProduct, bots: BringRun["bots"]) => {
      const queue = ORDER.filter((agent) => bots.some((bot) => bot.agent === agent));
      const was: BringRun = {
        home,
        product,
        bots,
        queue,
        imports: [],
        current: null,
        stopped: false,
        results: [],
        undoing: false,
      };
      put(was);
      void next(was).then(() => check());
    },
    [put, next, check],
  );
  // Stop keeps what has landed; running it again finishes the rest.
  const stop = useCallback(() => {
    const was = held.current;
    if (was === null) return;
    put({ ...was, stopped: true, queue: [] });
    if (was.current !== null)
      void bridge.invoke({ type: "importStop", importId: was.current }).catch(() => {});
  }, [bridge, put]);
  // Undo removes the bots this bringing over made, with their chats and routines, and nothing
  // else; the sheet closes once it has.
  const undo = useCallback(async () => {
    const was = held.current;
    if (was === null || was.undoing) return;
    put({ ...was, undoing: true });
    const made = was.bots.filter((bot) => !bot.before).map((bot) => bot.source);
    for (const importId of was.imports)
      await bridge.invoke({ type: "importUndo", importId, sources: made }).catch(() => {});
  }, [bridge, put]);
  const clear = useCallback(() => put(null), [put]);
  return { run, start, stop, undo, clear };
}

export type BringOver = ReturnType<typeof useBringOver>;
