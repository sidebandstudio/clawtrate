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
    const fromProviders = pageOf("codex", "providers", "engine");
    expect(fromProviders).toEqual({ open: "codex", from: "providers", on: "engine" });
    expect(pageOf("codex", null, "engine")).toEqual({ open: "codex", on: "engine" });
    expect(backToProviders(fromProviders)).toBe(true);
    // Closed: the shell holds `false`, which goes back nowhere.
    expect(backToProviders(false)).toBe(false);
  });

  it("goes back to Providers only when it was opened from there", () => {
    const elsewhere: Array<AgentsPage | false | null> = [
      null,
      false,
      pageOf("codex", null, "engine"),
      pageOf(null, null, "engine"),
      { open: null, first: true },
    ];
    for (const page of elsewhere) expect(backToProviders(page)).toBe(false);
    expect(backToProviders(pageOf("codex", "providers", "engine"))).toBe(true);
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
      if (page === false || signedInBack(page, agents)) {
        page = false;
        seen.push("closed");
      } else seen.push(page as AgentsPage);
    }
    return seen;
  };
  const out = [row("claude", "ready"), row("codex", "not-signed-in")];
  const back = [row("claude", "ready"), row("codex", "ready")];

  it("closes by itself, from Providers, once its agent turns signed in while it is open", () => {
    const seen = run(pageOf("codex", "providers", "engine"), [
      { on: "engine", agents: out },
      { on: "engine", agents: [row("claude", "ready"), row("codex", "looking")] },
      { on: "engine", agents: back },
    ]);
    expect(seen.slice(0, 2)).toEqual([
      { open: "codex", from: "providers", on: "engine", seenOut: true },
      { open: "codex", from: "providers", on: "engine", seenOut: true },
    ]);
    expect(seen[2]).toBe("closed");
    // Another agent turning signed in is not this one.
    expect(
      run(pageOf("codex", "providers", "engine"), [
        { on: "engine", agents: [row("claude", "not-signed-in"), row("codex", "not-signed-in")] },
        { on: "engine", agents: [row("claude", "ready"), row("codex", "not-signed-in")] },
      ]).includes("closed"),
    ).toBe(false);
  });

  it("never closes on opening: its agent already signed in when it opens stays open", () => {
    // The engine's row reads signed in while the subscription's still reads signed out (or the
    // accounts haven't caught up after a sign-in): pressed again, it opens and stays.
    const seen = run(pageOf("codex", "providers", "engine"), [
      { on: "engine", agents: back },
      { on: "engine", agents: back },
    ]);
    expect(seen).toEqual([
      { open: "codex", from: "providers", on: "engine" },
      { open: "codex", from: "providers", on: "engine" },
    ]);
    // Seen out later, then signed in again: then it closes.
    expect(
      run(pageOf("codex", "providers", "engine"), [
        { on: "engine", agents: back },
        { on: "engine", agents: out },
        { on: "engine", agents: back },
      ]).at(-1),
    ).toBe("closed");
  });

  it("#7985: a chat opens setup on its own computer before any programs are listed", () => {
    const page = pageOf("codex", null, "engine");
    const waiting = { on: "engine", agents: [] };
    const other = { on: "other", agents: out };
    expect(run(page, [waiting, other]).at(-1)).toBe("closed");
    expect(run(page, [other])).toEqual(["closed"]);
    expect(
      run(page, [waiting, { on: null, agents: [] }, { on: "engine", agents: out }]).at(-1),
    ).toEqual({ open: "codex", on: "engine" });
  });

  it("#7985: setup opened before a computer answers takes the first one and closes on the next", () => {
    const none = { on: null, agents: [] };
    const first = { on: "engine", agents: out };
    const other = { on: "other", agents: out };
    for (const from of ["new-bot", null] as const) {
      const page = pageOf("codex", from, null);
      expect(run(page, [none, first]).at(-1)).toMatchObject({ open: "codex", on: "engine" });
      expect(run(page, [none, first, none, first]).at(-1)).toEqual({ open: "codex", on: "engine" });
      expect(run(page, [none, first, other]).at(-1)).toBe("closed");
      expect(run(page, [none, first, none, other]).at(-1)).toBe("closed");
    }
  });

  it("#7985: setup closes on another computer even when its rows disappear during the switch", () => {
    for (const from of ["providers", "new-bot", null] as const) {
      const page = pageOf("codex", from, "engine");
      const first = { on: "engine", agents: out };
      const second = { on: "other", agents: out };
      expect(run(page, [first, second]).at(-1)).toBe("closed");
      expect(run(page, [first, { on: null, agents: [] }, second]).at(-1)).toBe("closed");
      expect(run(page, [first, { on: "engine", agents: [] }, first]).at(-1)).toEqual({
        open: "codex",
        on: "engine",
      });
    }
  });

  it("forgets the way back with no agents' rows but keeps the original computer", () => {
    const opened = run(pageOf("codex", "providers", "engine"), [{ on: "engine", agents: out }])[0];
    const page = opened as AgentsPage;
    expect(settledPage(page, "other", back)).toBe(false);
    const forgotten = settledPage(page, null, []);
    expect(forgotten).toEqual({ open: "codex", on: "engine" });
    expect(backToProviders(forgotten)).toBe(false);
    expect(signedInBack(forgotten, back)).toBe(false);
  });

  it("closes by itself only from Providers: opened anywhere else, it stays", () => {
    expect(
      run(pageOf("codex", null, "engine"), [
        { on: "engine", agents: out },
        { on: "engine", agents: back },
      ]),
    ).toEqual([
      { open: "codex", on: "engine" },
      { open: "codex", on: "engine" },
    ]);
    // From Providers' no-subscriptions row, at no agent: back on closing, never by itself.
    const none = pageOf(null, "providers", "engine");
    expect(backToProviders(none)).toBe(true);
    expect(run(none, [{ on: "engine", agents: back }]).includes("closed")).toBe(false);
  });
});
