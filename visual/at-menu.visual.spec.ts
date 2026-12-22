// The composer's "@" menu with a long list (F-070), dark at 1440 and at phone width: its tasks
// asked in groups the bridge takes, so an exact title is found among more than 200; an exact task
// ahead of 50 that only start with it, and a line to type more; a group that fails said as a
// failure; and a reply from before another engine not shown. A title with a space is typed in
// full, and the menu closes once nothing continues to match, the words kept and only a choice
// linking a task. The host here refuses more than 200 keys in one `linkTasks`, as the bridge
// does. Every name is made up.
import { test, type Page } from "@playwright/test";
import type { ClawtrateState } from "../packages/core/src/index.ts";
import { contextFor, expect, openFixture, OTTO_DISK, picture, SIZES } from "./fixture.ts";

type Fixture = {
  invoke(command: { type: string; keys?: string[] }): Promise<unknown>;
  setState(change: (state: ClawtrateState) => ClawtrateState): void;
};

/**
 * The composer on Otto's task, with `titles` added to Otto's tasks, and `linkTasks` answered as
 * the host answers it, refusing more than 200 keys: the group sizes asked are kept; `fail` fails
 * each read's last group of several; `hold` holds the first group's answer until
 * `window.atRelease()`; `holdMenu` holds the first `readComposerMenu` until
 * `window.atMenuRelease()`, and every `readComposerMenu` asked is kept, by its query.
 */
async function open(
  page: Page,
  titles: string[],
  options: {
    fail?: boolean;
    hold?: boolean;
    holdMenu?: boolean;
    foreign?: boolean;
    gateway?: boolean;
  } = {},
) {
  const gateway = options.gateway ? "gateway=on&" : "";
  await openFixture(page, `${gateway}scene=composer&${OTTO_DISK}&panel=closed`);
  await page.evaluate(
    ({ titles, fail, hold, holdMenu, foreign }) => {
      const win = window as unknown as {
        clawtrateFixture: Fixture;
        atGroups: number[];
        atRelease: () => void;
        atMenuReads: string[];
        atMenuRelease: () => void;
      };
      const fixture = win.clawtrateFixture;
      fixture.setState((state) => {
        const own = state.tasksByBot.otto ?? [];
        const base = own[0]!;
        const added = titles.map((title, n) => ({
          ...base,
          key: `agent:otto:many-${n}`,
          title,
          updatedAt: (base.updatedAt ?? 0) - 1000 - n,
        }));
        return { ...state, tasksByBot: { ...state.tasksByBot, otto: [...own, ...added] } };
      });
      win.atGroups = [];
      win.atMenuReads = [];
      const invoke = fixture.invoke.bind(fixture);
      fixture.invoke = (command) => {
        if (command.type === "readComposerMenu") {
          const read = win.atMenuReads.push((command as { query?: string }).query ?? "") - 1;
          if (holdMenu && read === 0) {
            const answer = invoke(command);
            return new Promise((resolve) => (win.atMenuRelease = () => resolve(answer)));
          }
          return invoke(command);
        }
        if (command.type !== "linkTasks") return invoke(command);
        const keys = command.keys ?? [];
        if (keys.length > 200) return Promise.reject(new Error("invalid task list"));
        const group = win.atGroups.push(keys.length) - 1;
        // Every read's last group, when there is more than one, fails.
        if (fail && keys.length < 200) return Promise.reject(new Error("No answer."));
        // Every read's last group, when there is more than one, answers for another engine.
        if (foreign && keys.length < 200)
          return Promise.resolve(
            keys.map((key) => ({ link: { gateway: "e".repeat(64), key }, title: key })),
          );
        if (hold && group === 0)
          return new Promise((resolve) => {
            // Held, and then let through as an answer that links nothing.
            win.atRelease = () => resolve([]);
          });
        return invoke(command);
      };
    },
    {
      titles,
      fail: options.fail ?? false,
      hold: options.hold ?? false,
      holdMenu: options.holdMenu ?? false,
      foreign: options.foreign ?? false,
    },
  );
  await page.getByTestId("composer-input").click();
}

/** Another engine, and the list read from it: what the composer's menus are of. */
const anotherEngine = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.setState((state) => ({
      ...state,
      connection: { ...state.connection, gatewayId: "f".repeat(64) },
      discovery: {
        ...state.discovery,
        tasksRead:
          state.discovery.tasksRead === null
            ? null
            : { ...state.discovery.tasksRead, gatewayId: "f".repeat(64) },
      },
    })),
  );
