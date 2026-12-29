import { expect, test, type Page } from "@playwright/test";
import { startRecordingEngine } from "./recording-engine.ts";
import { seedBot } from "./seed.ts";

const REQUEST = "Name three fields.\n\nMAP=\nTRAIL=\nTOWN=\n\nKeep the order.";
const FIELDS = "MAP=red-valley\nTRAIL=dry\nTOWN=oak-hill";
const VERSE = "Along the river\nA lantern rocks\nThe reeds bow low";
const LONG = Array.from({ length: 80 }, (_, i) => `Field ${i}: green`).join("\n");
// The fields twice, two links on lines of their own between them, then a hard break, verse and a long list.
const REPLY = `${FIELDS}

[Trail map](https://example.invalid/map)
[Bus times](https://example.invalid/bus)

${FIELDS}

Gate one\x20\x20
Gate two
Gate three.

${VERSE}

${LONG}`;
const DRAWN = `${FIELDS}\n\nTrail map\nBus times\n\n${FIELDS}\n\nGate one\nGate two\nGate three.\n\n${VERSE}\n\n${LONG}`;
/** The reply up to the passages as engines and apps count it: a line between blocks and at a hard break alone. */
const FLAT = FIELDS.replaceAll("\n", " ");
const COUNTED = `${FLAT}\nTrail map Bus times\n${FLAT}\nGate one\nGate two Gate three.`;

/** Selects from the last `start` of the reply to the last `end`, as a drag does. */
const select = (page: Page, start: string, end: string) =>
  page
    .locator('.msg[data-role="assistant"] [data-markdown]')
    .last()
    .evaluate(
      (reply, [start, end]) => {
        const walk = document.createTreeWalker(reply, NodeFilter.SHOW_TEXT);
        const texts: Text[] = [];
        while (walk.nextNode()) texts.push(walk.currentNode as Text);
        const from = texts.findLast(({ data }) => data.includes(start!))!;
        const to = texts.findLast(({ data }) => data.includes(end!))!;
        const last = to.data.indexOf(end!) + end!.length;
        // Quote appears only while the passage is in view. Find left us near the end.
        from.parentElement!.scrollIntoView({ block: "center" });
        getSelection()!.setBaseAndExtent(from, from.data.indexOf(start!), to, last);
      },
      [start, end],
    );

test("#6453: a message's plain lines are drawn and copied as lines, also reopened, and quoted as every engine counts them", async ({
  page,
}) => {
  const own = await startRecordingEngine({
    answer: (text) => (text === REQUEST ? [{ type: "say", pieces: [REPLY] }] : undefined),
  });
  try {
    await seedBot(own.url, "Hazelwick", "full");
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.goto(own.url);
    const open = () =>
      page
        .getByTestId("bot-list")
        .getByRole("button", { name: /^Hazelwick(,|$)/ })
        .click();
    await open();
    const field = page.getByTestId("composer-input");
    await field.fill(REQUEST);
    await field.press("Enter");
    const words = (role: "user" | "assistant") =>
      page.locator(`.msg[data-role="${role}"] .bubble > [data-markdown]`).last();
    const drawn = async () => {
      await expect.poll(() => words("assistant").innerText()).toBe(DRAWN);
      expect(await words("user").innerText()).toBe(REQUEST);
    };
    await drawn();
    await page.reload();
    await open();
    await drawn();

    await expect(words("assistant").locator(".md-lines").last()).toHaveCSS(
      "white-space",
      "pre-line",
    );
    const message = page.getByTestId("message").filter({ hasText: "Field 79: green" });
    await message.locator(".msg > .bubble").hover();
    await message.getByTestId("message-actions").getByRole("button", { name: "More" }).click();
    await page.getByRole("menuitem", { name: "Copy text" }).click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(REPLY);

    await page.getByTestId("transcript").focus();
    await page.keyboard.press("ControlOrMeta+F");
    const find = page.getByRole("textbox", { name: "Find in conversation" });
    await find.fill("Field 74: green");
    await expect(page.getByTestId("find-bar").getByRole("status")).toHaveText("1 of 1");
    await expect
      .poll(() =>
        page.evaluate(() => {
          const [range] = [...(CSS.highlights.get("clawtrate-find-current") ?? [])] as Range[];
          return range && [range.toString(), range.startOffset];
        }),
      )
      .toEqual(["Field 74: green", LONG.indexOf("Field 74: green")]);
    await find.press("Escape");

    // Out of the message box, whose own copy is the browser's.
    await page.locator('.msg[data-role="assistant"]').last().focus();
    await select(page, "TRAIL=dry", "oak-hill");
    await page.keyboard.press("ControlOrMeta+c");
    const copied = await page.evaluate(async () => {
      const [item] = await navigator.clipboard.read();
      const of = async (type: string) => (await item!.getType(type)).text();
      return { plain: await of("text/plain"), html: await of("text/html") };
    });
    expect(copied.plain).toBe("TRAIL=dry\nTOWN=oak-hill");
    expect(copied.html).toContain("TRAIL=dry<br>TOWN=oak-hill");

    // A passage over a plain break, whose words are also earlier, and one over a hard break too.
    const passages = ["TRAIL=dry TOWN=oak-hill", "Gate one\nGate two Gate three."];
    for (const [start, end] of [
      ["TRAIL=dry", "oak-hill"],
      ["Gate one", "three."],
    ] as const) {
      await select(page, start, end);
      await page.getByRole("button", { name: "Quote", exact: true }).click();
      await page.getByRole("button", { name: "Add to draft" }).click();
    }
    const chosen = await page.evaluate(() => {
      const key = Object.keys(localStorage).find((name) => name.includes("draft-quotes"))!;
      const { quotes } = JSON.parse(localStorage.getItem(key)!) as {
        quotes: { text: string; reply: { at: number } }[];
      };
      return quotes.map(({ text, reply }) => ({ text, at: reply.at }));
    });
    expect(chosen).toEqual(passages.map((text) => ({ text, at: COUNTED.lastIndexOf(text) })));
    await field.fill("Check these.");
    await field.press("Enter");
    await expect.poll(() => own.turns.length).toBe(2);
    expect(own.turns[1]).toContain(`> ${passages[0]}\n`);

    // Each goes back to its own words, the first not to the same ones above.
    const sent = page.getByTestId("transcript").locator(".quoted-passage");
    await expect(sent).toHaveCount(2);
    for (const [i, nth, words] of [
      [0, 2, "TRAIL=dry\nTOWN=oak-hill"],
      [1, 3, "Gate oneGate two\nGate three."],
    ] as const) {
      await sent.nth(i).getByRole("button").click();
      const lit = () =>
        page.evaluate(() => {
          const [range] = [...(CSS.highlights.get("quoted") ?? [])] as Range[];
          if (!range) return null;
          const reply = range.startContainer.parentElement!.closest("[data-markdown]")!;
          const at = [...reply.querySelectorAll("p")].findIndex((p) =>
            p.contains(range.startContainer),
          );
          return [at, range.toString()];
        });
      await expect.poll(lit).toEqual([nth, words]);
      await page.getByRole("button", { name: "Back", exact: true }).click();
    }
  } finally {
    await own.stop();
  }
});
