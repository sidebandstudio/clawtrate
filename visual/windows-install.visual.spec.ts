import { test, type Locator, type Page } from "@playwright/test";
import { windowsInstallLine } from "../packages/engine/src/agents/installers.ts";
import {
  contextFor,
  expect,
  openFixture,
  OTTO_DISK,
  settingsPage,
  SIZES,
  THEMES,
} from "./fixture.ts";
import {
  agentRow,
  agents,
  answers,
  calls,
  drop,
  loseAnswer,
  firstRun,
  release,
  row,
  welcome,
} from "./first-run-sign-in.ts";

const codex = (state: "not-found" | "not-signed-in" = "not-found", installing = false) =>
  row("codex", state, { installCommand: windowsInstallLine("codex"), installing });
const claude = row("claude", "not-found", { installCommand: windowsInstallLine("claude") });

async function fits(card: Locator) {
  const clipped = await card
    .locator(".fr-step, .fr-code, .fr-links a, code, button")
    .evaluateAll((elements) =>
      elements
        .filter(
          (el) =>
            el.scrollWidth > el.clientWidth + 1 ||
            el.getBoundingClientRect().right > innerWidth + 1,
        )
        .map((el) => el.tagName),
    );
  expect(clipped).toEqual([]);
  // Each control can be scrolled to and pressed, with nothing such as the page's footer over it.
  for (const control of await card.locator("button:enabled, a[href]").all())
    await control.click({ trial: true });
}

/** At 125% page zoom too, nothing in the card is cut off or out of reach. */
async function fitsZoomed(card: Locator) {
  await fits(card);
  await card.evaluate(() => {
    document.documentElement.style.zoom = "1.25";
  });
  await fits(card);
  await card.evaluate(() => {
    document.documentElement.style.removeProperty("zoom");
  });
}

/** Nothing on the page tells a person to change or get around a PowerShell policy. */
const NO_POLICY_ADVICE = /Bypass|ExecutionPolicy|Unblock-File|Unrestricted|Set-ExecutionPolicy/;

