// What Claude Code's open row says of the plan it needs, and of the way without one (#7392).
import { initialState, type ClawtrateBridge, type EngineAgent } from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { FirstRun } from "../src/setup/FirstRun.tsx";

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
function lines(...agents: EngineAgent[]) {
  const bridge = {
    ...{ getState: () => initialState, subscribe: () => () => {}, invoke: async () => null },
    info: { kind: "web", readOnly: false },
  } as unknown as ClawtrateBridge;
  const html = renderToStaticMarkup(
    createElement(BridgeProvider, {
      bridge,
      children: createElement(FirstRun, {
        ...{ agents, accounts: [], computer: "this Mac", opened: agents[0]!.agent },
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
