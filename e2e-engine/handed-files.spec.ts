// Files and pictures a bot hands over on the engine (docs/parity.md F-535, F-115, F-635). The bot's
// agent made each in the bot's own folder; asked, the web host's scripted agent hands each over
// with the engine's `send_file` tool, called over the engine's tool server with its session's
// token, as an agent's program calls it. The conversation shows each file as a message of its
// own, read back from the engine's store: a picture drawn, any other file a row that saves it or
// opens it in the Work pane, a page or code also drawn under its message (#1370), and the Files
// tab's "Sent in chat" lists them all. Each call shows only with Show commands on (#3888).

import { readFileSync } from "node:fs";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { bigPicture } from "../packages/core/test/big-picture-fixture.ts";
import {
  handedList,
  handOver,
  LEGS,
  madeByBot,
  MEADOW,
  NOTE,
  openTask,
  reloadTask,
  RIDGE_PAGE,
  STOPS,
  twoPagePdf,
  withCommands,
} from "./handed.ts";
import { seedBot, seedTask } from "./seed.ts";

const HOST = process.env.CLAWTRATE_E2E_URL!;
const PICTURE = "A picture the bot handed over";
const PDF = twoPagePdf();

/** Every request the page makes to any address but its own host's, from now on. */
function elsewhere(page: Page): string[] {
  const own = new URL(HOST).origin;
  const seen: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.protocol !== "data:" && url.protocol !== "blob:" && url.origin !== own)
      seen.push(request.url());
  });
  return seen;
}

/** Dark pixels on a PDF page's canvas: its text drawn by the reader's worker, not only sized. */
async function inked(canvas: Locator): Promise<number> {
  return canvas.evaluate((element) => {
    const drawn = element as HTMLCanvasElement;
    const { data } = drawn.getContext("2d")!.getImageData(0, 0, drawn.width, drawn.height);
    let dark = 0;
    for (let at = 0; at < data.length; at += 4) if (data[at]! < 128 && data[at + 3]! > 0) dark += 1;
    return dark;
  });
}

/**
 * A run's rows are drawn only with Show commands on (#3888): with it off, the default, the files
 * show and no row does. The task opened again with it on lists the engine's send_file calls.
 */
async function callsWithCommands(page: Page, bot: string, task: string, count: number) {
  await expect(page.getByTestId("transcript").getByTestId("tool-call")).toHaveCount(0);
  await openTask(page, withCommands(HOST), bot, task);
  await expectCalls(page, count);
}

/** The engine's send_file calls the conversation shows, one a file, each ended well. */
async function expectCalls(page: Page, count: number): Promise<void> {
  const calls = page.getByTestId("transcript").getByTestId("tool-call");
  await expect(calls).toHaveCount(count);
  const ids = await calls.evaluateAll((all) => all.map((call) => call.getAttribute("data-call")));
  expect(ids).toEqual(Array.from({ length: count }, (_, index) => `send-file-${index + 1}`));
  for (const call of await calls.all())
    await expect(call).not.toHaveAttribute("data-status", /^(running|waiting|failed|skipped)$/);
}

