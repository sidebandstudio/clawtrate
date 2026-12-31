// Bringing bots over from another product's home on the engine's computer (`import.*`): the homes
// it found, one home's bots page by page, start and stop, how a run ended, and undo, which removes
// the bots that run made and the chats it made for bots already here. How far a run has come
// reaches the screens with each shell.
import {
  gatewayStamp,
  MAX_IMPORT_BOTS,
  sameStamp,
  CHANGED_WHILE_CHOOSING,
  type ImportStamp,
  type ImportBotPreview,
  type ImportLeftItem,
  type ImportProduct,
  type ImportRoutineWarning,
  type ReadStamp,
} from "@clawtrate/core";
import { CHAT_CHANGED, CHAT_WRITTEN_IN, NO_SUCH_TASK, settleIdOf } from "@clawtrate/engine/wire";
import type { EngineClient } from "../client.ts";
import { NotAvailable, OutcomeUnknownError } from "../errors.ts";
import { EngineRefusal, NOT_CONNECTED } from "../requests.ts";
import type { Handlers, Viewer } from "../session.ts";
import { randomHex, type HeldStart } from "../start-recovery.ts";
import { heldToHello } from "./bots.ts";

type Counts = Record<string, number>;

/** Why an Undo removed nothing: its import is still running, and adds bots as it goes. */
export const IMPORT_STILL_RUNNING = "That import is still running, so nothing was removed.";

/** Why a bringing over's start, stop or undo was not sent: the window wrote on another connection. */
export const IMPORT_MOVED = "That was asked on another connection, so nothing was sent.";

/**
 * Whether a write the window stamped may go out now: its viewer is still there, and the client is
 * connected on the very connection the window wrote on. One with no stamp may.
 */
function stillOnIt(client: EngineClient, stamp: ReadStamp | undefined, signal: AbortSignal) {
  if (stamp === undefined) return true;
  const now = client.state.connection;
  return (
    !signal.aborted &&
    now.status === "connected" &&
    sameStamp(stamp, gatewayStamp(now)) &&
    stamp.connectedAt === now.connectedAt
  );
}

/**
 * Refuses a start, stop or undo the window sent while connected elsewhere, or while not connected,
 * or once its viewer is gone: a window may still be drawing the engine it was on when the host has
 * moved to another, and a write held for a connection to come back would go out unasked.
 */
function onThisConnection(client: EngineClient, stamp: ReadStamp | undefined, signal: AbortSignal) {
  if (!stillOnIt(client, stamp, signal)) throw new Error(IMPORT_MOVED);
}

/** Why a start the window holds can't be read or settled now: not this connection's, or no `manage`. */
export const START_ELSEWHERE = "That start can't be checked on this connection.";

/**
 * The start a window's reference names, on the engine it went to, read or settled on the very
 * connection the window stamped and only with `manage`; null when the host no longer holds it for
 * this window (another document, or never). Anything else throws: the window asks again later.
 */
function heldStart(viewer: Viewer, ref: string, stamp: ImportStamp): HeldStart | null {
  const { client, recovery, signal } = viewer;
  const start = recovery?.held(ref);
  if (start === undefined || signal.aborted) return null;
  heldToHello(client, stamp);
  const now = client.state.connection;
  if (now.clientId !== stamp.clientId) throw new Error(CHANGED_WHILE_CHOOSING);
  if (now.status !== "connected" || now.gatewayId !== start.engine || !now.canManage)
    throw new Error(START_ELSEWHERE);
  return start;
}

