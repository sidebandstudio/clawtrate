// Files and pictures on the engine, through the screens as they are. What a bot makes is in its
// own folder (`bots/<id>` under the engine's home), where its agent writes it: each check writes
// its files there as the agent would, and the Work pane's Files tab reads them through the engine,
// one folder at a time, and opens each in the viewer for its kind. A picture a person sends goes up
// to the engine's store, and is read back from there on another viewer and after a reload.

import { chmodSync, readdirSync, readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { bigPicture } from "../packages/core/test/big-picture-fixture.ts";
import { solidPng } from "../packages/core/test/sent-attachments-rows.ts";
import { botsRoot } from "./bot-folder.ts";
import {
  botFileBytes,
  inBotFolder,
  openBotFolder,
  storedBytes,
  watchElsewhere,
  writeBotFiles,
} from "./files-seed.ts";
import { twoPagePdf } from "./handed.ts";
import { seedBot } from "./seed.ts";

const URL = process.env.CLAWTRATE_E2E_URL!;

const files = (page: Page) =>
  page.getByTestId("work-panel").getByRole("tabpanel", { name: "Library" });
/** A row of the folder shown, by the name its label starts with. */
const row = (page: Page, name: string) =>
  files(page).getByRole("button", { name: new RegExp(`^${name.replace(/\./g, "\\.")},`) });
const back = (page: Page) => files(page).getByRole("button", { name: "Back to the workspace" });
const dataUrl = (type: string, bytes: Uint8Array) =>
  `data:${type};base64,${Buffer.from(bytes).toString("base64")}`;

test("F-446: the bot's folder is listed one folder at a time, without the engine's own files", async ({
  page,
}) => {
  const botId = await seedBot(URL, "Lupin");
  writeBotFiles(botId, {
    "notes/scratch.md": "# Scratch\n\n- Check the trail map.\n",
    "plan.json": '{"beds":2}\n',
  });
  await openBotFolder(page, URL, "Lupin");
  const names = files(page).getByRole("list", { name: "Lupin's workspace" }).locator(".file-name");
  // Folders first, then the files; only the top level's.
  await expect(names.first()).toHaveText("notes");
  await expect(names.filter({ hasText: "plan.json" })).toHaveCount(1);
  await expect(names.filter({ hasText: "scratch.md" })).toHaveCount(0);
  // The engine's own files are in the folder, and not the person's to see.
  for (const own of ["bot.json", "CLAUDE.md"]) {
    expect(inBotFolder(botId, own)).toBe(true);
    await expect(names.filter({ hasText: own })).toHaveCount(0);
  }

  await row(page, "notes").click();
  await expect(files(page).getByRole("heading", { name: "notes" })).toBeFocused();
  await expect(files(page).getByRole("list", { name: "notes" }).locator(".file-name")).toHaveText([
    "scratch.md",
  ]);

  // A file the bot writes after the list was drawn is there on Refresh, read from the engine again.
  writeBotFiles(botId, { "notes/later.md": "Water at dusk.\n" });
  await files(page).getByRole("button", { name: "Refresh the file list" }).click();
  await expect(files(page).getByRole("list", { name: "notes" }).locator(".file-name")).toHaveText([
    "later.md",
    "scratch.md",
  ]);
});

test("F-152 F-319: a file in the bot's folder opens with its content, and Save gives its exact bytes", async ({
  page,
}) => {
  const botId = await seedBot(URL, "Vervain");
  writeBotFiles(botId, { "notes/scratch.md": "# Scratch\n\n- Check the trail map.\n" });
  await openBotFolder(page, URL, "Vervain");
  await row(page, "notes").click();
  await row(page, "scratch.md").click();
  const reader = files(page).getByTestId("file-reader");
  await expect(reader.getByRole("heading", { name: "scratch.md" })).toBeVisible();
  // Markdown, drawn.
  await expect(reader.getByRole("heading", { level: 1, name: "Scratch" })).toBeVisible();
  await expect(reader.getByRole("listitem")).toHaveText("Check the trail map.");

  const [download] = await Promise.all([
    page.waitForEvent("download"),
    reader.getByRole("button", { name: "Save scratch.md" }).click(),
  ]);
  expect(download.suggestedFilename()).toBe("scratch.md");
  expect(readFileSync(await download.path())).toEqual(botFileBytes(botId, "notes/scratch.md"));
});

test("F-449: a file over the reader's limit says so with that limit and where it is, and has no Save in the browser", async ({
  page,
}) => {
  const botId = await seedBot(URL, "Madder");
  writeBotFiles(botId, { "transcode.log": "frame ok\n".repeat(590_000) });
  await openBotFolder(page, URL, "Madder");
  await row(page, "transcode.log").click();
  const reader = files(page).getByTestId("file-reader");
  await expect(reader).toContainText("transcode.log is 5.1 MB. Files up to 5 MB are shown here.");
  await expect(reader).toContainText("The whole file is in Madder's workspace on ");
  await expect(reader.getByRole("button", { name: /^Save/ })).toHaveCount(0);
});

test("#1370: each kind in the bot's folder opens in its viewer: JSON laid out, a table, code and a picture", async ({
  page,
}) => {
  const elsewhere = watchElsewhere(page, URL);
  const legs =
    '{"legs":[{"from":"gate","to":"ridge","km":2.4},{"from":"ridge","to":"lake","km":3.1}]}\n';
  const picture = solidPng(48, 32, [40, 160, 90]);
  const botId = await seedBot(URL, "Burdock");
  writeBotFiles(botId, {
    "legs.json": legs,
    "loop-stops.csv":
      'stop,km,note\ngate,0,\nridge,2.4,"Muddy;\nboots advised"\nlake,5.5,"Best view, ""windy"""\n',
    "water.ts": "export const litres = (beds: number) => beds * 2;\n",
    "garden.png": picture,
  });
  await openBotFolder(page, URL, "Burdock");
  const reader = files(page).getByTestId("file-reader");

  await row(page, "legs.json").click();
  // Laid out a key a line, and coloured.
  await expect(reader.locator("[data-laid-out] .code-view[data-highlighted]")).toBeVisible();
  await expect(reader.locator(".hljs-attr").first()).toHaveText('"legs"');
  const laidOut = JSON.stringify(JSON.parse(legs), null, 2).split("\n");
  await expect(reader.locator(".code-line .lc")).toHaveText(laidOut);
  // Source gives it as it came.
  await reader.getByRole("tab", { name: "Source" }).click();
  await expect(reader.locator(".code-view")).toContainText(
    '{"legs":[{"from":"gate","to":"ridge","km":2.4}',
  );
  await back(page).click();

  await row(page, "loop-stops.csv").click();
  const table = reader.getByRole("grid", { name: "loop-stops.csv" });
  await expect(table.getByRole("columnheader")).toHaveText(["stop", "km", "note"]);
  await expect(table.getByRole("row")).toHaveCount(4);
  await expect(table.getByRole("row").nth(2).getByRole("gridcell").nth(2)).toHaveText(
    "Muddy;\nboots advised",
  );
  await expect(table.getByRole("row").nth(3).getByRole("gridcell").nth(2)).toHaveText(
    'Best view, "windy"',
  );
  await back(page).click();

  await row(page, "water.ts").click();
  await expect(reader.locator(".code-view")).toHaveText(
    /export const litres = \(beds: number\) => beds \* 2;/,
  );
  await back(page).click();

  // The picture's own bytes, as the bot's folder holds them.
  await row(page, "garden.png").click();
  const shown = reader.getByRole("img", { name: "garden.png" });
  await expect(shown).toBeVisible();
  await expect(shown).toHaveAttribute("src", dataUrl("image/png", picture));
  expect(
    await shown.evaluate((img: HTMLImageElement) => [img.naturalWidth, img.naturalHeight]),
  ).toEqual([48, 32]);
  expect(elsewhere).toEqual([]);
});

test("#1370: a page in the bot's folder is drawn in a frame that allows nothing: its script never runs and its link goes nowhere", async ({
  page,
}) => {
  const elsewhere = watchElsewhere(page, URL);
  let windows = 0;
  page.context().on("page", () => windows++);
  const botId = await seedBot(URL, "Comfrey");
  writeBotFiles(botId, {
    "ridge-loop.html":
      '<!doctype html><html><body><h1>Ridge loop</h1><p><a href="https://trails.example/ridge-loop">The trail\'s own page</a></p>' +
      '<img src="https://trails.example/map.png" alt="Map"><script>document.body.dataset.ran = "yes";</script></body></html>\n',
  });
  await openBotFolder(page, URL, "Comfrey");
  await row(page, "ridge-loop.html").click();
  const reader = files(page).getByTestId("file-reader");
  await expect(reader.getByTestId("artifact-page")).toBeVisible();
  await expect(reader.getByTestId("page-frame")).toHaveAttribute("sandbox", "");
  const drawn = page.frameLocator('[data-testid="page-frame"]');
  await expect(drawn.getByRole("heading", { name: "Ridge loop" })).toBeVisible();
  expect(await drawn.locator("body").getAttribute("data-ran")).toBeNull();
  // The drawn link has no address to follow, so the click below can only do nothing.
  expect(await drawn.getByText("The trail's own page").getAttribute("href")).toBeNull();
  await drawn.getByText("The trail's own page").click();
  await expect(drawn.getByRole("heading", { name: "Ridge loop" })).toBeVisible();
  expect(windows).toBe(0);
  // Source shows the page as text, its link's address included.
  await reader.getByRole("tab", { name: "Source" }).click();
  await expect(reader.locator(".code-view")).toContainText("trails.example/ridge-loop");
  expect(elsewhere).toEqual([]);
});

test("F-784: a PDF in the bot's folder opens in the PDF viewer, its pages drawn from the engine's bytes", async ({
  page,
}) => {
  const botId = await seedBot(URL, "Sorrel");
  writeBotFiles(botId, { "ridge.pdf": twoPagePdf() });
  await openBotFolder(page, URL, "Sorrel");
  await row(page, "ridge.pdf").click();
  const reader = files(page).getByTestId("file-reader");
  await expect(reader.getByRole("heading", { name: "ridge.pdf" })).toBeVisible();
  await expect(reader.locator(".pdf-page[data-drawn]")).toHaveCount(2, { timeout: 20_000 });
  await expect(reader.getByTestId("reader-cannot")).toHaveCount(0);
  await expect(reader.getByRole("button", { name: "Save ridge.pdf" })).toBeVisible();
  await back(page).click();
  await expect(row(page, "ridge.pdf")).toBeFocused();
});

test("F-784: a PDF and a Word file that won't parse and a recording in the bot's folder have no preview here, name their type in words and can be saved", async ({
  page,
}) => {
  const botId = await seedBot(URL, "Mallow");
  writeBotFiles(botId, {
    // A PDF's start and nothing a reader can open: the viewer gives it up.
    "report.pdf": "%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n",
    "plan.docx": new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x06, 0x00]),
    "song.mp3": new Uint8Array([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x00]),
  });
  await openBotFolder(page, URL, "Mallow");
  const reader = files(page).getByTestId("file-reader");
  const cannot = reader.getByTestId("reader-cannot");
  for (const [name, type, reason] of [
    [
      "report.pdf",
      "PDF",
      "This PDF can't be shown here. Save it to try in another app, or ask for another copy.",
    ],
    [
      "plan.docx",
      "Word document",
      "This Word document can't be shown here. Save gives the file as it is.",
    ],
    ["song.mp3", "Recording", "There's no preview for this kind of file."],
  ] as const) {
    await row(page, name).click();
    await expect(reader.getByRole("heading", { name, exact: true })).toBeVisible();
    await expect(cannot.getByText(reason, { exact: true })).toBeVisible();
    await expect(cannot.getByRole("button", { name: "Save", exact: true })).toBeVisible();
    await expect(
      cannot.getByRole("definition").filter({ hasText: new RegExp(`^${type}$`) }),
    ).toHaveCount(1);
    await expect(reader).not.toContainText(/(?:application|audio)\//i);
    await back(page).click();
  }
});

