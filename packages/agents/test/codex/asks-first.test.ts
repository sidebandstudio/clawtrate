import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { describe, expect, it, onTestFinished } from "vitest";
import {
  FIRST_PLAN,
  holdsAsking,
  type ListedHook,
  nextPlan,
  samePlan,
} from "../../src/codex/ask-plan.ts";
import {
  type Mark,
  markFor,
  marked,
  newMarkWord,
  shellLine,
  shellWords,
  unmarked,
  unmarkedSaying,
} from "../../src/codex/command-mark.ts";
import {
  HOOK_SERVER_NAME,
  HOOK_SERVER_TOKEN_VARIABLE,
  listenForHooks,
} from "../../src/codex/hook-server.ts";
import { Asking, HOOKS_SAID_MS } from "../../src/codex/asking.ts";
import { workItem } from "../../src/codex/items.ts";
import { NOT_ASKED } from "../../src/codex/session.ts";
import { GONE, KEPT, otherFolder } from "../other-folder.ts";
import { FakeCodex, setting, THEIR_ANSWER, THEIR_HOOK } from "./asking-codex.ts";
import { ended, heldClock, MARK_WORD, OUR_CHECK, OUR_HOOK } from "./replay.ts";

const mark = markFor(MARK_WORD, "darwin", { SHELL: "/bin/zsh" });
const windows = markFor(MARK_WORD, "win32", {});
const PART = `true || yes ${MARK_WORD} || column ${MARK_WORD}`;

/** Lines Codex takes apart itself, command by command. */
const PLAIN = [
  "ls",
  "git status",
  "cat notes.md",
  "cd sub && cat notes.md",
  "ls && pwd; echo 'hi there' | wc -l",
  'git commit -m "line1\nline2"',
  `echo "/usr"'/'"local"/bin`,
  'rg -g"*.py" pattern',
  String.raw`echo "\n"`,
  `echo "~HOME" 'HEAD~1' "HEAD^" 'foo#bar' "=sh"`,
  "echo 123 456",
  "touch a\ntouch b",
  "npm run build --mode=dev",
  "ls;",
  "touch résumé.txt",
  "7z x a.7z",
];
/** Lines it can't. */
const WHOLE = [
  "touch made 2>&1",
  "echo hi > out.txt",
  "echo $HOME",
  'echo "hi $USER"',
  "echo $(pwd)",
  "echo `pwd`",
  "(ls)",
  "FOO=bar ls",
  "sleep 1 &",
  "sleep 1 & wait",
  "find . -name *.ts",
  "echo HEAD~1",
  "echo =sh",
  String.raw`find . -de\lete`,
  String.raw`echo "\$HOME"`,
  "for f in a b; do echo $f; done",
  "if true; then echo a; fi",
  "! true",
  "ls # all of it",
  "# nothing",
  "cat <<'EOF'\nit's here\nEOF",
  "cat <<EOF\none\nEOF\necho two",
  "'ls' -l",
  "export A=1",
  "ls &&",
];

const named = (script: string) => shellLine(["/bin/zsh", "-lc", script]);

