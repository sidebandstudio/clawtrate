import { z } from "zod";
import { denyingRule, engineToolPrompt, TOOL_SERVER_NAME } from "@clawtrate/agents";
import { heldForTeam } from "../bots/team-stop.ts";
import { botCanReceive } from "../bots/index.ts";
import { neverMade, sameName, whyNotReady } from "../bots/record.ts";
import { cantPassOn, keptFromCall } from "../connections/google-models.ts";
import { cutAtWord } from "../tasks/commands.ts";
import { MAX_TOOL_RESULT_CHARS } from "./limits.ts";
import { answersReply, cameBack, MAX_TASK_CHAIN } from "./record.ts";
import { keysReviewed } from "./key-review.ts";
import {
  MESSAGE_THERE,
  type OutgoingFile,
  outgoingParts,
  readOutgoing,
  takeOutgoing,
} from "./outgoing.ts";
import { chatGoing } from "../turns/chat-note.ts";
import type { StoredEvent } from "../types.ts";
import {
  defineTool,
  goesOn,
  MAX_TASKS_PER_TURN,
  refuse,
  SESSION_ENDED,
  startCounted,
  startRefusal,
  type ToolContext,
} from "./tool.ts";
import {
  AGENT_NAMES,
  isKnown,
  MAX_ASKED_BOT_CHARS,
  MAX_ASKED_CHARS,
  MAX_MESSAGE_FILES,
} from "../wire/frames.ts";

/** The other bot's reply that `message_bot` returns is cut to this many characters. */
export const MAX_REPLY_CHARS = 8000;
/**
 * At most this many `message_bot` calls wait for a reply at once, across the engine. Each holds
 * the lane of the turn that made it while the task it waits on needs a lane of its own, so this
 * stays well below the worker's `MAX_LANES`; past it a call returns the new task's id at once.
 */
export const MAX_WAITING_CALLS = 2;
/** A path `message_bot` takes for a file is at most this long. */
const MAX_FILE_PATH_CHARS = 4096;

/**
 * The bot `bot` names, as `message_bot` sends to it: the bot with that id, else the one bot with
 * that name in any case; undefined for none or several. A bot that was never made is named only when
 * no other is, and a removed one only then too. A card names the bot from this too.
 */
export function botNamed<
  Bot extends {
    readonly id: string;
    readonly name: string;
    readonly status?: string;
    readonly failure?: string | null;
  },
>(bots: readonly Bot[], bot: string): Bot | undefined {
  const among = (each: readonly Bot[]) => {
    const named = each.filter(({ name }) => sameName(name, bot));
    return each.find(({ id }) => id === bot) ?? (named.length === 1 ? named[0] : undefined);
  };
  const listed = bots.filter(({ status }) => status !== "removed");
  return among(listed.filter((each) => !neverMade(each))) ?? among(listed) ?? among(bots);
}

/**
 * A card's words for a call of one of the engine's tools, from the bots' names in `bots`: a message
 * names the bot it will go to as it is called there, and a move to an agent's own subscription
 * names its program; undefined leaves the adapter's own.
 */
export function engineCard(
  bots: readonly { readonly id: string; readonly name: string }[],
  tool: string,
  input: Record<string, unknown>,
): string | undefined {
  if (tool === "set_bot_model" && isKnown(input.subscription)) {
    const program = AGENT_NAMES[input.subscription];
    return engineToolPrompt(tool, input, { subscriptionName: program, program });
  }
  const bot = tool === messageBot.name ? input.bot : undefined;
  const target = typeof bot === "string" ? botNamed(bots, bot) : undefined;
  return target && engineToolPrompt(tool, input, { botName: target.name });
}

/**
 * The person's own message to the task for the turn that waits, or one that turn can't be given
 * and that waits for its end: the bot stops waiting for the other bot to read it. A message kept
 * for when the bot is done, by a person who could have sent it now, ends nothing. Nor does what a
 * program said late of one it was given before (`message.answered-late`).
 */
function personWrote(context: ToolContext, event: StoredEvent): boolean {
  if (event.taskId !== context.taskId) return false;
  if (event.kind === "message.steered") return event.payload.late !== true;
  if (event.kind !== "message.sent" || event.payload.byClient !== true) return false;
  // The chat keeps a copy of a message handed to another bot. Only that bot gets a turn.
  if (event.payload.handedTo !== undefined) return false;
  if (event.payload.status === "steered") return true;
  return context.record.view((state) => state.runningTurn(context.taskId)?.canSteer) === false;
}

/**
 * How the first turn of a task an earlier attempt started has ended, as the event a wait takes
 * would say: undefined while it is queued or running.
 */
