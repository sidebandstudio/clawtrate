// What a person forbids in OpenCode's own settings, behind the rules of a bot that asks first. The
// rules are decided here as OpenCode decides them: no OpenCode runs.

import { describe, expect, it } from "vitest";
import {
  chatAgents,
  endsWith,
  rulesOf,
  theirNo,
  withTheirNo,
  type OpenCodeRule,
  type OpenCodeRules,
} from "../../src/acp/opencode-rules.ts";
import { OPENCODE_PERMISSIONS } from "../../src/acp/opencode.ts";
import { agentsSent, configSent, CUT, HOME, type OpenCodeSettings } from "./opencode-answers.ts";

const OURS = OPENCODE_PERMISSIONS.ask!;
const read = new Map<string, RegExp>();
const patternOf = (pattern: string) => {
  const parts = pattern.replace(/[.+^${}()|[\]\\]/gu, "\\$&").replaceAll("*", ".*");
  const whole = parts.replaceAll("?", ".").replace(/ \.\*$/u, "( .*)?");
  return new RegExp(`^${whole}$`, "su");
};
const matches = (pattern: string, value: string) => {
  if (!read.has(pattern)) read.set(pattern, patternOf(pattern));
  return read.get(pattern)!.test(value);
};
/** What the last rule that matches says of `call` on `target`. */
const decided = (rules: readonly OpenCodeRule[], call: string, target: string) =>
  rules.findLast((rule) => matches(rule.permission, call) && matches(rule.pattern, target))?.action;
const kept = (name: string) => name.startsWith("clawtrate_");
/** What a person with these settings forbids, by what OpenCode answers of them. */
const noOf = (settings: OpenCodeSettings, chats = ["build"], agents = agentsSent(settings)) =>
  theirNo(configSent(settings), agents, chats, [HOME]);
/** The bot's rules for a person with these settings, read as OpenCode reads them. */
const both = (settings: OpenCodeSettings) => {
  const rules = withTheirNo(OURS, noOf(settings)!, kept);
  return rulesOf(JSON.parse(JSON.stringify(rules)));
};
const forAll = (permission: OpenCodeRules) => both({ permission });

