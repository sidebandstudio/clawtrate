// A bot made with a job (#1444, F-627) in the fixture mode: New bot's field for what the bot is
// for, refused while empty and filled; the new bot's first conversation, which opens with its
// setup message sent; the line when that message wasn't sent; and the job's row in Settings. The
// fixture is made the engine's (visual/bots-helpers.ts).
import { test, type Page } from "@playwright/test";
import { onEngine } from "./bots-helpers.ts";
import {
  contextFor,
  expect,
  openFixture,
  OTTO_DISK,
  paintedFinal,
  settle,
  SIZES,
} from "./fixture.ts";

const ADMIN = `scene=main&${OTTO_DISK}&access=admin`;
const JOB = "Keeps my reading list and tells me what to read next.";
const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.name === "phone")!;

const dialog = (page: Page) => page.getByTestId("new-bot");

/** New bot, named and given its job, on its Account step with an account chosen. */
async function toAccount(page: Page) {
  await page.keyboard.press("ControlOrMeta+n");
  await dialog(page).getByRole("textbox", { name: "Name" }).fill("Wren");
  await dialog(page).getByRole("textbox", { name: "What is it for?" }).fill(JOB);
  await dialog(page).getByRole("button", { name: "Next" }).click();
  await expect(dialog(page).getByRole("heading", { name: "Account", level: 2 })).toBeVisible();
  await dialog(page)
    .getByRole("radio", { name: /^Your ChatGPT plan/ })
    .click();
}

