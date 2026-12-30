// Duplicate <Bot> (docs/parity.md F-048) in the fixture mode, on the engine: the dialog asks for
// the copy's name and makes the copy whole, which then opens; a copy whose answer didn't come is
// looked for by its request's id; and Duplicate… is shown but not offered without admin. The
// fixture answers the copy (bot-copy.ts in the fixture lists its states), as the engine's client
// folds it (visual/bots-helpers.ts). The engine's refusal of a name is bot-names-engine's. Dark,
// at 1440 and phone width.
import { test, type Page } from "@playwright/test";
import type { ClawtrateBridge, ClawtrateState } from "../packages/core/src/index.ts";
import { onEngine } from "./bots-helpers.ts";
import { contextFor, expect, openFixture, settle, showList, SIZES } from "./fixture.ts";

const PIP = "scene=main&bot=pip&panel=open&tab=settings";
const SHOWN = SIZES.filter((size) => size.name === "1440" || size.phone === true);

const sentCopies = (page: Page) =>
  page.evaluate(() =>
    (
      window as unknown as { clawtrateFixture: { sent: Array<{ type: string }> } }
    ).clawtrateFixture.sent.filter((command) => command.type === "duplicateBot"),
  );

async function openCopy(page: Page, query: string) {
  await openFixture(page, `${PIP}&access=admin&${query}`, "dark");
  await onEngine(page);
  await page.getByRole("button", { name: "Duplicate…" }).click();
  const dialog = page.getByTestId("duplicate-bot");
  await expect(dialog.getByRole("heading", { name: "Duplicate Pip" })).toBeVisible();
  await expect(dialog.getByTestId("copy-name")).toBeVisible();
  return dialog;
}

