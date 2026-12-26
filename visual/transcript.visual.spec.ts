// Parity rows for reading a transcript: the task's header, stamps, bubbles,
// markdown and wide tables, progress narration, and find.
import { expect, test, type Locator, type Page } from "@playwright/test";
import type { ClawtrateState } from "../packages/core/src/index.ts";
import { contextFor, openFixture, OTTO_DISK, settle, SIZES } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PIP_WEEK = "bot=pip&task=agent:pip:week";
const JUNIPER_EBOOKS = "bot=clawtrate-main-bot&task=agent:clawtrate-main-bot:ebook-apps";

const rect = async (locator: Locator) => (await locator.boundingBox())!;
const style = (locator: Locator, property: string) =>
  locator.evaluate((el, name) => getComputedStyle(el).getPropertyValue(name), property);

/** A colour token, resolved the way the browser resolves a colour. */
const tokenColor = (page: Page, token: string) =>
  page.evaluate((name) => {
    const probe = document.createElement("span");
    probe.style.color = `var(${name})`;
    document.querySelector(".transcript")!.append(probe);
    const color = getComputedStyle(probe).color;
    probe.remove();
    return color;
  }, token);

const atTop = (page: Page) =>
  page.locator(".transcript").evaluate((el) => {
    el.scrollTop = 0;
  });

test.use(contextFor(WIDE, "light"));

test("F-059: the task's header shows context use as tokens used out of the window, and no line when the gateway reports none", async ({
  page,
}) => {
  await openFixture(page, `scene=main&${OTTO_DISK}`, "light");
  await atTop(page);
  const context = page.getByTestId("task-context");
  await expect(context).toHaveText("Context: 18,432 of 128,000 tokens");
  // It sits right under the task's name, at the top of the conversation.
  const title = await rect(page.getByRole("heading", { level: 1 }));
  const line = await rect(context);
  expect(line.y).toBeGreaterThanOrEqual(title.y + title.height - 1);
  expect(line.y - (title.y + title.height)).toBeLessThan(8);
  // The task's context as the gateway reports it next, through the fixture's state.
  const report = (next: unknown) =>
    page.evaluate((value) => {
      const fixture = (
        window as unknown as {
          clawtrateFixture: {
            setState(
              f: (s: {
                tasksByBot: Record<string, Array<{ key: string; context?: unknown }>>;
              }) => unknown,
            ): void;
          };
        }
      ).clawtrateFixture;
      fixture.setState((state) => ({
        ...state,
        tasksByBot: {
          ...state.tasksByBot,
          otto: state.tasksByBot.otto!.map((t) =>
            t.key === "agent:otto:disk-space" ? { ...t, context: value ?? undefined } : t,
          ),
        },
      }));
    }, next);
  // After a run the gateway reports a new count, and the header follows it.
  await report({ used: 21_050, window: 128_000, fresh: true });
  await expect(context).toHaveText("Context: 21,050 of 128,000 tokens");
  // A count the gateway marks as from before the latest run reads "about".
  await report({ used: 21_050, window: 128_000, fresh: false });
  await expect(context).toHaveText("Context: about 21,050 of 128,000 tokens");
  // When a later read of the task carries no count, the line goes.
  await report(null);
  await expect(page.getByTestId("task-context")).toHaveCount(0);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  // Marlow's gateway reports none: the header has no context line, and says nothing in its place.
  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: /^Marlow(,|$)/ })
    .click();
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page.getByTestId("task-context")).toHaveCount(0);
  await expect(page.locator(".transcript")).not.toContainText("Context:");
});

