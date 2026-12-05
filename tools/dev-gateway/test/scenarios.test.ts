import { describe, expect, it } from "vitest";
import { createCodingAgent, SEND_MESSAGE_TEXT, THREAD_URL_BASE } from "../src/coding-agent-mcp.ts";
import {
  createHarness,
  resultSays,
  RunView,
  runCheck,
  SCENARIO_CHECKS,
  scriptedFinalText,
  uncoveredDirectives,
} from "../src/scenario-check.ts";
import type { OperatorSession } from "../src/operator.ts";
import {
  lastStartedTask,
  resolveRound,
  SAME_CALL_REPLY_SECONDS,
  scenarioRounds,
  SCENARIOS,
  selectScenarios,
  SHELL_COMMANDS,
  T3_SEND_MESSAGE,
  type PlanContext,
} from "../src/scenarios.ts";
import { T3_THREADS } from "../src/t3-code-mcp.ts";
import {
  DELIVERY_FAILED_SECONDS,
  isSessionStateNotice,
  planReply,
  type ChatMessage,
  type ReplyStep,
} from "../src/scripts.ts";
import { SCENARIO_EXAMPLES } from "../src/seed-data.ts";

const ctx = (agentId: string | null = "pip"): PlanContext => ({
  agentId,
  sessionKey: `agent:${agentId}:test`,
  results: [],
});
const ALL_TOOLS = new Set(["ls", "read", "exec", "ask_user", "sessions_send"]);
const user = (text: string, agent = "pip"): ChatMessage => ({
  role: "user",
  content: `[Tue 2026-11-17 09:00 EST] ${text}\n\nRuntime: agent=${agent} | session=agent:${agent}:test`,
});

