// A handed-over file in the whole window is a reading view (F-307, F-115): the file alone under one
// bar, the chat's title pill in its middle with the file's facts, Show in chat and the steps between
// files, and at its right only what acts on the file; the strip of pages closed at first; the chat's
// composer floating at its foot to ask about the file; one way out. Dark, at 1440 and phone width.
// The scene is the engine's record (apps/desktop/src/fixture/bot-files.ts).
import type { ClawtrateState } from "../packages/core/src/types.ts";
import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, picture, settle, SIZES } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;
const PDF = "reviews-draft.pdf";
const CODE = "disk_sizes.py";

const reader = (page: Page) => page.getByTestId("artifact-reader");
const bar = (page: Page) => page.getByTestId("reading-bar");
const count = (page: Page) => page.getByTestId("reading-count");
const strip = (page: Page) => page.getByTestId("pdf-strip");
const field = (page: Page) => page.locator(".reading-composer .composer-input");

/** What the page sent the host, as the fixture records it. */
const sentOf = (page: Page, type: string) =>
  page.evaluate(
    (type) =>
      (
        window as unknown as { clawtrateFixture: { sent: Array<Record<string, unknown>> } }
      ).clawtrateFixture.sent.filter((each) => each.type === type),
    type,
  );

/** The file open in Work, from its row in the chat. */
async function openFile(page: Page, name: string) {
  const row = page
    .getByTestId("bot-file")
    .filter({ has: page.getByText(name, { exact: true }) })
    .locator(".bot-file-open");
  await row.scrollIntoViewIfNeeded();
  await row.click();
  await expect(reader(page)).toHaveAttribute("data-state", "content");
}

/** The file open in the whole window. */
async function reading(page: Page, name = PDF, access = "write") {
  await openFixture(page, `scene=artifact-pane&${OTTO_DISK}&panel=closed&access=${access}`, "dark");
  await openFile(page, name);
  await page.getByTestId("artifact-wide").click();
  await expect(bar(page)).toBeVisible();
  if (name === PDF) await expect(count(page)).toHaveText("1 / 2");
}

const codeButton = (page: Page) => page.getByRole("button", { name: /^disk_sizes\.py, Code/ });

async function searchWhileReading(
  page: Page,
  group: string,
  term: string,
  match: string,
  extra = "",
) {
  await openFixture(
    page,
    `scene=artifact-pane&${OTTO_DISK}&panel=closed&access=write&search=on${extra}`,
    "dark",
  );
  const opener = codeButton(page);
  await opener.focus();
  await expect(opener).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(reader(page)).toHaveAttribute("data-state", "content");
  await page.getByTestId("artifact-wide").click();
  await expect(bar(page)).toBeVisible();
  await page.keyboard.press("ControlOrMeta+k");
  const palette = page.getByTestId("search-palette");
  await palette.getByRole("combobox", { name: "Search" }).fill(term);
  await palette
    .getByTestId(`search-group-${group}`)
    .getByRole("option")
    .filter({ hasText: match })
    .click();
  await expect(palette).toHaveCount(0);
  await expect(bar(page)).toHaveCount(0);
  await expect(page.locator(".transcript")).toBeInViewport();
}

/** Rested: no pointer over anything, nothing focused, the pages drawn. */
async function rest(page: Page) {
  await page.mouse.move(0, 0);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await settle(page);
}

