// Inline code over Bot messages is a two-layer fill. In the transcript only the
// table header supplies the lower layer. A thread has its own opaque bubble.
import { test, type Locator, type Page } from "@playwright/test";
import type { ClawtrateState } from "../packages/core/src/index.ts";
import { contrastOf } from "../packages/ui/src/appearance/colour.ts";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES } from "./fixture.ts";

test.use(
  contextFor(
    SIZES.find((size) => size.name === "1440")!,
    "dark",
  ),
);

async function openReply(page: Page, softer: boolean) {
  await page.addInitScript((soft) => {
    const colors = {
      background: "#000000",
      sidebar: "#000000",
      raised: "#000000",
      muted: "#909090",
      text: "#ffffff",
      accent: "#ffffff",
      messages: "#ffffff",
      secondary: "#ffffff",
      warning: "#ffffff",
      error: "#ffffff",
      ...(soft ? { tokens: { "--bg-code": "#ffffff12" } } : {}),
    };
    const id = "custom-abcdef0123456789";
    localStorage.setItem(
      "clawtrate.saved-themes",
      JSON.stringify([{ id, name: "Ink", dark: colors, light: colors }]),
    );
    localStorage.setItem("clawtrate.themes", JSON.stringify({ dark: id, light: id }));
  }, softer);
  await openFixture(page, `scene=message-actions&${OTTO_DISK}&panel=closed`);
  await page.evaluate(() => {
    const fixture = (
      window as unknown as {
        clawtrateFixture: { setState(update: (s: ClawtrateState) => ClawtrateState): void };
      }
    ).clawtrateFixture;
    fixture.setState((state) => {
      const task = "agent:otto:disk-space";
      const transcript = state.transcripts[task]!;
      const items = transcript.items.map((item) =>
        item.messageId !== "row-2"
          ? item
          : {
              ...item,
              blocks: [
                {
                  kind: "text" as const,
                  messageId: "row-2",
                  text: "| `column` | Note |\n| --- | --- |\n| A | B |\n\n> `quoted`",
                },
              ],
            },
      );
      return { ...state, transcripts: { ...state.transcripts, [task]: { ...transcript, items } } };
    });
  });
  await expect(
    page.locator(".msg .md[data-reply] th code").filter({ hasText: "column" }),
  ).toBeVisible();
}

async function contrast(code: Locator, container: string) {
  await expect(code).toBeVisible();
  const paints = await code.evaluate((element, selector) => {
    const ctx = document.createElement("canvas").getContext("2d")!;
    const paint = (color: string) => {
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
      return { r: r!, g: g!, b: b!, a };
    };
    const base = paint(getComputedStyle(element.closest(selector)!).backgroundColor);
    const style = getComputedStyle(element);
    const fill = paint(style.backgroundColor);
    const text = paint(style.color);
    return { base, fill, text, bubble: paint(style.getPropertyValue("--bg-bubble")) };
  }, container);
  expect(paints.base).toEqual(paints.bubble);
  expect(paints.text).toEqual({ r: 144, g: 144, b: 144, a: 255 });
  expect(paints.fill).not.toEqual(paints.base);
  expect(contrastOf(paints.text, paints.fill), JSON.stringify(paints)).toBeGreaterThanOrEqual(4.5);
}

for (const soft of [false, true]) {
  for (const place of ["reply table heading", "thread blockquote"] as const) {
    test(`#3438: inline code in a ${place} stays readable on edited Bot messages with the ${soft ? "softer" : "original"} Code tint`, async ({
      page,
    }) => {
      await openReply(page, soft);
      const header = page.locator(".msg .md[data-reply] th code").filter({ hasText: "column" });
      const check = async () => {
        if (place === "reply table heading") return contrast(header, "th");
        const turn = page.getByTestId("transcript-turn").filter({ has: header });
        await turn.locator(".msg > .bubble").last().hover();
        await turn.getByRole("button", { name: "Reply in a thread" }).click();
        const thread = page.getByRole("dialog", { name: "Thread" });
        await contrast(
          thread.locator(".thread-msg blockquote code").filter({ hasText: "quoted" }),
          ".bubble",
        );
        await page.keyboard.press("Escape");
        await expect(thread).toHaveCount(0);
      };
      await check();
      await page.keyboard.press("ControlOrMeta+Shift+E");
      const editor = page.getByTestId("theme-panel");
      await editor.getByRole("radio", { name: "Advanced" }).click();
      await editor.getByRole("searchbox").fill("Bot messages");
      await editor.getByLabel("Bot messages color", { exact: true }).fill("#ffffff");
      await expect(editor.getByText(/^Set here/)).toBeVisible();
      await editor.getByRole("button", { name: "Minimize" }).click();
      await expect(editor).toBeHidden();
      await settle(page);
      await expect(page.locator("html")).toHaveCSS("--bg-code", soft ? "#ffffff12" : "#ffffff13");
      await check();
    });
  }
}