// The engine's reads, as `packages/engine/src/import/work.ts` gives them.
interface Home {
  id: string;
  product: ImportProduct;
  name: string;
  readable: boolean;
  why?: "folder" | "settings";
}
interface PreviewBot extends Omit<ImportBotPreview, "new"> {
  files: number;
  picture: string;
  new?: ImportBotPreview["new"];
  unfinished?: true;
}
interface PreviewPage {
  routineWarning?: ImportRoutineWarning;
  product: ImportProduct;
  name: string;
  bots: PreviewBot[];
  next: number | null;
}
interface Result {
  routineWarning?: ImportRoutineWarning;
  id: string;
  status: "running" | "done" | "failed" | "stopped";
  startedAt: number;
  leavesRemoved?: true;
  /** The first `bots.done` of `bots` are finished. */
  progress?: { bots: { done: number } };
  /** `made` when that run made the bot, absent when it only filled one already here. */
  bots: {
    source: string;
    botId: string | null;
    made?: true;
    /** For a bot already here: the tasks that run made for it, by id. */
    added?: Record<string, unknown>;
    came: Counts;
    left: Counts;
    items?: ImportLeftItem[];
    refused?: string;
  }[];
}
interface Listed {
  botId: string;
  pausedReason: "person" | "imported" | "bot-removed" | null;
}
type Cursor = { at: number; id: string };

/** How many routines of each bot are paused because they came over, by `pausedReason` alone. */
async function pausedByBot(client: EngineClient): Promise<Map<string, number>> {
  const paused = new Map<string, number>();
  let after: Cursor | null = null;
  do {
    const page = (await client.read("checkins.list", {
      limit: 200,
      ...(after === null ? {} : { after }),
    })) as { checkIns: Listed[]; next: Cursor | null };
    for (const each of page.checkIns) {
      if (each.pausedReason === "imported")
        paused.set(each.botId, (paused.get(each.botId) ?? 0) + 1);
    }
    after = page.next;
  } while (after !== null);
  return paused;
}

/** A bot the run made that isn't ready (its `left` has a `bot<Status>`): not here to open. */
const notReady = (left: Counts | undefined) =>
  Object.keys(left ?? {}).some((code) => /^bot[A-Z]/.test(code));

/**
 * The one check of which bots a window may see and undo: made by that run, given an id, and
 * ready. `importResult` shows no other, and `importUndo` removes no other, whatever it is asked.
 */
const undoable = (bot: Result["bots"][number]) =>
  bot.made === true && bot.botId !== null && !notReady(bot.left);

