// Bringing bots over, without React's drawing: what the engine found, what each bot runs on, and
// the run itself, held by the shell so it carries on after the sheet is closed. The engine takes one
// agent a run, so bots on two agents go over as two runs, one after the other.
import {
  defaultAvatar,
  HostReplyLost,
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
  type ReadStamp,
} from "@clawtrate/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { botListStamp } from "../stamp.ts";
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
export type ChosenNote = "refused" | "link" | "missing" | "empty" | "failed" | "interrupted";

/**
 * The engine's refusal of a chosen folder, its `CHOSEN_REFUSED` (held equal by a test), found
 * inside the message as it arrives over the desktop's IPC and the web host's socket. Any other
 * rejection is the check failing, not the folder.
 */
export const ENGINE_CHOSEN_REFUSED = "That folder isn't an OpenClaw or Hermes home of yours.";
/** Its `CHOSEN_LINK` and `CHOSEN_MISSING`; an older engine says neither. */
export const ENGINE_CHOSEN_LINK = `${ENGINE_CHOSEN_REFUSED} A folder on its path is a link.`;
export const ENGINE_CHOSEN_MISSING = `${ENGINE_CHOSEN_REFUSED} Nothing is at that path.`;

/** The note for a chosen folder's rejection, by the engine's sentence in it. */
function refusalNote(error: unknown): Exclude<ChosenNote, "empty" | "interrupted"> {
  const said = error instanceof Error ? error.message : "";
  if (said.includes(ENGINE_CHOSEN_LINK)) return "link";
  if (said.includes(ENGINE_CHOSEN_MISSING)) return "missing";
  return said.includes(ENGINE_CHOSEN_REFUSED) ? "refused" : "failed";
}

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
   * The home in a folder the person chose, read with the rest, by its id; "refused", "link" or
   * "missing" when the engine refuses the folder, "empty" when it has no bots, "failed" when it
   * couldn't be asked, and null when the app moved to another engine. None of these folders is
   * kept.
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
        return refusalNote(error);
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
  /** An agent's run was asked to start and hasn't answered: not ended, even when stopped. */
  starting?: boolean;
  /** The engine it is on: its choices are that engine's homes and bots. */
  on?: string | null;
  /**
   * An agent's run was asked to start and the engine never confirmed whether it did, nor gave its
   * id: nothing more is done for this bringing over, and the shell's notice says so.
   */
  unconfirmed?: boolean;
  /**
   * An agent's run, by its id, whose reads kept failing: whether it finished isn't known. Nothing
   * more starts, nothing of it is undone, and it is read again only when the person asks.
   */
  unsettled?: string;
  /** The notice for a run whose end couldn't be read was put away; the run and its id stay. */
  noticeHidden?: boolean;
  /** A Stop the engine didn't take: the run still running, or not known whether it stopped. */
  stopNote?: "running" | "unsure";
  /**
   * The bots Undo removed, or found gone, or already here and rid of the chats the run added to
   * them, by source: never undone again by a later press.
   */
  went?: string[];
  /** The chats an Undo left, written in since they came: said once Undo is done. */
  kept?: number;
  /** The chats an Undo left, changed here since they came: said once Undo is done. */
  changed?: number;
  /** The bots Undo sent a removal for, of the bot or a chat, that the engine never confirmed. */
  unsure?: string[];
  /** An Undo that stopped before it finished: how many of the bots it was to remove went. */
  undone?: { removed: number; total: number };
};

/**
 * The removals Undo sent that the engine never confirmed: by the bot's name when there is one, and
 * as chats when one is a bot already here.
 */
export function unsureLine(run: BringRun): string {
  const unsure = run.bots.filter((bot) => (run.unsure ?? []).includes(bot.source));
  const name = unsure.length === 1 ? unsure[0]!.name.trim() || null : null;
  return BRING_WORDS.removalUnsure(
    name,
    unsure.some((bot) => bot.before),
  );
}

/** Whether a bringing over has ended: nothing under way, next, or still starting. */
export const runEnded = (run: BringRun): boolean =>
  run.current === null &&
  run.queue.length === 0 &&
  run.starting !== true &&
  run.unsettled === undefined;

/**
 * What the notice says when a run ended with its sheet closed: how many came, and what stayed
 * behind; or that it stopped partway, offering Try again. Nothing after Stop, the person's own.
 */
