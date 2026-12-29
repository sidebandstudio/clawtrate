// A bot's rules against a whole engine, on the scripted agent: a person sets them with
// `bot.update`, the shell says whether its agent's program holds each, its turns' sessions are given
// them, a call they deny is blocked and recorded as a card, and a bot whose program can't hold them
// does not run.

import {
  notCheckedLine,
  notHeldLine,
  RulesNotHeldError,
  ScriptedAgent,
  type ScriptStep,
  type AgentAdapter,
  type OpenSessionInput,
} from "@clawtrate/agents";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { ENGINE_PROTOCOL, startEngine } from "../src/index.ts";
import { COPY_TEXT, FIGURES_TEXT, LEARN_TEXT, SKILL_TEXT } from "../src/situation.ts";
import { connect, owner, SECRET, type Frame, type Peer } from "./socket.ts";

async function until(peer: Peer, match: (frame: Frame) => boolean): Promise<Frame> {
  for (;;) {
    const frame = await peer.next();
    if (match(frame)) return frame;
  }
}

let ids = 0;
async function command(peer: Peer, kind: string, payload: Frame): Promise<Frame> {
  const id = `c-${++ids}`;
  peer.send({ t: "command", id, kind, payload });
  return until(peer, (frame) => frame.t === "result" && frame.id === id);
}

