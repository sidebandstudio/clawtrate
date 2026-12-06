// A Markdown file's Preview parsed off the page's thread, and emphasis nested past the bound shown
// as its source (#1632), in both readers: a file a bot handed over and one opened from Files. The
// worker is the app's own; a check only counts it, holds its answer, or answers for it.
import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, paintedFinal, SIZES } from "./fixture.ts";
import { FILES, listed, row } from "./files-helpers.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;
const DEEP = "*a ".repeat(5_000) + "x" + " a*".repeat(5_000);

const reader = (page: Page) => page.getByTestId("artifact-reader");
const fileReader = (page: Page) => page.getByTestId("file-reader");

/** Open the handed-over disk report from the Work pane, after `before`. */
async function openReport(page: Page, before?: () => Promise<void>) {
  await openFixture(page, `scene=artifact-pane&${OTTO_DISK}&panel=closed`, "dark");
  await before?.();
  const opener = page
    .getByTestId("bot-file")
    .filter({ has: page.getByText("disk-report.md", { exact: true }) })
    .locator(".bot-file-open");
  await opener.scrollIntoViewIfNeeded();
  await opener.click();
}

type Watch = { made: number; ended: number; held: Array<() => void> };

/**
 * Count the Preview's workers and how many were ended. With `answer: "hold"`, keep each answer
 * until `release`; with `answer: "fail"`, answer for the worker that it couldn't parse.
 */
async function watchWorkers(page: Page, answer: "pass" | "hold" | "fail" = "pass") {
  await page.addInitScript((answer) => {
    const watch = { made: 0, ended: 0, held: [] as Array<() => void> };
    (window as unknown as { previewWorkers: typeof watch }).previewWorkers = watch;
    const Real = window.Worker;
    window.Worker = class extends Real {
      readonly preview: boolean;
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options);
        this.preview = options?.name === "markdown-preview";
        if (this.preview) watch.made += 1;
      }
      override postMessage(message: unknown, options?: StructuredSerializeOptions): void;
      override postMessage(message: unknown, transfer: Transferable[]): void;
      override postMessage(
        message: unknown,
        options?: StructuredSerializeOptions | Transferable[],
      ) {
        if (this.preview && answer === "fail") {
          queueMicrotask(() =>
            this.onmessage?.(new MessageEvent("message", { data: { ok: false } })),
          );
          return;
        }
        if (this.preview && answer === "hold") {
          const deliver = this.onmessage;
          this.onmessage = (event) => watch.held.push(() => deliver?.call(this, event));
        }
        super.postMessage(message, options as StructuredSerializeOptions);
      }
      override terminate() {
        if (this.preview) watch.ended += 1;
        super.terminate();
      }
    };
  }, answer);
  return {
    seen: () =>
      page.evaluate(() => {
        const { made, ended, held } = (window as unknown as { previewWorkers: Watch })
          .previewWorkers;
        return { made, ended, held: held.length };
      }),
    release: () =>
      page.evaluate(() => {
        for (const deliver of (window as unknown as { previewWorkers: Watch }).previewWorkers.held)
          deliver();
      }),
  };
}

/** Every text this page decodes that starts with `start` decodes as `text` instead. */
const decodeAs = (page: Page, start: string, text: string) =>
  page.evaluate(
    ([start, text]) => {
      const decode = TextDecoder.prototype.decode;
      TextDecoder.prototype.decode = function (...args) {
        const read = decode.apply(this, args);
        return read.startsWith(start) ? text : read;
      };
    },
    [start, text] as const,
  );