describe("scenario selection", () => {
  it("gives every scenario a unique directive and phrase, each selecting itself", () => {
    expect(new Set(SCENARIOS.map((s) => s.name)).size).toBe(SCENARIOS.length);
    expect(new Set(SCENARIOS.map((s) => s.phrase)).size).toBe(SCENARIOS.length);
    for (const scenario of SCENARIOS) {
      expect(selectScenarios(`#${scenario.name}`)[0]?.scenario.name).toBe(scenario.name);
      const said = `Please ${scenario.phrase.toUpperCase()}, thanks.`;
      expect(selectScenarios(said).map((s) => s.scenario.name)).toEqual([scenario.name]);
    }
  });

  it("composes several directives in order and reads their numbers", () => {
    const picked = selectScenarios("#think #slow 5 #mcp #nonsense");
    expect(picked.map((s) => [s.scenario.name, s.arg])).toEqual([
      ["think", 0],
      ["slow", 5],
      ["mcp", 0],
    ]);
    expect(selectScenarios("#slow 99999")[0]!.arg).toBe(300);
    expect(selectScenarios("#slow 0")[0]!.arg).toBe(1);
  });

  it.each([
    ["#ask-text", 600],
    ["#ask-text 2700", 2700],
  ])("keeps the typed-answer question from %s pending for %d seconds", (directive, seconds) => {
    const [round] = scenarioRounds(selectScenarios(directive));
    expect(resolveRound(round!, ctx(), "seed")).toContainEqual(
      expect.objectContaining({
        kind: "tool",
        name: "ask_user",
        arguments: expect.objectContaining({ timeoutSeconds: seconds }),
      }),
    );
  });

  it("selects the seeded examples by their phrases", () => {
    for (const example of SCENARIO_EXAMPLES) {
      expect(selectScenarios(example.prompt)).toHaveLength(1);
    }
  });

  it("ends a round after each tool call and joins text into the next round", () => {
    const rounds = scenarioRounds(selectScenarios("#think #steps"));
    const kinds = rounds.map((round) =>
      resolveRound(round, ctx(), "seed").map((step) => step.kind),
    );
    expect(kinds).toEqual([
      ["reasoning", "text", "reasoning", "tool"],
      ["reasoning", "tool"],
      ["text"],
    ]);
  });

  it("makes six reads in a row, one per model call, with nothing between them", () => {
    const rounds = scenarioRounds(selectScenarios("read six files")).map((round) =>
      resolveRound(round, ctx("main"), "x"),
    );
    const tools = rounds.map((round) =>
      round.filter((s) => s.kind === "tool").map((s) => (s as { name: string }).name),
    );
    expect(tools).toEqual([["read"], ["read"], ["read"], ["read"], ["read"], ["read"], []]);
    expect(rounds.slice(1, 6).every((round) => round.length === 1)).toBe(true);
  });

  it("reads and edits the same full path, and asks for a path if one is missing", () => {
    const path = "notes and plans/AGENTS.md";
    const prompt = `#edit-path ${path}`;
    const [read, edit] = scenarioRounds(selectScenarios(prompt));
    expect(resolveRound(read!, { ...ctx(), prompt }, "x")).toMatchObject([
      { kind: "tool", name: "read", arguments: { path } },
    ]);
    expect(
      resolveRound(edit!, { ...ctx(), prompt, results: [{ name: "read", text: "# Notes" }] }, "x"),
    ).toMatchObject([{ kind: "tool", name: "edit", arguments: { path } }]);
    const [none] = scenarioRounds(selectScenarios("#edit-path"));
    expect(resolveRound(none!, { ...ctx(), prompt: "#edit-path" }, "x")).toMatchObject([
      { kind: "text", text: "I need a file path." },
    ]);
  });

  it("a directive name with digits is read whole, and a word that isn't one still selects the name it starts with (#1684)", () => {
    const names = (prompt: string) => selectScenarios(prompt).map((s) => s.scenario.name);
    expect(names("#t3-send")).toEqual(["t3-send"]);
    // As before digits could be part of a name: `#steps2` is `#steps`, with no number after it.
    expect(names("#steps2")).toEqual(["steps"]);
    expect(selectScenarios("#mcp-slow2 7")[0]).toMatchObject({ scenario: { name: "mcp-slow" } });
    expect(selectScenarios("#mcp-slow2 7")[0]!.arg).toBe(20);
    // And a path's text still ends at it.
    const prompt = "#edit-path notes #steps2";
    const [read] = scenarioRounds(selectScenarios(prompt));
    expect(resolveRound(read!, { ...ctx(), prompt }, "x")).toMatchObject([
      { kind: "tool", name: "read", arguments: { path: "notes" } },
    ]);
  });

  it("#t3-send goes to the stand-in's first thread, or to the thread and word after it", () => {
    const send = (prompt: string) =>
      resolveRound(scenarioRounds(selectScenarios(prompt))[0]!, { ...ctx(), prompt }, "x").find(
        (step) => step.kind === "tool",
      );
    expect(send("#t3-send")).toMatchObject({
      arguments: { threadId: T3_THREADS[0], message: T3_SEND_MESSAGE },
    });
    expect(send("#t3-send thread-1 marker-2")).toMatchObject({
      arguments: { threadId: "thread-1", message: "marker-2", mode: "queue" },
    });
  });

  it("#read-thread reads the key in a thread link's last part, its escapes read as the guide says", () => {
    const read = (prompt: string) =>
      resolveRound(scenarioRounds(selectScenarios(prompt))[0]!, { ...ctx(), prompt }, "x").find(
        (step) => step.kind === "tool",
      );
    const link = (key: string) => `[Trip](clawtrate://thread/${"0".repeat(64)}/${key})`;
    expect(read(`#read-thread ${link("agent:pip:trip%20notes")}`)).toMatchObject({
      arguments: { sessionKey: "agent:pip:trip notes", limit: 3 },
    });
    expect(read(`#read-thread ${link("agent:pip:caf%C3%A9")}`)).toMatchObject({
      arguments: { sessionKey: "agent:pip:café" },
    });
    // The link after its own occurrence; by its phrase, the message's.
    expect(
      read(`${link("agent:pip:before")} #read-thread ${link("agent:pip:after")}`),
    ).toMatchObject({
      arguments: { sessionKey: "agent:pip:after" },
    });
    expect(read(`What happened in this thread? ${link("agent:pip:asked")}`)).toMatchObject({
      arguments: { sessionKey: "agent:pip:asked" },
    });
    // No link, or escapes that aren't UTF-8: an empty key, which the gateway refuses.
    for (const prompt of ["#read-thread", `#read-thread ${link("agent:pip:%FF")}`])
      expect(read(prompt)).toMatchObject({ arguments: { sessionKey: "" } });
  });

  it("reads and edits each path when #edit-path names two", () => {
    const prompt = "#edit-path notes/one.md #edit-path notes/two.md";
    const rounds = scenarioRounds(selectScenarios(prompt));
    const read = [{ name: "read", text: "# Notes" }];
    expect(
      rounds
        .slice(0, 4)
        .map((round) => resolveRound(round, { ...ctx(), prompt, results: read }, "x")[0]),
    ).toMatchObject([
      { kind: "tool", name: "read", arguments: { path: "notes/one.md" } },
      { kind: "tool", name: "edit", arguments: { path: "notes/one.md" } },
      { kind: "tool", name: "read", arguments: { path: "notes/two.md" } },
      { kind: "tool", name: "edit", arguments: { path: "notes/two.md" } },
    ]);
  });

  it.each([
    ["#run-routine-id first #run-routine-id second", { jobId: "first" }, { jobId: "second" }],
    ["#end-routine j1 #end-routine j2", { jobId: "j1" }, { jobId: "j2" }],
    ["#end-routine-mixed j1 #end-routine-mixed j2", { job_id: "j1" }, { job_id: "j2" }],
    [
      "#notes-set first notes #notes-set second notes",
      { action: "scratch_set", content: "first notes" },
      { action: "scratch_set", content: "second notes" },
    ],
  ])("reads each occurrence's own argument: %s", (prompt, first, second) => {
    // A notes write follows a read of the notes, here empty at revision 0.
    const read = [{ name: "automations", text: '{"ok":true,"currentRevision":0}' }];
    const routineCtx = {
      ...ctx(),
      prompt,
      sessionKey: "agent:pip:cron:j0:run:r1",
      results: prompt.startsWith("#notes-set") ? read : [],
    };
    const calls = scenarioRounds(selectScenarios(prompt))
      .flatMap((round) => resolveRound(round, routineCtx, "x"))
      .filter((step) => step.kind === "tool" && step.name === "automations")
      .map((step) => (step as { arguments: Record<string, unknown> }).arguments)
      .filter((args) => args.action !== "scratch_get");
    expect(calls).toMatchObject([first, second]);
  });

  it("writes notes only over a read that gave a revision", () => {
    const prompt = "#notes-set my list";
    const [, write] = scenarioRounds(selectScenarios(prompt));
    const at = (text: string) =>
      resolveRound(write!, { ...ctx(), prompt, results: [{ name: "automations", text }] }, "x");
    expect(at('{"ok":true,"currentRevision":0}')).toMatchObject([
      {
        kind: "tool",
        name: "automations",
        arguments: { action: "scratch_set", expectedRevision: 0 },
      },
    ]);
    expect(at('{"status":"error","error":"scratch unavailable"}')).toMatchObject([
      { kind: "text", text: "I couldn't read my notes, so I left them." },
    ]);
  });

  it("ends the path #edit-path names before the next directive on its line", () => {
    const readOf = (prompt: string) =>
      resolveRound(scenarioRounds(selectScenarios(prompt))[0]!, { ...ctx(), prompt }, "x");
    const prompt = "#edit-path notes and plans/AGENTS.md #search";
    expect(selectScenarios(prompt).map((s) => s.scenario.name)).toEqual(["edit-path", "search"]);
    expect(readOf(prompt)).toMatchObject([
      { kind: "tool", name: "read", arguments: { path: "notes and plans/AGENTS.md" } },
    ]);
    // A "#" that isn't a directive stays part of the path.
    expect(readOf("#edit-path plans #draft/AGENTS.md")).toMatchObject([
      { kind: "tool", name: "read", arguments: { path: "plans #draft/AGENTS.md" } },
    ]);
    expect(readOf("#edit-path #search")).toMatchObject([
      { kind: "text", text: "I need a file path." },
    ]);
  });

  it("gives tool calls ids that differ between rounds and sessions", () => {
    const [round] = scenarioRounds(selectScenarios("#steps"));
    const id = (seed: string) =>
      (resolveRound(round!, ctx(), seed).find((s) => s.kind === "tool") as { id: string }).id;
    expect(id("a")).toMatch(/^call_[0-9a-f]{16}$/);
    expect(id("a")).toBe(id("a"));
    expect(id("a")).not.toBe(id("b"));
  });
});