const menuReads = (page: Page) =>
  page.evaluate(() => (window as unknown as { atMenuReads: string[] }).atMenuReads);

const groups = (page: Page) =>
  page.evaluate(() => (window as unknown as { atGroups: number[] }).atGroups);
const menu = (page: Page) => page.getByTestId("composer-menu");
const field = (page: Page) => page.getByTestId("composer-input");
const chips = (page: Page) => page.getByTestId("thread-chip");
const steps = (count: number) =>
  Array.from({ length: count }, (_, n) => `Garden plan step ${n + 1}`);
/** Each key the field let through to the window from now on, and whether the page took it. */
const watchKeys = (page: Page) =>
  page.evaluate(() => {
    const win = window as unknown as { atKeys: [string, boolean][] };
    win.atKeys = [];
    window.addEventListener("keydown", (event) =>
      win.atKeys.push([event.key, event.defaultPrevented]),
    );
  });
const keys = (page: Page) =>
  page.evaluate(() => (window as unknown as { atKeys: [string, boolean][] }).atKeys);
const fillers = (count: number) => Array.from({ length: count }, (_, n) => `Filler ${n}`);

/**
 * The "@" menu's own rows as the host reads them: a full 200 that match "Garden" for a query of
 * one word, so what is typed after it is read again. Every read past the first, by its query:
 * `held` answers only on `window.atLate()`, with no rows; `failed` fails; and `first: "failed"`
 * holds the first read until `window.atFailFirst()` fails it, and fails every read after it.
 */