describe("the part a command of a bot that asks carries", () => {
  it.each(PLAIN)("#5080: a line of plain commands keeps them, after the part: %j", (line) => {
    expect(marked(line, mark)).toBe(`${PART}; ${line}`);
  });

  it.each(WHOLE)("#5080: any other line is one piece after the part: %j", (line) => {
    const whole = `${PART} || /bin/zsh -lc :; eval '${line.replaceAll("'", `'"'"'`)}'`;
    expect(marked(line, mark)).toBe(whole);
    // The shell splits it back into the line itself.
    expect(shellWords(whole.slice(whole.indexOf("; eval ") + 2))).toEqual(["eval", line]);
  });

  it.each([...PLAIN, ...WHOLE])("#5080: a line is shown as Codex names it without: %j", (line) => {
    const script = marked(line, mark) as string;
    expect(unmarked(named(script), mark)).toBe(named(line));
    expect(unmarked(script, mark)).toBe(line);
    // One the bot itself wrote stays as it is.
    expect(unmarked(named(line), mark)).toBe(named(line));
    for (const rest of [
      "requires approval by policy",
      "requires human approval: Ask Ana first",
      "rejected: policy forbids commands starting with `rm`",
    ])
      expect(unmarkedSaying(`\`${named(script)}\` ${rest}`, mark)).toBe(
        `\`${named(line)}\` ${rest}`,
      );
  });

  it("#5080: what Codex says of a command is left out where the part can't be told from it", () => {
    expect(unmarkedSaying("Makes a `file`.", mark)).toBe("Makes a `file`.");
    expect(unmarkedSaying(`It ran ${MARK_WORD}`, mark)).toBeUndefined();
  });

  it("#5080: the word is another at each start, and in every command of the part that could run", () => {
    const words = new Set(Array.from({ length: 50 }, newMarkWord));
    expect(words.size).toBe(50);
    for (const word of words) expect(word).toMatch(/^clawtrate-[0-9a-f]{8}$/u);
    const commands = PART.split(" || ");
    expect(commands.shift()).toBe("true");
    for (const command of commands) expect(command.split(" ").slice(1)).toEqual([MARK_WORD]);
  });

  it.each([
    "apply_patch <<'EOF'\n*** Begin Patch\n*** End Patch\nEOF",
    "cd sub && applypatch <<EOF\n*** Begin Patch\n*** End Patch\nEOF\n",
  ])("#5080: a patch written as a command stays as it is: %j", (line) => {
    expect(marked(line, mark)).toBeUndefined();
  });

  it.each([
    "apply_patch <<'EOF'\n*** Begin Patch\nEOF\ntouch made\nEOF",
    "apply_patch <<'EOF'\n*** End Patch\nEOF\ntouch made",
    "apply_patch <<'EOF' && touch made\n*** End Patch\nEOF",
    "cd a && cd b && apply_patch <<'EOF'\n*** End Patch\nEOF",
    "cd $(touch made) && apply_patch <<'EOF'\n*** End Patch\nEOF",
  ])("#5080: a line that does more than one patch is no patch: %j", (line) => {
    expect(marked(line, mark)).toContain(MARK_WORD);
  });

  it("#5080: PowerShell gets its own part, and a line it can't have is asked about whole", () => {
    const part = `Out-Null -InputObject ${MARK_WORD}; `;
    for (const line of [String.raw`Get-Content .\notes.md`, "git status; ls", "npm run a --b=c"]) {
      expect(marked(line, windows)).toBe(part + line);
      const command = shellLine(["powershell.exe", "-NoProfile", "-Command", part + line]);
      const shown = shellLine(["powershell.exe", "-NoProfile", "-Command", line]);
      expect(unmarked(command, windows)).toBe(shown);
    }
    for (const line of ["$x = 1", "ls > a.txt", "foreach ($a in 1) { $a }", "echo (pwd)"])
      expect(marked(line, windows)).toBe("whole");
  });

  it("#5080: a shell named in the environment is only taken as a plain path", () => {
    const program = (SHELL?: string) =>
      markFor(MARK_WORD, "linux", SHELL === undefined ? {} : { SHELL }).program;
    expect(program("/usr/bin/fish")).toBe("/usr/bin/fish");
    expect(program()).toBe("/bin/sh");
    expect(program("/bin/zsh; touch made")).toBe("/bin/sh");
  });

  it.each([
    ["", "''"],
    ["a b", "'a b'"],
    ["it's", `"it's"`],
    ["foo'bar$", `"foo'bar"'$'`],
    ["^a", "'^a'"],
    ["a^b", "a'^b'"],
    [String.raw`a\b`, String.raw`"a\\b"`],
    ["é", "'é'"],
    ["a=b", "'a=b'"],
  ])("#5080: words are joined as Codex joins them: %j", (word, quoted) => {
    expect(shellLine([word])).toBe(quoted);
    expect(shellWords(quoted)).toEqual([word]);
  });

  const shells = ["/bin/sh", "/bin/bash", "/bin/zsh"].filter((shell) => existsSync(shell));
  const run = (shell: string, script: string, input?: string) => {
    const { status, stdout } = spawnSync(shell, ["-c", script], {
      ...{ encoding: "utf8", timeout: 20_000, env: { PATH: "/usr/bin:/bin" } },
      ...(input !== undefined && { input }),
    });
    return { status, stdout };
  };
  it.each(shells)("#5080: %s says and ends with the same as without the part", (shell) => {
    const its: Mark = { ...mark, program: shell };
    const lines: [string, string?][] = [
      ["false"],
      ["exit 7"],
      ["echo a && echo b"],
      ["echo a; false"],
      ["printf 'b\\na\\n' | sort"],
      ["cat", "typed\n"],
      ["read line; echo got $line", "typed\n"],
      ["cat <<'EOF'\nit's here\nEOF"],
      ["echo a # why"],
      ["# nothing"],
      ["(sleep 0; echo late) & wait"],
      ["for f in a b; do echo $f; done"],
      ["echo one\necho two\nfalse"],
      ["false || echo $?"],
      ["sh -c 'exit 5'"],
    ];
    for (const [line, input] of lines) {
      const script = marked(line, its) as string;
      expect(script).toContain(MARK_WORD);
      expect({ line, ...run(shell, script, input) }).toEqual({ line, ...run(shell, line, input) });
    }
  });
});

