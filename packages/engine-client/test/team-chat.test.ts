// A bot team's open chat (#4322) as the app reads it, from a real engine in this process whose
// scripted agents work in it: what each bot said and asked there, and where each stands; and an
// engine from before it.
import { mkdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { ScriptedAgent, type AgentAdapter, type ScriptStep } from "@clawtrate/agents";
import type { BridgeResultFor, TeamEntry } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import type { EngineClient } from "../src/client.ts";
import { exchangedFile, holdShown, MAX_SHOWN_FILES } from "../src/commands/exchange.ts";
import { handedForSave } from "../src/commands/handed.ts";
import { NotAvailable } from "../src/index.ts";
import { bot, engine, peer, SECRET, stamp, until, type Peer } from "./engine.ts";

const say = (words: string): ScriptStep => ({ type: "say", pieces: [words] });
const ask = (name: string, message: string): ScriptStep => ({
  ...{ type: "tool", id: `to-${name}`, tool: "message_bot" },
  input: { bot: name, message },
});
const COMMAND: ScriptStep = {
  ...{ type: "ask", id: "run", kind: "approval", prompt: "sort prices.csv" },
  options: [
    { id: "accept", label: "Allow" },
    { id: "decline", label: "Decline" },
  ],
  action: { kind: "command", command: "sort prices.csv", exact: true },
};

/** Each bot plays its own scripts, one a turn, whichever of its tasks the turn is in. */
function cast(scripts: Record<string, ScriptStep[][]>): AgentAdapter {
  return {
    kind: "scripted",
    capabilities: () => new ScriptedAgent({ turns: [] }).capabilities(),
    async openSession(input) {
      mkdirSync(input.cwd, { recursive: true });
      writeFileSync(join(input.cwd, "prices.csv"), "street,price\n");
      const turns: ScriptStep[][] = [];
      const session = await new ScriptedAgent({ turns }).openSession(input);
      return {
        subscribe: (listener) => session.subscribe(listener),
        startTurn: (turn) => {
          turns.push(scripts[basename(input.cwd)]?.shift() ?? []);
          return session.startTurn(turn);
        },
        steerTurn: (steer) => session.steerTurn(steer),
        interruptTurn: () => session.interruptTurn(),
        respond: (answer) => session.respond(answer),
        close: () => session.close(),
      };
    },
  };
}

/** Pip leads June and Otto in an open chat, and the person sent it one message. */
async function talking(
  scripts: Record<string, ScriptStep[][]>,
  options: Parameters<typeof peer>[1] = {},
) {
  const { address } = await engine([], { agents: new Map([["codex", cast(scripts)]]) });
  const me = await peer(address, options);
  const pip = await bot(me, "Pip", undefined, "full");
  const june = await bot(me, "June", undefined, "full");
  const otto = await bot(me, "Otto");
  const members = [pip, june, otto].map((botId) => ({ botId, role: "" }));
  const { teamId } = await me.apply({
    type: "createBotTeam",
    team: { name: "Homes", goal: "", example: "", leadBotId: pip, route: "open", members },
    stamp: stamp(me.client),
  });
  const { key } = await me.apply({ type: "openBotTeamChat", teamId, stamp: stamp(me.client) });
  await me.apply({ type: "openSession", key });
  await until(me.client, (state) => state.transcripts[key]?.status === "ready");
  await me.apply({
    ...{ type: "sendMessage", key, text: "Is it a fair price?", mode: "auto", attachmentIds: [] },
  });
  return { me, key, pip, june, otto };
}

const read = async (me: Peer, key: string, more: object = {}) => {
  const page = await me.apply({
    ...{ type: "readTeamEntries", key, stamp: stamp(me.client) },
    ...more,
  } as { type: "readTeamEntries"; key: string; stamp: ReturnType<typeof stamp> });
  if (page.status !== "page") throw new Error(page.status);
  return page;
};
const stands = async (me: Peer, key: string) => {
  const list: BridgeResultFor<{
    type: "readTeamAsked";
    key: string;
    stamp: ReturnType<typeof stamp>;
  }> = await me.apply({ type: "readTeamAsked", key, stamp: stamp(me.client) });
  if (list.status !== "read") throw new Error(list.status);
  return list.asked;
};
/** The task the chat's lead opened of the bot. */
const childOf = (me: Peer, botId: string, key: string) => {
  const { transcripts, tasksByBot } = me.client.state;
  const asked = transcripts[key]?.runs
    .flatMap((run) => run.steps)
    .find((step) => step.messaged?.botId === botId);
  return tasksByBot[botId]?.find((task) => task.key === asked?.messaged?.taskId);
};

describe("a bot team's open chat in the app", () => {
  it("#8692: a message stopped before the lead had it goes again once, and the old run offers it no more", async () => {
    const which: ScriptStep = { type: "ask", id: "q", kind: "question", prompt: "Which street?" };
    const { me, key } = await talking({ pip: [[which], [say("It has shade.")]] });
    const { id: runId } = await until(me.client, (state) => {
      const run = state.transcripts[key]?.runs[0];
      return run?.pendingCards.length === 1 && run;
    });
    const { messageId } = await me.apply({
      ...{ type: "sendMessage", key, text: "And the yard?", mode: "queue", attachmentIds: [] },
    });
    const runOf = (id: string) =>
      me.client.state.transcripts[key]?.runs.find((run) => run.anchorItemId === id);
    const waits = await until(me.client, () => runOf(messageId));
    await me.apply({ type: "stopRun", key, runId: waits.id });
    await until(me.client, () => runOf(messageId)?.notGiven);

    const press = { type: "sendAgain", key, messageId } as const;
    const [first, second] = await Promise.all([me.apply(press), me.apply(press)]);
    expect(second).toEqual(first);
    await until(me.client, () => runOf(messageId)?.sentAgain);
    await me.apply({ type: "stopRun", key, runId });
    await until(me.client, () => runOf(first.messageId)?.state === "completed");
    const said = me.client.record(key)!.messages.filter(({ role }) => role === "person");
    expect(said.map(({ text }) => text)).toEqual([
      ...["Is it a fair price?", "And the yard?", "And the yard?"],
    ]);
  });

  it("#4322: the files it knows of have a limit, the oldest go first, and those of an open chat stay", () => {
    const state = { transcripts: { chat: {} } as Record<string, object> };
    const client = { state } as unknown as EngineClient;
    const file = (id: string, taskId: string) => ({
      ...{ id, taskId, name: "prices.csv", type: "text/csv", size: 1 },
    });
    const others = (from: string) => {
      for (let n = 0; n < MAX_SHOWN_FILES; n += 1)
        holdShown(client, "other", file(`${from}-${n}`, "june-2"));
    };
    holdShown(client, "chat", file("shown", "june-1"));
    others("a");
    // By both ways to it: its bot's task, and the chat that shows it.
    expect(exchangedFile(client, "june-1", "shown")).toBeDefined();
    expect(exchangedFile(client, "chat", "shown")).toBeDefined();
    expect(exchangedFile(client, "june-2", "a-0")).toBeUndefined();
    expect(exchangedFile(client, "june-2", `a-${MAX_SHOWN_FILES - 1}`)).toBeDefined();
    delete state.transcripts.chat;
    others("b");
    expect(exchangedFile(client, "june-1", "shown")).toBeUndefined();
    expect(exchangedFile(client, "chat", "shown")).toBeUndefined();
  });

  it("#4322: gives each answer whole with its file, and an approval as its card, answered in its bot's task", async () => {
    const { me, key, june, otto } = await talking({
      pip: [
        [ask("June", "Check the price"), ask("Otto", "Sort the sales"), say("Both are on it.")],
      ],
      june: [
        [
          { type: "tool", id: "file", tool: "send_file", input: { path: "prices.csv" } },
          say(`It is fair. ${SECRET}`),
        ],
      ],
      otto: [[COMMAND, say("Sorted.")]],
    });
    expect(me.client.state.connection.botTeamOpen).toBe(true);
    const waits = await until(me.client, () => {
      const theirs = childOf(me, otto, key);
      const done = childOf(me, june, key)?.status === "done";
      return done && theirs?.waitingFor === "approval" && theirs;
    });
    const { entries, earlier } = await read(me, key);
    expect(earlier).toBeNull();
    const answer = entries.find((each) => each.kind === "answer")!;
    const request = entries.find((each) => each.kind === "approval")!;
    expect(entries).toHaveLength(2);
    expect(answer).toMatchObject({ botId: june, asked: { messageId: null } });
    expect(answer).not.toHaveProperty("late");
    // The credential the app holds is hidden here as everywhere.
    expect(answer.text).toContain("It is fair.");
    expect(answer.text).not.toContain(SECRET);
    expect(answer.files).toMatchObject([{ name: "prices.csv", sizeBytes: 13 }]);
    expect(request).toMatchObject({
      ...{ botId: otto, taskKey: waits.key },
      card: { status: "pending", sessionKey: waits.key, agentId: otto },
    });
    // Its file is read from June's task, which isn't open here.
    const file = await me.apply({
      type: "readChatFile",
      key: answer.taskKey,
      artifactId: answer.files[0]!.artifactId!,
      stamp: stamp(me.client),
    });
    expect(file.status).toBe("content");
    // From the chat that shows it, the one open here, it is read and saved all the same (#7158).
    expect([...me.session.openTasks()]).toEqual([key]);
    const { artifactId } = answer.files[0]!;
    const here = { key, artifactId: artifactId!, stamp: stamp(me.client) };
    expect((await me.apply({ type: "readChatFile", ...here })).status).toBe("content");
    const saved: Uint8Array[] = [];
    const whole = handedForSave(me.client, here.stamp, key, here.artifactId);
    for await (const piece of whole.pieces()) saved.push(piece);
    expect(Buffer.concat(saved).toString()).toBe("street,price\n");

    expect((await stands(me, key)).map(({ botId, state }) => [botId, state])).toEqual([
      [june, "answered"],
      [otto, "waiting"],
    ]);
    // Answered once, in Otto's own task, and settled in what the chat reads next.
    await me.apply({ type: "openSession", key: waits.key });
    await until(me.client, (state) => state.transcripts[waits.key]?.approvals.length === 1);
    await me.apply({
      type: "resolveApproval",
      key: waits.key,
      approvalId: request.card.id,
      decision: "allow-once",
      expiresInDays: null,
    });
    await until(me.client, () => childOf(me, otto, key)?.status === "done");
    const after = await read(me, key, { startedKey: waits.key });
    expect(after.entries.map(({ kind }) => kind)).toEqual(["approval", "answer"]);
    expect((after.entries[0] as Extract<TeamEntry, { kind: "approval" }>).card.status).toBe(
      "allowed",
    );
    const [, done] = await stands(me, key);
    expect(done).toMatchObject({ state: "answered", run: { state: "completed", steps: [] } });
  });

  it("#4322: a Stop says in the chat what it found of each bot", async () => {
    const { me, key, pip, otto } = await talking({
      pip: [[ask("Otto", "Sort the sales"), say("Otto is on it.")]],
      otto: [[COMMAND]],
    });
    await until(me.client, () => childOf(me, otto, key)?.waitingFor === "approval");
    await until(me.client, (state) =>
      state.tasksByBot[pip]?.some((task) => task.key === key && task.status === "done"),
    );
    await me.apply({ type: "stopBotTeam", key });
    const stopped = await until(
      me.client,
      (state) => state.transcripts[key]?.items.find((item) => item.teamStopped)?.teamStopped,
    );
    expect(stopped).toMatchObject([{ botId: otto, was: "waiting" }]);
    await until(me.client, () => childOf(me, otto, key)?.status === "stopped");
    expect(await stands(me, key)).toMatchObject([{ botId: otto, state: "stopped" }]);
  });

  it("#4322: an engine from before open chats is asked for neither read and sent no route, and its teams talk through the lead", async () => {
    const { address } = await engine([]);
    const me = await peer(address, {
      reshape: (frame) => {
        if (frame.t === "welcome") frame.botTeams = { proposals: true };
        const teams = (frame as { shell?: { botTeams?: { route?: string }[] } }).shell?.botTeams;
        for (const team of teams ?? []) delete team.route;
      },
    });
    const members = [await bot(me, "Pip"), await bot(me, "June")].map((botId) => ({
      botId,
      role: "",
    }));
    const team = {
      ...{ name: "Homes", goal: "", example: "", leadBotId: members[0]!.botId },
      members,
    };
    const at = stamp(me.client);
    await expect(
      me.apply({ type: "createBotTeam", team: { ...team, route: "open" }, stamp: at }),
    ).rejects.toThrow(NotAvailable);
    const { teamId } = await me.apply({
      ...{ type: "createBotTeam", team: { ...team, route: "lead" }, stamp: at },
    });
    expect(me.client.state.botTeams).toMatchObject([{ id: teamId, route: "lead" }]);
    const { key } = await me.apply({ type: "openBotTeamChat", teamId, stamp: at });
    await me.apply({ type: "openSession", key });
    for (const type of ["readTeamEntries", "readTeamAsked"] as const)
      expect(await me.apply({ type, key, stamp: at })).toEqual({ status: "unsupported" });
    const sent = me.sockets.flatMap((socket) => socket.sent);
    expect(sent.some((frame) => String(frame.kind).startsWith("botTeam.asked"))).toBe(false);
    expect(sent.some((frame) => String(frame.kind).startsWith("botTeam.entries"))).toBe(false);
    const made = sent.find((frame) => frame.kind === "botTeam.create")!;
    expect(made.payload).not.toHaveProperty("route");
  });
});
