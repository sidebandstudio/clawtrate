// Parity rows for the bots list: pinned rows, the primary bot, what a row
// shows, a working bot, hidden bots, the sort order and the manual order.
import { expect, test, type Page } from "@playwright/test";
import { contextFor, openFixture, OTTO_DISK, picture, settle, showList, SIZES } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;

/** A bot's row in the rail, by the start of its accessible name. */
const bot = (page: Page, name: string) =>
  page.getByTestId("bot").and(page.getByRole("button", { name: new RegExp(`^${name}\\b`) }));

const rect = async (page: Page, locator: ReturnType<Page["locator"]>) =>
  (await locator.boundingBox())!;

const style = (locator: ReturnType<Page["locator"]>, property: string) =>
  locator.evaluate((el, name) => getComputedStyle(el).getPropertyValue(name), property);

/** A colour token, resolved the way the browser resolves a colour. */
const tokenColor = (page: Page, token: string) =>
  page.evaluate((name) => {
    const probe = document.createElement("span");
    probe.style.color = `var(${name})`;
    document.querySelector(".rail")!.append(probe);
    const color = getComputedStyle(probe).color;
    probe.remove();
    return color;
  }, token);

/** A colour token used as a fill, resolved the way the browser resolves it. */
const tokenBackground = (page: Page, token: string) =>
  page.evaluate((name) => {
    const probe = document.createElement("span");
    probe.style.backgroundColor = `var(${name})`;
    document.querySelector(".rail")!.append(probe);
    const color = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return color;
  }, token);

/** The bots in the list below the pins, in the order shown. */
const listOrder = (page: Page) =>
  page.locator(".rail-roster > .bot-group > .bot-head > .bot .bot-name").allTextContents();

async function menuItem(page: Page, name: string, item: string) {
  await bot(page, name).click({ button: "right" });
  await page.getByRole("menuitem", { name: item }).click();
}

test.use(contextFor(WIDE, "light"));

