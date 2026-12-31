// A chat longer than the 200 messages it shows at once, read back to its first message and down
// again, on an engine of its own.
import { expect, test, type Page } from "@playwright/test";
import { startScriptEngine } from "./script-engine.ts";
import { composer, openBot, transcript } from "./searching.ts";
import { seedBot, seedTask } from "./seed.ts";
import { openViewer, sendFrom } from "./viewer.ts";

/** Each entry is a message and its scripted reply. */
const ENTRIES = 150;

/** The entries drawn now, by their numbers, in their order. */
const drawn = (page: Page) =>
  transcript(page).evaluate((element) =>
    [...element.querySelectorAll('.msg[data-role="user"] .bubble')].flatMap((each) => {
      const said = /Entry (\d+)/.exec(each.textContent ?? "");
      return said ? [Number(said[1])] : [];
    }),
  );

/** The entry at the middle of the view, and how far down it is. */
const reading = (page: Page) =>
  transcript(page).evaluate((element) => {
    const view = element.getBoundingClientRect();
    const middle = view.top + view.height / 2;
    const all = [...element.querySelectorAll<HTMLElement>('.msg[data-role="user"]')];
    const at = all.find((each) => each.getBoundingClientRect().bottom > middle) ?? all.at(-1)!;
    return {
      entry: /Entry \d+/.exec(at.querySelector(".bubble")!.textContent ?? "")![0],
      top: at.getBoundingClientRect().top - view.top,
    };
  });

const frames = (page: Page) =>
  page.evaluate(async () => {
    for (let n = 0; n < 4; n++) await new Promise((done) => requestAnimationFrame(done));
  });

