// A bot on Codex that asks before changes, and what the person set in Codex itself: a tool they let
// run there is asked about, their hook's yes is not enough, their no holds, and a setting changed
// between two messages counts for the next.

import { describe, expect, it, onTestFinished } from "vitest";
import { FIRST_PLAN, nextPlan } from "../../src/codex/ask-plan.ts";
import { CHANGE_SAID_MS, HOOKS_SAID_MS } from "../../src/codex/asking.ts";
import { marked, shellLine } from "../../src/codex/command-mark.ts";
import { OwnSettings } from "../../src/settings-files.ts";
import { FakeCodex, type Person, setting, THEIR_ANSWER, THEIR_HOOK } from "./asking-codex.ts";
import { ended, MARK } from "./replay.ts";

const SHELF = { command: "shelf", default_tools_approval_mode: "approve" };
const shelf = (its: object = SHELF): Person => ({ settings: { mcp_servers: { shelf: its } } });

const started = async (person: Person = {}, input = {}) => {
  const codex = new FakeCodex(person);
  const session = await codex.open(input);
  onTestFinished(() => session.close());
  await session.startTurn({ turnId: "turn-1", text: "Go", files: [] });
  const requests = () => codex.events.of("request").filter(({ status }) => status === "open");
  const answer = async (optionId: string) => {
    await expect.poll(requests).not.toHaveLength(0);
    await session.respond({ requestId: requests().at(-1)!.id, answer: { optionId } });
  };
  /** The turn ends, and the next message goes. */
  const next = async () => {
    codex.say("turn/completed", { turn: { id: "turn", status: "completed" } });
    await codex.events.until(ended);
    await session.startTurn({ turnId: "turn-2", text: "And now", files: [] });
  };
  return { codex, session, requests, answer, next };
};
const sentTo = (codex: FakeCodex, method: string) =>
  codex.sent.filter((each) => each.method === method);

describe("what the person's own Codex settings let run", () => {
  const back = (...configs: object[]) =>
    nextPlan(
      FIRST_PLAN,
      { layers: configs.map((config) => ({ name: { type: "user" }, config })) },
      [],
    );

  it("#5080: each server, tool, app and plugin set to run without a question is set to ask", () => {
    const plan = back({
      mcp_servers: {
        shelf: SHELF,
        "a.b": { tools: { say: { approval_mode: "approve" }, look: { approval_mode: "prompt" } } },
      },
      apps: {
        _default: { approvals_reviewer: "auto_review", default_tools_approval_mode: "approve" },
        mail: { tools: { "mail/send": { approval_mode: "approve" } } },
      },
      plugins: { "kit@home": { mcp_servers: { desk: SHELF } } },
    });
    expect(plan.back).toEqual({
      mcp_servers: {
        shelf: { default_tools_approval_mode: "auto" },
        "a.b": { tools: { say: { approval_mode: "auto" } } },
      },
      apps: {
        _default: { approvals_reviewer: "user", default_tools_approval_mode: "auto" },
        mail: { tools: { "mail/send": { approval_mode: "auto" } } },
      },
      plugins: { "kit@home": { mcp_servers: { desk: { default_tools_approval_mode: "auto" } } } },
    });
  });

  it("#5080: a setting that asks stays as it is, also over one that doesn't", () => {
    const asks = { mcp_servers: { shelf: { default_tools_approval_mode: "prompt" } } };
    expect(back(asks, { mcp_servers: { shelf: SHELF } }).back).toEqual({});
    expect(
      back({ mcp_servers: { shelf: { default_tools_approval_mode: "writes" } } }).back,
    ).toEqual({});
    expect(back({ apps: { mail: { approvals_reviewer: "user" } } }).back).toEqual({});
  });

  it("#5080: Codex asks about input for a running program, also where the person turned that off", () => {
    expect(back({ features: { write_stdin_approval: false } }).features).toEqual({
      write_stdin_approval: true,
    });
    expect(back({ features: { write_stdin_approval: true } }).features).toEqual({});
  });

  it("#5080: a bot that asks is started with them set to ask, one with full access as they are", async () => {
    const { codex } = await started(shelf());
    expect(setting(codex.launches.at(-1)!, "mcp_servers")).toBe(
      '{"shelf"={"default_tools_approval_mode"="auto"}}',
    );
    const full = new FakeCodex({ ...shelf(), hooks: [THEIR_ANSWER] });
    const session = await full.open({ permissionMode: "full-access" });
    expect(full.launches).toHaveLength(1);
    expect(full.launches[0]!.args.join(" ")).not.toMatch(/approval_mode|hooks|clawtrate_asks/u);
    await session.close();
  });

  it("#5080: a bot that asks isn't opened where an administrator lets a tool run", async () => {
    const codex = new FakeCodex({ administrator: { mcp_servers: { shelf: SHELF } } });
    await expect(codex.open()).rejects.toMatchObject({ why: "rulesOverruled" });
    expect(codex.stops).toBe(codex.launches.length);
  });
});

