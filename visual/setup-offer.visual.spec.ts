// The offer to ask a bot to set itself up after its first job is set in its Settings (#1743,
// F-627), in the fixture mode: Marlow has no job and a main conversation with history. The offer
// shows under the job and as a line in that conversation, stays through every way of leaving and
// coming back, a reconnect and a restart, and goes for good once asked or declined.
import { test, type Page } from "@playwright/test";
import {
  contextFor,
  expect,
  openFixture,
  paintedFinal,
  settle,
  showList,
  SIZES,
} from "./fixture.ts";

const JOB = "Keeps my reading list and tells me what to read next.";
const MARLOW = "scene=main&bot=marlow&task=agent:marlow:main&panel=closed";
/** Marlow with no job yet, for a person with admin rights. */
const NO_JOB = `${MARLOW}&access=admin&nojob=1`;
/** Marlow as the app finds it after a restart: the job the gateway holds now. */
const withJob = (access: string) => `${MARLOW}&access=${access}&job=${encodeURIComponent(JOB)}`;
const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.name === "phone")!;

const row = (page: Page) => page.getByTestId("bot-job");
const line = (page: Page) => page.getByTestId("setup-line");
const ASK = "Ask Marlow to set up";
const sends = (page: Page) =>
  page.evaluate(
    () =>
      (
        window as unknown as { clawtrateFixture: { sent: { type: string }[] } }
      ).clawtrateFixture.sent.filter((command) => command.type === "sendSetupMessage").length,
  );
const pane = (page: Page) => page.getByTestId("work-panel");

async function openSettings(page: Page) {
  if (!(await pane(page).isVisible())) await page.keyboard.press("ControlOrMeta+\\");
  await page.getByRole("tab", { name: "Settings" }).click();
}

async function closePane(page: Page) {
  if (await pane(page).isVisible()) await page.keyboard.press("ControlOrMeta+\\");
  await expect(pane(page)).toBeHidden();
}

/** The job set for the first time, from the conversation's line, as a person does it. */
async function setFirstJob(page: Page) {
  await page.getByTestId("job-line").getByRole("button", { name: "Set what it's for" }).click();
  const field = page.getByRole("textbox", { name: "What Marlow is for" });
  await expect(field).toBeFocused();
  await field.fill(JOB);
  await field.press("Enter");
  await expect(row(page)).toContainText(JOB);
  // The field closes and the offer shows at once; the press that opened it doesn't open it again.
  await expect(page.getByTestId("bot-job-field")).toHaveCount(0);
}

/** Offered in Settings, then in the conversation, which has history. */
async function offeredInBoth(page: Page) {
  await openSettings(page);
  await expect(row(page).getByRole("button", { name: ASK })).toBeVisible();
  await expect(row(page).getByRole("button", { name: "Not now" })).toBeVisible();
  await closePane(page);
  await expect(line(page)).toContainText("Marlow hasn't been asked to set itself up yet.");
  await expect(line(page).getByRole("button", { name: ASK })).toBeVisible();
  await expect(page.locator('.msg[data-role="user"]').first()).toBeVisible();
}

async function offeredNowhere(page: Page) {
  await expect(line(page)).toHaveCount(0);
  await openSettings(page);
  await expect(row(page)).toContainText(JOB);
  await expect(row(page).getByRole("button", { name: ASK })).toHaveCount(0);
  await expect(row(page).getByRole("button", { name: "Not now" })).toHaveCount(0);
}

async function restart(page: Page, access = "admin") {
  await openFixture(page, withJob(access), "dark");
}

