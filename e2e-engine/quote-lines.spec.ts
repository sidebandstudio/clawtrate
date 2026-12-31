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
const FIRST = "Keep sets together. Leave the tall shelf empty.";
const SECOND = "Count the blue tickets twice.\nWrite the total on the green card.";
/** The reply up to there as engines and apps count it: a line only between blocks. */
const COUNTED =
  "Sort picture books by size. Keep sets together. Leave the tall shelf empty. Check it on Friday.\nSorting\n" +
  `Sort picture books by size. ${FIRST}\n${SECOND}`;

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

test("#6474: two passages, one over a plain line break, keep their comments through a refusal, are sent as every engine and app counts them, and are found again", async ({
  page,
}) => {
  const own = await startRecordingEngine({
    answer: (text) => (text === "Plan it" ? [{ type: "say", pieces: [REPLY] }] : undefined),
  });
  const viewer = await openViewer(own.url);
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
    // An engine from before takes a passage only where these words stand at its place.
    const chosen = await page.evaluate(() => {
      const key = Object.keys(localStorage).find((name) => name.includes("draft-quotes"))!;
      const { quotes } = JSON.parse(localStorage.getItem(key)!) as {
        quotes: { text: string; reply: { at: number } }[];
      };
      return quotes.map(({ text, reply }) => ({ text, at: reply.at }));
    });
    expect(chosen).toEqual([
      { text: FIRST, at: COUNTED.lastIndexOf(FIRST) },
      { text: SECOND, at: COUNTED.lastIndexOf(SECOND) },
    ]);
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

    await swap("wide shelf", "tall shelf");
    await field.press("Enter");
    await expect.poll(() => own.turns.length).toBe(2);
    expect(own.turns[1]).toBe(
      `> Quoting Rowan:\n> ${FIRST}\n\nUse two low shelves.\n\n` +
        `> Quoting Rowan:\n> ${SECOND.replace("\n", "\n> ")}\n\nAssign a helper.\n\nCheck these steps.`,
    );
    await expect(held).toHaveCount(0);

    const key = Object.values(viewer.state().tasksByBot).flat()[0]!.key;
    await viewer.call({ type: "openSession", key });
    const quoted = () =>
      viewer.state().transcripts[key]?.items.flatMap((item) => item.quotes ?? []) ?? [];
    await expect.poll(() => quoted().length).toBe(2);
    const messageId = quoted()[0]!.messageId;
    const from = { messageId, from: "Rowan", cut: false };
    const first = { ...from, at: COUNTED.lastIndexOf(FIRST), text: FIRST };
    const second = { ...from, at: COUNTED.lastIndexOf(SECOND), text: SECOND };
    // Both selections counted visible tags, even though these passages have none.
    expect(quoted()).toEqual([
      { ...first, tags: true, comment: "Use two low shelves." },
      { ...second, tags: true, comment: "Assign a helper." },
    ]);

    // An app that draws that break as a line may send one. It is recorded as the others are, so it
    // is found here, and by an app from before.
    await viewer.call({
      type: "sendMessage",
      key,
      text: "From an app that draws lines",
      mode: "auto",
      attachmentIds: [],
      quotes: [
        { messageId, at: first.at, text: FIRST.replace("together. ", "together.\n"), comment: "" },
      ],
    });
    const passages = page.getByTestId("transcript").locator(".quoted-passage");
    await expect(passages).toHaveCount(3);
    await expect.poll(() => quoted().length).toBe(3);
    expect(quoted()[2]).toEqual({ ...first, comment: "" });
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
