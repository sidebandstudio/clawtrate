// Inline code in a reply, at phone width: a span that fits on a line moves to the next line whole,
// never split at its hyphen, with the "." after it; one longer than the line wraps inside the
// reply. The rule is the chat's shared one (keepCodeWhole in packages/ui/src/Markdown.tsx).
import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, SIZES } from "./fixture.ts";

const PHONE = SIZES.find((size) => size.phone)!;
const KEY = "agent:otto:disk-space";
const SPAN = "transcode-cache.old";
const LONG = "transcode-cache-from-the-second-weekend-of-unpacking-boxes-in-the-kitchen.old";
// Lead-ins of every length from one word to a line and more, so in some paragraph the span comes
// near the line's end.
const WORDS = "Delete the old folder once the new cache has filled up again tonight".split(" ");
const LEADS = WORDS.map((_, at) => WORDS.slice(0, at + 1).join(" "));

/** A reply from Otto with `text`, after what the transcript holds. */
async function reply(page: Page, text: string) {
  await page.evaluate(
    ({ key, text }) => {
      const fixture = (
        window as unknown as {
          clawtrateFixture: { setState(change: (state: Record<string, unknown>) => unknown): void };
        }
      ).clawtrateFixture;
      fixture.setState((state) => {
        const transcripts = state.transcripts as Record<string, { items: unknown[] }>;
        const transcript = transcripts[key]!;
        const item = {
          id: "h-inline-code:1",
          role: "assistant",
          timestamp: Date.now(),
          model: null,
          blocks: [{ kind: "text", text }],
        };
        return {
          ...state,
          transcripts: {
            ...transcripts,
            [key]: { ...transcript, items: [...transcript.items, item] },
          },
        };
      });
    },
    { key: KEY, text },
  );
}

/**
 * A reply's first paragraph as laid out: each code span's lines, the text of the box it is in,
 * whether everything stays inside the reply, and each line that ended before it had to: room left
 * at its end wider than what starts the next line, and a character more.
 */
function laidOut(md: Element) {
  const p = md.querySelector("p")!;
  const right = p.getBoundingClientRect().right;
  const items: DOMRect[] = [];
  const walk = (node: Node) => {
    if (node instanceof Element && node.classList.contains("md-code-run"))
      return void items.push(node.getBoundingClientRect());
    if (node.nodeType === Node.TEXT_NODE) {
      const text = node.textContent ?? "";
      for (let at = 0; at < text.length; at++) {
        if (/\s/.test(text[at]!)) continue;
        const range = document.createRange();
        range.setStart(node, at);
        range.setEnd(node, at + 1);
        items.push(range.getBoundingClientRect());
      }
    }
    node.childNodes.forEach(walk);
  };
  walk(p);
  const early: number[] = [];
  items.forEach((item, at) => {
    const last = items[at - 1];
    if (last && item.top > last.top + 4 && right - last.right > item.width + 18)
      early.push(Math.round(right - last.right));
  });
  const codes = [...p.querySelectorAll("code")];
  return {
    lines: codes.map((code) => code.getClientRects().length),
    runs: [...p.querySelectorAll(".md-code-run")].map((run) => run.textContent),
    inside: items.every((item) => item.right <= right + 0.5),
    early,
  };
}

