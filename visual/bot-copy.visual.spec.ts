// Duplicate <Bot> (docs/parity.md F-048) in the fixture mode: the dialog with its checklist and
// what is never copied, each way it ends (every setting read back, some still to see to, the
// gateway's refusal, a create whose answer didn't come), the account choice for an account the
// bot keeps alone, and Duplicate… shown but not offered without admin. The fixture's gateway
// answers the copy; bot-copy.ts in the fixture lists its states. Dark first, at 1440 and phone
// width.
import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, settle, SIZES } from "./fixture.ts";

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
  await page.getByRole("button", { name: "Duplicate…" }).click();
  const dialog = page.getByTestId("duplicate-bot");
  await expect(dialog.getByRole("heading", { name: "Duplicate Pip" })).toBeVisible();
  await expect(dialog.getByTestId("copy-checks")).toBeVisible();
  return dialog;
}

for (const size of SHOWN) {
  test.describe(size.name, () => {
    test.use(contextFor(size, "dark"));

    test("F-048: Duplicate lists what is copied, all ticked, and what never is", async ({
      page,
    }) => {
      const dialog = await openCopy(page, "");
      await expect(dialog.getByTestId("copy-name")).toBeFocused();
      await expect(dialog.getByTestId("copy-name")).toHaveValue("Pip copy");
      // What it's for: Pip's own, read with it, to keep or change.
      await expect(dialog.getByRole("textbox", { name: "What is it for?" })).toHaveValue(
        "Plans the week with the household and keeps the lists short.",
      );
      for (const item of [
        "Picture and label",
        "Model, account and effort",
        "Instructions and personality",
        "Tool permissions and skills",
      ])
        await expect(dialog.getByRole("checkbox", { name: item })).toBeChecked();
      await expect(dialog.getByTestId("copy-not")).toContainText(
        "Its routines: Weekly plan, Sunday reminder. A copy would run them twice.",
      );
      await settle(page);
      await expect(page).toHaveScreenshot(`copy-bot-form-${size.name}.png`);
    });

    test("F-048: what of Pip's limits is its own is named under the box as not copied", async ({
      page,
    }) => {
      const dialog = await openCopy(page, "copyleft=1");
      await expect(
        dialog.getByText(
          "Not copied: its sandbox's own set-up (image, environment, folders, remote host). The copy uses the gateway's defaults for those.",
        ),
      ).toBeVisible();
      await dialog
        .getByText("Not copied: its GitHub sign-in", { exact: false })
        .scrollIntoViewIfNeeded();
      await settle(page);
      await expect(page).toHaveScreenshot(`copy-bot-leftout-${size.name}.png`);
    });

    test("F-048: unticked, Tool permissions and skills says the copy gets the gateway's defaults", async ({
      page,
    }) => {
      const dialog = await openCopy(page, "");
      await dialog.getByRole("checkbox", { name: "Tool permissions and skills" }).uncheck();
      await expect(
        dialog.getByText(
          "Without it the copy gets the gateway's defaults for a new bot, which may allow more than Pip is allowed.",
        ),
      ).toBeVisible();
      await settle(page);
      await expect(page).toHaveScreenshot(`copy-bot-unticked-${size.name}.png`);
    });

    test("F-048: every setting read back as chosen ends on the new bot, with Open", async ({
      page,
    }) => {
      const dialog = await openCopy(page, "");
      await dialog.getByTestId("copy-send").click();
      await expect(
        dialog.getByRole("heading", { name: "New bot with the selected settings" }),
      ).toBeVisible();
      await expect(
        dialog.getByText(
          "Pip copy is listed. The settings you selected were written and read back.",
        ),
      ).toBeVisible();
      await expect(dialog.getByTestId("copy-rows")).toContainText("Made Pip copyListed");
      expect(await sentCopies(page)).toHaveLength(1);
      await settle(page);
      await expect(page).toHaveScreenshot(`copy-bot-done-${size.name}.png`);
      await dialog.getByRole("button", { name: "Open Pip copy" }).click();
      await expect(page.getByTestId("duplicate-bot")).toHaveCount(0);
    });

    test("F-048: rows that don't read back as chosen say so, and only Check again and Try again follow", async ({
      page,
    }) => {
      const dialog = await openCopy(page, "copyresult=attention");
      await dialog.getByTestId("copy-send").click();
      await expect(
        dialog.getByRole("heading", { name: "Some settings still need attention" }),
      ).toBeVisible();
      await expect(
        dialog.getByText("Pip copy is listed. 3 settings don't read back as chosen."),
      ).toBeVisible();
      const rows = dialog.getByTestId("copy-rows");
      await expect(rows).toContainText("Still has the gateway's default, medium");
      await expect(rows).toContainText("Couldn't check");
      await expect(dialog.getByTestId("copy-limits")).toHaveText(
        "Pip copy has the gateway's default permissions, not Pip's, until that row is written.",
      );
      await expect(dialog.getByRole("button", { name: "Open Pip copy" })).toBeVisible();
      await rows.getByRole("button", { name: "Review change" }).click();
      await expect(rows).toContainText("On the gateway: another text");
      await expect(dialog.getByRole("button", { name: "Check again" })).toBeVisible();
      await expect(dialog.getByRole("button", { name: "Try again" })).toBeVisible();
      await expect(dialog.getByRole("button", { name: "Leave it as it is" })).toBeVisible();
      await settle(page);
      await expect(page).toHaveScreenshot(`copy-bot-attention-${size.name}.png`);
      expect(await sentCopies(page)).toHaveLength(1);
    });

    test("F-048: a taken name is refused under the field in the gateway's words; nothing was made", async ({
      page,
    }) => {
      const dialog = await openCopy(page, "copyresult=refused");
      await dialog.getByTestId("copy-send").click();
      await expect(dialog.getByTestId("copy-note")).toHaveText(
        'The gateway didn\'t make the copy: “agent "pip-copy" already exists”. Nothing was made.',
      );
      await expect(dialog.getByTestId("copy-send")).toBeEnabled();
      await settle(page);
      await expect(page).toHaveScreenshot(`copy-bot-refused-${size.name}.png`);
    });

    test("F-048: a create whose answer didn't come writes nothing more and offers Open", async ({
      page,
    }) => {
      const dialog = await openCopy(page, "copyresult=unconfirmed");
      await dialog.getByTestId("copy-send").click();
      await expect(dialog.getByTestId("copy-unconfirmed")).toHaveText(
        "Couldn't confirm creation. The gateway lists a bot called Pip copy. Open it to review it.",
      );
      await expect(dialog.getByRole("button", { name: "Open" })).toBeVisible();
      await expect(dialog.getByRole("button", { name: "Try again" })).toHaveCount(0);
      await settle(page);
      await expect(page).toHaveScreenshot(`copy-bot-unconfirmed-${size.name}.png`);
    });

    test("F-048: an account Pip keeps alone asks which account the copy uses", async ({ page }) => {
      const dialog = await openCopy(page, "copykept=1");
      await expect(
        dialog.getByText("Pip's key is kept by Pip alone, so the copy can't use it."),
      ).toBeVisible();
      await expect(dialog.getByTestId("copy-send")).toBeDisabled();
      await dialog.getByRole("radio", { name: /Let the gateway choose/ }).check();
      await expect(dialog.getByTestId("copy-send")).toBeEnabled();
      await settle(page);
      await expect(page).toHaveScreenshot(`copy-bot-account-${size.name}.png`);
    });
  });
}

