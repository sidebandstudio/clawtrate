// The task list's own commands (rename, pin, mark, archive, restore, delete, the Archived list),
// search, and an open task's earlier messages: each as the engine's own command or read.
import {
  ActiveRunError,
  MAX_ARCHIVED_LISTED,
  MESSAGE_SEARCH_LIMIT,
  REGENERATE_FAILED,
  taskLabel,
  type ArchivedTask,
  type ArchivedTogether,
  type BridgeResultByType,
  type ChatServiceName,
  type GatewayStamp,
  type MessageHit,
  type MessageSearch,
  type SearchedTo,
  type PersonShown,
  type TaskNameOutcome,
} from "@clawtrate/core";
import { ANSWER_TOO_LARGE, type Payload, type Task } from "@clawtrate/engine/wire";
import type { EngineClient } from "../client.ts";
import { NotAvailable, OutcomeUnknownError } from "../errors.ts";
import { EngineRefusal, NOT_CONNECTED, type Committed } from "../requests.ts";
import type { Handlers } from "../session.ts";
import { randomHex } from "../start-recovery.ts";
import { titleOf } from "../fold/shell.ts";
import { personOf, viaOf } from "../fold/transcript.ts";
import { heldTo, heldToHello } from "./bots.ts";

/**
 * Fallback only, for an engine from before refusals carried a kind: its two sentences for refusing
 * to archive a task that is working or waiting on the person. To be removed once every engine an
 * app can meet sends `kind`: https://github.com/sidebandstudio/clawtrate/issues/3097
 */
const STILL_WORKING = new Set(["That task has a turn running.", "That task has a question open."]);

/** Whether the task still has the message `id`: a page before it is refused only when it is gone. */
export async function inTask(client: EngineClient, taskId: string, id: string): Promise<boolean> {
  try {
    await client.read("task.history", { taskId, before: id, limit: 1 });
    return true;
  } catch (error) {
    if (!(error instanceof EngineRefusal)) throw error;
    return error.reason === ANSWER_TOO_LARGE;
  }
}

/** Reads one search makes at most before it says there may be more. */
export const SEARCH_PAGES = 5;

/** The most tasks archived or restored in one go: past it they go `TASKS_A_STEP` at a time. */
const TASKS_AT_ONCE = 2000;
const TASKS_A_STEP = 1000;

const ROLES: Record<string, MessageHit["role"]> = { person: "user", bot: "assistant" };

/** The engine's answer to `task.name.again`: `empty`, `noModel`, `renamed` or `notSaved` when it fails. */
type NameAgain =
  | { status: "renamed" | "unchanged"; name: string }
  | { status: "failed"; reason: string };

/** `keys` in the steps they go in, one after the other, so that the engine serves its bots in between. */
function stepsOf(keys: string[]): string[][] {
  const size = keys.length > TASKS_AT_ONCE ? TASKS_A_STEP : TASKS_AT_ONCE;
  const steps = Math.ceil(keys.length / size);
  return Array.from({ length: steps }, (_, n) => keys.slice(n * size, (n + 1) * size));
}

/**
 * A command under one id until the engine at `stamp` answers it. When the connection ends first it
 * may have been taken: it goes again on the next one, and the engine then says what it did before.
 * Left for another engine meanwhile, whether it was taken stays unknown.
 */
async function sentOnce(
  client: EngineClient,
  stamp: GatewayStamp,
  kind: string,
  payload: Payload,
): Promise<Committed> {
  heldTo(client, stamp);
  const id = `many:${randomHex()}`;
  let unknown: unknown;
  for (;;) {
    try {
      return await client.commandOnce(kind, payload, id);
    } catch (error) {
      if (error instanceof OutcomeUnknownError) unknown = error;
      // Cut off again before this try went: the one before it still counts.
      else if (!unknown || !(error instanceof Error) || error.message !== NOT_CONNECTED)
        throw error;
      await new Promise<void>((resolve, reject) => {
        const check = () => {
          const { status, gatewayId, target } = client.state.connection;
          const left =
            target !== stamp.target || (status === "connected" && gatewayId !== stamp.gatewayId);
          if (!left && !client.sendsNow()) return;
          stop();
          if (left) reject(unknown);
          else resolve();
        };
        const stop = client.store.subscribe(check);
        check();
      });
    }
  }
}

