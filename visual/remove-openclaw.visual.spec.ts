// Remove OpenClaw… (docs/parity.md F-514) in the fixture mode: Settings › Gateway's row for the
// OpenClaw Clawtrate set up on this Mac, the sheet that asks first, with and without keeping the
// data, its steps, a failure with Try again, refusals, an earlier removal that stopped part way,
// deleting the data once the program is gone, a profile folder it couldn't delete, a gateway it
// couldn't forget, and what is left afterwards. The fixture's host plays the removal
// (`removal.ts` in the fixture). Dark, at the widest desktop size and at phone width.
import { test, type Page } from "@playwright/test";
import { contextFor, expect, hold, openFixture, release, settle, SIZES } from "./fixture.ts";

const sent = (page: Page, also: string[] = []) =>
  page.evaluate(
    (also) =>
      (
        window as unknown as { clawtrateFixture: { sent: Array<{ type: string }> } }
      ).clawtrateFixture.sent.filter(
        (command) => command.type.startsWith("setup") || also.includes(command.type),
      ),
    also,
  );

/** Settings › Gateway, scrolled to the row. */
async function gateway(page: Page, removal: string) {
  await openFixture(page, `scene=main&removal=${removal}`);
  await page.keyboard.press("ControlOrMeta+,");
  const settings = page.getByRole("dialog", { name: "Settings" });
  await settings.getByRole("button", { name: "Gateway", exact: true }).click();
  const row = page.getByTestId("installed-openclaw");
  await expect(row).toContainText("OpenClaw");
  await row.scrollIntoViewIfNeeded();
  return row;
}

/** The sheet, opened from the row. */
async function sheet(page: Page, removal: string) {
  const row = await gateway(page, removal);
  await row.getByRole("button", { name: "Remove OpenClaw…" }).click();
  const dialog = page.getByTestId("remove-openclaw");
  await expect(
    dialog.getByRole("heading", { name: "Remove OpenClaw from this Mac?" }),
  ).toBeVisible();
  return dialog;
}

