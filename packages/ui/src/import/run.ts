// Bringing bots over, without React's drawing: what the engine found, what each bot runs on, and
// the run itself, held by the shell so it carries on after the sheet is closed. The engine takes one
// agent a run, so bots on two agents go over as two runs, one after the other.
import {
  defaultAvatar,
  pictureWithChoice,
  type AvatarChoice,
  type ClawtrateBridge,
  type ConnectionState,
  type EngineAgent,
  type EngineAgentKind,
  type EngineImport,
  type ImportBotPreview,
  type ImportHome,
  type ImportProduct,
  type ImportResult,
} from "@clawtrate/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { BRING_WORDS, leftGroups } from "./words.ts";

/** A 1×1 clear PNG, to carry a creature's choice: Clawtrate draws the creature, not the pixel. */
const BLANK_PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgAAIAAAUAAXpeqz8AAAAASUVORK5CYII=";

/**
 * The creature a bot is listed as and, with no picture of its own, brought over as: the one the
 * earlier app drew for its id there, the last part of its source.
 */
export const listedCreature = (source: string): AvatarChoice =>
  defaultAvatar(source.split(":").slice(2).join(":"));

/** `listedCreature` as a PNG with the choice inside, or null when it can't be written. */
export const creatureOf = (source: string): string | null =>
  pictureWithChoice(BLANK_PNG, listedCreature(source));

/** What a bringing over sends for `sources`: each creature's PNG, as base64; none that failed. */
export function listedPictures(sources: readonly string[]): Record<string, string> {
  const pictures: Record<string, string> = {};
  for (const source of sources) {
    const url = creatureOf(source);
    if (url !== null) pictures[source] = url.slice(url.indexOf(",") + 1);
  }
  return pictures;
}

/** A home the engine found, with its bots once read; `bots` is null for one it couldn't read. */
export type FoundHome = {
  id: string;
  product: ImportProduct;
  /** Its folder's name, which names a home that isn't its product's default. */
  name: string;
  bots: ImportBotPreview[] | null;
  /** Why it can't be read, when the engine says. */
  why?: "folder" | "settings";
  /** A folder the person chose, which goes with each call about it. */
  path?: string;
};

/** A home the sheet shows as a row: one that can't be read, or one with bots. */
export const shownHome = (home: FoundHome) => home.bots === null || home.bots.length > 0;

/**
 * What was found. `failed`: the last read got no answer and no row was showing, so the sheet
 * says it couldn't check instead of "nothing found"; `status` stays what it was for the first run.
 */
export type Found = {
  status: "idle" | "looking" | "ready";
  homes: FoundHome[];
  failed?: boolean;
};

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
    : /anthropic|claude|opus|sonnet|haiku/.test(named)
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

/** How long a look waits for the engine to list its homes, or read a home's bots. */
export const LOOK_WAIT_MS = 30_000;

/** A look's request that gives up after `LOOK_WAIT_MS`, as one that got no answer. */
function inTime<T>(promise: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("no answer")), LOOK_WAIT_MS);
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

/**
 * A home listed, then its bots read: none when it can't be read, saying why when the engine does.
 * `unanswered` hears of a read of its bots that failed or got no answer, by the home's id.
 */
async function previewed(
  bridge: ClawtrateBridge,
  home: ImportHome,
  path?: string,
  unanswered?: (home: string) => void,
): Promise<FoundHome> {
  const { id, product, name, readable, why } = home;
  const at = { id, product, name, ...(path === undefined ? {} : { path }) };
  if (!readable) return { ...at, bots: null, ...(why === undefined ? {} : { why }) };
  try {
    const preview = await inTime(
      bridge.invoke({ type: "importPreview", home: id, ...(path === undefined ? {} : { path }) }),
    );
    return { ...at, bots: preview.bots };
  } catch {
    unanswered?.(id);
    return { ...at, bots: null };
  }
}

/** What a chosen folder that brought nothing says under Choose folder. */
export type ChosenNote = "refused" | "empty" | "failed" | "interrupted";

/**
 * The engine's refusal of a chosen folder, its `CHOSEN_REFUSED` (held equal by a test), found
 * inside the message as it arrives over the desktop's IPC and the web host's socket. Any other
 * rejection is the check failing, not the folder.
 */
export const ENGINE_CHOSEN_REFUSED = "That folder isn't an OpenClaw or Hermes home of yours.";

export const connectedEngine = (connection: ConnectionState): string | null =>
  connection.engine && connection.status === "connected"
    ? `${connection.gatewayId}#${connection.target}`
    : null;

