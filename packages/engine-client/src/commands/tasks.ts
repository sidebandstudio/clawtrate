// The connection, tasks and chat: each command as the engine's own.
import {
  type BridgeCommand,
  randomId,
  type ReplyQuote,
  type RetryTarget,
  takenBackSend,
  unansweredSend,
  unsureSend,
  type QuestionAnswer,
} from "@clawtrate/core";
import { isMessageSendId, type AgentRequest, type Message } from "@clawtrate/engine/wire";
import { arrivedSend, BACK, type EngineClient, type Outgoing } from "../client.ts";
import { GivenBack, NotAvailable, OutcomeUnknownError, Withdrawn } from "../errors.ts";
import { EngineRefusal, NOT_CONNECTED } from "../requests.ts";
import { ANSWER, cardId, drawnAs, optionFor } from "../fold/cards.ts";
import { wordsOf } from "../fold/transcript.ts";
import type { Handlers } from "../session.ts";
import { heldTo } from "./bots.ts";
import { sendWithFiles } from "./files.ts";
import { botOf, checkedLinks } from "./links.ts";

export const NOT_OPEN_QUESTION = "That question is no longer open.";
export const ONE_ANSWER = "This question takes one answer.";
/** The engine's words for a message that is no longer waiting to run. */
export const NOT_WAITING = "That message is not waiting.";
/** The engine's own words for Edit on a waiting message whose passages wouldn't come back. */
const QUOTES_KEPT = "Edit this message on a device that supports reply quotes.";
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

/** Several options chosen together, for a question that takes them. */
function answersOf(request: AgentRequest, given: readonly QuestionAnswer[]) {
  const optionIds = given.map((each) => {
    const answer = answerOf(request, each);
    if (!("optionId" in answer)) throw new Error(ONE_ANSWER);
    return answer.optionId;
  });
  return { optionIds };
}

/**
 * A message to a task, shown in it at once while it goes; with `replyTo`, a reply to that one; with
 * `queue`, it waits for the running turn even where that turn would take it; with `past`, it goes
 * once though its bot has used its tokens for the week.
 */
function send(
  client: EngineClient,
  taskId: string,
  text: string,
  linkKeys?: readonly string[],
  replyTo?: string,
  quotes?: ReplyQuote[],
  sendId?: string,
  queue = false,
  past?: true,
  app?: string,
  retryOn?: RetryTarget,
  setup?: true,
): Promise<string> {
  const reply = replyTo === undefined ? {} : { replyTo };
  const shown = {
    text,
    attachments: [],
    files: [],
    ...(app && { app }),
    ...(quotes?.length && { quotes }),
    ...(replyTo && { replyToId: replyTo }),
    ...(queue && { queue: true as const }),
    ...(linkKeys?.length && { links: linkKeys }),
  };
  const go = async (outgoing: Outgoing) => {
    const links = await checkedLinks(client, botOf(client, taskId), linkKeys);
    const payload = {
      taskId,
      text,
      ...links,
      ...reply,
      ...(app && { app }),
      ...(quotes?.length && { quotes }),
      ...(queue && !outgoing.now && { queue: true as const }),
      ...(past && { pastWeekLimit: true as const }),
      ...(retryOn && { retryOn }),
      ...(setup && { setup }),
    };
    const { made } = await client.command("message.send", payload, outgoing);
    return made[0]!;
  };
  return client.sending(taskId, shown, go, sendId);
}

/**
 * A person's message from this task straight to another bot (`task.handTo`): its words and links,
 * and anything else it holds for the engine to refuse, so nothing is dropped unsaid. Its id is that
 * of the message this task keeps, which the engine names first. An engine that doesn't offer it is
 * sent nothing: a draft kept with its bot can come back to one.
 */