/** The task as the engine holds it once its first `count` turns have ended, however they ended. */
async function ended(peer: Peer, taskId: string, count = 1): Promise<Frame> {
  for (;;) {
    peer.send({ t: "follow", stream: "task", taskId });
    const shown = await until(peer, (each) => each.t === "task.snapshot" && each.taskId === taskId);
    peer.send({ t: "unfollow", stream: "task", taskId });
    const turns = shown.turns as Frame[];
    const over = turns.filter(({ status }) =>
      ["finished", "failed", "stopped"].includes(String(status)),
    );
    if (over.length >= count) return shown;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/** The bot as the shell next shows it once `ready` holds of it. */
async function shownBot(peer: Peer, botId: string, ready: (bot: Frame) => boolean) {
  peer.send({ t: "follow", stream: "shell" });
  const frame = await until(
    peer,
    (each) =>
      each.t === "shell" &&
      (each.bots as Frame[]).some(
        (bot) => bot.id === botId && bot.status === "ready" && ready(bot),
      ),
  );
  peer.send({ t: "unfollow", stream: "shell" });
  return (frame.bots as Frame[]).find((bot) => bot.id === botId)!;
}

const made = (result: Frame) => (result.made as string[])[0] as string;

/** An engine whose `agent` plays `agent`'s scripts, keeping what each session was opened with. */
async function engineWith(
  kind: string,
  agent: ScriptedAgent,
  before: (input: OpenSessionInput) => void | Promise<void> = () => {},
  others: Record<string, AgentAdapter> = {},
) {
  const home = join(tempDir("engine-bot-rules-"), "home");
  const opened: OpenSessionInput[] = [];
  const adapter: AgentAdapter = {
    kind: agent.kind,
    capabilities: () => agent.capabilities(),
    openSession: async (input) => {
      await before(input);
      opened.push(input);
      return agent.openSession(input);
    },
  };
  const engine = await startEngine({
    home,
    ownerSecret: SECRET,
    agents: new Map([[kind, adapter], ...Object.entries(others)]),
    env: {},
  });
  onTestFinished(() => engine.close());
  const peer = await owner(engine.port);
  const botId = made(
    await command(peer, "bot.create", { name: "Ada", job: "Plans.", agent: kind }),
  );
  await shownBot(peer, botId, () => true);
  return { peer, botId, opened, engine, home, agents: new Map([[kind, adapter]]) };
}

describe("#3548: a bot's rules on the engine", () => {
  it("#3548: blocks a denied tool and a write outside its files as rows in the chat naming the rule, and lets the rest run", async () => {
    const agent = new ScriptedAgent({
      turns: [
        [
          { type: "use", id: "send", tool: "mcp__mail__send", input: { to: "a@example.invalid" } },
          { type: "use", id: "read", tool: "mcp__mail__read", input: {} },
          {
            type: "use",
            id: "log",
            tool: "Write",
            input: { file_path: "habits.md", content: "x" },
          },
          {
            type: "use",
            id: "other",
            tool: "Write",
            input: { file_path: "plan.md", content: "x" },
          },
          { type: "say", pieces: ["Done."] },
        ],
      ],
    });
    const { peer, botId, opened } = await engineWith("claude", agent);
    const rules = { deny: ["mcp__mail__send"], writeOnly: ["habits.md"] };
    expect(await command(peer, "bot.update", { botId, rules })).toMatchObject({ ok: true });
    // The shell says the shell is allowed, so each rule can be got around.
    const bot = await shownBot(peer, botId, (each) => each.rules !== undefined);
    expect(bot.rules).toEqual(rules);
    expect(bot.ruleStatus).toEqual({
      deny: { mcp__mail__send: "bypassable" },
      writeOnly: "bypassable",
    });

    const taskId = made(await command(peer, "task.create", { botId, title: "Plan" }));
    await command(peer, "message.send", { taskId, text: "Plan my week" });
    const shown = await ended(peer, taskId);
    expect(opened[0]?.rules).toEqual(rules);
    const items = (shown.items as Frame[]).map(({ id, kind, status, title }) => ({
      id,
      kind,
      status,
      title,
    }));
    expect(items).toEqual([
      { id: "send", kind: "tool_call", status: "failed", title: "mcp__mail__send" },
      { id: "read", kind: "tool_call", status: "completed", title: "mcp__mail__read" },
      { id: "log", kind: "tool_call", status: "completed", title: "Write" },
      { id: "other", kind: "tool_call", status: "failed", title: "Write" },
    ]);
    // Each blocked call is a row in the chat: what, and the rule that blocked it.
    const rows = (shown.messages as Frame[]).filter((each) => each.role === "system");
    expect(rows.map(({ text, line }) => ({ text, line }))).toEqual([
      {
        text: "Blocked: using mail's send — rule: no mcp__mail__send",
        line: { kind: "blocked", what: "using mail's send", rule: "no mcp__mail__send" },
      },
      {
        text: "Blocked: changing plan.md — rule: only habits.md",
        line: { kind: "blocked", what: "changing plan.md", rule: "only habits.md" },
      },
    ]);
    // Nothing was put to the person.
    expect(shown.requests ?? []).toEqual([]);

    // With the shell denied too, nothing gets around them.
    const held = { ...rules, deny: [...rules.deny, "shell"] };
    await command(peer, "bot.update", { botId, rules: held });
    const tightened = await shownBot(
      peer,
      botId,
      (each) =>
        (each.rules as Frame)?.deny !== undefined &&
        ((each.rules as Frame).deny as string[]).includes("shell"),
    );
    expect(tightened.ruleStatus).toEqual({
      deny: { mcp__mail__send: "enforced", shell: "enforced" },
      writeOnly: "enforced",
    });
    // Null clears them; a pattern that is no tool is refused.
    expect(await command(peer, "bot.update", { botId, rules: { deny: ["rm -rf"] } })).toMatchObject(
      { ok: false },
    );
    await command(peer, "bot.update", { botId, rules: null });
    const cleared = await shownBot(peer, botId, (each) => each.rules === undefined);
    expect(cleared.ruleStatus).toBeUndefined();
  });

  it("#3559: a bot whose rules keep it out of skills/ is not told to write skills", async () => {
    const say = [{ type: "say" as const, pieces: ["Noted."] }];
    const agent = new ScriptedAgent({ turns: [say, say] });
    const { peer, botId, opened } = await engineWith("claude", agent);
    const told = async (writeOnly: string[]) => {
      await command(peer, "bot.update", { botId, rules: { deny: [], writeOnly } });
      await shownBot(peer, botId, (each) => (each.rules as Frame)?.writeOnly !== undefined);
      const taskId = made(await command(peer, "task.create", { botId, title: "Plan" }));
      await command(peer, "message.send", { taskId, text: "Plan my week" });
      await ended(peer, taskId);
      return opened.at(-1)?.instructions ?? "";
    };
    const held = await told(["habits.md"]);
    expect(held).toContain(LEARN_TEXT);
    expect(held).not.toContain(SKILL_TEXT);
    expect(await told(["skills"])).toContain(SKILL_TEXT);
  });

  it.each(["codex", "claude"])(
    "#6570: a %s bot whose rules refuse it commands is not told to work figures out with one",
    async (kind) => {
      const say = [{ type: "say" as const, pieces: ["Noted."] }];
      const agent = new ScriptedAgent({ turns: [say] });
      const { peer, botId, opened } = await engineWith(kind, agent);
      const told = async (deny: string[]) => {
        await command(peer, "bot.update", { botId, rules: { deny } });
        await shownBot(peer, botId, (each) => (each.rules as Frame)?.deny !== undefined);
        const taskId = made(await command(peer, "task.create", { botId, title: "Plan" }));
        await command(peer, "message.send", { taskId, text: "Add these up" });
        await ended(peer, taskId);
        return opened.at(-1)?.instructions ?? "";
      };
      const allowed = await told(["web"]);
      expect(allowed.split("\n")).toContain(kind === "claude" ? COPY_TEXT : FIGURES_TEXT);
      const held = await told(["web", "shell"]);
      expect(held).toContain(COPY_TEXT);
      expect(held).not.toContain("with a command");
    },
  );

  it("#3548: does not run a bot whose agent's program can't hold its rules, and says why", async () => {
    const agent = new ScriptedAgent({ turns: [[{ type: "say", pieces: ["Sent."] }]] });
    const { peer, botId, opened } = await engineWith("codex", agent);
    await command(peer, "bot.update", { botId, rules: { deny: ["Write", "shell"] } });
    const bot = await shownBot(peer, botId, (each) => each.rules !== undefined);
    expect(bot.ruleStatus).toEqual({ deny: { Write: "not-enforced", shell: "bypassable" } });
    const taskId = made(await command(peer, "task.create", { botId, title: "Mail" }));
    await command(peer, "message.send", { taskId, text: "Send it" });
    const shown = await ended(peer, taskId);
    expect((shown.turns as Frame[])[0]?.status).toBe("failed");
    expect(JSON.stringify(shown)).toContain(
      "This bot's rules are not enforced on Codex: using Write.",
    );
    expect(opened).toEqual([]);
  });

  it("#3548: keeps the tools the bot's agent last said a session has, for its settings to offer", async () => {
    const agent = new ScriptedAgent({
      turns: [
        [
          {
            type: "tools",
            tools: ["mcp__mail__send", "Bash", "mcp__mail", "rm -rf", "Bash", "mcp__mail__read"],
          },
          { type: "say", pieces: ["Hi."] },
        ],
        [
          { type: "tools", tools: ["Bash", "mcp__course"] },
          { type: "say", pieces: ["Hi again."] },
        ],
      ],
    });
    const { peer, botId } = await engineWith("claude", agent);
    expect((await shownBot(peer, botId, () => true)).tools).toBeUndefined();
    const taskId = made(await command(peer, "task.create", { botId, title: "Mail" }));
    await command(peer, "message.send", { taskId, text: "Hello" });
    // Sorted, once each, and only what a rule can name.
    const first = await shownBot(peer, botId, (each) => each.tools !== undefined);
    expect(first.tools).toEqual(["Bash", "mcp__mail", "mcp__mail__read", "mcp__mail__send"]);
    await ended(peer, taskId);
    await command(peer, "message.send", { taskId, text: "Again" });
    // The next report replaces it.
    const next = await shownBot(peer, botId, (each) =>
      ((each.tools as string[] | undefined) ?? []).includes("mcp__course"),
    );
    expect(next.tools).toEqual(["Bash", "mcp__course"]);
  });

  it("#4320: a bot on Codex doesn't run with a rule its program can't be held to, and its settings say so", async () => {
    const report = (tools: string[], unheld?: string[]) => [
      { type: "tools" as const, tools, ...(unheld && { unheld }) },
      { type: "say" as const, pieces: ["Hi."] },
    ];
    // Each session plays them from the first.
    const turns = [report(["mcp__docs", "mcp__mail"]), report(["mcp__mail"], ["mcp__docs"])];
    const agent = new ScriptedAgent({ turns });
    let docs = true;
    const { peer, botId, opened } = await engineWith("codex", agent, ({ rules }) => {
      if (docs && rules?.deny.includes("mcp__docs"))
        throw new RulesNotHeldError(notHeldLine("Codex", ["using docs"]), ["mcp__docs"]);
    });
    const taskId = made(await command(peer, "task.create", { botId, title: "Notes" }));
    let sent = 0;
    const say = async () => {
      await command(peer, "message.send", { taskId, text: "Hello" });
      sent += 1;
      return ended(peer, taskId, sent);
    };
    // The settings offer the servers a report says a rule can hold.
    await say();
    expect((await shownBot(peer, botId, () => true)).tools).toBeUndefined();
    await say();
    expect((await shownBot(peer, botId, () => true)).tools).toEqual(["mcp__mail"]);

    // A rule already set says it isn't held, and the bot doesn't run with it.
    const deny = ["mcp__docs", "mcp__mail"];
    await command(peer, "bot.update", { botId, rules: { deny } });
    const status = { deny: { mcp__docs: "not-enforced", mcp__mail: "bypassable" } };
    const ruled = await shownBot(peer, botId, (each) => each.rules !== undefined);
    expect(ruled.ruleStatus).toEqual(status);
    const stopped = await say();
    expect((stopped.turns as Frame[]).at(-1)).toMatchObject({
      status: "failed",
      failureMessage:
        "This bot's rules are not enforced on Codex: using docs. Change its rules or what it runs on.",
    });
    expect(opened).toHaveLength(1);
    expect((await shownBot(peer, botId, () => true)).tools).toEqual(["mcp__mail"]);

    // With that server gone, the bot runs, and the rule is no longer one it isn't held to.
    docs = false;
    turns[0] = report(["mcp__mail"], []);
    await say();
    expect(opened).toHaveLength(2);
    expect(await shownBot(peer, botId, () => true)).toMatchObject({
      tools: ["mcp__mail"],
      ruleStatus: { deny: { mcp__docs: "bypassable", mcp__mail: "bypassable" } },
    });
  });

  it("#4320: a bot on Codex runs with a rule about one tool from its next turn, and its settings offer each", async () => {
    const tools = ["mcp__mail", "mcp__mail__read", "mcp__mail__send"];
    const report = { type: "tools" as const, tools, unheld: [] };
    const agent = new ScriptedAgent({ turns: [[report, { type: "say", pieces: ["Hi."] }]] });
    const { peer, botId, opened } = await engineWith("codex", agent, undefined, { claude: agent });
    const taskId = made(await command(peer, "task.create", { botId, title: "Notes" }));
    await command(peer, "message.send", { taskId, text: "Hello" });
    await ended(peer, taskId);
    expect((await shownBot(peer, botId, () => true)).tools).toEqual(tools);
    // Set while its session is open.
    const rules = { deny: ["mcp__mail__send"] };
    await command(peer, "bot.update", { botId, rules });
    await command(peer, "message.send", { taskId, text: "Again" });
    expect((await ended(peer, taskId, 2)).turns).toMatchObject([
      { status: "finished" },
      { status: "finished" },
    ]);
    // The session with the rule goes on: the turn after opens no other.
    await command(peer, "message.send", { taskId, text: "Once more" });
    expect((await ended(peer, taskId, 3)).turns).toHaveLength(3);
    expect(opened.map((input) => input.rules)).toEqual([undefined, rules]);
    const ruleStatus = { deny: { mcp__mail__send: "bypassable" } };
    expect(await shownBot(peer, botId, () => true)).toMatchObject({ tools, ruleStatus });
    // On Claude Code and back, it is the same rule.
    for (const next of ["claude", "codex"]) {
      await command(peer, "bot.update", { botId, agent: next });
      const moved = await shownBot(peer, botId, (each) => each.agent === next);
      expect(moved).toMatchObject({ rules, ruleStatus });
    }
  });

  it("#4320: a change to the tools a bot asks about opens its session anew from its next turn", async () => {
    const agent = new ScriptedAgent({ turns: [[{ type: "say", pieces: ["Hi."] }]] });
    const { peer, botId, opened } = await engineWith("codex", agent);
    const taskId = made(await command(peer, "task.create", { botId, title: "Notes" }));
    const askFirst = ["mcp__clawtrate__message_bot"];
    for (const [index, list] of [null, askFirst, askFirst, null].entries()) {
      await command(peer, "bot.update", { botId, askFirst: list });
      await command(peer, "message.send", { taskId, text: "Hello" });
      await ended(peer, taskId, index + 1);
    }
    expect(opened.map((input) => input.askFirst)).toEqual([undefined, askFirst, undefined]);
  });

  it("#4320: a Stop, or the engine closing, ends a session that is still opening at once", async () => {
    const agent = new ScriptedAgent({ turns: [[{ type: "say", pieces: ["Hi."] }]] });
    let waits = 0;
    // As one whose tool server is still starting: it opens only once told not to.
    const before = ({ signal }: OpenSessionInput) =>
      (waits += 1) > 2
        ? undefined
        : new Promise<void>((_, reject) =>
            signal!.addEventListener("abort", () => reject(new Error("closed"))),
          );
    const { peer, botId, engine, home, agents } = await engineWith("codex", agent, before);
    const taskId = made(await command(peer, "task.create", { botId, title: "Notes" }));
    const send = (text: string) => command(peer, "message.send", { taskId, text });
    await send("Hello");
    await vi.waitFor(() => expect(waits).toBe(1));
    const [turn] = (await ended(peer, taskId, 0)).turns as Frame[];
    await command(peer, "turn.stop", { turnId: turn!.id });
    expect((await ended(peer, taskId)).turns).toMatchObject([{ status: "stopped" }]);

    // Closed instead, the turn is left as it is, and the next start runs it.
    await send("Again");
    await vi.waitFor(() => expect(waits).toBe(2));
    await engine.close();
    const next = await startEngine({ home, ownerSecret: SECRET, agents, env: {} });
    onTestFinished(() => next.close());
    expect((await ended(await owner(next.port), taskId, 2)).turns).toMatchObject([
      { status: "stopped" },
      { status: "finished" },
    ]);
  });

  it("#4320: a rule about one tool Codex can't be held to is not offered and says so, and the server's others stay", async () => {
    const tools = ["mcp__mail", "mcp__mail__read", "mcp__mail__send"];
    const report = { type: "tools" as const, tools, unheld: [], unheldTools: ["mcp__mail__a_b"] };
    const agent = new ScriptedAgent({ turns: [[report, { type: "say", pieces: ["Hi."] }]] });
    const { peer, botId } = await engineWith("codex", agent, ({ rules }) => {
      if (rules)
        throw new RulesNotHeldError(notHeldLine("Codex", ["using Mail's send"]), [
          "mcp__Mail__send",
        ]);
    });
    const taskId = made(await command(peer, "task.create", { botId, title: "Notes" }));
    await command(peer, "message.send", { taskId, text: "Hello" });
    await ended(peer, taskId);
    const deny = ["mcp__Mail__send", "mcp__mail__a-b", "mcp__mail__read"];
    await command(peer, "bot.update", { botId, rules: { deny } });
    await command(peer, "message.send", { taskId, text: "Again" });
    await ended(peer, taskId, 2);
    expect(await shownBot(peer, botId, () => true)).toMatchObject({
      tools: ["mcp__mail", "mcp__mail__read"],
      ruleStatus: {
        deny: {
          mcp__Mail__send: "not-enforced",
          "mcp__mail__a-b": "not-enforced",
          mcp__mail__read: "bypassable",
        },
      },
    });
  });

  it("#4320: a turn its bot's rules stopped keeps the line as its message and its detail, whatever stopped it", async () => {
    const line = notHeldLine("Codex", ["using docs"]);
    const unchecked = notCheckedLine("Codex", ["using docs"]);
    const midway = { kind: "other" as const, rulesNotHeld: true as const, message: line };
    const cases = [
      // Before the run, by the engine itself: no rule about a tool of Codex's own holds.
      { deny: "Write", message: notHeldLine("Codex", ["using Write"]) },
      // Before the run, by its agent's program: it can't be held to it, or couldn't be asked.
      { deny: "mcp__docs", message: line, thrown: new RulesNotHeldError(line, ["mcp__docs"]) },
      { deny: "mcp__docs", message: unchecked, thrown: new RulesNotHeldError(unchecked) },
      // During the run.
      { deny: "mcp__docs", message: line, failure: midway },
    ];
    for (const { deny, message, thrown, failure } of cases) {
      const agent = new ScriptedAgent({
        turns: failure ? [[{ type: "end", outcome: "failed", failure }]] : [],
      });
      const { peer, botId } = await engineWith("codex", agent, () => {
        if (thrown) throw thrown;
      });
      await command(peer, "bot.update", { botId, rules: { deny: [deny] } });
      const taskId = made(await command(peer, "task.create", { botId, title: "Notes" }));
      await command(peer, "message.send", { taskId, text: "Hello" });
      expect((await ended(peer, taskId)).turns).toMatchObject([
        { status: "failed", failureKind: "other", failureMessage: message, failureDetail: message },
      ]);
    }
  });

  it("#4320: a turn its bot's rules stopped is marked as theirs, whatever stopped it, and keeps it", async () => {
    const line = notHeldLine("Codex", ["using docs"]);
    const midway = { kind: "other" as const, rulesNotHeld: true as const, message: line };
    for (const { deny, thrown, failure } of [
      { deny: "Write" },
      { deny: "mcp__docs", thrown: new RulesNotHeldError(line, ["mcp__docs"]) },
      { deny: "mcp__docs", failure: midway },
    ]) {
      const agent = new ScriptedAgent({
        turns: failure ? [[{ type: "end", outcome: "failed", failure }]] : [],
      });
      const { peer, botId } = await engineWith("codex", agent, () => {
        if (thrown) throw thrown;
      });
      await command(peer, "bot.update", { botId, rules: { deny: [deny] } });
      const taskId = made(await command(peer, "task.create", { botId, title: "Notes" }));
      await command(peer, "message.send", { taskId, text: "Hello" });
      expect((await ended(peer, taskId)).turns).toMatchObject([
        { status: "failed", failureKind: "other", failureChoice: "rules" },
      ]);
    }
  });

  it("#4320: any other failure of a bot with rules has no detail", async () => {
    const failure = { kind: "other" as const, message: "It stopped." };
    const agent = new ScriptedAgent({ turns: [[{ type: "end", outcome: "failed", failure }]] });
    const { peer, botId } = await engineWith("codex", agent);
    await command(peer, "bot.update", { botId, rules: { deny: ["mcp__docs"] } });
    const taskId = made(await command(peer, "task.create", { botId, title: "Notes" }));
    await command(peer, "message.send", { taskId, text: "Hello" });
    const [turn] = (await ended(peer, taskId)).turns as Frame[];
    expect(turn).toMatchObject({ failureKind: "other", failureMessage: "It stopped." });
    expect(turn).not.toHaveProperty("failureDetail");
    expect(turn).not.toHaveProperty("failureChoice");
  });

  it("#4320: a bot stopped before Codex ever reported its servers says which rule isn't held", async () => {
    const agent = new ScriptedAgent({ turns: [] });
    const { peer, botId } = await engineWith("codex", agent, () => {
      throw new RulesNotHeldError(notHeldLine("Codex", ["using docs"]), ["mcp__docs"]);
    });
    await command(peer, "bot.update", { botId, rules: { deny: ["mcp__docs"] } });
    const taskId = made(await command(peer, "task.create", { botId, title: "Notes" }));
    await command(peer, "message.send", { taskId, text: "Hello" });
    await ended(peer, taskId);
    expect((await shownBot(peer, botId, () => true)).ruleStatus).toEqual({
      deny: { mcp__docs: "not-enforced" },
    });
  });

  it("#4320: the settings don't offer a server Codex can't be held to a rule for, however the rule spells it", async () => {
    const tools = { type: "tools" as const, tools: ["mcp__docs", "mcp__mail"], unheld: [] };
    const agent = new ScriptedAgent({ turns: [[tools, { type: "say", pieces: ["Hi."] }]] });
    const { peer, botId } = await engineWith("codex", agent, ({ rules }) => {
      if (rules) throw new RulesNotHeldError(notHeldLine("Codex", ["using Docs"]), ["mcp__Docs"]);
    });
    const taskId = made(await command(peer, "task.create", { botId, title: "Notes" }));
    await command(peer, "message.send", { taskId, text: "Hello" });
    await ended(peer, taskId);
    await command(peer, "bot.update", { botId, rules: { deny: ["mcp__Docs"] } });
    await command(peer, "message.send", { taskId, text: "Again" });
    await ended(peer, taskId, 2);
    expect(await shownBot(peer, botId, () => true)).toMatchObject({
      tools: ["mcp__mail"],
      ruleStatus: { deny: { mcp__Docs: "not-enforced" } },
    });
  });

  it("#4320: a rule for a server Codex can't be held to reads as not enforced, whatever the server's name starts or ends in", async () => {
    const tools = { type: "tools" as const, tools: [], unheld: ["mcp___x", "mcp__a_"] };
    const agent = new ScriptedAgent({ turns: [[tools, { type: "say", pieces: ["Hi."] }]] });
    const { peer, botId } = await engineWith("codex", agent);
    const taskId = made(await command(peer, "task.create", { botId, title: "Notes" }));
    await command(peer, "message.send", { taskId, text: "Hello" });
    await ended(peer, taskId);
    const deny = ["mcp__-x", "mcp__a-", "mcp__b"];
    await command(peer, "bot.update", { botId, rules: { deny } });
    const bot = await shownBot(peer, botId, (each) => each.rules !== undefined);
    expect(bot.ruleStatus).toEqual({
      deny: { "mcp__-x": "not-enforced", "mcp__a-": "not-enforced", mcp__b: "bypassable" },
    });
  });

  it("#4320: a rule Codex can't be held to says so of Codex alone, also when the bot moves while it is checked", async () => {
    const checking = Promise.withResolvers<void>();
    const checked = Promise.withResolvers<void>();
    const agent = new ScriptedAgent({ turns: [] });
    // Only the first program refuses the rule. The message was sent for that one, and goes nowhere else.
    const claude = new ScriptedAgent({ turns: [[{ type: "say", pieces: ["Hi."] }]] });
    const { peer, botId } = await engineWith(
      "codex",
      agent,
      async () => {
        checking.resolve();
        await checked.promise;
        throw new RulesNotHeldError(notHeldLine("Codex", ["using docs"]), ["mcp__docs"]);
      },
      { claude },
    );
    await command(peer, "bot.update", { botId, rules: { deny: ["mcp__docs"] } });
    const taskId = made(await command(peer, "task.create", { botId, title: "Notes" }));
    await command(peer, "message.send", { taskId, text: "Hello" });
    await checking.promise;
    expect(await command(peer, "bot.update", { botId, agent: "claude" })).toMatchObject({
      ok: true,
    });
    checked.resolve();
    expect((await ended(peer, taskId)).turns).toMatchObject([
      { status: "failed", failureMessage: notHeldLine("Codex", ["using docs"]) },
    ]);
    expect(agent.started).toHaveLength(0);
    expect(claude.opened).toEqual([]);
    await command(peer, "message.send", { taskId, text: "Hello again" });
    await vi.waitFor(() => expect(claude.prompts).toHaveLength(1));
    expect(claude.opened.map((input) => input.rules)).toEqual([{ deny: ["mcp__docs"] }]);
    expect(claude.prompts[0]).toContain("Hello again");
    const moved = await shownBot(peer, botId, (each) => each.agent === "claude");
    expect(moved.ruleStatus).toEqual({ deny: { mcp__docs: "bypassable" } });
    expect(moved.tools).toBeUndefined();
  });
});

describe("#5080: Ask first for running commands and going online", () => {
  it("#5080: running commands and going online can be set to Ask first for a bot on Claude Code, and the engine keeps the choice, reads it back and gives it to the next session", async () => {
    const agent = new ScriptedAgent({
      turns: [[{ type: "say", pieces: ["Done."] }]],
      capabilities: { askFirst: true, asksShellAndWeb: true },
    });
    const { peer, botId, opened } = await engineWith("claude", agent);
    const update = (askFirst: Frame) => command(peer, "bot.update", { botId, edit: { askFirst } });
    expect(await update({ add: ["shell", "web"] })).toMatchObject({ ok: true });
    const bot = await shownBot(peer, botId, (each) => each.askFirst !== undefined);
    expect(bot).toMatchObject({ askFirst: ["shell", "web"], canAsk: { connected: true } });
    expect(bot.askStatus).toEqual({ shell: "bypassable", web: "bypassable" });
    const taskId = made(await command(peer, "task.create", { botId, title: "Repo" }));
    await command(peer, "message.send", { taskId, text: "Check the repo" });
    expect((await ended(peer, taskId)).turns).toMatchObject([{ status: "finished" }]);
    expect(opened[0]?.askFirst).toEqual(["shell", "web"]);
    expect(opened[0]?.instructions).toContain(
      "The person is asked before each use of a command and a tool that goes online:",
    );
    expect(await update({ remove: ["shell"] })).toMatchObject({ ok: true });
    const left = await shownBot(peer, botId, (each) => (each.askFirst as string[]).length === 1);
    expect(left.askFirst).toEqual(["web"]);
  });

  it("#4320: how well what a bot asks about first holds isn't known until its program is looked at, and the shell says it once a run did", async () => {
    const agent = new ScriptedAgent({ turns: [[{ type: "say", pieces: ["Done."] }]] });
    const MESSAGE = "mcp__clawtrate__message_bot";
    let looked = false;
    vi.spyOn(agent, "capabilities").mockImplementation(() => ({
      canSteer: true,
      canResumeAfterRestart: true,
      permissionModes: ["full-access", "ask"],
      hasSpeedOption: false,
      askFirst: true,
      asksShellAndWeb: true,
      asksEveryTime: looked ? true : "unknown",
    }));
    const { peer, botId } = await engineWith("claude", agent, () => void (looked = true));
    const askFirst = ["shell", MESSAGE];
    expect(await command(peer, "bot.update", { botId, askFirst })).toMatchObject({ ok: true });
    const status = async () =>
      (await shownBot(peer, botId, (each) => each.askFirst !== undefined)).askStatus;
    expect(await status()).toEqual({ shell: "unknown", [MESSAGE]: "bypassable" });
    const taskId = made(await command(peer, "task.create", { botId, title: "Repo" }));
    await command(peer, "message.send", { taskId, text: "Check the repo" });
    expect((await ended(peer, taskId)).turns).toMatchObject([{ status: "finished" }]);
    expect(await status()).toEqual({ shell: "bypassable", [MESSAGE]: "bypassable" });
  });

  it("#5080: a bot on Codex can't be set to ask before running commands, going online or using a connected tool, and the engine says why", async () => {
    const agent = new ScriptedAgent({ turns: [], capabilities: { askFirst: true } });
    const { peer, botId } = await engineWith("codex", agent);
    for (const [pattern, words] of [
      ["shell", "running commands"],
      ["web", "using the web"],
      ["mcp__mail__send", "using mail's send"],
    ]) {
      expect(
        await command(peer, "bot.update", { botId, edit: { askFirst: { add: [pattern] } } }),
      ).toMatchObject({ ok: false, reason: `Codex can't be held to asking before ${words}.` });
    }
    const bot = await shownBot(peer, botId, () => true);
    expect(bot.askFirst).toBeUndefined();
    expect(bot.canAsk).toMatchObject({ connected: false });
  });

  it("#5080: the welcome says which programs can ask before running commands and going online, in the list an older app reads", async () => {
    const { engine } = await engineWith("claude", new ScriptedAgent({ turns: [] }));
    const peer = await connect(engine.port);
    peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: SECRET });
    const { askFirst } = await until(peer, (frame) => frame.t === "welcome");
    expect((askFirst as Frame).on).toEqual({
      claude: ["own", "connected", "shell", "web"],
      codex: ["own"],
      opencode: ["own"],
    });
  });

  it("#5080: a routine's run of a bot in full access waits at the card of a command it asks about first, and goes on only once the person says yes", async () => {
    const asked: ScriptStep = {
      type: "ask",
      id: "asked",
      kind: "approval",
      prompt: "git status",
      options: [
        { id: "allow_once", label: "Allow" },
        { id: "decline", label: "Decline" },
      ],
      action: { kind: "command", command: "git status", exact: true },
      ruleAsked: true,
    };
    const agent = new ScriptedAgent({
      turns: [[asked, { type: "say", pieces: ["Clean."] }]],
      capabilities: { askFirst: true, asksShellAndWeb: true },
    });
    const { peer, botId } = await engineWith("claude", agent);
    const set = { permissions: "full", edit: { askFirst: { add: ["shell"] } } };
    expect(await command(peer, "bot.update", { botId, ...set })).toMatchObject({ ok: true });
    const checkInId = made(
      await command(peer, "checkin.create", {
        botId,
        name: "Repo",
        text: "Check the repo.",
        schedule: { kind: "every", ms: 3_600_000, anchor: 0 },
      }),
    );
    await command(peer, "checkin.run", { checkInId });
    const open = async () => {
      for (;;) {
        peer.send({ t: "follow", stream: "shell" });
        const shell = await until(peer, (each) => each.t === "shell");
        peer.send({ t: "unfollow", stream: "shell" });
        const run = (shell.tasks as Frame[]).find((task) => task.botId === botId && !task.isMain);
        if (run) {
          const taskId = String(run.id);
          peer.send({ t: "follow", stream: "task", taskId });
          const shown = await until(peer, (each) => each.t === "task.snapshot");
          peer.send({ t: "unfollow", stream: "task", taskId });
          if ((shown.requests as Frame[]).length > 0) return { taskId, shown };
        }
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
    };
    const { taskId, shown } = await open();
    expect(shown.requests).toMatchObject([{ id: "asked", status: "open", ruleAsked: true }]);
    expect(shown.turns).toMatchObject([{ status: "running" }]);
    const turnId = (shown.turns as Frame[])[0]!.id;
    const answer = { turnId, requestId: "asked", answer: { optionId: "allow_once" } };
    expect(await command(peer, "request.answer", answer)).toMatchObject({ ok: true });
    const done = await ended(peer, taskId);
    expect(done.turns).toMatchObject([{ status: "finished" }]);
    expect((done.messages as Frame[]).at(-1)).toMatchObject({ text: "Clean." });
  });
});

describe("#4486: a change to a bot's lists, put on them as they are when it arrives", () => {
  async function adaWith(settings: Frame) {
    const { peer, botId } = await engineWith("claude", new ScriptedAgent({ turns: [] }));
    const update = (payload: Frame) => command(peer, "bot.update", { botId, ...payload });
    expect(await update(settings)).toMatchObject({ ok: true });
    return { update, bot: () => shownBot(peer, botId, () => true) };
  }

  it("#4486: the welcome says the engine takes them", async () => {
    const engine = await startEngine({
      home: join(tempDir("engine-bot-edits-"), "home"),
      ownerSecret: SECRET,
      agents: new Map(),
      env: {},
    });
    onTestFinished(() => engine.close());
    const peer = await connect(engine.port);
    peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: SECRET });
    expect(await peer.next()).toMatchObject({ t: "welcome", botEdits: true });
  });

  it("#4486: two rules added from the same list are both kept, and one already there or gone changes nothing", async () => {
    const { update, bot } = await adaWith({ rules: { deny: ["mcp__mail"] } });
    for (const rules of [
      { add: ["web"] },
      { add: ["shell"] },
      { add: ["web"], remove: ["mcp__notes"] },
    ])
      expect(await update({ edit: { rules } })).toMatchObject({ ok: true });
    expect((await bot()).rules).toEqual({ deny: ["mcp__mail", "web", "shell"] });
  });

  it("#4486: removing a rule leaves the files, removing the files leaves the rules, and the last gone leaves none", async () => {
    const { update, bot } = await adaWith({
      rules: { deny: ["web", "shell"], writeOnly: ["habits.md"] },
    });
    await update({ edit: { rules: { remove: ["web"] } } });
    expect((await bot()).rules).toEqual({ deny: ["shell"], writeOnly: ["habits.md"] });
    await update({ edit: { rules: { writeOnly: null } } });
    expect((await bot()).rules).toEqual({ deny: ["shell"] });
    await update({ edit: { rules: { remove: ["shell"] } } });
    expect(await bot()).not.toHaveProperty("rules");
  });

  it("#4486: bots left out are added and removed one by one, and a bot closed to all stays so", async () => {
    const { update, bot } = await adaWith({ closedTo: ["otto", "pip"] });
    await update({ edit: { closedTo: { add: ["wren"] } } });
    await update({ edit: { closedTo: { remove: ["otto"] } } });
    expect((await bot()).closedTo).toEqual(["pip", "wren"]);
    await update({ closedTo: "all" });
    for (const closedTo of [{ add: ["otto"] }, { remove: ["pip"] }])
      expect(await update({ edit: { closedTo } })).toMatchObject({ ok: true });
    expect((await bot()).closedTo).toBe("all");
  });

  it("#4486: a list's limit holds once the change is made, in the words a whole list is refused with", async () => {
    const names = (prefix: string) => Array.from({ length: 64 }, (_, at) => `${prefix}${at}`);
    const [deny, closedTo] = [names("mcp__s"), names("bot-")];
    const { update, bot } = await adaWith({ rules: { deny }, closedTo });
    const refused = async (whole: Frame, edit: Frame) => {
      const { ok, reason } = await update(whole);
      expect({ ok, reason }).toEqual({ ok: false, reason: expect.any(String) });
      expect(await update({ edit })).toMatchObject({ ok: false, reason });
    };
    await refused({ rules: { deny: [...deny, "web"] } }, { rules: { add: ["web"] } });
    await refused({ closedTo: [...closedTo, "otto"] }, { closedTo: { add: ["otto"] } });
    expect(await bot()).toMatchObject({ rules: { deny }, closedTo });
    // One that is there already is no 65th, and one taken off makes room.
    expect(
      await update({
        edit: { rules: { add: ["mcp__s1"] }, closedTo: { add: ["otto"], remove: ["bot-0"] } },
      }),
    ).toMatchObject({ ok: true });
    expect(await bot()).toMatchObject({
      rules: { deny },
      closedTo: [...closedTo.slice(1), "otto"],
    });
  });

  it("#4486: a whole list still replaces the list and null clears it, and a change of another shape is refused", async () => {
    const { update, bot } = await adaWith({ rules: { deny: ["web"] }, closedTo: ["otto"] });
    for (const edit of [
      null,
      [],
      { label: "x" },
      { rules: null },
      { rules: { deny: ["shell"] } },
      { rules: { add: "shell" } },
      { closedTo: { writeOnly: [] } },
      { allowed: { add: [] } },
    ])
      expect(await update({ edit }), JSON.stringify(edit)).toMatchObject({ ok: false });
    expect(await update({ rules: null, edit: { rules: { add: ["shell"] } } })).toMatchObject({
      ok: false,
    });
    expect(await bot()).toMatchObject({ rules: { deny: ["web"] }, closedTo: ["otto"] });
    await update({ rules: { deny: ["shell"] }, closedTo: ["pip"] });
    expect(await bot()).toMatchObject({ rules: { deny: ["shell"] }, closedTo: ["pip"] });
    await update({ rules: null, closedTo: null });
    const open = await bot();
    expect(open).not.toHaveProperty("rules");
    expect(open).not.toHaveProperty("closedTo");
  });
});
