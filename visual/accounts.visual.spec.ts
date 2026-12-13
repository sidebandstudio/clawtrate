// Provider accounts (docs/design/bots.md) against approved baselines, in light
// and dark at 1440, 1100 and 800 px and at phone width: New bot's first step and
// Settings → Accounts. New bot's Account step on the engine is
// new-bot-engine.visual.spec.ts's. The fixture's accounts are made up
// (apps/desktop/src/fixture/accounts.ts).
import { test, type Page } from "@playwright/test";
import { onEngine } from "./bots-helpers.ts";
import {
  contextFor,
  expect,
  openFixture,
  picture,
  OTTO_DISK,
  settle,
  SIZES,
  THEMES,
} from "./fixture.ts";

type Scene = { name: string; query: string; ready: (page: Page) => Promise<void> };

const ADMIN = `scene=main&${OTTO_DISK}&access=admin`;

/** Settings, on Accounts. */
async function accounts(page: Page) {
  await page.keyboard.press("ControlOrMeta+,");
  const settings = page.getByRole("dialog", { name: "Settings" });
  await settings.getByRole("button", { name: "Accounts", exact: true }).click();
  await expect(settings.getByRole("heading", { name: "Accounts", level: 3 })).toBeVisible();
}

/** The whole scrolled section in the picture: the view grows by what it holds past its height. */
async function wholeSection(page: Page) {
  const extra = await page
    .getByRole("dialog", { name: "Settings" })
    .locator(".b-section-body")
    .evaluate((body) => body.scrollHeight - body.clientHeight);
  const view = page.viewportSize()!;
  if (extra > 0) await page.setViewportSize({ width: view.width, height: view.height + extra });
}