describe("shell commands", () => {
  /** The scenarios that emit a shell command. They are meant for the shell bot only. */
  const SHELL_SCENARIOS = SCENARIOS.filter((scenario) =>
    scenario.steps(scenario.defaultArg ?? 1).some(
      (step) =>
        typeof step !== "function" &&
        step.kind === "tool" &&
        step.name === "exec" &&
        // A Code Mode cell is `exec` with JavaScript, not a command.
        "command" in step.arguments,
    ),
  ).map((scenario) => scenario.name);
  const shellSteps = (name: string): ReplyStep[] =>
    scenarioRounds(selectScenarios(`#${name}`)).flatMap((round) =>
      resolveRound(round, ctx("otto"), "x"),
    );

  it("come only from the fixed list", () => {
    const allowed = new Set([
      SHELL_COMMANDS.list,
      SHELL_COMMANDS.print,
      SHELL_COMMANDS.missing,
      ...[5, 20, 120].map(SHELL_COMMANDS.sleep),
    ]);
    const all = SCENARIOS.flatMap((s) => shellSteps(s.name)).flatMap((step) =>
      step.kind === "tool" && step.name === "exec" && "command" in step.arguments
        ? [String(step.arguments.command)]
        : [],
    );
    expect(all.length).toBeGreaterThan(0);
    for (const command of all) expect(allowed).toContain(command);
    expect(shellSteps("sleep 999").find((s) => s.kind === "tool")).toMatchObject({
      arguments: { command: "sleep 120" },
    });
    expect(SHELL_SCENARIOS.sort()).toEqual(
      ["approve", "approve-once", "exit-code", "exec-timeout", "sleep"].sort(),
    );
  });

  it("run in the bot's own workspace, and one variant always asks", () => {
    const exec = (name: string) =>
      shellSteps(name).find((s) => s.kind === "tool") as { arguments: Record<string, unknown> };
    for (const name of SHELL_SCENARIOS) expect(exec(name).arguments.workdir).toBe(".");
    expect(exec("approve-once").arguments.ask).toBe("always");
    expect(exec("approve").arguments.ask).toBeUndefined();
  });
});

describe("#take-name", () => {
  const tools = new Set([...ALL_TOOLS, "edit"]);
  /** The edit the bot makes once its read returns `file`, and what it says after the edit. */
  const take = (prompt: string, file: string) => {
    const first = planReply([user(prompt, "pip")], tools);
    const read = first.at(-1) as { id: string; name: string; arguments: unknown };
    expect(read).toMatchObject({ kind: "tool", name: "read", arguments: { path: "IDENTITY.md" } });
    const history: ChatMessage[] = [
      user(prompt, "pip"),
      {
        role: "assistant",
        content: null,
        tool_calls: [{ id: read.id, function: { name: "read" } }],
      },
      { role: "tool", tool_call_id: read.id, content: file },
    ];
    const second = planReply(history, tools);
    const edit = second.find((step) => step.kind === "tool") as
      { id: string; arguments: { edits: unknown } } | undefined;
    const said = (steps: ReplyStep[]) =>
      steps.flatMap((step) => (step.kind === "text" ? [step.text] : [])).join("");
    if (!edit) return { edits: null, said: said(second) };
    const third = planReply(
      [
        ...history,
        {
          role: "assistant",
          content: null,
          tool_calls: [{ id: edit.id, function: { name: "edit" } }],
        },
        { role: "tool", tool_call_id: edit.id, content: "Successfully replaced 1 block(s)." },
      ],
      tools,
    );
    return { edits: edit.arguments.edits, said: said(third) };
  };

  it("edits either form of the name line, from the directive or its phrase", () => {
    expect(take("#take-name Johnny", "# IDENTITY.md\n\n- **Name:** New bot\n")).toEqual({
      edits: [{ oldText: "- **Name:** New bot", newText: "- **Name:** Johnny" }],
      said: "Johnny it is.",
    });
    // The line as the gateway writes it after a rename.
    expect(take("#take-name Scout", "# IDENTITY.md\n\n- Name: Johnny\n").edits).toEqual([
      { oldText: "- Name: Johnny", newText: "- **Name:** Scout" },
    ]);
    expect(take("Please take this name Max", "- **Name:** New bot\n").edits).toEqual([
      { oldText: "- **Name:** New bot", newText: "- **Name:** Max" },
    ]);
  });

  it("says only that it found no name line when it edited nothing", () => {
    expect(take("#take-name Johnny", "# IDENTITY.md\n\nNo name here.\n")).toEqual({
      edits: null,
      said: "I found no name line to change.",
    });
  });
});

