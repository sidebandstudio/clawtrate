// A document a bot sent in several formats in one message, as the engine recorded it, is one card
// in the conversation: its cover, its name, a chip for each format and a chevron. A file the record
// doesn't group keeps its own card, Save included. Pictures dark at 1440 and phone width, and light
// at 1440: the reply, a chip focused by keyboard, and the earlier guide's card. Then the
// behaviour: what each part opens, the order of the keyboard's stops, and Save from the reader.
// The scene is apps/desktop/src/fixture/bot-files.ts (`artifact-document`), all of it made up.
import { test, type Page } from "@playwright/test";
import {
  contextFor,
  expect,
  openFixture,
  OTTO_DISK,
  pressFileRow,
  settle,
  SIZES,
  type Size,
  type Theme,
} from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;
/** The chat beside the Library where there is room for both; the chat alone on a phone. */
const scene = (size: Size) =>
  `scene=artifact-document&${OTTO_DISK}${size.phone ? "" : "&panel=open&tab=files&files=loaded"}`;

const transcript = (page: Page) => page.getByTestId("transcript");
const card = (page: Page, id: string) =>
  transcript(page).locator(`[data-testid="bot-document"][data-document="${id}"]`);
const report = (page: Page) => card(page, "document-trail-report");
const guide = (page: Page) => card(page, "document-ridge-guide");
const rota = (page: Page) =>
  transcript(page).getByTestId("bot-file").filter({ hasText: "crew-rota.docx" });
const chip = (page: Page, name: string) =>
  report(page).getByRole("button", { name: `Preview ${name} from chat`, exact: true });
const reader = (page: Page) => page.getByTestId("artifact-reader");

/** Its cover drawn: the first page of its PDF, decoded. */
async function covered(page: Page, document: ReturnType<typeof card>) {
  const img = document.locator(".bot-document-cover img.file-thumb");
  await expect(img).toBeVisible();
  await expect
    .poll(() => img.evaluate((each: HTMLImageElement) => each.complete && each.naturalWidth > 0))
    .toBe(true);
}

async function open(page: Page, size: Size, theme: Theme = "dark") {
  await openFixture(page, scene(size), theme);
  await expect(report(page)).toBeVisible();
  await covered(page, report(page));
}

/** Nothing hovered or focused, the page drawn. */
async function rest(page: Page) {
  await page.mouse.move(0, 0);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await settle(page);
}

for (const [size, theme] of [
  [WIDE, "dark"],
  [WIDE, "light"],
  [PHONE, "dark"],
] as const) {
  test.describe(`chat document ${theme} ${size.name}`, () => {
    test.use(contextFor(size, theme));

    test("a document in PDF and Word is one card beside the rota's own card; matches its baseline", async ({
      page,
    }) => {
      await open(page, size, theme);
      await expect(report(page).locator(".bot-document-name")).toHaveText("Trail report");
      await expect(report(page).locator(".file-format-word")).toHaveText(["PDF", "Word"]);
      await expect(
        transcript(page).getByTestId("bot-file").filter({ hasText: "trail-report" }),
      ).toHaveCount(0);
      await expect(rota(page).getByRole("button", { name: "Save crew-rota.docx" })).toBeVisible();
      await rest(page);
      await expect(page).toHaveScreenshot(`chat-document-${theme}-${size.name}.png`);
    });
  });
}

for (const size of [WIDE, PHONE]) {
  test.describe(`chat document states dark ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("a chip focused by keyboard marks the card; matches its baseline", async ({ page }) => {
      await open(page, size);
      await rest(page);
      await report(page).locator(".bot-document-name").focus();
      await page.keyboard.press("Tab");
      await expect(chip(page, "trail-report.pdf")).toBeFocused();
      await expect(report(page)).toHaveCSS("border-top-color", await accent(page));
      await settle(page);
      await expect(page).toHaveScreenshot(`chat-document-chip-focus-dark-${size.name}.png`);
    });

    test("the earlier guide is one card of its own; matches its baseline", async ({ page }) => {
      await open(page, size);
      await guide(page).scrollIntoViewIfNeeded();
      await covered(page, guide(page));
      await expect(guide(page).locator(".bot-document-name")).toHaveText("Ridge loop guide");
      await expect(guide(page).locator(".file-format-word")).toHaveText(["PDF", "Word"]);
      await rest(page);
      await expect(guide(page)).toBeInViewport();
      await expect(page).toHaveScreenshot(`chat-document-earlier-dark-${size.name}.png`);
    });

    test("each chip opens its own format, and the reader saves it: two presses from the card", async ({
      page,
    }) => {
      await open(page, size);
      for (const name of ["trail-report.pdf", "trail-report.docx"]) {
        await pressFileRow(page, chip(page, name));
        await expect(reader(page).getByRole("heading", { name })).toBeVisible();
        await expect(reader(page).getByRole("button", { name: `Save ${name}` })).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(reader(page)).toBeHidden();
      }
    });
  });
}

test.describe("chat document behaviour", () => {
  test.use(contextFor(WIDE, "dark"));

  test("the cover, the name and the chevron open the first format; the cover is no stop of its own", async ({
    page,
  }) => {
    await open(page, WIDE);
    const cover = report(page).getByRole("button", { name: "Preview Trail report", exact: true });
    await expect(cover).toHaveAttribute("tabindex", "-1");
    for (const part of [
      cover,
      report(page).getByRole("button", { name: "Trail report", exact: true }),
      report(page).getByRole("button", { name: "Open Trail report in the panel", exact: true }),
    ]) {
      await pressFileRow(page, part);
      await expect(reader(page).getByRole("heading", { name: "trail-report.pdf" })).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(reader(page)).toBeHidden();
    }
  });

  test("the keyboard goes name, each chip in the order sent, then the chevron", async ({
    page,
  }) => {
    await open(page, WIDE);
    await report(page).locator(".bot-document-name").focus();
    for (const name of [
      "Preview trail-report.pdf from chat",
      "Preview trail-report.docx from chat",
      "Open Trail report in the panel",
    ]) {
      await page.keyboard.press("Tab");
      await expect(report(page).getByRole("button", { name, exact: true })).toBeFocused();
    }
    await expect(chip(page, "trail-report.docx")).toHaveAttribute("title", /\d/);
  });

  test("Show in chat from a format comes back to its card", async ({ page }) => {
    await open(page, WIDE);
    await pressFileRow(page, chip(page, "trail-report.docx"));
    await expect(reader(page).getByRole("heading", { name: "trail-report.docx" })).toBeVisible();
    await reader(page).getByRole("button", { name: "Show in chat" }).click();
    await expect(report(page)).toBeFocused();
    await expect(report(page)).toBeInViewport();
  });
});

/** The accent, as the page draws it. */
const accent = (page: Page) =>
  page.evaluate(() => {
    const probe = document.createElement("span");
    probe.style.color = "var(--accent)";
    document.body.append(probe);
    const color = getComputedStyle(probe).color;
    probe.remove();
    return color;
  });