describe("a person's no in OpenCode's settings, for a bot that asks first", () => {
  it("#5080: holds for a file, a command and a tool, and the rest stays the bot's", () => {
    const rules = forAll({
      read: { "*": "allow", "secrets/*": "deny" },
      bash: { "*": "allow", "rm *": "deny" },
      webfetch: "deny",
      "notes_*": "deny",
    });
    expect(decided(rules, "read", "secrets/a.txt")).toBe("deny");
    expect(decided(rules, "read", "a.txt")).toBe("allow");
    expect(decided(rules, "bash", "rm -r x")).toBe("deny");
    expect(decided(rules, "bash", "git push")).toBe("ask");
    expect(decided(rules, "webfetch", "https://example.com")).toBe("deny");
    expect(decided(rules, "notes_send", "*")).toBe("deny");
    expect(decided(rules, "edit", "a.txt")).toBe("ask");
  });

  it("#5080: what is let through after a no is up to the bot's rules", () => {
    const rules = forAll({ "*": "deny", bash: "allow", grep: "allow", edit: { "src/*": "allow" } });
    expect(decided(rules, "bash", "git push")).toBe("ask");
    expect(decided(rules, "grep", "word")).toBe("allow");
    expect(decided(rules, "edit", "src/a.ts")).toBe("ask");
    expect(decided(rules, "edit", "a.ts")).toBe("deny");
    expect(decided(rules, "read", "a.ts")).toBe("deny");
    // The bot's own tools, which OpenCode's settings know nothing of.
    expect(decided(rules, "clawtrate_computer", "*")).toBe("allow");
    expect(decided(rules, "clawtrate_message_bot", "*")).toBe("deny");
  });

  it("#5080: never gives the bot helpers or another agent", () => {
    const rules = forAll({ edit: "deny", task: "allow", "plan_*": "allow", "t*": "allow" });
    for (const call of ["task", "plan_enter", "plan_exit"])
      expect(decided(rules, call, "mine"), call).toBe("deny");
  });

  it("#5080: a file that keeps secrets by its name asks", () => {
    for (const rules of [rulesOf(OURS), forAll({ bash: "deny", read: "allow" })]) {
      for (const file of [".env", "app/.env", "app/.env.local"])
        expect(decided(rules, "read", file), file).toBe("ask");
      for (const file of [".env.example", "notes.txt"])
        expect(decided(rules, "read", file), file).toBe("allow");
    }
  });

  it("#5080: is theirs for every chat and for the agents their own chats run on", () => {
    const deny = (tool: string): OpenCodeSettings => ({ permission: { [tool]: "deny" } });
    const plan = { permission: { bash: "allow", edit: "deny", webfetch: "allow" } };
    const mine = { name: "Mine", permission: { read: "deny" } };
    const agent = { build: { permission: { bash: "deny" } }, mine, plan };
    const on = (...chats: string[]) =>
      noOf({ ...deny("webfetch"), agent }, chats)!.map((rule) => rule.permission);
    expect(on("build")).toEqual(["webfetch", "bash"]);
    expect(on("Mine")).toEqual(["webfetch", "read"]);
    // Of the second only what it forbids.
    expect(on("Mine", "plan")).toEqual(["webfetch", "read", "edit"]);
    expect(on()).toEqual(["webfetch"]);
  });

  it("#5080: those are the first OpenCode lists that can run a chat, and plan with build off", () => {
    const [mine, plan] = [
      { name: "mine", mode: "all" },
      { name: "plan", mode: "primary" },
    ];
    const listed = [
      { name: "helper", mode: "subagent" },
      { name: "title", mode: "primary", hidden: true },
      { name: "ours", mode: "primary" },
      mine,
      plan,
    ];
    const chats = (agents: object[], named?: string) => chatAgents(agents, ["ours"], named);
    expect(chats([{ name: "build", mode: "primary" }, ...listed])).toEqual(["build"]);
    expect(chats(listed)).toEqual(["mine", "plan"]);
    expect(chats(listed, "mine")).toEqual(["mine"]);
    expect(chats(listed.slice(0, 4))).toEqual(["mine"]);
    expect(chats([plan, mine])).toEqual(["plan"]);
    expect(chats(listed.slice(0, 3))).toEqual([]);
  });

  it("#5080: without one, or with all let through after it, the bot's rules are as they are", () => {
    for (const permission of [
      undefined,
      "allow",
      { bash: "allow", read: "ask" },
      { bash: "deny", "*": "allow" },
    ] as OpenCodeSettings["permission"][])
      expect(noOf({ ...(permission !== undefined && { permission }) })).toEqual([]);
    expect(withTheirNo(OURS, [], kept)).toBe(OURS);
  });

  it("#5080: whatever they write, their no holds, and nothing more is let through than the bot's rules do", () => {
    // The same numbers in each run.
    let seed = 7;
    const pick = <T>(of: readonly T[]): T => {
      seed = (seed * 48_271) % 2_147_483_647;
      return of[seed % of.length]!;
    };
    const names = ["*", "**", "bash", "ba*", "bas?", "read", "r*", "edit", "webfetch", "task"];
    names.push("notes_*", "*_send", "clawtrate_computer", "12", "webfetch *");
    const patterns = ["*", "**", "a*", "*.env", "rm *", "rm", "12", "a?", "src/*", "~/x"];
    const actions = ["allow", "ask", "deny"];
    const table = () =>
      Object.fromEntries(
        Array.from({ length: 1 + (pick([0, 1, 2, 3]) as number) }, () => [
          pick(names),
          pick([true, false])
            ? pick(actions)
            : Object.fromEntries(
                Array.from({ length: pick([1, 2, 3]) }, () => [pick(patterns), pick(actions)]),
              ),
        ]),
      );
    const calls = ["bash", "read", "edit", "webfetch", "task", "notes_send", "glob", "12"];
    const targets = ["a", "ab", ".env", "rm x", "rm", "12", "src/b", "*"];
    const strict = ["allow", "ask", "deny"];
    const own = rulesOf(OURS);
    let forbidden = 0;
    for (let round = 0; round < 800; round += 1) {
      const config = { permission: table(), agent: { build: { permission: table() } } };
      const theirs = [...rulesOf(config.permission), ...rulesOf(config.agent.build.permission)];
      const rules = both(config);
      for (const call of calls)
        for (const target of targets) {
          const now = decided(rules, call, target);
          const no = decided(theirs, call, target) === "deny";
          const least = no ? "deny" : decided(own, call, target)!;
          if (no) forbidden += 1;
          if (strict.indexOf(now!) < strict.indexOf(least))
            expect.fail(`${now}, not ${least}: ${JSON.stringify([config, call, target])}`);
        }
    }
    expect(forbidden).toBeGreaterThan(3_000);
  });

  const HOLDS: [string, OpenCodeRules, [string, string, string][]][] = [
    [
      "a tool, with the rest allowed",
      { "*": "allow", bash: "deny" },
      [
        ["bash", "ls", "deny"],
        ["edit", "a.txt", "ask"],
        ["read", "a.txt", "allow"],
      ],
    ],
    [
      "changing files, with the rest asked about",
      { "*": "ask", edit: "deny" },
      [
        ["edit", "a.txt", "deny"],
        ["bash", "ls", "ask"],
      ],
    ],
    [
      "two tools, with the rest allowed",
      { "*": "allow", edit: "deny", webfetch: "deny" },
      [
        ["edit", "a.txt", "deny"],
        ["webfetch", "https://example.com", "deny"],
        ["bash", "ls", "ask"],
      ],
    ],
    [
      "one command of a table",
      { "*": "allow", bash: { "*": "ask", "rm *": "deny" } },
      [
        ["bash", "rm -r x", "deny"],
        ["bash", "ls", "ask"],
      ],
    ],
    [
      "everything but one tool",
      { "*": "deny", read: "allow" },
      [
        ["read", "a.txt", "allow"],
        ["bash", "ls", "deny"],
        ["notes_send", "*", "deny"],
      ],
    ],
    [
      "everything but two",
      { "*": "deny", read: "allow", bash: "allow" },
      [
        ["read", "a.txt", "allow"],
        ["bash", "ls", "ask"],
        ["edit", "a.txt", "deny"],
      ],
    ],
    [
      "tools by the start of their name",
      { "notes_*": "deny", "*": "allow", bash: "deny", "shelf_*": "deny" },
      [
        ["shelf_add", "*", "deny"],
        ["bash", "ls", "deny"],
        ["notes_send", "*", "ask"],
      ],
    ],
    [
      "files in the person's home folder",
      { "*": "allow", read: { "*": "allow", "~/keys/*": "deny", "$HOME/b": "deny" } },
      [
        ["read", "~/keys/a", "deny"],
        ["read", "$HOME/b", "deny"],
        ["read", "a.txt", "allow"],
      ],
    ],
    [
      "other folders",
      { "*": "ask", external_directory: { "*": "deny", "/shared/*": "allow" } },
      [
        ["external_directory", "/other/a", "deny"],
        ["external_directory", "/shared/a", "ask"],
      ],
    ],
    [
      "the folder OpenCode cuts long output into, where it adds no rule of its own",
      { "*": "ask", external_directory: { [CUT]: "deny", "/shared/*": "allow" } },
      [
        ["external_directory", CUT, "deny"],
        ["external_directory", "/shared/a", "ask"],
      ],
    ],
  ];
  it.each(HOLDS)(
    "#5080: what the person forbids holds, in the order they wrote it: %s",
    (_, permission, calls) => {
      const others = { permission: { webfetch: "ask", "*": "ask" } };
      const settings: OpenCodeSettings[] = [
        { permission },
        { agent: { build: { permission } } },
        { ...others, agent: { build: { permission } } },
        { permission, agent: { build: { permission: { "x_*": "ask", grep: "allow" } } } },
      ];
      for (const each of settings) {
        const rules = both(each);
        for (const [call, target, action] of calls)
          expect(decided(rules, call, target), JSON.stringify([each, call])).toBe(action);
      }
    },
  );

  const rule = (permission: string, action: string, pattern = "*") => ({
    ...{ permission, pattern, action },
  });
  it("#5080: a rule written for every chat and again for an agent keeps both its places", () => {
    const permission = { "*": "ask", webfetch: "deny", "x_*": "allow" };
    expect(noOf({ permission, agent: { build: { permission } } })).toEqual([
      rule("webfetch", "deny"),
      rule("x_*", "allow"),
    ]);
    const again = { webfetch: "deny", bash: "allow" };
    expect(noOf({ permission, agent: { build: { permission: again } } })).toEqual([
      ...[rule("webfetch", "deny"), rule("x_*", "allow")],
      ...[rule("webfetch", "deny"), rule("bash", "allow")],
    ]);
  });

  it("#5080: what OpenCode's own rules forbid isn't the person's", () => {
    const settings = { permission: { "*": "ask", webfetch: "deny" } };
    for (const chats of [["build"], ["plan"], ["build", "plan"]])
      expect(noOf(settings, chats), chats.join()).toEqual([rule("webfetch", "deny")]);
  });

  it("#5080: rules from an older table of tools and from OPENCODE_PERMISSION are theirs too", () => {
    // OpenCode puts the table's before the others, and the variable's into them.
    const tools = { webfetch: "deny", "notes_*": "allow" };
    const permission = { ...tools, "*": "ask", edit: "deny", ...{ "shelf_*": "deny" } };
    const rules = both({ permission });
    for (const [call, action] of [
      ["edit", "deny"],
      ["shelf_add", "deny"],
      ["webfetch", "ask"],
      ["bash", "ask"],
    ] as const)
      expect(decided(rules, call, "x"), call).toBe(action);
  });

  it("#5080: can't be told when no agent has just these rules last, and needn't be with none that forbids", () => {
    const no: OpenCodeSettings = {
      permission: { "*": "ask", edit: "deny" },
      agent: { build: { permission: { bash: "ask" } } },
    };
    const yes: OpenCodeSettings = { ...no, permission: { "*": "ask", edit: "allow" } };
    const others: ((rules: OpenCodeRule[]) => unknown)[] = [
      (rules) => [...rules, rule("bash", "allow")],
      (rules) => rules.slice(0, -2),
      (rules) => rules.filter(({ permission }) => permission !== "edit"),
      (rules) => rules.slice(-3),
      (rules) => rules.map((each) => ({ ...each, action: "ask" })),
      (rules) => [...rules, "bash"],
      () => undefined,
      () => [],
    ];
    for (const [index, change] of others.entries())
      for (const [settings, said] of [
        [no, undefined],
        [yes, []],
      ] as const) {
        const agents = agentsSent(settings).map((each) => ({
          ...each,
          permission: change(each.permission),
        }));
        expect(noOf(settings, ["build"], agents as never), String(index)).toEqual(said);
      }
    expect(noOf(no, ["build"], [])).toBeUndefined();
    expect(noOf(no, ["gone"])).toBeUndefined();
  });

  it("#5080: is a table only where OpenCode takes one", () => {
    const rules = withTheirNo(
      OURS,
      noOf({ permission: { "*": { "http://a*": "deny" }, webfetch: "ask" } })!,
      kept,
    );
    for (const name of ["todowrite", "question", "webfetch", "websearch", "doom_loop"])
      if (name in rules) expect(typeof rules[name], name).toBe("string");
  });

  it("#5080: counts as taken only whole, last and in order, with a home folder written out", () => {
    const given = { bash: "ask", read: { "*": "allow", "~/a/*": "deny", "$HOME/b": "deny" } };
    const finished = rulesOf(given).map((rule) => ({
      ...rule,
      pattern: rule.pattern.replace(/^(~|\$HOME)/u, "/people/otto"),
    }));
    const homes = ["/people/otto"];
    const more = { permission: "x", pattern: "*", action: "ask" };
    expect(endsWith([more, ...finished], given, homes)).toBe(true);
    expect(endsWith([...finished, more], given, homes)).toBe(false);
    expect(endsWith(finished.slice(1), given, homes)).toBe(false);
    expect(endsWith(finished.toReversed(), given, homes)).toBe(false);
    expect(endsWith(finished, given, ["/people/other"])).toBe(false);
  });
});
