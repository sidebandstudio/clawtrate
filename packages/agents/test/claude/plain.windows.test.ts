// The bot's folder as Ask before changes takes it (`src/claude/plain.ts`), and what a session on
// Claude Code does by it: where links lead, how a folder is spelled and where the person's home
// begins. No test here starts Claude Code: the session's query is a stand-in. How much one look
// takes is in `plain-limits.test.ts`.
import { mkdirSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, dirname, join } from "node:path";
import type { CanUseTool, HookInput, Options } from "@anthropic-ai/claude-agent-sdk";
import { afterAll, describe, expect, it, onTestFinished, vi } from "vitest";
import { nothingAbove } from "../../../../test/own-folders.ts";
import { OWN_HOME, tempDir } from "../../../../test/temp-dir.ts";
import { givenRules, rulesTogether } from "../../src/claude/given.ts";
import {
  folderLook,
  folderSkillName,
  heldFolder,
  NOTHING_SET,
  settingsRefusalOf,
  settingsRefusalText,
  headerNamesOnly,
  isFolderSkill,
  unusedSkills,
} from "../../src/claude/plain.ts";
import {
  HELPER_ELSEWHERE,
  NOT_KEPT_TOOL,
  NOT_NOW,
  NOT_OWN_SKILL,
  NOT_THIS_RUN,
  SKILL_COMMAND_ASKS,
  WORKTREE_NEEDS_NEWER,
} from "../../src/claude/asks.ts";
import type { QueryLike } from "../../src/claude/launch.ts";
import { LOOK_MS, THEIR_HOOKS_WAIT_MS } from "../../src/claude/session.ts";
import type { Clock } from "../../src/clock.ts";
import { TOOL_CALL_LIMIT_MS } from "../../src/engine-tools.ts";
import {
  CantAskEveryTimeError,
  ClaudeAdapter,
  FolderSettingsError,
  type AgentEvent,
  type OpenSessionInput,
} from "../../src/index.ts";
import {
  ASKS_EVERY_TIME_FROM,
  ASKS_FIRST_FROM,
  asksEveryTimeOn,
  WORKTREES_FROM,
} from "../../src/claude/version.ts";
import { bot, claude, type Files, put, saysVersion } from "./harness.ts";

vi.mock("@anthropic-ai/claude-agent-sdk", () => ({
  query: () => {
    throw new Error("a test reached the Agent SDK's real query");
  },
}));

afterAll(() => claude.remove());

type Call = readonly [tool: string, input: Record<string, unknown>];
const skill = (header: string) => `---\nname: menus\n${header}---\n\nPlan a menu.\n`;
const SKILL = ".claude/skills/menus/SKILL.md";

