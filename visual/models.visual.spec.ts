// Settings › OpenClaw › Models (docs/design/gateway-settings.md sections 3 and 4.1): the default model every bot
// uses with the account it runs on, its backups and each bot's model; a change with its line and
// "Put back"; the line when another device changed it since; a change that waits for one press,
// in the words of each OpenClaw version; and the section read-only without admin. Dark first,
// then light for the section and a change, at the widest desktop size and at phone width.
import { test, type Page } from "@playwright/test";
import type { ClawtrateState } from "../packages/core/src/index.ts";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES } from "./fixture.ts";

type Scene = { name: string; query: string; ready: (page: Page) => Promise<void> };

const ADMIN = `scene=main&${OTTO_DISK}&access=admin`;

/** Settings › Accounts › Default model. */
async function models(page: Page) {
  await page.keyboard.press("ControlOrMeta+,");
  const settings = page.getByRole("dialog", { name: "Settings" });
  await settings.getByRole("button", { name: "Accounts", exact: true }).click();
  // A label step left open comes back first: a label and Done finish it, back to the list.
  const row = settings.getByRole("button", { name: /^Default model/ });
  const label = settings.getByRole("textbox", { name: "Label" });
  await expect(row.or(label).first()).toBeVisible();
  if (await label.isVisible()) {
    await label.fill("Notes");
    await settings.getByRole("button", { name: "Done" }).click();
  }
  await row.click();
  await expect(settings.getByRole("heading", { name: "Default model", level: 3 })).toBeVisible();
  // The page has come to rest: a click during its slide would scroll it anywhere.
  await settings
    .locator(".b-view")
    .evaluate((view) => Promise.all(view.getAnimations().map((each) => each.finished)));
}

/** Models, after choosing another default model: the line with Put back. */
async function changed(page: Page) {
  await models(page);
  await page
    .getByRole("combobox", { name: /Default model/ })
    .selectOption("openai/gpt-5.5@openai:work");
  await expect(page.getByRole("button", { name: /^Put back / })).toBeVisible();
}

/** Models, held, after Save and restart failed before it was sent. */
async function heldFailed(page: Page) {
  await models(page);
  const line = page.getByRole("status").filter({ hasText: "Cancel" });
  await line.getByRole("button", { name: "Save and restart", exact: true }).click();
  await expect(line).toContainText("The connection changed before saving.");
}

const SCENES: Scene[] = [
  { name: "settings-openclaw", query: ADMIN, ready: models },
  { name: "settings-openclaw-changed", query: ADMIN, ready: changed },
  { name: "settings-openclaw-since", query: `${ADMIN}&models=since`, ready: models },
  // OpenClaw 2026.10.6 restarts by itself after a change with reload off.
  { name: "settings-openclaw-held", query: `${ADMIN}&models=held`, ready: models },
  // The same action on the newer gateway also schedules a restart.
  {
    name: "settings-openclaw-held-newer",
    query: `${ADMIN}&models=held&version=2026.11.10`,
    ready: models,
  },
  { name: "settings-openclaw-long-backups", query: `${ADMIN}&models=long`, ready: models },
  // The backups come from a file the config includes: read-only, saying so.
  { name: "settings-openclaw-indirect-backups", query: `${ADMIN}&models=indirect`, ready: models },
  // What a change replaced was too long to keep: the line says why there is no Put back.
  { name: "settings-openclaw-cut", query: `${ADMIN}&models=cut`, ready: models },
  // Save and restart failed before it was sent: why, beside the same two buttons.
  {
    name: "settings-openclaw-held-failed",
    query: `${ADMIN}&models=held&modelsave=fail`,
    ready: heldFailed,
  },
  { name: "settings-openclaw-read", query: `scene=main&${OTTO_DISK}&access=read`, ready: models },
  // A bot whose unapplied model removal has no applied binding yet says it is waiting (#1279).
  { name: "settings-openclaw-waiting", query: `${ADMIN}&lock=waiting`, ready: models },
  // A failed accounts load: the heading's words and Try again, never the gateway's sentence (#1292).
  {
    name: "settings-openclaw-failed",
    query: `${ADMIN}&accounts=error`,
    ready: async (page) => {
      await models(page);
      await expect(page.getByTestId("models-failed")).toBeVisible();
    },
  },
];

