// The connection, tasks and chat: each command as the engine's own.
import { parseThreadLinkMarkdown, type QuestionAnswer } from "@clawtrate/core";
import type { AgentRequest, Message } from "@clawtrate/engine/wire";
import type { EngineClient } from "../client.ts";
import { OutcomeUnknownError } from "../errors.ts";
import { ANSWER, cardId, drawnAs, optionFor } from "../fold/cards.ts";
import type { Handlers } from "../session.ts";
import { heldTo } from "./bots.ts";
import { sendWithFiles } from "./files.ts";
import { botOf, checkedLinks } from "./links.ts";

export const NOT_OPEN_QUESTION = "That question is no longer open.";
export const ONE_ANSWER = "This question takes one answer.";
/** The engine's words for a message that is no longer waiting to run. */
export const NOT_WAITING = "That message is not waiting.";
export const NO_SUCH_DECISION = "This approval doesn't offer that choice.";

/** The open task's request a card was drawn from. */
function requestOf(client: EngineClient, key: string, id: string, kind: AgentRequest["kind"]) {
  const request = client.record(key)?.requests.find((each) => cardId(each) === id);
  if (request === undefined || drawnAs(request) !== kind) throw new Error(NOT_OPEN_QUESTION);
  return request;
}

/** One answer as the engine takes it: a shown option by its id, or the words typed. */
function answerOf(request: AgentRequest, given: QuestionAnswer | { text: string } | undefined) {
  if (given === undefined) throw new Error("A question needs an answer.");
  if (typeof given === "string") return { text: given };
  if ("text" in given) return { text: given.text };
  const option = request.options[given.option];
  if (option === undefined) throw new Error("That option is no longer offered.");
  return { optionId: option.id };
}

/** A link written as `threadLinkMarkdown` writes it, and a run of them, as `withThreadLinks` does. */
const LINK = String.raw`\[[^[\]\\\r\n]*\]\([^()\s]+\)`;
const LINKS_AFTER = new RegExp(String.raw`(?:^|\n\n)(${LINK}(?: ${LINK})*)$`);

/**
 * A message's words without the links its chips added after them: only a last run of links, each
 * to a task the message links, so a link the person pasted into the words stays in them.
 */
function wordsOf(message: Message): string {
  const tail = LINKS_AFTER.exec(message.text);
  if (tail === null) return message.text;
  const keys = new Set(message.links.map((link) => link.taskId));
  const links = tail[1]!.match(new RegExp(LINK, "g")) ?? [];
  const chips = links.every((each) => keys.has(parseThreadLinkMarkdown(each)?.link.key ?? ""));
  return chips ? message.text.slice(0, tail.index) : message.text;
}

/** The first message of a new task, or of an empty one. */
async function send(
  client: EngineClient,
  taskId: string,
  text: string,
  linkKeys?: readonly string[],
): Promise<string> {
  const links = await checkedLinks(client, botOf(client, taskId), linkKeys);
  const { made } = await client.command("message.send", { taskId, text, ...links });
  return made[0]!;
}

/** How many set-up asks with an id each client remembers, as a gateway keeps them. */
const MAX_SETUPS = 32;
/** A set-up ask by its id, per client: a second press with that id is the first one's message. */
const setups = new WeakMap<EngineClient, Map<string, Promise<{ messageId: string }>>>();

async function newTask(client: EngineClient, botId: string, label: string | null) {
  const { made } = await client.command("task.create", { botId, title: label ?? "" });
  return made[0]!;
}

