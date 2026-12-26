// A Word document a bot hands over, opened in the Work pane (F-650): the report just opened, its
// table and picture, the line over a document with what its preview leaves out, and one that can't
// be read. Find, the outline, a link and the picture larger work on it as on a report. Dark, at
// 1440 and phone width. The scene is `artifact-word` (apps/desktop/src/fixture/bot-files.ts); its
// documents are made up and built in plain code (packages/ui/test/docx-fixtures.ts).
import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;

const open = (page: Page) =>
  openFixture(page, `scene=artifact-word&${OTTO_DISK}&panel=closed`, "dark");
const reader = (page: Page) => page.getByTestId("artifact-reader");
const opener = (page: Page, name: string) =>
  page
    .getByTestId("bot-file")
    .filter({ has: page.getByText(name, { exact: true }) })
    .locator(".bot-file-open");

/** Open `name` in the pane and wait for it, with nothing hovered or focused. */
async function show(page: Page, name: string, body: "docx" | "none") {
  await opener(page, name).scrollIntoViewIfNeeded();
  await opener(page, name).click();
  await expect(reader(page)).toHaveAttribute("data-state", "content");
  await expect(reader(page)).toHaveAttribute("data-body", body);
  if (body === "docx")
    await expect
      .poll(() =>
        reader(page)
          .locator("img")
          .evaluateAll((images: HTMLImageElement[]) => images.every((img) => img.complete)),
      )
      .toBe(true);
  await page.mouse.move(0, 0);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await settle(page);
}

