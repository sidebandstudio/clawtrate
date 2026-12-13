// An open task's one heading through its states (#2688), dark at 1440 and at phone width: loading,
// then empty, then its first message. The heading is the same element throughout: focus on it
// stays, focus in the message box stays, and no live region says anything twice. Every name is
// made up.
import { test, type Page } from "@playwright/test";
import type { ClawtrateState } from "../packages/core/src/index.ts";
import { contextFor, expect, openFixture, OTTO_DISK, SIZES } from "./fixture.ts";

const KEY = "agent:otto:disk-space";
const TITLE = "Disk almost full on the media box";

type Fixture = { setState(change: (state: ClawtrateState) => ClawtrateState): void };

/** Otto's task drawn as `stage`: loading, empty, or with one message of the person's. */
async function stage(page: Page, at: "loading" | "empty" | "first") {
  await page.evaluate(
    ({ key, at }) => {
      const fixture = (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture;
      fixture.setState((state) => {
        const kept = state.transcripts[key]!;
        // The task's first message of the person's, kept from before any stage emptied it.
        const win = window as unknown as { firstItem?: (typeof kept.items)[number] };
        win.firstItem ??= kept.items.find((item) => item.role === "user")!;
        const first = win.firstItem;
        return {
          ...state,
          transcripts: {
            ...state.transcripts,
            [key]: {
              ...kept,
              status: at === "loading" ? "loading" : "ready",
              items: at === "first" ? [first] : [],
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

/** Marks the conversation's heading, and listens to every live region from now on. */
async function watch(page: Page) {
  await page.evaluate(() => {
    const heading = document.querySelector(".conversation h1")!;
    heading.setAttribute("data-watched", "");
    const said: string[] = [];
    (window as unknown as { said: string[] }).said = said;
    const live = () =>
      document.querySelectorAll('[aria-live], [role="status"], [role="alert"], [role="log"]');
    new MutationObserver(() => {
      for (const region of live()) {
        const words = (region.textContent ?? "").trim();
        if (words !== "" && said.at(-1) !== words) said.push(words);
      }
    }).observe(document.body, { subtree: true, childList: true, characterData: true });
  });
}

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
  });
}
