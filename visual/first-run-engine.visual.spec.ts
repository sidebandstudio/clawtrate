// The engine's first-run page, "What your bots run on", against approved baselines, dark, at 1440
// and at phone width; and what its presses send. The fixture's connection is made the engine
// owner's as its client folds it (packages/engine-client/src/fold/connection.ts), its agents' rows
// as the engine last looked at them, and the engine's answers to the page's calls are the test's.
import { test, type Page } from "@playwright/test";
import type { ClawtrateState, EngineAgent } from "../packages/core/src/index.ts";
import { contextFor, expect, openFixture, settle, SIZES, type Theme } from "./fixture.ts";

const FIRST = "scene=first-bot&access=admin&accounts=none";
const COMMANDS = {
  claude: "curl -fsSL https://claude.ai/install.sh | bash",
  codex: "curl -fsSL https://chatgpt.com/codex/install.sh | CODEX_NON_INTERACTIVE=1 sh",
};

const row = (
  agent: EngineAgent["agent"],
  state: EngineAgent["state"],
  more: Partial<EngineAgent> = {},
): EngineAgent => ({
  agent,
  state,
  canInstall: true,
  canSignIn: true,
  installCommand: COMMANDS[agent],
  installing: false,
  installUnfinished: false,
  signingIn: false,
  lastSignIn: null,
  ...more,
});

/** The engine's rows, on the owner's connection to it on `computer`. */
async function agents(page: Page, rows: EngineAgent[], computer = "this Mac") {
  await page.evaluate(
    ({ rows, computer }) => {
      const { clawtrateFixture } = window as unknown as {
        clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
      };
      clawtrateFixture.setState((state) => ({
        ...state,
        connection: {
          ...state.connection,
          engine: true,
          computer,
          scopes: ["read", "operate", "manage", "owner"],
        },
        engineAgents: rows,
      }));
    },
    { rows, computer },
  );
}

/**
 * The engine's answer to each of the page's calls by its type: a value, `hold` (none comes) or
 * `refuse`. The calls made are kept in `window.agentCalls`.
 */
async function answers(page: Page, given: Record<string, unknown>) {
  await page.evaluate((given) => {
    const host = window as unknown as {
      clawtrateFixture: { invoke(command: { type: string }): Promise<unknown> };
      agentCalls: unknown[];
    };
    const invoke = host.clawtrateFixture.invoke.bind(host.clawtrateFixture);
    host.agentCalls = [];
    host.clawtrateFixture.invoke = (command) => {
      if (!(command.type in given)) return invoke(command);
      host.agentCalls.push(command);
      const answer = given[command.type];
      if (answer === "hold") return new Promise(() => {});
      if (answer === "refuse") return Promise.reject(new Error("refused"));
      return Promise.resolve(answer);
    };
  }, given);
}

const calls = (page: Page) =>
  page.evaluate(() => (window as unknown as { agentCalls: unknown[] }).agentCalls);

/** The page, open by itself on the engine owner's first run, over New bot's own. */
async function firstRun(page: Page, rows: EngineAgent[], computer?: string, theme?: Theme) {
  await openFixture(page, FIRST, theme);
  await page.getByTestId("new-bot").waitFor();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("new-bot")).toHaveCount(0);
  await answers(page, {
    installAgent: "hold",
    signInAgent: "hold",
    stopAgentSignIn: undefined,
    refreshAccounts: undefined,
  });
  await agents(page, rows, computer);
  const shown = page.getByTestId("first-run");
  await expect(shown.getByRole("heading", { name: "What your bots run on" })).toBeVisible();
  return shown;
}

const agentRow = (page: Page, agent: string) =>
  page.getByTestId("first-run").locator(`[data-agent="${agent}"].fr-agent`);