function handOff(
  client: EngineClient,
  taskId: string,
  command: Extract<BridgeCommand, { type: "sendMessage" }> & { handTo: string },
): Promise<string> {
  if (client.state.connection.handTo !== true) return Promise.reject(new NotAvailable());
  const { text, handTo: botId, linkKeys, replyToId, quotes, attachmentIds: ids } = command;
  const shown = { text, attachments: [], files: [], handTo: botId };
  const go = async (outgoing: Outgoing) => {
    const links = await checkedLinks(client, botOf(client, taskId), linkKeys);
    const payload = {
      taskId,
      botId,
      text,
      ...links,
      ...(replyToId !== undefined && { replyTo: replyToId }),
      ...(quotes?.length && { quotes }),
      ...(ids.length > 0 && { files: ids }),
      ...(command.pastWeekLimit && { pastWeekLimit: true as const }),
    };
    const { made } = await client.command("task.handTo", payload, outgoing);
    return made[0]!;
  };
  return client.sending(taskId, shown, go, command.sendId);
}

/** How many set-up asks with an id each client remembers, as a gateway keeps them. */
const MAX_SETUPS = 32;
/** A set-up ask by its id, per client: a second press with that id is the first one's message. */
const setups = new WeakMap<EngineClient, Map<string, Promise<{ messageId: string }>>>();
/**
 * The first requests sent again under the id of one that may have arrived (`again`), per client: a
 * press that didn't go says nothing of the one before it, so only the engine is believed.
 */
const doubted = new WeakMap<EngineClient, Set<string>>();

/**
 * A new task made with no message in it, whose answer was lost: nothing of the person's was sent,
 * so the composer gives the message back.
 */
