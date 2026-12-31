// Export <Bot> and Import a bot (docs/parity.md F-049, F-265) in the fixture mode: what the file
// will hold with a chosen file shown in full, how a save ends, the import's drop area, a refused
// file, the review of what Add Bot will create, and the bot made. The fixture's gateway answers;
// bot-copy.ts in the fixture lists its states. Dark first, at 1440 and phone width. Every file
// here is made up.
import { test, type Locator, type Page } from "@playwright/test";
import type { BridgeCommand, ClawtrateBridge, ClawtrateState } from "../packages/core/src/index.ts";
import { IMPORT_NEEDS_FILE_CHECK } from "../packages/core/src/index.ts";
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

/** Files the owner gave the bot (#3870); the first holds what a page would load or follow. */
const OUTSIDE = "https://pictures.example.invalid";
const TRIP = {
  name: "trip.txt",
  text: `Train at 9:15 AM.\n<img src="${OUTSIDE}/a.png"><a href="${OUTSIDE}/b">Tickets</a>\n![map](${OUTSIDE}/c.png)\n`,
};
const NOTES = { name: "packing-notes.md", text: "# Packing\n\n- Rain coat\n- Spare keys\n" };
type Given = typeof TRIP & { imported?: true };
const COMES_WITH = {
  ...FILE,
  formatVersion: 2,
  bot: { ...FILE.bot, references: [TRIP, NOTES] },
};

/**
 * On the engine, the only one that keeps given files: the bot has `files` its owner gave it, and
 * one it is made with ends without those `left` out, `unsure` when it may have them.
 */
const giveFiles = (page: Page, files: Given[], left: string[] = [], unsure = false) =>
  page.evaluate(
    ({ files, left, unsure }) => {
      const w = window as unknown as {
        clawtrateFixture: ClawtrateBridge & {
          setState(next: (state: ClawtrateState) => ClawtrateState): void;
        };
      };
      w.clawtrateFixture.setState((state) => ({
        ...state,
        connection: {
          ...state.connection,
          engine: true,
          computer: "this Mac",
          importFileTarget: true,
        },
      }));
      const invoke = w.clawtrateFixture.invoke.bind(w.clawtrateFixture);
      w.clawtrateFixture.invoke = (async (command: BridgeCommand) => {
        if (command.type === "readBotMade" && left.length && !unsure)
          return { kind: "made", botId: "wren" };
        if (command.type === "readBotReference")
          return files.find((file) => file.name === command.name);
        const answer = (await invoke(command as never)) as { kind?: string };
        if (command.type === "readBotExport")
          return {
            ...answer,
            defaultModel: "GPT-5.5",
            references: files.map(({ name, text, imported }) => ({
              name,
              size: new TextEncoder().encode(text).length,
              ...(imported && { imported }),
            })),
          };
        if (command.type === "importBot" && answer.kind === "made" && left.length > 0)
          w.clawtrateFixture.setState((state) => ({
            ...state,
            bots: state.bots.map((bot) => (bot.id === "wren" ? { ...bot, botSequence: 5 } : bot)),
          }));
        return command.type === "importBot" && answer.kind === "made" && left.length > 0
          ? { ...answer, notAdded: left, ...(unsure ? { unsure } : {}) }
          : answer;
      }) as ClawtrateBridge["invoke"];
    },
    { files, left, unsure },
  );

type HeldReads = { heldReads: { name: string; end(text: string | null): void }[] };
/** Each later read of a given file waits, in the order asked, for `endRead`. */
const holdReads = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as { clawtrateFixture: ClawtrateBridge } & HeldReads;
    const invoke = w.clawtrateFixture.invoke.bind(w.clawtrateFixture);
    w.heldReads = [];
    w.clawtrateFixture.invoke = ((command: BridgeCommand) =>
      command.type === "readBotReference"
        ? new Promise<{ text: string }>((resolve, reject) =>
            w.heldReads.push({
              name: command.name,
              end: (text) => (text === null ? reject(new Error("Not read.")) : resolve({ text })),
            }),
          )
        : invoke(command as never)) as ClawtrateBridge["invoke"];
  });
/** Ends read `at` with `text`, or as a failure with null, and lets the page take it in. */
async function endRead(page: Page, at: number, text: string | null) {
  await page.waitForFunction((at) => (window as unknown as HeldReads).heldReads.length > at, at);
  await page.evaluate(
    async ({ at, text }) => {
      (window as unknown as HeldReads).heldReads[at]!.end(text);
      await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));
    },
    { at, text },
  );
}

async function openExport(
  page: Page,
  query: string,
  theme: "dark" | "light" = "dark",
  given: Given[] | null = null,
) {
  await openFixture(page, `${PIP}&${query}`, theme);
  if (given !== null) await giveFiles(page, given);
  await page.getByRole("button", { name: "Export…" }).click();
  const dialog = page.getByTestId("export-bot");
  await expect(dialog.getByRole("heading", { name: "Export Pip" })).toBeVisible();
  await expect(dialog.getByTestId("export-facts")).toBeVisible();
  return dialog;
}

async function openImport(page: Page, query: string, theme: "dark" | "light" = "dark") {
  await openFixture(page, `gateway=on&scene=main&${query}`, theme);
  return importFromMenu(page);
}

