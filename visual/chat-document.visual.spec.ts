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
  pictureOnly,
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
const report = (page: Page) => card(page, "d0c0e001-1b2c-4d3e-8f40-5a6b7c8d9e51");
const guide = (page: Page) => card(page, "d0c0e002-1b2c-4d3e-8f40-5a6b7c8d9e52");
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

    test("a chip focused by keyboard rings alone; matches its baseline", async ({ page }) => {
      await open(page, size);
      await rest(page);
      await report(page).locator(".bot-document-name").focus();
      await page.keyboard.press("Tab");
      await expect(chip(page, "trail-report.pdf")).toBeFocused();
      // Only the focused chip rings: the card keeps its own border.
      await expect(chip(page, "trail-report.pdf")).toHaveCSS("outline-style", "solid");
      await expect(report(page)).not.toHaveCSS("border-top-color", await accent(page));
      await expect(report(page)).toHaveCSS("outline-style", "none");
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

/** The report's Word file, as the fixture names it. */
const REPORT_WORD = "artifact_managed_media_d0c0a002-1b2c-4d3e-8f40-5a6b7c8d9e42";
type Fixture = {
  clawtrateFixture: {
    savedFiles: Array<{ name: string; data: string; fileId?: string }>;
    setState(change: (state: Record<string, unknown>) => Record<string, unknown>): void;
  };
};

/** The report's Word file grown past what Clawtrate reads, on a host that saves by its ids. */
async function openOversized(page: Page, size: Size) {
  await openFixture(page, `${scene(size)}&handed=desktop`);
  await expect(report(page)).toBeVisible();
  await page.evaluate(
    ({ id, bytes }) => {
      type Item = { files?: Array<{ artifactId: string | null; sizeBytes: number | null }> };
      type State = { transcripts: Record<string, { items: Item[] }> };
      (window as unknown as Fixture).clawtrateFixture.setState((raw) => {
        const state = raw as unknown as State;
        const transcripts = Object.fromEntries(
          Object.entries(state.transcripts).map(([key, transcript]) => [
            key,
            {
              ...transcript,
              items: transcript.items.map((item) =>
                item.files?.some((file) => file.artifactId === id)
                  ? {
                      ...item,
                      files: item.files.map((file) =>
                        file.artifactId === id ? { ...file, sizeBytes: bytes } : file,
                      ),
                    }
                  : item,
              ),
            },
          ]),
        );
        return { ...state, transcripts } as unknown as Record<string, unknown>;
      });
    },
    { id: REPORT_WORD, bytes: 12 * 1024 * 1024 },
  );
  await expect(chip(page, "trail-report.docx")).toHaveAttribute("title", "12 MB");
  await covered(page, report(page));
}

for (const size of [WIDE, PHONE]) {
  test.describe(`chat document oversized dark ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("a Word format too large to preview is saved from its chip, then the reader's Save", async ({
      page,
    }) => {
      await openOversized(page, size);
      await pressFileRow(page, chip(page, "trail-report.docx"));
      await expect(reader(page)).toHaveAttribute("data-state", "too-large");
      await expect(reader(page).getByTestId("artifact-cannot")).toContainText(
        "trail-report.docx is 12 MB, too big to show here. Save it to open it in another app.",
      );
      const save = reader(page).getByRole("button", { name: "Save trail-report.docx" });
      await expect(save).toBeVisible();
      await rest(page);
      await pictureOnly(page).toHaveScreenshot(`chat-document-too-large-dark-${size.name}.png`);
      await save.click();
      await expect
        .poll(() => page.evaluate(() => (window as unknown as Fixture).clawtrateFixture.savedFiles))
        .toEqual([{ name: "trail-report.docx", data: "", fileId: REPORT_WORD }]);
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
