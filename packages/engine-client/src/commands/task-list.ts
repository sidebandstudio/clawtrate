// The task list's own commands (rename, pin, mark, archive, restore, delete, the Archived list),
// search, and an open task's earlier messages: each as the engine's own command or read.
import {
  ActiveRunError,
  MAX_ARCHIVED_LISTED,
  MESSAGE_SEARCH_LIMIT,
  taskLabel,
  type ArchivedTask,
  type MessageHit,
  type MessageSearch,
} from "@clawtrate/core";
import type { Task } from "@clawtrate/engine/wire";
import type { EngineClient } from "../client.ts";
import { EngineRefusal } from "../requests.ts";
import type { Handlers } from "../session.ts";
import { heldTo } from "./bots.ts";

/** The engine's reasons for refusing to archive a task that is working or waiting on the person. */
const STILL_WORKING = new Set(["That task has a turn running.", "That task has a question open."]);

const ROLES: Record<string, MessageHit["role"]> = { person: "user", bot: "assistant" };

type Hit = {
  taskId: string;
  botId: string;
  title: string;
  messageId: string;
  role: string;
  createdAt: number;
  excerpt: string;
};

/** The task as the list holds it now. */
const listed = (client: EngineClient, key: string) =>
  Object.values(client.state.tasksByBot)
    .flat()
    .find((task) => task.key === key);

function archived(task: Task): ArchivedTask {
  return {
    key: task.id,
    botId: task.botId,
    sessionId: null,
    title: task.title,
    preview: null,
    archivedAt: task.archivedAt,
    updatedAt: task.updatedAt,
  };
}

export const TASK_LIST_COMMANDS = {
  async renameTask(command, { client }) {
    heldTo(client, command.stamp);
    await client.command("task.rename", { taskId: command.key, title: taskLabel(command.label) });
  },
  async pinTask(command, { client }) {
    heldTo(client, command.stamp);
    await client.command("task.pin", { taskId: command.key, pinned: command.pinned });
  },
  async markTask(command, { client }) {
    if (command.opened) {
      // The read of opening a task: only while this connection writes, and only of an unread one.
      if (!client.state.connection.canWrite || listed(client, command.key)?.unread !== true) return;
    } else heldTo(client, command.stamp);
    await client.command("task.mark", { taskId: command.key, unread: command.unread });
  },
  async archiveTask(command, { client }) {
    heldTo(client, command.stamp);
    try {
      await client.command("task.archive", { taskId: command.key, stop: command.stop });
    } catch (error) {
      if (error instanceof EngineRefusal && STILL_WORKING.has(error.reason)) {
        throw new ActiveRunError();
      }
      throw error;
    }
    // Without `stop` the engine archives only a task with nothing running, so it stopped nothing.
    return { stoppedRun: false };
  },
  async restoreTask(command, { client }) {
    if (command.stamp !== undefined) heldTo(client, command.stamp);
    await client.command("task.restore", { taskId: command.key });
  },
  async deleteTask(command, { client }) {
    heldTo(client, command.stamp);
    await client.command("task.delete", { taskId: command.key });
  },
  async listArchived(command, { client }) {
    const { tasks, next } = (await client.read("tasks.archived", {
      botId: command.botId,
      limit: MAX_ARCHIVED_LISTED,
    })) as { tasks: Task[]; next: unknown };
    return { tasks: tasks.map(archived), more: next !== null };
  },

  async searchMessages(command, { client }) {
    const found: MessageSearch = {
      hits: [],
      titles: {},
      truncated: false,
      indexing: false,
      archivedExcluded: 0,
    };
    if (command.query.trim() === "") return found;
    const { hits, next } = (await client.read("messages.search", {
      text: command.query,
      ...(command.botId === null ? {} : { botId: command.botId }),
      limit: MESSAGE_SEARCH_LIMIT,
    })) as { hits: Hit[]; next: unknown };
    for (const hit of hits) {
      const role = ROLES[hit.role];
      if (role === undefined) continue;
      found.hits.push({
        sessionKey: hit.taskId,
        sessionId: null,
        messageId: hit.messageId,
        botId: hit.botId,
        role,
        timestamp: hit.createdAt,
        snippet: hit.excerpt,
      });
      found.titles[hit.taskId] = hit.title;
    }
    found.truncated = next !== null;
    return found;
  },

  async loadEarlier(command, { client, mine }) {
    await client.loadEarlier(mine(command.key));
  },
} satisfies Handlers;