async function importFromMenu(page: Page) {
  // At one pane the computer's menu is on the list.
  await showList(page);
  await page.locator(".rail-footer .gateway-pill").last().click();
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
      await rows.getByText("Settings · 2 to write").click();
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

for (const size of SHOWN)
  test.describe(`given files ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("#8666: a newer bot file needs the app on this device and reveals no contents", async ({
      page,
    }) => {
      const dialog = await openImport(page, "engine=on&access=admin");
      await dialog
        .getByTestId("import-input")
        .setInputFiles(asFile({ ...COMES_WITH, formatVersion: 99 }));
      const refusal = dialog.getByTestId("import-refused");
      await expect(refusal).toContainText("The Clawtrate app on this device needs an update");
      await expect(dialog.getByRole("button", { name: "View engine updates" })).toHaveCount(0);
      await expect(dialog.getByTestId("import-given")).toHaveCount(0);
      await expect(dialog.getByTestId("import-add")).toHaveCount(0);
      await settle(page);
      await expect(refusal).toHaveScreenshot(`import-app-needed-dark-${size.name}.png`);
      expect(await sentOf(page, "importBot")).toHaveLength(0);
    });

    test("#8666: a file check refused at Add Bot stays in review without a second attempt", async ({
      page,
    }) => {
      const dialog = await openImport(page, "engine=on&access=admin");
      await giveFiles(page, []);
      await holds(page, "importBot", {
        kind: "not-sent",
        why: "unsent",
        message: IMPORT_NEEDS_FILE_CHECK,
      });
      await dialog.getByTestId("import-input").setInputFiles(asFile(COMES_WITH));
      await dialog.getByTestId("import-add").click();
      await goOn(page);
      await expect(dialog.getByTestId("import-files-update")).toContainText(
        "The engine on this Mac needs an update",
      );
      await expect(dialog.getByTestId("import-add")).toBeDisabled();
      await expect(dialog.getByTestId("import-given")).toContainText(TRIP.name);
      expect(await sentOf(page, "giveBotFiles")).toHaveLength(0);
    });

    test("#8666: Add Bot waits for a checked file destination and keeps both files in review", async ({
      page,
    }) => {
      const dialog = await openImport(page, "engine=on&access=admin");
      await giveFiles(page, []);
      await page.evaluate(() => {
        const { clawtrateFixture: fixture } = window as unknown as {
          clawtrateFixture: { setState(next: (state: ClawtrateState) => ClawtrateState): void };
        };
        fixture.setState((state) => ({
          ...state,
          connection: { ...state.connection, importFileTarget: false, serverVersion: "9.0.0" },
          engineUpdate: { phase: "available", current: "9.0.0", newest: "9.1.0" },
        }));
      });
      await dialog.getByTestId("import-input").setInputFiles(asFile(COMES_WITH));
      const notice = dialog.getByTestId("import-files-update");
      await expect(notice).toContainText("The engine on this Mac needs an update");
      await expect(dialog.getByTestId("import-add")).toBeDisabled();
      for (const file of [TRIP, NOTES])
        await expect(dialog.getByTestId("import-given")).toContainText(file.name);
      await settle(page);
      await expect(notice).toHaveScreenshot(`import-engine-needed-dark-${size.name}.png`);
      await notice.getByRole("button", { name: "View engine updates" }).click();
      await expect(dialog).toBeHidden();
      await expect(page.getByTestId("updates-computers")).toContainText("9.1.0");
      expect(await sentOf(page, "importBot")).toHaveLength(0);
      expect(await sentOf(page, "giveBotFiles")).toHaveLength(0);
    });

    test("#3870: Export lists the files you gave the bot, none ticked, and shows a ticked one in full", async ({
      page,
    }) => {
      const dialog = await openExport(page, "engine=on&access=admin&exportsave=ok", "dark", [
        TRIP,
        NOTES,
      ]);
      const given = dialog.getByTestId("export-given");
      await expect(dialog.getByRole("heading", { name: "Files you gave Pip" })).toBeVisible();
      await expect(given.getByRole("checkbox")).toHaveCount(2);
      for (const box of await given.getByRole("checkbox").all())
        await expect(box).not.toBeChecked();
      const none = dialog.getByText("None of these files go with the export.");
      await expect(none).toBeVisible();
      const newer = dialog.getByText(
        "A Clawtrate file with any of these opens only in this version of Clawtrate or a newer one.",
      );
      await expect(newer).toHaveCount(0);
      await none.scrollIntoViewIfNeeded();
      await settle(page);
      await expect(page).toHaveScreenshot(`export-bot-given-none-${size.name}.png`);

      await given.getByRole("checkbox", { name: /packing-notes\.md/ }).check();
      await expect(given.locator("pre")).toHaveText(NOTES.text);
      await expect(none).toHaveCount(0);
      await expect(newer).toBeVisible();
      await given.scrollIntoViewIfNeeded();
      await settle(page);
      await expect(page).toHaveScreenshot(`export-bot-given-${size.name}.png`);
    });

    test("#3870: Import shows a file's text as plain text, never a page, a picture or a link", async ({
      page,
    }) => {
      const requests: string[] = [];
      page.on("request", (request) => requests.push(request.url()));
      const dialog = await openImport(page, "engine=on&access=admin");
      await giveFiles(page, []);
      await dialog.getByTestId("import-input").setInputFiles(asFile(COMES_WITH));
      const given = dialog.getByTestId("import-given");
      await expect(given.getByRole("heading", { name: "Files it comes with" })).toBeVisible();
      await expect(given).toContainText(
        "Wren reads these when they help, so look through them first. They can't change what Wren is allowed to do.",
      );
      await expect(given.locator("pre")).toHaveCount(0);
      await given.getByRole("button", { name: "Show trip.txt" }).click();
      expect(await given.locator("pre").textContent()).toBe(TRIP.text);
      await expect(given.locator("img, a, iframe")).toHaveCount(0);
      await given.scrollIntoViewIfNeeded();
      await settle(page);
      await expect(page).toHaveScreenshot(`import-bot-given-${size.name}.png`);
      expect(requests.filter((url) => url.startsWith(OUTSIDE))).toEqual([]);
    });

    test("#3870: Import's texts start at one edge, each “i” is at its row's right edge, and the files stand clear of the line above", async ({
      page,
    }) => {
      const box = async (at: Locator) => (await at.boundingBox())!;
      const dialog = await openImport(page, "access=admin");
      await dialog.getByTestId("import-input").setInputFiles(asFile(COMES_WITH));
      const given = dialog.getByTestId("import-given");
      await expect(given).toBeVisible();
      const line = await box(given.locator(".b-hint"));
      const first = await box(dialog.getByTestId(`import-given-${TRIP.name}`));
      expect(first.y - (line.y + line.height)).toBeGreaterThanOrEqual(8);
      for (const file of ["AGENTS.md", "SOUL.md"]) {
        const row = dialog.getByTestId(`import-file-${file}`);
        const edge = await box(row);
        const words = await box(row.locator(".b-import-file > span"));
        const tip = await box(row.locator(".info-tip-button"));
        // Beside the words, never on a line of its own. A finger's is 4 wider than what is drawn.
        const middle = tip.y + tip.height / 2;
        expect(middle).toBeGreaterThan(words.y);
        expect(middle).toBeLessThan(words.y + words.height);
        expect(Math.abs(tip.x + tip.width - (edge.x + edge.width))).toBeLessThanOrEqual(4);
      }

      // On the engine a file's Personality is what the bot is for, in the first box.
      const soul = { ...FILE.bot.instructions, "SOUL.md": "Keeps the garden notes.\n" };
      const { job: _job, ...bot } = COMES_WITH.bot;
      const again = await openImport(page, "engine=on&access=admin");
      await giveFiles(page, []);
      await again
        .getByTestId("import-input")
        .setInputFiles(asFile({ ...COMES_WITH, bot: { ...bot, instructions: soul } }));
      const rows = again.getByTestId("import-rows");
      await rows.getByRole("button", { name: "Show", exact: true }).click();
      const top = await box(again.getByTestId("import-job").locator("pre"));
      const below = await box(rows.locator("pre"));
      expect(top.x).toBe(below.x);
      expect(top.width).toBe(below.width);
    });

    test("#3870: Import names the texts the new bot may follow: on the engine what it's for, never a Personality of its own", async ({
      page,
    }) => {
      const rest =
        "will become instructions the new bot may follow when it runs. Read them first: Clawtrate shows them and doesn't run them, and nothing is created until Add Bot.";
      const { job: _job, ...bot } = FILE.bot;
      const soul = { ...bot.instructions, "SOUL.md": "Keeps the garden notes.\n" };
      // The job as the review has it, and as the file's Personality.
      for (const each of [FILE.bot, { ...bot, instructions: soul }]) {
        const dialog = await openImport(page, "engine=on&access=admin");
        await giveFiles(page, []);
        await dialog.getByTestId("import-input").setInputFiles(asFile({ ...FILE, bot: each }));
        await expect(
          dialog.getByText(`What it's for and How it works ${rest}`, { exact: true }),
        ).toBeVisible();
        await expect(dialog.getByTestId("import-file-AGENTS.md")).toBeVisible();
        await expect(dialog.getByTestId("import-file-SOUL.md")).toHaveCount(0);
        await expect(dialog).not.toContainText("Personality");
      }
      const dialog = await openImport(page, "access=admin");
      await dialog.getByTestId("import-input").setInputFiles(asFile(FILE));
      await expect(
        dialog.getByText(`How it works and Personality ${rest}`, { exact: true }),
      ).toBeVisible();
      await expect(dialog.getByTestId("import-file-SOUL.md")).toBeVisible();
    });

    test("#4289: Export says which of the bot's files came with an imported bot", async ({
      page,
    }) => {
      const dialog = await openExport(page, "engine=on&access=admin&exportsave=ok", "dark", [
        TRIP,
        { ...NOTES, imported: true },
      ]);
      const given = dialog.getByTestId("export-given");
      await expect(given.getByRole("listitem")).toHaveText([
        /^trip\.txt · \d+ bytes$/,
        "packing-notes.md · 36 bytes · Came with an imported bot",
      ]);
      await given.scrollIntoViewIfNeeded();
      await settle(page);
      await expect(page).toHaveScreenshot(`export-bot-imported-${size.name}.png`);
    });

    test("#4289: a name and a model with hidden characters show them as codes all through the review, and long ones stay inside it", async ({
      page,
    }) => {
      const dialog = await openImport(page, "engine=on&access=admin");
      await giveFiles(page, []);
      // Its label is as wide as one can be, with nowhere of its own to break.
      const bot = {
        ...COMES_WITH.bot,
        name: "Al\u202ece",
        label: "W\u200b".repeat(128),
        model: "codex/g\u202ept",
      };
      await dialog.getByTestId("import-input").setInputFiles(asFile({ ...COMES_WITH, bot }));
      await expect(dialog.getByRole("heading", { name: "Add Al[U+202E]ce?" })).toBeVisible();
      await dialog.getByText(/^Settings · /).click();
      await dialog.getByText(/^Not created · /).click();
      const rows = dialog.getByTestId("import-rows");
      await expect(rows).toContainText("Model: codex/g[U+202E]pt · Not available here");
      await expect(rows).toContainText(/With its model left out, .*Al\[U\+202E\]ce/);
      await expect(rows).toContainText("Nor any sign-in: Al[U+202E]ce runs on");
      await expect(rows).toContainText("Al[U+202E]ce reads these when they help");
      expect(await dialog.textContent()).not.toContain("\u202e");

      const line = dialog.getByText(/^Label: W/);
      await expect(line).toContainText("W[U+200B]W[U+200B]");
      expect(await line.evaluate((each) => each.scrollWidth <= each.clientWidth)).toBe(true);
      // A name of only such characters shows, and a long one is cut short.
      await dialog.getByTestId("import-name").fill("\u200b".repeat(256));
      await expect(rows).toContainText(
        "[U+200B][U+200B][U+200B][U+200B]… reads these when they help",
      );
    });

    test("#4289: the review writes a character that doesn't show, or changes the order of the text, as its code", async ({
      page,
    }) => {
      const dialog = await openImport(page, "engine=on&access=admin");
      await giveFiles(page, []);
      const note =
        "This has characters that don't show, or that change the order of the text. Each is written here as its code, such as [U+202E]. Wren gets the text as it is.";
      const instructions = {
        "AGENTS.md": "Water on \u202eTuesdays\u202c.\n",
        "SOUL.md": "Keeps the \u202egarden\u202c notes.\n",
      };
      const order = { name: "order.txt", text: "Pay \u202e001\u202c euros.\u200b\n" };
      await dialog.getByTestId("import-input").setInputFiles(
        asFile({
          ...COMES_WITH,
          bot: { ...FILE.bot, label: "Gar\u202eden", instructions, references: [order, NOTES] },
        }),
      );
      // Its personality, shown as what the bot is for.
      const job = dialog.getByTestId("import-job");
      await expect(job).toContainText(note);
      await expect(job.locator("pre")).toHaveText("Keeps the [U+202E]garden[U+202C] notes.\n");
      await expect(dialog.getByText(/^Label: Gar\[U\+202E\]den · /)).toBeVisible();
      const agents = dialog.getByTestId("import-file-AGENTS.md");
      await agents.getByRole("button", { name: "Show" }).click();
      await expect(agents).toContainText(note);
      await expect(agents.locator("pre")).toHaveText("Water on [U+202E]Tuesdays[U+202C].\n");
      const given = dialog.getByTestId("import-given");
      await given.getByRole("button", { name: "Show order.txt" }).click();
      await expect(given).toContainText(note);
      expect(await given.locator("pre").textContent()).toBe(
        "Pay [U+202E]001[U+202C] euros.[U+200B]\n",
      );
      // A text with none is shown as it is, and nothing is said of it.
      await given.getByRole("button", { name: "Hide order.txt" }).click();
      await given.getByRole("button", { name: "Show packing-notes.md" }).click();
      await expect(given.locator("pre")).toHaveText(NOTES.text);
      await expect(given).not.toContainText("characters that don't show");
      await given.getByRole("button", { name: "Hide packing-notes.md" }).click();
      await given.getByRole("button", { name: "Show order.txt" }).click();
      await given.scrollIntoViewIfNeeded();
      await settle(page);
      await expect(page).toHaveScreenshot(`import-bot-codes-${size.name}.png`);
    });

    test("#3870: a bot made without some of its files says which, and Open goes to it", async ({
      page,
    }) => {
      const dialog = await openImport(page, "engine=on&access=admin");
      await giveFiles(page, [], [TRIP.name, NOTES.name]);
      await dialog.getByTestId("import-input").setInputFiles(asFile(COMES_WITH));
      await dialog.getByTestId("import-add").click();
      await expect(dialog.getByTestId("import-not-added")).toHaveText(
        "Wren was made without trip.txt and packing-notes.md. Give them again from its Knowledge page.",
      );
      await settle(page);
      await expect(page).toHaveScreenshot(`import-bot-not-added-${size.name}.png`);
      await dialog.getByRole("button", { name: "Open", exact: true }).click();
      await expect(dialog).toHaveCount(0);
    });

    test("#3870: a bot whose files may not have been added says so, by the name it was given", async ({
      page,
    }) => {
      const dialog = await openImport(page, "engine=on&access=admin");
      await giveFiles(page, [], [TRIP.name], true);
      await dialog.getByTestId("import-input").setInputFiles(asFile(COMES_WITH));
      const given = dialog.getByTestId("import-given");
      await dialog.getByTestId("import-name").fill("Robin");
      await expect(given).toContainText(
        "Robin reads these when they help, so look through them first. They can't change what Robin is allowed to do.",
      );
      await dialog.getByTestId("import-add").click();
      await expect(dialog.getByTestId("import-not-added")).toHaveText(
        "Robin was made, but trip.txt may not have been added.",
      );
      await expect(dialog.getByRole("button", { name: "Open", exact: true })).toHaveCount(0);
      await settle(page);
      await expect(page).toHaveScreenshot(`import-bot-unsure-${size.name}.png`);
    });
  });