/**
 * Reads what the engine found once `enabled` and connected to it (`engine`: the engine the app is
 * connected to now, null while it isn't), again on each other engine it connects to, and again on
 * `again`, with the folders the person chose (`choose`), each read again as found ones are; one the
 * engine refuses is not kept. Nothing is read while the app isn't connected. A read that failed or
 * got no answer is not "nothing found": what this engine showed stays, a home whose bots didn't
 * answer keeps the bots it showed, and the engine is read again once the app is connected again.
 */
export function useFound(bridge: ClawtrateBridge, enabled: boolean, engine: string | null) {
  const [found, setFound] = useState<Found>({ status: "idle", homes: [] });
  const reads = useRef(0);
  const chosen = useRef<string[]>([]);
  /** The engine whose homes `found` holds; null before any. */
  const shownOn = useRef<string | null>(null);
  /** The engine last read whole; null after a read that failed or a home that didn't answer. */
  const readOn = useRef<string | null>(null);
  const read = useCallback(
    async (on: string) => {
      const moved = () => connectedEngine(bridge.getState().connection) !== on;
      if (moved()) return;
      const at = ++reads.current;
      readOn.current = null;
      if (on !== shownOn.current) {
        // Another engine's homes are not this one's, nor are the folders chosen on it: none shows
        // while this one is read.
        if (shownOn.current !== null) chosen.current = [];
        shownOn.current = on;
        setFound({ status: "looking", homes: [] });
      }
      const missed = new Set<string>();
      const unanswered = (home: string) => missed.add(home);
      let homes: FoundHome[];
      try {
        const listed = await inTime(bridge.invoke({ type: "importHomes" }));
        if (moved()) return;
        homes = await Promise.all(
          listed.map((home) => previewed(bridge, home, undefined, unanswered)),
        );
      } catch {
        // Nowhere to look, or no answer: not "nothing found". What this engine showed stays.
        if (at !== reads.current || moved()) return;
        setFound((was) =>
          was.homes.some(shownHome)
            ? { status: "ready", homes: was.homes }
            : { status: was.homes.length > 0 ? "ready" : "idle", homes: was.homes, failed: true },
        );
        return;
      }
      for (const path of chosen.current) {
        if (moved()) return;
        try {
          const [home] = await inTime(bridge.invoke({ type: "importHomes", path }));
          if (moved()) return;
          if (home !== undefined && !homes.some((each) => each.id === home.id))
            homes.push(await previewed(bridge, home, path, unanswered));
        } catch {
          // No longer a home of the person's: left out.
        }
      }
      if (at !== reads.current || moved()) return;
      readOn.current = missed.size === 0 ? on : null;
      // A home whose bots didn't answer keeps the bots this engine showed for it.
      setFound((was) => ({
        status: "ready",
        homes: homes.map((home) =>
          missed.has(home.id) ? (was.homes.find((each) => each.id === home.id) ?? home) : home,
        ),
      }));
    },
    [bridge],
  );
  /**
   * The home in a folder the person chose, read with the rest, by its id; "refused" when the
   * engine refuses the folder, "empty" when it has no bots, "failed" when it couldn't be asked,
   * and null when the app moved to another engine. None of these folders is kept.
   */
  const choose = useCallback(
    async (path: string): Promise<{ home: string } | Exclude<ChosenNote, "interrupted"> | null> => {
      // The picker answers whenever the person closes it, and the bridge reads on whichever engine
      // is connected by then: a folder chosen on one engine is never read on another (#2381).
      const moved = () => connectedEngine(bridge.getState().connection) !== engine;
      if (engine === null || moved()) return null;
      let home: ImportHome | undefined;
      try {
        home = (await bridge.invoke({ type: "importHomes", path }))[0];
      } catch (error) {
        if (moved()) return null;
        return error instanceof Error && error.message.includes(ENGINE_CHOSEN_REFUSED)
          ? "refused"
          : "failed";
      }
      if (moved()) return null;
      if (home === undefined) return "refused";
      const { bots } = await previewed(bridge, home, path);
      if (moved()) return null;
      if (bots?.length === 0) return "empty";
      const added = !chosen.current.includes(path);
      if (added) chosen.current = [...chosen.current, path];
      await read(engine);
      if (!moved()) return { home: home.id };
      if (added && shownOn.current === engine)
        chosen.current = chosen.current.filter((folder) => folder !== path);
      return null;
    },
    [bridge, read, engine],
  );
  const again = useCallback(() => {
    if (engine === null || connectedEngine(bridge.getState().connection) !== engine) return;
    setFound((was) => ({ status: "looking", homes: was.homes }));
    void read(engine);
  }, [bridge, read, engine]);
  useEffect(() => {
    // Once connected, on each other engine, and again after a read that wasn't whole.
    if (!enabled || engine === null || readOn.current === engine) return;
    void read(engine);
  }, [enabled, engine, read]);
  return { found, again, choose };
}