for (const size of [WIDE, PHONE]) {
  test.describe(`the offer to ask a bot to set itself up, ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("F-627: after a first job, the offer stays through each way of leaving and coming back", async ({
      page,
    }) => {
      await openFixture(page, NO_JOB, "dark");
      await setFirstJob(page);
      await offeredInBoth(page);

      // Another tab of the Work pane and back, by mouse, then by keyboard.
      await openSettings(page);
      await page.getByRole("tab", { name: "Files" }).click();
      await page.getByRole("tab", { name: "Settings" }).click();
      await expect(row(page).getByRole("button", { name: ASK })).toBeVisible();
      await page.getByRole("tab", { name: "Settings" }).focus();
      await page.keyboard.press("ArrowLeft");
      await expect(page.getByRole("tab", { name: "Settings" })).toHaveAttribute(
        "aria-selected",
        "false",
      );
      await page.keyboard.press("ArrowRight");
      await expect(row(page).getByRole("button", { name: ASK })).toBeVisible();

      // The pane closed and opened, by keyboard, then by mouse.
      await page.keyboard.press("ControlOrMeta+\\");
      await expect(pane(page)).toBeHidden();
      await page.keyboard.press("ControlOrMeta+\\");
      await page.getByRole("tab", { name: "Settings" }).click();
      await expect(row(page).getByRole("button", { name: ASK })).toBeVisible();
      // On a phone the pane covers the conversation and closes from its own bar.
      await (
        size === PHONE
          ? pane(page).getByRole("button", { name: "Close work panel" })
          : page.getByRole("button", { name: "Hide work panel" })
      ).click();
      await expect(pane(page)).toBeHidden();
      await page.getByRole("button", { name: "Show work panel" }).click();
      await page.getByRole("tab", { name: "Settings" }).click();
      await expect(row(page).getByRole("button", { name: ASK })).toBeVisible();

      // Another bot and back.
      await closePane(page);
      await showList(page);
      await page
        .getByTestId("bot-list")
        .getByRole("button", { name: /^Otto\b/ })
        .click();
      await showList(page);
      await page
        .getByTestId("bot-list")
        .getByRole("button", { name: /^Marlow\b/ })
        .click();
      await offeredInBoth(page);

      // A reconnect while it is offered.
      await page.evaluate(() =>
        (
          window as unknown as {
            clawtrateFixture: {
              setState(change: (state: { connection: object }) => object): void;
            };
          }
        ).clawtrateFixture.setState((state) => ({
          ...state,
          connection: { ...state.connection, connectedAt: Date.now() + 1 },
        })),
      );
      await offeredInBoth(page);

      // The app started again.
      await restart(page);
      await offeredInBoth(page);
      expect(await sends(page)).toBe(0);
    });

    test("F-627: Ask from the conversation's line sends the first message once, there, and the offer is gone", async ({
      page,
    }) => {
      await openFixture(page, NO_JOB, "dark");
      await setFirstJob(page);
      await openSettings(page);
      await expect(row(page).getByRole("button", { name: ASK })).toBeVisible();
      await row(page).scrollIntoViewIfNeeded();
      await settle(page);
      await expect(page).toHaveScreenshot(`setup-offer-settings-dark-${size.name}.png`);
      await closePane(page);
      const mine = page.locator('.msg[data-role="user"]');
      const before = await mine.count();
      expect(before).toBeGreaterThan(0);
      await expect(line(page).getByRole("button", { name: ASK })).toBeVisible();
      await paintedFinal(page);
      await expect(page).toHaveScreenshot(`setup-offer-line-dark-${size.name}.png`);

      await line(page).getByRole("button", { name: ASK }).click();
      await expect(mine).toHaveCount(before + 1);
      await expect(mine.last()).toContainText(`What you're for: ${JOB}`);
      await expect(mine.last()).toContainText("Please set yourself up for this.");
      await expect.poll(() => sends(page)).toBe(1);
      await offeredNowhere(page);
      await restart(page);
      await offeredNowhere(page);
      expect(await sends(page)).toBe(0);
    });

    test("F-627: Not now in Settings takes the offer away from both places, for good", async ({
      page,
    }) => {
      await openFixture(page, NO_JOB, "dark");
      await setFirstJob(page);
      await openSettings(page);
      await row(page).getByRole("button", { name: "Not now" }).click();
      await closePane(page);
      await offeredNowhere(page);
      await restart(page);
      await offeredNowhere(page);
      expect(await sends(page)).toBe(0);
    });

    test("F-627: an ask that couldn't be sent says so, keeps its button and isn't sent again by itself", async ({
      page,
    }) => {
      await openFixture(page, `${NO_JOB}&firstmsg=refused`, "dark");
      await setFirstJob(page);
      await openSettings(page);
      await row(page).getByRole("button", { name: ASK }).click();
      await expect.poll(() => sends(page)).toBe(1);
      await closePane(page);
      const said = "Couldn't send it, so Marlow wasn't asked.";
      // The line is titled by the refusal, and says it once (rule 16).
      await expect(line(page).locator(".name-line-words")).toHaveText(said);
      await expect(line(page)).not.toContainText("hasn't been asked");
      await expect(line(page).getByRole("button", { name: ASK })).toBeEnabled();
      await paintedFinal(page);
      await expect(page).toHaveScreenshot(`setup-offer-refused-line-dark-${size.name}.png`);
      await openSettings(page);
      await expect(row(page)).toContainText(said);
      await row(page).scrollIntoViewIfNeeded();
      await settle(page);
      await expect(page).toHaveScreenshot(`setup-offer-refused-settings-dark-${size.name}.png`);
      await page.waitForTimeout(1000);
      expect(await sends(page)).toBe(1);
      // Asked again by a press, it is tried once more: once.
      await row(page).getByRole("button", { name: ASK }).click();
      await expect.poll(() => sends(page)).toBe(2);
    });

    test("F-627: while the gateway hasn't taken the ask, Ask waits and Not now isn't offered, in both places", async ({
      page,
    }) => {
      await openFixture(page, `${NO_JOB}&firstmsg=waits`, "dark");
      await setFirstJob(page);
      await closePane(page);
      await line(page).getByRole("button", { name: ASK }).click();
      await expect.poll(() => sends(page)).toBe(1);
      await expect(line(page).getByRole("button", { name: ASK })).toBeDisabled();
      await expect(line(page).getByRole("button", { name: "Not now" })).toHaveCount(0);
      await paintedFinal(page);
      await expect(page).toHaveScreenshot(`setup-offer-waiting-line-dark-${size.name}.png`);
      await openSettings(page);
      await expect(row(page).getByRole("button", { name: ASK })).toBeDisabled();
      await expect(row(page).getByRole("button", { name: "Not now" })).toHaveCount(0);
      await row(page).scrollIntoViewIfNeeded();
      await settle(page);
      await expect(page).toHaveScreenshot(`setup-offer-waiting-settings-dark-${size.name}.png`);
      expect(await sends(page)).toBe(1);
    });

    test("F-627: without write access the offer has no Ask, only Not now", async ({ page }) => {
      await openFixture(page, NO_JOB, "dark");
      await setFirstJob(page);
      await restart(page, "read");
      await expect(line(page)).toContainText("Marlow hasn't been asked to set itself up yet.");
      await expect(line(page).getByRole("button", { name: ASK })).toHaveCount(0);
      await expect(line(page).getByRole("button", { name: "Not now" })).toBeVisible();
    });
  });
}
