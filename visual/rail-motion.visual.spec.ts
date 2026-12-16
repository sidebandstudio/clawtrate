// The bot list's motion: a dragged row lifts, the others make room as it passes and
// it settles into its place on the drop; a move by key glides the same; "All N bots" fades in the
// rows it brings, the rows on screen staying, and brings the open bot's tasks back as it closes. Only transform and opacity ever move, nothing is left mid-way when a
// motion is interrupted, and under reduced motion nothing moves at all. With 100 bots, opening,
// scrolling, filtering and dragging do no more than what is in view, and render nothing again.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { contextFor, openFixture, OTTO_DISK, SIZES } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;

const bot = (page: Page, name: string) =>
  page.getByTestId("bot-list").getByRole("button", { name: new RegExp(`^${name}\\b`) });
const item = (page: Page, name: string) =>
  page
    .locator(".bot-group, .pin-grid > li")
    .filter({ has: page.getByRole("button", { name: new RegExp(`^${name}\\b`) }) });
const listOrder = (page: Page) =>
  page.locator(".rail-roster > .bot-group > .bot .bot-name").allTextContents();
const LIST = [
  "Otto",
  "Juniper",
  "Marlow",
  "Pip",
  "Quartermaster of the Family Calendar and Errands",
];

type Seen = {
  /** Every property an animation or transition in the rail moved. */
  properties: string[];
  /** The rail's own animations by name, with their timing. */
  played: { id: string; duration: number; delay: number; easing: string }[];
  /** The transitions the rows ran, by property, with their timing. */
  transitions: { property: string; duration: number; easing: string }[];
  /** How many animations ran at once at most. */
  most: number;
};

/** Watch every animation and transition in the rail, each frame, until `seen` is read. */
async function watchMotion(page: Page): Promise<void> {
  await page.evaluate(() => {
    const seen = {
      properties: new Set<string>(),
      played: new Map(),
      transitions: new Map(),
      most: 0,
    };
    (window as unknown as { motionSeen: typeof seen }).motionSeen = seen;
    const look = () => {
      const running = document.getAnimations().filter((animation) => {
        // The rows' own motion, not what a bot's picture does while it works.
        const effect = animation.effect as KeyframeEffect | null;
        const target = effect?.target;
        if (!(target instanceof Element)) return false;
        if (target.matches("[data-drag-item], .bot-group, .rail-tasks"))
          return effect!.pseudoElement === null || effect!.pseudoElement === "::after";
        return effect!.pseudoElement === null && target.matches("[data-drag-item] .presence");
      });
      seen.most = Math.max(seen.most, running.length);
      for (const animation of running) {
        const effect = animation.effect as KeyframeEffect;
        const timing = effect.getComputedTiming();
        if (animation instanceof CSSTransition) {
          seen.properties.add(animation.transitionProperty);
          seen.transitions.set(animation.transitionProperty, {
            property: animation.transitionProperty,
            duration: Number(timing.duration),
            easing: String(effect.getTiming().easing),
          });
          continue;
        }
        for (const frame of effect.getKeyframes())
          for (const key of Object.keys(frame))
            if (!["offset", "computedOffset", "easing", "composite"].includes(key))
              seen.properties.add(key);
        const id = animation instanceof CSSAnimation ? animation.animationName : animation.id;
        seen.played.set(`${id}:${seen.played.size}`, {
          id,
          duration: Number(timing.duration),
          delay: Number(timing.delay),
          easing: String(effect.getTiming().easing),
        });
      }
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  });
}

async function seenMotion(page: Page): Promise<Seen> {
  return page.evaluate(() => {
    const seen = (
      window as unknown as {
        motionSeen: {
          properties: Set<string>;
          played: Map<string, Seen["played"][number]>;
          transitions: Map<string, Seen["transitions"][number]>;
          most: number;
        };
      }
    ).motionSeen;
    const unique = new Map<string, Seen["played"][number]>();
    for (const each of seen.played.values())
      unique.set(`${each.id}|${each.duration}|${each.delay}|${each.easing}`, each);
    return {
      properties: [...seen.properties].sort(),
      played: [...unique.values()],
      transitions: [...seen.transitions.values()],
      most: seen.most,
    };
  }) as Promise<Seen>;
}

/** Nothing in the rail is moving, and no row stands away from its place. */
async function allStill(page: Page): Promise<void> {
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          document
            .getAnimations()
            .filter((animation) => {
              // The rows' own motion, not what a bot's picture does while it works.
              const effect = animation.effect as KeyframeEffect | null;
              const target = effect?.target;
              if (!(target instanceof Element)) return false;
              if (target.matches("[data-drag-item], .bot-group, .rail-tasks"))
                return effect!.pseudoElement === null || effect!.pseudoElement === "::after";
              return effect!.pseudoElement === null && target.matches("[data-drag-item] .presence");
            })
            .filter((animation) => ["running", "paused"].includes(animation.playState)).length,
      ),
    )
    .toBe(0);
  const standing = await page
    .locator("[data-drag-item], .rail-tasks")
    .evaluateAll(
      (rows) =>
        rows.filter(
          (row) =>
            (row as HTMLElement).style.transform ||
            getComputedStyle(row).transform !== "none" ||
            getComputedStyle(row).opacity !== "1",
        ).length,
    );
  expect(standing).toBe(0);
  await expect(page.locator("[data-dragged], [data-sorting]")).toHaveCount(0);
}

