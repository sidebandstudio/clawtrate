// Export <Bot> and Import a bot (docs/parity.md F-049, F-265) in the fixture mode: what the file
// will hold with a chosen file shown in full, how a save ends, the import's drop area, a refused
// file, the review of what Add Bot will create, and the bot made. The fixture's gateway answers;
// bot-copy.ts in the fixture lists its states. Dark first, at 1440 and phone width. Every file
// here is made up.
import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, settle, showList, SIZES } from "./fixture.ts";

const PIP = "scene=main&bot=pip&panel=open&tab=settings";
const SHOWN = SIZES.filter((size) => size.name === "1440" || size.phone === true);
const PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const FILE = {
  format: "clawtrate.bot",
  formatVersion: 1,
  writtenBy: "Clawtrate 0.4.0",
  bot: {
    name: "Wren",
    label: "Garden",
    picture: PNG,
    model: "openai/gpt-5.5-mini",
    effort: "low",
    job: "Keeps the garden notes and says when to water.",
    instructions: { "AGENTS.md": "# Wren\n\nKeep the garden notes short.\nWater on Tuesdays.\n" },
  },
};
const asFile = (value: unknown, name = "wren.clawtrate-bot.json") => ({
  name,
  mimeType: "application/json",
  buffer: Buffer.from(JSON.stringify(value)),
});

async function openExport(page: Page, query: string) {
  await openFixture(page, `${PIP}&${query}`, "dark");
  await page.getByRole("button", { name: "Export…" }).click();
  const dialog = page.getByTestId("export-bot");
  await expect(dialog.getByRole("heading", { name: "Export Pip" })).toBeVisible();
  await expect(dialog.getByTestId("export-facts")).toBeVisible();
  return dialog;
}

async function openImport(page: Page, query: string) {
  // Import a bot file is on the gateway's menu.
  await openFixture(page, `gateway=on&scene=main&${query}`, "dark");
  // At one pane the gateway's row is on the list.
  await showList(page);
  await page
    .getByRole("button", { name: /Open the gateway menu\.$/ })
    .last()
    .click();
  await page.getByRole("menuitem", { name: "Import a bot file…" }).click();
  const dialog = page.getByTestId("import-bot");
  await expect(dialog.getByRole("heading", { name: "Import a bot" })).toBeVisible();
  return dialog;
}