test("F-733: a damaged PNG in the bot's folder says the picture couldn't be drawn", async ({
  page,
}) => {
  const botId = await seedBot(URL, "Campion");
  writeBotFiles(botId, {
    "broken.png": new Uint8Array([0x00, 0xff, 0x10, 0x20, 0x30, 0x40]),
    "truncated.png": new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01]),
  });
  await openBotFolder(page, URL, "Campion");
  const reader = files(page).getByTestId("file-reader");
  for (const name of ["broken.png", "truncated.png"] as const) {
    await row(page, name).click();
    await expect(reader.getByRole("heading", { name })).toBeVisible();
    await expect(reader).toContainText("This picture couldn't be drawn.");
    await expect(reader).not.toContainText("There's no preview for this kind of file.");
    await back(page).click();
  }
});

test("F-320: an unreadable or missing file in the bot's folder uses plain words with no code or Try again", async ({
  page,
}) => {
  const botId = await seedBot(URL, "Valerian");
  writeBotFiles(botId, { "locked.txt": "Private note.\n", "gone.txt": "Soon removed.\n" });
  const locked = join(botsRoot(), botId, "locked.txt");
  const gone = join(botsRoot(), botId, "gone.txt");
  const canDeny = process.platform !== "win32" && process.getuid?.() !== 0;
  if (canDeny) chmodSync(locked, 0o000);
  try {
    await openBotFolder(page, URL, "Valerian");
    const reader = files(page).getByTestId("file-reader");
    const failed = reader.getByTestId("reader-failed");
    if (canDeny) {
      await row(page, "locked.txt").click();
      await expect(failed).toHaveText(
        "Couldn't open locked.txt. The bot isn't allowed to read this file.",
      );
      await expect(failed).not.toContainText("EACCES");
      await expect(failed).not.toContainText(botId);
      await expect(failed.getByRole("button", { name: "Try again" })).toHaveCount(0);
      await back(page).click();
    }

    // The folder lists again after Back; the row has to be shown before the file goes.
    await expect(row(page, "gone.txt")).toBeVisible();
    unlinkSync(gone);
    await row(page, "gone.txt").click();
    await expect(failed).toHaveText("Couldn't open gone.txt. This file is gone.");
    await expect(failed.getByRole("button", { name: "Try again" })).toHaveCount(0);
  } finally {
    if (canDeny) chmodSync(locked, 0o644);
  }
});

