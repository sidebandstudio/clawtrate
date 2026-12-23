// Calls with a task's bot, each as the engine's own command. Only an engine whose welcome says it
// takes calls (`ConnectionState.calls`) is sent a start or what is said in one: on any other, both
// are refused with `NotAvailable` before anything goes. The end of a call, what was heard of it and
// its feedback go to any engine, since calls may have gone off while one was on.
import { callSettleIdOf, type Payload } from "@clawtrate/engine/wire";
import type { EngineClient } from "../client.ts";
import { NotAvailable, OutcomeUnknownError } from "../errors.ts";
import { randomHex } from "../start-recovery.ts";
import { ALREADY_WAITING, EngineRefusal } from "../requests.ts";
import type { Handlers, Viewer } from "../session.ts";

/** The client, once its engine has said it takes calls. */
function calling(client: EngineClient): EngineClient {
  if (client.state.connection.calls !== true) throw new NotAvailable();
  return client;
}

/**
 * The viewer that asked for this start may be gone before its answer reaches the screen.
 * Keep following until the answer, event or receipt identifies the exact command's call.
 * A call found just by task or device might belong to another window.
 */
async function start(viewer: Viewer, key: string, payload: Payload) {
  const { client } = viewer;
  const engine = client.state.connection.gatewayId;
  const commandId = `call-start:${randomHex()}`;
  let id: string | undefined;
  let lost = false;
  let settling = false;
  let leaving = false;
  let ending = false;
  let following = true;
  let cut = false;

  const unfollow = () => {
    if (!following) return;
    following = false;
    client.unfollow(key);
  };
  const forget = () => {
    stop();
    if (viewer.call === owned) delete viewer.call;
    unfollow();
  };
  const finish = async (callId: string, incomplete = false) => {
    if (ending) return;
    ending = true;
    cut ||= incomplete;
    try {
      await client.command("call.end", { callId, ...(cut && { incomplete: true }) });
      forget();
    } catch (error) {
      ending = false;
      if (error instanceof OutcomeUnknownError || !client.sendsNow()) {
        leaving = true;
        check();
      } else forget();
      throw error;
    }
  };
  // A snapshot has no command ids. A missing start could still arrive on the old socket.
  // Retry only its settle, with the same id, after each connection that lost the answer.
  const settle = async () => {
    if (settling || !client.sendsNow()) return;
    settling = true;
    try {
      const { made } = await client.commandOnce(
        "call.settle",
        { commandId },
        callSettleIdOf(commandId),
      );
      if (viewer.call !== owned || client.state.connection.gatewayId !== engine) return forget();
      if (!made.length) return forget();
      id = made[0];
    } catch (error) {
      // Older engines refuse the command. Never infer ownership from a live call.
      if (error instanceof NotAvailable || error instanceof EngineRefusal) return forget();
      settling = false;
      if (error instanceof OutcomeUnknownError) check();
      return;
    }
    check();
  };
  const check = () => {
    if (viewer.call !== owned) return;
    const { status, gatewayId } = client.state.connection;
    if (status !== "connected") {
      leaving = true;
      return;
    }
    if (gatewayId !== engine) return forget();
    const record = client.record(key);
    if (!id) {
      if (!lost || client.state.transcripts[key]?.behind) return;
      if (record?.lastCallStart?.commandId !== commandId) return void settle();
      id = record.lastCallStart.callId;
    }
    if (record?.calls?.some((call) => call.id === id && call.ended !== null)) return forget();
    if (leaving && !ending && client.sendsNow()) void finish(id).catch(() => {});
  };
  const owned = {
    key,
    leave() {
      leaving = true;
      check();
    },
    end(callId: string, incomplete?: boolean) {
      return callId === id ? finish(callId, incomplete) : undefined;
    },
  };
  const stop = client.store.subscribe(check);
  viewer.call = owned;
  client.follow(key);
  try {
    const { made } = await client.commandOnce("call.start", payload, commandId);
    id = made[0]!;
    check();
    unfollow();
    return { callId: id };
  } catch (error) {
    if (error instanceof OutcomeUnknownError) {
      lost = leaving = true;
      id = error.made?.[0];
      check();
    } else forget();
    throw error;
  }
}

export const CALL_COMMANDS = {
  /** A call with the task's bot, its speech on this device; the engine names who started it. */
  async startCall(command, viewer) {
    const taskId = viewer.mine(command.key);
    calling(viewer.client);
    if (viewer.call) throw new Error(ALREADY_WAITING);
    const { voice, pace } = command;
    return start(viewer, taskId, {
      taskId,
      speech: "local",
      ...(voice === undefined ? {} : { voice }),
      ...(pace === undefined ? {} : { pace }),
    });
  },
  async endCall(command, viewer) {
    viewer.mine(command.key);
    const { callId, incomplete } = command;
    const ending = viewer.call?.end(callId, incomplete);
    if (ending) return ending;
    await viewer.client.command("call.end", { callId, ...(incomplete && { incomplete }) });
  },
  /**
   * What the person said, as the task's message said in the call: shown in the task at once while
   * it goes, as a typed message is, and replaced by the engine's own.
   */
  async sendSpoken(command, { client, mine }) {
    const taskId = mine(command.key);
    calling(client);
    const { callId, text, pastWeekLimit } = command;
    const shown = { text, attachments: [], files: [], callId };
    const messageId = await client.sending(taskId, shown, async (outgoing) => {
      const past = pastWeekLimit && { pastWeekLimit };
      const payload = { taskId, text, call: { id: callId }, ...past };
      const { made } = await client.command("message.send", payload, outgoing);
      return made[0]!;
    });
    return { messageId };
  },
  async heard(command, { client, mine }) {
    mine(command.key);
    const { callId, messageId, upTo } = command;
    await client.command("call.heard", { callId, messageId, upTo });
  },
  async callFeedback(command, { client, mine }) {
    mine(command.key);
    const { callId, feedback } = command;
    await client.command("call.feedback", { callId, feedback });
  },
} satisfies Handlers;