test("F-535: a picture the bot hands over shows in the conversation as its exact bytes, opens larger and zooms", async ({
  page,
}) => {
  const botId = await seedBot(HOST, "Pennywort");
  await seedTask(HOST, botId, "Meadow picture");
  madeByBot(botId, { "out/meadow.png": MEADOW });
  const outside = elsewhere(page);
  await openTask(page, HOST, "Pennywort", "Meadow picture");
  await handOver(page, ["out/meadow.png"]);

  const picture = page.getByTestId("transcript").getByRole("img", { name: PICTURE });
  await expect(picture).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("transcript").getByTestId("picture")).toHaveCount(1);
  const drawn = await picture.evaluate((img: HTMLImageElement) => ({
    src: img.src,
    width: img.naturalWidth,
  }));
  expect(drawn.width).toBe(1600);
  expect(drawn.src).toBe(`data:image/png;base64,${MEADOW.toString("base64")}`);

  // Larger, fitted to the window below its actual size; Actual size and back; Escape gives it back.
  await page.getByTestId("transcript").getByRole("button", { name: PICTURE }).click();
  const viewer = page.getByRole("dialog", { name: PICTURE });
  await expect(viewer.getByRole("img", { name: PICTURE })).toBeVisible();
  const zoom = viewer.getByRole("group", { name: "Zoom" });
  const level = zoom.locator("output");
  await expect(zoom.getByRole("button", { name: "Fit" })).toHaveAttribute("aria-pressed", "true");
  const fitted = Number((await level.textContent())!.replace("%", ""));
  expect(fitted).toBeLessThan(100);
  await zoom.getByRole("button", { name: "Actual size" }).click();
  await expect(level).toHaveText("100%");
  await expect(zoom.getByRole("button", { name: "Actual size" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await zoom.getByRole("button", { name: "Fit" }).click();
  await expect(level).toHaveText(`${fitted}%`);
  await page.keyboard.press("Escape");
  await expect(viewer).toHaveCount(0);
  await expect(page.getByTestId("transcript").getByRole("button", { name: PICTURE })).toBeFocused();

  await callsWithCommands(page, "Pennywort", "Meadow picture", 1);
  await expect(picture).toBeVisible();

  // Dark is the default; light and the phone width show it too, within the screen.
  for (const theme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: theme });
    await expect(picture).toBeVisible();
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(picture).toBeVisible();
  const box = (await page.getByTestId("transcript").getByTestId("picture").boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  await page.emulateMedia({ colorScheme: null });
  expect(outside).toEqual([]);
});

test("F-115: a PDF and a text file the bot hands over show as rows that save their exact bytes, and are still there after a reload", async ({
  page,
}) => {
  const botId = await seedBot(HOST, "Samphire");
  await seedTask(HOST, botId, "Loop reviews");
  madeByBot(botId, { "out/reviews-draft.pdf": PDF, "out/reviews.txt": NOTE });
  await openTask(page, HOST, "Samphire", "Loop reviews");
  await handOver(page, ["out/reviews-draft.pdf", "out/reviews.txt"]);

  const rows = page.getByTestId("transcript").getByTestId("bot-file");
  await expect(rows.locator(".bot-file-name")).toHaveText(["reviews-draft.pdf", "reviews.txt"]);
  const pdf = rows.filter({ hasText: "reviews-draft.pdf" });
  // Its kind in words, then its size; never its media type.
  await expect(pdf).toContainText(/PDF · \d+ (B|KB)/);
  await expect(pdf).not.toContainText("application/");
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    pdf.getByRole("button", { name: "Save reviews-draft.pdf" }).click(),
  ]);
  expect(download.suggestedFilename()).toBe("reviews-draft.pdf");
  expect(readFileSync((await download.path())!)).toEqual(PDF);
  await expect(pdf.getByRole("status")).toHaveText("Handed to your browser's downloads.");

  // After a reload the rows come from the engine's record.
  await reloadTask(page, "Samphire", "Loop reviews");
  const again = page.getByTestId("transcript").getByTestId("bot-file");
  await expect(again.locator(".bot-file-name")).toHaveText(["reviews-draft.pdf", "reviews.txt"]);
  await callsWithCommands(page, "Samphire", "Loop reviews", 2);

  // Dark is the default; light and the phone width show it too, within the screen.
  for (const theme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: theme });
    await expect(again.first()).toBeVisible();
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await again.first().scrollIntoViewIfNeeded();
  const box = (await again.first().boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  await page.emulateMedia({ colorScheme: null });
});