test("on a phone the Files tab is the pane's sheet, and a file of the bot's folder opens there", async ({
  page,
}) => {
  const botId = await seedBot(URL, "Sainfoin");
  writeBotFiles(botId, { "scratch.md": "# Scratch\n\n- Check the trail map.\n" });
  await page.goto(URL);
  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: /^Sainfoin(,|$)/ })
    .click();
  await expect(page.getByTestId("composer-input")).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "Show work panel" }).click();
  await page.getByRole("tab", { name: "Library" }).click();
  await files(page)
    .getByRole("button", { name: "Sainfoin's workspace, all files, by folder" })
    .click();
  await row(page, "scratch.md").click();
  const reader = files(page).getByTestId("file-reader");
  await expect(reader.locator(".reader-body")).toBeInViewport();
  await expect(reader.getByRole("heading", { level: 1, name: "Scratch" })).toBeVisible();
  await back(page).click();
  await expect(row(page, "scratch.md")).toBeVisible();
  await page.getByRole("button", { name: "Close work panel" }).last().click();
  await expect(files(page)).toHaveCount(0);
});

test("#8423: after a reload, a PDF and text you sent open from your message and Save keeps the bytes", async ({
  page,
}) => {
  await seedBot(URL, "Woodruff");
  await page.goto(URL);
  const bot = page.getByTestId("bot-list").getByRole("button", { name: /^Woodruff(,|$)/ });
  await bot.click();
  const pdf = twoPagePdf();
  const notes = "Meet at the north gate.";
  await page.locator('.composer input[type="file"]').setInputFiles([
    { name: "Trail map.pdf", mimeType: "application/pdf", buffer: pdf },
    { name: "Directions.txt", mimeType: "text/plain", buffer: Buffer.from(notes) },
    { name: "Distances.csv", mimeType: "text/csv", buffer: Buffer.from("Trail,Miles\nLake,3") },
  ]);
  await expect(page.locator(".composer .attachments .chip:not([aria-busy=true])")).toHaveCount(3);
  await page.getByTestId("composer-input").fill("Here are the files for the walk.");
  await page.getByTestId("composer-input").press("Enter");
  const sent = page
    .getByTestId("transcript-turn")
    .filter({ hasText: "Here are the files for the walk." });
  await expect(sent.getByTestId("sent-file")).toHaveCount(3);
  await page.reload();
  await bot.click();
  await sent.getByRole("button", { name: /^Trail map\.pdf, .*Open in the Work pane\.$/ }).click();
  const reader = page.getByTestId("work-panel").getByTestId("artifact-reader");
  await expect(reader.locator(".pdf-page[data-drawn]")).toHaveCount(2, { timeout: 30_000 });
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    reader.getByRole("button", { name: "Save Trail map.pdf" }).click(),
  ]);
  expect(download.suggestedFilename()).toBe("Trail map.pdf");
  expect(readFileSync(await download.path())).toEqual(pdf);
  await sent.getByRole("button", { name: /^Directions\.txt, .*Open in the Work pane\.$/ }).click();
  await expect(reader.locator(".code-line .lc")).toHaveText(notes);
});

