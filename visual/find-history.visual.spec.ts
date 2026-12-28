import { test, type Page } from "@playwright/test";
import type { BridgeCommand, ClawtrateState } from "../packages/core/src/index.ts";
import { expect, holdFromStart, openFixture, OTTO_DISK, release, settle } from "./fixture.ts";

const field = (page: Page) => page.getByRole("textbox", { name: "Find in conversation" });
const count = (page: Page) => page.getByTestId("find-bar").locator(".find-count");

async function openLongChat(page: Page) {
  await holdFromStart(page);
  // Keep the latest reply well beyond the automatic read at the top, even on a tall display.
  await page.addInitScript(() => {
    document.addEventListener(
      "readystatechange",
      () => {
        const style = document.createElement("style");
        style.textContent =
          '.transcript-inner::before { content: ""; display: block; height: 200vh }';
        document.head.append(style);
      },
      { once: true },
    );
  });
  await openFixture(page, `scene=history-load-earlier&${OTTO_DISK}&panel=closed`);
  const draft = page.getByTestId("composer-input");
  await draft.fill("Keep this draft");
  await settle(page);
  const top = await page.getByTestId("transcript").evaluate((node) => node.scrollTop);
  expect(top).toBeGreaterThan(400);
  await expect(page.getByTestId("earlier-loading")).toHaveCount(0);
  await draft.press("ControlOrMeta+f");
  return draft;
}

test("#6505: Find reaches earlier words and Escape returns to the draft", async ({ page }) => {
  const draft = await openLongChat(page);
  await field(page).fill("all the trail notes");
  await expect(page.getByText("Searching earlier messages…")).toBeVisible();
  await expect(count(page)).toBeEmpty();
  await release(page);
  await expect(count(page)).toHaveText("1 of 1");
  await settle(page);
  await expect(page.getByText(/Please look through all the trail notes/).first()).toBeInViewport();
  await field(page).fill("no such trail notes");
  await expect(count(page)).toHaveText("No matches");
  await field(page).press("Escape");
  await expect(draft).toBeFocused();
  await expect(draft).toHaveValue("Keep this draft");
});

test("#6505: Find keeps the current match as earlier matches arrive", async ({ page }) => {
  await openLongChat(page);
  await field(page).fill("of them");
  await expect(count(page)).toHaveText("1 of 1");
  await release(page);
  await expect(count(page)).toHaveText("2 of 2");
  await field(page).press("Enter");
  await expect(count(page)).toHaveText("1 of 2");
  await expect(page.getByText(/Six of them still give/).first()).toBeInViewport();
  await field(page).press("Shift+Enter");
  await expect(count(page)).toHaveText("2 of 2");
  await expect(page.getByText(/Two of them/).first()).toBeInViewport();
});

test("#6505: only an explicit request takes the words beyond the loaded chat", async ({ page }) => {
  await openFixture(page, `scene=history-earlier-not-shown&${OTTO_DISK}&panel=closed`);
  await page.getByTestId("composer-input").press("ControlOrMeta+f");
  await field(page).fill("older trail");
  await expect(page.getByText("No matches in loaded messages.")).toBeVisible();
  await expect(page.getByTestId("search-palette")).toHaveCount(0);
  await page.getByRole("button", { name: "Search all chats" }).click();
  await expect(page.getByRole("combobox", { name: "Search" })).toHaveValue("older trail");
});

// The host throws away the old page on a fresh read of the same chat, even when its first
// message is identical. A new Find has to ask for that page itself.
test("#6505: Find after a reload does not wait on an earlier read the host discarded", async ({
  page,
}) => {
  const draft = await openLongChat(page);
  type Held = {
    clawtrateFixture: {
      send(command: BridgeCommand): Promise<void>;
      setState(change: (state: ClawtrateState) => ClawtrateState): void;
    };
    reads: number;
    discard?: () => void;
    publish?: () => void;
  };
  await page.evaluate(() => {
    const w = window as unknown as Held;
    const fixture = w.clawtrateFixture;
    const original = fixture.send;
    w.reads = 0;
    fixture.send = async (command) => {
      if (command.type !== "loadEarlier") return original(command);
      if (++w.reads > 1) return original(command);
      await new Promise<void>((done) => (w.discard = done));
    };
  });
  await field(page).fill("all the trail notes");
  const reads = () => page.evaluate(() => (window as unknown as Held).reads);
  await expect.poll(reads).toBe(1);
  await page.evaluate(() => {
    const w = window as unknown as Held;
    const key = "agent:otto:disk-space";
    const fixture = w.clawtrateFixture;
    fixture.setState((state) => {
      const chat = state.transcripts[key]!;
      w.publish = () =>
        fixture.setState((next) => ({
          ...next,
          transcripts: { ...next.transcripts, [key]: chat },
        }));
      return {
        ...state,
        transcripts: {
          ...state.transcripts,
          [key]: { ...chat, status: "loading", items: [], calls: [] },
        },
      };
    });
  });
  await expect(field(page)).toHaveCount(0);
  await page.evaluate(() => (window as unknown as Held).publish!());
  await expect(draft).toHaveValue("Keep this draft");
  await draft.press("ControlOrMeta+f");
  await field(page).fill("all the trail notes");
  await expect.poll(reads).toBe(2);
  await release(page);
  await expect(count(page)).toHaveText("1 of 1");
  await page.evaluate(() => (window as unknown as Held).discard!());
  await settle(page);
  await expect(count(page)).toHaveText("1 of 1");
  await expect(page.getByText(/Please look through all the trail notes/).first()).toBeInViewport();
  await field(page).press("Escape");
  await expect(draft).toHaveValue("Keep this draft");
  expect(await reads()).toBe(2);
});