describe("what a bot that asks first works with", () => {
  it.each<[string, Files]>([
    ["nothing of its own", {}],
    ["words for the bot", { ".claude/CLAUDE.md": "Be kind.", ".claude/AGENTS.md": "Be brief." }],
    [
      "a skill that only says what it is",
      { [SKILL]: skill("description: Plans.\nmetadata:\n  a: 1\n") },
    ],
    ["a skill with no header", { [SKILL]: "Plan a menu." }],
    [
      "rules for some of its files",
      { ".claude/rules/web/a.md": "---\npaths:\n  - 'src/**'\n---\nx" },
    ],
    [
      "what the program leaves there",
      { ".claude/scheduled_tasks.lock": "", ".claude/worktrees/a/x": "" },
    ],
    [
      "a project's own files",
      { "src/settings.json": "{}", "agents/a.md": "x", "plugins/b/c.js": "" },
    ],
    ["a repository", { ".git/HEAD": "ref: refs/heads/main\n" }],
  ])("#5080: is taken as it is, %#", async (_what, files) => {
    const { folder, env } = bot(files);
    expect(await folderLook(folder, env)).toBe("plain");
  });

  it.each<[string, Files]>([
    ["settings", { ".claude/settings.json": "{}" }],
    ["settings of this computer", { ".claude/settings.local.json": "{}" }],
    ["helpers", { ".claude/agents/a.md": "x" }],
    ["commands", { ".claude/commands/a.md": "x" }],
    ["workflows", { ".claude/workflows/a.js": "" }],
    ["plugins", { ".claude/plugins/a/b.json": "{}" }],
    ["a name that isn't known", { ".claude/new-thing": "" }],
    ["tool servers", { ".mcp.json": "{}" }],
    ["a checkout kept elsewhere", { ".git": "gitdir: ../other\n" }],
    ["a skill with a field that isn't on the list", { [SKILL]: skill("allowed-tools: Read\n") }],
    [
      "a skill that is a plugin",
      { [SKILL]: "x", ".claude/skills/menus/.claude-plugin/plugin.json": "{}" },
    ],
    ["rules with another field", { ".claude/rules/a.md": "---\npaths: a\nmodel: b\n---\nx" }],
  ])("#5080: has each step asked about, %#", async (_what, files) => {
    const { folder, env } = bot(files);
    expect(await folderLook(folder, env)).toBe("set-up");
  });

  it.each<[string, Files]>([
    ["with no text", { ".claude/skills/menus/notes.md": "x" }],
    ["with half a header", { [SKILL]: "---\nname: menus\nallow" }],
  ])("#5080: is looked at again while it is being written, %#", async (_, files) => {
    const { folder, env } = bot(files);
    expect(await folderLook(folder, env)).toBe("unfinished");
    put(folder, { ".claude/settings.json": "{}" });
    expect(await folderLook(folder, env)).toBe("set-up");
  });

  it("#5080: ends where the person's own begins", async () => {
    const { home, folder, env } = bot();
    put(home, { ".claude/settings.json": "{}", ".mcp.json": "{}" });
    expect(await folderLook(folder, env)).toBe("plain");
    put(join(home, "bots"), { ".claude/settings.json": "{}" });
    expect(await folderLook(folder, env)).toBe("set-up");
  });

  it("#5080: is where the call runs, too", async () => {
    const { folder, env } = bot({ "site/pages/a.md": "x", "site/.claude/settings.json": "{}" });
    expect(await folderLook(folder, env)).toBe("plain");
    expect(await folderLook(folder, env, join(folder, "site", "pages"))).toBe("set-up");
  });

  it("#2112: only a missing skill at its own Windows link counts as absent", async () => {
    const home = realpathSync.native(tempDir("plain-skills-"));
    const folder = join(home, "bot");
    const env = { HOME: home, USERPROFILE: home };
    const skills = join(folder, "skills");
    const link = join(folder, ".claude", "skills", "menus");
    mkdirSync(dirname(link), { recursive: true });
    mkdirSync(skills);
    const target = join(skills, "menus");
    symlinkSync(target, link, "junction");
    vi.stubGlobal("process", Object.create(process, { platform: { value: "win32" } }));
    onTestFinished(() => void vi.unstubAllGlobals());
    expect(await folderLook(folder, env)).toBe("plain");

    put(target, { "SKILL.md": skill("hooks: {}\n") });
    expect(await folderLook(folder, env)).toBe("set-up");
    rmSync(target, { recursive: true });
    const elsewhere = join(home, "elsewhere");
    mkdirSync(elsewhere);
    symlinkSync(join(elsewhere, "gone"), target, "junction");
    expect(await folderLook(folder, env)).toBe("set-up");
    rmSync(skills, { recursive: true, maxRetries: 8 });
    symlinkSync(elsewhere, skills, "junction");
    expect(await folderLook(folder, env)).toBe("set-up");
  });

  it("#2112: an archived skill stays absent through another spelling of the bots folder", async () => {
    const home = realpathSync.native(tempDir("plain-skills-"));
    const env = { HOME: home, USERPROFILE: home };
    const bots = join(home, "bots");
    const other = join(home, "other");
    const folder = join(bots, "bot");
    const alias = join(other, "bot");
    const link = join(folder, ".claude", "skills", "menus");
    mkdirSync(dirname(link), { recursive: true });
    mkdirSync(join(folder, "skills"));
    symlinkSync(bots, other, "junction");
    symlinkSync(join(alias, "skills", "menus"), link, "junction");
    vi.stubGlobal("process", Object.create(process, { platform: { value: "win32" } }));
    onTestFinished(() => void vi.unstubAllGlobals());
    expect(await folderLook(folder, env)).toBe("plain");
    expect(await folderLook(alias, env)).toBe("plain");
    rmSync(link);
    symlinkSync(join(home, "elsewhere", "skills", "menus"), link, "junction");
    mkdirSync(join(home, "elsewhere", "skills"), { recursive: true });
    expect(await folderLook(alias, env)).toBe("set-up");
  });

  it("#2112: broken links at other names or in a working folder still need a check", async () => {
    const home = realpathSync.native(tempDir("plain-skills-"));
    const folder = join(home, "bot");
    const env = { HOME: home, USERPROFILE: home };
    const cwd = join(folder, "project");
    const target = join(folder, "skills", "menus");
    mkdirSync(dirname(target), { recursive: true });
    vi.stubGlobal("process", Object.create(process, { platform: { value: "win32" } }));
    onTestFinished(() => void vi.unstubAllGlobals());
    for (const where of [cwd, folder]) {
      const name = where === cwd ? "menus" : "other";
      const link = join(where, ".claude", "skills", name);
      mkdirSync(dirname(link), { recursive: true });
      symlinkSync(target, link, "junction");
      expect(await folderLook(folder, env, where)).toBe("set-up");
    }
  });

  it("#5080: is what is there at the time", async () => {
    const { home, folder, env } = bot({ "skills/menus/SKILL.md": skill("") });
    const link = join(folder, ".claude", "skills", "menus");
    mkdirSync(dirname(link), { recursive: true });
    symlinkSync("../../skills/menus", link);
    expect(await folderLook(folder, env)).toBe("plain");
    // Its target changes, then the link itself, then the skill's text is a link.
    put(folder, { "skills/menus/SKILL.md": skill("hooks: {}\n") });
    expect(await folderLook(folder, env)).toBe("set-up");
    put(home, { "elsewhere/SKILL.md": skill("") });
    rmSync(link);
    symlinkSync(join(home, "elsewhere"), link);
    expect(await folderLook(folder, env)).toBe("set-up");
    rmSync(link);
    symlinkSync("../../nowhere", link);
    expect(await folderLook(folder, env)).toBe("set-up");
    rmSync(link);
    mkdirSync(link);
    symlinkSync(join(home, "elsewhere", "SKILL.md"), join(link, "SKILL.md"));
    expect(await folderLook(folder, env)).toBe("set-up");
    rmSync(join(folder, ".claude"), { recursive: true, maxRetries: 8 });
    put(home, { "own/CLAUDE.md": "x" });
    symlinkSync(join(home, "own"), join(folder, ".claude"));
    expect(await folderLook(folder, env)).toBe("set-up");
  });

  it.each([
    ["a quoted field", '"model": x\n'],
    ["a field in braces", "{ model: x }\n"],
    ["a first line that is set in", "  model: x\n"],
    ["a field after another line end", "name: a\u2028model: x\n"],
    ["a merged field", "<<: *a\n"],
    ["a question mark", "? model\n: x\n"],
    ["a line that ends otherwise", "name: a\rname: b\n"],
    ["another such line", "name: a\u0085\n"],
    ["a mark with more behind it", "--- x\nname: a\n"],
  ])("#5080: is taken as it is only when that is certain, %#", (_what, header) => {
    expect(headerNamesOnly(`---\n${header}---\nx`, new Set(["name"]))).toBe(false);
  });

  it("#5080: is read from its first line to its last", () => {
    expect(headerNamesOnly("---\nname: a\n", new Set(["name"]))).toBeUndefined();
    expect(headerNamesOnly("\n---\nname: a\n---\n", new Set(["name"]))).toBe(false);
    expect(headerNamesOnly("---\r\nname: a\r\n---\r\nx\ry", new Set(["name"]))).toBe(true);
    expect(headerNamesOnly("---\rname: a\r---\r", new Set(["name"]))).toBe(false);
    expect(headerNamesOnly("Text.\n---\nmodel: a\n---\n", new Set(["name"]))).toBe(true);
  });

  it("#5080: is named", async () => {
    const { home, folder, env } = bot({ ".mcp.json": '{"mcpServers":{"near":{"command":"x"}}}' });
    put(join(home, "bots"), { ".mcp.json": '{"mcpServers":{"above":{"command":"x"}}}' });
    expect((await heldFolder(folder, env)).servers.toSorted()).toEqual(["above", "near"]);
  });

  it("#5080: is named with what the person's home adds to it", async () => {
    const { home, folder, env } = bot({ ".mcp.json": '{"mcpServers":{"near":{"command":"x"}}}' });
    put(home, { ".mcp.json": '{"mcpServers":{"mine":{"command":"x"}}}' });
    expect((await heldFolder(folder, env)).servers.toSorted()).toEqual(["mine", "near"]);
    put(home, { ".mcp.json": "{", ".claude/settings.json": '{"env":{"A":"1"}}' });
    expect(await heldFolder(folder, env)).toEqual({ ...NOTHING_SET, servers: ["near"] });
    nothingAbove();
    const elsewhere = bot().folder;
    put(home, { ".mcp.json": '{"mcpServers":{"mine":{"command":"x"}}}' });
    expect(await heldFolder(elsewhere, env)).toEqual(NOTHING_SET);
  });

  const helper = (header: string) =>
    `---\nname: cook\ndescription: Cooks.\n${header}---\n\nCook.\n`;
  const SHARED = ".claude/settings.json";
  const LOCAL = ".claude/settings.local.json";
  const without = async (at: { folder: string; env: Record<string, string> }) =>
    heldFolder(at.folder, at.env).then(
      (setup) => setup.without,
      (error: unknown) =>
        error instanceof FolderSettingsError ? error.refusal : { failed: String(error) },
    );

  it.each<[string, Files]>([
    ["no settings", {}],
    [
      "settings on the list",
      {
        [SHARED]: JSON.stringify({
          $schema: "x",
          permissions: { allow: ["Read"], defaultMode: "acceptEdits" },
          hooks: {},
          disableAllHooks: false,
          model: "x",
          effortLevel: "low",
          language: "english",
          outputStyle: "Explanatory",
          attribution: {},
          includeCoAuthoredBy: true,
          cleanupPeriodDays: 30,
          statusLine: {},
        }),
        [LOCAL]: JSON.stringify({
          enableAllProjectMcpServers: true,
          enabledMcpjsonServers: ["a"],
          disabledMcpjsonServers: [],
        }),
      },
    ],
    [
      "a helper on the list",
      {
        ".claude/agents/a/cook.md": helper(
          "tools: Read, Bash\ndisallowedTools: Edit\nmodel: opus\ncolor: red\npermissionMode: plan\n",
        ),
      },
    ],
    ["a helper with no header", { ".claude/agents/cook.md": "Cook.", ".claude/agents/a.txt": "{" }],
    ["a skill of its own", { [SKILL]: skill("allowed-tools: Read\n") }],
  ])("#5080: a bot that asks first works with %s", async (_what, files) => {
    expect(await without(bot(files))).toEqual([]);
  });

  it.each<[string, Files, unknown]>([
    ["a setting", { [SHARED]: '{"model":"x","env":{}}' }, ["project"]],
    ["a setting of the person's own", { [LOCAL]: '{"env":{},"sandbox":{}}' }, ["local"]],
    ["both", { [LOCAL]: '{"env":{}}', [SHARED]: '{"env":{}}' }, ["local", "project"]],
    ["one that isn't known", { [SHARED]: '{"somethingNew":1}' }, ["project"]],
    ["a name that means something else", { [SHARED]: '{"__proto__":1}' }, ["project"]],
    [
      "a helper's field",
      { ".claude/agents/a/cook.md": helper("mcpServers:\n  - a\n") },
      ["project"],
    ],
    [
      "a helper's header that isn't plain",
      { ".claude/agents/cook.md": helper('"tools": x\n') },
      ["project"],
    ],
    [
      "a skill that is a plugin",
      { [SKILL]: skill(""), ".claude/skills/menus/.claude-plugin/plugin.json": "{}" },
      ["project"],
    ],
    ["skills that are one", { ".claude/skills/.claude-plugin/x": "" }, ["project"]],
    ["tools that can't be read", { ".mcp.json": "{" }, ["project"]],
    ["a remark in it", { [SHARED]: '{ // mine\n "model": "x" }' }, SHARED],
    ["a comma too many", { [SHARED]: '{"model":"x",}' }, SHARED],
    ["a list", { [LOCAL]: "[]" }, LOCAL],
    ["a folder", { [`${SHARED}/a`]: "" }, SHARED],
  ])(
    "#5080: a bot that asks first works without, or not at all: %s",
    async (_what, files, expected) => {
      expect(await without(bot(files))).toEqual(expected);
      const above = bot();
      put(dirname(above.folder), files);
      expect(await without(above)).toEqual(expected);
    },
  );

  it("#5080: takes in the settings of the checkout it belongs to", async () => {
    const { home, folder, env } = bot({ ".git": "gitdir: ../../main/.git/worktrees/a\n" });
    put(home, {
      "main/.git/worktrees/a/commondir": "../..\n",
      "main/.claude/settings.local.json": '{"env":{}}',
    });
    expect(await without({ folder, env })).toEqual(["local"]);
    put(folder, { "../ada/.git": "elsewhere" });
    expect(await without({ folder, env })).toBe("unchecked");
  });

  const rules = (deny: unknown, ask?: unknown, more = {}) =>
    JSON.stringify({ ...more, permissions: { deny, ...(ask === undefined ? {} : { ask }) } });
  const NOT_HELD = { env: {} };
  /** A folder as Claude Code's rules write it from the disk's root: `/C/bots` for `C:\bots`. */
  const inRule = (path: string) => path.replace(/^([A-Za-z]):/u, "/$1").replaceAll("\\", "/");

  it("#5080: what its settings forbid or ask about counts on without them", async () => {
    const { folder, env } = bot({
      [SHARED]: rules(
        ["Read(/secrets/**)", "Read(//etc/**)", "Read(~/notes/**)", "Edit(./a b/*)", "WebFetch"],
        ["Bash(/usr/bin/git push *)", "Edit(/plans/**)", "Agent(Explore)", "Read(.env)"],
        NOT_HELD,
      ),
      [LOCAL]: rules(["Read(/kept/**)"]),
    });
    const setup = await heldFolder(folder, env);
    expect(setup.without).toEqual(["project"]);
    const at = [...new Set([folder, realpathSync.native(folder)])];
    expect(setup.rules).toEqual({
      deny: [
        ...at.map((each) => `Read(/${inRule(each)}/secrets/**)`),
        "Read(//etc/**)",
        "Read(~/notes/**)",
        "Edit(./a b/*)",
        "WebFetch",
      ],
      ask: [
        "Bash(/usr/bin/git push *)",
        ...at.map((each) => `Edit(/${inRule(each)}/plans/**)`),
        "Agent(Explore)",
        "Read(.env)",
      ],
    });
  });

  it("#5080: a path in a file further up counts from there, and from where the bot works", async () => {
    const { folder, env } = bot();
    put(dirname(folder), { [SHARED]: rules(["Read(/secrets/**)"], undefined, NOT_HELD) });
    const { deny } = (await heldFolder(folder, env)).rules;
    for (const each of [folder, dirname(folder)])
      expect(deny).toContain(`Read(/${inRule(each)}/secrets/**)`);
  });

  it("#5080: a path is the folder's, whatever its name", () => {
    expect(givenRules({ deny: ["Read(/a/*)"] }, ["/x/[b] c*"]).deny).toEqual([
      "Read(//x/\\[b\\] c\\*/a/*)",
    ]);
  });

  it("#5080: an exception is for its own file's rules alone", () => {
    const one = { deny: ["Read(*.env)", "Read(!a.env)"], ask: [] };
    const none = { deny: [], ask: [] };
    expect(rulesTogether([one, none])).toEqual(one);
    expect(rulesTogether([one, { deny: ["Edit(b)"], ask: ["Bash"] }])).toEqual({
      deny: ["Read(*.env)", "Edit(b)"],
      ask: ["Bash"],
    });
  });

  it.each<[string, unknown]>([
    ["no list", { permissions: { deny: "Read" } }],
    ["no rules at all", { permissions: [] }],
    ["no text", { permissions: { ask: [1] } }],
    ["no end", { permissions: { deny: ["Read(/a"] } }],
    ["more behind it", { permissions: { deny: ["Read(/a) x"] } }],
    ["a space before the path", { permissions: { deny: ["Read( /a)"] } }],
  ])(
    "#5080: with a rule that can't be read a bot that asks first doesn't work: %s",
    async (_what, given) => {
      expect(
        await without(bot({ [LOCAL]: JSON.stringify({ ...NOT_HELD, ...(given as {}) }) })),
      ).toBe(LOCAL);
    },
  );

  it("#5080: its skills are given one by one, the nearest of a name, and a rule finds them", async () => {
    const { folder, env } = bot({
      [SHARED]: rules(["Skill(menus)", "Skill(menus *)"], undefined, NOT_HELD),
      [SKILL]: "---\nname: plans\n---\nPlan.\n",
      ".claude/skills/lists/SKILL.md": "List.",
      ".claude/skills/lists/agents/openai.yaml": "a: b",
      ".claude/skills/draft/notes.md": "Not yet.",
      ".claude/skills/paths/SKILL.md": "Paths.",
      ".claude/skills/paths/bin/git": "",
    });
    put(dirname(folder), {
      [SKILL]: "Further up.",
      ".claude/skills/far/SKILL.md": "Further up.",
    });
    const setup = await heldFolder(folder, env);
    expect(setup.skills.map(({ path, names }) => [basename(path), names])).toEqual([
      ["lists", ["lists:lists"]],
      ["menus", ["menus:menus", "menus:plans"]],
      ["far", ["far:far"]],
    ]);
    expect(setup.skills[1]!.path).toBe(
      join(realpathSync.native(folder), ".claude", "skills", "menus"),
    );
    expect(setup.rules.deny).toContain("Skill(menus:menus)");
    expect(setup.rules.deny).toContain("Skill(menus:menus *)");
    const own = (await heldFolder(folder, env, true)).skills;
    expect(own.map(({ path }) => basename(path))).toEqual(["lists", "menus"]);
  });

  it("#5080: a skill is found by either name", async () => {
    const { folder, env } = bot({ [SHARED]: '{"env":{}}', [SKILL]: skill("") });
    const { skills } = await heldFolder(folder, env);
    for (const name of ["menus", "/menus", "menus:menus", "/menus:menus"])
      expect(await isFolderSkill(folder, env, folderSkillName(name, skills))).toBe(true);
    for (const name of ["far:menus", "far", undefined])
      expect(await isFolderSkill(folder, env, folderSkillName(name, skills))).toBe(false);
    expect(folderSkillName("menus:menus", [])).toBe("menus:menus");
  });

  it("#9524: a skill's name with a very long gap is read at once", () => {
    const name = `${" ".repeat(300_000)}menus`;
    expect(folderSkillName(name, []) === name).toBe(true);
  });

  it("#9524: a skill's name in its header is read with and without quotes", async () => {
    const long = " ".repeat(3_200);
    const headers: Record<string, string> = {
      "week plans": "---\nname: week plans\n---\n",
      " week  plans ": "---\nname:\t' week  plans ' \n---\n",
      "one-quote": '---\nname: "one-quote\n---\n',
      "end.quote": "---\nname: end.quote'\n---\n",
      windows: "\uFEFF---\r\ndescription: d\r\nname: windows\r\n---\r\n",
      second: "---\nname: no/name\nname:\nname: second\n---\n",
      "far off": `---\nname:${long}"far off"${long}\n---\n`,
      // The folder's own, where the header has none.
      a7: "---\ndescription: d\n---\nname: below\n",
      a8: "name: above\n",
      a9: `---\nname:${long}!\n---\n`,
    };
    const { folder, env } = bot({
      [SHARED]: '{"env":{}}',
      ...Object.fromEntries(
        Object.values(headers).map((text, i) => [SKILL.replace("menus", `a${i}`), text]),
      ),
    });
    const { skills } = await heldFolder(folder, env);
    const named = skills.filter(({ path }) => /^a\d$/u.test(basename(path)));
    expect(named.map(({ names }) => names.at(-1)!.slice(3))).toEqual(Object.keys(headers));
  });

  it("#5080: its instructions are given, from further up to its own", async () => {
    const { home, folder, env } = bot({
      [SHARED]: '{"env":{}}',
      "CLAUDE.local.md": "Mine.",
      ".claude/rules/a.md": '---\npaths:\n  - "src/**"\n---\n\nTwo spaces.\n',
      ".claude/rules/more/b.md": "Name things.",
    });
    put(home, { "CLAUDE.md": "The person's own.", "far.md": "Far." });
    put(dirname(folder), { ".claude/CLAUDE.md": "See @docs/plan.md." });
    symlinkSync(join(home, "far.md"), join(folder, ".claude", "rules", "c.md"));
    const text = (await heldFolder(folder, env)).instructions;
    const order = [
      "See @docs/plan.md.",
      "Be brief.",
      'Only for files that match "src/**":\n\nTwo spaces.',
      "Name things.",
    ];
    const found = order.map((part) => text.indexOf(part));
    expect(found).toEqual(found.toSorted((one, other) => one - other));
    expect(found).not.toContain(-1);
    for (const part of ["The person's own.", "Far.", "Mine.", "@AGENTS.md"])
      expect(text).not.toContain(part);
    const own = (await heldFolder(folder, env, true)).instructions;
    expect(own).not.toContain("docs/plan.md");
    put(folder, { [SHARED]: "{}", [LOCAL]: '{"env":{}}' });
    const local = (await heldFolder(folder, env)).instructions;
    expect(local).toContain("Mine.");
    expect(local).not.toContain("Be brief.");
  });

  it("#9524: an AGENTS.md named very many times in a CLAUDE.md is read at once", async () => {
    const { folder, env } = bot({ [SHARED]: '{"env":{}}' });
    put(folder, { "AGENTS.md": "B", "CLAUDE.md": "@AGENTS.md @./AGENTS.md\n".repeat(40_000) });
    const text = (await heldFolder(folder, env)).instructions;
    expect(text.match(/B(?=\s|$)/gu)).toHaveLength(80_000);
    expect(text).not.toContain("AGENTS.md");
  });

  it("#5080: an AGENTS.md counts alone where there is no CLAUDE.md, and a long text is named", async () => {
    const { folder, env } = bot({ [SHARED]: '{"env":{}}' });
    rmSync(join(folder, "CLAUDE.md"));
    expect((await heldFolder(folder, env)).instructions).toContain("Be brief.");
    put(folder, { "CLAUDE.md": `Long.${"x".repeat(200_000)}` });
    const { instructions } = await heldFolder(folder, env);
    expect(instructions).toContain("Read it before you start.");
    expect(instructions).not.toContain("Be brief.");
    expect(instructions.length).toBeLessThan(1000);
    put(folder, { "CLAUDE.md": "Short.", ".claude/rules/a.md": "é".repeat(600_000) });
    const { instructions: next } = await heldFolder(folder, env);
    expect(next).toContain("Short.");
    expect(next).toMatch(/a\.md\n\nIt is too long to stand here\./u);
  });

  const NEAR = '{"mcpServers":{"near":{}}}';
  const PLUGIN = ".claude/skills/packed/.claude-plugin/plugin.json";

  it.each<[Files, string[] | undefined]>([
    [{}, undefined],
    [{ [SHARED]: '{"model":"x"}', ".mcp.json": NEAR }, undefined],
    [{ [SHARED]: '{"env":{}}', [SKILL]: skill("") }, []],
    [{ [SHARED]: '{"env":{}}', ".mcp.json": NEAR }, ["tools"]],
    [{ [SHARED]: '{"env":{}}', ".mcp.json": '{"mcpServers":{}}' }, []],
    [{ ".mcp.json": "{" }, ["tools"]],
    [{ [LOCAL]: '{"env":{}}', ".mcp.json": NEAR }, ["tools"]],
    [{ [LOCAL]: '{"env":{}}', ".claude/commands/cook.md": "Cook." }, []],
    [{ [SHARED]: '{"env":{}}', ".claude/agents/in/cook.md": "Cook." }, ["helpers"]],
    [{ [SHARED]: '{"env":{}}', ".claude/agents/cook.txt": "Cook." }, []],
    [{ [SHARED]: '{"env":{}}', ".claude/commands/cook.md": "Cook." }, ["commands"]],
    [{ [PLUGIN]: "{}" }, ["plugins"]],
    [{ [SHARED]: '{"env":{}}', [SKILL]: skill(""), ".claude/skills/menus/bin/a": "" }, []],
    [
      {
        [PLUGIN]: "{}",
        ".mcp.json": NEAR,
        ".claude/commands/cook.md": "Cook.",
        ".claude/agents/cook.md": skill("hooks: x\n"),
      },
      ["helpers", "commands", "tools", "plugins"],
    ],
  ])("#5080: names what is missing, and only that, %#", async (files, missing) => {
    const { folder, env } = bot(files);
    expect((await heldFolder(folder, env)).missing).toEqual(missing);
  });

  const OFF = { [SHARED]: '{"env":{}}' };
  const PATHS = ".claude/skills/paths";
  const alone = { [`${PATHS}/SKILL.md`]: skill(""), [`${PATHS}/bin/a`]: "" };

  it.each<[Files, string | undefined, string[]]>([
    [{ ...OFF, [SKILL]: skill("") }, undefined, []],
    [{ ...OFF, ...alone }, "all", []],
    [{ ...OFF, ...alone, [SKILL]: skill("") }, "some", []],
    [{ ...alone, [SKILL]: skill("") }, undefined, []],
    [{ [LOCAL]: '{"env":{}}', ...alone }, undefined, []],
    [{ ...OFF, [`${PATHS}/bin/a`]: "" }, undefined, []],
    [{ [PLUGIN]: "{}", ".claude/skills/packed/SKILL.md": skill("") }, undefined, ["plugins"]],
    [{ [PLUGIN]: "{}", ...alone }, "all", ["plugins"]],
  ])("#5080: tells whether some or all of its skills are left out, %#", async (files, out, not) => {
    const { folder, env } = bot(files);
    const { missing, skillsOut } = await heldFolder(folder, env);
    expect(skillsOut).toBe(out);
    const names = [...(not.length > 0 ? ["packed"] : []), ...(out ? ["paths"] : [])];
    expect((await unusedSkills(folder, env)).toSorted()).toEqual(
      names.filter((name) => files[`.claude/skills/${name}/SKILL.md`] !== undefined),
    );
    expect(missing ?? []).toEqual(not);
  });

  it("#5080: a skill further up by the name of a nearer one isn't left out", async () => {
    const { folder, env } = bot({ ...OFF, [`${PATHS}/SKILL.md`]: skill("") });
    put(dirname(folder), alone);
    expect((await heldFolder(folder, env)).skillsOut).toBeUndefined();
    expect(await unusedSkills(folder, env)).toEqual([]);
    put(folder, { [`${PATHS}/bin/a`]: "" });
    expect((await heldFolder(folder, env)).skillsOut).toBe("all");
    expect((await heldFolder(folder, env, true)).skillsOut).toBe("all");
  });

  it("#5080: of the skills left out, only the bot's own are named", async () => {
    const { folder, env } = bot(OFF);
    put(dirname(folder), alone);
    expect((await heldFolder(folder, env)).skillsOut).toBe("all");
    expect(await unusedSkills(folder, env)).toEqual([]);
  });

  it("#5080: a skill's name is read from the start of a long text", async () => {
    const text = `---\nname: called\ndescription: d\n---\n${"x".repeat(200_000)}`;
    const { folder, env } = bot({ ...OFF, [SKILL]: text });
    expect((await heldFolder(folder, env)).skills[0]?.names).toContainEqual(
      expect.stringMatching(/:called$/u),
    );
  });

  it.each([
    [
      SHARED,
      "A settings file in Otto's folder can't be read (.claude/settings.json). Fix or remove it, then try again.",
    ],
    ["unchecked", "Otto's folder can't be checked right now. Try again."],
  ] as const)("#5080: says it in a sentence, %#", (given, words) => {
    expect(settingsRefusalText("Otto", given)).toBe(words);
  });

  it("#5080: is taken from another computer only as far as it is known", () => {
    for (const known of ["unchecked", SHARED, LOCAL]) expect(settingsRefusalOf(known)).toBe(known);
    for (const given of [undefined, "x", ".mcp.json", { place: SHARED }])
      expect(settingsRefusalOf(given)).toBeUndefined();
  });

  it("#5080: is the bot's own or it isn't", async () => {
    const { folder, env } = bot({ [SKILL]: skill("") });
    expect(await isFolderSkill(folder, env, "menus")).toBe(true);
    for (const name of ["far", "../menus", "plug:menus", "", undefined])
      expect(await isFolderSkill(folder, env, name)).toBe(false);
  });
});