test("#9549: a video and a drawing you sent open from your message, nothing in the drawing runs, and Save keeps its bytes", async ({
  page,
}) => {
  await seedBot(URL, "Linnea");
  await page.goto(URL);
  const bot = page.getByTestId("bot-list").getByRole("button", { name: /^Linnea(,|$)/ });
  await bot.click();
  const drawing = Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><script>top.ran = 1</script><rect width="40" height="40" onload="top.ran = 1"/></svg>',
  );
  await page.locator('.composer input[type="file"]').setInputFiles([
    { name: "gate.svg", mimeType: "image/svg+xml", buffer: drawing },
    { name: "walk.mp4", mimeType: "video/mp4", buffer: Buffer.from("\0\0\0\x18ftypisom\xff") },
  ]);
  await expect(page.locator(".composer .attachments .chip:not([aria-busy=true])")).toHaveCount(2);
  await page.getByTestId("composer-input").fill("The gate we found.");
  await page.getByTestId("composer-input").press("Enter");
  const sent = page.getByTestId("transcript-turn").filter({ hasText: "The gate we found." });
  await sent.getByRole("button", { name: /^walk\.mp4, Video, .*Open in the Work pane\.$/ }).click();
  const reader = page.getByTestId("work-panel").getByTestId("artifact-reader");
  await expect(reader).toContainText("walk.mp4");
  await sent
    .getByRole("button", { name: /^gate\.svg, Picture, .*Open in the Work pane\.$/ })
    .click();
  await expect(reader.locator("img")).toBeVisible();
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    reader.getByRole("button", { name: "Save gate.svg" }).click(),
  ]);
  expect(readFileSync(await download.path())).toEqual(drawing);
  expect(await page.evaluate(() => "ran" in window)).toBe(false);
});