test("F-115: a PDF or a text file the bot handed over opens in the Work pane, Save there gives its exact bytes, and the page fetches nothing elsewhere", async ({
  page,
}) => {
  const botId = await seedBot(HOST, "Tormentil");
  await seedTask(HOST, botId, "Loop reviews in the pane");
  madeByBot(botId, { "out/reviews-draft.pdf": PDF, "out/reviews.txt": NOTE });
  const outside = elsewhere(page);
  await openTask(page, HOST, "Tormentil", "Loop reviews in the pane");
  await handOver(page, ["out/reviews-draft.pdf", "out/reviews.txt"]);
  const opener = (name: string) =>
    page.getByTestId("transcript").getByRole("button", {
      name: new RegExp(`^${name.replace(".", "\\.")}, .*Open in the Work pane\\.$`),
    });

  // The PDF: its pages, drawn on this device, one under another.
  await opener("reviews-draft.pdf").click();
  const reader = page.getByTestId("work-panel").getByTestId("artifact-reader");
  await expect(reader).toHaveAttribute("data-body", "pdf", { timeout: 30_000 });
  await expect(reader.getByRole("heading", { name: "reviews-draft.pdf" })).toBeVisible();
  await reader.getByRole("button", { name: "About reviews-draft.pdf" }).click();
  await expect(reader.locator(".info-tip-card")).toContainText("By Tormentil");
  await expect(reader.locator(".pdf-page")).toHaveCount(2);
  await expect(reader.getByTestId("pdf-page-input")).toHaveValue("1");
  await expect(reader.locator(".pdf-page").first()).toHaveAttribute("aria-label", "Page 1 of 2");
  // Both pages drawn by the reader's worker, the first with its text in dark ink, and no "can't
  // show" in their place.
  await expect(reader.locator(".pdf-page[data-drawn]")).toHaveCount(2, { timeout: 30_000 });
  expect(await inked(reader.locator(".pdf-canvas").first())).toBeGreaterThan(50);
  await expect(reader.getByTestId("artifact-cannot")).toHaveCount(0);
  const [pdfDownload] = await Promise.all([
    page.waitForEvent("download"),
    reader.getByRole("button", { name: "Save reviews-draft.pdf" }).click(),
  ]);
  expect(pdfDownload.suggestedFilename()).toBe("reviews-draft.pdf");
  expect(readFileSync((await pdfDownload.path())!)).toEqual(PDF);

  // The whole window, and Escape gives it back.
  await reader.getByRole("button", { name: "Show in the whole window" }).click();
  await expect(page.locator(".shell")).toHaveAttribute("data-wide", "true");
  await expect(page.getByTestId("bot-list")).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(page.locator(".shell")).not.toHaveAttribute("data-wide", "true");
  await expect(reader.getByRole("button", { name: "Show in the whole window" })).toBeFocused();

  // The text file: the code view with its lines, and its bytes as they came.
  await opener("reviews.txt").click();
  await expect(reader).toHaveAttribute("data-body", "code", { timeout: 30_000 });
  await expect(reader.locator(".code-line .lc")).toHaveText(NOTE.trimEnd().split("\n"));
  const [textDownload] = await Promise.all([
    page.waitForEvent("download"),
    reader.getByRole("button", { name: "Save reviews.txt" }).click(),
  ]);
  expect(readFileSync((await textDownload.path())!, "utf8")).toBe(NOTE);

  expect(outside).toEqual([]);
});

test("F-635: Sent in chat lists pictures and other files in engine order and opens them in the reader", async ({
  page,
}) => {
  const botId = await seedBot(HOST, "Wormwood");
  const key = await seedTask(HOST, botId, "Loop reviews sent in chat");
  madeByBot(botId, {
    "out/reviews-draft.pdf": PDF,
    "out/meadow.png": MEADOW,
    "out/reviews.txt": NOTE,
  });
  await openTask(page, HOST, "Wormwood", "Loop reviews sent in chat");
  await handOver(page, ["out/reviews-draft.pdf", "out/meadow.png", "out/reviews.txt"]);
  await expect(page.getByTestId("transcript").getByTestId("bot-file")).toHaveCount(2);
  await expect(page.getByTestId("transcript").getByRole("img", { name: PICTURE })).toBeVisible();

  const listed = await handedList(HOST, key);
  expect(listed.total).toBe(3);
  expect(listed.files.map(({ name, mimeType }) => [name, mimeType]).sort()).toEqual([
    ["meadow.png", "image/png"],
    ["reviews-draft.pdf", "application/pdf"],
    ["reviews.txt", "text/plain"],
  ]);

  // Sent in chat, in the Files tab, names what the engine listed, in its order.
  const pane = page.getByTestId("work-panel");
  if (!(await pane.isVisible())) await page.keyboard.press("ControlOrMeta+\\");
  await pane.getByRole("tab", { name: "Library" }).click();
  const group = page.getByTestId("sent-in-chat");
  await expect(group.locator(".file-name")).toHaveText(listed.files.map((file) => file.name));

  // A row opens the reader; Back comes back to it.
  await group.getByRole("button", { name: /^reviews\.txt, / }).click();
  const reader = pane.getByTestId("artifact-reader");
  await expect(reader).toHaveAttribute("data-body", "code", { timeout: 30_000 });
  await expect(reader.locator(".code-line .lc")).toHaveText(NOTE.trimEnd().split("\n"));
  await reader.getByRole("button", { name: "Back to this task's files" }).click();
  await expect(group.getByRole("button", { name: /^reviews\.txt, / })).toBeFocused();

  await group.getByRole("button", { name: /^meadow\.png, / }).click();
  await expect(reader).toHaveAttribute("data-body", "picture");
  await expect(reader.getByRole("img", { name: "meadow.png" })).toBeVisible();
  await callsWithCommands(page, "Wormwood", "Loop reviews sent in chat", 3);
});