test.describe("behaviour", () => {
  test.use(contextFor(SIZES[0]!, "dark"));

  test("F-048: a list that can't be read after a lost create offers Check again, which only reads", async ({
    page,
  }) => {
    const dialog = await openCopy(page, "copyresult=unknown");
    await dialog.getByTestId("copy-send").click();
    await expect(dialog.getByTestId("copy-unconfirmed")).toHaveText(
      "Couldn't check whether Pip copy was created.",
    );
    await dialog.getByRole("button", { name: "Check again" }).click();
    await expect(dialog.getByTestId("copy-unconfirmed")).toHaveText(
      "Couldn't confirm creation. The gateway doesn't list a bot called Pip copy.",
    );
    expect(await sentCopies(page)).toHaveLength(1);
  });

  test("F-627: Duplicate isn't offered without what the copy is for, and sends the changed one", async ({
    page,
  }) => {
    const dialog = await openCopy(page, "");
    const job = dialog.getByRole("textbox", { name: "What is it for?" });
    const press = dialog.getByTestId("copy-send");
    await job.fill("  ");
    await expect(dialog.getByText("Say what it's for.")).toBeVisible();
    await expect(press).toBeDisabled();
    await job.fill("Keeps the shopping list.");
    await expect(dialog.getByText("Say what it's for.")).toHaveCount(0);
    await press.click();
    await expect
      .poll(async () =>
        (await sentCopies(page)).map((command) => (command as { job?: string }).job),
      )
      .toEqual(["Keeps the shopping list."]);
  });

  test("F-048: without admin, Duplicate… is shown and not offered, with the reason behind its “i”", async ({
    page,
  }) => {
    await openFixture(page, `${PIP}&access=read`, "dark");
    const button = page.getByRole("button", { name: "Duplicate…" });
    await expect(button).toBeDisabled();
    await page.getByRole("button", { name: "About Duplicate" }).click();
    await expect(page.getByText("Duplicating Pip needs admin access.")).toBeVisible();
  });

  test("F-048: Duplicate… in a bot's menu opens the dialog, and closing returns focus to the bot", async ({
    page,
  }) => {
    await openFixture(page, "scene=main&access=admin", "dark");
    const row = page.getByTestId("bot-list").getByRole("button", { name: /^Pip\b/ });
    await row.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Duplicate…" }).click();
    const dialog = page.getByTestId("duplicate-bot");
    await expect(dialog.getByRole("heading", { name: "Duplicate Pip" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(row).toBeFocused();
  });
});
