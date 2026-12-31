// Set up on a Windows PC: the engine's first-run page, on Welcome and from Settings, while the
// engine installs Claude Code or Codex with the maker's own PowerShell script, at 1440 and at phone
// width. The connection is the engine owner's on "this PC", its agents' rows as the engine last
// looked at them, and the engine's answers to the page's calls are the test's.
import { test, type Page } from "@playwright/test";
import type { ClawtrateState, EngineAgent } from "../packages/core/src/index.ts";
import { contextFor, expect, openFixture, settingsPage, settle, SIZES } from "./fixture.ts";

const COMMANDS = {
  claude: "irm https://claude.ai/install.ps1 | iex",
  codex: "$env:CODEX_NON_INTERACTIVE='1'; irm https://chatgpt.com/codex/install.ps1 | iex",
} as const;

const row = (
  agent: "claude" | "codex",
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

/** The engine's rows, on its owner's connection to it on this PC. */
async function agents(page: Page, rows: EngineAgent[]) {
  await page.evaluate((rows) => {
    const { clawtrateFixture } = window as unknown as {
      clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
    };
    clawtrateFixture.setState((state) => ({
      ...state,
      connection: {
        ...state.connection,
        engine: true,
        computer: "this PC",
        scopes: ["read", "operate", "manage", "owner"],
      },
      engineAgents: rows,
    }));
  }, rows);
}

/**
 * The engine's answer to each call of the page by its type: a value, `hold` (none comes until
 * `letGo`) or `drop` (the connection lost it). The calls made are kept in `window.agentCalls`.
 */
async function answers(page: Page, given: Record<string, unknown>) {
  await page.evaluate((given) => {
    const host = window as unknown as {
      clawtrateFixture: { invoke(command: { type: string }): Promise<unknown> };
      agentCalls: unknown[];
      agentHeld: Record<string, (answer?: unknown) => void>;
      agentInvoke?: (command: { type: string }) => Promise<unknown>;
    };
    host.agentInvoke ??= host.clawtrateFixture.invoke.bind(host.clawtrateFixture);
    const invoke = host.agentInvoke;
    host.agentCalls ??= [];
    host.agentHeld ??= {};
    host.clawtrateFixture.invoke = (command) => {
      if (!(command.type in given)) return invoke(command);
      host.agentCalls.push(command);
      const answer = given[command.type];
      if (answer === "hold")
        return new Promise((resolve) => {
          host.agentHeld[command.type] = resolve;
        });
      if (answer === "drop")
        return Promise.reject(new Error("The connection to the engine closed."));
      return Promise.resolve(answer);
    };
  }, given);
}

/** Answers the last held call of `type` with nothing, and waits until the page has drawn it. */
const letGo = (page: Page, type: string) =>
  page.evaluate(async (type) => {
    (window as unknown as { agentHeld: Record<string, () => void> }).agentHeld[type]!();
    for (let frame = 0; frame < 3; frame += 1)
      await new Promise((drawn) => requestAnimationFrame(drawn));
  }, type);

const calls = (page: Page) =>
  page.evaluate(() => (window as unknown as { agentCalls: unknown[] }).agentCalls);

/** The page on Welcome: the engine owner's first run on this PC, nothing installed yet. */
async function welcome(page: Page) {
  await openFixture(page, "scene=first-bot&access=admin&accounts=none");
  await answers(page, { installAgent: "hold", refreshAccounts: undefined });
  await agents(page, [row("claude", "not-found"), row("codex", "not-found")]);
  const shown = page.getByTestId("first-run");
  await expect(shown.getByRole("heading", { name: "What your bots run on" })).toBeVisible();
  return shown;
}

const agentRow = (page: Page, agent: string) =>
  page.getByTestId("first-run").locator(`[data-agent="${agent}"].fr-agent`);

async function picture(page: Page, name: string, size: string) {
  await page.mouse.move(0, 0);
  await settle(page);
  await expect(page).toHaveScreenshot(`windows-install-${name}-dark-${size}.png`);
}

/** Presses Set up on `agent`'s row, the engine answering `answer`. */
async function setUp(page: Page, agent: "claude" | "codex", answer: unknown) {
  await answers(page, { installAgent: answer, refreshAccounts: undefined });
  await agentRow(page, agent).getByRole("button", { name: "Set up" }).click();
}

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`Set up on a Windows PC at ${size.name}`, () => {
    test.use(contextFor(size));

    test("#2109: before the press each row says whose installer Set up downloads and runs, and from where, and nothing has run", async ({
      page,
    }) => {
      const shown = await welcome(page);
      await expect(agentRow(page, "claude")).toContainText(
        "Needs a paid Claude plan. Not on this PC. Set up downloads and runs Anthropic's own installer from https://claude.ai/install.ps1.",
      );
      await expect(agentRow(page, "codex")).toContainText(
        "Works with any ChatGPT plan, even the free one. Not on this PC. Set up downloads and runs OpenAI's own installer from https://chatgpt.com/codex/install.ps1. It adds Codex's folder to your PATH, so codex works in a terminal.",
      );
      await expect(agentRow(page, "claude")).not.toContainText("PATH");
      await expect(shown.getByRole("button", { name: "Set up both" })).toBeVisible();
      await expect(shown.getByText("Clawtrate can't install it")).toHaveCount(0);
      await picture(page, "before", size.name);
      expect(await calls(page)).toEqual([]);
    });

    test("#2109: Set up checks first, then shows the installer the engine runs, with its line", async ({
      page,
    }) => {
      await welcome(page);
      await setUp(page, "claude", "hold");
      const claude = agentRow(page, "claude");
      await expect(claude).toContainText("Checking Claude Code…");
      await picture(page, "starting", size.name);
      await agents(page, [
        row("claude", "not-found", { installing: true }),
        row("codex", "not-found"),
      ]);
      await expect(claude).toContainText("Installing Claude Code…");
      await expect(claude).toContainText(
        "With Anthropic's own installer. It keeps going if you leave this page, but stops if you quit Clawtrate on this PC.",
      );
      await claude.getByRole("button", { name: "Show command" }).click();
      await expect(claude.locator("code")).toHaveText(COMMANDS.claude);
      await picture(page, "running", size.name);
      expect(await calls(page)).toEqual([{ type: "installAgent", agent: "claude" }]);
    });

    test("#2109: installed, the engine's look offers Sign in on this PC", async ({ page }) => {
      await welcome(page);
      await setUp(page, "codex", "hold");
      await agents(page, [row("claude", "not-found"), row("codex", "not-signed-in")]);
      const codex = agentRow(page, "codex");
      await expect(codex).toContainText("Step 2 of 2");
      await expect(codex.getByRole("button", { name: "Sign in" })).toBeVisible();
      await picture(page, "done", size.name);
    });

    test("#2109: an installer that failed says so, with Try again and the maker's line", async ({
      page,
    }) => {
      await welcome(page);
      await setUp(page, "claude", { result: "failed", reason: "installer-failed" });
      const claude = agentRow(page, "claude");
      await expect(claude).toContainText("Claude Code didn't finish installing.");
      await expect(claude).toContainText(
        "Its installer stopped with an error. Files it had downloaded may still be on this PC.",
      );
      await expect(claude.getByRole("button", { name: "Try again" })).toBeVisible();
      await claude.getByText("Other ways").click();
      await expect(claude).toContainText("Run Anthropic's command in PowerShell");
      await expect(claude.locator("code")).toHaveText(COMMANDS.claude);
      await picture(page, "failed", size.name);
    });

    test("#2109: one the engine stopped at its time limit says so, never that it may still finish", async ({
      page,
    }) => {
      await welcome(page);
      await setUp(page, "codex", { result: "failed", reason: "too-long" });
      const codex = agentRow(page, "codex");
      await expect(codex).toContainText("Codex didn't finish installing.");
      await expect(codex).toContainText(
        "It took too long, so Clawtrate stopped it. Files it had downloaded may still be on this PC.",
      );
      await expect(codex).not.toContainText("may still finish");
      await expect(codex.getByRole("button", { name: "Try again" })).toBeVisible();
    });

    test("#2109: a refusal by a setting of the PC says so, shows the maker's own line and leads with Check again", async ({
      page,
    }) => {
      await welcome(page);
      await setUp(page, "codex", { result: "failed", reason: "blocked-by-policy" });
      const codex = agentRow(page, "codex");
      await expect(codex).toContainText("A security setting on this PC stopped the installer.");
      await expect(codex).toContainText(
        "Run OpenAI's command in PowerShell, then press Check again.",
      );
      await expect(codex.locator("code")).toHaveText(COMMANDS.codex);
      await expect(codex.getByRole("button", { name: "Check again" })).toHaveAttribute(
        "data-variant",
        "primary",
      );
      await expect(codex.getByRole("button", { name: "Try again" })).not.toHaveAttribute(
        "data-variant",
        "primary",
      );
      // Nothing that sets or gets around the policy, or asks for more rights.
      for (const word of ["ExecutionPolicy", "Bypass", "administrator", "Unblock"])
        await expect(page.getByTestId("first-run")).not.toContainText(word);
      await picture(page, "policy", size.name);
      // Check again looks afresh and, with the program still missing, keeps the maker's line.
      await codex.getByRole("button", { name: "Check again" }).click();
      await expect.poll(() => calls(page)).toContainEqual({ type: "refreshAccounts", fresh: true });
      await expect(codex.locator("code")).toHaveText(COMMANDS.codex);
      // Try again installs again; found since, the row turns to its sign-in.
      await codex.getByRole("button", { name: "Try again" }).click();
      await expect
        .poll(async () =>
          (await calls(page)).filter((each) => JSON.stringify(each).includes("installAgent")),
        )
        .toHaveLength(2);
      await agents(page, [row("claude", "not-found"), row("codex", "not-signed-in")]);
      await expect(codex.getByRole("button", { name: "Sign in" })).toBeVisible();
    });

    test("#2109: Try again pressed while Check again still looks keeps its own state", async ({
      page,
    }) => {
      await welcome(page);
      await setUp(page, "codex", { result: "failed", reason: "blocked-by-policy" });
      const codex = agentRow(page, "codex");
      const refused = "A security setting on this PC stopped the installer.";
      await expect(codex).toContainText(refused);
      await answers(page, { installAgent: "hold", refreshAccounts: "hold" });
      await codex.getByRole("button", { name: "Check again" }).click();
      await codex.getByRole("button", { name: "Try again" }).click();
      await expect(codex).not.toContainText(refused);
      await letGo(page, "refreshAccounts");
      await expect(codex).toContainText("Checking Codex…");
      await expect(codex).not.toContainText(refused);
    });

    test("#2109: Try again that fails as before while Check again still looks says so", async ({
      page,
    }) => {
      await welcome(page);
      const failed = { result: "failed", reason: "installer-failed" };
      await setUp(page, "codex", failed);
      const codex = agentRow(page, "codex");
      await expect(codex).toContainText("Codex didn't finish installing.");
      await answers(page, { installAgent: failed, refreshAccounts: "hold" });
      await codex.locator("summary").click();
      await codex.getByRole("button", { name: "Check again" }).click();
      await codex.getByRole("button", { name: "Try again" }).click();
      await expect
        .poll(async () =>
          (await calls(page)).filter((each) => JSON.stringify(each).includes("installAgent")),
        )
        .toHaveLength(2);
      await expect(codex).toContainText("Codex didn't finish installing.");
      await letGo(page, "refreshAccounts");
      await expect(codex).toContainText("Codex didn't finish installing.");
    });

    for (const [reason, why, says] of [
      [
        "as-administrator",
        "with administrator rights",
        "Clawtrate doesn't run an installer as administrator.",
      ],
      [
        "path-refused",
        "with a PATH that can't be added to",
        "Clawtrate couldn't add Codex's folder to your PATH.",
      ],
    ] as const)
      test(`#2109: ${why} the row says why nothing ran, and shows the maker's own line`, async ({
        page,
      }) => {
        await welcome(page);
        await setUp(page, "codex", { result: "failed", reason });
        const codex = agentRow(page, "codex");
        await expect(codex).toContainText(says);
        await expect(codex).toContainText(
          "Run OpenAI's command in PowerShell, then press Check again.",
        );
        await expect(codex.locator("code")).toHaveText(COMMANDS.codex);
        await codex.getByRole("button", { name: "Check again" }).click();
        await expect
          .poll(() => calls(page))
          .toContainEqual({ type: "refreshAccounts", fresh: true });
        await expect(codex).toContainText(says);
      });

    test("#2109: a PATH that something else changed during the install is said on the row, installed or not", async ({
      page,
    }) => {
      const says =
        "Codex's installer or another program changed your PATH. Clawtrate left it as it is.";
      await welcome(page);
      const codex = agentRow(page, "codex");
      await setUp(page, "codex", {
        result: "failed",
        reason: "installer-failed",
        pathChanged: true,
      });
      await expect(codex).toContainText("Its installer stopped with an error.");
      await expect(codex).toContainText(says);
      // It was about that install, so the next press takes it away.
      await answers(page, { installAgent: "hold" });
      await codex.getByRole("button", { name: "Try again" }).click();
      await expect(codex).toContainText("Checking Codex…");
      await expect(codex).not.toContainText(says);
      await welcome(page);
      await setUp(page, "codex", { result: "installed", pathChanged: true });
      await agents(page, [row("claude", "not-found"), row("codex", "not-signed-in")]);
      await expect(codex.getByRole("button", { name: "Sign in" })).toBeVisible();
      await expect(codex).toContainText(says);
      await picture(page, "path-changed", size.name);
    });

    test("#2109: an answer lost with the connection: the page follows the installer the engine still runs, and sends nothing again", async ({
      page,
    }) => {
      await welcome(page);
      await setUp(page, "claude", "drop");
      await agents(page, [
        row("claude", "not-found", { installing: true }),
        row("codex", "not-found"),
      ]);
      const claude = agentRow(page, "claude");
      await expect(claude).toContainText("Installing Claude Code…");
      await picture(page, "lost", size.name);
      await agents(page, [row("claude", "not-signed-in"), row("codex", "not-found")]);
      await expect(claude.getByRole("button", { name: "Sign in" })).toBeVisible();
      expect(await calls(page)).toEqual([{ type: "installAgent", agent: "claude" }]);
    });

    test("#2109: from Settings, the same page refused by the PC ends with Done", async ({
      page,
    }) => {
      await openFixture(page, "scene=main&bot=otto&access=admin");
      await answers(page, {
        installAgent: { result: "failed", reason: "blocked-by-policy" },
        refreshAccounts: undefined,
      });
      await agents(page, [row("claude", "ready"), row("codex", "not-found")]);
      await page.keyboard.press("ControlOrMeta+,");
      const settings = settingsPage(page);
      await settings
        .getByRole("button", { name: /^Computers/ })
        .first()
        .click();
      await settings.locator('[data-machine="here"] .mh-open').click();
      await settings.getByRole("button", { name: "What your bots run on" }).click();
      const shown = page.getByTestId("first-run");
      await expect(shown.getByRole("heading", { name: "What your bots run on" })).toBeVisible();
      await agentRow(page, "codex").getByRole("button", { name: "Set up" }).click();
      await expect(agentRow(page, "codex")).toContainText(
        "A security setting on this PC stopped the installer.",
      );
      await expect(shown.getByRole("button", { name: "Done" })).toBeVisible();
      await picture(page, "settings-policy", size.name);
    });
  });
}
