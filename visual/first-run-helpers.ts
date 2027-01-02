// The engine's first-run page in a visual test: its agents' rows, the engine's answers to the page's
// calls, and its pictures. The fixture's connection is made the engine owner's as its client folds
// it (packages/engine-client/src/fold/connection.ts).
import type { Page } from "@playwright/test";
import type { ClawtrateState, EngineAgent } from "../packages/core/src/index.ts";
import { expect, openFixture, settle, type Theme } from "./fixture.ts";

const FIRST = "scene=first-bot&access=admin&accounts=none";
export const COMMANDS = {
  claude: "curl -fsSL https://claude.ai/install.sh | bash",
  codex: "curl -fsSL https://chatgpt.com/codex/install.sh | CODEX_NON_INTERACTIVE=1 sh",
  opencode: "curl -fsSL https://opencode.ai/install | bash -s -- --version 1.19.6",
  kiro: "curl -fsSL https://cli.kiro.dev/install | bash -s -- --version 3.14.0",
  copilot: "curl -fsSL https://gh.io/copilot-install | VERSION=v1.0.129 bash",
  pi: "curl -fsSL https://pi.dev/install.sh | sh",
  antigravity: "curl -fsSL https://antigravity.google/cli/install.sh | bash",
};

export const row = (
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
/** `owner` false: another computer's app, paired with the engine, whose sign-ins go by code. */
export async function agents(page: Page, rows: EngineAgent[], computer = "this Mac", owner = true) {
  await page.evaluate(
    ({ rows, computer, owner }) => {
      const { clawtrateFixture } = window as unknown as {
        clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
      };
      clawtrateFixture.setState((state) => ({
        ...state,
        connection: {
          ...state.connection,
          engine: true,
          computer,
          scopes: ["read", "operate", "manage", ...(owner ? ["owner"] : [])],
        },
        engineAgents: rows,
      }));
    },
    { rows, computer, owner },
  );
}

/**
 * The engine's answer to each of the page's calls by its type: a value, `hold` (none comes until
 * `release`) or `refuse`. The calls made are kept in `window.agentCalls`.
 */
export async function answers(page: Page, given: Record<string, unknown>) {
  await page.evaluate((given) => {
    const host = window as unknown as {
      clawtrateFixture: { invoke(command: { type: string }): Promise<unknown> };
      agentCalls: unknown[];
      agentHeld: Record<string, (answer: unknown) => void>;
    };
    const invoke = host.clawtrateFixture.invoke.bind(host.clawtrateFixture);
    host.agentCalls = [];
    host.agentHeld = {};
    host.clawtrateFixture.invoke = (command) => {
      if (!(command.type in given)) return invoke(command);
      host.agentCalls.push(command);
      const answer = given[command.type];
      if (answer === "hold")
        return new Promise((resolve) => (host.agentHeld[command.type] = resolve));
      if (answer === "refuse") return Promise.reject(new Error("refused"));
      return Promise.resolve(answer);
    };
  }, given);
}

export const calls = (page: Page) =>
  page.evaluate(() => (window as unknown as { agentCalls: unknown[] }).agentCalls);

/** The held call of `type`, answered now with `answer`. */
export const release = (page: Page, type: string, answer: unknown) =>
  page.evaluate(
    ([type, answer]) =>
      (window as unknown as { agentHeld: Record<string, (answer: unknown) => void> }).agentHeld[
        type as string
      ]!(answer),
    [type, answer] as const,
  );

/** The page, open by itself on the engine owner's first run. */
export async function firstRun(
  page: Page,
  rows: EngineAgent[],
  computer?: string,
  owner = true,
  theme?: Theme,
) {
  await openFixture(page, FIRST, theme);
  await expect(page.getByTestId("new-bot")).toHaveCount(0);
  await answers(page, {
    installAgent: "hold",
    signInAgent: "hold",
    stopAgentSignIn: undefined,
    refreshAccounts: undefined,
  });
  await agents(page, rows, computer, owner);
  const shown = page.getByTestId("first-run");
  await expect(shown.getByRole("heading", { name: "What your bots run on" })).toBeVisible();
  return shown;
}

export const agentRow = (page: Page, agent: string) =>
  page.getByTestId("first-run").locator(`[data-agent="${agent}"].fr-agent`);

export async function picture(page: Page, name: string, size: string, theme: Theme = "dark") {
  await page.mouse.move(0, 0);
  await settle(page);
  await expect(page).toHaveScreenshot(`engine-first-run-${name}-${theme}-${size}.png`);
}
