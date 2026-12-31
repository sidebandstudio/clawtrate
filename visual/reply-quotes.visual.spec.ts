import { test, type Page } from "@playwright/test";
import type { BridgeCommand, TranscriptItem } from "../packages/core/src/index.ts";
import { contrastOf } from "../packages/ui/src/appearance/colour.ts";
import {
  contextFor,
  expect,
  openFixture,
  repeatsAlone,
  settle,
  showList,
  SIZES,
  THEMES,
  type Theme,
} from "./fixture.ts";
import { onEngine, OPEN, TASK, type Fixture } from "./link-chips-helpers.ts";

const repeated = "bubbles drift up";
const line = "At the start, bubbles drift up. When the light fades, bubbles drift up again.";
const code = "speed = 2\ndelay = 4";
const quote = (page: Page) => page.getByRole("button", { name: "Quote", exact: true });
const comment = (page: Page) => page.getByPlaceholder("Add an optional comment…");
const draft = (page: Page) => page.locator(".composer .quoted-passage");

async function open(page: Page, supported = true, theme: Theme = "dark") {
  await openFixture(page, OPEN + "&panel=closed", theme);
  await onEngine(page);
  await page.evaluate(
    ({ key, line, code, supported }) => {
      const { clawtrateFixture: host } = window as unknown as {
        clawtrateFixture: Fixture & { invoke: (command: BridgeCommand) => Promise<unknown> };
      };
      const row = (id: string, role: TranscriptItem["role"], text: string): TranscriptItem => ({
        id,
        messageId: id,
        role,
        timestamp: Date.now(),
        model: null,
        blocks: [{ kind: "text", text, ...(role === "assistant" && { messageId: id }) }],
      });
      const items = [
        row("ask", "user", "How should the animation start?"),
        row("first", "assistant", line),
        row("next", "user", "What controls the timing?"),
        row("second", "assistant", "Try these values.\n\n```\n" + code + "\n```"),
      ];
      host.setState((state) => ({
        ...state,
        connection: { ...state.connection, replyQuotes: supported },
        tasksByBot: {
          ...state.tasksByBot,
          otto: state.tasksByBot.otto!.map((task) =>
            task.key === key ? { ...task, title: "Animation timing" } : task,
          ),
        },
        transcripts: {
          ...state.transcripts,
          [key]: { ...state.transcripts[key]!, items, runs: [] },
        },
      }));
      const invoke = host.invoke.bind(host);
      host.invoke = async (command) => {
        if (command.type !== "sendMessage") return invoke(command);
        document.body.dataset.sends = String(Number(document.body.dataset.sends ?? 0) + 1);
        if (command.text === "Try again") throw new Error("The engine is offline.");
        const sent = {
          ...row("sent", "user", command.text),
          quotes: command.quotes?.map((q) => ({ ...q, from: "Otto" })) ?? [],
        };
        host.setState((state) => ({
          ...state,
          transcripts: {
            ...state.transcripts,
            [key]: { ...state.transcripts[key]!, items: [...items, sent] },
          },
        }));
        return { messageId: sent.id };
      };
    },
    { key: TASK, line, code, supported },
  );
  await expect(page.getByText(line)).toBeVisible();
  await settle(page);
}

async function select(page: Page, which = "first") {
  await page.locator('[data-message="' + which + '"] .md').evaluate(
    (el, { which, repeated }) => {
      const range = document.createRange();
      if (which === "first") {
        const node = el.querySelector("p")!.firstChild as Text;
        const at = node.data.lastIndexOf(repeated);
        range.setStart(node, at);
        range.setEnd(node, at + repeated.length);
      } else range.selectNodeContents(el.querySelector("code")!);
      el.scrollIntoView({ block: "center" });
      getSelection()!.removeAllRanges();
      getSelection()!.addRange(range);
    },
    { which, repeated },
  );
}

/** How many messages the page has sent. */
const sends = (page: Page) => page.evaluate(() => Number(document.body.dataset.sends ?? 0));

