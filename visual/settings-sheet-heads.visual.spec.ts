// The sheets that open from Settings, on made-up bots and subscriptions: each has its title at the
// left, over its own words, and a plain Close beside it, also a sheet that opens elsewhere too. The
// same sheet opened from a bot's own settings keeps its title in the middle.
import { test, type Locator, type Page } from "@playwright/test";
import { engineSubscriptions } from "./engine-subscriptions.ts";
import { contextFor, expect, openFixture, OTTO_DISK, settingsPage, SIZES } from "./fixture.ts";

const SCENE = `scene=main&${OTTO_DISK}&access=admin&engine=on`;

/** One sheet at a time: the query it needs, its page, what opens it there, and the sheet. */
const SHEETS: [string, RegExp, (settings: Locator) => Promise<void>, string][] = [
  ["&teams=none", /^Bot teams/, (page) => page.getByTestId("new-team").click(), "bot-team-sheet"],
  [
    "",
    /^Providers/,
    (page) => page.getByTestId("providers-bot-otto").click({ position: { x: 90, y: 20 } }),
    "runs-on",
  ],
  [
    "&speech=words&speechchoice=on&services=none",
    /^Voice/,
    (page) => page.getByTestId("voice-transcribe").click(),
    "speech-sheet",
  ],
  [
    "&speech=words&speechchoice=on&services=none",
    /^Voice/,
    (page) => page.getByTestId("voice-goes").click(),
    "where-speech-goes",
  ],
  [
    "&wifi=on",
    /^Computers/,
    async (page) => {
      await page.locator('[data-machine="here"] .mh-open').click();
      await page.getByTestId("this-mac-phone").getByRole("button", { name: "Make a code" }).click();
    },
    "this-mac-phone-sheet",
  ],
];

/** Where a sheet's title and Close stand in it. */
const headOf = (sheet: Locator) =>
  sheet.evaluate((dialog) => {
    const box = dialog.getBoundingClientRect();
    const title = dialog.querySelector("h2")!;
    const words = document.createRange();
    words.selectNodeContents(title);
    const text = words.getBoundingClientRect();
    const close = title.parentElement!.querySelector<HTMLElement>('[aria-label="Close"]')!;
    const cross = close.getBoundingClientRect();
    return {
      left: Math.round(text.left - box.left),
      right: Math.round(box.right - cross.right),
      level: Math.abs(text.top + text.height / 2 - cross.top - cross.height / 2) < 1.5,
      size: getComputedStyle(title).fontSize,
      close: getComputedStyle(close).backgroundColor,
    };
  });

async function openAt(page: Page, query: string, name: RegExp) {
  await openFixture(page, `${SCENE}&panel=closed${query}`, "dark");
  await engineSubscriptions(page);
  await page.keyboard.press("ControlOrMeta+,");
  const settings = settingsPage(page);
  await settings.getByRole("button", { name }).first().click();
  return settings;
}

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`Settings' sheets at ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    for (const [query, name, open, id] of SHEETS)
      test(`#5506: ${id} opens from Settings with its title at the left and a plain Close`, async ({
        page,
      }) => {
        await open(await openAt(page, query, name));
        const sheet = page.getByTestId(id);
        await expect(sheet).toBeVisible();
        const head = await headOf(sheet);
        expect(head).toEqual({
          left: expect.any(Number),
          right: size.phone ? 12 : 16,
          level: true,
          size: "19px",
          close: "rgba(0, 0, 0, 0)",
        });
        expect(head.left).toBeGreaterThan(15);
        expect(head.left).toBeLessThan(27);
      });

    test("#5506: the sheet a bot's own settings open keeps its title in the middle", async ({
      page,
    }) => {
      await openFixture(page, `${SCENE}&panel=open&tab=settings`, "dark");
      await engineSubscriptions(page);
      const row = page.getByTestId("bot-settings").getByRole("button", { name: /^Runs on, / });
      await row.click();
      const sheet = page.getByTestId("runs-on");
      await expect(sheet).toBeVisible();
      const middle = await sheet.evaluate((dialog) => {
        const words = document.createRange();
        words.selectNodeContents(dialog.querySelector("h2")!);
        const [text, box] = [words.getBoundingClientRect(), dialog.getBoundingClientRect()];
        return text.left + text.width / 2 - box.left - box.width / 2;
      });
      expect(Math.abs(middle)).toBeLessThan(1);
    });
  });
}