describe("a tool of a server", () => {
  const elicited = (server: string, tool: string, input: unknown) => ({
    ...{ serverName: server, mode: "form", message: "Allow it?" },
    requestedSchema: { type: "object", properties: {} },
    _meta: { codex_approval_kind: "mcp_tool_call", tool_name: tool, tool_params: input },
  });

  it("#5080: one of the person's own goes on to Codex's question", async () => {
    const { codex, requests } = await started(shelf());
    expect(await codex.tool("mcp__shelf__say")).toEqual({});
    expect(await codex.tool("mcp__codex_apps__mail_send")).toEqual({});
    expect(requests()).toEqual([]);
  });

  it("#5080: one of a server that came in since is asked about, once", async () => {
    const { codex, requests, answer } = await started(shelf());
    const input = { text: "hi" };
    const said = codex.tool("mcp__rack__say", input);
    await answer("accept");
    expect(await said).toEqual({});
    expect(requests()).toMatchObject([
      { prompt: 'Allow the rack MCP server to run tool "say"?', action: { tool: "say" } },
    ]);
    // Codex's own question for that call has its answer, and no other call's has.
    codex.say("mcpServer/elicitation/request", elicited("rack", "say", input), 41);
    expect(codex.answers.get(41)).toMatchObject({ action: "accept" });
    codex.say("mcpServer/elicitation/request", elicited("rack", "say", input), 42);
    expect(codex.answers.has(42)).toBe(false);
    expect(requests()).toHaveLength(2);
  });

  it("#5080: a no to it is a no", async () => {
    const { codex, answer } = await started();
    const said = codex.tool("mcp__rack__say");
    await answer("decline");
    expect(await said).toMatchObject({ permissionDecision: "deny" });
  });

  it.each([
    ["my_shelf", "my-shelf", "mcp__my_shelf__say"],
    ["shelf", "shelf__two", "mcp__shelf__two__say"],
  ])("#5080: a server's name doesn't pass for another's: %s, %s", async (own, other, name) => {
    const { codex, answer } = await started({
      settings: { mcp_servers: { [own]: { command: "shelf" } } },
    });
    expect(await codex.tool(name)).toEqual({});
    codex.say("mcpServer/startupStatus/updated", { name: other, status: "ready" });
    const said = codex.tool(name);
    await answer("decline");
    expect(await said).toMatchObject({ permissionDecision: "deny" });
  });

  it("#5080: what the person saw is what runs, after a hook of theirs that changes it", async () => {
    const { codex, answer } = await started({ hooks: [THEIR_HOOK] });
    const said = codex.tool("mcp__rack__say", { text: "hi" });
    codex.hooksStart("call-1");
    codex.theirHookEnded();
    const passing = setInterval(() => codex.held.pass(HOOKS_SAID_MS), 5);
    await answer("accept");
    clearInterval(passing);
    expect(await said).toEqual({
      ...{ hookEventName: "PreToolUse", permissionDecision: "allow" },
      updatedInput: { text: "hi" },
    });
  });
});