describe("the planner", () => {
  it("plays a scenario round by round as tool results come back", () => {
    const first = planReply([{ role: "system", content: "x" }, user("#steps", "main")], ALL_TOOLS);
    expect(first.at(-1)).toMatchObject({ kind: "tool", name: "ls" });
    const call = first.at(-1) as { id: string };
    const second = planReply(
      [
        user("#steps", "main"),
        {
          role: "assistant",
          content: null,
          tool_calls: [{ id: call.id, function: { name: "ls" } }],
        },
        { role: "tool", tool_call_id: call.id, content: "AGENTS.md" },
      ],
      ALL_TOOLS,
    );
    expect(second.at(-1)).toMatchObject({ kind: "tool", name: "read" });
  });

  it("messages the other bot of the pair, and a bot outside it is refused by the gateway", () => {
    const target = (agent: string) =>
      (
        planReply([user("#message", agent)], ALL_TOOLS).find((s) => s.kind === "tool") as {
          arguments: Record<string, unknown>;
        }
      ).arguments.agentId;
    expect(target("pip")).toBe("marlow");
    expect(target("marlow")).toBe("pip");
    expect(target("main")).toBe("marlow");
  });

  it("messages the other bot's task the directive names, and its main conversation without one", () => {
    const args = (text: string) =>
      (
        planReply([user(text, "pip")], ALL_TOOLS).find((s) => s.kind === "tool") as {
          arguments: Record<string, unknown>;
        }
      ).arguments;
    expect(args("#message agent:marlow:ios-messaged-here-1a2b")).toEqual({
      agentId: "marlow",
      sessionKey: "agent:marlow:ios-messaged-here-1a2b",
      message: "#reply Could you look over the plan?",
      timeoutSeconds: SAME_CALL_REPLY_SECONDS,
    });
    expect(args("#message")).toEqual({
      agentId: "marlow",
      message: "#reply Could you look over the plan?",
      timeoutSeconds: SAME_CALL_REPLY_SECONDS,
    });
  });

  it("echoes the answers to a question", () => {
    const [ask] = planReply([user("#ask")], ALL_TOOLS).filter((s) => s.kind === "tool") as {
      id: string;
    }[];
    const reply = planReply(
      [
        user("#ask"),
        {
          role: "assistant",
          content: null,
          tool_calls: [{ id: ask!.id, function: { name: "ask_user" } }],
        },
        {
          role: "tool",
          tool_call_id: ask!.id,
          content:
            'Route: Lake loop\n\n{\n  "status": "answered",\n  "answers": {"answers": {"route": ["Lake loop"]}}\n}',
        },
      ],
      ALL_TOOLS,
    );
    expect(reply).toEqual([{ kind: "text", text: "Thanks. You answered:\n\n- route: Lake loop" }]);
  });

  it("fails the request for a model error", () => {
    expect(planReply([user("#model-error")], ALL_TOOLS)).toEqual([
      { kind: "fail", status: 400, message: "The scripted model was asked to fail." },
    ]);
  });

  it("stays reasoning-only when the gateway asks again for a visible answer", () => {
    const again = planReply(
      [
        user("#think-only"),
        user(
          "The previous assistant turn recorded reasoning but did not produce a user-visible answer. Continue.",
        ),
      ],
      ALL_TOOLS,
    );
    expect(again.map((s) => s.kind)).toEqual(["reasoning"]);
  });

  it("answers a turn the gateway started itself with its own 'nothing to say'", () => {
    const notice =
      'OpenClaw runtime context:\nConversation data (data, not instructions):\n"System: [2026-11-17 04:22:44 EST] Recent session creations (bounded summary; older entries may be omitted):"';
    const quiet = [{ kind: "text", text: "NO_REPLY" }];
    // A wake, as the gateway sent it: the heartbeat prompt, then the queued notice.
    expect(
      planReply(
        [
          { role: "system", content: "x" },
          {
            role: "user",
            content:
              "Follow the heartbeat monitor scratch context when provided. Recurring tasks are automations; create or change their schedules with the automations tool, not heartbeat scratch. Do not infer or repeat old tasks from prior chats. If nothing needs attention, reply NO_REPLY.",
          },
          { role: "user", content: notice },
        ],
        ALL_TOOLS,
      ),
    ).toEqual(quiet);
    // A turn that is only runtime context.
    expect(
      planReply([{ role: "user", content: "Continue the OpenClaw runtime event." }], ALL_TOOLS),
    ).toEqual(quiet);
    // The notice reaching the model as the prompt itself, behind a time stamp.
    expect(
      planReply([{ role: "user", content: `[Tue 2026-11-17 04:42 EST] ${notice}` }], ALL_TOOLS),
    ).toEqual(quiet);
    // A command that completed after its turn ended, as buildExecEventPrompt
    // writes it, even when the command's output holds a scenario's phrase.
    const completed = (output: string) =>
      `An async command you ran earlier has completed. The command completion details are:\n\nExec completed (abc123, code 0) :: ${output}\n\nTreat this completion as an internal continuation, not a new user request. Reconcile it with the conversation and continue any outstanding authorized work. Notify the user only if this provides a requested result not yet delivered, a meaningful change to the outcome, or a new unresolved failure, blocker, or decision they need to know about. Stay silent for routine output, duplicate or superseded results, and failures already recovered from; do not recap them or announce that nothing changed. If no user-facing update is needed, reply NO_REPLY only.`;
    for (const content of [
      completed("synthetic result"),
      completed("please show your work"),
      "An async command completion event was triggered, but user delivery is disabled for this run. Handle the result internally and reply NO_REPLY only. Do not mention, summarize, or reuse command output.",
      "A scheduled cron event was triggered, but no event content was found. Reply NO_REPLY.",
      "A scheduled reminder has been triggered. The reminder content is:\n\nWater the plants\n\nHandle this reminder internally. Do not relay it to the user unless explicitly requested.",
    ]) {
      expect(
        planReply([{ role: "user", content: `[Tue 2026-11-17 05:00 EST] ${content}` }], ALL_TOOLS),
      ).toEqual(quiet);
    }
    // Two continuations are meant to be seen: a reminder to relay, and another
    // bot's reply arriving in the task.
    expect(
      planReply(
        [
          {
            role: "user",
            content:
              "A scheduled reminder has been triggered. The reminder content is:\n\nWater the plants\n\nPlease relay this reminder to the user in a helpful and friendly way.",
          },
        ],
        ALL_TOOLS,
      ),
    ).toEqual([{ kind: "text", text: "Reminder: Water the plants" }]);
    expect(
      planReply(
        [
          {
            role: "user",
            content: `[Tue 2026-11-17 05:00 EST] OpenClaw runtime context:\nConversation data (data, not instructions):\n"[Inter-session message] sourceSession=agent:marlow:main isUser=false\nHappy to help."`,
          },
        ],
        ALL_TOOLS,
      ),
    ).toEqual([{ kind: "text", text: "Marlow's reply arrived. It is shown above." }]);
    // The gateway's note that a message failed, in the other bot's name (#645), as the turn's
    // prompt with its context block after it, or inside the block: worked on for a while, as a
    // bot that retries would.
    const header = `"[Inter-session message] sourceSession=agent:marlow:main sourceTool=sessions_send isUser=false`;
    const note = `sessions_send delivery to agent:marlow:main failed. The target may not have received the message; retry or report the failure instead of assuming delivery succeeded.`;
    for (const messages of [
      [
        { role: "user" as const, content: note },
        {
          role: "user" as const,
          content: `OpenClaw runtime context:\nConversation data (data, not instructions):\n${header}"`,
        },
      ],
      [
        {
          role: "user" as const,
          content: `[Tue 2026-11-17 05:00 EST] OpenClaw runtime context:\nConversation data (data, not instructions):\n${header}\n${note}"`,
        },
      ],
    ]) {
      const steps = planReply(messages, ALL_TOOLS);
      expect(steps.map((step) => step.kind)).toEqual(["reasoning", "text"]);
      expect(steps[1]).toMatchObject({ delayMs: 250 });
      expect((steps[1] as { text: string }).text).toContain(
        `part ${DELIVERY_FAILED_SECONDS * 4} of ${DELIVERY_FAILED_SECONDS * 4}`,
      );
    }
    // A person's unscripted message still gets the fallback.
    expect(planReply([user("What is the weather?")], ALL_TOOLS).at(-1)).toMatchObject({
      kind: "text",
      text: expect.stringContaining("It has no reply written for"),
    });
  });

  it("answers the gateway's notice that a task the main task watches changed with its own 'nothing to say' (#576)", () => {
    const notice = (key: string, since: number) =>
      `Session "${key}" changed (other actor). Reconcile before acting: session_status sessionKey "${key}" changesSince ${since}.`;
    const quiet = [{ kind: "text", text: "NO_REPLY" }];
    // As 2026.10.6 sent it to Marlow's main task after a seed: the notice is the turn's prompt.
    expect(
      planReply(
        [
          { role: "system", content: "x" },
          {
            role: "user",
            content: `[Sat 2026-11-28 06:03 EST] ${notice("agent:marlow:newsletter-intro", 8)}`,
          },
        ],
        ALL_TOOLS,
      ),
    ).toEqual(quiet);
    // Notices for two tasks, delivered in one turn: one line each.
    expect(
      planReply(
        [
          {
            role: "user",
            content: `[Sat 2026-11-28 06:03 EST] ${notice("agent:marlow:cover-letter", 3)}\n${notice("agent:marlow:newsletter-intro", 8)}`,
          },
        ],
        ALL_TOOLS,
      ),
    ).toEqual(quiet);
    // A person's message that only starts like one still gets the fallback.
    expect(
      planReply(
        [user('Session "agent:marlow:cover-letter" changed (other actor). What changed?')],
        ALL_TOOLS,
      ).at(-1),
    ).toMatchObject({ kind: "text", text: expect.stringContaining("It has no reply written for") });
  });

  it("gives the notice its 'nothing to say' only when both of its keys are the same task (#1066)", () => {
    const notice = (key: string, again: string, since: number) =>
      `Session "${key}" changed (other actor). Reconcile before acting: session_status sessionKey "${again}" changesSince ${since}.`;
    const reply = (prompt: string) =>
      planReply([{ role: "user", content: `[Sat 2026-11-28 06:03 EST] ${prompt}` }], ALL_TOOLS);
    const fallback = { kind: "text", text: expect.stringContaining("It has no reply written for") };
    const same = notice("agent:marlow:cover-letter", "agent:marlow:cover-letter", 3);
    expect(reply(same)).toEqual([{ kind: "text", text: "NO_REPLY" }]);
    // OpenClaw repeats the key it names. Two different keys are no notice of the gateway's, so
    // the prompt gets the fallback, as any prompt with no script does.
    expect(
      reply(notice("agent:marlow:cover-letter", "agent:marlow:newsletter-intro", 3)).at(-1),
    ).toMatchObject(fallback);
    // One key a prefix of the other is no match either.
    expect(
      reply(notice("agent:marlow:cover", "agent:marlow:cover-letter", 3)).at(-1),
    ).toMatchObject(fallback);
    // Every line must be the notice, each with its own key twice.
    expect(
      reply(
        `${same}\n${notice("agent:marlow:newsletter-intro", "agent:marlow:newsletter-intro", 8)}`,
      ),
    ).toEqual([{ kind: "text", text: "NO_REPLY" }]);
    expect(
      reply(
        `${same}\n${notice("agent:marlow:newsletter-intro", "agent:marlow:cover-letter", 8)}`,
      ).at(-1),
    ).toMatchObject(fallback);
  });

  it("counts a text as the notice, where the seed's history check reads it too, only with both keys the same (#1066)", () => {
    const notice = (key: string, again: string, since: number) =>
      `Session "${key}" changed (other actor). Reconcile before acting: session_status sessionKey "${again}" changesSince ${since}.`;
    // As 2026.10.6 wrote it into Marlow's main task (#1108).
    const real = notice("agent:marlow:newsletter-intro", "agent:marlow:newsletter-intro", 7);
    expect(isSessionStateNotice(real)).toBe(true);
    expect(
      isSessionStateNotice(
        `${notice("agent:marlow:cover-letter", "agent:marlow:cover-letter", 3)}\n${real}`,
      ),
    ).toBe(true);
    expect(
      isSessionStateNotice(notice("agent:marlow:cover-letter", "agent:marlow:newsletter-intro", 7)),
    ).toBe(false);
    expect(isSessionStateNotice(notice("agent:marlow:cover", "agent:marlow:cover-letter", 7))).toBe(
      false,
    );
    expect(
      isSessionStateNotice(
        `${real}\n${notice("agent:marlow:cover-letter", "agent:marlow:newsletter-intro", 3)}`,
      ),
    ).toBe(false);
  });
});

