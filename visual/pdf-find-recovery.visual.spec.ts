// Find in a PDF when a page it couldn't read is read again past the budget (#1546, F-307): that
// page is marked nowhere though its words are drawn, as the count and Next leave it out, and stays
// so when its text is drawn again; the matches counted are marked, and Next goes through them.
// The PDF is made up here, with nothing in it anyone's: page 1 shows "bird" twice, page 2 eight
// times, and every page holds unseen text (drawn invisibly, as a scan's text is) so that pages 2
// to 9 fit the search's budget (`MAX_PDF_SEARCH_CHARS`, 2,097,152 characters) and page 1, read
// again, no longer fits beside them; no page passes a page's own limit (`MAX_PDF_TEXT_CHARS`,
// 262,144). The search's first read of page 1 is failed in the page, at pdf.js's worker port.
import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const GUIDE = "lake-and-ridge-field-guide.pdf";
const PAGES = 9;

/** Unseen lines of 245 characters: 800 on page 1, 1,000 on each page after it. */
const UNSEEN = "z".repeat(245);
const unseenLines = (page: number) => (page === 1 ? 800 : 1_000);

function recoveryPage(page: number): string {
  const text = [`BT /F2 20 Tf 72 700 Td (Page ${page}) Tj ET`];
  if (page === 1)
    text.push("BT /F1 14 Tf 72 660 Td (A bird on the shore, and a bird in the reeds.) Tj ET");
  if (page === 2)
    for (let line = 1; line <= 8; line += 1)
      text.push(`BT /F1 14 Tf 72 ${684 - line * 24} Td (Bird ${line} by the water.) Tj ET`);
  for (let line = 0; line < unseenLines(page); line += 1)
    text.push(`BT 3 Tr /F1 1 Tf 72 ${400 - line * 0.25} Td (${UNSEEN}) Tj ET`);
  return text.join("\n");
}