async function gardenRows(
  page: Page,
  options: { held?: string; failed?: string; first?: "failed" },
) {
  await page.evaluate((options) => {
    const win = window as unknown as {
      clawtrateFixture: Fixture;
      atLate: () => void;
      atFailFirst: () => void;
    };
    const fixture = win.clawtrateFixture;
    const invoke = fixture.invoke.bind(fixture);
    const full = Array.from({ length: 200 }, (_, n) => ({
      kind: "bot",
      name: `Garden bot ${n}`,
      description: null,
      insert: `@Garden-bot-${n}`,
    }));
    let reads = 0;
    fixture.invoke = (command) => {
      const each = command as { type: string; trigger?: string; query?: string };
      if (each.type !== "readComposerMenu" || each.trigger !== "@") return invoke(command);
      reads++;
      if (options.first === "failed")
        return reads === 1
          ? new Promise((_, refuse) => {
              win.atFailFirst = () => refuse(new Error("No answer."));
            })
          : Promise.reject(new Error("No answer."));
      if (each.query !== undefined && each.query === options.held)
        return new Promise((answer) => (win.atLate = () => answer([])));
      if (each.query !== undefined && each.query === options.failed)
        return Promise.reject(new Error("No answer."));
      return Promise.resolve(full);
    };
  }, options);
}
/** How many messages went with exactly `words`, and how many of them link a task. */
const sentWith = async (page: Page, words: string) => {
  const sent = page.getByTestId("outgoing").filter({ hasText: words });
  return { sent: await sent.count(), links: await sent.locator(".thread-link").count() };
};
const PROSE = "@Garden plan is what I meant";

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`The @ menu with a long list, at ${size.name}`, () => {
    test.use(contextFor(size));

    test("an exact title among more than 200 tasks is found, asked in groups the bridge takes", async ({
      page,
    }) => {
      await open(page, [...fillers(250), "Needle-ledger"]);
      await page.keyboard.type("@Needle-ledger");
      const first = menu(page).getByRole("option").first();
      await expect(first).toContainText("Needle-ledger");
      await expect(first.locator(".composer-menu-tag")).toHaveText("Task");
      const asked = await groups(page);
      expect(asked.every((size) => size <= 200)).toBe(true);
      expect(asked.length).toBeGreaterThan(1);
      await expect(page.getByTestId("composer-menu-more")).toHaveCount(0);
    });

    test("an exact task ahead of 50 that only start with it, and a line to type more", async ({
      page,
    }) => {
      await open(page, [...Array.from({ length: 50 }, (_, n) => `Bed${n + 1}`), "Bed"]);
      await page.keyboard.type("@Bed");
      await expect(menu(page).getByRole("option").first()).toHaveAttribute("data-name", "Bed");
      await expect(page.getByTestId("composer-menu-more")).toHaveText(
        "Showing 50 matches. Type more to narrow the list.",
      );
      await picture(page, `at-menu-more-dark-${size.name}.png`);
      // A bare "@" says nothing of more.
      for (let n = 0; n < 3; n++) await page.keyboard.press("Backspace");
      await expect(menu(page).getByRole("option").first()).toBeVisible();
      await expect(page.getByTestId("composer-menu-more")).toHaveCount(0);
    });

    test("a group that fails: the menu says it couldn't load, never that there are no tasks", async ({
      page,
    }) => {
      await open(page, fillers(250), { fail: true });
      await page.keyboard.type("@Filler");
      await expect(menu(page).getByRole("alert")).toContainText("Couldn't load the list:");
      await expect(menu(page).getByRole("option")).toHaveCount(0);
    });

    test("a group answered for another engine: the read fails, and no task of it is offered", async ({
      page,
    }) => {
      await open(page, [...fillers(250), "Needle-ledger"], { foreign: true });
      await page.keyboard.type("@Needle");
      // The whole line, seen and read: why it failed stays the engine's.
      await expect(menu(page).getByRole("alert")).toHaveText("Couldn't load the list.");
      await expect(menu(page)).toMatchAriaSnapshot(`- alert: Couldn't load the list.`);
      await expect(menu(page)).not.toContainText("another machine");
      await expect(menu(page).getByRole("option")).toHaveCount(0);
    });

    test("a reply from before another engine is not shown; the menu is read again there", async ({
      page,
    }) => {
      await open(page, [...fillers(10), "Needle-ledger"], { hold: true, gateway: true });
      await page.keyboard.type("@Needle");
      // Another engine while the first answer is held: the menu is read again for it.
      await page.evaluate(() =>
        (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.setState((state) => ({
          ...state,
          connection: { ...state.connection, gatewayId: "f".repeat(64) },
          // The list read from it: what the composer's tasks are of.
          discovery: {
            ...state.discovery,
            tasksRead:
              state.discovery.tasksRead === null
                ? null
                : { ...state.discovery.tasksRead, gatewayId: "f".repeat(64) },
          },
        })),
      );
      await expect(menu(page).getByRole("option").first()).toContainText("Needle-ledger");
      // The first engine's answer, linking nothing, comes now: it is not shown.
      await page.evaluate(() => (window as unknown as { atRelease: () => void }).atRelease());
      await expect(menu(page).getByRole("option").first()).toContainText("Needle-ledger");
      expect((await groups(page)).length).toBe(2);
    });

    test("an open / menu whose read is held over another engine: read again there, not left loading", async ({
      page,
    }) => {
      await open(page, [], { holdMenu: true, gateway: true });
      await page.keyboard.type("/");
      await expect(menu(page)).toContainText("Loading skills and commands…");
      await anotherEngine(page);
      await page.evaluate(() =>
        (window as unknown as { atMenuRelease: () => void }).atMenuRelease(),
      );
      await expect(menu(page).getByRole("option").first()).toBeVisible();
      await expect(menu(page)).not.toContainText("Loading skills and commands…");
      expect(await menuReads(page)).toEqual(["", ""]);
    });

    test("an @ query too long to ask over another engine: back within the limit, it is asked, not left loading", async ({
      page,
    }) => {
      await open(page, [], { holdMenu: true, gateway: true });
      await page.keyboard.type("@");
      await page.keyboard.insertText("x".repeat(257));
      await anotherEngine(page);
      await page.evaluate(() =>
        (window as unknown as { atMenuRelease: () => void }).atMenuRelease(),
      );
      await page.keyboard.press("Backspace");
      await expect.poll(async () => (await menuReads(page)).at(-1)).toBe("x".repeat(256));
      await expect(page.getByText("Loading bots, routines and tasks…")).toHaveCount(0);
    });

    test("a title with a space, typed in full: offered first, ahead of 60 that start with it", async ({
      page,
    }) => {
      await open(page, [...steps(60), "Garden plan"]);
      await page.keyboard.type("@Garden plan");
      await expect(menu(page).getByRole("option").first()).toHaveAttribute(
        "data-name",
        "Garden plan",
      );
      await expect(page.getByTestId("composer-menu-more")).toHaveText(
        "Showing 50 matches. Type more to narrow the list.",
      );
      // One more word that only the steps go on with.
      await page.keyboard.type(" step 6");
      await expect(menu(page).getByRole("option").first()).toHaveAttribute(
        "data-name",
        "Garden plan step 6",
      );
    });

    test("words that no title goes on with close the menu, keep the words, and Enter sends them", async ({
      page,
    }) => {
      await open(page, ["Garden plan", ...steps(1)]);
      await page.keyboard.type("@Garden plan");
      await expect(menu(page).getByRole("option")).toHaveCount(2);
      await page.keyboard.type(" is due");
      await expect(menu(page)).toHaveCount(0);
      await expect(field(page)).toHaveValue("@Garden plan is due");
      // Closed, Enter is the field's own: it sends the words, with no task linked.
      await page.keyboard.press("Enter");
      const sent = page.getByTestId("outgoing").last();
      await expect(sent).toContainText("@Garden plan is due");
      await expect(sent.locator(".thread-link")).toHaveCount(0);
      await expect(field(page)).toHaveValue("");
      // And Tab is let through as well, once words that match nothing closed the menu.
      await page.keyboard.type("@Bed and then some ordinary words");
      await expect(menu(page)).toHaveCount(0);
      await watchKeys(page);
      await page.keyboard.press("Tab");
      expect((await keys(page)).filter(([key]) => key === "Tab")).toEqual([["Tab", false]]);
    });

    test("a whole title typed links nothing until it is chosen; a later @ starts afresh", async ({
      page,
    }) => {
      await open(page, ["Garden plan", "Bed"]);
      await page.keyboard.type("@Garden plan");
      await expect(menu(page).getByRole("option").first()).toHaveAttribute(
        "data-name",
        "Garden plan",
      );
      // Escape closes it: the words stay, nothing is linked, and more words don't open it again.
      await page.keyboard.press("Escape");
      await expect(menu(page)).toHaveCount(0);
      await expect(field(page)).toHaveValue("@Garden plan");
      await expect(chips(page)).toHaveCount(0);
      await page.keyboard.type(" now");
      await expect(menu(page)).toHaveCount(0);
      await expect(chips(page)).toHaveCount(0);
      // Chosen, it is linked and its words leave the field.
      await field(page).fill("");
      await page.keyboard.type("@Garden plan");
      await expect(menu(page).getByRole("option").first()).toBeVisible();
      await page.keyboard.press("Enter");
      await expect(chips(page)).toHaveCount(1);
      await expect(field(page)).toHaveValue("");
      // An "@" later in the sentence is a query of its own.
      await page.keyboard.type("see @Bed");
      await expect(menu(page).getByRole("option").first()).toHaveAttribute("data-name", "Bed");
    });

    test("a bare @, an email address, a new line and an input method stay as they were", async ({
      page,
    }) => {
      await open(page, ["Garden plan"]);
      await page.keyboard.type("@");
      await expect(menu(page).getByRole("option").first()).toBeVisible();
      await field(page).fill("");
      await page.keyboard.type("me@Garden plan");
      await expect(menu(page)).toHaveCount(0);
      await field(page).fill("");
      await page.keyboard.type("@Garden");
      await expect(menu(page).getByRole("option").first()).toBeVisible();
      await page.keyboard.press("Shift+Enter");
      await page.keyboard.type("plan");
      await expect(menu(page)).toHaveCount(0);
      await expect(field(page)).toHaveValue("@Garden\nplan");
      // An Enter an input method takes chooses nothing.
      await field(page).fill("");
      await page.keyboard.type("@Garden pl");
      await expect(menu(page).getByRole("option").first()).toBeVisible();
      await field(page).dispatchEvent("keydown", {
        key: "Enter",
        isComposing: true,
        bubbles: true,
      });
      await expect(menu(page).getByRole("option").first()).toBeVisible();
      await expect(chips(page)).toHaveCount(0);
      await expect(field(page)).toHaveValue("@Garden pl");
    });

    test("a title with a space over a change of engine: read again there, the first reply not shown", async ({
      page,
    }) => {
      await open(page, [...fillers(10), "Garden plan"], { hold: true, gateway: true });
      await page.keyboard.type("@Garden pl");
      await anotherEngine(page);
      await expect(menu(page).getByRole("option").first()).toHaveAttribute(
        "data-name",
        "Garden plan",
      );
      await page.evaluate(() => (window as unknown as { atRelease: () => void }).atRelease());
      await expect(menu(page).getByRole("option").first()).toHaveAttribute(
        "data-name",
        "Garden plan",
      );
      expect((await groups(page)).length).toBe(2);
    });

    test("words past a space while the list reads again: Enter sends them once, no link; the late answer changes nothing", async ({
      page,
    }) => {
      await open(page, ["Garden plan"]);
      await gardenRows(page, { held: "Garden " });
      await page.keyboard.type("@Garden");
      await expect(menu(page).getByRole("option")).toHaveCount(50);
      await page.keyboard.type(PROSE.slice("@Garden".length));
      await expect(field(page)).toHaveValue(PROSE);
      await page.keyboard.press("Enter");
      await expect(field(page)).toHaveValue("");
      expect(await sentWith(page, PROSE)).toEqual({ sent: 1, links: 0 });
      await page.evaluate(() => (window as unknown as { atLate: () => void }).atLate());
      await expect(menu(page)).toHaveCount(0);
      await expect(chips(page)).toHaveCount(0);
      expect(await sentWith(page, PROSE)).toEqual({ sent: 1, links: 0 });
    });

    test("words past a space while the list reads again: Tab leaves the field with the draft kept", async ({
      page,
    }) => {
      await open(page, ["Garden plan"]);
      await gardenRows(page, { held: "Garden " });
      await page.keyboard.type("@Garden");
      await expect(menu(page).getByRole("option")).toHaveCount(50);
      await page.keyboard.type(PROSE.slice("@Garden".length));
      await watchKeys(page);
      await page.keyboard.press("Tab");
      expect(await keys(page)).toEqual([["Tab", false]]);
      await expect(field(page)).not.toBeFocused();
      await page.evaluate(() => (window as unknown as { atLate: () => void }).atLate());
      await expect(menu(page)).toHaveCount(0);
      await expect(chips(page)).toHaveCount(0);
      await expect(field(page)).toHaveValue(PROSE);
      expect(await sentWith(page, PROSE)).toEqual({ sent: 0, links: 0 });
    });

    test("a first read that fails under words past a space says so; typing on closes it, and Enter sends", async ({
      page,
    }) => {
      await open(page, ["Garden plan"]);
      await gardenRows(page, { first: "failed" });
      await page.keyboard.type("@Garden plan");
      await page.evaluate(() => (window as unknown as { atFailFirst: () => void }).atFailFirst());
      await expect(menu(page).getByRole("alert")).toContainText("Couldn't load the list:");
      await page.keyboard.type(" is what I meant");
      await expect(menu(page)).toHaveCount(0);
      await expect(field(page)).toHaveValue(PROSE);
      await page.keyboard.press("Enter");
      await expect(field(page)).toHaveValue("");
      expect(await sentWith(page, PROSE)).toEqual({ sent: 1, links: 0 });
    });

    test("a read again that fails under words past a space says so, and Enter sends them once", async ({
      page,
    }) => {
      await open(page, ["Garden plan"]);
      await gardenRows(page, { failed: PROSE.slice(1) });
      await page.keyboard.type("@Garden");
      await expect(menu(page).getByRole("option")).toHaveCount(50);
      await page.keyboard.type(PROSE.slice("@Garden".length));
      await expect(menu(page).getByRole("alert")).toContainText("Couldn't load the list:");
      await page.keyboard.press("Enter");
      await expect(field(page)).toHaveValue("");
      expect(await sentWith(page, PROSE)).toEqual({ sent: 1, links: 0 });
    });

    test("a read again that fails under words past a space says so, and Tab leaves with the draft", async ({
      page,
    }) => {
      await open(page, ["Garden plan"]);
      await gardenRows(page, { failed: PROSE.slice(1) });
      await page.keyboard.type("@Garden");
      await expect(menu(page).getByRole("option")).toHaveCount(50);
      await page.keyboard.type(PROSE.slice("@Garden".length));
      await expect(menu(page).getByRole("alert")).toContainText("Couldn't load the list:");
      await watchKeys(page);
      await page.keyboard.press("Tab");
      expect(await keys(page)).toEqual([["Tab", false]]);
      await expect(field(page)).not.toBeFocused();
      await expect(field(page)).toHaveValue(PROSE);
      expect(await sentWith(page, PROSE)).toEqual({ sent: 0, links: 0 });
    });

    test("one word while the list reads again: Enter and Tab still wait for its rows and send nothing", async ({
      page,
    }) => {
      await open(page, ["Garden plan"]);
      await gardenRows(page, { held: "Gardenz" });
      await page.keyboard.type("@Garden");
      await expect(menu(page).getByRole("option")).toHaveCount(50);
      await page.keyboard.type("z");
      await watchKeys(page);
      await page.keyboard.press("Enter");
      await page.keyboard.press("Tab");
      expect(await keys(page)).toEqual([
        ["Enter", true],
        ["Tab", true],
      ]);
      await expect(field(page)).toBeFocused();
      await expect(field(page)).toHaveValue("@Gardenz");
      expect(await sentWith(page, "@Gardenz")).toEqual({ sent: 0, links: 0 });
    });
  });
}
