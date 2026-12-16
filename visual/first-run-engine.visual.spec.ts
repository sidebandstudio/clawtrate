// The engine's first-run page, "What your bots run on", against approved baselines, dark, at 1440
// and at phone width; and what its presses send. The fixture's connection is made the engine
// owner's as its client folds it (packages/engine-client/src/fold/connection.ts), its agents' rows
// as the engine last looked at them, and the engine's answers to the page's calls are the test's.
import { test, type Locator, type Page } from "@playwright/test";
import type { ClawtrateState, ConnectionState, EngineAgent } from "../packages/core/src/index.ts";
import { ENGINE_PROTOCOL } from "../packages/engine/src/wire/frames.ts";
import { refusal, welcomed } from "../packages/engine-client/src/fold/connection.ts";
import {
  contextFor,
  expect,
  NOW,
  openFixture,
  OTTO_DISK,
  settingsPage,
  settle,
  SIZES,
  type Theme,
} from "./fixture.ts";

const FIRST = "scene=first-bot&access=admin&accounts=none";
const COMMANDS = {
  claude: "curl -fsSL https://claude.ai/install.sh | bash",
  codex: "curl -fsSL https://chatgpt.com/codex/install.sh | CODEX_NON_INTERACTIVE=1 sh",
  opencode: "npm install -g opencode-ai@1",
  kiro: "curl -fsSL https://cli.kiro.dev/install | bash",
  copilot: "npm install -g @github/copilot@1",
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
/** `owner` false: another computer's app, paired with the engine, whose sign-ins go by code. */
async function agents(page: Page, rows: EngineAgent[], computer = "this Mac", owner = true) {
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
async function answers(page: Page, given: Record<string, unknown>) {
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

const calls = (page: Page) =>
  page.evaluate(() => (window as unknown as { agentCalls: unknown[] }).agentCalls);

/** The engine the page is on now, as each sign-in call and Check again to it is stamped. */
const engineStamp = (page: Page) =>
  page.evaluate(() => {
    const { clawtrateFixture } = window as unknown as {
      clawtrateFixture: { getState(): ClawtrateState };
    };
    const { gatewayId, target } = clawtrateFixture.getState().connection;
    return { gatewayId, target };
  });

/** The held call of `type`, answered now with `answer`. */
const release = (page: Page, type: string, answer: unknown) =>
  page.evaluate(
    ([type, answer]) =>
      (window as unknown as { agentHeld: Record<string, (answer: unknown) => void> }).agentHeld[
        type as string
      ]!(answer),
    [type, answer] as const,
  );

/** The page, open by itself on the engine owner's first run, over New bot's own. */
async function firstRun(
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

    test("F-474: waiting on this PC keeps Cancel beside Claude Code and a separate Codex sign-in", async ({
      page,
    }) => {
      const codex = row("codex", "not-signed-in");
      await firstRun(page, [row("claude", "not-signed-in"), codex], "this PC");
      const claude = agentRow(page, "claude");
      await claude.getByRole("button", { name: "Sign in" }).click();
      await agents(page, [row("claude", "not-signed-in", { signingIn: true }), codex], "this PC");
      await expect(claude).toContainText("Installed");
      await expect(claude).toContainText("Waiting for Claude Code");
      const cancel = claude.getByRole("button", { name: "Cancel" });
      await expect(cancel).toBeInViewport({ ratio: 1 });
      await expect(agentRow(page, "codex").getByRole("button", { name: "Sign in" })).toBeInViewport(
        { ratio: 1 },
      );
      await cancel.click();
      const stamp = await engineStamp(page);
      expect(await calls(page)).toEqual([
        { type: "signInAgent", agent: "claude", stamp },
        { type: "stopAgentSignIn", agent: "claude", stamp },
      ]);
    });

    test("F-753 F-757: Check again targets each manual setup row on the selected engine", async ({
      page,
    }) => {
      const manual = { canSignIn: false, canInstall: false };
      const shown = await firstRun(
        page,
        [
          row("claude", "ready"),
          row("codex", "not-signed-in"),
          row("opencode", "not-signed-in", { ...manual, signInCommand: "opencode auth login" }),
          row("kiro", "not-found", manual),
          row("copilot", "not-found", manual),
        ],
        "studio",
        false,
      );
      await expect(agentRow(page, "opencode")).toContainText("opencode auth login");
      await expect(agentRow(page, "kiro")).toHaveCount(0);
      await shown.getByRole("button", { name: "More agents" }).click();
      const stamp = await engineStamp(page);
      const manualAgents = ["opencode", "kiro", "copilot"];
      for (const agent of manualAgents)
        await agentRow(page, agent).getByRole("button", { name: "Check again" }).click();
      expect(await calls(page)).toEqual(
        manualAgents.map((again) => ({ type: "refreshAccounts", again, stamp })),
      );
    });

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
      await firstRun(
        page,
        [row("claude", "ready"), row("codex", "not-found")],
        undefined,
        true,
        "light",
      );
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

  test("seven agents: the list grows, and Start's row stays at the bottom of the window", async ({
    page,
  }) => {
    const shown = await firstRun(page, [row("claude", "ready"), row("codex", "not-found")]);
    // Two agents: the page fits, and Start's row sits under the card with no line above it.
    const foot = shown.locator(".fr-foot");
    const line = () =>
      foot.evaluate((element) => getComputedStyle(element, "::before").borderTopColor);
    expect(await shown.evaluate((page) => page.scrollHeight <= page.clientHeight)).toBe(true);
    await expect.poll(line).toBe("rgba(0, 0, 0, 0)");
    await agentRow(page, "codex").getByRole("button", { name: "Set up" }).click();
    await agents(page, [row("claude", "ready"), row("codex", "not-found", { installing: true })]);
    await expect(agentRow(page, "codex")).toContainText("Installing Codex…");
    // Seven rows, as more agents would add them: one column that grows, no grid and no Show more.
    await shown.locator("ul.fr-card").evaluate((list) => {
      for (let index = 0; index < 5; index += 1) list.append(list.children[0]!.cloneNode(true));
    });
    await expect(shown.locator("ul.fr-card > .fr-agent")).toHaveCount(7);
    // A third of the way down: more of the page is below, so the row is held at the window's bottom.
    const scrolled = await shown.evaluate((page) => {
      const below = page.scrollHeight - page.clientHeight;
      page.scrollTop = Math.round(below / 3);
      return [page.scrollTop, below];
    });
    expect(scrolled[0]).toBeGreaterThan(0);
    expect(scrolled[0]).toBeLessThan(scrolled[1]!);
    // Scrolled, Start's row is at the bottom of the window, on the page with a hairline above it.
    const box = (await foot.boundingBox())!;
    expect(Math.round(box.y + box.height)).toBe(900);
    await expect(foot.getByRole("button", { name: "Start" })).toBeInViewport();
    await expect.poll(line).not.toBe("rgba(0, 0, 0, 0)");
    await picture(page, "seven-agents", "1440");
  });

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
    expect(await calls(page)).toEqual([
      { type: "refreshAccounts", again: "claude", stamp: await engineStamp(page) },
    ]);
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

  test("Set up checks first: an agent already here is never installed", async ({ page }) => {
    await firstRun(page, [row("claude", "not-found"), row("codex", "not-found")]);
    await agentRow(page, "claude").getByRole("button", { name: "Set up" }).click();
    const claude = agentRow(page, "claude");
    await expect(claude).toContainText("Checking Claude Code…");
    await expect(claude).not.toContainText("Installing");
    await expect(claude.getByRole("button", { name: "Show command" })).toHaveCount(0);
    await picture(page, "checking", "1440");
    await agents(page, [row("claude", "ready"), row("codex", "not-found")]);
    await expect(claude).toContainText("Ready");
    expect(await calls(page)).toEqual([{ type: "installAgent", agent: "claude" }]);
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
    const stamp = await engineStamp(page);
    expect(await calls(page)).toEqual([
      { type: "signInAgent", agent: "claude", stamp },
      { type: "stopAgentSignIn", agent: "claude", stamp },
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

  test("signed in inside the program a moment after a look, Check again asks the engine to look at that agent now", async ({
    page,
  }) => {
    await firstRun(
      page,
      [row("claude", "ready"), row("codex", "not-signed-in", { canSignIn: false })],
      "this PC",
    );
    const codex = agentRow(page, "codex");
    await codex.getByRole("button", { name: "Sign in" }).click();
    await expect(codex).toContainText("Sign in inside Codex itself, then press Check again.");
    // Each press asks the engine to look again at Codex alone.
    await codex.getByRole("button", { name: "Check again" }).click();
    await codex.getByRole("button", { name: "Check again" }).click();
    const stamp = await engineStamp(page);
    await expect
      .poll(() => calls(page))
      .toEqual([
        { type: "refreshAccounts", again: "codex", stamp },
        { type: "refreshAccounts", again: "codex", stamp },
      ]);
    // The look the engine then makes says it is signed in.
    await agents(
      page,
      [row("claude", "ready"), row("codex", "ready", { canSignIn: false })],
      "this PC",
    );
    await expect(codex).toContainText("Ready");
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

for (const size of SIZES.filter(({ name }) => name === "800" || name === "phone")) {
  test.describe(`The engine's first run, a long list, at ${size.name}`, () => {
    test.use(contextFor(size));

    test("Tab down the list never leaves a row's button behind Start's row", async ({ page }) => {
      const shown = await firstRun(page, [row("claude", "not-found"), row("codex", "not-found")]);
      await shown.locator("ul.fr-card").evaluate((list) => {
        for (let index = 0; index < 5; index += 1) list.append(list.children[1]!.cloneNode(true));
      });
      await expect(shown.locator("ul.fr-card > .fr-agent")).toHaveCount(7);
      const foot = shown.locator(".fr-foot");
      let scrolled = false;
      for (let presses = 0; presses < 20; presses += 1) {
        await page.keyboard.press("Tab");
        const at = await page.evaluate(() => {
          const focused = document.activeElement!;
          const dialog = focused.closest('[data-kind="page"]')!;
          return {
            inList: focused.closest("ul.fr-card") !== null,
            inFoot: focused.closest(".fr-foot") !== null,
            bottom: focused.getBoundingClientRect().bottom,
            scrollTop: dialog.scrollTop,
          };
        });
        if (at.inFoot) break;
        if (!at.inList) continue;
        scrolled ||= at.scrollTop > 0;
        const footTop = (await foot.boundingBox())!.y;
        expect(at.bottom).toBeLessThanOrEqual(footTop);
      }
      // The list ran past the window, so Tab scrolled it.
      expect(scrolled).toBe(true);
    });
  });
}

// The sign-in by code, on another computer's app: what the engine answers is the test's, made up.
const ADDRESS = "https://claude.ai/oauth/authorize?code=true&state=made-up-address-7f3c";
const DEVICE_PAGE = "https://auth.example.test/codex/device-made-up-page-5e1";
const LATER = NOW.getTime() + 10 * 60_000;

/** The pages the app opened with `window.open`, kept in `window.opened`. */
async function opens(page: Page) {
  await page.evaluate(() => {
    const host = window as unknown as { opened: string[] };
    host.opened = [];
    window.open = ((url: string) => (host.opened.push(url), null)) as typeof window.open;
  });
}
const opened = (page: Page) =>
  page.evaluate(() => (window as unknown as { opened: string[] }).opened);

/**
 * Each of the page's calls of `types` waits until the test answers it (`answer`), the first to come
 * the first answered; the calls made are kept in `window.agentCalls`.
 */
async function waiting(page: Page, types: string[]) {
  await page.evaluate((types) => {
    const host = window as unknown as {
      clawtrateFixture: { invoke(command: { type: string }): Promise<unknown> };
      agentCalls: unknown[];
      agentWaits: ((value: unknown) => void)[];
    };
    const invoke = host.clawtrateFixture.invoke.bind(host.clawtrateFixture);
    host.agentWaits = [];
    host.clawtrateFixture.invoke = (command) => {
      if (!types.includes(command.type)) return invoke(command);
      host.agentCalls.push(command);
      return new Promise((resolve) => host.agentWaits.push(resolve));
    };
  }, types);
}

/** The engine's answer to the call that has waited longest, or, `newest`, to the last to come. */
async function answer(page: Page, value: unknown, newest = false) {
  const waits = () =>
    page.evaluate(() => (window as unknown as { agentWaits: unknown[] }).agentWaits.length);
  await expect.poll(waits).toBeGreaterThan(0);
  await page.evaluate(
    ({ value, newest }) => {
      const waits = (window as unknown as { agentWaits: ((value: unknown) => void)[] }).agentWaits;
      (newest ? waits.pop() : waits.shift())!(value);
    },
    { value, newest },
  );
}

/**
 * A new hello: on the same engine, or, `to` given, on another engine the host is pointed at; with
 * `rows`, that engine's rows come in the same update.
 */
async function reconnect(
  page: Page,
  to?: { gatewayId: string; computer: string },
  rows?: EngineAgent[],
) {
  await page.evaluate(
    ({ to, rows }) => {
      const { clawtrateFixture } = window as unknown as {
        clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
      };
      clawtrateFixture.setState((state) => ({
        ...state,
        connection: {
          ...state.connection,
          hello: state.connection.hello + 1,
          ...(to === undefined ? {} : { ...to, target: state.connection.target + 1 }),
        },
        ...(rows === undefined ? {} : { engineAgents: rows }),
      }));
    },
    { to, rows },
  );
}

/**
 * From here on, each of the page's calls is kept in `window.sentTo` with the engine the host was on
 * when the call came to it (`to`), which is the one the host would send it to.
 */
async function hostCalls(page: Page) {
  await page.evaluate(() => {
    const host = window as unknown as {
      clawtrateFixture: {
        invoke(command: { type: string }): Promise<unknown>;
        getState(): ClawtrateState;
      };
      sentTo: unknown[];
    };
    const invoke = host.clawtrateFixture.invoke.bind(host.clawtrateFixture);
    host.sentTo = [];
    host.clawtrateFixture.invoke = (command) => {
      host.sentTo.push({ ...command, to: host.clawtrateFixture.getState().connection.gatewayId });
      return invoke(command);
    };
  });
}
const sentTo = (page: Page) =>
  page.evaluate(() => (window as unknown as { sentTo: unknown[] }).sentTo);
/** The state the store holds, as text: nothing of a sign-in's address or code is in it. */
const stored = (page: Page) =>
  page.evaluate(() =>
    JSON.stringify(
      (
        window as unknown as { clawtrateFixture: { getState(): unknown } }
      ).clawtrateFixture.getState(),
    ),
  );

/** The connection changed as the engine's client changes it (packages/engine-client/src/client.ts). */
async function connectionTo(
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
const drop = (page: Page) =>
  connectionTo(page, () => ({ status: "reconnecting", retryAt: NOW.getTime() + 4_000 }));

/** The engine on the same target lets this app in again (`welcomed`), with `scopes` this time. */
const welcome = (page: Page, scopes: ("read" | "operate" | "manage")[], host: string) =>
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

/** Tab presses until `target` has focus. */
async function tabTo(page: Page, target: Locator) {
  for (let presses = 0; presses < 12; presses += 1) {
    if (await target.evaluate((each) => each === document.activeElement)) return;
    await page.keyboard.press("Tab");
  }
  await expect(target).toBeFocused();
}

/** Whether what has focus shows it as after a key, with its ring. */
const ringed = (page: Page) =>
  page.evaluate(() => document.activeElement?.matches(":focus-visible") === true);

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`The engine's first run on another computer at ${size.name}`, () => {
    test.use(contextFor(size));

    test("Claude Code's page opens here, and its code is pasted once", async ({ page }) => {
      const shown = await firstRun(
        page,
        [row("claude", "not-signed-in"), row("codex", "not-signed-in")],
        "studio",
        false,
      );
      await opens(page);
      await answers(page, {
        signInAgent: { result: "started", way: "paste", url: ADDRESS, expiresAt: LATER },
        sendAgentSignInCode: "hold",
      });
      await expect(shown.getByText("On studio")).toBeVisible();
      await agentRow(page, "claude").getByRole("button", { name: "Sign in" }).click();
      const claude = agentRow(page, "claude");
      const field = claude.getByRole("textbox", { name: "Paste the code" });
      await expect(field).toBeVisible();
      await expect(claude).toContainText("Sign in on studio");
      await expect(claude).toContainText("Waiting for the code");
      expect(await opened(page)).toEqual([ADDRESS]);
      await picture(page, "away-paste", size.name);
      await field.fill("made-up-pasted-code-91d2");
      await claude.getByRole("button", { name: "Sign in" }).click();
      const stamp = await engineStamp(page);
      expect(await calls(page)).toEqual([
        { type: "signInAgent", agent: "claude", away: true, stamp },
        { type: "sendAgentSignInCode", agent: "claude", code: "made-up-pasted-code-91d2", stamp },
      ]);
      await expect(field).toHaveCount(0);
      const kept = await stored(page);
      expect(kept).not.toContain("made-up-pasted-code");
      expect(kept).not.toContain("made-up-address");
    });

    for (const url of ["javascript:alert(1)", "file:///etc/hosts", "made-up-scheme://sign-in"])
      test(`an address that isn't an https page, ${url.split(":")[0]}:, opens nothing`, async ({
        page,
      }) => {
        test.skip(
          size.name !== "1440",
          "Drawn at 1440; its phone picture is in the test that takes one.",
        );
        await firstRun(
          page,
          [row("claude", "not-signed-in"), row("codex", "ready")],
          "studio",
          false,
        );
        await opens(page);
        await answers(page, {
          signInAgent: { result: "started", way: "paste", url, expiresAt: LATER },
          stopAgentSignIn: undefined,
        });
        await agentRow(page, "claude").getByRole("button", { name: "Sign in" }).click();
        const claude = agentRow(page, "claude");
        await expect(claude).toContainText("Sign-in didn't finish.");
        await expect(claude.getByRole("button", { name: "Try again" })).toBeVisible();
        await expect(claude.getByRole("link")).toHaveCount(0);
        expect(await opened(page)).toEqual([]);
        const stamp = await engineStamp(page);
        expect(await calls(page)).toEqual([
          { type: "signInAgent", agent: "claude", away: true, stamp },
          { type: "stopAgentSignIn", agent: "claude", away: true, stamp },
        ]);
      });

    test("Codex's page that isn't https is never linked", async ({ page }) => {
      test.skip(
        size.name !== "1440",
        "Drawn at 1440; its phone picture is in the test that takes one.",
      );
      await firstRun(page, [row("codex", "not-signed-in")], "studio", false);
      // Before its code comes, the step says what it does without one.
      await answers(page, { signInAgent: "hold", stopAgentSignIn: undefined });
      const codex = agentRow(page, "codex");
      await codex.getByRole("button", { name: "Sign in" }).click();
      await expect(codex).toContainText("Sign in with a code on OpenAI's page.");
      await expect(codex).not.toContainText("this code");
      // That one start's answer, with a page that isn't https: no second start is pressed for it.
      await release(page, "signInAgent", {
        result: "started",
        way: "device",
        url: "javascript:alert(1)",
        code: "WXRT-4KQ9",
        expiresAt: LATER,
      });
      await expect(codex).toContainText("Sign-in didn't finish.");
      await expect(codex.getByRole("link")).toHaveCount(0);
      await expect(codex.locator("code")).toHaveCount(0);
      expect(
        (await calls(page)).filter((each) => (each as { type: string }).type === "signInAgent"),
      ).toHaveLength(1);
    });

    test("two quick submits of the code send it once", async ({ page }) => {
      test.skip(
        size.name !== "1440",
        "Drawn at 1440; its phone picture is in the test that takes one.",
      );
      await firstRun(page, [row("claude", "not-signed-in")], "studio", false);
      await opens(page);
      await answers(page, {
        signInAgent: { result: "started", way: "paste", url: ADDRESS, expiresAt: LATER },
        sendAgentSignInCode: "hold",
      });
      await agentRow(page, "claude").getByRole("button", { name: "Sign in" }).click();
      const field = agentRow(page, "claude").getByRole("textbox", { name: "Paste the code" });
      await field.fill("made-up-pasted-code-91d2");
      await field.evaluate((input) => {
        const form = (input as HTMLInputElement).form!;
        form.requestSubmit();
        form.requestSubmit();
      });
      await expect(field).toHaveCount(0);
      expect(
        (await calls(page)).filter(
          (each) => (each as { type: string }).type === "sendAgentSignInCode",
        ),
      ).toHaveLength(1);
    });

    test("a reconnect clears what was typed, and the new sign-in's field starts empty", async ({
      page,
    }) => {
      test.skip(
        size.name !== "1440",
        "Drawn at 1440; its phone picture is in the test that takes one.",
      );
      await firstRun(page, [row("claude", "not-signed-in")], "studio", false);
      await opens(page);
      await answers(page, {
        signInAgent: { result: "started", way: "paste", url: ADDRESS, expiresAt: LATER },
        stopAgentSignIn: undefined,
      });
      const claude = agentRow(page, "claude");
      await claude.getByRole("button", { name: "Sign in" }).click();
      await claude.getByRole("textbox", { name: "Paste the code" }).fill("made-up-stale-code");
      await page.evaluate(() => {
        const { clawtrateFixture } = window as unknown as {
          clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
        };
        clawtrateFixture.setState((state) => ({
          ...state,
          connection: { ...state.connection, hello: state.connection.hello + 1 },
        }));
      });
      await claude.getByRole("button", { name: "Open sign-in page" }).click();
      await expect(claude.getByRole("textbox", { name: "Paste the code" })).toHaveValue("");
      expect(await opened(page)).toEqual([ADDRESS, ADDRESS]);
    });

    test("a refused code reads the design's line, with the page to open again", async ({
      page,
    }) => {
      test.skip(
        size.name !== "1440",
        "Drawn at 1440; its phone picture is in the test that takes one.",
      );
      await firstRun(page, [row("claude", "not-signed-in")], "studio", false);
      await opens(page);
      await answers(page, {
        signInAgent: { result: "started", way: "paste", url: ADDRESS, expiresAt: LATER },
        sendAgentSignInCode: "refuse",
      });
      await agentRow(page, "claude").getByRole("button", { name: "Sign in" }).click();
      const claude = agentRow(page, "claude");
      await claude.getByRole("textbox", { name: "Paste the code" }).fill("wrong");
      await claude.getByRole("button", { name: "Sign in" }).click();
      await expect(claude).toContainText(
        "That code didn't work. Open the sign-in page again for a new one.",
      );
      await expect(claude.getByRole("button", { name: "Open sign-in page" })).toBeVisible();
    });

    test("Codex's code shows with Copy, and after a reconnect another is asked for", async ({
      page,
    }) => {
      await firstRun(
        page,
        [row("claude", "ready"), row("codex", "not-signed-in")],
        "studio",
        false,
      );
      await answers(page, {
        signInAgent: {
          result: "started",
          way: "device",
          url: DEVICE_PAGE,
          code: "WXRT-4KQ9",
          expiresAt: LATER,
        },
        stopAgentSignIn: undefined,
      });
      await agentRow(page, "codex").getByRole("button", { name: "Sign in" }).click();
      const codex = agentRow(page, "codex");
      await expect(codex.locator("code")).toHaveText("WXRT-4KQ9");
      await expect(codex.getByRole("button", { name: "Copy" })).toBeVisible();
      await expect(codex.getByRole("link", { name: "Open the page" })).toHaveAttribute(
        "href",
        DEVICE_PAGE,
      );
      await expect(codex).toContainText("Waiting for you to enter the code");
      expect(await stored(page)).not.toContain("WXRT-4KQ9");
      await picture(page, "away-device", size.name);
      await page.evaluate(() => {
        const { clawtrateFixture } = window as unknown as {
          clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
        };
        clawtrateFixture.setState((state) => ({
          ...state,
          connection: { ...state.connection, hello: state.connection.hello + 1 },
        }));
      });
      // The same engine, so each is stamped for it.
      const stamp = await engineStamp(page);
      await expect
        .poll(() => calls(page))
        .toEqual([
          { type: "signInAgent", agent: "codex", away: true, stamp },
          { type: "stopAgentSignIn", agent: "codex", away: true, stamp },
          { type: "signInAgent", agent: "codex", away: true, stamp },
        ]);
    });

    test("on this Mac, a sign-in it can't reach goes by code", async ({ page }) => {
      test.skip(
        size.name !== "1440",
        "Drawn at 1440; its phone picture is in the test that takes one.",
      );
      await firstRun(page, [row("claude", "not-signed-in", { signedOutBecause: "unreachable" })]);
      await opens(page);
      await answers(page, {
        signInAgent: { result: "started", way: "paste", url: ADDRESS, expiresAt: LATER },
      });
      const claude = agentRow(page, "claude");
      await expect(claude).toContainText(
        "This Mac won't let Clawtrate reach Claude Code's sign-in.",
      );
      await claude.getByRole("button", { name: "Sign in" }).click();
      await expect(claude.getByRole("textbox", { name: "Paste the code" })).toBeVisible();
      expect(await calls(page)).toEqual([
        { type: "signInAgent", agent: "claude", away: true, stamp: await engineStamp(page) },
      ]);
    });

    test("where the engine can't sign in by code, the row says to sign in inside the program", async ({
      page,
    }) => {
      test.skip(
        size.name !== "1440",
        "Drawn at 1440; its phone picture is in the test that takes one.",
      );
      // As an engine on Windows answers another computer's app.
      await firstRun(
        page,
        [row("claude", "not-signed-in"), row("codex", "not-signed-in")],
        "studio",
        false,
      );
      await opens(page);
      await answers(page, {
        signInAgent: { result: "failed", reason: "not-supported" },
        stopAgentSignIn: undefined,
        refreshAccounts: undefined,
      });
      const claude = agentRow(page, "claude");
      const there = "Sign in inside Claude Code itself, then press Check again.";
      await claude.getByRole("button", { name: "Sign in" }).click();
      await expect(claude).toContainText(there);
      await expect(claude.getByRole("button")).toHaveText(["Check again"]);
      // Check again looks again, and asks for no sign-in it can't start.
      await claude.getByRole("button", { name: "Check again" }).click();
      const stamp = await engineStamp(page);
      await expect
        .poll(() => calls(page))
        .toEqual([
          { type: "signInAgent", agent: "claude", away: true, stamp },
          { type: "refreshAccounts", again: "claude", stamp },
        ]);
      await expect(claude).toContainText(there);
      // Any other failure still offers Try again.
      await answers(page, { signInAgent: { result: "failed", reason: "could-not-start" } });
      const codex = agentRow(page, "codex");
      await codex.getByRole("button", { name: "Sign in" }).click();
      await expect(codex).toContainText("Sign-in didn't finish.");
      await expect(codex.getByRole("button", { name: "Try again" })).toBeVisible();
      expect(await opened(page)).toEqual([]);
    });

    test("on this PC, a sign-in it can't reach and can't take by code is done in the program", async ({
      page,
    }) => {
      test.skip(
        size.name !== "1440",
        "Drawn at 1440; its phone picture is in the test that takes one.",
      );
      await firstRun(
        page,
        [row("codex", "not-signed-in", { signedOutBecause: "unreachable" })],
        "this PC",
      );
      await opens(page);
      await answers(page, { signInAgent: { result: "failed", reason: "not-supported" } });
      const codex = agentRow(page, "codex");
      await codex.getByRole("button", { name: "Sign in" }).click();
      await expect(codex).toContainText("Sign in inside Codex itself, then press Check again.");
      await expect(codex.getByRole("button")).toHaveText(["Check again"]);
      expect(await calls(page)).toEqual([
        { type: "signInAgent", agent: "codex", away: true, stamp: await engineStamp(page) },
      ]);
      expect(await opened(page)).toEqual([]);
    });

    test("where the engine can't sign in by code, Enter on Sign in hands focus to the step, then to Check again unless it moved", async ({
      page,
    }) => {
      test.skip(size.name !== "1440", "Where focus goes, checked at 1440.");
      await firstRun(
        page,
        [row("claude", "not-signed-in"), row("codex", "not-signed-in")],
        "studio",
        false,
      );
      await opens(page);
      await waiting(page, ["signInAgent"]);
      const claude = agentRow(page, "claude");
      const codex = agentRow(page, "codex");
      const step = (row: Locator) => row.locator('.fr-step[data-at="now"]');
      const there = (name: string) => `Sign in inside ${name} itself, then press Check again.`;
      // Enter on Claude Code's Sign in: the button goes as its row opens, and its step takes focus.
      await tabTo(page, claude.getByRole("button", { name: "Sign in" }));
      await page.keyboard.press("Enter");
      await expect(step(claude)).toBeFocused();
      await expect(step(claude)).toContainText("Sign in on studio");
      expect(await ringed(page)).toBe(true);
      // The engine answers later that it can't: focus is still in the step, so Check again takes it.
      await answer(page, { result: "failed", reason: "not-supported" });
      await expect(claude).toContainText(there("Claude Code"));
      await expect(claude.getByRole("button", { name: "Check again" })).toBeFocused();
      expect(await ringed(page)).toBe(true);
      // Enter on Codex's Sign in, then Shift+Tab out of its step before the answer: focus stays
      // where it went, on Claude Code's row, closed again.
      await tabTo(page, codex.getByRole("button", { name: "Sign in" }));
      await page.keyboard.press("Enter");
      await expect(step(codex)).toBeFocused();
      await page.keyboard.press("Shift+Tab");
      const claudeSignIn = claude.getByRole("button", { name: "Sign in" });
      await expect(claudeSignIn).toBeFocused();
      await answer(page, { result: "failed", reason: "not-supported" });
      await expect(codex).toContainText(there("Codex"));
      await expect(claudeSignIn).toBeFocused();
      // Enter there opens its step to sign in inside the program, asking nothing; Check again
      // looks once.
      await page.keyboard.press("Enter");
      await expect(step(claude)).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(claude.getByRole("button", { name: "Check again" })).toBeFocused();
      await page.keyboard.press("Enter");
      const studio = await engineStamp(page);
      await expect
        .poll(() => calls(page))
        .toEqual([
          { type: "signInAgent", agent: "claude", away: true, stamp: studio },
          { type: "signInAgent", agent: "codex", away: true, stamp: studio },
          { type: "refreshAccounts", again: "claude", stamp: studio },
        ]);
      expect(await opened(page)).toEqual([]);
    });

    test("a Sign in pressed while focus is on another control leaves focus there", async ({
      page,
    }) => {
      test.skip(size.name !== "1440", "Where focus goes, checked at 1440.");
      await firstRun(
        page,
        [row("claude", "not-signed-in"), row("codex", "not-signed-in")],
        "studio",
        false,
      );
      await waiting(page, ["signInAgent"]);
      const claude = agentRow(page, "claude");
      const codexSignIn = agentRow(page, "codex").getByRole("button", { name: "Sign in" });
      await codexSignIn.focus();
      // A click alone, as a browser whose buttons take no focus on a click sends it.
      await claude.getByRole("button", { name: "Sign in" }).dispatchEvent("click");
      await expect(claude.getByRole("button", { name: "Open sign-in page" })).toBeVisible();
      await expect(codexSignIn).toBeFocused();
    });

    test("through a drop, the next welcome on the same engine and the look that welcome starts, the step to sign in inside the program keeps focus, and Enter while down asks nothing", async ({
      page,
    }) => {
      test.skip(size.name !== "1440", "Through a reconnect, checked at 1440.");
      const rows = (state: EngineAgent["state"]) => [row("claude", state), row("codex", state)];
      const shown = await firstRun(page, rows("not-signed-in"), "studio", false);
      await opens(page);
      await waiting(page, ["signInAgent"]);
      const codex = agentRow(page, "codex");
      const there = "Sign in inside Codex itself, then press Check again.";
      const check = codex.getByRole("button", { name: "Check again" });
      const down = shown
        .getByRole("status")
        .filter({ hasText: "Reconnecting to studio. This carries on by itself." });
      const studio = await engineStamp(page);
      await tabTo(page, codex.getByRole("button", { name: "Sign in" }));
      await page.keyboard.press("Enter");
      await answer(page, { result: "failed", reason: "not-supported" });
      await expect(check).toBeFocused();
      // The link drops: the page stays as it was, focus with it, and says why its buttons wait.
      await drop(page);
      await expect(down).toBeVisible();
      await expect(codex).toContainText(there);
      await expect(check).toBeFocused();
      await expect(check).toHaveAttribute("aria-disabled", "true");
      expect(await ringed(page)).toBe(true);
      await page.keyboard.press("Enter");
      // The engine lets this app in again with the same grant: the step and focus stay.
      await welcome(page, ["read", "operate", "manage"], "studio");
      await expect(down).toHaveCount(0);
      await expect(codex).toContainText(there);
      await expect(check).toBeFocused();
      await expect(check).not.toHaveAttribute("aria-disabled");
      expect(await ringed(page)).toBe(true);
      expect(await engineStamp(page)).toEqual(studio);
      expect(await calls(page)).toEqual([
        { type: "signInAgent", agent: "codex", away: true, stamp: studio },
      ]);
      // The engine looks at each agent again for the new connection (`followed`): each row says
      // so and offers nothing, then the same step comes back, and Check again with focus.
      await agents(page, rows("looking"), "studio", false);
      await expect(codex).toContainText("Looking on studio…");
      await expect(check).toHaveCount(0);
      await expect(shown.getByRole("button", { name: "Check again" })).toHaveCount(0);
      await agents(page, rows("not-signed-in"), "studio", false);
      await expect(codex).toContainText(there);
      await expect(check).toBeFocused();
      expect(await ringed(page)).toBe(true);
      expect(await calls(page)).toEqual([
        { type: "signInAgent", agent: "codex", away: true, stamp: studio },
      ]);
      // The Enter pressed while it was down went nowhere; one now looks once.
      await page.keyboard.press("Enter");
      await expect
        .poll(() => calls(page))
        .toEqual([
          { type: "signInAgent", agent: "codex", away: true, stamp: studio },
          { type: "refreshAccounts", again: "codex", stamp: studio },
        ]);
      expect(await opened(page)).toEqual([]);
    });

    test("Enter on Check again looks again: its step back from the look on the same engine takes focus back, and another row's look moves it nowhere", async ({
      page,
    }) => {
      test.skip(size.name !== "1440", "Where focus goes, checked at 1440.");
      const rows = (
        claude: EngineAgent["state"],
        codex: EngineAgent["state"] = "not-signed-in",
      ) => [row("claude", claude), row("codex", codex)];
      await firstRun(page, rows("not-signed-in"), "studio", false);
      await opens(page);
      await waiting(page, ["signInAgent"]);
      const claude = agentRow(page, "claude");
      const codex = agentRow(page, "codex");
      const check = claude.getByRole("button", { name: "Check again" });
      const studio = await engineStamp(page);
      await tabTo(page, claude.getByRole("button", { name: "Sign in" }));
      await page.keyboard.press("Enter");
      await answer(page, { result: "failed", reason: "not-supported" });
      await expect(check).toBeFocused();
      // Enter asks the engine to look at Claude Code; Codex's row looks too while it does.
      await page.keyboard.press("Enter");
      await agents(page, rows("looking"), "studio", false);
      await expect(claude).toContainText("Looking on studio…");
      await expect(check).toHaveCount(0);
      await agents(page, rows("looking", "looking"), "studio", false);
      await agents(page, rows("looking"), "studio", false);
      await agents(page, rows("not-signed-in"), "studio", false);
      await expect(check).toBeFocused();
      expect(await ringed(page)).toBe(true);
      // Codex's row looking again leaves focus where it is.
      await agents(page, rows("not-signed-in", "looking"), "studio", false);
      await expect(codex).toContainText("Looking on studio…");
      await expect(check).toBeFocused();
      await agents(page, rows("not-signed-in"), "studio", false);
      await expect(check).toBeFocused();
      expect(await calls(page)).toEqual([
        { type: "signInAgent", agent: "claude", away: true, stamp: studio },
        { type: "refreshAccounts", again: "claude", stamp: studio },
      ]);
      expect(await opened(page)).toEqual([]);
    });

    test("focus moved while a row looks again stays where it went, and none comes back once that control goes in turn", async ({
      page,
    }) => {
      test.skip(size.name !== "1440", "Where focus goes, checked at 1440.");
      const rows = (
        claude: EngineAgent["state"],
        codex: EngineAgent["state"] = "not-signed-in",
      ) => [row("claude", claude), row("codex", codex)];
      await firstRun(page, rows("not-signed-in"), "studio", false);
      await opens(page);
      await waiting(page, ["signInAgent"]);
      const claude = agentRow(page, "claude");
      const check = claude.getByRole("button", { name: "Check again" });
      const codexSignIn = agentRow(page, "codex").getByRole("button", { name: "Sign in" });
      const nowhere = () => page.evaluate(() => document.activeElement === document.body);
      await tabTo(page, claude.getByRole("button", { name: "Sign in" }));
      await page.keyboard.press("Enter");
      await answer(page, { result: "failed", reason: "not-supported" });
      await expect(check).toBeFocused();
      // Claude Code's row looks again; Tab goes on to Codex's Sign in meanwhile, and stays there.
      await agents(page, rows("looking"), "studio", false);
      await expect(check).toHaveCount(0);
      await page.keyboard.press("Tab");
      await expect(codexSignIn).toBeFocused();
      await agents(page, rows("not-signed-in"), "studio", false);
      await expect(check).toBeVisible();
      await expect(codexSignIn).toBeFocused();
      // Again, and Codex's row looks too before Claude Code's is back: focus went with Codex's
      // Sign in, and neither row's control takes it.
      await page.keyboard.press("Shift+Tab");
      await expect(check).toBeFocused();
      await agents(page, rows("looking"), "studio", false);
      await page.keyboard.press("Tab");
      await expect(codexSignIn).toBeFocused();
      await agents(page, rows("looking", "looking"), "studio", false);
      await expect(codexSignIn).toHaveCount(0);
      await agents(page, rows("not-signed-in", "looking"), "studio", false);
      await expect(check).toBeVisible();
      expect(await nowhere()).toBe(true);
      await agents(page, rows("not-signed-in"), "studio", false);
      await expect(codexSignIn).toBeVisible();
      expect(await nowhere()).toBe(true);
      expect(await calls(page)).toEqual([
        { type: "signInAgent", agent: "claude", away: true, stamp: await engineStamp(page) },
      ]);
    });

    test("a row looking again that comes back to another step, or as another engine takes the page's place, as write access goes, or as the page is closed takes no focus back and asks nothing", async ({
      page,
    }) => {
      test.skip(size.name !== "1440", "Across engines, checked at 1440.");
      // Where the engine starts no sign-in, on any engine, the step is to sign in inside the program.
      const rows = (state: EngineAgent["state"], codex: EngineAgent["state"] = "not-signed-in") => [
        row("claude", state, { canSignIn: false }),
        row("codex", codex),
      ];
      const shown = await firstRun(page, rows("not-signed-in"), "studio", false);
      await opens(page);
      const claude = agentRow(page, "claude");
      const check = claude.getByRole("button", { name: "Check again" });
      const there = "Sign in inside Claude Code itself, then press Check again.";
      const nowhere = () => page.evaluate(() => document.activeElement === document.body);
      const openStep = async () => {
        await tabTo(page, claude.getByRole("button", { name: "Sign in" }));
        await page.keyboard.press("Enter");
        await page.keyboard.press("Tab");
        await expect(check).toBeFocused();
      };
      await openStep();
      // The look finds no Claude Code: the row shows Set up, and the step coming back after a later
      // look takes no focus.
      await agents(page, rows("looking"), "studio", false);
      await expect(check).toHaveCount(0);
      await agents(page, rows("not-found"), "studio", false);
      await expect(claude.getByRole("button", { name: "Set up" })).toBeVisible();
      await agents(page, rows("looking"), "studio", false);
      await agents(page, rows("not-signed-in"), "studio", false);
      await expect(claude).toContainText(there);
      expect(await nowhere()).toBe(true);
      // Nor does Codex's row looking again draw it once more into focus it never had.
      await agents(page, rows("not-signed-in", "looking"), "studio", false);
      await agents(page, rows("not-signed-in"), "studio", false);
      await expect(agentRow(page, "codex").getByRole("button", { name: "Sign in" })).toBeVisible();
      expect(await nowhere()).toBe(true);
      // Another engine takes the page's place while the row looks: its same step takes no focus.
      await tabTo(page, check);
      await agents(page, rows("looking"), "studio", false);
      await expect(check).toHaveCount(0);
      await reconnect(
        page,
        { gatewayId: "made-up-workshop-engine", computer: "workshop" },
        rows("not-signed-in"),
      );
      await expect(claude).toContainText(there);
      expect(await nowhere()).toBe(true);
      // Write access goes while the row looks: the page goes, and opens anew with write access
      // back, no step of the old one's open.
      await tabTo(page, check);
      await agents(page, rows("looking"), "workshop", false);
      await expect(check).toHaveCount(0);
      await drop(page);
      await welcome(page, ["read", "manage"], "workshop");
      await expect(shown).toHaveCount(0);
      await drop(page);
      await welcome(page, ["read", "operate", "manage"], "workshop");
      await agents(page, rows("not-signed-in"), "workshop", false);
      await expect(shown).toBeVisible();
      await expect(shown.locator(".fr-step")).toHaveCount(0);
      // Closed while the row looks: the look's end opens nothing.
      await openStep();
      await agents(page, rows("looking"), "workshop", false);
      await expect(check).toHaveCount(0);
      await page.keyboard.press("Escape");
      await expect(shown).toHaveCount(0);
      await agents(page, rows("not-signed-in"), "workshop", false);
      await expect(shown).toHaveCount(0);
      expect(await calls(page)).toEqual([]);
      expect(await opened(page)).toEqual([]);
    });

    test("a sign-in by code held through a drop is started again on the same engine's next welcome, stamped for it, and nothing pressed while down goes", async ({
      page,
    }) => {
      test.skip(size.name !== "1440", "Through a reconnect, checked at 1440.");
      await firstRun(
        page,
        [row("claude", "not-signed-in"), row("codex", "not-found")],
        "studio",
        false,
      );
      await opens(page);
      await answers(page, {
        signInAgent: { result: "started", way: "paste", url: ADDRESS, expiresAt: LATER },
        stopAgentSignIn: undefined,
        sendAgentSignInCode: undefined,
      });
      const claude = agentRow(page, "claude");
      const codex = agentRow(page, "codex");
      const field = claude.getByRole("textbox", { name: "Paste the code" });
      const send = claude.getByRole("button", { name: "Sign in" });
      const studio = await engineStamp(page);
      const away = { agent: "claude", away: true, stamp: studio } as const;
      await claude.getByRole("button", { name: "Sign in" }).click();
      await expect(field).toBeVisible();
      // The link drops: the sign-in's step stays; a code, Sign in and Set up all wait.
      await drop(page);
      await expect(field).toBeVisible();
      await expect(send).toHaveAttribute("aria-disabled", "true");
      await field.fill("made-up-code-typed-while-down");
      await field.press("Enter");
      await expect(field).toHaveValue("made-up-code-typed-while-down");
      // Clicked as they are: Playwright waits on an aria-disabled button unless forced.
      await send.click({ force: true });
      await codex.getByRole("button", { name: "Set up" }).click({ force: true });
      await expect(codex.locator(".fr-step")).toHaveCount(0);
      expect(await calls(page)).toEqual([{ type: "signInAgent", ...away }]);
      // The engine lets this app in again: the sign-in it held is stopped and another started
      // there, both stamped as before, whose page waits for a press.
      await welcome(page, ["read", "operate", "manage"], "studio");
      await expect(claude.getByRole("button", { name: "Open sign-in page" })).toBeVisible();
      await expect(field).toHaveCount(0);
      await expect
        .poll(() => calls(page))
        .toEqual([
          { type: "signInAgent", ...away },
          { type: "stopAgentSignIn", ...away },
          { type: "signInAgent", ...away },
        ]);
      expect(await opened(page)).toEqual([ADDRESS]);
      // A fresh press opens its page once, and the code goes once, to the same engine.
      await claude.getByRole("button", { name: "Open sign-in page" }).click();
      await field.fill("made-up-code");
      await field.press("Enter");
      await expect(field).toHaveCount(0);
      expect(await opened(page)).toEqual([ADDRESS, ADDRESS]);
      expect((await calls(page)).slice(3)).toEqual([
        { type: "sendAgentSignInCode", agent: "claude", code: "made-up-code", stamp: studio },
      ]);
    });

    for (const [why, end] of [
      [
        "the engine refuses this device",
        (page: Page) =>
          connectionTo(page, () => ({
            status: "error",
            error: refusal("revoked", "device"),
            retryAt: null,
          })),
      ],
      [
        "the engine lets it in again without write access",
        (page: Page) => welcome(page, ["read", "manage"], "studio"),
      ],
      [
        "the host goes to another target",
        (page: Page) =>
          connectionTo(page, ({ target }) => ({
            status: "connecting",
            target: target + 1,
            error: null,
            retryAt: null,
          })),
      ],
    ] as const) {
      test(`after a drop, the page goes when ${why}, and nothing of it comes back`, async ({
        page,
      }) => {
        test.skip(size.name !== "1440", "Through a reconnect, checked at 1440.");
        const shown = await firstRun(
          page,
          [row("claude", "not-signed-in"), row("codex", "not-signed-in")],
          "studio",
          false,
        );
        await opens(page);
        await waiting(page, ["signInAgent"]);
        const claude = agentRow(page, "claude");
        const codex = agentRow(page, "codex");
        const studio = await engineStamp(page);
        await codex.getByRole("button", { name: "Sign in" }).click();
        await answer(page, { result: "failed", reason: "not-supported" });
        await expect(codex).toContainText("Sign in inside Codex itself");
        await claude.getByRole("button", { name: "Sign in" }).click();
        await answer(page, { result: "started", way: "paste", url: ADDRESS, expiresAt: LATER });
        await expect(claude.getByRole("textbox", { name: "Paste the code" })).toBeVisible();
        await drop(page);
        await expect(claude.getByRole("textbox", { name: "Paste the code" })).toBeVisible();
        await end(page);
        await expect(shown).toHaveCount(0);
        // Leaving stopped the sign-in it held, stamped for the studio as it was; nothing else.
        const asked = [
          { type: "signInAgent", agent: "codex", away: true, stamp: studio },
          { type: "signInAgent", agent: "claude", away: true, stamp: studio },
          { type: "stopAgentSignIn", agent: "claude", away: true, stamp: studio },
        ];
        await expect.poll(() => calls(page)).toEqual(asked);
        if (why !== "the host goes to another target") return;
        // Welcomed on that target, the page opens anew: no step of the old one's, nothing asked.
        await welcome(page, ["read", "operate", "manage"], "studio");
        await expect(shown).toBeVisible();
        await expect(claude.getByRole("button", { name: "Sign in" })).toBeVisible();
        await expect(codex.getByRole("button", { name: "Sign in" })).toBeVisible();
        await expect(shown.locator(".fr-step")).toHaveCount(0);
        expect(await calls(page)).toEqual(asked);
        expect(await opened(page)).toEqual([ADDRESS]);
      });
    }

    test("what one engine can't do by code holds for it alone: a reconnect keeps it, another engine and a late answer don't", async ({
      page,
    }) => {
      test.skip(size.name !== "1440", "Across engines, checked at 1440.");
      await firstRun(
        page,
        [row("claude", "not-signed-in"), row("codex", "not-signed-in")],
        "studio",
        false,
      );
      await opens(page);
      await waiting(page, ["signInAgent"]);
      const claude = agentRow(page, "claude");
      const codex = agentRow(page, "codex");
      const there = (name: string) => `Sign in inside ${name} itself, then press Check again.`;
      const studio = await engineStamp(page);
      await claude.getByRole("button", { name: "Sign in" }).click();
      await answer(page, { result: "failed", reason: "not-supported" });
      await expect(claude).toContainText(there("Claude Code"));
      await reconnect(page);
      await expect(claude).toContainText(there("Claude Code"));
      // Codex asks this engine; another takes its place before the answer comes. The step's Sign in
      // waits for that answer on this engine alone: on the next it can be pressed, and holds focus.
      await codex.getByRole("button", { name: "Sign in" }).click();
      const step = codex.locator(".fr-step").getByRole("button", { name: "Sign in" });
      await expect(step).toBeDisabled();
      await reconnect(page, { gatewayId: "made-up-workshop-engine", computer: "workshop" });
      const workshop = await engineStamp(page);
      await expect(step).toBeEnabled();
      await step.focus();
      await answer(page, { result: "failed", reason: "not-supported" });
      await expect(codex).toContainText("Sign in with a code on OpenAI's page.");
      await expect(codex).not.toContainText(there("Codex"));
      await expect(step).toBeFocused();
      // On the new engine, Claude Code's sign-in by code is asked of it again, and starts.
      await claude.getByRole("button", { name: "Sign in" }).click();
      await answer(page, { result: "started", way: "paste", url: ADDRESS, expiresAt: LATER });
      await expect(claude.getByRole("textbox", { name: "Paste the code" })).toBeVisible();
      await expect(claude).toContainText("Sign in on workshop");
      expect(await opened(page)).toEqual([ADDRESS]);
      expect(await calls(page)).toEqual([
        { type: "signInAgent", agent: "claude", away: true, stamp: studio },
        { type: "signInAgent", agent: "codex", away: true, stamp: studio },
        { type: "signInAgent", agent: "claude", away: true, stamp: workshop },
      ]);
    });

    test("a press starts one sign-in: the step drawn again after Check again's look starts none until it is pressed", async ({
      page,
    }) => {
      test.skip(size.name !== "1440", "What a press sends, checked at 1440.");
      const rows = (claude: EngineAgent["state"]) => [row("claude", claude), row("codex", "ready")];
      await firstRun(page, rows("not-signed-in"), "studio", false);
      await opens(page);
      await answers(page, {
        signInAgent: { result: "failed", reason: "could-not-start" },
        stopAgentSignIn: undefined,
        refreshAccounts: undefined,
      });
      const claude = agentRow(page, "claude");
      await claude.getByRole("button", { name: "Sign in" }).click();
      await expect(claude).toContainText("Sign-in didn't finish.");
      // Check again looks: the row waits on the look, then shows its step again, which starts none.
      await claude.getByRole("button", { name: "Check again" }).click();
      await agents(page, rows("looking"), "studio", false);
      await expect(claude.locator(".fr-step")).toHaveCount(0);
      await agents(page, rows("not-signed-in"), "studio", false);
      await expect(claude.getByRole("button", { name: "Open sign-in page" })).toBeVisible();
      const stamp = await engineStamp(page);
      expect(await calls(page)).toEqual([
        { type: "signInAgent", agent: "claude", away: true, stamp },
        { type: "refreshAccounts", again: "claude", stamp },
      ]);
      // A new press starts one, and its page opens.
      await answers(page, {
        signInAgent: { result: "started", way: "paste", url: ADDRESS, expiresAt: LATER },
      });
      await claude.getByRole("button", { name: "Open sign-in page" }).click();
      await expect(claude.getByRole("textbox", { name: "Paste the code" })).toBeVisible();
      expect(await calls(page)).toEqual([
        { type: "signInAgent", agent: "claude", away: true, stamp },
      ]);
      expect(await opened(page)).toEqual([ADDRESS]);
    });

    test("where one engine can't sign in by code, another engine taking its place starts none until it is pressed there", async ({
      page,
    }) => {
      test.skip(size.name !== "1440", "Across engines, checked at 1440.");
      await firstRun(
        page,
        [row("claude", "not-signed-in"), row("codex", "not-signed-in")],
        "studio",
        false,
      );
      await opens(page);
      await answers(page, {
        signInAgent: { result: "failed", reason: "not-supported" },
        stopAgentSignIn: undefined,
      });
      const claude = agentRow(page, "claude");
      const codex = agentRow(page, "codex");
      const there = "Sign in inside Claude Code itself";
      const studio = await engineStamp(page);
      await claude.getByRole("button", { name: "Sign in" }).click();
      await expect(claude).toContainText(there);
      // Pressed again on this engine from its closed row, which opens saying so: no start.
      await codex.getByRole("button", { name: "Sign in" }).click();
      await expect(codex).toContainText("Sign in inside Codex itself");
      await claude.getByRole("button", { name: "Sign in" }).click();
      await expect(claude).toContainText(there);
      // The row stays open while another engine takes this one's place.
      await reconnect(page, { gatewayId: "made-up-workshop-engine", computer: "workshop" });
      await expect(claude).toContainText("Sign in on workshop");
      await expect(claude.getByRole("button", { name: "Open sign-in page" })).toBeVisible();
      expect(await calls(page)).toEqual([
        { type: "signInAgent", agent: "claude", away: true, stamp: studio },
        { type: "signInAgent", agent: "codex", away: true, stamp: studio },
      ]);
      // Pressed there, it starts there.
      await answers(page, {
        signInAgent: { result: "started", way: "paste", url: ADDRESS, expiresAt: LATER },
      });
      await claude.getByRole("button", { name: "Open sign-in page" }).click();
      await expect(claude.getByRole("textbox", { name: "Paste the code" })).toBeVisible();
      expect(await calls(page)).toEqual([
        { type: "signInAgent", agent: "claude", away: true, stamp: await engineStamp(page) },
      ]);
      expect(await opened(page)).toEqual([ADDRESS]);
    });

    test("what one engine holds or answers late opens nothing and asks nothing of the next, and an answer after the step went opens nothing", async ({
      page,
    }) => {
      test.skip(size.name !== "1440", "Across engines, checked at 1440.");
      const rows = (claude: EngineAgent["state"]) => [row("claude", claude), row("codex", "ready")];
      await firstRun(page, rows("not-signed-in"), "studio", false);
      await opens(page);
      await waiting(page, ["signInAgent"]);
      const claude = agentRow(page, "claude");
      const field = claude.getByRole("textbox", { name: "Paste the code" });
      const started = { result: "started", way: "paste", url: ADDRESS, expiresAt: LATER };
      const away = { type: "signInAgent", agent: "claude", away: true } as const;
      const studio = await engineStamp(page);
      // A sign-in held on this engine: another engine neither stops it nor starts it again.
      await claude.getByRole("button", { name: "Sign in" }).click();
      await answer(page, started);
      await expect(field).toBeVisible();
      await reconnect(page, { gatewayId: "made-up-workshop-engine", computer: "workshop" });
      const workshop = await engineStamp(page);
      await expect(claude).toContainText("Sign in on workshop");
      await expect(field).toHaveCount(0);
      // The workshop looks, so the step goes and comes back: it asks the workshop neither to stop
      // the studio's sign-in nor to start one for the studio's press.
      await agents(page, rows("looking"), "workshop", false);
      await expect(claude.locator(".fr-step")).toHaveCount(0);
      await agents(page, rows("not-signed-in"), "workshop", false);
      await expect(claude.getByRole("button", { name: "Open sign-in page" })).toBeVisible();
      expect(await calls(page)).toEqual([{ ...away, stamp: studio }]);
      // Asked of the workshop, answered once a third engine took its place: nothing opens or shows.
      await claude.getByRole("button", { name: "Open sign-in page" }).click();
      await reconnect(page, { gatewayId: "made-up-garage-engine", computer: "garage" });
      const garage = await engineStamp(page);
      await answer(page, started);
      await expect(claude).toContainText("Sign in on garage");
      await expect(claude.getByRole("button", { name: "Open sign-in page" })).toBeVisible();
      await expect(field).toHaveCount(0);
      // Asked of the garage, which then looks again; the answer comes after the step went.
      await claude.getByRole("button", { name: "Open sign-in page" }).click();
      await agents(page, rows("looking"), "garage", false);
      await expect(claude.locator(".fr-step")).toHaveCount(0);
      await answer(page, started);
      await agents(page, rows("not-signed-in"), "garage", false);
      await expect(claude.getByRole("button", { name: "Open sign-in page" })).toBeVisible();
      await expect(field).toHaveCount(0);
      expect(await opened(page)).toEqual([ADDRESS]);
      // Leaving the step stopped the garage's own sign-in; no other engine was asked anything.
      expect(await calls(page)).toEqual([
        { ...away, stamp: studio },
        { ...away, stamp: workshop },
        { ...away, stamp: garage },
        { type: "stopAgentSignIn", agent: "claude", away: true, stamp: garage },
      ]);
    });

    test("leaving the step stops its sign-in on the engine it started on alone, even as the page goes with another taking its place", async ({
      page,
    }) => {
      test.skip(size.name !== "1440", "Across engines, checked at 1440.");
      const rows = [row("claude", "not-signed-in"), row("codex", "ready")];
      await firstRun(page, rows, "studio", false);
      await opens(page);
      await answers(page, {
        signInAgent: { result: "started", way: "paste", url: ADDRESS, expiresAt: LATER },
        stopAgentSignIn: undefined,
      });
      await hostCalls(page);
      const shown = page.getByTestId("first-run");
      const claude = agentRow(page, "claude");
      const field = claude.getByRole("textbox", { name: "Paste the code" });
      const away = { agent: "claude", away: true } as const;
      const studio = await engineStamp(page);
      // A sign-in on the studio; the page goes, on the same engine, and its stop goes there.
      await claude.getByRole("button", { name: "Sign in" }).click();
      await expect(field).toBeVisible();
      await agents(page, [], "studio", false);
      await expect(shown).toHaveCount(0);
      await expect
        .poll(() => sentTo(page))
        .toEqual([
          { type: "signInAgent", ...away, stamp: studio, to: studio.gatewayId },
          { type: "stopAgentSignIn", ...away, stamp: studio, to: studio.gatewayId },
        ]);
      // Another on the studio; the workshop takes its place and has no rows yet, so the page goes
      // in the same update. Its stop is the studio's, so the host, now on the workshop, sends it
      // nowhere (packages/engine-client/test/first-run.test.ts).
      await agents(page, rows, "studio", false);
      await claude.getByRole("button", { name: "Sign in" }).click();
      await expect(field).toBeVisible();
      await reconnect(page, { gatewayId: "made-up-workshop-engine", computer: "workshop" }, []);
      await expect(shown).toHaveCount(0);
      await expect
        .poll(async () => (await sentTo(page)).slice(2))
        .toEqual([
          { type: "signInAgent", ...away, stamp: studio, to: studio.gatewayId },
          { type: "stopAgentSignIn", ...away, stamp: studio, to: "made-up-workshop-engine" },
        ]);
      expect(await opened(page)).toEqual([ADDRESS, ADDRESS]);
    });

    test("what each engine can't do by code is kept for it, whichever answers first", async ({
      page,
    }) => {
      test.skip(size.name !== "1440", "Across engines, checked at 1440.");
      await firstRun(
        page,
        [row("claude", "not-signed-in"), row("codex", "not-signed-in")],
        "studio",
        false,
      );
      await opens(page);
      await waiting(page, ["signInAgent"]);
      const claude = agentRow(page, "claude");
      const codex = agentRow(page, "codex");
      const there = "Sign in inside Claude Code itself, then press Check again.";
      const notSupported = { result: "failed", reason: "not-supported" };
      const away = { type: "signInAgent", agent: "claude", away: true } as const;
      const studio = await engineStamp(page);
      // Asked of the studio, which answers only after the workshop, asked next, has.
      await claude.getByRole("button", { name: "Sign in" }).click();
      await reconnect(page, { gatewayId: "made-up-workshop-engine", computer: "workshop" });
      const workshop = await engineStamp(page);
      await expect(claude).toContainText("Sign in on workshop");
      await claude.getByRole("button", { name: "Open sign-in page" }).click();
      await answer(page, notSupported, true);
      await expect(claude).toContainText(there);
      // Both can't: the studio's late answer leaves the workshop's step, and focus where it is.
      await codex.getByRole("button", { name: "Sign in" }).focus();
      await answer(page, notSupported);
      await expect(claude).toContainText(there);
      await expect(claude.getByRole("button")).toHaveText(["Check again"]);
      await expect(codex.getByRole("button", { name: "Sign in" })).toBeFocused();
      // A third engine is asked nothing, and shows no step of the others', until a press there.
      await reconnect(page, { gatewayId: "made-up-garage-engine", computer: "garage" });
      await expect(claude).toContainText("Sign in on garage");
      await expect(claude).not.toContainText(there);
      await expect(claude.getByRole("textbox")).toHaveCount(0);
      expect(await calls(page)).toEqual([
        { ...away, stamp: studio },
        { ...away, stamp: workshop },
      ]);
      await claude.getByRole("button", { name: "Open sign-in page" }).click();
      await answer(page, { result: "started", way: "paste", url: ADDRESS, expiresAt: LATER });
      await expect(claude.getByRole("textbox", { name: "Paste the code" })).toBeVisible();
      expect(await calls(page)).toEqual([
        { ...away, stamp: studio },
        { ...away, stamp: workshop },
        { ...away, stamp: await engineStamp(page) },
      ]);
      expect(await opened(page)).toEqual([ADDRESS]);
    });

    test("a code past its time has expired, with Get a new code", async ({ page }) => {
      test.skip(
        size.name !== "1440",
        "Drawn at 1440; its phone picture is in the test that takes one.",
      );
      await firstRun(page, [row("codex", "not-signed-in")], "studio", false);
      await answers(page, {
        signInAgent: {
          result: "started",
          way: "device",
          url: DEVICE_PAGE,
          code: "WXRT-4KQ9",
          expiresAt: NOW.getTime() - 1,
        },
        stopAgentSignIn: undefined,
      });
      await agentRow(page, "codex").getByRole("button", { name: "Sign in" }).click();
      const codex = agentRow(page, "codex");
      await expect(codex).toContainText("This code has expired.");
      await expect(codex.getByRole("button", { name: "Get a new code" })).toBeVisible();
      await expect(codex.locator("code")).toHaveCount(0);
    });
  });
}

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`The engine's first run from a chat and from Settings at ${size.name}`, () => {
    test.use(contextFor(size));

    test("a turn its agent couldn't run says why, and Sign in opens that row", async ({ page }) => {
      await openFixture(page, `scene=not-run-no-account&access=admin&${OTTO_DISK}`);
      await expect(page.getByTestId("turn-error")).toBeVisible();
      await answers(page, { signInAgent: "hold" });
      await page.evaluate(
        (rows) => {
          const { clawtrateFixture } = window as unknown as {
            clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
          };
          clawtrateFixture.setState((state) => ({
            ...state,
            connection: {
              ...state.connection,
              engine: true,
              computer: "this Mac",
              scopes: ["read", "operate", "manage", "owner"],
            },
            engineAgents: rows,
            accounts: {
              ...state.accounts,
              bindings: state.accounts.bindings.map((each) =>
                each.botId === "otto" ? { ...each, provider: "claude" } : each,
              ),
            },
            transcripts: Object.fromEntries(
              Object.entries(state.transcripts).map(([key, transcript]) => [
                key,
                {
                  ...transcript,
                  runs: transcript.runs.map((run) =>
                    run.error ? { ...run, error: { message: "", kind: "not-signed-in" } } : run,
                  ),
                },
              ]),
            ),
          }));
        },
        [row("claude", "not-signed-in"), row("codex", "ready")],
      );
      const card = page.getByTestId("agent-missing");
      await expect(card).toContainText("Otto can't answer yet");
      await expect(card).toContainText("Claude Code isn't signed in on this Mac.");
      await picture(page, "from-a-chat", size.name);
      await card.getByRole("button", { name: "Sign in" }).click();
      await expect(agentRow(page, "claude")).toContainText("Step 2 of 2");
      expect(await calls(page)).toEqual([]);
    });

    test("Settings' row opens the page again, which ends with Done", async ({ page }) => {
      test.skip(
        size.name !== "1440",
        "Drawn at 1440; its phone picture is in the test that takes one.",
      );
      await openFixture(page, `scene=main&${OTTO_DISK}&access=admin`);
      await agents(page, [row("claude", "ready"), row("codex", "not-found")]);
      await page.keyboard.press("ControlOrMeta+,");
      const settings = settingsPage(page);
      await settings
        .getByRole("button", { name: /^Machines/ })
        .first()
        .click();
      await settings.locator('[data-machine="here"] .mh-open').click();
      await settings.getByRole("button", { name: "What your bots run on" }).click();
      const shown = page.getByTestId("first-run");
      await expect(shown.getByRole("heading", { name: "What your bots run on" })).toBeVisible();
      await expect(settings).toHaveCount(0);
      await shown.getByRole("button", { name: "Done" }).click();
      await expect(shown).toHaveCount(0);
    });
  });
}