test("F-063: centred grey stamps separate blocks: before the first message and after ten quiet minutes or a new day", async ({
  page,
}) => {
  await openFixture(page, `scene=main&${OTTO_DISK}`, "light");
  const stamps = page.locator(".transcript .stamp");
  // Yesterday's exchange, then today's, then a message more than ten minutes later.
  await expect(stamps).toHaveText(["Yesterday 2:40 PM", "Today 5:31 PM"]);
  const column = await rect(page.locator(".transcript-inner"));
  for (const stamp of await stamps.all()) {
    const box = await rect(stamp);
    expect(await style(stamp, "text-align")).toBe("center");
    expect(await style(stamp, "font-size")).toBe("12px");
    expect(await style(stamp, "color")).toBe(await tokenColor(page, "--text-faint"));
    expect(Math.abs(box.x + box.width / 2 - (column.x + column.width / 2))).toBeLessThanOrEqual(1);
  }
  // No time beside a message; its exact time is its tooltip.
  await expect(page.locator(".turn time")).toHaveCount(0);
  await expect(page.locator(".msg .bubble").first()).toHaveAttribute("title", /\d:\d\d/);

  // The same day: the last reply comes exactly ten minutes after the message
  // before it (no new stamp), then a minute more (a stamp before it).
  const delayLast = (minutes: number) =>
    page.evaluate((by) => {
      type Item = { timestamp: number | null };
      const fixture = (
        window as unknown as {
          clawtrateFixture: {
            setState: (
              change: (state: { transcripts: Record<string, { items: Item[] }> }) => object,
            ) => void;
          };
        }
      ).clawtrateFixture;
      fixture.setState((state) => {
        const key = "agent:otto:disk-space";
        const items = state.transcripts[key]!.items;
        const before = items.at(-2)!.timestamp!;
        const last = { ...items.at(-1)!, timestamp: before + by * 60_000 };
        return {
          ...state,
          transcripts: {
            ...state.transcripts,
            [key]: { ...state.transcripts[key]!, items: [...items.slice(0, -1), last] },
          },
        };
      });
    }, minutes);
  await delayLast(10);
  await expect(stamps).toHaveText(["Yesterday 2:40 PM", "Today 5:31 PM"]);
  await delayLast(11);
  await expect(stamps).toHaveText(["Yesterday 2:40 PM", "Today 5:31 PM", /^Today 5:4\d PM$/]);
  // The new stamp sits between the two messages.
  const [message, stamp] = await Promise.all([
    rect(page.locator(".msg").nth(-2)),
    rect(stamps.last()),
  ]);
  expect(stamp.y).toBeGreaterThan(message.y);
});

test("F-064: your messages are right-aligned round bubbles in the accent, and the appearance choice turns them neutral", async ({
  page,
}) => {
  // The original column is still available with Colors only.
  await page.addInitScript(() => localStorage.setItem("clawtrate.extended", "off"));
  await openFixture(page, `scene=main&${OTTO_DISK}`, "light");
  const bubble = page.locator('.msg[data-role="user"] .bubble').last();
  const column = await rect(page.locator(".transcript-inner"));
  const box = await rect(bubble);
  // Right-aligned with the column's padding, and rounded on every corner.
  expect(Math.abs(column.x + column.width - 20 - (box.x + box.width))).toBeLessThanOrEqual(1);
  expect(await style(bubble, "border-radius")).toBe("18px");
  const fill = () => style(bubble, "background-color");
  expect(await fill()).toBe(
    await page.evaluate(() => {
      const probe = document.createElement("span");
      probe.style.backgroundColor = "var(--accent)";
      document.body.append(probe);
      const color = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return color;
    }),
  );
  // The choice is in Settings, Appearance. Its colours fade for a moment; they are read once the
  // fade's class is gone.
  const choose = async (name: "Accent" | "Neutral") => {
    await page.keyboard.press("ControlOrMeta+,");
    await page.getByRole("button", { name: "Appearance", exact: true }).click();
    const radio = page
      .getByRole("radiogroup", { name: "Your messages" })
      .getByRole("radio", { name });
    await radio.click();
    await expect(radio).toBeChecked();
    await expect(page.locator("html")).not.toHaveClass(/(^|\s)ts-switching(\s|$)/);
  };
  await choose("Neutral");
  // Neutral is the inverse fill: black with white text in the light theme.
  expect(await fill()).toBe("rgb(17, 18, 19)");
  expect(await style(bubble, "color")).toBe("rgb(255, 255, 255)");
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-bubbles", "neutral");
  expect(
    await style(page.locator('.msg[data-role="user"] .bubble').last(), "background-color"),
  ).toBe("rgb(17, 18, 19)");
  await choose("Accent");
  await expect(page.locator("html")).not.toHaveAttribute("data-bubbles");
});