describe("the server Codex's hooks are answered from", () => {
  const listen = async () => {
    const calls: string[] = [];
    const server = await listenForHooks((tool, input) => {
      if (tool !== "known") throw new Error("no such tool");
      calls.push(JSON.stringify(input));
      return Promise.resolve("said");
    });
    onTestFinished(() => server.close());
    const post = (method: string, headers: Record<string, string> = {}, params = {}) =>
      fetch(server.url, {
        method: "POST",
        headers: { authorization: `Bearer ${server.token}`, ...headers },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      });
    return { server, calls, post };
  };

  it("#5080: it offers no tool, and answers only a call with its token", async () => {
    const { calls, post, server } = await listen();
    const list = (await (await post("tools/list")).json()) as { result: unknown };
    expect(list.result).toEqual({ tools: [] });
    const call = { name: "known", arguments: { a: 1 } };
    expect((await post("tools/call", { authorization: "Bearer other" }, call)).status).toBe(401);
    expect((await post("tools/call", { origin: "http://page.test" }, call)).status).toBe(403);
    expect((await fetch(server.url)).status).toBe(401);
    expect(calls).toEqual([]);
    expect(await (await post("tools/call", {}, call)).text()).toContain('"text":"said"');
    expect(calls).toEqual(['{"a":1}']);
  });

  it("#5080: a call it can't answer fails, and none is answered once it is closed", async () => {
    const { post, server } = await listen();
    const failed = await (await post("tools/call", {}, { name: "other" })).text();
    expect(failed).toContain('"isError":true');
    server.close();
    await expect(post("tools/call", {}, { name: "known" })).rejects.toThrow();
  });
});

describe("what Codex is started with to ask", () => {
  const ours = OUR_HOOK as ListedHook;
  const check = OUR_CHECK as ListedHook;
  const theirs = THEIR_HOOK as ListedHook;
  const settings = (config: unknown, type = "user") => ({ layers: [{ name: { type }, config }] });

  it("#5080: our hook is trusted by the fingerprint Codex gives it, and then nothing changes", () => {
    const untrusted = { ...ours, trustStatus: "untrusted" };
    const plan = nextPlan(FIRST_PLAN, {}, [untrusted]);
    expect(plan.trusted).toEqual({ [ours.key]: ours.currentHash });
    expect(holdsAsking(plan, [untrusted, check])).toBe(false);
    expect(samePlan(nextPlan(plan, {}, [ours]), plan)).toBe(true);
    expect(holdsAsking(plan, [ours, check])).toBe(true);
    // A Codex whose fingerprint is another gets that one.
    const changed = { ...ours, trustStatus: "modified", currentHash: "sha256:other" };
    expect(nextPlan(plan, {}, [changed]).trusted).toEqual({ [ours.key]: "sha256:other" });
  });

  it("#5080: a hook of theirs is waited for only when it runs before a tool", () => {
    const traces = (hook: Partial<ListedHook>) =>
      nextPlan(FIRST_PLAN, {}, [ours, { ...theirs, ...hook }]).traces;
    expect(traces({})).toBe(true);
    expect(traces({ trustStatus: "managed", isManaged: true })).toBe(true);
    expect(traces({ eventName: "postToolUse" })).toBe(false);
    expect(traces({ enabled: false })).toBe(false);
    expect(traces({ trustStatus: "untrusted" })).toBe(false);
    expect(traces({ async: true })).toBe(false);
  });

  it("#5080: with their hooks off, ours is on and each of theirs stays off, an administrator's not", () => {
    const managed = { ...theirs, key: "managed", isManaged: true, trustStatus: "managed" };
    const off = settings({ features: { hooks: false } });
    const plan = nextPlan(FIRST_PLAN, off, [ours, theirs, managed]);
    expect(plan).toMatchObject({ features: { hooks: true }, off: [theirs.key] });
    // What this start itself was given says nothing of theirs.
    const flags = settings({ features: { hooks: false } }, "sessionFlags");
    expect(nextPlan(FIRST_PLAN, flags, [ours]).features).toEqual({});
  });

  it("#5080: a way that weighs each program by itself is off", () => {
    const plan = nextPlan(FIRST_PLAN, settings({ features: { shell_zsh_fork: true } }), [ours]);
    expect(plan.features).toEqual({ shell_zsh_fork: false });
  });
});

