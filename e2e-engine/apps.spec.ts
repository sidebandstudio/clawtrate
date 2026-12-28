import { expect, test } from "@playwright/test";
import { pickFrom } from "../e2e/pick-from.ts";
import { openTask } from "./handed.ts";
import { startScriptEngine } from "./script-engine.ts";
import { seedBot, seedCommand, seedTask } from "./seed.ts";

test("#6634: a saved app shares entries with its chat and keeps them through a redesign, Undo and an engine restart", async ({
  page,
}) => {
  const engine = await startScriptEngine();
  try {
    const { url } = engine;
    const bot = await seedBot(url, "Pip", "full");
    const other = await seedBot(url, "June");
    await seedTask(url, bot, "Exercises");
    await openTask(page, url, "Pip", "Exercises");
    const field = page.getByTestId("composer-input");
    const send = async (text: string) => {
      await field.fill(text);
      await field.press("Enter");
    };
    await send("Make a workout tracker");
    const card = page.getByTestId("app-card");
    await card.getByRole("button", { name: "Save to Apps" }).click();
    const entry = "Remove Squat 60 kg × 5";
    await card.frameLocator("iframe").getByRole("button", { name: "Log set" }).click();
    const inChat = card.frameLocator("iframe").getByRole("button", { name: entry });
    await expect(inChat).toBeVisible();
    await card.getByRole("button", { name: "Open in Apps" }).click();
    const view = page.getByTestId("apps-view");
    const inside = view.frameLocator("iframe");
    const logged = inside.getByRole("button", { name: entry });
    await expect(logged).toBeVisible();
    await view.getByTestId("app-edit").click();
    await expect(page.getByRole("button", { name: "Remove Workouts" })).toBeVisible();
    await expect(card).toHaveText("Workouts", { useInnerText: true });
    await send("Call it Add set");
    const tag = page
      .getByTestId("transcript")
      .getByRole("button", { name: "Workouts", exact: true });
    await expect(tag).toBeVisible();
    await expect(view.getByText("New design ready")).toBeVisible({ timeout: 15000 });
    await expect(inside.getByRole("button", { name: "Log set" })).toBeVisible();
    await view.getByRole("button", { name: "Use it" }).click();
    await expect(inside.getByRole("button", { name: "Add set" })).toBeVisible();
    await expect(logged).toBeVisible();
    await view.getByRole("button", { name: "Back to apps" }).click();
    await view.getByRole("button", { name: "Back to conversation" }).click();
    await expect(view).toHaveCount(0);
    await expect(inChat).toBeVisible();
    await tag.click();
    await expect(logged).toBeVisible();
    const more = async (name: string, item: string) => {
      await view.getByRole("button", { name: `More for ${name}` }).click();
      await page.getByRole("menuitem", { name: item }).click();
    };
    await more("Workouts", "Rename…");
    const look = page.getByTestId("app-look");
    await look.getByLabel("Name", { exact: true }).fill("Training");
    await look.getByRole("button", { name: "Save" }).click();
    await expect(view.getByRole("heading", { name: "Training" })).toBeVisible();
    const pin = view.getByRole("button", { name: "Pin", exact: true });
    await pin.click();
    await expect(pin).toHaveAttribute("aria-pressed", "true");
    await more("Training", "Who can use it…");
    const access = page.getByTestId("app-access");
    const june = access.getByRole("button", { name: /^June/ });
    await expect(june).toContainText("Off");
    await seedCommand(url, (stamp, state) => ({
      type: "setAppAccess",
      appId: state.apps![0]!.id,
      botId: other,
      level: "change",
      stamp,
    }));
    await expect(june).toContainText("Can change");
    await pickFrom(june, "Can read");
    await expect(june).toContainText("Can read");
    await access.getByRole("button", { name: "Close" }).click();
    await more("Training", "Delete…");
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("1 record");
    await dialog.getByRole("button", { name: "Delete" }).click();
    await view.getByRole("button", { name: "Undo" }).click();
    await page.getByRole("button", { name: "Training", exact: true }).click();
    await expect(logged).toBeVisible();

    await engine.drop();
    await expect(view.getByText("Not connected")).toBeVisible();
    await inside.getByLabel("Reps", { exact: true }).fill("3");
    await inside.getByRole("button", { name: "Add set" }).click();
    const waiting = view.getByRole("group", { name: "1 entry waiting" });
    await expect(waiting).toContainText("Saves when you’re back online");
    await expect(waiting.getByRole("button")).toHaveText("Discard");
    await engine.back();
    await expect(waiting).toHaveCount(0);
    await expect(inside.getByRole("button", { name: "Remove Squat 60 kg × 3" })).toBeVisible();
    await expect(pin).toHaveAttribute("aria-pressed", "true", { timeout: 30000 });
    await expect(logged).toBeVisible();
    await more("Training", "Who can use it…");
    await expect(june).toContainText("Can read");
    await access.getByRole("button", { name: "Close" }).click();
    await view.getByTestId("app-edit").click();
    await field.fill("Add a timer");
    await seedCommand(url, (stamp, state) => ({
      type: "removeApp",
      appId: state.apps![0]!.id,
      stamp,
    }));
    await field.press("Enter");
    await expect(page.getByText("That app is no longer available.", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Remove app", exact: true }).click();
    await expect(field).toHaveValue("Add a timer");
  } finally {
    await engine.stop();
  }
});