/** One bringing over, from its press to its end; `results` of each run that ended. */
export type BringRun = {
  home: string;
  /** The folder the person chose, for a home there. */
  path?: string;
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

/**
 * What the notice says when a run ended with its sheet closed: how many came, and what stayed
 * behind; or that it stopped partway, offering Try again. Nothing after Stop, the person's own.
 */
export function noticeOf(run: BringRun | null): { text: string; partway: boolean } | null {
  if (run === null || run.current !== null || run.queue.length > 0 || run.stopped) return null;
  const results = run.results.flatMap((result) => result.bots);
  const here = results.filter((bot) => bot.botId !== null).length;
  if (run.results.length === 0 || run.results.some((result) => result.status !== "done"))
    return { text: BRING_WORDS.noticePartway(here, run.bots.length), partway: true };
  const left: Record<string, number> = {};
  for (const bot of results)
    for (const [code, n] of Object.entries(bot.left)) left[code] = (left[code] ?? 0) + n;
  const { total } = leftGroups(left, run.product);
  return { text: BRING_WORDS.noticeDone(here, run.product, total), partway: false };
}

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
/**
 * How long a run that read as running is read again after, while the shell doesn't show it running:
 * it may have started and ended between two shells, and then no shell would ask.
 */
export const RECHECK_MS = 1_000;

export function useBringOver(bridge: ClawtrateBridge, running: EngineImport | undefined) {
  const [run, setRun] = useState<BringRun | null>(null);
  const held = useRef<BringRun | null>(null);
  const checking = useRef(false);
  const askedAgain = useRef(false);
  /** The import the shell shows running, as of the last draw. */
  const shown = useRef(running);
  /** The one read again that waits (`RECHECK_MS`), if any. */
  const recheck = useRef<ReturnType<typeof setTimeout> | null>(null);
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
      const pictures = listedPictures(bots);
      try {
        const { importId } = await bridge.invoke({
          type: "importStart",
          home: was.home,
          ...(was.path === undefined ? {} : { path: was.path }),
          bots,
          agent,
          pictures,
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
    // Asked while a read is out, it reads again after: the run may have ended after that read was
    // answered, and no later shell would ask.
    if (checking.current) {
      askedAgain.current = true;
      return;
    }
    checking.current = true;
    let unshown = false;
    try {
      do {
        askedAgain.current = false;
        unshown = false;
        const was = held.current;
        if (was?.current == null) return;
        try {
          const result = await bridge.invoke({ type: "importResult", importId: was.current });
          if (result.status !== "running") {
            if (held.current === was)
              await next({ ...was, results: [...was.results, result], current: null });
          } else unshown = shown.current?.id !== was.current;
        } catch {
          // Asked again with the next shell.
        }
      } while (askedAgain.current);
    } finally {
      checking.current = false;
      // Running, and not in the shell: its end may come with no shell to say so.
      if (unshown && recheck.current === null)
        recheck.current = setTimeout(() => {
          recheck.current = null;
          void check();
        }, RECHECK_MS);
    }
  }, [bridge, next]);

  useEffect(() => {
    shown.current = running;
  }, [running]);

  useEffect(() => {
    if (run?.current != null && running?.id !== run.current) void check();
  }, [running, run, check]);

  const start = useCallback(
    (home: string, product: ImportProduct, bots: BringRun["bots"], path?: string) => {
      const queue = ORDER.filter((agent) => bots.some((bot) => bot.agent === agent));
      const was: BringRun = {
        home,
        ...(path === undefined ? {} : { path }),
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
  // Try again brings only what's missing: the same bots, the engine adding only what isn't here;
  // the ones already here are no longer this run's to undo.
  const retry = useCallback(() => {
    const was = held.current;
    if (was === null) return;
    const here = new Set(
      was.results.flatMap((result) =>
        result.bots.filter((bot) => bot.botId !== null).map((bot) => bot.source),
      ),
    );
    start(
      was.home,
      was.product,
      was.bots.map((bot) => (here.has(bot.source) ? { ...bot, before: true } : bot)),
      was.path,
    );
  }, [start]);
  return { run, start, stop, undo, clear, retry };
}

export type BringOver = ReturnType<typeof useBringOver>;