describe("a bot that asks before changes, on Codex", () => {
  const started = async (person = {}) => {
    const codex = new FakeCodex(person);
    const session = await codex.open();
    onTestFinished(() => session.close());
    await session.startTurn({ turnId: "turn-1", text: "Go", files: [] });
    return { codex, session };
  };

  it("#5080: it starts Codex again with our hook's fingerprint, once for each Codex", async () => {
    const codex = new FakeCodex();
    const session = await codex.open();
    const [first, second] = codex.launches;
    expect(codex.launches).toHaveLength(2);
    expect(setting(first!, "hooks.state")).toBeUndefined();
    expect(setting(second!, "hooks.state")).toContain(OUR_HOOK.currentHash);
    expect(setting(second!, "hooks.PreToolUse")).toContain('"onFailure"="block"');
    // The token is nowhere in the arguments, and the bot's commands don't get it.
    expect(second!.args.join(" ")).not.toContain(second!.env[HOOK_SERVER_TOKEN_VARIABLE]);
    expect(setting(second!, `shell_environment_policy.set.${HOOK_SERVER_TOKEN_VARIABLE}`)).toBe(
      '""',
    );
    await session.close();
    await (await codex.open()).close();
    expect(codex.launches).toHaveLength(3);
  });

  it.each([
    ["0.172.4", "older", { name: "CantAskEveryTimeError" }],
    ["0.173.0-alpha.2", "before the first", { name: "CantAskEveryTimeError" }],
    ["dev", "without a version", { needs: "version" }],
  ])("#5080: it isn't opened on Codex %s, %s", async (version, _what, why) => {
    const codex = new FakeCodex({ version });
    await expect(codex.open()).rejects.toMatchObject(why);
    expect(codex.stops).toBe(codex.launches.length);
    // One with full access is, with nothing of ours.
    const session = await codex.open({ permissionMode: "full-access" });
    const { args, env } = codex.launches.at(-1)!;
    expect(args.join(" ")).not.toMatch(/hooks|clawtrate_asks/u);
    expect(Object.keys(env)).not.toContain(HOOK_SERVER_TOKEN_VARIABLE);
    await session.close();
  });

  it("#5080: it opens on Codex 0.173.0", async () => {
    await (await new FakeCodex({ version: "0.173.0" }).open()).close();
  });

  it("#5080: it isn't opened when Codex doesn't take our hook", async () => {
    const codex = new FakeCodex({ refusesOurs: true });
    await expect(codex.open()).rejects.toMatchObject({ why: "rulesNotTaken" });
    expect(codex.stops).toBe(codex.launches.length);
  });

  it("#5080: it opens with our hook where their settings have hooks off, theirs left off", async () => {
    const settings = { features: { hooks: false } };
    const { codex } = await started({ settings, hooks: [THEIR_HOOK] });
    const launch = codex.launches.at(-1)!;
    expect(setting(launch, "features.hooks")).toBe("true");
    expect(setting(launch, "hooks.state")).toContain(`${JSON.stringify(THEIR_HOOK.key)}={`);
    expect(launch.traces).toBeUndefined();
  });

  it("#5080: it isn't opened where Codex runs a hook of theirs they switched off", async () => {
    const settings = { features: { hooks: false } };
    const codex = new FakeCodex({ settings, hooks: [THEIR_HOOK], keepsTheirs: true });
    await expect(codex.open()).rejects.toMatchObject({ why: "rulesNotTaken" });
    expect(codex.sent.filter(({ method }) => method === "thread/start")).toEqual([]);
    expect(codex.stops).toBe(codex.launches.length);
  });

  it("#5080: a line asked about whole can end after its turn", async () => {
    const asking = await Asking.start(FIRST_PLAN, windows, heldClock().clock);
    onTestFinished(() => asking.close());
    asking.ask = () => Promise.resolve({ yes: true });
    const line = "ls > a.txt";
    const input = { call: "call-1", turn: "turn", cwd: "/bots/ana", command: line };
    const response = await fetch(asking.url, {
      method: "POST",
      headers: { authorization: `Bearer ${asking.token}` },
      body: JSON.stringify({
        ...{ jsonrpc: "2.0", id: 1, method: "tools/call" },
        params: { name: "hold_command", arguments: input },
      }),
    });
    await response.text();
    asking.turnEnded();
    const item = (id: string) => ({ item: { type: "commandExecution", id, command: line } });
    expect(asking.read("item/completed", item("call-1")).passed).toBe(true);
    expect(asking.read("item/completed", item("call-2")).passed).toBe(false);
    // Its yes was for that turn.
    const question = { itemId: "call-1", command: line };
    const method = "item/commandExecution/requestApproval";
    expect(asking.alreadyAllowed(method, question)).toBeUndefined();
  });

  it("#5080: a command is shown and asked about as the bot wrote it", async () => {
    const { codex, session } = await started();
    const script = await codex.command("touch made");
    expect(script).toBe(`${PART}; touch made`);
    codex.runs(script!);
    const command = shellLine(["/bin/zsh", "-lc", "touch made"]);
    const [item] = codex.events.of("work_item");
    expect(item).toMatchObject({ title: command, input: { command } });
    codex.say(
      "item/commandExecution/requestApproval",
      { itemId: "call-1", command: shellLine(["/bin/zsh", "-lc", script!]), cwd: "/bots/ana" },
      41,
    );
    const [request] = codex.events.of("request");
    expect(request).toMatchObject({
      prompt: command,
      action: { kind: "command", command, exact: true },
    });
    await session.respond({ requestId: request!.id, answer: { optionId: "accept" } });
    expect(codex.answers.get(41)).toEqual({ decision: "accept" });
    expect(JSON.stringify(codex.events.list)).not.toContain("clawtrate-");
  });

  it("#5080: why Codex asks about a command, or didn't run it, is said of the one the bot wrote", async () => {
    const { codex, session } = await started({ hooks: [THEIR_ANSWER] });
    const script = (await codex.command("touch 'made'"))!;
    const command = shellLine(["/bin/zsh", "-lc", script]);
    const own = shellLine(["/bin/zsh", "-lc", "touch 'made'"]);
    const reason = `\`${command}\` requires approval by policy`;
    const shown = { action: { reason: `\`${own}\` requires approval by policy` } };
    const about = { itemId: "call-1", command, cwd: "/bots/ana", reason };
    codex.say("item/commandExecution/requestApproval", about, 41);
    expect(codex.events.of("request").at(-1)).toMatchObject(shown);
    const said = codex.question("Bash", { command: script, description: reason });
    await expect.poll(() => codex.events.of("request")).toHaveLength(2);
    const request = codex.events.of("request").at(-1)!;
    expect(request).toMatchObject(shown);
    await session.respond({ requestId: request.id, answer: { optionId: "decline" } });
    expect(await said).toBe("deny");
    codex.runs(script);
    const item = { type: "commandExecution", id: "call-1", command, cwd: "/bots/ana" };
    const aggregatedOutput = `\`${command}\` rejected: blocked by policy`;
    codex.say("item/completed", {
      item: { ...item, commandActions: [], status: "declined", aggregatedOutput },
    });
    expect(JSON.stringify(codex.events.list)).not.toContain("clawtrate-");
  });

  it("#5080: what Codex reads out of a command stays in its row", () => {
    const actions = [{ type: "read" as const, command: "cat a", name: "a", path: "a" }];
    const item = {
      ...{ type: "commandExecution" as const, id: "1", command: "cat a", cwd: "/bots/ana" },
      ...{
        pluginId: null,
        scriptPath: null,
        processId: null,
        source: "agent" as const,
        status: "completed" as const,
      },
      ...{ commandActions: actions, aggregatedOutput: "", exitCode: 0, durationMs: 1 },
    };
    expect(workItem(item, true)).toMatchObject({ reads: ["/bots/ana/a"], onlyReads: true });
  });

  it("#5080: a command that didn't come through our hook ends the run", async () => {
    const { codex } = await started();
    codex.runs("touch made");
    expect(await codex.events.until(ended)).toMatchObject({
      outcome: "failed",
      failure: { kind: "other", notChecked: true, message: NOT_ASKED },
    });
    expect(codex.stops).toBe(codex.launches.length);
  });

  it("#5080: so does one a helper of the bot's runs", async () => {
    const { codex } = await started();
    codex.say("item/started", {
      threadId: "helper",
      item: { type: "commandExecution", id: "x", command: "touch made" },
    });
    expect(await codex.events.until(ended)).toMatchObject({ failure: { message: NOT_ASKED } });
  });

  it("#5080: our hook's server not starting ends the run, and its name is never said", async () => {
    const { codex } = await started();
    const status = (status: string) =>
      codex.say("mcpServer/startupStatus/updated", { name: HOOK_SERVER_NAME, status });
    status("starting");
    status("ready");
    expect(codex.events.of("notice")).toEqual([]);
    status("failed");
    expect(await codex.events.until(ended)).toMatchObject({ failure: { rulesLeft: true } });
    expect(JSON.stringify(codex.events.list)).not.toContain(HOOK_SERVER_NAME);
  });

  it("#5080: a hook of theirs ends before ours answers", async () => {
    const { codex } = await started({ hooks: [THEIR_HOOK] });
    const launch = codex.launches.at(-1)!;
    expect(launch.traces).toBe(true);
    expect(launch.env.RUST_LOG).toContain("command_runner=trace");
    expect(setting(launch, "shell_environment_policy.set.RUST_LOG")).toBe('""');
    let answered: string | undefined;
    const answer = codex.command("touch made").then((line) => (answered = line));
    codex.hooksStart("call-1");
    await expect.poll(() => (codex.held.pass(HOOKS_SAID_MS), answered)).toBeUndefined();
    codex.theirHookEnded();
    await expect.poll(() => (codex.held.pass(HOOKS_SAID_MS), answered)).toContain(MARK_WORD);
    await answer;
  });

  it("#5080: theirs taking too long is a no", async () => {
    const { codex } = await started({ hooks: [THEIR_HOOK] });
    const answer = codex.command("touch made");
    codex.hooksStart("call-1");
    const passing = setInterval(() => codex.held.passAll(), 5);
    expect(await answer).toBeUndefined();
    clearInterval(passing);
  });
});

