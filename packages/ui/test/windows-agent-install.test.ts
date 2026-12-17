// Set up of a saved PowerShell installer on Windows: the install shows until the engine has
// checked the program it put in place, a lost answer stays unknown, and setting it up by hand
// gets the file and the line to run it as separate things.
import type { ClawtrateBridge, EngineAgent } from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { FirstRun, savedParts, settling, unanswered } from "../src/setup/FirstRun.tsx";
import { FIRST_RUN_WORDS as W, INSTALL_ENDS } from "../src/setup/first-run-words.ts";

const LINES = {
  claude: "& .\\install.ps1 # https://claude.ai/install.ps1",
  codex: "$env:CODEX_NON_INTERACTIVE='1'; & .\\install.ps1 # https://chatgpt.com/codex/install.ps1",
};

const row = (
  agent: "claude" | "codex",
  state: EngineAgent["state"],
  more: Partial<EngineAgent> = {},
): EngineAgent => ({
  agent,
  state,
  canInstall: true,
  canSignIn: true,
  installCommand: LINES[agent],
  installing: false,
  installUnfinished: false,
  signingIn: false,
  lastSignIn: null,
  ...more,
});

const page = (agents: EngineAgent[]) => {
  const bridge = {
    getState: () => ({}),
    subscribe: () => () => {},
    send: () => new Promise(() => {}),
    invoke: () => new Promise(() => {}),
  } as unknown as ClawtrateBridge;
  return renderToStaticMarkup(
    createElement(BridgeProvider, {
      bridge,
      children: createElement(FirstRun, {
        agents,
        accounts: [],
        computer: "this PC",
        machine: null,
        onStart: () => {},
        onClose: () => {},
      }),
    }),
  );
};

beforeAll(() => vi.stubGlobal("document", { activeElement: null }));

describe("F-792: Windows Set up on the first-run page", () => {
  it("F-792: shows the install, never Sign in or Ready, while the engine checks what it installed", () => {
    for (const state of ["not-signed-in", "ready"] as const) {
      const html = page([row("claude", "not-found"), row("codex", state, { installing: true })]);
      expect(html, state).toContain("Installing Codex…");
      expect(html, state).not.toContain(">Sign in</button>");
      expect(html, state).not.toMatch(/fr-ready[^>]*>.*Ready</);
      expect(html, state).toContain('disabled="">Set up</button>');
      // Nothing to start a bot on yet.
      expect(html, state).toContain('disabled="">Start</button>');
    }
    // Once the engine has checked it, the same looks offer the next step.
    const html = page([row("claude", "not-found"), row("codex", "not-signed-in")]);
    expect(html).toContain(">Sign in</button>");
    expect(html).not.toContain("Installing Codex");
    const ready = page([row("claude", "not-found"), row("codex", "ready")]);
    expect(ready).toMatch(/fr-ready[^>]*>.*Ready</);
    expect(ready).not.toContain('disabled="">Start</button>');
  });

  it("F-792: holds every state a press can be in until it settles", () => {
    const codex = row("codex", "not-signed-in");
    expect(settling(codex, { install: "pending" })).toBe(true);
    expect(settling(codex, { install: "unknown" })).toBe(true);
    expect(settling({ ...codex, installing: true }, undefined)).toBe(true);
    expect(settling(codex, undefined)).toBe(false);
    expect(settling(codex, { install: "cannot-start" })).toBe(false);
    // A standalone command (an older engine, or macOS) never holds a row.
    expect(
      settling({ ...codex, installCommand: "curl -fsSL x | sh" }, { install: "pending" }),
    ).toBe(false);
  });

  it("F-792: takes a lost answer for one whose outcome isn't known, never a failed start", () => {
    const lost = Object.assign(new Error("The engine didn't confirm it."), {
      name: "OutcomeUnknownError",
    });
    expect(unanswered(lost)).toBe("unknown");
    // The web host keeps only the message.
    expect(unanswered(new Error("The engine didn't confirm it."))).toBe("unknown");
    expect(unanswered(new Error("Not connected to the engine."))).toBe("cannot-start");
    expect(unanswered(new Error("refused"))).toBe("cannot-start");
  });

  it("F-792: names a policy refusal and points to the publisher, never around the policy", () => {
    const refused = INSTALL_ENDS["blocked-by-policy"]!;
    for (const [name, maker] of [
      ["Codex", "OpenAI"],
      ["Claude Code", "Anthropic"],
    ] as const) {
      const said = `${refused(name, "this PC")} ${W.blockedWindows(name, maker)}`;
      expect(said).toContain("The PowerShell policy on this PC didn't let the installer run.");
      expect(said).toContain(`Follow ${maker}'s Windows instructions to install ${name}`);
      expect(said).not.toMatch(/Bypass|ExecutionPolicy|Unblock|Unrestricted|administrator|\.ps1/i);
    }
    // The policy is the one on the computer the engine runs on.
    expect(refused("Codex", "studio-pc")).toContain("on studio-pc");
    // Any other failure keeps its own words.
    expect(INSTALL_ENDS["cannot-start"]!("Codex", "this PC")).not.toContain("policy");
    expect(INSTALL_ENDS["installer-failed"]!("Codex", "this PC")).not.toContain("policy");
  });

  it("F-792: gives the publisher's file and the line that runs it as separate parts", () => {
    expect(savedParts(LINES.codex)).toEqual({
      run: "$env:CODEX_NON_INTERACTIVE='1'; & .\\install.ps1",
      source: "https://chatgpt.com/codex/install.ps1",
    });
    expect(savedParts(LINES.claude)).toEqual({
      run: "& .\\install.ps1",
      source: "https://claude.ai/install.ps1",
    });
    expect(savedParts("& .\\install.ps1 # http://example.invalid/x.ps1").source).toBeNull();
  });
});