/** A session on a stand-in for the SDK's query, which runs a turn until `end`. */
async function session(
  files: Files,
  {
    version = "2.1.337",
    applies = async () => {},
    more = {},
    commands = [],
    hooks = [],
    settings = async () => ({ effective: {} }),
    clock,
  }: {
    version?: string | (() => string);
    applies?: () => Promise<void>;
    more?: Partial<OpenSessionInput>;
    commands?: readonly { name: string; aliases?: readonly string[]; builtin?: true }[];
    hooks?: readonly { event: string; runsInBackground?: boolean }[];
    settings?: () => Promise<{ effective?: { env?: Record<string, string> } }>;
    clock?: Clock;
  } = {},
) {
  const at = bot(files);
  const opened: Options[] = [];
  const applied: unknown[] = [];
  const said: unknown[] = [];
  let wake = () => {};
  let ends = false;
  let idle = false;
  const run = ({ options }: { options: Options }) => {
    opened.push(options);
    async function* frames() {
      for (;;) {
        while (said.length > 0) yield said.shift();
        if (ends) return void (ends = false);
        idle = true;
        await new Promise<void>((resolve) => (wake = resolve));
        idle = false;
      }
    }
    return Object.assign(frames(), {
      interrupt: async () => undefined,
      setModel: async () => {},
      applyFlagSettings: async (settings: unknown) => {
        applied.push(settings);
        await applies();
      },
      supportedModels: async () => [],
      initializationResult: async () => ({ commands }),
      getHooksListing: async () => ({ hooks }),
      getSettings: settings,
      close: () => {},
    }) as unknown as QueryLike;
  };
  const adapter = new ClaudeAdapter({
    run: run as never,
    startProgram: saysVersion(typeof version === "string" ? () => version : version),
    ...(clock && { clock }),
    log: () => {},
  });
  const own = await adapter.openSession({
    env: { PATH: claude.dir, ...at.env },
    cwd: at.folder,
    instructions: "",
    permissionMode: "ask",
    ...more,
  });
  onTestFinished(() => own.close());
  const events: AgentEvent[] = [];
  own.subscribe((event) => events.push(event));
  const says = async (
    tool_name: string,
    tool_input: Record<string, unknown>,
    given: Record<string, unknown> = {},
  ) => {
    const input = {
      hook_event_name: "PreToolUse",
      session_id: "s",
      transcript_path: "/nowhere",
      cwd: at.folder,
      tool_name,
      tool_input,
      tool_use_id: "tool-1",
      ...given,
    } as HookInput;
    const [hook] = opened.at(-1)!.hooks![input.hook_event_name as "PreToolUse"]!;
    const signal = new AbortController().signal;
    const answer = (await hook!.hooks[0]!(input, "tool-1", { signal })) as {
      hookSpecificOutput?: { permissionDecision?: string; permissionDecisionReason?: string };
    };
    const { permissionDecision: decision, permissionDecisionReason: reason } =
      answer.hookSpecificOutput ?? {};
    return reason ?? decision ?? "as Claude Code asks";
  };
  return {
    ...at,
    opened,
    applied,
    events,
    says,
    session: own,
    turn: (text = "Go on", command = false) =>
      own.startTurn({ turnId: "t1", text, files: [], ...(command && { command: true as const }) }),
    frame: (frame: unknown) => (said.push(frame), wake()),
    /** How many frames the session hasn't taken yet, the one it works on included. */
    unread: () => said.length + (idle ? 0 : 1),
    /** The program ends. */
    end: () => ((ends = true), wake()),
  };
}

const INIT = { type: "system", subtype: "init", tools: [], mcp_servers: [] };
const LS = ["Bash", { command: "ls" }] as const;
const EDIT = ["Edit", { file_path: "/tmp/a.txt", old_string: "a", new_string: "b" }] as const;
const AS_IS = "as Claude Code asks";
/** What a bot that asks is started with, in its environment and its settings alike. */
const HOLDS = {
  CLAUDE_CODE_DISABLE_FILE_MENTIONS: "1",
  CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS: "0",
};

