// A file reopens at the same place (F-634): the file open when a person left a
// task is open when they return, with the line that was at the top at the top
// again and the view last chosen; for this session, in memory, for the gateway it
// was kept on. A workspace file from Files and a file a bot handed over, alike.
// No picture: nothing on screen is new. The scenes are the fixture's own, with
// the workspace file made long here (all of it made up).
import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES } from "./fixture.ts";
import { FILES, listed, openRow } from "./files-helpers.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
test.use(contextFor(WIDE, "dark"));

const LIMITS = `scene=artifact-limits&${OTTO_DISK}&panel=closed`;
const fileReader = (page: Page) => page.getByTestId("file-reader");
const handedReader = (page: Page) => page.getByTestId("artifact-reader");
const tab = (page: Page, name: "Preview" | "Source") =>
  page.locator(".reader").getByRole("tab", { name });

/** A long Markdown note in place of inventory.md: `shelves` sections, each a long paragraph. */
const note = (shelves: number) =>
  "# Inventory\n\n" +
  Array.from(
    { length: shelves },
    (_, i) =>
      `## Shelf ${i + 1}\n\nShelf ${i + 1} holds the spare drives, the cables and the labelled boxes from the move; each box lists what it holds on two sides, so it reads from the aisle without being moved.\n\n`,
  ).join("");

type Read = { status: string; [key: string]: unknown };
type Fixture = {
  clawtrateFixture: {
    invoke(command: { type: string; path?: string }): Promise<Read>;
    sent: Array<Record<string, unknown>>;
    getState(): { connection: { gatewayId: string | null } };
    setState(change: (state: { connection: object }) => object): void;
  };
  longNote: { text: string; hash: string };
};

/** inventory.md reads as `note(shelves)`, with `hash`; called again, the next read changes. */
async function longNote(page: Page, shelves: number, hash: string) {
  await page.evaluate(
    ([text, hash]) => {
      const win = window as unknown as Fixture;
      const first = !win.longNote;
      win.longNote = { text: text!, hash: hash! };
      if (!first) return;
      const fixture = win.clawtrateFixture;
      const original = fixture.invoke.bind(fixture);
      fixture.invoke = async (command) => {
        const result = await original(command);
        const reads = command.type === "readTaskFile" || command.type === "readWorkspaceFile";
        if (!reads || !command.path?.endsWith("inventory.md") || result.status !== "content")
          return result;
        const { text, hash } = win.longNote;
        return {
          ...result,
          bytes: text.length,
          hash,
          transfer: { id: null, chunks: 1, data: btoa(text) },
        };
      };
    },
    [note(shelves), hash] as const,
  );
}

/** The index of the line or block at the top of the pane, among `marks`. */
const topMark = (page: Page, marks: string) =>
  page.evaluate((marks) => {
    const edge = document.querySelector(".work-sections")!.getBoundingClientRect().top;
    return [...document.querySelectorAll(marks)].findIndex(
      (mark) => mark.getBoundingClientRect().bottom > edge + 1,
    );
  }, marks);

/** Scroll the pane so the `at`th of `marks` is at its top, as a person scrolling there. */
async function scrollTo(page: Page, marks: string, at: number) {
  await page.evaluate(
    ([marks, at]) => {
      const scroller = document.querySelector<HTMLElement>(".work-sections")!;
      const mark = document.querySelectorAll(marks!)[Number(at)]!;
      scroller.scrollTop += mark.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
    },
    [marks, String(at)] as const,
  );
  await settle(page);
  await expect.poll(() => topMark(page, marks)).toBe(at);
}

/** To another of Otto's tasks and back. */
async function awayAndBack(page: Page) {
  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: /^Weekly backup check/ })
    .click();
  await expect(page.locator(".title-pill")).toContainText("Weekly backup check");
  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: /^Disk almost full/ })
    .click();
  await expect(page.locator(".title-pill")).toContainText("Disk almost full");
}

/** inventory.md open from the task's list, in Source, its 60th line at the top. */
async function readingInventory(page: Page) {
  await openFixture(page, `${FILES}&files=loaded`, "dark");
  await longNote(page, 80, "long-1");
  await listed(page);
  await openRow(page, "inventory.md");
  await tab(page, "Source").click();
  await expect(fileReader(page).locator(".code-line").nth(300)).toBeAttached();
  await scrollTo(page, ".code-line", 60);
}

/** field-log.txt, a file Otto handed over, open with its 300th line at the top. */
async function readingFieldLog(page: Page) {
  await openFixture(page, LIMITS, "dark");
  const opener = page
    .getByTestId("bot-file")
    .filter({ has: page.getByText("field-log.txt", { exact: true }) })
    .locator(".bot-file-open");
  await opener.scrollIntoViewIfNeeded();
  await opener.click();
  await expect(handedReader(page)).toHaveAttribute("data-body", "code");
  await scrollTo(page, ".code-line", 300);
}

test("F-634: leaving a task with a workspace file open and returning opens it at the line that was at the top, and Source stays Source", async ({
  page,
}) => {
  await readingInventory(page);
  await awayAndBack(page);
  await expect(fileReader(page).getByRole("heading", { name: "inventory.md" })).toBeVisible();
  await expect(tab(page, "Source")).toHaveAttribute("aria-selected", "true");
  await expect.poll(() => topMark(page, ".code-line")).toBe(60);
  // Another tab of the pane and back: the same line.
  await page.getByRole("tab", { name: "Details" }).click();
  await page.getByRole("tab", { name: "Files" }).click();
  await expect.poll(() => topMark(page, ".code-line")).toBe(60);
});