test("F-013: pinned bots are full rows above Bots and keep their order", async ({ page }) => {
  await openFixture(page, `scene=main&${OTTO_DISK}`, "light");
  // "Pin" in a bot's menu moves it into the pinned area.
  for (const name of ["Juniper", "Otto", "Pip", "Quartermaster"]) await menuItem(page, name, "Pin");
  const pins = page.getByRole("list", { name: "Pinned bots" });
  const rows = pins.getByTestId("bot");
  await expect(rows).toHaveCount(4);
  await expect(page.locator(".rail-head h2")).toHaveText(["Pinned", "Bots"]);
  const boxes = await pins
    .locator(".bot-head")
    .evaluateAll((heads) => heads.map((head) => head.getBoundingClientRect()));
  const rail = await rect(page, page.locator(".bot-list"));
  for (const [i, box] of boxes.entries()) {
    expect(box.width).toBeGreaterThan(rail.width - 30);
    if (i) expect(box.top).toBeGreaterThanOrEqual(boxes[i - 1]!.bottom);
  }
  const long = rows.nth(3).locator(".bot-name");
  await expect(long).toHaveText("Quartermaster of the Family Calendar and Errands");
  expect(await style(long, "text-overflow")).toBe("ellipsis");
  expect(await long.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
  await expect(rows.nth(1)).toHaveAttribute("aria-current", "true");
  await rows.nth(2).click();
  await expect(rows.nth(2)).toHaveAttribute("aria-current", "true");
  await expect(pins.getByRole("list", { name: "Pip's tasks" })).toBeVisible();
  // "Unpin" moves it back to the list; the pins keep their order after a restart.
  await menuItem(page, "Otto", "Unpin");
  await expect(rows).toHaveCount(3);
  await page.reload();
  await expect(page.getByRole("list", { name: "Pinned bots" }).locator(".bot-name")).toHaveText([
    "Juniper",
    "Pip",
    "Quartermaster of the Family Calendar and Errands",
  ]);
});

test("F-015: the primary bot's avatar carries a small round badge with a star at its lower right", async ({
  page,
}) => {
  // The gateway's default bot, `main`, shown by the switch; no other bot has the badge.
  await openFixture(page, `gateway=on&scene=main&${OTTO_DISK}&pins=otto&gatewaybot=on`, "light");
  await expect(page.getByTestId("primary-star")).toHaveCount(1);
  const own = bot(page, "main");
  await expect(own).toHaveAccessibleName(/, primary bot$/);
  await expect(bot(page, "Juniper")).not.toHaveAccessibleName(/primary/);
  await expect(bot(page, "Otto")).not.toHaveAccessibleName(/primary/);
  const check = async () => {
    const avatar = await rect(page, own.locator(".avatar"));
    const star = own.getByTestId("primary-star");
    const badge = await rect(page, star);
    expect(badge.width).toBeLessThanOrEqual(avatar.width * 0.45);
    expect(badge.width).toBe(badge.height);
    expect(await style(star, "border-radius")).toBe("50%");
    // Lower right: its centre is in the avatar's lower-right quarter.
    expect(badge.x + badge.width / 2).toBeGreaterThan(avatar.x + avatar.width * 0.75);
    expect(badge.y + badge.height / 2).toBeGreaterThan(avatar.y + avatar.height * 0.75);
    await expect(star.locator("svg path")).toHaveCount(1);
    // The shape is a five-pointed star: walking its outline, the distance from
    // its centre peaks five times, and the dips between are deep.
    const shape = await star.locator("svg path").evaluate((path: SVGPathElement) => {
      const length = path.getTotalLength();
      const points = Array.from({ length: 400 }, (_, i) =>
        path.getPointAtLength((length * i) / 400),
      );
      // The centre of the outline, which for a regular star is its own centre.
      const cx = points.reduce((sum, p) => sum + p.x, 0) / points.length;
      const cy = points.reduce((sum, p) => sum + p.y, 0) / points.length;
      const radii = points.map((point) => Math.hypot(point.x - cx, point.y - cy));
      const max = Math.max(...radii);
      const peaks = radii.filter((r, i) => {
        const before = radii[(i + radii.length - 1) % radii.length]!;
        const after = radii[(i + 1) % radii.length]!;
        return r > 0.9 * max && r >= before && r > after;
      }).length;
      return { peaks, depth: Math.min(...radii) / max };
    });
    expect(shape.peaks).toBe(5);
    expect(shape.depth).toBeLessThan(0.6);
    // Drawn in a colour that stands out from the badge.
    expect(await style(star.locator("svg"), "color")).not.toBe(
      await style(star, "background-color"),
    );
  };
  await check();
  // The same on a pinned row.
  await menuItem(page, "main", "Pin");
  await expect(
    page.locator(".pinned-bots .bot").filter({ has: page.getByTestId("primary-star") }),
  ).toHaveCount(1);
  await check();
});

/**
 * What a bot's row is (#790): its picture and its name on one line, with no preview and no time.
 * Every state the row shows is a mark on the picture or the dot, never words.
 */
async function rowIsPictureAndName(page: Page, picture: number, height: number) {
  const rows = page.locator(".rail-roster > .bot-group > .bot-head > .bot");
  const count = await rows.count();
  expect(count).toBeGreaterThan(0);
  for (let i = 0; i < count; i += 1) {
    const row = rows.nth(i);
    const name = (await row.locator(".bot-name").textContent()) ?? "";
    expect(name).not.toBe("");
    expect((await rect(page, row.locator(".presence"))).width).toBe(picture);
    expect((await rect(page, row)).height).toBe(height);
    // One line of text: the name and, when the bot has one, its label. Nothing else.
    await expect(row.locator(".bot-line")).toHaveCount(1);
    await expect(row.locator("time")).toHaveCount(0);
    const label = (await row.locator(".bot-label").textContent()) ?? "";
    await expect(row.locator(".bot-line")).toHaveText(`${name}${label}`);
    // The name sits level with the picture's middle.
    const at = await rect(page, row.locator(".bot-name"));
    const face = await rect(page, row.locator(".presence"));
    expect(Math.abs(at.y + at.height / 2 - (face.y + face.height / 2))).toBeLessThanOrEqual(1);
  }
}

test("F-017: a bot's row is its picture, 32 px, and its name, 40 px tall, with no preview and no time", async ({
  page,
}) => {
  await openFixture(page, `scene=main&${OTTO_DISK}`, "light");
  await expect(page.locator(".rail-roster > .bot-group > .bot-head > .bot")).toHaveCount(5);
  await rowIsPictureAndName(page, 32, 40);
  // A long name gives way with an ellipsis rather than wrapping.
  const long = bot(page, "Quartermaster").locator(".bot-name");
  expect(await style(long, "white-space")).toBe("nowrap");
  expect(await style(long, "text-overflow")).toBe("ellipsis");
  expect(await long.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
});

test("F-017 F-021 F-022 F-426: with no words on the row, each state is still shown: waiting, failed, blocked, done with failures, working, unread", async ({
  page,
}) => {
  await openFixture(page, "scene=task-states&bot=pip", "light");
  await settle(page);
  await rowIsPictureAndName(page, 32, 40);
  const marks: Record<string, [string, string | null]> = {
    // Bot: the picture's state, and the badge on it.
    Juniper: ["waiting", "waiting"],
    Otto: ["done-with-failures", "failed"],
    Marlow: ["blocked", "blocked"],
    Pip: ["failed", "failed"],
  };
  for (const [name, [state, badge]] of Object.entries(marks)) {
    const row = bot(page, name);
    await expect(row.locator(".presence")).toHaveAttribute("data-state", state);
    if (badge) await expect(row.locator(".presence > .glyph")).toHaveAttribute("data-state", badge);
  }
  // The waiting badge is in the warning colour.
  expect(await style(bot(page, "Juniper").locator(".presence > .glyph"), "background-color")).toBe(
    await tokenBackground(page, "--warn"),
  );
  // Working: the creature sits at its desk, with no ring round it.
  await openFixture(page, `scene=rail-waiting&${OTTO_DISK}`, "light");
  const otto = bot(page, "Otto");
  await expect(otto).toHaveAccessibleName(/^Otto, working,/);
  await expect(otto.locator(".presence")).toHaveAttribute("data-state", "working");
  await expect(otto.locator('.presence [data-part="desk"]')).toHaveCount(1);
  expect(
    await otto.locator(".presence").evaluate((el) => getComputedStyle(el, "::before").opacity),
  ).toBe("0");
  // Unread: the dot follows the name on its line, and the accessible name says so.
  const pip = bot(page, "Pip");
  await expect(pip).toHaveAccessibleName(/, unread\b/);
  const dot = pip.locator(".bot-line > .unread-dot");
  await expect(dot).toBeVisible();
  const name = await rect(page, pip.locator(".bot-name"));
  const at = await rect(page, dot);
  expect(at.width).toBe(8);
  expect(at.x).toBeGreaterThan(name.x + name.width);
  expect(await style(dot, "background-color")).toBe(await tokenBackground(page, "--accent-line"));
  // A bot with nothing unread has no dot.
  const quartermaster = bot(page, "Quartermaster");
  await expect(quartermaster).not.toHaveAccessibleName(/, unread\b/);
  await expect(quartermaster.locator(".unread-dot")).toHaveCount(0);
});

test.describe("at phone width", () => {
  test.use(
    contextFor(
      SIZES.find((size) => size.name === "phone")!,
      "light",
    ),
  );

  test("F-017: a bot's row is its picture, 32 px, and its name, 52 px tall, with no preview and no time", async ({
    page,
  }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}`, "light");
    await showList(page);
    await expect(page.locator(".rail-roster > .bot-group > .bot-head > .bot")).toHaveCount(5);
    await rowIsPictureAndName(page, 32, 52);
  });
});

test("F-019: a bot's label is quiet grey words at its row's right end", async ({ page }) => {
  await openFixture(page, `scene=main&${OTTO_DISK}`, "light");
  const pip = bot(page, "Pip");
  const label = pip.locator(".bot-label");
  await expect(label).toHaveText("planning");
  await expect(pip).toHaveAccessibleName(/, planning$/);
  const name = await rect(page, pip.locator(".bot-name"));
  const words = await rect(page, label);
  const row = await rect(page, pip);
  expect(words.x).toBeGreaterThanOrEqual(name.x + name.width);
  // At the right, before the unread dot, inside the row's padding.
  const end = await rect(page, pip.locator(".bot-line"));
  expect(end.x + end.width - (words.x + words.width)).toBeLessThanOrEqual(20);
  expect(row.x + row.width - (end.x + end.width)).toBeLessThanOrEqual(12);
  expect(Math.abs(words.y + words.height / 2 - (name.y + name.height / 2))).toBeLessThanOrEqual(1);
  expect(await style(label, "font-size")).toBe("13px");
  // No fill: faint text, in both themes.
  for (const theme of ["light", "dark"] as const) {
    await page.evaluate((t) => (document.documentElement.dataset.theme = t), theme);
    expect(await style(label, "background-color")).toBe("rgba(0, 0, 0, 0)");
    expect(await style(label, "color")).toBe(await tokenColor(page, "--text-faint"));
  }
  await page.evaluate(() => (document.documentElement.dataset.theme = "light"));
  // A bot without a label has no pill.
  await page.evaluate(() => {
    (
      window as unknown as {
        clawtrateFixture: {
          setState(f: (s: { bots: Array<{ id: string; theme: string | null }> }) => unknown): void;
        };
      }
    ).clawtrateFixture.setState((state) => ({
      ...state,
      bots: state.bots.map((b) => (b.id === "pip" ? { ...b, theme: null } : b)),
    }));
  });
  await expect(pip.locator(".bot-label")).toHaveCount(0);
});

test("F-019: a short name stays whole beside its label at every rail width; the label gives way first", async ({
  page,
}) => {
  await openFixture(page, `scene=main&${OTTO_DISK}`, "light");
  // Around the rail's narrowing below 900, the drawer widths and one pane.
  for (const width of [1440, 1240, 1100, 901, 899, 800, 760, 700, 600, 390]) {
    await page.setViewportSize({ width, height: 800 });
    await showList(page);
    await settle(page);
    const rows = await page.locator(".bot-list .bot").evaluateAll((elements) =>
      elements.map((element) => {
        const name = element.querySelector<HTMLElement>(".bot-name")!;
        const label = element.querySelector<HTMLElement>(".bot-label");
        return {
          name: name.textContent!,
          nameCut: name.scrollWidth > name.clientWidth,
          labelWidth: label?.getBoundingClientRect().width ?? null,
          labelCut: label ? label.scrollWidth > label.clientWidth : false,
          fontSize: label ? parseFloat(getComputedStyle(label).fontSize) : null,
        };
      }),
    );
    for (const row of rows) {
      expect(row.labelWidth, `${width}: ${row.name} keeps its label`).not.toBeNull();
      const long = row.name.startsWith("Quartermaster");
      // A short name is never cut; a long one is cut only once its label is down to a few letters.
      if (!long) expect(row.nameCut, `${width}: ${row.name} is whole`).toBe(false);
      if (row.nameCut) {
        expect(row.labelWidth!, `${width}: ${row.name}'s label gave way first`).toBeLessThanOrEqual(
          row.fontSize! * 3.5 + 0.5,
        );
      }
    }
  }
});