function endedOf(
  context: ToolContext,
  turnId: string | undefined,
): Pick<StoredEvent, "kind" | "payload"> | undefined {
  const status = context.record.view((state) =>
    turnId === undefined ? undefined : state.turn(turnId)?.status,
  );
  if (status === undefined || status === "queued" || status === "running") return undefined;
  return { kind: "turn.ended", payload: { turnId, status } };
}

/**
 * Whether a call that ended with no reply was given up by its program while its run goes on, so
 * the reply starts a turn: not ended by its session, nor in a run that ended or is being stopped.
 * Nor in one that itself answers a reply, as two bots never answer each other's on and on.
 */
const givenUpInRun = (context: ToolContext): boolean =>
  context.signal.reason !== SESSION_ENDED &&
  context.record.view((state) => {
    const turn = context.turnId === undefined ? undefined : state.turn(context.turnId);
    return turn?.status === "running" && !turn.stopRequested && !answersReply(state, turn);
  });

/** Whether the call's own run answers a reply, so that one it doesn't wait for starts no turn. */
const inAnswer = ({ record, turnId }: ToolContext): boolean =>
  record.view((state) => {
    const turn = turnId === undefined ? undefined : state.turn(turnId);
    return turn !== undefined && answersReply(state, turn);
  });

/** Whether the reply of a started task came back to this one and started a turn here. */
const hasItsTurn = (context: ToolContext, taskId: string): boolean =>
  context.record.view((state) => {
    const handoff = state.handoffOf(taskId);
    const back = handoff && cameBack(state, handoff);
    return back !== undefined && state.turnOfMessage(back.id) !== undefined;
  });

/**
 * The bot a message to `bot` goes to, or why none can be sent to it. Throws why none can go
 * `withFiles`.
 */
function recipient(context: ToolContext, bot: string, withFiles: boolean) {
  const target = botNamed(
    context.record.view((state) => state.bots()),
    bot,
  );
  if (target === undefined) return { refused: `No bot is named ${bot}.` };
  if (target.id === context.botId) return { refused: "You cannot message yourself." };
  if (target.status !== "ready") return { refused: whyNotReady(target) };
  if (withFiles && target.worksOn !== null) {
    if (context.elsewhere || !context.takesBotFiles?.(target.worksOn)) {
      return refuse(filesElsewhere(target.name), { why: "to-elsewhere" });
    }
    return { target, carrier: MESSAGE_THERE };
  }
  if (withFiles && !botCanReceive(context.botsRoot, target.id)) {
    return refuse(`Files can't be put in ${target.name}'s folder. Nothing was sent.`, {
      why: "no-folder",
    });
  }
  return { target };
}

/** Why nothing goes out once the call's run is over. */
const RUN_OVER = "This run was stopped or ended first. Nothing was sent.";

/** An older computer would tell the bot the person sent these files. */
const filesElsewhere = (name: string): string =>
  `${name} works on another computer. Files can't go with a message there yet.`;

/**
 * What a message starts: a task of `botId` with `text` and `files`, its reply sent back unless
 * waited for.
 */
const startOf = (
  botId: string,
  text: string,
  replyBack: boolean,
  files: readonly OutgoingFile[] = [],
) => ({ botId, text, replyBack, ...(files.length > 0 && { files }) });