for (const size of SIZES.filter((each) => each.name === "1440" || each.phone)) {
  test.describe(size.name, () => {
    test.use(contextFor(size));

    test("F-514: Settings › Gateway shows the OpenClaw Clawtrate set up, with Remove OpenClaw…", async ({
      page,
    }) => {
      const row = await gateway(page, "ok");
      await expect(row).toContainText("Clawtrate set up OpenClaw");
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`remove-openclaw-row-${size.name}.png`);
    });

    test("F-514: the sheet lists what goes and keeps the gateway's settings, bots and conversations by default", async ({
      page,
    }) => {
      const dialog = await sheet(page, "ok");
      await expect(
        page.getByRole("alertdialog", { name: "Remove OpenClaw from this Mac?" }),
      ).toBeVisible();
      const keep = dialog.getByRole("checkbox", {
        name: "Keep the gateway's settings, bots and conversations",
      });
      await expect(keep).toBeChecked();
      await expect(dialog.getByTestId("remove-openclaw-goes")).toContainText(
        "Its service, which starts the gateway when you log in",
      );
      await expect(dialog.getByTestId("remove-openclaw-goes")).not.toContainText("conversations");
      // Nothing is sent until Remove OpenClaw.
      expect(await sent(page)).toEqual([]);
      await settle(page);
      await expect(page).toHaveScreenshot(`remove-openclaw-confirm-${size.name}.png`);
      // Unticked, the data joins what goes.
      await keep.uncheck();
      await expect(dialog.getByTestId("remove-openclaw-goes")).toContainText(
        "The gateway's settings, bots and conversations",
      );
      // Deleting them can't be undone: the warning triangle says so.
      const deleted = dialog.getByTestId("remove-openclaw-keep");
      await expect(deleted).toHaveText("They're deleted and can't be brought back.");
      await expect(deleted).toHaveAttribute("data-tone", "danger");
      await expect(deleted.locator("svg")).toBeVisible();
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`remove-openclaw-delete-${size.name}.png`);
    });

    test("F-514: the removal's steps, one at a time, with nothing to press while it runs", async ({
      page,
    }) => {
      const dialog = await sheet(page, "ok");
      await hold(page);
      await dialog.getByRole("button", { name: "Remove OpenClaw" }).click();
      await expect(dialog.getByRole("heading", { name: "Removing OpenClaw…" })).toBeVisible();
      const steps = dialog.getByTestId("remove-openclaw-steps");
      await expect(steps.locator('[aria-current="step"]')).toHaveText(
        "Stop and remove its service",
      );
      await expect(dialog.getByRole("button", { name: "Close" })).toBeDisabled();
      await settle(page);
      await expect(page).toHaveScreenshot(`remove-openclaw-progress-${size.name}.png`);
      await release(page);
      await expect(dialog.getByRole("heading", { name: "OpenClaw was removed" })).toBeVisible();
    });

    test("F-514: a failure says what went wrong and what is left, and offers Try again", async ({
      page,
    }) => {
      const dialog = await sheet(page, "logs");
      await dialog.getByRole("button", { name: "Remove OpenClaw" }).click();
      await expect(
        dialog.getByRole("heading", { name: "OpenClaw wasn't fully removed" }),
      ).toBeVisible();
      await expect(dialog).toContainText(
        "OpenClaw's uninstall couldn't delete the gateway's logs folder, twice.",
      );
      const report = dialog.getByTestId("remove-openclaw-report");
      await expect(report).toContainText("The program");
      await expect(report).toContainText("The .openclaw-clawtrate folderStill there");
      // It promises nothing about what a retry does.
      await expect(dialog).not.toContainText("finishes");
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`remove-openclaw-failed-${size.name}.png`);
      await dialog.getByRole("button", { name: "Try again" }).click();
      await expect(dialog.getByRole("heading", { name: "OpenClaw was removed" })).toBeVisible();
      expect((await sent(page)).filter((command) => command.type === "setupRemove")).toEqual([
        { type: "setupRemove", keepData: true },
        { type: "setupRemove", keepData: true },
      ]);
    });

    test("F-514: afterwards it says what is left, item by item, and Done closes Settings with the row gone", async ({
      page,
    }) => {
      const dialog = await sheet(page, "ok");
      await dialog.getByRole("button", { name: "Remove OpenClaw" }).click();
      await expect(dialog.getByRole("heading", { name: "OpenClaw was removed" })).toBeVisible();
      const report = dialog.getByTestId("remove-openclaw-report");
      await expect(report.locator("div")).toHaveText([
        "The gateway's serviceRemoved",
        "The service's fileIn the Trash",
        "The .openclaw-clawtrate folderKept",
        "The programRemoved",
        "Clawtrate's recordRemoved",
        "The service's log fileStill there",
      ]);
      await expect(dialog.getByTestId("remove-openclaw-again")).toHaveText(
        "To set OpenClaw up here again, first move the .openclaw-clawtrate folder in your home folder to the Trash.",
      );
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`remove-openclaw-done-${size.name}.png`);
      await dialog.getByRole("button", { name: "Done" }).click();
      await expect(page.getByRole("dialog", { name: "Settings" })).toHaveCount(0);
      expect((await sent(page)).at(-1)).toEqual({ type: "setupCloseRemoval" });
      await page.keyboard.press("ControlOrMeta+,");
      await page
        .getByRole("dialog", { name: "Settings" })
        .getByRole("button", { name: "Gateway", exact: true })
        .click();
      await expect(page.getByTestId("installed-openclaw")).toHaveCount(0);
    });

    test("F-514: an earlier removal that stopped part way is named on the row, and the sheet names the folder still there", async ({
      page,
    }) => {
      const row = await gateway(page, "unfinished");
      await expect(row).toContainText("An earlier removal stopped part way.");
      await row.getByRole("button", { name: "Remove OpenClaw…" }).click();
      await expect(page.getByTestId("remove-openclaw-unfinished")).toHaveText(
        "An earlier removal stopped part way. The .openclaw-clawtrate folder is still in your home folder.",
      );
      // It may already have deleted some of them: the folder is only still there.
      await expect(page.getByTestId("remove-openclaw-keep")).toHaveText(
        "Whatever is still in the .openclaw-clawtrate folder stays there.",
      );
      await expect(
        page.getByTestId("remove-openclaw").getByRole("button", { name: "Remove OpenClaw" }),
      ).toBeEnabled();
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`remove-openclaw-unfinished-${size.name}.png`);
    });

    test("F-514: once the program is gone, deleting the data can't be done, and the sheet says so and offers to finish", async ({
      page,
    }) => {
      const dialog = await sheet(page, "unfinished");
      await dialog
        .getByRole("checkbox", { name: "Keep the gateway's settings, bots and conversations" })
        .uncheck();
      await dialog.getByRole("button", { name: "Remove OpenClaw" }).click();
      await expect(
        dialog.getByRole("heading", { name: "OpenClaw wasn't fully removed" }),
      ).toBeVisible();
      await expect(dialog).toContainText(
        "OpenClaw's program is already removed, so its uninstall can't delete the gateway's settings, bots and conversations.",
      );
      await expect(dialog.getByTestId("remove-openclaw-report")).toContainText(
        "The .openclaw-clawtrate folderStill there",
      );
      await expect(dialog.getByTestId("remove-openclaw-data")).toHaveText(
        "To delete them, move the .openclaw-clawtrate folder in your home folder to the Trash.",
      );
      await expect(dialog.getByRole("button", { name: "Try again" })).toHaveCount(0);
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`remove-openclaw-data-${size.name}.png`);
      await dialog.getByRole("button", { name: "Finish removing" }).click();
      await expect(dialog.getByRole("heading", { name: "OpenClaw was removed" })).toBeVisible();
      // What the stopped removal deleted from the folder isn't known: it is only still there.
      await expect(dialog.getByTestId("remove-openclaw-report")).toContainText(
        "The .openclaw-clawtrate folderStill there",
      );
      await expect(dialog.getByTestId("remove-openclaw-again")).toBeVisible();
      expect((await sent(page)).filter((command) => command.type === "setupRemove")).toEqual([
        { type: "setupRemove", keepData: false },
        { type: "setupRemove", keepData: true },
      ]);
    });

    test("F-514: a profile folder Clawtrate couldn't delete is named, with what is left and Try again", async ({
      page,
    }) => {
      const dialog = await sheet(page, "profile");
      await dialog
        .getByRole("checkbox", { name: "Keep the gateway's settings, bots and conversations" })
        .uncheck();
      await dialog.getByRole("button", { name: "Remove OpenClaw" }).click();
      await expect(
        dialog.getByRole("heading", { name: "OpenClaw wasn't fully removed" }),
      ).toBeVisible();
      await expect(dialog).toContainText(
        "Clawtrate couldn't delete the .openclaw-clawtrate folder.",
      );
      await expect(dialog.getByTestId("remove-openclaw-report")).toContainText(
        "The .openclaw-clawtrate folderStill there",
      );
      await expect(dialog.getByRole("button", { name: "Try again" })).toBeVisible();
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`remove-openclaw-profile-${size.name}.png`);
    });

    test("F-514: a kept folder Clawtrate couldn't put back is named, with where it is and Try again", async ({
      page,
    }) => {
      const dialog = await sheet(page, "restore");
      await dialog.getByRole("button", { name: "Remove OpenClaw" }).click();
      await expect(
        dialog.getByRole("heading", { name: "OpenClaw wasn't fully removed" }),
      ).toBeVisible();
      await expect(dialog).toContainText(
        "Clawtrate couldn't put the .openclaw-clawtrate folder back. It is in your home folder, under a name that starts with .openclaw-clawtrate-removing.",
      );
      await expect(dialog.getByTestId("remove-openclaw-report")).toContainText(
        "The .openclaw-clawtrate folderStill there",
      );
      await expect(dialog.getByRole("button", { name: "Try again" })).toBeVisible();
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`remove-openclaw-restore-${size.name}.png`);
    });

    test("F-514: a kept folder whose set-aside place can't be read is only not confirmed back, with Try again", async ({
      page,
    }) => {
      const dialog = await sheet(page, "unconfirmed");
      await dialog.getByRole("button", { name: "Remove OpenClaw" }).click();
      await expect(
        dialog.getByRole("heading", { name: "OpenClaw wasn't fully removed" }),
      ).toBeVisible();
      await expect(dialog).toContainText(
        "Clawtrate couldn't confirm the .openclaw-clawtrate folder is back in place.",
      );
      await expect(dialog).not.toContainText(".openclaw-clawtrate-removing");
      await expect(dialog.getByRole("button", { name: "Try again" })).toBeVisible();
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`remove-openclaw-unconfirmed-${size.name}.png`);
    });

    test("F-514: a folder no look could find is reported as couldn't check, not still there", async ({
      page,
    }) => {
      const dialog = await sheet(page, "unchecked");
      await dialog.getByRole("button", { name: "Remove OpenClaw" }).click();
      await expect(
        dialog.getByRole("heading", { name: "OpenClaw wasn't fully removed" }),
      ).toBeVisible();
      await expect(dialog).toContainText(
        "Clawtrate couldn't confirm the .openclaw-clawtrate folder is back in place.",
      );
      await expect(dialog.getByTestId("remove-openclaw-report")).toContainText(
        "The .openclaw-clawtrate folderCouldn't check",
      );
      await expect(dialog.getByRole("button", { name: "Try again" })).toBeVisible();
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`remove-openclaw-unchecked-${size.name}.png`);
    });

    test("F-514: a gateway that couldn't be forgotten is listed, and Forget tries only that again", async ({
      page,
    }) => {
      const dialog = await sheet(page, "gateway");
      await dialog.getByRole("button", { name: "Remove OpenClaw" }).click();
      await expect(dialog.getByRole("heading", { name: "OpenClaw was removed" })).toBeVisible();
      const row = dialog.getByTestId("remove-openclaw-report").locator("div").last();
      await expect(row).toHaveText("Clawtrate's connection to this gatewayStill thereForget");
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`remove-openclaw-gateway-${size.name}.png`);
      await row.getByRole("button", { name: "Forget this gateway" }).click();
      await expect(row).toHaveText("Clawtrate's connection to this gatewayForgotten");
      const commands = await sent(page, ["disconnect"]);
      expect(commands.filter((command) => command.type === "setupRemove")).toHaveLength(1);
      expect(commands.filter((command) => command.type === "disconnect")).toEqual([
        { type: "disconnect", gatewayUrl: expect.stringMatching(/^wss?:\/\//) },
      ]);
    });

    if (size.phone) return;

    test("F-514: a refusal says Clawtrate can't prove it set this OpenClaw up, and why, and removes nothing", async ({
      page,
    }) => {
      const dialog = await sheet(page, "refused");
      await dialog.getByRole("button", { name: "Remove OpenClaw" }).click();
      await expect(
        dialog.getByRole("heading", { name: "Clawtrate won't remove this OpenClaw" }),
      ).toBeVisible();
      await expect(dialog.getByTestId("remove-openclaw-refused")).toHaveText(
        "Clawtrate can't prove it set up this OpenClaw, so it won't remove it. Nothing was removed.The gateway's folder isn't the one Clawtrate set up.",
      );
      await expect(dialog.getByRole("button", { name: "Try again" })).toHaveCount(0);
    });

    test("F-514: without the install's lock nothing is removed, the sheet says so, and offers Try again", async ({
      page,
    }) => {
      const dialog = await sheet(page, "lock");
      await dialog.getByRole("button", { name: "Remove OpenClaw" }).click();
      await expect(dialog.getByRole("heading", { name: "Nothing was removed" })).toBeVisible();
      await expect(dialog.getByTestId("remove-openclaw-refused")).toHaveText(
        "Clawtrate couldn't lock OpenClaw's setup against other changes.",
      );
      await expect(dialog.getByRole("button", { name: "Try again" })).toBeVisible();
    });
  });
}