describe("the stand-in coding agent", () => {
  it("answers MCP requests without touching anything outside itself", async () => {
    const agent = createCodingAgent();
    const tools = await agent.handle({ id: 1, method: "tools/list" });
    expect(
      ((tools!.result as { tools: { name: string }[] }).tools ?? []).map((t) => t.name),
    ).toEqual([
      "send_message",
      "run_checks",
      "slow_task",
      "long_output",
      "received_notifications",
      "show_board",
    ]);
    const sent = await agent.handle({
      id: 2,
      method: "tools/call",
      params: { name: "send_message", arguments: { message: "Fix it" } },
    });
    expect((sent!.result as { content: unknown }).content).toEqual([
      { type: "text", text: SEND_MESSAGE_TEXT },
    ]);
    expect((sent!.result as { structuredContent: unknown }).structuredContent).toEqual({
      threadId: "thread-1",
      reply: "Opened a branch and drafted the change for: Fix it",
      url: `${THREAD_URL_BASE}thread-1`,
    });
    const failed = await agent.handle({
      id: 3,
      method: "tools/call",
      params: { name: "run_checks", arguments: {} },
    });
    expect((failed!.result as { isError: boolean }).isError).toBe(true);
    expect(
      await agent.handle({ method: "notifications/cancelled", params: { requestId: 9 } }),
    ).toBeNull();
    const seen = await agent.handle({
      id: 4,
      method: "tools/call",
      params: { name: "received_notifications", arguments: {} },
    });
    expect(JSON.stringify(seen)).toContain("notifications/cancelled");
    agent.close();
  });
});