for (const size of SIZES.filter((size) => size.name === "1440" || size.name === "phone")) {
  for (const theme of THEMES) {
    test.describe("F-792: Windows setup at " + size.name + " in " + theme, () => {
      test.use(contextFor(size, theme));

      test("a refused installer, a new press and detection before sign-in", async ({ page }) => {
        const shown = await firstRun(page, [claude, codex()], "this PC", true, theme);
        const card = agentRow(page, "codex");
        await expect(card).toContainText("Not on this PC");
        await card.getByRole("button", { name: "Set up" }).click();
        await expect(card).toContainText("Checking Codex");
        await agents(page, [claude, codex("not-found", true)], "this PC");
        await expect(card).toContainText("Installing Codex");
        await expect(card).toContainText("Step 1 of 2");
        await card.getByRole("button", { name: "Show command" }).click();
        await expect(card.locator("code")).toHaveText(windowsInstallLine("codex"));
        await expect(card.getByRole("button", { name: "Set up" })).toBeDisabled();
        await fitsZoomed(card);
        // A look finds the program while the installer still runs: no sign-in until it's checked.
        await agents(page, [claude, codex("not-signed-in", true)], "this PC");
        await expect(card).toContainText("Installing Codex");
        await expect(card.getByRole("button", { name: "Sign in" })).toHaveCount(0);
        await expect(card).not.toContainText("Ready");
        await agents(page, [claude, codex()], "this PC");
        await release(page, "installAgent", { result: "failed", reason: "cannot-start" });
        // Setting it up by hand: the file, the line to run and the publisher's help, apart.
        await expect(card).toContainText("The installer couldn't be started.");
        await expect(card).toContainText("If PowerShell won't run it, follow OpenAI's Windows");
        await expect(
          card.getByRole("link", { name: "Download OpenAI's install.ps1" }),
        ).toHaveAttribute("href", "https://chatgpt.com/codex/install.ps1");
        await expect(
          card.getByRole("link", { name: "OpenAI's Windows instructions" }),
        ).toHaveAttribute("href", "https://developers.openai.com/codex/cli");
        await expect(card.locator("code")).toHaveText(
          "$env:CODEX_NON_INTERACTIVE='1'; & .\\install.ps1",
        );
        await expect(card.getByRole("button", { name: "Copy" })).toBeEnabled();
        await expect(card.getByRole("button", { name: "Try again" })).toBeEnabled();
        await expect(card.getByRole("button", { name: "Check again" })).toBeEnabled();
        await expect(shown).not.toContainText(/this Mac|Terminal|install\.sh|bash|iex/);
        await expect(shown).not.toContainText(NO_POLICY_ADVICE);
        await fitsZoomed(card);
        expect(await calls(page)).toEqual([{ type: "installAgent", agent: "codex" }]);
        await card.getByRole("button", { name: "Try again" }).click();
        await expect(card).toContainText("Checking Codex");
        await agents(page, [claude, codex("not-found", true)], "this PC");
        await expect(card).toContainText("Installing Codex");
        await agents(page, [claude, codex("not-signed-in")], "this PC");
        // The answer, not a look, says the install was checked.
        await expect(card).toContainText("Installing Codex");
        await release(page, "installAgent", { result: "installed" });
        await expect(card).toContainText("Step 2 of 2");
        await expect(card.getByRole("button", { name: "Sign in" })).toBeEnabled();
        await expect(card).not.toContainText("Ready");
        await fits(card);
        expect(await calls(page)).toEqual(Array(2).fill({ type: "installAgent", agent: "codex" }));
      });

      test("a policy refusal offers each publisher's instructions and no way around the policy", async ({
        page,
      }) => {
        const shown = await firstRun(page, [claude, codex()], "this PC", true, theme);
        for (const [agent, name, maker, help] of [
          ["codex", "Codex", "OpenAI", "https://developers.openai.com/codex/cli"],
          [
            "claude",
            "Claude Code",
            "Anthropic",
            "https://code.claude.com/docs/en/setup#install-on-native-windows",
          ],
        ] as const) {
          const card = agentRow(page, agent);
          await card.getByRole("button", { name: "Set up" }).click();
          await release(page, "installAgent", { result: "failed", reason: "blocked-by-policy" });
          await expect(card).toContainText(`${name} didn't finish installing.`);
          await expect(card).toContainText(
            "The PowerShell policy on this PC didn't let the installer run. Clawtrate doesn't change that setting. Follow " +
              `${maker}'s Windows instructions to install ${name}, then press Check again.`,
          );
          await expect(
            card.getByRole("link", { name: `${maker}'s Windows instructions` }),
          ).toHaveAttribute("href", help);
          // The refused file isn't offered again, nor the line that runs it.
          await expect(card.getByRole("link", { name: /install\.ps1/ })).toHaveCount(0);
          await expect(card.locator("code")).toHaveCount(0);
          await expect(card.getByRole("button", { name: "Check again" })).toHaveAttribute(
            "data-variant",
            "primary",
          );
          await expect(card.getByRole("button", { name: "Try again" })).not.toHaveAttribute(
            "data-variant",
          );
          await expect(shown).not.toContainText(NO_POLICY_ADVICE);
          await fitsZoomed(card);
          await card.getByRole("button", { name: "Check again" }).click();
          await agents(page, [claude, codex()], "this PC");
          await expect(card).toContainText("The PowerShell policy on this PC");
          await expect(
            card.getByRole("link", { name: `${maker}'s Windows instructions` }),
          ).toHaveAttribute("href", help);
          await expect(card.getByRole("button", { name: "Check again" })).toHaveAttribute(
            "data-variant",
            "primary",
          );
          await expect(card.locator("code")).toHaveCount(0);
        }
        // Check again after following those instructions looks again and installs nothing.
        await agentRow(page, "claude").getByRole("button", { name: "Check again" }).click();
        await agents(
          page,
          [
            row("claude", "not-signed-in", { installCommand: windowsInstallLine("claude") }),
            codex(),
          ],
          "this PC",
        );
        await expect(
          agentRow(page, "claude").getByRole("button", { name: "Sign in" }),
        ).toBeEnabled();
        expect(await calls(page)).toEqual([
          { type: "installAgent", agent: "codex" },
          expect.objectContaining({ type: "refreshAccounts", again: "codex" }),
          { type: "installAgent", agent: "claude" },
          expect.objectContaining({ type: "refreshAccounts", again: "claude" }),
          expect.objectContaining({ type: "refreshAccounts", again: "claude" }),
        ]);
      });

      test("a dropped Check again keeps a lost answer until a fresh detection", async ({
        page,
      }) => {
        const computer = "Work PC";
        await firstRun(page, [claude, codex()], computer, true, theme);
        await answers(page, { installAgent: "hold", refreshAccounts: "hold", signInAgent: "hold" });
        const card = agentRow(page, "codex");
        const check = card.getByRole("button", { name: "Check again" });
        await card.getByRole("button", { name: "Set up" }).click();
        await loseAnswer(page, "installAgent");
        await check.click();
        await drop(page);
        await loseAnswer(page, "refreshAccounts");
        await welcome(page, ["read", "operate", "manage"], computer);
        await agents(page, [claude, codex()], computer);
        await expect(card).toContainText("Set up's answer didn't arrive");
        await expect(check).toHaveAttribute("data-variant", "primary");
        await expect(card.getByRole("button", { name: "Set up" })).toBeDisabled();
        await agents(page, [claude, { ...codex("not-signed-in"), lookedAt: 1 }], computer);
        await expect(card.getByRole("button", { name: "Sign in" })).toHaveCount(0);
        await check.click();
        await agents(
          page,
          [claude, { ...codex("not-signed-in"), lookedAt: 2, checkFailed: "failed" }],
          computer,
        );
        await release(page, "refreshAccounts", undefined);
        await expect(card).toContainText("Set up's answer didn't arrive");
        await check.click();
        await release(page, "refreshAccounts", undefined);
        // The refreshed row may follow the answer to Check again.
        await expect(card).toContainText("Set up's answer didn't arrive");
        await agents(page, [claude, { ...codex("not-signed-in"), lookedAt: 3 }], computer);
        await expect(card.getByRole("button", { name: "Sign in" })).toBeEnabled();
        expect(await calls(page)).toEqual([
          { type: "installAgent", agent: "codex" },
          expect.objectContaining({ type: "refreshAccounts", again: "codex" }),
          expect.objectContaining({ type: "refreshAccounts", again: "codex" }),
          expect.objectContaining({ type: "refreshAccounts", again: "codex" }),
        ]);
      });

      test("a lost answer stays unknown until the engine shows progress, and is never sent again", async ({
        page,
      }) => {
        await firstRun(page, [claude, codex()], "this PC", true, theme);
        const card = agentRow(page, "codex");
        await card.getByRole("button", { name: "Set up" }).click();
        await expect(card).toContainText("Checking Codex");
        await loseAnswer(page, "installAgent");
        await expect(card).toContainText("Set up's answer didn't arrive");
        await expect(card).not.toContainText("couldn't be started");
        await expect(card.getByRole("button", { name: "Try again" })).toHaveCount(0);
        await expect(card.getByRole("button", { name: "Set up" })).toBeDisabled();
        await expect(card.getByRole("button", { name: "Check again" })).toBeEnabled();
        await fitsZoomed(card);
        // A look meanwhile says nothing of the install: still unknown.
        await agents(page, [claude, codex("not-signed-in")], "this PC");
        await expect(card).toContainText("Set up's answer didn't arrive");
        await expect(card.getByRole("button", { name: "Sign in" })).toHaveCount(0);
        // The engine's record shows the installer running, then done and checked.
        await agents(page, [claude, codex("not-signed-in", true)], "this PC");
        await expect(card).toContainText("Installing Codex");
        await agents(page, [claude, codex("not-signed-in")], "this PC");
        await expect(card.getByRole("button", { name: "Sign in" })).toBeEnabled();
        expect(await calls(page)).toEqual([{ type: "installAgent", agent: "codex" }]);
      });
    });
  }
}

