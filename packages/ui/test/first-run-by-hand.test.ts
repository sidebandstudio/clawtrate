// An agent the person sets up by hand, OpenCode, on the engine's first-run page: listed on the
// first run only once it is on the computer; not on it, or signed out, its row says what to run,
// shows that command with Copy, and offers Check again, never Set up or Sign in; there, ready.
import type { ClawtrateBridge, EngineAgent } from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { FirstRun } from "../src/setup/FirstRun.tsx";
import { FIRST_RUN_WORDS as W } from "../src/setup/first-run-words.ts";

const row = (agent: EngineAgent["agent"], state: EngineAgent["state"]): EngineAgent => ({
  agent,
  state,
  canInstall: agent !== "opencode",
  canSignIn: agent !== "opencode",
  installCommand: agent === "opencode" ? "npm install -g opencode-ai@1" : null,
  ...(agent === "opencode" ? { signInCommand: "opencode auth login" } : {}),
  installing: false,
  installUnfinished: false,
  signingIn: false,
  lastSignIn: null,
});

beforeAll(() => vi.stubGlobal("document", { activeElement: null }));

const bridge = {
  getState: () => ({}),
  subscribe: () => () => {},
  send: () => new Promise(() => {}),
  invoke: () => new Promise(() => {}),
} as unknown as ClawtrateBridge;

/** The page with Claude Code and Codex ready and OpenCode as `state`; the first run's, or later. */
const page = (state: EngineAgent["state"], first: boolean) =>
  renderToStaticMarkup(
    createElement(BridgeProvider, {
      bridge,
      children: createElement(FirstRun, {
        agents: [row("opencode", state), row("codex", "ready"), row("claude", "ready")],
        accounts: [],
        computer: "this Mac",
        machine: null,
        first,
        onStart: () => {},
        onClose: () => {},
      }),
    }),
  );

/** OpenCode's row in the page, from its opening tag to its end. */
const openCodeRow = (html: string) => {
  const start = html.indexOf('data-agent="opencode"');
  return start === -1 ? null : html.slice(start, html.indexOf("</li>", start));
};

describe("OpenCode on the first-run page", () => {
  it("is listed on the first run only once it is on the computer, after Claude Code and Codex", () => {
    for (const state of ["not-found", "looking"] as const)
      expect(openCodeRow(page(state, true)), state).toBeNull();
    const html = page("ready", true);
    expect(html.indexOf('data-agent="claude"')).toBeLessThan(html.indexOf('data-agent="codex"'));
    expect(html.indexOf('data-agent="codex"')).toBeLessThan(html.indexOf('data-agent="opencode"'));
    // Opened again later, it is listed however it is.
    expect(openCodeRow(page("not-found", false))).not.toBeNull();
  });

  it("not on the computer: what to run, its install line with Copy, and Check again", () => {
    const shown = openCodeRow(page("not-found", false))!;
    expect(shown).toContain(W.notYet("this Mac"));
    expect(shown).toContain("<code>");
    expect(shown).toContain("opencode-ai@1");
    expect(shown).toContain(">Copy<");
    expect(shown).toContain(`>${W.checkAgain}<`);
    expect(shown).not.toContain(`>${W.setUp}<`);
  });

  it("signed out: its own sign-in to run, with Copy and Check again, and no Sign in", () => {
    const shown = openCodeRow(page("not-signed-in", true))!;
    expect(shown).toContain(W.signInByHand);
    expect(shown).toContain("opencode");
    expect(shown).toContain("login");
    expect(shown).toContain(`>${W.checkAgain}<`);
    expect(shown).not.toContain(`>${W.signIn}<`);
  });

  it("there: ready with its line, or installed when nothing says it is signed in, and no command", () => {
    const ready = openCodeRow(page("ready", true))!;
    expect(ready).toContain("Your providers in OpenCode");
    expect(ready).toContain(`>${W.ready}<`);
    expect(ready).not.toContain("<code>");
    const unknown = openCodeRow(page("unknown", true))!;
    expect(unknown).toContain(`>${W.installed}<`);
    expect(unknown).not.toContain("<code>");
  });
});