async function picture(page: Page, name: string, size: string, theme: Theme = "dark") {
  await page.mouse.move(0, 0);
  await settle(page);
  await expect(page).toHaveScreenshot(`engine-first-run-${name}-${theme}-${size}.png`);
}

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`The engine's first run at ${size.name}`, () => {
    test.use(contextFor(size));

    test("one is ready: Start is the one white button", async ({ page }) => {
      const shown = await firstRun(page, [row("claude", "ready"), row("codex", "not-found")]);
      await expect(agentRow(page, "claude")).toContainText("Ready");
      await expect(agentRow(page, "codex")).toContainText("Not on this Mac.");
      await expect(shown.getByRole("button", { name: "Start" })).toBeEnabled();
      await expect(shown.getByRole("button", { name: "Skip for now" })).toHaveCount(0);
      await picture(page, "ready", size.name);
    });
  });

  test.describe(`The engine's first run, light, at ${size.name}`, () => {
    test.use(contextFor(size, "light"));

    test("one is ready, each agent beside its own logo", async ({ page }) => {
      await firstRun(page, [row("claude", "ready"), row("codex", "not-found")], undefined, "light");
      for (const [agent, logo] of [
        ["claude", "claude-code"],
        ["codex", "codex"],
      ] as const)
        await expect(
          agentRow(page, agent).locator(`.fr-mark[data-logo="${logo}"] svg`),
        ).toBeVisible();
      await picture(page, "ready", size.name, "light");
    });
  });
}

