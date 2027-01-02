// What Claude Code's row says of the plan it needs, and of the way without one (#7392, #9555); how
// long a sign-in waits, and a check that ran out of time (#9555).
import { SIGN_IN_LIMIT_MS } from "@clawtrate/engine";
import { initialState, type ClawtrateBridge, type EngineAgent } from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { FirstRun } from "../src/setup/FirstRun.tsx";
import { FIRST_RUN_WORDS as W, SIGN_IN_MINUTES } from "../src/setup/first-run-words.ts";

// The dialog remembers which control opened it, even when rendered to markup.
beforeAll(() => void vi.stubGlobal("document", { activeElement: null }));
afterAll(() => void vi.unstubAllGlobals());

const NEEDS = "Needs a paid Claude plan";
const INSTEAD = "No paid Claude plan? Codex works with any ChatGPT plan, even the free one.";

const row = (agent: EngineAgent["agent"], change: Partial<EngineAgent> = {}): EngineAgent => ({
  ...{ agent, state: "not-signed-in", canInstall: true, canSignIn: true },
  ...{ installCommand: null, installing: false, installUnfinished: false, signingIn: false },
  ...{ lastSignIn: null, lastSignInId: null },
  ...change,
});

/** The page with the first of `agents` open, line by line. */
const lines = (...agents: EngineAgent[]) => linesOf(agents, agents[0]!.agent);

function linesOf(agents: EngineAgent[], opened: EngineAgent["agent"] | null) {
  const bridge = {
    ...{ getState: () => initialState, subscribe: () => () => {}, invoke: async () => null },
    info: { kind: "web", readOnly: false },
  } as unknown as ClawtrateBridge;
  const html = renderToStaticMarkup(
    createElement(BridgeProvider, {
      bridge,
      children: createElement(FirstRun, {
        ...{ agents, accounts: [], computer: "this Mac", opened },
        ...{ onStart: () => {}, onClose: () => {} },
      }),
    }),
  );
  return html
    .replaceAll("&#x27;", "'")
    .split(/<[^>]+>/u)
    .filter(Boolean);
}

it("#7392: Claude Code's open row keeps the plan it needs at both steps, and another agent's says its step alone", () => {
  const codex = row("codex");
  const installing = row("claude", { state: "not-found", installing: true });
  expect(lines(installing, codex)).toContain(`Step 1 of 2 · ${NEEDS}`);
  expect(lines(row("claude"), codex)).toContain(`Step 2 of 2 · ${NEEDS}`);
  expect(lines(codex, row("claude"))).toContain("Step 2 of 2");
});

it("#7392: while Claude Code's sign-in waits and once it didn't finish, a line names the way without a paid plan", () => {
  const codex = row("codex", { state: "not-found" });
  const waits = row("claude", { signingIn: true });
  const ended = row("claude", { lastSignIn: "not-finished" });
  for (const claude of [waits, ended]) {
    expect(lines(claude, codex)).toContain(INSTEAD);
    // Only beside a Codex a person can use there.
    expect(lines(claude)).not.toContain(INSTEAD);
    const old = row("codex", { state: "ready", programNeeds: "runs" });
    expect(lines(claude, old)).not.toContain(INSTEAD);
  }
  // Nothing has been tried yet; and Codex's own sign-in never says it.
  expect(lines(row("claude"), codex)).not.toContain(INSTEAD);
  expect(lines(row("codex", { signingIn: true }), row("claude"))).not.toContain(INSTEAD);
});

it("#9555: an account without a paid plan keeps the way without one on its row, until Codex is ready", () => {
  const claude = row("claude", { state: "needs-plan" });
  for (const state of ["not-found", "not-signed-in", "unchecked"] as const) {
    const shown = linesOf([claude, row("codex", { state })], null);
    expect(shown).toContain("Needs a paid plan");
    expect(shown.filter((line) => line === INSTEAD)).toHaveLength(1);
  }
  const none = [
    [claude],
    [claude, row("codex", { state: "ready" })],
    [claude, row("codex", { state: "not-signed-in", programNeeds: "runs" })],
    [row("claude", { state: "ready" }), row("codex")],
    [row("codex", { state: "needs-plan" }), row("claude", { state: "ready" })],
  ];
  for (const agents of none) expect(linesOf(agents, null)).not.toContain(INSTEAD);
});

it("#9555: a sign-in that waits says to finish within the time the engine gives it", () => {
  expect(SIGN_IN_MINUTES * 60_000).toBe(SIGN_IN_LIMIT_MS);
  expect(lines(row("codex", { signingIn: true }))).toContain(
    "Finish there within 10 minutes. This turns to Ready when you're signed in.",
  );
  expect(W.signingInHereLine).toBe(
    "Finish there within 10 minutes. This page shows Signed in when you're done.",
  );
});

it("#9555: a check that ran out of time says the program took too long, and no other check does", () => {
  const LATE = "It took too long to answer.";
  for (const agent of ["claude", "opencode"] as const) {
    const name = agent === "claude" ? "Claude Code" : "OpenCode";
    const unchecked = (checkFailed?: EngineAgent["checkFailed"]) =>
      linesOf([row(agent, { state: "unchecked", ...(checkFailed && { checkFailed }) })], null);
    expect(unchecked("timed-out")).toContain(`Couldn't check ${name}. ${LATE}`);
    for (const why of ["failed", "could-not-look", undefined] as const)
      expect(unchecked(why)).toContain(`Couldn't check ${name}.`);
  }
  // A program that answered before keeps what it said then.
  const kept = linesOf([row("claude", { state: "ready", checkFailed: "timed-out" })], null);
  expect(kept.join(" ")).not.toContain(LATE);
});
