// The sidebar's width (#792): its edge is dragged, or moved by keyboard, between the rail of
// pictures and the widest width; a double-click or Enter goes back to the default; this device
// keeps the width. In the rail each bot is its picture, named by its tooltip and its accessible
// name, with the unread dot, and the buttons stack at the bottom. At phone width nothing changes.
import { test, type Page } from "@playwright/test";
import {
  contextFor,
  expect,
  keepWidth,
  openFixture,
  OTTO_DISK,
  settle,
  showList,
  SIZES,
} from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.name === "phone")!;

const edge = (page: Page) => page.getByRole("separator", { name: "Sidebar width" });
const rail = (page: Page) => page.getByRole("navigation", { name: "Bots" });
const railWidth = async (page: Page) => Math.round((await rail(page).boundingBox())!.width);
/** The rail's edge as drawn, moved by a fold held under the pointer or not. */
const drawnEdge = (page: Page) =>
  rail(page).evaluate((element) => Math.round(element.getBoundingClientRect().right));
const kept = (page: Page) => page.evaluate(() => localStorage.getItem("clawtrate.railWidth"));
const bot = (page: Page, name: string) =>
  page.getByTestId("bot").and(page.getByRole("button", { name: new RegExp(`^${name}\\b`) }));

/** Press on the edge's middle and move the pointer to `to`, in steps, then let go there. */
async function drag(page: Page, to: number, { release = true, steps = 12 } = {}) {
  const box = (await edge(page).boundingBox())!;
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + box.width / 2, y);
  await page.mouse.down();
  await page.mouse.move(to, y, { steps });
  if (release) await page.mouse.up();
}