/** The rows' tops, one row apart: none stuck between two places. */
async function evenlyPlaced(page: Page): Promise<void> {
  const tops = await page
    .locator(".rail-roster > .bot-group")
    .evaluateAll((rows) => rows.map((row) => Math.round(row.getBoundingClientRect().top)));
  const steps = new Set(tops.slice(1).map((top, index) => top - tops[index]!));
  expect(steps.size).toBe(1);
}

async function press(page: Page, row: Locator) {
  // Brought into the list's view first: how many rows the short list shows depends on the window.
  await row.scrollIntoViewIfNeeded();
  const box = (await row.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  return box;
}

/** How many rows stand away from their places while a row is in hand, the row in hand included. */
const standingAside = (page: Page) => page.locator("[data-drag-item][style*='translate']").count();

/** A point at the top of the list's view: a row held there lands first, however the list scrolls. */
const listTop = async (page: Page) => (await page.locator(".rail-roster").boundingBox())!.y + 2;
/** The list scrolled back to its top while a row is held at it: a short window scrolls it there. */
const scrolledToTop = () => (page: Page) =>
  expect.poll(() => page.locator(".rail-roster").evaluate((list) => list.scrollTop)).toBe(0);

const ONLY_TRANSFORM_AND_OPACITY = (properties: string[]) =>
  expect(properties.every((property) => property === "transform" || property === "opacity")).toBe(
    true,
  );

/**
 * Every new animation of the rail held where it starts, as it is made, until `letGo`: a glide (or
 * an easing) is read where it starts, however slow the runner is. `made` lists the glides that
 * move a row (a still hold, of no length, is not one).
 */
async function holdAtStart(page: Page): Promise<void> {
  await page.evaluate(() => {
    const animate = Element.prototype.animate;
    const made: { id: string; bot: string | undefined }[] = [];
    Element.prototype.animate = function (frames, options) {
      const animation = animate.call(this, frames, options);
      const duration = Number(animation.effect!.getComputedTiming().duration);
      if (["rail-row-move", "rail-reveal"].includes(animation.id) && duration > 0) {
        animation.pause();
        animation.currentTime = 0;
        made.push({ id: animation.id, bot: (this as HTMLElement).dataset.dragId });
      }
      return animation;
    };
    Object.assign(window, {
      made,
      letGo: () => {
        Element.prototype.animate = animate;
        for (const each of document.getAnimations())
          if (["rail-row-move", "rail-reveal"].includes(each.id)) each.finish();
      },
    });
  });
}
const glidesMade = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { made: { id: string; bot?: string }[] }).made
      .filter((each) => each.id === "rail-row-move")
      .map((each) => each.bot),
  );
const letGo = (page: Page) =>
  page.evaluate(() => (window as unknown as { letGo: () => void }).letGo());
/** Two frames drawn: a glide waiting on the next frame has had it. */
const twoFrames = (page: Page) =>
  page.evaluate(async () => {
    for (const _ of [1, 2]) await new Promise((done) => requestAnimationFrame(done));
  });

/**
 * The gateway's answers to a change of the bots' order held until `orderWrites(page, "answer")` or
 * `orderWrites(page, "refuse")`: the order the gateway keeps is drawn only once it answers.
 */
async function holdOrderWrites(page: Page): Promise<void> {
  await page.evaluate(() => {
    type Bridge = { invoke(command: { type: string }): Promise<unknown> };
    const fixture = (window as unknown as { clawtrateFixture: Bridge }).clawtrateFixture;
    const invoke = fixture.invoke.bind(fixture);
    const waiting: { answer: () => void; refuse: () => void }[] = [];
    fixture.invoke = (command) =>
      command.type === "changeSidebar"
        ? new Promise((resolve, reject) =>
            waiting.push({
              answer: () => void invoke(command).then(resolve, reject),
              refuse: () => reject(new Error("The gateway refused the change.")),
            }),
          )
        : invoke(command);
    Object.assign(window, {
      orderWrites: {
        count: () => waiting.length,
        answer: () => waiting.splice(0).forEach((each) => each.answer()),
        refuse: () => waiting.splice(0).forEach((each) => each.refuse()),
      },
    });
  });
}
const orderWrites = (page: Page, what: "count" | "answer" | "refuse") =>
  page.evaluate(
    (what) =>
      (
        window as unknown as {
          orderWrites: Record<"count" | "answer" | "refuse", () => number | undefined>;
        }
      ).orderWrites[what](),
    what,
  );
/** Where each row of the list is drawn, by name, top first: what a person sees, whatever the order. */
const drawnPlaces = (page: Page) =>
  page.locator(".rail-roster > .bot-group").evaluateAll((rows) =>
    Object.fromEntries(
      rows
        .map((row) => ({
          name: row.querySelector(".bot .bot-name")?.textContent ?? "",
          top: Math.round(row.getBoundingClientRect().top),
        }))
        .sort((a, b) => a.top - b.top)
        .map((each) => [each.name, each.top]),
    ),
  );