test("F-065: every message of the bot's is drawn one way, short notes and a structured answer alike, with no bubble on the column", async ({
  page,
}) => {
  // The original column is still available with Colors only.
  await page.addInitScript(() => localStorage.setItem("clawtrate.extended", "off"));
  await openFixture(page, `scene=main&${PIP_WEEK}`, "light");
  await atTop(page);
  const column = await rect(page.locator(".transcript-inner"));
  const bubbles = page.locator('.msg[data-role="assistant"] .bubble');
  await expect(bubbles).toHaveCount(4);
  for (const bubble of await bubbles.all()) {
    const box = await rect(bubble);
    expect(Math.abs(box.x - (column.x + 20))).toBeLessThanOrEqual(1);
    expect(await style(bubble, "background-color")).toBe("rgba(0, 0, 0, 0)");
  }
  // Two messages in a row from the bot: a small gap, 4 px.
  const third = await rect(bubbles.nth(2));
  const fourth = await rect(bubbles.nth(3));
  expect(Math.round(fourth.y - (third.y + third.height))).toBe(4);
  // No avatar or name beside a message in a one-to-one conversation.
  await expect(page.locator(".transcript .avatar")).toHaveCount(0);
  await expect(page.locator(".transcript")).not.toContainText("Pip:");
  // Markdown tables render, with header cells.
  const table = bubbles.nth(3).locator("table");
  await expect(table.locator("th")).toHaveCount(8);
  await expect(table.locator("tbody tr")).toHaveCount(3);
  // A reply with a table spans the full column, table and surrounding words alike.
  const wide = await rect(bubbles.nth(3));
  expect(wide.width).toBeGreaterThan(640);
  expect(wide.x + wide.width).toBeLessThanOrEqual(column.x + column.width - 20 + 1);
  const paragraph = await rect(bubbles.nth(3).locator("p"));
  expect(Math.abs(paragraph.width - wide.width)).toBeLessThanOrEqual(1);
  // A short table uses the same column and keeps its surrounding words at the same width.
  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: /^Otto(,|$)/ })
    .click();
  await page.getByRole("list", { name: "Otto's tasks" }).getByText("Disk almost full").click();
  const disk = page
    .locator('.msg[data-role="assistant"] .bubble')
    .filter({ has: page.locator("table") });
  expect(Math.abs((await rect(disk)).width - wide.width)).toBeLessThanOrEqual(1);
  expect(
    Math.abs((await rect(disk.locator(".md > p").first())).width - wide.width),
  ).toBeLessThanOrEqual(1);
});

test("F-065: bot replies render bold, emphasis, links, inline code, headings, lists and code blocks", async ({
  page,
}) => {
  await openFixture(page, `scene=main&${JUNIPER_EBOOKS}`, "light");
  const reply = page.locator('.msg[data-role="assistant"] .bubble').last();
  await expect(reply.locator("strong")).toHaveText("Libby by OverDrive");
  expect(Number(await style(reply.locator("strong"), "font-weight"))).toBeGreaterThan(
    Number(await style(reply.locator("p").first(), "font-weight")),
  );
  await expect(reply.locator("em")).toHaveText("the easiest of the three");
  expect(await style(reply.locator("em"), "font-style")).toBe("italic");
  const link = reply.getByRole("link", { name: "the library's help page" });
  await expect(link).toHaveAttribute("href", "https://example.org/library/help");
  // Links leave the app.
  await expect(link).toHaveAttribute("target", "_blank");
  await expect(reply.locator("code")).toHaveText("Add a library");
  expect(await style(reply.locator("code"), "font-family")).toMatch(/mono/i);
  // No markdown syntax is left showing.
  await expect(reply).not.toContainText("**");
  await expect(reply).not.toContainText("](");
  await expect(reply).not.toContainText("`");

  // Otto's report: headings, a numbered and a bulleted list, and a code block.
  await openFixture(page, `scene=main&${OTTO_DISK}`, "light");
  const bubbles = page.locator('.msg[data-role="assistant"] .bubble');
  await expect(bubbles.locator("h3")).toHaveText(["Found", "Changed", "Left"]);
  await expect(bubbles.locator("ol > li")).toHaveCount(3);
  await expect(bubbles.locator("ul > li")).toHaveCount(2);
  await expect(bubbles.locator("pre code")).toHaveText(
    "mv /var/lib/transcode-cache.old /var/lib/transcode-cache",
  );
});