test("F-020: a working bot's avatar animates, and its row is named <Bot>, working", async ({
  page,
}) => {
  await openFixture(page, `scene=main&${OTTO_DISK}`, "light");
  const otto = bot(page, "Otto");
  await expect(otto).toHaveAccessibleName(/^Otto, working,/);
  const presence = otto.locator(".presence");
  await expect(presence).toHaveAttribute("data-state", "working");
  // The rail holds a presence still until its observer reports it in view.
  await expect(presence).toHaveAttribute("data-onscreen", "");
  // The creature sits at its desk and types, its hands patting the keys; no ring round it.
  expect(await presence.evaluate((el) => getComputedStyle(el, "::before").opacity)).toBe("0");
  const playing = (part: string) =>
    presence
      .locator(`[data-part="${part}"]`)
      .evaluateAll((all) => all.map((el) => getComputedStyle(el).animationName));
  expect(await playing("creature")).toEqual(["av-typing"]);
  expect(await playing("desk")).toEqual(["av-set-down"]);
  expect(
    await presence
      .locator('[data-part="desk"] > [data-part="lid"]')
      .evaluate((el) => getComputedStyle(el).animationName),
  ).toBe("av-hinge");
  expect(await playing("screen-light")).toEqual(["av-screen-glow"]);
  expect(await playing("arm")).toEqual(["av-patter-left", "av-patter-right"]);
  expect(await playing("claw")).toEqual(["none", "none"]);
  // A bot whose task failed acts it out in the rail too: drooping, its colour faded.
  await expect(bot(page, "Pip").locator("svg.creature")).toHaveAttribute("data-state", "blocked");
  await expect(bot(page, "Pip").locator("svg.creature")).toHaveAttribute("data-muted", "");
  // An idle bot is still.
  const marlow = bot(page, "Marlow").locator(".presence");
  await expect(marlow).toHaveAttribute("data-onscreen", "");
  expect(await marlow.evaluate((el) => getComputedStyle(el, "::before").opacity)).toBe("0");
  expect(
    await marlow
      .locator('[data-part="creature"]')
      .evaluate((el) => getComputedStyle(el).animationName),
  ).toBe("none");
  // When the run ends, the row and the avatar say so.
  await page.evaluate(() => {
    (
      window as unknown as {
        clawtrateFixture: {
          setState(
            f: (s: { tasksByBot: Record<string, Array<{ status: string }>> }) => unknown,
          ): void;
        };
      }
    ).clawtrateFixture.setState((state) => ({
      ...state,
      tasksByBot: {
        ...state.tasksByBot,
        otto: state.tasksByBot.otto!.map((t) => ({
          ...t,
          status: t.status === "running" ? "done" : t.status,
        })),
      },
    }));
  });
  await expect(otto).not.toHaveAccessibleName(/working/);
  await expect(presence).toHaveAttribute("data-state", "idle");
  // The laptop is shut and put away, and stays hidden.
  const desk = presence.locator('[data-part="desk"]');
  expect(await desk.evaluate((el) => getComputedStyle(el).animationName)).toBe("av-stow");
  await expect.poll(() => desk.evaluate((el) => getComputedStyle(el).opacity)).toBe("0");
});