test("#5979: scrolling up reaches a long chat's first message, scrolling down misses none, and a place left there and a quote's original are reached again", async ({
  page,
}) => {
  test.setTimeout(240_000);
  const engine = await startScriptEngine();
  const other = await openViewer(engine.url);
  try {
    const bot = await seedBot(engine.url, "Bayberry");
    const key = await seedTask(engine.url, bot, "Alder log");
    await other.call({ type: "openSession", key });
    await sendFrom(other, key, "Entry 1");
    const firstAnswer = () =>
      other.state().transcripts[key]?.items.find(({ role }) => role === "assistant")?.messageId;
    await expect.poll(firstAnswer).toBeDefined();
    const first = firstAnswer();
    for (let n = 2; n <= ENTRIES; n++) await sendFrom(other, key, `Entry ${n}`);
    await seedTask(engine.url, bot, "Birch log");
    await expect.poll(() => other.state().transcripts[key]?.runs.at(-1)?.state).toBe("completed");
    // Both viewers share the host's one client, which holds every message it saw come. So the other
    // one is in this chat only while it sends, and the page has to read it.
    await other.call({ type: "closeSession", key });
    const fromOther = async (send: () => Promise<unknown>) => {
      await other.call({ type: "openSession", key });
      await send();
      await other.call({ type: "closeSession", key });
    };
    await openBot(page, engine.url, "Bayberry", "Alder log");
    const entry = (n: number) => transcript(page).getByText(`Entry ${n}`, { exact: true });
    await expect(entry(ENTRIES)).toBeInViewport();
    expect(await drawn(page)).not.toContain(1);
    await composer(page).fill("Keep this draft");

    const seen = new Set<number>();
    /** Scrolls that way, and waits for the page it brings: what is read stays where it is. */
    const readOn = async (way: "up" | "down") => {
      const before = await drawn(page);
      for (const n of before) seen.add(n);
      // At most 200 messages, and what came since the last page.
      expect(before.length).toBeLessThanOrEqual(102);
      await transcript(page).evaluate((element, up) => {
        const gap = element.querySelector<HTMLElement>("[data-gap]");
        const view = element.getBoundingClientRect();
        if (up) element.scrollTop = 200;
        else if (gap) element.scrollTop += gap.getBoundingClientRect().top - view.bottom - 200;
      }, way === "up");
      await frames(page);
      const at = await reading(page);
      // In a chat as long as it can be shown, a page comes for the reader's own scroll.
      await transcript(page).evaluate((element) => {
        element.dispatchEvent(new WheelEvent("wheel", { bubbles: true }));
      });
      await expect.poll(async () => String(await drawn(page))).not.toBe(String(before));
      await frames(page);
      const box = await transcript(page)
        .getByText(at.entry, { exact: true })
        .evaluate((each) => {
          const view = each.closest(".transcript")!.getBoundingClientRect();
          return each.closest(".msg")!.getBoundingClientRect().top - view.top;
        });
      expect(Math.abs(box - at.top), `${at.entry} stays where it was`).toBeLessThanOrEqual(4);
    };

    for (let reads = 0; reads < 20 && !(await drawn(page)).includes(1); reads++) await readOn("up");
    await transcript(page).evaluate((element) => (element.scrollTop = 0));
    await expect(entry(1)).toBeInViewport();
    await expect(page.getByTestId("earlier-not-shown")).toHaveCount(0);

    // An answer that comes meanwhile moves nothing, and is said to be there.
    await fromOther(() => sendFrom(other, key, `Entry ${ENTRIES + 1}`));
    await expect(entry(ENTRIES + 1)).toHaveCount(1);
    await expect(entry(1)).toBeInViewport();
    await expect(page.getByTestId("jump-latest")).toBeVisible();

    // Down again, each entry once and in order, until both parts meet.
    seen.clear();
    for (let reads = 0; reads < 20 && (await page.getByTestId("gap").count()) > 0; reads++)
      await readOn("down");
    for (const n of await drawn(page)) seen.add(n);
    expect([...seen].sort((a, b) => a - b)).toEqual(
      Array.from({ length: ENTRIES + 1 }, (_, n) => n + 1),
    );
    const now = await drawn(page);
    expect(now).toEqual(Array.from(now, (_, n) => now[0]! + n));

    // Far up once more, with the wheel itself, and to the live end in one press.
    const box = (await transcript(page).boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await expect
      .poll(
        async () => {
          await page.mouse.wheel(0, -4000);
          await frames(page);
          return drawn(page);
        },
        { timeout: 60_000 },
      )
      .toContain(1);
    await page.getByTestId("jump-latest").click();
    await expect(entry(ENTRIES + 1)).toBeInViewport();
    await expect(page.getByTestId("gap")).toHaveCount(1);
    await expect(page.getByTestId("jump-latest")).toHaveCount(0);
    await expect(composer(page)).toHaveValue("Keep this draft");

    // A place left far up is there again when the chat is opened again.
    await transcript(page).evaluate((element) => (element.scrollTop = 0));
    await frames(page);
    await entry(3).evaluate((each) => each.scrollIntoView({ block: "center" }));
    await expect(entry(3)).toBeInViewport();
    await frames(page);
    const tasks = page.getByRole("list", { name: "Bayberry's tasks" });
    const open = (name: string) => tasks.getByRole("button", { name, exact: true });
    await open("Birch log").click();
    await expect(open("Birch log")).toHaveAttribute("aria-current", "true");
    await open("Alder log").click();
    await expect(entry(3)).toBeInViewport({ timeout: 30_000 });

    // And a quote at the end leads to the first answer.
    expect(first).toBeDefined();
    await fromOther(() =>
      other.call({
        ...{ type: "sendMessage", key, text: "About this", mode: "auto", attachmentIds: [] },
        quotes: [{ messageId: first, at: 0, text: "Hello from", comment: "Say more" }],
      }),
    );
    await page.getByTestId("jump-latest").click();
    const quote = transcript(page).locator(".quoted-passage button").last();
    await expect(quote).toBeInViewport();
    await quote.click();
    await expect(transcript(page).locator(`[data-message="${first}"]`)).toBeInViewport({
      timeout: 30_000,
    });
    await expect(entry(1)).toBeInViewport();
  } finally {
    other.close();
    await engine.stop();
  }
});