test("F-065: on a narrow column a wide table scrolls inside its bubble", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openFixture(page, `scene=main&${PIP_WEEK}`, "light");
  const wrap = page.locator(".table-wrap");
  const sizes = await wrap.evaluate((el) => [el.scrollWidth, el.clientWidth]);
  expect(sizes[0]).toBeGreaterThan(sizes[1]!);
  const bubble = await rect(page.locator(".bubble").filter({ has: wrap }));
  expect(bubble.x + bubble.width).toBeLessThanOrEqual(390);
});

test("F-088: the bot's progress narration shows as short separate bubbles, in order, with its action cards between", async ({
  page,
}) => {
  // The cards between the bubbles: with "Show commands" on (conversation.md, 7.11), in history that
  // holds its calls and no run, as a gateway gives it. An engine's are the run's block (#4730).
  await openFixture(page, `scene=main&${PIP_WEEK}&commands=show`, "light");
  await atTop(page);
  const turn = page.getByTestId("transcript-turn").nth(1);
  const parts = await turn
    .locator(":scope > .msg, :scope > .action")
    .evaluateAll((nodes) =>
      nodes.map((node) =>
        node.classList.contains("action")
          ? `[${node.querySelector("summary")!.getAttribute("aria-label")!.split(",")[0]}]`
          : node.textContent!.trim().slice(0, 30),
      ),
    );
  expect(parts).toEqual([
    "On it. Checking your calendar ",
    "[Read this-week.md]",
    "Reading Thursday's notes now. ",
    "[Read thursday.md]",
    "Thursday is empty, so I kept i",
    "Here is the week, with Thursda",
  ]);
  // Each one is its own bubble.
  await expect(turn.locator(".bubble")).toHaveCount(4);
});

test("F-076: Cmd/Ctrl+F finds text in the open conversation", async ({ page }) => {
  await openFixture(page, `scene=main&${OTTO_DISK}`, "light");
  await settle(page);
  const transcript = page.locator(".transcript");
  await transcript.focus();
  await page.keyboard.press("ControlOrMeta+F");
  const field = page.getByRole("textbox", { name: "Find in conversation" });
  await expect(field).toBeFocused();
  // It takes the title pill's place in the header.
  await expect(page.locator(".title-pill")).toHaveCount(0);
  await field.fill("transcode cache");
  const count = page.getByTestId("find-bar").getByRole("status");
  const total = await page.evaluate(
    () =>
      (
        document
          .querySelector(".transcript-inner")!
          .textContent!.toLowerCase()
          .match(/transcode cache/g) ?? []
      ).length,
  );
  expect(total).toBeGreaterThan(2);
  await expect(count).toHaveText(`1 of ${total}`);
  const highlighted = () =>
    page.evaluate(() => {
      const registry = (CSS as unknown as { highlights: Map<string, Set<Range>> }).highlights;
      const current = [...(registry.get("clawtrate-find-current") ?? [])][0];
      return {
        all: registry.get("clawtrate-find")?.size ?? 0,
        current: current?.toString() ?? null,
        top: current?.getBoundingClientRect().top ?? null,
      };
    });
  expect(await highlighted()).toMatchObject({ all: total, current: "transcode cache" });
  // Enter and Shift+Enter step through the matches, and wrap.
  await page.keyboard.press("Enter");
  await expect(count).toHaveText(`2 of ${total}`);
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.press("Shift+Enter");
  await expect(count).toHaveText(`${total} of ${total}`);
  // The current match is scrolled into view, below the header band.
  const box = await rect(transcript);
  const { top } = await highlighted();
  expect(top!).toBeGreaterThan(box.y + 98 - 1);
  expect(top!).toBeLessThan(box.y + box.height);
  // Without Show commands the chat draws no action cards, so words only in one aren't found (#3888).
  await field.fill("Permission denied");
  await expect(count).toHaveText("No matches");
  await field.fill("no such words here");
  await expect(count).toHaveText("No matches");
  await expect(page.getByRole("button", { name: "Next match" })).toBeDisabled();
  // Escape closes it, clears the highlights and gives focus back.
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("find-bar")).toHaveCount(0);
  await expect(page.locator(".title-pill")).toBeVisible();
  await expect(transcript).toBeFocused();
  expect((await highlighted()).all).toBe(0);
  // With it on, a match inside a closed action card opens the card: its line, then its result.
  await openFixture(page, `scene=main&${OTTO_DISK}&commands=show`, "light");
  await settle(page);
  await transcript.focus();
  await page.keyboard.press("ControlOrMeta+F");
  await field.fill("Permission denied");
  await expect(count).toHaveText("1 of 2");
  await page.keyboard.press("Enter");
  await expect(count).toHaveText("2 of 2");
  await expect(page.locator("details.action[open]")).toHaveCount(1);
});