type Hit = {
  taskId: string;
  botId: string;
  title: string;
  /** In a settled chat; an older engine doesn't say. */
  archived?: true;
  /** In one this person can't reopen. */
  cantChange?: true;
  messageId: string;
  role: string;
  checkInId?: string;
  fromBot?: string;
  teamAnswerIn?: string | null;
  from?: PersonShown;
  via?: ChatServiceName;
  writerUnknown?: true;
  createdAt: number;
  excerpt: string;
  excerptPlain?: true;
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
    sessionId: task.id,
    title: titleOf(task.title),
    preview: null,
    archivedAt: task.archivedAt,
    updatedAt: task.updatedAt,
    ...(task.cantChange === true && { cantChange: true as const }),
    ...(task.cantDelete === true && { cantDelete: true as const }),
    ...(task.cantWrite === true && { cantWrite: true as const }),
  };
}

export const TASK_LIST_COMMANDS = {
  async renameTask(command, { client }) {
    heldTo(client, command.stamp);
    await client.command("task.rename", {
      taskId: command.key,
      title: taskLabel(command.label),
      ...(command.seen !== undefined && { seen: command.seen }),
    });
  },
  // The engine sends the shell of its commit before this answer, unless an earlier one is still on
  // its way: a new name is listed by now, or by the shell after that one.
  async regenerateTaskName(command, { client }): Promise<TaskNameOutcome> {
    heldTo(client, command.stamp);
    const answer = (await client.call("task.name.again", { taskId: command.key })) as NameAgain;
    if (answer.status !== "failed") return answer;
    // A reason this app doesn't know reads as a name the model didn't write.
    const known = Object.hasOwn(REGENERATE_FAILED, answer.reason);
    const reason = known ? (answer.reason as keyof typeof REGENERATE_FAILED) : "noModel";
    return { status: "failed", reason: REGENERATE_FAILED[reason] };
  },
  async dismissSuggestions(command, { client }) {
    heldTo(client, command.stamp);
    await client.command("task.suggestions.dismiss", {
      taskId: command.key,
      messageId: command.messageId,
    });
  },
  async pinTask(command, { client }) {
    heldTo(client, command.stamp);
    await client.command("task.pin", { taskId: command.key, pinned: command.pinned });
  },
  async markTask(command, { client }) {
    if (command.opened) {
      // Another device may have marked it unread since the viewer opened it.
      if (!client.state.connection.canOperate) return;
      const task = listed(client, command.key);
      if (!task?.unread || (task.unreadMarker ?? undefined) !== command.unreadMarker) return;
      // A reply can arrive after this device leaves. Never replay the old read on reconnect.
      await client.commandOnce(
        "task.mark",
        {
          taskId: command.key,
          unread: command.unread,
          ifMarkedAt: command.unreadMarker ?? null,
          readThrough: command.readThrough ?? task.readThrough,
        },
        `read:${randomHex()}`,
      );
      return;
    }
    heldTo(client, command.stamp);
    // Sent again after a reconnect, it reads only what the person had seen.
    const seen = command.unread ? undefined : listed(client, command.key);
    await client.command("task.mark", {
      taskId: command.key,
      unread: command.unread,
      ...(seen && { ifMarkedAt: seen.unreadMarker ?? null, readThrough: seen.readThrough }),
    });
  },
  async waitingToSettle({ key, stamp }, { client }) {
    heldTo(client, stamp);
    const waiting = await client.read("task.waiting", { taskId: key }).catch((error: unknown) => {
      if (!(error instanceof NotAvailable)) throw error;
      // An older engine still includes every queued turn in the open chat, even one whose
      // message is off the page. Without the record or that message we cannot rule a loss out.
      heldTo(client, stamp);
      const record = client.record(key);
      if (!record?.task || !client.sendsNow()) throw new ActiveRunError();
      for (const turn of record.turns) {
        if (turn.status !== "queued" || turn.retryOf !== undefined) continue;
        const message = record.messages.find((each) => each.id === turn.messageId);
        if (
          !message ||
          (message.role === "person" &&
            !message.fromBot &&
            !message.checkInId &&
            !message.answers &&
            !message.via &&
            !message.broughtOver &&
            !record.task.cantWrite &&
            (!message.from || message.from.you || message.from.unknown))
        )
          throw new ActiveRunError();
      }
      return { count: 0, last: null, older: true };
    });
    heldTo(client, stamp);
    return waiting as BridgeResultByType["waitingToSettle"];
  },
  async archiveTask(command, { client }) {
    heldTo(client, command.stamp);
    try {
      await client.command("task.archive", { taskId: command.key, stop: command.stop });
    } catch (error) {
      // The refusal's kind says it; an engine that sends none is read by its sentence (fallback,
      // #3097).
      if (
        error instanceof EngineRefusal &&
        (error.kind === "active-run" ||
          (error.kind === undefined && STILL_WORKING.has(error.reason)))
      ) {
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
  async archiveTasks(command, { client }) {
    const archived: ArchivedTogether[] = [];
    let failed = false;
    try {
      for (const taskIds of stepsOf(command.keys)) {
        // Every engine that takes this says when it did.
        const step = await sentOnce(client, command.stamp, "tasks.archive", { taskIds });
        if (step.made.length > 0) archived.push({ keys: step.made, at: step.at ?? 0 });
      }
    } catch (error) {
      // Those archived before a later step failed are answered, for their Undo.
      if (archived.length === 0) throw error;
      failed = true;
    }
    const asked = new Set(command.keys);
    const tasks = Object.values(client.state.tasksByBot).flat();
    return { archived, failed, left: tasks.some(({ key }) => asked.has(key)) };
  },
  async restoreTasks(command, { client }) {
    const restored: string[] = [];
    for (const { keys, at: archivedAt } of command.archived)
      for (const taskIds of stepsOf(keys)) {
        const payload = { taskIds, archivedAt };
        restored.push(...(await sentOnce(client, command.stamp, "tasks.restore", payload)).made);
      }
    return restored;
  },
  async readTaskDelete({ stamp }, { client }) {
    heldTo(client, stamp);
    return { seen: client.seen() };
  },
  async deleteTask(command, { client }) {
    heldTo(client, command.stamp);
    // An engine from before `seen` ignores it and deletes.
    const { key: taskId, seen, reviewedApps, reviewedAppIds } = command;
    await client.command("task.delete", {
      taskId,
      ...(seen !== undefined && { seen }),
      ...(reviewedApps !== undefined && {
        reviewedApps,
        ...(reviewedAppIds && { reviewedAppIds }),
      }),
    });
  },
  async missingTasks({ keys, stamp }, { client }) {
    heldToHello(client, stamp);
    const asked = client.readNow("tasks.missing", { taskIds: keys });
    if (asked === null) throw new Error(NOT_CONNECTED);
    const { missing } = (await asked) as { missing: unknown };
    heldToHello(client, stamp);
    return Array.isArray(missing) ? keys.filter((key) => missing.includes(key)) : [];
  },
  async listArchived({ botId, after, stamp }, { client }) {
    const payload = {
      botId,
      limit: MAX_ARCHIVED_LISTED,
      ...(after && { after: { at: after.archivedAt, id: after.key } }),
    };
    if (stamp) heldToHello(client, stamp);
    const asked = stamp
      ? client.readNow("tasks.archived", payload)
      : client.read("tasks.archived", payload);
    if (asked === null) throw new Error(NOT_CONNECTED);
    const { tasks, next } = (await asked) as { tasks: Task[]; next: unknown };
    if (stamp) heldToHello(client, stamp);
    return { tasks: tasks.map(archived), more: next !== null };
  },

  async saveAnswer(command, { client }) {
    const { stamp, messageId } = command;
    heldToHello(client, stamp);
    await client.call("message.save", {
      messageId,
      saved: command.saved,
      ...(!command.saved && { saveId: command.saveId }),
    });
    heldToHello(client, stamp);
  },

  async readSavedAnswers({ stamp, messageId, after, offset }, { client }) {
    heldToHello(client, stamp);
    const once = client.readNow("messages.saved", { messageId, after, offset, limit: 20 });
    if (once === null) throw new Error(NOT_CONNECTED);
    const { answers, next } = (await once) as BridgeResultByType["readSavedAnswers"];
    heldToHello(client, stamp);
    return {
      answers: answers.map((answer) => ({
        ...answer,
        ...(answer.title !== undefined && {
          title: titleOf(client.hideOwnExcerpt(answer.title)),
        }),
        ...(answer.archivedTitle !== undefined && {
          archivedTitle: titleOf(client.hideOwnExcerpt(answer.archivedTitle)),
        }),
        text:
          offset || answer.nextOffset
            ? client.hideOwnExcerpt(answer.text)
            : client.hideOwn(answer.text),
      })),
      next,
    };
  },

  /**
   * With the palette's `stamp`, held to the connection it asked on: refused at once, and before
   * and after each page, on any other engine or connection; each page goes once, when a socket
   * takes it, never again after its connection ends.
   */
  async searchMessages(command, { client }) {
    const { stamp } = command;
    if (stamp !== undefined) heldToHello(client, stamp);
    const read = (payload: Record<string, unknown>, kind = "messages.search") => {
      if (stamp === undefined) return client.read(kind, payload);
      heldToHello(client, stamp);
      const once = client.readNow(kind, payload);
      if (once === null) throw new Error(NOT_CONNECTED);
      return once.then((answer) => {
        heldToHello(client, stamp);
        return answer;
      });
    };
    const found: MessageSearch = {
      hits: [],
      titles: {},
      truncated: false,
      indexing: false,
      archivedExcluded: 0,
    };
    if (command.query.trim() === "") return found;
    const bots = new Set(client.state.bots.map((bot) => bot.id));
    if (command.settled && command.botId === null && command.after === undefined) {
      const named = await read(
        {
          text: command.query,
          limit: MAX_ARCHIVED_LISTED,
          ...(command.settledAfter && { after: command.settledAfter }),
        },
        "tasks.archived",
      ).catch((error: unknown) => {
        // An older engine looks for none by name.
        if (!command.settledAfter && error instanceof EngineRefusal) return { tasks: [] };
        throw error;
      });
      const { tasks, next } = named as { tasks: Task[]; next?: SearchedTo | null };
      found.settled = tasks.filter((task) => bots.has(task.botId)).map(archived);
      if (next) found.settledNext = next;
      if (command.settledAfter) return found;
    }
    const excluded = new Set<string>();
    let after: SearchedTo | null = command.after ?? null;
    let words = command.after?.words === true;
    for (let pages = 1; ; pages += 1) {
      const { hits, next, quick, apart } = (await read({
        text: command.query,
        ...(words && { words }),
        ...(command.botId === null ? {} : { botId: command.botId }),
        limit: MESSAGE_SEARCH_LIMIT - found.hits.length,
        ...(after === null ? {} : { after: { at: after.at, id: after.id } }),
      })) as { hits: Hit[]; next: SearchedTo | null; quick?: true; apart?: true };
      // The list holds every task that is not archived: a hit in any other is left out and counted,
      // but for one the engine says is archived when those are asked for too, and one of a list still
      // on its way.
      const shown = new Set(
        Object.values(client.state.tasksByBot).flatMap((tasks) => tasks.map((task) => task.key)),
      );
      for (const hit of hits) {
        const role = ROLES[hit.role];
        if (role === undefined) continue;
        // Offered in no search, as such a chat isn't by its name.
        if (command.settled && hit.archived && hit.cantChange) continue;
        const settled =
          !shown.has(hit.taskId) && command.settled && hit.archived && bots.has(hit.botId);
        const toCome = client.state.discovery.partial && !hit.archived && bots.has(hit.botId);
        if (!shown.has(hit.taskId) && !settled && !toCome) {
          excluded.add(hit.taskId);
          continue;
        }
        found.hits.push({
          sessionKey: hit.taskId,
          sessionId: hit.taskId,
          messageId: hit.messageId,
          botId: hit.botId,
          role,
          ...(hit.checkInId === undefined ? {} : { routine: true as const }),
          ...(typeof hit.fromBot === "string" ? { fromBot: hit.fromBot } : {}),
          ...(hit.teamAnswerIn !== undefined && { teamAnswerIn: hit.teamAnswerIn }),
          ...(hit.from && { from: personOf(hit.from) }),
          ...viaOf(hit),
          ...(hit.writerUnknown === true && { writerUnknown: true as const }),
          timestamp: hit.createdAt,
          snippet: client.hideOwnExcerpt(hit.excerpt),
          ...(hit.excerptPlain ? { plain: true as const } : {}),
          ...(settled && { settled: true as const }),
        });
        found.titles[hit.taskId] = titleOf(hit.title);
      }
      // Nothing among the newest messages has the words side by side: those that hold each of them
      // are looked for from the start. Never both in one list, where common words would push out the
      // message that says it as typed.
      if (
        apart &&
        !command.after &&
        found.hits.length === 0 &&
        (next === null || pages >= SEARCH_PAGES)
      ) {
        words = true;
        after = null;
        pages = 0;
        continue;
      }
      if (next === null) break;
      // Each read scans a bounded run of messages: read on, up to `SEARCH_PAGES` of them.
      if (found.hits.length >= MESSAGE_SEARCH_LIMIT || pages >= SEARCH_PAGES) {
        found.truncated = true;
        // An engine from before stops its bots for long pages: it isn't asked for all of them.
        if (command.readsOn && quick) found.searchedTo = { ...next, ...(words && { words }) };
        break;
      }
      after = next;
    }
    found.archivedExcluded = excluded.size;
    if (command.readsOn && excluded.size > 0) found.excluded = [...excluded];
    return found;
  },

  async loadEarlier(command, { client, mine }) {
    await client.loadEarlier(mine(command.key), command.way);
  },
} satisfies Handlers;
