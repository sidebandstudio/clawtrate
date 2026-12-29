// A file reopens at the same place (F-634): the file open when a person left a
// task is open when they return, with the line that was at the top at the top
// again and the view last chosen; for this session, in memory, for the gateway it
// was kept on. A workspace file from Files and a file a bot handed over, alike.
// No picture: nothing on screen is new. The scenes are the fixture's own, with
// the workspace file made long here (all of it made up).
import { test, type Page } from "@playwright/test";
import {
  contextFor,
  expect,
  openFixture,
  openRunActions,
  OTTO_DISK,
  settle,
  SIZES,
} from "./fixture.ts";
import { FILES, listed, openRow } from "./files-helpers.ts";
import { onEngine } from "./link-chips-helpers.ts";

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
  longNote: { text: string; hash: string; updatedAt: number | null };
};

/**
 * The file reads as `note(shelves)` with `hash`. Another call changes the next read. With
 * `changed`, the task's list says it changed just now, as it does after a command wrote it.
 */
async function longNote(
  page: Page,
  shelves: number,
  hash: string,
  { changed = false, path = "inventory.md" } = {},
) {
  await page.evaluate(
    ([text, hash, changed, path]) => {
      const win = window as unknown as Fixture;
      const first = !win.longNote;
      win.longNote = { text: text!, hash: hash!, updatedAt: changed ? Date.now() : null };
      if (!first) return;
      const fixture = win.clawtrateFixture;
      const original = fixture.invoke.bind(fixture);
      fixture.invoke = async (command) => {
        const result = await original(command);
        const { updatedAt } = win.longNote;
        if (command.type === "listTaskFiles" && updatedAt !== null) {
          const files = (result as unknown as { files: Array<{ path: string }> }).files;
          return {
            ...result,
            files: files.map((file) => (file.path === path ? { ...file, updatedAt } : file)),
          };
        }
        const reads = command.type === "readTaskFile" || command.type === "readWorkspaceFile";
        if (!reads || command.path !== path || result.status !== "content") return result;
        const { text, hash } = win.longNote;
        const facts = result.facts as object;
        return {
          ...result,
          ...(updatedAt === null ? {} : { facts: { ...facts, updatedAt } }),
          bytes: text.length,
          hash,
          transfer: { id: null, chunks: 1, data: btoa(text) },
        };
      };
    },
    [note(shelves), hash, changed ? "changed" : "", path] as const,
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
  await page.getByRole("tab", { name: "Library" }).click();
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

/** Set the connection's gateway as the host would: its identity, and with `target` a new one. */
const pointAt = (page: Page, gatewayId: string | null, newTarget = false) =>
  page.evaluate(
    ([gatewayId, newTarget]) => {
      (window as unknown as Fixture).clawtrateFixture.setState((state) => {
        const connection = state.connection as { target: number };
        return {
          ...state,
          connection: {
            ...connection,
            gatewayId,
            ...(newTarget ? { target: connection.target + 1 } : {}),
          },
        };
      });
    },
    [gatewayId, newTarget] as const,
  );

test("F-634: two gateways with the same task key: the file open on one is not shown under the other, even before its identity is known", async ({
  page,
}) => {
  await readingInventory(page);
  // Another gateway at the same address, the same task key: the open file goes, its list shows.
  await pointAt(page, "another-gateway");
  await expect(fileReader(page)).toHaveCount(0);
  await expect(page.getByTestId("files-fresh")).toBeVisible();
  // Open it again there, then point the host elsewhere: before the new gateway's identity is
  // known, nothing of the last one is shown, and nothing comes back once it is.
  await listed(page);
  await openRow(page, "inventory.md");
  await pointAt(page, null, true);
  await expect(fileReader(page)).toHaveCount(0);
  await pointAt(page, "a-third-gateway");
  await awayAndBack(page);
  await expect(fileReader(page)).toHaveCount(0);
});

test("F-634: a file opened from a step and closed with Back stays closed after the pane is closed, another tab and another task", async ({
  page,
}) => {
  await openFixture(page, `scene=artifact-pane&${OTTO_DISK}&panel=closed&commands=show`, "dark");
  await openRunActions(page);
  const step = page.locator('.transcript [data-call="call_write_1"]');
  await step.locator(":scope > summary").click();
  await step.getByRole("button", { name: "Open reviews-draft.pdf in the Work pane" }).click();
  await expect(fileReader(page)).toBeVisible();
  await fileReader(page).getByRole("button", { name: "Back to this task's files" }).click();
  await expect(fileReader(page)).toHaveCount(0);
  await page.getByRole("button", { name: "Close work panel" }).click();
  await page.keyboard.press("ControlOrMeta+\\");
  await expect(page.getByTestId("files-fresh")).toBeVisible();
  await expect(fileReader(page)).toHaveCount(0);
  await page.getByRole("tab", { name: "Details" }).click();
  await page.getByRole("tab", { name: "Library" }).click();
  await expect(fileReader(page)).toHaveCount(0);
  await awayAndBack(page);
  await expect(page.getByTestId("files-fresh")).toBeVisible();
  await expect(fileReader(page)).toHaveCount(0);
});

test("F-634: a handed-over file closed with Back stays closed after the pane is closed and opened again", async ({
  page,
}) => {
  await readingFieldLog(page);
  await handedReader(page).getByRole("button", { name: "Back to this task's files" }).click();
  await expect(handedReader(page)).toHaveCount(0);
  await page.getByRole("button", { name: "Close work panel" }).click();
  await page.keyboard.press("ControlOrMeta+\\");
  await expect(page.getByTestId("files-fresh")).toBeVisible();
  await expect(handedReader(page)).toHaveCount(0);
  await page.getByRole("tab", { name: "Details" }).click();
  await page.getByRole("tab", { name: "Library" }).click();
  await expect(handedReader(page)).toHaveCount(0);
});

test("F-634: a file that changed while another tab of the pane was in front opens at its start, in its first view", async ({
  page,
}) => {
  await readingInventory(page);
  await page.getByRole("tab", { name: "Details" }).click();
  await longNote(page, 90, "long-2", { changed: true });
  await page.getByRole("tab", { name: "Library" }).click();
  await expect(fileReader(page).locator(".reader-preview > .md > *")).toHaveCount(181);
  await expect(tab(page, "Preview")).toHaveAttribute("aria-selected", "true");
  await settle(page);
  expect(await page.evaluate(() => document.querySelector(".work-sections")!.scrollTop)).toBe(0);
});

test("#1503: returning to a file opened from a change keeps Source and its line until the step is opened again", async ({
  page,
}) => {
  await openFixture(
    page,
    `scene=main&${OTTO_DISK}&panel=closed&files=loaded&commands=show`,
    "dark",
  );
  await onEngine(page);
  await longNote(page, 80, "long-1", { path: "notes/disk-2026-11-16.md" });
  await openRunActions(page);
  await page.locator('.transcript details[data-fold][data-first="c8"] > summary').click();
  const step = page.locator('.transcript [data-call="c6"]');
  await step.locator(":scope > summary").click();
  const open = step.getByRole("button", { name: "Open disk-2026-11-16.md in the Work pane" });
  await open.click();
  const changes = fileReader(page).getByRole("tab", { name: "Changes" });
  await expect(changes).toHaveAttribute("aria-selected", "true");
  await tab(page, "Source").click();
  await scrollTo(page, ".code-line", 60);

  await page.getByRole("button", { name: "Close work panel" }).click();
  await page.keyboard.press("ControlOrMeta+\\");
  await expect(tab(page, "Source")).toHaveAttribute("aria-selected", "true");
  await expect.poll(() => topMark(page, ".code-line")).toBe(60);
  await open.click();
  await expect(changes).toHaveAttribute("aria-selected", "true");
});

async function openWorkspaceNote(page: Page) {
  await openFixture(page, `${FILES}&files=loaded`, "dark");
  await onEngine(page);
  await longNote(page, 80, "long-1");
  await listed(page);
  await page.getByRole("button", { name: "Otto's workspace, all files, by folder" }).click();
  await openRow(page, "inventory.md");
}

test("#1503: returning from Details rereads a workspace file and resets its view and line only when its contents change", async ({
  page,
}) => {
  await openWorkspaceNote(page);
  await tab(page, "Source").click();
  await scrollTo(page, ".code-line", 60);

  const reads = () =>
    page.evaluate(
      () =>
        (window as unknown as Fixture).clawtrateFixture.sent.filter(
          (command) => command.type === "readWorkspaceFile" && command.path === "inventory.md",
        ).length,
    );
  const details = page.getByRole("tab", { name: "Details" });
  const library = page.getByRole("tab", { name: "Library" });
  await details.click();
  await library.click();
  await expect.poll(reads).toBe(2);
  await expect(tab(page, "Source")).toHaveAttribute("aria-selected", "true");
  await expect.poll(() => topMark(page, ".code-line")).toBe(60);

  await details.click();
  await longNote(page, 90, "long-2");
  await library.click();
  await expect(fileReader(page).locator(".reader-preview > .md > *")).toHaveCount(181);
  await expect(tab(page, "Preview")).toHaveAttribute("aria-selected", "true");
  await settle(page);
  expect(await page.evaluate(() => document.querySelector(".work-sections")!.scrollTop)).toBe(0);
  // Even if the original bytes return, their old Source line is gone.
  await longNote(page, 80, "long-1");
  await awayAndBack(page);
  await expect(fileReader(page).locator(".reader-preview > .md > *")).toHaveCount(161);
  await expect(tab(page, "Preview")).toHaveAttribute("aria-selected", "true");
  await settle(page);
  expect(await page.evaluate(() => document.querySelector(".work-sections")!.scrollTop)).toBe(0);
});

test("#1503: a Find match deep in a changed workspace file cannot move it off the start", async ({
  page,
}) => {
  await openWorkspaceNote(page);
  const reader = fileReader(page);
  await reader.getByRole("button", { name: "Find in this file" }).click();
  await reader.getByRole("textbox", { name: "Find in this file" }).fill("Shelf 60 holds");
  await expect(reader.getByTestId("reader-find")).toContainText("1 of 1");
  const scroll = () => page.locator(".work-sections").evaluate((pane) => pane.scrollTop);
  await expect.poll(scroll).toBeGreaterThan(1000);

  await page.getByRole("tab", { name: "Details" }).click();
  await longNote(page, 90, "long-2");
  await page.getByRole("tab", { name: "Library" }).click();
  await expect(reader.locator(".reader-preview > .md > *")).toHaveCount(181);
  await settle(page);
  expect(await scroll()).toBe(0);
  await expect(reader.getByTestId("reader-find")).toHaveCount(0);
});

test("#1503: rereading an unchanged workspace PDF leaves Find on its page and focus in the message field", async ({
  page,
}) => {
  await openFixture(page, `${FILES}&files=covers&wifi=off`, "dark");
  await onEngine(page);
  await listed(page);
  // Give the workspace's receipts.pdf the fixture ledger's six pages.
  await page.evaluate(() => {
    const fixture = (window as unknown as Fixture).clawtrateFixture;
    const invoke = fixture.invoke.bind(fixture);
    let reads = 0;
    fixture.invoke = async (command) => {
      if (command.type !== "readWorkspaceFile" || command.path !== "notes/receipts.pdf")
        return invoke(command);
      const result = await invoke({ ...command, path: "report/ledger.pdf" });
      reads += 1;
      // A new timestamp lets the check wait for the second read without changing the bytes.
      const updatedAt = reads === 1 ? null : Date.now();
      return { ...result, facts: { ...(result.facts as object), updatedAt } };
    };
  });
  await page.getByRole("button", { name: "Otto's workspace, all files, by folder" }).click();
  await page.getByRole("button", { name: /^notes,/ }).click();
  const opened = page.waitForEvent("worker", (worker) => worker.url().includes("pdf.worker"));
  await openRow(page, "receipts.pdf");
  const pdf = await opened;
  const reader = fileReader(page);
  const find = reader.getByRole("textbox", { name: "Find in this file" });
  await reader.getByRole("button", { name: "Find in this file" }).click();
  await find.fill("page 4");
  const current = reader.getByRole("textbox", { name: "Go to page" });
  await expect(current).toHaveValue("4");
  const meta = reader.locator(".reader-meta");
  const before = await meta.innerText();
  await page.getByRole("tab", { name: "Details" }).click();
  await page.evaluate(() => ((globalThis as { fileReadsHeld?: boolean }).fileReadsHeld = true));
  await page.getByRole("tab", { name: "Library" }).click();
  const composer = page.getByTestId("composer-input");
  await composer.focus();
  await page.evaluate(() => ((globalThis as { fileReadsHeld?: boolean }).fileReadsHeld = false));
  await expect(meta).not.toHaveText(before);
  await settle(page);
  await expect(current).toHaveValue("4");
  await expect(find).toHaveValue("page 4");
  await expect(composer).toBeFocused();
  expect(page.workers()).toContain(pdf);

  // Different bytes still open a new document.
  await page.getByRole("tab", { name: "Details" }).click();
  await page.evaluate(() => ((globalThis as { ledgerChanged?: boolean }).ledgerChanged = true));
  await page.getByRole("tab", { name: "Library" }).click();
  await expect(reader.locator(".pdf-page").first()).toContainText("Ledger, revised");
  await expect(current).toHaveValue("1");
  await expect(find).toHaveCount(0);
});