async function openSettings(page: Page) {
  await page.keyboard.press("ControlOrMeta+,");
  const settings = settingsPage(page);
  await settings
    .getByRole("button", { name: /^Machines/ })
    .first()
    .click();
  await settings.locator('[data-machine="here"] .mh-open').click();
  await settings.getByRole("button", { name: "What your bots run on" }).click();
}

test.describe("F-792: Windows manual recovery and Settings", () => {
  test.use(contextFor(SIZES[0]!));
  test("Check again after a manual setup only refreshes discovery", async ({ page }) => {
    await firstRun(page, [claude, codex()], "this PC");
    const card = agentRow(page, "claude");
    await card.getByRole("button", { name: "Set up" }).click();
    await release(page, "installAgent", { result: "failed", reason: "cannot-start" });
    await expect(card).toContainText("If PowerShell won't run it, follow Anthropic's Windows");
    await expect(
      card.getByRole("link", { name: "Download Anthropic's install.ps1" }),
    ).toHaveAttribute("href", "https://claude.ai/install.ps1");
    await expect(
      card.getByRole("link", { name: "Anthropic's Windows instructions" }),
    ).toHaveAttribute("href", "https://code.claude.com/docs/en/setup#install-on-native-windows");
    await expect(card.locator("code")).toHaveText("& .\\install.ps1");
    await card.getByRole("button", { name: "Check again" }).click();
    await agents(
      page,
      [row("claude", "not-signed-in", { installCommand: windowsInstallLine("claude") }), codex()],
      "this PC",
    );
    await expect(card.getByRole("button", { name: "Sign in" })).toBeEnabled();
    expect(await calls(page)).toEqual([
      { type: "installAgent", agent: "claude" },
      expect.objectContaining({ type: "refreshAccounts", again: "claude" }),
    ]);
  });
  test("an older refresh cannot dismiss a newer refusal in Settings", async ({ page }) => {
    const computer = "Work PC";
    await openFixture(page, "scene=main&" + OTTO_DISK + "&access=admin");
    await answers(page, { installAgent: "hold", refreshAccounts: "hold" });
    await agents(page, [claude, codex()], computer);
    await openSettings(page);
    const card = agentRow(page, "codex");
    await card.getByRole("button", { name: "Set up" }).click();
    await release(page, "installAgent", { result: "failed", reason: "cannot-start" });
    await card.getByRole("button", { name: "Check again" }).click();
    await card.getByRole("button", { name: "Try again" }).click();
    await release(page, "installAgent", { result: "failed", reason: "blocked-by-policy" });
    await release(page, "refreshAccounts", undefined);
    await expect(card).toContainText("The PowerShell policy on Work PC");
    await expect(card.getByRole("link", { name: "OpenAI's Windows instructions" })).toBeVisible();
    await expect(card.getByRole("button", { name: "Check again" })).toHaveAttribute(
      "data-variant",
      "primary",
    );
    await expect(card.locator("code")).toHaveCount(0);
    await fitsZoomed(card);
  });
  test("returning shows progress without making another request", async ({ page }) => {
    await openFixture(page, "scene=main&" + OTTO_DISK + "&access=admin");
    await answers(page, { installAgent: "hold" });
    await agents(page, [claude, codex("not-signed-in", true)], "this PC");
    await openSettings(page);
    const card = agentRow(page, "codex");
    await expect(card).toContainText("Installing Codex");
    await expect(card.getByRole("button", { name: "Sign in" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Set up both" })).toHaveCount(0);
    expect(await calls(page)).toEqual([]);
    await page.getByTestId("first-run").getByRole("button", { name: "Done" }).click();
  });
});
