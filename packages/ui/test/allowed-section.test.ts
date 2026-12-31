// Settings › Allowed without asking: what each bot of the computer in use does without asking, as
// the engine's record gives it, and who may take it away.
import {
  initialState,
  type Bot,
  type BotBinding,
  type BotHome,
  type ClawtrateBridge,
  type ClawtrateState,
  type EngineAgent,
  type KeptRules,
} from "@clawtrate/core";
import { createRequire } from "node:module";
import type * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AllowedSection } from "../src/bots/AllowedSection.tsx";
import { BotRules } from "../src/bots/BotRules.tsx";
import { BridgeProvider } from "../src/bridge.tsx";
import { askOffer, keptRuleRow } from "../src/bots/rule-words.ts";
import { listDay } from "../src/format.ts";

// Drawn once on the server: a store's snapshot is its current one.
vi.mock("react", async (importOriginal) => {
  const react = await importOriginal<typeof React>();
  return {
    ...react,
    useSyncExternalStore: <T>(
      subscribe: (listener: () => void) => () => void,
      get: () => T,
      server?: () => T,
    ) => react.useSyncExternalStore(subscribe, get, server ?? get),
  };
});

type Instance = {
  children: (Instance | string)[];
  props: Record<string, unknown>;
  findAllByProps(props: Record<string, unknown>): Instance[];
};
type Renderer = { root: Instance; update(element: unknown): void; unmount(): void };
// The renderer the phone app's tests use, taken from where it is installed.
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown, options: { createNodeMock(): unknown }): Renderer;
  act(work: () => Promise<void> | void): Promise<void>;
};

const bot = (id: string, name: string, more: Partial<Bot> = {}): Bot =>
  ({ id, name, permissions: "ask", ...more }) as Bot;

/** Those bots run on Kiro, which decides by itself when it asks. */
const onKiro = (...bots: string[]): Pick<ClawtrateState, "engineAgents" | "accounts"> => ({
  engineAgents: [{ agent: "kiro", canAskFirst: false }] as EngineAgent[],
  accounts: {
    ...initialState.accounts,
    bindings: bots.map((botId) => ({ botId, provider: "kiro" })) as BotBinding[],
  },
});

/** The page over `bots`, on the engine with `scopes`. */
function draw(
  bots: Bot[],
  scopes = ["read", "operate", "manage", "owner"],
  homes?: BotHome[],
  more: Partial<ClawtrateState> = {},
) {
  const state: ClawtrateState = {
    ...initialState,
    ...more,
    bots,
    connection: {
      ...initialState.connection,
      status: "connected",
      engine: true,
      computer: "studio",
      scopes,
      canManage: scopes.includes("manage"),
    },
    ...(homes && { botHomes: homes }),
  };
  const bridge = {
    getState: () => state,
    subscribe: () => () => {},
  } as unknown as ClawtrateBridge;
  const html = renderToStaticMarkup(
    createElement(BridgeProvider, {
      bridge,
      children: createElement(AllowedSection, { bots, announce: () => {}, onClose: () => {} }),
    }),
  );
  return {
    text: html
      .replace(/<[^>]*>/g, " ")
      .replace(/\s+/g, " ")
      .trim(),
    /** Each Remove by its name, and whether it can be pressed. */
    removes: [...html.matchAll(/<button[^>]*aria-label="Remove from ([^"]*)"[^>]*>/g)].map(
      ([tag, name]) => [name, !tag.includes("disabled")],
    ),
    links: [...html.matchAll(/class="link-button"[^>]*>([^<]*)</g)].map(([, name]) => name),
  };
}

const COMMAND = { kind: "command", command: "git status" } as const;
const SEARCH = { kind: "tool", tool: "WebSearch" } as const;
const AT = new Date(new Date().getFullYear(), 5, 14, 12).getTime();