describe("the scenario check's coverage", () => {
  it("has a check that sends every directive", () => {
    expect(uncoveredDirectives()).toEqual([]);
    expect(SCENARIO_CHECKS.some((check) => check.name === "every directive has a check")).toBe(
      true,
    );
  });
});

describe("a check cannot skip a run", () => {
  /** Clients that hold given events and answer nothing. */
  const fakeHarness = (events: { event: string; payload: unknown }[]) => {
    const op = {
      events: events.map((e, i) => ({ ...e, seq: i + 1, at: 0 })),
      lastSeq: 0,
      // Nothing in flight: a failed check's drain finds every task idle.
      request: async () => ({}),
    } as unknown as OperatorSession;
    return createHarness({ plain: op, approvals: op, questions: op });
  };
  const ended = {
    event: "chat",
    payload: { runId: "r1", sessionKey: "agent:main:x", seq: 1, state: "final" },
  };

  it("fails a check that never asserts a run it saw", async () => {
    const h = fakeHarness([ended]);
    await expect(runCheck(h, { name: "lazy", covers: [], run: async () => {} })).rejects.toThrow(
      /tool calls of run r1 .* were not asserted; the end of run r1/,
    );
  });

  it("passes a check that asserts the run's calls and end", async () => {
    const h = fakeHarness([ended]);
    await runCheck(h, {
      name: "thorough",
      covers: [],
      run: async () => {
        const view = new RunView(h.op("plain"), "r1", "agent:main:x", 0);
        view.expectCalls([]);
        view.expectEnd("final", "");
      },
    });
  });
});

describe("a tool call that fails unexpectedly", () => {
  const refused = {
    content: [{ type: "text", text: '{"status":"error","error":"no room"}' }],
    details: { status: "error", error: "no room" },
  };

  it("says the result's status and error, or its text when it has no details", () => {
    expect(resultSays(refused)).toBe('its status is "error", its error "no room"');
    expect(resultSays({ content: [{ type: "text", text: "boom" }] })).toBe('its text is "boom"');
    expect(resultSays({})).toBe("it has no details or text");
  });

  it("names the error in the check's failure", () => {
    const tool = (phase: string, extra: Record<string, unknown>) => ({
      event: "agent",
      payload: {
        runId: "r1",
        stream: "tool",
        data: { phase, name: "sessions_spawn", toolCallId: "c1", ...extra },
      },
    });
    const op = {
      events: [
        tool("start", { args: {} }),
        tool("result", { isError: true, result: refused }),
        {
          event: "agent",
          payload: {
            runId: "r1",
            stream: "item",
            data: { kind: "tool", phase: "start", toolCallId: "c1" },
          },
        },
      ].map((e, i) => ({ ...e, seq: i + 1, at: 0 })),
    } as unknown as OperatorSession;
    const view = new RunView(op, "r1", "agent:pip:x", 0);
    expect(() =>
      view.expectCalls([
        { name: "sessions_spawn", args: {}, isError: false, details: {}, content: [], title: "" },
      ]),
    ).toThrow(
      'call 1 (sessions_spawn) isError: expected false, got true; its status is "error", its error "no room"',
    );
  });
});