type Connection = ClawtrateState["connection"];
/** The app's connection changes, as a drop, a reconnect or a switch of computers changes it. */
const connection = (page: Page, change: Partial<Connection>) =>
  page.evaluate((change) => {
    const { clawtrateFixture } = window as unknown as {
      clawtrateFixture: { setState(next: (state: ClawtrateState) => ClawtrateState): void };
    };
    clawtrateFixture.setState((state) => ({
      ...state,
      connection: { ...state.connection, ...change },
    }));
  }, change);
const sentOf = (page: Page, type: BridgeCommand["type"]) =>
  page.evaluate(
    (type) =>
      (
        window as unknown as { clawtrateFixture: { sent: BridgeCommand[] } }
      ).clawtrateFixture.sent.filter((command) => command.type === type) as {
        commandId?: string;
        again?: true;
        stamp?: { gatewayId: string | null; target: number };
      }[],
    type,
  );
/** From now on the page's `type` waits until "goOn", and answers `answer` then. */
const holds = (page: Page, type: BridgeCommand["type"], answer: object) =>
  page.evaluate(
    ({ type, answer }) => {
      const w = window as unknown as { clawtrateFixture: ClawtrateBridge; goOn(): void };
      const invoke = w.clawtrateFixture.invoke.bind(w.clawtrateFixture);
      const until = new Promise<void>((resolve) => (w.goOn = resolve));
      w.clawtrateFixture.invoke = (async (command: BridgeCommand) =>
        command.type === type
          ? until.then(() => answer)
          : invoke(command as never)) as ClawtrateBridge["invoke"];
    },
    { type, answer },
  );