test.describe("reply quotes, with a key held", () => {
  test.use(contextFor(SIZES.find((size) => size.name === "1440")!));

  test("#7440: a quote can only join the draft when another bot is chosen", async ({ page }) => {
    await open(page);
    await page.evaluate(() => {
      const { clawtrateFixture: host } = window as unknown as {
        clawtrateFixture: Fixture & { invoke: (command: BridgeCommand) => Promise<unknown> };
      };
      const invoke = host.invoke.bind(host);
      const marlow = { kind: "bot", name: "Marlow", description: null, insert: "@Marlow" };
      host.invoke = (command) =>
        command.type === "readComposerMenu" && command.trigger === "@"
          ? Promise.resolve([{ ...marlow, botId: "marlow" }])
          : invoke(command);
      host.setState((state) => ({
        ...state,
        connection: { ...state.connection, handTo: true },
      }));
    });
    const input = page.getByTestId("composer-input");
    await input.fill("@Mar");
    await page.getByTestId("composer-menu-row").filter({ hasText: "Marlow" }).click();
    await expect(input).toHaveValue("");
    await expect(page.getByTestId("hand-to-chip")).toContainText("Marlow");
    await select(page);
    await quote(page).click();
    await comment(page).fill("Keep this part");
    const box = page.getByRole("group", { name: "Quote", exact: true });
    await expect(box.getByRole("button", { name: "Send" })).toHaveCount(0);
    await expect(box).toContainText("A message to another bot can carry only words and links.");
    await comment(page).press("ControlOrMeta+Enter");
    await expect(comment(page)).toHaveValue("Keep this part");
    await box.getByRole("button", { name: "Add to draft" }).click();
    await expect(draft(page)).toContainText("Keep this part");
    await expect(page.getByTestId("send")).toBeDisabled();
    expect(await sends(page)).toBe(0);
  });

  test("#5912: an unfinished comment survives Escape, a chat switch and a disconnect, then adds once", async ({
    page,
  }) => {
    await open(page);
    const resume = async (words: string) => {
      await select(page);
      await quote(page).click();
      await expect(comment(page)).toHaveValue(words);
    };
    await resume("");
    await comment(page).fill("Try slower");
    await page.keyboard.press("Escape");
    await expect(comment(page)).toHaveCount(0);
    await resume("Try slower");
    await comment(page).fill("Try slower at first");
    await page.getByTestId("task").filter({ hasText: "Weekly backup check" }).click();
    await expect(comment(page)).toHaveCount(0);
    await page.getByTestId("task").filter({ hasText: "Animation timing" }).click();
    await resume("Try slower at first");
    await comment(page).fill("Try slower at first, then faster");
    const connect = (status: "connected" | "reconnecting") =>
      page.evaluate((status) => {
        const { clawtrateFixture: host } = window as unknown as { clawtrateFixture: Fixture };
        host.setState((state) => ({ ...state, connection: { ...state.connection, status } }));
      }, status);
    await connect("reconnecting");
    await expect(comment(page)).toHaveCount(0);
    await connect("connected");
    await settle(page);
    await resume("Try slower at first, then faster");
    await expect(draft(page)).toHaveCount(0);
    await page.getByRole("button", { name: "Add to draft", exact: true }).click();
    await expect(draft(page)).toHaveCount(1);
    await expect(draft(page)).toContainText("Try slower at first, then faster");
    await resume("");
    await expect(draft(page)).toHaveCount(1);
    expect(await sends(page)).toBe(0);
  });

  test("#5578: held Cmd/Ctrl+Enter in a quote's comment sends nothing, held Enter adds nothing, and a new press sends once", async ({
    page,
  }) => {
    await open(page);
    await select(page);
    await quote(page).click();
    await comment(page).fill("Slower, please.");
    for (const command of [true, false]) {
      await repeatsAlone(page, "Enter", command);
      await settle(page);
      await expect(comment(page)).toHaveValue("Slower, please.");
      expect(await sends(page)).toBe(0);
      await expect(draft(page)).toHaveCount(0);
    }
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect(page.locator('[data-message="sent"]')).toHaveCount(1);
    await expect(comment(page)).toHaveCount(0);
    expect(await sends(page)).toBe(1);
  });
});