export const IMPORT_COMMANDS = {
  async importHomes({ path }, { client }) {
    const { homes } = (await client.read("import.homes", path === undefined ? {} : { path })) as {
      homes: Home[];
    };
    return homes.map(({ id, product, name, readable, why }) => ({
      id,
      product,
      name,
      readable,
      ...(readable || (why !== "folder" && why !== "settings") ? {} : { why }),
    }));
  },
  async importPreview({ home, path }, { client }) {
    const bots: ImportBotPreview[] = [];
    let product: ImportProduct = home.startsWith("hermes") ? "hermes" : "openclaw";
    let routineWarning: ImportRoutineWarning | undefined;
    let after: number | null = 0;
    while (after !== null && bots.length < MAX_IMPORT_BOTS) {
      const page = (await client.read("import.preview", {
        home,
        ...(path === undefined ? {} : { path }),
        after,
      })) as PreviewPage;
      product = page.product;
      if (after === 0) routineWarning = page.routineWarning;
      for (const bot of page.bots) {
        const { source, name, skills, schedules, chats, left, before } = bot;
        bots.push({
          source,
          name,
          ...(typeof bot.namesakeLabel === "string" ? { namesakeLabel: bot.namesakeLabel } : {}),
          ...(typeof bot.model === "string" ? { model: bot.model } : {}),
          ...(!before &&
            Array.isArray(bot.limits) &&
            bot.limits.length > 0 && { limits: bot.limits }),
          skills,
          schedules,
          chats,
          left,
          before,
          ...(typeof bot.botId === "string" ? { botId: bot.botId } : {}),
          ...pick(bot.new),
          ...(bot.unfinished === true ? { unfinished: true as const } : {}),
        });
      }
      after = page.next;
    }
    return {
      product,
      bots: bots.slice(0, MAX_IMPORT_BOTS),
      ...(routineWarning && { routineWarning }),
    };
  },
  async importStart(
    { home, path, bots, existing, agent, pictures, stamp, ref: requested },
    { client, signal, recovery },
  ) {
    onThisConnection(client, stamp, signal);
    // Its own id, made for this start only: what the engine answers for, if its answer is lost.
    const startId = `import-start:${randomHex()}`;
    const { gatewayId, target } = client.state.connection;
    // Which document sent it, and where, taken before it goes: a late answer is kept only for it.
    const attempt =
      recovery === undefined || gatewayId === null
        ? undefined
        : recovery.attempt(gatewayId, target);
    try {
      const payload = {
        home,
        ...(path === undefined ? {} : { path }),
        bots,
        ...(existing && { existing }),
        agent,
        ...(pictures === undefined ? {} : { pictures }),
      };
      const { made } = await client.commandOnce("import.start", payload, startId);
      return { importId: made[0] ?? "" };
    } catch (error) {
      // Sent, and the engine's answer never fully came: said as such, with the import's id when
      // its answer arrived and only the shell's catching up was lost. Never sent again: with no
      // id, the host keeps the start for its window, which reads it later by a reference alone.
      if (!(error instanceof OutcomeUnknownError)) throw error;
      const importId = error.made?.[0];
      if (importId !== undefined) return { importId, unconfirmed: true as const };
      const ref = attempt === undefined ? null : recovery!.install(attempt, startId, requested);
      return ref === null
        ? { importId: null, unconfirmed: true as const }
        : { importId: null, unconfirmed: true as const, ref };
    }
  },
  async importStarted({ ref, stamp }, viewer) {
    const start = heldStart(viewer, ref, stamp);
    if (start === null) return { state: "gone" as const };
    // One read, on this connection only: never sent again on another.
    const asked = viewer.client.readNow("import.started", { commandId: start.startId });
    if (asked === null) throw new Error(NOT_CONNECTED);
    let found: { state?: unknown; importId?: unknown };
    try {
      found = (await asked) as typeof found;
    } catch (error) {
      // An engine from before it could say: never known from here.
      if (error instanceof NotAvailable) return { state: "gone" as const };
      throw error;
    }
    if (found.state === "started" && typeof found.importId === "string")
      return { state: "started" as const, importId: found.importId };
    // A refusal's own words stay with the engine: the window says it didn't start.
    if (found.state === "refused" || found.state === "settled" || found.state === "no-receipt")
      return { state: found.state };
    throw new Error("The engine's answer can't be read.");
  },
  async importSettle({ ref, stamp }, viewer) {
    const start = heldStart(viewer, ref, stamp);
    if (start === null) return;
    // Under the one id made from the start's, once. What it did is read after, whatever it says.
    await viewer.client.commandOnce(
      "import.settle",
      { commandId: start.startId },
      settleIdOf(start.startId),
    );
  },
  async importRelease({ ref }, { recovery }) {
    recovery?.release(ref);
  },
  async importStop({ importId, stamp }, { client, signal }) {
    onThisConnection(client, stamp, signal);
    await client.command("import.stop", { importId });
  },
  async importResult({ importId }, { client }) {
    const result = (await client.read("import.result", { importId })) as Result;
    // Routines are read only once the run has ended, and only when one came over: a running run
    // is asked about often.
    const paused =
      result.status === "running" || !result.bots.some((bot) => (bot.came.schedules ?? 0) > 0)
        ? undefined
        : await pausedByBot(client);
    const partway = result.status === "stopped" || result.status === "failed";
    const finished = partway ? (result.progress?.bots.done ?? 0) : result.bots.length;
    return {
      id: result.id,
      status: result.status,
      ...(result.leavesRemoved === true && { leavesRemoved: true as const }),
      ...(result.routineWarning && { routineWarning: result.routineWarning }),
      // A bot the run made but that isn't ready (`left` has its `bot<Status>`) isn't here to open,
      // though the engine gives its id for Undo.
      bots: result.bots.map(
        ({ source, botId: given, came, left, items, added, refused, made }, at) => {
          const botId = notReady(left) ? null : given;
          const chats = Object.keys(added ?? {});
          return {
            source,
            botId,
            came,
            left,
            ...(items === undefined ? {} : { items }),
            // Not read, it is left out rather than said as none.
            ...(paused === undefined
              ? {}
              : { paused: botId === null ? 0 : (paused.get(botId) ?? 0) }),
            ...(chats.length > 0 ? { added: chats.length, addedKeys: chats } : {}),
            ...(refused ? { refused } : {}),
            ...(made === true && { made: true as const }),
            ...(at >= finished ? { unfinished: true as const } : {}),
          };
        },
      ),
    };
  },
  // The bots of `sources` the run made, each removed with its chats and routines. Made by the run
  // is the engine's record (`made`), never a screen's. One an earlier run made, which this run only
  // added to, stays, and loses only the chats this run made for it (`added`), but for one written
  // in or changed since, which it keeps. The engine counts a replaced bot as gone.
  // Each removal is sent only while still on the connection the window wrote on, and Undo stops at
  // the first bot it can't remove: not on that connection, refused (a bot at work), not sent, or
  // sent with no confirmation, which it says as `unsure`. Refused before anything is sent, it throws.
  async importUndo({ importId, sources, stamp }, { client, signal }) {
    onThisConnection(client, stamp, signal);
    const result = (await client.read("import.result", { importId })) as Result;
    if (result.status === "running") throw new Error(IMPORT_STILL_RUNNING);
    const chosen = new Set(sources);
    const made = result.bots.filter((bot) => undoable(bot) && chosen.has(bot.source));
    const filled = result.bots.filter(
      (bot) => bot.made !== true && bot.added !== undefined && chosen.has(bot.source),
    );
    const total = made.length + filled.length;
    let removed = 0;
    let kept = 0;
    let changed = 0;
    const stoppedAt = (unsure: number) => ({
      removed,
      notRemoved: total - removed - unsure,
      unsure,
      ...(kept > 0 ? { kept } : {}),
      ...(changed > 0 ? { changed } : {}),
    });
    for (const bot of made) {
      if (!stillOnIt(client, stamp, signal)) return stoppedAt(0);
      try {
        // An older engine must stop here. Removing by id alone could remove a replacement.
        await client.command("import.undo.bot", { importId, botId: bot.botId });
      } catch (error) {
        // Answered, and only the shell's catching up lost: the engine took it.
        const taken = error instanceof OutcomeUnknownError && error.made !== undefined;
        if (error instanceof OutcomeUnknownError && !taken) return stoppedAt(1);
        if (!taken) return stoppedAt(0);
      }
      removed += 1;
    }
    // A bot already here counts once every chat the run added to it went, or stayed as written
    // in or changed since; each chat's removal is sent and judged as a bot's is above.
    for (const bot of filled) {
      let written = 0;
      let altered = 0;
      for (const taskId of Object.keys(bot.added!)) {
        if (!stillOnIt(client, stamp, signal)) return stoppedAt(0);
        try {
          await client.command("import.undo.task", { importId, taskId });
        } catch (error) {
          const taken = error instanceof OutcomeUnknownError && error.made !== undefined;
          if (error instanceof OutcomeUnknownError && !taken) return stoppedAt(1);
          const reason = error instanceof EngineRefusal ? error.reason : undefined;
          if (reason === CHAT_WRITTEN_IN) written += 1;
          else if (reason === CHAT_CHANGED) altered += 1;
          else if (!taken && reason !== NO_SUCH_TASK) return stoppedAt(0);
        }
      }
      kept += written;
      changed += altered;
      removed += 1;
    }
    return {
      removed,
      notRemoved: 0,
      unsure: 0,
      ...(kept > 0 ? { kept } : {}),
      ...(changed > 0 ? { changed } : {}),
    };
  },
} satisfies Handlers;

const pick = (since: ImportBotPreview["new"]): Pick<ImportBotPreview, "new"> =>
  since === undefined
    ? {}
    : {
        new: {
          files: since.files,
          skills: since.skills,
          chats: since.chats,
          schedules: since.schedules,
        },
      };
