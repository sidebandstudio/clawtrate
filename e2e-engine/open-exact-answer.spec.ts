// From a person's message to another bot to the very answer in that bot's own task (#6802), on the
// engine in the real app. The scripted agent answers everything with the same words, so only the
// message's id tells the answer from what the bot said there later, and the task holds more messages
// than the host sends at first.
import { expect, test } from "@playwright/test";
import { startScriptEngine } from "./script-engine.ts";
import { composer, found, openBot, transcript } from "./searching.ts";
import { seedBot, seedTask } from "./seed.ts";
import { openViewer, sendFrom } from "./viewer.ts";

test("#6802: Open goes to the answer itself in the other bot's task, past more than a page of later replies with the same words, and back to the words not yet sent", async ({
  page,
}) => {
  const engine = await startScriptEngine();
  try {
    const alder = await seedBot(engine.url, "Alder");
    const bayberry = await seedBot(engine.url, "Bayberry");
    const key = await seedTask(engine.url, alder, "Alder log");
    const other = await openViewer(engine.url);
    const answers: { task: string; theirs: string }[] = [];
    try {
      await other.call({ type: "openSession", key });
      for (const text of ["Count the first bed", "Count the second bed"])
        await other.call({
          ...{ type: "sendMessage", key, text, mode: "auto", attachmentIds: [] },
          handTo: bayberry,
        });
      const handed = () =>
        (other.state().transcripts[key]?.items ?? []).flatMap((item) =>
          item.handedTo?.answer ? [item.handedTo] : [],
        );
      await expect.poll(() => handed().length).toBe(2);
      for (const { taskKey, answer } of handed()) {
        await other.call({ type: "openSession", key: taskKey });
        await expect.poll(() => other.state().transcripts[taskKey]?.items.length).toBe(2);
        const theirs = other.state().transcripts[taskKey]!.items[1]!.id;
        expect([answer!.theirId, answer!.messageId === theirs]).toEqual([theirs, false]);
        answers.push({ task: taskKey, theirs });
      }
      const [first] = answers;
      for (let n = 1; n <= 60; n++) await sendFrom(other, first!.task, "Entry " + n);
      const items = () => other.state().transcripts[first!.task]?.items ?? [];
      await expect.poll(() => items().length).toBeGreaterThan(101);
      await expect.poll(() => items().at(-1)?.role).toBe("assistant");
    } finally {
      other.close();
    }

    const draft = "Ask about the third bed too.";
    const cards = page.getByTestId("handed-card");
    const open = transcript(page).getByRole("button", { name: "Open in Bayberry", exact: true });
    await openBot(page, engine.url, "Alder");
    // Bayberry's replies can add “, unread” to the button's accessible name until we open it.
    const log = page
      .getByRole("list", { name: "Alder's tasks" })
      .getByTestId("task")
      .filter({ hasText: "Alder log" });
    await expect(log).toHaveAttribute("data-key", key);
    await log.click();
    await expect(log).toHaveAttribute("aria-current", "true");
    await composer(page).fill(draft);
    // Folded, then open, as the way back leaves it; then the second message's own answer.
    for (const [n, isOpen] of [
      [0, false],
      [0, true],
      [1, false],
    ] as const) {
      await expect(cards).toHaveCount(2);
      if (isOpen) await expect(cards.nth(n)).toHaveAttribute("open", "");
      else await expect(cards.nth(n)).not.toHaveAttribute("open", "");
      await open.nth(n).click();
      await expect(found(page)).toHaveCount(1);
      await expect(found(page)).toHaveAttribute("data-message", answers[n]!.theirs);
      await expect(found(page)).toBeInViewport();
      await expect(composer(page)).toHaveValue("");
      await page.keyboard.press("ControlOrMeta+BracketLeft");
      await expect(composer(page)).toHaveValue(draft);
      await expect(found(page)).toHaveCount(0);
    }
  } finally {
    await engine.stop();
  }
});
