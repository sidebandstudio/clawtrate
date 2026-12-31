// The engine's turn limit, a bot's label, a reaction, a search of a bot's folder and a step's raw
// output, answered in the shapes a gateway's answers have. Each write held to a stamp is held to it.
import {
  FILE_SEARCH_WAIT_MS,
  LabelChangedError,
  MAX_FILE_HITS,
  randomId,
  type FileSearch,
  type MacView,
  type StepRead,
  type TranscriptItem,
} from "@clawtrate/core";
import {
  BOT_LABEL_CHANGED,
  ITEM_INPUT_MAX_BYTES,
  MAC_OWN_WINDOW,
  type T3CodeHere,
  type WorkItem,
} from "@clawtrate/engine/wire";
import { hiddenIn, shownItem } from "../fold/record.ts";
import { commandArgs } from "../fold/runs.ts";
import { madeRoutine } from "../fold/transcript.ts";
import type { Handlers, Viewer } from "../session.ts";
import { heldTo, heldToHello } from "./bots.ts";
import { NotAvailable, ReadCutOff } from "../errors.ts";
import { EngineRefusal } from "../requests.ts";
import { Dropped, folderRead, holdHere, NotSentOffline, Unanswered, Unsent } from "./work-files.ts";

/**
 * A file search not answered yet, with what cancels it: once its viewer asks for another or its
 * palette ends its searches, one that hasn't gone is taken out of the line at once.
 */
type Waiting = { search: number | undefined; cancel: AbortController };
/** Each viewer's file searches still waiting (a window, a tab, the phone: one session each). */
const waitingOf = new WeakMap<Viewer, Set<Waiting>>();
const waitingSearches = (viewer: Viewer): Set<Waiting> => {
  let waiting = waitingOf.get(viewer);
  if (waiting === undefined) {
    waiting = new Set();
    waitingOf.set(viewer, waiting);
  }
  return waiting;
};