for (const size of [WIDE, PHONE])
  test.describe(`the reading view, ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("#1411: Search uncovers a message in the open task and keeps the file beside it where it fits", async ({
      page,
    }) => {
      const match = "Write up the disk report";
      await searchWhileReading(page, "messages", "disk report", match);
      if (size.phone) await expect(page.getByTestId("work-panel")).toBeHidden();
      else await expect(reader(page)).toBeVisible();
      const found = page.locator(".transcript .msg-unit[data-found]");
      await expect(found).toContainText(match);
      await expect(found).toBeInViewport();
      await expect(page.locator(".transcript")).toBeFocused();
      await picture(found.getByRole("paragraph"), `reading-search-dark-${size.name}.png`);
    });

    test("F-307: a PDF opens as the file alone under one bar, the composer at its foot; its strip and its pill's menu", async ({
      page,
    }) => {
      await reading(page);
      await expect(page.locator(".reading-composer .composer-box")).toBeVisible();
      await rest(page);
      await picture(page, `reading-pdf-dark-${size.name}.png`);
      await count(page).click();
      await expect(strip(page)).toBeVisible();
      await rest(page);
      await picture(page, `reading-strip-dark-${size.name}.png`);
      await count(page).click();
      await page.getByTestId("reading-pill").click();
      await expect(page.getByRole("menu")).toBeVisible();
      await page.mouse.move(0, 0);
      await settle(page);
      await picture(page, `reading-menu-dark-${size.name}.png`);
    });

    test("F-307: a code file has no pages: no count, no zoom, and no page chip on the composer", async ({
      page,
    }) => {
      await reading(page, CODE);
      await expect(count(page)).toHaveCount(0);
      await expect(bar(page).getByRole("group", { name: "Zoom" })).toHaveCount(0);
      await expect(field(page)).toHaveAttribute("placeholder", "Ask Otto about this file");
      await expect(page.getByTestId("page-chip")).toHaveCount(0);
      await rest(page);
      await picture(page, `reading-code-dark-${size.name}.png`);
    });

    test("F-307: a question about the file is one message to its conversation, with the file and the page; then the file stands beside the conversation", async ({
      page,
    }) => {
      await reading(page);
      await field(page).fill("What changed on this page?");
      await page.keyboard.press("Enter");
      await expect(bar(page)).toHaveCount(0);
      await expect(page.locator(".shell")).not.toHaveAttribute("data-wide", /./);
      // Wide, the file beside the conversation; narrow, where nothing stands beside it, the
      // conversation alone, the file one press away on the message's own card.
      if (size.phone) {
        await expect(page.locator(".shell")).toHaveAttribute("data-panel", "closed");
        await expect(reader(page)).toBeHidden();
        await expect(
          page.locator(".transcript").getByText(PDF, { exact: true }).last(),
        ).toBeInViewport();
      } else await expect(reader(page)).toBeVisible();
      // The conversation at its latest message, the question just asked in view, and the
      // composer with focus.
      await expect(
        page.locator(".transcript").getByText("What changed on this page?"),
      ).toBeInViewport();
      await expect(page.locator(".composer-input")).toBeFocused();
      const sent = await sentOf(page, "sendMessage");
      expect(sent).toHaveLength(1);
      expect(sent[0]).toMatchObject({
        key: "agent:otto:disk-space",
        text: "Page 1\n\nWhat changed on this page?",
      });
      expect(sent[0]!.attachmentIds).toHaveLength(1);
      await rest(page);
      await picture(page, `reading-sent-dark-${size.name}.png`);
    });
  });

test.describe("Search over a file on a phone", () => {
  test.use(contextFor(PHONE, "dark"));

  test("#1411: a delayed message result leaves focus alone when the old chat file button disappears", async ({
    page,
  }) => {
    await searchWhileReading(
      page,
      "messages",
      "transcode",
      "Old transcode settings",
      "&src=unlisted",
    );
    await expect(page.locator(".transcript [data-found]")).toBeInViewport();
    await expect(codeButton(page)).toHaveCount(0);
    await settle(page);
    await expect(page.locator(".conversation h1")).not.toBeFocused();
    await expect(page.locator(".transcript")).not.toBeFocused();
    await expect(page.locator(".composer-input")).toBeVisible();
    await expect(page.locator(".composer-input")).not.toBeFocused();
  });

  test("#1411: once Search has landed, losing a focused file button returns focus to the composer", async ({
    page,
  }) => {
    await searchWhileReading(page, "messages", "disk report", "Write up the disk report");
    await expect(page.locator(".transcript [data-found]")).toBeInViewport();
    await settle(page);
    await codeButton(page).focus();
    await expect(codeButton(page)).toBeFocused();
    // The next snapshot of the same chat no longer has the file.
    await page.evaluate(() => {
      const { clawtrateFixture } = window as unknown as {
        clawtrateFixture: { setState: (change: (state: ClawtrateState) => ClawtrateState) => void };
      };
      clawtrateFixture.setState((state) => {
        const key = "agent:otto:disk-space";
        const transcript = state.transcripts[key]!;
        const items = transcript.items.slice(0, 1);
        return { ...state, transcripts: { ...state.transcripts, [key]: { ...transcript, items } } };
      });
    });
    await expect(codeButton(page)).toHaveCount(0);
    await expect(page.locator(".composer-input")).toBeFocused();
  });

  for (const [which, term, title] of [
    ["the open task", "disk almost", "Disk almost full on the media box"],
    ["another task", "router", "Router firmware"],
  ] as const)
    test(`#1411: choosing ${which} in Search closes the drawer and focuses the chat heading`, async ({
      page,
    }) => {
      await searchWhileReading(page, "tasks", term, title);
      await expect(page.getByTestId("work-panel")).toBeHidden();
      await expect(page.getByRole("heading", { name: title, level: 1 })).toBeFocused();
    });
});