/**
 * What a quote above the message box is drawn with, read in the page: its left line, its corners,
 * its own fill, that fill as it stands on the message box, and its words' colours there.
 */
const drawnQuote = (page: Page) =>
  draft(page)
    .first()
    .evaluate((quote) => {
      const ctx = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
      const paint = (...colors: string[]) => {
        ctx.clearRect(0, 0, 1, 1);
        for (const color of colors) {
          ctx.fillStyle = color;
          ctx.fillRect(0, 0, 1, 1);
        }
        const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
        return { r: r!, g: g!, b: b!, a: a! };
      };
      const box = getComputedStyle(quote.closest(".composer-box")!).backgroundColor;
      const style = getComputedStyle(quote);
      const fill = style.backgroundColor;
      const token = (name: string) => style.getPropertyValue(name).trim();
      return {
        line: style.borderLeftWidth,
        shadow: style.boxShadow,
        corner: style.borderTopLeftRadius,
        round: token("--radius-md"),
        fill: paint(fill),
        neutral: paint(token("--bg-selected")),
        box: paint(box),
        ground: paint(box, fill),
        // The bot's name, the passage's first words and the comment.
        words: [...quote.querySelectorAll(".unfold b, .unfold span, p")].map((el) => ({
          text: el.textContent,
          color: paint(box, fill, getComputedStyle(el).color),
        })),
      };
    });

for (const theme of THEMES) {
  for (const size of SIZES.filter((size) => size.name === "1440" || size.phone)) {
    test.describe("reply quotes " + size.name + " " + theme, () => {
      test.use(contextFor(size, theme));

      test("#6326: a quote above the message box stands on a quiet fill, with no line at its left and words that keep their contrast", async ({
        page,
      }) => {
        await open(page, true, theme);
        await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
        for (const [which, words] of [
          ["first", "Go slower"],
          ["second", "Keep both"],
        ] as const) {
          await select(page, which);
          await quote(page).click();
          await comment(page).fill(words);
          await comment(page).press("Enter");
        }
        await expect(draft(page)).toHaveCount(2);
        await settle(page);
        const seen = await drawnQuote(page);
        expect(seen.line).toBe("0px");
        expect(seen.shadow).toBe("none");
        expect(seen.corner).toBe(seen.round);
        expect(seen.fill).toEqual(seen.neutral);
        expect(seen.ground).not.toEqual(seen.box);
        expect(seen.words.map(({ text }) => text)).toEqual(["Otto", repeated, "Go slower"]);
        for (const { text, color } of seen.words)
          expect(contrastOf(color, seen.ground), text ?? "").toBeGreaterThanOrEqual(4.5);
        // Two quotes stand apart, and neither is wider than the box they are in.
        const [one, two] = await draft(page).evaluateAll((all) =>
          all.map((each) => {
            const { top, bottom, left, right } = each.getBoundingClientRect();
            const box = each.closest(".composer-box")!.getBoundingClientRect();
            return { top, bottom, within: left > box.left && right < box.right };
          }),
        );
        expect(two!.top).toBeGreaterThan(one!.bottom);
        expect([one!.within, two!.within]).toEqual([true, true]);

        // The comment's field keeps a ground and a line of its own on the quote's fill, as far from
        // the row above it as from the quote's edges.
        const ring = () =>
          page.locator(".composer-box").evaluate((box) => getComputedStyle(box).boxShadow);
        await page.getByTestId("composer-input").focus();
        const typing = await ring();
        await page.getByTestId("composer-input").blur();
        const still = await ring();
        expect(typing).not.toBe(still);
        await draft(page).first().getByText("Edit").click();
        const edit = page.getByRole("textbox", { name: "Edit comment" });
        await expect(edit).toBeFocused();
        const field = await edit.evaluate((el) => {
          const quoted = el.closest(".quoted-passage")!;
          const its = el.getBoundingClientRect();
          const around = quoted.getBoundingClientRect();
          const row = quoted.querySelector(".quote-row")!.getBoundingClientRect();
          const { backgroundColor, borderLeftWidth } = getComputedStyle(el);
          const gaps = [
            its.top - row.bottom,
            its.left - around.left,
            around.right - its.right,
            around.bottom - its.bottom,
          ];
          return {
            line: borderLeftWidth,
            apart: backgroundColor !== getComputedStyle(quoted).backgroundColor,
            gaps: gaps.map(Math.round),
          };
        });
        expect(field).toEqual({ line: "1px", apart: true, gaps: [10, 10, 10, 10] });
        // The field typed in has the only ring.
        await expect.poll(ring).toBe(still);
      });
    });
  }
}

