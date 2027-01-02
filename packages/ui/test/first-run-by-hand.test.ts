// OpenCode on the engine's first-run page: listed once it is on the computer, and until then folded
// under More agents, which starts closed; with only its own models, ready once the person has
// chosen them; signed out, its row offers Check again, never Sign in, with its own command under
// Other ways; there, ready. Which agents fold, and when one moves up, is `foldedAgents`.
import {
  initialAccountsState,
  type AccountsState,
  type GatewayAccount,
  type ProviderLimits,
  type ClawtrateBridge,
  type EngineAgent,
} from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { fullDate } from "../src/format.ts";
import { HelpProvider } from "../src/help-context.tsx";
import { firstAnswer } from "../src/setup/first-answer.ts";
import { DOWNLOADS, FirstRun, foldedAgents } from "../src/setup/FirstRun.tsx";
import { FIRST_RUN_WORDS as W, toSetUp } from "../src/setup/first-run-words.ts";

const row = (agent: EngineAgent["agent"], state: EngineAgent["state"]): EngineAgent => ({
  agent,
  state,
  canInstall: agent !== "opencode",
  canSignIn: agent !== "opencode",
  installCommand:
    agent === "opencode" ? "npm.cmd install -g --allow-scripts=opencode-ai opencode-ai@1" : null,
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
  limits?: ProviderLimits,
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
        limits,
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

function welcomeAtLimit(now: number, resetAt: number) {
  const window = { label: "5-hour", usedPercent: 100, resetAt, readAt: now };
  return function welcome(changes: Partial<typeof window> = {}, account = "codex:codex") {
    const limits: ProviderLimits = {
      status: "ok",
      refreshing: false,
      updatedAt: now,
      providers: [
        {
          account,
          provider: "codex",
          displayName: "Codex",
          error: null,
          windows: [{ ...window, ...changes }],
        },
      ],
    };
    return page(null, true, { claude: "not-found" }, {}, limits).replaceAll("&#x27;", "'");
  };
}

it("#8081: Welcome waits for a reached limit to clear before naming the first bot’s program", () => {
  const now = Date.now();
  const welcome = welcomeAtLimit(now, now + 60 * 60 * 1000);
  expect(welcome()).not.toContain("Your first bot runs on Codex");
  expect(welcome({ resetAt: now })).toContain("Your first bot runs on Codex");
  expect(welcome({}, "codex:work")).toContain("Your first bot runs on Codex");
});

it("#7906: Welcome names a reached limit and its reset, and still offers first setup", () => {
  const now = Date.now();
  const resetAt = now + 60 * 60 * 1000;
  const welcome = welcomeAtLimit(now, resetAt);
  const shown = welcome();
  expect(shown).toContain("Codex reports its 5-hour limit reached. It resets");
  expect(shown).toContain(fullDate(resetAt));
  expect(shown).not.toMatch(/fr-dot|>Ready</);
  expect(shown).not.toContain(W.set);
  expect(shown).toContain(`data-variant="primary">${W.start}<`);
  for (const safe of [
    welcome({ resetAt: now }),
    welcome({ label: "Opus" }),
    welcome({ readAt: now - 7 * 3600000 }),
    welcome({ usedPercent: 99.9 }),
    welcome({}, "codex:work"),
  ]) {
    expect(safe).toContain(">Ready<");
    expect(safe).toContain(W.set);
    expect(safe).not.toContain("limit reached");
  }
});

it("#7464: Setup shows Needs a paid plan without a green dot, and the person can still go on", () => {
  const html = page(null, true, { claude: "needs-plan", codex: "not-signed-in" });
  expect(html).toContain("Needs a paid plan");
  expect(html).not.toMatch(/fr-dot|>Ready<|Your Claude plan/);
  // Claude Code doesn't always name a plan somebody pays for: only a run tells.
  expect(html).toContain(`data-variant="primary">${W.start}<`);
  expect(html).toContain(W.skip);
  expect(html.replaceAll("&#x27;", "'")).not.toContain(W.set);
  const other = page(null, true, { claude: "needs-plan", codex: "ready" });
  expect(other).toContain("Needs a paid plan");
  expect(other).toContain(`data-variant="primary">${W.start}<`);
});

it("#7409: each Set up button names its program and keeps its short visible text", () => {
  const html = page(null, true, { claude: "not-found", codex: "not-found" });
  expect(html).toMatch(/aria-label="Set up Claude Code"[^>]*>Set up<\/button>/);
  expect(html).toMatch(/aria-label="Set up Codex"[^>]*>Set up<\/button>/);
});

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
    expect(shown).toContain("Couldn't load OpenCode's models.");
    expect(shown).not.toMatch(/<details[^>]* open/);
    expect(shown).toContain("After signing in to another provider, press Check again.");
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

describe("OpenCode with only its own models", () => {
  const shown = (
    freeModels: "offered" | "chosen",
    opened: "opencode" | null = null,
    models: AccountsState["models"] = [],
  ) =>
    renderToStaticMarkup(
      createElement(BridgeProvider, {
        bridge,
        children: createElement(FirstRun, {
          agents: [{ ...row("opencode", "unknown"), canInstall: true, freeModels }],
          setupAccounts: { ...initialAccountsState, models },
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

  const known = {
    provider: "opencode",
    id: "opencode/demo",
    name: "Demo",
    available: true,
    levels: [],
    defaultLevel: null,
    price: "free" as const,
  };

  it("#7125: every model must be free, and current prices take precedence over older notes", () => {
    const legacy = { ...known, id: "opencode/older", note: "Free. Its maker may use your chats." };
    const { price: _price, ...older } = legacy;
    const pageOf = (models: AccountsState["models"]) =>
      shown("offered", null, models).replaceAll("&#x27;", "'");
    expect(pageOf([known, older, { ...known, id: "default", price: "unknown" }])).toContain(
      W.freeNoAccount,
    );
    expect(pageOf([known, { ...older, price: "unknown" }])).toContain(W.priceUnknown);
    expect(pageOf([known, { ...older, price: "paid" }])).toContain(W.priced);
    expect(pageOf([{ ...older, note: "OpenCode didn't say what it costs." }])).toContain(
      W.priceUnknown,
    );
    expect(shown("chosen", null, [{ ...known, price: "unknown" }])).not.toContain("free models");
  });

  it("#7125: an account-free list with no prices keeps consent and makes no promise that it is free", () => {
    const open = shown("offered", "opencode").replaceAll("&#x27;", "'");
    expect(open).toContain("Step 2 of 2");
    expect(open).toContain("OpenCode doesn't say what these models cost.");
    expect(open).toContain(">Use OpenCode's models</button>");
    const paid = shown("offered", "opencode", [{ ...known, price: "paid" }]).replaceAll(
      "&#x27;",
      "'",
    );
    expect(paid).toContain("Some models cost money.");
    expect(paid).toContain(W.freeModelsLine);
    expect(paid).not.toMatch(/free models/i);
    expect(open).toContain(W.freeModelsLine);
    expect(open).not.toMatch(/free models/i);
    expect(openCodeRow(shown("chosen").replaceAll("&#x27;", "'"))).toContain(
      "Uses OpenCode's own models",
    );
  });

  it("#5467: not chosen, it is never ready: Set up opens what choosing them means, and no bot can start", () => {
    const closed = shown("offered", null, [known]);
    expect(openCodeRow(closed)).toContain(`>${W.setUp}<`);
    expect(openCodeRow(closed)).toContain('aria-label="Set up OpenCode"');
    expect(openCodeRow(closed)).not.toContain(`>${W.ready}<`);
    expect(start(closed)).toMatch(/^<button[^>]* disabled/);
    const open = shown("offered", "opencode", [known]);
    expect(open).toContain(W.freeModelsLine.replaceAll("'", "&#x27;"));
    expect(open).toContain(`>${W.useFreeModels}</button>`);
    expect(open.indexOf("<code>")).toBeGreaterThan(open.indexOf(W.otherWays));
  });

  it("#5467: chosen, it is ready, and says that it uses them", () => {
    const html = shown("chosen", "opencode", [known]);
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
      expect(shown).toContain("OpenCode on this Mac needs an update.");
      expect(shown).toContain(`>${W.checkAgain}<`);
      for (const no of [W.ready, W.installed, W.setUp, W.useFreeModels, "<code>"])
        expect(shown, `${state} ${no}`).not.toContain(no);
      const start = html.slice(html.lastIndexOf("<button", html.indexOf(`>${W.start}<`)));
      expect(start).toMatch(/^<button[^>]* disabled/);
    }
  });

  it("#8410: Claude Code and Codex too old for any bot say to update them, never that the check failed", () => {
    for (const [agent, name] of [
      ["claude", "Claude Code"],
      ["codex", "Codex"],
    ] as const)
      for (const state of ["ready", "unknown", "not-signed-in", "unchecked"] as const) {
        const html = renderToStaticMarkup(
          createElement(BridgeProvider, {
            bridge,
            children: createElement(FirstRun, {
              agents: [{ ...row(agent, state), programNeeds: "runs" }],
              ...{ accounts: [], computer: "this Mac", first: true },
              ...{ onStart: () => {}, onClose: () => {} },
            }),
          }),
        );
        expect(html).toContain(`${name} on this Mac needs an update.`);
        expect(html).toContain(`>${W.checkAgain}<`);
        for (const no of [W.unchecked(name), `>${W.ready}<`, `>${W.signIn}<`])
          expect(html, `${agent} ${state} ${no}`).not.toContain(no);
      }
  });

  it("#5467: too old only for one that asks, it is ready", () => {
    const html = page("ready", false, {}, { programNeeds: "asks" });
    expect(openCodeRow(html)).toContain(`>${W.ready}<`);
  });
});

describe("#8657: an install by npm's command, on a Windows computer", () => {
  const shown = (
    agent: "claude" | "codex" | "opencode" | "copilot" | "kiro",
    installCommand: string,
    computer: string,
    more: Partial<EngineAgent> = {},
  ) => {
    const html = renderToStaticMarkup(
      createElement(BridgeProvider, {
        bridge,
        children: createElement(FirstRun, {
          agents: [{ ...row(agent, "not-found"), canInstall: false, installCommand, ...more }],
          accounts: [],
          computer,
          machine: null,
          first: false,
          opened: agent,
          onStart: () => {},
          onClose: () => {},
        }),
      }),
    ).replaceAll("&#x27;", "'");
    const own = html.slice(html.indexOf(`data-agent="${agent}"`));
    const at = own.indexOf("<details");
    const plain = (part: string) => part.replace(/<[^>]+>/gu, "");
    // The row as it opens, and what is folded under Other ways.
    return at < 0
      ? { row: own, says: plain(own), folded: "" }
      : { row: own, says: plain(own.slice(0, at)), folded: plain(own.slice(at)) };
  };
  const COPILOT = "npm.cmd install -g @github/copilot@1";
  const NODE = "If you don't have Node.js, install it from nodejs.org first.";

  it("#8657: OpenCode's row leads with the command under Install OpenCode, with no Get, also from another computer", () => {
    const command = "npm.cmd install -g --allow-scripts=opencode-ai opencode-ai@1";
    for (const computer of ["this PC", "studio"]) {
      const { row: own, says, folded } = shown("opencode", command, computer);
      expect(own).toContain('<p class="fr-name">Install OpenCode</p>');
      expect(says).toContain(
        `Clawtrate can't install it on ${computer}.${NODE} Then run OpenCode's command in PowerShell and press Check again.${command}CopyCheck again`,
      );
      expect(own).toContain('href="https://nodejs.org"');
      expect(says).not.toContain("Get OpenCode");
      expect(folded).toBe("");
    }
  });

  it("#8657: npm's line from an older engine, which gave it on a Mac too, leaves OpenCode's row as it was, and names Terminal there", () => {
    const command = "npm install -g opencode-ai@1";
    for (const [computer, shell] of [
      ["studio", "Terminal"],
      ["this PC", "PowerShell"],
    ] as const) {
      const { row: own, says, folded } = shown("opencode", command, computer);
      expect(says).toContain("Get OpenCode");
      expect(own).not.toMatch(/nodejs|Install OpenCode/u);
      expect(folded).toContain(
        `Run OpenCode's command in ${shell}, then press Check again.${command}`,
      );
    }
  });

  it("#8988: Claude Code's and Codex's rows lead with the command and say which program it is, with no Get", () => {
    for (const [agent, name, app, command] of [
      ["claude", "Claude Code", "Claude", "irm https://claude.ai/install.ps1 | iex"],
      ["codex", "Codex", "ChatGPT", "irm https://chatgpt.com/codex/install.ps1 | iex"],
    ] as const) {
      const what = `Clawtrate uses ${name}, not the ${app} desktop app. Run this in PowerShell, then press Check again.${command}CopyCheck again`;
      for (const computer of ["this PC", "studio"]) {
        const { row: own, says, folded } = shown(agent, command, computer);
        expect(own).toContain(`<p class="fr-name">Install ${name}</p>`);
        expect(says).toContain(`Clawtrate can't install it on ${computer}.${what}`);
        expect(says).not.toContain(`Get ${name}`);
        expect(folded).toBe("");
        // One that can't be started: its short sentence, as the command stands right below.
        const refused = shown(agent, command, computer, { launcherRefused: true });
        expect(refused.says).toContain(
          `Clawtrate found ${name} on ${computer} but can't start this copy.${what}`,
        );
      }
      const mac = shown(agent, "curl -fsSL https://example.com/install.sh | bash", "this Mac");
      expect(mac.says).toContain(`Get ${name}`);
      expect(mac.row).not.toMatch(/desktop app|PowerShell/u);
      expect(mac.folded).toContain("command in Terminal, then press Check again.");
    }
  });

  it("#8657: GitHub Copilot's says to install Node.js first too, under Other ways, and keeps Get", () => {
    const { says, folded } = shown("copilot", COPILOT, "this PC");
    expect(says).toContain("Get GitHub Copilot");
    expect(folded).toContain(
      `${NODE} Then run GitHub's command in PowerShell and press Check again.${COPILOT}`,
    );
  });

  it("#8657: a command that isn't npm's says nothing of Node.js, and OpenCode's row on a Mac is as it was", () => {
    for (const computer of ["this PC", "studio"]) {
      const kiro = shown("kiro", "irm 'https://cli.kiro.dev/install.ps1' | iex", computer);
      expect(kiro.folded).toContain("Run Kiro's command in PowerShell, then press Check again.");
      expect(kiro.row).not.toContain("nodejs");
    }
    const mac = shown("opencode", "curl -fsSL https://opencode.ai/install | bash", "this Mac");
    expect(mac.says).toContain("Get OpenCode");
    expect(mac.row).not.toMatch(/nodejs|Install OpenCode/u);
    expect(mac.folded).toContain("Run OpenCode's command in Terminal, then press Check again.");
  });
});

describe("#8989: Claude Code that is there and doesn't start", () => {
  const shown = (installCommand: string, computer: string, more: Partial<EngineAgent> = {}) => {
    const broken = { ...row("claude", "unchecked"), doesntStart: true as const, installCommand };
    const html = renderToStaticMarkup(
      createElement(BridgeProvider, {
        bridge,
        children: createElement(HelpProvider, {
          open: () => {},
          children: createElement(FirstRun, {
            agents: [{ ...broken, ...more }],
            ...{ accounts: [], computer, first: false },
            ...{ onStart: () => {}, onClose: () => {} },
          }),
        }),
      }),
    ).replaceAll("&#x27;", "'");
    const own = html.slice(html.indexOf('data-agent="claude"'));
    // The command's own parts are one command.
    return own
      .replace(/<\/?span[^>]*>/gu, "")
      .replace(/<[^>]+>/gu, "|")
      .replace(/\|+/gu, "|");
  };
  const LINE = "|Claude Code|Claude Code is installed, but it doesn't start.|";

  it("#8989: on Windows, by any of its commands, its row has the command that installs it again, Check again and Get help, and no Get", () => {
    for (const command of [
      "irm https://claude.ai/install.ps1 | iex",
      "winget install Anthropic.ClaudeCode --force",
      "npm.cmd install -g @anthropic-ai/claude-code",
    ])
      for (const computer of ["this PC", "studio"])
        expect(shown(command, computer)).toContain(
          `${LINE}Run this in PowerShell to install it again, then press Check again.|${command}|Copy|Check again|Get help|`,
        );
  });

  it("#8989: on a Mac the command is for Terminal, npm's too, and Get stays", () => {
    for (const command of [
      "curl -fsSL https://claude.ai/install.sh | bash",
      "npm install -g @anthropic-ai/claude-code",
    ])
      expect(shown(command, "this Mac")).toContain(
        `${LINE}Run this in Terminal to install it again, then press Check again.|${command}|Copy|Get Claude Code|Check again|Get help|`,
      );
  });

  it("#8989: while it is being installed, and without the engine's word for it, its row is as before", () => {
    const command = "curl -fsSL https://claude.ai/install.sh | bash";
    expect(shown(command, "this Mac", { installing: true })).not.toContain("doesn't start.");
    const before = shown(command, "this Mac", { doesntStart: undefined } as never);
    expect(before).toContain("Couldn't check Claude Code");
    expect(before).not.toContain("doesn't start.");
  });
});

it("#8989: a program that couldn't be checked has Get help beside Check again, whether or not Clawtrate installs it, and one that needs a plan doesn't", () => {
  const buttons = (
    agent: EngineAgent["agent"],
    state: EngineAgent["state"],
    repair?: Parameters<typeof FirstRun>[0]["repair"],
  ) => {
    const html = renderToStaticMarkup(
      createElement(BridgeProvider, {
        bridge,
        children: createElement(HelpProvider, {
          open: () => {},
          children: createElement(FirstRun, {
            agents: [row(agent, state)],
            ...{ accounts: [], computer: "this Mac", first: false },
            ...{ onStart: () => {}, onClose: () => {}, ...(repair && { repair }) },
          }),
        }),
      }),
    );
    // The run's own page is one card, ending above Back.
    const own = html.slice(repair ? 0 : html.indexOf(`data-agent="${agent}"`));
    return [
      ...own
        .slice(0, own.indexOf(repair ? "fr-foot" : "</li>"))
        .matchAll(/<button[^>]*>([^<]+)<\/button>/gu),
    ].map(([, words]) => words);
  };
  for (const agent of ["claude", "codex", "opencode", "kiro", "copilot"] as const)
    expect(buttons(agent, "unchecked"), agent).toEqual([W.checkAgain, "Get help"]);
  expect(buttons("claude", "needs-plan")).toEqual([W.checkAgain]);
  // The page Sign in opens under a failed run, too.
  const account = { id: "codex:codex", provider: "codex", subscription: "codex" } as GatewayAccount;
  for (const [status, more] of [
    ["unchecked", ["Get help"]],
    ["needs-plan", []],
  ] as const) {
    const press = {
      answered: true,
      checkAgain: () => {},
      note: () => {},
      current: () => true,
      canStop: () => true,
    };
    expect(buttons("codex", status, { account, status, ...press })).toEqual([
      W.checkAgain,
      ...more,
    ]);
  }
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
      expect(shown(agent), agent).toContain(W.otherWays);
      expect(shown(agent), agent).not.toMatch(/<details[^>]* open/);
      expect(shown(agent).indexOf("<code>")).toBeGreaterThan(shown(agent).indexOf(W.otherWays));
      expect(shown(agent), agent).not.toContain(`>${W.signIn}<`);
    }
  });
});

describe("pi, not there or signed out", () => {
  const shown = (more: Partial<EngineAgent>) => {
    const html = renderToStaticMarkup(
      createElement(BridgeProvider, {
        bridge,
        children: createElement(FirstRun, {
          agents: [{ ...row("pi", "not-found"), canInstall: false, canSignIn: false, ...more }],
          accounts: [],
          computer: "this Mac",
          machine: null,
          first: false,
          opened: "pi",
          onStart: () => {},
          onClose: () => {},
        }),
      }),
    ).replaceAll("&#x27;", "'");
    return html.slice(html.indexOf('data-agent="pi"')).replace(/<[^>]+>/gu, "");
  };

  it("#6986: signed out, pi's command is whole and copied as it is, with the words around it kept apart", () => {
    const says = shown({ state: "not-signed-in", signInCommand: "pi" });
    expect(says).toContain(
      "Run this in Terminal, type /login and choose a provider, then press Check again.piCopy",
    );
    expect(says).not.toMatch(/<provider>|&lt;/u);
  });

  it("#6986: Get pi leads to pi's own download page", () => {
    expect(shown({ installCommand: "curl -fsSL https://pi.dev/install.sh | sh" })).toContain(
      "Get pi",
    );
    expect(DOWNLOADS.pi).toBe("https://pi.dev/download");
  });
});

describe("Antigravity, not there", () => {
  it("#6989: Get Antigravity leads to the steps for its command-line program on its maker's page", () => {
    const html = renderToStaticMarkup(
      createElement(BridgeProvider, {
        bridge,
        children: createElement(FirstRun, {
          agents: [
            {
              ...row("antigravity", "not-found"),
              canInstall: false,
              canSignIn: false,
              installCommand: "curl -fsSL https://antigravity.google/cli/install.sh | bash",
            },
          ],
          accounts: [],
          computer: "this Mac",
          machine: null,
          first: false,
          opened: "antigravity",
          onStart: () => {},
          onClose: () => {},
        }),
      }),
    );
    expect(html.slice(html.indexOf('data-agent="antigravity"'))).toContain("Get Antigravity");
    expect(DOWNLOADS.antigravity).toBe("https://antigravity.google/docs/getting-started/?tab=cli");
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

it("#5255: with no program installed, the welcome offers OpenCode only when the engine lists it", () => {
  const none = { claude: "not-found", codex: "not-found" } as const;
  expect(page(null, true, none)).toContain(
    "Your bots run on your own Claude or ChatGPT plan. Set up the one you have.",
  );
  expect(page("not-found", true, none)).toContain(
    "Use your Claude or ChatGPT plan, or choose OpenCode under More agents.",
  );
  expect(page("not-found", true, none)).not.toContain(W.lead);
});

it("#5255: after OpenCode moves up, the welcome no longer points to More agents", () => {
  for (const folded of [[], ["kiro"]] as const)
    expect(W.leadNone(true, folded)).toBe("Use your Claude or ChatGPT plan, or choose OpenCode.");
});

it("#5255: with a program already there or a look still going, the welcome skips setup instructions", () => {
  const none = { claude: "not-found", codex: "not-found" } as const;
  for (const [html, lead] of [
    [page("not-found", true, { ...none, codex: "not-signed-in" }), W.leadOpenCode],
    [page("ready", true, none), "Your first bot runs on OpenCode."],
    [page("looking", true, none), W.lead],
    [page("not-found", true, { ...none, claude: "unchecked" }), W.leadOpenCode],
  ] as const) {
    expect(html).toContain(lead);
    expect(html).not.toContain("Use your Claude or ChatGPT plan");
    expect(html).not.toContain("Set up the one you have.");
  }
});

describe("#6640: what each choice costs and needs, before one is chosen", () => {
  const UNKNOWN = W.priceUnknown;
  const NEEDS = {
    claude: "Needs a paid Claude plan.",
    codex: "Works with any ChatGPT plan, even the free one.",
    kiro: "Needs a Kiro account, free or paid.",
    copilot: "Needs a GitHub account with Copilot, free or paid.",
  } as const;
  const shown = (agents: EngineAgent[]) =>
    renderToStaticMarkup(
      createElement(BridgeProvider, {
        bridge,
        children: createElement(FirstRun, {
          ...{ agents, accounts: [], computer: "this Mac", first: true },
          ...{ onStart: () => {}, onClose: () => {} },
        }),
      }),
    ).replaceAll("&#x27;", "'");
  /** The agents listed, in order. */
  const order = (html: string) =>
    [...html.matchAll(/data-agent="(\w+)"/g)].map(([, agent]) => agent);
  /** The line under an agent's name. */
  const line = (html: string, agent: string) =>
    /class="fr-line">([^<]*)</.exec(html.slice(html.indexOf(`data-agent="${agent}"`)))?.[1];
  const signedOut = (agent: EngineAgent["agent"]): EngineAgent => ({
    ...row(agent, "not-signed-in"),
    signsInBy: "page",
  });
  const offered = (more: Partial<EngineAgent> = {}): EngineAgent => ({
    ...row("opencode", "unknown"),
    freeModels: "offered",
    ...more,
  });

  it("says it of an agent that isn't on the computer, also once another is ready", () => {
    expect(toSetUp("opencode", "this Mac")).toBe(
      "Use OpenCode without an account or with your own provider. Not on this Mac.",
    );
    for (const [agent, needs] of Object.entries(NEEDS))
      expect(toSetUp(agent as keyof typeof NEEDS, "this Mac")).toBe(`${needs} Not on this Mac.`);
  });

  it("says it of an agent that is there and signed out", () => {
    for (const [agent, needs] of Object.entries(NEEDS))
      expect(line(shown([signedOut(agent as keyof typeof NEEDS)]), agent)).toBe(
        `${needs} Not signed in.`,
      );
    const byHand = { ...row("kiro", "not-signed-in"), canSignIn: false };
    expect(line(shown([byHand]), "kiro")).toBe(W.signInThere("Kiro"));
  });

  it("lists models that need no account first, where the engine found them and nothing else can run a bot", () => {
    const html = shown([signedOut("claude"), signedOut("codex"), offered()]);
    expect(order(html)).toEqual(["opencode", "claude", "codex"]);
    expect(line(html, "opencode")).toBe(UNKNOWN);
    // Never chosen by itself: its Set up is a press, and Start waits.
    expect(html).toContain(`>${W.setUp}<`);
    expect(html).not.toContain(W.usesFreeModels);
    expect(html).toMatch(new RegExp(`disabled[^>]*>${W.start}<`));
  });

  it("shows the choice that needs no account first even with a ready account and keeps Start available", () => {
    const html = shown([row("claude", "ready"), signedOut("codex"), offered()]);
    expect(order(html)).toEqual(["opencode", "claude", "codex"]);
    expect(line(html, "opencode")).toBe(UNKNOWN);
    expect(html).toContain(">Ready<");
    expect(html).not.toMatch(new RegExp(`disabled[^>]*>${W.start}<`));
  });

  it("names the two agents installed together when there is a third choice", () => {
    const missing = [row("claude", "not-found"), row("codex", "not-found")];
    for (const other of [offered(), row("opencode", "not-found")]) {
      const html = shown([...missing, other]);
      expect(html).toContain(">Set up Claude Code and Codex<");
      expect(html).not.toContain(">Set up both<");
    }
    expect(shown(missing)).toContain(">Set up both<");
  });

  it("does not offer OpenCode without an installer or a command", () => {
    const html = page(
      "not-found",
      true,
      { claude: "not-found", codex: "not-found" },
      {
        installCommand: null,
      },
    );
    expect(html).not.toContain("choose OpenCode");
  });

  it("does not offer OpenCode without an account when it has no models or cannot run a bot", () => {
    for (const each of [
      row("opencode", "not-signed-in"),
      row("opencode", "unchecked"),
      offered({ programNeeds: "runs" }),
      offered({ programUntried: 2 }),
    ]) {
      const html = shown([signedOut("claude"), signedOut("codex"), each]);
      expect(order(html)).toEqual(["claude", "codex", "opencode"]);
      expect(html).not.toMatch(/no account needed/i);
      expect(html).not.toContain(W.leadOpenCode);
      expect(shown([row("claude", "ready"), each])).not.toContain(W.leadOpenCode);
    }
  });
});

describe("Before setup", () => {
  const account = (
    agent: EngineAgent["agent"],
    more: Partial<GatewayAccount> = {},
  ): GatewayAccount => ({
    id: `${agent}:${agent}`,
    provider: agent,
    label: null,
    type: null,
    status: "ok",
    expiresAt: null,
    kind: "subscription",
    made: null,
    keptBy: null,
    logoutSupported: false,
    ...more,
  });
  const model = (provider: string, id = "default") => ({
    provider,
    id,
    name: id,
    available: true,
    levels: [],
    defaultLevel: null,
  });
  it("#8081: Welcome hides a saved plan at its limit and keeps another on the same program", () => {
    const agents = [row("claude", "ready"), row("codex", "ready")];
    const work = account("codex", { id: "codex:work", label: "Work" });
    const accounts = {
      ...initialAccountsState,
      models: [model("codex"), model("claude")],
      accounts: [account("claude"), account("codex"), work],
    };
    const warning = [{ account: "codex:codex" }];
    expect(firstAnswer(agents, "studio", accounts, 0, "codex:codex", warning)).toBeNull();
    expect(firstAnswer(agents, "studio", accounts, 0, work.id, warning)).toContain("Work");
    expect(firstAnswer(agents, "studio", accounts, 0, "codex:codex", [])).toContain("Codex");
  });

  it("#7464: setup never promises a first bot on an account that named no paid plan", () => {
    const agents = [row("claude", "ready")];
    const unpaid = account("claude", { namesNoPaidPlan: true });
    const accounts = { ...initialAccountsState, accounts: [unpaid] };
    expect(firstAnswer(agents, "studio", accounts, 0)).toBeNull();
    expect(firstAnswer(agents, "studio", { ...accounts, models: [model("claude")] }, 0)).toBeNull();
    const paid = account("claude", { id: "claude:work", label: "Work", startsHere: true });
    expect(
      firstAnswer(
        agents,
        "studio",
        {
          ...accounts,
          accounts: [unpaid, paid],
          models: [model("claude")],
        },
        0,
      ),
    ).toContain("Work");
  });

  it("#6452: the first plan comes from New bot, even when listed second, and never from its title", () => {
    const agents = [row("claude", "ready"), row("codex", "ready")];
    const claude = account("claude", { title: "Your Claude Max plan" });
    const accounts = {
      ...initialAccountsState,
      models: [model("codex"), model("claude")],
      accounts: [account("codex", { plan: "plus" }), claude],
    };
    expect(firstAnswer(agents, "studio", accounts, 0)).toBe(
      "Your first bot runs on Codex, with ChatGPT Plus. Clawtrate keeps its chats on studio.",
    );
    expect(firstAnswer(agents, "this Mac", { ...accounts, accounts: [claude] }, 0)).toBe(
      "Your first bot runs on Claude Code. Clawtrate keeps its chats on this Mac.",
    );
    expect(firstAnswer(agents, "this Mac", null, 0)).toBeNull();
  });

  it("#6452: only a chosen OpenCode model with a known free price gets its short name", () => {
    const id = "opencode/demo";
    const show = (
      note: string,
      chosen = true,
      named = true,
      price?: "free" | "unknown" | "paid",
    ) => {
      const freeModels = chosen ? "chosen" : "offered";
      const accounts: AccountsState = {
        ...initialAccountsState,
        accounts: [account("opencode", { status: "unknown", freeModels })],
        models: [
          { ...model("opencode"), startingModelId: id, ...(named && { today: "Demo" }), note },
          { ...model("opencode", id), note, ...(price && { price }) },
        ],
      };
      return firstAnswer([{ ...row("opencode", "unknown"), freeModels }], "this Mac", accounts, 0);
    };
    const free =
      "Your first bot runs on OpenCode (demo, free). Clawtrate keeps its chats on this Mac.";
    expect(show("Free. Its maker may use your chats.")).toBe(free);
    expect(show("", true, true, "free")).toBe(free);
    expect(show("Free", false)).toBeNull();
    for (const line of [
      show("OpenCode didn't say what it costs."),
      show("Free", true, true, "unknown"),
      show("Free", true, true, "paid"),
      show("Free", true, false),
    ]) {
      expect(line).toBe("Your first bot runs on OpenCode. Clawtrate keeps its chats on this Mac.");
    }
  });

  const neither = { claude: "not-found", codex: "not-found" } as const;

  it("#6452: a ready agent replaces the welcome sentence only on the first run", () => {
    const ready = page(null, true, { codex: "not-found" });
    expect(ready).toContain(
      "Your first bot runs on Claude Code. Clawtrate keeps its chats on this Mac.",
    );
    expect(ready).not.toContain(W.lead);
    expect(page(null, false, { codex: "not-found" })).not.toContain("Your first bot runs on");
    for (const where of ["this PC", "studio"]) {
      expect(firstAnswer([row("claude", "ready")], where, null, 0)).toBe(
        `Your first bot runs on Claude Code. Clawtrate keeps its chats on ${where}.`,
      );
    }
  });

  it("#6452: before setup or while checking, the original welcome stands alone", () => {
    const empty = page(null, true, neither);
    expect(empty).toContain(W.leadNone(false, []));
    for (const html of [
      empty,
      page("unknown", true, neither),
      page(null, true, { codex: "looking" }),
    ]) {
      expect(html).not.toContain("Clawtrate keeps");
      expect(html).not.toContain("Your first bot runs on");
    }
    expect(page(null, true, { codex: "looking" })).toContain(W.lead);
  });
});
