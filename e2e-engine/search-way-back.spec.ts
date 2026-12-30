// The way back from a result opened from Search (#4069), on an engine of this file's own: over the
// top of the chat the result is in, one pill names the chat it was opened from and goes back to it
// at the reading place left, its unsent words as they were. It goes once pressed, once a message is
// sent there or once another chat is opened; scrolling and Show it leave it. With
// CLAWTRATE_SEARCH_PICTURES set to a folder, it is saved there as pictures.
import { expect, test, type Page } from "@playwright/test";
import { SAID, startScriptEngine, TIDES, type ScriptEngine } from "./script-engine.ts";
import {
  composer,
  field,
  found,
  land,
  longEnds,
  openBot,
  palette,
  picture,
  rows,
  say,
  search,
  SIZES,
  transcript,
} from "./searching.ts";
import { PNG, seedArchive, seedBot, seedTask } from "./seed.ts";
import { settingsPage } from "./settings-page.ts";
import { openViewer } from "./viewer.ts";

const LONG_NAME =
  "Compare the three quotes for the studio roof and write to the builder before Friday";
const DRAFT = "Not sent yet — two lines\nand a space  ";

let own: ScriptEngine;
let heron: string;

test.describe.configure({ mode: "serial" });
test.beforeAll(async () => {
  own = await startScriptEngine();
  heron = await seedBot(own.url, "Heron");
});
test.afterAll(async () => own?.stop());

const pill = (page: Page) => transcript(page).locator("..").getByTestId("way-back");
const title = (page: Page) => page.locator(".title-pill-task");
const tasks = (page: Page) => page.getByRole("list", { name: "Heron's tasks" });

/** Two frames on: what a landing or a return draws is drawn by then. */
const frames = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
  );

/** Scrolls the chat to the middle of its long answer, as a reader would. */
async function readBack(page: Page) {
  await transcript(page).hover();
  await page.mouse.wheel(0, -1700);
  await expect(page.getByTestId("jump-latest")).toBeVisible();
  await frames(page);
}

/** The line of the long answer drawn at the reading line, and how far from the line it is. */
const place = (page: Page) =>
  transcript(page).evaluate((scroller) => {
    const inner = scroller.firstElementChild!;
    const line =
      scroller.getBoundingClientRect().top + Number.parseFloat(getComputedStyle(inner).paddingTop);
    const walker = document.createTreeWalker(inner, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const range = document.createRange();
      range.selectNodeContents(node);
      for (const said of node.textContent!.matchAll(/Line \d{3}/g)) {
        range.setStart(node, said.index);
        range.setEnd(node, said.index + said[0].length);
        const { top } = range.getBoundingClientRect();
        if (top >= line) return { said: said[0], from: top - line };
      }
    }
    return null;
  });

async function samePlace(page: Page, was: Awaited<ReturnType<typeof place>>) {
  expect(was).not.toBeNull();
  await expect.poll(async () => (await place(page))?.said).toBe(was!.said);
  expect(Math.abs((await place(page))!.from - was!.from)).toBeLessThanOrEqual(1);
}

test("#4069: the chats, typed in", async ({ page }) => {
  for (const [name, said] of [
    ["Main", "Water the ferns on Monday."],
    [LONG_NAME, "What did the first builder quote?"],
    ["Harbour walk", "The kingfisher was by the second lock."],
  ] as const) {
    if (name !== "Main") await seedTask(own.url, heron, name);
    await openBot(page, own.url, "Heron", name);
    await say(page, said);
    await expect(transcript(page).getByText("Hello from the scripted bot.")).toHaveCount(1);
    await say(page, "Give me the long answer");
    await expect(longEnds(page)).toHaveCount(1);
  }
});

