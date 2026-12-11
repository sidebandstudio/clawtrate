// First run's page opened from elsewhere: where it was opened from is kept with the page and goes
// with it when it closes, and only Providers' Sign in sends it back to Providers, on closing or
// once the record shows its agent signed in.
import { describe, expect, it } from "vitest";
import {
  backToProviders,
  pageOf,
  requestAgentsPage,
  setAgentsPageHandler,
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

  it("closes by itself only from Providers, once the record shows that agent signed in", () => {
    const page = pageOf("codex", "providers");
    expect(signedInBack(page, [row("codex", "not-signed-in")])).toBe(false);
    expect(signedInBack(page, [row("codex", "looking")])).toBe(false);
    // Another agent signed in is not this one.
    expect(signedInBack(page, [row("claude", "ready"), row("codex", "not-signed-in")])).toBe(false);
    expect(signedInBack(page, [row("claude", "ready"), row("codex", "ready")])).toBe(true);
    // Opened from a chat's card or Machines: it stays open, whatever the record says.
    expect(signedInBack(pageOf("codex", null), [row("codex", "ready")])).toBe(false);
    expect(signedInBack(false, [row("codex", "ready")])).toBe(false);
  });
});