test.describe("a Markdown file's Preview (#1632)", () => {
  test.use(contextFor(WIDE, "dark"));

  test("#1632: a handed-over file of 5,000 levels of emphasis shows as its source, with no error and no worker", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const workers = await watchWorkers(page);
    await openReport(page, () => decodeAs(page, "# Disk report", DEEP));

    await expect(reader(page).getByTestId("artifact-source-only")).toContainText(
      "nests deeper than 32 levels",
    );
    await expect(reader(page).locator(".code-view")).toBeVisible();
    await expect(reader(page).locator(".reader-preview")).toHaveCount(0);
    expect(errors).toEqual([]);
    expect((await workers.seen()).made).toBe(0);
  });

  test("#1632: a handed-over file is parsed in a worker while it shows as loading, and key presses don't parse it again", async ({
    page,
  }) => {
    const workers = await watchWorkers(page, "hold");
    await openReport(page);

    await expect(reader(page)).toHaveAttribute("data-state", "loading");
    await expect.poll(async () => (await workers.seen()).held).toBe(1);
    await expect(reader(page)).toHaveAttribute("data-state", "loading");

    await workers.release();
    await expect(reader(page)).toHaveAttribute("data-state", "content");
    await expect(reader(page).locator(".reader-preview h1")).toHaveText("Disk report");
    await expect(reader(page).locator(".reader-preview strong")).toHaveText("82% full");
    expect(await workers.seen()).toEqual({ made: 1, ended: 1, held: 1 });

    // The drawn Preview is kept through key presses that render the reader again.
    await page.evaluate(() => {
      (window as unknown as { heading: Element | null }).heading =
        document.querySelector(".reader-preview h1");
    });
    await reader(page).locator(".reader-body").focus();
    await page.keyboard.press("ControlOrMeta+F");
    await expect(reader(page).getByTestId("reader-find")).toBeVisible();
    await page.keyboard.type("cache");
    await page.keyboard.press("Escape");
    await page.keyboard.press("ArrowDown");
    const kept = await page.evaluate(
      () =>
        (window as unknown as { heading: Element | null }).heading ===
        document.querySelector(".reader-preview h1"),
    );
    expect(kept).toBe(true);
    expect((await workers.seen()).made).toBe(1);
  });

  test("#1632: a handed-over file closed while it is parsed ends its worker and shows nothing of it", async ({
    page,
  }) => {
    const workers = await watchWorkers(page, "hold");
    await openReport(page);
    await expect.poll(async () => (await workers.seen()).made).toBe(1);

    await reader(page).getByRole("button", { name: /^Back/ }).click();
    await expect(reader(page)).toHaveCount(0);
    await expect.poll(async () => (await workers.seen()).ended).toBe(1);
    await workers.release();
    await expect(reader(page)).toHaveCount(0);
  });

  test("#1632: a handed-over file its worker couldn't parse shows as its source, saying so", async ({
    page,
  }) => {
    await watchWorkers(page, "fail");
    await openReport(page);

    await expect(reader(page)).toHaveAttribute("data-state", "content");
    await expect(reader(page).getByTestId("artifact-source-only")).toContainText(
      "its preview couldn't be drawn",
    );
    await expect(reader(page).locator(".code-view")).toBeVisible();
    await expect(reader(page).locator(".reader-preview")).toHaveCount(0);
    await expect(reader(page).getByRole("tab")).toHaveCount(0);
  });

  test("#1632: a file opened from Files is parsed in a worker while it shows as loading", async ({
    page,
  }) => {
    const workers = await watchWorkers(page, "hold");
    await openFixture(page, `${FILES}&files=loaded`, "dark");
    await listed(page);
    await row(page, "disk-2026-11-16.md").click();

    await expect.poll(async () => (await workers.seen()).held).toBe(1);
    await expect(fileReader(page).locator(".files-loading")).toBeVisible();
    await expect(fileReader(page).locator(".reader-body")).toHaveCount(0);

    await workers.release();
    await expect(fileReader(page).locator(".reader-preview h1")).toHaveText(
      "Disk on the media box, Nov 16",
    );
    await expect(fileReader(page).locator(".files-loading")).toHaveCount(0);
    expect(await workers.seen()).toEqual({ made: 1, ended: 1, held: 1 });
  });

  test("#1632: a file opened from Files of 5,000 levels of emphasis shows as its source, with no Preview and no worker", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const workers = await watchWorkers(page);
    await openFixture(page, `${FILES}&files=loaded`, "dark");
    await listed(page);
    await decodeAs(page, "# Disk on the media box", DEEP);
    await row(page, "disk-2026-11-16.md").click();

    await expect(fileReader(page).getByTestId("artifact-source-only")).toContainText(
      "nests deeper than 32 levels",
    );
    await expect(fileReader(page).locator(".code-view")).toBeVisible();
    await expect(fileReader(page).getByRole("tab", { name: "Preview" })).toHaveCount(0);
    expect(errors).toEqual([]);
    expect((await workers.seen()).made).toBe(0);
  });
});

for (const size of [WIDE, PHONE]) {
  test.describe(`a Markdown file nested past the bound at ${size.name}`, () => {
    test.use({ ...contextFor(size, "dark"), reducedMotion: "reduce" });

    test(`#1632: a file opened from Files of 5,000 levels of emphasis matches its baseline at ${size.name}`, async ({
      page,
    }) => {
      await openFixture(page, `${FILES}&files=loaded`, "dark");
      await listed(page);
      await decodeAs(page, "# Disk on the media box", DEEP);
      await row(page, "disk-2026-11-16.md").click();
      await expect(fileReader(page).getByTestId("artifact-source-only")).toBeVisible();
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await paintedFinal(page);
      await expect(page).toHaveScreenshot(`markdown-too-deep-files-dark-${size.name}.png`);
    });
  });
}