// Below 960 beside the sidebar Work is a drawer, and the window alone can be wider than that.
test.describe("the whole window at every width", () => {
  test.use(contextFor(WIDE, "dark"));

  for (const [sidebar, widths] of [
    ["unfolded", [900, 1000, 1100, 1239, 1240]],
    ["folded", [900, 1000, 1031, 1032, 1100]],
  ] as const)
    test(`#4995: with the sidebar ${sidebar}, a file fills the window at ${widths.join(", ")} and goes back`, async ({
      page,
    }) => {
      await openFixture(page, `scene=artifact-pane&${OTTO_DISK}&panel=closed&access=write`, "dark");
      if (sidebar === "folded") {
        await page.keyboard.press("ControlOrMeta+b");
        await expect(page.locator("#bots-rail")).toHaveAttribute("data-width", "pictures");
      }
      await openFile(page, CODE);
      for (const width of widths) {
        await page.setViewportSize({ width, height: 800 });
        await settle(page);
        await page.getByTestId("artifact-wide").click();
        await settle(page);
        await expect(bar(page), `${width}`).toBeVisible();
        const panel = await page.locator(".work-panel").boundingBox();
        expect({ x: panel?.x, width: panel?.width }, `${width}`).toEqual({ x: 0, width });
        await page.keyboard.press("Escape");
        await settle(page);
        await expect(bar(page), `${width}`).toHaveCount(0);
        await expect(reader(page), `${width}`).toBeVisible();
      }
    });

  test("#4995: at 1100 a question asked over the whole window shows its conversation, not the drawer over it", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1100, height: 800 });
    await reading(page);
    await field(page).fill("What changed on this page?");
    await page.keyboard.press("Enter");
    await expect(bar(page)).toHaveCount(0);
    await expect(reader(page)).toBeHidden();
    await expect(
      page.locator(".transcript").getByText("What changed on this page?"),
    ).toBeInViewport();
    await expect(page.locator(".composer-input")).toBeFocused();
  });

  test("#4995: at 1100 Show in chat from the whole window goes to the file's row, the drawer closed", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1100, height: 800 });
    await reading(page);
    await page.getByTestId("reading-pill").click();
    await page.getByRole("menuitem", { name: "Show in chat" }).click();
    await expect(bar(page)).toHaveCount(0);
    await expect(reader(page)).toBeHidden();
    const row = page
      .getByTestId("bot-file")
      .filter({ has: page.getByText(PDF, { exact: true }) })
      .locator(".bot-file-open");
    await expect(row).toBeFocused();
    await expect(row).toBeInViewport();
  });

  for (const [group, term, match, width] of [
    ["tasks", "disk almost", "Disk almost full on the media box", 1440],
    ["tasks", "disk almost", "Disk almost full on the media box", 1100],
    ["bots", "marlow", "Marlow", 900],
  ] as const)
    test(`#1411: at ${width} choosing a result in ${group} uncovers the chat and keeps the file where it fits`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 800 });
      await searchWhileReading(page, group, term, match);
      if (width === 1440) await expect(reader(page)).toBeVisible();
      else await expect(page.getByTestId("work-panel")).toBeHidden();
      if (group === "bots") await expect(page.locator(".title-pill")).toContainText(match);
    });

  test("#1411: Escape from the floating composer returns to the file in the drawer first", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 900, height: 800 });
    await reading(page, CODE);
    await field(page).fill("What does this do?");
    await page.keyboard.press("Escape");
    await expect(bar(page)).toHaveCount(0);
    await expect(reader(page)).toBeVisible();
    await expect(page.getByTestId("artifact-wide")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(reader(page)).toBeHidden();
    await expect(page.locator(".composer-input")).toHaveValue("What does this do?");
  });

  test("#1411: Tab wraps both ways between the last link in a file and the first button in the drawer", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 900, height: 800 });
    await openFixture(page, `scene=artifact-word&${OTTO_DISK}&panel=closed`, "dark");
    await openFile(page, "trail-report.docx");
    const first = page
      .getByRole("dialog", { name: "Work" })
      .getByRole("button", { name: "Bot settings" });
    const link = reader(page).getByRole("link", { name: "the trail page" });
    await first.focus();
    await page.keyboard.press("Shift+Tab");
    await expect(link).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(first).toBeFocused();
  });

  test("#4995: at 1100 a message opened from Search over the whole window shows in its chat, the drawer closed", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1100, height: 800 });
    await openFixture(
      page,
      `scene=artifact-pane&${OTTO_DISK}&panel=closed&access=write&search=on`,
      "dark",
    );
    await openFile(page, PDF);
    await page.getByTestId("artifact-wide").click();
    await expect(bar(page)).toBeVisible();
    await page.keyboard.press("ControlOrMeta+k");
    const palette = page.getByTestId("search-palette");
    await palette.getByRole("combobox", { name: "Search" }).fill("disk report");
    await palette
      .getByTestId("search-group-messages")
      .getByRole("option")
      .filter({ hasText: "Write up the disk report" })
      .click();
    await expect(palette).toHaveCount(0);
    await expect(bar(page)).toHaveCount(0);
    await expect(reader(page)).toBeHidden();
    const found = page.locator(".transcript .msg-unit[data-found]");
    await expect(found).toContainText("Write up the disk report");
    await expect(found).toBeInViewport();
  });
});

