import { test, type Locator } from "@playwright/test";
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
import { agentRow, agents, answers, calls, firstRun, release, row } from "./first-run-sign-in.ts";

const codex = (installing = false) =>
  row("codex", "not-found", { installCommand: windowsInstallLine("codex"), installing });
const claude = row("claude", "not-found", { installCommand: windowsInstallLine("claude") });

async function fits(card: Locator) {
  const clipped = await card
    .locator(".fr-step, .fr-code, code, button")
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
}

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
        await agents(page, [claude, codex(true)], "this PC");
        await expect(card).toContainText("Installing Codex");
        await expect(card).toContainText("Step 1 of 2");
        await card.getByRole("button", { name: "Show command" }).click();
        await expect(card.locator("code")).toHaveText(windowsInstallLine("codex"));
        await expect(card.getByRole("button", { name: "Set up" })).toBeDisabled();
        await fits(card);
        await card.evaluate(() => {
          document.documentElement.style.zoom = "1.25";
        });
        await fits(card);
        await card.evaluate(() => {
          document.documentElement.style.removeProperty("zoom");
        });
        await agents(page, [claude, codex()], "this PC");
        await release(page, "installAgent", { result: "failed", reason: "cannot-start" });
        await expect(card).toContainText("If scripts are blocked, use OpenAI");
        await expect(card.locator("code")).toHaveText(windowsInstallLine("codex"));
        await expect(card.getByRole("button", { name: "Check again" })).toBeEnabled();
        await expect(shown).not.toContainText(/this Mac|Terminal|install\.sh|bash|iex/);
        await fits(card);
        expect(await calls(page)).toEqual([{ type: "installAgent", agent: "codex" }]);
        await card.getByRole("button", { name: "Try again" }).click();
        await expect(card).toContainText("Checking Codex");
        await agents(page, [claude, codex(true)], "this PC");
        await expect(card).toContainText("Installing Codex");
        await agents(
          page,
          [claude, row("codex", "not-signed-in", { installCommand: windowsInstallLine("codex") })],
          "this PC",
        );
        await release(page, "installAgent", { result: "installed" });
        await expect(card).toContainText("Step 2 of 2");
        await expect(card.getByRole("button", { name: "Sign in" })).toBeEnabled();
        await expect(card).not.toContainText("Ready");
        await fits(card);
        expect(await calls(page)).toEqual(Array(2).fill({ type: "installAgent", agent: "codex" }));
      });
    });
  }
}

test.describe("F-792: Windows manual recovery and Settings", () => {
  test.use(contextFor(SIZES[0]!));
  test("Check again after a manual setup only refreshes discovery", async ({ page }) => {
    await firstRun(page, [claude, codex()], "this PC");
    const card = agentRow(page, "claude");
    await card.getByRole("button", { name: "Set up" }).click();
    await release(page, "installAgent", { result: "failed", reason: "cannot-start" });
    await expect(card).toContainText("If scripts are blocked, use Anthropic");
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
  test("returning shows progress without making another request", async ({ page }) => {
    await openFixture(page, "scene=main&" + OTTO_DISK + "&access=admin");
    await answers(page, { installAgent: "hold" });
    await agents(page, [claude, codex(true)], "this PC");
    await page.keyboard.press("ControlOrMeta+,");
    const settings = settingsPage(page);
    await settings
      .getByRole("button", { name: /^Machines/ })
      .first()
      .click();
    await settings.locator('[data-machine="here"] .mh-open').click();
    await settings.getByRole("button", { name: "What your bots run on" }).click();
    await expect(agentRow(page, "codex")).toContainText("Installing Codex");
    await expect(page.getByRole("button", { name: "Set up both" })).toHaveCount(0);
    expect(await calls(page)).toEqual([]);
    await page.getByTestId("first-run").getByRole("button", { name: "Done" }).click();
  });
});