test.describe("the sidebar's width, desktop", () => {
  test.use(contextFor(WIDE, "dark"));

  test("#792: the edge is a separator a screen reader can read: its name, limits and value", async ({
    page,
  }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}`);
    await expect(edge(page)).toHaveAttribute("aria-orientation", "vertical");
    await expect(edge(page)).toHaveAttribute("aria-valuemin", "72");
    await expect(edge(page)).toHaveAttribute("aria-valuemax", "400");
    await expect(edge(page)).toHaveAttribute("aria-valuenow", "280");
    await expect(edge(page)).toHaveAttribute("aria-valuetext", "280 pixels");
    await expect(edge(page)).toHaveAttribute("aria-controls", "bots-rail");
    await expect(rail(page)).toHaveAttribute("id", "bots-rail");
    expect(await railWidth(page)).toBe(280);
  });

  test("#792: dragged, it follows the pointer over the conversation, selects no text, stops at 400 px, and the width is kept on this device", async ({
    page,
  }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}`);
    await drag(page, 340, { release: false });
    await expect.poll(() => railWidth(page)).toBe(340);
    await expect(page.locator(".shell")).toHaveAttribute("data-resizing", "true");
    // Far over the conversation: the edge still has the pointer; the width stops at its widest.
    await page.mouse.move(900, 500, { steps: 8 });
    await expect.poll(() => railWidth(page)).toBe(400);
    expect(await page.evaluate(() => getSelection()?.toString() ?? "")).toBe("");
    await page.mouse.up();
    await expect(page.locator(".shell")).not.toHaveAttribute("data-resizing");
    await expect(edge(page)).toHaveAttribute("aria-valuenow", "400");
    expect(await kept(page)).toBe("400");
    // Opened again, the app has it.
    await page.reload();
    await page.locator(".app").waitFor();
    expect(await railWidth(page)).toBe(400);
    await expect(edge(page)).toHaveAttribute("aria-valuenow", "400");
  });

  test("#792: a double-click on the edge goes back to the default width and forgets the kept one", async ({
    page,
  }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}`);
    await drag(page, 360);
    expect(await railWidth(page)).toBe(360);
    await edge(page).dblclick();
    expect(await railWidth(page)).toBe(280);
    expect(await kept(page)).toBeNull();
  });

  test("#792: by keyboard: arrows move it 8 px, Shift 32, Home to the rail, End to the widest, Enter back to the default", async ({
    page,
  }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}`);
    await edge(page).focus();
    const now = async (width: number, words = `${width} pixels`) => {
      await expect(edge(page)).toHaveAttribute("aria-valuenow", String(width));
      await expect(edge(page)).toHaveAttribute("aria-valuetext", words);
      expect(await railWidth(page)).toBe(width);
      await expect(edge(page)).toBeFocused();
    };
    await page.keyboard.press("ArrowLeft");
    await now(272);
    await page.keyboard.press("Shift+ArrowRight");
    await now(304);
    await page.keyboard.press("End");
    await now(400);
    expect(await kept(page)).toBe("400");
    await page.keyboard.press("Home");
    await now(72, "Pictures only");
    await expect(rail(page)).toHaveAttribute("data-width", "pictures");
    await page.keyboard.press("ArrowRight");
    await now(208);
    await page.keyboard.press("ArrowLeft");
    await now(72, "Pictures only");
    await page.keyboard.press("Enter");
    await now(280);
    expect(await kept(page)).toBeNull();
  });

  test("#792: dragged under halfway to the narrowest width with names, it is the rail of pictures; it never stops in between", async ({
    page,
  }) => {
    // With motion the fold is held under the pointer (rail-drag spec); under reduced motion it snaps.
    await page.emulateMedia({ reducedMotion: "reduce" });
    await openFixture(page, `scene=main&${OTTO_DISK}`);
    await drag(page, 160, { release: false });
    await expect.poll(() => railWidth(page)).toBe(208);
    await page.mouse.move(120, 400, { steps: 4 });
    await expect.poll(() => railWidth(page)).toBe(72);
    await expect(rail(page)).toHaveAttribute("data-width", "pictures");
    await page.mouse.move(150, 400, { steps: 4 });
    await expect.poll(() => railWidth(page)).toBe(208);
    await page.mouse.move(20, 400, { steps: 4 });
    await page.mouse.up();
    expect(await railWidth(page)).toBe(72);
    expect(await kept(page)).toBe("72");
  });

  test("#792: in the rail of pictures each bot is its picture, named by its tooltip and its accessible name, with the unread dot; no task is listed; the buttons stack above and below the bots", async ({
    page,
  }) => {
    await keepWidth(page, "railWidth", "72");
    await openFixture(page, `scene=main&${OTTO_DISK}`);
    expect(await railWidth(page)).toBe(72);
    const pip = bot(page, "Pip");
    await expect(pip).toHaveAccessibleName(/^Pip, .*unread/);
    await expect(pip).toHaveAttribute("title", "Pip");
    await expect(pip.locator(".bot-line")).toBeHidden();
    await expect(pip.locator(".presence")).toBeVisible();
    // The unread dot sits on the picture's top left.
    const dot = (await pip.locator(".rail-unread").boundingBox())!;
    const face = (await pip.locator(".presence").boundingBox())!;
    expect(dot.width).toBe(8);
    expect(dot.x).toBeLessThan(face.x + face.width / 2);
    expect(dot.y).toBeLessThan(face.y + face.height / 2);
    // No task rows and no folds: the open bot's tasks are reached from its picture and search.
    await expect(rail(page).getByTestId("task")).toHaveCount(0);
    await expect(bot(page, "Otto")).not.toHaveAttribute("aria-expanded");
    // Every row and button stays inside the rail.
    for (const each of await rail(page).locator(".bot, .icon-button:visible").all()) {
      const box = (await each.boundingBox())!;
      expect(box.x + box.width).toBeLessThanOrEqual(72);
    }
    // The fold, Search, New task and Add a bot stack above the bots; Routines, the gateway and
    // Settings below them (on a connection that writes, so New task and + are there too).
    await openFixture(page, `gateway=on&scene=rail-write&${OTTO_DISK}`);
    expect(await railWidth(page)).toBe(72);
    const firstBot = (await rail(page).locator(".bot, .pin").first().boundingBox())!;
    let below = 0;
    for (const name of ["Expand sidebar", "Search", "New task", "Add a bot"]) {
      const button = rail(page).getByRole("button", { name, exact: true });
      const box = (await button.boundingBox())!;
      expect(box.y, name).toBeGreaterThanOrEqual(below);
      expect(box.y + box.height, name).toBeLessThanOrEqual(firstBot.y);
      below = box.y + box.height;
    }
    const lastBot = (await rail(page).locator(".bot").last().boundingBox())!;
    const routines = (await rail(page).getByRole("button", { name: "Routines" }).boundingBox())!;
    expect(routines.y).toBeGreaterThanOrEqual(lastBot.y + lastBot.height);
    const settings = (await rail(page).getByRole("button", { name: "Settings" }).boundingBox())!;
    expect(settings.y).toBeGreaterThanOrEqual(routines.y + routines.height);
    await expect(rail(page).getByRole("button", { name: /Open the gateway menu/ })).toHaveAttribute(
      "title",
      /Open the gateway menu/,
    );
  });

  test("#1410: in the rail of pictures Tab goes through the sidebar as it is shown, from the top down", async ({
    page,
  }) => {
    await keepWidth(page, "railWidth", "72");
    await openFixture(page, `scene=main&${OTTO_DISK}`);
    await rail(page).getByRole("button", { name: "Expand sidebar" }).focus();
    const names: string[] = [];
    let above = -1;
    // Every stop until Tab leaves the sidebar.
    for (let stop = 0; stop < 30; stop++) {
      const at = await rail(page).evaluate((element) => {
        const focused = document.activeElement;
        if (!focused || !element.contains(focused)) return null;
        const name = focused.getAttribute("aria-label") ?? focused.textContent ?? "";
        return { name: name.split(/[,.]/)[0]!, top: focused.getBoundingClientRect().top };
      });
      if (!at) break;
      expect(at.top, `${at.name} is below the stop before it`).toBeGreaterThan(above);
      above = at.top;
      names.push(at.name);
      await page.keyboard.press("Tab");
    }
    expect(names).toEqual([
      "Expand sidebar",
      "Search",
      "New task",
      "Add a bot",
      "Otto",
      "Juniper",
      "Marlow",
      "Pip",
      "Quartermaster of the Family Calendar and Errands",
      "Routines",
      "This Mac",
      "Settings",
    ]);
  });

  test("#792: in the rail, a picture opens its bot, Search opens the search window, and the machine menu opens on screen", async ({
    page,
  }) => {
    await keepWidth(page, "railWidth", "72");
    await openFixture(page, `gateway=on&scene=main&${OTTO_DISK}`);
    // Pip has several tasks: its picture opens its main conversation, and unfolds nothing there's
    // no room for.
    await bot(page, "Pip").click();
    await expect(bot(page, "Pip")).toHaveAttribute("aria-current", "true");
    await expect(page.locator(".title-pill")).toHaveAccessibleName("Pip. Show details.");
    await expect(page.locator(".title-pill-task")).toHaveCount(0);
    await bot(page, "Pip").press("ArrowRight");
    await expect(rail(page).getByTestId("task")).toHaveCount(0);
    // ⌘⇧F has no room for its field here: the search window opens.
    await page.keyboard.press("ControlOrMeta+Shift+F");
    await expect(page.getByRole("dialog", { name: /search/i })).toBeVisible();
    await page.keyboard.press("Escape");
    await rail(page)
      .getByRole("button", { name: /Open the gateway menu/ })
      .click();
    const menu = page.getByRole("menu", { name: "Gateway" });
    await expect(menu).toBeVisible();
    const box = (await menu.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height).toBeLessThanOrEqual(WIDE.height);
  });

  test("#792: in the rail of pictures nothing folds: the bot search closes, no menu shows or hides tasks, and no pinned picture says it expands", async ({
    page,
  }) => {
    await openFixture(page, `scene=rail-synced&${OTTO_DISK}`);
    // The bot search is open when the sidebar becomes the rail of pictures: it closes.
    await page.keyboard.press("ControlOrMeta+Shift+F");
    await expect(rail(page).getByRole("textbox", { name: "Search bots" })).toBeVisible();
    await edge(page).focus();
    await page.keyboard.press("Home");
    await expect(rail(page)).toHaveAttribute("data-width", "pictures");
    await expect(rail(page).getByRole("textbox", { name: "Search bots" })).toHaveCount(0);
    await expect(rail(page).getByTestId("bot").first()).toBeVisible();
    // No pinned picture says it can be expanded.
    const pins = rail(page).locator(".pin");
    expect(await pins.count()).toBeGreaterThan(0);
    for (const pin of await pins.all()) await expect(pin).not.toHaveAttribute("aria-expanded");
    // Otto has fourteen tasks; its menu offers no fold there's no room to show.
    await rail(page)
      .getByTestId("bot")
      .filter({ hasText: "Otto" })
      .first()
      .click({ button: "right" });
    await expect(page.getByRole("menu")).toBeVisible();
    await expect(page.getByRole("menuitem", { name: /^(Show|Hide) tasks$/ })).toHaveCount(0);
  });

  test("#792: with no width kept, the default is the stylesheet's, so it follows the window in the same frame", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 800, height: 700 });
    await openFixture(page, `scene=main&${OTTO_DISK}`);
    expect(await railWidth(page)).toBe(248);
    const own = () =>
      page.evaluate(() =>
        (document.querySelector(".shell") as HTMLElement).style.getPropertyValue("--rail"),
      );
    expect(await own()).toBe("");
    // Measured at once, before any render could catch up: already the wide default.
    await page.setViewportSize({ width: 1440, height: 900 });
    expect(
      await page.evaluate(() =>
        Math.round(document.querySelector(".rail")!.getBoundingClientRect().width),
      ),
    ).toBe(280);
    // A drag that ends where it began leaves the default the stylesheet's.
    const box = (await edge(page).boundingBox())!;
    await page.mouse.move(box.x + 4, 400);
    await page.mouse.down();
    await page.mouse.move(box.x + 60, 400, { steps: 4 });
    await page.mouse.move(box.x + 4, 400, { steps: 4 });
    await page.mouse.up();
    expect(await own()).toBe("");
    expect(await kept(page)).toBeNull();
  });

  test("#792: a drag that crosses the rail of pictures and ends where it began leaves the width as it was", async ({
    page,
  }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}`);
    const box = (await edge(page).boundingBox())!;
    const start = box.x + box.width / 2;
    // The fold is held under the pointer, at 100 px and back at 208.
    await drag(page, 100, { release: false });
    await expect.poll(() => drawnEdge(page)).toBe(100);
    await page.mouse.move(start - 72, 400, { steps: 4 });
    await expect.poll(() => drawnEdge(page)).toBe(208);
    await page.mouse.move(start, 400, { steps: 4 });
    await page.mouse.up();
    await expect(page.locator(".shell")).not.toHaveAttribute("data-resizing");
    await expect.poll(() => railWidth(page)).toBe(280);
    await expect(edge(page)).toHaveAttribute("aria-valuenow", "280");
    expect(
      await page.evaluate(() =>
        (document.querySelector(".shell") as HTMLElement).style.getPropertyValue("--rail"),
      ),
    ).toBe("");
    expect(await kept(page)).toBeNull();
    // The next move starts from the width shown.
    await page.keyboard.press("ArrowRight");
    await expect(edge(page)).toHaveAttribute("aria-valuenow", "288");
    expect(await railWidth(page)).toBe(288);
  });

  test("#792: a drag the window ends by going to one pane keeps nothing and leaves no width behind", async ({
    page,
  }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}`);
    await drag(page, 100, { release: false });
    await expect.poll(() => railWidth(page)).toBe(72);
    await page.mouse.move(400, 400, { steps: 8 });
    await expect.poll(() => railWidth(page)).toBe(400);
    // The window narrows to one pane before the pointer is let go: the edge is gone.
    await page.setViewportSize({ width: 600, height: 700 });
    await expect(edge(page)).toHaveCount(0);
    await page.mouse.up();
    await expect(page.locator(".shell")).not.toHaveAttribute("data-resizing");
    await page.setViewportSize({ width: 800, height: 700 });
    await expect.poll(() => railWidth(page)).toBe(248);
    await expect(edge(page)).toHaveAttribute("aria-valuenow", "248");
    expect(await kept(page)).toBeNull();
  });

  test("#792 F-019: at every width a label shortens, then drops, before its bot's name loses a letter", async ({
    page,
  }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}`);
    expect(await railWidth(page)).toBe(280);
    // What each row shows: its name whole or cut, and its label whole, shortened or not shown.
    const rows = () =>
      page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>("[data-testid='bot-list'] .bot")].map((row) => {
          const name = row.querySelector<HTMLElement>(".bot-name")!;
          const label = row.querySelector<HTMLElement>(".bot-label");
          const shown = label !== null && label.getClientRects().length > 0;
          return {
            name: name.textContent ?? "",
            nameWhole: name.scrollWidth <= name.clientWidth,
            label:
              label === null
                ? "none"
                : !shown
                  ? "hidden"
                  : label.scrollWidth <= label.clientWidth
                    ? "whole"
                    : "cut",
          };
        }),
      );
    // From the default down to the narrowest width with names, 8 px at a time.
    const seen = new Map<string, { width: number; label: string; nameWhole: boolean }[]>();
    await edge(page).focus();
    for (let width = 280; ; width -= 8) {
      await expect.poll(() => railWidth(page)).toBe(width);
      for (const row of await rows()) {
        // A name loses a letter only once its label is out of view.
        if (!row.nameWhole) expect(row.label, `${row.name} at ${width}`).toMatch(/hidden|none/);
        seen.set(row.name, [
          ...(seen.get(row.name) ?? []),
          { width, label: row.label, nameWhole: row.nameWhole },
        ]);
      }
      if (width === 208) break;
      await page.keyboard.press("ArrowLeft");
    }
    // Narrowing, a label goes whole, then shortened, then out of view, and never back.
    const order = ["whole", "cut", "hidden"];
    for (const [name, steps] of seen) {
      const ranks = steps
        .filter((step) => step.label !== "none")
        .map((step) => order.indexOf(step.label));
      expect(ranks, name).toEqual([...ranks].sort((a, b) => a - b));
    }
    // Narrower than the default, a label still has its middle step: shortened beside its bot's
    // whole name, then, the next size down if there is one, out of view with the name still whole.
    // Otto's long label shows the step; a short one may stay whole down to the narrowest width.
    expect(seen.get("Otto")!.some((step) => step.label === "cut")).toBe(true);
    for (const [name, steps] of seen) {
      const last = steps.findLastIndex((step) => step.label === "cut");
      if (last === -1) continue;
      expect(steps[last]!.width, name).toBeLessThan(280);
      expect(steps[last]!.nameWhole, name).toBe(true);
      if (last + 1 < steps.length)
        expect(steps[last + 1], name).toMatchObject({ label: "hidden", nameWhole: true });
    }
    // Out of view, a label is still in its row's accessible name.
    await expect(bot(page, "Quartermaster")).toHaveAccessibleName(/household logistics/);
  });

  test("#3462: narrowing the sidebar leaves a long name's hidden label out of layout", async ({
    page,
  }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}`);
    const label = bot(page, "Quartermaster").locator(".bot-label");
    await expect(label).toHaveAttribute("data-out", "");
    const changes = await label.evaluateHandle((node) => {
      const history: MutationRecord[] = [];
      const observer = new MutationObserver((records) => history.push(...records));
      observer.observe(node, { attributeFilter: ["data-out"] });
      return () => {
        observer.disconnect();
        return history.length;
      };
    });
    await drag(page, 215);
    await expect.poll(() => railWidth(page)).toBe(215);
    expect(await changes.evaluate((count) => count())).toBe(0);
    await expect(label).toHaveAttribute("data-out", "");
    await expect(bot(page, "Quartermaster")).toHaveAccessibleName(/household logistics/);
  });

  test("F-019: at the default width a label gives way first, and drops before its bot's name loses a letter", async ({
    page,
  }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}`);
    expect(await railWidth(page)).toBe(280);
    const rows = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>("[data-testid='bot-list'] .bot")].map((row) => {
        const name = row.querySelector<HTMLElement>(".bot-name")!;
        const label = row.querySelector<HTMLElement>(".bot-label");
        return {
          name: name.textContent ?? "",
          cut: name.scrollWidth > name.clientWidth,
          label: label !== null && label.getClientRects().length > 0,
        };
      }),
    );
    // A name too long to fit by itself shows alone, its label still in the row's accessible name.
    expect(rows.find((row) => row.name.startsWith("Quartermaster"))).toMatchObject({
      cut: true,
      label: false,
    });
    for (const row of rows) if (row.cut) expect(row.label, row.name).toBe(false);
    await expect(bot(page, "Quartermaster")).toHaveAccessibleName(/household logistics/);
    // A name that fits keeps its label, cut if it must be.
    expect(rows.find((row) => row.name === "Otto")).toMatchObject({ cut: false, label: true });
  });

  test("#792: a kept width leaves the conversation its room in a smaller window", async ({
    page,
  }) => {
    await keepWidth(page, "railWidth", "400");
    await page.setViewportSize({ width: 800, height: 700 });
    await openFixture(page, `scene=main&${OTTO_DISK}`);
    expect(await railWidth(page)).toBe(360);
    await expect(edge(page)).toHaveAttribute("aria-valuemax", "360");
    // The kept width is the person's; a wider window gives it back.
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect.poll(() => railWidth(page)).toBe(400);
  });

  test("#792: a drag writes the width once a frame and renders the shell only where the rail begins and when it ends", async ({
    page,
  }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}`);
    // Count the shell's style writes and long frames during a 120-step drag.
    await page.evaluate(() => {
      const shell = document.querySelector(".shell") as HTMLElement;
      const record = { writes: 0, frames: [] as number[], last: performance.now() };
      (window as unknown as { dragRecord: typeof record }).dragRecord = record;
      new MutationObserver((list) => (record.writes += list.length)).observe(shell, {
        attributes: true,
        attributeFilter: ["style"],
      });
      const tick = (now: number) => {
        record.frames.push(now - record.last);
        record.last = now;
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    await drag(page, 400, { steps: 120 });
    const record = await page.evaluate(
      () => (window as unknown as { dragRecord: { writes: number; frames: number[] } }).dragRecord,
    );
    const sorted = [...record.frames].sort((a, b) => a - b);
    const p95 = sorted[Math.floor(sorted.length * 0.95)] ?? 0;
    const measured = `${record.writes} style writes for 120 moves; frame p95 ${p95.toFixed(1)} ms over ${sorted.length} frames`;
    test.info().annotations.push({ type: "drag", description: measured });
    console.log(`drag: ${measured}`);
    // At most one write a frame. (When frames come faster than the moves, that is one a move.)
    expect(record.writes).toBeLessThanOrEqual(sorted.length + 2);
  });
});