test.describe("the reading view's rules", () => {
  test.use(contextFor(WIDE, "dark"));

  test("F-307: nothing of the pane's chrome shows (header, tabs, label, close, frame), and it covers the sidebar", async ({
    page,
  }) => {
    await reading(page);
    await expect(page.getByTestId("work-chrome")).toBeHidden();
    await expect(page.getByRole("tablist", { name: "Work" })).toBeHidden();
    await expect(page.getByRole("button", { name: "Close work panel" })).toBeHidden();
    await expect(page.getByText("Add a label")).toBeHidden();
    await expect(page.locator(".rail")).toBeHidden();
    const panel = await page.locator(".work-panel").boundingBox();
    expect(panel?.x).toBe(0);
    expect(panel?.width).toBe(WIDE.width);
    // One way out: Back and the shrink button are gone.
    await expect(reader(page).getByRole("button", { name: /^Back/ })).toHaveCount(0);
    await expect(page.getByTestId("artifact-wide")).toHaveCount(0);
    await expect(bar(page).getByRole("button", { name: "Close" })).toBeVisible();
  });

  for (const how of ["Escape", "Close"] as const)
    test(`F-307: ${how} returns to the pane, with focus on what opened the view`, async ({
      page,
    }) => {
      await reading(page);
      // Escape works at once: the file has focus when the view opens.
      if (how === "Escape") await page.keyboard.press("Escape");
      else await bar(page).getByRole("button", { name: "Close" }).click();
      await expect(bar(page)).toHaveCount(0);
      await expect(page.getByTestId("artifact-wide")).toBeFocused();
    });

  test("F-307: the strip is closed at first; the count and Escape open and close it, and a page typed in it is gone to", async ({
    page,
  }) => {
    await reading(page);
    await expect(strip(page)).toHaveCount(0);
    await expect(count(page)).toHaveAttribute("aria-expanded", "false");
    await count(page).click();
    await expect(strip(page)).toBeVisible();
    await expect(count(page)).toHaveAttribute("aria-expanded", "true");
    await count(page).click();
    await expect(strip(page)).toHaveCount(0);
    await count(page).click();
    await page.keyboard.press("Escape");
    await expect(strip(page)).toHaveCount(0);
    // Escape closed the strip, not the view.
    await expect(bar(page)).toBeVisible();
    await count(page).click();
    const go = strip(page).getByRole("textbox", { name: "Go to page" });
    await expect(strip(page).locator(".pdf-where-prefix")).toHaveText("Page");
    await go.fill("2");
    await go.press("Enter");
    await expect(count(page)).toHaveText("2 / 2");
  });

  test("F-307: select-all takes the page's text only, never the bar's words", async ({ page }) => {
    await reading(page);
    await page.locator(".pdf-text").first().waitFor();
    await page.locator(".pdf-scroll").click({ position: { x: 20, y: 300 } });
    await page.keyboard.press("ControlOrMeta+a");
    const selected = await page.evaluate(() => window.getSelection()?.toString() ?? "");
    expect(selected).toContain("Lake loop review");
    for (const word of ["Otto", PDF, "1 / 2", "Fit", "Ask Otto"])
      expect(selected).not.toContain(word);
    // The bar's words aren't text to select at all.
    expect(await bar(page).evaluate((node) => getComputedStyle(node).userSelect)).toBe("none");
  });

  test("F-307: no outline round the viewer: focus shows on the control that has it", async ({
    page,
  }) => {
    await reading(page);
    await page.keyboard.press("Tab");
    for (const selector of [".pdf-scroll", ".reader-body"]) {
      await page.locator(selector).focus();
      const style = await page.evaluate(() => {
        const at = document.activeElement as HTMLElement;
        return {
          visible: at.matches(":focus-visible"),
          outline: getComputedStyle(at).outlineStyle,
        };
      });
      expect(style.outline, selector).toBe("none");
    }
  });

  test("F-307: the composer asks about the file, its page chip follows the page and can be removed", async ({
    page,
  }) => {
    await reading(page);
    await expect(field(page)).toHaveAttribute("placeholder", "Ask Otto about this file");
    await expect(page.getByTestId("page-chip")).toHaveText("Page 1");
    await count(page).click();
    const go = strip(page).getByRole("textbox", { name: "Go to page" });
    await go.fill("2");
    await go.press("Enter");
    await expect(page.getByTestId("page-chip")).toHaveText("Page 2");
    await page.getByRole("button", { name: "Remove Page 2" }).click();
    await expect(page.getByTestId("page-chip")).toHaveCount(0);
    await field(page).fill("Summarise it");
    await page.keyboard.press("Enter");
    const sent = await sentOf(page, "sendMessage");
    expect(sent).toEqual([expect.objectContaining({ text: "Summarise it" })]);
  });

  test("F-307: a long file scrolls under the bar, which stays; its end reads clear of the composer, in a column as wide as the composer", async ({
    page,
  }) => {
    await openFixture(
      page,
      `scene=artifact-outline&${OTTO_DISK}&panel=closed&access=write`,
      "dark",
    );
    const row = page
      .getByTestId("bot-file")
      .filter({ has: page.getByText("plant-index.md", { exact: true }) })
      .locator(".bot-file-open");
    await row.scrollIntoViewIfNeeded();
    await row.click();
    await expect(reader(page)).toHaveAttribute("data-state", "content");
    await page.getByTestId("artifact-wide").click();
    await expect(bar(page)).toBeVisible();
    const preview = await reader(page).locator(".reader-preview").boundingBox();
    const column = await page.locator(".reading-composer").boundingBox();
    expect(Math.round(preview!.x)).toBe(Math.round(column!.x));
    expect(Math.round(preview!.width)).toBe(Math.round(column!.width));
    await page.locator(".work-sections").evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    expect(Math.round((await bar(page).boundingBox())!.y)).toBe(
      Math.round((await page.locator(".work-sections").boundingBox())!.y),
    );
    const last = await reader(page).locator(".reader-preview > :last-child").boundingBox();
    const composer = await page.locator(".reading-composer .composer-box").boundingBox();
    expect(last!.y + last!.height).toBeLessThanOrEqual(composer!.y);
  });

  test("F-307: the composer is the conversation's own, moved and never rebuilt: a file attached stays through opening the view, a step and closing it", async ({
    page,
  }) => {
    await openFixture(page, `scene=artifact-pane&${OTTO_DISK}&panel=closed&access=write`, "dark");
    await page.locator('.composer input[type="file"]').setInputFiles({
      name: "tide-notes.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("High water at six."),
    });
    const attached = (where: string) =>
      page.locator(where).getByText("tide-notes.txt", { exact: true });
    await expect(attached(".composer")).toBeVisible();
    const row = page
      .getByTestId("bot-file")
      .filter({ has: page.getByText("disk-report.md", { exact: true }) })
      .locator(".bot-file-open");
    await row.scrollIntoViewIfNeeded();
    await row.click();
    await expect(reader(page)).toHaveAttribute("data-state", "content");
    await page.getByTestId("artifact-wide").click();
    await expect(attached(".reading-composer")).toBeVisible();
    await page.keyboard.press("Alt+ControlOrMeta+ArrowRight");
    await expect(page.getByTestId("reading-pill")).toHaveAttribute("title", "disk_sizes.py");
    await expect(attached(".reading-composer")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(bar(page)).toHaveCount(0);
    await expect(attached(".composer")).toBeVisible();
  });

  test("F-307: a send that fails after the view closed puts its words back in the composer on screen", async ({
    page,
  }) => {
    await reading(page);
    // The gateway's answer waits, then refuses.
    await page.evaluate(() => {
      type Fixture = { invoke: (command: { type: string }) => Promise<unknown> };
      const host = window as unknown as { clawtrateFixture: Fixture; failSend?: () => void };
      const invoke = host.clawtrateFixture.invoke.bind(host.clawtrateFixture);
      host.clawtrateFixture.invoke = (command) =>
        command.type === "sendMessage"
          ? new Promise((_, reject) => {
              host.failSend = () => reject(new Error("The gateway refused the message."));
            })
          : invoke(command);
    });
    await field(page).fill("What changed on this page?");
    await page.keyboard.press("Enter");
    await expect(field(page)).toHaveValue("");
    await page.keyboard.press("Escape");
    await expect(bar(page)).toHaveCount(0);
    await page.evaluate(() => (window as unknown as { failSend: () => void }).failSend());
    await expect(page.locator(".composer-input")).toHaveCount(1);
    await expect(page.locator(".composer-input")).toHaveValue("What changed on this page?");
    await expect(page.locator(".composer-input")).toBeVisible();
  });

  test("F-307: what is typed while the file is handed over stays in the field for the next message", async ({
    page,
  }) => {
    await reading(page);
    // The host holds the file until the check lets it go.
    await page.evaluate(() => {
      type Fixture = { attach: (file: unknown) => Promise<unknown> };
      const host = window as unknown as { clawtrateFixture: Fixture; releaseAttach?: () => void };
      const attach = host.clawtrateFixture.attach.bind(host.clawtrateFixture);
      host.clawtrateFixture.attach = (file) =>
        new Promise((resolve) => {
          host.releaseAttach = () => resolve(attach(file));
        });
    });
    await field(page).fill("What changed on this page?");
    await page.keyboard.press("Enter");
    // What was sent left the field at once; the next words go in while the file is handed over.
    await expect(field(page)).toHaveValue("");
    await field(page).fill("And on the next one?");
    await page.evaluate(() => (window as unknown as { releaseAttach: () => void }).releaseAttach());
    await expect.poll(() => sentOf(page, "sendMessage")).toHaveLength(1);
    expect((await sentOf(page, "sendMessage"))[0]).toMatchObject({
      text: "Page 1\n\nWhat changed on this page?",
    });
    await expect(bar(page)).toHaveCount(0);
    await expect(page.locator(".composer-input")).toHaveValue("And on the next one?");
  });

  test("F-307: a question that lands after a step to another file leaves that file's view open", async ({
    page,
  }) => {
    await openFixture(page, `scene=artifact-pane&${OTTO_DISK}&panel=closed&access=write`, "dark");
    const row = page
      .getByTestId("bot-file")
      .filter({ has: page.getByText("disk-report.md", { exact: true }) })
      .locator(".bot-file-open");
    await row.scrollIntoViewIfNeeded();
    await row.click();
    await expect(reader(page)).toHaveAttribute("data-state", "content");
    await page.getByTestId("artifact-wide").click();
    // The gateway's answer waits until the check lets it through.
    await page.evaluate(() => {
      type Fixture = { invoke: (command: { type: string }) => Promise<unknown> };
      const host = window as unknown as { clawtrateFixture: Fixture; answerSend?: () => void };
      const invoke = host.clawtrateFixture.invoke.bind(host.clawtrateFixture);
      host.clawtrateFixture.invoke = (command) =>
        command.type === "sendMessage"
          ? new Promise((resolve) => {
              host.answerSend = () => resolve(invoke(command));
            })
          : invoke(command);
    });
    await field(page).fill("Is this report current?");
    await page.keyboard.press("Enter");
    await expect(field(page)).toHaveValue("");
    await page.getByTestId("reading-pill").click();
    await page.getByRole("menuitem", { name: /^Next file/ }).click();
    await expect(page.getByTestId("reading-pill")).toHaveAttribute("title", "disk_sizes.py");
    await page.evaluate(() => (window as unknown as { answerSend: () => void }).answerSend());
    await expect.poll(() => sentOf(page, "sendMessage")).toHaveLength(1);
    await expect(page.locator(".transcript").getByText("Is this report current?")).toHaveCount(1);
    await expect(bar(page)).toBeVisible();
    await expect(page.getByTestId("reading-pill")).toHaveAttribute("title", "disk_sizes.py");
    await expect(page.locator(".shell")).toHaveAttribute("data-wide", "true");
  });

  test("F-307: the page's line goes after a skill named first, and not at all with one of the gateway's own commands", async ({
    page,
  }) => {
    await reading(page);
    await field(page).fill("/weather Boston");
    await page.keyboard.press("Enter");
    await expect.poll(() => sentOf(page, "sendMessage")).toHaveLength(1);
    expect((await sentOf(page, "sendMessage"))[0]).toMatchObject({
      text: "/weather Boston\n\nPage 1",
    });
    await reading(page);
    await field(page).fill("/status");
    // Enter first takes the command from the "/" menu, then sends it.
    await page.keyboard.press("Enter");
    await expect(page.locator(".reading-composer .chips")).toContainText("/status");
    await page.keyboard.press("Enter");
    await expect.poll(() => sentOf(page, "sendMessage")).toHaveLength(1);
    expect((await sentOf(page, "sendMessage"))[0]).toMatchObject({ text: "/status" });
  });

  test("F-307: an Escape an input method took leaves the view open", async ({ page }) => {
    await reading(page);
    await field(page).focus();
    for (const init of [{ isComposing: true }, { keyCode: 229 }, { repeat: true }])
      await field(page).evaluate((element, init) => {
        const event = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, ...init });
        if ("keyCode" in init) Object.defineProperty(event, "keyCode", { value: init.keyCode });
        element.dispatchEvent(event);
      }, init);
    await expect(bar(page)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(bar(page)).toHaveCount(0);
  });

  test("F-307: a file over what a message may carry holds Send, with the composer's words for a file too large", async ({
    page,
  }) => {
    await openFixture(page, `scene=artifact-pane&${OTTO_DISK}&panel=closed&access=write`, "dark");
    await page.evaluate(() => {
      type State = { connection: { sendLimits: Record<string, number> } };
      (
        window as unknown as {
          clawtrateFixture: { setState: (change: (state: State) => State) => void };
        }
      ).clawtrateFixture.setState((state) => ({
        ...state,
        connection: {
          ...state.connection,
          sendLimits: { ...state.connection.sendLimits, fileBytes: 500 },
        },
      }));
    });
    const row = page
      .getByTestId("bot-file")
      .filter({ has: page.getByText(PDF, { exact: true }) })
      .locator(".bot-file-open");
    await row.scrollIntoViewIfNeeded();
    await row.click();
    await expect(reader(page)).toHaveAttribute("data-state", "content");
    await page.getByTestId("artifact-wide").click();
    await field(page).fill("What changed on this page?");
    await expect(page.locator(".reading-composer").getByTestId("send")).toBeDisabled();
    await expect(page.locator(".reading-composer .attachments-note")).toHaveText(
      "861 bytes. Files can be up to 500 bytes.",
    );
    await page.keyboard.press("Enter");
    expect(await sentOf(page, "sendMessage")).toHaveLength(0);
  });

  test("F-307: on a read-only connection there is no composer, as in the chat", async ({
    page,
  }) => {
    await reading(page, PDF, "read");
    await expect(page.locator(".reading-composer .composer-input")).toHaveCount(0);
  });

  test("F-307: ⌘+ and ⌘− zoom the page from Fit", async ({ page }) => {
    await reading(page);
    const zoom = bar(page).getByTestId("pdf-zoom-level");
    await expect(zoom).toHaveText("Fit");
    await page.locator(".pdf-scroll").focus();
    await page.keyboard.press("ControlOrMeta+=");
    await expect(zoom).not.toHaveText("Fit");
    await page.keyboard.press("ControlOrMeta+0");
    await expect(zoom).toHaveText("Fit");
  });
});

test.describe("the reading view on a narrow window", () => {
  test.use(contextFor(PHONE, "dark"));

  test("F-307: the bar keeps the count, Find, Save and Close; zoom is by pinch and keys", async ({
    page,
  }) => {
    await reading(page);
    await expect(count(page)).toBeVisible();
    await expect(bar(page).getByRole("button", { name: "Find in this file" })).toBeVisible();
    await expect(bar(page).getByRole("button", { name: `Save ${PDF}` })).toBeVisible();
    await expect(bar(page).getByRole("button", { name: "Close" })).toBeVisible();
    await expect(bar(page).getByRole("button", { name: "Zoom in" })).toBeHidden();
    await expect(bar(page).getByRole("button", { name: "Zoom out" })).toBeHidden();
    // The pill from the left edge.
    const pill = await page.getByTestId("reading-pill").boundingBox();
    expect(pill!.x).toBeLessThan(40);
  });
});