export const messageBot = defineTool({
  name: "message_bot",
  description:
    "Sends a message from you as a new task for another bot to do on its own. On another " +
    "computer you can only message bots on that computer. Include the details the bot needs " +
    "each time. Only in an open team chat may it also get recent messages, sometimes just the " +
    "new ones. files sends that bot its own copies of files, from your folder or from what " +
    `the person gave you in this chat: at most ${MAX_MESSAGE_FILES}, and when one can't go, ` +
    "neither do the others nor the message. " +
    "With wait, holds until that bot's first turn ends and returns its reply; " +
    "without, returns the new task's id at once, and the reply comes back " +
    "to this task as a message from that bot. When too many calls already wait, it returns the " +
    "id at once, says it did not wait, and the reply comes back the same way. A reply that comes " +
    "after a wait ended comes back to this task too: it starts a turn when your program gave the " +
    "call up and your turn went on, unless that turn answers a reply itself or none can start, and " +
    "otherwise you see it on your next turn. A reply you ask for in a turn that is itself " +
    "answering a reply starts no turn: wait for it there. Counts " +
    `against the ${MAX_TASKS_PER_TURN} tasks one turn can start; tasks started from tasks go at ` +
    `most ${MAX_TASK_CHAIN} deep.`,
  input: {
    bot: z.string().min(1).max(MAX_ASKED_BOT_CHARS).describe("The other bot's name or id."),
    message: z.string().min(1).max(MAX_ASKED_CHARS).describe("What to say to it."),
    wait: z.boolean().optional().describe("Whether to wait for its reply."),
    files: z
      .array(z.string().min(1).max(MAX_FILE_PATH_CHARS))
      .optional()
      .describe(
        "Files to send with it: each a path inside your folder, such as out/report.pdf, or the " +
          "path you were told of a file the person gave you in this chat. Naming a file in message " +
          "doesn't send it.",
      ),
  },
  async outgoing({ bot, files = [] }, context) {
    if (files.length === 0) return undefined;
    const target = context.record.view((state) => botNamed(state.bots(), bot));
    return readOutgoing(
      context,
      files,
      undefined,
      target?.worksOn != null ? MESSAGE_THERE : undefined,
    );
  },
  sends({ bot }, { record, taskId, turnId }) {
    return record.view((state) => {
      const [source, target] = [state.task(taskId), botNamed(state.bots(), bot)];
      if (source === undefined || target === undefined || turnId === undefined) return undefined;
      return chatGoing(state, { source, target, turnId });
    });
  },
  refusal({ bot, message, wait = false }, context) {
    const files = context.approved;
    const to = recipient(context, bot, files !== undefined);
    if ("refused" in to) return to.refused;
    return startRefusal(context, startOf(to.target.id, message, !wait, files), "message_bot");
  },
  async run({ bot, message, wait = false, files: paths = [] }, context) {
    const to = recipient(context, bot, paths.length > 0);
    if ("refused" in to) return refuse(to.refused);
    const { target } = to;
    // Held before the start, so a call that does not wait has its reply come back to this task.
    const release = wait ? context.holdWait() : undefined;
    let taken;
    let asked;
    let ended;
    let waited = false;
    let paused = false;
    try {
      if (paths.length > 0) {
        const why = (files?: readonly OutgoingFile[]) =>
          startRefusal(
            context,
            startOf(target.id, message, release === undefined, files),
            "message_bot",
            // Said in no chat before the files are read: the reason may be theirs, or there is none.
            files !== undefined,
          );
        // Refused before any bytes are kept, unless an earlier attempt sent these very files.
        const refused =
          why() === undefined
            ? undefined
            : why(await readOutgoing(context, paths, undefined, to.carrier));
        if (refused !== undefined) return refuse(refused);
        taken = await takeOutgoing(context, paths, to.carrier);
        await keysReviewed(
          context,
          taken.files.map(({ hash, size }, at) => ({
            parts: outgoingParts(context, paths[at]!),
            bytes: () => context.files.read(hash, 0, size),
          })),
          { bot: target.name },
        );
        const current = recipient(context, target.id, true);
        if ("refused" in current) return refuse(current.refused);
        if (
          current.target.botSequence !== target.botSequence ||
          current.target.name !== target.name ||
          current.target.worksOn !== target.worksOn
        )
          return refuse("That bot changed. Nothing was sent.");
        // Reading them takes time: nothing goes out for a run that was stopped or ended meanwhile.
        if (context.signal.aborted || !goesOn(context)) return refuse(RUN_OVER);
      }
      const payload = {
        ...startOf(target.id, message, release === undefined, taken?.files),
        ...(context.approvedChat && { chatApproved: context.approvedChat }),
      };
      asked = startCounted(context, payload, "message_bot");
      if (!asked.found) context.tellStarted?.(asked.taskId);
      const turnId = asked.firstTurnId;
      // Found, its first turn may have ended already: the answer is the record's, with no wait. Not
      // one whose reply has a turn of its own here, behind this one, which carries on from it.
      const carriedOn = asked.found === true && hasItsTurn(context, asked.taskId);
      if (asked.found && !carriedOn) ended = endedOf(context, turnId);
      // Found and coming back here by itself, or back already, its reply starts a turn that carries
      // on from it: waited for too, it would be answered twice.
      waited = ended === undefined && release !== undefined && !asked.comesBack && !carriedOn;
      // One the first call's wait gave up on is this call's to give, and comes back only once.
      if (asked.found && (waited || ended !== undefined)) {
        context.commit("handoff.take", { taskId: asked.taskId });
      }
      const held = () =>
        turnId !== undefined && context.record.view((state) => heldForTeam(state, turnId));
      paused = held();
      if (waited && !paused) {
        // Its first turn's end, or that turn cancelled before it started (by a Stop of this turn).
        // This run being stopped by what leaves the other bot working, as the run limit does, ends
        // the wait too: its program may leave the call open, and a reply given to it would never
        // reach the chat. A person's Stop, which reaches that run in the same commit, waits for its
        // end, which says how it was stopped; one of a retry leaves alone a run its own call didn't
        // start.
        const id = asked.taskId;
        ended = await context.nextEvent(
          (event) =>
            ((event.kind === "turn.ended" || event.kind === "turn.cancelled") &&
              event.payload.turnId === turnId) ||
            (event.kind === "task.deleted" && event.taskId === id) ||
            (event.kind === "turn.stopping" &&
              event.payload.turnId === context.turnId &&
              context.record.view((state) => state.handoffOf(id)?.stop === null)) ||
            (event.kind === "botTeam.pauseChanged" && event.payload.paused === true && held()) ||
            personWrote(context, event),
        );
      }
    } finally {
      release?.();
      taken?.release();
    }
    const { taskId, found } = asked;
    const started = `Started task ${taskId} of ${target.name}.`;
    // A task an earlier attempt of this turn started is named by the call that started it alone.
    const naming = (text: string) => (found ? text : { text, startedTaskId: taskId });
    if (paused || ended?.kind === "botTeam.pauseChanged") {
      // Even a call made while answering a reply promises to bring this one back.
      context.commit("handoff.late", { taskId, back: true });
      return naming(
        `${target.name} is paused on this team. Task ${taskId} is queued. Continue without waiting. Its reply will come back here.`,
      );
    }
    if (ended === undefined && !waited) {
      // Found, its reply comes back here when it comes, as the wait it was asked with gave out.
      if (found) context.commit("handoff.late", { taskId });
      return naming(
        [
          started,
          ...(wait && release === undefined
            ? ["It did not wait for the reply: too many calls are waiting already."]
            : []),
          ...(!found && inAnswer(context)
            ? [
                `As this turn answers a reply itself, ${target.name}'s reply will start no turn ` +
                  "here: you see it on your next one.",
              ]
            : []),
        ].join(" "),
      );
    }
    if (ended?.kind === "task.deleted") {
      return naming(`${started} That task was deleted before it answered, so there is no reply.`);
    }
    const caller =
      context.elsewhere && context.turnId !== undefined
        ? context.startedThisTurn(context.turnId)
        : undefined;
    if (ended?.kind !== "turn.ended" && ended?.kind !== "turn.cancelled") {
      // The reply still comes back here when it comes, with no turn of its own; one whose call its
      // program gave up while its run goes on starts one, as a call that didn't wait has it.
      const back = ended === undefined && givenUpInRun(context);
      context.commit("handoff.late", { taskId, ...(back && { back }) });
      return naming(
        `${started} Its reply did not come in time. It comes back to this task when it does.`,
      );
    }
    if (ended.kind === "turn.cancelled") {
      return naming(`${started} Its turn was cancelled before it started, so there is no reply.`);
    }
    if (ended.payload.status !== "finished") {
      // The task was started, so the call still names it: said, not refused.
      return naming(`${started} Its turn ended ${String(ended.payload.status)} without a reply.`);
    }
    const messages = context.record.view((state) => state.messageBotReply(context.taskId, taskId));
    const reply = messages.map((each) => each.text).join("\n\n");
    if (reply.trim() === "") return naming(`${started} Its turn finished without a reply.`);
    if (keptFromCall(context, [taskId]) !== undefined) {
      // Said in the chat too, as one that comes later is, for the person to see.
      context.commit("handoff.late", { taskId });
      return naming(cantPassOn(target.name));
    }
    context.commit("handoff.replied", { taskId });
    const preview = cutAtWord(reply, MAX_REPLY_CHARS);
    const first = messages[0];
    const cut = preview !== reply || reply.length > MAX_TOOL_RESULT_CHARS;
    if (caller && first && cut) {
      // A waited reply never lands in the sender's history. Keep just that reply for this turn.
      (caller.replies ??= new Map()).set(first.id, { ...first, text: reply, fromBot: target.id });
      return naming(
        `For the full reply, call read_task with message_id "${first.id}" and no task_id this turn.\n${preview}`,
      );
    }
    if (cut && !context.elsewhere) {
      const deny = context.record.view((state) => state.bot(context.botId)?.rules?.deny) ?? [];
      const read =
        !context.work && denyingRule(deny, `mcp__${TOOL_SERVER_NAME}__read_task`) === undefined;
      const more = read ? ` For the full reply, call read_task with task_id "${taskId}".` : "";
      return naming(`Only the beginning of the reply is shown.${more}\n${preview}`);
    }
    return naming(preview);
  },
});
