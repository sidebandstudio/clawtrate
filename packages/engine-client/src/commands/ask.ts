// One question asked of a person's own agent outside any bot or task: the engine's `agent.ask`,
// its stop, and which subscriptions can answer one. The answer goes to the screen that asked, as
// data: nothing of it is kept in the state.
import type { AgentAskEnd } from "@clawtrate/core";
import type { AgentAskAnswer, AgentAskSubscriptions } from "@clawtrate/engine/wire";
import { EngineRefusal } from "../requests.ts";
import type { Handlers } from "../session.ts";

export const ASK_COMMANDS = {
  // The engine's refusal is its plain words for the screen: the one other way a question ends.
  async askAgent({ subscription, model, prompt, schema }, { client }): Promise<AgentAskEnd> {
    const payload = { subscription, model, prompt, ...(schema === undefined ? {} : { schema }) };
    try {
      const { answer } = (await client.call("agent.ask", payload)) as AgentAskAnswer;
      return { answer };
    } catch (error) {
      if (error instanceof EngineRefusal) {
        const { reason, kind } = error;
        return kind === undefined || kind === "active-run"
          ? { refused: reason }
          : { refused: reason, kind };
      }
      throw error;
    }
  },
  async stopAskingAgent(_command, { client }) {
    await client.call("agent.ask.stop", {});
  },
  async listAskableSubscriptions(_command, { client }) {
    const { subscriptions } = (await client.call(
      "agent.ask.subscriptions",
      {},
    )) as AgentAskSubscriptions;
    return { subscriptions: [...subscriptions] };
  },
} satisfies Handlers;