export const EXTRA_COMMANDS = {
  async removeWidget({ widgetId, stamp }, { client }) {
    heldTo(client, stamp);
    if (!client.state.connection.widgets) throw new NotAvailable();
    await client.command("widget.remove", { widgetId });
  },
  async stopMac(command, { client }) {
    heldTo(client, command.stamp);
    // The task need not be open here: the engine stops only the bot that still has the Mac.
    return (await client.call("computer.stop", { taskId: command.key })) === true;
  },
  async viewMac(command, { client, mine }) {
    heldToHello(client, command.stamp);
    const result = await client.call("computer.view", {
      taskId: mine(command.key),
      full: command.full,
      ...(command.view && { view: command.view }),
      ...(command.runId && { turnId: command.runId }),
    });
    heldToHello(client, command.stamp);
    return result as MacView;
  },
  async controlMac(command, viewer) {
    const { client, mine } = viewer;
    const { remote } = command;
    const ask = async (take: boolean) => {
      heldToHello(client, command.stamp);
      const result = await client.call("computer.control", {
        take,
        ...(command.chat && { taskId: mine(command.chat.key), turnId: command.chat.runId }),
        ...(remote && { taskId: remote.key, view: remote.view }),
        ...(remote?.runId && { turnId: remote.runId }),
      });
      heldToHello(client, command.stamp);
      return result === true;
    };
    if (!remote) return ask(command.take);
    if (!command.take) {
      // The task may already be closed. A release can only end this connection's own view.
      if (viewer.mac?.view === remote.view && viewer.mac.key === remote.key) delete viewer.mac;
      return ask(false);
    }
    mine(remote.key);
    heldToHello(client, command.stamp);
    const current = {
      ...remote,
      leave() {
        if (viewer.mac !== current) return;
        delete viewer.mac;
        void ask(false).catch(() => {});
      },
    };
    // Register before Take control can race closing a window, including while a bot action ends.
    const previous = viewer.mac;
    viewer.mac = current;
    let held = false;
    try {
      held = await ask(true);
      return held;
    } finally {
      if (!held && viewer.mac === current) {
        if (previous) viewer.mac = previous;
        else delete viewer.mac;
      }
    }
  },
  async inputMac(command, { client, mine }) {
    heldToHello(client, command.stamp);
    const result = await client
      .call("computer.input", {
        taskId: mine(command.remote.key),
        view: command.remote.view,
        ...(command.remote.runId && { turnId: command.remote.runId }),
        frameId: command.frameId,
        input: command.input,
      })
      .catch((error: unknown) => {
        if (error instanceof EngineRefusal && error.reason === MAC_OWN_WINDOW)
          return "own-window" as const;
        throw error;
      });
    heldToHello(client, command.stamp);
    return result === "own-window" ? result : result === true;
  },
  /** The engine keeps the limit and stops a turn at it itself: nothing here times a turn. */
  async setTurnLimit(command, { client }) {
    if (command.stamp !== undefined) heldToHello(client, command.stamp);
    await client.commandOnce(
      "settings.set",
      {
        turnLimitMinutes: command.minutes,
        ...(command.seen !== undefined && { seenTurnLimitMinutes: command.seen }),
      },
      `turn-limit:${randomId()}`,
    );
  },
  async answerCopied({ here, stamp }, { client }) {
    heldToHello(client, stamp);
    await client.call("copied.answer", { here });
  },
  async lookT3Code({ stamp }, { client }) {
    heldToHello(client, stamp);
    const look = await client.read("t3code.look", {}).catch((error: unknown) => {
      // An engine from before the read, whose bots have no T3 Code tools.
      if (error instanceof NotAvailable) return null;
      throw error;
    });
    heldToHello(client, stamp);
    const { found, why } = (look ?? {}) as Partial<T3CodeHere>;
    if (typeof found !== "boolean") return null;
    return { found, ...(typeof why === "string" && { why }) };
  },
  async setStaysAwake({ stamp, on }, { client }) {
    heldToHello(client, stamp);
    await client.command("settings.set", { staysAwake: on });
  },
  /** Sent once and never again: the row then shows the switch as the engine recorded it. */
  async setT3Code({ stamp, on }, { client }) {
    heldToHello(client, stamp);
    await client.commandOnce("settings.set", { t3Code: on }, `t3-code:${randomId()}`);
  },
  /** The engine cleans and cuts the label; the list then shows it as the engine kept it. */
  async setBotLabel(command, { client }) {
    heldTo(client, command.stamp);
    const { botId, label, seen } = command;
    // Held to `seen`, the label the field opened on (null for none), as `renameBot` is to its name.
    const changedSince = () => {
      const now = client.bot(botId)?.label;
      if (now !== undefined && now !== seen) throw new LabelChangedError(now);
    };
    changedSince();
    await client.command("bot.update", { botId, label, labelWas: seen }).catch((error: unknown) => {
      if (error instanceof EngineRefusal && error.reason === BOT_LABEL_CHANGED) changedSince();
      throw error;
    });
    const kept = label.trim();
    return { label: kept === "" ? null : kept, confirmed: true };
  },
  async setReaction(command, { client, mine }) {
    mine(command.key);
    const { messageId, emoji, remove } = command;
    await client.command("message.react", { messageId, emoji, ...(remove ? { remove } : {}) });
  },
  /**
   * Files in the bot's folder whose names or paths hold the query. The engine reads one folder at a
   * time a connection, so the search waits its turn behind the Files tab's reads and other searches,
   * and goes only to the connection it was asked on, when its socket takes it, and once. One this
   * viewer no longer wants before it went (its palette asked for another query, ended its searches,
   * or the viewer went) leaves the line at once and comes back dropped. What became of the rest is
   * said apart: not sent behind another folder read (`unsent`) or for lack of a connection
   * (`not-connected`), sent and not answered in time (`timed-out`), or sent and cut off by its
   * connection ending (`cut-off`), never sent again. A refusal is the engine's, and is thrown.
   * With the palette's `stamp`, it is held to the connection the palette asked on, not the one it
   * arrived on: refused at once, and before it goes, on any other engine or connection.
   */
  async searchFiles(command, viewer): Promise<FileSearch> {
    const { botId, query, search, stamp } = command;
    const hold =
      stamp === undefined ? holdHere(viewer.client) : () => heldToHello(viewer.client, stamp);
    hold();
    const waiting = waitingSearches(viewer);
    // A search of another number from this viewer: the ones not gone yet are no longer wanted.
    for (const each of [...waiting]) if (each.search !== search) each.cancel.abort();
    const own = { search, cancel: new AbortController() };
    if (viewer.signal.aborted) own.cancel.abort();
    const gone = () => own.cancel.abort();
    viewer.signal.addEventListener("abort", gone);
    waiting.add(own);
    let found: { hits: { path: string }[]; complete: boolean };
    try {
      found = (await folderRead(
        viewer.client,
        hold,
        "bot.workspace.search",
        { botId, query, limit: MAX_FILE_HITS },
        { signal: own.cancel.signal, bound: { clock: viewer.clock, ms: FILE_SEARCH_WAIT_MS } },
      )) as { hits: { path: string }[]; complete: boolean };
    } catch (error) {
      if (error instanceof Dropped) return { status: "dropped", botId };
      if (error instanceof Unsent) return { status: "unsent", botId };
      if (error instanceof NotSentOffline) return { status: "not-connected", botId };
      if (error instanceof Unanswered) return { status: "timed-out", botId };
      if (error instanceof ReadCutOff) return { status: "cut-off", botId };
      throw error;
    } finally {
      viewer.signal.removeEventListener("abort", gone);
      waiting.delete(own);
    }
    return {
      status: "searched",
      botId,
      paths: found.hits.slice(0, MAX_FILE_HITS).map((hit) => hit.path),
      returned: found.hits.length,
      truncated: !found.complete,
    };
  },
  /**
   * The palette's query changed, was cleared or cut short, or it closed: this viewer's searches
   * not gone yet leave the line at once, never sent.
   */
  async endFileSearches(_command, viewer) {
    for (const each of [...waitingSearches(viewer)]) each.cancel.abort();
  },
  /**
   * A step's whole call and result, as the engine kept them, of the run named, since another run
   * can use the same id; null for a step it doesn't hold.
   */
  async readStepRaw(command, { client, mine }): Promise<StepRead | null> {
    const key = mine(command.key);
    const itemId = command.stepId.replace(/^(?:tool|reasoning):/, "");
    const held = client
      .record(key)
      ?.items.find(
        (item) =>
          item.id === itemId && (command.runId === undefined || item.turnId === command.runId),
      );
    if (held === undefined) return null;
    const read = (await client.read("task.item", {
      taskId: key,
      turnId: held.turnId,
      itemId,
    })) as { item: WorkItem; cut: boolean; inputCut?: true };
    const { inputCut } = read;
    const item = shownItem(read.item, client.hideOwn);
    // The input the agent's program gave, when the engine kept it; else a command's arguments are
    // its command line, which the engine keeps, and no other kind's are kept.
    const line = item.kind === "command" ? commandArgs(item) : null;
    const args =
      item.input !== undefined ? { input: item.input } : line === null ? {} : { arguments: line };
    // What it sent to T3 Code, whole: the step may hold only its start.
    const sent = item.t3Call === undefined ? {} : { sent: item.t3Call.sent };
    const call = { kind: item.kind, title: item.title, ...args, ...sent };
    const raw = {
      source: "history",
      runId: item.turnId,
      call,
      result: item.detail ?? null,
    } as const;
    if (inputCut !== true) return { status: "available", raw };
    const kb = ITEM_INPUT_MAX_BYTES / 1024;
    return {
      status: "cut-by-gateway",
      raw,
      receivedChars: 0,
      reason: `The engine keeps a call's input up to ${kb} KB. This call's input was longer, so it isn't here.`,
    };
  },
  /**
   * A chat's line of a routine its bot scheduled, with its whole instructions (`RoutineMade.textCut`),
   * from the message this client holds; null once it is gone. No other item is cut here.
   */
  async readHistoryItem(command, { client, mine }): Promise<TranscriptItem | null> {
    const key = mine(command.key);
    const item = client.state.transcripts[key]?.items.find(({ id }) => id === command.itemId);
    if (item === undefined) return null;
    if (item.routineMade === undefined) throw new NotAvailable();
    const message = client.record(key)?.messages.find(({ id }) => id === item.messageId);
    const whole =
      message &&
      madeRoutine({
        role: message.role,
        ...(message.routineMade && {
          routineMade: hiddenIn(message.routineMade, client.hideOwn),
        }),
      });
    return whole ? { ...item, routineMade: whole } : null;
  },
} satisfies Handlers;
