// One press opens what it names (#1647, F-627, F-480): "Set what it's for" under a bot with no
// job, and "Change model", "Change account" and "Connect an account" under a message the gateway
// couldn't run, each open their part of the bot's Settings, in view and ready to use, from every
// starting state of the Work pane, by mouse and by keyboard: the job's field with the cursor in
// it, the model menu, the Change account page, the Connect page. Where the job can't be changed,
// the line offers no button. The scenes are apps/desktop/src/fixture; every name is made up.
import { test, type Locator, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, SIZES } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.name === "phone")!;

const NO_JOB = "gateway=on&scene=main&access=admin&nojob=1";
const MARLOW = "bot=marlow&task=agent:marlow:main";
const PIP = "bot=pip&task=agent:pip:main";

type Request = {
  name: string;
  scene: string;
  /** The bot whose conversation has the button, opened from another bot's. */
  bot: string;
  /** The task the button is in, when it isn't the bot's main conversation. */
  task?: string;
  at: string;
  button: (page: Page) => Locator;
  /** What a person sees once it opened. */
  opened: (page: Page) => Promise<void>;
};

const REQUESTS: Request[] = [
  {
    name: "Set what it's for",
    scene: NO_JOB,
    bot: "Marlow",
    at: MARLOW,
    button: (page) =>
      page.getByTestId("job-line").getByRole("button", { name: "Set what it's for" }),
    opened: async (page) => {
      const field = page.getByRole("textbox", { name: "What Marlow is for" });
      await expect(field).toBeFocused();
      await expect(field).toBeInViewport();
    },
  },
  {
    name: "Change model",
    scene: "gateway=on&scene=not-run-api-key&access=admin",
    bot: "Otto",
    task: "agent:otto:disk-space",
    at: OTTO_DISK,
    button: (page) => page.getByTestId("turn-error").getByRole("button", { name: "Change model" }),
    opened: async (page) => {
      const menu = page.getByRole("menu");
      await expect(menu).toBeVisible();
      await expect(menu).toBeInViewport();
      await expect(menu.getByRole("menuitemradio").first()).toBeVisible();
    },
  },
  {
    name: "Change account",
    scene: "gateway=on&scene=not-run-api-key&access=admin",
    bot: "Otto",
    task: "agent:otto:disk-space",
    at: OTTO_DISK,
    button: (page) =>
      page.getByTestId("turn-error").getByRole("button", { name: "Change account" }),
    opened: async (page) => {
      const heading = page
        .getByTestId("bot-settings")
        .getByRole("heading", { name: "Change account", level: 3 });
      await expect(heading).toBeVisible();
      await expect(heading).toBeInViewport();
    },
  },
  {
    name: "Connect an account",
    scene: "gateway=on&scene=not-run-no-account&access=admin",
    bot: "Otto",
    task: "agent:otto:disk-space",
    at: OTTO_DISK,
    button: (page) =>
      page.getByTestId("turn-error").getByRole("button", { name: "Connect an account" }),
    opened: async (page) => {
      const heading = page.getByTestId("bot-settings").locator("[data-bs-connect]");
      await expect(heading).toBeVisible();
      await expect(heading).toBeInViewport();
      await expect(heading).toBeFocused();
    },
  },
];

type Start = { name: string; open: (page: Page, request: Request) => Promise<void> };

const START: Start[] = [
  {
    name: "the pane closed",
    open: (page, r) => openFixture(page, `${r.scene}&${r.at}&panel=closed`, "dark"),
  },
  {
    name: "the pane on another tab",
    open: (page, r) => openFixture(page, `${r.scene}&${r.at}&panel=open&tab=files`, "dark"),
  },
  {
    name: "Settings already open",
    open: (page, r) => openFixture(page, `${r.scene}&${r.at}&panel=open&tab=settings`, "dark"),
  },
  {
    name: "the bot's Usage page open",
    open: async (page, r) => {
      await openFixture(page, `${r.scene}&${r.at}&panel=open&tab=settings`, "dark");
      await page.getByTestId("bot-settings").getByTestId("usage-row").click();
      await expect(page.getByTestId("usage-page")).toBeVisible();
    },
  },
  {
    name: "another bot's Settings open",
    open: async (page, r) => {
      await openFixture(page, `${r.scene}&${PIP}&panel=open&tab=settings`, "dark");
      await expect(page.getByTestId("bot-settings")).toContainText("Pip");
      await page
        .getByTestId("bot-list")
        .getByRole("button", { name: new RegExp(`^${r.bot}(,|$)`) })
        .click();
      if (r.task) await page.locator(`[data-testid="task"][data-key="${r.task}"]`).click();
    },
  },
];

const INPUTS = {
  mouse: (button: Locator) => button.click(),
  keyboard: async (button: Locator) => {
    await button.focus();
    await button.press("Enter");
  },
} as const;

test.describe("one press opens what it names, 1440", () => {
  test.use(contextFor(WIDE, "dark"));

  for (const request of REQUESTS)
    for (const start of START)
      for (const [input, press] of Object.entries(INPUTS))
        test(`F-627 F-480: ${request.name}, from ${start.name}, by ${input}`, async ({ page }) => {
          await start.open(page, request);
          const button = request.button(page);
          await expect(button).toBeVisible();
          await press(button);
          await request.opened(page);
        });
});

test.describe("one press opens what it names, phone", () => {
  test.use(contextFor(PHONE, "dark"));

  for (const request of REQUESTS)
    test(`F-627 F-480: ${request.name}, from the pane closed, by touch`, async ({ page }) => {
      await START[0]!.open(page, request);
      await request.button(page).tap();
      await request.opened(page);
    });
});

test.describe("a request while its part is open", () => {
  test.use(contextFor(WIDE, "dark"));

  test("F-627: Set what it's for with the job's field still open focuses it, and presses nothing", async ({
    page,
  }) => {
    await openFixture(page, `${NO_JOB}&${MARLOW}&panel=open&tab=settings`, "dark");
    await page
      .getByTestId("bot-job")
      .getByRole("button", { name: /^What it's for/ })
      .click();
    const field = page.getByRole("textbox", { name: "What Marlow is for" });
    // Saved empty, it stays open with why under it, and leaving it doesn't close it.
    await field.press("Enter");
    await expect(page.getByTestId("bot-job-field").getByRole("alert")).toBeVisible();
    await page.getByTestId("job-line").getByRole("button", { name: "Set what it's for" }).click();
    await expect(field).toBeFocused();
    await expect(page.getByTestId("bot-job-field").getByRole("alert")).toBeVisible();
  });
});

test.describe("where the job can't be changed", () => {
  test.use(contextFor(WIDE, "dark"));

  test("F-627: without admin rights the line says so and offers no button that can't open the field", async ({
    page,
  }) => {
    await openFixture(page, `scene=main&access=write&nojob=1&${MARLOW}&panel=closed`, "dark");
    const line = page.getByTestId("job-line");
    await expect(line).toContainText("Marlow has no job yet.");
    await expect(line.getByRole("button", { name: "Set what it's for" })).toHaveCount(0);
    await expect(line.getByRole("button", { name: "Close" })).toBeVisible();
  });
});