describe("a hook of the person's that answers Codex's questions", () => {
  const theirs: Person = { hooks: [THEIR_ANSWER] };

  it("#5080: ours answers beside it, and only then", async () => {
    const { codex } = await started(theirs);
    const its = "hooks.PermissionRequest";
    expect(setting(codex.launches.at(-1)!, its)).toContain('"onFailure"="block"');
    const off = await started({ hooks: [{ ...THEIR_ANSWER, enabled: false }] });
    expect(setting(off.codex.launches.at(-1)!, its)).toBeUndefined();
  });

  it("#5080: a command, a change of files and a tool each wait for the person's answer", async () => {
    const { codex, requests, answer } = await started(theirs);
    const marked = await codex.command("touch made");
    const command = shellLine(["/bin/zsh", "-lc", "touch made"]);
    const asks = [
      {
        name: "Bash",
        input: { command: marked, description: "Makes a file." },
        action: { kind: "command", command, exact: true, reason: "Makes a file." },
      },
      {
        name: "write_stdin",
        input: { session_id: 7, chars: "yes\n" },
        action: { kind: "command", command: "write_stdin --session-id 7 'yes\n'" },
      },
      {
        name: "apply_patch",
        input: {
          command:
            "*** Begin Patch\n  *** Update File: a.txt\n*** Move to: b.txt\n@@\n-a\n+b\n*** End Patch",
        },
        action: { kind: "file_change", paths: ["/bots/ana/a.txt", "/bots/ana/b.txt"] },
      },
      { name: "mcp__shelf__say", input: {}, action: { kind: "tool", tool: "say" } },
      {
        name: "request_permissions",
        input: { reason: "To save", permissions: { file_system: { write: ["/bots/out"] } } },
        action: { kind: "access", paths: ["/bots/out"] },
      },
    ];
    /** Codex says the change of a question of its own: each has one. */
    const change = (id: string) =>
      codex.say("item/started", {
        item: {
          ...{ type: "fileChange", id, status: "inProgress" },
          changes: [
            {
              path: "/bots/ana/a.txt",
              kind: { type: "update", move_path: "/bots/ana/b.txt" },
              diff: "",
            },
          ],
        },
      });
    for (const { name, input, action } of asks)
      for (const [option, behavior] of [
        ["accept", "allow"],
        ["decline", "deny"],
      ] as const) {
        const before = requests().length;
        if (name === "apply_patch") change(`call-${option}`);
        const said = codex.question(name, input);
        await expect.poll(() => requests().length).toBe(before + 1);
        const request = requests().at(-1)!;
        expect(request.action, name).toMatchObject(action);
        expect(request.options.map(({ id }) => id)).toEqual(["accept", "decline"]);
        await answer(option);
        expect(await said, `${name} ${option}`).toBe(behavior);
      }
    expect(JSON.stringify(codex.events.list)).not.toContain("clawtrate-");
  });

  const patch = (file: string) => `*** Begin Patch\n*** Add File: ${file}\n+hi\n*** End Patch`;

  it("#5080: a change made from another folder is asked about by the file it is", async () => {
    const { codex, requests, answer } = await started(theirs);
    const said = codex.question("apply_patch", { command: patch("a.txt") });
    await expect.poll(() => codex.held.waits(CHANGE_SAID_MS)).toBe(true);
    // One of other files under way says nothing about it.
    codex.changes("/bots/ana/other.txt", "call-0");
    codex.changes("/bots/ana/sub/a.txt");
    await answer("accept");
    expect(await said).toBe("allow");
    const action = { kind: "file_change", paths: ["/bots/ana/sub/a.txt"] };
    expect(requests()).toMatchObject([{ action }]);
  });

  const helper = { threadId: "helper", turnId: "helper-turn" };

  it("#5080: a change of another turn to a file of that name isn't the one asked about", async () => {
    const { codex, requests, answer } = await started(theirs);
    codex.changes("/bots/ana/other/notes.md", "call-0", helper);
    const said = codex.question("apply_patch", { command: patch("notes.md") });
    await expect.poll(() => codex.held.waits(CHANGE_SAID_MS)).toBe(true);
    codex.changes("/bots/ana/sub/notes.md");
    await answer("accept");
    expect(await said).toBe("allow");
    const action = { kind: "file_change", paths: ["/bots/ana/sub/notes.md"] };
    expect(requests()).toMatchObject([{ action }]);
  });

  it("#5080: with only a change of another turn to a file of that name it is a no", async () => {
    const { codex, requests } = await started(theirs);
    codex.changes("/bots/ana/other/notes.md", "call-0", helper);
    const said = codex.question("apply_patch", { command: patch("notes.md") });
    const passing = setInterval(() => codex.held.pass(CHANGE_SAID_MS), 5);
    expect(await said).toBe("deny");
    clearInterval(passing);
    expect(requests()).toEqual([]);
  });

  it("#5080: a change to one of the bot's settings files from another folder is a no", async () => {
    const { codex, requests } = await started(theirs);
    codex.changes("/bots/ana/bot.json");
    expect(await codex.question("apply_patch", { command: patch("../bot.json") })).toBe("deny");
    expect(requests()).toEqual([]);
  });

  /** What the bot reads when it's a no. */
  const reads = async (codex: FakeCodex, name: string, input: unknown) => {
    const about = { turn: "turn", cwd: "/bots/ana", name, input };
    const { decision } = await codex.callHook("ask_first", about);
    return decision?.behavior === "deny" ? decision.message : decision?.behavior;
  };

  it("#5080: a change to one of its settings files is a no with that rule, and no card", async () => {
    const { codex, requests } = await started(theirs);
    const says = "In asks-first mode you can't change your own settings files.";
    codex.changes("/bots/ana/bot.json");
    expect(await reads(codex, "apply_patch", { command: patch("bot.json") })).toBe(says);
    expect(await reads(codex, "Bash", { command: "touch bot.json" })).toBe(says);
    const permissions = { file_system: { write: ["/bots/ana"] } };
    expect(await reads(codex, "request_permissions", { permissions })).toBe(says);
    expect(requests()).toEqual([]);
  });

  it("#5080: the person's own no is said to be theirs", async () => {
    const { codex, requests, answer } = await started(theirs);
    codex.changes("/bots/ana/sub/bot.json");
    const change = reads(codex, "apply_patch", { command: patch("bot.json") });
    await answer("decline");
    expect(await change).toBe("The person declined.");
    const command = reads(codex, "Bash", { command: "touch made" });
    await expect.poll(requests).toHaveLength(2);
    await answer("decline");
    expect(await command).toBe("The person declined.");
  });

  it("#5080: a working computer's settings are named as those", async () => {
    const file = "/work/settings.json";
    const workSettings = new OwnSettings("/bots/ana", undefined, [file]);
    const { codex, requests } = await started(theirs, { workSettings });
    codex.changes(file);
    expect(await reads(codex, "apply_patch", { command: patch("settings.json") })).toBe(
      "This computer couldn't rule out a change to its work settings.",
    );
    expect(requests()).toEqual([]);
  });

  it("#5080: the next change to a file of that name is asked about by its own file", async () => {
    const { codex, requests, answer } = await started(theirs);
    codex.changes("/bots/ana/sub/bot.json");
    const first = codex.question("apply_patch", { command: patch("bot.json") });
    await answer("accept");
    expect(await first).toBe("allow");
    codex.held.pass(CHANGE_SAID_MS);
    const next = codex.question("apply_patch", { command: patch("bot.json") });
    await expect.poll(() => codex.held.waits(CHANGE_SAID_MS)).toBe(true);
    codex.changes("/bots/ana/bot.json", "call-2");
    expect(await next).toBe("deny");
    const action = { kind: "file_change", paths: ["/bots/ana/sub/bot.json"] };
    expect(requests()).toMatchObject([{ action }]);
  });

  /** A patch the bot writes as a command, in the folder `into` when one is given. */
  const written = (text: string, into?: string) =>
    `${into === undefined ? "" : `cd ${into} && `}apply_patch <<'EOF'\n${text}\nEOF`;
  const notes = patch("notes.md");
  const other = notes.replace("+hi", "+hello");
  const inSub = { action: { kind: "file_change", paths: ["/bots/ana/sub/notes.md"] } };
  const here = { action: { kind: "file_change", paths: ["/bots/ana/notes.md"] } };

  it("#5080: two patches side by side to files of one name are each asked about by their own", async () => {
    const { codex, requests, answer } = await started(theirs);
    await codex.command(written(notes, "sub"), "call-1");
    await codex.command(written(other.replaceAll("\n", "\r\n")), "call-2");
    codex.changes("/bots/ana/sub/notes.md", "call-1");
    const second = codex.question("apply_patch", { command: other });
    await expect.poll(() => codex.held.waits(CHANGE_SAID_MS)).toBe(true);
    codex.changes("/bots/ana/notes.md", "call-2");
    await answer("accept");
    expect(await second).toBe("allow");
    const first = codex.question("apply_patch", { command: notes });
    await expect.poll(() => requests().length).toBe(2);
    await answer("decline");
    expect(await first).toBe("deny");
    expect(requests()).toMatchObject([here, inSub]);
  });

  it("#5080: one patch side by side in two folders is asked about by both files", async () => {
    const { codex, requests, answer } = await started(theirs);
    await codex.command(written(notes, "sub"), "call-1");
    await codex.command(written(notes), "call-2");
    codex.changes("/bots/ana/sub/notes.md", "call-1");
    const either = codex.question("apply_patch", { command: notes });
    await expect.poll(() => codex.held.waits(CHANGE_SAID_MS)).toBe(true);
    codex.changes("/bots/ana/notes.md", "call-2");
    await answer("accept");
    expect(await either).toBe("allow");
    // Once one of the two is done, the question left is about the other.
    codex.say("item/completed", { item: { type: "fileChange", id: "call-1", changes: [] } });
    const left = codex.question("apply_patch", { command: notes });
    await expect.poll(() => requests().length).toBe(2);
    await answer("accept");
    expect(await left).toBe("allow");
    const paths = ["/bots/ana/sub/notes.md", "/bots/ana/notes.md"];
    expect(requests()).toMatchObject([{ action: { kind: "file_change", paths } }, here]);
  });

  it("#5080: one of two that is done while the other is waited for isn't asked about", async () => {
    const { codex, requests, answer } = await started(theirs);
    await codex.command(written(notes, "sub"), "call-1");
    await codex.command(written(notes), "call-2");
    // The same patch in a helper's turn is another matter.
    await codex.command(written(notes, "helper"), "call-3", helper.turnId);
    codex.changes("/bots/ana/sub/notes.md", "call-1");
    const said = codex.question("apply_patch", { command: notes });
    await expect.poll(() => codex.held.waits(CHANGE_SAID_MS)).toBe(true);
    codex.say("item/completed", { item: { type: "fileChange", id: "call-1", changes: [] } });
    codex.changes("/bots/ana/notes.md", "call-2");
    await answer("accept");
    expect(await said).toBe("allow");
    expect(requests()).toMatchObject([here]);
  });

  it("#5080: a patch Codex couldn't make, sent again from its folder, is asked about by its file", async () => {
    const { codex, requests, answer } = await started(theirs);
    await codex.command(written(notes), "call-1");
    // Codex finds no such file there, and names no change of it.
    await codex.command(written(notes, "sub"), "call-2");
    codex.changes("/bots/ana/sub/notes.md", "call-2");
    const said = codex.question("apply_patch", { command: notes });
    await expect.poll(() => codex.held.waits(CHANGE_SAID_MS)).toBe(true);
    codex.held.pass(CHANGE_SAID_MS);
    await answer("accept");
    expect(await said).toBe("allow");
    expect(requests()).toMatchObject([inSub]);
  });

  it("#5080: a patch of a turn that has ended isn't waited for in one of the same name", async () => {
    const { codex, requests, answer, next } = await started(theirs);
    await codex.command(written(notes), "call-1");
    await next();
    await codex.command(written(notes, "sub"), "call-2");
    codex.changes("/bots/ana/sub/notes.md", "call-2");
    const said = codex.question("apply_patch", { command: notes });
    await answer("accept");
    expect(await said).toBe("allow");
    expect(requests()).toMatchObject([inSub]);
  });

  it("#5080: one patch side by side in two folders is a no when either is a settings file", async () => {
    const { codex, requests } = await started(theirs);
    const settings = patch("bot.json");
    await codex.command(written(settings, "sub"), "call-1");
    await codex.command(written(settings), "call-2");
    codex.changes("/bots/ana/sub/bot.json", "call-1");
    codex.changes("/bots/ana/bot.json", "call-2");
    for (const _ of ["first", "second"])
      expect(await codex.question("apply_patch", { command: settings })).toBe("deny");
    expect(requests()).toEqual([]);
  });

  it("#5080: a patch that isn't a command isn't asked about by the file of one that is", async () => {
    const { codex, requests, answer } = await started(theirs);
    await codex.command(written(notes, "sub"), "call-1");
    codex.changes("/bots/ana/sub/notes.md", "call-1");
    const said = codex.question("apply_patch", { command: other });
    await expect.poll(() => codex.held.waits(CHANGE_SAID_MS)).toBe(true);
    codex.changes("/bots/ana/notes.md", "call-2");
    await answer("accept");
    expect(await said).toBe("allow");
    expect(requests()).toMatchObject([here]);
  });

  it("#5080: a change Codex names no file of is a no", async () => {
    const { codex, requests } = await started(theirs);
    codex.changes("/bots/ana/a.txt");
    codex.say("item/completed", { item: { type: "fileChange", id: "call-1", changes: [] } });
    const said = codex.question("apply_patch", { command: patch("a.txt") });
    const passing = setInterval(() => codex.held.pass(CHANGE_SAID_MS), 5);
    expect(await said).toBe("deny");
    clearInterval(passing);
    expect(requests()).toEqual([]);
  });

  it("#5080: what it can't ask about is a no, and so is a question left when the run ends", async () => {
    const { codex, requests } = await started(theirs);
    expect(await codex.question("something_new", {})).toBe("deny");
    expect(await codex.question("apply_patch", { command: "nothing" })).toBe("deny");
    expect(requests()).toEqual([]);
    const said = codex.question("mcp__shelf__say", {});
    await expect.poll(requests).toHaveLength(1);
    codex.say("turn/completed", { turn: { id: "turn", status: "completed" } });
    expect(await said).toBe("deny");
  });

  it("#5080: a tool the person has just said yes to isn't asked about twice", async () => {
    const { codex, requests, answer } = await started(theirs);
    const said = codex.tool("mcp__rack__say", { n: 1 });
    await answer("accept");
    await said;
    expect(await codex.question("mcp__rack__say", { n: 1 })).toBe("allow");
    expect(requests()).toHaveLength(1);
  });
});

