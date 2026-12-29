// The fixture made the engine's, for New bot, a bot's Settings tab and Duplicate: its one flag,
// the engine inside this app on this Mac with its owner, and the accounts as the engine's client
// folds them (packages/engine-client/src/fold/accounts.ts): each subscription an account through
// its agent on this Mac, every bot on one of them with its model or the agent's default, and none
// of a gateway's own bot, default model, order, lock, fallbacks, sign-in or half-made bot. The fixture's
// answers are folded as the engine's client gives them (packages/engine-client/src/commands/):
// a copy is made whole or not sent, a bot is made whole, and Refresh says what it found. The
// subscriptions and models are made up.
import { expect, type Locator, type Page } from "@playwright/test";
import type { ClawtrateBridge, ClawtrateState } from "../packages/core/src/index.ts";

type Frames = { releaseFrames: () => void };
/** Animation frames asked for from now wait until `releaseFrames`: a slow frame, made certain. */
export const holdFrames = (page: Page) =>
  page.evaluate(() => {
    const real = window.requestAnimationFrame.bind(window);
    const held: FrameRequestCallback[] = [];
    window.requestAnimationFrame = (callback) => (held.push(callback), 0);
    (window as unknown as Frames).releaseFrames = () => {
      window.requestAnimationFrame = real;
      for (const callback of held.splice(0)) real(callback);
    };
  });
/** Runs the held callbacks and waits until they have run. */
export const releaseFrames = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>((done) => {
        (window as unknown as Frames).releaseFrames();
        requestAnimationFrame(() => done());
      }),
  );
/**
 * `press`, then Tab, before the page draws a frame: `first` has focus as the press ends, and a frame
 * that comes late leaves focus where Tab put it (#531).
 */
export async function tabRightAfter(page: Page, press: () => Promise<unknown>, first: Locator) {
  await holdFrames(page);
  await press();
  expect(await first.evaluate((control) => control === document.activeElement)).toBe(true);
  await page.keyboard.press("Tab");
  const reached = await page.evaluateHandle(() => document.activeElement);
  await releaseFrames(page);
  // A move can wait two frames.
  await page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  );
  expect(await page.evaluate((at) => at === document.activeElement, reached)).toBe(true);
  await expect(first).not.toBeFocused();
}

