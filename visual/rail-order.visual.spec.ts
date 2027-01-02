// Your order (F-624): a bot's row pressed and dragged lifts and follows the pointer, the others
// make room where it will land, and dropping puts it there, kept after a reload; Escape puts it back. Move up and
// Move down in the row's menu do the same without a pointer, said to a screen reader. Pinned bots
// are ordered among themselves; the rail of pictures drags the same. Once dragged, the sort shows
// Your order; another sort keeps it, and choosing Your order again brings it back.
import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  contextFor,
  openFixture,
  OTTO_DISK,
  pictureOnly,
  settle,
  showList,
  SIZES,
} from "./fixture.ts";
import type { Fixture } from "./link-chips-helpers.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.name === "phone")!;

const bot = (page: Page, name: string) =>
  page.getByTestId("bot").and(page.getByRole("button", { name: new RegExp(`^${name}\\b`) }));
/** A bot's row or pinned picture's place in its list, which moves to make room. */
const item = (page: Page, name: string) =>
  page
    .locator(".bot-group")
    .filter({ has: page.getByRole("button", { name: new RegExp(`^${name}(,|$)`) }) });
/** How far a row stands from its place while another is dragged: the room it makes. */
const room = (row: Locator) =>
  row.evaluate((element) => {
    const at = new DOMMatrix((element as HTMLElement).style.transform || "none");
    return { x: Math.round(at.m41), y: Math.round(at.m42) };
  });
/** The rows standing away from their places, the one in hand left out. */
const madeRoom = (page: Page) =>
  page
    .locator("[data-drag-item]:not([data-dragged])")
    .evaluateAll((rows) => rows.filter((row) => (row as HTMLElement).style.transform).length);
const listOrder = (page: Page) =>
  page.locator(".rail-roster > .bot-group > .bot-head > .bot .bot-name").allTextContents();
const pinOrder = (page: Page) => page.locator(".pinned-bots .bot-name").allTextContents();
const sort = (page: Page) => page.getByRole("button", { name: /^Sort bots/ });
/** What the rail last said to a screen reader. */
const said = (page: Page) => page.locator(".rail > p.visually-hidden[role='status']");
const kept = (page: Page) =>
  page.evaluate(() => {
    const key = Object.keys(localStorage).find((each) => each.startsWith("clawtrate.roster:"));
    return key
      ? (JSON.parse(localStorage.getItem(key)!) as { sort: string; manual: string[] })
      : null;
  });

/** Press on `from`'s middle, and move to a side of `to` in steps; let go there unless told not to. */
async function dragTo(
  page: Page,
  from: Locator,
  to: Locator,
  side: "top" | "bottom" | "left" | "right",
  release = true,
) {
  const a = (await from.boundingBox())!;
  const b = (await to.boundingBox())!;
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  const x = side === "left" ? b.x + 6 : side === "right" ? b.x + b.width - 6 : b.x + b.width / 2;
  const y = side === "top" ? b.y + 6 : side === "bottom" ? b.y + b.height - 6 : b.y + b.height / 2;
  await page.mouse.move(x, y, { steps: 10 });
  if (release) await page.mouse.up();
}

const LIST = [
  "Otto",
  "Juniper",
  "Marlow",
  "Pip",
  "Quartermaster of the Family Calendar and Errands",
];

/** Marlow asks something, as a run of its would. */
const asks = (page: Page) =>
  page.evaluate(() => {
    const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
    clawtrateFixture.setState((state) => ({
      ...state,
      tasksByBot: {
        ...state.tasksByBot,
        marlow: (state.tasksByBot.marlow ?? []).map((task, at) =>
          at > 0
            ? task
            : {
                ...task,
                status: "waiting" as const,
                asking: {
                  ...{ requestId: "ask-7423", kind: "question" as const, createdAt: 1 },
                  prompt: "Which of the beds should I water first?",
                },
              },
        ),
      },
    }));
  });
const question = (page: Page) =>
  page.getByTestId("rail-need").filter({ hasText: "Which of the beds" });