test("#103: Enter or Escape an input method takes in Find leaves the match and Find as they were", async ({
  page,
}) => {
  await openFixture(page, `scene=main&${OTTO_DISK}`, "light");
  await settle(page);
  await page.locator(".transcript").focus();
  await page.keyboard.press("ControlOrMeta+F");
  const field = page.getByRole("textbox", { name: "Find in conversation" });
  await field.fill("transcode cach");
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.imeSetComposition", { text: "e", selectionStart: 1, selectionEnd: 1 });
  await expect(field).toHaveValue("transcode cache");
  const count = page.getByTestId("find-bar").getByRole("status");
  await expect(count).toHaveText(/^1 of \d+$/);
  const total = (await count.textContent())!.replace("1 of ", "");
  for (const [key, own] of [
    ["Enter", 13],
    ["Escape", 27],
  ] as const)
    for (const windowsVirtualKeyCode of [229, own])
      await cdp.send("Input.dispatchKeyEvent", {
        type: "rawKeyDown",
        key,
        code: key,
        windowsVirtualKeyCode,
      });
  await settle(page);
  await expect(count).toHaveText(`1 of ${total}`);
  await expect(field).toBeFocused();
  // Pressed anew once the words are in, Enter steps and Escape closes, as before.
  await cdp.send("Input.insertText", { text: "e" });
  await expect(field).toHaveValue("transcode cache");
  await page.keyboard.press("Enter");
  await expect(count).toHaveText(`2 of ${total}`);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("find-bar")).toHaveCount(0);
});

test("F-076: find reads text as it is rendered, across bold, emphasis, links and inline code, but not from one block into the next", async ({
  page,
}) => {
  const find = async (query: string) => {
    const field = page.getByRole("textbox", { name: "Find in conversation" });
    if (!(await field.isVisible())) {
      await page.locator(".transcript").focus();
      await page.keyboard.press("ControlOrMeta+F");
    }
    await field.fill(query);
    const status = await page.getByTestId("find-bar").getByRole("status").textContent();
    const current = await page.evaluate(() => {
      const registry = (CSS as unknown as { highlights: Map<string, Set<Range>> }).highlights;
      return [...(registry.get("clawtrate-find-current") ?? [])][0]?.toString() ?? null;
    });
    return { status, current };
  };

  await openFixture(page, `scene=main&${OTTO_DISK}`, "light");
  await settle(page);
  // Inline code inside a sentence.
  expect(await find("transcode-cache.old instead of deleting")).toEqual({
    status: "1 of 1",
    current: "transcode-cache.old instead of deleting",
  });
  // The end of one paragraph and the code block after it are separate blocks,
  // and so are two cells of a table.
  expect(await find("to undo:mv")).toEqual({ status: "No matches", current: null });
  expect(await find("94%61%")).toEqual({ status: "No matches", current: null });
  await page.keyboard.press("Escape");

  await openFixture(page, `scene=main&${JUNIPER_EBOOKS}`, "light");
  await settle(page);
  const reply = page.locator('.msg[data-role="assistant"] .bubble').last();
  await expect(reply.locator("strong")).toHaveText("Libby by OverDrive");
  // Bold, then emphasis, then a link and inline code, each inside a longer phrase.
  for (const phrase of [
    "lists Libby by OverDrive on its",
    "it is the easiest of the three to start",
    "number on the library's help page, then choose Add a library if",
  ]) {
    expect(await find(phrase.toUpperCase())).toEqual({ status: "1 of 1", current: phrase });
  }
  // The highlighted range is the one in the page, and takes in the link and the code.
  const covered = await page.evaluate(() => {
    const registry = (CSS as unknown as { highlights: Map<string, Set<Range>> }).highlights;
    const contents = [...(registry.get("clawtrate-find-current") ?? [])][0]!.cloneContents();
    return [contents.querySelector("a")?.textContent, contents.querySelector("code")?.textContent];
  });
  expect(covered).toEqual(["the library's help page", "Add a library"]);
});