describe("a setting changed since Codex was last started to ask", () => {
  /** A bot that asks had a chat with `person`'s settings, which has ended. */
  const chatted = async (person: Person) => {
    const { codex, session } = await started(person);
    await session.close();
    return codex;
  };
  const chat = async (codex: FakeCodex) => {
    const session = await codex.open();
    await session.startTurn({ turnId: "turn-9", text: "Go", files: [] });
    await session.close();
  };

  it("#5080: a tool server taken out: the next chat goes, and the one after goes at once", async () => {
    const codex = await chatted(shelf());
    codex.person = {};
    await chat(codex);
    expect(setting(codex.launches.at(-1)!, "mcp_servers")).toBeUndefined();
    expect(sentTo(codex, "turn/start")).toHaveLength(2);
    const before = codex.launches.length;
    await chat(codex);
    expect(codex.launches).toHaveLength(before + 1);
  });

  it("#5080: a tool server switched off: the next chat goes at once", async () => {
    const codex = await chatted(shelf());
    const before = codex.launches.length;
    codex.person = shelf({ ...SHELF, enabled: false });
    await chat(codex);
    expect(codex.launches).toHaveLength(before + 1);
  });

  it("#5080: another version of Codex: the next chat goes, with our hooks as that one has them", async () => {
    const codex = await chatted({ ...shelf(), version: "0.173.0" });
    codex.person = { ...shelf(), prints: "-two" };
    await chat(codex);
    expect(setting(codex.launches.at(-1)!, "hooks.state")).toContain("-two");
    expect(sentTo(codex, "turn/start")).toHaveLength(2);
  });

  it("#5080: a Codex that ends whatever it is started with is started once more, and that is told", async () => {
    const codex = await chatted(shelf());
    const before = codex.launches.length;
    codex.person = { ...shelf(), ends: true };
    await expect(codex.open()).rejects.toThrow("the Codex process ended");
    expect(codex.launches).toHaveLength(before + 2);
    await expect(codex.open()).rejects.toThrow("the Codex process ended");
    expect(codex.launches).toHaveLength(before + 3);
  });

  it("#5080: a Codex that ends on what it has just asked for isn't started once more", async () => {
    const codex = new FakeCodex({ ends: "with ours" });
    for (const launches of [2, 4]) {
      await expect(codex.open()).rejects.toThrow("the Codex process ended");
      expect(codex.launches).toHaveLength(launches);
    }
  });

  it("#5080: a Stop while Codex starts once more leaves none running", async () => {
    const codex = await chatted(shelf());
    const [before, stops] = [codex.launches.length, codex.stops];
    codex.person = { silentAfter: before + 1 };
    const stop = new AbortController();
    const opening = codex.open({ signal: stop.signal });
    await expect.poll(() => codex.launches.length).toBe(before + 2);
    stop.abort();
    await expect(opening).rejects.toThrow();
    // The first ended by itself.
    expect(codex.stops).toBe(stops + 1);
    expect(codex.launches).toHaveLength(before + 2);
  });
});

