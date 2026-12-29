// Two apps on the same engine, each reading the sign-in states it knows.
import { ScriptedAgent, type AgentLook } from "@clawtrate/agents";
import { expect, it } from "vitest";
import { connected, engine, peer, until } from "./engine.ts";

it("#7464: only apps that understand a missing paid plan get that state in Setup, checks and help", async () => {
  let paid = false;
  const claude = Object.assign(new ScriptedAgent({ turns: [] }), {
    async look(): Promise<AgentLook> {
      return paid
        ? { found: true, signedIn: true, plan: "pro" }
        : { found: true, signedIn: true, noPlanNamed: true };
    },
  });
  const { address } = await engine([], { agents: new Map([["claude", claude]]) });
  const sent: unknown[] = [];
  const older = await peer(address, {
    drop: (frame) => (sent.push(frame), false),
  });
  const current = await peer(address, { showsNeedsPlan: true });
  await Promise.all([connected(older.client), connected(current.client)]);
  const { made } = await current.client.command("subscription.add", {
    agent: "claude",
    name: "Work",
  });
  for (const [app, state] of [
    [older, "unknown"],
    [current, "needs-plan"],
  ] as const) {
    const { client } = app;
    const agents = expect.arrayContaining([expect.objectContaining({ agent: "claude", state })]);
    expect(await client.call("agents.look", { fresh: true })).toMatchObject({ agents });
    for (const subscription of ["claude", made[0]!])
      for (const fresh of [true, false])
        expect(await client.call("agents.look", { subscription, fresh })).toMatchObject({
          state,
        });
    expect(await client.read("help.check", {})).toMatchObject({ agents });
    await until(
      client,
      (view) => view.accounts.accounts.filter((row) => row.namesNoPaidPlan).length === 2,
    );
    expect(client.state.accounts.accounts.find((row) => row.title === "Work")?.ownSignIn).toBe(
      state,
    );
    expect(client.state.engineAgents).toEqual(agents);
    expect(
      client.state.accounts.accounts.find(
        (row) => row.namesNoPaidPlan && row.ownSignIn === undefined,
      )?.status,
    ).toBe(app === older ? "unknown" : "ok");
  }
  paid = true;
  await current.client.call("agents.look", { fresh: true });
  for (const { client } of [older, current])
    await until(client, (view) =>
      view.engineAgents?.some((row) => row.agent === "claude" && row.state === "ready"),
    );
  expect(JSON.stringify(sent)).not.toContain("needs-plan");
});

it("#7464: a bot can be brought to a signed-in account that needs a paid plan", async () => {
  const claude = Object.assign(new ScriptedAgent({ turns: [] }), {
    look: async (): Promise<AgentLook> => ({ found: true, signedIn: true, noPlanNamed: true }),
  });
  const { address } = await engine([], { agents: new Map([["claude", claude]]) });
  const { client } = await peer(address, { showsNeedsPlan: true });
  await connected(client);
  const created = await client.command("bot.create", {
    ...{ name: "Wren", job: "", picture: null, agent: "claude", subscription: "claude" },
  });
  const work = await client.command("subscription.add", { agent: "claude", name: "Work" });
  const [botId, subscription] = [created.made[0]!, work.made[0]!];
  expect(await client.call("agents.look", { subscription, fresh: true })).toMatchObject({
    state: "needs-plan",
  });
  await client.command("bot.relocate", { botId, worksOn: null, subscription });
  await until(client, ({ accounts }) =>
    accounts.bindings.some(
      (row) => row.botId === botId && row.account === `claude:${subscription}`,
    ),
  );
});
