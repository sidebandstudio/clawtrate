// Refresh in the Model menu (#565, docs/design/bots.md section 9), on the engine: a person's
// press asks the agents to look for their models again, the row says it is looking and can't be
// pressed twice, and one line says what changed, said once to a screen reader while focus stays
// in the menu. The fixture's answers are held until the check lets them through, and folded as
// the engine's client gives them (visual/bots-helpers.ts).
import type { Page } from "@playwright/test";
import { onEngine } from "./bots-helpers.ts";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES, THEMES } from "./fixture.ts";
import { test } from "@playwright/test";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;
const SETTINGS = `scene=main&${OTTO_DISK}&access=admin&panel=open&tab=settings`;

const sent = (page: Page) =>
  page.evaluate(() =>
    (
      window as unknown as { clawtrateFixture: { sent: Array<Record<string, unknown>> } }
    ).clawtrateFixture.sent.filter((each) => each.type === "refreshModels"),
  );
const releaseRefresh = (page: Page) =>
  page.evaluate(() => (window as unknown as { releaseRefresh: () => void }).releaseRefresh());
/** Every text the polite announcer was given, from now on. */
const recordAnnouncements = (page: Page) =>
  page.evaluate(() => {
    const said: string[] = [];
    (window as unknown as { said: string[] }).said = said;
    for (const node of document.querySelectorAll('[data-testid$="announcer"]'))
      new MutationObserver(() => {
        const text = node.textContent ?? "";
        if (text) said.push(text);
      }).observe(node, { childList: true, characterData: true, subtree: true });
  });
const announcements = (page: Page) =>
  page.evaluate(() => [...(window as unknown as { said: string[] }).said]);

const menu = (page: Page) => page.getByRole("menu", { name: "Model" });
const refreshRow = (page: Page) => menu(page).getByRole("menuitem", { name: "Refresh" });

/** Refresh pressed from the keyboard, so no pointer rests on a row. */
async function press(page: Page) {
  await refreshRow(page).focus();
  await page.keyboard.press("Enter");
}

async function openMenu(page: Page, query: string, theme: "light" | "dark" = "light") {
  await openFixture(page, query, theme);
  await onEngine(page);
  await page.getByTestId("model-select").click();
  await expect(menu(page)).toBeVisible();
}