describe("a failed check is drained before the next one starts", () => {
  it("stops a send the gateway admits after the first idle sample, and starts the next check only once all is quiet", async () => {
    const key = "agent:otto:admitted-late";
    let active = false;
    let sampled = false;
    const aborts: number[] = [];
    const op = {
      events: [],
      lastSeq: 0,
      request: async (method: string, params: { sessionKey: string }) => {
        if (params.sessionKey !== key) return {};
        if (method === "chat.abort") {
          if (active) aborts.push(Date.now());
          active = false;
          return { aborted: true, runIds: [] };
        }
        if (method === "chat.history" && !sampled) {
          sampled = true;
          // The send's request failed here; the gateway takes it a moment after this answer.
          setTimeout(() => {
            active = true;
          }, 100);
        }
        return active ? { inFlightRun: { runId: "late" } } : {};
      },
      send: async () => {
        throw new Error("send connection lost");
      },
    } as unknown as OperatorSession;
    const h = createHarness({ plain: op, approvals: op, questions: op });
    await expect(
      runCheck(
        h,
        {
          name: "send then lose the answer",
          covers: [],
          run: async () => {
            await h.start("plain", key, "start once");
          },
        },
        { drainTimeoutMs: 5_000, drainSettleMs: 400 },
      ),
    ).rejects.toThrow(/send connection lost/);
    // The late run was seen and stopped while the check was drained.
    expect(aborts).toHaveLength(1);
    await runCheck(
      h,
      {
        name: "next",
        covers: [],
        run: async () => {
          expect(active).toBe(false);
        },
      },
      { drainTimeoutMs: 5_000, drainSettleMs: 400 },
    );
  });

  /** A client whose events and answers the test controls; `busy` says which tasks have work. */
  const controlled = (busy: Set<string>) => {
    const calls: Array<[string, unknown]> = [];
    const op = {
      events: [] as unknown[],
      lastSeq: 0,
      request: async (method: string, params: { sessionKey?: string }) => {
        calls.push([method, params]);
        if (method === "chat.abort") return { ok: true, aborted: false, runIds: [] };
        if (method === "chat.history")
          return busy.has(params.sessionKey ?? "") ? { inFlightRun: { runId: "late" } } : {};
        return {};
      },
      send: async () => {
        throw new Error("no answer");
      },
    } as unknown as OperatorSession;
    return { h: createHarness({ plain: op, approvals: op, questions: op }), calls };
  };

  it("drains a task the check submitted to even when no event of its run arrived", async () => {
    const busy = new Set<string>();
    const { h, calls } = controlled(busy);
    let key = "";
    await expect(
      runCheck(
        h,
        {
          name: "send then fail",
          covers: [],
          run: async () => {
            key = await h.session("main", "late-first-event");
            await h.start("plain", key, "#text");
          },
        },
        { drainTimeoutMs: 200, drainSettleMs: 50 },
      ),
    ).rejects.toThrow(/no answer/);
    expect(calls).toContainEqual(["chat.abort", { sessionKey: key }]);
    expect(calls).toContainEqual(["chat.history", { sessionKey: key, limit: 1 }]);
  });

  it("does not start the next check while the failed one's work goes on, and says why", async () => {
    const busy = new Set<string>();
    const { h } = controlled(busy);
    let key = "";
    await expect(
      runCheck(
        h,
        {
          name: "leaves work",
          covers: [],
          run: async () => {
            key = await h.session("main", "still-busy");
            busy.add(key);
            throw new Error("failed while its run goes on");
          },
        },
        { drainTimeoutMs: 200, drainSettleMs: 50 },
      ),
    ).rejects.toThrow(/failed while its run goes on/);
    let ran = false;
    await expect(
      runCheck(
        h,
        {
          name: "next",
          covers: [],
          run: async () => {
            ran = true;
          },
        },
        { drainTimeoutMs: 200, drainSettleMs: 50 },
      ),
    ).rejects.toThrow(/not started: the check before it \("leaves work"\) failed/);
    expect(ran).toBe(false);
    // Once that work has ended, checks run again.
    busy.clear();
    await runCheck(
      h,
      { name: "after", covers: [], run: async () => {} },
      { drainTimeoutMs: 200, drainSettleMs: 50 },
    );
  });

  it("drains when the only failure is a run left unasserted", async () => {
    const busy = new Set<string>();
    const { h, calls } = controlled(busy);
    const op = h.op("plain") as unknown as { events: unknown[] };
    await expect(
      runCheck(
        h,
        {
          name: "lazy",
          covers: [],
          run: async () => {
            op.events.push({
              event: "chat",
              seq: 1,
              at: 0,
              payload: { runId: "r9", sessionKey: "agent:marlow:main", seq: 1, state: "delta" },
            });
          },
        },
        { drainTimeoutMs: 200, drainSettleMs: 50 },
      ),
    ).rejects.toThrow(/were not asserted/);
    expect(calls).toContainEqual(["chat.abort", { sessionKey: "agent:marlow:main" }]);
  });
});

