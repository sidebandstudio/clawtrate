// A bot moved to another agent program through the app's client: the app says beforehand how many of
// its chats have a model of their own, and shows them on the bot's once it has moved. A real engine
// in this process with a scripted agent.
import { expect, it } from "vitest";
import { bot, engine, peer, stamp, until } from "./engine.ts";

it("#5918: the app counts a bot's chats with their own model, and has none after a change of program", async () => {
  const e = await engine([]);
  const me = await peer(e.address);
  const botId = await bot(me, "Ada", "Helps with the garden.", "full");
  const ada = () => me.client.state.bots.find((each) => each.id === botId)!;
  const made = await me.client.command("task.create", { botId, title: "Plan" });
  const taskId = made.made[0]!;
  await me.client.command("task.model.set", { taskId, model: "gpt-b", effort: "low" });
  await until(me.client, () => ada().ownModels !== undefined);
  expect(ada().ownModels).toEqual({ chats: 1 });
  await me.apply({
    ...{ type: "changeBotAccount", botId, account: "claude:claude", provider: "claude" },
    ...{ model: "default", effort: null, stamp: stamp(me.client) },
  });
  await until(me.client, () => ada().ownModels === undefined);
  const task = me.client.state.tasksByBot[botId]!.find((each) => each.key === taskId)!;
  expect(task.modelOverride ?? null).toBeNull();
  expect(task.effort ?? null).toBeNull();
});
