// One question asked of a person's own agent outside any bot or task: the engine's `agent.ask`,
// its stop, and which subscriptions can answer one. The answer goes to the screen that asked, as
// data: nothing of it is kept in the state.
import {
  randomId,
  readAskCapabilities,
  type AgentAskEnd,
  type CatalogModel,
} from "@clawtrate/core";
import {
  ASK_END_KINDS,
  type AgentAskAnswer,
  type AgentAskSubscriptions,
} from "@clawtrate/engine/wire";
import { subscriptionModels } from "../fold/accounts.ts";
import { OutcomeUnknownError } from "../errors.ts";
import { EngineRefusal } from "../requests.ts";
import type { Handlers } from "../session.ts";

export const ASK_COMMANDS = {
  // The engine's refusal is its plain words for the screen: the one other way a question ends.
  async askAgent(
    { subscription, model, effort, prompt, schema, wait, images, illustration, sampleId },
    viewer,
  ): Promise<AgentAskEnd> {
    const { client, imageOffers } = viewer;
    if (sampleId !== undefined && !client.state.connection.skillSamples)
      return { kind: "unsupported", refused: "Update the engine to use this." };
    if (images || illustration) {
      const offer = imageOffers.get(subscription);
      if (
        !offer ||
        (illustration && offer.illustration !== true) ||
        offer.connectedAt !== client.state.connection.connectedAt ||
        !client.subscriptions()?.some((row) => row.id === subscription && row.agent === offer.agent)
      )
        return {
          kind: "unsupported",
          refused: illustration
            ? "This subscription doesn't offer illustrations."
            : "This subscription can’t receive image references. Choose another model or remove the images.",
        };
    }
    const questionId = client.state.connection.skillSamples ? randomId() : undefined;
    if (questionId && viewer.question)
      return {
        kind: "busy",
        refused: "A question is already being answered here. Wait for it, or stop it.",
      };
    const payload = {
      ...(questionId && { questionId }),
      ...(sampleId !== undefined && { skillSample: true }),
      ...(illustration ? { illustration: true } : {}),
      ...(images ? { images } : {}),
      subscription,
      model,
      ...(effort === undefined ? {} : { effort }),
      prompt,
      ...(wait === undefined ? {} : { wait }),
      ...(schema === undefined ? {} : { schema }),
    };
    const question = {
      sampleId,
      async stop() {
        await client.call("agent.ask.stop", { questionId });
      },
    };
    if (questionId) viewer.question = question;
    try {
      const { answer } = (await client.call("agent.ask", payload)) as AgentAskAnswer;
      return { answer };
    } catch (error) {
      if (error instanceof OutcomeUnknownError)
        return { kind: "connection-lost", refused: error.message };
      if (error instanceof EngineRefusal) {
        const kind = ASK_END_KINDS.find((known) => known === error.kind);
        return kind === undefined ? { refused: error.reason } : { refused: error.reason, kind };
      }
      throw error;
    } finally {
      if (viewer.question === question) delete viewer.question;
    }
  },
  async stopAskingAgent({ sampleId }, { client, question }) {
    if (question && question.sampleId === sampleId) await question.stop();
    else if (sampleId === undefined && !client.state.connection.skillSamples)
      await client.call("agent.ask.stop", {});
  },
  async listAskableSubscriptions(_command, { client, imageOffers }) {
    const { connectedAt } = client.state.connection;
    const { subscriptions, asks: offered } = (await client.call(
      "agent.ask.subscriptions",
      {},
    )) as AgentAskSubscriptions;
    const asks = readAskCapabilities(offered);
    // The named subscriptions' own catalogs, by the id the designer asks with.
    const ownModels: Record<string, CatalogModel[]> = {};
    const rows = client.subscriptions();
    imageOffers.clear();
    for (const { id, agent } of rows ?? []) {
      if (!subscriptions.includes(id)) continue;
      if (asks?.[agent]?.images === true)
        imageOffers.set(id, {
          agent,
          connectedAt,
          ...(asks[agent].illustration ? { illustration: true as const } : {}),
        });
      const models = subscriptionModels({ agent, subscription: id }, rows);
      if (models !== null) ownModels[id] = models;
    }
    return {
      subscriptions: [...subscriptions],
      ...(asks ? { asks } : {}),
      ...(Object.keys(ownModels).length ? { ownModels } : {}),
    };
  },
} satisfies Handlers;