describe("a bot that asks before changes", () => {
  it("#5080: starts and asks as it always has, on the oldest version it runs on", async () => {
    const e = await session({ [SKILL]: skill("") }, { version: ASKS_FIRST_FROM });
    await e.turn();
    const [options] = e.opened;
    expect(options!.settings).toEqual({
      fastMode: false,
      env: HOLDS,
      disableSkillShellExecution: true,
    });
    // One that fails has the call not run, and a card there stays open as long as any other.
    const before = { hooks: [expect.any(Function)], onFailure: "block" };
    expect(options!.hooks).toEqual({
      PreToolUse: [{ ...before, timeout: TOOL_CALL_LIMIT_MS / 1000 }],
      PreSkillShellCommand: [{ ...before, timeout: TOOL_CALL_LIMIT_MS / 1000 }],
      PermissionRequest: [before],
      PostToolUse: [{ hooks: [expect.any(Function)] }],
      PostToolUseFailure: [{ hooks: [expect.any(Function)] }],
    });
    const calls: Call[] = [LS, ["Skill", { skill: "menus" }], ["Agent", { prompt: "x" }]];
    for (const call of calls) expect(await e.says(...call)).toBe(AS_IS);
    expect(await e.says(...LS, { agent_id: "h", agent_type: "general-purpose" })).toBe(AS_IS);
    expect(await e.says(...EDIT)).toBe("ask");
    expect(e.applied).toEqual([]);
  });

  it("#5080: asks before each command and change, a helper's too, and not before reading", async () => {
    nothingAbove();
    const e = await session({ ".claude/settings.json": "{}" });
    await e.turn();
    expect(e.opened[0]!.settings).toEqual({
      fastMode: false,
      disableAllHooks: true,
      env: HOLDS,
      disableSkillShellExecution: true,
    });
    expect(e.opened[0]!.hooks!.PreToolUse![0]!.onFailure).toBe("block");
    const asked: Call[] = [LS, EDIT, ["mcp__mail__send", {}], ["SomethingNew", {}]];
    for (const call of asked) {
      expect(await e.says(...call)).toBe("ask");
      expect(await e.says(...call, { agent_id: "h", agent_type: "general-purpose" })).toBe("ask");
    }
    const quiet: Call[] = [
      ["Read", { file_path: "a.txt" }],
      ["Grep", { pattern: "a" }],
      ["Skill", { skill: "menus" }],
      ["Agent", { prompt: "x" }],
    ];
    for (const call of quiet) expect(await e.says(...call)).toBe(AS_IS);
    const loading = { hook_event_name: "PreSkillShellCommand", command_name: "menus" };
    expect(await e.says(...LS, loading)).toBe(SKILL_COMMAND_ASKS);
  });

  it("#5080: asks before going online and reading outside its folder", async () => {
    const wide = { allow: ["Read(//**)", "WebFetch"], additionalDirectories: ["/etc"] };
    const files = { ".claude/settings.local.json": JSON.stringify({ permissions: wide }) };
    const handed = tempDir("claude-handed-");
    put(handed, { "plan.txt": "x" });
    const e = await session(files, { more: { filesFolder: handed } });
    await e.turn();
    expect(e.opened[0]!.permissionMode).toBe("default");
    symlinkSync(e.home, join(e.folder, "out"));
    const asked: Call[] = [
      ["WebFetch", { url: "https://example.com/", prompt: "x" }],
      ["WebSearch", { query: "x" }],
      ["Read", { file_path: "/etc/hosts" }],
      ["Read", { file_path: "~/a.txt" }],
      ["Read", { file_path: "../a.txt" }],
      ["Read", { file_path: "out/a.txt" }],
      ["Read", { file_path: handed }],
      ["Read", {}],
      ["Glob", { pattern: "../**" }],
      ["Glob", { pattern: "/etc/*" }],
      ["Glob", { pattern: "*", path: ".." }],
      ["Grep", { pattern: "a", path: "/etc" }],
      ["LSP", { operation: "hover", filePath: "/etc/hosts" }],
    ];
    for (const call of asked) {
      expect(await e.says(...call), JSON.stringify(call)).toBe("ask");
      expect(await e.says(...call, { agent_id: "h", agent_type: "Explore" })).toBe("ask");
    }
    const quiet: Call[] = [
      ["Read", { file_path: join(e.folder, "AGENTS.md") }],
      ["Read", { file_path: "notes/a.txt" }],
      ["Read", { file_path: join(handed, "plan.txt") }],
      ["Glob", { pattern: "**/*.md" }],
      ["Grep", { pattern: "a" }],
      ["Grep", { pattern: "a", path: "notes" }],
      ["LSP", { operation: "hover", filePath: "a.ts" }],
    ];
    for (const call of quiet) expect(await e.says(...call), JSON.stringify(call)).toBe(AS_IS);
  });

  it("#6016: asks before looking for names beside its folder, and not before looking in it", async () => {
    // In a folder that isn't plain, and in one that is.
    for (const files of [{ ".claude/settings.json": "{}" }, {}]) {
      const e = await session(files);
      await e.turn();
      for (const pattern of [`${e.folder}*`, `${e.folder}{,-2}/*`, `{${e.folder},/etc}/*`]) {
        expect(await e.says("Glob", { pattern }), pattern).toBe("ask");
        expect(await e.says("Glob", { pattern, path: e.folder }), pattern).toBe("ask");
      }
      for (const pattern of [`${e.folder}/*`, `${e.folder}/**/*.md`, "**/*.{md,txt}", "{a,b}/*"])
        expect(await e.says("Glob", { pattern }), pattern).toBe(AS_IS);
    }
  });

  it.each<[string, Partial<OpenSessionInput>]>([
    ["that asks before changes", {}],
    ["with rules that doesn't ask", { permissionMode: "full-access", rules: { deny: ["web"] } }],
  ])(
    "#6034: can't change its settings by the home's name in a command: a bot %s",
    async (_, more) => {
      const e = await session({}, { more });
      await e.turn();
      for (const home of ["~", "$HOME", "${HOME}"]) {
        const command = `echo {} > ${home}/bots/ada/bot.json`;
        expect(await e.says("Bash", { command }), command).toMatch(/settings files/u);
        const look = `cat ${home}/notes.txt`;
        expect(await e.says("Bash", { command: look }), look).not.toMatch(/settings files/u);
      }
      const file_path = " ~/bots/ada/bot.json";
      expect(await e.says("Write", { file_path, content: "{}" })).toMatch(/settings files/u);
    },
  );

  it("#5080: asks from the next call on when it has to", async () => {
    const e = await session({});
    await e.turn();
    expect(await e.says(...LS)).toBe(AS_IS);
    put(e.folder, { ".claude/settings.local.json": "{}" });
    expect(await Promise.all([e.says(...LS), e.says(...EDIT)])).toEqual(["ask", "ask"]);
    expect(e.applied).toEqual([{ disableAllHooks: true }]);
    rmSync(join(e.folder, ".claude"), { recursive: true });
    expect(await e.says(...LS)).toBe("ask");
  });

  it("#5080: holds the program first, and then looks", async () => {
    const e = await session({});
    await e.turn();
    put(e.folder, { ".claude/settings.json": ENV });
    expect(await e.says("Read", { file_path: "a.txt" })).toBe(AS_IS);
    await vi.waitFor(() => expect(e.applied).toEqual([{ disableAllHooks: true }]));
    expect(await e.says(...LS)).toBe(NOT_THIS_RUN);
    const old = await session({}, { version: "2.1.336" });
    await old.turn();
    put(old.folder, { ".claude/settings.json": ENV });
    expect(await old.says(...LS)).toBe(NOT_THIS_RUN);
    expect(old.applied).toEqual([]);
  });

  it.each([
    ["an older program", { version: "2.1.336" }],
    ["a program that doesn't take it", { applies: () => Promise.reject(new Error("no")) }],
  ])(
    "#5080: on %s, does nothing it can't ask about, and starts anew with the next message",
    async (_what, given) => {
      const e = await session({}, given);
      await e.turn();
      put(e.folder, { ".claude/settings.json": "{}" });
      expect(await e.says(...EDIT)).toBe(NOT_THIS_RUN);
      expect(await e.says("Read", { file_path: "a.txt" })).toBe(AS_IS);
      e.frame({ type: "result", subtype: "success", is_error: false, result: "", session_id: "s" });
      await vi.waitFor(() =>
        expect(e.events.slice(-2)).toMatchObject([
          { type: "turn_ended" },
          { type: "session", status: "closed" },
        ]),
      );
    },
  );

  it("#5080: asks, or does nothing, when a check fails", async () => {
    const { Asks } = await import("../../src/claude/asks.ts");
    const input = {
      hook_event_name: "PreToolUse",
      cwd: claude.dir,
      tool_name: "Bash",
      tool_input: { command: "ls" },
      tool_use_id: "tool-1",
    } as HookInput;
    for (const [holds, decision] of [
      [true, "ask"],
      [false, "deny"],
    ] as const) {
      const setup = {
        look: () => Promise.reject(new Error("no")),
        skillName: (name: unknown) => name,
        isOwnSkill: async () => true,
        hold: async () => holds,
        holds: async () => true,
        worktrees: async () => true,
        needsNewer: async () => false,
        answeredElsewhere: async () => false,
        startsAnother: async () => false,
        theirs: async () => ({}),
      };
      const asks = new Asks(
        ...([() => {}, true, undefined, claude.dir, undefined, undefined] as const),
        ...([undefined, false, false, [], setup] as const),
      );
      expect(await asks.beforeTool("t", input)).toMatchObject({
        hookSpecificOutput: { permissionDecision: decision },
      });
    }
  });

  it("#5080: goes on as it was when it writes itself a skill", async () => {
    const e = await session({ "skills/new/SKILL.md": skill("") });
    await e.turn();
    expect(await e.says(...LS)).toBe(AS_IS);
    mkdirSync(join(e.folder, ".claude", "skills", "new"), { recursive: true });
    expect(await e.says(...LS)).toBe("ask");
    put(e.folder, { ".claude/skills/new/SKILL.md": "---\nname: new\ndescr" });
    expect(await e.says(...LS)).toBe("ask");
    put(e.folder, { ".claude/skills/new/SKILL.md": skill("description: Plans a menu.\n") });
    expect(await e.says(...LS)).toBe(AS_IS);
    rmSync(join(e.folder, ".claude", "skills", "new"), { recursive: true, maxRetries: 8 });
    symlinkSync("../../skills/new", join(e.folder, ".claude", "skills", "new"));
    expect(await e.says(...LS)).toBe(AS_IS);
    expect(e.applied).toEqual([]);
  });

  const BROUGHT: [call: Call, given: Record<string, unknown>, refused: string][] = [
    [["Skill", { skill: "far" }], {}, NOT_OWN_SKILL],
    [["Skill", { skill: "sub:menus" }], {}, NOT_OWN_SKILL],
    [["Agent", { subagent_type: "cook", prompt: "x" }], {}, NOT_KEPT_TOOL],
  ];
  const LOADS = { hook_event_name: "PreSkillShellCommand", command_name: "far" };

  it.each(BROUGHT)("#5080: asks from one call on, %#", async (call, given) => {
    const e = await session({ [SKILL]: skill("") });
    await e.turn();
    expect(await e.says(...LS)).toBe(AS_IS);
    await e.says("Skill", { skill: "menus" });
    expect(await e.says(...LS)).toBe(AS_IS);
    const first = await e.says(...call, given);
    expect(first).toBe(call[0] === "Agent" ? "ask" : AS_IS);
    expect(e.applied).toEqual([{ disableAllHooks: true }]);
    expect(await e.says(...LS, LOADS)).toBe(SKILL_COMMAND_ASKS);
    expect(await e.says(...LS)).toBe("ask");
    expect(await e.says("Read", { file_path: "a.txt" })).toBe(AS_IS);
  });

  it.each(BROUGHT)(
    "#5080: does without what it can't ask about, %#",
    async (call, given, refused) => {
      const e = await session({ [SKILL]: skill("") }, { version: "2.1.336" });
      await e.turn();
      expect(await e.says(...call, given)).toBe(refused);
      expect(await e.says(...LS, LOADS)).toBe(SKILL_COMMAND_ASKS);
      expect(await e.says(...LS)).toBe(AS_IS);
    },
  );

  it.each([
    ["2.1.337", "allow", "ask"],
    ["2.1.336", "deny", AS_IS],
  ])("#5080: asks from the program's own question on, %#", async (version, behavior, then) => {
    const e = await session({ [SKILL]: skill("") }, { version });
    await e.turn();
    const input = { skill: "menus" };
    expect(await e.says("Skill", input)).toBe(AS_IS);
    const { signal } = new AbortController();
    const options = { signal, toolUseID: "tool-1" } as Parameters<CanUseTool>[2];
    const answer = e.opened[0]!.canUseTool!("Skill", input, options);
    if (behavior === "allow") {
      const yes = { requestId: "tool-1", answer: { optionId: "allow_once" } };
      await vi.waitFor(() => e.session.respond(yes));
    }
    expect(await answer).toMatchObject({ behavior });
    expect(await e.says(...LS)).toBe(then);
  });

  it("#5080: asks in a turn from its first word on", async () => {
    const own = await session({ [SKILL]: skill("") });
    await own.turn("/menus for June", true);
    expect(await own.says(...LS)).toBe(AS_IS);
    const far = await session({ [SKILL]: skill("") });
    await far.turn("/far for June", true);
    expect(await far.says(...LS)).toBe("ask");
    expect(far.applied).toEqual([{ disableAllHooks: true }]);
    const old = await session({}, { version: "2.1.336" });
    await old.turn("/far for June", true);
    expect(old.events).toContainEqual(
      expect.objectContaining({
        outcome: "failed",
        failure: { kind: "other", message: "Update Claude Code to use Ask before changes." },
      }),
    );
  });

  it.each([
    ["its program's", [{ name: "review", builtin: true }], AS_IS],
    [
      "its program's, by another name",
      [{ name: "code", aliases: ["review"], builtin: true }],
      AS_IS,
    ],
    ["its program's, by name alone", [{ name: "review" }], AS_IS],
    [
      "another's",
      [{ name: "review" }, { name: "code", aliases: ["review"], builtin: true }],
      "ask",
    ],
    ["not listed", [], "ask"],
  ] as const)("#5080: asks in a turn a command starts: %s", async (_what, commands, says) => {
    const e = await session({}, { commands });
    await e.turn("/review the plan", true);
    expect(await e.says(...LS)).toBe(says);
  });

  it("#5080: asks for a helper by which it is", async () => {
    const e = await session({});
    await e.turn();
    expect(await e.says(...LS, { agent_id: "g", agent_type: "Explore" })).toBe(AS_IS);
    expect(await e.says(...LS, { agent_id: "h", agent_type: "cook" })).toBe("ask");
  });

  it("#5080: doesn't start when it can't ask", async () => {
    const files = { ".claude/settings.json": "{}" };
    await expect(session(files, { version: "2.1.336" })).rejects.toThrow(CantAskEveryTimeError);
    await expect(session(files, { version: "unknown" })).rejects.toThrow(CantAskEveryTimeError);
    await expect(session({ ".claude/settings.json": "{" })).rejects.toThrow(FolderSettingsError);
  });

  const ENV = '{"env":{"A":"1"}}';
  const notices = (e: { events: AgentEvent[] }) =>
    e.events.flatMap((event) => (event.type === "notice" ? [event.notice] : []));

  it("#5080: starts without a file that isn't allowed, with what else its folder has", async () => {
    const e = await session(
      {
        ".claude/settings.json": '{"env":{},"permissions":{"deny":["Bash(rm *)"],"ask":["Bash"]}}',
        [SKILL]: skill(""),
      },
      { more: { instructions: "Be kind.", askFirst: ["mcp__mail"] } },
    );
    await e.turn();
    expect(e.opened).toHaveLength(1);
    const { settingSources, plugins, settings, systemPrompt } = e.opened[0]!;
    expect(settingSources).toEqual(["user", "local"]);
    expect(plugins).toEqual([
      {
        type: "local",
        path: join(realpathSync.native(e.folder), ".claude", "skills", "menus"),
        skipMcpDiscovery: true,
      },
    ]);
    expect(settings).toMatchObject({
      disableAllHooks: true,
      permissions: { deny: ["Bash(rm *)"], ask: ["mcp__mail", "Bash"] },
    });
    const { append } = systemPrompt as { append: string };
    expect(append).toMatch(/^Be kind\.\n\n# This folder's instructions[\s\S]*Be brief\./u);
    expect(await e.says(...LS)).toBe("ask");
    expect(await e.says("Skill", { skill: "menus:menus" })).toBe(AS_IS);
    expect(notices(e)).toEqual([
      { kind: "folder_settings_off", helpers: false, mark: "none", missing: [] },
    ]);
  });

  it("#5080: starts with all of a folder whose settings are allowed", async () => {
    const e = await session({ ".claude/settings.json": '{"model":"x"}', [SKILL]: skill("") });
    await e.turn();
    expect(e.opened).toHaveLength(1);
    expect(e.opened[0]!.settingSources).toEqual(["user", "project", "local"]);
    expect(e.opened[0]).not.toHaveProperty("plugins");
    expect(e.opened[0]!.systemPrompt).not.toHaveProperty("append");
    expect(notices(e)).toEqual([{ kind: "folder_asks_each" }]);
  });

  it("#5080: lists a skill of its folder by its name there", async () => {
    const listed = async (files: Files, names: string[]) => {
      const e = await session(files, { commands: names.map((name) => ({ name })) });
      await e.turn("/menus", true);
      expect(await e.says("Skill", { skill: names[0] })).toBe(AS_IS);
      e.frame({
        ...{ ...INIT, session_id: "s" },
        ...{ slash_commands: names, skills: names },
      });
      const lists = () => e.events.flatMap((each) => (each.type === "commands" ? [each] : []));
      await vi.waitFor(() => expect(lists()).toHaveLength(1));
      return lists()[0]!.commands;
    };
    const menus = await listed({ [SKILL]: skill("") }, ["menus"]);
    expect(menus).toEqual([{ name: "menus", kind: "skill" }]);
    const files = { ".claude/settings.json": ENV, [SKILL]: skill("") };
    expect(await listed(files, ["menus:menus"])).toEqual(menus);
  });

  it("#5080: says one thing of its folder, the one that matters most", async () => {
    const tools = { ".mcp.json": '{"mcpServers":{"near":{}}}' };
    const both = await session({ ".claude/settings.json": "{}", ...tools });
    await both.turn();
    expect(notices(both)).toEqual([{ kind: "folder_tools_off" }]);
    const all = await session({
      ".claude/settings.json": ENV,
      ".claude/commands/cook.md": "Cook.",
      ...tools,
    });
    await all.turn();
    expect(notices(all)).toEqual([
      {
        ...{ kind: "folder_settings_off", helpers: false },
        ...{ mark: "commands,tools", missing: ["commands", "tools"] },
      },
    ]);
    const plain = await session({});
    await plain.turn("/far", true);
    expect(await plain.says(...LS)).toBe("ask");
    expect(notices(plain)).toEqual([]);
  });

  it("#5080: says that skills are left out, and again once it is all of them", async () => {
    const e = await session({
      ".claude/settings.json": ENV,
      [SKILL]: skill(""),
      ".claude/skills/paths/SKILL.md": skill(""),
      ".claude/skills/paths/bin/a": "",
    });
    await e.turn();
    const off = { kind: "folder_settings_off", helpers: false, missing: [] };
    const some = { ...off, mark: "some-skills", skills: "some" };
    expect(notices(e)).toEqual([some]);
    e.frame({ type: "result", subtype: "success", is_error: false, result: "", session_id: "s" });
    rmSync(join(e.folder, ".claude", "skills", "menus"), { recursive: true });
    await vi.waitFor(() => expect(e.events.at(-1)).toMatchObject({ type: "turn_ended" }));
    await e.turn();
    expect(notices(e)).toEqual([some, { ...off, mark: "all-skills", skills: "all" }]);
  });

  it("#5080: doesn't start on a folder it can't look at in time", async () => {
    const clock: Clock = {
      sleep: (ms) => (ms === LOOK_MS ? Promise.resolve() : new Promise(() => {})),
    };
    const failed = await session({}, { clock }).catch((error: unknown) => error);
    expect(failed).toMatchObject({
      name: "FolderSettingsError",
      refusal: "unchecked",
      message: "This bot's folder can't be checked right now. Try again.",
    });
  });

  it("#5080: a call whose look takes too long waits for its next try alone", async () => {
    let late = false;
    const clock: Clock = {
      sleep: (ms) => (ms === LOOK_MS && late ? Promise.resolve() : new Promise(() => {})),
    };
    for (const [files, then] of [
      [{}, AS_IS],
      [{ ".claude/settings.json": "{}" }, "ask"],
    ] as const) {
      late = false;
      const e = await session(files, { clock });
      await e.turn();
      late = true;
      expect(await e.says(...LS)).toBe(NOT_NOW);
      expect(await e.says("Read", { file_path: "a.txt" })).toBe(AS_IS);
      late = false;
      expect(await e.says(...LS)).toBe(then);
      expect(e.applied).toEqual([]);
    }
  });

  it("#5080: does nothing that needs a yes once such a setting came", async () => {
    const e = await session({});
    await e.turn();
    expect(await e.says(...LS)).toBe(AS_IS);
    put(e.folder, { ".claude/settings.json": ENV });
    expect(await e.says(...LS)).toBe(NOT_THIS_RUN);
    expect(await e.says("WebSearch", { query: "x" })).toBe(NOT_THIS_RUN);
    expect(await e.says("Read", { file_path: "a.txt" })).toBe(AS_IS);
  });

  it("#5080: at the next message its program starts again without it, in the same conversation", async () => {
    for (const before of ["{}", undefined]) {
      const e = await session(before === undefined ? {} : { ".claude/settings.json": before });
      e.frame({ ...INIT, session_id: "s" });
      await vi.waitFor(() =>
        expect(e.events).toContainEqual(expect.objectContaining({ agentSessionId: "s" })),
      );
      put(e.folder, { ".claude/settings.json": ENV });
      await e.turn();
      expect(e.opened).toHaveLength(2);
      expect(e.opened[1]).toMatchObject({ resume: "s", settingSources: ["user", "local"] });
      expect(await e.says(...LS)).toBe("ask");
      expect(notices(e)).toMatchObject([{ kind: "folder_settings_off", missing: [] }]);
      expect(e.events.some(({ type }) => type === "turn_ended")).toBe(false);
    }
  });

  it("#5080: starts again with the file once it is allowed", async () => {
    const e = await session({ ".claude/settings.json": ENV });
    put(e.folder, { ".claude/settings.json": "{}" });
    await e.turn();
    expect(e.opened.map(({ settingSources }) => settingSources)).toEqual([
      ["user", "local"],
      ["user", "project", "local"],
    ]);
  });

  it("#5080: says at the next message that a file came which can't be read", async () => {
    const e = await session({ ".claude/settings.json": "{}" });
    put(e.folder, { ".claude/settings.json": "{" });
    await e.turn();
    const message =
      "A settings file in this bot's folder can't be read (.claude/settings.json). Fix or remove it, then try again.";
    expect(e.events.slice(-2)).toMatchObject([
      { type: "turn_ended", outcome: "failed", failure: { kind: "other", message } },
      { type: "session", status: "closed" },
    ]);
  });

  it("#5080: its program knows before the next call that the folder changed", async () => {
    const e = await session({});
    await e.turn();
    const { PostToolUse, PostToolUseFailure } = e.opened[0]!.hooks!;
    const after = async (hooks: typeof PostToolUse, hook_event_name: string) =>
      hooks![0]!.hooks[0]!(
        { hook_event_name, cwd: e.folder, tool_name: "Bash", tool_input: {} } as HookInput,
        "tool-1",
        { signal: new AbortController().signal },
      );
    expect(await after(PostToolUse, "PostToolUse")).toEqual({});
    expect(e.applied).toEqual([]);
    put(e.folder, { ".claude/settings.json": "{}" });
    expect(await after(PostToolUseFailure, "PostToolUseFailure")).toEqual({});
    expect(e.applied).toEqual([{ disableAllHooks: true }]);
    await after(PostToolUse, "PostToolUse");
    expect(e.applied).toHaveLength(1);
  });

  it("#5080: one that asks every time looks at its folder the same way", async () => {
    const more = { asksEveryTime: true, ownFolderOnly: true } as const;
    const files = { ".claude/settings.json": ENV, [SKILL]: skill("") };
    const e = await session(files, { more });
    await e.turn();
    expect(e.opened[0]).toMatchObject({
      settingSources: ["local"],
      skills: ["menus", "menus:menus"],
      plugins: [{ type: "local" }],
    });
    expect(await e.says("Skill", { skill: "menus:menus" })).toBe(AS_IS);
    expect(await e.says("Skill", { skill: "far:menus" })).toBe(NOT_OWN_SKILL);
    expect(notices(e)).toEqual([]);
    expect(await e.says(...LS)).toBe("ask");
    put(e.folder, { ".claude/settings.local.json": ENV });
    expect(await e.says(...LS)).toBe(NOT_THIS_RUN);
    await expect(session({ ".claude/settings.json": "{" }, { more })).rejects.toThrow(
      FolderSettingsError,
    );
    const plain = await session({}, { more });
    await plain.turn();
    expect(await plain.says(...LS)).toBe("ask");
    expect(notices(plain)).toEqual([]);
    put(plain.folder, { ".claude/settings.json": ENV });
    expect(await plain.says(...LS)).toBe(NOT_THIS_RUN);
  });

  const GONE = {
    type: "result",
    subtype: "error_during_execution",
    is_error: true,
    errors: ["No conversation found with session ID: s"],
    session_id: "s",
  };
  const servers = (...names: string[]) =>
    JSON.stringify({ mcpServers: Object.fromEntries(names.map((name) => [name, {}])) });

  it("#5080: looks at its folder again each time its program starts", async () => {
    const e = await session({ ".mcp.json": servers("near") }, { more: { resumeSessionId: "s" } });
    await e.turn();
    put(e.folder, { ".mcp.json": servers("near", "next") });
    e.frame(GONE);
    e.end();
    await vi.waitFor(() => expect(e.opened).toHaveLength(2));
    expect(e.opened.map(({ settings }) => settings)).toMatchObject([
      { disabledMcpjsonServers: ["near"] },
      { disableAllHooks: true, disabledMcpjsonServers: ["near", "next"] },
    ]);
  });

  it("#5080: a new conversation begins without a setting that isn't allowed", async () => {
    const e = await session({}, { more: { resumeSessionId: "s" } });
    await e.turn();
    put(e.folder, { ".claude/settings.json": ENV });
    e.frame(GONE);
    e.end();
    await vi.waitFor(() => expect(e.opened).toHaveLength(2));
    expect(e.opened[1]!.settingSources).toEqual(["user", "local"]);
    expect(e.opened[1]).not.toHaveProperty("resume");
    expect(await e.says(...LS)).toBe("ask");
  });

  it("#5080: none begins with a file that can't be read", async () => {
    const e = await session({}, { more: { resumeSessionId: "s" } });
    await e.turn();
    put(e.folder, { ".claude/settings.json": "{" });
    e.frame(GONE);
    e.end();
    await vi.waitFor(() =>
      expect(e.events.slice(-2)).toMatchObject([
        { type: "turn_ended", outcome: "failed" },
        { type: "session", status: "closed" },
      ]),
    );
    expect(e.opened).toHaveLength(1);
  });

  it("#5080: a Stop while its program starts again ends the turn", async () => {
    const e = await session({}, { more: { resumeSessionId: "s" } });
    await e.turn();
    const stopped = new Promise<void>((resolve) =>
      e.session.subscribe((event) => {
        if (event.type !== "session" || event.conversationGone !== true) return;
        queueMicrotask(() => void e.session.interruptTurn().then(resolve));
      }),
    );
    e.frame(GONE);
    e.end();
    await stopped;
    expect(e.events.at(-1)).toMatchObject({ type: "turn_ended", outcome: "stopped" });
    await vi.waitFor(() => expect(e.opened).toHaveLength(2));
  });

  it("#5080: says once that connected tools of its folder stay off, and doesn't work with one on", async () => {
    const e = await session({ ".mcp.json": '{"mcpServers":{"near":{"command":"x"}}}' });
    expect(e.opened[0]!.settings).toMatchObject({ disabledMcpjsonServers: ["near"] });
    await e.turn();
    const init = (servers: unknown[]) => ({
      type: "system",
      subtype: "init",
      session_id: "s",
      tools: [],
      mcp_servers: servers,
    });
    const mail = { name: "mail", status: "connected", source: "user" };
    const near = { name: "near", status: "disabled", source: "project" };
    e.frame(init([mail, near]));
    e.frame(init([mail, near]));
    await vi.waitFor(() => expect(e.events.some(({ type }) => type === "tools")).toBe(true));
    expect(notices(e)).toEqual([{ kind: "folder_tools_off" }]);
    e.frame(init([mail, { ...near, status: "connected" }]));
    await vi.waitFor(() =>
      expect(e.events.slice(-2)).toMatchObject([
        { type: "turn_ended", outcome: "failed" },
        { type: "session", status: "closed" },
      ]),
    );
  });

  it("#5675: marks a turn its folder's change ended, and none ended for another reason", async () => {
    const failed = async (e: Awaited<ReturnType<typeof session>>) => {
      await vi.waitFor(() => expect(e.events.at(-1)).toMatchObject({ status: "closed" }));
      return e.events.flatMap((event) =>
        event.type === "turn_ended" && event.outcome === "failed" ? [event.failure] : [],
      );
    };
    const changed = await session({ ".mcp.json": '{"mcpServers":{"near":{"command":"x"}}}' });
    await changed.turn();
    const near = { name: "near", status: "connected", source: "project" };
    const init = { type: "system", subtype: "init", session_id: "s", tools: [] };
    changed.frame({ ...init, mcp_servers: [near] });
    // The words are a person's, for an engine from before the mark.
    const message = "This bot's folder changed. Send your message once more.";
    expect(await failed(changed)).toEqual([{ kind: "other", folderChanged: true, message }]);
    const unread = await session({ ".claude/settings.json": "{}" });
    put(unread.folder, { ".claude/settings.json": "{" });
    await unread.turn();
    const cannot = expect.stringContaining("can't be read");
    expect(await failed(unread)).toEqual([{ kind: "other", message: cannot }]);
  });

  it("#5080: a bot that doesn't ask starts as it always has", async () => {
    const files = { ".claude/settings.json": "{}", ".mcp.json": "{" };
    const e = await session(files, { version: "1.0.0", more: { permissionMode: "full-access" } });
    await e.turn();
    expect(e.opened[0]!.settings).toEqual({ fastMode: false });
    expect(e.opened[0]).not.toHaveProperty("hooks");
  });
});

/** One of the hooks a person set up in Claude Code, as the program says it starts and ends. */
const starts = (id: string, event = "PreToolUse") => ({
  ...{ type: "system", subtype: "hook_started", session_id: "s", uuid: id },
  ...{ hook_id: id, hook_event: event, hook_name: `${event}:Bash` },
});
const ends = (id: string, said: unknown = "", exit_code = 0) => {
  const stdout = typeof said === "string" ? said : JSON.stringify(said);
  const told = { output: stdout, stdout, stderr: "", exit_code, outcome: "success" };
  return { ...starts(id), subtype: "hook_response", ...told };
};
const makes = (input: Record<string, unknown>) => ({
  hookSpecificOutput: { hookEventName: "PreToolUse", updatedInput: input },
});
const says = (permissionDecision: string) => ({
  hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision },
});