/** `listed`: the models Codex lists after its default, with efforts; else its default alone. */
export async function onEngine(page: Page, { listed = false }: { listed?: boolean } = {}) {
  await page.evaluate((listed) => {
    type Any = Record<string, unknown>;
    const { clawtrateFixture } = window as unknown as {
      clawtrateFixture: ClawtrateBridge & {
        setState(change: (state: ClawtrateState) => ClawtrateState): void;
      };
    };
    const account = (agent: string, name: string, title: string): Any => ({
      id: `${agent}:${agent}`,
      provider: agent,
      label: "Default",
      type: null,
      status: "ok",
      expiresAt: null,
      kind: "subscription",
      made: null,
      keptBy: null,
      logoutSupported: false,
      title,
      detail: `Through ${name} on this Mac.`,
      subscription: agent,
    });
    const ACCOUNTS = [
      account("codex", "Codex", "Your ChatGPT plan"),
      account("claude", "Claude Code", "Your Claude plan"),
    ];
    const model = (provider: string, id: string, name: string, levels: string[] = []) => ({
      provider,
      id,
      name,
      available: true,
      levels,
      defaultLevel: levels.length > 0 ? "medium" : null,
      supportsFast: levels.length > 0,
    });
    const efforts = ["low", "medium", "high"];
    const MODELS = [
      model("codex", "default", "Codex picks", listed ? efforts : []),
      ...(listed
        ? [model("codex", "gpt-a", "GPT A", efforts), model("codex", "gpt-b", "GPT B")]
        : []),
      model("claude", "default", "Claude Code picks"),
    ];
    const UNREAD = {
      status: "unread",
      checkedAt: null,
      lastMatchAt: null,
      lostAt: null,
      readSeq: null,
      attemptSeq: null,
      startedSeq: null,
      readGateway: null,
      providerRead: false,
      error: null,
    };
    // Every bot on Codex's default subscription, with the agent's default model, and the effort
    // and fast mode the fixture last saved for it.
    const binding = (botId: string, saved: Any | undefined): Any => ({
      botId,
      primary: "codex/default@codex:codex",
      provider: "codex",
      model: "default",
      account: "codex:codex",
      mode: "account",
      fallbacks: null,
      suffixLost: false,
      accountMissing: false,
      effort: saved?.effort ?? null,
      fast: saved?.fast ?? null,
      order: null,
      evidence: UNREAD,
      fallbacksUnwritten: false,
    });
    const GATEWAY_BOT = "main";
    const folded = new WeakMap<object, ClawtrateState>();
    const fold = (state: ClawtrateState): ClawtrateState => {
      const known = folded.get(state);
      if (known) return known;
      const { connection } = state;
      // The gateway's own bot (`main`, its default) has no place on the engine, whose first run
      // has no bot at all.
      const bots = state.bots.filter((bot) => bot.id !== GATEWAY_BOT);
      const next = {
        ...state,
        bots,
        connection: {
          ...connection,
          engine: true,
          computer: "this Mac",
          openclawUpdate: null,
          scopes: [...new Set([...connection.scopes, "owner"])],
        },
        accounts: {
          ...state.accounts,
          status: "ready",
          modelsStatus: "ready",
          error: null,
          readOn: {
            gatewayId: connection.gatewayId,
            target: connection.target,
            connectedAt: connection.connectedAt,
          },
          labels: true,
          accounts: ACCOUNTS,
          // The made-up models, then any the fixture's Refresh added for an agent.
          models: [
            ...MODELS,
            ...(state.accounts.models as unknown as Any[]).filter(
              (each) =>
                (each.provider === "codex" || each.provider === "claude") &&
                !MODELS.some((one) => one.provider === each.provider && one.id === each.id),
            ),
          ],
          modelsCut: [],
          modelAllowlist: null,
          defaultModel: null,
          defaults: null,
          mainShared: false,
          firstBotModels: null,
          creation: null,
          signIn: null,
          clear: null,
          bindings: bots.map((bot) =>
            binding(
              bot.id,
              (state.accounts.bindings as unknown as Any[]).find((each) => each.botId === bot.id),
            ),
          ),
        },
      } as unknown as ClawtrateState;
      folded.set(state, next);
      return next;
    };
    const getState = clawtrateFixture.getState.bind(clawtrateFixture);
    clawtrateFixture.getState = () => fold(getState());
    // A new snapshot, so what is already drawn is drawn again from the folded state.
    clawtrateFixture.setState((state) => ({ ...state }));
    const invoke = clawtrateFixture.invoke.bind(clawtrateFixture);
    // The engine's own words where the fixture says the gateway didn't answer.
    const words = (text: string) =>
      text === "The gateway didn't answer in time."
        ? "Your bots' computer didn't confirm this. Check whether it changed before you try again."
        : text;
    clawtrateFixture.invoke = (async (command: Any) => {
      let answer: Any;
      try {
        answer = (await invoke(command as never)) as Any;
      } catch (error) {
        throw new Error(words(error instanceof Error ? error.message : String(error)), {
          cause: error,
        });
      }
      switch (command.type) {
        // A copy the engine didn't make sends nothing more: its refusal is the copy not sent.
        case "duplicateBot":
          return answer.kind === "refused" || answer.kind === "account-changed"
            ? { kind: "not-sent", message: answer.message }
            : answer;
        case "createBot":
          return { ...answer, missing: [] };
        case "refreshModels":
          return answer.status === "done"
            ? {
                ...answer,
                outcome: "ready",
                configured: false,
                hostedList: null,
                counts: null,
                cut: null,
                partial: false,
                failed: false,
              }
            : { ...answer, error: words(String(answer.error)) };
      }
      return answer;
    }) as ClawtrateBridge["invoke"];
  }, listed);
}

/**
 * One of the open bot's instruction files, from its Settings' first section (#3599): How it works
 * (AGENTS.md) or Personality (SOUL.md), by the gear or on a pane already on Settings. Returns the
 * Settings region the editor is drawn in.
 */
export async function openInstructions(
  page: Page,
  row: "How it works" | "Personality" = "How it works",
) {
  const pane = page.getByTestId("work-panel");
  const settings = pane.getByRole("region", { name: "Bot settings" });
  const gear = pane.getByRole("button", { name: /^Bot settings/ });
  const back = settings.getByRole("button", { name: "Back to settings" });
  const rows = settings.getByRole("button", { name: /^How it works/ });
  await expect(gear.or(back).or(rows)).toBeVisible();
  if (await gear.isVisible()) await gear.click();
  if (await back.isVisible()) await back.click();
  await settings.getByRole("button", { name: new RegExp(`^${row}`) }).click();
  await expect(settings.getByRole("heading", { name: row, exact: true })).toBeVisible();
  return settings;
}
