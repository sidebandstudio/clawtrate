// Subscriptions as an engine gives them: each by its agent's name, with its logo. The fixture's own
// sample is an OpenClaw gateway's. The names and plans are made up.
import type { Page } from "@playwright/test";
import type {
  BotBinding,
  ClawtrateState,
  EngineAgent,
  GatewayAccount,
} from "../packages/core/src/index.ts";

/**
 * Otto on Claude Code's own (Max, where new bots start), Marlow on an added Claude Code "Work"
 * (Team), Pip on Codex's own (Plus), signed out when `signedOut`; an added Codex "Side project"
 * with no bot; Juniper and Quartermaster on Claude Code's own too. Both agents can be signed in.
 */
export async function engineSubscriptions(page: Page, signedOut = false) {
  await page.evaluate((signedOut) => {
    const { clawtrateFixture } = window as unknown as {
      clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
    };
    const account = (id: string, more: Partial<GatewayAccount>): GatewayAccount => ({
      id,
      provider: id.split(":")[0]!,
      label: "Default",
      type: null,
      status: "ok",
      expiresAt: null,
      kind: "subscription",
      made: null,
      keptBy: null,
      logoutSupported: false,
      subscription: id.split(":")[1]!,
      ...more,
    });
    clawtrateFixture.setState((state) => {
      const bound = (botId: string, account: string): BotBinding => ({
        ...(state.accounts.bindings.find((each) => each.botId === botId) ??
          state.accounts.bindings[0]!),
        botId,
        primary: `${account.split(":")[0]}/default@${account}`,
        provider: account.split(":")[0]!,
        model: "default",
        account,
        mode: "account",
        fallbacks: null,
        suffixLost: false,
        accountMissing: false,
        effort: null,
        order: null,
        evidence: {
          status: "none",
          error: null,
          checkedAt: null,
          lastMatchAt: null,
          lostAt: null,
        } as BotBinding["evidence"],
        fallbacksUnwritten: false,
      });
      const juniper = state.bots.find((bot) => bot.name === "Juniper")!.id;
      return {
        ...state,
        // A gateway's own bot has no place on the engine.
        bots: state.bots.filter((bot) => bot.id !== "main"),
        engineAgents: (["claude", "codex"] as const).map((agent) => ({
          agent,
          state: agent === "codex" && signedOut ? ("not-signed-in" as const) : ("ready" as const),
          canInstall: true,
          canSignIn: true,
          installCommand: null,
          installing: false,
          installUnfinished: false,
          signingIn: false,
          lastSignIn: null,
        })),
        accounts: {
          ...state.accounts,
          status: "ready",
          modelsStatus: "ready",
          error: null,
          accounts: [
            account("claude:claude", { plan: "max", startsHere: true }),
            account("codex:codex", { plan: "plus", status: signedOut ? "missing" : "ok" }),
            account("claude:work", { label: "Work", plan: "team", ownSignIn: "ready" }),
            account("codex:side", { label: "Side project", ownSignIn: "ready" }),
          ],
          models: ["claude", "codex"].map((provider) => ({
            provider,
            id: "default",
            name: provider === "claude" ? "Claude Code picks" : "Codex picks",
            available: true,
            levels: [],
            defaultLevel: null,
            supportsFast: false,
          })),
          bindings: [
            bound("otto", "claude:claude"),
            bound(juniper, "claude:claude"),
            bound("marlow", "claude:work"),
            bound("pip", "codex:codex"),
            bound("quartermaster", "claude:claude"),
          ],
        },
      };
    });
  }, signedOut);
}

/**
 * The failed turn names its own subscription. Its program has since confirmed it is signed out, or,
 * `unpaid`, signed in with no paid plan named; the other rows' own subscriptions are listed then.
 */
export async function signedOutRun(
  page: Page,
  rows: EngineAgent[],
  kind: "not-signed-in" | "auth-required" | "not-found",
  unpaid = false,
) {
  await page.evaluate(
    ({ rows, kind, unpaid }) => {
      const { clawtrateFixture } = window as unknown as {
        clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
      };
      const provider = rows[0]!.agent;
      const account = `${provider}:${provider}`;
      clawtrateFixture.setState((state) => {
        const ended = Object.values(state.transcripts)
          .flatMap((t) => t.runs)
          .find((run) => run.error)!.endedAt!;
        return {
          ...state,
          connection: {
            ...state.connection,
            engine: true,
            computer: "this Mac",
            scopes: ["read", "operate", "manage", "owner"],
          },
          engineAgents: rows.map((row) => ({ ...row, lookedAt: ended + 1_000 })),
          accounts: {
            ...state.accounts,
            accounts: (unpaid ? rows : rows.slice(0, 1)).map(
              ({ agent, state, launcherRefused }) => ({
                id: `${agent}:${agent}`,
                provider: agent,
                subscription: agent,
                label: "Default",
                type: null,
                status:
                  state === "not-found"
                    ? "not-found"
                    : unpaid && state === "needs-plan"
                      ? "ok"
                      : "missing",
                ...(launcherRefused && { launcherRefused }),
                expiresAt: null,
                kind: "subscription",
                made: null,
                keptBy: null,
                logoutSupported: false,
                ...(unpaid && agent === provider && { namesNoPaidPlan: true as const }),
              }),
            ),
            bindings: state.accounts.bindings.map((each) =>
              each.botId === "otto" ? { ...each, provider, account } : each,
            ),
          },
          transcripts: Object.fromEntries(
            Object.entries(state.transcripts).map(([key, transcript]) => [
              key,
              {
                ...transcript,
                runs: transcript.runs.map((run) =>
                  run.error
                    ? { ...run, error: { message: "", kind, subscription: provider } }
                    : run,
                ),
              },
            ]),
          ),
        };
      });
    },
    { rows, kind, unpaid },
  );
}