test.describe("inline code in a reply at phone width", () => {
  test.use(contextFor(PHONE));

  test("a span that fits moves to the next line whole, never split at its hyphen", async ({
    page,
  }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}&panel=closed`);
    await reply(page, LEADS.map((lead) => `${lead} \`${SPAN}\`.`).join("\n\n"));
    const answer = page.locator(".md").filter({ hasText: `${LEADS.at(-1)} ${SPAN}.` });
    await expect(answer).toBeVisible();
    const seen = await answer.evaluate((md) =>
      [...md.querySelectorAll("p")].map((p) => {
        const code = p.querySelector("code")!;
        const run = code.parentElement!.getBoundingClientRect();
        const para = p.getBoundingClientRect();
        return {
          lines: code.getClientRects().length,
          // The "." after it stays on its line.
          withDot: code.parentElement!.textContent === `${code.textContent}.`,
          startsLine: Math.abs(run.left - para.left) < 1 && run.top > para.top + 1,
        };
      }),
    );
    expect(seen).toHaveLength(LEADS.length);
    for (const each of seen) expect(each).toMatchObject({ lines: 1, withDot: true });
    // In at least one, the span didn't fit after its lead-in and moved to the next line whole.
    expect(seen.some((each) => each.startsLine)).toBe(true);
  });

  test("a span longer than the line wraps, and stays inside the reply", async ({ page }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}&panel=closed`);
    await reply(page, `Then remove \`${LONG}\` as well.`);
    const answer = page.locator(".md").filter({ hasText: LONG });
    await expect(answer).toBeVisible();
    const seen = await answer.evaluate((md) => {
      const code = md.querySelector("code")!;
      const box = md.getBoundingClientRect();
      const rects = [...code.getClientRects()];
      return {
        lines: rects.length,
        inside: rects.every((rect) => rect.left >= box.left - 0.5 && rect.right <= box.right + 0.5),
      };
    });
    expect(seen.lines).toBeGreaterThan(1);
    expect(seen.inside).toBe(true);
  });

  test("in text without spaces only the code is kept whole, and lines fill as before", async ({
    page,
  }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}&panel=closed`);
    const text =
      "先在终端里运行`npm install`安装所有依赖，然后再运行`npm run dev`启动开发服务器并打开浏览器查看结果。";
    await reply(page, text);
    const answer = page.locator(".md").filter({ hasText: "启动开发服务器" });
    await expect(answer).toBeVisible();
    expect(await answer.evaluate(laidOut)).toEqual({
      lines: [1, 1],
      runs: ["npm install", "npm run dev"],
      inside: true,
      early: [],
    });
  });

  test("a long address touching code stays out of its box, and wraps inside the reply", async ({
    page,
  }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}&panel=closed`);
    const url =
      "https://downloads.example.com/releases/2026/12/11/clawtrate-engine-linux-arm64.tar.gz";
    await reply(page, `Fetch it with \`--from=\`${url} and then run \`tar -xzf\`.`);
    const answer = page.locator(".md").filter({ hasText: "clawtrate-engine-linux-arm64" });
    await expect(answer).toBeVisible();
    expect(await answer.evaluate(laidOut)).toMatchObject({
      lines: [1, 1],
      runs: ["--from=", "tar -xzf."],
      inside: true,
    });
    // The address goes on over several lines.
    const tops = await answer.evaluate((md) => {
      const text = [...md.querySelector("p")!.childNodes].find((node) =>
        node.textContent?.includes("https://"),
      )!;
      const range = document.createRange();
      range.selectNodeContents(text);
      return new Set([...range.getClientRects()].map((rect) => Math.round(rect.top))).size;
    });
    expect(tops).toBeGreaterThan(1);
  });

  test("code alone in bold or a link is kept whole with the mark after it", async ({ page }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}&panel=closed`);
    await reply(
      page,
      "Run it with **`--force`**, then open [`Markdown.tsx`](https://example.com/Markdown.tsx).",
    );
    const answer = page.locator(".md").filter({ hasText: "--force" });
    await expect(answer).toBeVisible();
    const runs = await answer.evaluate((md) =>
      [...md.querySelectorAll(".md-code-run")].map((run) => ({
        text: run.textContent,
        holds: run.firstElementChild!.tagName.toLowerCase(),
      })),
    );
    expect(runs).toEqual([
      { text: "--force,", holds: "strong" },
      { text: "Markdown.tsx.", holds: "a" },
    ]);
  });

  test("code in a link keeps the link's underline", async ({ page }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}&panel=closed`);
    await reply(
      page,
      "Open [`config.json`](https://example.com/config.json), or [the `config.json` file](https://example.com/config.json).",
    );
    const answer = page.locator(".md").filter({ hasText: "the config.json file" });
    await expect(answer).toBeVisible();
    const lines = await answer.evaluate((md) =>
      [...md.querySelectorAll("code")].map((code) => {
        // The nearest box or link above the code draws the underline the code is drawn with.
        const drawer = code.parentElement!.closest(".md-code-run, a")!;
        return getComputedStyle(drawer).textDecorationLine;
      }),
    );
    expect(lines).toEqual(["underline", "underline"]);
  });
});