/** The made-up PDF, written out with its cross-reference offsets; ASCII only. */
function recoveryPdf(): string {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>",
  ];
  const kids: string[] = [];
  for (let page = 1; page <= PAGES; page += 1) {
    const id = objects.length + 1;
    const body = recoveryPage(page);
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${id + 1} 0 R >>`,
      `<< /Length ${body.length} >>\nstream\n${body}\nendstream`,
    );
    kids.push(`${id} 0 R`);
  }
  objects[1] = `<< /Type /Pages /Kids [${kids.join(" ")}] /Count ${PAGES} >>`;
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((body, index) => {
    offsets.push(out.length);
    out += `${index + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) out += `${String(offset).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return out;
}

const reader = (page: Page) => page.getByTestId("artifact-reader");
const viewer = (page: Page) => reader(page).getByTestId("pdf-viewer");
const count = (page: Page) => reader(page).locator(".find-count");
const note = (page: Page) => reader(page).locator(".reader-find-part");
const field = (page: Page) => reader(page).getByRole("textbox", { name: "Find in this file" });

/**
 * Open the guide's row, with the made-up PDF handed over in its place, and wait for page 1's text
 * to be drawn. Page 1's next text read, once `failNextRead` is called, gets the error pdf.js's
 * worker would send, without reaching the worker.
 */
async function openRecovery(page: Page) {
  await page.addInitScript(() => {
    const Real = window.Worker;
    const fail = { armed: false };
    Object.assign(window, { failNextRead: () => (fail.armed = true) });
    window.Worker = class extends Real {
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options);
        if (options?.name !== "pdf") return;
        const post = this.postMessage.bind(this);
        this.postMessage = ((message: unknown, transfer?: Transferable[]) => {
          const ask = message as {
            sourceName?: string;
            targetName?: string;
            action?: string;
            streamId?: number;
            data?: { pageIndex?: number };
          };
          if (fail.armed && ask.action === "GetTextContent" && ask.data?.pageIndex === 0) {
            fail.armed = false;
            // pdf.js's start of a stream, answered as failed (`StreamKind.START_COMPLETE`).
            setTimeout(() =>
              this.dispatchEvent(
                new MessageEvent("message", {
                  data: {
                    sourceName: ask.targetName,
                    targetName: ask.sourceName,
                    stream: 8,
                    streamId: ask.streamId,
                    success: false,
                    reason: { name: "UnknownErrorException", message: "Page 1 couldn't be read." },
                  },
                }),
              ),
            );
            return;
          }
          post(message, transfer ?? []);
        }) as Worker["postMessage"];
      }
    };
  });
  await openFixture(page, `scene=artifact-guide&${OTTO_DISK}&panel=closed`, "dark");
  await page.evaluate((pdf) => {
    const bridge = (
      window as unknown as {
        clawtrateFixture: {
          invoke: (command: { type: string }) => Promise<unknown>;
        };
      }
    ).clawtrateFixture;
    const invoke = bridge.invoke.bind(bridge);
    const data = btoa(pdf);
    bridge.invoke = async (command) => {
      const read = await invoke(command);
      if (command.type !== "readChatFile") return read;
      const content = read as { status: string; mimeType?: string };
      if (content.status !== "content" || content.mimeType !== "application/pdf") return read;
      return { ...content, bytes: pdf.length, transfer: { id: null, chunks: 1, data } };
    };
  }, recoveryPdf());
  const opener = page
    .getByTestId("bot-file")
    .filter({ has: page.getByText(GUIDE, { exact: true }) })
    .locator(".bot-file-open");
  await opener.scrollIntoViewIfNeeded();
  await opener.click();
  await expect(viewer(page)).toBeVisible({ timeout: 20_000 });
  await expect(textOf(page, 0)).toContainText("A bird on the shore", { timeout: 20_000 });
}

const textOf = (page: Page, index: number) =>
  viewer(page).locator(`.pdf-page[data-page="${index}"] .pdf-text`);

/** The pages, from 0, of the ranges Find marks now, and of its current one. */
const marks = (page: Page) =>
  page.evaluate(() => {
    const registry = (CSS as unknown as { highlights: Map<string, Set<Range>> }).highlights;
    const where = (range: Range) => {
      const item = (
        range.startContainer instanceof Element
          ? range.startContainer
          : range.startContainer.parentElement
      )?.closest<HTMLElement>(".pdf-page");
      return { page: Number(item?.dataset.page), words: range.toString() };
    };
    return {
      all: [...(registry.get("clawtrate-reader-find") ?? [])].map(where),
      current: [...(registry.get("clawtrate-reader-find-current") ?? [])].map(where),
    };
  });

const marksOn = async (page: Page, index: number) =>
  (await marks(page)).all.filter((each) => each.page === index).length;

/** Take the view back to page 1, and wait for its text to be drawn. */
async function toPageOne(page: Page) {
  await viewer(page)
    .getByTestId("pdf-scroll")
    .evaluate((element) => (element.scrollTop = 0));
  await expect(textOf(page, 0)).toContainText("A bird on the shore", { timeout: 20_000 });
  await settle(page);
}

/** Search for "bird" with the search's read of page 1 failing: page 1 isn't searched. */
async function searchUnread(page: Page) {
  await reader(page).getByRole("button", { name: "Find in this file" }).click();
  await expect(field(page)).toBeFocused();
  await page.evaluate(() => (window as unknown as { failNextRead(): void }).failNextRead());
  await field(page).fill("bird");
  await expect(count(page)).toHaveText("1 of 8", { timeout: 30_000 });
  await expect(note(page)).toHaveText("Page 1 couldn't be read, so it isn't searched.");
}

test.describe("pdf find recovery", () => {
  test.use(contextFor(WIDE, "dark"));

  test("F-307: a page Find couldn't read is marked nowhere though its words are drawn", async ({
    page,
  }) => {
    await openRecovery(page);
    await searchUnread(page);
    await toPageOne(page);
    await expect.poll(() => marksOn(page, 1), { timeout: 20_000 }).toBe(8);
    expect(await marksOn(page, 0)).toBe(0);
  });

  test("F-307: a page read again past the budget is marked nowhere though drawn; the eight counted are marked, Next goes through them, and so after its text is drawn again", async ({
    page,
  }) => {
    await openRecovery(page);
    await searchUnread(page);
    // Closed and opened again, Find searches again: page 1 is read now, but past the budget beside
    // the pages kept after it, so it is left out, and isn't marked.
    await field(page).press("Escape");
    await reader(page).getByRole("button", { name: "Find in this file" }).click();
    await expect(note(page)).toHaveText(
      "Page 1 is past the text Clawtrate reads of a document, so it isn't searched.",
      { timeout: 30_000 },
    );
    await expect(count(page)).toHaveText("1 of 8");
    await toPageOne(page);
    expect(await marksOn(page, 0)).toBe(0);
    // Next goes through page 2's eight matches, each marked and current in turn, and round.
    const seen: string[] = [];
    for (let step = 2; step <= 9; step += 1) {
      await field(page).press("Enter");
      await expect(count(page)).toHaveText(`${step === 9 ? 1 : step} of 8`);
      await expect
        .poll(async () => (await marks(page)).current.map((each) => each.page), { timeout: 20_000 })
        .toEqual([1]);
      const now = await marks(page);
      expect(now.all.filter((each) => each.page === 1)).toHaveLength(8);
      expect(now.all.filter((each) => each.page === 0)).toHaveLength(0);
      seen.push(now.current[0]!.words.toLowerCase());
    }
    expect(seen).toEqual(Array(8).fill("bird"));
    // Page 1's text drawn again, at another zoom: still no mark on it, and Next still marks page 2.
    await toPageOne(page);
    const before = await textOf(page, 0).evaluate((layer) => {
      (layer.firstElementChild as (Element & { old?: boolean }) | null)!.old = true;
      return getComputedStyle(layer).getPropertyValue("--total-scale-factor");
    });
    await viewer(page).getByTestId("pdf-scroll").focus();
    await page.keyboard.press("ControlOrMeta+=");
    await expect
      .poll(() =>
        textOf(page, 0).evaluate(
          (layer, scale) =>
            getComputedStyle(layer).getPropertyValue("--total-scale-factor") !== scale &&
            !(layer.firstElementChild as (Element & { old?: boolean }) | null)?.old &&
            (layer.textContent ?? "").includes("A bird on the shore"),
          before,
        ),
      )
      .toBe(true);
    await settle(page);
    expect(await marksOn(page, 0)).toBe(0);
    await field(page).press("Enter");
    await expect(count(page)).toHaveText("2 of 8");
    await expect
      .poll(async () => (await marks(page)).current.map((each) => each.page), { timeout: 20_000 })
      .toEqual([1]);
    expect(await marksOn(page, 0)).toBe(0);
  });
});