test.describe("F-588: Refresh in the Model menu", () => {
  test.use(contextFor(WIDE, "light"));

  test("F-588: Refresh asks on a press only, says it is looking, can't be pressed twice, and says once what it found while focus stays in the menu", async ({
    page,
  }) => {
    await openMenu(page, `${SETTINGS}&refresh=slow`);
    // Opening the menu asks nothing.
    expect(await sent(page)).toEqual([]);
    await expect(refreshRow(page)).toHaveAccessibleDescription("Look for new models");
    await recordAnnouncements(page);
    // By keyboard.
    await refreshRow(page).focus();
    await page.keyboard.press("Enter");
    await expect(refreshRow(page)).toHaveAccessibleDescription("Looking…");
    await expect(refreshRow(page)).toHaveAttribute("aria-disabled", "true");
    await expect(refreshRow(page)).toBeFocused();
    await page.keyboard.press("Enter");
    // A pointer on the row while it looks does nothing either.
    await refreshRow(page).click({ force: true });
    const asked = await sent(page);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ type: "refreshModels", provider: "codex" });
    expect(asked[0]!.stamp).toMatchObject({ gatewayId: expect.any(String) });
    await releaseRefresh(page);
    const line = "New: gpt-6.2-sol and gpt-6.2-astra.";
    await expect(menu(page).getByText(line)).toBeVisible();
    // The new models are in the menu, in the agent's order, and can be chosen.
    await expect(menu(page).getByRole("menuitemradio", { name: "gpt-6.2-sol" })).toBeVisible();
    await expect(refreshRow(page)).toHaveAccessibleDescription("Look for new models");
    await expect(refreshRow(page)).toBeFocused();
    await expect.poll(() => announcements(page)).toEqual([line]);
    // Closing and opening the menu shows the line again, and says nothing again.
    await page.keyboard.press("Escape");
    await page.getByTestId("model-select").click();
    await expect(menu(page).getByText(line)).toBeVisible();
    await page.waitForTimeout(200);
    expect(await announcements(page)).toEqual([line]);
  });

  test("F-588: each outcome in its own words", async ({ page }) => {
    const cases: Array<[string, string]> = [
      [
        "many",
        "New: gpt-6.2-sol, gpt-6.2-astra, gpt-6.2-luna, gpt-6.2-terra, gpt-6.2-nova and 2 more.",
      ],
      ["none", "Nothing new."],
      [
        "error",
        "Couldn't refresh: Your bots' computer didn't confirm this. Check whether it changed before you try again.",
      ],
    ];
    for (const [refresh, words] of cases) {
      await openMenu(page, `${SETTINGS}&refresh=${refresh}`);
      await refreshRow(page).click();
      await expect(menu(page).getByText(words, { exact: true }), refresh).toBeVisible();
      // Nothing more is said behind the line.
      await expect(menu(page).getByRole("menuitem", { name: "Why", exact: true })).toHaveCount(0);
      await page.keyboard.press("Escape");
    }
  });

  test("F-588: a second Refresh that finds the same models says nothing new and lists each once", async ({
    page,
  }) => {
    await openMenu(page, `${SETTINGS}&refresh=new`);
    await refreshRow(page).click();
    await expect(menu(page).getByText("New: gpt-6.2-sol and gpt-6.2-astra.")).toBeVisible();
    await refreshRow(page).click();
    await expect(menu(page).getByText("Nothing new.", { exact: true })).toBeVisible();
    await expect(menu(page).getByRole("menuitemradio", { name: "gpt-6.2-sol" })).toHaveCount(1);
  });

  test("F-588: an answer that comes back after a reconnect to the same engine is dropped by the screen", async ({
    page,
  }) => {
    await openMenu(page, `${SETTINGS}&refresh=slow`);
    await press(page);
    await expect(refreshRow(page)).toHaveAccessibleDescription("Looking…");
    await page.keyboard.press("Escape");
    // Connected again to the same engine and target: only the time it connected moves.
    await page.evaluate(() =>
      (
        window as unknown as {
          clawtrateFixture: {
            setState: (
              change: (state: { connection: { connectedAt: number | null } }) => unknown,
            ) => void;
          };
        }
      ).clawtrateFixture.setState((state) => ({
        ...state,
        connection: { ...state.connection, connectedAt: (state.connection.connectedAt ?? 0) + 1 },
      })),
    );
    await releaseRefresh(page);
    await page.getByTestId("model-select").click();
    await expect(refreshRow(page)).toHaveAccessibleDescription("Look for new models");
    await expect(menu(page).getByText(/^New: /)).toHaveCount(0);
  });

  test("F-588: focus a person moved while Refresh looked stays where they put it", async ({
    page,
  }) => {
    await openMenu(page, `${SETTINGS}&refresh=slow`);
    await press(page);
    await expect(refreshRow(page)).toHaveAccessibleDescription("Looking…");
    await page.keyboard.press("End");
    const last = menu(page).getByRole("menuitem", { name: /^Use another model/ });
    await expect(last).toBeFocused();
    await releaseRefresh(page);
    await expect(
      menu(page).getByText("New: gpt-6.2-sol and gpt-6.2-astra.", { exact: true }),
    ).toBeVisible();
    await page.waitForTimeout(200);
    await expect(last).toBeFocused();
  });

  test("F-588: focus goes back to the Refresh action, never to a model of the same name", async ({
    page,
  }) => {
    await openFixture(page, `${SETTINGS}&refresh=slow`, "light");
    await onEngine(page);
    // A model whose id is "Refresh", listed before the action.
    await page.evaluate(() =>
      (
        window as unknown as {
          clawtrateFixture: {
            setState: (change: (state: { accounts: { models: unknown[] } }) => unknown) => void;
          };
        }
      ).clawtrateFixture.setState((state) => ({
        ...state,
        accounts: {
          ...state.accounts,
          models: [
            {
              provider: "codex",
              id: "Refresh",
              name: null,
              available: true,
              levels: [],
              defaultLevel: null,
            },
            ...state.accounts.models,
          ],
        },
      })),
    );
    await page.getByTestId("model-select").click();
    await expect(
      menu(page).getByRole("menuitemradio", { name: "Refresh", exact: true }),
    ).toBeVisible();
    await press(page);
    await releaseRefresh(page);
    await expect(menu(page).getByText(/^New: /)).toBeVisible();
    await page.waitForTimeout(200);
    await expect(refreshRow(page)).toBeFocused();
  });

  test("F-588: New bot's Model menu has the same Refresh", async ({ page }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}&access=admin&refresh=new`, "light");
    await onEngine(page, { listed: true });
    await page.keyboard.press("ControlOrMeta+n");
    await page.getByRole("textbox", { name: "Name" }).fill("Viral");
    await page.getByRole("textbox", { name: "What is it for?" }).fill("Keeps my notes in order.");
    await page.getByRole("button", { name: "Next" }).click();
    await page.getByRole("radio", { name: /^Codex/ }).click();
    await page.getByTestId("model-select").click();
    await refreshRow(page).click();
    await expect(menu(page).getByText("New: gpt-6.2-sol and gpt-6.2-astra.")).toBeVisible();
    expect(await sent(page)).toHaveLength(1);
  });
});

for (const size of [WIDE, PHONE]) {
  for (const theme of THEMES) {
    test.describe(`model refresh ${size.name} ${theme}`, () => {
      test.use(contextFor(size, theme));

      test("F-588: the Model menu after a Refresh that found new models", async ({ page }) => {
        await openMenu(page, `${SETTINGS}&refresh=slow`, theme);
        await press(page);
        await releaseRefresh(page);
        await expect(menu(page).getByText("New: gpt-6.2-sol and gpt-6.2-astra.")).toBeVisible();
        await settle(page);
        await expect(page).toHaveScreenshot(`model-refresh-new-${theme}-${size.name}.png`);
      });
    });
  }
}