/** Light too, for the section and a change: the others differ from dark only in colour. */
const LIGHT = new Set(["settings-openclaw", "settings-openclaw-changed"]);

for (const size of SIZES.filter((each) => each.name === "1440" || each.phone)) {
  for (const theme of ["dark", "light"] as const) {
    test.describe(`${size.name} ${theme}`, () => {
      test.use(contextFor(size, theme));
      for (const scene of SCENES.filter((each) => theme === "dark" || LIGHT.has(each.name))) {
        test(`models: ${scene.name}`, async ({ page }) => {
          await openFixture(page, scene.query, theme);
          await scene.ready(page);
          await settle(page);
          await expect(page).toHaveScreenshot(`${scene.name}-${theme}-${size.name}.png`);
        });
      }
    });
  }
}

test.describe("Settings › Models at phone width", () => {
  test.use(
    contextFor(
      SIZES.find((each) => each.phone)!,
      "dark",
    ),
  );

  test("an included file's long name wraps inside its card, no wider than the screen", async ({
    page,
  }) => {
    await openFixture(page, `${ADMIN}&models=indirectlong`, "dark");
    await models(page);
    await page.getByRole("button", { name: "About where these backups come from" }).click();
    const card = page.locator("#models-backups-from");
    await expect(card).toBeVisible();
    await expect(card).toContainText(`Included file: ${"b".repeat(74)}.json5`);
    const width = await card.evaluate((element) => element.getBoundingClientRect().width);
    const screen = await page.evaluate(() => document.documentElement.clientWidth);
    expect(width).toBeLessThanOrEqual(screen);
  });
});