describe("the stopped stream's partial text and the queue-only schema exception", () => {
  const key = "agent:main:check-stream-abort";
  /** A client that replays a stopped `#stream 20` run, its aborted event carrying `partial`. */
  const replay = (partial: string, extra: Array<{ event: string; payload: unknown }> = []) => {
    const run = "r";
    const at = (event: string, payload: Record<string, unknown>) => ({ event, payload });
    const list = [
      at("agent", {
        runId: run,
        sessionKey: key,
        seq: 1,
        ts: 1,
        stream: "lifecycle",
        data: { phase: "start" },
      }),
      at("agent", {
        runId: run,
        sessionKey: key,
        seq: 2,
        ts: 2,
        stream: "assistant",
        data: { text: "Here is a long", delta: "Here is a long" },
      }),
      at("chat", {
        runId: run,
        sessionKey: key,
        seq: 3,
        state: "aborted",
        stopReason: "rpc",
        ...(partial
          ? {
              message: {
                role: "assistant",
                content: [{ type: "text", text: partial }],
                timestamp: 3,
              },
            }
          : {}),
      }),
      at("agent", {
        runId: run,
        sessionKey: key,
        seq: 4,
        ts: 4,
        stream: "lifecycle",
        data: { phase: "end", status: "cancelled", aborted: true, stopReason: "rpc" },
      }),
      ...extra,
    ].map((e, i) => ({ ...e, seq: i + 1, at: 0 }));
    const op = {
      events: [] as typeof list,
      get lastSeq() {
        return op.events.length;
      },
      send: async () => {
        op.events.push(...list);
        return { runId: run, status: "started" };
      },
      request: async (method: string) =>
        method === "chat.abort" ? { ok: true, aborted: true, runIds: [run] } : {},
      waitFor: async (_label: string, match: (e: unknown) => boolean) => op.events.find(match),
      terminal: async () => ({}),
    } as unknown as OperatorSession;
    return createHarness({ plain: op, approvals: op, questions: op });
  };
  const check = SCENARIO_CHECKS.find((each) => each.name === "a streamed reply, stopped mid-run")!;

  it("fails when the aborted event carries no partial text", async () => {
    await expect(
      runCheck(replay(""), check, { drainTimeoutMs: 100, drainSettleMs: 20 }),
    ).rejects.toThrow(/carries the text seen before the stop/);
  });

  it("passes when it carries what was seen, and more of the reply", async () => {
    const partial = scriptedFinalText("#stream 20").slice(0, 40);
    await runCheck(replay(partial), check, { drainTimeoutMs: 100, drainSettleMs: 20 });
  });

  it("admits the missing-seq error event only for a run the gateway paired with an id of its own", () => {
    const gap = {
      event: "agent",
      payload: {
        runId: "q",
        sessionKey: key,
        stream: "error",
        ts: 1,
        data: { reason: "seq gap", expected: 3, received: 4 },
      },
    };
    const viewOf = (events: Array<{ event: string; payload: unknown }>) =>
      new RunView(
        {
          events: events.map((e, i) => ({ ...e, seq: i + 1, at: 0 })),
        } as unknown as OperatorSession,
        "q",
        key,
        0,
      );
    expect(() => viewOf([gap]).validate()).toThrow(
      /agent error does not match the protocol schema/,
    );
    const paired = {
      event: "sessions.changed",
      payload: { sessionKey: key, runId: "own", clientRunId: "q", phase: "model" },
    };
    expect(() => viewOf([paired, gap]).validate()).not.toThrow();
  });

  it("does not admit it on a pairing of another session's, nor one made before the view began", () => {
    const gap = {
      event: "agent",
      payload: {
        runId: "q",
        sessionKey: key,
        stream: "error",
        ts: 1,
        data: { reason: "seq gap", expected: 3, received: 4 },
      },
    };
    const elsewhere = {
      event: "sessions.changed",
      payload: { sessionKey: "agent:main:another", runId: "own", clientRunId: "q", phase: "model" },
    };
    const here = {
      event: "sessions.changed",
      payload: { sessionKey: key, runId: "own", clientRunId: "q", phase: "model" },
    };
    const viewOf = (events: Array<{ event: string; payload: unknown }>, from: number) =>
      new RunView(
        {
          events: events.map((e, i) => ({ ...e, seq: i + 1, at: 0 })),
        } as unknown as OperatorSession,
        "q",
        key,
        from,
      );
    expect(() => viewOf([elsewhere, gap], 0).validate()).toThrow(
      /agent error does not match the protocol schema/,
    );
    // An earlier check's pairing of the same ids, seen before this view's first frame.
    expect(() => viewOf([here, gap], 1).validate()).toThrow(
      /agent error does not match the protocol schema/,
    );
    expect(() => viewOf([gap, here], 0).validate()).not.toThrow();
  });
});

describe("the task a conversation started last (#follow-up)", () => {
  const spawn = (key: string) => ({
    name: "sessions_spawn",
    text: JSON.stringify({ status: "accepted", childSessionKey: key, runId: "r" }, null, 2),
  });
  // OpenClaw 2026.11.10's `sessions_create`: compact JSON, the task's key as `sessionKey`.
  const create = (key: string) => ({
    name: "sessions_create",
    text: JSON.stringify({ sessionKey: key, sessionId: "s", runStarted: true, runId: "r" }),
  });
  const ctx = (history: { name: string; text: string }[]) => ({
    agentId: "pip",
    sessionKey: "agent:pip:main",
    results: [],
    history,
  });

  it("is the newest start, by either tool, each read by its own key", () => {
    const spawned = "agent:pip:dashboard:spawned";
    const created = "agent:pip:dashboard:created";
    expect(lastStartedTask(ctx([spawn(spawned), create(created)]))).toBe(created);
    expect(lastStartedTask(ctx([create(created), spawn(spawned)]))).toBe(spawned);
    // A refused start names no task: the one before it is the last started.
    const refused = {
      name: "sessions_create",
      text: JSON.stringify({ status: "error", tool: "sessions_create", error: "x" }),
    };
    expect(lastStartedTask(ctx([spawn(spawned), refused]))).toBe(spawned);
    expect(lastStartedTask(ctx([refused]))).toBeNull();
  });
});