test("#4069: from a result, one pill goes back to the chat it was opened from, at the place left, its unsent words kept", async ({
  page,
}) => {
  for (const { width, height, name: size } of SIZES) {
    for (const [chat, label] of [
      ["Main", "Back to Heron"],
      [LONG_NAME, `Back to ${LONG_NAME}`],
    ] as const) {
      await openBot(page, own.url, "Heron", chat);
      await page.setViewportSize({ width, height });
      await composer(page).fill(DRAFT);
      await readBack(page);
      const was = await place(page);
      await land(page, "kingfisher");
      await expect(title(page)).toHaveText("Harbour walk");
      await expect(pill(page)).toHaveText(label);
      await expect(pill(page)).toHaveAccessibleName(label);
      const box = (await pill(page).boundingBox())!;
      const view = (await transcript(page).boundingBox())!;
      const header = (await page.locator(".title-pill").boundingBox())!;
      // One line, centred over the messages, clear of the header and inside the view.
      expect(box.height).toBeLessThanOrEqual(44);
      expect(Math.abs(box.x + box.width / 2 - (view.x + view.width / 2))).toBeLessThanOrEqual(1);
      expect(box.y).toBeGreaterThanOrEqual(header.y + header.height);
      expect(box.x).toBeGreaterThanOrEqual(view.x);
      if (size === "1440") {
        await picture(page, chat === "Main" ? "way-back" : "way-back-long-name");
        await page.setViewportSize({ width, height });
      }
      // Scrolling leaves it.
      await transcript(page).hover();
      await page.mouse.wheel(0, 600);
      await frames(page);
      await expect(pill(page)).toHaveCount(1);
      await pill(page).click();
      await expect(pill(page)).toHaveCount(0);
      await expect(transcript(page)).toBeFocused();
      await expect(composer(page)).toHaveValue(DRAFT);
      if (chat === "Main") await expect(title(page)).toHaveCount(0);
      else await expect(title(page)).toHaveText(chat);
      await samePlace(page, was);
    }
  }
});

test("#4069: a result in the same chat goes back to where the reader was, or to the latest message", async ({
  page,
}) => {
  await openBot(page, own.url, "Heron", "Harbour walk");
  await land(page, "kingfisher");
  await expect(pill(page)).toHaveText("Back to where you were");
  await pill(page).click();
  await expect(longEnds(page)).toBeInViewport();
  await expect(found(page)).toHaveCount(0);
  await readBack(page);
  const was = await place(page);
  await land(page, "kingfisher");
  await pill(page).click();
  await expect(pill(page)).toHaveCount(0);
  await samePlace(page, was);
});

test("#4069: a second result keeps the way back to the first chat, and Show it leaves it", async ({
  page,
}) => {
  await openBot(page, own.url, "Heron", LONG_NAME);
  await land(page, "kingfisher");
  await search(page, "Water the ferns on Monday");
  await rows(page).first().click();
  await expect(palette(page)).toHaveCount(0);
  await expect(title(page)).toHaveCount(0);
  await expect(pill(page)).toHaveText(`Back to ${LONG_NAME}`);
  await search(page, "long answer");
  await rows(page)
    .filter({ hasText: "Give me the long answer" })
    .filter({ hasText: "Harbour walk" })
    .click();
  await expect(palette(page)).toHaveCount(0);
  await transcript(page).getByRole("button", { name: "Show it" }).click();
  await expect(page.getByTestId("newer-note")).toHaveCount(0);
  await expect(pill(page)).toHaveText(`Back to ${LONG_NAME}`);
});

test("#4069: the way back goes once a message is sent, another chat is opened or its chat is gone", async ({
  page,
}) => {
  await openBot(page, own.url, "Heron", "Main");
  await land(page, "kingfisher");
  await expect(pill(page)).toHaveCount(1);
  await tasks(page).getByRole("button", { name: LONG_NAME, exact: true }).click();
  await expect(title(page)).toHaveText(LONG_NAME);
  await expect(pill(page)).toHaveCount(0);
  await tasks(page).getByRole("button", { name: "Harbour walk", exact: true }).click();
  await expect(title(page)).toHaveText("Harbour walk");
  await expect(pill(page)).toHaveCount(0);

  await openBot(page, own.url, "Heron", "Main");
  await land(page, "kingfisher");
  await expect(pill(page)).toHaveCount(1);
  await say(page, "Thanks for the walk.");
  await expect(pill(page)).toHaveCount(0);

  const passing = await seedTask(own.url, heron, "Passing thought");
  await openBot(page, own.url, "Heron", "Passing thought");
  await land(page, "kingfisher");
  await expect(pill(page)).toHaveText("Back to Passing thought");
  await seedArchive(own.url, passing);
  await expect(pill(page)).toHaveCount(0);
});

