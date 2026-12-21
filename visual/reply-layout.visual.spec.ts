// A bot's reply layout on desktop at 1440 and phone width (issue #3075):
// 1. A table keeps the rest of its reply at the full reply width.
// 2. A Markdown checklist drops the bullet and lines up the checkbox.
// 3. A plain fenced block wraps only between words (design rule 25), keeping Copy exact.
import { test, type Page } from "@playwright/test";
import type { ClawtrateState, TranscriptItem } from "../packages/core/src/index.ts";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES } from "./fixture.ts";
import { onEngine, TASK } from "./link-chips-helpers.ts";

const SIZES_TWO = SIZES.filter(({ name }) => name === "1440" || name === "phone");
const PHONE = SIZES.find(({ name }) => name === "phone")!;
const WIDE = SIZES.find(({ name }) => name === "1440")!;

const COMMAND =
  'curl -fsSL https://example.com/lantern/status --header "Accept: application/json" --connect-timeout 15';

const LONG_WORD =
  "https://example.com/lantern/backups/restore-drill/2026/night-of-the-fifteenth/report";

const CHECKLIST_AND_COMMAND = [
  "Before restarting the service:",
  "",
  "- [x] Done",
  "- [ ] Left",
  "- [ ] Check the backup log after midnight so the weekly rotation finishes cleanly",
  "",
  "Then run:",
  "",
  "```",
  COMMAND,
  "```",
].join("\n");

type Fixture = { setState(change: (state: ClawtrateState) => ClawtrateState): void };

async function appendReply(page: Page, ask: string, reply: string): Promise<void> {
  await page.evaluate(
    ({ task, ask, reply }) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state) => {
        const transcript = state.transcripts[task]!;
        const at = (transcript.items.at(-1)?.timestamp ?? 0) + 60_000;
        const item = (id: string, role: "user" | "assistant", text: string, time: number) =>
          ({
            id,
            role,
            timestamp: time,
            blocks: [{ kind: "text", text }],
            model: null,
            messageId: id,
          }) as TranscriptItem;
        return {
          ...state,
          transcripts: {
            ...state.transcripts,
            [task]: {
              ...transcript,
              items: [
                ...transcript.items,
                item("ask-layout", "user", ask, at),
                item("reply-layout", "assistant", reply, at + 5_000),
              ],
            },
          },
        };
      });
    },
    { task: TASK, ask, reply },
  );
}