/** The page kept open over Scout, whose folder's entries `answer` gives, and moved between engines. */
function open(
  answer: (engine: string) => Promise<KeptRules>,
  remove?: () => Promise<never>,
  permissions: Bot["permissions"] = "ask",
  /** On an agent that decides by itself when it asks. */
  decides = false,
  more: Partial<Bot> = {},
) {
  const said: string[] = [];
  // The keyboard is on the Remove pressed while its row is there, and then nowhere until it is put.
  let keyboard: { isConnected: boolean } | "heading" | null = null;
  vi.stubGlobal("document", {
    get activeElement() {
      return typeof keyboard === "string" || keyboard?.isConnected ? keyboard : null;
    },
    querySelector: () => ({ focus: () => void (keyboard = "heading") }),
    getElementById: () => ({}),
  });
  const on = (gatewayId: string, target: number): ClawtrateState => ({
    ...initialState,
    bots: [bot("scout", "Scout", { permissions, keptAlways: ["claude"], ...more })],
    ...(decides && onKiro("scout")),
    connection: {
      ...initialState.connection,
      status: "connected",
      engine: true,
      gatewayId,
      target,
      connectedAt: target,
      scopes: ["read", "operate", "manage", "owner"],
      canManage: true,
    },
  });
  let state = on("studio", 1);
  const listeners = new Set<() => void>();
  const bridge = {
    getState: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    invoke: ({ type }: { type: string }) =>
      type === "removeKeptRule" && remove ? remove() : answer(state.connection.gatewayId!),
  } as unknown as ClawtrateBridge;
  const text = (node: Instance | string): string =>
    typeof node === "string" ? node : node.children.map(text).join(" ");
  return {
    said,
    async draw() {
      await act(async () => {
        tree = create(
          createElement(BridgeProvider, {
            bridge,
            children: createElement(AllowedSection, {
              bots: state.bots,
              announce: (line) => said.push(line),
              onClose: () => {},
            }),
          }),
          {
            createNodeMock: () => ({
              querySelectorAll: () =>
                typeof keyboard !== "string" && keyboard?.isConnected ? [keyboard] : [],
            }),
          },
        );
      });
    },
    goTo: (engine: string, target: number) =>
      act(async () => {
        state = on(engine, target);
        for (const listener of listeners) listener();
      }),
    press: (label: string) =>
      act(async () => {
        const named = () => tree!.root.findAllByProps({ "aria-label": label });
        const [button] = named();
        keyboard = {
          get isConnected() {
            return named().length > 0;
          },
        };
        (button!.props.onClick as () => void)();
      }),
    text: () => text(tree!.root).replace(/\s+/g, " ").trim(),
    keyboard: () => keyboard,
  };
}

let tree: Renderer | null = null;
afterEach(async () => {
  if (tree) await act(() => tree!.unmount());
  tree = null;
  vi.unstubAllGlobals();
});