test.describe("your order, desktop", () => {
  test.use(contextFor(WIDE, "dark"));

  test("#7424: a bot dragged while sorted by name can be undone, which brings your earlier order back", async ({
    page,
  }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}`);
    const choose = async (name: string) => {
      await sort(page).click();
      await page.getByRole("menuitemradio", { name }).click();
    };
    await choose("Your order");
    await dragTo(page, bot(page, "Pip"), bot(page, "Juniper"), "top");
    const own = await listOrder(page);
    // In your order already: nothing to say.
    await expect(page.getByTestId("rail-notice")).toHaveCount(0);
    await choose("Name");
    const byName = await listOrder(page);
    expect(byName).not.toEqual(own);
    await dragTo(page, bot(page, "Otto"), bot(page, "Juniper"), "top");
    const notice = page.getByTestId("rail-notice");
    await expect(notice).toContainText("Bots are in your order now.");
    await expect(sort(page)).toHaveAccessibleName("Sort bots: Your order, this device only");
    await notice.getByRole("button", { name: "Undo" }).click();
    await expect(notice).toHaveCount(0);
    await expect(sort(page)).toHaveAccessibleName("Sort bots: Name");
    await expect.poll(() => listOrder(page)).toEqual(byName);
    await choose("Your order");
    await expect.poll(() => listOrder(page)).toEqual(own);
  });

  test("#7423: a question that arrives leaves the bot under the pointer in its place until the pointer has left", async ({
    page,
  }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}`);
    const y = async () => (await bot(page, "Pip").boundingBox())!.y;
    const before = await y();
    await bot(page, "Pip").hover();
    await asks(page);
    // Drawn once more after it came.
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => done(null))));
    expect(await question(page).count()).toBe(0);
    expect(await y()).toBe(before);
    await page.locator(".composer-input").hover();
    await expect(question(page)).toBeVisible();
    await expect.poll(y).toBeGreaterThan(before);
  });

  test("#7423: a question that arrives while a bot is dragged doesn't change where it lands", async ({
    page,
  }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}`);
    await expect.poll(() => listOrder(page)).toEqual(LIST);
    await dragTo(page, bot(page, "Pip"), bot(page, "Juniper"), "top", false);
    await asks(page);
    await page.waitForTimeout(1200);
    await expect(question(page)).toHaveCount(0);
    await page.mouse.up();
    await expect
      .poll(() => listOrder(page))
      .toEqual([
        "Otto",
        "Pip",
        "Juniper",
        "Marlow",
        "Quartermaster of the Family Calendar and Errands",
      ]);
    await expect(question(page)).toBeVisible();
  });

  test("F-624: a row pressed and dragged follows the pointer, the others make room where it lands, and the drop puts it there, kept after a reload; the sort shows Your order", async ({
    page,
  }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}`);
    await expect.poll(() => listOrder(page)).toEqual(LIST);
    await expect(sort(page)).toHaveAccessibleName("Sort bots: Recent activity");
    const before = (await bot(page, "Pip").boundingBox())!;
    // From one row to the next.
    const pitch = Math.round(before.y - (await bot(page, "Marlow").boundingBox())!.y);
    await dragTo(page, bot(page, "Pip"), bot(page, "Juniper"), "top", false);
    // The row follows the pointer; Juniper and Marlow step down a row to make room above them.
    const during = (await bot(page, "Pip").boundingBox())!;
    expect(during.y).toBeLessThan(before.y - 40);
    await expect.poll(() => room(item(page, "Juniper"))).toEqual({ x: 0, y: pitch });
    await expect.poll(() => room(item(page, "Marlow"))).toEqual({ x: 0, y: pitch });
    expect(await madeRoom(page)).toBe(2);
    await settle(page);
    await pictureOnly(page).toHaveScreenshot("rail-order-drag-dark-1440.png");
    await page.mouse.up();
    await expect
      .poll(() => listOrder(page))
      .toEqual([
        "Otto",
        "Pip",
        "Juniper",
        "Marlow",
        "Quartermaster of the Family Calendar and Errands",
      ]);
    expect(await madeRoom(page)).toBe(0);
    await expect(said(page)).toHaveText("Pip, 2 of 5");
    // Letting go is not also a click: Pip is not opened.
    await expect(bot(page, "Pip")).not.toHaveAttribute("aria-current", "true");
    // Dragged from another sort, the list is in your order now, starting from the order shown.
    await expect(sort(page)).toHaveAccessibleName("Sort bots: Your order, this device only");
    expect(await kept(page)).toMatchObject({
      sort: "manual",
      manual: ["otto", "pip", "clawtrate-main-bot", "marlow", "quartermaster"],
    });
    await page.reload();
    await page.locator(".app").waitFor();
    await expect
      .poll(() => listOrder(page))
      .toEqual([
        "Otto",
        "Pip",
        "Juniper",
        "Marlow",
        "Quartermaster of the Family Calendar and Errands",
      ]);
    // Another sort keeps the order; choosing Your order again brings it back.
    await sort(page).click();
    await page.getByRole("menuitemradio", { name: "Name" }).click();
    await expect
      .poll(() => listOrder(page))
      .toEqual([
        "Juniper",
        "Marlow",
        "Otto",
        "Pip",
        "Quartermaster of the Family Calendar and Errands",
      ]);
    await sort(page).click();
    const menu = page.getByRole("menu", { name: "Sort bots" });
    await expect(menu.getByRole("menuitemradio", { name: "Your order" })).toBeVisible();
    await page.getByRole("menuitemradio", { name: "Your order" }).click();
    await expect
      .poll(() => listOrder(page))
      .toEqual([
        "Otto",
        "Pip",
        "Juniper",
        "Marlow",
        "Quartermaster of the Family Calendar and Errands",
      ]);
    await sort(page).click();
    await expect(menu.getByRole("menuitemradio", { name: "Your order" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await settle(page);
    await pictureOnly(page).toHaveScreenshot("rail-order-sort-dark-1440.png");
  });

  test("F-624: Escape while dragging puts the row back, and nothing moves", async ({ page }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}`);
    await dragTo(page, bot(page, "Marlow"), bot(page, "Otto"), "top", false);
    await expect.poll(() => room(item(page, "Otto"))).not.toEqual({ x: 0, y: 0 });
    await page.keyboard.press("Escape");
    expect(await madeRoom(page)).toBe(0);
    await expect(page.locator("[data-dragged]")).toHaveCount(0);
    await page.mouse.up();
    await expect.poll(() => listOrder(page)).toEqual(LIST);
    await expect(sort(page)).toHaveAccessibleName("Sort bots: Recent activity");
    expect(await kept(page)).toBeNull();
  });

  test("F-624: let go over its own row after Escape, the row doesn't open; the next click on it does", async ({
    page,
  }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}`);
    const marlow = bot(page, "Marlow");
    const box = (await marlow.boundingBox())!;
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, y + 10, { steps: 4 });
    await expect(page.locator("[data-dragged]")).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(page.locator("[data-dragged]")).toHaveCount(0);
    // Still over Marlow's row: the release ends the drag Escape put back, and opens nothing.
    await page.mouse.up();
    await settle(page);
    await expect(marlow).not.toHaveAttribute("aria-current");
    await expect.poll(() => listOrder(page)).toEqual(LIST);
    // The person's next click is a click.
    await marlow.click();
    await expect(marlow).toHaveAttribute("aria-current", "true");
  });

  test("F-624: a drop whose release makes no click holds back only that pointer's click: a key's activation elsewhere, before any timer runs, opens its bot", async ({
    page,
  }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}`);
    // Controlled ordering: the drag, its release and both clicks are dispatched in one task, so no
    // timer runs between them. Chromium sends no click for a release when the pressed row has left
    // the page. Its click for a key's activation has pointer id -1 and detail 0. Each dispatch says
    // whether its click went through.
    const through = await page.evaluate(() => {
      const row = (name: string) =>
        [...document.querySelectorAll<HTMLElement>('[data-testid="bot-list"] button.bot')].find(
          (button) => button.getAttribute("aria-label")!.startsWith(name),
        )!;
      const marlow = row("Marlow");
      const from = marlow.getBoundingClientRect();
      const to = row("Otto").getBoundingClientRect();
      const x = from.left + from.width / 2;
      const y = from.top + from.height / 2;
      const fire = (target: HTMLElement, type: string, init: PointerEventInit) =>
        target.dispatchEvent(
          new PointerEvent(type, { bubbles: true, cancelable: true, composed: true, ...init }),
        );
      const mouse = { pointerId: 1, pointerType: "mouse", isPrimary: true, button: 0, clientX: x };
      fire(marlow, "pointerdown", { ...mouse, buttons: 1, clientY: y });
      fire(marlow, "pointermove", { ...mouse, buttons: 1, clientY: y + 8 });
      fire(marlow, "pointermove", { ...mouse, buttons: 1, clientY: to.top + 6 });
      fire(marlow, "pointerup", { ...mouse, buttons: 0, clientY: to.top + 6 });
      return {
        key: fire(row("Juniper"), "click", { pointerId: -1, pointerType: "", detail: 0 }),
        pointer: fire(marlow, "click", { pointerId: 1, pointerType: "mouse", detail: 1 }),
      };
    });
    // The key's activation went through and opened Juniper; a click from the dragged pointer was
    // held back and didn't open Marlow; the drop put Marlow before Otto.
    expect(through).toEqual({ key: true, pointer: false });
    await settle(page);
    await expect
      .poll(() => listOrder(page))
      .toEqual(["Marlow", ...LIST.filter((name) => name !== "Marlow")]);
    await expect(bot(page, "Juniper")).toHaveAttribute("aria-current", "true");
    await expect(bot(page, "Marlow")).not.toHaveAttribute("aria-current");
  });

  test("F-624: after Escape, a touch elsewhere, or one that starts a press on another row, leaves the mouse's release held back; the touch's own tap opens its bot", async ({
    page,
  }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}`);
    // Browser input: the mouse through Playwright, the touches through CDP, as Chromium sends them.
    const cdp = await page.context().newCDPSession(page);
    const touch = (type: "touchStart" | "touchEnd", at?: { x: number; y: number }) =>
      cdp.send("Input.dispatchTouchEvent", { type, touchPoints: at ? [at] : [] });
    const middle = async (locator: Locator) => {
      const box = (await locator.boundingBox())!;
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    };
    const marlow = bot(page, "Marlow");
    const pip = bot(page, "Pip");
    const m = await middle(marlow);
    // Below the last row, where the sidebar shows nothing.
    const last = (await bot(page, "Quartermaster").boundingBox())!;
    const elsewhere = { x: m.x, y: last.y + last.height + 60 };
    for (const at of [elsewhere, await middle(pip)]) {
      await page.mouse.move(m.x, m.y);
      await page.mouse.down();
      await page.mouse.move(m.x, m.y + 10, { steps: 4 });
      await expect(page.locator("[data-dragged]")).toHaveCount(1);
      await page.keyboard.press("Escape");
      await expect(page.locator("[data-dragged]")).toHaveCount(0);
      // A finger comes down while the mouse is still held from before Escape.
      await touch("touchStart", at);
      await page.mouse.up();
      await settle(page);
      await expect(marlow).not.toHaveAttribute("aria-current");
      await touch("touchEnd");
    }
    // The touch on Pip ended as a tap of its own, and opened Pip; a fresh click opens Marlow.
    await expect(pip).toHaveAttribute("aria-current", "true");
    await marlow.click();
    await expect(marlow).toHaveAttribute("aria-current", "true");
    await expect.poll(() => listOrder(page)).toEqual(LIST);
  });

  test("F-624: Move up and Move down in the row's menu, said with the bot's new place; Move up at the top does nothing and says so", async ({
    page,
  }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}`);
    await bot(page, "Marlow").click({ button: "right" });
    const menu = page.getByRole("menu");
    await expect(menu.getByRole("menuitem", { name: "Move up" })).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: "Move down" })).toBeVisible();
    await settle(page);
    await pictureOnly(page).toHaveScreenshot("rail-order-menu-dark-1440.png");
    await menu.getByRole("menuitem", { name: "Move up" }).click();
    await expect
      .poll(() => listOrder(page))
      .toEqual([
        "Otto",
        "Marlow",
        "Juniper",
        "Pip",
        "Quartermaster of the Family Calendar and Errands",
      ]);
    await expect(said(page)).toHaveText("Marlow, 2 of 5");
    await expect(bot(page, "Marlow")).toBeFocused();
    await expect(sort(page)).toHaveAccessibleName("Sort bots: Your order, this device only");
    // From the keyboard: the menu with Shift+F10, then Move down.
    await page.keyboard.press("Shift+F10");
    await page.getByRole("menuitem", { name: "Move down" }).press("Enter");
    await expect.poll(() => listOrder(page)).toEqual(LIST);
    await expect(said(page)).toHaveText("Marlow, 3 of 5");
    // At the top, Move up does nothing and says so.
    await bot(page, "Otto").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Move up" }).click();
    await expect.poll(() => listOrder(page)).toEqual(LIST);
    await expect(said(page)).toHaveText("Otto is already first");
    // Alt+Shift+Down moves the focused bot too.
    await bot(page, "Otto").focus();
    await page.keyboard.press("Alt+Shift+ArrowDown");
    await expect
      .poll(() => listOrder(page))
      .toEqual([
        "Juniper",
        "Otto",
        "Marlow",
        "Pip",
        "Quartermaster of the Family Calendar and Errands",
      ]);
    await expect(said(page)).toHaveText("Otto, 2 of 5");
  });

  test("F-624: pinned bots keep their own group and are ordered within it, by dragging and from the menu", async ({
    page,
  }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}&pins=otto,pip,marlow`);
    const pin = (name: string) => page.locator(".pinned-bots .bot", { hasText: name });
    await expect.poll(() => pinOrder(page)).toEqual(["Otto", "Pip", "Marlow"]);
    await dragTo(page, pin("Marlow"), pin("Otto"), "top", false);
    // Otto and Pip step down.
    await expect.poll(async () => (await room(item(page, "Otto"))).y).toBeGreaterThan(20);
    await page.mouse.up();
    await expect.poll(() => pinOrder(page)).toEqual(["Marlow", "Otto", "Pip"]);
    await expect(said(page)).toHaveText("Marlow, 1 of 3");
    // The list below is untouched, and its sort is still its own.
    await expect
      .poll(() => listOrder(page))
      .toEqual(["Juniper", "Quartermaster of the Family Calendar and Errands"]);
    await expect(sort(page)).toHaveAccessibleName("Sort bots: Recent activity");
    await pin("Pip").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Move down" }).click();
    await expect.poll(() => pinOrder(page)).toEqual(["Marlow", "Otto", "Pip"]);
    await expect(said(page)).toHaveText("Pip is already last");
    await pin("Pip").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Move up" }).click();
    await expect.poll(() => pinOrder(page)).toEqual(["Marlow", "Pip", "Otto"]);
    // Kept with the pins (the fixture seeds its pins again on a reload, so the store is read).
    expect(await kept(page)).toMatchObject({ pinned: ["marlow", "pip", "otto"] });
  });

  test("F-624: in the rail of pictures a picture drags the same, the pictures making room", async ({
    page,
  }) => {
    await page.addInitScript(() => localStorage.setItem("clawtrate.railWidth", "72"));
    await openFixture(page, `scene=main&${OTTO_DISK}`);
    await dragTo(page, bot(page, "Pip"), bot(page, "Juniper"), "top", false);
    await expect.poll(async () => (await room(item(page, "Juniper"))).y).toBeGreaterThan(20);
    await settle(page);
    await pictureOnly(page).toHaveScreenshot("rail-order-drag-pictures-dark-1440.png");
    await page.mouse.up();
    await expect
      .poll(() => listOrder(page))
      .toEqual([
        "Otto",
        "Pip",
        "Juniper",
        "Marlow",
        "Quartermaster of the Family Calendar and Errands",
      ]);
  });

  test("F-624: on a gateway that keeps the arrangement, the order goes there with the arrangement's own change", async ({
    page,
  }) => {
    await openFixture(page, `gateway=on&scene=rail-write&${OTTO_DISK}`);
    const from = await page.evaluate(
      () =>
        (window as unknown as { clawtrateFixture: { sent: unknown[] } }).clawtrateFixture.sent
          .length,
    );
    await dragTo(page, bot(page, "Pip"), bot(page, "Otto"), "top");
    await expect
      .poll(() => listOrder(page))
      .toEqual([
        "Pip",
        "Otto",
        "Juniper",
        "Marlow",
        "Quartermaster of the Family Calendar and Errands",
      ]);
    const sent = await page.evaluate(
      (from) =>
        (
          window as unknown as {
            clawtrateFixture: { sent: Array<{ type: string; change?: { op: string } }> };
          }
        ).clawtrateFixture.sent
          .slice(from)
          .filter((each) => each.type !== "openSession" && each.type !== "closeSession"),
      from,
    );
    expect(sent.map((each) => [each.type, each.change?.op])).toEqual([["changeSidebar", "move"]]);
    // The gateway keeps it for every device: the sort says nothing of this device.
    await expect(sort(page)).toHaveAccessibleName("Sort bots: Your order");
  });
});