const goOn = (page: Page) => page.evaluate(() => (window as unknown as { goOn(): void }).goOn());
/** Import a bot, on the engine, with Wren's file added: what stopped half way, or the bot. */
async function added(page: Page, query: string, file: object = FILE) {
  const dialog = await openImport(page, `engine=on&access=admin&${query}`);
  await giveFiles(page, []);
  await dialog.getByTestId("import-input").setInputFiles(asFile(file));
  await dialog.getByTestId("import-add").click();
  return dialog;
}
/** What a screen reader hears of it. */
const statusLine = (dialog: Locator) => dialog.locator(".visually-hidden[role='status']");
const NO_ANSWER = "No answer came from this Mac. Wren may have been made.";
const listed = (page: Page) =>
  page.getByTestId("bot-list").getByRole("button", { name: /^Wren(,|$)/ });

for (const size of SHOWN)
  test.describe(`half way ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("#1458: an Add Bot without an answer says the bot may have been made, and a look that finds none says nothing was made", async ({
      page,
    }) => {
      const dialog = await added(page, "importresult=unconfirmed");
      const note = dialog.getByTestId("half-way");
      await expect(note).toHaveText(NO_ANSWER);
      await expect(dialog.getByRole("button", { name: "Close", exact: true })).toHaveCount(2);
      await expect(dialog.getByRole("button", { name: "Try again" })).toHaveCount(0);
      await settle(page);
      await expect(page).toHaveScreenshot(`import-bot-no-answer-${size.name}.png`);

      await dialog.getByRole("button", { name: "Check again" }).click();
      await expect(note).toHaveText("Wren isn't on this Mac. Nothing was made.");
      await expect(dialog.getByRole("button", { name: "Try again" })).toBeEnabled();
      await settle(page);
      await expect(page).toHaveScreenshot(`import-bot-not-there-${size.name}.png`);
      expect(await sentOf(page, "importBot")).toHaveLength(1);
    });

    test("#7150: on another computer the review keeps what was typed under a note, and Add Bot waits until its own is back", async ({
      page,
    }) => {
      // The form remembers the computer it opened on. Start on this Mac's engine.
      await openFixture(page, "scene=main&engine=on&access=admin");
      const own = await page.evaluate(
        () =>
          (window as unknown as { clawtrateFixture: ClawtrateBridge }).clawtrateFixture.getState()
            .connection,
      );
      expect(own).toMatchObject({ engine: true, computer: "this Mac" });
      const dialog = await importFromMenu(page);
      await dialog.getByTestId("import-input").setInputFiles(asFile(FILE));
      await dialog.getByTestId("import-name").fill("Wren two");
      await dialog.getByTestId("import-job").fill("Says when to water.");
      const add = dialog.getByTestId("import-add");
      await expect(add).toBeEnabled();

      await connection(page, { gatewayId: "another", computer: "studio", connectedAt: 1 });
      const note = dialog.getByTestId("import-elsewhere");
      await expect(note).toHaveText(
        "Clawtrate is now connected to another computer. What you typed stays here. Go back to this Mac to finish.",
      );
      await expect(note).toBeInViewport();
      await expect(add).toBeDisabled();
      await expect(dialog.getByTestId("import-name")).toHaveValue("Wren two");
      await settle(page);
      await expect(dialog).toHaveScreenshot(`import-bot-elsewhere-${size.name}.png`);

      await connection(page, {
        gatewayId: own.gatewayId,
        computer: own.computer!,
        connectedAt: 2,
      });
      await expect(note).toHaveCount(0);
      await expect(dialog.getByTestId("import-job")).toHaveValue("Says when to water.");
      await add.click();
      await expect(dialog).toHaveCount(0);
      expect(await sentOf(page, "importBot")).toEqual([
        expect.objectContaining({ name: "Wren two" }),
      ]);
    });
  });

test.describe("half way", () => {
  test.use(contextFor(SIZES[0]!, "dark"));

  test("#1458: once the connection is back the app looks by itself, says the bot is still being made, and opens it", async ({
    page,
  }) => {
    const dialog = await added(page, "importresult=unconfirmed&became=making,made");
    const note = dialog.getByTestId("half-way");
    await expect(note).toHaveText(NO_ANSWER);
    await connection(page, { status: "reconnecting" });
    await expect(note).toHaveText(
      `${NO_ANSWER} Clawtrate looks by itself once it's connected again.`,
    );
    await expect(dialog.getByRole("button", { name: "Check again" })).toBeDisabled();
    expect(await sentOf(page, "readBotMade")).toHaveLength(0);

    // The host brings the app back to its own engine as a new target.
    await connection(page, { status: "connected", connectedAt: 1, target: 7 });
    await expect(dialog.getByText("This Mac is still making Wren…")).toBeVisible();
    await expect(dialog).toHaveCount(0);
    await expect(listed(page)).toHaveAttribute("aria-current", "true");
    await expect(page.getByTestId("chat-link-announcer")).toHaveText("Wren was made.");
    // One request to make it, and each look by its id.
    const [create, ...others] = await sentOf(page, "importBot");
    expect(others).toEqual([]);
    expect(create!.commandId).toEqual(expect.any(String));
    for (const look of await sentOf(page, "readBotMade")) {
      expect(look.commandId).toBe(create!.commandId);
      expect(look.stamp!.target).toBe(7);
    }
  });

  test("#1458: a bot found is given its files before the dialog can close, and those it goes without are named", async ({
    page,
  }) => {
    const dialog = await added(page, "importresult=unconfirmed&became=made", COMES_WITH);
    await expect(dialog.getByTestId("half-way")).toBeVisible();
    await holds(page, "giveBotFiles", { notAdded: [NOTES.name] });
    await dialog.getByRole("button", { name: "Check again" }).click();
    await expect(dialog.getByTestId("import-add")).toHaveText("Adding…");
    await expect(dialog.getByTestId("half-way")).toHaveCount(0);
    await expect(statusLine(dialog)).toHaveText("");
    for (const button of await dialog.getByRole("button", { name: /^(Close|Cancel)$/ }).all())
      await expect(button).toBeDisabled();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeVisible();
    // The engine lists each bot with its creation event, which Open holds it to.
    await page.evaluate(() => {
      const w = window as unknown as {
        clawtrateFixture: { setState(next: (state: ClawtrateState) => ClawtrateState): void };
      };
      w.clawtrateFixture.setState((state) => ({
        ...state,
        bots: state.bots.map((bot) => (bot.name === "Wren" ? { ...bot, botSequence: 5 } : bot)),
      }));
    });
    await goOn(page);
    await expect(dialog.getByTestId("import-not-added")).toContainText(NOTES.name);
    await expect(dialog.getByRole("button", { name: "Open" })).toBeEnabled();
  });

  test("#1458: after a lost answer a try that never went doesn't say nothing was made, and the next goes under the same id", async ({
    page,
  }) => {
    const dialog = await added(page, "importresult=unconfirmed&became=older");
    await dialog.getByRole("button", { name: "Check again" }).click();
    const note = dialog.getByTestId("half-way");
    const unsure =
      "Couldn't confirm Wren was made. Try again: if it was, Wren opens and no second one is made.";
    await expect(note).toHaveText(unsure);
    // The file isn't taken.
    await page.evaluate(() => {
      const w = window as unknown as {
        clawtrateFixture: ClawtrateBridge;
        taken: ClawtrateBridge["attach"];
      };
      w.taken = w.clawtrateFixture.attach;
      w.clawtrateFixture.attach = () => Promise.reject(new Error("Not taken."));
    });
    await dialog.getByRole("button", { name: "Try again" }).click();
    await expect(note).toHaveText(unsure);
    expect(await sentOf(page, "importBot")).toHaveLength(1);
    await page.evaluate(() => {
      const w = window as unknown as {
        clawtrateFixture: ClawtrateBridge;
        taken: ClawtrateBridge["attach"];
      };
      w.clawtrateFixture.attach = w.taken;
    });
    // The app stops it: the connection was replaced meanwhile.
    await holds(page, "importBot", {
      kind: "not-sent",
      message: "This changed while you were choosing.",
      why: "unsent",
    });
    await dialog.getByRole("button", { name: "Try again" }).click();
    await expect(dialog.getByTestId("import-add")).toHaveText("Adding…");
    await goOn(page);
    await expect(note).toHaveText(unsure);
    await expect(dialog.getByRole("button", { name: "Try again" })).toBeEnabled();
    await expect(dialog.getByTestId("import-note")).toHaveCount(0);
  });

  test("#1458: Check again keeps the keyboard's place while it looks, and the same result is said again", async ({
    page,
  }) => {
    const dialog = await added(page, "importresult=unconfirmed");
    const said = statusLine(dialog);
    await expect(said).toHaveText(NO_ANSWER);
    await holds(page, "readBotMade", { kind: "unread" });
    const check = dialog.getByRole("button", { name: "Check again" });
    await check.focus();
    for (const _look of ["first", "second"]) {
      await page.keyboard.press("Enter");
      await expect(check).toHaveAttribute("aria-disabled", "true");
      await expect(said).toHaveText("");
      await expect(check).toBeFocused();
      await goOn(page);
      await expect(said).toHaveText(
        "This Mac didn't answer, so it isn't known yet whether Wren was made.",
      );
      await expect(check).toBeFocused();
      await holds(page, "readBotMade", { kind: "unread" });
    }
  });

  test("#1458: with the access to make bots gone it says so, and looks no more", async ({
    page,
  }) => {
    const dialog = await added(page, "importresult=unconfirmed");
    await expect(dialog.getByTestId("half-way")).toHaveText(NO_ANSWER);
    await connection(page, { canManage: false, connectedAt: 1, target: 7 });
    await expect(dialog.getByTestId("half-way")).toHaveText(
      `${NO_ANSWER} Importing a bot needs admin access.`,
    );
    await expect(dialog.getByRole("button", { name: "Check again" })).toBeDisabled();
    expect(await sentOf(page, "readBotMade")).toHaveLength(0);
  });

  test("#1458: Try again sends the same request under the same id", async ({ page }) => {
    const dialog = await added(page, "importresult=offline");
    await expect(dialog.getByTestId("half-way")).toHaveText("Nothing was made.");
    await dialog.getByRole("button", { name: "Try again" }).click();
    await expect.poll(async () => (await sentOf(page, "importBot")).length).toBe(2);
    const [first, second] = (await sentOf(page, "importBot")).map(
      ({ attachmentId: _file, ...request }: Record<string, unknown>) => request,
    );
    expect(second).toEqual(first);
  });

  test("#1458: on another computer it says where the bot may be, and sends nothing more", async ({
    page,
  }) => {
    const dialog = await added(page, "importresult=unconfirmed", COMES_WITH);
    const note = dialog.getByTestId("half-way");
    await expect(note).toHaveText(
      "No answer came from this Mac. Wren may have been made, but without the files that come with it.",
    );
    await connection(page, { gatewayId: "another", computer: "studio", connectedAt: 1 });
    await expect(note).toHaveText(
      "Clawtrate is connected to another computer now. Wren may have been made on this Mac, but without the files that come with it. Look there once you're back.",
    );
    await expect(dialog.getByRole("button", { name: /again/ })).toHaveCount(0);
    expect(await sentOf(page, "readBotMade")).toHaveLength(0);
  });

  test("#1458: closing the dialog ends it: a bot found after that isn't opened", async ({
    page,
  }) => {
    const dialog = await added(page, "importresult=unconfirmed&became=made");
    await dialog.getByRole("button", { name: "Check again" }).click();
    await dialog.getByRole("button", { name: "Close", exact: true }).last().click();
    await expect(dialog).toHaveCount(0);
    await expect(listed(page)).toBeVisible();
    await expect(listed(page)).not.toHaveAttribute("aria-current", "true");
  });

  test("#1458: a bot found after a reconnect that the engine had refused leads back to the review, with why and what was typed", async ({
    page,
  }) => {
    const dialog = await openImport(
      page,
      "engine=on&access=admin&importresult=unconfirmed&became=refused",
    );
    await giveFiles(page, []);
    await dialog.getByTestId("import-input").setInputFiles(asFile(FILE));
    await dialog.getByTestId("import-name").fill("Wren two");
    await dialog.getByTestId("import-add").click();
    await expect(dialog.getByTestId("half-way")).toBeVisible();
    await connection(page, { connectedAt: 1 });
    await expect(dialog.getByTestId("import-note")).toContainText(
      "Another bot is already called Wren.",
    );
    await expect(statusLine(dialog)).toHaveText("Another bot is already called Wren.");
    await expect(dialog.getByTestId("import-name")).toHaveValue("Wren two");
    await expect(dialog.getByTestId("import-add")).toBeEnabled();
    // Pressed again it is another request.
    await dialog.getByTestId("import-add").click();
    await expect.poll(async () => (await sentOf(page, "importBot")).length).toBe(2);
    const ids = (await sentOf(page, "importBot")).map((command) => command.commandId);
    expect(new Set(ids).size).toBe(2);
  });

  test("#1458: a file that didn't get through is named, and nothing was sent", async ({ page }) => {
    const dialog = await openImport(page, "engine=on&access=admin");
    await giveFiles(page, []);
    await page.evaluate(() => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: ClawtrateBridge };
      clawtrateFixture.attach = () => Promise.reject(new Error("Not taken."));
    });
    await dialog.getByTestId("import-input").setInputFiles(asFile(FILE));
    await dialog.getByTestId("import-add").click();
    await expect(dialog.getByTestId("half-way")).toHaveText(
      "Nothing was made: wren.clawtrate-bot.json didn't get to this Mac.",
    );
    expect(await sentOf(page, "importBot")).toHaveLength(0);
  });

  test("#1458: the review checks the file's model again once the models arrive, and Add Bot sends what it shows", async ({
    page,
  }) => {
    const dialog = await openImport(page, "engine=on&access=admin");
    await giveFiles(page, []);
    await page.evaluate(() => {
      const w = window as unknown as {
        clawtrateFixture: ClawtrateBridge & {
          setState(next: (state: ClawtrateState) => ClawtrateState): void;
        };
        listArrives(): void;
      };
      const invoke = w.clawtrateFixture.invoke.bind(w.clawtrateFixture);
      let there = false;
      w.listArrives = () => {
        there = true;
        w.clawtrateFixture.setState((state) => ({
          ...state,
          accounts: { ...state.accounts, models: [...state.accounts.models] },
        }));
      };
      w.clawtrateFixture.invoke = (async (command: BridgeCommand) =>
        command.type === "checkBotImport"
          ? {
              model: there ? "listed" : "unknown",
              effort: there ? "offered" : "unknown",
              defaultModel: "Codex picks",
              runsOn: { agent: "codex", model: there ? "gpt-a" : null, effort: null },
            }
          : invoke(command as never)) as ClawtrateBridge["invoke"];
    });
    await dialog.getByTestId("import-input").setInputFiles(asFile(FILE));
    const rows = dialog.getByTestId("import-rows");
    await rows.getByText("Settings · 0 to write").click();
    await expect(rows).toContainText("Can't be checked now, left out");
    await expect(dialog.getByTestId("import-add")).toBeEnabled();
    await page.evaluate(() => (window as unknown as { listArrives(): void }).listArrives());
    await expect(rows).toContainText("Settings · 2 to write");
    await dialog.getByTestId("import-add").click();
    await expect.poll(async () => (await sentOf(page, "importBot")).length).toBe(1);
    expect((await sentOf(page, "importBot"))[0]).toMatchObject({
      runsOn: { agent: "codex", model: "gpt-a", effort: null },
    });
  });
});