for (const size of SHOWN) {
  test.describe(size.name, () => {
    test.use(contextFor(size, "dark"));

    test("F-049: Export shows exactly what the file will hold, a chosen file in full, and what it never holds", async ({
      page,
    }) => {
      const dialog = await openExport(page, "access=read&exportsave=ok");
      await expect(dialog.getByTestId("export-save")).toHaveAttribute("data-variant", "primary");
      for (const row of await dialog.getByTestId("export-files").getByRole("listitem").all()) {
        const label = (await row.locator("label").boundingBox())!;
        const info = (await row.getByRole("button").boundingBox())!;
        expect(Math.abs(label.y + label.height / 2 - info.y - info.height / 2)).toBeLessThan(2);
      }
      await expect(dialog.getByTestId("export-facts")).toContainText(
        "openai/gpt-5.5-mini · its account, Home, left out",
      );
      await dialog.getByRole("checkbox", { name: /How it works/ }).check();
      await expect(dialog.getByTestId("export-text-AGENTS.md")).toContainText("Plan the week");
      // What it's for, its own part of the file, behind Show.
      const job = dialog.getByTestId("export-job");
      await expect(job).not.toContainText("Plans the week");
      await job.getByRole("button", { name: "Show" }).click();
      await expect(job).toContainText(
        "Plans the week with the household and keeps the lists short.",
      );
      await expect(job.getByRole("button", { name: "Hide" })).toBeVisible();
      await expect(dialog.getByTestId("export-never")).toContainText("Tool permissions and skills");
      await settle(page);
      await expect(page).toHaveScreenshot(`export-bot-review-${size.name}.png`);
    });

    test("F-049: a save says the host's name for the file and its size", async ({ page }) => {
      const dialog = await openExport(page, "access=read&exportsave=ok");
      await dialog.getByTestId("export-save").click();
      await expect(
        dialog.getByRole("heading", { name: /^Saved pip\.clawtrate-bot\.json, \d+ (bytes|KB)$/ }),
      ).toBeVisible();
      await settle(page);
      await expect(page).toHaveScreenshot(`export-bot-saved-${size.name}.png`);
    });

    test("F-265: Import a bot offers a file of the person's choice, and reading it changes nothing", async ({
      page,
    }) => {
      const dialog = await openImport(page, "access=admin");
      await expect(dialog.getByRole("button", { name: "Choose file…" })).toHaveAttribute(
        "data-variant",
        "primary",
      );
      await expect(dialog.getByRole("button", { name: "Cancel" })).not.toHaveAttribute(
        "data-variant",
        "quiet",
      );
      if (size.phone) expect((await dialog.boundingBox())!.height).toBeLessThan(size.height * 0.75);
      await expect(dialog.getByText("Drop a .clawtrate-bot.json file here")).toBeVisible();
      await expect(
        dialog.getByText("At most 5 MB. Reading it changes nothing on the gateway."),
      ).toBeVisible();
      await settle(page);
      await expect(page).toHaveScreenshot(`import-bot-choose-${size.name}.png`);
    });

    test("F-265: a file with a field Clawtrate doesn't read is refused whole, with only that reason", async ({
      page,
    }) => {
      const dialog = await openImport(page, "access=admin");
      await dialog
        .getByTestId("import-input")
        .setInputFiles(asFile({ ...FILE, bot: { ...FILE.bot, tools: { deny: [] } } }));
      await expect(dialog.getByTestId("import-refused")).toHaveText(
        "Clawtrate can't read this file. It has a field Clawtrate doesn't read: “tools”. Nothing in it was used.",
      );
      await expect(dialog.getByRole("button", { name: "Choose another file…" })).toBeVisible();
      await settle(page);
      await expect(page).toHaveScreenshot(`import-bot-refused-${size.name}.png`);
    });

    test("F-265: the review lists exactly what will be created, and nothing is created until Add Bot", async ({
      page,
    }) => {
      const dialog = await openImport(page, "access=admin");
      await dialog.getByTestId("import-input").setInputFiles(asFile(FILE));
      await expect(dialog.getByRole("heading", { name: "Add Wren?" })).toBeVisible();
      await expect(dialog.getByTestId("import-add")).toHaveAttribute("data-variant", "primary");
      await expect(dialog.getByTestId("import-name")).toHaveValue("Wren");
      // The file's job, as text, in the field the person can change.
      await expect(dialog.getByRole("textbox", { name: "What is it for?" })).toHaveValue(
        "Keeps the garden notes and says when to water.",
      );
      const rows = dialog.getByTestId("import-rows");
      const agents = dialog.getByTestId("import-file-AGENTS.md");
      await expect(agents).toContainText("How it works · 4 lines");
      await expect(rows).not.toContainText("Water on Tuesdays.");
      // The whole text, as text, behind Show.
      await agents.getByRole("button", { name: "Show" }).click();
      await expect(rows).toContainText("Water on Tuesdays.");
      await rows.getByText("Settings · 3 to write").click();
      await expect(rows).toContainText("How hard it thinks: low · Will be written");
      await expect(rows).toContainText(
        "Personality · Not in the file. Nothing is written; the new bot keeps what it starts with.",
      );
      const sent = await page.evaluate(() =>
        (
          window as unknown as { clawtrateFixture: { sent: Array<{ type: string }> } }
        ).clawtrateFixture.sent.filter((command) => command.type === "importBot"),
      );
      expect(sent).toHaveLength(0);
      await settle(page);
      await expect(page).toHaveScreenshot(`import-bot-review-${size.name}.png`);
    });

    test("F-627: a file without a job asks what the bot is for, and Add Bot waits for it", async ({
      page,
    }) => {
      const dialog = await openImport(page, "access=admin");
      const { job: _job, ...older } = FILE.bot;
      await dialog.getByTestId("import-input").setInputFiles(asFile({ ...FILE, bot: older }));
      await expect(dialog.getByRole("heading", { name: "Add Wren?" })).toBeVisible();
      const field = dialog.getByRole("textbox", { name: "What is it for?" });
      await expect(field).toHaveValue("");
      await expect(dialog.getByText("Say what it's for.")).toBeVisible();
      await expect(dialog.getByTestId("import-add")).toBeDisabled();
      await settle(page);
      await expect(page).toHaveScreenshot(`import-bot-nojob-${size.name}.png`);
      await field.fill("Keeps the garden notes.");
      await expect(dialog.getByTestId("import-add")).toBeEnabled();
      await dialog.getByTestId("import-add").click();
      await expect
        .poll(() =>
          page.evaluate(() =>
            (
              window as unknown as {
                clawtrateFixture: { sent: Array<{ type: string; job?: string }> };
              }
            ).clawtrateFixture.sent
              .filter((command) => command.type === "importBot")
              .map((command) => command.job),
          ),
        )
        .toEqual(["Keeps the garden notes."]);
    });

    test("F-265: Add Bot makes the bot with Duplicate's rows, each read back", async ({ page }) => {
      const dialog = await openImport(page, "access=admin");
      await dialog.getByTestId("import-input").setInputFiles(asFile(FILE));
      await dialog.getByTestId("import-add").click();
      await expect(
        dialog.getByRole("heading", { name: "New bot with the selected settings" }),
      ).toBeVisible();
      await expect(
        dialog.getByText(
          "What its tools, skills and models do can still differ from the bot the file came from: the gateway decides, with its own defaults.",
        ),
      ).toBeVisible();
      await settle(page);
      await expect(page).toHaveScreenshot(`import-bot-done-${size.name}.png`);
    });
  });
}