for (const size of [WIDE, PHONE]) {
  test.describe(`a bot made with a job, ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("F-627: New bot asks what the bot is for, and goes on only with an answer", async ({
      page,
    }) => {
      await openFixture(page, ADMIN, "dark");
      await onEngine(page);
      await page.keyboard.press("ControlOrMeta+n");
      const job = dialog(page).getByRole("textbox", { name: "What is it for?" });
      await expect(job).toHaveAttribute(
        "placeholder",
        "For example: keeps my reading list and tells me what to read next",
      );
      await dialog(page).getByRole("textbox", { name: "Name" }).fill("Wren");
      await dialog(page).getByRole("button", { name: "Next" }).click();
      await expect(dialog(page).getByRole("alert")).toHaveText("Say what it's for.");
      await expect(job).toBeFocused();
      await expect(dialog(page).getByRole("heading", { name: "New bot", level: 2 })).toBeVisible();
      await settle(page);
      await expect(page).toHaveScreenshot(`bot-job-needed-dark-${size.name}.png`);
      await job.fill(JOB);
      await expect(dialog(page).getByRole("alert")).toHaveCount(0);
      await settle(page);
      await expect(page).toHaveScreenshot(`bot-job-filled-dark-${size.name}.png`);
    });

    test("F-627: Create and set up opens the first conversation with the setup message sent", async ({
      page,
    }) => {
      await openFixture(page, ADMIN, "dark");
      await onEngine(page);
      await toAccount(page);
      await dialog(page).getByRole("button", { name: "Create and set up" }).click();
      await expect(dialog(page)).toHaveCount(0);
      const mine = page.locator('.msg[data-role="user"]');
      await expect(mine).toHaveCount(1);
      // The job is the bot's own instructions already: the ask doesn't repeat it.
      await expect(mine).toHaveText("Set yourself up for the job you were made for.");
      const sent = await page.evaluate(
        () =>
          (
            window as unknown as { clawtrateFixture: { sent: { type: string }[] } }
          ).clawtrateFixture.sent.filter((command) => command.type === "sendSetupMessage").length,
      );
      expect(sent).toBe(1);
      await paintedFinal(page);
      await expect(page).toHaveScreenshot(`bot-job-first-conversation-dark-${size.name}.png`);
    });

    test("F-627: a first message that couldn't be sent says so, with a button to ask", async ({
      page,
    }) => {
      await openFixture(page, `${ADMIN}&firstmsg=refused`, "dark");
      await onEngine(page);
      await toAccount(page);
      await dialog(page).getByRole("button", { name: "Create and set up" }).click();
      await expect(dialog(page)).toHaveCount(0);
      await expect(
        page.getByRole("heading", { name: "Wren hasn't been asked to set itself up yet." }),
      ).toBeVisible();
      await expect(page.getByRole("button", { name: "Ask Wren to set up" })).toBeVisible();
      await expect(page.locator('.msg[data-role="user"]')).toHaveCount(0);
      await settle(page);
      await expect(page).toHaveScreenshot(`bot-job-not-asked-dark-${size.name}.png`);
    });

    test("F-627: the job shows in the bot's Settings, and changes in place", async ({ page }) => {
      await openFixture(page, `${ADMIN}&job=${encodeURIComponent(JOB)}`, "dark");
      await onEngine(page);
      if (!(await page.getByTestId("work-panel").isVisible()))
        await page.keyboard.press("ControlOrMeta+\\");
      await page.getByRole("tab", { name: "Settings" }).click();
      const row = page.getByTestId("bot-job");
      await expect(row).toContainText("What it's for");
      await expect(row).toContainText(JOB);
      await settle(page);
      await expect(page).toHaveScreenshot(`bot-job-settings-dark-${size.name}.png`);
      await row.getByRole("button", { name: `What it's for: ${JOB}. Change` }).click();
      const field = page.getByRole("textbox", { name: /^What .* is for$/ });
      await field.fill("Plans my week.");
      await field.press("Enter");
      await expect(row).toContainText("Plans my week.");
    });

    test("F-627: a bot with no job: its conversation says so, and its Settings row sets one and asks it", async ({
      page,
    }) => {
      await openFixture(
        page,
        "scene=main&access=admin&nojob=1&bot=marlow&task=agent:marlow:main&panel=closed",
        "dark",
      );
      await onEngine(page);
      const line = page.getByTestId("job-line");
      await expect(line).toContainText("Marlow has no job yet.");
      // Quiet: the composer is there to send from.
      await expect(page.getByTestId("composer-input")).toBeEditable();
      await settle(page);
      await expect(page).toHaveScreenshot(`bot-job-no-job-line-dark-${size.name}.png`);

      // One press and the person can type: the job's field open, with the cursor in it (#1647).
      await line.getByRole("button", { name: "Set what it's for" }).click();
      const row = page.getByTestId("bot-job");
      const field = page.getByRole("textbox", { name: "What Marlow is for" });
      await expect(field).toBeFocused();
      await expect(field).toBeInViewport();
      await settle(page);
      await expect(page).toHaveScreenshot(`bot-job-not-set-dark-${size.name}.png`);

      await field.fill(JOB);
      await field.press("Enter");
      await expect(row).toContainText(JOB);
      // Saving sent nothing; the row offers to ask, and the line is gone.
      const ask = row.getByRole("button", { name: "Ask Marlow to set up" });
      await expect(ask).toBeVisible();
      await expect(line).toHaveCount(0);
      const asks = () =>
        page.evaluate(
          () =>
            (
              window as unknown as { clawtrateFixture: { sent: { type: string }[] } }
            ).clawtrateFixture.sent.filter((command) => command.type === "sendSetupMessage").length,
        );
      expect(await asks()).toBe(0);
      await settle(page);
      await expect(page).toHaveScreenshot(`bot-job-ask-dark-${size.name}.png`);

      await ask.click();
      await expect(page.locator('.msg[data-role="user"]').last()).toContainText(
        `What you're for: ${JOB}`,
      );
      await expect.poll(asks).toBe(1);
      await expect(ask).toHaveCount(0);
    });

    // A first read that fails is asked again (#1996): the line and the row are drawn as they are
    // when it doesn't, so each is held to that picture.
    test("F-627: a job read that fails once still says the bot has no job", async ({ page }) => {
      await openFixture(
        page,
        "scene=main&access=admin&nojob=1&jobfail=1&bot=marlow&task=agent:marlow:main&panel=closed",
        "dark",
      );
      await onEngine(page);
      await expect(page.getByTestId("job-line")).toContainText("Marlow has no job yet.");
      await settle(page);
      await expect(page).toHaveScreenshot(`bot-job-no-job-line-dark-${size.name}.png`);
    });

    test("F-627: a Settings job read that fails once still shows the job, to change", async ({
      page,
    }) => {
      await openFixture(page, `${ADMIN}&job=${encodeURIComponent(JOB)}&jobfail=1`, "dark");
      await onEngine(page);
      if (!(await page.getByTestId("work-panel").isVisible()))
        await page.keyboard.press("ControlOrMeta+\\");
      await page.getByRole("tab", { name: "Settings" }).click();
      const row = page.getByTestId("bot-job");
      await expect(
        row.getByRole("button", { name: `What it's for: ${JOB}. Change` }),
      ).toBeVisible();
      await settle(page);
      await expect(page).toHaveScreenshot(`bot-job-settings-dark-${size.name}.png`);
    });
  });
}