for (const size of SIZES_TWO) {
  test.describe(`F-065: reply layout at ${size.name}`, () => {
    test.use(contextFor(size));

    test("a table keeps the rest of its reply at the full reply width", async ({ page }) => {
      await openFixture(page, `scene=main&${OTTO_DISK}&access=admin&panel=closed`);
      await onEngine(page);
      const reply = page.locator(".msg[data-role='assistant'] .md").last();
      await reply.scrollIntoViewIfNeeded();
      await page.mouse.move(0, 0);
      await settle(page);

      const widths = await reply.evaluate((md) => {
        const width = (el: Element) => Math.round(el.getBoundingClientRect().width);
        return {
          md: width(md),
          table: width(md.querySelector(".table-wrap")!),
          paragraphs: [...md.querySelectorAll(":scope > p")].map(width),
          code: width(md.querySelector(":scope > .reply-code")!),
        };
      });

      await expect(page).toHaveScreenshot(`reply-layout-table-dark-${size.name}.png`);

      expect(Math.abs(widths.table - widths.md)).toBeLessThanOrEqual(1);
      expect(Math.abs(widths.code - widths.table)).toBeLessThanOrEqual(1);
      for (const pWidth of widths.paragraphs) {
        expect(Math.abs(pWidth - widths.table)).toBeLessThanOrEqual(1);
      }
      if (size.name === "1440") expect(widths.code).toBeGreaterThan(680);
    });

    test("a checklist drops the bullet and lines up the checkbox beside a plain command", async ({
      page,
    }) => {
      await openFixture(page, `scene=main&${OTTO_DISK}&access=admin&panel=closed`);
      await onEngine(page);
      await appendReply(page, "What is left before the restart?", CHECKLIST_AND_COMMAND);
      const reply = page.locator('[data-item="reply-layout"] .md');
      await reply.scrollIntoViewIfNeeded();
      await page.mouse.move(0, 0);
      await settle(page);

      await expect(page).toHaveScreenshot(`reply-layout-checklist-command-dark-${size.name}.png`);

      const checklist = await reply.evaluate((md) => {
        const ul = md.querySelector("ul.contains-task-list")!;
        const mdRect = md.getBoundingClientRect();
        const items = [...ul.querySelectorAll(":scope > li.task-list-item")].map((li) => {
          const box = li.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
          const boxRect = box.getBoundingClientRect();
          const textNode = [...li.childNodes].find(
            (n) => n.nodeType === Node.TEXT_NODE && n.textContent?.trim(),
          )!;
          const trimmedStart = textNode.textContent!.search(/\S/);
          const range = document.createRange();
          range.setStart(textNode, trimmedStart);
          range.setEnd(textNode, textNode.textContent!.length);
          const textRects = [...range.getClientRects()];
          const firstLine = textRects[0]!;
          return {
            listStyleType: getComputedStyle(li).listStyleType,
            boxLeftFromMd: Math.round(boxRect.left - mdRect.left),
            boxCenterY: boxRect.top + boxRect.height / 2,
            firstLineCenterY: firstLine.top + firstLine.height / 2,
            wrappedLinesLeft: textRects.map((r) => Math.round(r.left - mdRect.left)),
            boxRightFromMd: Math.round(boxRect.right - mdRect.left),
          };
        });
        return {
          ulListStyleType: getComputedStyle(ul).listStyleType,
          items,
        };
      });

      expect(checklist.ulListStyleType).toBe("none");
      expect(checklist.items).toHaveLength(3);
      for (const item of checklist.items) {
        expect(item.listStyleType).toBe("none");
        expect(item.boxLeftFromMd).toBeGreaterThanOrEqual(0);
        expect(item.boxLeftFromMd).toBeLessThanOrEqual(4);
        expect(Math.abs(item.boxCenterY - item.firstLineCenterY)).toBeLessThanOrEqual(3);
        // Every wrapped line of a checklist item stays to the right of its checkbox.
        for (const left of item.wrappedLinesLeft) {
          expect(left).toBeGreaterThan(item.boxRightFromMd);
        }
      }
    });
  });
}

