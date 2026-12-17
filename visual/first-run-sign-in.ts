// The engine's first-run page in the fixture, for its specs: its connection made the engine
// owner's as its client folds it (packages/engine-client/src/fold/connection.ts), its agents' rows
// as the engine last looked at them, and the engine's answers to the page's calls the test's.
import type { Page } from "@playwright/test";
import type { ClawtrateState, ConnectionState, EngineAgent } from "../packages/core/src/index.ts";
import { ENGINE_PROTOCOL } from "../packages/engine/src/wire/frames.ts";
import { welcomed } from "../packages/engine-client/src/fold/connection.ts";
import { expect, NOW, openFixture, type Theme } from "./fixture.ts";

const FIRST = "scene=first-bot&access=admin&accounts=none";
export const COMMANDS = {
  claude: "curl -fsSL https://claude.ai/install.sh | bash",
  codex: "curl -fsSL https://chatgpt.com/codex/install.sh | CODEX_NON_INTERACTIVE=1 sh",
  opencode: "npm install -g opencode-ai@1",
  kiro: "curl -fsSL https://cli.kiro.dev/install | bash",
  copilot: "npm install -g @github/copilot@1",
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
          // The engine's client asks for no scopes of its own.
          requestedScopes: [],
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
      agentDropped: Record<string, (error: Error) => void>;
    };
    const invoke = host.clawtrateFixture.invoke.bind(host.clawtrateFixture);
    host.agentCalls = [];
    host.agentHeld = {};
    host.agentDropped = {};
    host.clawtrateFixture.invoke = (command) => {
      if (!(command.type in given)) return invoke(command);
      host.agentCalls.push(command);
      const answer = given[command.type];
      if (answer === "hold")
        return new Promise((resolve, reject) => {
          host.agentHeld[command.type] = resolve;
          host.agentDropped[command.type] = reject;
        });
      if (answer === "refuse") return Promise.reject(new Error("refused"));
      return Promise.resolve(answer);
    };
  }, given);
}

export const calls = (page: Page) =>
  page.evaluate(() => (window as unknown as { agentCalls: unknown[] }).agentCalls);

/** The engine the page is on now, as each sign-in call and Check again to it is stamped. */
export const engineStamp = (page: Page) =>
  page.evaluate(() => {
    const { clawtrateFixture } = window as unknown as {
      clawtrateFixture: { getState(): ClawtrateState };
    };
    const { gatewayId, target } = clawtrateFixture.getState().connection;
    return { gatewayId, target };
  });

/** The held call of `type`, answered now with `answer`. */
export const release = (page: Page, type: string, answer: unknown) =>
  page.evaluate(
    ([type, answer]) =>
      (window as unknown as { agentHeld: Record<string, (answer: unknown) => void> }).agentHeld[
        type as string
      ]!(answer),
    [type, answer] as const,
  );

/** The held call of `type`, its answer lost with the connection, as the engine's client fails it. */
export const loseAnswer = (page: Page, type: string) =>
  page.evaluate((type) => {
    const host = window as unknown as { agentDropped: Record<string, (error: Error) => void> };
    host.agentDropped[type]!(
      Object.assign(new Error("The engine didn't confirm it."), { name: "OutcomeUnknownError" }),
    );
  }, type);

/** The page, open by itself on the engine owner's first run, over New bot's own. */
export async function firstRun(
  page: Page,
  rows: EngineAgent[],
  computer?: string,
  owner = true,
  theme?: Theme,
) {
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
  await agents(page, rows, computer, owner);
  const shown = page.getByTestId("first-run");
  await expect(shown.getByRole("heading", { name: "What your bots run on" })).toBeVisible();
  return shown;
}

export const agentRow = (page: Page, agent: string) =>
  page.getByTestId("first-run").locator(`[data-agent="${agent}"].fr-agent`);

/** The connection changed as the engine's client changes it (packages/engine-client/src/client.ts). */
export async function connectionTo(
  page: Page,
  change: (connection: ConnectionState) => Partial<ConnectionState>,
) {
  const connection = await page.evaluate(
    () =>
      (
        window as unknown as { clawtrateFixture: { getState(): ClawtrateState } }
      ).clawtrateFixture.getState().connection,
  );
  await page.evaluate(
    (next) => {
      const { clawtrateFixture } = window as unknown as {
        clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
      };
      clawtrateFixture.setState((state) => ({ ...state, connection: next }));
    },
    { ...connection, ...change(connection) },
  );
}

/** The link drops (`dropped`): the client goes on reconnecting, and nothing else changes. */
export const drop = (page: Page) =>
  connectionTo(page, () => ({ status: "reconnecting", retryAt: NOW.getTime() + 4_000 }));

/** The engine on the same target lets this app in again (`welcomed`), with `scopes` this time. */
export const welcome = (page: Page, scopes: ("read" | "operate" | "manage")[], host: string) =>
  connectionTo(page, (connection) =>
    welcomed(
      connection,
      {
        t: "welcome",
        protocol: ENGINE_PROTOCOL,
        engineId: connection.gatewayId!,
        startId: "made-up-start-after-drop",
        version: "0.1.0",
        scopes,
        computer: { host, os: "Windows 11 Pro", arch: "x64" },
      },
      NOW.getTime() + 60_000,
    ),
  );