test.describe("The engine's first run at 1440", () => {
  test.use(contextFor(SIZES[0]!));

  test("looking: each row waits on its line, and Start waits", async ({ page }) => {
    const shown = await firstRun(page, [row("claude", "looking"), row("codex", "looking")]);
    await expect(shown.getByText("Looking on this Mac…")).toHaveCount(2);
    await expect(shown.getByRole("button", { name: "Start" })).toBeDisabled();
    await picture(page, "looking", "1440");
  });

  test("a look cut short: the row says so, and Check again looks again", async ({ page }) => {
    await firstRun(page, [row("claude", "unchecked"), row("codex", "ready")]);
    const claude = agentRow(page, "claude");
    await expect(claude).toContainText("Couldn't check Claude Code.");
    await claude.getByRole("button", { name: "Check again" }).click();
    expect(await calls(page)).toEqual([{ type: "refreshAccounts" }]);
  });

  test("nothing here yet: the first Set up is white, beside Set up both", async ({ page }) => {
    const shown = await firstRun(page, [row("claude", "not-found"), row("codex", "not-found")]);
    await expect(agentRow(page, "claude")).toContainText("Your Claude plan. Not on this Mac.");
    await expect(shown.getByRole("button", { name: "Set up both" })).toBeVisible();
    await expect(shown.locator('[data-variant="primary"]:enabled')).toHaveText("Set up");
    await picture(page, "nothing-yet", "1440");
  });

  test("Set up installs once, and Show command shows the engine's line", async ({ page }) => {
    await firstRun(page, [row("claude", "not-found"), row("codex", "not-found")]);
    await agentRow(page, "claude").getByRole("button", { name: "Set up" }).click();
    await agents(page, [
      row("claude", "not-found", { installing: true }),
      row("codex", "not-found"),
    ]);
    const claude = agentRow(page, "claude");
    await expect(claude).toContainText("Installing Claude Code…");
    await expect(claude.getByRole("button", { name: "Cancel" })).toHaveCount(0);
    await claude.getByRole("button", { name: "Show command" }).click();
    await expect(claude.locator("code")).toHaveText(COMMANDS.claude);
    expect(await calls(page)).toEqual([{ type: "installAgent", agent: "claude" }]);
    await picture(page, "installing", "1440");
  });

  test("installed: step 2 waits for its press", async ({ page }) => {
    await firstRun(page, [row("claude", "not-found"), row("codex", "not-found")]);
    await agentRow(page, "claude").getByRole("button", { name: "Set up" }).click();
    await agents(page, [row("claude", "not-signed-in"), row("codex", "not-found")]);
    const claude = agentRow(page, "claude");
    await expect(claude).toContainText("Step 2 of 2");
    await expect(claude).toContainText("Installed");
    expect(await calls(page)).toEqual([{ type: "installAgent", agent: "claude" }]);
    await picture(page, "installed", "1440");
  });

  test("signing in: Claude Code does it, and Cancel stops only that one", async ({ page }) => {
    await firstRun(page, [row("claude", "not-signed-in"), row("codex", "not-signed-in")]);
    await agentRow(page, "claude").getByRole("button", { name: "Sign in" }).click();
    await agents(page, [
      row("claude", "not-signed-in", { signingIn: true }),
      row("codex", "not-signed-in"),
    ]);
    const claude = agentRow(page, "claude");
    await expect(claude).toContainText("Waiting for Claude Code");
    await picture(page, "signing-in", "1440");
    await claude.getByRole("button", { name: "Cancel" }).click();
    expect(await calls(page)).toEqual([
      { type: "signInAgent", agent: "claude" },
      { type: "stopAgentSignIn", agent: "claude" },
    ]);
    // The engine's record of the stop says it didn't finish, with Sign in and Check again.
    await agents(page, [
      row("claude", "not-signed-in", { lastSignIn: "not-finished" }),
      row("codex", "not-signed-in"),
    ]);
    await expect(claude).toContainText("Sign-in didn't finish.");
    await expect(claude.getByRole("button", { name: "Check again" })).toBeVisible();
  });

  test("where the engine starts no sign-in, Sign in sends nothing", async ({ page }) => {
    await firstRun(page, [row("claude", "not-signed-in", { canSignIn: false })], "this PC");
    await agentRow(page, "claude").getByRole("button", { name: "Sign in" }).click();
    const claude = agentRow(page, "claude");
    await expect(claude).toContainText(
      "Sign in inside Claude Code itself, then press Check again.",
    );
    expect(await calls(page)).toEqual([]);
  });

  test("after Set up both, the next opens at its step once one is Ready", async ({ page }) => {
    const shown = await firstRun(page, [row("claude", "not-found"), row("codex", "not-found")]);
    await shown.getByRole("button", { name: "Set up both" }).click();
    await agents(page, [row("claude", "ready"), row("codex", "not-signed-in")]);
    await expect(agentRow(page, "codex")).toContainText("Step 2 of 2");
    await expect(shown.locator('[data-variant="primary"]:enabled')).toHaveText("Start");
    expect(await calls(page)).toEqual([
      { type: "installAgent", agent: "claude" },
      { type: "installAgent", agent: "codex" },
    ]);
    await picture(page, "next-step", "1440");
  });

  test("a sign-in that didn't finish says so, with Sign in and Check again", async ({ page }) => {
    await firstRun(page, [row("claude", "not-signed-in"), row("codex", "not-found")]);
    await answers(page, { signInAgent: { result: "failed", reason: "could-not-start" } });
    await agentRow(page, "claude").getByRole("button", { name: "Sign in" }).click();
    const claude = agentRow(page, "claude");
    await expect(claude).toContainText("Sign-in didn't finish.");
    await expect(claude.getByRole("button", { name: "Check again" })).toBeVisible();
    await picture(page, "sign-in-unfinished", "1440");
  });

  test("an install that didn't finish says how, with Try again and Check again", async ({
    page,
  }) => {
    await firstRun(page, [row("claude", "not-found"), row("codex", "not-found")]);
    await answers(page, { installAgent: { result: "failed", reason: "download-failed" } });
    await agentRow(page, "codex").getByRole("button", { name: "Set up" }).click();
    const codex = agentRow(page, "codex");
    await expect(codex).toContainText("Codex didn't finish installing.");
    await expect(codex).toContainText(
      "The download didn't finish. Try again, or run Codex's command in Terminal, then press Check again.",
    );
    await expect(codex.locator("code")).toHaveText(COMMANDS.codex);
    await expect(codex.getByRole("link")).toHaveCount(0);
    await expect(codex.getByRole("button", { name: "Try again" })).toBeVisible();
    await expect(codex.getByRole("button", { name: "Check again" })).toBeVisible();
    await picture(page, "install-unfinished", "1440");
  });

  test("taking longer than usual: Check again only", async ({ page }) => {
    await firstRun(page, [row("claude", "not-found"), row("codex", "not-found")]);
    await answers(page, { installAgent: { result: "failed", reason: "timed-out" } });
    await agentRow(page, "codex").getByRole("button", { name: "Set up" }).click();
    const codex = agentRow(page, "codex");
    await expect(codex).toContainText("Installing is taking longer than usual.");
    await expect(codex.getByRole("button")).toHaveText(["Check again"]);
    await picture(page, "install-slow", "1440");
  });

  test("where the engine can't install, the maker's command and Check again", async ({ page }) => {
    const line = "irm https://claude.ai/install.ps1 | iex";
    await firstRun(
      page,
      [row("claude", "not-found", { canInstall: false, installCommand: line })],
      "this PC",
    );
    await agentRow(page, "claude").getByRole("button", { name: "Set up" }).click();
    const claude = agentRow(page, "claude");
    await expect(claude).toContainText("Clawtrate can't install it on this PC yet.");
    await expect(claude.locator("code")).toHaveText(line);
    expect(await calls(page)).toEqual([]);
    await picture(page, "by-hand", "1440");
  });
});
