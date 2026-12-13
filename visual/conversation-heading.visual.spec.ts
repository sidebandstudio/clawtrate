// An open task's one heading through its states (#2688), dark at 1440 and at phone width: loading,
// then empty, then its first message. The heading is the same element throughout: focus on it
// stays, focus in the message box stays, and no live region says anything twice. Leaving a long
// chat followed to its end for a state without messages shows that state, and what it offers, in
// view; the messages, back, are followed again. Every name is made up.
import { test, type Page } from "@playwright/test";
import type { ClawtrateState } from "../packages/core/src/index.ts";
import { contextFor, expect, openFixture, OTTO_DISK, SIZES } from "./fixture.ts";

const KEY = "agent:otto:disk-space";
const TITLE = "Disk almost full on the media box";

type Fixture = { setState(change: (state: ClawtrateState) => ClawtrateState): void };
type Stage = "loading" | "empty" | "error" | "first" | "long" | "longer";

/**
 * Otto's task drawn as `at`: loading, empty, its history failed, one message of the person's, or a
 * long chat of 60 of them (61, `longer`).
 */
async function stage(page: Page, at: Stage) {
  await page.evaluate(
    ({ key, at }) => {
      const fixture = (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture;
      fixture.setState((state) => {
        const kept = state.transcripts[key]!;
        // The task's first message of the person's, kept from before any stage emptied it.
        const win = window as unknown as { firstItem?: (typeof kept.items)[number] };
        win.firstItem ??= kept.items.find((item) => item.role === "user")!;
        const first = win.firstItem;
        const many = (count: number) =>
          Array.from({ length: count }, (_, index) => ({ ...first, id: `long-${index}` }));
        return {
          ...state,
          transcripts: {
            ...state.transcripts,
            [key]: {
              ...kept,
              status: at === "loading" ? "loading" : at === "error" ? "error" : "ready",
              error: at === "error" ? "The history didn't load." : null,
              items:
                at === "first"
                  ? [first]
                  : at === "long"
                    ? many(60)
                    : at === "longer"
                      ? many(61)
                      : [],
              runs: [],
              outbox: [],
              questions: [],
              approvals: [],
              live: null,
            },
          },
        };
      });
    },
    { key: KEY, at },
  );
}

/** Three frames: what a change drew, and what its layout effects and observers did after. */
const frames = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>((done) =>
        requestAnimationFrame(() =>
          requestAnimationFrame(() => requestAnimationFrame(() => done())),
        ),
      ),
  );

/**
 * Marks the conversation's heading, and from now on records what each live region says: its words
 * each time they change, and only then. A change elsewhere on the page records nothing; the same
 * words said again after the region was cleared are recorded again.
 */
async function watch(page: Page) {
  await page.evaluate(() => {
    document.querySelector(".conversation h1")?.setAttribute("data-watched", "");
    const LIVE = '[aria-live], [role="status"], [role="alert"], [role="log"]';
    const said: string[] = [];
    const last = new WeakMap<Element, string>();
    for (const region of document.querySelectorAll(LIVE))
      last.set(region, region.textContent ?? "");
    (window as unknown as { said: string[] }).said = said;
    new MutationObserver((changes) => {
      const touched = new Set<Element>();
      for (const change of changes) {
        const at = change.target instanceof Element ? change.target : change.target.parentElement;
        const region = at?.closest(LIVE);
        if (region) touched.add(region);
        // A region drawn whole, with its words, at once.
        for (const node of change.addedNodes)
          if (node instanceof Element)
            for (const each of [node, ...node.querySelectorAll(LIVE)])
              if (each.matches(LIVE)) touched.add(each);
      }
      for (const region of touched) {
        const words = region.textContent ?? "";
        if (words === (last.get(region) ?? "")) continue;
        last.set(region, words);
        if (words.trim() !== "") said.push(words);
      }
    }).observe(document.body, { subtree: true, childList: true, characterData: true });
  });
}

/** Whether every element `selector` finds (or only the last) is whole in the transcript's view. */
const inView = (page: Page, selector: string, which: "all" | "last" = "all") =>
  page.getByTestId("transcript").evaluate(
    (scroller, { selector, which }) => {
      const box = scroller.getBoundingClientRect();
      const found = [...scroller.querySelectorAll<HTMLElement>(selector)];
      const shown = which === "last" ? found.slice(-1) : found;
      return (
        shown.length > 0 &&
        shown.every((element) => {
          const at = element.getBoundingClientRect();
          return at.height > 0 && at.top >= box.top - 1 && at.bottom <= box.bottom + 1;
        })
      );
    },
    { selector, which },
  );

/** How far the transcript is from its end. */
const fromEnd = (page: Page) =>
  page
    .getByTestId("transcript")
    .evaluate((element) => element.scrollHeight - element.scrollTop - element.clientHeight);

const heading = (page: Page) =>
  page.getByRole("region", { name: "Conversation" }).getByRole("heading", { level: 1 });
