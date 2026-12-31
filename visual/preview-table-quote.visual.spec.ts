import { test, type Page } from "@playwright/test";
import { docxFiles, para, run, table, zip } from "../packages/ui/test/docx-fixtures.ts";
import { contextFor, expect, openFixture, OTTO_DISK, pressFileRow, SIZES } from "./fixture.ts";

/** Supply a Markdown table for the report, including inline formatting and an empty cell. */
const markdownTable = [
  "| Item | Count | Cost |",
  "| --- | --- | --- |",
  "| **Boards** | | 64.00 |",
  "| Rail screws | 12 | 9.60 |",
].join("\n");

async function supplyTable(page: Page, mimeType: string, content: string | Uint8Array) {
  await page.evaluate(
    ({ mimeType, data }) => {
      const fixture = (
        window as unknown as {
          clawtrateFixture: { invoke(command: { type: string }): Promise<unknown> };
        }
      ).clawtrateFixture;
      const invoke = fixture.invoke.bind(fixture);
      fixture.invoke = (command) =>
        command.type === "readChatFile"
          ? Promise.resolve({
              status: "content",
              mimeType,
              bytes: atob(data).length,
              transfer: { id: null, chunks: 1, data },
            })
          : invoke(command);
    },
    { mimeType, data: Buffer.from(content).toString("base64") },
  );
}

async function quoteCells(
  page: Page,
  name: string,
  selection: { start: number; endCell: number; end: number },
) {
  const opener = page
    .getByTestId("bot-file")
    .filter({ has: page.getByText(name, { exact: true }) })
    .locator(".bot-file-open");
  await pressFileRow(page, opener);
  const table = page.getByTestId("artifact-reader").locator(".reader-preview table").first();
  await table.scrollIntoViewIfNeeded();
  await table.evaluate((table, { start, endCell, end }) => {
    const cells = table.querySelectorAll("th, td");
    const text = (at: number) =>
      document.createTreeWalker(cells[at]!, NodeFilter.SHOW_TEXT).nextNode()!;
    const range = document.createRange();
    range.setStart(text(0), start);
    range.setEnd(text(endCell), end);
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(range);
  }, selection);
  await page.getByTestId("ask-about-this").click();
  const field = page.getByTestId("composer-input");
  await expect(field).toBeFocused();
  await field.fill("What do these costs cover?");
  await page.keyboard.press("Enter");
  return page.getByTestId("outgoing").last();
}

for (const size of SIZES.filter((size) => size.name === "1440" || size.phone)) {
  test.describe(`preview table quotes ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("#1627: a quote starting in an outer Word cell keeps a nested table's empty first cell", async ({
      page,
    }) => {
      await openFixture(page, `scene=artifact-word&${OTTO_DISK}&panel=closed&access=write`, "dark");
      const body =
        "<w:tbl><w:tr><w:tc>" +
        para(run("Costs")) +
        table([["", "A", "B"]]) +
        "<w:p/></w:tc></w:tr></w:tbl>";
      await supplyTable(
        page,
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        zip(docxFiles({ body })),
      );
      const sent = await quoteCells(page, "trail-report.docx", { start: 0, endCell: 3, end: 1 });
      await expect(sent.locator(".sent-quote-from")).toContainText("trail-report.docx");
      expect(await sent.locator(".sent-quote-text").textContent()).toBe("Costs\n\tA\tB");
    });

    test("#1627: starting at the end of a Word cell adds nothing before the selected text", async ({
      page,
    }) => {
      await openFixture(page, `scene=artifact-word&${OTTO_DISK}&panel=closed&access=write`, "dark");
      const sent = await quoteCells(page, "trail-report.docx", { start: 4, endCell: 1, end: 5 });
      await expect(sent.locator(".sent-quote-from")).toHaveText(
        "trail-report.docx · in a table under Costs",
      );
      expect(await sent.locator(".sent-quote-text").textContent()).toBe("Count");
    });

    for (const [scene, name, where, count] of [
      ["artifact-word", "trail-report.docx", " · in a table under Costs", "2"],
      ["artifact-pane", "disk-report.md", "", ""],
    ] as const) {
      test(`#1627: a quote from ${name} separates cells and rows and keeps partial words`, async ({
        page,
      }) => {
        await openFixture(page, `scene=${scene}&${OTTO_DISK}&panel=closed&access=write`, "dark");
        if (scene === "artifact-pane") await supplyTable(page, "text/markdown", markdownTable);
        const sent = await quoteCells(page, name, { start: 1, endCell: 6, end: 4 });
        await expect(sent.locator(".sent-quote-from")).toHaveText(name + where);
        // Match the exact separators. A text matcher would collapse tabs and line breaks.
        expect(await sent.locator(".sent-quote-text").textContent()).toBe(
          `tem\tCount\tCost\nBoards\t${count}\t64.00\nRail`,
        );
      });
    }
  });
}