test.describe("behaviour", () => {
  test.use(contextFor(SIZES[0]!, "dark"));

  test("#3870: only the latest read of a file you gave the bot changes what Export shows", async ({
    page,
  }) => {
    const dialog = await openExport(page, "engine=on&access=admin&exportsave=ok", "dark", [
      TRIP,
      NOTES,
    ]);
    await holdReads(page);
    const given = dialog.getByTestId("export-given");
    const trip = given.getByRole("checkbox", { name: /trip\.txt/ });
    const failed = given.getByText("Couldn't read trip.txt. Tick it to try again.");

    // Ticked, unticked and ticked again: the second read's text stays when the first one fails.
    await trip.check();
    await trip.uncheck();
    await trip.check();
    await endRead(page, 1, TRIP.text);
    await expect(given.locator("pre")).toHaveText(TRIP.text);
    await endRead(page, 0, null);
    await expect(trip).toBeChecked();
    await expect(given.locator("pre")).toHaveText(TRIP.text);
    await expect(failed).toHaveCount(0);

    // Unticked while Reload reads it again: it stays out.
    await dialog.getByRole("button", { name: /^Reload from/ }).click();
    await trip.uncheck();
    await endRead(page, 2, TRIP.text);
    await expect(trip).not.toBeChecked();
    await expect(dialog.getByText("None of these files go with the export.")).toBeVisible();

    // Unticked before its read fails: nothing is said. The latest one that fails does say so.
    await trip.check();
    await trip.uncheck();
    await endRead(page, 3, null);
    await expect(failed).toHaveCount(0);
    await trip.check();
    await endRead(page, 4, null);
    await expect(failed).toBeVisible();
    await expect(trip).not.toBeChecked();
  });

  test("#1458: a reload that ends after Export file… doesn't bring the review back over what was saved", async ({
    page,
  }) => {
    const dialog = await openExport(page, "engine=on&access=admin&exportsave=ok", "dark", [TRIP]);
    await holdReads(page);
    const trip = dialog.getByTestId("export-given").getByRole("checkbox", { name: /trip\.txt/ });
    await trip.check();
    await endRead(page, 0, TRIP.text);
    await dialog.getByRole("button", { name: /^Reload from/ }).click();
    await dialog.getByTestId("export-save").click();
    const saved = dialog.getByRole("heading", { name: /^Saved / });
    await expect(saved).toBeVisible();
    await endRead(page, 1, TRIP.text);
    await expect(saved).toBeVisible();
    await expect(dialog.getByTestId("export-save")).toHaveCount(0);
  });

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

  test("#3870: files over 5 MB together keep Export from saving until one is unticked", async ({
    page,
  }) => {
    const text = `${"a".repeat(99)}\n`.repeat(10_485);
    const names = ["a.txt", "b.txt", "c.txt", "d.txt", "e.txt"];
    const dialog = await openExport(
      page,
      "engine=on&access=admin&exportsave=ok",
      "dark",
      names.map((name) => ({ name, text })),
    );
    const save = dialog.getByTestId("export-save");
    for (const name of names) await dialog.getByRole("checkbox", { name }).check();
    await expect(dialog.getByTestId("export-too-large")).toHaveText(
      "These files are over 5 MB together. Untick some to export.",
    );
    await expect(save).toBeDisabled();
    await dialog.getByRole("checkbox", { name: "e.txt" }).uncheck();
    await expect(dialog.getByTestId("export-too-large")).toHaveCount(0);
    await expect(save).toBeEnabled();
  });
});

test.describe("one pane", () => {
  test.use(
    contextFor(
      SIZES.find((size) => size.phone)!,
      "dark",
    ),
  );

  test("#1458: a bot found after its import opens in front of the list", async ({ page }) => {
    const dialog = await added(page, "importresult=unconfirmed&became=made");
    await dialog.getByRole("button", { name: "Check again" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole("heading", { name: /^Wren/ })).toBeVisible();
    await expect(page.getByTestId("bot-list")).toBeHidden();
  });
});
