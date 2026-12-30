// One task's own yes to the engine's Mac, ended from the app (#6463), against a real engine in this
// process, and one from before that can't end it. The Mac is a stand-in.
import type { ComputerHost } from "@clawtrate/engine";
import type { AgentRequest } from "@clawtrate/engine/wire";
import { expect, it } from "vitest";
import { NotAvailable } from "../src/errors.ts";
import { drawnAs, optionFor } from "../src/fold/cards.ts";
import { bot, engine, peer, stamp, until, type Peer } from "./engine.ts";

const computerHost: ComputerHost = { perform: async () => ({ status: "ready" }), close() {} };
const calls = (me: Peer) =>
  me.sockets
    .flatMap(({ sent }) => sent)
    .filter((frame) => String(frame.kind).startsWith("computer."));
/** The bot's main chat, on an engine whose welcome and lists `reshape` changes. */
async function chat(reshape?: (frame: Record<string, unknown>) => void) {
  const { address } = await engine([], { computerHost });
  const me = await peer(address, reshape && { reshape });
  const botId = await bot(me);
  const main = () => me.client.state.tasksByBot[botId]?.[0];
  await until(me.client, () => main() !== undefined);
  return { me, botId, main };
}

it("#6463: ending a task's access asks the engine for that one task and leaves the bot's switch alone", async () => {
  const { me, botId, main } = await chat();
  expect(me.client.state.connection.macTaskAccess).toBe(true);
  await me.apply({ type: "endTaskMac", key: main()!.key, stamp: stamp(me.client) });
  expect(calls(me).map(({ kind, payload }) => [kind, payload])).toEqual([
    ["computer.task.end", { taskId: main()!.key }],
  ]);
  expect(me.client.state.bots.find((each) => each.id === botId)?.canUseMac).toBe(false);
});

it("#6463: an engine from before it still says which task has access, and is never asked to end one", async () => {
  const { me, main } = await chat((frame) => {
    delete frame.macTaskAccess;
    for (const task of (frame.tasks ?? []) as Record<string, unknown>[]) task.mayUseMac = true;
  });
  await until(me.client, () => main()?.mayUseMac === true);
  expect(me.client.state.connection.macTaskAccess).toBe(false);
  await expect(
    me.apply({ type: "endTaskMac", key: main()!.key, stamp: stamp(me.client) }),
  ).rejects.toThrow(new NotAvailable().message);
  expect(calls(me)).toEqual([]);
});

it("#6463: access ended on the engine shown before this one is never sent to it", async () => {
  const { me, main } = await chat();
  await expect(
    me.apply({
      ...{ type: "endTaskMac", key: main()!.key },
      stamp: { ...stamp(me.client), gatewayId: "another" },
    }),
  ).rejects.toThrow();
  expect(calls(me)).toEqual([]);
});

it("#6661: a task with access says when it was made, and one without doesn't", async () => {
  let yes: unknown = true;
  let made: unknown;
  const { me, botId, main } = await chat((frame) => {
    delete frame.shellChanges;
    for (const task of (frame.tasks ?? []) as Record<string, unknown>[]) {
      task.mayUseMac = yes;
      made = task.createdAt;
    }
  });
  await until(me.client, () => main()?.mayUseMac === true);
  expect(made).toEqual(expect.any(Number));
  expect(main()?.createdAt).toBe(made);
  yes = undefined;
  await me.apply({ type: "setBotComputer", botId, on: true, stamp: stamp(me.client) });
  await until(me.client, () => main()?.mayUseMac !== true);
  expect(main()).not.toHaveProperty("createdAt");
});

it.each(["check_again", "allow_once"])(
  "#6631: one more look at a Mac is the card's own, sent as the %s its engine offers",
  (check) => {
    const request = {
      ...{ kind: "approval", action: { kind: "access", macBlocked: "copies" } },
      options: [
        { id: check, label: "Check again" },
        { id: "decline", label: "Not now" },
      ],
    } as AgentRequest;
    expect(drawnAs(request)).toBe("approval");
    expect(optionFor(request, "allow-once")).toBe(check);
    expect(optionFor(request, "deny")).toBe("decline");
    for (const lasting of ["allow-always", "allow-run"] as const)
      expect(optionFor(request, lasting)).toBeUndefined();
  },
);

it.each(["accessibility", "recording"] as const)(
  "#7175: only Open System Settings opens %s and Don't allow ends the wait",
  async (permission) => {
    const opened: string[] = [];
    const host: ComputerHost = {
      async perform(action) {
        if (action.action === "settings") opened.push(action.permission);
        if (!opened.length) return { status: permission };
        return action.action === "screenshot"
          ? { status: "picture", width: 160, height: 90, png: "AAAA" }
          : { status: "ready" };
      },
      close() {},
    };
    const { address } = await engine(
      [[{ type: "tool", id: "look", tool: "computer", input: { action: "screenshot" } }]],
      { computerHost: host },
    );
    const me = await peer(address);
    const botId = await bot(me, "Fern", "Counts the beds.", "full");
    await me.apply({ type: "setBotComputer", botId, on: true, stamp: stamp(me.client) });
    const press = async (decision: "deny" | "allow-once") => {
      const { key } = await me.apply({ type: "createTask", botId, text: "Look", label: null });
      const card = await until(me.client, (state) => state.transcripts[key]?.approvals[0]);
      expect(card.action?.computer).toBe(permission);
      await me.apply({
        type: "resolveApproval",
        key,
        approvalId: card.id,
        decision,
        expiresInDays: null,
      });
      await until(me.client, (state) => state.transcripts[key]?.runs[0]?.state === "completed");
      return me.client.record(key)?.requests[0]?.status;
    };
    expect(await press("deny")).toBe("skipped");
    expect(opened).toEqual([]);
    expect(await press("allow-once")).toBe("answered");
    expect(opened).toEqual([permission]);
  },
);
