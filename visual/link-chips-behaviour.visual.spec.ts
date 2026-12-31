// A thread link's chip on the engine, how it behaves (no pictures). What a message links is exactly
// what its text shows: a send while the connection is away sends nothing and keeps its chip. What
// has become of a thread is never cut, at phone width too: its title gives way, whole in its
// tooltip and to a screen reader. A refused chip is drawn as a refused file's chip is.
import { test, type Locator, type Page } from "@playwright/test";
import { enforce } from "../packages/core/src/bounds.ts";
import type { BridgeCommand } from "../packages/core/src/index.ts";
import { TRANSCRIPT } from "../packages/core/src/state-bounds.ts";
import { THREAD_STATE_WORDS } from "../packages/ui/src/thread-links.ts";
import { contextFor, expect, openFixture, SIZES } from "./fixture.ts";
import {
  LONG_TITLE,
  OPEN,
  onEngine,
  sentWithLinks,
  withKeptChip,
  type Fixture,
} from "./link-chips-helpers.ts";

/** The messages the composer sent, and the engine's id. */
const sends = (page: Page) =>
  page.evaluate(() => {
    const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
    return {
      gateway: clawtrateFixture.getState().connection.gatewayId,
      sent: clawtrateFixture.sent.filter(
        (command): command is Extract<BridgeCommand, { type: "sendMessage" }> =>
          command.type === "sendMessage",
      ),
    };
  });

/** Whether all of `element`'s text shows: nothing cut, and inside its chip. */
const whole = (element: Locator) =>
  element.evaluate((node) => {
    const chip = node.closest(".thread-link")!.getBoundingClientRect();
    const own = node.getBoundingClientRect();
    return node.scrollWidth <= node.clientWidth && own.right <= chip.right + 0.5;
  });

const chipOf = (page: Page) => page.locator(".composer").getByTestId("thread-chip");

test("#8153: a sent message shows all eight linked chats with their recorded titles", async ({
  page,
}) => {
  await openFixture(page, OPEN);
  await onEngine(page);
  const links = Array.from({ length: 8 }, (_, index) => ({
    key: String(index).padStart(128, "t"),
    title: `Chat ${index}`,
    state: "archived" as const,
  }));
  const kept = enforce(TRANSCRIPT, { items: [{ links }] });
  await sentWithLinks(page, false, kept.items[0]!.links);
  await expect(page.getByTestId("transcript").locator(".thread-link b")).toHaveText(
    links.map(({ title }) => title),
  );
});

test("a send while the engine is away links nothing it doesn't show, and keeps its chip", async ({
  page,
}) => {
  const other = await withKeptChip(page, "other");
  await onEngine(page, "reconnecting");
  await expect(page.getByText(/^Remove the unavailable link/)).toHaveCount(0);
  const field = page.getByTestId("composer-input");
  await expect(chipOf(page)).toHaveCount(1);
  await field.fill("Compare it with this one");
  await field.press("Enter");
  await expect(page.getByRole("button", { name: "Send", exact: true })).toBeDisabled();
  await expect(chipOf(page)).toHaveCount(1);
  await expect(field).toHaveValue("Compare it with this one");
  expect((await sends(page)).sent).toEqual([]);

  await onEngine(page, "connected");
  await field.press("Enter");
  await expect(chipOf(page)).toHaveCount(0);
  const {
    sent: [sent],
    gateway,
  } = await sends(page);
  expect(sent!.linkKeys).toEqual([other]);
  expect(sent!.text).toContain(`clawtrate://thread/${gateway}/${other})`);
});

