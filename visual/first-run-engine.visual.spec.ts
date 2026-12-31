// The engine's first-run page, "What your bots run on", against approved baselines, dark, at 1440
// and at phone width; and what its presses send. Its agents' rows are as the engine last looked at
// them, and the engine's answers to the page's calls are the test's.
import { test, type Page } from "@playwright/test";
import type { ClawtrateState, EngineAgent } from "../packages/core/src/index.ts";
import { signedOutRun } from "./engine-subscriptions.ts";
import { contextFor, expect, NOW, openFixture, OTTO_DISK, settingsPage, SIZES } from "./fixture.ts";
import {
  agentRow,
  agents,
  answers,
  calls,
  COMMANDS,
  firstRun,
  picture,
  release,
  row,
} from "./first-run-helpers.ts";

const stamp = expect.objectContaining({ target: expect.any(Number), hello: expect.any(Number) });

const NO_PAID_PLAN = "No paid Claude plan? Codex works with any ChatGPT plan, even the free one.";

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`The engine's first run at ${size.name}`, () => {
    test.use(contextFor(size));

    test("the welcome points to More agents for OpenCode until it moves up", async ({ page }) => {
      const plans = [row("claude", "not-found"), row("codex", "not-found")];
      const shown = await firstRun(page, [
        ...plans,
        row("opencode", "not-found", { canSignIn: false }),
      ]);
      const offer = "Use your Claude or ChatGPT plan, or choose OpenCode";
      const more = shown.getByRole("button", { name: "More agents" });
      await expect(more).toHaveAttribute("aria-expanded", "false");
      await expect(shown.getByText(`${offer} under More agents.`, { exact: true })).toBeVisible();
      await picture(page, "free-model-welcome", size.name);

      await agents(page, [
        ...plans,
        row("opencode", "unknown", { canSignIn: false, freeModels: "offered" }),
      ]);
      await expect(agentRow(page, "opencode")).toBeVisible();
      await expect(more).toHaveCount(0);
      await expect(shown.getByText(`${offer}.`, { exact: true })).toBeVisible();
    });

    test("one is ready: Set up your first bot is the one white button", async ({ page }) => {
      const shown = await firstRun(page, [row("claude", "ready"), row("codex", "not-found")]);
      await expect(agentRow(page, "claude")).toContainText("Ready");
      await expect(agentRow(page, "codex")).toContainText(
        "Works with any ChatGPT plan, even the free one. Not on this Mac.",
      );
      await expect(shown.getByRole("button", { name: "Set up your first bot" })).toBeEnabled();
      await expect(shown.getByRole("button", { name: "Skip for now" })).toHaveCount(0);
      await picture(page, "ready", size.name);
    });

    test("a Cancel the engine doesn't confirm says so, with Check again and Cancel", async ({
      page,
    }) => {
      await firstRun(page, [row("claude", "not-signed-in"), row("codex", "not-signed-in")]);
      const claude = agentRow(page, "claude");
      await claude.getByRole("button", { name: "Sign in" }).click();
      await agents(page, [
        row("claude", "not-signed-in", { signingIn: true }),
        row("codex", "not-signed-in"),
      ]);
      await expect(claude).toContainText("Waiting for Claude Code");
      await release(page, "signInAgent", { result: "started", id: "one" });
      await answers(page, { stopAgentSignIn: "refuse", refreshAccounts: undefined });
      await claude.getByRole("button", { name: "Cancel" }).click();
      await expect(claude.getByRole("status")).toHaveText("Sign-in may still be running.");
      await expect(claude).toContainText(
        "Couldn't confirm that it stopped, so check again or cancel it again.",
      );
      await expect(claude.getByRole("button")).toHaveText(["Check again", "Cancel"]);
      await picture(page, "cancel-unconfirmed", size.name);
      await claude.getByRole("button", { name: "Cancel" }).click();
      await expect(claude.getByRole("button", { name: "Cancel" })).toBeEnabled();
      expect(await calls(page)).toEqual([
        { type: "stopAgentSignIn", agent: "claude" },
        { type: "stopAgentSignIn", agent: "claude" },
      ]);
      // The engine's own record of how that sign-in ended settles it.
      await agents(page, [
        row("claude", "not-signed-in", { lastSignIn: "not-finished", lastSignInId: "one" }),
        row("codex", "not-signed-in"),
      ]);
      await expect(claude).toContainText("Sign-in didn't finish.");
      await expect(claude.getByRole("button")).toHaveText(["Sign in", "Check again", "Get help"]);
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
    await expect(foot.getByRole("button", { name: "Set up your first bot" })).toBeInViewport();
    await expect.poll(line).not.toBe("rgba(0, 0, 0, 0)");
    await picture(page, "seven-agents", "1440");
  });

  test("looking: each row waits on its line, and Start waits", async ({ page }) => {
    const shown = await firstRun(page, [row("claude", "looking"), row("codex", "looking")]);
    await expect(shown.getByText("Looking on this Mac…")).toHaveCount(2);
    await expect(shown.getByRole("button", { name: "Set up your first bot" })).toBeDisabled();
    await picture(page, "looking", "1440");
  });

  test("a look cut short: the row says so, and Check again looks again", async ({ page }) => {
    await firstRun(page, [row("claude", "unchecked"), row("codex", "ready")]);
    const claude = agentRow(page, "claude");
    await expect(claude).toContainText("Couldn't check Claude Code.");
    await claude.getByRole("button", { name: "Check again" }).click();
    // A press looks afresh, however recent the last look.
    expect(await calls(page)).toEqual([{ type: "refreshAccounts", fresh: true }]);
  });

  test("nothing here yet: the first Set up is white, beside Set up both", async ({ page }) => {
    const shown = await firstRun(page, [row("claude", "not-found"), row("codex", "not-found")]);
    await expect(agentRow(page, "claude")).toContainText(
      "Needs a paid Claude plan. Not on this Mac.",
    );
    await expect(shown.getByRole("button", { name: "Set up both" })).toBeVisible();
    await expect(shown.locator('[data-variant="primary"]:enabled')).toHaveText("Set up");
    await picture(page, "nothing-yet", "1440");
  });

  test("Set up installs once and keeps the installer's command under Other ways", async ({
    page,
  }) => {
    await firstRun(page, [row("claude", "not-found"), row("codex", "not-found")]);
    await agentRow(page, "claude").getByRole("button", { name: "Set up" }).click();
    await agents(page, [
      row("claude", "not-found", { installing: true }),
      row("codex", "not-found"),
    ]);
    const claude = agentRow(page, "claude");
    await expect(claude).toContainText("Installing Claude Code…");
    await expect(claude.getByRole("button", { name: "Cancel" })).toHaveCount(0);
    await expect(claude.locator("code")).toBeHidden();
    await claude.getByText("Other ways").click();
    await expect(claude.locator("code")).toHaveText(COMMANDS.claude);
    expect(await calls(page)).toEqual([{ type: "installAgent", agent: "claude", stamp }]);
    await picture(page, "installing", "1440");
  });

  test("Set up checks first: an agent already here is never installed", async ({ page }) => {
    await firstRun(page, [row("claude", "not-found"), row("codex", "not-found")]);
    await agentRow(page, "claude").getByRole("button", { name: "Set up" }).click();
    const claude = agentRow(page, "claude");
    await expect(claude).toContainText("Checking Claude Code…");
    await expect(claude).not.toContainText("Installing");
    await expect(claude.getByText("Other ways")).toHaveCount(0);
    await picture(page, "checking", "1440");
    await agents(page, [row("claude", "ready"), row("codex", "not-found")]);
    await expect(claude).toContainText("Ready");
    expect(await calls(page)).toEqual([{ type: "installAgent", agent: "claude", stamp }]);
  });

  test("installed: step 2 waits for its press", async ({ page }) => {
    await firstRun(page, [row("claude", "not-found"), row("codex", "not-found")]);
    await agentRow(page, "claude").getByRole("button", { name: "Set up" }).click();
    await agents(page, [row("claude", "not-signed-in"), row("codex", "not-found")]);
    const claude = agentRow(page, "claude");
    await expect(claude).toContainText("Step 2 of 2 · Needs a paid Claude plan");
    await expect(claude).toContainText("Installed");
    expect(await calls(page)).toEqual([{ type: "installAgent", agent: "claude", stamp }]);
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
    await expect(claude).toContainText(NO_PAID_PLAN);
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

  test("where the engine starts no sign-in, Check again and Get help replace Sign in", async ({
    page,
  }) => {
    await firstRun(page, [row("claude", "not-signed-in", { canSignIn: false })], "this PC");
    const claude = agentRow(page, "claude");
    await expect(claude).toContainText("Clawtrate can't start Claude Code's sign-in here.");
    await expect(claude.getByRole("button")).toHaveText(["Check again", "Get help"]);
    expect(await calls(page)).toEqual([]);
  });

  test("after Set up both, the next opens at its step once one is Ready", async ({ page }) => {
    const shown = await firstRun(page, [row("claude", "not-found"), row("codex", "not-found")]);
    await shown.getByRole("button", { name: "Set up both" }).click();
    await agents(page, [row("claude", "ready"), row("codex", "not-signed-in")]);
    await expect(agentRow(page, "codex")).toContainText("Step 2 of 2");
    await expect(shown.locator('[data-variant="primary"]:enabled')).toHaveText(
      "Set up your first bot",
    );
    expect(await calls(page)).toEqual([
      { type: "installAgent", agent: "claude", stamp },
      { type: "installAgent", agent: "codex", stamp },
    ]);
    await picture(page, "next-step", "1440");
  });

  for (const [agent, account, name] of [
    ["claude", "Claude account", "Claude Code"],
    ["codex", "ChatGPT account", "Codex"],
  ] as const)
    test(`a sign-in to ${name} that didn't finish says what Sign in opens, with help beside it`, async ({
      page,
    }) => {
      const other = agent === "claude" ? "codex" : "claude";
      await firstRun(page, [row(agent, "not-signed-in"), row(other, "not-found")]);
      await answers(page, { signInAgent: { result: "failed", reason: "could-not-start" } });
      const shown = agentRow(page, agent);
      await shown.getByRole("button", { name: "Sign in" }).click();
      await expect(shown).toContainText("Sign-in didn't finish.");
      await expect(shown).toContainText(
        `Try again. Your browser opens a page where you sign in with your ${account}.`,
      );
      await expect(shown.getByRole("button")).toHaveText(["Sign in", "Check again", "Get help"]);
      await expect(shown.getByText("Other ways")).toHaveCount(0);
      if (agent === "claude") await picture(page, "sign-in-unfinished", "1440");
    });

  test("a long install names its step and size, and says it can take a few minutes", async ({
    page,
  }) => {
    await firstRun(page, [row("claude", "not-found"), row("codex", "not-found")]);
    await answers(page, { installAgent: "hold" });
    const codex = agentRow(page, "codex");
    await codex.getByRole("button", { name: "Set up" }).click();
    const long: Partial<EngineAgent> = {
      installing: true,
      installStep: "download",
      installSize: "187 MB",
      installSlow: true,
    };
    await agents(page, [row("claude", "not-found"), row("codex", "not-found", long)]);
    await expect(codex).toContainText("Downloading Codex (187 MB)…");
    await expect(codex).toContainText("This can take a few minutes.");
    await picture(page, "install-long", "1440");
  });

  test("an install's end on one computer says nothing on the next", async ({ page }) => {
    const rows = [row("claude", "not-found"), row("codex", "not-found")];
    await firstRun(page, rows);
    await answers(page, { installAgent: "hold" });
    const codex = agentRow(page, "codex");
    await codex.getByRole("button", { name: "Set up" }).click();
    await expect(codex).toContainText("Checking Codex…");
    await page.evaluate(() => {
      const { clawtrateFixture } = window as unknown as {
        clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
      };
      clawtrateFixture.setState((state) => ({
        ...state,
        connection: { ...state.connection, target: state.connection.target + 1 },
      }));
    });
    await expect(codex.getByRole("button", { name: "Set up" })).toBeVisible();
    await release(page, "installAgent", { result: "failed", reason: "download-failed" });
    await expect(codex).not.toContainText("didn't finish installing");
    await expect(codex.getByRole("button", { name: "Set up" })).toBeVisible();
  });

  test("taking longer than usual: Try again and Get help", async ({ page }) => {
    await firstRun(page, [row("claude", "not-found"), row("codex", "not-found")]);
    await answers(page, { installAgent: { result: "failed", reason: "timed-out" } });
    await agentRow(page, "codex").getByRole("button", { name: "Set up" }).click();
    const codex = agentRow(page, "codex");
    await expect(codex).toContainText("Installing is taking longer than usual.");
    await expect(codex).toContainText("Its installer is still running. It may finish by itself.");
    await expect(codex.getByRole("button")).toHaveText(["Try again", "Get help"]);
    await picture(page, "install-slow", "1440");
  });
});

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`The engine's first run, an install that wasn't made, at ${size.name}`, () => {
    test.use(contextFor(size));
    const otherWays = (page: Page, agent: string) =>
      agentRow(page, agent).locator("details", { hasText: "Other ways" });

    test("Try again stands beside Get help, and the maker's command waits under Other ways", async ({
      page,
    }) => {
      await firstRun(page, [row("claude", "not-found"), row("codex", "not-found")]);
      await answers(page, { installAgent: { result: "failed", reason: "download-failed" } });
      await agentRow(page, "codex").getByRole("button", { name: "Set up" }).click();
      const codex = agentRow(page, "codex");
      await expect(codex).toContainText("Codex didn't finish installing.");
      await expect(codex.locator(".fr-step[data-at=now] .fr-line").first()).toHaveText(
        "The download didn't finish.",
      );
      await expect(codex.getByRole("button")).toHaveText(["Try again", "Get help"]);
      await expect(codex.locator("code")).toBeHidden();
      await expect(codex.getByRole("link")).toHaveCount(0);
      await picture(page, "install-unfinished", size.name);

      await otherWays(page, "codex").locator("summary").click();
      await expect(codex.locator("code")).toHaveText(COMMANDS.codex);
      await expect(codex).toContainText(
        "Run OpenAI's command in Terminal, then press Check again.",
      );
      await picture(page, "install-other-ways", size.name);
      await codex.getByRole("button", { name: "Check again" }).click();
      await codex.getByRole("button", { name: "Set up" }).click();
      expect((await calls(page)).map((call) => (call as { type: string }).type)).toEqual([
        "installAgent",
        "refreshAccounts",
        "installAgent",
      ]);
    });

    test("one that was cut off says so, and Try again asks the engine again", async ({ page }) => {
      const cut = { installUnfinished: true };
      await firstRun(page, [row("claude", "not-found"), row("codex", "not-found", cut)]);
      await answers(page, { installAgent: { result: "failed", reason: "unfinished" } });
      const codex = agentRow(page, "codex");
      await codex.getByRole("button", { name: "Set up" }).click();
      await expect(codex).toContainText("Its last install was cut off.");
      await expect(codex.getByRole("button")).toHaveText(["Try again", "Get help"]);
      await picture(page, "install-cut-off", size.name);
      await codex.getByRole("button", { name: "Try again" }).click();
      expect(await calls(page)).toEqual([
        { type: "installAgent", agent: "codex", stamp },
        { type: "installAgent", agent: "codex", stamp },
      ]);
    });

    test("one that another copy is making says to try again in a minute", async ({ page }) => {
      await firstRun(page, [row("claude", "not-found"), row("codex", "not-found")]);
      await answers(page, { installAgent: { result: "failed", reason: "busy" } });
      const codex = agentRow(page, "codex");
      await codex.getByRole("button", { name: "Set up" }).click();
      await expect(codex).toContainText("Codex is being installed already.");
      await expect(codex).toContainText("Try again in a few minutes.");
      await expect(codex.getByRole("button")).toHaveText(["Try again", "Get help"]);
      await picture(page, "install-busy", size.name);
    });

    test("under More agents, OpenCode, Kiro and GitHub Copilot install with Set up and keep their sign-in command under Other ways where the engine can't start it", async ({
      page,
    }) => {
      const byHand = { canSignIn: false } as const;
      const rows = (kiro: EngineAgent) => [
        row("claude", "ready"),
        row("codex", "not-found"),
        row("opencode", "not-found", byHand),
        kiro,
        row("copilot", "not-found", byHand),
      ];
      const shown = await firstRun(page, rows(row("kiro", "not-found", byHand)));
      await shown.getByRole("button", { name: "More agents" }).click();
      const [openCode, kiro, copilot] = ["opencode", "kiro", "copilot"].map((agent) =>
        agentRow(page, agent),
      );
      await expect(openCode!.getByRole("button")).toHaveText(["Set up"]);
      await expect(copilot!.getByRole("button")).toHaveText(["Set up"]);
      await kiro!.getByRole("button", { name: "Set up" }).click();
      await agents(page, rows(row("kiro", "not-found", { ...byHand, installing: true })));
      await expect(kiro!).toContainText("Installing Kiro…");
      await picture(page, "more-agents-installing", size.name);
      const signIn = { ...byHand, signInCommand: "kiro-cli login" };
      await agents(page, rows(row("kiro", "not-signed-in", signIn)));
      await expect(kiro!).toContainText("Clawtrate can't start Kiro's sign-in here.");
      await expect(kiro!.locator("code")).toBeHidden();
      await kiro!.getByText("Other ways").click();
      await expect(kiro!.locator("code")).toHaveText("kiro-cli login");
      expect(await calls(page)).toEqual([{ type: "installAgent", agent: "kiro", stamp }]);
    });

    test("while OpenCode installs, its next step offers its own models", async ({ page }) => {
      const rows = (more: Partial<EngineAgent> = {}) => [
        row("claude", "ready"),
        row("codex", "ready"),
        row("opencode", "not-found", { canSignIn: false, ...more }),
      ];
      const shown = await firstRun(page, rows());
      await shown.getByRole("button", { name: "More agents" }).click();
      const openCode = agentRow(page, "opencode");
      await openCode.getByRole("button", { name: "Set up" }).click();
      await agents(page, rows({ installing: true }));
      await expect(openCode).toContainText("Installing OpenCode…");
      await expect(openCode).toContainText("Use OpenCode's models");
      await expect(openCode.getByRole("button", { name: "Use OpenCode's models" })).toHaveCount(0);
      expect(await calls(page)).toEqual([{ type: "installAgent", agent: "opencode", stamp }]);
      await picture(page, "opencode-installing", size.name);
    });

    test("with only its own models, OpenCode is ready once the person has chosen them, and not before", async ({
      page,
    }) => {
      const rows = (more: Partial<EngineAgent>) => [
        row("claude", "not-found"),
        row("codex", "not-found"),
        row("opencode", "unknown", {
          canSignIn: false,
          signInCommand: "opencode auth login",
          version: "1.19.6",
          ...more,
        }),
      ];
      const shown = await firstRun(page, rows({ freeModels: "offered" }));
      await answers(page, { useFreeModels: "hold" });
      const openCode = agentRow(page, "opencode");
      const start = shown.getByRole("button", { name: "Set up your first bot" });
      await expect(openCode.getByRole("button")).toHaveText(["Set up"]);
      await expect(start).toBeDisabled();
      await expect(openCode).toContainText(
        "No account needed. OpenCode doesn't say what these models cost.",
      );
      await picture(page, "opencode-installed", size.name);
      await openCode.getByRole("button", { name: "Set up" }).click();
      await expect(openCode).toContainText(
        "The companies behind these models may use your chats to improve them. Don't send anything private.",
      );
      await picture(page, "opencode-free-models", size.name);
      await openCode.getByText("Other ways").click();
      await expect(openCode.locator("code")).toHaveText("opencode auth login");
      await picture(page, "opencode-other-ways", size.name);
      const use = openCode.getByRole("button", { name: "Use OpenCode's models" });
      await use.click();
      await expect(use).toBeDisabled();
      const stamp = await page.evaluate(() => {
        const { gatewayId, target } = (
          window as unknown as {
            clawtrateFixture: { getState(): ClawtrateState };
          }
        ).clawtrateFixture.getState().connection;
        return { gatewayId, target };
      });
      expect(await calls(page)).toEqual([{ type: "useFreeModels", stamp }]);
      await expect(start).toBeDisabled();
      await agents(page, rows({ freeModels: "chosen" }));
      await release(page, "useFreeModels", undefined);
      await expect(openCode.getByRole("status")).toHaveText("Ready");
      await expect(openCode).toContainText("Uses OpenCode's own models");
      await expect(start).toBeEnabled();
      await picture(page, "opencode-free-models-ready", size.name);
    });

    test("an OpenCode too old for any bot says to update it, with Get OpenCode and Check again, and isn't ready", async ({
      page,
    }) => {
      const shown = await firstRun(page, [
        row("claude", "not-found"),
        row("codex", "not-found"),
        row("opencode", "ready", {
          ...{ canSignIn: false, signInCommand: "opencode auth login" },
          programNeeds: "runs",
        }),
      ]);
      const openCode = agentRow(page, "opencode");
      await expect(openCode).toContainText("OpenCode on this Mac needs an update.");
      await expect(openCode.getByRole("button")).toHaveText(["Get OpenCode", "Check again"]);
      await expect(shown.getByRole("button", { name: "Set up your first bot" })).toBeDisabled();
      await picture(page, "opencode-needs-update", size.name);
    });

    test("an OpenCode no bot runs on yet says so with its version, with only Check again, and isn't ready", async ({
      page,
    }) => {
      const shown = await firstRun(page, [
        row("claude", "not-found"),
        row("codex", "not-found"),
        row("opencode", "unknown", {
          ...{ canSignIn: false, signInCommand: "opencode auth login" },
          programUntried: 2,
        }),
      ]);
      const openCode = agentRow(page, "opencode");
      await expect(openCode).toContainText("OpenCode 2 doesn't work with Clawtrate yet.");
      await expect(openCode.getByRole("button")).toHaveText(["Check again"]);
      await expect(shown.getByRole("button", { name: "Set up your first bot" })).toBeDisabled();
      await picture(page, "opencode-version-2", size.name);
    });

    test("a choice of OpenCode's models that is refused says why, and can be pressed again", async ({
      page,
    }) => {
      await firstRun(page, [
        row("opencode", "unknown", { canSignIn: false, freeModels: "offered" }),
      ]);
      await answers(page, { useFreeModels: "refuse" });
      const openCode = agentRow(page, "opencode");
      await openCode.getByRole("button", { name: "Set up" }).click();
      const use = openCode.getByRole("button", { name: "Use OpenCode's models" });
      await use.click();
      await expect(openCode.getByRole("alert")).toHaveText("refused");
      await expect(use).toBeEnabled();
    });

    test("signed out, Kiro asks which account and signs in with a code on this Mac too, and GitHub Copilot on its page", async ({
      page,
    }) => {
      const signIns = (more: Partial<EngineAgent> = {}) => [
        row("claude", "ready"),
        row("kiro", "not-signed-in", {
          canSignIn: false,
          signsInBy: "code",
          signInAccounts: ["google", "github", "builder-id"],
          signInCommand: "kiro-cli login",
        }),
        row("copilot", "not-signed-in", {
          canSignIn: false,
          signsInBy: "page",
          signInCommand: "copilot login",
          ...more,
        }),
      ];
      await firstRun(page, signIns());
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
      const [kiro, copilot] = [agentRow(page, "kiro"), agentRow(page, "copilot")];
      await expect(kiro.getByRole("button")).toHaveText(["Sign in"]);
      await expect(copilot.getByRole("button")).toHaveText(["Sign in"]);
      await kiro.getByRole("button", { name: "Sign in" }).click();
      await expect(kiro).toContainText("How do you sign in to Kiro?");
      await expect(kiro).toContainText("Sign in with a code on Amazon's page, which Kiro uses.");
      await expect(kiro.getByRole("button")).toHaveText(["Google", "GitHub", "AWS Builder ID"]);
      await picture(page, "kiro-account", size.name);
      expect(await calls(page)).toEqual([]);
      await kiro.getByRole("button", { name: "Google" }).click();
      await expect(kiro.locator("code")).toHaveText("WXRT-4KQ9");
      await expect(kiro).toContainText("Enter this code on Amazon's page.");
      expect(await calls(page)).toEqual([
        { type: "signInAgent", agent: "kiro", away: true, account: "google" },
      ]);
      await expect(kiro.getByRole("link", { name: "Open the page" })).toHaveAttribute(
        "href",
        DEVICE_PAGE,
      );
      await picture(page, "kiro-code", size.name);
      // Cancel: that sign-in is stopped, and the question is back for another.
      await kiro.getByRole("button", { name: "Cancel" }).click();
      await expect(kiro).toContainText("How do you sign in to Kiro?");
      await expect(kiro.locator("code")).toHaveCount(0);
      expect((await calls(page)).slice(1)).toEqual([
        { type: "stopAgentSignIn", agent: "kiro", away: true },
      ]);
      await kiro.getByRole("button", { name: "GitHub" }).click();
      await expect(kiro.locator("code")).toHaveText("WXRT-4KQ9");
      expect((await calls(page)).slice(2)).toEqual([
        { type: "signInAgent", agent: "kiro", away: true, account: "github" },
      ]);

      await answers(page, { signInAgent: "hold" });
      await copilot.getByRole("button", { name: "Sign in" }).click();
      await expect(copilot).toContainText("GitHub Copilot is signing you in");
      // One row is open at a time: Kiro's sign-in, left, is stopped.
      await expect
        .poll(() => calls(page))
        .toEqual([
          { type: "signInAgent", agent: "copilot" },
          { type: "stopAgentSignIn", agent: "kiro", away: true },
        ]);
      // Stopped or failed, by the engine's record: Try again, and its command under Other ways.
      await release(page, "signInAgent", { result: "started", id: "one" });
      await agents(page, signIns({ lastSignIn: "not-finished", lastSignInId: "one" }));
      await expect(copilot).toContainText("Sign-in didn't finish.");
      await expect(copilot.getByRole("button", { name: "Try again" })).toBeVisible();
      await expect(copilot.locator("code")).toBeHidden();
      await otherWays(page, "copilot").locator("summary").click();
      await expect(copilot.locator("code")).toHaveText("copilot login");
      await expect(copilot).toContainText(
        "Run GitHub's command in Terminal, then press Check again.",
      );
      await picture(page, "copilot-sign-in-failed", size.name);
    });

    test("a Kiro sign-in with no answer in time didn't finish, and Try again asks for the account again", async ({
      page,
    }) => {
      test.skip(
        size.name !== "1440",
        "Drawn at 1440; its phone picture is in the test that takes one.",
      );
      const signIn = {
        canSignIn: false,
        signsInBy: "code",
        signInAccounts: ["google", "github", "builder-id"],
        signInCommand: "kiro-cli login",
      } as const;
      await firstRun(page, [
        row("kiro", "not-signed-in", { ...signIn, signInAccounts: [...signIn.signInAccounts] }),
      ]);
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
      const kiro = agentRow(page, "kiro");
      await kiro.getByRole("button", { name: "Sign in" }).click();
      await kiro.getByRole("button", { name: "AWS Builder ID" }).click();
      await expect(kiro).toContainText("Sign-in didn't finish.");
      await expect(kiro).not.toContainText("expired");
      await expect(otherWays(page, "kiro").locator("summary")).toBeVisible();
      await kiro.getByRole("button", { name: "Try again" }).click();
      await expect(kiro).toContainText("How do you sign in to Kiro?");
    });

    test("where GitHub Copilot can't save its sign-in, the row offers another attempt and keeps its command under Other ways", async ({
      page,
    }) => {
      const signIn = {
        canSignIn: false,
        signsInBy: "page",
        signInCommand: "copilot login",
      } as const;
      await firstRun(page, [row("copilot", "not-signed-in", signIn)], "Studio");
      await answers(page, { signInAgent: { result: "failed", reason: "no-key-store" } });
      const copilot = agentRow(page, "copilot");
      await copilot.getByRole("button", { name: "Sign in" }).click();
      await expect(copilot).toContainText(
        "Clawtrate couldn't find a key store for GitHub Copilot on Studio.",
      );
      await expect(copilot).toContainText("Sign in on Studio");
      await expect(copilot).not.toContainText("didn't finish");
      await expect(copilot.getByRole("button")).toHaveText([
        "Try again",
        "Check again",
        "Get help",
      ]);
      await expect(copilot.locator("code")).toBeHidden();
      await picture(page, "copilot-no-key-store", size.name);
      await otherWays(page, "copilot").locator("summary").click();
      await expect(copilot.locator("code")).toHaveText("copilot login");
      await copilot.getByRole("button", { name: "Try again" }).click();
      await expect(copilot.locator("code")).toBeHidden();
      expect(await calls(page)).toEqual(Array(2).fill({ type: "signInAgent", agent: "copilot" }));
    });

    test("where the engine can't install, Other ways has the maker's command", async ({ page }) => {
      const line = "irm https://claude.ai/install.ps1 | iex";
      await firstRun(
        page,
        [row("claude", "not-found", { canInstall: false, installCommand: line })],
        "this PC",
      );
      const claude = agentRow(page, "claude");
      await expect(claude).toContainText("Clawtrate can't install it on this PC.");
      await expect(claude.getByRole("button")).toHaveText(["Get Claude Code", "Check again"]);
      await expect(claude.locator("code")).toBeHidden();
      await picture(page, "by-hand", size.name);
      await otherWays(page, "claude").locator("summary").click();
      await expect(claude.locator("code")).toHaveText(line);
      await expect(claude).toContainText(
        "Run Anthropic's command in PowerShell, then press Check again.",
      );
      expect(await calls(page)).toEqual([]);
    });
  });
}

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
/** The state the store holds, as text: nothing of a sign-in's address or code is in it. */
const stored = (page: Page) =>
  page.evaluate(() =>
    JSON.stringify(
      (
        window as unknown as { clawtrateFixture: { getState(): unknown } }
      ).clawtrateFixture.getState(),
    ),
  );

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
      await expect(claude).toContainText(NO_PAID_PLAN);
      expect(await opened(page)).toEqual([ADDRESS]);
      await picture(page, "away-paste", size.name);
      await field.fill("made-up-pasted-code-91d2");
      await claude.getByRole("button", { name: "Sign in" }).click();
      expect(await calls(page)).toEqual([
        { type: "signInAgent", agent: "claude", away: true },
        { type: "sendAgentSignInCode", agent: "claude", code: "made-up-pasted-code-91d2" },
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
        await expect(claude).toContainText(NO_PAID_PLAN);
        await expect(claude.getByRole("button", { name: "Try again" })).toBeVisible();
        await expect(claude.getByRole("link")).toHaveCount(0);
        expect(await opened(page)).toEqual([]);
        expect(await calls(page)).toEqual([
          { type: "signInAgent", agent: "claude", away: true },
          { type: "stopAgentSignIn", agent: "claude", away: true },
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
      // An engine that stops one attempt, on this device's own connection, kept across the reconnect.
      await page.evaluate(() => {
        const { clawtrateFixture } = window as unknown as {
          clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
        };
        clawtrateFixture.setState((state) => ({
          ...state,
          connection: { ...state.connection, clientId: "made-up-laptop", signInAttempts: true },
        }));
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
      await expect.poll(async () => (await calls(page)).length).toBe(3);
      const [first, stop, next] = (await calls(page)) as { ref?: string }[];
      const ref = expect.stringMatching(/\S/);
      expect([first, stop, next]).toEqual([
        { type: "signInAgent", agent: "codex", away: true, ref },
        { type: "stopAgentSignIn", agent: "codex", away: true, ref },
        { type: "signInAgent", agent: "codex", away: true, ref },
      ]);
      expect(stop!.ref).toBe(first!.ref);
      expect(next!.ref).not.toBe(first!.ref);
    });

    test("on an older engine, a reconnect asks for no other code", async ({ page }) => {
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
          expiresAt: LATER,
        },
        stopAgentSignIn: undefined,
      });
      await agentRow(page, "codex").getByRole("button", { name: "Sign in" }).click();
      const codex = agentRow(page, "codex");
      await expect(codex.locator("code")).toHaveText("WXRT-4KQ9");
      await page.evaluate(() => {
        const { clawtrateFixture } = window as unknown as {
          clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
        };
        clawtrateFixture.setState((state) => ({
          ...state,
          connection: { ...state.connection, hello: state.connection.hello + 1 },
        }));
      });
      await expect(codex.locator("code")).toHaveCount(0);
      expect(await calls(page)).toEqual([{ type: "signInAgent", agent: "codex", away: true }]);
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
      expect(await calls(page)).toEqual([{ type: "signInAgent", agent: "claude", away: true }]);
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

    /** Otto's turn ended `kind`, on the first of `rows`. */
    const notRun = async (
      page: Page,
      rows: EngineAgent[],
      kind: "not-signed-in" | "auth-required",
    ) => {
      await openFixture(page, `scene=not-run-no-account&access=admin&${OTTO_DISK}`);
      await expect(page.getByTestId("turn-error")).toBeVisible();
      await answers(page, { signInAgent: "hold", refreshAccounts: undefined });
      await signedOutRun(page, rows, kind);
      return page.getByTestId("agent-missing");
    };

    test("a turn its agent couldn't run says why, and Sign in opens that row", async ({ page }) => {
      const rows = [row("claude", "not-signed-in"), row("codex", "ready")];
      const card = await notRun(page, rows, "not-signed-in");
      await expect(card).toContainText("Otto can't answer yet");
      await expect(card).toContainText("Claude Code isn't signed in on this Mac.");
      await picture(page, "from-a-chat", size.name);
      await card.getByRole("button", { name: "Sign in" }).click();
      const dialog = page.getByTestId("run-sign-in");
      await expect(dialog.getByRole("heading")).toHaveText("Claude Code");
      await expect(dialog.getByRole("button", { name: "Sign in" })).toBeEnabled();
      expect(await calls(page)).toEqual([{ type: "refreshAccounts", fresh: true }]);
      await picture(page, "check-chat-plan", size.name);
    });

    test("a turn Kiro refused for want of a sign-in has Sign in, which opens its row", async ({
      page,
    }) => {
      const signIn = {
        canSignIn: false,
        signsInBy: "code",
        signInCommand: "kiro-cli login",
      } as const;
      const rows = [row("kiro", "not-signed-in", signIn), row("codex", "ready")];
      const card = await notRun(page, rows, "auth-required");
      await expect(card).toContainText("Kiro isn't signed in on this Mac.");
      await card.getByRole("button", { name: "Sign in" }).click();
      const dialog = page.getByTestId("run-sign-in");
      await expect(dialog.getByRole("heading")).toHaveText("Kiro");
      await expect(dialog.getByRole("button", { name: "Sign in" })).toBeEnabled();
      expect(await calls(page)).toEqual([{ type: "refreshAccounts", fresh: true }]);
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
        .getByRole("button", { name: /^Computers/ })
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