test("F-634: a handed-over file reopens like a workspace file: after the pane is closed, and after another task, at the line that was at the top", async ({
  page,
}) => {
  await readingFieldLog(page);
  await page.getByRole("button", { name: "Close work panel" }).click();
  await expect(page.locator(".shell")).toHaveAttribute("data-panel", "closed");
  await page.keyboard.press("ControlOrMeta+\\");
  await expect(handedReader(page).getByRole("heading", { name: "field-log.txt" })).toBeVisible();
  await expect.poll(() => topMark(page, ".code-line")).toBe(300);
  await awayAndBack(page);
  await expect(handedReader(page).getByRole("heading", { name: "field-log.txt" })).toBeVisible();
  await expect.poll(() => topMark(page, ".code-line")).toBe(300);
});

test("F-634: a file closed with Back stays closed", async ({ page }) => {
  await readingFieldLog(page);
  await handedReader(page).getByRole("button", { name: "Back to this task's files" }).click();
  await expect(handedReader(page)).toHaveCount(0);
  await awayAndBack(page);
  await expect(page.getByTestId("files-fresh")).toBeVisible();
  await expect(handedReader(page)).toHaveCount(0);
});

test("F-634: a file reopens at the block that was at the top in a narrower pane too", async ({
  page,
}) => {
  await openFixture(page, `${FILES}&files=loaded`, "dark");
  await longNote(page, 80, "long-1");
  await listed(page);
  await openRow(page, "inventory.md");
  const blocks = ".reader-preview > .md > *";
  await expect(fileReader(page).locator(blocks)).toHaveCount(161);
  await scrollTo(page, blocks, 81);
  await awayAndBack(page);
  // Narrower: every paragraph wraps onto more lines.
  await page.addStyleTag({ content: ".work-panel { width: 300px !important; }" });
  await expect(fileReader(page).getByRole("heading", { name: "inventory.md" })).toBeVisible();
  await expect.poll(() => topMark(page, blocks)).toBe(81);
  // And it holds while the pane changes width with the file open.
  await page.addStyleTag({ content: ".work-panel { width: 520px !important; }" });
  await expect.poll(() => topMark(page, blocks)).toBe(81);
});

test("F-634: a file whose content changed since opens at its start, in its first view", async ({
  page,
}) => {
  await readingInventory(page);
  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: /^Weekly backup check/ })
    .click();
  await longNote(page, 90, "long-2");
  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: /^Disk almost full/ })
    .click();
  await expect(fileReader(page).getByRole("heading", { name: "inventory.md" })).toBeVisible();
  await expect(tab(page, "Preview")).toHaveAttribute("aria-selected", "true");
  await expect(fileReader(page).locator(".reader-preview > .md > *")).toHaveCount(181);
  await settle(page);
  expect(await page.evaluate(() => document.querySelector(".work-sections")!.scrollTop)).toBe(0);
});

test("F-634: another gateway sees none of it, and it is emptied on the change", async ({
  page,
}) => {
  await readingInventory(page);
  const gateway = (id: string | null) =>
    page.evaluate((next) => {
      (window as unknown as Fixture).clawtrateFixture.setState((state) => ({
        ...state,
        connection: { ...state.connection, gatewayId: next },
      }));
    }, id);
  const first = await page.evaluate(
    () => (window as unknown as Fixture).clawtrateFixture.getState().connection.gatewayId,
  );
  await gateway("another-gateway");
  await awayAndBack(page);
  await expect(fileReader(page)).toHaveCount(0);
  // The first gateway back: it was emptied, not hidden.
  await gateway(first);
  await awayAndBack(page);
  await expect(fileReader(page)).toHaveCount(0);
  await listed(page);
  await openRow(page, "inventory.md");
  await expect(tab(page, "Preview")).toHaveAttribute("aria-selected", "true");
  expect(await page.evaluate(() => document.querySelector(".work-sections")!.scrollTop)).toBe(0);
});

test("F-634: nothing of it is written to stored preferences or sent to the gateway", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const written: string[] = [];
    (window as unknown as { written: string[] }).written = written;
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key: string, value: string) {
      written.push(`${key}=${value}`);
      return set.call(this, key, value);
    };
  });
  await readingInventory(page);
  const before = await page.evaluate(
    () => (window as unknown as Fixture).clawtrateFixture.sent.length,
  );
  await scrollTo(page, ".code-line", 120);
  await awayAndBack(page);
  await expect.poll(() => topMark(page, ".code-line")).toBe(120);
  const written = await page.evaluate(() => (window as unknown as { written: string[] }).written);
  expect(written.filter((entry) => /inventory|"within"|"top"|read-?place/i.test(entry))).toEqual(
    [],
  );
  const sent = await page.evaluate(() =>
    (window as unknown as Fixture).clawtrateFixture.sent.map((command) => JSON.stringify(command)),
  );
  expect(sent.slice(before).filter((command) => /"within"|"top"|"view"/.test(command))).toEqual([]);
});