test.describe("Closing Find in a chat you can write in", () => {
  const WRITABLE = `scene=main&${OTTO_DISK}&engine=on&panel=closed&access=admin`;
  type Held = { held: FrameRequestCallback[]; own: typeof requestAnimationFrame };
  // The next frame is held, as on a busy machine, and run when the test says.
  const holdFrames = (page: Page) =>
    page.evaluate(() => {
      const w = window as unknown as Held;
      w.held = [];
      w.own = window.requestAnimationFrame.bind(window);
      window.requestAnimationFrame = (run) => (w.held.push(run), 0);
    });
  const runFrames = (page: Page) =>
    page.evaluate(() => {
      const w = window as unknown as Held;
      window.requestAnimationFrame = w.own;
      for (const run of w.held.splice(0)) run(performance.now());
    });
  const openFind = async (page: Page) => {
    await openFixture(page, WRITABLE, "light");
    await expect(page.locator(".composer-input")).toBeVisible();
    await page.locator(".transcript").focus();
    await page.keyboard.press("ControlOrMeta+F");
    await expect(page.getByRole("textbox", { name: "Find in conversation" })).toBeFocused();
  };

  test("#3433: Escape gives focus back to the transcript that opened Find, not the message field", async ({
    page,
  }) => {
    await openFind(page);
    await holdFrames(page);
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("find-bar")).toHaveCount(0);
    await runFrames(page);
    await expect(page.locator(".transcript")).toBeFocused();
  });

  test("#3433: a click into the message field right after Escape keeps focus there", async ({
    page,
  }) => {
    await openFind(page);
    await holdFrames(page);
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("find-bar")).toHaveCount(0);
    const message = page.locator(".composer-input");
    await message.click();
    await expect(message).toBeFocused();
    await runFrames(page);
    await expect(message).toBeFocused();
  });
});