test.describe("⌘B folds the sidebar, desktop", () => {
  test.use(contextFor(WIDE, "dark"));

  test("F-626: ⌘B (Ctrl+B) in the message field folds the sidebar to its pictures and types nothing; again, it brings back the width it had; the folded state is kept as the width is", async ({
    page,
  }) => {
    await openFixture(page, `scene=composer&${OTTO_DISK}`);
    await drag(page, 344);
    expect(await railWidth(page)).toBe(344);
    const field = page.locator(".composer-input");
    await field.click();
    await field.fill("hello");
    await page.keyboard.press("ControlOrMeta+b");
    await expect.poll(() => railWidth(page)).toBe(72);
    await expect(rail(page)).toHaveAttribute("data-width", "pictures");
    await expect(edge(page)).toHaveAttribute("aria-valuenow", "72");
    await expect(field).toHaveValue("hello");
    await expect(field).toBeFocused();
    expect(await kept(page)).toBe("72");
    await settle(page);
    await expect(page).toHaveScreenshot("rail-folded-by-key-dark-1440.png");
    // Opened again, it is still folded, and the key still knows the width it had.
    await page.reload();
    await page.locator(".app").waitFor();
    expect(await railWidth(page)).toBe(72);
    await page.keyboard.press("ControlOrMeta+b");
    await expect.poll(() => railWidth(page)).toBe(344);
    expect(await kept(page)).toBe("344");
    await expect(rail(page)).not.toHaveAttribute("data-width");
    await settle(page);
    await expect(page).toHaveScreenshot("rail-unfolded-by-key-dark-1440.png");
  });

  test("F-626: from the default width, ⌘B folds and brings back the default; dragged to the rail, ⌘B brings back the default", async ({
    page,
  }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}`);
    await page.keyboard.press("ControlOrMeta+b");
    await expect.poll(() => railWidth(page)).toBe(72);
    await page.keyboard.press("ControlOrMeta+b");
    await expect.poll(() => railWidth(page)).toBe(280);
    expect(await kept(page)).toBeNull();
    await drag(page, 340);
    await drag(page, 20);
    expect(await railWidth(page)).toBe(72);
    await page.keyboard.press("ControlOrMeta+b");
    await expect.poll(() => railWidth(page)).toBe(280);
  });

  test("F-626: ⌘B while the edge is dragged changes nothing; let go where the drag began, the sidebar is as it was", async ({
    page,
  }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}`);
    await drag(page, 344);
    const start = (await edge(page).boundingBox())!;
    await drag(page, 380, { release: false });
    await expect.poll(() => railWidth(page)).toBe(380);
    await page.keyboard.press("ControlOrMeta+b");
    await expect(rail(page)).not.toHaveAttribute("data-width");
    await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2, { steps: 6 });
    await page.mouse.up();
    expect(await railWidth(page)).toBe(344);
    await expect(rail(page)).not.toHaveAttribute("data-width");
    await expect(edge(page)).toHaveAttribute("aria-valuenow", "344");
    expect(await kept(page)).toBe("344");
  });

  test("F-626: folded, then dragged out of the rail, ⌘B changes nothing; let go in the rail, ⌘B brings back the width it had before folding", async ({
    page,
  }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}`);
    await drag(page, 344);
    await page.keyboard.press("ControlOrMeta+b");
    await expect.poll(() => railWidth(page)).toBe(72);
    // The edge is measured where the fold leaves it, not where it is drawn on the way.
    await expect(page.locator("[data-folding]")).toHaveCount(0);
    const folded = (await edge(page).boundingBox())!;
    await drag(page, 300, { release: false });
    await expect.poll(() => railWidth(page)).toBe(300);
    await page.keyboard.press("ControlOrMeta+b");
    await page.mouse.move(20, folded.y + folded.height / 2, { steps: 12 });
    await page.mouse.up();
    expect(await railWidth(page)).toBe(72);
    await expect(rail(page)).toHaveAttribute("data-width", "pictures");
    await page.keyboard.press("ControlOrMeta+b");
    await expect.poll(() => railWidth(page)).toBe(344);
    expect(await kept(page)).toBe("344");
    await expect(rail(page)).not.toHaveAttribute("data-width");
  });
});

test.describe("the sidebar's width, phone", () => {
  test.use(contextFor(PHONE, "dark"));

  test("#792: at phone width the sidebar is the list pane, as before: no edge, and a kept width doesn't apply", async ({
    page,
  }) => {
    await keepWidth(page, "railWidth", "72");
    await openFixture(page, `scene=main&${OTTO_DISK}`);
    await showList(page);
    await expect(edge(page)).toHaveCount(0);
    expect(await railWidth(page)).toBe(PHONE.width);
    await expect(rail(page)).not.toHaveAttribute("data-width");
    await expect(bot(page, "Pip").locator(".bot-line")).toBeVisible();
  });
});

// The pictures: the sidebar dragged to three widths and to the rail of pictures, on the desktop,
// dark and light, beside `main` in shell.visual.spec.ts, which is the default width; at phone width
// a kept width changes nothing.
const MAIN = `scene=main&${OTTO_DISK}&panel=closed`;
const KEPT_WIDTHS = [
  // Juniper's label shortened beside its whole name, then, 8 px narrower, out of view (rule 7).
  { name: "label-shortened", width: "240" },
  { name: "label-dropped", width: "232" },
  { name: "narrowest", width: "208" },
  { name: "dragged", width: "320" },
  { name: "widest", width: "400" },
  { name: "pictures", width: "72" },
];

for (const theme of ["dark", "light"] as const) {
  test.describe(`the sidebar's width, 1440 ${theme}`, () => {
    test.use(contextFor(WIDE, theme));
    for (const kept of KEPT_WIDTHS) {
      test(`#792: the sidebar at ${kept.width} px (${kept.name})`, async ({ page }) => {
        await keepWidth(page, "railWidth", kept.width);
        await openFixture(page, MAIN, theme);
        await expect(page.getByTestId("transcript-turn").first()).toBeVisible();
        expect(await railWidth(page)).toBe(Number(kept.width));
        await settle(page);
        await expect(page).toHaveScreenshot(`rail-width-${kept.name}-${theme}-${WIDE.name}.png`);
      });
    }
  });
}

test.describe("the sidebar's width, phone dark", () => {
  test.use(contextFor(PHONE, "dark"));

  test("#792: at phone width a kept width changes nothing: the list as before", async ({
    page,
  }) => {
    await keepWidth(page, "railWidth", "72");
    await openFixture(page, MAIN, "dark");
    await page.getByRole("button", { name: "Back to bots" }).click();
    await expect(page.getByTestId("bot-list")).toBeVisible();
    await settle(page);
    await expect(page).toHaveScreenshot(`rail-width-kept-dark-${PHONE.name}.png`);
  });
});