test("F-020: with reduced motion a working bot holds still at its open laptop, hands on the keys", async ({
  page,
}) => {
  await openFixture(page, `scene=main&${OTTO_DISK}&motion=reduce`, "light");
  const presence = bot(page, "Otto").locator(".presence");
  // In view, so only reduced motion holds it still.
  await expect(presence).toHaveAttribute("data-onscreen", "");
  expect(
    await presence
      .locator("svg.creature *")
      .evaluateAll((all) => all.filter((el) => getComputedStyle(el).animationName !== "none")),
  ).toHaveLength(0);
  // The laptop open, never set down halfway; its keystroke marks hidden, never caught mid-pop.
  const laptop = presence.locator('[data-part="desk"]');
  expect(await laptop.evaluate((el) => getComputedStyle(el).opacity)).toBe("1");
  expect(await laptop.evaluate((el) => getComputedStyle(el).scale)).toBe("none");
  expect(
    await presence
      .locator('[data-part="keystroke"] path')
      .evaluateAll((marks) => marks.map((el) => getComputedStyle(el).opacity)),
  ).toEqual(["0", "0"]);
  expect(await presence.evaluate((el) => getComputedStyle(el, "::before").opacity)).toBe("0");
});

for (const size of [WIDE, SIZES.find((each) => each.name === "phone")!])
  test.describe(`at ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test(`F-020: a working bot sits at a tiny desk in the bot list, still with reduced motion, at ${size.name}`, async ({
      page,
    }) => {
      for (const still of [false, true]) {
        await openFixture(page, `scene=main&${OTTO_DISK}${still ? "&motion=reduce" : ""}`, "dark");
        await showList(page);
        const otto = bot(page, "Otto");
        await expect(otto).toHaveAccessibleName(/^Otto, working,/);
        const presence = otto.locator(".presence");
        await expect(presence.locator('[data-part="desk"]')).toHaveCount(1);
        expect(
          await presence
            .locator('[data-part="creature"]')
            .evaluate((el) => getComputedStyle(el).animationName),
        ).toBe(still ? "none" : "av-typing");
        await picture(page, `bots-tiny-desk${still ? "-still" : ""}-dark-${size.name}.png`);
      }
    });
  });

test("F-027: Hide from sidebar moves a bot into a collapsible Hidden bots section, where Show in sidebar returns it; it keeps working", async ({
  page,
}) => {
  await openFixture(page, `scene=main&${OTTO_DISK}`, "light");
  const sentBefore = await page.evaluate(
    () =>
      (window as unknown as { clawtrateFixture: { sent: unknown[] } }).clawtrateFixture.sent.length,
  );
  await page.getByRole("heading", { level: 1 }).click();
  await bot(page, "Marlow").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Hide from sidebar" }).click();
  await expect(listOrder(page)).resolves.toEqual([
    "Otto",
    "Juniper",
    "Pip",
    "Quartermaster of the Family Calendar and Errands",
  ]);
  const toggle = page.getByRole("button", { name: /^Hidden bots/ });
  await expect(toggle).toHaveText(/Hidden bots\s*1/);
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  // Focus is not left on the row that went away.
  await expect(toggle).toBeFocused();
  // It sits at the foot of the list, after the last bot.
  const last = await rect(page, bot(page, "Quartermaster"));
  expect((await rect(page, toggle)).y).toBeGreaterThan(last.y + last.height - 1);
  await toggle.press("Enter");
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  const hidden = page.getByRole("list", { name: "Hidden bots" });
  await expect(hidden.getByTestId("bot")).toHaveCount(1);

  // A hidden bot keeps working: hiding asks nothing of the gateway, and its state still shows.
  await menuItem(page, "Otto", "Hide from sidebar");
  await expect(hidden.getByTestId("bot")).toHaveCount(2);
  await expect(hidden.locator(".bot[data-bot='otto'] .presence")).toHaveAttribute(
    "data-state",
    "working",
  );
  const sent = await page.evaluate(
    (from) =>
      (
        window as unknown as { clawtrateFixture: { sent: Array<{ type: string }> } }
      ).clawtrateFixture.sent
        .slice(from)
        .map((c) => c.type),
    sentBefore,
  );
  expect(sent.filter((type) => type !== "openSession" && type !== "closeSession")).toEqual([]);

  // Closing the section leaves just the active task under its toggle.
  await toggle.click();
  const active = page.getByRole("list", { name: "Otto's tasks" });
  await expect(active.locator(".task")).toHaveCount(1);
  await expect(active.getByTestId("task")).toHaveAttribute("aria-current", "true");
  await active.getByTestId("task").press("ArrowLeft");
  await expect(toggle).toBeFocused();

  // Hidden bots stay hidden after a restart.
  await page.reload();
  await expect(page.getByRole("button", { name: /^Hidden bots/ })).toHaveText(/Hidden bots\s*2/);
  await page.getByRole("button", { name: /^Hidden bots/ }).click();
  await bot(page, "Marlow").click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "Hide from sidebar" })).toHaveCount(0);
  await page.getByRole("menuitem", { name: "Show in sidebar" }).click();
  await expect(page.getByRole("list", { name: "Hidden bots" }).getByTestId("bot")).toHaveCount(1);
  await expect(listOrder(page)).resolves.toContain("Marlow");
  await menuItem(page, "Otto", "Show in sidebar");
  await expect(page.getByRole("button", { name: /^Hidden bots/ })).toHaveCount(0);
});

test("F-031: a sort control offers Recent activity, the default, Name and Your order, and the choice persists", async ({
  page,
}) => {
  await openFixture(page, `scene=main&${OTTO_DISK}`, "light");
  // Pinned bots come first, whatever the order below them.
  await menuItem(page, "Quartermaster", "Pin");
  const sort = page.getByRole("button", { name: /^Sort bots/ });
  await expect(sort).toHaveAccessibleName("Sort bots: Recent activity");
  await expect(listOrder(page)).resolves.toEqual(["Otto", "Juniper", "Marlow", "Pip"]);
  await sort.click();
  const menu = page.getByRole("menu", { name: "Sort bots" });
  await expect(menu.getByRole("menuitemradio")).toHaveText([
    /^Recent activity/,
    /^Name/,
    /^Your order/,
  ]);
  await expect(menu.getByRole("menuitemradio", { name: "Recent activity" })).toHaveAttribute(
    "aria-checked",
    "true",
  );
  await expect(menu.getByRole("menuitemradio", { name: "Recent activity" })).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(sort).toHaveAccessibleName("Sort bots: Name");
  await expect(sort).toBeFocused();
  await expect(listOrder(page)).resolves.toEqual(["Juniper", "Marlow", "Otto", "Pip"]);
  await expect(page.locator(".pinned-bots .bot-name").first()).toHaveText(/^Quartermaster/);
  await page.reload();
  await expect(page.getByRole("button", { name: /^Sort bots/ })).toHaveAccessibleName(
    "Sort bots: Name",
  );
  await expect(listOrder(page)).resolves.toEqual(["Juniper", "Marlow", "Otto", "Pip"]);
});

test("F-266: in Your order, a dragged bot keeps its place after a restart, and the control says This device only", async ({
  page,
}) => {
  await openFixture(page, `scene=main&${OTTO_DISK}&access=read`, "light");
  const sort = page.getByRole("button", { name: /^Sort bots/ });
  await sort.click();
  const manual = page.getByRole("menuitemradio", { name: "Your order" });
  // A read-only connection cannot store the order on the gateway, so it is this device's.
  await expect(manual).toHaveAccessibleDescription("This device only");
  await expect(manual).toContainText("This device only");
  await manual.click();
  await expect(sort).toHaveAccessibleName("Sort bots: Your order, this device only");
  // Switching to Your order starts from the gateway's order.
  await expect(listOrder(page)).resolves.toEqual([
    "Juniper",
    "Marlow",
    "Otto",
    "Pip",
    "Quartermaster of the Family Calendar and Errands",
  ]);
  await bot(page, "Pip").dragTo(bot(page, "Juniper"), { targetPosition: { x: 40, y: 6 } });
  await expect(listOrder(page)).resolves.toEqual([
    "Pip",
    "Juniper",
    "Marlow",
    "Otto",
    "Quartermaster of the Family Calendar and Errands",
  ]);
  // From the keyboard: Alt+Shift+Down moves the focused bot.
  await bot(page, "Juniper").focus();
  await page.keyboard.press("Alt+Shift+ArrowDown");
  await expect(listOrder(page)).resolves.toEqual([
    "Pip",
    "Marlow",
    "Juniper",
    "Otto",
    "Quartermaster of the Family Calendar and Errands",
  ]);
  await expect(bot(page, "Juniper")).toBeFocused();
  // And from the bot's menu.
  await menuItem(page, "Otto", "Move up");
  await page.reload();
  await expect(page.getByRole("button", { name: /^Sort bots/ })).toHaveAccessibleName(
    "Sort bots: Your order, this device only",
  );
  await expect(listOrder(page)).resolves.toEqual([
    "Pip",
    "Marlow",
    "Otto",
    "Juniper",
    "Quartermaster of the Family Calendar and Errands",
  ]);
});

test("F-013 F-027 F-266: after a menu action moves a bot, keyboard focus is on the bot where it now is", async ({
  page,
}) => {
  await openFixture(page, `scene=main&${OTTO_DISK}&sort=manual`, "light");
  await settle(page);
  const row = (id: string) => page.locator(`.bot-list .bot[data-bot="${id}"]`);
  const tile = (id: string) => page.locator(`.pinned-bots .bot[data-bot="${id}"]`);
  // Open the bot's menu from the keyboard and choose an item with Enter.
  const choose = async (target: ReturnType<Page["locator"]>, item: string) => {
    await target.focus();
    await page.keyboard.press("Shift+F10");
    await page.getByRole("menuitem", { name: item }).press("Enter");
    await expect(page.getByRole("menu")).toHaveCount(0);
  };
  const focusIsOnPage = () =>
    page.evaluate(
      () => document.activeElement !== null && document.activeElement !== document.body,
    );

  const before = await listOrder(page);
  await choose(row("marlow"), "Move down");
  expect((await listOrder(page)).indexOf("Marlow")).toBe(before.indexOf("Marlow") + 1);
  await expect(row("marlow")).toBeFocused();
  await choose(row("marlow"), "Move up");
  expect(await listOrder(page)).toEqual(before);
  await expect(row("marlow")).toBeFocused();

  await choose(row("otto"), "Pin");
  await expect(tile("otto")).toBeFocused();
  await choose(tile("otto"), "Unpin");
  await expect(row("otto")).toBeFocused();

  // Hidden: focus goes to the folded section's toggle; shown again, to the row.
  await choose(row("pip"), "Hide from sidebar");
  await expect(page.locator(".hidden-toggle")).toBeFocused();
  await page.keyboard.press("Enter");
  await choose(row("pip"), "Show in sidebar");
  await expect(row("pip")).toBeFocused();
  expect(await focusIsOnPage()).toBe(true);

  // The section is still open, so a bot hidden now keeps focus on its row there.
  await choose(row("marlow"), "Hide from sidebar");
  await expect(page.getByRole("list", { name: "Hidden bots" }).locator(".bot")).toBeFocused();
  // Opening a hidden bot from search with the section folded: focus goes to the toggle.
  await page.locator(".hidden-toggle").press("Enter");
  await expect(page.locator(".hidden-toggle")).toHaveAttribute("aria-expanded", "false");
  await page.keyboard.press("ControlOrMeta+Shift+F");
  await page.getByRole("textbox", { name: "Search bots" }).fill("marl");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page.locator(".hidden-toggle")).toBeFocused();
});

test("F-013 F-027 F-266: pins, hidden bots and the manual order belong to the gateway they were made on", async ({
  page,
}) => {
  await openFixture(page, `scene=main&${OTTO_DISK}&pins=otto&hidden=marlow`, "light");
  await settle(page);
  const pins = page.locator(".pinned-bots .bot");
  const hidden = page.locator(".hidden-list .bot, .hidden-toggle");
  await expect(pins).toHaveCount(1);
  await expect(page.locator(".hidden-toggle")).toBeVisible();
  // Another gateway, whose bots have the same ids.
  const switchTo = (gatewayId: string, gatewayUrl: string) =>
    page.evaluate(
      ([id, url]) =>
        (
          window as unknown as {
            clawtrateFixture: {
              setState: (change: (state: { connection: object }) => object) => void;
            };
          }
        ).clawtrateFixture.setState((state) => ({
          ...state,
          connection: { ...state.connection, gatewayId: id, gatewayUrl: url },
        })),
      [gatewayId, gatewayUrl],
    );
  const first = await page.evaluate(
    () =>
      (
        window as unknown as {
          clawtrateFixture: {
            getState: () => { connection: { gatewayId: string; gatewayUrl: string } };
          };
        }
      ).clawtrateFixture.getState().connection,
  );
  await switchTo(
    "0a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f9",
    "ws://127.0.0.1:28789",
  );
  await expect(pins).toHaveCount(0);
  await expect(hidden).toHaveCount(0);
  await expect(bot(page, "Marlow")).toBeVisible();
  // Pinning there keeps to that gateway.
  await menuItem(page, "Pip", "Pin");
  await expect(page.locator('.pinned-bots .bot[data-bot="pip"]')).toBeVisible();
  // Back on the first gateway: its own pin and hidden bot, and not the other's pin.
  await switchTo(first.gatewayId, first.gatewayUrl);
  await expect(pins).toHaveCount(1);
  await expect(page.locator('.pinned-bots .bot[data-bot="otto"]')).toBeVisible();
  await expect(page.locator(".hidden-toggle")).toBeVisible();
  // The same gateway at another address is still the same gateway.
  await switchTo(first.gatewayId, "ws://127.0.0.1:38789");
  await expect(page.locator('.pinned-bots .bot[data-bot="otto"]')).toBeVisible();
});

test("F-013 F-027 F-266: old saved state that names no gateway is ignored: the gateway opens with no pins, nothing hidden and the default order", async ({
  page,
}) => {
  const before = JSON.stringify({
    pinned: ["pip"],
    hidden: ["marlow"],
    sort: "manual",
    manual: ["quartermaster", "pip"],
  });
  await page.addInitScript((value) => localStorage.setItem("clawtrate.roster", value), before);
  await openFixture(page, `scene=main&${OTTO_DISK}`, "light");
  await settle(page);
  await expect(page.locator(".pinned-bots")).toHaveCount(0);
  await expect(page.locator(".hidden-toggle")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^Sort bots/ })).toHaveAccessibleName(
    /^Sort bots: Recent activity/,
  );
  await expect(listOrder(page)).resolves.toEqual([
    "Otto",
    "Juniper",
    "Marlow",
    "Pip",
    "Quartermaster of the Family Calendar and Errands",
  ]);
  // Nothing reads it and nothing deletes it.
  expect(await page.evaluate(() => localStorage.getItem("clawtrate.roster"))).toBe(before);
});

test("F-426: a bot row shows the most urgent state of its tasks; opening a done-with-failures task clears it", async ({
  page,
}) => {
  await openFixture(page, "scene=task-states&bot=pip", "light");
  await settle(page);
  // Juniper: one task waiting for you and one working shows waiting.
  const juniper = bot(page, "Juniper");
  await expect(juniper).toHaveAccessibleName(/^Juniper, waiting for you,/);
  await expect(juniper.locator(".presence")).toHaveAttribute("data-state", "waiting");
  await expect(juniper.locator(".presence > .glyph")).toHaveAttribute("data-state", "waiting");
  // Otto: one done with failures and one working shows done with failures, with its failure marker.
  const otto = bot(page, "Otto");
  await expect(otto).toHaveAccessibleName(/^Otto, done with failures,/);
  await expect(otto.locator(".presence > .glyph")).toHaveAttribute("data-state", "failed");
  // Marlow's only task is blocked; Pip's failed task outranks nothing waiting.
  await expect(bot(page, "Marlow").locator(".presence > .glyph")).toHaveAttribute(
    "data-state",
    "blocked",
  );
  await expect(bot(page, "Pip")).toHaveAccessibleName(/^Pip, a run failed,/);
  // Opening the done-with-failures task clears it, and Otto's row shows working.
  await otto.click();
  const tasks = page.getByRole("list", { name: "Otto's tasks" });
  const backup = tasks.getByTestId("task").filter({ hasText: "Weekly backup check" });
  await expect(backup).toHaveAttribute("data-state", "done-with-failures");
  await expect(backup.locator(".glyph")).toHaveAttribute("data-state", "failed");
  await backup.click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Weekly backup check");
  await expect(otto).toHaveAccessibleName(/^Otto, working,/);
  await expect(otto.locator(".presence")).toHaveAttribute("data-state", "working");
  await expect(backup).not.toHaveAttribute("data-state");
  // Leaving it keeps it cleared.
  await tasks.getByRole("button", { name: /^Show \d+ more$/ }).click();
  await tasks.getByText("Router firmware").click();
  await expect(otto).toHaveAccessibleName(/^Otto, working,/);
});

test("F-023: the shell gives the host the number of unread tasks for the dock badge", async ({
  page,
}) => {
  const badge = () =>
    page.evaluate(
      () =>
        (window as unknown as { clawtrateFixture: { badge: number | null } }).clawtrateFixture
          .badge,
    );
  await openFixture(page, `gateway=on&scene=main&${OTTO_DISK}`, "light");
  // Unread: Juniper's e-book apps, Otto's backup check and Pip's week.
  await expect.poll(badge).toBe(3);
  // Opening one reads it; it stays read after it is left.
  await page.getByRole("list", { name: "Otto's tasks" }).getByText("Weekly backup check").click();
  await expect.poll(badge).toBe(2);
  await page.locator(".show-all").click();
  await page.getByRole("list", { name: "Otto's tasks" }).getByText("Router firmware").click();
  await expect.poll(badge).toBe(2);
  // New activity in a read task makes it unread again.
  await page.evaluate(() => {
    const fixture = (
      window as unknown as {
        clawtrateFixture: {
          setState(
            f: (s: {
              tasksByBot: Record<
                string,
                Array<{ key: string; updatedAt: number; unread: boolean }>
              >;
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
          t.key === "agent:otto:backup-check"
            ? { ...t, unread: true, updatedAt: t.updatedAt + 60_000 }
            : t,
        ),
      },
    }));
  });
  await expect.poll(badge).toBe(3);
  // Disconnecting clears it.
  await page
    .getByRole("button", { name: /Open the gateway menu\.$/ })
    .last()
    .click();
  await page.getByRole("menuitem", { name: "Disconnect" }).click();
  await expect.poll(badge).toBe(0);
});

test("F-558: the sidebar, open conversation and open dialogs follow renamed, new and deleted bots", async ({
  page,
}) => {
  await openFixture(page, `scene=rail-write&${OTTO_DISK}`, "light");
  await expect(page.locator(".title-pill-name")).toHaveText("Otto");

  // A renamed bot updates in the sidebar and in its open conversation header.
  await page.evaluate(() => {
    const fixture = (
      window as unknown as {
        clawtrateFixture: {
          setState(
            f: (s: {
              bots: Array<{
                id: string;
                name: string;
                emoji: string | null;
                avatarUrl: string | null;
                theme: string | null;
                model: string | null;
                isDefault: boolean;
              }>;
            }) => unknown,
          ): void;
        };
      }
    ).clawtrateFixture;
    fixture.setState((state) => ({
      ...state,
      bots: state.bots.map((entry) =>
        entry.id === "otto" ? { ...entry, name: "Otto Prime" } : entry,
      ),
    }));
  });
  await expect(bot(page, "Otto Prime")).toBeVisible();
  await expect(page.locator(".title-pill-name")).toHaveText("Otto Prime");

  // A new bot appears in the sidebar.
  await page.evaluate(() => {
    const fixture = (
      window as unknown as {
        clawtrateFixture: {
          setState(
            f: (s: {
              bots: Array<{
                id: string;
                name: string;
                emoji: string | null;
                avatarUrl: string | null;
                theme: string | null;
                model: string | null;
                isDefault: boolean;
              }>;
            }) => unknown,
          ): void;
        };
      }
    ).clawtrateFixture;
    fixture.setState((state) => ({
      ...state,
      bots: [
        ...state.bots,
        {
          id: "nora",
          name: "Nora",
          emoji: null,
          avatarUrl: null,
          theme: null,
          model: null,
          isDefault: false,
        },
      ],
    }));
  });
  await expect(bot(page, "Nora")).toBeVisible();

  // Open a dialog for Otto Prime, then delete Otto from the gateway's bot list.
  await menuItem(page, "Otto Prime", "Move to");
  await page.getByRole("menuitem", { name: "New section…" }).click();
  await expect(page.getByTestId("rail-dialog")).toBeVisible();

  await page.evaluate(() => {
    const fixture = (
      window as unknown as {
        clawtrateFixture: {
          setState(
            f: (s: { bots: Array<{ id: string }>; tasksByBot: Record<string, unknown> }) => unknown,
          ): void;
        };
      }
    ).clawtrateFixture;
    fixture.setState((state) => {
      const { otto: _gone, ...restTasks } = state.tasksByBot;
      return {
        ...state,
        bots: state.bots.filter((entry) => entry.id !== "otto"),
        tasksByBot: restTasks,
      };
    });
  });

  // The deleted bot leaves the sidebar and its open dialog closes. The conversation says that it
  // went, and shows another bot only once the person opens one (#7283).
  await expect(bot(page, "Otto Prime")).toHaveCount(0);
  await expect(page.getByTestId("rail-dialog")).toHaveCount(0);
  const deleted = page.getByTestId("deleted-chat");
  await expect(deleted.getByRole("status")).toHaveText(
    "Otto Prime was deleted on another device, and this chat with it.",
  );
  await expect(page.locator(".title-pill-name")).toHaveCount(0);
  await bot(page, "Juniper").click();
  await expect(page.locator(".title-pill-name")).toHaveText("Juniper");
  await expect(deleted).toHaveCount(0);

  // When every bot is gone, the conversation says so of the open one and offers to set up the first
  // one again.
  await page.evaluate(() => {
    const fixture = (
      window as unknown as {
        clawtrateFixture: {
          setState(f: (s: Record<string, unknown>) => unknown): void;
        };
      }
    ).clawtrateFixture;
    fixture.setState((state) => ({ ...state, bots: [], tasksByBot: {} }));
  });
  await expect(page.getByText("Set up your first bot")).toBeVisible();
  await expect(page.getByRole("region", { name: "Conversation" })).toContainText("Juniper");
  await expect(deleted).toHaveCount(0);
});
