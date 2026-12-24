// Settings › Allowed without asking: what each bot of the computer in use does without asking, as
// the engine's record gives it, and who may take it away.
import {
  initialState,
  type Bot,
  type BotHome,
  type ClawtrateBridge,
  type ClawtrateState,
} from "@clawtrate/core";
import type * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { AllowedSection } from "../src/bots/AllowedSection.tsx";
import { BridgeProvider } from "../src/bridge.tsx";
import { keptRuleRow } from "../src/bots/rule-words.ts";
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

const bot = (id: string, name: string, more: Partial<Bot> = {}): Bot =>
  ({ id, name, permissions: "ask", ...more }) as Bot;

/** The page over `bots`, on the engine with `scopes`. */
function draw(bots: Bot[], scopes = ["read", "operate", "manage", "owner"], homes?: BotHome[]) {
  const state: ClawtrateState = {
    ...initialState,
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

describe("#4315: Settings › Allowed without asking", () => {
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