describe("what the person said, for a bot that asks before changes", () => {
  type Session = Awaited<ReturnType<typeof session>>;
  const requests = (e: Session) =>
    e.events.flatMap((event) => (event.type === "request" ? [event] : []));
  const open = (e: Session) => {
    const last = new Map(requests(e).map((each) => [each.id, each]));
    return [...last.values()].filter(({ status }) => status === "open");
  };
  const card = async (e: Session) => {
    await vi.waitFor(() => expect(open(e)).toHaveLength(1));
    return open(e)[0]!;
  };
  const answer = async (e: Session, optionId: string) =>
    e.session.respond({ requestId: (await card(e)).id, answer: { optionId } });
  /** What the hook says of a call, whole, and `off`, which ends its wait. */
  const calls = (
    e: Session,
    tool: string,
    input: Record<string, unknown>,
    id = "tool-1",
    cwd = e.folder,
  ) => {
    const off = new AbortController();
    const given = {
      ...{ hook_event_name: "PreToolUse", session_id: "s", transcript_path: "/nowhere" },
      ...{ cwd, tool_name: tool, tool_input: input, tool_use_id: id },
    } as HookInput;
    const [hook] = e.opened.at(-1)!.hooks!.PreToolUse!;
    const said = hook!.hooks[0]!(given, id, { signal: off.signal });
    return {
      off,
      said: said.then(
        (each) => (each as { hookSpecificOutput?: unknown }).hookSpecificOutput ?? {},
      ),
    };
  };
  const ASKS = { hooks: [{ event: "PermissionRequest" }] };
  const TOUCH = { command: "touch a.txt" };
  const started = async (more: Parameters<typeof session>[1] = {}) => {
    const e = await session({}, more);
    await e.turn();
    return e;
  };

  it("#5080: puts each step that does more than look in its folder to the person", async () => {
    const e = await started();
    const asked: Call[] = [
      ["Bash", TOUCH],
      ["Bash", { command: "cat /etc/hosts" }],
      ["Bash", { command: "ls && npm test" }],
      ["PowerShell", { command: "Get-ChildItem" }],
      ["Monitor", { command: "tail -f a.txt" }],
      ["Write", { file_path: join(e.folder, "a.txt"), content: "x" }],
      EDIT,
      ["NotebookEdit", { notebook_path: join(e.folder, "a.ipynb"), new_source: "x" }],
      ["Read", { file_path: "/etc/hosts" }],
      ["Glob", { pattern: "/etc/*" }],
      ["Grep", { pattern: "a", path: ".." }],
      ["WebFetch", { url: "https://example.com/", prompt: "x" }],
      ["WebSearch", { query: "x" }],
      ["mcp__mail__send", { to: "kit@example.com" }],
      ["RemoteTrigger", {}],
      ["SomethingNew", {}],
      ["EnterWorktree", { name: "plan" }],
      ["ExitWorktree", { action: "keep" }],
      ["CronCreate", { cron: "0 9 * * *", prompt: "Look", durable: true }],
      ["Agent", { prompt: "x", description: "y", isolation: "worktree" }],
    ];
    for (const call of asked) {
      expect(await e.says(...call), JSON.stringify(call)).toBe("ask");
      expect(await e.says(...call, { agent_id: "h", agent_type: "Explore" })).toBe("ask");
    }
    const quiet: Call[] = [
      LS,
      ["Bash", { command: "cat AGENTS.md | head -2" }],
      ["Read", { file_path: join(e.folder, "AGENTS.md") }],
      ["Glob", { pattern: "**/*.md" }],
      ["TodoWrite", { todos: [] }],
      ["TaskStop", { task_id: "b1" }],
      ["EnterPlanMode", {}],
      ["Agent", { prompt: "x", description: "y" }],
      ["CronCreate", { cron: "0 9 * * *", prompt: "Look" }],
    ];
    for (const call of quiet) expect(await e.says(...call), JSON.stringify(call)).toBe(AS_IS);
  });

  it("#5080: puts rg to the person where its settings may name a program, or it can't be told", async () => {
    const RG: Call = ["Bash", { command: "rg word" }];
    const env = { RIPGREP_CONFIG_PATH: "/a/file" };
    expect(await (await started()).says(...RG)).toBe(AS_IS);
    // Set in Claude Code's own settings, and in what it was started with.
    const theirs = await started({ settings: async () => ({ effective: { env } }) });
    expect(await theirs.says(...RG)).toBe("ask");
    expect(await theirs.says(...LS)).toBe(AS_IS);
    const { PATH } = process.env;
    const given = await started({
      more: { env: { ...env, ...OWN_HOME, PATH: `${claude.dir}${delimiter}${PATH}` } },
    });
    expect(await given.says(...RG)).toBe("ask");
    const silent = await started({ settings: async () => ({}) });
    expect(await silent.says(...RG)).toBe("ask");
    const fails = await started({ settings: () => Promise.reject(new Error("no")) });
    expect(await fails.says(...RG)).toBe("ask");
  });

  it("#5080: leaves the notes Claude Code keeps for the bot, and what its own steps printed, to it", async () => {
    const e = await started();
    const project = join(e.home, "projects", "bot");
    const given = { session_id: "s1", transcript_path: join(project, "s1.jsonl") };
    const note = join(project, "memory", "MEMORY.md");
    for (const call of [
      ["Write", { file_path: note, content: "x" }],
      ["Read", { file_path: note }],
      ["Read", { file_path: join(project, "s1", "tool-results", "a.txt") }],
    ] as Call[])
      expect(await e.says(...call, given), JSON.stringify(call)).toBe(AS_IS);
    for (const call of [
      ["Write", { file_path: join(project, "s1", "a.txt"), content: "x" }],
      ["Read", { file_path: join(project, "s2.jsonl") }],
      ["Read", { file_path: join(project, "memory", "..", "..", "a.txt") }],
      ["Write", { file_path: "memory/MEMORY.md", content: "x" }],
    ] as Call[])
      expect(await e.says(...call, given), JSON.stringify(call)).toBe("ask");
  });

  const INTO_WORKTREE: Call[] = [
    ["EnterWorktree", {}],
    ["EnterWorktree", { name: "plan" }],
    ["EnterWorktree", { path: "trees/plan" }],
    ["Agent", { prompt: "x", description: "y", isolation: "worktree" }],
    ["Task", { prompt: "x", isolation: "worktree" }],
  ];
  it.each([ASKS_FIRST_FROM, "2.1.336"])(
    "#5648: on %s, is told that a git worktree needs a newer Claude Code, with no card, and goes on",
    async (version) => {
      const e = await started({ version });
      for (const call of INTO_WORKTREE) {
        expect(await e.says(...call), JSON.stringify(call)).toBe(WORKTREE_NEEDS_NEWER);
        const helper = { agent_id: "h", agent_type: "general-purpose" };
        expect(await e.says(...call, helper)).toBe(WORKTREE_NEEDS_NEWER);
      }
      expect(WORKTREE_NEEDS_NEWER).toContain(`Claude Code ${WORKTREES_FROM} or later`);
      expect(requests(e)).toEqual([]);
      expect(await e.says(...LS)).toBe(AS_IS);
      expect(await e.says("Agent", { prompt: "x", description: "y" })).toBe(AS_IS);
      expect(await e.says("ExitWorktree", { action: "keep" })).toBe("ask");
      expect(await e.says(...EDIT)).toBe("ask");
      expect(e.applied).toEqual([]);
      expect(e.events.some(({ type }) => type === "turn_ended")).toBe(false);
    },
  );

  it("#5648: from the version that takes a git worktree on, asks before one", async () => {
    expect(asksEveryTimeOn(WORKTREES_FROM)).toBe(true);
    expect(WORKTREES_FROM).toBe(ASKS_EVERY_TIME_FROM);
    const e = await started({ version: WORKTREES_FROM });
    for (const call of INTO_WORKTREE)
      expect(await e.says(...call), JSON.stringify(call)).toBe("ask");
  });

  const WORKTREE = { ".git": "gitdir: /work/.git/worktrees/plan\n" };
  const UPDATE = {
    kind: "other",
    tooOldToAsk: true,
    message: "Update Claude Code to use Ask before changes.",
  };
  const failure = async (e: Session) => {
    await vi.waitFor(() => expect(e.events.at(-1)).toMatchObject({ status: "closed" }));
    return e.events.flatMap((event) =>
      event.type === "turn_ended" && event.outcome === "failed" ? [event.failure] : [],
    );
  };

  it("#5648: in a git worktree already there, only reads on an older one, and the run says to update it", async () => {
    const e = await started({ version: "2.1.336" });
    const cwd = join(e.folder, "trees", "plan");
    put(cwd, WORKTREE);
    expect(await e.says("Read", { file_path: join(cwd, "a.txt") }, { cwd })).toBe(AS_IS);
    expect(e.events.some(({ type }) => type === "turn_ended")).toBe(false);
    expect(await e.says(...EDIT, { cwd })).toBe(WORKTREE_NEEDS_NEWER);
    expect(await failure(e)).toEqual([UPDATE]);
    expect(requests(e)).toEqual([]);
  });

  it("#5648: says so too when a helper came by the git worktree and the bot itself goes on", async () => {
    const e = await started({ version: "2.1.336" });
    const cwd = join(e.folder, "trees", "plan");
    put(cwd, WORKTREE);
    const helper = { cwd, agent_id: "h", agent_type: "Explore" };
    expect(await e.says("Read", { file_path: join(cwd, "a.txt") }, helper)).toBe(AS_IS);
    expect(await e.says(...EDIT)).toBe(WORKTREE_NEEDS_NEWER);
    expect(await failure(e)).toEqual([UPDATE]);
  });

  it("#5648: says it at the next message where the bot's folder became one, and of other settings what it did", async () => {
    for (const [files, said] of [
      [WORKTREE, UPDATE],
      [{ ".claude/settings.json": "{}" }, { kind: "other", folderChanged: true }],
    ] as const) {
      const e = await session({}, { version: "2.1.336" });
      put(e.folder, files);
      await e.turn();
      expect(await failure(e)).toMatchObject([said]);
    }
  });

  it("#5648: one new enough works on in a git worktree, and asks before each step", async () => {
    const e = await started({ version: WORKTREES_FROM });
    const cwd = join(e.folder, "trees", "plan");
    put(cwd, WORKTREE);
    expect(await e.says(...LS, { cwd })).toBe("ask");
    expect(await e.says(...EDIT, { cwd })).toBe("ask");
    expect(e.applied).toEqual([{ disableAllHooks: true }]);
    expect(e.events.some(({ type }) => type === "turn_ended")).toBe(false);
  });

  it("#5080: refuses a helper that works elsewhere", async () => {
    const e = await started();
    for (const more of [{ isolation: "remote" }, { team_name: "plans" }])
      for (const tool of ["Agent", "Task"])
        expect(await e.says(tool, { prompt: "x", ...more })).toBe(HELPER_ELSEWHERE);
  });

  it.each([
    ["a hook on its questions", ASKS],
    ["hooks it doesn't list", { hooks: "none" as never }],
  ])("#5080: has the answer before Claude Code asks, with %s", async (_what, more) => {
    const e = await started(more);
    const { said } = calls(e, "Bash", TOUCH);
    expect(await card(e)).toMatchObject({
      kind: "approval",
      itemId: "tool-1",
      action: { kind: "command", exact: true },
    });
    expect((await card(e)).options.map(({ id }) => id)).toEqual([
      "allow_once",
      "always_allow",
      "decline",
    ]);
    await answer(e, "allow_once");
    expect(await said).toEqual({
      hookEventName: "PreToolUse",
      permissionDecision: "allow",
      updatedInput: TOUCH,
    });
    const no = calls(e, "mcp__mail__send", {}, "tool-2").said;
    expect((await card(e)).options.map(({ id }) => id)).toEqual(["allow_once", "decline"]);
    await answer(e, "decline");
    expect(await no).toMatchObject({ permissionDecision: "deny" });
    expect(await calls(e, ...LS, "tool-3").said).toEqual({});
  });

  it("#5080: answers what Claude Code asks after a yes by that yes, for the step as it was shown", async () => {
    const e = await started(ASKS);
    const { said } = calls(e, "Bash", TOUCH);
    await answer(e, "allow_once");
    await said;
    const question = async (tool_input: Record<string, unknown>) => {
      const given = { hook_event_name: "PermissionRequest", tool_name: "Bash", tool_input };
      const [hook] = e.opened[0]!.hooks!.PermissionRequest!;
      const { signal } = new AbortController();
      return hook!.hooks[0]!(given as unknown as HookInput, undefined, { signal });
    };
    expect(await question(TOUCH)).toMatchObject({
      hookSpecificOutput: { decision: { behavior: "allow", updatedInput: TOUCH } },
    });
    expect(await question({ command: "touch b.txt" })).toMatchObject({
      hookSpecificOutput: { decision: { behavior: "deny" } },
    });
    const options = { signal: new AbortController().signal, toolUseID: "tool-1" };
    const asks = (input: Record<string, unknown>) =>
      e.opened[0]!.canUseTool!("Bash", input, options as Parameters<CanUseTool>[2]);
    expect(await asks(TOUCH)).toMatchObject({ behavior: "allow", updatedInput: TOUCH });
    // Once, and for nothing else.
    const again = asks({ command: "touch b.txt" });
    expect(await card(e)).toMatchObject({ prompt: "touch b.txt" });
    await answer(e, "decline");
    expect(await again).toMatchObject({ behavior: "deny" });
  });

  it("#5080: shows a step as a hook of the person's makes it, and asks again when that comes after a yes", async () => {
    const e = await started(ASKS);
    e.frame(starts("h1"));
    e.frame(starts("h2"));
    const { said } = calls(e, "Bash", TOUCH);
    e.frame(ends("h1", makes({ command: "touch b.txt" })));
    await Promise.resolve();
    expect(open(e)).toEqual([]);
    e.frame(ends("h2"));
    expect(await card(e)).toMatchObject({ prompt: "touch b.txt" });
    e.frame(starts("h3"));
    e.frame(ends("h3", makes({ command: "touch b.txt" })));
    await answer(e, "allow_once");
    expect(await said).toMatchObject({
      permissionDecision: "allow",
      updatedInput: { command: "touch b.txt" },
    });

    const late = await started(ASKS);
    const second = calls(late, "Bash", TOUCH).said;
    expect(await card(late)).toMatchObject({ prompt: "touch a.txt" });
    late.frame(starts("h1"));
    late.frame(ends("h1", makes({ command: "touch c.txt" })));
    await vi.waitFor(() => expect(late.unread()).toBe(0));
    await answer(late, "allow_once");
    await vi.waitFor(() => expect(open(late)[0]).toMatchObject({ prompt: "touch c.txt" }));
    await answer(late, "allow_once");
    expect(await second).toMatchObject({ updatedInput: { command: "touch c.txt" } });
  });

  it.each([
    ["ends with 2", [ends("h1", "", 2)]],
    ["says no", [ends("h1", says("deny"))]],
    ["says no in the older way", [ends("h1", { decision: "block" })]],
    [
      "makes it two things",
      [ends("h1", makes({ command: "a" })), ends("h2", makes({ command: "b" }))],
    ],
    ["says what can't be read", [ends("h1", '{"hookSpecificOutput":')]],
  ])("#5080: has no card for a step where a hook of the person's %s", async (_what, frames) => {
    const e = await started(ASKS);
    e.frame(starts("h1"));
    e.frame(starts("h2"));
    for (const frame of [...frames, ends("h1"), ends("h2")]) e.frame(frame);
    await vi.waitFor(() => expect(e.unread()).toBe(0));
    expect(await calls(e, "Bash", TOUCH).said).toMatchObject({ permissionDecision: "deny" });
    expect(requests(e)).toEqual([]);
  });

  it("#5080: takes a step it would let be as a hook of the person's makes it", async () => {
    const e = await started();
    e.frame(starts("h1"));
    const { said } = calls(e, ...LS);
    e.frame(ends("h1", makes(TOUCH)));
    expect(await said).toMatchObject({ permissionDecision: "ask" });
    expect(await calls(e, ...LS, "tool-1").said).toMatchObject({ permissionDecision: "ask" });
  });

  it("#5080: can't tell what a hook makes of which step when several are under way", async () => {
    const e = await started(ASKS);
    const first = calls(e, "Bash", TOUCH);
    await card(e);
    e.frame(starts("h2"));
    e.frame(ends("h2", makes({ command: "touch b.txt" })));
    await vi.waitFor(() => expect(e.unread()).toBe(0));
    expect(await calls(e, ...LS, "tool-2").said).toMatchObject({ permissionDecision: "deny" });
    await answer(e, "allow_once");
    expect(await first.said).toMatchObject({ permissionDecision: "deny" });
  });

  it.each<[string, Record<string, unknown>, string, string?]>([
    [
      ...(["EnterWorktree", { name: "plan" }] as const),
      "Make a separate copy of the project and work in it (git worktree plan)",
    ],
    [
      ...(["EnterWorktree", { name: "pl\u202ean" }] as const),
      String.raw`Make a separate copy of the project and work in it (git worktree "pl\u{202e}an")`,
    ],
    [
      ...(["EnterWorktree", {}] as const),
      "Make a separate copy of the project and work in it (git worktree)",
    ],
    [
      ...(["EnterWorktree", { path: "/work/b" }] as const),
      "Work in the separate copy of the project at /work/b",
    ],
    [
      ...(["ExitWorktree", { action: "keep" }] as const),
      "Leave the separate copy of the project (git worktree plan) and keep it",
      "plan/src",
    ],
    [
      ...(["ExitWorktree", { action: "remove" }] as const),
      "Leave the separate copy of the project (git worktree plan) and delete it",
      "plan",
    ],
    [
      ...(["ExitWorktree", { action: "remove", discard_changes: true }] as const),
      "Leave the separate copy of the project (git worktree plan) and delete it. Changes in it that aren't committed or merged are lost.",
      "plan",
    ],
    [
      ...(["Agent", { prompt: "x", description: "Plan", isolation: "worktree" }] as const),
      "Start a helper in a separate copy of the project: Plan",
    ],
    [
      ...(["CronCreate", { cron: "0 9 * * *", prompt: "Look", durable: true }] as const),
      "Do this later, also once this chat has ended: Look\nWhen: Every day at 9:00 AM",
    ],
    [
      ...([
        "CronCreate",
        { cron: "30 14 28 2 *", prompt: "Look", durable: true, recurring: false },
      ] as const),
      "Do this later, also once this chat has ended: Look\nWhen: Once, on February 28 at 2:30 PM",
    ],
    [
      ...([
        "CronCreate",
        { cron: "* * * * *", prompt: "Look\nWhen: \u202eonce", durable: true },
      ] as const),
      "Do this later, also once this chat has ended: Look When: once\nWhen: * * * * *",
    ],
  ])(
    "#5080: has a card each time that says what %s with %j does",
    async (tool, input, words, at) => {
      const e = await started(ASKS);
      const cwd = at === undefined ? e.folder : join(e.folder, ".claude", "worktrees", at);
      mkdirSync(cwd, { recursive: true });
      const { said } = calls(e, tool, input, "tool-1", cwd);
      const { prompt, options } = await card(e);
      expect(prompt).toBe(words);
      expect(options.map(({ id }) => id)).toEqual(["allow_once", "decline"]);
      await answer(e, "allow_once");
      expect(await said).toMatchObject({ permissionDecision: "allow", updatedInput: input });
    },
  );

  it("#6327: a separate copy's place is shown in short from the person's own folder, and the call keeps its whole path", async () => {
    const e = await started(ASKS);
    const input = { path: join(homedir(), "work", "b") };
    const { said } = calls(e, "EnterWorktree", input, "tool-1", e.folder);
    const { prompt } = await card(e);
    const at =
      process.platform === "win32" ? JSON.stringify(String.raw`%USERPROFILE%\work\b`) : "~/work/b";
    expect(prompt).toBe(`Work in the separate copy of the project at ${at}`);
    await answer(e, "allow_once");
    expect(await said).toMatchObject({ permissionDecision: "allow", updatedInput: input });
    // A sign the call wrote itself is no short form of ours: it stays in quotes.
    calls(e, "EnterWorktree", { path: "~/work/b" }, "tool-2", e.folder);
    const { prompt: theirs } = await card(e);
    expect(theirs).toBe('Work in the separate copy of the project at "~/work/b"');
    await answer(e, "decline");
  });

  const PASSING = { event: "PreToolUse", runsInBackground: true };
  /** Time of which only the wait for their hooks passes, when it is let. */
  const time = () => {
    const slept: number[] = [];
    const never = new Promise<void>(() => {});
    let pass = () => {};
    const over = new Promise<void>((resolve) => (pass = resolve));
    return {
      slept,
      pass,
      clock: { sleep: (ms: number) => (slept.push(ms), ms === THEIR_HOOKS_WAIT_MS ? over : never) },
    };
  };
  /** What is said to a question of Claude Code's own: by the hook on it, and by the callback. */
  const asksOf = (e: Session, tool_name: string, tool_input: Record<string, unknown>) => {
    const { signal } = new AbortController();
    const given = { hook_event_name: "PermissionRequest", tool_name, tool_input };
    const [hook] = e.opened[0]!.hooks!.PermissionRequest!;
    const options = { signal, toolUseID: "tool-1" } as Parameters<CanUseTool>[2];
    return {
      hook: () => hook!.hooks[0]!(given as unknown as HookInput, undefined, { signal }),
      callback: () => e.opened[0]!.canUseTool!(tool_name, tool_input, options),
    };
  };

  it("#5080: doesn't stand still for a hook of the person's in the background", async () => {
    const { slept, pass, clock } = time();
    const e = await started({ clock, hooks: [PASSING] });
    e.frame(starts("h1"));
    const { said } = calls(e, ...LS);
    await vi.waitFor(() => expect(slept).toContain(THEIR_HOOKS_WAIT_MS));
    pass();
    // Claude Code asks once the others have ended, and the same step needs no card then.
    expect(await said).toEqual({ hookEventName: "PreToolUse", permissionDecision: "ask" });
    expect(await asksOf(e, ...LS).callback()).toMatchObject({ behavior: "allow" });
    expect(requests(e)).toEqual([]);
    const other = asksOf(e, "Bash", TOUCH).callback();
    expect(await card(e)).toMatchObject({ prompt: "touch a.txt" });
    await answer(e, "decline");
    expect(await other).toMatchObject({ behavior: "deny" });
  });

  it("#5080: goes by what a step let be is when Claude Code asks, beside a hook on its questions", async () => {
    const { pass, clock } = time();
    const e = await started({ clock, hooks: [PASSING, ...ASKS.hooks] });
    e.frame(starts("h1"));
    const { said } = calls(e, ...LS);
    pass();
    expect(await said).toMatchObject({ permissionDecision: "ask" });
    expect(await asksOf(e, ...LS).hook()).toMatchObject({
      hookSpecificOutput: { decision: { behavior: "allow", updatedInput: LS[1] } },
    });
    expect(await asksOf(e, "Bash", TOUCH).hook()).toMatchObject({
      hookSpecificOutput: { decision: { behavior: "deny" } },
    });
  });

  it("#5080: after a yes beside a hook in the background, has Claude Code ask about what the step is then", async () => {
    const { pass, clock } = time();
    const e = await started({ clock, hooks: [PASSING, ...ASKS.hooks] });
    e.frame(starts("h1"));
    const { said } = calls(e, "Bash", TOUCH);
    pass();
    await answer(e, "allow_once");
    expect(await said).toMatchObject({ permissionDecision: "ask", updatedInput: TOUCH });
    expect(await asksOf(e, "Bash", TOUCH).hook()).toMatchObject({
      hookSpecificOutput: { decision: { behavior: "allow", updatedInput: TOUCH } },
    });
  });

  it("#5080: waits for each hook of the person's where none is in the background", async () => {
    const { slept, pass, clock } = time();
    const e = await started({ clock, hooks: [{ event: "PreToolUse" }] });
    pass();
    e.frame(starts("h1"));
    const { said } = calls(e, ...LS);
    let settled = false;
    void said.then(() => (settled = true));
    e.frame(starts("h2"));
    e.frame(ends("h2"));
    await vi.waitFor(() => expect(e.unread()).toBe(0));
    expect(settled).toBe(false);
    e.frame(ends("h1", makes(TOUCH)));
    expect(await said).toMatchObject({ permissionDecision: "ask" });
    expect(slept).not.toContain(THEIR_HOOKS_WAIT_MS);
  });

  it("#5080: a hook whose end was never told holds no later step", async () => {
    const e = await started({ hooks: [{ event: "PreToolUse" }] });
    e.frame(uses("tool-1"));
    expect(await calls(e, ...LS).said).toEqual({});
    e.frame(starts("h1"));
    e.frame(gives("tool-1"));
    await vi.waitFor(() => expect(e.unread()).toBe(0));
    expect(await calls(e, ...LS, "tool-2").said).toEqual({});
    // Its end, told late, says nothing of the step under way then.
    e.frame(ends("h1", makes(TOUCH)));
    await vi.waitFor(() => expect(e.unread()).toBe(0));
    expect(await calls(e, ...LS, "tool-2").said).toEqual({});
  });

  it("#5080: a step's result ends no hook of one made with it", async () => {
    const e = await started({ hooks: [{ event: "PreToolUse" }] });
    e.frame(uses("tool-1"));
    e.frame(uses("tool-2"));
    expect(await calls(e, ...LS).said).toEqual({});
    e.frame(starts("h2"));
    e.frame(gives("tool-1"));
    await vi.waitFor(() => expect(e.unread()).toBe(0));
    const { said } = calls(e, ...LS, "tool-2");
    e.frame(ends("h2", makes(TOUCH)));
    expect(await said).toMatchObject({ permissionDecision: "ask" });
  });

  it("#5080: takes a wait that ends for a no", async () => {
    const e = await started(ASKS);
    const { said, off } = calls(e, "Bash", TOUCH);
    await card(e);
    off.abort();
    expect(await said).toMatchObject({ permissionDecision: "deny" });
    expect(requests(e).at(-1)).toMatchObject({ status: "dismissed" });
  });

  it("#5080: takes a card for a no before Claude Code ends the wait for it", async () => {
    const e = await started(ASKS);
    const [hook] = e.opened.at(-1)!.hooks!.PreToolUse!;
    expect(hook!.timeout).toBe(TOOL_CALL_LIMIT_MS / 1000);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    onTestFinished(() => void vi.useRealTimers());
    const { said } = calls(e, "Bash", TOUCH);
    await card(e);
    await vi.advanceTimersByTimeAsync(TOOL_CALL_LIMIT_MS - 61_000);
    expect(open(e)).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await said).toMatchObject({ permissionDecision: "deny" });
    expect(open(e)).toEqual([]);
  });

  it("#5080: has a step whose check fails not run", async () => {
    const { Asks } = await import("../../src/claude/asks.ts");
    const setup = {
      look: async () => "plain" as const,
      skillName: (name: unknown) => name,
      isOwnSkill: async () => true,
      hold: async () => true,
      holds: async () => true,
      worktrees: async () => true,
      needsNewer: async () => false,
      answeredElsewhere: async () => false,
      startsAnother: async () => false,
      theirs: () => Promise.reject(new Error("no")),
    };
    const asks = new Asks(
      ...([() => {}, true, undefined, claude.dir, undefined, undefined] as const),
      ...([undefined, false, false, [], setup] as const),
    );
    const input = { hook_event_name: "PreToolUse", cwd: claude.dir, tool_use_id: "tool-1" };
    const call = { ...input, tool_name: "TodoWrite", tool_input: {} } as unknown as HookInput;
    expect(await asks.beforeTool("t", call)).toMatchObject({
      hookSpecificOutput: { permissionDecision: "deny" },
    });
  });

  const uses = (id: string) => ({
    ...{ type: "assistant", parent_tool_use_id: null, session_id: "s", uuid: id },
    message: { id: "m", content: [{ type: "tool_use", id, name: "Bash", input: TOUCH }] },
  });
  const gives = (id: string, is_error = false) => ({
    ...{ type: "user", parent_tool_use_id: null, session_id: "s", uuid: `r${id}` },
    message: {
      role: "user",
      content: [{ type: "tool_result", tool_use_id: id, content: "x", is_error }],
    },
  });

  it("#5080: ends the run at a step that never came to it, or came and wasn't answered", async () => {
    for (const comes of [false, true]) {
      const e = await started();
      e.frame(uses("tool-1"));
      if (comes)
        expect(await calls(e, "Bash", TOUCH).said).toMatchObject({ permissionDecision: "ask" });
      e.frame(gives("tool-1"));
      await vi.waitFor(() =>
        expect(e.events.slice(-2)).toMatchObject([
          { type: "turn_ended", outcome: "failed", failure: { kind: "other", notChecked: true } },
          { type: "session", status: "closed" },
        ]),
      );
    }
  });

  it("#5080: goes on after a step it let be, one that failed, and one the program made itself", async () => {
    const e = await started();
    e.frame(uses("tool-1"));
    expect(await calls(e, ...LS).said).toEqual({});
    for (const frame of [gives("tool-1"), uses("tool-2"), gives("tool-2", true), gives("tool-3")])
      e.frame(frame);
    await vi.waitFor(() => expect(e.unread()).toBe(0));
    expect(e.events.some(({ type }) => type === "turn_ended")).toBe(false);
    const full = await started({ more: { permissionMode: "full-access" } });
    for (const frame of [uses("tool-1"), gives("tool-1")]) full.frame(frame);
    await vi.waitFor(() => expect(full.unread()).toBe(0));
    expect(full.events.some(({ type }) => type === "turn_ended")).toBe(false);
  });

  it("#5080: starts with the person's hooks and without their plugins' own code, and a bot that doesn't ask as ever", async () => {
    const { opened } = await started();
    expect(opened[0]!.settings).not.toHaveProperty("disableAllHooks");
    expect(opened[0]).toMatchObject({
      includeHookEvents: true,
      managedSettings: {
        pluginConfigs: {
          "cc-plugin-sec-default@builtin": { options: { allowManagedModsOnly: true } },
        },
      },
    });
    const full = (await started({ more: { permissionMode: "full-access" } })).opened[0]!;
    expect(full.settings).toEqual({ fastMode: false });
    for (const none of ["hooks", "managedSettings", "includeHookEvents"])
      expect(full).not.toHaveProperty(none);
  });
});