const givenBack = <T>(making: Promise<T>) =>
  making.catch((error: unknown) => {
    throw error instanceof OutcomeUnknownError ? new Error(NOT_CONNECTED) : error;
  });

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
    viewer.open(command.key, command.preview === true, command.spare === true);
  },
  async closeSession(command, viewer) {
    viewer.close(command.key);
  },
  // Where a reader is: only the desktop app keeps it, with a machine's kept view.
  async keepPlace() {},
  async reloadSession(command, { client, mine }) {
    const key = mine(command.key);
    if (command.failed !== undefined && client.state.transcripts[key]?.error !== command.failed) {
      return;
    }
    client.reload(key);
  },

  // Followed before its first message, so nothing of the reply is missed. A message that links
  // threads, or is to a bot with a weekly limit, is made with its task in one write instead, so a
  // link or a limit that refuses it makes nothing; one that went and whose answer was lost is never
  // given back, as any send's isn't: it may be in its task. One made `aside` is never the viewer's
  // to hold: it is followed only while its message goes, beside the viewer's own hold if the person
  // opens it meanwhile, so letting go here never closes what they opened (#5888).
  async createTask(command, { client, created }) {
    const { botId, text, label } = command;
    const aside = async (make: () => Promise<string>) => ({ key: await make() });
    const makes = command.aside ? aside : created;
    const links = await checkedLinks(client, botId, command.linkKeys);
    const limited = Boolean(client.bot(botId)?.weekLimit) || command.pastWeekLimit;
    if (text !== "" && (limited || links.links !== undefined)) {
      return makes(async () => {
        const past = command.pastWeekLimit && { pastWeekLimit: true as const };
        const payload = { botId, title: label ?? "", text, ...links, ...past };
        return (await client.sendingNew("task.create", payload)).made[0]!;
      });
    }
    const task = await givenBack(makes(() => newTask(client, botId, label)));
    if (text === "") return task;
    if (command.aside) client.follow(task.key, true);
    // The task is made, by the engine's answer: only its message's own answer may be lost. One
    // whose message the task holds, by the command that sent it, started as it should.
    await send(client, task.key, text)
      .catch((error: unknown) => {
        if (arrivedSend(error)) return;
        throw unansweredSend(error) ? Object.assign(error as Error, { taskMade: true }) : error;
      })
      .finally(() => command.aside && client.unfollow(task.key, true));
    return task;
  },
  async branchTask(command, { client, mine }) {
    if (!client.state.connection.branchTask)
      throw new Error("This engine can't start a task from a reply.");
    const taskId = mine(command.key);
    const { made } = await client.command("task.branch", { taskId, messageId: command.messageId });
    return { key: made[0]! };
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
    const { handTo } = command;
    if (command.app && (handTo !== undefined || !viewer.client.state.connection.apps))
      throw new NotAvailable();
    if (handTo !== undefined)
      return { messageId: await handOff(viewer.client, key, { ...command, handTo }) };
    const { attachmentIds: ids, linkKeys, replyToId } = command;
    // An engine from before takes no `queue`: there the engine decides, as it always has.
    const queue = command.mode === "queue" && viewer.client.state.connection.queueSends === true;
    if (ids.length === 0) {
      return {
        messageId: await send(
          viewer.client,
          key,
          command.text,
          linkKeys,
          replyToId,
          command.quotes,
          command.sendId,
          queue,
          command.pastWeekLimit,
          command.app,
        ),
      };
    }
    return {
      messageId: await sendWithFiles(
        viewer,
        key,
        command.text,
        ids,
        linkKeys,
        replyToId,
        command.quotes,
        queue,
        command.engineFiles,
        command.pastWeekLimit,
        command.sendId,
        command.app,
      ),
    };
  },
  // New bot's ask to set up, and the one a job's offer makes: a message in the bot's main task,
  // only on the engine the screen was read from.
  async sendSetupMessage(command, { client, mine }) {
    const key = mine(command.key);
    heldTo(client, command.stamp);
    const { id, text, pastWeekLimit: past, again } = command;
    const go = async () => ({
      messageId: await send(
        client,
        key,
        text,
        undefined,
        undefined,
        undefined,
        // A new bot's first request goes under an id of its own: the engine takes it once, also
        // across a restart, and can say then whether it has it (`findSent`).
        isMessageSendId(id) ? id : undefined,
        false,
        past,
        undefined,
        command.retryOn,
        command.setup,
      ),
    });
    if (id === undefined) return go();
    const byId = setups.get(client) ?? new Map<string, Promise<{ messageId: string }>>();
    setups.set(client, byId);
    if (again && isMessageSendId(id)) {
      const ids = doubted.get(client) ?? new Set<string>();
      doubted.set(client, ids.add(id));
    }
    const earlier = byId.get(id);
    if (earlier !== undefined) return earlier;
    const going = go();
    byId.set(id, going);
    if (byId.size > MAX_SETUPS) byId.delete(byId.keys().next().value!);
    // Refused or never sent: the next press sends it. One whose outcome is unknown isn't sent again.
    going.catch((error: unknown) => {
      const unknown = error instanceof OutcomeUnknownError || unsureSend(error);
      // One under a message's own id may go again as it is: the engine takes it once.
      if ((!unknown || isMessageSendId(id)) && byId.get(id) === going) byId.delete(id);
    });
    return going;
  },
  async stopRun({ key, runId }, { client, mine }) {
    // Home follows running chats without opening them so replies stay unread.
    const runs = client.state.transcripts[key]?.runs;
    await client.stopTurn(runs?.some((run) => run.id === runId) ? key : mine(key), runId);
  },
  // One still waiting here behind the ones before it (`Shown.queue`) never reaches the engine.
  async cancelQueued(command, { client, mine }) {
    const key = mine(command.key);
    // One on its way goes back to the composer it came from, by its own send's end.
    if (client.takeBack(key, command.messageId)) return;
    if (client.endWait(key, command.messageId, new Withdrawn())) return;
    await client.command("queued.cancel", { messageId: command.messageId });
  },
  async sendQueuedNow(command, { client, mine }) {
    if (client.endWait(mine(command.key), command.messageId, "now")) return;
    await client.command("queued.send-now", { messageId: command.messageId });
  },
  async sendQueuedWith({ messageId, account, worksOn }, { client }) {
    await client.command("queued.send-with", {
      messageId,
      subscriptionId: account.slice(account.indexOf(":") + 1),
      ...(worksOn !== undefined && { worksOn }),
    });
  },
  // One still on its way here is waited for first: until then nothing can be said of it. One that
  // ended here says why; of one that couldn't be known then, the engine may know by now.
  async findSent({ key, sendId, edit }, { client, mine }) {
    const taskId = mine(key);
    if (edit !== undefined) {
      const payload = { messageId: edit, replyQuotes: true };
      try {
        // Asked again under its own id: the engine answers as it did before, or takes it out now.
        await client.commandOnce("queued.take-back", payload, sendId);
        return { found: "taken-back", reason: "" };
      } catch (error) {
        // Refused then or now, and so for good under this id. Nothing else says that it stays.
        if (error instanceof EngineRefusal && error.reason === NOT_WAITING)
          return { found: "sent" };
        throw error;
      }
    }
    const end = await client.ended(sendId);
    if (end === null) return { found: "sent" };
    const doubt = doubted.get(client)?.has(sendId) === true;
    if (end !== undefined && !unsureSend(end) && !doubt)
      return { found: takenBackSend(end) ? "taken-back" : "not-sent", reason: end.message };
    if (end !== undefined && !client.sendsNow()) return { found: "unsure" };
    const became = await client.settleSend(taskId, sendId);
    if (became === false) return { found: "not-sent", ...(end && { reason: BACK.lost }) };
    if (became !== null) return { found: "sent" };
    // Its chat may have it all the same. Not there, it may still arrive.
    const held = await client.holds(taskId, sendId);
    if (held === null && !client.sendsNow()) throw new Error(NOT_CONNECTED);
    if (held === true) return { found: "sent" };
    return { found: "unsure", ...(client.knowsIds() && { repeats: true as const }) };
  },
  // Read before anything is sent: the engine gives nothing back but the files, under their ids.
  async takeBackMessage(command, { client, mine, taken }) {
    const { settling, messageId } = command;
    const key = settling ? command.key : mine(command.key);
    const going = settling ? undefined : client.going(key, messageId);
    if (going?.quotes?.length && !command.replyQuotes) throw new Error(QUOTES_KEPT);
    const waits = going?.files.length === 0;
    if (waits && (command.look || client.endWait(key, command.messageId, new Withdrawn()))) {
      const links = [...(going.links ?? [])];
      const text = wordsOf({ text: going.text, links: links.map((taskId) => ({ taskId })) });
      return { text, attachments: [], links, ...(going.app && { app: going.app }) };
    }
    type Waits = Pick<Message, "id" | "text" | "files" | "links" | "quotes" | "app">;
    // An engine from before it said when, or what sent it, leaves those out.
    type Said = Partial<Pick<Message, "createdAt" | "commandId">>;
    let message: (Waits & Said) | undefined;
    const inChat = () => client.record(key)?.messages.find((each) => each.id === messageId);
    if (settling) {
      heldTo(client, settling);
      const read = await client.read("task.waiting", { taskId: key, messageId });
      heldTo(client, settling);
      message = (read as { message?: Message }).message;
    } else message = inChat();
    if (message === undefined) throw new Error(NOT_WAITING);
    const sendId = message.commandId === undefined ? inChat()?.commandId : message.commandId;
    const back = {
      text: wordsOf(message),
      ...(message.app && { app: message.app }),
      attachments: message.files.map((file) => ({
        id: file.id,
        fileName: file.name,
        mimeType: file.type,
        sizeBytes: file.size,
      })),
      links: message.links.map((link) => link.taskId),
      ...(settling && message.quotes && { quotes: message.quotes }),
      ...(settling && message.createdAt !== undefined && { at: message.createdAt }),
      ...(message.files.length > 0 && sendId !== undefined && { sendId }),
    };
    const { editId } = command;
    const { gatewayId: engineId } = client.state.connection;
    // Under an id it always goes as from an app that keeps quotes: one that doesn't is told before,
    // and before it keeps a copy without them (`look`), which `findSent` would take it out by.
    if ((command.look || editId !== undefined) && message.quotes?.length && !command.replyQuotes)
      throw new Error(QUOTES_KEPT);
    if (command.look) return back;
    if (editId === undefined)
      await client.command("queued.take-back", {
        messageId: message.id,
        ...(command.replyQuotes && { replyQuotes: true }),
      });
    else {
      const payload = { messageId: message.id, replyQuotes: true };
      await client.commandOnce("queued.take-back", payload, editId).catch((error: unknown) => {
        // The page has a copy, and asks for it under this id.
        if (!(error instanceof OutcomeUnknownError)) throw error;
        throw new GivenBack(error.message, "send-unsure");
      });
    }
    for (const { id, ...info } of back.attachments)
      taken.set(id, { info, engineId, from: message.id });
    return back;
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
    const key = mine(command.key);
    const request = requestOf(client, key, command.questionId, "question");
    if (request.secret) {
      // Only the run that asked takes it, whichever engine this is.
      const turn = client.record(key)?.turns.find((each) => each.id === request.turnId);
      if (request.status !== "open" || turn?.status !== "running" || turn.stopRequested)
        throw new Error(NOT_OPEN_QUESTION);
    }
    const keys = Object.keys(command.answers);
    const given = command.answers[ANSWER];
    if (keys.length !== 1 || !given?.length || (given.length > 1 && !request.several))
      throw new Error(ONE_ANSWER);
    const answer = given.length === 1 ? answerOf(request, given[0]) : answersOf(request, given);
    // Codex appends Skip to its choices. A normal answer would become a new message
    // if the run ends before it arrives. An option or typed answer named Skip still counts.
    const choice = given[0];
    if (
      request.kind === "question" &&
      typeof choice === "object" &&
      choice.option === request.options.length - 1 &&
      "optionId" in answer &&
      answer.optionId === "decline" &&
      request.options[choice.option]?.label === "Skip"
    ) {
      await client.command("request.skip", { turnId: request.turnId, requestId: request.id });
      return;
    }
    const payload = {
      ...{ turnId: request.turnId, requestId: request.id, answer },
      // An engine from before it takes the answer as it did.
      ...(command.liveOnly && { liveOnly: true }),
    };
    // A private one goes once. After a drop its question says whether it is needed again.
    if (request.secret)
      await client.commandOnce("request.answer", payload, `private-answer:${randomId()}`);
    else await client.command("request.answer", payload);
  },
  async dismissQuestion(command, { client, mine }) {
    const request = requestOf(client, mine(command.key), command.questionId, "question");
    await client.command("request.skip", { turnId: request.turnId, requestId: request.id });
  },
  async answerLateQuestion(command, { client, mine }) {
    const id = cardId({ turnId: command.runId, id: command.toolCallId });
    const request = requestOf(client, mine(command.key), id, "question");
    if (request.secret && command.choice !== "skip") throw new Error(NOT_OPEN_QUESTION);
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
    const permission = request.action?.computer;
    // A no skips both consent and Mac setup. Setup lists only Open System Settings.
    if (permission !== undefined && command.decision === "deny") {
      if (command.installClawtrate !== undefined) throw new Error(NO_SUCH_DECISION);
      await client.command("request.skip", { turnId: request.turnId, requestId: request.id });
      return;
    }
    const { readScope } = command;
    if (readScope !== undefined) {
      const action = request.action;
      const offered = action?.readScope;
      if (
        command.decision !== "allow-always" ||
        action?.kind !== "tool" ||
        action.tool !== "Read" ||
        !offered ||
        offered === "once" ||
        offered.kind !== readScope.kind ||
        offered.path !== readScope.path ||
        optionFor(request, "allow-once") !== "allow_once"
      )
        throw new Error(NO_SUCH_DECISION);
      await client.command("request.answer", {
        turnId: request.turnId,
        requestId: request.id,
        // A previous engine understands just this one use. Never send it an unscoped "always".
        answer: { optionId: "allow_once", readScope },
      });
      return;
    }
    const optionId = optionFor(request, command.decision);
    if (optionId === undefined) throw new Error(NO_SUCH_DECISION);
    // An email goes only as it was shown: Send names it by the digest the card showed.
    if (request.action?.mail !== undefined) {
      const send = command.decision === "allow-once";
      if (send && typeof command.shownDigest !== "string") throw new Error(NO_SUCH_DECISION);
      await client.command("request.answer", {
        turnId: request.turnId,
        requestId: request.id,
        answer: { optionId },
        ...(send && { digest: command.shownDigest }),
      });
      return;
    }
    const install = permission === "consent" && request.action?.installClawtrate === true;
    if (install !== (command.installClawtrate === true) || (install && command.decision === "deny"))
      throw new Error(NO_SUCH_DECISION);
    if (permission === "accessibility" || permission === "recording") {
      await client.call("computer.settings", { turnId: request.turnId, requestId: request.id });
      return;
    }
    // The engine's "Always allow": the option that allows once, kept for the bot as it answers.
    const always = command.decision === "allow-always" && !permission;
    await client.command("request.answer", {
      turnId: request.turnId,
      requestId: request.id,
      answer: { optionId, ...(always && { always }) },
      ...(install && { installClawtrate: true }),
    });
  },
} satisfies Handlers;