export function noticeOf(run: BringRun | null): { text: string; partway: boolean } | null {
  if (run === null || !runEnded(run) || run.stopped || run.unconfirmed === true) return null;
  // An Undo under way, or one that stopped: said as its panel says it, with no total.
  if (run.undoing) return { text: BRING_WORDS.undoing, partway: false };
  if ((run.unsure ?? []).length > 0) return { text: unsureLine(run), partway: false };
  if (run.undone !== undefined)
    return {
      text: BRING_WORDS.undoStopped(run.undone.removed, run.undone.total),
      partway: false,
    };
  const results = run.results.flatMap((result) => result.bots);
  const here = results.filter((bot) => bot.botId !== null).length;
  // Each agent's group ends with one result: a group without one never started or never ended.
  const groups = new Set(run.bots.map((bot) => bot.agent)).size;
  if (run.results.length < groups || run.results.some((result) => result.status !== "done"))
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
 * How long a run that read as running is read again after, while the shell doesn't show it running:
 * it may have started and ended between two shells, and then no shell would ask. A read that
 * failed is read again after it too.
 */
export const RECHECK_MS = 1_000;
/** The most reads again of a run that the shell doesn't show, before only the shell asks. */
export const RECHECK_LIMIT = 30;
/** How many reads of a run may fail in a row before the bringing over ends partway. */
export const FAILED_READ_LIMIT = 5;

/**
 * The engine the app is connected to now, by its own id alone: a bringing over is the same one
 * there again whichever connection reaches it. Each write still carries the whole connection.
 */
const engineOf = (connection: ConnectionState): string | null =>
  connection.engine && connection.status === "connected" ? connection.gatewayId : null;

/**
 * What a run is bound to: the engine it began on, and which run it is, with its own read under way
 * and ask to read again, so a read left from another run never holds this one up.
 */
type Bound = {
  readonly engine: string;
  readonly run: number;
  reading: boolean;
  again: boolean;
  /** Stop was pressed: a start that answers later is asked to stop, even once cleared. */
  stopped: boolean;
};

/** The chats a bringing over added to bots already here: what its Undo removes of them. */
export const addedChats = (run: BringRun): number =>
  run.results.flatMap((result) => result.bots).reduce((n, bot) => n + (bot.added ?? 0), 0);

/** The bots a bringing over made that are here: what its Undo removes. */
const madeHere = (run: BringRun): number => {
  const here = new Set(
    run.results.flatMap((result) =>
      result.bots.filter((bot) => bot.botId !== null).map((bot) => bot.source),
    ),
  );
  return run.bots.filter((bot) => !bot.before && here.has(bot.source)).length;
};

/**
 * The shell's hold on a bringing over: start, stop, undo and clear, and the run itself, which goes
 * on to its next agent's run when one ends, whether or not the sheet is open. Everything a run does
 * is bound to the engine it began on and to that run: nothing is sent once the app is on another
 * engine, the run was replaced or cleared, or the shell is gone, and the run is shown only on its
 * own engine. A start the engine confirmed while the app wasn't connected is kept, and read once
 * the app is back on that engine; a start that failed ends the bringing over partway.
 */
export function useBringOver(bridge: ClawtrateBridge, running: EngineImport | undefined) {
  const [run, setRun] = useState<BringRun | null>(null);
  /** The engine a start went to whose outcome is unknown, until the person closes its notice. */
  const [startUnsureOn, setStartUnsureOn] = useState<string | null>(null);
  const held = useRef<BringRun | null>(null);
  const bound = useRef<Bound | null>(null);
  const runs = useRef(0);
  /** The Undo under way; another, or none, once it is no longer this run's. */
  const undoing = useRef<object | null>(null);
  /**
   * Runs Stop was pressed for that it couldn't reach yet, by import, with the engine each is on:
   * each is asked once the app is on that engine, whether or not the bringing over is still held.
   */
  const owedStops = useRef(new Map<string, string>());
  /** The shell is gone: nothing is sent any more. */
  const gone = useRef(false);
  /** An Undo pressed while a run was starting: it waits for the bringing over to end. */
  const undoAfter = useRef<((done: false | { kept: number; changed: number }) => void) | null>(
    null,
  );
  /** The import the shell shows running, as of the last draw. */
  const shown = useRef(running);
  /** The one read again that waits (`RECHECK_MS`), if any. */
  const recheck = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Reads again of the run under way that the shell didn't show, and reads that failed in a row. */
  const rechecks = useRef(0);
  const failures = useRef(0);
  const { connection } = bridge.getState();
  const engine = engineOf(connection);
  const connectedAt = connection.connectedAt ?? null;

  const put = useCallback((next: BringRun | null) => {
    held.current = next;
    setRun(next);
  }, []);
  const stopRecheck = useCallback(() => {
    if (recheck.current !== null) clearTimeout(recheck.current);
    recheck.current = null;
  }, []);
  /** Whether `mine` is still the run under way, with the app on its engine now. */
  const live = useCallback(
    (mine: Bound | null): mine is Bound =>
      mine !== null &&
      bound.current === mine &&
      engineOf(bridge.getState().connection) === mine.engine,
    [bridge],
  );
  /** Where a write is sent: the engine receiving it refuses it unless it is still this one. */
  const stamp = useCallback((): ReadStamp => {
    const now = bridge.getState().connection;
    return { gatewayId: now.gatewayId, target: now.target, connectedAt: now.connectedAt ?? null };
  }, [bridge]);
  /**
   * No run under way any more: nothing it left waiting may act, but for a Stop already pressed,
   * which still goes to the run it was pressed for.
   */
  const unbind = useCallback(() => {
    bound.current = null;
    stopRecheck();
  }, [stopRecheck]);
  /**
   * A Stop the engine didn't take, for the run still held: the import is read again, and while it
   * runs, or when that can't be told, Stop can be pressed again, saying which.
   */
  const stopFailed = useCallback(
    async (importId: string, mine: Bound | null) => {
      // The same run and import, whether it is followed now or its end isn't known.
      const ours = () => {
        const now = held.current;
        return (
          now !== null &&
          bound.current === mine &&
          now.stopped &&
          (now.current === importId || now.unsettled === importId)
        );
      };
      if (!ours()) return;
      let note: "running" | "unsure";
      try {
        const now = await bridge.invoke({ type: "importResult", importId });
        if (now.status !== "running") return;
        note = "running";
      } catch {
        note = "unsure";
      }
      if (ours()) put({ ...held.current!, stopped: false, stopNote: note });
    },
    [bridge, put],
  );
  /** Asks `importId`, on `on`, to stop once: now when the app is there, else once it is back. */
  const stopOnce = useCallback(
    (importId: string, on: string) => {
      if (engineOf(bridge.getState().connection) !== on) {
        owedStops.current.set(importId, on);
        return;
      }
      owedStops.current.delete(importId);
      const mine = bound.current;
      // Refused, or its answer lost: read again, and Stop offered again while it runs.
      void bridge
        .invoke({ type: "importStop", importId, stamp: stamp() })
        .catch(() => stopFailed(importId, mine));
    },
    [bridge, stamp, stopFailed],
  );
  /** Each Stop owed to the engine the app is on now: read first, and sent while it still runs. */
  const payStops = useCallback(() => {
    const on = engineOf(bridge.getState().connection);
    for (const [importId, engine] of owedStops.current) {
      if (engine !== on) continue;
      owedStops.current.delete(importId);
      void bridge.invoke({ type: "importResult", importId }).then(
        (now) => {
          if (now.status === "running") stopOnce(importId, engine);
        },
        // Not read: still owed, and asked again on the next return.
        () => owedStops.current.set(importId, engine),
      );
    }
  }, [bridge, stopOnce]);
  /** An Undo waiting on the run's end, told it did nothing. */
  const dropUndo = useCallback(() => {
    undoAfter.current?.(false);
    undoAfter.current = null;
  }, []);

  /** Starts the queue's next agent's run, or ends the bringing over when none is left. */
  const next = useCallback(
    async (was: BringRun, mine: Bound) => {
      if (!live(mine)) return;
      const [agent, ...queue] = was.queue;
      if (agent === undefined || was.stopped) return put({ ...was, queue: [], current: null });
      const bots = was.bots.filter((bot) => bot.agent === agent).map((bot) => bot.source);
      const pictures = listedPictures(bots);
      // Not ended while it starts: Undo and Done wait for its answer.
      put({ ...was, starting: true });
      let importId: string | null;
      try {
        ({ importId } = await bridge.invoke({
          type: "importStart",
          home: was.home,
          ...(was.path === undefined ? {} : { path: was.path }),
          bots,
          agent,
          pictures,
          stamp: stamp(),
        }));
      } catch (error) {
        // The host's answer lost on the way to the window: whether it started isn't known.
        if (error instanceof HostReplyLost) importId = null;
        else {
          // Refused, or never sent: it ends partway, offering Try again, and is never sent again
          // by itself. Wherever the app is now, while this is still the run.
          if (bound.current === mine && held.current !== null)
            put({ ...held.current, queue: [], current: null, starting: false });
          return;
        }
      }
      if (importId === null) {
        // Sent, and whether it started is unknown: it is never sent again, nothing more is done
        // for this bringing over, and the notice says so on that engine until it is closed.
        if (!gone.current) setStartUnsureOn(mine.engine);
        if (bound.current === mine && held.current !== null)
          put({ ...held.current, queue: [], current: null, starting: false, unconfirmed: true });
        return;
      }
      if (bound.current !== mine || held.current === null) {
        // Replaced, cleared or gone while it started: this run does nothing more, but a Stop
        // pressed before still reaches the run it started, once, on its engine.
        if (mine.stopped) stopOnce(importId, mine.engine);
        return;
      }
      // An answer the engine gave while the app was away from it is kept, and read once the app is
      // back there.
      const now = { ...held.current, starting: false };
      rechecks.current = 0;
      failures.current = 0;
      if (now.stopped) {
        // Stopped while it started: it stays stopped, that run is asked to stop once, and no
        // further agent's run starts.
        put({ ...now, queue: [], imports: [...now.imports, importId], current: importId });
        stopOnce(importId, mine.engine);
        return;
      }
      put({ ...now, queue, imports: [...now.imports, importId], current: importId });
    },
    [bridge, put, live, stamp, stopOnce],
  );

  /** Whether the run under way has ended; if so, its result is kept and the next one starts. */
  const check = useCallback(async () => {
    const mine = bound.current;
    if (!live(mine)) return;
    // Asked while this run's read is out, it reads again after: the run may have ended after that
    // read was answered, and no later shell would ask.
    if (mine.reading) {
      mine.again = true;
      return;
    }
    // This read stands for any read again that was waiting.
    stopRecheck();
    mine.reading = true;
    let again: "unshown" | "failed" | null = null;
    try {
      do {
        mine.again = false;
        again = null;
        const asked = held.current?.current;
        if (!live(mine) || asked == null) return;
        payStops();
        try {
          const result = await bridge.invoke({ type: "importResult", importId: asked });
          // An answer that comes after the run moved on, or to another engine, is not taken.
          const now = held.current;
          if (!live(mine) || now?.current !== asked) return;
          failures.current = 0;
          if (result.status !== "running") {
            const ended = { ...now, results: [...now.results, result], current: null };
            put(ended);
            await next(ended, mine);
          } else if (shown.current?.id !== asked) again = "unshown";
        } catch {
          if (!live(mine)) return;
          failures.current += 1;
          // A read that keeps failing ends the bringing over partway, which offers Try again.
          // Reads that keep failing leave its end unknown: kept by its id, nothing more starts,
          // and an Undo that waited is dropped, since what it would remove isn't shown. It is read
          // again when the person asks (Check again).
          if (failures.current >= FAILED_READ_LIMIT) {
            if (held.current !== null) put({ ...held.current, current: null, unsettled: asked });
            dropUndo();
            return;
          }
          again = "failed";
        }
      } while (mine.again);
    } finally {
      mine.reading = false;
      // Running and not in the shell, or a read that failed: read again a moment later, on the
      // same engine and run only; a run the shell doesn't show only so many times.
      const room = again === "failed" || rechecks.current < RECHECK_LIMIT;
      if (again !== null && room && live(mine) && recheck.current === null) {
        const why = again;
        recheck.current = setTimeout(() => {
          recheck.current = null;
          if (!live(mine)) return;
          if (why === "unshown") rechecks.current += 1;
          void check();
        }, RECHECK_MS);
      }
    }
  }, [bridge, next, live, put, stopRecheck, payStops, dropUndo]);

  useEffect(() => {
    shown.current = running;
  }, [running]);

  useEffect(() => {
    // Back on the run's engine, or connected to it again: what was left unread is read again, and
    // a Stop that couldn't reach it is sent.
    rechecks.current = 0;
    failures.current = 0;
    payStops();
  }, [engine, connectedAt, payStops]);

  useEffect(() => {
    if (run?.current != null && running?.id !== run.current && live(bound.current)) void check();
  }, [running, run, check, live, engine, connectedAt]);

  // Gone with the shell: nothing the run left waiting acts, an Undo under way included, and no
  // press acts later.
  useEffect(() => {
    gone.current = false;
    const owed = owedStops.current;
    return () => {
      gone.current = true;
      undoing.current = null;
      dropUndo();
      owed.clear();
      unbind();
    };
  }, [unbind, dropUndo]);

  const start = useCallback(
    (home: string, product: ImportProduct, bots: BringRun["bots"], path?: string) => {
      const queue = ORDER.filter((agent) => bots.some((bot) => bot.agent === agent));
      const on = engineOf(bridge.getState().connection);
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
        on,
      };
      // Not connected: nothing starts, and no bringing over is shown anywhere.
      if (on === null) return;
      unbind();
      undoing.current = null;
      dropUndo();
      const mine: Bound = {
        engine: on,
        run: ++runs.current,
        reading: false,
        again: false,
        stopped: false,
      };
      bound.current = mine;
      rechecks.current = 0;
      failures.current = 0;
      put(was);
      void next(was, mine).then(() => check());
    },
    [bridge, put, next, check, unbind, dropUndo],
  );
  // Stop keeps what has landed; running it again finishes the rest.
  const stop = useCallback(() => {
    const was = held.current;
    if (was === null) return;
    const { stopNote: _, ...rest } = was;
    put({ ...rest, stopped: true, queue: [] });
    const mine = bound.current;
    if (mine !== null) mine.stopped = true;
    const going = was.current ?? was.unsettled ?? null;
    if (going !== null && mine !== null) stopOnce(going, mine.engine);
  }, [put, stopOnce]);
  /**
   * Undo removes the bots this bringing over made, with their chats and routines, and the chats it
   * added to bots already here, but for those written in since, which it keeps; nothing else, only
   * on the engine the run was on, one bot a request so that Done, Open, a new run or the shell
   * going stops it between any two. A bot it removed, or found gone, is never removed again by a
   * later press, even once put back; nor one whose removal the engine never confirmed, which a
   * later press counts as gone only once the bot list no longer has it. Once all of them went, how
   * many chats it kept, written in or changed since; otherwise false, and the run says what went
   * and what isn't known.
   */
  const undo = useCallback(async (): Promise<false | { kept: number; changed: number }> => {
    const was = held.current;
    // Bound to the engine the bringing over ran on, not to its run: an Undo that stopped can be
    // pressed again there, and an Undo never starts a run.
    const on = was?.on;
    if (was === null || was.undoing || on == null || gone.current || was.unconfirmed) return false;
    if (engineOf(bridge.getState().connection) !== on) {
      const removed = (was.went ?? []).filter((source) =>
        was.bots.some((bot) => bot.source === source && !bot.before),
      ).length;
      put({ ...was, undone: { removed, total: madeHere(was) } });
      return false;
    }
    // A run whose end couldn't be read: nothing of it is undone, now or later from this press.
    if (was.unsettled !== undefined) return false;
    // A run still starting may make bots: Undo waits for the bringing over to end, a Stop pressed
    // before going out first, and then removes all it made.
    if (!runEnded(was)) {
      if (undoAfter.current !== null) return false;
      return new Promise<false | { kept: number; changed: number }>(
        (done) => (undoAfter.current = done),
      );
    }
    unbind();
    const mark = {};
    undoing.current = mark;
    // On the connection it was pressed on: another one, the same engine's included, stops it.
    const at = stamp();
    const same = () => {
      const now = stamp();
      return (
        engineOf(bridge.getState().connection) === on &&
        now.gatewayId === at.gatewayId &&
        now.target === at.target &&
        now.connectedAt === at.connectedAt
      );
    };
    const { undone: _, ...rest } = was;
    const botIdOf = new Map(
      was.results.flatMap((result) => result.bots.map((bot) => [bot.source, bot.botId] as const)),
    );
    // What a press before left unknown is read first, from the bot list read on this connection:
    // gone from it, it went. With no such list, it stays unknown.
    const state = bridge.getState();
    const listed = botListStamp(state.connection, state.discovery ?? {})
      ? new Set(state.bots.map((bot) => bot.id))
      : null;
    const went = new Set(was.went ?? []);
    let unsure = (was.unsure ?? []).filter((source) => {
      const botId = botIdOf.get(source);
      if (listed !== null && botId != null && !listed.has(botId)) {
        went.add(source);
        return false;
      }
      return true;
    });
    put({ ...rest, undoing: true });
    const made = was.bots.filter((bot) => !bot.before).map((bot) => bot.source);
    // Only the bots an ended run's result lists as here (an id the sheet shows), each one it made
    // or one already here it added chats to: one with no result, and a bot it couldn't make, are
    // never undone.
    const of = (importId: string) => {
      const result = was.results.find((each) => each.id === importId && each.status !== "running");
      const its = result?.bots.filter((bot) => bot.botId !== null) ?? [];
      return was.bots
        .map((bot) => bot.source)
        .filter((source) =>
          its.some(
            (bot) => bot.source === source && (made.includes(source) || (bot.added ?? 0) > 0),
          ),
        );
    };
    let kept = was.kept ?? 0;
    let changed = was.changed ?? 0;
    let whole = true;
    each: for (const importId of was.imports) {
      for (const source of of(importId)) {
        if (went.has(source) || unsure.includes(source)) continue;
        if (undoing.current !== mark) return false;
        if (!same()) {
          whole = false;
          break each;
        }
        let out:
          | {
              removed: number;
              notRemoved: number;
              unsure?: number;
              kept?: number;
              changed?: number;
            }
          | undefined;
        try {
          out = await bridge.invoke({
            type: "importUndo",
            importId,
            sources: [source],
            stamp: stamp(),
          });
        } catch (error) {
          // The host's answer lost on the way to the window: not known, never asked again.
          if (error instanceof HostReplyLost) unsure = [...unsure, source];
          // Otherwise refused before anything was sent (`importUndo` throws only then): not
          // removed, and a later press may ask again.
          whole = false;
          break each;
        }
        if (undoing.current !== mark) return false;
        if ((out?.unsure ?? 0) > 0) {
          unsure = [...unsure, source];
          whole = false;
          break each;
        }
        if ((out?.notRemoved ?? 0) > 0) {
          whole = false;
          break each;
        }
        if ((out?.removed ?? 0) > 0) went.add(source);
        kept += out?.kept ?? 0;
        changed += out?.changed ?? 0;
      }
    }
    if (undoing.current !== mark) return false;
    undoing.current = null;
    if (whole && unsure.length === 0) return { kept, changed };
    put({
      ...rest,
      undoing: false,
      went: [...went],
      kept,
      changed,
      unsure,
      undone: {
        removed: [...went].filter((source) => made.includes(source)).length,
        total: madeHere(was),
      },
    });
    return false;
  }, [bridge, put, unbind, stamp]);
  const clear = useCallback(() => {
    unbind();
    undoing.current = null;
    dropUndo();
    put(null);
  }, [put, unbind, dropUndo]);
  // Try again brings only what's missing: the same bots, the engine adding only what isn't here;
  // the ones already here are no longer this run's to undo. Only on the engine the run was on.
  const retry = useCallback(() => {
    const was = held.current;
    const on = engineOf(bridge.getState().connection);
    // Never for a bringing over whose start was never confirmed: it may still be running there.
    if (was === null || on === null || on !== was.on || was.unconfirmed === true) return;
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
  }, [bridge, start]);
  useEffect(() => {
    // The bringing over has ended: an Undo that waited for it goes now.
    const waiting = undoAfter.current;
    if (waiting === null || run === null || !runEnded(run)) return;
    undoAfter.current = null;
    void undo().then(waiting);
  }, [run, undo]);
  // Shown only on the engine it is on: another engine's bots aren't this one's to open or undo.
  const away = run !== null && (run.on == null || (engine !== null && engine !== run.on));
  const dismissStartUnsure = useCallback(() => setStartUnsureOn(null), []);
  /**
   * Check again: the run whose end wasn't known is followed again by its id, on its engine, with
   * the same bounded reads. Its rows change only once a read says it ended.
   */
  const checkAgain = useCallback(() => {
    const was = held.current;
    const mine = bound.current;
    if (was?.unsettled === undefined || mine === null || !live(mine)) return;
    failures.current = 0;
    rechecks.current = 0;
    const { unsettled, noticeHidden: _, ...rest } = was;
    put({ ...rest, current: unsettled });
  }, [put, live]);
  /** The notice of a run whose end couldn't be read, put away: the run and its id stay held. */
  const dismissNotice = useCallback(() => {
    const was = held.current;
    if (was?.unsettled !== undefined) put({ ...was, noticeHidden: true });
  }, [put]);
  return {
    run: away ? null : run,
    start,
    stop,
    undo,
    clear,
    retry,
    /** A start whose outcome is unknown, on the engine the app is on now: its notice shows. */
    startUnsure: engine !== null && startUnsureOn === engine,
    dismissStartUnsure,
    checkAgain,
    dismissNotice,
  };
}

export type BringOver = ReturnType<typeof useBringOver>;
