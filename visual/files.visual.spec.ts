// The Work pane's Files tab (work-pane.md, Part 1) against approved baselines,
// in light and dark at 1440, 1100 and 800 px and at phone width: the two
// lists, an opened text file, markdown, a picture, a file over the limit with
// its reason, one no reader sends, the comparison, loading and failure, and
// the tab bar where its tabs scroll.
import { test, type Page } from "@playwright/test";
import type { BridgeCommand, TaskFileList } from "../packages/core/src/index.ts";
import { contextFor, expect, openFixture, settle, SIZES, THEMES } from "./fixture.ts";
import { FILES, filesPanel, listed, openRow } from "./files-helpers.ts";

type Scene = { name: string; query: string; ready: (page: Page) => Promise<void> };

const SCENES: Scene[] = [
  { name: "files-list", query: `${FILES}&files=loaded`, ready: listed },
  {
    name: "files-markdown",
    query: `${FILES}&files=loaded`,
    ready: async (page) => {
      await listed(page);
      await openRow(page, "disk-2026-11-16.md");
      await expect(page.locator(".reader-preview")).toBeVisible();
    },
  },
  {
    name: "files-source",
    query: `${FILES}&files=loaded`,
    ready: async (page) => {
      await listed(page);
      await openRow(page, "media-box.md");
      await page.getByRole("tab", { name: "Source" }).click();
      await expect(page.locator(".code-view")).toBeVisible();
    },
  },
  {
    name: "files-picture",
    query: `${FILES}&files=loaded`,
    ready: async (page) => {
      await listed(page);
      await openRow(page, "usage.png");
      await expect(page.locator(".reader-image img")).toBeVisible();
      await page.locator(".reader-image img").evaluate((img: HTMLImageElement) => img.decode());
    },
  },
  {
    name: "files-too-large",
    query: `${FILES}&files=loaded`,
    ready: async (page) => {
      await listed(page);
      await openRow(page, "transcode.log");
      await expect(page.getByTestId("reader-cannot")).toBeVisible();
    },
  },
  {
    name: "files-cannot-show",
    query: `${FILES}&files=loaded`,
    ready: async (page) => {
      await listed(page);
      await openRow(page, "receipts.pdf");
      await expect(page.getByTestId("reader-cannot")).toBeVisible();
    },
  },
  {
    name: "files-changes",
    query: `gateway=on&${FILES}&files=loaded&checkout=1`,
    ready: async (page) => {
      await listed(page);
      await openRow(page, "disk-2026-11-16.md");
      await page.getByRole("tab", { name: "Changes" }).click();
      await expect(page.getByTestId("checkout-label")).toBeVisible();
      await expect(page.locator(".change .diff").first()).toBeVisible();
    },
  },
  {
    name: "files-loading",
    query: `${FILES}&files=loading`,
    ready: (page) => expect(filesPanel(page).locator(".skeleton-row").first()).toBeVisible(),
  },
  {
    name: "files-failed",
    query: `${FILES}&files=error`,
    ready: (page) => expect(page.getByTestId("files-failed")).toBeVisible(),
  },
  {
    // Nothing touched yet: the empty state says why, and the workspace is one step away (#1442).
    name: "files-empty",
    query: `${FILES}&files=empty`,
    ready: async (page) => {
      await expect(filesPanel(page).getByRole("heading", { name: "No files yet" })).toBeVisible();
      await expect(
        filesPanel(page).getByRole("button", { name: "Otto's workspace, all files, by folder" }),
      ).toBeVisible();
    },
  },
  {
    name: "files-writing",
    query: `${FILES}&files=writing`,
    ready: async (page) => {
      await expect(filesPanel(page).getByText("Writing…").first()).toBeVisible();
    },
  },
  {
    name: "files-tabs-scroll",
    query: `gateway=on&${FILES}&files=loaded`,
    ready: async (page) => {
      await listed(page);
      // A larger text size than the bar was drawn for: its tabs no longer fit.
      await page.addStyleTag({ content: ".work-panel .tab { font-size: 40px; }" });
      await expect(page.getByTestId("work-tabs")).toHaveAttribute("data-fit", "scroll");
    },
  },
];

for (const size of SIZES) {
  for (const theme of THEMES) {
    test.describe(`${size.name} ${theme}`, () => {
      test.use(contextFor(size, theme));
      for (const scene of SCENES) {
        test(`F-152: ${scene.name}`, async ({ page }) => {
          await openFixture(page, scene.query, theme);
          await scene.ready(page);
          await settle(page);
          await expect(page).toHaveScreenshot(`${scene.name}-${theme}-${size.name}.png`);
        });
      }
    });
  }
}

for (const size of SIZES.filter((size) => size.name === "1440" || size.phone)) {
  test.describe(`unchecked files at ${size.name}`, () => {
    test.use(contextFor(size, "dark"));
    test("#2111: the Library counts unchecked files separately, keeps pins and never names an unchecked file", async ({
      page,
    }) => {
      await openFixture(page, `${FILES}&files=loaded`, "dark");
      await listed(page);
      const panel = filesPanel(page);
      const refresh = panel.getByRole("button", { name: "Refresh the file list" });
      const pinned = panel.getByRole("button", { name: "Unpin media-box.md" });
      await panel.getByRole("button", { name: "Pin media-box.md" }).click();
      await expect(pinned).toBeVisible();
      await page.evaluate(() => {
        type Fixture = { invoke(command: BridgeCommand): Promise<unknown>; unchecked: number };
        const fixture = (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture;
        const invoke = fixture.invoke.bind(fixture);
        fixture.unchecked = 1;
        fixture.invoke = async (command) => {
          const answer = await invoke(command);
          if (command.type !== "listTaskFiles" || !fixture.unchecked) return answer;
          const list = answer as TaskFileList;
          return fixture.unchecked === 1
            ? {
                ...list,
                files: list.files.filter((file) => file.name !== "media-box.md"),
                unchecked: 1,
                incomplete: true,
              }
            : { ...list, files: [], unchecked: fixture.unchecked };
        };
      });
      await refresh.click();
      await expect(panel.getByText("1 file couldn't be checked.")).toBeVisible();
      await expect(panel.getByText(/More of this task's files didn't fit here/)).toBeVisible();
      await expect(panel).not.toContainText("media-box.md");
      await expect(panel.getByRole("button", { name: "Pin inventory.md" })).toBeVisible();
      await settle(page);
      await expect(page).toHaveScreenshot(`files-unchecked-dark-${size.name}.png`);
      const search = panel.getByRole("searchbox");
      await search.fill("media-box.md");
      await expect(page.getByTestId("library-no-match")).toBeVisible();
      await search.clear();
      const count = async (n: number) => {
        await page.evaluate((n) => {
          (
            window as unknown as { clawtrateFixture: { unchecked: number } }
          ).clawtrateFixture.unchecked = n;
        }, n);
        await refresh.click();
      };
      await count(3);
      await expect(panel.getByText("3 files couldn't be checked.")).toBeVisible();
      await expect(panel.getByText("No files yet")).toHaveCount(0);
      await expect(search).toHaveCount(0);
      await settle(page);
      await expect(page).toHaveScreenshot(`files-all-unchecked-dark-${size.name}.png`);
      await count(0);
      await expect(pinned).toBeVisible();
      await expect(panel.getByText(/couldn't be checked/)).toHaveCount(0);
    });
  });
}