test.describe("your order and the bots this device leaves out", () => {
  test.use(contextFor(WIDE));

  test("F-624: a pinned move, with the gateway's own bot pinned and not listed on this device, leaves it pinned and in its place in what is written", async ({
    page,
  }) => {
    await openFixture(page, `gateway=on&scene=rail-synced&${OTTO_DISK}`);
    // The gateway's arrangement pins its own bot first; this device doesn't list that bot.
    await page.evaluate(() =>
      (
        window as unknown as {
          clawtrateFixture: {
            setState(change: (state: { sidebar: { prefs: { pins: string[] } } }) => unknown): void;
          };
        }
      ).clawtrateFixture.setState((state) => ({
        ...state,
        sidebar: {
          ...state.sidebar,
          prefs: { ...state.sidebar.prefs, pins: ["main", "otto", "pip"] },
        },
      })),
    );
    await expect.poll(() => pinOrder(page)).toEqual(["Otto", "Pip"]);
    await page.locator(".pinned-bots .bot", { hasText: "Pip" }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Move up" }).click();
    await expect.poll(() => pinOrder(page)).toEqual(["Pip", "Otto"]);
    const written = await page.evaluate(
      () =>
        (
          window as unknown as {
            clawtrateFixture: { getState(): { sidebar: { prefs: { pins: string[] } } } };
          }
        ).clawtrateFixture.getState().sidebar.prefs.pins,
    );
    expect(written).toEqual(["main", "pip", "otto"]);
  });
});

test.describe("a bot's menu longer than its room", () => {
  test.use(contextFor(WIDE));

  test("#7236: Move to keeps the last section and Remove in reach in a low window", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1100, height: 600 });
    await openFixture(page, `gateway=on&scene=rail-synced&${OTTO_DISK}`);
    // Ten more sections whose bots aren't listed on this device.
    await page.evaluate(() => {
      type Section = { name: string; bots: string[] };
      type State = { sidebar: { prefs: { sections: Section[] } } };
      type Fixture = { setState(change: (state: State) => State): void };
      const extra = Array.from({ length: 10 }, (_, i) => ({
        name: `Group ${i + 1}`,
        bots: [`other-${i}`],
      }));
      (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.setState((state) => {
        const { sidebar } = state;
        const { prefs } = sidebar;
        return {
          ...state,
          sidebar: { ...sidebar, prefs: { ...prefs, sections: [...prefs.sections, ...extra] } },
        };
      });
    });
    await bot(page, "Quartermaster").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Move to…" }).click();
    const menu = page.getByRole("menu", { name: /^Move Quartermaster/ });
    await expect(menu.getByRole("menuitem", { name: "Home" })).toBeInViewport({ ratio: 1 });
    await expect(menu.getByRole("menuitem", { name: "Group 10" })).toBeInViewport({ ratio: 1 });
    const remove = menu.getByRole("menuitem", { name: "Remove from Work" });
    await expect(remove).toBeInViewport({ ratio: 1 });
    await remove.click();
    await expect(page.getByRole("list", { name: "Work", exact: true })).toHaveCount(0);
  });

  test("F-624: a bot's menu, Move up and Move down included, that would pass the window's foot moves up until it fits, every row in reach", async ({
    page,
  }) => {
    await openFixture(page, `scene=rail-write&${OTTO_DISK}`);
    // Taller rows stand in for a bot whose menu also holds its task's actions.
    await page.addStyleTag({ content: ".rail-menu .menu-item { min-height: 60px; }" });
    await bot(page, "Quartermaster").focus();
    await page.keyboard.press("Shift+F10");
    const menu = page.getByRole("menu", { name: /^Quartermaster/ });
    await expect(menu.getByRole("menuitem", { name: "Move up" })).toBeVisible();
    const height = page.viewportSize()!.height;
    const box = (await menu.boundingBox())!;
    expect(box.height).toBeGreaterThan(480);
    expect(box.y).toBeGreaterThanOrEqual(8);
    expect(box.y + box.height).toBeLessThanOrEqual(height - 8 + 1);
    const last = (await menu.getByRole("menuitem").last().boundingBox())!;
    expect(last.y + last.height).toBeLessThanOrEqual(height);
  });
});

test.describe("your order, phone", () => {
  test.use(contextFor(PHONE, "dark"));

  test("F-624: at phone width the list drags the same, and the row's menu has Move up and Move down", async ({
    page,
  }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}`);
    await showList(page);
    await dragTo(page, bot(page, "Pip"), bot(page, "Juniper"), "top", false);
    await expect.poll(async () => (await room(item(page, "Juniper"))).y).toBeGreaterThan(20);
    await settle(page);
    await pictureOnly(page).toHaveScreenshot("rail-order-drag-dark-phone.png");
    await page.mouse.up();
    await expect
      .poll(() => listOrder(page))
      .toEqual([
        "Otto",
        "Pip",
        "Juniper",
        "Marlow",
        "Quartermaster of the Family Calendar and Errands",
      ]);
    await page.getByRole("button", { name: "More for Marlow" }).click();
    await expect(page.getByRole("menuitem", { name: "Move up" })).toBeVisible();
    await expect(page.getByRole("menuitem", { name: "Move down" })).toBeVisible();
    await settle(page);
    await pictureOnly(page).toHaveScreenshot("rail-order-menu-dark-phone.png");
  });
});