for (const size of SIZES.filter((size) => size.name === "1440" || size.phone)) {
  test.describe("reply quotes " + size.name + " dark", () => {
    test.use(contextFor(size));
    const picture = async (page: Page, state: string) => {
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot("3124-" + state + "-dark-" + size.name + ".png");
    };

    test("F-779: Tab reaches Quote, Escape closes it and an attachment allows only Add to draft", async ({
      page,
    }) => {
      await open(page);
      await select(page);
      await expect(quote(page)).toBeVisible();
      await picture(page, "selection");
      await page.keyboard.press("Tab");
      await expect(quote(page)).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(comment(page)).toBeFocused();
      await expect(page.locator(".quote-box").getByText("Send")).toBeVisible();
      await comment(page).fill("Keep this, but make the bubbles drift more slowly.");
      await picture(page, "comment");
      await page.keyboard.press("Escape");
      await expect(comment(page)).toHaveCount(0);
      await expect(draft(page)).toHaveCount(0);
      await expect(page.locator('[data-message="first"] .msg')).toBeFocused();
      await page.locator('.composer input[type="file"]').setInputFiles({
        name: "timing.txt",
        mimeType: "text/plain",
        buffer: Buffer.from("Animation"),
      });
      await expect(page.locator(".attachments")).toContainText("timing.txt");
      await select(page);
      await quote(page).click();
      await expect(page.locator(".quote-box").getByText("Send")).toHaveCount(0);
      await expect(comment(page)).toHaveValue("Keep this, but make the bubbles drift more slowly.");
      await comment(page).fill("");
      await comment(page).press("Meta+Enter");
      await expect(comment(page)).toBeFocused();
      await picture(page, "attachment");
      await comment(page).press("Enter");
      await draft(page)
        .getByRole("button", { name: /Remove the quote/ })
        .click();
      await expect(draft(page)).toHaveCount(0);
    });

    test("#7274: a long reply that comes while a comment is written leaves its box on screen with the keyboard, and the chat at its end", async ({
      page,
    }) => {
      await open(page);
      const chat = page.getByTestId("transcript");
      const fromEnd = () =>
        chat.evaluate((node) => node.scrollHeight - node.scrollTop - node.clientHeight);
      await select(page, "second");
      await chat.evaluate((node) => node.scrollTo({ top: node.scrollHeight }));
      await expect.poll(fromEnd).toBeLessThan(1);
      await quote(page).click();
      await page.keyboard.type("Try ");
      await page.evaluate((key) => {
        const { clawtrateFixture: host } = window as unknown as { clawtrateFixture: Fixture };
        host.setState((state) => {
          const was = state.transcripts[key]!;
          const text = Array.from({ length: 60 }, (_, n) => `Step ${n + 1} is slower.`).join(
            "\n\n",
          );
          const reply: TranscriptItem = {
            ...{ id: "long", messageId: "long", role: "assistant", timestamp: Date.now() },
            ...{ model: null, blocks: [{ kind: "text", text, messageId: "long" }] },
          };
          return {
            ...state,
            transcripts: { ...state.transcripts, [key]: { ...was, items: [...was.items, reply] } },
          };
        });
      }, TASK);
      await expect(page.getByText("Step 60 is slower.")).toBeInViewport();
      await expect.poll(fromEnd).toBeLessThan(1);
      await expect(comment(page)).toBeInViewport({ ratio: 1 });
      await expect(comment(page)).toBeFocused();
      await page.keyboard.type("slower");
      await expect(comment(page)).toHaveValue("Try slower");
      await page.keyboard.press("Enter");
      await expect(draft(page)).toContainText("Try slower");
      // The draft makes the chat shorter, and its end is followed as that is laid out, before it is drawn.
      await expect.poll(fromEnd).toBeLessThan(1);
    });

    test("F-779: Escape in Find leaves the comment open", async ({ page }) => {
      await open(page);
      await select(page);
      await quote(page).click();
      await comment(page).fill("Keep this");
      await comment(page).press("ControlOrMeta+f");
      const find = page.getByPlaceholder("Find in conversation");
      await expect(find).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(find).toHaveCount(0);
      await expect(comment(page)).toHaveValue("Keep this");
    });

    test("F-779: quote the visible part of a cut reply and reopen it", async ({ page }) => {
      await open(page);
      await page.evaluate((key) => {
        const { clawtrateFixture: host } = window as unknown as { clawtrateFixture: Fixture };
        host.setState((state) => {
          const t = state.transcripts[key]!;
          const items = t.items.map((item) =>
            item.id === "first" ? { ...item, cut: ["blocks[0].text"] } : item,
          );
          return { ...state, transcripts: { ...state.transcripts, [key]: { ...t, items } } };
        });
      }, TASK);
      await expect(page.getByTestId("cut-text")).toBeVisible();
      await select(page);
      await quote(page).click();
      await comment(page).press("Control+Enter");
      await page.locator(".sent-quotes button").click();
      await expect(page.locator(".quote-back")).toBeVisible();
    });

    test("F-780: two passages, multiline code, editing, switching tasks and a failed send", async ({
      page,
    }) => {
      await open(page);
      await select(page);
      await quote(page).click();
      await comment(page).fill("Go slower");
      await comment(page).press("Enter");
      await expect(draft(page)).toContainText("Go slower");
      await select(page, "second");
      await quote(page).click();
      await expect(page.locator(".quote-box").getByText("Send")).toHaveCount(0);
      await comment(page).fill("Keep both");
      await comment(page).press("Shift+Enter");
      await comment(page).pressSequentially("Try half speed");
      await comment(page).press("Enter");
      await expect(draft(page)).toHaveCount(2);
      await picture(page, "draft");
      await draft(page).last().getByRole("button", { expanded: false }).click();
      await expect(draft(page).last().getByText(code)).toBeVisible();
      await draft(page).first().getByText("Edit").click();
      const edit = page.getByRole("textbox", { name: "Edit comment" });
      await edit.fill("Make this slower.");
      await picture(page, "edit");
      await edit.press("Enter");
      await showList(page);
      await page.getByTestId("task").filter({ hasText: "Weekly backup check" }).click();
      await expect(draft(page)).toHaveCount(0);
      await showList(page);
      await page.getByTestId("task").filter({ hasText: "Animation timing" }).click();
      await expect(draft(page)).toHaveCount(2);
      const input = page.getByTestId("composer-input");
      await input.fill("Try again");
      await input.press("Enter");
      await expect(page.getByText("The engine is offline.")).toBeVisible();
      await expect(input).toHaveValue("Try again");
      await expect(draft(page).first()).toContainText("Make this slower.");
      await expect(draft(page).last()).toContainText("Try half speed");
      await picture(page, "restored");
      await page.getByRole("button", { name: "Dismiss", exact: true }).click();
      await input.fill("Use this timing.");
      await input.press("Enter");
      const bars = page.locator(".sent-quotes .quoted-passage");
      await expect(bars).toHaveCount(2);
      await expect(bars.last().locator("span")).toHaveText(code, { useInnerText: true });
      await expect(bars.last().locator("p")).toHaveText("Keep both\nTry half speed");
      await picture(page, "sent");
    });

    test("#1564: a quoted send that didn't go is whole after a reload, its passages with its words", async ({
      page,
    }) => {
      await open(page);
      await select(page);
      await quote(page).click();
      await comment(page).fill("Go slower");
      await comment(page).press("Enter");
      const input = page.getByTestId("composer-input");
      await input.fill("Try again");
      await input.press("Enter");
      await expect(page.getByText("The engine is offline.")).toBeVisible();
      await expect(input).toHaveValue("Try again");
      await expect(draft(page)).toContainText("Go slower");
      await open(page);
      await expect(input).toHaveValue("Try again");
      await expect(draft(page)).toHaveCount(1);
      await expect(draft(page)).toContainText("Go slower");
      // Sent then, nothing of it waits after another reload.
      await input.fill("Use this timing.");
      await input.press("Enter");
      await expect(page.locator(".sent-quotes .quoted-passage")).toHaveCount(1);
      await open(page);
      await expect(input).toHaveValue("");
      await expect(draft(page)).toHaveCount(0);
    });

    test("F-781: jump to the second occurrence only, go back and keep a deleted original readable", async ({
      page,
    }) => {
      await open(page);
      await select(page);
      await quote(page).click();
      await comment(page).fill("Slow down here.");
      await comment(page).press("Control+Enter");
      const bar = page.locator(".sent-quotes .quoted-passage button");
      await expect(bar).toBeVisible();
      await page.evaluate((key) => {
        const { clawtrateFixture: host } = window as unknown as { clawtrateFixture: Fixture };
        host.setState((state) => {
          const t = state.transcripts[key]!;
          const more: TranscriptItem[] = [
            {
              ...t.items[3]!,
              id: "preview",
              messageId: "preview",
              blocks: [
                {
                  kind: "text",
                  messageId: "preview",
                  text:
                    "Here is the timing for each frame.\n\n" +
                    Array.from(
                      { length: 20 },
                      (_, i) => "- Frame " + (i + 1) + " at " + (i + 1) * 250 + " ms",
                    ).join("\n"),
                },
              ],
            },
          ];
          return {
            ...state,
            transcripts: {
              ...state.transcripts,
              [key]: { ...t, items: [...t.items.slice(0, -1), ...more, t.items.at(-1)!] },
            },
          };
        });
      }, TASK);
      await expect(page.locator('[data-item="sent"]')).toHaveAttribute("data-words", "true");
      await bar.scrollIntoViewIfNeeded();
      await bar.click();
      await expect(page.getByText(line)).toBeInViewport();
      const at = await page.evaluate(
        () => (CSS.highlights.get("quoted")?.values().next().value as Range).startOffset,
      );
      expect(at).toBe(line.lastIndexOf(repeated));
      const transcript = page.getByTestId("transcript");
      const bottom = await transcript.evaluate((el) => el.getBoundingClientRect().bottom);
      expect(
        await page.locator(".quote-back").evaluate((el) => el.getBoundingClientRect().top),
      ).toBeGreaterThanOrEqual(bottom);
      await picture(page, "jump");
      await page.locator(".quote-back").click();
      await expect(bar).toBeInViewport();
      await page.evaluate((key) => {
        const { clawtrateFixture: host } = window as unknown as { clawtrateFixture: Fixture };
        host.setState((state) => {
          const t = state.transcripts[key]!;
          return {
            ...state,
            transcripts: {
              ...state.transcripts,
              [key]: {
                ...t,
                items: t.items.filter((item) => item.id !== "first" && item.id !== "preview"),
              },
            },
          };
        });
      }, TASK);
      await bar.click();
      await expect(page.getByText("Original unavailable.")).toBeVisible();
      await expect(bar).toContainText(repeated);
      await picture(page, "unavailable");
    });

    test("F-781: Back follows the outgoing quote into history", async ({ page }) => {
      await open(page);
      await page.evaluate(
        ({ key, repeated, at }) => {
          const { clawtrateFixture: host } = window as unknown as { clawtrateFixture: Fixture };
          const t = host.getState().transcripts[key]!;
          const quotes = [{ messageId: "first", at, text: repeated, comment: "Keep this" }];
          const outgoing = {
            id: "send-1",
            text: "",
            quotes,
            mode: "new" as const,
            status: "sending" as const,
            runId: null,
            messageSeq: null,
            leftAt: null,
            createdAt: Date.now(),
            error: null,
            attachments: [],
            onItsWay: true as const,
          };
          host.setState((state) => ({
            ...state,
            transcripts: { ...state.transcripts, [key]: { ...t, outbox: [outgoing] } },
          }));
          window.addEventListener(
            "record-send",
            () => {
              const sent = {
                ...t.items[0]!,
                id: "sent",
                messageId: "sent",
                idempotencyKey: outgoing.id,
                blocks: [],
                quotes,
              };
              host.setState((state) => ({
                ...state,
                transcripts: { ...state.transcripts, [key]: { ...t, items: [...t.items, sent] } },
              }));
            },
            { once: true },
          );
        },
        { key: TASK, repeated, at: line.lastIndexOf(repeated) },
      );
      await page.getByTestId("outgoing").locator(".sent-quotes button").click();
      const back = page.locator(".quote-back");
      await expect(back).toBeVisible();
      await page.evaluate(() => window.dispatchEvent(new Event("record-send")));
      const recorded = page.locator('[data-message="sent"] .sent-quotes button');
      await expect(recorded).toBeVisible();
      await back.click();
      await expect(recorded).toBeFocused();
    });

    test("F-781: load earlier pages for a quoted reply and return to the same place", async ({
      page,
    }) => {
      await open(page);
      await page.evaluate(
        ({ key, repeated, at }) => {
          const { clawtrateFixture: host } = window as unknown as {
            clawtrateFixture: Fixture & { send: (command: BridgeCommand) => Promise<void> };
          };
          const t = host.getState().transcripts[key]!;
          const source = t.items[1]!;
          const recent = Array.from({ length: 25 }, (_, i) => ({
            ...t.items[0]!,
            id: "recent-" + i,
            messageId: "recent-" + i,
            blocks: [{ kind: "text" as const, text: "Check frame " + i }],
          }));
          const sent = {
            ...t.items[0]!,
            id: "sent",
            messageId: "sent",
            blocks: [],
            quotes: [
              { messageId: "first", at, text: repeated, from: "Otto", comment: "Slow down here." },
            ],
          };
          const show = (items: TranscriptItem[], hasMore: boolean) =>
            host.setState((state) => ({
              ...state,
              transcripts: { ...state.transcripts, [key]: { ...t, items, hasMore } },
            }));
          const send = host.send.bind(host);
          host.send = async (command) => {
            if (command.type !== "loadEarlier" || command.key !== key) return send(command);
            const items = host.getState().transcripts[key]!.items;
            if (items[0]!.id === "recent-0")
              await new Promise<void>((resolve) =>
                window.addEventListener("show-earlier", () => resolve(), { once: true }),
              );
            // Desktop sends its batched snapshot after the command has returned.
            requestAnimationFrame(() => {
              if (items[0]!.id === "next") show([source, ...items], false);
              else {
                // The new history row replaces the button while its jump is waiting.
                show(
                  [
                    t.items[2]!,
                    ...items.slice(0, -1),
                    { ...sent, id: "recorded", idempotencyKey: sent.id },
                  ],
                  true,
                );
              }
            });
          };
          show([...recent, sent], false);
        },
        { key: TASK, repeated, at: line.lastIndexOf(repeated) },
      );
      const bar = page.locator(".sent-quotes .quoted-passage button");
      await bar.scrollIntoViewIfNeeded();
      await settle(page);
      await page.evaluate((key) => {
        const { clawtrateFixture: host } = window as unknown as { clawtrateFixture: Fixture };
        host.setState((state) => ({
          ...state,
          transcripts: {
            ...state.transcripts,
            [key]: { ...state.transcripts[key]!, hasMore: true },
          },
        }));
      }, TASK);
      await settle(page);
      await expect(page.getByText(line)).toHaveCount(0);
      const top = await bar.evaluate((el) => el.getBoundingClientRect().top);
      await bar.click();
      await expect(page.locator(".quoted-passage [role=status]")).toHaveText(
        "Loading earlier messages…",
      );
      await picture(page, "earlier");
      await page.evaluate(() => window.dispatchEvent(new Event("show-earlier")));
      await expect(page.locator(".quote-back")).toBeVisible();
      await expect(page.getByText(line)).toBeInViewport();
      expect(
        await page.evaluate(
          () => (CSS.highlights.get("quoted")?.values().next().value as Range).startOffset,
        ),
      ).toBe(line.lastIndexOf(repeated));
      await page.locator(".quote-back").click();
      await expect(bar).toBeFocused();
      await expect
        .poll(async () =>
          Math.abs((await bar.evaluate((el) => el.getBoundingClientRect().top)) - top),
        )
        .toBeLessThan(2);
      await expect(page.getByText("Original unavailable.")).toHaveCount(0);
      await page.evaluate((key) => {
        const { clawtrateFixture: host } = window as unknown as { clawtrateFixture: Fixture };
        host.setState((state) => {
          const t = state.transcripts[key]!;
          return {
            ...state,
            transcripts: {
              ...state.transcripts,
              [key]: { ...t, items: t.items.slice(1), hasMore: true, earlierLimit: true },
            },
          };
        });
      }, TASK);
      await bar.click();
      await expect(page.getByText("This reply isn't shown here.")).toBeVisible();
      await expect(page.getByText("Original unavailable.")).toHaveCount(0);
      await picture(page, "history-limit");
    });

    test("F-779: only the rendered words inside a single reply can be quoted", async ({ page }) => {
      await open(page);
      await page.evaluate(() => {
        const first = document.querySelector('[data-message="first"] p')!;
        const second = document.querySelector('[data-message="second"] p')!;
        getSelection()!.setBaseAndExtent(first, 0, second, 1);
      });
      await settle(page);
      await expect(quote(page)).toHaveCount(0);
      await page.evaluate(() => {
        const p = document.querySelector('[data-message="first"] p')!;
        p.innerHTML =
          'Before <strong>Keep</strong><span aria-hidden="true">ignored</span><span hidden>hidden</span><details><summary hidden>closed</summary>folded</details> [hidden] after';
        getSelection()!.setBaseAndExtent(
          p.querySelector("strong")!.firstChild!,
          0,
          p.lastChild!,
          9,
        );
      });
      await quote(page).click();
      await comment(page).press("Meta+Enter");
      const bar = page.locator(".sent-quotes .quoted-passage button");
      await expect(bar.locator("span")).toHaveText("Keep [hidden]");
      await page.locator('[data-message="first"] p').evaluate((el) => {
        el.textContent = "Keep [hidden] at a different position";
      });
      await bar.click();
      await expect(page.getByText("Original unavailable.")).toBeVisible();
      await expect(page.locator(".quote-back")).toHaveCount(0);
    });

    test("F-779: engines without quote support offer no action", async ({ page }) => {
      await open(page, false);
      await select(page);
      await settle(page);
      await expect(quote(page)).toHaveCount(0);
    });
  });
}