test.describe("the bot list's motion", () => {
  test.use(contextFor(WIDE, "dark"));

  test("F-624: a dragged row lifts and the others glide aside on transform alone, 240 ms on the design's curve; the drop settles every row into its place with the settle curve, under 360 ms", async ({
    page,
  }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}`);
    await watchMotion(page);
    const from = await press(page, bot(page, "Pip"));
    const juniper = (await bot(page, "Juniper").boundingBox())!;
    // Carried over the open bot's tasks and back: no task's tip opens under the row in hand.
    const task = (await page.getByTestId("task").first().boundingBox())!;
    await page.mouse.move(from.x + from.width / 2, task.y + task.height / 2, { steps: 8 });
    await page.mouse.move(from.x + from.width / 2, task.y + task.height * 2.5, { steps: 8 });
    await expect(page.getByTestId("rail-tooltip")).toHaveCount(0);
    // Below the list it scrolled, where the window is short: held at its top, it scrolls back.
    await page.mouse.move(from.x + from.width / 2, await listTop(page), { steps: 8 });
    await scrolledToTop()(page);
    await page.mouse.move(from.x + from.width / 2, juniper.y + 6, { steps: 12 });
    await expect(page.getByTestId("rail-tooltip")).toHaveCount(0);
    // The others move on a transition of transform alone; the row in hand follows the pointer.
    await expect(item(page, "Juniper")).toHaveCSS("transition-property", "transform");
    await expect(item(page, "Juniper")).toHaveCSS("transition-duration", "0.24s");
    await expect(item(page, "Juniper")).toHaveCSS(
      "transition-timing-function",
      "cubic-bezier(0.18, 0.88, 0.24, 1.045)",
    );
    await expect(item(page, "Pip")).toHaveCSS("transition-duration", "0s");
    await expect(item(page, "Pip")).toHaveAttribute("data-dragged", "");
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
    await allStill(page);
    await evenlyPlaced(page);
    const seen = await seenMotion(page);
    ONLY_TRANSFORM_AND_OPACITY(seen.properties);
    const settles = seen.played.filter((each) => each.id === "rail-row-move");
    expect(settles.length).toBeGreaterThan(0);
    for (const each of settles) {
      expect(each.easing).toBe("cubic-bezier(0.18, 0.91, 0.23, 1.04)");
      expect(each.duration).toBeGreaterThanOrEqual(205);
      expect(each.duration).toBeLessThanOrEqual(360);
    }
    // The lift: the shadow under the row in hand comes up on opacity.
    expect(seen.played.some((each) => each.id === "row-lift" && each.duration === 150)).toBe(true);
  });

  test("F-624: a drag interrupted leaves nothing mid-way: a drag reversed puts everything back; a second drag during the settle lands both moves; Escape and a drop outside the rail put it back", async ({
    page,
  }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}`);
    await watchMotion(page);
    // Down past two rows and back to where it began: no move, every row in its place.
    const start = await press(page, bot(page, "Juniper"));
    const x = start.x + start.width / 2;
    const y = start.y + start.height / 2;
    await page.mouse.move(x, y + start.height * 2.2, { steps: 10 });
    await expect.poll(() => standingAside(page)).toBeGreaterThan(1);
    await page.mouse.move(x, y, { steps: 10 });
    await page.mouse.up();
    await allStill(page);
    await evenlyPlaced(page);
    await expect.poll(() => listOrder(page)).toEqual(LIST);
    // A drag that ends where it began changes neither the order nor the sort.
    await expect(page.getByRole("button", { name: /^Sort bots/ })).toHaveAccessibleName(
      "Sort bots: Recent activity",
    );

    // A drop, and another drag while the first is halfway settled: held there, so it is mid-way.
    await press(page, bot(page, "Pip"));
    await page.mouse.move(x, await listTop(page), { steps: 6 });
    // Each glide is held at its halfway point as it starts, however slow the machine is.
    await page.evaluate(() => {
      const animate = Element.prototype.animate;
      Element.prototype.animate = function (frames, options) {
        const glide = animate.call(this, frames, options);
        if (glide.id === "rail-row-move") {
          glide.pause();
          glide.currentTime = Number(glide.effect!.getComputedTiming().duration) / 2;
        }
        return glide;
      };
      (window as unknown as { animateAgain: () => void }).animateAgain = () =>
        (Element.prototype.animate = animate);
    });
    await page.mouse.up();
    const halfway = await page.evaluate(() => {
      (window as unknown as { animateAgain: () => void }).animateAgain();
      const glides = document.getAnimations().filter((each) => each.id === "rail-row-move");
      return {
        glides: glides.length,
        held: glides.filter((each) => each.playState === "paused").length,
        dropped: glides.some(
          (each) =>
            ((each.effect as KeyframeEffect).target as HTMLElement).dataset.dragId === "pip",
        ),
      };
    });
    // The dropped row settles from where it was let go, and every glide is held mid-way: none
    // has finished. How many others glide depends on how long the row was held: one that had
    // finished stepping aside is already in its place.
    expect((await listOrder(page))[0]).toBe("Pip");
    expect(halfway.dropped).toBe(true);
    expect(halfway.held).toBe(halfway.glides);
    await press(page, bot(page, "Quartermaster"));
    await page.mouse.move(x, await listTop(page), { steps: 6 });
    await scrolledToTop()(page);
    await page.mouse.up();
    await allStill(page);
    await evenlyPlaced(page);
    await expect
      .poll(() => listOrder(page))
      .toEqual([
        "Quartermaster of the Family Calendar and Errands",
        "Pip",
        "Otto",
        "Juniper",
        "Marlow",
      ]);

    // Escape mid-drag: back where it was.
    const now = await listOrder(page);
    expect(now[3]).toBe("Juniper");
    await press(page, bot(page, "Juniper"));
    await page.mouse.move(x, await listTop(page), { steps: 6 });
    await page.keyboard.press("Escape");
    await page.mouse.up();
    await allStill(page);
    await evenlyPlaced(page);
    expect(await listOrder(page)).toEqual(now);

    // Taken outside the rail, the others close up again, and the drop there moves nothing.
    await press(page, bot(page, "Juniper"));
    const top = await listTop(page);
    await page.mouse.move(x, top, { steps: 6 });
    await expect.poll(() => standingAside(page)).toBeGreaterThan(1);
    await page.mouse.move(700, top, { steps: 6 });
    // Only the row in hand stands away from its place.
    await expect.poll(() => standingAside(page)).toBe(1);
    await page.mouse.up();
    await allStill(page);
    await evenlyPlaced(page);
    expect(await listOrder(page)).toEqual(now);
    ONLY_TRANSFORM_AND_OPACITY((await seenMotion(page)).properties);
  });

  test("F-624: a move by key glides the rows to their places, and keys pressed again mid-glide land every move", async ({
    page,
  }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}`);
    await watchMotion(page);
    await bot(page, "Juniper").focus();
    await page.keyboard.press("Alt+Shift+ArrowDown");
    await page.keyboard.press("Alt+Shift+ArrowDown");
    // A move by key opens no task's tip.
    await expect(page.getByTestId("rail-tooltip")).toHaveCount(0);
    await expect
      .poll(() => listOrder(page))
      .toEqual([
        "Otto",
        "Marlow",
        "Pip",
        "Juniper",
        "Quartermaster of the Family Calendar and Errands",
      ]);
    await allStill(page);
    await evenlyPlaced(page);
    const seen = await seenMotion(page);
    ONLY_TRANSFORM_AND_OPACITY(seen.properties);
    expect(seen.played.some((each) => each.id === "rail-row-move")).toBe(true);
    await expect(bot(page, "Juniper")).toBeFocused();
  });

  test("F-624: on the gateway's order, a drop and a move by key glide once the gateway answers: the rows wait where they are drawn, and a refused move glides back", async ({
    page,
  }) => {
    await openFixture(page, `scene=rail-write&${OTTO_DISK}`);
    await holdOrderWrites(page);
    await holdAtStart(page);
    const before = await listOrder(page);
    const third = before[2]!;
    const thirdId = await item(page, third).getAttribute("data-drag-id");
    // Dropped over the first place. The list turns to the person's own order at once, but until
    // the gateway answers nothing glides and every row stays where it was drawn.
    const from = await press(page, bot(page, third));
    const top = (await bot(page, before[0]!).boundingBox())!;
    await page.mouse.move(from.x + from.width / 2, top.y + 4, { steps: 8 });
    await expect.poll(() => standingAside(page)).toBeGreaterThan(1);
    await page.mouse.up();
    const dropped = await drawnPlaces(page);
    expect(Object.keys(dropped)[0]).toBe(third);
    expect(await orderWrites(page, "count")).toBe(1);
    await twoFrames(page);
    expect(await glidesMade(page)).toEqual([]);
    expect(await drawnPlaces(page)).toEqual(dropped);
    // Answered: the new order is drawn, and the rows glide to their places from there.
    await orderWrites(page, "answer");
    await expect.poll(() => listOrder(page)).toEqual(Object.keys(dropped));
    await expect.poll(() => glidesMade(page)).toContain(thirdId);
    expect(await drawnPlaces(page)).toEqual(dropped);
    await letGo(page);
    await allStill(page);
    await evenlyPlaced(page);

    // By key: no glide until the answer, then the rows glide to their new places.
    await holdAtStart(page);
    const dropOrder = await listOrder(page);
    const moving = dropOrder[1]!;
    await bot(page, moving).focus();
    const keyed = await drawnPlaces(page);
    await page.keyboard.press("Alt+Shift+ArrowDown");
    await expect.poll(() => orderWrites(page, "count")).toBe(1);
    await twoFrames(page);
    expect(await glidesMade(page)).toEqual([]);
    expect(await listOrder(page)).toEqual(dropOrder);
    await orderWrites(page, "answer");
    await expect.poll(() => listOrder(page)).not.toEqual(dropOrder);
    expect((await listOrder(page))[2]).toBe(moving);
    await expect.poll(async () => (await glidesMade(page)).length).toBeGreaterThan(1);
    expect(await drawnPlaces(page)).toEqual(keyed);
    await letGo(page);
    await allStill(page);
    await evenlyPlaced(page);
    await expect(bot(page, moving)).toBeFocused();

    // Refused: the order stays, and the row glides back from where it was let go.
    await holdAtStart(page);
    const now = await listOrder(page);
    const last = now.at(-1)!;
    const lifted = await press(page, bot(page, last));
    const head = (await bot(page, now[0]!).boundingBox())!;
    await page.mouse.move(lifted.x + lifted.width / 2, head.y + 4, { steps: 8 });
    await expect.poll(() => standingAside(page)).toBeGreaterThan(1);
    await page.mouse.up();
    const letOff = await drawnPlaces(page);
    await twoFrames(page);
    expect(await glidesMade(page)).toEqual([]);
    expect(await drawnPlaces(page)).toEqual(letOff);
    await orderWrites(page, "refuse");
    await expect
      .poll(() => glidesMade(page))
      .toContain(await item(page, last).getAttribute("data-drag-id"));
    expect(await listOrder(page)).toEqual(now);
    expect(await drawnPlaces(page)).toEqual(letOff);
    await letGo(page);
    await allStill(page);
    await evenlyPlaced(page);
    expect(await listOrder(page)).toEqual(now);
  });

  test("F-766: All bots fades in the rows it brings on opening, together, and the open bot's tasks back on closing, on the design's timing; pressed again mid-way, it ends shown and still", async ({
    page,
  }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}`);
    await crowd(page, 16);
    await watchMotion(page);
    await page.getByRole("button", { name: "Show all 16 bots" }).click();
    await expect(page.getByRole("searchbox", { name: "Filter bots" })).toBeVisible();
    await allStill(page);
    await page.getByRole("button", { name: "Back to tasks" }).click();
    await expect(page.locator(".rail-tasks")).toBeVisible();
    await allStill(page);
    const seen = await seenMotion(page);
    ONLY_TRANSFORM_AND_OPACITY(seen.properties);
    const reveals = seen.played.filter((each) => each.id === "rail-reveal");
    // The rows: 205 ms on their curve, several at once, as one; the tasks: 240 ms.
    expect(seen.most).toBeGreaterThan(3);
    expect(reveals.some((each) => each.duration === 205)).toBe(true);
    for (const each of reveals.filter((one) => one.duration === 205))
      expect(each.easing).toBe("cubic-bezier(0.19, 0.84, 0.22, 1)");
    expect([...new Set(reveals.map((each) => each.delay))]).toEqual([0]);
    expect(
      reveals.some(
        (each) => each.duration === 240 && each.easing === "cubic-bezier(0.18, 0.83, 0.2, 1)",
      ),
    ).toBe(true);

    // Closed again while it opens, held halfway: it ends closed, every row whole, nothing moving.
    // Each easing is held as it is made, however slow the runner is.
    await page.evaluate(() => {
      const animate = Element.prototype.animate;
      Element.prototype.animate = function (frames, options) {
        const reveal = animate.call(this, frames, options);
        if (reveal.id === "rail-reveal") {
          reveal.pause();
          reveal.currentTime = 100;
        }
        return reveal;
      };
      (window as unknown as { animateAgain: () => void }).animateAgain = () =>
        (Element.prototype.animate = animate);
    });
    await page.getByRole("button", { name: "Show all 16 bots" }).click();
    const easing = await page.evaluate(() => {
      (window as unknown as { animateAgain: () => void }).animateAgain();
      return document
        .getAnimations()
        .filter((each) => each.id === "rail-reveal" && each.playState === "paused").length;
    });
    expect(easing).toBeGreaterThan(3);
    await page.getByRole("button", { name: "Back to tasks" }).click();
    await allStill(page);
    await expect(page.locator(".rail-tasks")).toBeVisible();
    await page.getByRole("button", { name: "Show all 16 bots" }).click();
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Show all 16 bots" }).click();
    await allStill(page);
    await expect(page.getByRole("searchbox", { name: "Filter bots" })).toBeVisible();
  });

  test("F-766: All bots closed while rows are still arriving: they were all past the list's end, they go with it, and the rows on screen never moved", async ({
    page,
  }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}`);
    await crowd(page, 16);
    const end = await page
      .locator(".rail-roster")
      .evaluate((list) => list.getBoundingClientRect().bottom);
    await holdAtStart(page);
    await page.getByRole("button", { name: "Show all 16 bots" }).click();
    // Held as they start: the rows coming in are past where the list ended, drawn faint and not
    // moved; the rows that were on screen are as they were.
    const arriving = await page.locator(".rail-roster > .bot-group").evaluateAll((rows) =>
      rows
        .filter((row) => row.getAnimations().some((each) => each.id === "rail-reveal"))
        .map((row) => {
          const style = getComputedStyle(row);
          return {
            id: (row as HTMLElement).dataset.dragId,
            top: row.getBoundingClientRect().top,
            opacity: Number(style.opacity),
            transform: style.transform,
          };
        }),
    );
    expect(arriving.length).toBeGreaterThan(0);
    for (const row of arriving) {
      expect(row.top).toBeGreaterThanOrEqual(end - 0.5);
      expect(row.opacity).toBeLessThan(0.5);
      expect(row.transform).toBe("none");
    }
    await page.getByRole("button", { name: "Back to tasks" }).click();
    await expect(page.locator(".rail-tasks")).toBeVisible();
    // Closed: none of them is in the list's view, and every row in it is whole and still.
    const after = await page.locator(".rail-roster > .bot-group").evaluateAll((rows) => {
      const view = document.querySelector(".rail-roster")!.getBoundingClientRect();
      return rows
        .filter((row) => {
          const at = row.getBoundingClientRect();
          return at.bottom > view.top && at.top < view.bottom;
        })
        .map((row) => {
          const style = getComputedStyle(row);
          return [(row as HTMLElement).dataset.dragId, style.opacity, style.transform];
        });
    });
    for (const [id, opacity, transform] of after) {
      expect(arriving.map((row) => row.id)).not.toContain(id);
      expect([opacity, transform]).toEqual(["1", "none"]);
    }
    await letGo(page);
    await allStill(page);
    await evenlyPlaced(page);
  });

  test("F-624: a row lifted while it is still arriving ends its arrival and follows the pointer at once", async ({
    page,
  }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}`);
    await crowd(page, 16);
    await holdAtStart(page);
    await page.getByRole("button", { name: "Show all 16 bots" }).click();
    // A row in view still coming in, drawn faint.
    const id = await page.locator(".rail-roster > .bot-group").evaluateAll((rows) => {
      const view = document.querySelector(".rail-roster")!.getBoundingClientRect();
      return rows
        .filter((row) => {
          const at = row.getBoundingClientRect();
          return at.top > view.top && at.bottom < view.bottom;
        })
        .find((row) => row.getAnimations().some((each) => each.id === "rail-reveal"))?.dataset
        .dragId;
    });
    expect(id).toBeTruthy();
    const row = page.locator(`.bot-group[data-drag-id="${id}"]`);
    const box = (await row.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + 12, { steps: 4 });
    await expect(row).toHaveAttribute("data-dragged", "");
    // In hand: no row of the list is still arriving, and the row is drawn whole where the
    // pointer took it.
    await expect
      .poll(() =>
        page
          .locator(".rail-roster > .bot-group")
          .evaluateAll(
            (rows) =>
              rows.filter((each) => each.getAnimations().some((one) => one.id === "rail-reveal"))
                .length,
          ),
      )
      .toBe(0);
    await expect(row).toHaveCSS("opacity", "1");
    await expect
      .poll(async () => Math.round((await row.boundingBox())!.y - box.y))
      .toBeGreaterThanOrEqual(12);
    await page.mouse.up();
    await letGo(page);
    await allStill(page);
    await evenlyPlaced(page);
  });

  test("F-624: a move by key while a row is held puts the drag back: the drop moves nothing more", async ({
    page,
  }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}`);
    // Juniper held over Pip's place; meanwhile Marlow moves down by key.
    await press(page, bot(page, "Juniper"));
    const pip = (await bot(page, "Pip").boundingBox())!;
    await page.mouse.move(pip.x + pip.width / 2, pip.y + pip.height / 2, { steps: 8 });
    await expect.poll(() => standingAside(page)).toBeGreaterThan(1);
    await bot(page, "Marlow").focus();
    await page.keyboard.press("Alt+Shift+ArrowDown");
    const moved = [
      "Otto",
      "Juniper",
      "Pip",
      "Marlow",
      "Quartermaster of the Family Calendar and Errands",
    ];
    await expect.poll(() => listOrder(page)).toEqual(moved);
    await page.mouse.up();
    await allStill(page);
    await evenlyPlaced(page);
    expect(await listOrder(page)).toEqual(moved);
  });

  test("F-624: a drag whose row the filter takes away before the next frame drops nothing", async ({
    page,
  }) => {
    // A short window, where the five bots don't all fit.
    await page.setViewportSize({ width: 1440, height: 640 });
    await openFixture(page, `scene=main&${OTTO_DISK}`);
    await page.getByRole("button", { name: /^Show all \d+ bots$/ }).click();
    await press(page, bot(page, "Pip"));
    const juniper = (await bot(page, "Juniper").boundingBox())!;
    await page.mouse.move(juniper.x + juniper.width / 2, juniper.y + 6, { steps: 8 });
    await expect.poll(() => standingAside(page)).toBeGreaterThan(1);
    // In one task: the filter leaves Pip out, and the pointer moves and lets go before a frame.
    await page.evaluate(async (y) => {
      const field = document.querySelector<HTMLInputElement>('input[aria-label="Filter bots"]')!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, "mar");
      field.dispatchEvent(new Event("input", { bubbles: true }));
      await Promise.resolve();
      const at = { pointerId: 1, pointerType: "mouse", isPrimary: true, clientX: 100, clientY: y };
      window.dispatchEvent(new PointerEvent("pointermove", { ...at, buttons: 1 }));
      window.dispatchEvent(new PointerEvent("pointerup", { ...at, buttons: 0 }));
    }, juniper.y + 6);
    await page.mouse.up();
    await page.getByRole("searchbox", { name: "Filter bots" }).fill("");
    await allStill(page);
    expect(await listOrder(page)).toEqual(LIST);
    await expect(page.getByRole("button", { name: /^Sort bots/ })).toHaveAccessibleName(
      "Sort bots: Recent activity",
    );
  });

  test.describe("F-624 F-766: under reduced motion", () => {
    test.use({ reducedMotion: "reduce" });

    test("under reduced motion nothing moves: the others stand aside at once, the drop and a key's move land at once, All bots opens and closes at once", async ({
      page,
    }) => {
      await openFixture(page, `scene=main&${OTTO_DISK}`);
      await watchMotion(page);
      const from = await press(page, bot(page, "Pip"));
      const juniper = (await bot(page, "Juniper").boundingBox())!;
      await page.mouse.move(from.x + from.width / 2, juniper.y + 6, { steps: 6 });
      await expect(item(page, "Juniper")).toHaveCSS("transition-duration", "0s");
      await expect.poll(() => standingAside(page)).toBeGreaterThan(1);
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
      await bot(page, "Otto").focus();
      await page.keyboard.press("Alt+Shift+ArrowDown");
      await expect
        .poll(() => listOrder(page))
        .toEqual([
          "Pip",
          "Otto",
          "Juniper",
          "Marlow",
          "Quartermaster of the Family Calendar and Errands",
        ]);
      await crowd(page, 16);
      await page.getByRole("button", { name: "Show all 16 bots" }).click();
      await page.getByRole("button", { name: "Back to tasks" }).click();
      await expect(page.locator(".rail-tasks")).toBeVisible();
      await allStill(page);
      await evenlyPlaced(page);
      const seen = await seenMotion(page);
      expect(seen.most).toBe(0);
      expect(seen.properties).toEqual([]);
    });
  });

  test.describe("F-624 F-766: with the system's motion on", () => {
    test.use({ reducedMotion: "no-preference" });

    test("the app's own Reduce motion setting holds it as still", async ({ page }) => {
      await openFixture(page, `scene=main&${OTTO_DISK}&motion=reduce`);
      // The system asks for nothing; the app's own setting is applied before anything moves.
      expect(
        await page.evaluate(() => ({
          system: matchMedia("(prefers-reduced-motion: reduce)").matches,
          app: document.documentElement.dataset.motion,
        })),
      ).toEqual({ system: false, app: "reduce" });
      await watchMotion(page);
      await bot(page, "Otto").focus();
      await page.keyboard.press("Alt+Shift+ArrowDown");
      await expect.poll(() => listOrder(page)).not.toEqual(LIST);
      await crowd(page, 16);
      await page.getByRole("button", { name: "Show all 16 bots" }).click();
      await page.getByRole("button", { name: "Back to tasks" }).click();
      await allStill(page);
      expect((await seenMotion(page)).most).toBe(0);
    });
  });
});

/**
 * Bring the list to `total` bots, each made from one of the scene's own; how long, in ms, from the
 * new bots to the second frame drawn with them.
 */
async function crowd(page: Page, total: number): Promise<number> {
  // The bots listed now: the gateway's own `main` is not in the list.
  const shown = await page.evaluate(
    () =>
      (
        window as unknown as { clawtrateFixture: { getState(): { bots: { id: string }[] } } }
      ).clawtrateFixture
        .getState()
        .bots.filter((each) => each.id !== "main").length,
  );
  const drawn = await page.evaluate(async (count) => {
    const fixture = (
      window as unknown as {
        clawtrateFixture: {
          setState(change: (state: { bots: { id: string }[] }) => unknown): void;
        };
      }
    ).clawtrateFixture;
    const start = performance.now();
    const roles = ["Code", "Travel", "Writing", "Research", "Calendar", "News", "Music", "Food"];
    fixture.setState((state) => {
      const like = state.bots.find((each) => each.id === "otto")!;
      const extra = Array.from({ length: count }, (_, index) => {
        return {
          ...like,
          id: `crowd-${index + 1}`,
          name: `Helper ${String(index + 1).padStart(3, "0")}`,
          theme: roles[index % roles.length],
          isDefault: false,
        };
      });
      return { ...state, bots: [...state.bots, ...extra] };
    });
    for (const _ of [1, 2]) await new Promise((done) => requestAnimationFrame(done));
    return performance.now() - start;
  }, total - shown);
  await expect(page.getByRole("button", { name: `Show all ${total} bots` })).toBeVisible();
  return drawn;
}

test.describe("a hundred bots", () => {
  test.use(contextFor(WIDE, "dark"));

  test("F-766: with 100 bots, opening and closing ease only the rows in view, scrolling and dragging render no row again, filtering keeps the rows it shows, and only pictures in view move", async ({
    page,
  }) => {
    // The page's own clock: frames are measured as the browser draws them.
    await page.goto(`/?scene=main&${OTTO_DISK}&theme=dark`);
    await page.locator(".app").waitFor();
    const draw = await crowd(page, 100);
    const measured = await page.evaluate(async () => {
      const frame = () => new Promise<number>((done) => requestAnimationFrame(done));
      // The rows eased in as All bots opens or closes, counted as each easing is made.
      let eased = 0;
      const animate = Element.prototype.animate;
      Element.prototype.animate = function (frames, options) {
        const made = animate.call(this, frames, options);
        if (made.id === "rail-reveal" && this.matches(".bot-group")) eased++;
        return made;
      };
      /** The rows of the list in its view, now. */
      const inView = () => {
        const view = document.querySelector(".rail-roster")!.getBoundingClientRect();
        return [...document.querySelectorAll(".rail-roster .bot-group")].filter((row) => {
          const at = row.getBoundingClientRect();
          return at.bottom > view.top && at.top < view.bottom;
        }).length;
      };
      const painted = async (act: () => void) => {
        const start = performance.now();
        act();
        await frame();
        await frame();
        return performance.now() - start;
      };
      /** The longest and the 95th of the frames while `work` runs each frame `count` times. */
      const frames = async (count: number, work: (index: number) => void) => {
        const gaps: number[] = [];
        let last = await frame();
        for (let index = 0; index < count; index++) {
          work(index);
          const now = await frame();
          gaps.push(now - last);
          last = now;
        }
        gaps.sort((a, b) => a - b);
        return { longest: gaps.at(-1)!, p95: gaps[Math.floor(gaps.length * 0.95)]! };
      };
      const open = await painted(() =>
        document.querySelector<HTMLButtonElement>(".rail-all-bots")!.click(),
      );
      const opening = {
        eased,
        inView: inView(),
        rows: document.querySelectorAll(".bot-group").length,
      };
      eased = 0;
      const roster = document.querySelector<HTMLElement>(".rail-roster")!;
      // Scrolling moves the rows; it never draws them again: no row is added, removed or replaced.
      let redrawn = 0;
      const rows = new MutationObserver((records) => (redrawn += records.length));
      rows.observe(roster, { childList: true, subtree: true });
      const scroll = { ...(await frames(90, () => (roster.scrollTop += 60))), redrawn: 0 };
      rows.disconnect();
      scroll.redrawn = redrawn;
      roster.scrollTop = 0;
      const field = document.querySelector<HTMLInputElement>('input[aria-label="Filter bots"]')!;
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      const type = (value: string) => {
        set.call(field, value);
        field.dispatchEvent(new Event("input", { bubbles: true }));
      };
      // A row the filter keeps is the same row, not drawn anew, through the filter and its clearing;
      // a row it leaves out (Otto, there before) goes.
      const row = (id: string) => roster.querySelector(`[data-bot="${id}"]`);
      const kept = row("crowd-1");
      const otto = row("otto");
      const all = roster.querySelectorAll(".bot-group").length;
      const filter = await painted(() => type("helper 0"));
      const filtering = { kept: row("crowd-1") === kept, left: row("otto") === null };
      const clear = await painted(() => type(""));
      // Cleared, the whole list is back: every row, the one left out included.
      const clearing = {
        kept: row("crowd-1") === kept,
        back: row("otto") !== null,
        rows: roster.querySelectorAll(".bot-group").length === all,
      };
      const close = await painted(() =>
        document.querySelector<HTMLButtonElement>(".rail-all-back")!.click(),
      );
      const closing = { eased, inView: inView() };
      Element.prototype.animate = animate;
      const times = { open, scroll: scroll.p95, filter, clear, close };
      return {
        times,
        opening,
        closing,
        redrawn: scroll.redrawn,
        filtering,
        clearing,
        otto: otto !== null,
      };
    });
    // What holds at any speed. Opening fades in only rows in the list's view, not the 100, and
    // fewer than it shows (the rows on screen stay still); closing moves no row.
    expect(measured.opening.rows).toBeGreaterThanOrEqual(100);
    expect(measured.opening.eased).toBeGreaterThan(0);
    expect(measured.opening.eased).toBeLessThan(measured.opening.inView);
    expect(measured.closing.eased).toBe(0);
    // Scrolling draws no row again; filtering, and clearing it, keep the rows they show.
    expect(measured.redrawn).toBe(0);
    expect(measured.otto).toBe(true);
    expect(measured.filtering).toEqual({ kept: true, left: true });
    expect(measured.clearing).toEqual({ kept: true, back: true, rows: true });
    // A drag down the open list, scrolling it from its foot, frame by frame.
    await page.getByRole("button", { name: "Show all 100 bots" }).click();
    const roster = page.locator(".rail-roster");
    const view = (await roster.boundingBox())!;
    const first = await press(page, bot(page, "Juniper"));
    await page.mouse.move(first.x + first.width / 2, first.y + 30, { steps: 4 });
    await page.evaluate(() => {
      // Once the row is in hand, only transforms change: the rail renders nothing again until the
      // drop. A picture coming into view (`data-onscreen`) is the list's own, not the drag's.
      const changes = { count: 0 };
      new MutationObserver((records) => {
        if (!document.querySelector("[data-dragged]")) return;
        changes.count += records.filter(
          (record) => !["style", "data-onscreen"].includes(record.attributeName ?? ""),
        ).length;
      }).observe(document.querySelector(".bot-list")!, {
        subtree: true,
        childList: true,
        attributes: true,
      });
      (window as unknown as { dragChanges: { count: number } }).dragChanges = changes;
      const gaps: number[] = [];
      let last = performance.now();
      const look = (now: number) => {
        gaps.push(now - last);
        last = now;
        if (document.querySelector("[data-dragged]")) requestAnimationFrame(look);
      };
      requestAnimationFrame(look);
      (window as unknown as { dragGaps: number[] }).dragGaps = gaps;
    });
    await page.mouse.move(first.x + first.width / 2, view.y + view.height - 4, { steps: 30 });
    await expect.poll(() => roster.evaluate((element) => element.scrollTop)).toBeGreaterThan(400);
    // Far down the list: only the pictures in its view are marked to move, and no other moves.
    await expect
      .poll(() =>
        page.evaluate(() => {
          const pictures = [...document.querySelectorAll(".rail-roster .presence")];
          const view = document.querySelector(".rail-roster")!.getBoundingClientRect();
          const shown = (node: Element) => {
            const at = node.getBoundingClientRect();
            return at.bottom > view.top && at.top < view.bottom;
          };
          return {
            marked: pictures.filter((node) => node.hasAttribute("data-onscreen")).length,
            markedOutOfView: pictures.filter(
              (node) => node.hasAttribute("data-onscreen") && !shown(node),
            ).length,
            movingOutOfView: pictures.filter(
              (node) =>
                !node.hasAttribute("data-onscreen") &&
                node
                  .getAnimations({ subtree: true })
                  .some((each) => each instanceof CSSAnimation && each.playState === "running"),
            ).length,
          };
        }),
      )
      .toEqual({ marked: expect.any(Number), markedOutOfView: 0, movingOutOfView: 0 });
    const drag = await page.evaluate(() => {
      const gaps = (window as unknown as { dragGaps: number[] }).dragGaps
        .slice(1)
        .sort((a, b) => a - b);
      return {
        frames: gaps.length,
        longest: gaps.at(-1)!,
        p95: gaps[Math.floor(gaps.length * 0.95)]!,
        changes: (window as unknown as { dragChanges: { count: number } }).dragChanges.count,
      };
    });
    await page.mouse.up();
    await allStill(page);
    // Times, for a person to read: they are the runner's speed, so nothing below holds them.
    test.info().annotations.push({
      type: "measured",
      description: JSON.stringify({ draw, ...measured.times, drag }),
    });
    // A drag renders nothing between its lift and its drop, however many frames it runs (the old
    // drag rendered the rail on every change of its landing line).
    expect(drag.changes).toBe(0);
    // The row was let go far down the list: the move landed there.
    const order = await page.locator(".rail-roster > .bot-group .bot-name").allTextContents();
    expect(order.indexOf("Juniper")).toBeGreaterThan(10);
  });
});