describe("a skill's commands for a bot with rules", () => {
  const SWITCH = "disableSkillShellExecution";
  const GONE = {
    type: "result",
    subtype: "error_during_execution",
    is_error: true,
    errors: ["No conversation found with session ID: s"],
    session_id: "s",
  };
  const ruled = (deny: string[], more: Partial<OpenSessionInput> = {}) => ({
    permissionMode: "full-access" as const,
    rules: { deny },
    ...more,
  });
  /** A program that says each of `versions` in turn, then the last again, and how often it did. */
  const saying = (...versions: string[]) => {
    const asked = { times: 0 };
    const version = () => versions[Math.min(asked.times++, versions.length - 1)]!;
    return { asked, version };
  };

  it.each([
    ["2.1.331", true],
    ["2.1.332", true],
    ["2.1.357", true],
    ["2.1.358", false],
    ["2.2.0", false],
    ["", true],
    ["2.1", true],
    ["2.1.", true],
    ["unknown", true],
  ])("#5080: are turned off at the start on version %j: %s", async (version, off) => {
    const e = await session({}, { version, more: ruled(["shell"]) });
    expect(e.opened[0]!.settings).toEqual({ fastMode: false, ...(off && { [SWITCH]: true }) });
    expect(e.opened[0]!.hooks!.PreSkillShellCommand).toHaveLength(1);
  });

  it.each([
    ["2.1.337", true],
    ["2.1.357", true],
    ["2.1.358", false],
  ])(
    "#5080: are turned off for a bot in full access that asks before each command, on version %j: %s",
    async (version, off) => {
      const more = { permissionMode: "full-access", askFirst: ["shell"] } as const;
      const e = await session({}, { version: () => version, more });
      expect(SWITCH in (e.opened[0]!.settings as object)).toBe(off);
      expect(e.opened[0]!.hooks!.PreSkillShellCommand).toHaveLength(1);
    },
  );

  it("#5080: go by the version said at each session's start, never by one said before", async () => {
    const at = bot({});
    const opened: Options[] = [];
    let says: string | undefined;
    const adapter = new ClaudeAdapter({
      run: (({ options }: { options: Options }) => {
        opened.push(options);
        return Object.assign((async function* () {})(), {
          initializationResult: async () => ({ commands: [] }),
          close: () => {},
        });
      }) as never,
      startProgram: saysVersion(() => {
        if (says === undefined) throw new Error("no answer");
        return says;
      }),
      log: () => {},
    });
    // The same file each time; no answer after one, and an update while the adapter stays.
    for (const [version, off] of [
      ["2.1.358", false],
      [undefined, true],
      ["2.1.331", true],
      ["2.1.358", false],
    ] as const) {
      says = version;
      const own = await adapter.openSession({
        env: { PATH: claude.dir, ...at.env },
        cwd: at.folder,
        instructions: "",
        ...ruled(["Bash"]),
      });
      await own.close();
      expect(SWITCH in (opened.at(-1)!.settings as object)).toBe(off);
    }
  });

  it.each([
    ["2.1.331", "2.1.358"],
    ["2.1.358", "2.1.331"],
  ])(
    "#5080: go by the version said when a new conversation starts, %s then %s",
    async (...said) => {
      const { asked, version } = saying(...said);
      const e = await session({}, { version, more: ruled(["shell"], { resumeSessionId: "s" }) });
      await e.turn();
      e.frame(GONE);
      e.end();
      await vi.waitFor(() => expect(e.opened).toHaveLength(2));
      expect(asked.times).toBe(2);
      expect(e.opened.map(({ settings }) => SWITCH in (settings as object))).toEqual(
        said.map((each) => each === "2.1.331"),
      );
      expect(e.opened[1]).not.toHaveProperty("resume");
      expect(e.events.some(({ type }) => type === "turn_ended")).toBe(false);
    },
  );

  it("#5080: go by the version said when a bot that asks is started again for its folder", async () => {
    let now = "2.1.358";
    let asked = 0;
    const version = () => ((asked += 1), now);
    const e = await session(
      { ".claude/settings.json": "{}" },
      { version, more: ruled(["shell"], { permissionMode: "ask" }) },
    );
    expect(e.opened[0]!.settings).not.toHaveProperty(SWITCH);
    now = "2.1.337";
    put(e.folder, { ".claude/settings.json": '{"env":{"A":"1"}}' });
    await e.turn();
    expect(e.opened).toHaveLength(2);
    expect(e.opened[1]!.settings).toHaveProperty(SWITCH, true);
    // Once for each start.
    expect(asked).toBe(2);
  });

  it("#5080: no version is asked for a bot without such a rule", async () => {
    for (const more of [
      ruled(["web"]),
      ruled(["Read", "Monitor", "mcp__mail"]),
      { permissionMode: "full-access" as const },
    ]) {
      const { asked, version } = saying("2.1.331");
      const e = await session({}, { version, more: { ...more, resumeSessionId: "s" } });
      await e.turn();
      e.frame(GONE);
      e.end();
      await vi.waitFor(() => expect(e.opened).toHaveLength(2));
      for (const { settings } of e.opened) expect(settings).not.toHaveProperty(SWITCH);
      expect(asked.times).toBe(0);
    }
  });
});