test("#4069: a result opened from Settings has no way back", async ({ page }) => {
  await openBot(page, own.url, "Heron", "Main");
  await page.keyboard.press("ControlOrMeta+,");
  await expect(settingsPage(page).first()).toBeVisible();
  await land(page, "kingfisher");
  await expect(title(page)).toHaveText("Harbour walk");
  await expect(pill(page)).toHaveCount(0);
});

const task = (page: Page, name: string) =>
  tasks(page).getByTestId("task").filter({ hasText: name });

/** A chat of its own whose bot is still at work, left for a result. */
async function leaveWorking(page: Page, name: string) {
  const key = await seedTask(own.url, heron, name);
  await openBot(page, own.url, "Heron", name);
  await say(page, "Please check this task slowly");
  // Its first words are said, and nothing more comes until the check lets it go on.
  await expect(transcript(page).getByText(SAID.readOwnFirst, { exact: true })).toHaveCount(1);
  await land(page, "kingfisher");
  await expect(pill(page)).toHaveText(`Back to ${name}`);
  await expect(task(page, name)).not.toHaveAttribute("data-unread", "true");
  return key;
}

test("#4069: a reply in the chat left for a result marks it unread, and going back reads it", async ({
  page,
}) => {
  await leaveWorking(page, "Fern count");
  own.release();
  await expect(task(page, "Fern count")).toHaveAttribute("data-unread", "true");
  await expect(pill(page)).toHaveCount(1);
  await pill(page).click();
  await expect(transcript(page).getByText(SAID.readOwn, { exact: true })).toHaveCount(1);
  await tasks(page).getByRole("button", { name: LONG_NAME, exact: true }).click();
  await expect(title(page)).toHaveText(LONG_NAME);
  await expect(task(page, "Fern count")).not.toHaveAttribute("data-unread", "true");
});

test("#4069: the chat left for a result is closed once the way back goes, and a reply there marks it unread", async ({
  page,
}) => {
  await leaveWorking(page, "Moss count");
  // One chat more than the list shows at first: the oldest of them is behind Show 1 more.
  await tasks(page).getByRole("button", { name: "Show 1 more" }).click();
  await tasks(page).getByRole("button", { name: LONG_NAME, exact: true }).click();
  await expect(pill(page)).toHaveCount(0);
  await expect(longEnds(page)).toHaveCount(1);
  // Drawn from the engine's answer, which comes after what the page sent before asking for it.
  await tasks(page).getByRole("button", { name: "Harbour walk", exact: true }).click();
  await expect(transcript(page).getByText("The kingfisher was by the second lock.")).toHaveCount(1);
  own.release();
  await expect(task(page, "Moss count")).toHaveAttribute("data-unread", "true");
});

test("#4271: the way back is at the same text when Show all, opened above it in the same message, is closed again", async ({
  page,
}) => {
  // A bot of its own: the other checks press chats in Heron's list.
  const egret = await seedBot(own.url, "Egret");
  await seedTask(own.url, egret, "Tide table");
  await openBot(page, own.url, "Egret", "Tide table");
  await say(page, TIDES.ask);
  await expect(longEnds(page)).toHaveCount(1);
  const showAll = transcript(page).getByRole("button", { name: "Show all 120 lines" });
  for (const { width, height } of SIZES) {
    await openBot(page, own.url, "Egret", "Tide table");
    await page.setViewportSize({ width, height });
    await showAll.click();
    await expect(showAll).toHaveCount(0);
    await page.getByTestId("jump-latest").click();
    await expect(longEnds(page)).toBeInViewport();
    await readBack(page);
    const was = await place(page);
    await land(page, "kingfisher");
    await pill(page).click();
    await expect(showAll).toHaveCount(1);
    await samePlace(page, was);

    // Read in what Show all opened, which is out of sight again: the text before it is there.
    await showAll.click();
    // "060" is a word of its own only there: the long answer's lines are whole sentences.
    await transcript(page)
      .getByText("060", { exact: true })
      .evaluate((word) => {
        const scroller = word.closest(".transcript")!;
        scroller.scrollTop +=
          word.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 200;
      });
    await frames(page);
    await expect(transcript(page).getByText(TIDES.intro)).not.toBeInViewport();
    await land(page, "kingfisher");
    await pill(page).click();
    await expect(showAll).toHaveCount(1);
    await expect(transcript(page).getByText(TIDES.intro)).toBeInViewport();
  }
});