test("F-557 F-117: a picture you send shows on your message, opens larger, and is read back from the engine after a reload and on another viewer", async ({
  page,
  browser,
}) => {
  const MINE = "Your picture: shot.png";
  const WORDS = "can u add this to my calendar?";
  const shot = solidPng(48, 32, [220, 40, 40]);
  const yours = (on: Page) =>
    on
      .getByTestId("transcript")
      .locator('[data-testid="transcript-turn"][data-role="user"]')
      .filter({
        hasText: WORDS,
      });
  const openChicory = async (on: Page) => {
    await on.goto(URL);
    await on
      .getByTestId("bot-list")
      .getByRole("button", { name: /^Chicory(,|$)/ })
      .click();
  };
  await seedBot(URL, "Chicory");
  await openChicory(page);
  await page
    .locator('.composer input[type="file"]')
    .setInputFiles([{ name: "shot.png", mimeType: "image/png", buffer: Buffer.from(shot) }]);
  await expect(page.locator(".composer .attachments .chip:not([aria-busy=true])")).toHaveCount(1);
  await page.getByTestId("composer-input").fill(WORDS);
  await page.getByTestId("composer-input").press("Enter");

  const turn = yours(page);
  await expect(turn.getByRole("img", { name: MINE })).toHaveAttribute(
    "src",
    dataUrl("image/png", shot),
  );
  await expect(turn.locator(".bubble")).toHaveText(WORDS);
  // The engine's store holds the picture's own bytes.
  await expect.poll(() => storedBytes(shot)).toEqual(Buffer.from(shot));

  // Larger, and back.
  await turn.getByRole("button", { name: MINE }).click();
  const viewer = page.getByRole("dialog", { name: MINE });
  await expect(viewer.getByRole("img", { name: MINE })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(viewer).toHaveCount(0);
  await expect(turn.getByRole("button", { name: MINE })).toBeFocused();

  // After a reload the page holds nothing of its own: the picture is read back from the engine.
  await page.reload();
  await openChicory(page);
  await expect(yours(page).getByRole("img", { name: MINE })).toHaveAttribute(
    "src",
    dataUrl("image/png", shot),
  );

  // Another viewer of the host reads it back from the engine too, and it opens larger there.
  const context = await browser.newContext();
  try {
    const other = await context.newPage();
    await openChicory(other);
    const there = yours(other);
    await expect(there.getByTestId("sent-picture")).toHaveAttribute("data-state", "shown");
    await expect(there.getByRole("img", { name: MINE })).toHaveAttribute(
      "src",
      dataUrl("image/png", shot),
    );
    await there.getByRole("button", { name: MINE }).click();
    await expect(other.getByRole("dialog", { name: MINE }).getByRole("img")).toBeVisible();
  } finally {
    await context.close();
  }
});

test("#3358: a 6.1 MiB picture you send draws on your message from a reduced copy, after a reload and on another viewer, and the engine keeps its own bytes", async ({
  page,
  browser,
}) => {
  const MINE = "Your picture: hike.png";
  const WORDS = "here's the view from the hike";
  const hike = bigPicture("large");
  const yours = (on: Page) =>
    on
      .getByTestId("transcript")
      .locator('[data-testid="transcript-turn"][data-role="user"]')
      .filter({ hasText: WORDS });
  const openBot = async (on: Page) => {
    await on.goto(URL);
    await on
      .getByTestId("bot-list")
      .getByRole("button", { name: /^Meadowsweet(,|$)/ })
      .click();
  };
  /** Drawn, from a copy 2048 pixels long (the picture is 2600 × 819), and no file row. */
  const drawn = async (on: Page) => {
    const turn = yours(on);
    await expect(turn.getByTestId("sent-picture")).toHaveAttribute("data-state", "shown");
    const img = turn.getByRole("img", { name: MINE });
    await expect
      .poll(() =>
        img.evaluate((each: HTMLImageElement) =>
          each.complete ? [each.naturalWidth, each.naturalHeight] : null,
        ),
      )
      .toEqual([2048, 645]);
    await expect(turn.getByTestId("sent-file")).toHaveCount(0);
  };
  await seedBot(URL, "Meadowsweet");
  await openBot(page);
  await page
    .locator('.composer input[type="file"]')
    .setInputFiles([{ name: "hike.png", mimeType: "image/png", buffer: Buffer.from(hike) }]);
  await expect(page.locator(".composer .attachments .chip:not([aria-busy=true])")).toHaveCount(1);
  await page.getByTestId("composer-input").fill(WORDS);
  await page.getByTestId("composer-input").press("Enter");
  await drawn(page);
  await expect(yours(page).locator(".bubble")).toHaveText(WORDS);
  // The engine keeps the picture's own bytes: what the bot is given is unchanged.
  await expect.poll(() => storedBytes(hike)).toEqual(Buffer.from(hike));

  // After a reload the page holds nothing of its own: it is read back from the engine and drawn.
  await page.reload();
  await openBot(page);
  await drawn(page);

  // Another viewer reads it back from the engine and draws it too.
  const context = await browser.newContext();
  try {
    const other = await context.newPage();
    await openBot(other);
    await drawn(other);
  } finally {
    await context.close();
  }
});

test("#8859: a page in the bot's folder is drawn with the styles and pictures in files beside it, and none from elsewhere", async ({
  page,
}) => {
  const elsewhere = watchElsewhere(page, URL);
  const botId = await seedBot(URL, "Cudweed");
  writeBotFiles(botId, {
    "site/pages/index.html":
      '<!doctype html><html><head><link rel="stylesheet" href="../css/site.css?v=2">' +
      '<link rel="stylesheet" href="https://trails.example/site.css"></head><body><h1>Cudweed walks</h1>' +
      '<img src="/../pictures/the%20gate.png" alt="Gate"><img src="../pictures/route.svg" alt="Route"><img src="gone.png" alt="Gone">' +
      '<img src="https://trails.example/map.png" alt="Map"></body></html>\n',
    "site/css/site.css": "h1 { color: rgb(10, 120, 60); }\n",
    "site/pictures/the gate.png": solidPng(48, 32, [40, 160, 90]),
    // Longer than a page itself may be.
    "site/pictures/route.svg": `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="40"><!--${"x".repeat(400_000)}--></svg>`,
  });
  await openBotFolder(page, URL, "Cudweed");
  await row(page, "site").click();
  await row(page, "pages").click();
  await row(page, "index.html").click();
  const drawn = files(page).frameLocator('[data-testid="page-frame"]');
  await expect(drawn.getByRole("heading", { name: "Cudweed walks" })).toHaveCSS(
    "color",
    "rgb(10, 120, 60)",
  );
  const width = (name: string) =>
    drawn.getByAltText(name).evaluate((img) => (img as HTMLImageElement).naturalWidth);
  await expect.poll(() => width("Gate")).toBe(48);
  await expect.poll(() => width("Route")).toBe(64);
  expect(elsewhere).toEqual([]);
});

test("#8861: a long folder read on with Show more is as long, and at the same row, after a file in it is opened and closed", async ({
  page,
}) => {
  const botId = await seedBot(URL, "Silverweed");
  const name = (n: number) => `day-${String(n).padStart(3, "0")}.md`;
  writeBotFiles(
    botId,
    Object.fromEntries(Array.from({ length: 450 }, (_, n) => [`log/${name(n)}`, `Day ${n}.\n`])),
  );
  await openBotFolder(page, URL, "Silverweed");
  await row(page, "log").click();
  await files(page).getByRole("button", { name: "Show more" }).click();
  await row(page, name(390)).click();
  await expect(files(page).getByTestId("file-reader")).toContainText("Day 390.");
  await files(page).getByRole("button", { name: "Back to log" }).click();
  await expect(row(page, name(390))).toBeFocused();
  await expect(row(page, name(390))).toBeInViewport();
});

test("#8857: typing a file's name after @ finds it in a folder with many others before it", async ({
  page,
}) => {
  const botId = await seedBot(URL, "Moneywort");
  writeBotFiles(botId, {
    ...Object.fromEntries(Array.from({ length: 14 }, (_, n) => [`app/part-${n}/main.ts`, "\n"])),
    "reports/2026/quarterly.md": "# Quarterly\n",
  });
  await page.goto(URL);
  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: /^Moneywort(,|$)/ })
    .click();
  const field = page.getByTestId("composer-input");
  const menu = page.getByTestId("composer-menu");
  const quarterly = menu.locator('[data-kind="file"][data-name="quarterly.md"]');
  await field.fill("Read @");
  await expect(menu.getByRole("option").first()).toBeVisible();
  await expect(quarterly).toHaveCount(0);
  await field.pressSequentially("quarterly");
  await quarterly.click();
  await expect(field).toHaveValue(/reports\/2026\/quarterly\.md/);
});