const SCENES: Scene[] = [
  // New bot
  {
    name: "newbot-look",
    query: ADMIN,
    ready: async (page) => {
      await page.keyboard.press("ControlOrMeta+n");
      await expect(page.getByRole("textbox", { name: "Name" })).toBeFocused();
    },
  },
  // Settings → Accounts
  { name: "settings-accounts", query: ADMIN, ready: accounts },
  { name: "settings-accounts-unlabelled", query: `${ADMIN}&labels=none`, ready: accounts },
  { name: "settings-accounts-read", query: `scene=main&${OTTO_DISK}&access=read`, ready: accounts },
  { name: "settings-accounts-empty", query: `${ADMIN}&accounts=none`, ready: accounts },
  // Marlow's and Pip's reads failed while the others answered: the note says whose (#1292).
  {
    name: "settings-accounts-partial",
    query: `${ADMIN}&accounts=partial`,
    ready: async (page) => {
      await accounts(page);
      await expect(page.getByTestId("accounts-partial")).toBeVisible();
    },
  },
  // No account read at all: the heading's words alone, never the gateway's sentence (#1292).
  {
    name: "settings-accounts-failed",
    query: `${ADMIN}&accounts=error`,
    ready: async (page) => {
      await accounts(page);
      // One line with Try again; Connect an account stays below it.
      const settings = page.getByRole("dialog", { name: "Settings" });
      await expect(settings.getByTestId("accounts-failed")).toBeVisible();
      await expect(settings.getByRole("button", { name: "Connect an account" })).toBeVisible();
    },
  },
  {
    name: "settings-account-page",
    query: ADMIN,
    ready: async (page) => {
      await accounts(page);
      await page.getByRole("button", { name: /^OpenAI · Work, / }).click();
      await expect(page.getByTestId("account-facts")).toBeVisible();
    },
  },
  {
    name: "settings-account-kept",
    query: ADMIN,
    ready: async (page) => {
      await accounts(page);
      await page.getByRole("button", { name: /^Anthropic · Pip's key, / }).click();
      await expect(page.getByTestId("account-facts")).toBeVisible();
    },
  },
  {
    name: "settings-disconnect",
    query: ADMIN,
    ready: async (page) => {
      await accounts(page);
      await page.getByRole("button", { name: /^OpenAI · Work, / }).click();
      await page.getByRole("button", { name: "Disconnect…" }).click();
      await expect(page.getByRole("alertdialog")).toBeVisible();
    },
  },
  // A bot's settings
  // The lock's own page, in each state it has.
  // OpenClaw 2026.10.10 on changes a bot's account order only while the gateway is stopped.
  // Below admin the unlock and the clear stay the gateway's steps; with admin they are buttons.
  // Unlock with a button (F-592): its confirmation, and the page after the gateway's read.
];

for (const size of SIZES) {
  for (const theme of THEMES) {
    test.describe(`${size.name} ${theme}`, () => {
      test.use(contextFor(size, theme));
      for (const scene of SCENES) {
        test(`accounts: ${scene.name}`, async ({ page }) => {
          await openFixture(page, scene.query, theme);
          await scene.ready(page);
          await settle(page);
          await picture(page, `${scene.name}-${theme}-${size.name}.png`);
        });
      }
      // At phone width, Settings › Accounts whole: it runs past the phone's height.
      if (size.phone)
        test("accounts: settings-accounts, the whole section", async ({ page }) => {
          await openFixture(page, ADMIN, theme);
          await accounts(page);
          await wholeSection(page);
          await picture(page, `settings-accounts-whole-${theme}-${size.name}.png`);
        });
    });
  }
}

test.describe("1440 dark", () => {
  test.use(contextFor(SIZES[0]!, "dark"));
  test("F-052: a slow create says it is creating and a refused one says why, keeping what was typed", async ({
    page,
  }) => {
    for (const [create, said] of [
      ["slow", null],
      ["failed", "Couldn't create Viral. Could not create the bot."],
    ] as const) {
      await openFixture(page, `${ADMIN}&create=${create}`, "dark");
      await onEngine(page);
      await page.keyboard.press("ControlOrMeta+n");
      const dialog = page.getByTestId("new-bot");
      await dialog.getByRole("textbox", { name: "Name" }).fill("Viral");
      await dialog
        .getByRole("textbox", { name: "What is it for?" })
        .fill("Keeps my notes in order.");
      await dialog.getByRole("button", { name: "Next" }).click();
      await dialog.getByRole("radio", { name: /^Your ChatGPT plan/ }).click();
      await dialog.getByTestId("create").click();
      if (said === null) {
        await expect(dialog.getByTestId("create")).toHaveText("Creating…");
        await expect(dialog.getByTestId("create")).toBeDisabled();
      } else await expect(dialog.getByTestId("create-not-sent")).toHaveText(said);
      await expect(dialog).toBeVisible();
      await dialog.getByRole("button", { name: "Back to the picture" }).click();
      await expect(dialog.getByRole("textbox", { name: "Name" })).toHaveValue("Viral");
      await expect(dialog.getByRole("textbox", { name: "What is it for?" })).toHaveValue(
        "Keeps my notes in order.",
      );
    }
  });

  test("accounts: found on the gateway, after the accounts it holds", async ({ page }) => {
    await openFixture(page, `${ADMIN}&found=1`, "dark");
    // Settings on another section never asks the gateway's finder; Accounts does.
    const finds = () =>
      page.evaluate(
        () =>
          (
            window as unknown as { clawtrateFixture: { sent: { type: string }[] } }
          ).clawtrateFixture.sent.filter((command) => command.type === "findAccounts").length,
      );
    // Settings opens on Accounts the first time; then on the Gateway, the section shown last.
    await accounts(page);
    const settings = page.getByRole("dialog", { name: "Settings" });
    await settings.getByRole("button", { name: "Gateway", exact: true }).click();
    await page.keyboard.press("Escape");
    const before = await finds();
    await page.keyboard.press("ControlOrMeta+,");
    await expect(page.getByRole("heading", { name: "Gateway", level: 3 })).toBeVisible();
    expect(await finds()).toBe(before);
    await page.keyboard.press("Escape");
    await accounts(page);
    expect(await finds()).toBeGreaterThan(before);
    const found = page.getByTestId("found");
    await expect(found.locator("[data-found]")).toHaveCount(2);
    await found.scrollIntoViewIfNeeded();
    await settle(page);
    await picture(page, "settings-accounts-found-dark-1440.png");
  });
});
