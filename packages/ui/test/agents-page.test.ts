// First run's page opened from elsewhere: where it was opened from is kept with the page and goes
// with it when it closes, and only Providers' Sign in sends it back to Providers, on closing or
// once the record shows its agent signed in.
import { describe, expect, it } from "vitest";
import {
  backToProviders,
  pageOf,
  requestAgentsPage,
  setAgentsPageHandler,
  settledPage,
  signedInBack,
  type AgentsPage,
} from "../src/setup/agents-page.ts";

const row = (agent: "claude" | "codex", state: "ready" | "not-signed-in" | "looking") => ({
  agent,
  state,
});

describe("first run's page opened from elsewhere", () => {
  it("hands the shell the agent and where it was opened from", () => {
    const asked: Array<[string | null, string | null]> = [];
    const forget = setAgentsPageHandler((agent, from) => asked.push([agent, from]));
    expect(requestAgentsPage("codex", "providers")).toBe(true);
    expect(requestAgentsPage("claude")).toBe(true);
    expect(requestAgentsPage()).toBe(true);
    expect(asked).toEqual([
      ["codex", "providers"],
      ["claude", null],
      [null, null],
    ]);
    forget();
    expect(requestAgentsPage("codex", "providers")).toBe(false);
  });

  it("keeps the origin with the page, and closed, the page and its origin are gone", () => {
    const fromProviders = pageOf("codex", "providers");
    expect(fromProviders).toEqual({ open: "codex", from: "providers" });
    expect(pageOf("codex", null)).toEqual({ open: "codex" });
    expect(backToProviders(fromProviders)).toBe(true);
    // Closed: the shell holds `false`, which goes back nowhere.
    expect(backToProviders(false)).toBe(false);
  });

  it("goes back to Providers only when it was opened from there", () => {
    const elsewhere: Array<AgentsPage | false | null> = [
      null,
      false,
      pageOf("codex", null),
      pageOf(null, null),
      { open: null, first: true },
    ];
    for (const page of elsewhere) expect(backToProviders(page)).toBe(false);
    expect(backToProviders(pageOf("codex", "providers"))).toBe(true);
  });

  /**
   * What the shell does at each render: settles the page to the record, then closes it by itself
   * when it may. Returns the page after each record in turn, "closed" once it closed.
   */
  const run = (
    opened: AgentsPage,
    records: Array<{ on: string | null; agents: ReturnType<typeof row>[] }>,
  ) => {
    let page: AgentsPage | false | null = opened;
    const seen: Array<AgentsPage | "closed"> = [];
    for (const { on, agents } of records) {
      if (page === false) break;
      let settled = settledPage(page, on, agents);
      while (settled !== page) {
        page = settled;
        settled = settledPage(page, on, agents);
      }
      if (signedInBack(page, agents)) {
        page = false;
        seen.push("closed");
      } else seen.push(page as AgentsPage);
    }
    return seen;
  };
  const out = [row("claude", "ready"), row("codex", "not-signed-in")];
  const back = [row("claude", "ready"), row("codex", "ready")];

  it("closes by itself, from Providers, once its agent turns signed in while it is open", () => {
    const seen = run(pageOf("codex", "providers"), [
      { on: "engine#1", agents: out },
      { on: "engine#1", agents: [row("claude", "ready"), row("codex", "looking")] },
      { on: "engine#1", agents: back },
    ]);
    expect(seen.slice(0, 2)).toEqual([
      { open: "codex", from: "providers", on: "engine#1", seenOut: true },
      { open: "codex", from: "providers", on: "engine#1", seenOut: true },
    ]);
    expect(seen[2]).toBe("closed");
    // Another agent turning signed in is not this one.
    expect(
      run(pageOf("codex", "providers"), [
        { on: "engine#1", agents: [row("claude", "not-signed-in"), row("codex", "not-signed-in")] },
        { on: "engine#1", agents: [row("claude", "ready"), row("codex", "not-signed-in")] },
      ]).includes("closed"),
    ).toBe(false);
  });

  it("never closes on opening: its agent already signed in when it opens stays open", () => {
    // The engine's row reads signed in while the subscription's still reads signed out (or the
    // accounts haven't caught up after a sign-in): pressed again, it opens and stays.
    const seen = run(pageOf("codex", "providers"), [
      { on: "engine#1", agents: back },
      { on: "engine#1", agents: back },
    ]);
    expect(seen).toEqual([
      { open: "codex", from: "providers", on: "engine#1" },
      { open: "codex", from: "providers", on: "engine#1" },
    ]);
    // Seen out later, then signed in again: then it closes.
    expect(
      run(pageOf("codex", "providers"), [
        { on: "engine#1", agents: back },
        { on: "engine#1", agents: out },
        { on: "engine#1", agents: back },
      ]).at(-1),
    ).toBe("closed");
  });

  it("forgets the way back on another engine, or with no agents' rows", () => {
    const opened = run(pageOf("codex", "providers"), [{ on: "engine#1", agents: out }])[0];
    const page = opened as AgentsPage;
    expect(settledPage(page, "engine#2", back)).toEqual({ open: "codex" });
    expect(settledPage(page, null, [])).toEqual({ open: "codex" });
    expect(settledPage(page, "engine#1", [])).toEqual({ open: "codex" });
    // Forgotten, it never goes back to Providers, nor closes by itself.
    const forgotten = settledPage(page, "engine#2", back);
    expect(backToProviders(forgotten)).toBe(false);
    expect(signedInBack(forgotten, back)).toBe(false);
  });

  it("closes by itself only from Providers: opened anywhere else, it stays", () => {
    expect(
      run(pageOf("codex", null), [
        { on: "engine#1", agents: out },
        { on: "engine#1", agents: back },
      ]),
    ).toEqual([{ open: "codex" }, { open: "codex" }]);
    // From Providers' no-subscriptions row, at no agent: back on closing, never by itself.
    const none = pageOf(null, "providers");
    expect(backToProviders(none)).toBe(true);
    expect(run(none, [{ on: "engine#1", agents: back }]).includes("closed")).toBe(false);
  });
});
