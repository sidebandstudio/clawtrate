// OpenCode on the engine's first-run page: listed once it is on the computer, and until then folded
// under More agents, which starts closed; with only its free models, ready once the person has
// chosen them; signed out, its row offers Check again, never Sign in, with its own command under
// Other ways; there, ready. Which agents fold, and when one moves up, is `foldedAgents`.
import type { ClawtrateBridge, EngineAgent } from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { FirstRun, foldedAgents } from "../src/setup/FirstRun.tsx";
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

/**
 * The page with OpenCode as `state` (null if absent) and Claude Code and Codex as `others` (ready unless named);
 * the first run's, or later.
 */
const page = (
  state: EngineAgent["state"] | null,
  first: boolean,
  others: { claude?: EngineAgent["state"]; codex?: EngineAgent["state"] } = {},
  more: Partial<EngineAgent> = {},
) =>
  renderToStaticMarkup(
    createElement(BridgeProvider, {
      bridge,
      children: createElement(FirstRun, {
        agents: [
          ...(state === null ? [] : [{ ...row("opencode", state), ...more }]),
          row("codex", others.codex ?? "ready"),
          row("claude", others.claude ?? "ready"),
        ],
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
  it("is listed once it is on the computer, after Claude Code and Codex; until then it folds under More agents, closed", () => {
    for (const first of [true, false])
      for (const state of ["not-found", "looking"] as const) {
        const html = page(state, first);
        expect(openCodeRow(html), state).toBeNull();
        expect(html, state).toMatch(/aria-expanded="false"[^>]*>.*More agents/);
      }
    const html = page("ready", true);
    expect(html.indexOf('data-agent="claude"')).toBeLessThan(html.indexOf('data-agent="codex"'));
    expect(html.indexOf('data-agent="codex"')).toBeLessThan(html.indexOf('data-agent="opencode"'));
    expect(html).not.toContain(W.moreAgents);
  });

  it("#5467: signed out, with no free models listed: it says so with Check again, no Sign in, and its own command under Other ways, closed", () => {
    const shown = openCodeRow(page("not-signed-in", true))!.replaceAll("&#x27;", "'");
    expect(shown).toContain("Couldn't load the free models.");
    expect(shown).not.toMatch(/<details[^>]* open/);
    expect(shown).toContain(
      "To use another provider, run this command in Terminal, then press Check again.",
    );
    const other = shown.indexOf(W.otherWays);
    expect(other).toBeGreaterThan(-1);
    expect(shown.indexOf("<code>")).toBeGreaterThan(other);
    expect(shown.slice(other)).toContain("login");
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

  it("installed, with nothing said of its sign-in, it alone lets the first run start", () => {
    const none = { claude: "not-found", codex: "not-found" } as const;
    const start = (html: string) =>
      html.slice(html.lastIndexOf("<button", html.indexOf(`>${W.start}<`)));
    expect(start(page("unknown", true, none))).not.toMatch(/^<button[^>]* disabled/);
    expect(start(page("not-signed-in", true, none))).toMatch(/^<button[^>]* disabled/);
  });
});

describe("OpenCode with only its free models", () => {
  const shown = (freeModels: "offered" | "chosen", opened: "opencode" | null = null) =>
    renderToStaticMarkup(
      createElement(BridgeProvider, {
        bridge,
        children: createElement(FirstRun, {
          agents: [{ ...row("opencode", "unknown"), canInstall: true, freeModels }],
          accounts: [],
          computer: "this Mac",
          first: true,
          opened,
          onStart: () => {},
          onClose: () => {},
        }),
      }),
    );
  const start = (html: string) =>
    html.slice(html.lastIndexOf("<button", html.indexOf(`>${W.start}<`)));

  it("#5467: not chosen, it is never ready: Set up opens what choosing them means, and no bot can start", () => {
    const closed = shown("offered");
    expect(openCodeRow(closed)).toContain(`>${W.setUp}<`);
    expect(openCodeRow(closed)).not.toContain(`>${W.ready}<`);
    expect(start(closed)).toMatch(/^<button[^>]* disabled/);
    const open = shown("offered", "opencode");
    expect(open).toContain(W.freeModelsLine.replaceAll("'", "&#x27;"));
    expect(open).toContain(`>${W.useFreeModels}</button>`);
    expect(open.indexOf("<code>")).toBeGreaterThan(open.indexOf(W.otherWays));
  });

  it("#5467: chosen, it is ready, and says that it uses them", () => {
    const html = shown("chosen", "opencode");
    expect(openCodeRow(html)).toContain(`>${W.ready}<`);
    expect(openCodeRow(html)).toContain(W.usesFreeModels.replaceAll("'", "&#x27;"));
    expect(html).not.toContain(W.freeModelsLine.replaceAll("'", "&#x27;"));
    expect(start(html)).not.toMatch(/^<button[^>]* disabled/);
  });
});

describe("OpenCode no bot runs on yet", () => {
  it("#5467: is never ready, says so with its number, and has Check again", () => {
    for (const state of ["ready", "not-signed-in", "unknown"] as const) {
      const shown = openCodeRow(page(state, true, {}, { programUntried: 2 }))!;
      expect(shown).toContain("OpenCode 2 doesn't work with Clawtrate yet.".replace("'", "&#x27;"));
      expect(shown).toContain(`>${W.checkAgain}<`);
      for (const no of [W.ready, W.installed, W.setUp, W.useFreeModels, "<code>"])
        expect(shown, `${state} ${no}`).not.toContain(no);
    }
  });
});

describe("OpenCode too old for any bot", () => {
  it("#5467: is never ready, whatever else is known of it, says to update it, and has Check again", () => {
    for (const [state, freeModels] of [
      ["ready", undefined],
      ["not-signed-in", undefined],
      ["unknown", "offered"],
      ["unknown", "chosen"],
      ["unknown", undefined],
    ] as const) {
      const agent: EngineAgent = {
        ...{ ...row("opencode", state), programNeeds: "runs" },
        ...(freeModels && { freeModels }),
      };
      const html = renderToStaticMarkup(
        createElement(BridgeProvider, {
          bridge,
          children: createElement(FirstRun, {
            ...{ agents: [agent], accounts: [], computer: "this Mac", first: true },
            ...{ onStart: () => {}, onClose: () => {} },
          }),
        }),
      );
      const shown = openCodeRow(html)!;
      expect(shown).toContain("Update OpenCode on this Mac to use it.");
      expect(shown).toContain(`>${W.checkAgain}<`);
      for (const no of [W.ready, W.installed, W.setUp, W.useFreeModels, "<code>"])
        expect(shown, `${state} ${no}`).not.toContain(no);
      const start = html.slice(html.lastIndexOf("<button", html.indexOf(`>${W.start}<`)));
      expect(start).toMatch(/^<button[^>]* disabled/);
    }
  });

  it("#5467: too old only for one that asks, it is ready", () => {
    const html = page("ready", false, {}, { programNeeds: "asks" });
    expect(openCodeRow(html)).toContain(`>${W.ready}<`);
  });
});

describe("Kiro and GitHub Copilot, signed out", () => {
  const shown = (agent: "kiro" | "copilot", signsInBy?: "page" | "code") => {
    const signedOut: EngineAgent = {
      ...row(agent, "not-signed-in"),
      canSignIn: false,
      signInCommand: `${agent} login`,
      ...(signsInBy === undefined ? {} : { signsInBy }),
    };
    const html = renderToStaticMarkup(
      createElement(BridgeProvider, {
        bridge,
        children: createElement(FirstRun, {
          agents: [signedOut],
          accounts: [],
          computer: "this Mac",
          onStart: () => {},
          onClose: () => {},
        }),
      }),
    );
    return html.slice(html.indexOf(`data-agent="${agent}"`));
  };

  it("#5467: has Sign in and no command where the engine starts it; its command where it can't", () => {
    for (const [agent, by] of [
      ["kiro", "code"],
      ["copilot", "page"],
    ] as const) {
      expect(shown(agent, by), agent).toContain(`>${W.signIn}<`);
      expect(shown(agent, by), agent).not.toContain("<code>");
      // An engine from before it says nothing of a way.
      expect(shown(agent), agent).toContain(W.signInByHand);
      expect(shown(agent), agent).not.toContain(`>${W.signIn}<`);
    }
  });
});

describe("the order of What your bots run on", () => {
  it("lists installed ones first, then the rest, each group in its fixed order", () => {
    const at = (html: string) =>
      ["claude", "codex", "opencode"].sort(
        (a, b) => html.indexOf(`data-agent="${a}"`) - html.indexOf(`data-agent="${b}"`),
      );
    expect(at(page("ready", false))).toEqual(["claude", "codex", "opencode"]);
    expect(at(page("unknown", false, { claude: "not-found" }))).toEqual([
      "codex",
      "opencode",
      "claude",
    ]);
    expect(at(page("ready", false, { claude: "not-signed-in", codex: "not-found" }))).toEqual([
      "claude",
      "opencode",
      "codex",
    ]);
  });
});

describe("More agents", () => {
  const rows = (states: Partial<Record<EngineAgent["agent"], EngineAgent["state"]>>) =>
    Object.entries(states).map(([agent, state]) => ({ agent, state }) as EngineAgent);

  it("folds any agent but Claude Code and Codex that isn't on the computer", () => {
    const states = {
      claude: "not-found",
      codex: "not-found",
      opencode: "not-found",
      kiro: "ready",
      copilot: "not-found",
    } as const;
    expect(foldedAgents(rows(states), {})).toEqual(["opencode", "copilot"]);
    // Signed out, unchecked or with nothing said of its sign-in, it is there: listed.
    for (const state of ["not-signed-in", "unchecked", "unknown"] as const)
      expect(foldedAgents(rows({ kiro: state }), {}), state).toEqual([]);
  });

  it("keeps a row where its last finished look put it while it looks again, and folds one never looked at", () => {
    expect(foldedAgents(rows({ kiro: "looking" }), {})).toEqual(["kiro"]);
    expect(foldedAgents(rows({ kiro: "looking" }), { kiro: false })).toEqual(["kiro"]);
    expect(foldedAgents(rows({ kiro: "looking" }), { kiro: true })).toEqual([]);
    // Found at the next look: it moves up, whatever was seen before.
    expect(foldedAgents(rows({ kiro: "ready" }), { kiro: false })).toEqual([]);
  });
});

it("#5255: with no program installed, the welcome offers a free model only when the engine lists OpenCode", () => {
  const none = { claude: "not-found", codex: "not-found" } as const;
  expect(page(null, true, none)).toContain(
    "Your bots run on your own Claude or ChatGPT plan. Set up the one you have.",
  );
  expect(page("not-found", true, none)).toContain(
    "Use your Claude or ChatGPT plan, or choose a free model under More agents.",
  );
  expect(page("not-found", true, none)).not.toContain(W.lead);
});

it("#5255: after OpenCode moves up, the welcome no longer points to More agents", () => {
  const installed = row("opencode", "unknown");
  for (const folded of [[], ["kiro"]] as const)
    expect(W.leadNone([installed], folded)).toBe(
      "Use your Claude or ChatGPT plan, or choose a free model.",
    );
});

it("#5255: with a program already there or a look still going, the welcome keeps its usual line", () => {
  const none = { claude: "not-found", codex: "not-found" } as const;
  for (const html of [
    page("not-found", true, { ...none, codex: "not-signed-in" }),
    page("ready", true, none),
    page("looking", true, none),
    page("not-found", true, { ...none, claude: "unchecked" }),
  ]) {
    expect(html).toContain(W.lead);
    expect(html).not.toContain("Use your Claude or ChatGPT plan");
    expect(html).not.toContain("Set up the one you have.");
  }
});