for (const size of SHOWN) {
  test.describe(size.name, () => {
    test.use(contextFor(size, "dark"));

    test("F-048: Duplicate asks only for the copy's name", async ({ page }) => {
      const dialog = await openCopy(page, "");
      await expect(dialog.getByTestId("copy-send")).toHaveAttribute("data-variant", "primary");
      if (size.phone) expect((await dialog.boundingBox())!.height).toBeLessThan(size.height / 2);
      await expect(dialog.getByTestId("copy-name")).toBeFocused();
      await expect(dialog.getByTestId("copy-name")).toHaveValue("Pip copy");
      await expect(dialog.getByRole("checkbox")).toHaveCount(0);
      await expect(dialog.getByRole("textbox", { name: "What is it for?" })).toHaveCount(0);
      await settle(page);
      await expect(page).toHaveScreenshot(`copy-bot-form-${size.name}.png`);
    });

    // onEngine folds both answers into not-sent before the dialog sees them.
    for (const [result, reason] of [
      ["refused", "That name is already in use. Choose another name."],
      ["account-changed", "The accounts changed. Close this dialog and open Duplicate again."],
    ] as const) {
      test(`F-048: after ${result}, Duplicate shows the reason and Close works`, async ({
        page,
      }) => {
        await openFixture(page, `${PIP}&access=admin&copyresult=${result}`, "dark");
        await page.getByRole("button", { name: "Duplicate…" }).click();
        const dialog = page.getByTestId("duplicate-bot");
        await dialog.getByTestId("copy-send").click();
        await expect(dialog.getByTestId("copy-note")).toContainText(reason);
        await expect(dialog.getByTestId("copy-name")).toHaveValue("Pip copy");
        await expect(dialog.getByTestId("copy-name")).toBeEditable();
        await expect(dialog.getByTestId("copy-send")).toBeEnabled();
        await settle(page);
        await expect(dialog).toHaveScreenshot(`copy-bot-${result}-${size.name}.png`);
        await dialog.getByRole("button", { name: "Close" }).click();
        await expect(dialog).toHaveCount(0);
        expect(await sentCopies(page)).toHaveLength(1);
      });
    }

    test("#7150: on another computer the name typed stays under a note, and Duplicate waits until its own is back", async ({
      page,
    }) => {
      const dialog = await openCopy(page, "");
      await dialog.getByTestId("copy-name").fill("Pip for work");
      const own = await page.evaluate(
        () =>
          (window as unknown as { clawtrateFixture: ClawtrateBridge }).clawtrateFixture.getState()
            .connection,
      );
      const on = (change: Partial<ClawtrateState["connection"]>) =>
        page.evaluate((change) => {
          const { clawtrateFixture } = window as unknown as {
            clawtrateFixture: { setState(next: (state: ClawtrateState) => ClawtrateState): void };
          };
          clawtrateFixture.setState((state) => ({
            ...state,
            connection: { ...state.connection, ...change },
          }));
        }, change);

      await on({ gatewayId: "another", computer: "studio", connectedAt: 1 });
      const note = dialog.getByTestId("copy-elsewhere");
      await expect(note).toHaveText(
        "Clawtrate is now connected to another computer. What you typed stays here. Go back to this Mac to finish.",
      );
      await expect(dialog.getByTestId("copy-send")).toBeDisabled();
      await settle(page);
      await expect(dialog).toHaveScreenshot(`copy-bot-elsewhere-${size.name}.png`);

      await on({ gatewayId: own.gatewayId, computer: own.computer!, connectedAt: 2 });
      await expect(note).toHaveCount(0);
      await expect(dialog.getByTestId("copy-name")).toHaveValue("Pip for work");
      await dialog.getByTestId("copy-send").click();
      await expect(dialog).toHaveCount(0);
      expect(await sentCopies(page)).toEqual([expect.objectContaining({ name: "Pip for work" })]);
    });

    test("#1458: a copy whose answer didn't come may have been made, and nothing more is sent", async ({
      page,
    }) => {
      const dialog = await openCopy(page, "copyresult=unconfirmed");
      await dialog.getByTestId("copy-send").click();
      await expect(dialog.getByTestId("half-way")).toHaveText(
        "No answer came from this Mac. Pip copy may have been made.",
      );
      await expect(dialog.getByRole("button", { name: "Check again" })).toBeEnabled();
      await expect(dialog.getByRole("button", { name: "Try again" })).toHaveCount(0);
      await settle(page);
      await expect(page).toHaveScreenshot(`copy-bot-unconfirmed-${size.name}.png`);
      expect(await sentCopies(page)).toHaveLength(1);
    });
  });
}