test.describe("Settings › Models in the fixture", () => {
  test.use(contextFor(SIZES[0]!, "dark"));

  test("a change sends one command with the screen's stamp, and Put back the next", async ({
    page,
  }) => {
    await openFixture(page, ADMIN);
    await changed(page);
    await expect(page.getByText("Default model is now ", { exact: false })).toBeVisible();
    await page.getByRole("button", { name: /^Put back / }).click();
    const sent = await page.evaluate(() =>
      (
        window as unknown as { clawtrateFixture: { sent: Array<Record<string, unknown>> } }
      ).clawtrateFixture.sent.filter((each) => String(each.type).includes("ModelDefaults")),
    );
    expect(sent.map((each) => each.type)).toEqual(["setModelDefaults", "putBackModelDefaults"]);
    expect(sent[0]).toMatchObject({
      values: { primary: "openai/gpt-5.5@openai:work" },
      restart: false,
      stamp: { gatewayId: expect.any(String) },
    });
    expect(sent[1]).toMatchObject({ changeId: expect.any(String), restart: false });
  });

  test("a change refused before it is sent says why, in its line", async ({ page }) => {
    await openFixture(page, `${ADMIN}&models=refused`);
    await models(page);
    await page
      .getByRole("combobox", { name: /Default model/ })
      .selectOption("openai/gpt-5.5@openai:work");
    await expect(page.getByRole("status").filter({ hasText: "nothing was sent" })).toHaveText(
      "This change was made for another gateway, so nothing was sent.",
    );
    await expect(page.getByRole("button", { name: /^Put back / })).toHaveCount(0);
  });

  test("after Save and restart is pressed, Cancel waits for OpenClaw's answer", async ({
    page,
  }) => {
    await openFixture(page, `${ADMIN}&models=held&modelsave=hold`);
    await models(page);
    const line = page.getByRole("status").filter({ hasText: "Cancel" });
    const cancel = line.getByRole("button", { name: "Cancel", exact: true });
    await expect(cancel).toBeEnabled();
    await line.getByRole("button", { name: "Save and restart", exact: true }).click();
    await expect(cancel).toBeDisabled();
    await expect(
      line.getByRole("button", { name: "Save and restart", exact: true }),
    ).toBeDisabled();
  });

  test("while the gateway is still naming itself, Cancel waits with Save and restart", async ({
    page,
  }) => {
    await openFixture(page, `${ADMIN}&models=held`);
    await models(page);
    // The screen's read and the connection don't know the gateway's identity yet: the press
    // waits for it before anything is sent.
    await page.evaluate(() =>
      (
        window as unknown as {
          clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
        }
      ).clawtrateFixture.setState((state) => ({
        ...state,
        connection: { ...state.connection, gatewayId: null },
        accounts: {
          ...state.accounts,
          readOn: {
            gatewayId: null,
            target: state.connection.target,
            connectedAt: state.connection.connectedAt,
          },
        },
      })),
    );
    const line = page.getByRole("status").filter({ hasText: "Cancel" });
    await line.getByRole("button", { name: "Save and restart", exact: true }).click();
    await expect(line.getByRole("button", { name: "Cancel", exact: true })).toBeDisabled();
  });

  test("Save and restart that fails before it is sent keeps both buttons, with why", async ({
    page,
  }) => {
    await openFixture(page, `${ADMIN}&models=held&modelsave=fail`);
    await models(page);
    const line = page.getByRole("status").filter({ hasText: "Cancel" });
    await line.getByRole("button", { name: "Save and restart", exact: true }).click();
    await expect(line).toContainText("The connection changed before saving.");
    await expect(line.getByRole("button", { name: "Save and restart", exact: true })).toBeEnabled();
    await expect(line.getByRole("button", { name: "Cancel", exact: true })).toBeEnabled();
  });

  test("an account added while it runs is offered for the default model, as the host's next read does", async ({
    page,
  }) => {
    await openFixture(page, ADMIN);
    await page.keyboard.press("ControlOrMeta+n");
    await page.getByRole("textbox", { name: "What is it for?" }).fill("Keeps my notes in order.");
    await page.getByRole("button", { name: "Next" }).click();
    await page.getByRole("button", { name: "Connect another account" }).click();
    const newBot = page.getByTestId("new-bot");
    await newBot.getByText("Use an API key instead").click();
    await newBot.getByRole("combobox", { name: "Provider" }).selectOption("openai");
    await page.getByTestId("api-key").fill("made-up-key-for-a-check");
    await newBot.getByRole("button", { name: "Save key" }).click();
    await expect
      .poll(() =>
        page.evaluate(() =>
          (
            window as unknown as { clawtrateFixture: { sent: Array<{ type: string }> } }
          ).clawtrateFixture.sent.some((each) => each.type === "saveApiKey"),
        ),
      )
      .toBe(true);
    await page.keyboard.press("Escape");
    await expect(newBot).toHaveCount(0);
    await models(page);
    await expect(
      page
        .getByRole("combobox", { name: /Default model/ })
        .locator('option[value$="@openai:manual"]'),
    ).not.toHaveCount(0);
  });

  test("the pickers offer only accounts every bot sees, not one a single bot keeps", async ({
    page,
  }) => {
    await openFixture(page, ADMIN);
    await models(page);
    for (const name of [/Default model/, "Add a backup model"])
      await expect(
        page.getByRole("combobox", { name }).locator("option", { hasText: "Pip's key" }),
      ).toHaveCount(0);
  });
});

test.describe("for every bot", () => {
  test.use(
    contextFor(
      SIZES.find((size) => size.name === "1440")!,
      "dark",
    ),
  );
  test("For every bot is one card of three rows, each control at its right", async ({ page }) => {
    await openFixture(page, ADMIN, "dark");
    await models(page);
    const card = page.locator(".b-models-every");
    await expect(card).toHaveCount(1);
    await expect(card.locator(".b-models-row-name")).toHaveText([
      "Default model",
      "If it can't answer",
      "Thinking",
    ]);
    // The control sits at the row's right, beside its name.
    const row = card.locator(".b-models-row").first();
    const [name, control] = [
      (await row.locator(".b-models-row-name").boundingBox())!,
      (await row.locator("select").boundingBox())!,
    ];
    expect(control.x).toBeGreaterThan(name.x + name.width);
    expect(Math.abs(control.y + control.height / 2 - (name.y + name.height / 2))).toBeLessThan(8);
  });
});