test.describe("A task with hundreds of messages", () => {
  const LONG = `scene=main&${OTTO_DISK}&long=1000`;
  const turn = (page: Page, note: number) =>
    page.getByTestId("transcript-turn").filter({ hasText: `(note-${note})` });
  const allDrawn = (page: Page) =>
    expect(page.getByTestId("transcript-turn")).toHaveCount(1000, { timeout: 20_000 });

  test("#3090: it opens at its latest message and stays there while the older ones are drawn", async ({
    page,
  }) => {
    await openFixture(page, LONG, "light");
    await expect(turn(page, 1000)).toBeInViewport();
    await allDrawn(page);
    await settle(page);
    await expect(turn(page, 1000)).toBeInViewport();
    await expect(page.getByTestId("jump-latest")).toHaveCount(0);
  });

  test("#3464: opening a chat draws older messages while the newest reply changes every frame", async ({
    page,
  }) => {
    await openFixture(page, "scene=main&bot=otto&task=agent:otto:main&long=100&search=on", "light");
    // Let a batch take longer than a frame so the next word can interrupt it.
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 3 });
    const opened = await page.evaluate(async () => {
      type Fixture = { setState(change: (state: ClawtrateState) => ClawtrateState): void };
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      const key = "agent:otto:disk-space";
      document.querySelector<HTMLButtonElement>(`.rail [data-key="${key}"]`)!.click();
      for (let i = 0; i < 120; i++) {
        await new Promise(requestAnimationFrame);
        if (document.querySelector('.transcript [data-item="long-1"]')) return true;
        clawtrateFixture.setState((state) => {
          const chat = state.transcripts[key]!;
          const items = chat.items.slice();
          items[items.length - 1] = {
            ...items.at(-1)!,
            blocks: [{ kind: "text", text: `Checking file ${i + 1}` }],
          };
          return { ...state, transcripts: { ...state.transcripts, [key]: { ...chat, items } } };
        });
      }
      return false;
    });
    await cdp.detach();
    expect(opened).toBe(true);
    await expect(page.getByTestId("transcript-turn")).toHaveCount(100);
    await expect(page.getByText(/Checking file \d+/)).toBeInViewport();
  });

  test("#3090: a reader scrolled back keeps their message in place while older ones are drawn above it", async ({
    page,
  }) => {
    await openFixture(page, LONG, "light");
    const transcript = page.getByTestId("transcript");
    await transcript.evaluate((el) => {
      el.scrollTop -= 1500;
    });
    await settle(page);
    // Read as the next frame is drawn: a batch drawn since the last frame has moved the message
    // until the transcript's own resize observer puts it back, and an observer made later runs
    // after it.
    const read = await transcript.evaluate(
      (el) =>
        new Promise<{ item: string; top: number }>((resolve) => {
          const observer = new ResizeObserver(() => {
            observer.disconnect();
            const line = el.getBoundingClientRect().top + 200;
            const at = [...el.querySelectorAll<HTMLElement>("[data-item]")].find(
              (each) => each.getBoundingClientRect().top > line,
            )!;
            resolve({ item: at.dataset.item!, top: at.getBoundingClientRect().top });
          });
          observer.observe(el);
        }),
    );
    await allDrawn(page);
    await settle(page);
    const top = await transcript.evaluate(
      (el, item) => el.querySelector(`[data-item="${item}"]`)!.getBoundingClientRect().top,
      read.item,
    );
    expect(Math.abs(top - read.top)).toBeLessThanOrEqual(4);
  });

  for (const [count, tracked] of [
    [100, 91],
    [200, 191],
  ] as const) {
    test(`#3399: at ${count} messages, a scroll between a batch's drawing and its correction moves the reader by the scroll alone`, async ({
      page,
    }) => {
      // Opened from another task once the fonts are in, so the batches come after the scroll is set up.
      await openFixture(page, `scene=main&bot=otto&task=agent:otto:rotate-logs&long=${count}`);
      const moved = page.evaluate(
        (item) =>
          new Promise<{ before: number; scrolled: number }>((resolve) => {
            const top = () =>
              document.querySelector(`[data-item="${item}"]`)?.getBoundingClientRect().top;
            // Read each frame before it is laid out again: the place as last painted.
            let painted: number | undefined;
            let frame = requestAnimationFrame(function read() {
              painted = top() ?? painted;
              frame = requestAnimationFrame(read);
            });
            // A batch's rows are in, its correction not yet run: the reader scrolls up.
            const observer = new MutationObserver(() => {
              const element = document.querySelector<HTMLElement>(".transcript");
              if (!element || element.querySelectorAll("[data-item]").length < 80) return;
              observer.disconnect();
              cancelAnimationFrame(frame);
              const before = element.scrollTop;
              element.scrollTop -= 750;
              resolve({ before: painted!, scrolled: before - element.scrollTop });
            });
            observer.observe(document.body, { childList: true, subtree: true });
          }),
        `long-${tracked}`,
      );
      await page.getByTestId("task").filter({ hasText: "Disk almost full" }).click();
      const { before, scrolled } = await moved;
      expect(scrolled).toBe(750);
      await expect(page.getByTestId("transcript-turn")).toHaveCount(count, { timeout: 20_000 });
      await settle(page);
      const after = await page
        .locator(`[data-item="long-${tracked}"]`)
        .evaluate((el) => el.getBoundingClientRect().top);
      expect(Math.abs(after - (before + 750))).toBeLessThanOrEqual(1);
    });
  }

  test("#3464: a page of earlier history can lay out in sections without moving the line being read", async ({
    page,
  }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}&long=100&search=on&panel=closed`, "light");
    await expect(page.getByTestId("transcript-turn")).toHaveCount(100);
    const transcript = page.getByTestId("transcript");
    await transcript.evaluate((el) => (el.scrollTop = 100));
    await settle(page);
    const place = await transcript.evaluateHandle((el) => {
      const row = el.querySelector('[data-item="long-3"]')!;
      return { row, top: row.getBoundingClientRect().top };
    });
    await page.evaluate(() => {
      type Fixture = { setState(change: (state: ClawtrateState) => ClawtrateState): void };
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state) => {
        const key = "agent:otto:disk-space";
        const chat = state.transcripts[key]!;
        const earlier = chat.items.map((item, index) => ({
          ...item,
          id: `older-${index}`,
          timestamp: item.timestamp === null ? null : item.timestamp - 86_400_000,
        }));
        const items = [...earlier, ...chat.items];
        return { ...state, transcripts: { ...state.transcripts, [key]: { ...chat, items } } };
      });
    });
    await expect(page.getByTestId("transcript-turn")).toHaveCount(200);
    await settle(page);
    const moved = await place.evaluate(({ row, top }) =>
      row.isConnected ? Math.abs(row.getBoundingClientRect().top - top) : Infinity,
    );
    expect(moved).toBeLessThanOrEqual(4);
    const sections = transcript.locator('.history-section:has([data-item^="older-"])');
    expect(await sections.count()).toBeGreaterThan(1);
  });

  test("#3090: Find reaches its first message as it opens, and Jump to latest goes back to the end", async ({
    page,
  }) => {
    await openFixture(page, LONG, "light");
    await page.getByTestId("transcript").focus();
    await page.keyboard.press("ControlOrMeta+F");
    await page.getByRole("textbox", { name: "Find in conversation" }).fill("(note-1)");
    await expect(page.getByTestId("find-bar").getByRole("status")).toHaveText("1 of 1");
    await expect(turn(page, 1)).toBeInViewport();
    await page.keyboard.press("Escape");
    await page.getByTestId("jump-latest").click();
    await expect(turn(page, 1000)).toBeInViewport();
  });

  test("#3464 F-076: Find lands after a tall reply, including after narrowing the chat", async ({
    page,
  }) => {
    await openFixture(page, LONG + "&search=on&panel=closed&host=mac", "light");
    await allDrawn(page);
    // An older reply grows by several screens while the reader is at the end.
    await page.evaluate(() => {
      type Fixture = { setState(change: (state: ClawtrateState) => ClawtrateState): void };
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state) => {
        const key = "agent:otto:disk-space";
        const task = state.transcripts[key]!;
        const items = task.items.slice();
        items[499] = {
          ...items[499]!,
          blocks: [{ kind: "text", text: "The renewal check passed. ".repeat(320) }],
        };
        return { ...state, transcripts: { ...state.transcripts, [key]: { ...task, items } } };
      });
    });
    await settle(page);
    await page.getByTestId("transcript").focus();
    await page.keyboard.press("ControlOrMeta+F");
    const field = page.getByRole("textbox", { name: "Find in conversation" });
    await field.fill("certificate for media.local is fine");
    await expect(page.getByTestId("find-bar").getByRole("status")).toHaveText("1 of 125");
    const colors = await page.evaluate(() => {
      const match = CSS.highlights.get("clawtrate-find-current")!.values().next().value as Range;
      const word = match.startContainer.parentElement!;
      return ["clawtrate-find", "clawtrate-find-current", "quoting", "quoted"].map(
        (name) => getComputedStyle(word, `::highlight(${name})`).backgroundColor,
      );
    });
    expect(colors).not.toContain("rgba(0, 0, 0, 0)");
    expect(colors[0]).not.toBe(colors[1]);
    for (const width of [1440, 720]) {
      await page.setViewportSize({ width, height: 900 });
      await settle(page);
      for (const note of [501, 900]) {
        await field.fill(`(note-${note})`);
        await expect(page.getByTestId("find-bar").getByRole("status")).toHaveText("1 of 1");
        await settle(page);
        await expect(turn(page, note)).toBeInViewport();
      }
    }
  });

  test("#3464: entering a long chat with either arrow measures only messages near the view", async ({
    page,
  }) => {
    await openFixture(page, LONG + "&search=on", "light");
    await allDrawn(page);
    const transcript = page.getByTestId("transcript");
    for (const key of ["ArrowDown", "ArrowUp"]) {
      await transcript.focus();
      if (key === "ArrowUp") await atTop(page);
      await settle(page);
      const reads = await transcript.evaluate((el, key) => {
        // A read inside each skipped turn would lay out the whole chat on this key.
        const rect = Element.prototype.getBoundingClientRect;
        let count = 0;
        Element.prototype.getBoundingClientRect = function () {
          if (this.matches(".turn, .msg")) count++;
          return rect.call(this);
        };
        try {
          el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
          return count;
        } finally {
          Element.prototype.getBoundingClientRect = rect;
        }
      }, key);
      expect(reads).toBeLessThan(40);
      const focused = transcript.locator(".msg:focus");
      await expect(focused).toBeInViewport();
      const index = await focused.evaluate((el) =>
        Number(el.closest<HTMLElement>("[data-item]")?.dataset.item?.split("-")[1]),
      );
      if (key === "ArrowDown") expect(index).toBeGreaterThan(950);
      else expect(index).toBeLessThan(50);
    }
  });
});