const spoken = (page: Page) => page.evaluate(() => (window as unknown as { said: string[] }).said);

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`An open task's heading at ${size.name}`, () => {
    test.use(contextFor(size));

    test("is one, the same element, from loading to empty to the first message; focus on it stays", async ({
      page,
    }) => {
      await openFixture(page, `scene=main&${OTTO_DISK}&access=admin&panel=closed`);
      await expect(heading(page)).toHaveText(TITLE);
      await stage(page, "loading");
      await expect(page.locator('[aria-label="Loading conversation"]')).toHaveCount(1);
      await watch(page);
      await heading(page).focus();
      for (const at of ["empty", "first"] as const) {
        await stage(page, at);
        if (at === "empty")
          await expect(
            page.getByRole("heading", { level: 2, name: "Nothing here yet" }),
          ).toBeVisible();
        else await expect(page.locator('.msg[data-role="user"]')).toHaveCount(1);
        await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
        await expect(heading(page)).toHaveText(TITLE);
        // The same element, still focused: never redrawn, never dropped to the page.
        await expect(page.locator("h1[data-watched]")).toBeFocused();
      }
      // Nothing said twice in a row by any live region on the way.
      const said = await spoken(page);
      expect(new Set(said).size).toBe(said.length);
    });

    test("focus in the message box stays there from loading to empty to the first message", async ({
      page,
    }) => {
      await openFixture(page, `scene=main&${OTTO_DISK}&access=admin&panel=closed`);
      await stage(page, "loading");
      await watch(page);
      const field = page.getByTestId("composer-input");
      await field.click();
      await field.pressSequentially("Still here");
      for (const at of ["empty", "first"] as const) {
        await stage(page, at);
        await expect(page.locator("h1[data-watched]")).toHaveCount(1);
        await expect(field).toBeFocused();
        await expect(field).toHaveValue("Still here");
      }
      const said = await spoken(page);
      expect(new Set(said).size).toBe(said.length);
    });

    const states = [
      { at: "loading", shows: ".task-line, .skeleton" },
      { at: "empty", shows: ".empty-title" },
      { at: "error", shows: ".empty-title, .empty button" },
    ] as const;
    for (const { at, shows } of states)
      test(`a long chat followed to its end, then ${at}: the state and what it offers in view; the messages back are followed`, async ({
        page,
      }) => {
        await openFixture(page, `scene=main&${OTTO_DISK}&access=admin&panel=closed`);
        await stage(page, "long");
        const transcript = page.getByTestId("transcript");
        await expect(transcript.locator(".msg")).toHaveCount(60);
        await frames(page);
        // Scrolled for real: at the end of more than a view of messages.
        const scrolled = await transcript.evaluate((element) => element.scrollTop);
        expect(scrolled).toBeGreaterThan(
          await transcript.evaluate((element) => element.clientHeight),
        );
        expect(await fromEnd(page)).toBeLessThanOrEqual(1);

        await stage(page, at);
        if (at === "loading")
          await expect(page.locator('[aria-label="Loading conversation"]')).toHaveCount(1);
        else
          await expect(
            transcript.getByRole("heading", {
              level: 2,
              name: at === "empty" ? "Nothing here yet" : "Could not load this conversation",
            }),
          ).toBeVisible();
        if (at === "error")
          await expect(transcript.getByRole("button", { name: "Try again" })).toBeVisible();
        await frames(page);
        expect(await inView(page, shows)).toBe(true);
        expect(await transcript.evaluate((element) => element.scrollTop)).toBeLessThanOrEqual(1);
        await expect(heading(page)).toHaveText(TITLE);

        // Back: the long chat is shown at its end, and what comes next is followed.
        await stage(page, "long");
        await expect(transcript.locator(".msg")).toHaveCount(60);
        await frames(page);
        expect(await fromEnd(page)).toBeLessThanOrEqual(1);
        await stage(page, "longer");
        await expect(transcript.locator(".msg")).toHaveCount(61);
        await frames(page);
        expect(await fromEnd(page)).toBeLessThanOrEqual(1);
        expect(await inView(page, ".msg", "last")).toBe(true);
      });
  });
}

test.describe("The live-region record these tests read", () => {
  test.use(contextFor(SIZES.find(({ name }) => name === "1440")!));

  test("a region's words once, however much else on the page changes; the same words after a clear, twice", async ({
    page,
  }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}&access=admin&panel=closed`);
    await watch(page);
    await page.evaluate(() => {
      const region = document.createElement("p");
      region.setAttribute("role", "status");
      region.id = "probe-region";
      document.body.append(region);
    });
    await frames(page);
    const say = (words: string) =>
      page.evaluate((words) => {
        document.getElementById("probe-region")!.textContent = words;
      }, words);
    await say("Saved");
    await frames(page);
    // Other changes on the page, none of them in the region.
    await page.evaluate(() => {
      const other = document.createElement("div");
      document.body.append(other);
      other.textContent = "Saved";
      other.textContent = "Elsewhere";
      document.querySelector(".conversation h1")!.setAttribute("data-other", "");
    });
    await stage(page, "first");
    await frames(page);
    expect((await spoken(page)).filter((words) => words === "Saved")).toHaveLength(1);
    // Cleared, then the same words again: said again.
    await say("");
    await frames(page);
    await say("Saved");
    await frames(page);
    expect((await spoken(page)).filter((words) => words === "Saved")).toHaveLength(2);
  });
});
