// "Open full exchange" (#4326) on the engine in the real app: two bots going back and forth in one
// task, read whole from the engine's record beside the conversation. The engine and its scripted
// agents are stop-handoffs-engine.ts's: a recipient told to "hold" works until the check lets it go.
import { expect, test, type Page } from "@playwright/test";
import type { BridgeClientMessage } from "../packages/core/src/index.ts";
import {
  ANSWER,
  LET_GO,
  openMain,
  send,
  startStopEngine,
  type StopEngine,
} from "./stop-handoffs-engine.ts";

let e: StopEngine;

test.beforeEach(async () => {
  e = await startStopEngine();
});

test.afterEach(async () => e?.remove());

test.use({ viewport: { width: 1360, height: 620 } });

/** The view's reads of the exchange fail while `failing`; `counts` counts the card's answered. */
async function reads(page: Page) {
  const state = { failing: false, counts: 0 };
  await page.routeWebSocket(/\/bridge(\?|$)/, (ws) => {
    const server = ws.connectToServer();
    const counting = new Set<string>();
    ws.onMessage((message) => {
      const { id, command } = JSON.parse(String(message)) as BridgeClientMessage;
      if (command.type === "readExchange" && command.startedKey) counting.add(id);
      else if (command.type === "readExchange" && state.failing)
        return ws.send(JSON.stringify({ type: "result", id, ok: false, error: "No read." }));
      server.send(message);
    });
    server.onMessage((message) => {
      const result = JSON.parse(String(message)) as { type: string; id?: string };
      ws.send(message);
      if (result.type === "result" && counting.delete(result.id!)) state.counts += 1;
    });
  });
  return state;
}

const cards = (page: Page) => page.getByTestId("transcript").getByTestId("messaged-card");
const view = (page: Page) => page.getByTestId("exchange");
const rows = (page: Page) =>
  view(page)
    .getByRole("list", { name: /^Messages between/ })
    .locator(":scope > li");
const words = (page: Page) => rows(page).locator(".exchange-words").allTextContents();
const said = (page: Page, text: string) =>
  page.getByTestId("transcript").getByText(text, { exact: true });
const ask = (page: Page, about: string, reply: string) =>
  send(page, `Steps: message June and wait about ${about}; reply ${reply}`);

/** Pip and June, and Pip's conversation where it asked June twice, its first card open. */
async function askedTwice(page: Page) {
  const pip = await e.bot("Pip");
  await e.bot("June");
  const read = await reads(page);
  await openMain(page, e, "Pip");
  await ask(page, "the harbour gate", "June knows the gate.");
  await expect(said(page, "June knows the gate.")).toHaveCount(1);
  const card = cards(page).first();
  await card.locator(":scope > summary").click();
  const button = card.getByRole("button", { name: "Open full exchange" });
  // One message and its reply are what the card shows, though Pip waited for it.
  await expect.poll(() => read.counts).toBeGreaterThan(0);
  await expect(card.locator(".exchange-text")).toHaveText(["the harbour gate", ANSWER]);
  await expect(button).toHaveCount(0);
  await ask(page, "the north pier", "June knows the pier.");
  await expect(said(page, "June knows the pier.")).toHaveCount(1);
  await expect(button).toBeVisible();
  // Pip's working line fades after its run, and the conversation moves down once it has gone: by its
  // class, as the fading line keeps its height without its test id.
  await expect(page.locator(".status-line")).toHaveCount(0);
  return { pip, read, card, button };
}

test("#4326: two bots going back and forth twice: the card opens every message both ways, a new one comes in without moving what is read, and closing puts the keyboard and the conversation back", async ({
  page,
}) => {
  const { button } = await askedTwice(page);
  await button.scrollIntoViewIfNeeded();
  const before = (await button.boundingBox())!;
  await button.press("Enter");

  await expect(view(page).getByRole("heading", { name: "Pip and June" })).toBeFocused();
  await expect(rows(page)).toHaveCount(4);
  const asked = ["the harbour gate", ANSWER, "the north pier", ANSWER];
  expect(await words(page)).toEqual(asked);
  expect(await rows(page).locator("b").allTextContents()).toEqual(["Pip", "June", "Pip", "June"]);
  for (const time of await rows(page).locator("time").allTextContents())
    expect(time).toMatch(/^Today \d{1,2}:\d{2} [AP]M$/);
  // Read only: nothing to write in, and nothing to press but Close and June's task.
  await expect(view(page).getByRole("textbox")).toHaveCount(0);
  await expect(view(page).getByRole("button")).toHaveText(["", "Open in June"]);

  // A third message, asked and answered while the view is open, scrolled a little way down.
  const scroller = view(page).locator(".exchange-scroll");
  await scroller.evaluate((element) => (element.scrollTop = 20));
  const top = await scroller.evaluate((element) => element.scrollTop);
  const second = await rows(page).nth(1).boundingBox();
  await ask(page, "hold the lock", "June has the lock.");
  await expect(rows(page)).toHaveCount(5);
  await expect.poll(() => e.waiting("run")).toBe(1);
  e.letGo("run");
  await expect(rows(page)).toHaveCount(6);
  expect((await words(page)).slice(4)).toEqual(["hold the lock", `On it.\n\n${LET_GO}`]);
  expect(await scroller.evaluate((element) => element.scrollTop)).toBe(top);
  expect(await rows(page).nth(1).boundingBox()).toEqual(second);
  await expect(view(page).getByRole("status")).toHaveText("New message from June");

  await view(page).getByRole("button", { name: "Close exchange" }).click();
  await expect(view(page)).toHaveCount(0);
  await expect(page.getByTestId("work-panel")).toHaveCount(0);
  await expect(button).toBeFocused();
  await expect
    .poll(async () => Math.abs((await button.boundingBox())!.y - before.y))
    .toBeLessThanOrEqual(1);
});

test("#4326: an exchange that can't be read says so and Try again reads it; Open in June goes to that message", async ({
  page,
}) => {
  const { read, button } = await askedTwice(page);
  read.failing = true;
  await button.click();
  const alert = view(page).getByRole("alert");
  await expect(alert).toContainText("Couldn't load this exchange.");
  await expect(rows(page)).toHaveCount(0);
  read.failing = false;
  await alert.getByRole("button", { name: "Try again" }).click();
  await expect(rows(page)).toHaveCount(4);
  await expect(alert).toHaveCount(0);
  await expect(view(page).getByRole("heading", { name: "Pip and June" })).toBeFocused();

  await view(page).getByRole("button", { name: "Open in June" }).click();
  await expect(view(page)).toHaveCount(0);
  await expect(page.getByTestId("work-panel")).toHaveCount(0);
  const received = page.getByTestId("received-card");
  await expect(received).toHaveAttribute("open", "");
  await expect(received).toContainText("the harbour gate");
});
