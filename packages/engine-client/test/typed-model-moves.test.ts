// A bot on a model its person typed, moved to another subscription of its agent: the first run there
// is on that very model. A real engine in this process with a scripted agent; every plan and model
// is a stand-in.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { AgentModel } from "@clawtrate/agents";
import { REVIEW_AGAIN } from "@clawtrate/engine/wire";
import { expect, it } from "vitest";
import { movedEffort, reviewedStart } from "../../ui/src/bots/reviewed-start.ts";
import { bot, engine, peer, stamp, until } from "./engine.ts";

const TYPED = "vendor/gpt-typed-2026-12-01";
const listed = (id: string): AgentModel => ({
  ...{ id, name: id, isDefault: id === "gpt-a", efforts: ["low", "high"], fast: false },
});

/** Ada on `model` at high effort, on Codex's own plan, with another plan, Spare, to go to. */
async function ada(model: string) {
  let models = [listed("gpt-a"), listed("gpt-b")];
  const e = await engine([[{ type: "say", pieces: ["Done."] }]], {
    look: async () => ({ found: true, signedIn: true, models }),
  });
  const me = await peer(e.address);
  const botId = await bot(me, "Ada", "Helps with the garden.", "full");
  const home = join(e.home, "..", "Spare");
  mkdirSync(home);
  const added = await me.client.command("subscription.add", {
    agent: "codex",
    name: "Spare",
    home,
  });
  const spare = added.made[0]!;
  const look = async () => {
    await me.client.call("agents.look", { fresh: true });
    await me.client.call("agents.look", { subscription: spare, fresh: true });
  };
  await look();
  await me.client.command("bot.update", { botId, model, effort: "high" });
  const binding = () => me.client.state.accounts.bindings.find((each) => each.botId === botId)!;
  await until(me.client, () => binding().model === model && binding().effort === "high");
  return {
    ...{ me, spare, binding },
    /** Its agent's lists have `next` alone, as a look finds them. */
    async lists(...next: string[]) {
      models = next.map(listed);
      await look();
      await until(me.client, (state) =>
        state.accounts.models.every((each) => next.includes(each.id) || each.id === "default"),
      );
    },
    /** The move as a press sends it; `typed` once the person has said they typed the model. */
    move(typed: boolean) {
      const { accounts } = me.client.state;
      const to = accounts.accounts.find((each) => each.id === `codex:${spare}`)!;
      const seen = {
        ...{ account: to.id, provider: "codex", model },
        effort: movedEffort(accounts, to, binding()),
      };
      const reviewed = reviewedStart(me.client.state, { ...seen, permissions: "full", typed })!;
      const at = stamp(me.client);
      return me.apply({ type: "changeBotAccount", botId, ...seen, reviewed, stamp: at });
    },
    /** What the scripted agent is started on for the bot's next message. */
    async firstRun() {
      const task = await me.client.command("task.create", { botId, title: "Beds" });
      await me.client.command("message.send", { taskId: task.made[0], text: "Which bed is dry?" });
      await until(me.client, () => e.agent.started.length > 0);
      return e.agent.started[0]!.choice;
    },
  };
}

it("#6768: a model kept as typed is what the first run on the other subscription starts on, at its effort", async () => {
  const at = await ada(TYPED);
  await at.move(true);
  await until(at.me.client, () => at.binding().account === `codex:${at.spare}`);
  expect(at.binding()).toMatchObject({ model: TYPED, effort: "high" });
  expect(await at.firstRun()).toMatchObject({ model: TYPED, effort: "high" });
});

it("#6768: a listed model that disappears leaves the bot on its subscription, model and effort", async () => {
  const at = await ada("gpt-b");
  await at.lists("gpt-a");
  await expect(at.move(false)).rejects.toThrow(`Codex no longer lists gpt-b. ${REVIEW_AGAIN}`);
  expect(at.binding()).toMatchObject({ account: "codex:codex", model: "gpt-b", effort: "high" });
  expect(await at.firstRun()).toMatchObject({ model: "gpt-b", effort: "high" });
});
