// Import a bot (docs/parity.md F-265) with a job written as JSON null (#1494): the file is refused
// as not text, like any other present field of the wrong type, before the review is offered and
// before anything reaches the host. A file without the field (an older one), a job as text and an
// empty job still reach the review, and so does the file Export writes. The fixture's gateway
// answers. At 1440 and phone width. Every file here is made up.
import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, showList, SIZES } from "./fixture.ts";

const SHOWN = SIZES.filter((size) => size.name === "1440" || size.phone === true);
const JOB = "Keeps the garden notes and says when to water.";
const FILE = {
  format: "clawtrate.bot",
  formatVersion: 1,
  writtenBy: "Clawtrate 0.4.0",
  bot: {
    name: "Wren",
    label: "Garden",
    model: "openai/gpt-5.5-mini",
    effort: "low",
    job: JOB as unknown,
    instructions: { "AGENTS.md": "# Wren\n\nKeep the garden notes short.\n" },
  },
};
const asFile = (value: unknown) => ({
  name: "wren.clawtrate-bot.json",
  mimeType: "application/json",
  buffer: Buffer.from(JSON.stringify(value)),
});
/** What reaches the host from the import: the file handed over, the review's check, Add Bot. */
const HOST = ["attach", "checkBotImport", "importBot"];

async function openImport(page: Page) {
  await openFixture(page, "gateway=on&scene=main&access=admin", "dark");
  // At one pane the gateway's row is on the list.
  await showList(page);
  await page
    .getByRole("button", { name: /Open the gateway menu\.$/ })
    .last()
    .click();
  await page.getByRole("menuitem", { name: "Import a bot file…" }).click();
  const dialog = page.getByTestId("import-bot");
  await expect(dialog.getByRole("heading", { name: "Import a bot" })).toBeVisible();
  // The UI looks the bridge's calls up when it makes them, so each is seen before it answers.
  await page.evaluate((host) => {
    const bridge = (window as unknown as { clawtrateFixture: Record<string, unknown> })
      .clawtrateFixture;
    const calls: string[] = [];
    (window as unknown as { importCalls: string[] }).importCalls = calls;
    const wrap = (key: string, kind: (arg: { type?: string }) => string) => {
      const call = bridge[key] as (arg: { type?: string }) => unknown;
      bridge[key] = (arg: { type?: string }) => {
        if (host.includes(kind(arg))) calls.push(kind(arg));
        return call(arg);
      };
    };
    wrap("attach", () => "attach");
    wrap("invoke", (command) => command.type ?? "");
    wrap("send", (command) => command.type ?? "");
  }, HOST);
  return dialog;
}

const hostCalls = (page: Page) =>
  page.evaluate(() => (window as unknown as { importCalls: string[] }).importCalls);

for (const size of SHOWN) {
  test.describe(size.name, () => {
    test.use(contextFor(size, "dark"));

    test("F-265: a file whose job is null is refused as not text, before the review, and nothing reaches the host", async ({
      page,
    }) => {
      const dialog = await openImport(page);
      await dialog
        .getByTestId("import-input")
        .setInputFiles(asFile({ ...FILE, bot: { ...FILE.bot, job: null } }));
      await expect(dialog.getByTestId("import-refused")).toHaveText(
        "Clawtrate can't read this file. Its job is empty, not text. Nothing in it was used.",
      );
      await expect(dialog.getByRole("button", { name: "Choose another file…" })).toBeVisible();
      await expect(dialog.getByRole("heading", { name: "Add Wren?" })).toHaveCount(0);
      await expect(dialog.getByTestId("import-add")).toHaveCount(0);
      expect(await hostCalls(page)).toEqual([]);
    });

    for (const [what, job, shown] of [
      ["without a job field (an older file)", undefined, ""],
      ["with its job as text", JOB, JOB],
      ["with an empty job", "", ""],
    ] as const) {
      test(`F-265: a file ${what} still reaches the review`, async ({ page }) => {
        const dialog = await openImport(page);
        const { job: _job, ...older } = FILE.bot;
        const bot = job === undefined ? older : { ...older, job };
        await dialog.getByTestId("import-input").setInputFiles(asFile({ ...FILE, bot }));
        await expect(dialog.getByRole("heading", { name: "Add Wren?" })).toBeVisible();
        await expect(dialog.getByTestId("import-refused")).toHaveCount(0);
        await expect(dialog.getByRole("textbox", { name: "What is it for?" })).toHaveValue(shown);
        if (shown === "") {
          await expect(dialog.getByText("Say what it's for.")).toBeVisible();
          await expect(dialog.getByTestId("import-add")).toBeDisabled();
        } else await expect(dialog.getByTestId("import-add")).toBeEnabled();
        // The review's check only; nothing is made before Add Bot.
        await expect.poll(() => hostCalls(page)).toEqual(["checkBotImport"]);
      });
    }

    test("F-265: the file Export writes still reaches the review", async ({ page }) => {
      await openFixture(
        page,
        "gateway=on&scene=main&bot=pip&panel=open&tab=settings&access=read&exportsave=ok",
        "dark",
      );
      await page.getByRole("button", { name: "Export…" }).click();
      const exported = page.getByTestId("export-bot");
      await expect(exported.getByRole("heading", { name: "Export Pip" })).toBeVisible();
      await exported.getByTestId("export-save").click();
      await expect(
        exported.getByRole("heading", { name: /^Saved pip\.clawtrate-bot\.json, / }),
      ).toBeVisible();
      const saved = await page.evaluate(
        () =>
          (
            window as unknown as {
              clawtrateFixture: { savedFiles: Array<{ name: string; data: string }> };
            }
          ).clawtrateFixture.savedFiles,
      );
      expect(saved).toHaveLength(1);
      const buffer = Buffer.from(saved[0]!.data, "base64");
      // Export writes a job as text or leaves the field out, never as null.
      const job: unknown = JSON.parse(buffer.toString("utf8")).bot.job;
      expect(job === undefined || typeof job === "string").toBe(true);
      // The app keeps the open bot and panel; the import starts where the other checks do.
      await page.evaluate(() => localStorage.clear());
      const dialog = await openImport(page);
      await dialog
        .getByTestId("import-input")
        .setInputFiles({ name: saved[0]!.name, mimeType: "application/json", buffer });
      await expect(dialog.getByRole("heading", { name: "Add Pip?" })).toBeVisible();
      await expect(dialog.getByRole("textbox", { name: "What is it for?" })).toHaveValue(
        typeof job === "string" ? job : "",
      );
      await expect.poll(() => hostCalls(page)).toEqual(["checkBotImport"]);
    });
  });
}