export const TASK_COMMANDS = {
  async connect(command, { client }) {
    await client.connect({ url: command.url, token: command.token ?? null });
  },
  async disconnect(_command, { client }) {
    client.disconnect();
  },
  async suspend(_command, { client }) {
    client.suspend();
  },
  async retry(_command, { client }) {
    client.retry();
  },

  async openSession(command, viewer) {
    viewer.open(command.key);
  },
  async closeSession(command, viewer) {
    viewer.close(command.key);
  },
  async reloadSession(command, { client, mine }) {
    const key = mine(command.key);
    if (command.failed !== undefined && client.state.transcripts[key]?.error !== command.failed) {
      return;
    }
    client.reload(key);
  },

  // Followed before its first message, so nothing of the reply is missed. A message that links
  // threads is made with its task in one write instead, so a link refused makes nothing.
  async createTask(command, { client, created }) {
    const { botId, text, label } = command;
    const links = await checkedLinks(client, botId, command.linkKeys);
    if (text !== "" && links.links !== undefined) {
      return created(async () => {
        const payload = { botId, title: label ?? "", text, ...links };
        return (await client.command("task.create", payload)).made[0]!;
      });
    }
    const task = await created(() => newTask(client, botId, label));
    if (text !== "") await send(client, task.key, text);
    return task;
  },
  async newTask(command, { client }) {
    return { key: await newTask(client, command.botId, command.label) };
  },
  // The bot's main task, as on a gateway however often it is asked; made only when it has none.
  async newMainTask(command, { client }) {
    const main = client.state.tasksByBot[command.botId]?.find((task) => task.isMain === true);
    if (main !== undefined) return { key: main.key };
    const { made } = await client.command("task.main.new", { botId: command.botId });
    return { key: made[0]! };
  },
  async sendMessage(command, viewer) {
    const key = viewer.mine(command.key);
    const { attachmentIds: ids, linkKeys } = command;
    if (ids.length === 0) {
      return { messageId: await send(viewer.client, key, command.text, linkKeys) };
    }
    return { messageId: await sendWithFiles(viewer, key, command.text, ids, linkKeys) };
  },
  // New bot's ask to set up, and the one a job's offer makes: a message in the bot's main task,
  // only on the engine the screen was read from.
  async sendSetupMessage(command, { client, mine }) {
    const key = mine(command.key);
    heldTo(client, command.stamp);
    const go = () => send(client, key, command.text).then((messageId) => ({ messageId }));
    const { id } = command;
    if (id === undefined) return go();
    const byId = setups.get(client) ?? new Map<string, Promise<{ messageId: string }>>();
    setups.set(client, byId);
    const earlier = byId.get(id);
    if (earlier !== undefined) return earlier;
    const going = go();
    byId.set(id, going);
    if (byId.size > MAX_SETUPS) byId.delete(byId.keys().next().value!);
    // Refused or never sent: the next press sends it. One whose outcome is unknown isn't sent again.
    going.catch((error: unknown) => {
      if (!(error instanceof OutcomeUnknownError) && byId.get(id) === going) byId.delete(id);
    });
    return going;
  },
  async stopRun(command, { client, mine }) {
    mine(command.key);
    await client.command("turn.stop", { turnId: command.runId });
  },
  async cancelQueued(command, { client, mine }) {
    mine(command.key);
    await client.command("queued.cancel", { messageId: command.messageId });
  },
  async sendQueuedNow(command, { client, mine }) {
    mine(command.key);
    await client.command("queued.send-now", { messageId: command.messageId });
  },
  // Read before anything is sent: the engine gives nothing back but the files, under their ids.
  async takeBackMessage(command, { client, mine, taken }) {
    const key = mine(command.key);
    const message = client.record(key)?.messages.find((each) => each.id === command.messageId);
    if (message === undefined) throw new Error(NOT_WAITING);
    await client.command("queued.take-back", { messageId: message.id });
    for (const file of message.files) taken.add(file.id);
    return {
      text: wordsOf(message),
      attachments: message.files.map((file) => ({
        id: file.id,
        fileName: file.name,
        mimeType: file.type,
        sizeBytes: file.size,
      })),
      links: message.links.map((link) => link.taskId),
    };
  },
  // The chip's state comes from the engine's record, never from the press.
  async unlinkThread(command, { client, mine }) {
    mine(command.key);
    heldTo(client, command.stamp);
    await client.command("message.unlink", {
      messageId: command.messageId,
      taskId: command.taskId,
    });
  },

  async answerQuestion(command, { client, mine }) {
    const request = requestOf(client, mine(command.key), command.questionId, "question");
    const keys = Object.keys(command.answers);
    const given = command.answers[ANSWER];
    if (keys.length !== 1 || given?.length !== 1) throw new Error(ONE_ANSWER);
    const answer = answerOf(request, given[0]);
    await client.command("request.answer", {
      turnId: request.turnId,
      requestId: request.id,
      answer,
    });
  },
  async dismissQuestion(command, { client, mine }) {
    const request = requestOf(client, mine(command.key), command.questionId, "question");
    await client.command("request.skip", { turnId: request.turnId, requestId: request.id });
  },
  async answerLateQuestion(command, { client, mine }) {
    const id = cardId({ turnId: command.runId, id: command.toolCallId });
    const request = requestOf(client, mine(command.key), id, "question");
    const ids = { turnId: request.turnId, requestId: request.id };
    const { made } =
      command.choice === "skip"
        ? await client.command("request.skip", ids)
        : await client.command("request.answer", {
            ...ids,
            answer: answerOf(request, command.choice.answers[0]),
          });
    // The message the answer became; an answer the running turn took is the request's own.
    return { messageId: made[0] ?? id };
  },
  async resolveApproval(command, { client, mine }) {
    const request = requestOf(client, mine(command.key), command.approvalId, "approval");
    const optionId = optionFor(request, command.decision);
    if (optionId === undefined) throw new Error(NO_SUCH_DECISION);
    await client.command("request.answer", {
      turnId: request.turnId,
      requestId: request.id,
      answer: { optionId },
    });
  },
} satisfies Handlers;