test("#8857: a file's name typed after @ is searched for when the first folders read hold no file, and the menu says when not every file was searched", async ({
  page,
}) => {
  const botId = await seedBot(URL, "Navelwort");
  // The one row of a bare "@".
  await seedBot(URL, "Spleenwort");
  writeBotFiles(botId, {
    ...Object.fromEntries(Array.from({ length: 12 }, (_, n) => [`part-${n}/in/main.ts`, "\n"])),
    [`${"deep/".repeat(33)}buried.md`]: "\n",
  });
  for (const name of readdirSync(join(botsRoot(), botId)))
    if (/\.md$/.test(name) && name !== "CLAUDE.md") unlinkSync(join(botsRoot(), botId, name));
  await page.goto(URL);
  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: /^Navelwort(,|$)/ })
    .click();
  const field = page.getByTestId("composer-input");
  const menu = page.getByTestId("composer-menu");
  await field.fill("Read @");
  await expect(menu.getByRole("option").first()).toBeVisible();
  await expect(menu.locator('[data-kind="file"]')).toHaveCount(0);
  await field.pressSequentially("main");
  await expect(menu.locator('[data-kind="file"]')).toHaveCount(12);
  const unsearched = "Some of the bot's files weren't searched, so one may be missing.";
  await expect(menu).toContainText(unsearched);
  await field.fill("Read @");
  await field.pressSequentially("buried");
  await expect(menu).toHaveText(unsearched);
  // The words go on: the menu closes at the space.
  await field.pressSequentially(" it is");
  await expect(menu).toHaveCount(0);
});
