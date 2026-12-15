// A file or a picture a bot hands over on the engine, against approved baselines, dark, at 1440 and
// at phone width: its message with a picture and with a file, the picture opened in the viewer and
// the file opened in the Work pane. The item is the engine client's fold of a bot's `send_file`
// message (packages/engine-client/src/fold/transcript.ts); the fixture answers its reads.
import { test, type Page } from "@playwright/test";
import type { ClawtrateState, TranscriptItem } from "../packages/core/src/index.ts";
import { contextFor, expect, openFixture, settle, SIZES } from "./fixture.ts";
import { OPEN, TASK, onEngine, type Fixture } from "./link-chips-helpers.ts";

/** An id the fixture's file read answers with a short Markdown report. */
const REPORT = "artifact_managed_media_2f6c1d0a-7b3e-4c59-8e21-5a9d0b7c3e14";

/** A bot's message at the end of the task, handing over a picture or a file, as the engine folds it. */
async function handedOver(page: Page, kind: "picture" | "file") {
  await onEngine(page);
  await page.evaluate(
    ({ task, kind, report }) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state: ClawtrateState) => {
        const transcript = state.transcripts[task]!;
        const id = `handed-${kind}`;
        const sentAt = (transcript.items.at(-1)?.timestamp ?? 0) + 60_000;
        const sent = { sentAt, messageId: id };
        const item: TranscriptItem = {
          id,
          role: "assistant",
          timestamp: sentAt,
          blocks: [
            {
              kind: "text",
              text: kind === "picture" ? "Here is the disk chart." : "Here is the report.",
              messageId: id,
            },
          ],
          model: null,
          messageId: id,
          ...(kind === "picture"
            ? {
                pictures: [
                  {
                    artifactId: "0b1c2d3e-4f50-4617-8293-a4b5c6d7e8f9",
                    alt: "disk-chart.png",
                    prompt: null,
                    mimeType: "image/png",
                    width: null,
                    height: null,
                    sizeBytes: 48_213,
                    ...sent,
                  },
                ],
              }
            : {
                files: [
                  {
                    artifactId: report,
                    name: "disk-report.md",
                    mimeType: "text/plain",
                    sizeBytes: 1_208,
                    ...sent,
                  },
                ],
              }),
        };
        return {
          ...state,
          transcripts: {
            ...state.transcripts,
            [task]: { ...transcript, items: [...transcript.items, item] },
          },
        };
      });
    },
    { task: TASK, kind, report: REPORT },
  );
}

const picture = (page: Page) => page.getByTestId("picture");
const file = (page: Page) =>
  page.getByTestId("bot-file").filter({ has: page.getByText("disk-report.md", { exact: true }) });

/** Nothing hovered or focused, so a picture shows only what stays on screen. */
async function rest(page: Page) {
  await page.mouse.move(0, 0);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await settle(page);
}

async function shownPicture(page: Page) {
  await handedOver(page, "picture");
  await expect(picture(page)).toHaveAttribute("data-state", "shown");
  await expect
    .poll(() =>
      picture(page)
        .getByRole("img")
        .evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0),
    )
    .toBe(true);
}

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`A bot's handed-over file on the engine at ${size.name}`, () => {
    test.use(contextFor(size));

    test("a bot's message with a picture", async ({ page }) => {
      await openFixture(page, OPEN);
      await shownPicture(page);
      await picture(page).scrollIntoViewIfNeeded();
      await rest(page);
      await expect(page).toHaveScreenshot(`engine-handed-picture-dark-${size.name}.png`);
    });

    test("F-635: Sent in chat lists a picture once and finds it by name", async ({ page }) => {
      await openFixture(page, `${OPEN}&files=many`);
      await shownPicture(page);
      await page.getByRole("button", { name: "Show work panel" }).click();
      await page.getByRole("tab", { name: "Files" }).click();
      const filter = page.getByRole("searchbox", { name: "Filter this task's files by name" });
      const names = page.getByTestId("sent-in-chat").locator(".file-name");
      await expect(filter).toBeVisible();
      await expect(names).toHaveText(["disk-chart.png"]);
      await rest(page);
      await expect(page).toHaveScreenshot(`engine-handed-list-dark-${size.name}.png`);
      await filter.fill("disk-chart");
      await expect(names).toHaveText(["disk-chart.png"]);
      await expect(page.locator(".files-filter [role=status]")).toHaveText(/^1 of \d+ files$/);
      await rest(page);
      await expect(page).toHaveScreenshot(`engine-handed-filter-dark-${size.name}.png`);
    });

    test("a bot's message with a file", async ({ page }) => {
      await openFixture(page, OPEN);
      await handedOver(page, "file");
      await expect(file(page)).toBeVisible();
      await file(page).scrollIntoViewIfNeeded();
      await rest(page);
      await expect(page).toHaveScreenshot(`engine-handed-file-dark-${size.name}.png`);
    });

    test("the picture opened", async ({ page }) => {
      await openFixture(page, OPEN);
      await shownPicture(page);
      await picture(page).getByRole("img").click();
      const viewer = page.getByTestId("picture-viewer");
      await expect(viewer).toBeVisible();
      await rest(page);
      await expect(page).toHaveScreenshot(`engine-handed-picture-open-dark-${size.name}.png`);
    });

    test("the file opened", async ({ page }) => {
      await openFixture(page, OPEN);
      await handedOver(page, "file");
      await file(page).locator(".bot-file-open").click();
      const reader = page.getByTestId("artifact-reader");
      await expect(reader).toBeVisible();
      await expect(reader).toContainText("disk-report.md");
      await rest(page);
      await expect(page).toHaveScreenshot(`engine-handed-file-open-dark-${size.name}.png`);
    });
  });
}