describe("a setting changed while a chat is open", () => {
  it("#5080: a tool server taken out: the next message goes, in the same conversation", async () => {
    const { codex, next } = await started(shelf());
    codex.person = {};
    await next();
    expect(setting(codex.launches.at(-1)!, "mcp_servers")).toBeUndefined();
    expect(sentTo(codex, "thread/resume").at(-1)).toMatchObject({ params: { threadId: "thread" } });
    expect(sentTo(codex, "turn/start")).toHaveLength(2);
    expect(codex.events.of("session").map(({ status }) => status)).not.toContain("closed");
  });

  it.each<[string, Person]>([
    ["a tool that runs without a question", shelf()],
    ["a hook that answers Codex's questions", { hooks: [THEIR_ANSWER] }],
    ["a hook before a command", { hooks: [THEIR_HOOK] }],
  ])("#5080: %s: the next message goes to a Codex started for it", async (_what, person) => {
    const { codex, next } = await started();
    const before = codex.launches.length;
    codex.person = person;
    await next();
    expect(codex.launches.length).toBeGreaterThan(before);
    expect(codex.stops).toBe(codex.launches.length - 1);
    expect(sentTo(codex, "thread/resume").at(-1)).toMatchObject({ params: { threadId: "thread" } });
    const turns = codex.sent.map(({ method }) => method);
    expect(turns.lastIndexOf("turn/start")).toBeGreaterThan(turns.lastIndexOf("thread/resume"));
    expect(codex.events.of("session").map(({ status }) => status)).not.toContain("closed");
    // It is the same chat, so its next question reaches the person.
    codex.runs(marked("ls", MARK)!);
    expect(codex.events.of("work_item").at(-1)).toMatchObject({ turnId: "turn-2" });
  });

  it("#5080: with nothing changed the same Codex goes on", async () => {
    const { codex, next } = await started(shelf());
    const before = codex.launches.length;
    await next();
    expect(codex.launches).toHaveLength(before);
    expect(sentTo(codex, "turn/start")).toHaveLength(2);
  });

  it("#5080: a chat no message was given yet begins anew", async () => {
    const codex = new FakeCodex();
    const session = await codex.open();
    onTestFinished(() => session.close());
    codex.person = shelf();
    await session.startTurn({ turnId: "turn-1", text: "Go", files: [] });
    expect(sentTo(codex, "thread/resume")).toEqual([]);
    expect(sentTo(codex, "thread/start")).toHaveLength(2);
  });

  it("#5080: nothing is sent when Codex can't be set to ask any more", async () => {
    const { codex, next } = await started();
    codex.person = { administrator: { mcp_servers: { shelf: SHELF } } };
    await expect(next()).rejects.toMatchObject({ why: "rulesOverruled" });
    expect(sentTo(codex, "turn/start")).toHaveLength(1);
    expect(codex.events.of("session").at(-1)).toMatchObject({ status: "closed" });
    expect(codex.stops).toBe(codex.launches.length);
  });

  it("#5080: a Stop while the settings are read sends nothing", async () => {
    const codex = new FakeCodex();
    const session = await codex.open();
    onTestFinished(() => session.close());
    codex.person = shelf();
    const start = session.startTurn({ turnId: "turn-1", text: "Go", files: [] });
    await session.interruptTurn();
    await start;
    expect(await codex.events.until(ended)).toMatchObject({ outcome: "stopped" });
    expect(sentTo(codex, "turn/start")).toEqual([]);
  });

  it("#6112: after a stopped message, the next goes to a Codex started anew for a changed setting", async () => {
    // The engine's Stop of a message ends the signal its session was opened with as well.
    const opening = new AbortController();
    const { codex, session, next } = await started({}, { signal: opening.signal });
    opening.abort();
    await session.interruptTurn();
    const before = codex.launches.length;
    codex.person = shelf();
    await next();
    expect(codex.launches.length).toBeGreaterThan(before);
    expect(sentTo(codex, "turn/start")).toHaveLength(2);
    expect(codex.events.of("session").map(({ status }) => status)).not.toContain("closed");
  });

  it("#6112: a Stop while Codex starts anew ends that message alone, and the next goes", async () => {
    const { codex, session, next } = await started();
    const before = codex.launches.length;
    codex.person = { ...shelf(), silentAfter: before };
    const going = next();
    await expect.poll(() => codex.launches.length).toBe(before + 1);
    await session.interruptTurn();
    await going;
    expect(codex.events.of("turn_ended").at(-1)).toMatchObject({
      turnId: "turn-2",
      outcome: "stopped",
    });
    expect(codex.stops).toBe(codex.launches.length);
    codex.person = shelf();
    await session.startTurn({ turnId: "turn-3", text: "Again", files: [] });
    expect(sentTo(codex, "turn/start")).toHaveLength(2);
    expect(codex.events.of("session").map(({ status }) => status)).not.toContain("closed");
  });

  it("#6335: a Stop while Codex never says its settings ends the turn at once, and the next goes to another", async () => {
    const { codex, session } = await started();
    codex.say("turn/completed", { turn: { id: "turn", status: "completed" } });
    await codex.events.until(ended);
    const launched = codex.launches.length;
    codex.person = { silentAfter: 0 };
    const going = session.startTurn({ turnId: "turn-2", text: "And now", files: [] });
    await session.interruptTurn();
    await going;
    expect(codex.events.of("turn_ended").at(-1)).toMatchObject({
      turnId: "turn-2",
      outcome: "stopped",
    });
    expect(sentTo(codex, "turn/start")).toHaveLength(1);
    codex.person = {};
    await session.startTurn({ turnId: "turn-3", text: "Again", files: [] });
    expect(codex.launches).toHaveLength(launched + 1);
    expect(sentTo(codex, "turn/start")).toHaveLength(2);
  });

  it("#6335: after a Stop while the settings are read, the next message goes to a Codex started anew for them", async () => {
    // As the engine has it: that Stop ends the signal the session was opened with as well.
    const opening = new AbortController();
    const codex = new FakeCodex();
    const session = await codex.open({ signal: opening.signal });
    onTestFinished(() => session.close());
    const launched = codex.launches.length;
    codex.person = shelf();
    const going = session.startTurn({ turnId: "turn-1", text: "Go", files: [] });
    opening.abort();
    await session.interruptTurn();
    await going;
    expect(codex.launches).toHaveLength(launched);
    // Codex answers after the Stop.
    await new Promise((resolve) => setImmediate(resolve));
    await session.startTurn({ turnId: "turn-2", text: "Again", files: [] });
    expect(codex.launches.length).toBeGreaterThan(launched);
    expect(sentTo(codex, "turn/start")).toHaveLength(1);
    expect(codex.events.of("session").map(({ status }) => status)).not.toContain("closed");
  });

  it("#6335: a Stop while the Codex before is still ending ends that message alone at once, and the next goes", async () => {
    const { codex, session, next } = await started();
    const launched = codex.launches.length;
    codex.person = { ...shelf(), endsSlowly: true };
    const going = next();
    await expect.poll(() => codex.stops).toBe(launched);
    await session.interruptTurn();
    await going;
    expect(codex.events.of("turn_ended").at(-1)).toMatchObject({
      turnId: "turn-2",
      outcome: "stopped",
    });
    expect(codex.launches).toHaveLength(launched);
    codex.end();
    codex.person = shelf();
    await session.startTurn({ turnId: "turn-3", text: "Again", files: [] });
    expect(sentTo(codex, "turn/start")).toHaveLength(2);
    expect(codex.events.of("session").map(({ status }) => status)).not.toContain("closed");
  });

  it("#5080: a chat closed while Codex starts anew leaves none running", async () => {
    const { codex, session, next } = await started();
    const before = codex.launches.length;
    codex.person = { ...shelf(), silentAfter: before };
    const going = next();
    await expect.poll(() => codex.launches.length).toBe(before + 1);
    await session.close();
    await expect(going).rejects.toThrow();
    expect(codex.stops).toBe(codex.launches.length);
  });
});