test("#9603: each file the bot couldn't hand over is named in the chat, with one that went between them", async ({
  page,
}) => {
  const botId = await seedBot(HOST, "Maplewort");
  await seedTask(HOST, botId, "Ferry times");
  madeByBot(botId, { "out/reviews.txt": NOTE });
  await openTask(page, HOST, "Maplewort", "Ferry times");
  await handOver(page, ["out/ferry.csv", "out/reviews.txt", "out/tides.csv", "map.csv"]);
  const transcript = page.getByTestId("transcript");
  const calls = transcript.getByTestId("tool-call");
  const named = [
    /Couldn't send “ferry\.csv”/,
    /Couldn't send “tides\.csv”/,
    /Couldn't send “map\.csv”/,
  ];
  await expect(calls).toHaveText(named);
  await expect(transcript.getByTestId("bot-file").locator(".bot-file-name")).toHaveText([
    "reviews.txt",
  ]);
  await reloadTask(page, "Maplewort", "Ferry times");
  await expect(calls).toHaveText(named);
});

test("#1370: a page, JSON and a table the bot hands over: the page drawn in its fence under its message with its script never run, the JSON coloured, each opening in its viewer in the pane", async ({
  page,
}) => {
  const botId = await seedBot(HOST, "Bladderwort");
  await seedTask(HOST, botId, "Ridge loop pages");
  madeByBot(botId, {
    "pages/ridge-loop.html": RIDGE_PAGE,
    "pages/legs.json": LEGS,
    "pages/stops.csv": STOPS,
  });
  const outside = elsewhere(page);
  let windows = 0;
  page.context().on("page", () => windows++);
  await openTask(page, HOST, "Bladderwort", "Ridge loop pages");
  await handOver(page, ["pages/ridge-loop.html", "pages/legs.json", "pages/stops.csv"]);
  const transcript = page.getByTestId("transcript");
  await expect(transcript.getByTestId("bot-file").locator(".bot-file-name")).toHaveText([
    "ridge-loop.html",
    "legs.json",
    "stops.csv",
  ]);

  // The page, under its message: drawn in a frame that allows nothing, its script not run.
  const block = transcript.getByTestId("handed-page");
  await block.scrollIntoViewIfNeeded();
  await expect(block).toHaveAttribute("data-state", "drawn", { timeout: 30_000 });
  await expect(block.getByTitle("Page: ridge-loop.html")).toHaveAttribute("sandbox", "");
  const drawn = page.frameLocator('iframe[title="Page: ridge-loop.html"]').first();
  await expect(drawn.getByRole("heading", { name: "Ridge loop" })).toBeVisible();
  expect(await drawn.locator("body").getAttribute("data-ran")).toBeNull();
  // Its link keeps its words and goes nowhere: no window opens, and nothing is fetched outside.
  await drawn.getByText("trail's own page").click();

  // The legs, as JSON: coloured, cut at 15 lines, and every line a press away.
  const code = transcript.getByTestId("handed-code");
  await code.scrollIntoViewIfNeeded();
  await expect(code).toHaveAttribute("data-state", "shown", { timeout: 30_000 });
  await expect(code.locator(".hljs-attr").first()).toBeVisible();
  await expect(code.locator(".code-line")).toHaveCount(15);
  const lines = LEGS.trimEnd().split("\n");
  await code.getByRole("button", { name: `Show all ${lines.length} lines` }).click();
  await expect(code.locator(".code-line")).toHaveCount(lines.length);

  // In the pane: the page in the same fence with Source beside it, the JSON laid out, the table.
  const reader = page.getByTestId("work-panel").getByTestId("artifact-reader");
  await transcript
    .getByRole("button", { name: /^ridge-loop\.html, HTML, .* Open in the Work pane\.$/ })
    .click();
  await expect(reader).toHaveAttribute("data-body", "html", { timeout: 30_000 });
  await expect(reader.getByTitle("Page: ridge-loop.html")).toHaveAttribute("sandbox", "");
  await expect(
    page.frameLocator(".artifact-page iframe").getByRole("heading", { name: "Ridge loop" }),
  ).toBeVisible();
  await reader.getByRole("tab", { name: "Source" }).click();
  await expect(reader.locator(".code-view")).toContainText("trails.example/ridge-loop");

  await transcript
    .getByRole("button", { name: /^legs\.json, JSON, .* Open in the Work pane\.$/ })
    .click();
  await expect(reader).toHaveAttribute("data-body", "json", { timeout: 30_000 });
  await expect(reader.getByRole("tab", { name: "Preview" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(reader.locator(".code-view[data-highlighted]")).toBeVisible();
  await expect(reader.locator(".code-line")).toHaveCount(lines.length);
  await reader.getByRole("tab", { name: "Source" }).click();
  await expect(reader.locator(".code-line .lc").nth(1)).toHaveText(lines[1]!);

  await transcript
    .getByRole("button", { name: /^stops\.csv, CSV, .* Open in the Work pane\.$/ })
    .click();
  await expect(reader).toHaveAttribute("data-body", "table", { timeout: 30_000 });
  await expect(reader.locator("thead th")).toHaveText(["stop", "km", "note"]);
  await expect(reader.locator("tbody tr").nth(1).locator("td").nth(2)).toHaveText(
    'Best view, "windy"',
  );
  await expect(reader.locator("tbody tr").nth(2).locator("td").nth(2)).toHaveText("");

  expect(windows).toBe(0);
  expect(outside).toEqual([]);
  await callsWithCommands(page, "Bladderwort", "Ridge loop pages", 3);
});

test("F-065 F-115 a bot publishes one React page in chat, saved and restored from the same delivery", async ({
  page,
}) => {
  const bot = await seedBot(HOST, "Verbena");
  const key = await seedTask(HOST, bot, "Study planets");
  madeByBot(bot, {
    "out/study.tsx": `import { useState } from "react";
    export default function Deck(){
      const [flipped,flip]=useState<boolean>(false);
      return <button onClick={()=>flip(!flipped)}>{flipped?"Saturn":"Which planet has Titan?"}</button>
    }`,
  });
  await openTask(page, HOST, "Verbena", "Study planets");
  const field = page.getByTestId("composer-input");
  await field.fill("publish page out/study.tsx");
  await field.press("Enter");
  const post = page.getByTestId("interactive-page");
  const card = post.frameLocator("iframe").getByRole("button");
  await expect(card).toHaveText("Which planet has Titan?", { timeout: 30000 });
  await expect(page.getByTestId("bot-file")).toHaveCount(0);
  await card.click();
  await expect(card).toHaveText("Saturn");
  const [saved] = await Promise.all([
    page.waitForEvent("download"),
    post.getByRole("button", { name: "Save Study session.html" }).click(),
  ]);
  expect(saved.suggestedFilename()).toBe("Study session.html");
  const savedPage = readFileSync(await saved.path(), "utf8");
  expect(savedPage).toContain("Which planet has Titan?");
  expect(savedPage).toContain('name="viewport" content="width=device-width');
  const listed = await handedList(HOST, key);
  expect(listed.files.map(({ name, mimeType }) => [name, mimeType])).toEqual([
    ["Study session.html", "application/vnd.clawtrate.page"],
  ]);
  const pane = page.getByTestId("work-panel");
  if (!(await pane.isVisible())) await page.keyboard.press("ControlOrMeta+\\");
  await pane.getByRole("tab", { name: "Library" }).click();
  await pane
    .getByTestId("sent-in-chat")
    .getByRole("button", { name: /^Study session/ })
    .click();
  await expect(pane.getByText(/This page runs in the conversation/)).toBeVisible();
  await expect(pane.locator("iframe")).toHaveCount(0);
  await expect(card).toHaveText("Saturn");
  await reloadTask(page, "Verbena", "Study planets");
  await expect(card).toHaveText("Which planet has Titan?", { timeout: 30000 });
});

test("#3358: a 5.5 MiB picture the bot hands over draws in the conversation from a reduced copy, never as a file", async ({
  page,
}) => {
  const banner = Buffer.from(bigPicture("small"));
  const botId = await seedBot(HOST, "Clary");
  await seedTask(HOST, botId, "Hike banner");
  madeByBot(botId, { "out/banner.png": banner });
  await openTask(page, HOST, "Clary", "Hike banner");
  await handOver(page, ["out/banner.png"]);
  const shown = page.getByTestId("transcript").getByTestId("picture");
  await expect(shown).toHaveAttribute("data-state", "shown", { timeout: 30_000 });
  // 2400 × 800, drawn 2048 long: a copy this device made, not the whole picture.
  await expect
    .poll(() =>
      shown
        .getByRole("img", { name: PICTURE })
        .evaluate((img: HTMLImageElement) =>
          img.complete ? [img.naturalWidth, img.naturalHeight] : null,
        ),
    )
    .toEqual([2048, 683]);
  await expect(page.getByTestId("transcript").getByTestId("bot-file")).toHaveCount(0);
  // It is drawn again after a reload.
  await reloadTask(page, "Clary", "Hike banner");
  await expect(page.getByTestId("transcript").getByTestId("picture")).toHaveAttribute(
    "data-state",
    "shown",
    { timeout: 30_000 },
  );
  await callsWithCommands(page, "Clary", "Hike banner", 1);
});