test.describe("behaviour", () => {
  test.use(contextFor(SIZES[0]!, "dark"));

  test("F-048: Duplicate makes the copy once, whole, and the copy opens", async ({ page }) => {
    const dialog = await openCopy(page, "");
    await dialog.getByTestId("copy-send").click();
    await expect(page.getByTestId("duplicate-bot")).toHaveCount(0);
    expect(await sentCopies(page)).toEqual([
      expect.objectContaining({ name: "Pip copy", copy: [], job: "" }),
    ]);
  });

  test("#1458: Check again only looks, and opens the copy once it finds it", async ({ page }) => {
    const dialog = await openCopy(page, "copyresult=unconfirmed&became=unread,made");
    await dialog.getByTestId("copy-send").click();
    await dialog.getByRole("button", { name: "Check again" }).click();
    await expect(dialog.getByTestId("half-way")).toHaveText(
      "This Mac didn't answer, so it isn't known yet whether Pip copy was made.",
    );
    await dialog.getByRole("button", { name: "Check again" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(
      page.getByTestId("bot-list").getByRole("button", { name: /^Pip copy(,|$)/ }),
    ).toHaveAttribute("aria-current", "true");
    expect(await sentCopies(page)).toHaveLength(1);
  });

  test("F-048: without admin, Duplicate… is shown and not offered, with the reason behind its “i”", async ({
    page,
  }) => {
    await openFixture(page, `${PIP}&access=read`, "dark");
    await onEngine(page);
    const button = page.getByRole("button", { name: "Duplicate…" });
    await expect(button).toBeDisabled();
    await page.getByRole("button", { name: "About Duplicate" }).click();
    await expect(page.getByText("Duplicating Pip needs admin access.")).toBeVisible();
  });

  test("a bot on another computer has Duplicate… turned off in its settings and its menu, with the reason", async ({
    page,
  }) => {
    await openFixture(page, `${PIP}&access=admin`, "dark");
    await onEngine(page);
    const why = "Pip works on another computer, so Clawtrate can't duplicate it yet.";
    const button = page.getByRole("button", { name: "Duplicate…" });
    await expect(button).toBeEnabled();
    await page.evaluate(() => {
      const { clawtrateFixture } = window as unknown as {
        clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
      };
      clawtrateFixture.setState((state) => ({
        ...state,
        bots: state.bots.map((bot) => (bot.id === "pip" ? { ...bot, worksOn: "m-air" } : bot)),
      }));
    });
    await expect(button).toBeDisabled();
    await page.getByRole("button", { name: "About Duplicate" }).click();
    await expect(page.getByText(why)).toBeVisible();
    await page.keyboard.press("Escape");
    const list = page.getByTestId("bot-list");
    await list.getByRole("button", { name: /^Pip(,|$)/ }).click({ button: "right" });
    const item = page.getByRole("menuitem", { name: "Duplicate…" });
    await expect(item).toBeDisabled();
    await expect(item).toHaveAccessibleDescription(why);
  });

  test("F-048: Duplicate… in a bot's menu opens the dialog, and closing returns focus to the bot", async ({
    page,
  }) => {
    await openFixture(page, "scene=main&access=admin", "dark");
    await onEngine(page);
    const row = page.getByTestId("bot-list").getByRole("button", { name: /^Pip(,|$)/ });
    await row.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Duplicate…" }).click();
    const dialog = page.getByTestId("duplicate-bot");
    await expect(dialog.getByRole("heading", { name: "Duplicate Pip" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(row).toBeFocused();
  });
});

test.describe("one pane", () => {
  test.use(
    contextFor(
      SIZES.find((size) => size.phone)!,
      "dark",
    ),
  );

  test("#1458: a copy opens in front of the list", async ({ page }) => {
    await openFixture(page, "scene=main&access=admin", "dark");
    await onEngine(page);
    await showList(page);
    await page.getByRole("button", { name: "More for Pip", exact: true }).click();
    await page.getByRole("menuitem", { name: "Duplicate…" }).click();
    const dialog = page.getByTestId("duplicate-bot");
    await dialog.getByTestId("copy-send").click();
    await expect(dialog).toHaveCount(0);
    await expect(
      page.getByTestId("transcript").getByRole("heading", { name: "Pip copy" }),
    ).toBeVisible();
    await expect(page.getByTestId("bot-list")).toBeHidden();
  });
});

test.describe("1440, a held key", () => {
  test.use(
    contextFor(
      SIZES.find(({ name }) => name === "1440")!,
      "dark",
    ),
  );

  test("#5578: one long Enter on Duplicate… opens the dialog and makes no copy, and a new Enter makes one", async ({
    page,
  }) => {
    await openFixture(page, `${PIP}&access=admin`, "dark");
    await onEngine(page);
    await page.getByRole("button", { name: "Duplicate…" }).focus();
    await page.keyboard.down("Enter");
    const field = page.getByTestId("copy-name");
    await expect(field).toBeFocused();
    await expect(field).toHaveValue("Pip copy");
    for (let repeat = 0; repeat < 3; repeat++) await page.keyboard.down("Enter");
    await page.keyboard.up("Enter");
    await settle(page);
    expect(await sentCopies(page)).toEqual([]);
    await expect(field).toBeFocused();
    await page.keyboard.press("Enter");
    await expect.poll(() => sentCopies(page)).toHaveLength(1);
  });
});
