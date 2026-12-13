// The engine's turn limit, a bot's label, a reaction, a search of a bot's folder and a step's raw
// output, answered in the shapes a gateway's answers have. Each write held to a stamp is held to it.
import { MAX_FILE_HITS, type FileSearch, type StepRead } from "@clawtrate/core";
import { ITEM_INPUT_MAX_BYTES, type WorkItem } from "@clawtrate/engine/wire";
import { shownItem } from "../fold/record.ts";
import { commandArgs } from "../fold/runs.ts";
import type { Handlers } from "../session.ts";
import { heldTo } from "./bots.ts";
import { folderRead, holdHere } from "./work-files.ts";

export const EXTRA_COMMANDS = {
  /** The engine keeps the limit and stops a turn at it itself: nothing here times a turn. */
  async setTurnLimit(command, { client }) {
    await client.command("settings.set", { turnLimitMinutes: command.minutes });
  },
  /** The engine cleans and cuts the label; the list then shows it as the engine kept it. */
  async setBotLabel(command, { client }) {
    heldTo(client, command.stamp);
    await client.command("bot.update", { botId: command.botId, label: command.label });
    const kept = command.label.trim();
    return { label: kept === "" ? null : kept, confirmed: true };
  },
  async setReaction(command, { client, mine }) {
    mine(command.key);
    const { messageId, emoji, remove } = command;
    await client.command("message.react", { messageId, emoji, ...(remove ? { remove } : {}) });
  },
  /**
   * File paths in the bot's folder whose names hold the query. The engine reads one folder at a
   * time a connection, so the search waits its turn behind the Files tab's reads and other searches,
   * and goes only to the connection it was asked on.
   */
  async searchFiles(command, { client }): Promise<FileSearch> {
    const { botId, query } = command;
    const found = (await folderRead(client, holdHere(client), "bot.workspace.search", {
      botId,
      query,
      limit: MAX_FILE_HITS,
    })) as { hits: { path: string }[]; complete: boolean };
    return {
      status: "searched",
      botId,
      paths: found.hits.slice(0, MAX_FILE_HITS).map((hit) => hit.path),
      returned: found.hits.length,
      truncated: !found.complete,
    };
  },
  /** A step's whole call and result, as the engine kept them; null for a step it doesn't hold. */
  async readStepRaw(command, { client, mine }): Promise<StepRead | null> {
    const key = mine(command.key);
    const itemId = command.stepId.replace(/^(?:tool|reasoning):/, "");
    const held = client.record(key)?.items.find((item) => item.id === itemId);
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
    const call = { kind: item.kind, title: item.title, ...args };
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
} satisfies Handlers;