describe("#4315: Settings › Allowed without asking", () => {
  it("#7288: a saved file change stays removable but says it does not apply while Only these files is set", () => {
    const file = { kind: "file_change" as const, path: "/work/notes.md" };
    const allowed = [file, COMMAND];
    const rules = {
      deny: [],
      writeOnly: ["notes.md"],
      status: { deny: {}, writeOnly: "enforced" },
    };
    const held = draw([bot("ada", "Ada", { allowed, rules })]);
    expect(held.text).toContain(
      "Change notes.md /work/notes.md This answer doesn’t apply while Only these files is on. Blocked by a rule Remove",
    );
    expect(held.text).toContain("Run a command git status Remove");
    expect(held.removes).toEqual([
      ["Ada: Change notes.md: /work/notes.md", true],
      ["Ada: Run a command: git status", true],
    ]);
    expect(draw([bot("ada", "Ada", { allowed })]).text).toContain(
      "Change notes.md /work/notes.md Remove",
    );
  });

  it("#4315: lists each bot that has any, with its day, or Earlier where the record can't say", () => {
    const { text, removes } = draw([
      bot("pip", "Pip", { allowed: [COMMAND, SEARCH], allowedAt: [AT, null] }),
      bot("otto", "Otto", { allowed: [COMMAND] }),
      bot("wren", "Wren"),
    ]);
    expect(text).toContain(
      `Pip Run a command git status ${listDay(AT)} Remove Search the web Every search. Earlier Remove`,
    );
    // An engine from before says no times: the row shows none.
    expect(text).toContain("Otto Run a command git status Remove");
    expect(text).not.toContain("Wren");
    expect(text).not.toContain("Nothing yet");
    expect(removes).toEqual([
      ["Pip: Run a command: git status", true],
      ["Pip: Search the web: Every search.", true],
      ["Otto: Run a command: git status", true],
    ]);
  });

  it("#8079: only removing the unblocked permission says Scout will ask again", async () => {
    const page = open(async () => ({ rules: [], hash: "a" }), undefined, "ask", false, {
      allowed: [COMMAND, SEARCH],
      rules: { deny: ["shell"], status: { deny: { shell: "enforced" } } },
    });
    await page.draw();
    expect(page.text()).toContain("Remove one to take back that answer.");
    await page.press("Remove from Scout: Run a command: git status");
    await page.press("Remove from Scout: Search the web: Every search.");
    expect(page.said).toEqual(["Removed", "Scout asks again next time"]);
  });

  it("#8079: a blocked read offers Remove without promising another prompt", () => {
    const pip = bot("pip", "Pip", {
      allowed: [{ kind: "tool", tool: "Read" }],
      rules: { deny: ["Read"], status: { deny: { Read: "enforced" } } },
    });
    const { text, removes } = draw([pip]);
    expect(text).toContain("Read any file Every file. Blocked by a rule Remove");
    expect(text).not.toMatch(/asks? again/i);
    expect(removes).toEqual([["Pip: Read any file: Every file.", true]]);
  });

  it("#7290: a rule replaces only the blocked permission’s date and leaves Remove available", () => {
    const rules = { deny: ["shell"], status: { deny: { shell: "enforced" } } };
    const pip = bot("pip", "Pip", { allowed: [COMMAND, SEARCH], allowedAt: [AT, AT], rules });
    const { text, removes } = draw([pip]);
    expect(text).toContain(
      `git status Blocked by a rule Remove Search the web Every search. ${listDay(AT)} Remove`,
    );
    expect(removes).toEqual([
      ["Pip: Run a command: git status", true],
      ["Pip: Search the web: Every search.", true],
    ]);
    expect(draw([{ ...pip, rules: { deny: [], status: { deny: {} } } }]).text).toContain(
      `git status ${listDay(AT)} Remove`,
    );
    const older = bot("pip", "Pip", { allowed: [COMMAND], rules });
    expect(draw([older], ["read"]).text).toContain("git status Blocked by a rule Remove");
    expect(draw([older], ["read"]).removes).toEqual([["Pip: Run a command: git status", false]]);
  });

  it("#7292: a bot working elsewhere still names the home computer on its only saved answer", () => {
    const away = draw([bot("pip", "Pip", { allowed: [COMMAND], worksOn: "other" })]);
    expect(away.text).toContain("Run a command git status Only on studio Remove");
    expect(away.removes).toEqual([["Pip: Run a command: git status (Only on studio)", true]]);
    expect(draw([bot("pip", "Pip", { allowed: [COMMAND] })]).text).not.toContain("Only on");
  });

  it("#4315: a bot that may use the Mac has a row for it, which only the owner can remove", () => {
    const bots = [bot("pip", "Pip", { canUseMac: true, allowed: [COMMAND], allowedAt: [AT] })];
    expect(draw(bots).removes).toEqual([
      ["Pip: Use this Mac", true],
      ["Pip: Run a command: git status", true],
    ]);
    expect(draw(bots, ["read", "operate", "manage"]).removes).toEqual([
      ["Pip: Use studio", false],
      ["Pip: Run a command: git status", true],
    ]);
    expect(draw(bots, ["read", "operate"]).removes).toEqual([
      ["Pip: Use studio", false],
      ["Pip: Run a command: git status", false],
    ]);
  });

  it("#4657: a bot on View only that may use the Mac is said to see it, not to use it", () => {
    const seeing = bot("pip", "Pip", { canUseMac: true, macLevel: "view" });
    const using = bot("otto", "Otto", { canUseMac: true, macLevel: "control" });
    expect(draw([seeing, using]).removes).toEqual([
      ["Pip: See this Mac", true],
      ["Otto: Use this Mac", true],
    ]);
    expect(draw([seeing], ["read", "operate"]).removes).toEqual([["Pip: See studio", false]]);
  });

  it("#4315: says which bots never ask, each a link, also when nothing is allowed", () => {
    const free = (id: string, name: string) => bot(id, name, { permissions: "full" });
    const { text, links } = draw([free("pip", "Pip"), free("otto", "Otto"), bot("wren", "Wren")]);
    expect(text).toContain("Nothing yet. When you answer Always allow, it shows here.");
    expect(text).toMatch(/Pip and Otto never ask: Ask before changes is off for them\.$/u);
    expect(links).toEqual(["Pip", "Otto"]);
    expect(draw([bot("wren", "Wren")]).text).not.toContain("never ask");
  });

  it("#6492: a bot with Ask before changes off and a rule to ask is never said not to ask, and one with no rule still is", () => {
    const lead = bot("lead", "Lead", {
      permissions: "full",
      askFirst: ["mcp__clawtrate__message_bot"],
      allowed: [COMMAND],
    });
    const pip = bot("pip", "Pip", { permissions: "full" });
    const { text, links } = draw([lead, pip, bot("wren", "Wren")]);
    expect(links).toEqual(["Pip", "Lead"]);
    expect(text).toContain("Answered with Always allow. Remove one to take back that answer.");
    expect(text).toMatch(/Pip\s* never asks: Ask before changes is off\./u);
    expect(text).toMatch(
      /Ask before changes is off for Lead\s*\. A rule can still make it ask\.$/u,
    );
    expect(text).not.toMatch(/Lead\s* never|asks again/u);
    // The rule taken away: it never asks, as any other bot with the switch off.
    const gone = draw([{ ...lead, askFirst: [] }]).text;
    expect(gone).toMatch(/Lead\s* never asks: Ask before changes is off\.$/u);
    expect(gone).not.toContain("A rule can still");
    // With the switch on, a rule changes none of it.
    const on = draw([{ ...lead, permissions: "ask" }]).text;
    expect(on).toContain("Remove one and that bot asks again.");
    expect(on).not.toContain("A rule can still");
  });

  it("#4315: with several computers the top line names the one in use", () => {
    const home = (id: string, name: string, current: boolean): BotHome => ({
      id,
      name,
      current,
      connected: true,
      bots: [],
      tasksByBot: {},
    });
    const homes = [home("a", "this Mac", false), home("b", "studio", true)];
    const bots = [bot("pip", "Pip", { allowed: [COMMAND] })];
    expect(draw(bots, undefined, homes).text).toMatch(/^On studio: Answered with Always allow\./u);
    expect(draw(bots).text).toMatch(/^Answered with Always allow\./u);
    // With nothing to remove, there is no top line.
    expect(draw([], undefined, homes).text).toMatch(/^Nothing yet\./u);
  });

  it("#4315: says that Claude Code may keep things of its own, also for a bot with nothing else", () => {
    const line = (name: string) =>
      `Claude Code may also keep things you always allowed ${name} in an older Clawtrate. They aren't listed here.`;
    // Someone who may not change bots can't have them listed.
    const scopes = ["read", "operate"];
    const kept = { keptAlways: ["claude"] };
    const under = draw([bot("pip", "Pip", { allowed: [COMMAND], ...kept })], scopes).text;
    expect(under.replaceAll("&#x27;", "'")).toMatch(new RegExp(`Remove ${line("Pip")}$`, "u"));
    const alone = draw([bot("otto", "Otto", kept)], scopes);
    expect(alone.text.replaceAll("&#x27;", "'")).toBe(`Otto ${line("Otto")}`);
    expect(alone.removes).toEqual([]);
    // Nor can those of a bot on another computer.
    expect(draw([bot("otto", "Otto", { ...kept, worksOn: "studio" })]).text).toBe(alone.text);
  });

  it("#4443: says nothing of what Claude Code kept until its folder was looked in", () => {
    expect(draw([bot("otto", "Otto", { keptAlways: ["claude"] })]).text).toBe("");
  });

  it("#5080: what Claude Code kept is said not to count while the bot asks, and only then", async () => {
    const line = "These no longer count while Scout asks before changes.";
    const kept = () => Promise.resolve({ rules: ["Bash(npm test)"], hash: "a" });
    const asking = open(kept);
    await asking.draw();
    expect(asking.text()).toContain(line);
    await act(() => tree!.unmount());
    const free = open(kept, undefined, "full");
    await free.draw();
    expect(free.text()).toContain("npm test");
    expect(free.text()).not.toContain(line);
  });

  it("#5080: on an agent that decides by itself when it asks, the list is said not to change that", () => {
    const line = "Kiro decides by itself when it asks, whatever is on this list.";
    const again = "Remove one and that bot asks again.";
    const otto = bot("otto", "Otto", { allowed: [COMMAND] });
    const pip = bot("pip", "Pip", { allowed: [SEARCH] });
    const alone = draw([otto], undefined, undefined, onKiro("otto"));
    expect(alone.text).toContain(line);
    expect(alone.text).not.toContain(again);
    expect(alone.removes).toEqual([["Otto: Run a command: git status", true]]);
    // Beside a bot that asks first, only Otto's rows have the line.
    const both = draw([pip, otto], undefined, undefined, onKiro("otto")).text;
    expect(both).toContain(again);
    expect(both.split(line)).toHaveLength(2);
    expect(both.indexOf(line)).toBeGreaterThan(both.indexOf("Otto"));
    expect(draw([pip, otto]).text).not.toContain(line);
    // The Mac is Clawtrate's own to ask about.
    const mac = draw([bot("otto", "Otto", { canUseMac: true })], undefined, undefined, {
      ...onKiro("otto"),
    }).text;
    expect(mac).toContain(again);
    expect(mac).not.toContain(line);
  });

  it("#5080: a bot on such an agent isn't said to never ask", () => {
    const free = (id: string, name: string) => bot(id, name, { permissions: "full" });
    const { text, links } = draw(
      [free("pip", "Pip"), free("otto", "Otto")],
      undefined,
      undefined,
      onKiro("otto"),
    );
    expect(text).toMatch(/Pip never asks: Ask before changes is off\.$/u);
    expect(links).toEqual(["Pip"]);
  });

  it("#5080: and the bot's own Rules say the same over its list", () => {
    const rules = (decides: string | undefined) =>
      renderToStaticMarkup(
        createElement(BridgeProvider, {
          bridge: {
            getState: () => initialState,
            subscribe: () => () => {},
          } as unknown as ClawtrateBridge,
          children: createElement(BotRules, {
            bot: bot("otto", "Otto", { allowed: [COMMAND] }),
            name: "Otto",
            agent: "kiro",
            decides,
            admin: true,
            changed: { rules: null, allowed: null },
            save: async () => {},
            remove: async () => {},
            onBack: () => {},
          }),
        }),
      );
    expect(rules("kiro")).toContain(
      "Answered with Always allow. Kiro decides by itself when it asks, whatever is on this list.",
    );
    expect(rules("kiro")).not.toContain("asks again");
    expect(rules(undefined)).toContain("Remove one and Otto asks again.");
  });

  it("#4320: Rules marks each Ask first row as the engine says it holds: Enforced, Bypassable with what makes it hold, or Not known yet", () => {
    const list = ["mcp__clawtrate__message_bot", "mcp__mail__send"];
    /** The words of each Ask first row for a bot of whose list the engine says `status`. */
    const rows = (status?: string) => {
      const all = {
        tools: ["message_bot"],
        on: { claude: ["own", "connected", "shell", "web"] },
      };
      const otto = bot("otto", "Otto", {
        askFirst: list,
        canAsk: { connected: true },
        ...(status && { askStatus: Object.fromEntries(list.map((each) => [each, status])) }),
      });
      const page = renderToStaticMarkup(
        createElement(BridgeProvider, {
          bridge: { getState: () => initialState } as unknown as ClawtrateBridge,
          children: createElement(BotRules, {
            bot: otto,
            name: "Otto",
            agent: "claude",
            decides: undefined,
            admin: true,
            changed: { rules: null, allowed: null },
            save: async () => {},
            ask: {
              offer: askOffer(otto, "claude", all)!,
              t3Code: false,
              save: async () => {},
              look: async () => {},
            },
            remove: async () => {},
            onBack: () => {},
          }),
        }),
      );
      const [, asked = ""] = page.split('data-testid="bot-ask-first-tools"');
      return asked
        .slice(0, asked.indexOf("</ul>"))
        .split("<li")
        .slice(1)
        .map((row) => ({
          tone: /data-tone="(\w+)"/u.exec(row)?.[1],
          said: [...row.matchAll(/>([^<>]+)</gu)].map(([, text]) => text),
        }));
    };
    const both = (tone: string | undefined, ...words: string[]) => [
      { tone, said: ["Message another bot", "Starts a task with that bot.", ...words, "Remove"] },
      { tone, said: ["Use mail to send", ...words, "Remove"] },
    ];
    expect(rows("enforced")).toEqual(both("ok", "Enforced"));
    expect(rows("bypassable")).toEqual(
      both(
        "warn",
        "Bypassable",
        "Holds once Otto has Only these files and asks before running programs.",
      ),
    );
    expect(rows("unknown")).toEqual(both(undefined, "Not known yet"));
    expect(rows()).toEqual(both(undefined, "Not known yet"));
  });

  it("#5080: what Claude Code kept isn't said to count or not on such an agent", async () => {
    const kept = () => Promise.resolve({ rules: ["Bash(npm test)"], hash: "a" });
    const page = open(kept, undefined, "ask", true);
    await page.draw();
    expect(page.text()).toContain("npm test");
    expect(page.text()).not.toContain("These no longer count");
  });

  it("#4443: going to another computer with a bot of the same name shows nothing of the first one's, nor an answer that comes in late", async () => {
    const answers: { engine: string; give: (rule: string) => Promise<void> }[] = [];
    let refuse = () => {};
    const page = open(
      (engine) =>
        new Promise((resolve) => {
          answers.push({
            engine,
            give: (rule) => act(async () => resolve({ rules: [rule], hash: engine })),
          });
        }),
      () => new Promise((_, reject) => (refuse = () => reject(new Error("The file changed.")))),
    );
    await page.draw();
    await answers[0]!.give("Bash(npm test)");
    expect(page.text()).toContain("Scout");
    expect(page.text()).toContain("npm test");
    // The other computer's Scout, before its own entries are read.
    await page.goTo("laptop", 2);
    expect(page.text()).toBe("");
    await answers[1]!.give("Bash(git pull)");
    expect(page.text()).toContain("git pull");
    expect(page.text()).not.toContain("npm test");
    // Back, and away again before the first one has answered.
    await page.goTo("studio", 3);
    await page.goTo("laptop", 4);
    expect(answers.map(({ engine }) => engine)).toEqual(["studio", "laptop", "studio", "laptop"]);
    await answers[3]!.give("Bash(git push)");
    await answers[2]!.give("Bash(npm run build)");
    expect(page.text()).toContain("git push");
    expect(page.text()).not.toContain("npm");
    // Nor is it kept for when the app is back there: that is read again, and only once, also when a
    // Remove pressed on the other one is refused by then.
    await page.press("Remove from Scout: Run a command: git push");
    await page.goTo("studio", 5);
    expect(page.text()).not.toContain("npm run build");
    await act(async () => refuse());
    expect(answers).toHaveLength(5);
  });

  it("#4443: a bot whose Remove was refused stays with its error when nothing is left to list, on its own computer only", async () => {
    let rules = ["Bash(npm test)"];
    const page = open(
      () => Promise.resolve({ rules, hash: "a" }),
      () => {
        rules = [];
        return Promise.reject(new Error("The file changed."));
      },
    );
    await page.draw();
    await page.press("Remove from Scout: Run a command: npm test");
    expect(page.text()).toBe("Scout The file changed.");
    expect(page.keyboard()).toBe("heading");
    await page.goTo("laptop", 2);
    expect(page.text()).not.toContain("The file changed.");
    expect(page.text()).toContain("Nothing yet.");
  });

  it.each([
    ["Bash(npm test)", "Run a command", "npm test"],
    ["PowerShell(Get-Date)", "Run a command", "Get-Date"],
    ["Bash(echo a) (b)", "Run a command", "echo a) (b"],
    ["WebSearch", "Search the web", "Every search."],
    ["WebFetch", "Open web pages", "Every site."],
    ["WebFetch(domain:example.com)", "Open web pages", "Only on example.com."],
    ["Read", "Read files", "Every file."],
    ["Grep(//tmp/notes/**)", "Read files", "//tmp/notes/**"],
  ])("#4443: %s reads as %s", (rule, title, detail) => {
    expect(keptRuleRow(rule)).toEqual({ title, detail });
  });

  it.each([
    ...["Bash", "Bash()", "Bash(npm run *)", "Bash(npm run build:*)", "Bash(echo \\(a\\))"],
    ...["WebSearch(cats)", "WebFetch(domain:*.example.com)", "WebFetch(domain:)", "WebFetch(a)"],
    ...[
      "Read()",
      "Edit",
      "Write(notes.md)",
      "mcp__mail__send",
      "bash(ls)",
      "Bash(ls) and more",
      "",
    ],
  ])("#4443: any other rule, such as %j, shows its exact text", (rule) => {
    expect(keptRuleRow(rule)).toEqual({ title: "Another rule", detail: rule });
  });

  it("#4315: a tool named as something every object has reads as any other tool", () => {
    const { text } = draw([
      bot("pip", "Pip", { allowed: [{ kind: "tool", tool: "constructor" }] }),
    ]);
    expect(text).toContain("Use constructor Every use of it. Remove");
  });

  it("#4315: a day in another year says the year", () => {
    const now = new Date(2026, 11, 20).getTime();
    const long = new Date(2025, 11, 14, 12).getTime();
    expect(listDay(long, now)).toContain("2025");
    expect(listDay(new Date(2026, 0, 2, 12).getTime(), now)).not.toContain("2026");
  });
});
