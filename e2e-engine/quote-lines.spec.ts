import { expect, test, type Page } from "@playwright/test";
import { startRecordingEngine } from "./recording-engine.ts";
import { seedBot } from "./seed.ts";
import { openViewer } from "./viewer.ts";

// The first passage's words are also in an earlier paragraph, broken over the same lines.
const LINES = "Sort picture books by size.  Keep sets together.\nLeave the tall shelf empty.";
const REPLY = `${LINES} Check it on Friday.

### Sorting

${LINES}

Count the blue tickets twice.

Write the **total** on the green card.

- A long item
  carries on.`;
const FIRST = "Keep sets together.\nLeave the tall shelf empty.";
const SECOND = "Count the blue tickets twice.\nWrite the total on the green card.";

/** Selects the last of the reply's words from `start` to the end of `end`, as a drag does. */
const select = (page: Page, start: string, end: string) =>
  page
    .locator('.msg[data-role="assistant"] [data-markdown]')
    .first()
    .evaluate(
      (reply, [start, end]) => {
        const walk = document.createTreeWalker(reply, NodeFilter.SHOW_TEXT);
        const texts: Text[] = [];
        while (walk.nextNode()) texts.push(walk.currentNode as Text);
        const from = texts.findLast(({ data }) => data.includes(start!))!;
        const to = texts.findLast(({ data }) => data.includes(end!))!;
        const last = to.data.indexOf(end!) + end!.length;
        getSelection()!.setBaseAndExtent(from, from.data.indexOf(start!), to, last);
      },
      [start, end],
    );

test("#6474: two passages, one over a plain line break, keep their comments and lines through a refusal, a send and a jump back", async ({
  page,
}, testInfo) => {
  const own = await startRecordingEngine({
    answer: (text) => (text === "Plan it" ? [{ type: "say", pieces: [REPLY] }] : undefined),
  });
  const viewer = await openViewer(own.url);
  /** What the person sees, at both widths. */
  const pictures = async (name: string) => {
    for (const [at, width, height] of [
      ["phone", 390, 844],
      ["1440", 1440, 900],
    ] as const) {
      await page.setViewportSize({ width, height });
      await testInfo.attach(`${name}-${at}`, {
        body: await page.screenshot(),
        contentType: "image/png",
      });
    }
  };
  try {
    await seedBot(own.url, "Rowan", "full");
    await page.goto(own.url);
    const open = () =>
      page
        .getByTestId("bot-list")
        .getByRole("button", { name: /^Rowan(,|$)/ })
        .click();
    await open();
    const field = page.getByTestId("composer-input");
    await field.fill("Plan it");
    await field.press("Enter");
    await expect(page.getByText("Write the total on the green card.")).toBeVisible();

    const held = page.getByRole("list", { name: "Quoted" }).getByRole("listitem");
    for (const [start, end, comment] of [
      ["Keep sets", "shelf empty.", "Use two low shelves."],
      ["Count the", "green card.", "Assign a helper."],
    ] as const) {
      await select(page, start, end);
      await page.getByRole("button", { name: "Quote", exact: true }).click();
      await page.getByPlaceholder("Add an optional comment…").fill(comment);
      await page.getByRole("button", { name: "Add to draft" }).click();
    }
    await expect(held).toHaveCount(2);
    await field.fill("Check these steps.");

    // A passage changed since it was chosen still stops the send, and leaves all of the draft.
    const swap = async (from: string, to: string) => {
      await page.evaluate(
        ([from, to]) => {
          const key = Object.keys(localStorage).find((name) => name.includes("draft-quotes"))!;
          localStorage.setItem(key, localStorage.getItem(key)!.replace(from!, to!));
        },
        [from, to],
      );
      await page.reload();
      await open();
      await expect(held).toHaveCount(2);
    };
    await swap("tall shelf", "wide shelf");
    await field.press("Enter");
    await expect(page.getByText("That passage doesn't match the reply.").first()).toBeVisible();
    await expect(held).toHaveCount(2);
    await expect(held.nth(0)).toContainText("Use two low shelves.");
    await expect(held.nth(1)).toContainText("Assign a helper.");
    await expect(field).toHaveValue("Check these steps.");
    expect(own.turns).toHaveLength(1);
    await pictures("quotes-refused");

    await swap("wide shelf", "tall shelf");
    await field.press("Enter");
    await expect.poll(() => own.turns.length).toBe(2);
    expect(own.turns[1]).toBe(
      `> Quoting Rowan:\n> ${FIRST.replace("\n", "\n> ")}\n\nUse two low shelves.\n\n` +
        `> Quoting Rowan:\n> ${SECOND.replace("\n", "\n> ")}\n\nAssign a helper.\n\nCheck these steps.`,
    );
    await expect(held).toHaveCount(0);
    await pictures("quotes-sent");

    const key = Object.values(viewer.state().tasksByBot).flat()[0]!.key;
    await viewer.call({ type: "openSession", key });
    const quoted = () =>
      viewer.state().transcripts[key]?.items.flatMap((item) => item.quotes ?? []) ?? [];
    await expect.poll(() => quoted().length).toBe(2);
    const messageId = quoted()[0]!.messageId;
    const words =
      "Sort picture books by size. Keep sets together.\nLeave the tall shelf empty. Check it on Friday.\nSorting\n" +
      "Sort picture books by size. Keep sets together.\nLeave the tall shelf empty.\n" +
      SECOND;
    const from = { messageId, from: "Rowan", cut: false };
    const first = { ...from, at: words.lastIndexOf(FIRST), text: FIRST };
    const second = { ...from, at: words.lastIndexOf(SECOND), text: SECOND };
    expect(quoted()).toEqual([
      { ...first, comment: "Use two low shelves." },
      { ...second, comment: "Assign a helper." },
    ]);

    // An app from before drew that break as a space. The engine takes it, and it is found here too.
    const flat = FIRST.replace("\n", " ");
    await viewer.call({
      type: "sendMessage",
      key,
      text: "From an older app",
      mode: "auto",
      attachmentIds: [],
      quotes: [{ messageId, at: first.at, text: flat, comment: "" }],
    });
    const passages = page.getByTestId("transcript").locator(".quoted-passage");
    await expect(passages).toHaveCount(3);
    for (const [i, end] of ["shelf empty.", "green card.", "shelf empty."].entries()) {
      await passages.nth(i).getByRole("button").click();
      const lit = () =>
        page.evaluate(() => {
          const [range] = [...(CSS.highlights.get("quoted") ?? [])] as Range[];
          if (!range) return null;
          // Its own paragraph, and not the earlier one with the same words.
          const nth = [...document.querySelectorAll("[data-markdown] p")].findIndex((p) =>
            p.contains(range.startContainer),
          );
          return [nth, range.toString().replace(/\s+/g, " ")];
        });
      const [start, nth] = i === 1 ? ["Count", 3] : ["Keep sets", 2];
      await expect.poll(lit).toEqual([nth, expect.stringMatching(`^${start}.*${end}$`)]);
      await page.getByRole("button", { name: "Back", exact: true }).click();
      await expect.poll(lit).toBeNull();
    }
  } finally {
    viewer.close();
    await own.stop();
  }
});
