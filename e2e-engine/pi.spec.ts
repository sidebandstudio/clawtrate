// pi in the app, on an engine of its own (pi-engine.ts) where pi's own adapter runs a stand-in for
// its program, offered there through the development switch as no released build offers it yet.
// Signed in to no provider, its row on the welcome says so and shows pi's own sign-in command, with
// Check again. Signed in, a bot made on it in New bot starts on pi's own model, and its first run
// shows the reply and each of pi's actions as a card, and Usage the tokens and cost pi reported.
// Its settings say that pi decides by itself when it asks, in the place of Ask before
// changes, and name pi in Runs on, Providers and Usage, where one line says it reports no limits.

import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { openBotSettings } from "./bot-settings-page.ts";
import { PI_MODELS, startPiEngine } from "./pi-engine.ts";
import { settingsPage } from "./settings-page.ts";

/** Each run of pi's program the stand-in wrote down: the arguments it was started with. */
const runs = (log: string): string[][] =>
  readFileSync(log, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as { started?: string[] })
    .flatMap((entry) => (entry.started === undefined ? [] : [entry.started]));

/** Turns on Show commands, this device's setting in Advanced: each action is a card of its own. */
async function showCommands(page: Page) {
  await page.keyboard.press("ControlOrMeta+,");
  const settings = settingsPage(page);
  await settings.getByRole("button", { name: "Advanced", exact: true }).click();
  const commands = settings.getByRole("switch", { name: "Show commands" });
  await commands.click();
  await expect(commands).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("Escape");
  await expect(settings).toHaveCount(0);
}

test("#6986: signed in to no provider, pi's row on the welcome shows pi's own sign-in command and Check again", async ({
  page,
}) => {
  const engine = await startPiEngine({ providers: [] });
  try {
    await engine.open(page);
    const row = page.getByTestId("first-run").locator('[data-agent="pi"]');
    await expect(row).toHaveAttribute("data-state", "not-signed-in");
    await expect(row.locator(".fr-name")).toHaveText("pi");
    // Whole as it is copied, with the words of what to do in pi kept outside it.
    await expect(row.locator("code")).toHaveText("pi");
    await expect(row).toContainText("type /login and choose a provider");
    await expect(row.getByRole("button", { name: "Check again" })).toBeVisible();
    // pi's own list of its models said it has none: nothing was signed in or renewed.
    expect(runs(engine.log).some((args) => args.includes("--list-models"))).toBe(true);
    expect(runs(engine.log).some((args) => args[0] === "auth")).toBe(false);
  } finally {
    await engine.close();
  }
});

test("#6986: a bot made on pi starts on pi's own model, shows its reply, its actions and the tokens pi counted, and says pi decides by itself when it asks", async ({
  page,
}) => {
  const engine = await startPiEngine();
  try {
    await engine.open(page);
    const first = page.getByTestId("first-run");
    await expect(first.locator('[data-agent="pi"]')).toHaveAttribute("data-state", "ready");
    await first.getByRole("button", { name: "Set up your first bot" }).click();
    const dialog = page.getByTestId("new-bot");
    await dialog.getByRole("textbox", { name: "Name" }).fill("Pim");
    await dialog
      .getByRole("textbox", { name: "What is it for?" })
      .fill("Keeps the notes in order.");
    const choice = dialog.locator('[data-value="pi:pi"]');
    await choice.click();
    await expect(choice).toContainText("pi");
    await dialog.getByRole("textbox", { name: "First request" }).fill("Please use a tool.");
    await dialog.getByRole("button", { name: "Create and ask" }).click();
    await expect(page.getByTestId("composer-input")).toBeVisible();

    // pi answers after its actions, on its own model, in a session of its own.
    const transcript = page.getByTestId("transcript");
    await expect(transcript.getByText("Done.", { exact: true })).toBeVisible();
    const session = runs(engine.log).find((args) => args.includes("--session-id"));
    expect(session).toBeDefined();
    expect(session!.slice(session!.indexOf("--model"), session!.indexOf("--model") + 2)).toEqual([
      "--model",
      PI_MODELS.own,
    ]);
    expect(session).toContain("--no-approve");

    // Each of its actions is a card of its own, the one that failed marked so.
    await showCommands(page);
    const cards = transcript.locator("details.card.action");
    await expect(cards).toHaveCount(2);
    await expect(transcript.locator('details.card.action[data-status="failed"]')).toHaveCount(1);

    if (!(await page.getByTestId("work-panel").isVisible()))
      await page.keyboard.press("ControlOrMeta+\\");
    await openBotSettings(page);
    const tab = page.getByTestId("bot-settings");
    const runsOn = tab.locator('[data-bs="subscription"]');
    await expect(runsOn).toHaveAccessibleName(/^Runs on, pi\b/);
    // pi can't be held to ask first: a line says so in the setting's place.
    await expect(tab.getByTestId("bot-ask-first")).toHaveCount(0);
    await expect(tab.getByTestId("bot-decides-itself")).toHaveText(
      "Ask before changespi decides this itself.",
    );

    await page.keyboard.press("ControlOrMeta+,");
    const settings = settingsPage(page);
    await settings.getByRole("button", { name: "Providers", exact: true }).click();
    await expect(page.getByTestId("providers")).toContainText("pi");
    await settings.getByRole("button", { name: "Usage", exact: true }).click();
    // The tokens pi counted for the run, and what it said they would cost, which no one is billed.
    await expect(page.getByTestId("usage-figure-total")).toHaveText("Total tokens186");
    await expect(page.getByTestId("usage-figure-cost")).toHaveText("API equivalent$0.75Not a bill");
    const never = page.getByTestId("limit-never");
    await expect(never).toHaveText("pi doesn't report its limits.");
    await expect(page.getByTestId("limits-none")).toHaveCount(0);
  } finally {
    await engine.close();
  }
});