test.describe("at phone width", () => {
  test.use(contextFor(SIZES.find(({ name }) => name === "phone")!));

  test("a sent chip's state is never cut; its title gives way, whole for a screen reader", async ({
    page,
  }) => {
    await openFixture(page, OPEN);
    await onEngine(page);
    await sentWithLinks(page);
    const chip = page.getByTestId("transcript").locator(".thread-link", { hasText: LONG_TITLE });
    const state = chip.locator(".thread-link-state");
    await expect(state).toHaveText(THREAD_STATE_WORDS.archived);
    expect(await whole(state)).toBe(true);
    const title = chip.locator("b");
    expect(await title.evaluate((node) => node.scrollWidth > node.clientWidth)).toBe(true);
    await expect(title).toHaveAttribute("title", LONG_TITLE);
    await expect(chip).toMatchAriaSnapshot(
      `- text: ${LONG_TITLE} · ${THREAD_STATE_WORDS.archived}`,
    );
  });

  test("a sent chip the person unlinked says so in words, uncut, never dimmed", async ({
    page,
  }) => {
    await openFixture(page, OPEN);
    await onEngine(page);
    await sentWithLinks(page, true);
    const chip = page.getByTestId("transcript").locator(".thread-link", { hasText: "Seed order" });
    const state = chip.locator(".thread-link-state");
    await expect(state).toHaveText(THREAD_STATE_WORDS.unlinked);
    expect(await whole(state)).toBe(true);
    // At full strength, on no fill, inside an edge in the bubble's text colour.
    const drawn = await chip.evaluate((node) => {
      const style = getComputedStyle(node);
      return { opacity: style.opacity, fill: style.backgroundColor, edge: style.boxShadow };
    });
    const text = await chip.evaluate((node) => getComputedStyle(node).color);
    expect(drawn).toEqual({
      opacity: "1",
      fill: "rgba(0, 0, 0, 0)",
      edge: `${text} 0px 0px 0px 1px inset`,
    });
  });

  test("a chip whose task leaves the list keeps its title, on its face and its Remove", async ({
    page,
  }) => {
    const other = await withKeptChip(page, "other");
    await onEngine(page);
    await expect(chipOf(page)).toHaveCount(1);
    const title = await page.evaluate((key) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      const state = clawtrateFixture.getState();
      const title = state.tasksByBot.otto!.find((task) => task.key === key)!.title;
      clawtrateFixture.setState((now) => ({
        ...now,
        tasksByBot: {
          ...now.tasksByBot,
          otto: now.tasksByBot.otto!.filter((task) => task.key !== key),
        },
      }));
      return title;
    }, other);
    await expect(chipOf(page)).toHaveAttribute("data-state", "gone");
    await expect(chipOf(page).locator("b")).toHaveText(title);
    await expect(chipOf(page).getByRole("button", { name: `Remove ${title}` })).toBeVisible();
    // Marked before any send, with the line that says how to go on (#6482).
    await expect(chipOf(page)).toHaveAttribute("data-tone", "danger");
    await expect(page.getByText(`Remove the unavailable link “${title}” to send.`)).toBeVisible();
  });

  test("a composer chip stopped for a thread no longer there says so, uncut", async ({ page }) => {
    const other = await withKeptChip(page, "other");
    await onEngine(page);
    await expect(chipOf(page)).toHaveCount(1);
    // Its task leaves the list, as when it is deleted elsewhere.
    await page.evaluate((key) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state) => ({
        ...state,
        tasksByBot: {
          ...state.tasksByBot,
          otto: state.tasksByBot.otto!.filter((task) => task.key !== key),
        },
      }));
    }, other);
    await page.getByTestId("composer-input").fill("Look");
    await page.getByTestId("composer-input").press("Enter");
    const state = chipOf(page).locator(".thread-link-state");
    await expect(state).toHaveText(THREAD_STATE_WORDS.gone);
    expect(await whole(state)).toBe(true);
    expect((await sends(page)).sent).toEqual([]);
  });

  test("a refused chip is a refused file's chip in colour, its sentence wrapped and whole", async ({
    page,
  }) => {
    await withKeptChip(page, "own");
    await onEngine(page);
    await page.getByTestId("composer-input").fill("Look");
    await page.getByTestId("composer-input").press("Enter");
    const chip = chipOf(page);
    await expect(chip).toHaveAttribute("data-tone", "danger");
    const why = chip.locator(".thread-link-why");
    await expect(why).toBeVisible();
    expect(await why.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
    // The same colours as a refused file's chip: its fill and its words.
    const colours = await chip.evaluate((node) => {
      const file = document.createElement("li");
      file.className = "chip";
      file.dataset.tone = "danger";
      file.append(document.createElement("span"));
      node.parentElement!.append(file);
      const read = (element: Element) => getComputedStyle(element);
      const result = {
        link: [read(node).backgroundColor, read(node.querySelector("span")!).color],
        file: [read(file).backgroundColor, read(file.firstElementChild!).color],
      };
      file.remove();
      return result;
    });
    expect(colours.link).toEqual(colours.file);
  });
});