for (const reading of [false, true]) {
  const other = reading ? "another window is reading" : "no other window is reading";
  test(`#6366: a reply while Search covers the chat and ${other}`, async ({ page }) => {
    const name = reading ? "Garden plans" : "Garden notes";
    const key = await seedTask(own.url, heron, name);
    await openBot(page, own.url, "Heron", name);
    await say(page, "Please check this task slowly");
    await expect(transcript(page).getByText(SAID.readOwnFirst, { exact: true })).toHaveCount(1);
    const viewer = await openViewer(own.url);
    const row = () => viewer.state().tasksByBot[heron]?.find((each) => each.key === key);
    try {
      if (reading) await viewer.call({ type: "openSession", key });
      await search(page, name);
      await field(page).clear();
      own.release();
      await expect(transcript(page).getByText(SAID.readOwn, { exact: true })).toHaveCount(1);
      await expect.poll(() => row()?.status).toBe("done");
      await expect.poll(() => row()?.unread).toBe(!reading);
      if (!reading) {
        await palette(page).getByRole("button", { name: "Unread" }).click();
        await expect(palette(page).getByRole("option").filter({ hasText: name })).toBeVisible();
        await page.keyboard.press("Escape");
      }
      await page.keyboard.press("Escape");
      await expect(palette(page)).toHaveCount(0);
      await expect.poll(() => row()?.unread).toBe(false);
    } finally {
      viewer.close();
    }
  });
}

test("#6366: the way back leaves a reply read when another window is reading", async ({ page }) => {
  const key = await leaveWorking(page, "Herb count");
  const viewer = await openViewer(own.url);
  const row = () => viewer.state().tasksByBot[heron]?.find((each) => each.key === key);
  try {
    await viewer.call({ type: "openSession", key });
    own.release();
    await expect.poll(() => row()?.status).toBe("done");
    await pill(page).click();
    await expect(transcript(page).getByText(SAID.readOwn, { exact: true })).toHaveCount(1);
    expect(row()?.unread).toBe(false);
    expect(row()?.unreadMarker).toBeFalsy();
  } finally {
    viewer.close();
  }
});

for (const cover of [
  "closing Search into Settings",
  "a hidden tab",
  "the Work drawer",
  "a picture",
]) {
  test(`#6366: ${cover} leaves a new reply unread`, async ({ page }) => {
    const name = `Rose count (${cover})`;
    const key = await seedTask(own.url, heron, name);
    await openBot(page, own.url, "Heron", name);
    await say(page, "Please check this task slowly");
    await expect(transcript(page).getByText(SAID.readOwnFirst, { exact: true })).toHaveCount(1);
    if (cover === "a hidden tab") {
      await page.evaluate(() => {
        Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await frames(page);
    } else if (cover === "a picture") {
      await page.locator('.composer input[type="file"]').setInputFiles({
        name: "rose.png",
        mimeType: "image/png",
        buffer: Buffer.from(PNG.split(",")[1]!, "base64"),
      });
      await page.getByRole("button", { name: "Open rose.png larger" }).click();
      await expect(page.getByTestId("picture-viewer")).toBeVisible();
    } else if (cover === "the Work drawer") {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.getByRole("button", { name: "Show work panel" }).click();
      await expect(page.getByTestId("work-panel")).toHaveAttribute("role", "dialog");
    } else {
      await page.keyboard.press("ControlOrMeta+,");
      await expect(settingsPage(page).first()).toBeVisible();
      await search(page, name);
      await page.keyboard.press("Escape");
      await expect(palette(page)).toHaveCount(0);
    }
    const viewer = await openViewer(own.url);
    const row = () => viewer.state().tasksByBot[heron]?.find((each) => each.key === key);
    try {
      own.release();
      await expect.poll(() => row()?.status).toBe("done");
      expect(row()?.unread).toBe(true);
    } finally {
      viewer.close();
    }
  });
}