test.describe("F-065: plain fenced blocks wrap only between words at phone width", () => {
  test.use({ ...contextFor(PHONE), permissions: ["clipboard-read", "clipboard-write"] });

  test("hyphenated flags stay whole on one line and Copy keeps the command exact", async ({
    page,
  }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}&access=admin&panel=closed`);
    await onEngine(page);
    await appendReply(page, "Give me the curl command", `\`\`\`\n${COMMAND}\n\`\`\``);
    const block = page.locator('[data-item="reply-layout"]').getByTestId("reply-code");
    await block.scrollIntoViewIfNeeded();

    const measured = await block.locator("pre code").evaluate((code, command) => {
      const pre = code.parentElement!;
      const words = command.split(" ");
      const copy = pre.parentElement!.querySelector("button")!;
      const textRight =
        pre.getBoundingClientRect().right - parseFloat(getComputedStyle(pre).paddingRight);
      // Walk text nodes and measure every non-space word's line tops.
      const walker = document.createTreeWalker(code, NodeFilter.SHOW_TEXT);
      const runs: Array<{ node: Text; start: number; end: number }> = [];
      let offset = 0;
      for (
        let node = walker.nextNode() as Text | null;
        node;
        node = walker.nextNode() as Text | null
      ) {
        const len = node.data.length;
        runs.push({ node, start: offset, end: offset + len });
        offset += len;
      }
      const full = runs.map((r) => r.node.data).join("");
      let cursor = 0;
      const wordLines = words.map((word) => {
        const start = full.indexOf(word, cursor);
        const end = start + word.length;
        cursor = end;
        const tops = new Set<number>();
        for (let i = start; i < end; i++) {
          const run = runs.find((r) => i >= r.start && i < r.end)!;
          const range = document.createRange();
          range.setStart(run.node, i - run.start);
          range.setEnd(run.node, i - run.start + 1);
          for (const rect of range.getClientRects()) {
            if (rect.width > 0) tops.add(Math.round(rect.top));
          }
        }
        return { word, lines: tops.size };
      });
      return {
        full,
        copyGap: copy.getBoundingClientRect().left - textRight,
        scrollWidth: pre.scrollWidth,
        clientWidth: pre.clientWidth,
        wordLines,
      };
    }, COMMAND);

    expect(measured.full).toBe(COMMAND);
    expect(measured.copyGap).toBeGreaterThanOrEqual(0);
    expect(measured.scrollWidth).toBeLessThanOrEqual(measured.clientWidth);
    for (const entry of measured.wordLines) {
      expect(entry, `word "${entry.word}" broke across lines`).toEqual({
        word: entry.word,
        lines: 1,
      });
    }

    await block.getByRole("button", { name: "Copy the text" }).click();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(COMMAND);
    const selected = await block.locator("pre code").evaluate((code) => {
      const range = document.createRange();
      range.selectNodeContents(code);
      const selection = window.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
      return selection.toString();
    });
    expect(selected).toBe(COMMAND);
  });

  test("a single word longer than the line still wraps inside the block", async ({ page }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}&access=admin&panel=closed`);
    await onEngine(page);
    await appendReply(page, "Give me the URL", `\`\`\`\ncurl -fsSL ${LONG_WORD}\n\`\`\``);
    const block = page.locator('[data-item="reply-layout"]').getByTestId("reply-code");
    await block.scrollIntoViewIfNeeded();

    const box = await block.locator("pre").evaluate((pre) => ({
      scrollWidth: pre.scrollWidth,
      clientWidth: pre.clientWidth,
      height: pre.getBoundingClientRect().height,
      lineHeight: Number.parseFloat(getComputedStyle(pre).lineHeight),
    }));

    expect(box.scrollWidth).toBeLessThanOrEqual(box.clientWidth);
    expect(box.height).toBeGreaterThan(box.lineHeight * 1.5);
  });
});

test.describe("F-065: normal bullet lists keep their bullets at 1440", () => {
  test.use(contextFor(WIDE));

  test("a regular bullet list keeps its disc marker alongside a checklist", async ({ page }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}&access=admin&panel=closed`);
    await onEngine(page);
    await appendReply(
      page,
      "Compare",
      "- Regular bullet\n- Another bullet\n\nChecklist:\n\n- [x] Done\n\n- [ ] Left",
    );
    const reply = page.locator('[data-item="reply-layout"] .md');
    await reply.scrollIntoViewIfNeeded();

    const markers = await reply.evaluate((md) => {
      const mdRect = md.getBoundingClientRect();
      const lists = [...md.querySelectorAll("ul")];
      return lists.map((ul) => {
        const li = ul.querySelector("li")!;
        const box = li.querySelector<HTMLInputElement>('input[type="checkbox"]');
        return {
          taskList: ul.classList.contains("contains-task-list"),
          ulStyle: getComputedStyle(ul).listStyleType,
          liStyle: getComputedStyle(li).listStyleType,
          boxLeftFromMd: box ? Math.round(box.getBoundingClientRect().left - mdRect.left) : null,
        };
      });
    });

    expect(markers).toEqual([
      { taskList: false, ulStyle: "disc", liStyle: "disc", boxLeftFromMd: null },
      { taskList: true, ulStyle: "none", liStyle: "none", boxLeftFromMd: 0 },
    ]);
  });
});
