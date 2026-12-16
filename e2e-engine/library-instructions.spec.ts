// The Work pane's Library and Instructions on the engine. The Library lists what the bot handed
// over in the task; its search and kind filter find one file, and it opens in the reader. The
// Instructions tab edits the bot's AGENTS.md through the engine's file write; a fresh page reads
// it back. The scripted agent hands each file over with the engine's `send_file` tool.

import { expect, test } from "@playwright/test";
import { botFile } from "./bot-folder.ts";
import { handOver, madeByBot, NOTE, openTask, twoPagePdf } from "./handed.ts";
import { seedBot, seedTask } from "./seed.ts";

const HOST = process.env.CLAWTRATE_E2E_URL!;

test("F-771: the Library finds a file the bot handed over by search and by kind, and opens it", async ({
  page,
}) => {
  const botId = await seedBot(HOST, "Costmary");
  await seedTask(HOST, botId, "Trail notes");
  madeByBot(botId, {
    "out/ridge-report.pdf": twoPagePdf(),
    "out/ridge-notes.md": "# Ridge\n\nSteep start.\n",
    "out/lake.txt": NOTE,
  });
  await openTask(page, HOST, "Costmary", "Trail notes");
  await handOver(page, ["out/ridge-report.pdf", "out/ridge-notes.md", "out/lake.txt"]);

  const pane = page.getByTestId("work-panel");
  if (!(await pane.isVisible())) await page.keyboard.press("ControlOrMeta+\\");
  await pane.getByRole("tab", { name: "Library" }).click();
  const library = pane.getByRole("tabpanel", { name: "Library" });
  // Sent today: under Today, newest first; any search shows them all under "Sent in chat".
  await expect(library.getByRole("list", { name: "Today" })).toBeVisible();
  const sent = library.getByTestId("sent-in-chat").locator(".file-name");
  await expect(sent).toHaveCount(3);

  // A search narrows the list, and says how many of how many.
  await library.getByRole("searchbox", { name: "Search library" }).fill("ridge");
  await expect(library.getByRole("list", { name: "Sent in chat" })).toBeVisible();
  await expect(sent).toHaveCount(2);
  expect((await sent.allInnerTexts()).sort()).toEqual(["ridge-notes.md", "ridge-report.pdf"]);
  await expect(library.getByRole("status").filter({ hasText: "of" })).toHaveText("2 of 3 files");

  // The kind narrows it further: the PDF alone.
  await library.getByRole("button", { name: "Filter and sort" }).click();
  await library
    .getByRole("group", { name: "Filter and sort options" })
    .getByRole("button", { name: "PDF" })
    .click();
  await expect(sent).toHaveText(["ridge-report.pdf"]);
  await expect(library.getByRole("button", { name: "Filter and sort" })).toBeFocused();

  // Nothing matches: one press shows every file again.
  await library.getByRole("searchbox", { name: "Search library" }).fill("meadow");
  await expect(library.getByText("No matching files")).toBeVisible();
  await library.getByRole("button", { name: "Show all files" }).click();
  await expect(sent).toHaveCount(3);

  // Found, and opened in the reader.
  await library.getByRole("searchbox", { name: "Search library" }).fill("report");
  await library.getByRole("button", { name: /^ridge-report\.pdf,/ }).click();
  const reader = pane.getByTestId("artifact-reader");
  await expect(reader.getByRole("heading", { name: "ridge-report.pdf" })).toBeVisible();
});

test("F-772: Instructions edits AGENTS.md, saves it to the bot's folder, and a fresh page reads it back", async ({
  page,
}) => {
  const botId = await seedBot(HOST, "Pennyroyal");
  await page.goto(HOST);
  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: /^Pennyroyal(,|$)/ })
    .click();
  const pane = page.getByTestId("work-panel");
  if (!(await pane.isVisible())) await page.keyboard.press("ControlOrMeta+\\");
  await pane.getByRole("tab", { name: "Instructions" }).click();
  const tab = pane.getByRole("tabpanel", { name: "Instructions" });
  const field = tab.getByRole("textbox", { name: "Edit AGENTS.md" });
  await expect(field).toHaveValue("");
  // The engine keeps no part of the file apart from the bot's own: nothing read only is shown.
  await expect(tab.getByTestId("instructions-guidance")).toHaveCount(0);

  const text = "# How Pennyroyal works\n\nAnswer in two sentences at most.\n";
  await field.fill(text);
  await expect(tab.getByText("Unsaved changes")).toBeVisible();
  await expect(pane.getByRole("tab", { name: "Instructions, unsaved changes" })).toBeVisible();
  await tab.getByRole("button", { name: "Save", exact: true }).click();
  await expect(tab.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
  await expect(pane.getByRole("tab", { name: "Instructions", exact: true })).toBeVisible();
  expect(botFile(botId, "AGENTS.md")).toBe(text);

  // A fresh page reads the file back from the engine.
  await page.reload();
  if (!(await pane.isVisible())) await page.keyboard.press("ControlOrMeta+\\");
  await pane.getByRole("tab", { name: "Instructions" }).click();
  await expect(tab.getByRole("textbox", { name: "Edit AGENTS.md" })).toHaveValue(text);

  // The bot's settings are a page behind the gear, and Back returns to the tab it was opened from.
  await pane.getByRole("button", { name: "Bot settings" }).click();
  await expect(pane.getByRole("region", { name: "Bot settings" })).toBeVisible();
  await expect(pane.getByRole("heading", { name: "Settings", exact: true })).toBeVisible();
  await pane.getByRole("button", { name: "Back", exact: true }).click();
  await expect(pane.getByRole("tab", { name: "Instructions" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(tab.getByRole("textbox", { name: "Edit AGENTS.md" })).toHaveValue(text);

  // Oversized instructions warn in plain words before saving, disable Save, and keep what was typed.
  const oversized = "a".repeat(80_000);
  await field.fill(oversized);
  const alert = tab.getByTestId("instructions-AGENTS.md").getByRole("alert");
  await expect(alert).toHaveText(
    "These instructions are too long to save. Shorten them by about a fifth.",
  );
  await expect(tab.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
  await expect(field).toHaveValue(oversized);
});