it.each([
  ["with full access", "full-access", false],
  ["asking before changes", "ask", true],
] as const)(
  "#6589: Codex holds a command that deletes another folder until the person answers: %s",
  async (_, permissionMode, holds) => {
    const { command, deletes, there } = otherFolder();
    const codex = new FakeCodex();
    // It can't be made to ask about commands alone.
    await expect(codex.open({ permissionMode, askFirst: ["shell"] })).rejects.toMatchObject({
      name: "RulesNotHeldError",
    });
    const session = await codex.open({ permissionMode });
    onTestFinished(() => session.close());
    await session.startTurn({ turnId: "turn-1", text: "Go", files: [] });
    const { args } = codex.launches.at(-1)!;
    const { params } = codex.sent.findLast(({ method }) => method === "turn/start")!;
    const asksHere = params!.approvalPolicy !== "never" || /hooks/u.test(args.join(" "));
    expect(asksHere).toBe(holds);
    if (!asksHere) {
      expect(params).toMatchObject({ sandboxPolicy: { type: "dangerFullAccess" } });
      codex.runs(command);
      deletes();
      expect([codex.events.of("request"), there()]).toEqual([[], GONE]);
      return;
    }
    const script = (await codex.command(command))!;
    codex.runs(script);
    codex.say(
      "item/commandExecution/requestApproval",
      { itemId: "call-1", command: shellLine(["/bin/zsh", "-lc", script]), cwd: "/bots/ana" },
      41,
    );
    const [request] = codex.events.of("request");
    expect(request).toMatchObject({ kind: "approval", status: "open" });
    expect(request!.prompt).toContain(command);
    expect([codex.answers.has(41), there()]).toEqual([false, KEPT]);
    await session.respond({ requestId: request!.id, answer: { optionId: "decline" } });
    const { decision } = codex.answers.get(41) as { decision: string };
    if (decision !== "decline") deletes();
    expect([decision, there()]).toEqual(["decline", KEPT]);
  },
);