for (const size of [WIDE, PHONE]) {
  test.describe(`word document ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("F-650: a Word report just opened matches its baseline", async ({ page }) => {
      await open(page);
      await show(page, "trail-report.docx", "docx");
      await expect(
        reader(page).getByRole("heading", { name: "Trail maintenance report" }),
      ).toBeVisible();
      await expect(page).toHaveScreenshot(`word-report-dark-${size.name}.png`);
    });

    test("F-650: the report's table and picture match their baseline", async ({ page }) => {
      await open(page);
      await show(page, "trail-report.docx", "docx");
      await reader(page).getByRole("heading", { name: "Costs" }).scrollIntoViewIfNeeded();
      await reader(page)
        .getByRole("heading", { name: "Costs" })
        .evaluate((heading) => heading.scrollIntoView({ block: "start" }));
      await settle(page);
      await expect(page).toHaveScreenshot(`word-report-table-dark-${size.name}.png`);
    });

    test("F-650: a document with changes, a comment, a text box and a chart says once what it leaves out", async ({
      page,
    }) => {
      await open(page);
      await show(page, "crew-rota.docx", "docx");
      await expect(reader(page).getByTestId("docx-left")).toHaveText(
        "Tracked changes are shown as accepted. This preview leaves out its comments, text boxes and charts.",
      );
      await expect(page).toHaveScreenshot(`word-left-dark-${size.name}.png`);
    });

    test("F-650: a document that can't be read falls back to its facts and one sentence", async ({
      page,
    }) => {
      await open(page);
      await show(page, "old-minutes.docx", "none");
      await expect(reader(page).getByTestId("artifact-cannot")).toContainText(
        "This Word document can't be shown here. Save gives the file as it is.",
      );
      await expect(page).toHaveScreenshot(`word-fallback-dark-${size.name}.png`);
    });

    test("#1558: a .docx served as an unreadable spreadsheet names the spreadsheet in both places", async ({
      page,
    }) => {
      await open(page);
      await page.evaluate(() => {
        type Read = { status: string; bytes: number; transfer: object };
        type Fixture = { invoke(command: { type: string }): Promise<Read> };
        const fixture = (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture;
        const invoke = fixture.invoke.bind(fixture);
        fixture.invoke = async (command) => {
          const answer = await invoke(command);
          if (command.type !== "readChatFile" || answer.status !== "content") return answer;
          return {
            ...answer,
            mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            transfer: { ...answer.transfer, data: btoa("x".repeat(answer.bytes)) },
          };
        };
      });
      await show(page, "old-minutes.docx", "none");
      const fallback = reader(page).getByTestId("artifact-cannot");
      await expect(fallback.getByText("Spreadsheet", { exact: true })).toBeVisible();
      await expect(reader(page)).toHaveScreenshot(`word-as-sheet-dark-${size.name}.png`);
      await expect(fallback).toContainText("This spreadsheet can't be shown here.");
    });
  });
}

test.describe("word document behaviour", () => {
  test.use(contextFor(WIDE, "dark"));

  test("F-650: Find, the outline, the link and the picture work on a Word document as on a report", async ({
    page,
  }) => {
    await open(page);
    await show(page, "trail-report.docx", "docx");
    // Its facts, behind the head's "i", name its kind.
    const about = reader(page).getByRole("button", { name: "About trail-report.docx" });
    await about.click();
    await expect(reader(page).locator(".info-tip-card")).toContainText(/Type\s*Word document/);
    await about.click();
    await expect(reader(page).locator(".info-tip-card")).toBeHidden();
    // Find marks what the reader drew.
    await reader(page).getByRole("button", { name: "Find in this file" }).click();
    // The field takes focus on the next frame: typed before it, the first letter would be lost.
    await expect(reader(page).locator(".reader-find input")).toBeFocused();
    await page.keyboard.type("bridge");
    await expect(reader(page).locator(".reader-find")).toContainText("1 of 3");
    await page.keyboard.press("Escape");
    // The outline lists its headings.
    await reader(page).getByRole("button", { name: "Outline" }).click();
    await expect(page.getByRole("menuitem")).toHaveText([
      "Trail maintenance report",
      "What we found",
      "Work, in order",
      "Costs",
      "Next walk",
    ]);
    await page.keyboard.press("Escape");
    // A link opens as a Markdown link does; nothing in the document is markup.
    const link = reader(page).getByRole("link", { name: "the trail page" });
    await expect(link).toHaveAttribute("href", "https://trails.example/ridge-loop");
    await expect(link).toHaveAttribute("target", "_blank");
    await expect(
      reader(page).locator(".reader-preview").locator("script, iframe, object, embed, style"),
    ).toHaveCount(0);
    // The picture, from the bytes inside the file, opens larger.
    const picture = reader(page).getByRole("img", {
      name: "The fern gully bridge, with its two cracked boards",
    });
    expect(await picture.getAttribute("src")).toMatch(/^data:image\/png;base64,/);
    await picture.click();
    await expect(page.getByTestId("picture-viewer")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("picture-viewer")).toHaveCount(0);
  });

  test("#1512: the picture's More shows with the pointer on it, inside the picture", async ({
    page,
  }) => {
    await open(page);
    await show(page, "trail-report.docx", "docx");
    const picture = reader(page).locator(".docx-picture").first();
    await picture.scrollIntoViewIfNeeded();
    const more = picture.locator(".picture-more");
    await expect(more).toHaveCSS("opacity", "0");
    await picture.hover();
    await expect(more).toHaveCSS("opacity", "1");
    const [around, button] = [(await picture.boundingBox())!, (await more.boundingBox())!];
    expect(button.x).toBeGreaterThanOrEqual(around.x);
    expect(button.y).toBeGreaterThanOrEqual(around.y);
    expect(button.x + button.width).toBeLessThanOrEqual(around.x + around.width);
    expect(button.y + button.height).toBeLessThanOrEqual(around.y + around.height);
  });

  test("F-650: a Word document reopens at the block that was at the top", async ({ page }) => {
    await open(page);
    await show(page, "trail-report.docx", "docx");
    const blocks = ".reader-preview .docx-sheet > *";
    const topBlock = () =>
      page.evaluate((marks) => {
        const edge = document.querySelector(".work-sections")!.getBoundingClientRect().top;
        return [...document.querySelectorAll(marks)].findIndex(
          (mark) => mark.getBoundingClientRect().bottom > edge + 1,
        );
      }, blocks);
    // "What we found" at the top of the pane, as a person scrolling there.
    const found = await page.evaluate(
      (marks) =>
        [...document.querySelectorAll(marks)].findIndex(
          (each) => each.textContent === "What we found",
        ),
      blocks,
    );
    await page.evaluate(
      ([marks, at]) => {
        const scroller = document.querySelector<HTMLElement>(".work-sections")!;
        const mark = document.querySelectorAll(marks!)[Number(at)]!;
        scroller.scrollTop +=
          mark.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
      },
      [blocks, String(found)] as const,
    );
    await settle(page);
    await expect.poll(topBlock).toBe(found);
    await page.getByRole("button", { name: "Close work panel" }).click();
    await page.keyboard.press("ControlOrMeta+\\");
    await expect(reader(page).getByRole("heading", { name: "What we found" })).toBeVisible();
    await expect.poll(topBlock).toBe(found);
  });
});
