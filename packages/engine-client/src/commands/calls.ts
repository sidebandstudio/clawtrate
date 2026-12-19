// Calls with a task's bot, each as the engine's own command. Only an engine whose welcome says it
// keeps calls (`ConnectionState.calls`) is sent one: on any other, each is refused with
// `NotAvailable` before anything goes, as the engine would refuse a kind it doesn't know.
import type { EngineClient } from "../client.ts";
import { NotAvailable } from "../errors.ts";
import type { Handlers } from "../session.ts";

/** The client, once its engine has said it keeps calls. */
function calling(client: EngineClient): EngineClient {
  if (client.state.connection.calls !== true) throw new NotAvailable();
  return client;
}

export const CALL_COMMANDS = {
  /** A call with the task's bot, its speech on this device; the engine names who started it. */
  async startCall(command, { client, mine }) {
    const taskId = mine(command.key);
    const { voice, pace } = command;
    const { made } = await calling(client).command("call.start", {
      taskId,
      speech: "local",
      ...(voice === undefined ? {} : { voice }),
      ...(pace === undefined ? {} : { pace }),
    });
    return { callId: made[0]! };
  },
  async endCall(command, { client, mine }) {
    mine(command.key);
    const { callId, incomplete } = command;
    await calling(client).command("call.end", { callId, ...(incomplete && { incomplete }) });
  },
  /**
   * What the person said, as the task's message said in the call: shown in the task at once while
   * it goes, as a typed message is, and replaced by the engine's own.
   */
  async sendSpoken(command, { client, mine }) {
    const taskId = mine(command.key);
    calling(client);
    const { callId, text } = command;
    const shown = { text, attachments: [], files: [], callId };
    const messageId = await client.sending(taskId, shown, async (outgoing) => {
      const payload = { taskId, text, call: { id: callId } };
      const { made } = await client.command("message.send", payload, outgoing);
      return made[0]!;
    });
    return { messageId };
  },
  async heard(command, { client, mine }) {
    mine(command.key);
    const { callId, messageId, upTo } = command;
    await calling(client).command("call.heard", { callId, messageId, upTo });
  },
  async callFeedback(command, { client, mine }) {
    mine(command.key);
    const { callId, feedback } = command;
    await calling(client).command("call.feedback", { callId, feedback });
  },
} satisfies Handlers;