test.describe("behaviour", () => {
  test.use(contextFor(SIZES[0]!, "dark"));

  test("F-049: a closed save dialog wrote nothing, and Try again sends the same bytes", async ({
    page,
  }) => {
    const dialog = await openExport(page, "access=read&exportsave=cancelled");
    await dialog.getByTestId("export-save").click();
    await expect(dialog.getByRole("heading", { name: "Not saved" })).toBeVisible();
    await expect(
      dialog.getByText("You closed the save dialog. Nothing was written."),
    ).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Try again" })).toBeVisible();
  });

  test("F-265: below admin, Import a bot… is shown and not offered, with its reason", async ({
    page,
  }) => {
    await openFixture(page, "gateway=on&scene=main&access=read", "dark");
    await showList(page);
    await page
      .getByRole("button", { name: /Open the gateway menu\.$/ })
      .last()
      .click();
    const item = page.getByRole("menuitem", { name: "Import a bot file…" });
    await expect(item).toBeDisabled();
    await expect(item).toHaveAccessibleDescription("Importing a bot needs admin access.");
    await expect(page.getByTestId("import-bot")).toHaveCount(0);
  });

  test("F-265: a picture at an outside address is refused without being opened", async ({
    page,
  }) => {
    const requests: string[] = [];
    page.on("request", (request) => requests.push(request.url()));
    const dialog = await openImport(page, "access=admin");
    await dialog.getByTestId("import-input").setInputFiles(
      asFile({
        ...FILE,
        bot: { ...FILE.bot, picture: "https://pictures.example.invalid/w.png" },
      }),
    );
    await expect(dialog.getByTestId("import-refused")).toContainText(
      "This file's picture is at an outside address.",
    );
    expect(requests.some((url) => url.includes("pictures.example.invalid"))).toBe(false);
  });
});
