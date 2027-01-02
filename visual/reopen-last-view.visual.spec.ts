// The app reopened on a machine it kept the last view of, dark, at 1440 and at phone width: the kept
// sidebar and chat with Syncing…, Send held with a draft typed, a long wait's Still connecting and
// Try now in line, and a kept sidebar whose chat has no kept text. Then the draft through the
// restore: nothing sent until the task is current and Send is pressed, once. The host is the
// desktop app on another machine's engine (`?other=`); every name and address is made up.
import { test, type Page } from "@playwright/test";
import type { ClawtrateState } from "../packages/core/src/index.ts";
import {
  contextFor,
  expect,
  NOW,
  openFixture,
  OTTO_DISK,
  picture,
  settle,
  SIZES,
} from "./fixture.ts";
import { markReadingLine, readingLineSamples, watchReadingLine } from "./reading-line.ts";

const KEY = "agent:otto:disk-space";
const HOLD = "You can send when this chat finishes syncing.";
const DRAFT = "Can you draft those four?";

type Fixture = {
  setState(change: (state: ClawtrateState) => ClawtrateState): void;
};

/**
 * The fixture on studio's engine as a fresh start shows it from the view it kept: the bots and
 * tasks with nothing live, the chat's words only (`chat`), no list read and no connection yet,
 * waiting `waited` ms with `failed` tries failed. The live state is put aside for `live` below.
 * With `place`, the reader was at that kept message (by its index), `offset` px from the line.
 */
async function reopen(
  page: Page,
  chat = true,
  waited = 0,
  failed = 0,
  query = "",
  place: { index: number; offset: number } | null = null,
) {
  const saved = {
    key: KEY,
    chat,
    wait: { since: NOW.getTime() - waited, failed },
    at: NOW.getTime() - 5 * 60_000,
    place,
  };
  const restore = ({ key, chat, wait, at, place }: typeof saved) => {
    function prepare(fixture: Fixture) {
      fixture.setState((state) => {
        (window as unknown as { liveState: ClawtrateState }).liveState = state;
        const kept = state.transcripts[key]!;
        const words = kept.items
          .filter((item) => item.role === "user" || item.role === "assistant")
          .map((item) => ({
            id: item.id,
            role: item.role,
            timestamp: item.timestamp,
            model: null,
            blocks: item.blocks.flatMap((block) =>
              block.kind === "text" ? [{ kind: "text" as const, text: block.text }] : [],
            ),
          }))
          .filter((item) => item.blocks.length > 0);
        return {
          ...state,
          tasksByBot: Object.fromEntries(
            Object.entries(state.tasksByBot).map(([bot, tasks]) => [
              bot,
              tasks.map(({ waitingFor: _, ...task }) => ({
                ...task,
                status: "idle" as const,
                unread: false,
                preview: null,
              })),
            ]),
          ),
          transcripts: chat
            ? {
                [key]: {
                  ...kept,
                  items: words,
                  runs: [],
                  outbox: [],
                  questions: [],
                  approvals: [],
                  live: null,
                  status: "ready" as const,
                },
              }
            : {},
          discovery: { ...state.discovery, tasksRead: null, botsRead: null },
          connection: {
            ...state.connection,
            status: "connecting" as const,
            canOperate: false,
            engine: true,
            computer: "studio",
            otherComputer: {
              name: "studio",
              host: "studio.example.net",
              current: true,
              here: "this Mac",
            },
            wait,
            saved: {
              at,
              // The open task is held until its own read, its words kept or not.
              tasks: [key],
              url: state.connection.gatewayUrl,
              ...(place ? { place: { item: words[place.index]!.id, offset: place.offset } } : {}),
            },
          },
        };
      });
    }
    if (!chat)
      return prepare((window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture);
    Object.defineProperty(window, "clawtrateFixture", {
      configurable: true,
      set(fixture: Fixture) {
        Object.defineProperty(window, "clawtrateFixture", {
          value: fixture,
          configurable: true,
          writable: true,
        });
        prepare(fixture);
      },
    });
  };
  // With kept words, draw the saved view first. Drawing the live chat first
  // would leave this window with a newer reading position than the saved one.
  if (chat) await page.addInitScript(restore, saved);
  await openFixture(
    page,
    `scene=main&${OTTO_DISK}&access=admin&panel=closed&other=connected${query}`,
  );
  // Without kept words, let the fixture finish its automatic first read before
  // removing the transcript, or that read would fill the empty chat.
  if (!chat) await page.evaluate(restore, saved);
}

/** The machine answers: connected, then its bot list, then this task's own read. */
async function answer(page: Page, step: "connected" | "listed" | "current") {
  await page.evaluate(
    ({ key, step }) => {
      const fixture = (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture;
      const live = (window as unknown as { liveState: ClawtrateState }).liveState;
      fixture.setState((state): ClawtrateState => {
        // Still studio's engine, as it answers.
        const connection = {
          ...live.connection,
          engine: true as const,
          computer: "studio",
          otherComputer: state.connection.otherComputer!,
          saved: state.connection.saved!,
        };
        if (step === "connected") return { ...state, connection };
        if (step === "listed")
          return {
            ...state,
            bots: live.bots,
            tasksByBot: live.tasksByBot,
            discovery: live.discovery,
            connection,
          };
        const { saved: _, ...current } = connection;
        // A message more than the kept chat had, at its end.
        const own = live.transcripts[key]!;
        const more = {
          id: "fresh-reply",
          role: "assistant" as const,
          timestamp: own.items.at(-1)!.timestamp,
          model: null,
          blocks: [{ kind: "text" as const, text: "All four are ready for review." }],
        };
        return {
          ...state,
          transcripts: { ...state.transcripts, [key]: { ...own, items: [...own.items, more] } },
          connection: current,
        };
      });
    },
    { key: KEY, step },
  );
}

/** The conversation at phone width, which shows one pane at a time. */
const conversation = (page: Page) => page.getByRole("region", { name: "Conversation" });

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`Reopen the last view at ${size.name}`, () => {
    test.use(contextFor(size));

    test("F-003 F-104: the kept chat at once, its bot at work over it, with no cover, warning or empty list", async ({
      page,
    }) => {
      await reopen(page);
      const chat = conversation(page);
      await expect(chat).toBeVisible();
      await expect(chat.locator(".msg").first()).toBeVisible();
      await expect(page.getByTestId("other-screen")).toHaveCount(0);
      // The wait, calm, over the kept chat: as over any chat while the engine is away.
      const strip = page.getByTestId("status-strip");
      await expect(strip).toHaveAttribute("data-scene", "");
      await expect(strip.locator("strong")).toHaveText("Connecting to studio…");
      await expect(
        page.getByText(/Reconnecting|Can't reach|No bots|Loading your bots/),
      ).toHaveCount(0);
      if (size.phone) {
        // Beside the chat's title where there is no rail.
        const word = chat.locator(".title-pill-sync");
        await expect(word).toHaveText("Syncing…");
        await expect(word).toHaveAttribute("title", /^Last synced at /);
        await expect(chat.locator(".title-pill")).toHaveAccessibleDescription(
          /^Syncing… Last synced at /,
        );
      } else {
        // The rail's foot says that it connects, with when it was last confirmed.
        const foot = page.getByRole("button", {
          name: /^studio, connecting\. Last synced at /,
        });
        await expect(foot).toContainText("Connecting…");
        await expect(foot).toHaveAttribute("title", /^Last synced at /);
        await expect(foot.locator(".status-dot")).toHaveAttribute("data-status", "busy");
      }
      await picture(page, `reopen-saved-dark-${size.name}.png`);
    });

    test("F-287: Send is held with its reason while the chat syncs, the draft kept", async ({
      page,
    }) => {
      await reopen(page);
      const field = page.getByTestId("composer-input");
      await field.fill(DRAFT);
      await field.press("Enter");
      await expect(field).toHaveValue(DRAFT);
      const send = page.getByTestId("send");
      await expect(send).toBeDisabled();
      await expect(send).toHaveAttribute("title", HOLD);
      await expect(send).toHaveAccessibleDescription(HOLD);
      await expect(field).toHaveAccessibleDescription(HOLD);
      // No line of its own in the chat.
      await expect(conversation(page).getByText(HOLD).filter({ visible: true })).toHaveCount(0);
      await picture(page, `reopen-send-held-dark-${size.name}.png`);
    });

    test("F-150: over the kept chat, a long wait stays calm while the host tries, and once it gave up, it can't reach it, with Try again", async ({
      page,
    }) => {
      // A long wait while the host still tries: the calm wait, no card.
      await reopen(page, true, 3 * 60_000, 5);
      const strip = page.getByTestId("status-strip");
      await expect(strip.locator("strong")).toHaveText("Still connecting to studio…");
      await expect(strip).toHaveAttribute("data-scene", "");
      await page.evaluate(() =>
        (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.setState((state) => ({
          ...state,
          connection: {
            ...state.connection,
            wait: { ...state.connection.wait!, gaveUp: { why: "unreachable" } },
          },
        })),
      );
      await expect(strip).toContainText("Can't reach studio");
      await expect(strip).toContainText(
        "Check that studio is awake with Clawtrate open, and online.",
      );
      await expect(strip.getByRole("button")).toHaveText(["Try again"]);
      await expect(page.getByTestId("saved-wait")).toHaveCount(0);
      await expect(conversation(page).locator(".msg").first()).toBeVisible();
      // Nothing tries: the rail's foot says so, not that it syncs.
      if (!size.phone)
        await expect(page.getByRole("button", { name: /^studio, not connected\./ })).toBeVisible();
      // Settings stays there, in the rail beside it (on a phone, in the list a step back).
      if (!size.phone) await expect(page.getByRole("button", { name: /^Settings/ })).toBeVisible();
      await picture(page, `reopen-still-connecting-dark-${size.name}.png`);
    });

    test("F-003: a kept sidebar whose chat has no kept text says it is loading its messages, alone", async ({
      page,
    }) => {
      await reopen(page, false);
      const empty = conversation(page).locator(".empty");
      await expect(empty.getByRole("heading")).toHaveText("Loading messages…");
      await expect(empty.locator(".avatar")).toBeVisible();
      await expect(empty.locator("p")).toHaveCount(0);
      await expect(
        conversation(page).getByText(/Waiting for|when the connection returns/),
      ).toHaveCount(0);
      await expect(page.getByTestId("composer-input")).toBeEditable();
      await expect(page.getByTestId("other-screen")).toHaveCount(0);
      if (!size.phone) await expect(page.getByTestId("bot-list")).toContainText("Otto");
      await picture(page, `reopen-no-text-dark-${size.name}.png`);
    });
  });
}

test.describe("The reader's place through the restore", () => {
  test.use(contextFor(SIZES[0]!));

  /** Where the turn `item` is drawn from the transcript's top, and whether it is in view. */
  const where = (page: Page, item: string) =>
    page.evaluate((item) => {
      const scroller = document.querySelector<HTMLElement>('[data-testid="transcript"]')!;
      const turn = scroller.querySelector(`[data-item="${CSS.escape(item)}"]`)!;
      const box = scroller.getBoundingClientRect();
      const top = turn.getBoundingClientRect().top - box.top;
      return { top: Math.round(top), inView: top >= 0 && top < box.height };
    }, item);
  const keptId = (page: Page, index: number) =>
    page.evaluate(
      ({ key, index }) => {
        const fixture = window as unknown as { liveState: ClawtrateState };
        const words = fixture.liveState.transcripts[key]!.items.filter(
          (item) =>
            (item.role === "user" || item.role === "assistant") &&
            item.blocks.some((block) => block.kind === "text"),
        );
        return words[index]!.id;
      },
      { key: KEY, index },
    );

  test("F-104: a chat read part way opens at that message, which stays as the live chat comes", async ({
    page,
  }) => {
    await reopen(page, true, 0, 0, "", { index: 1, offset: -20 });
    const item = await keptId(page, 1);
    const kept = await where(page, item);
    expect(kept.inView).toBe(true);
    // Not at the end: the latest kept message is out of view.
    await expect(page.getByText("All four are ready for review.")).toHaveCount(0);
    for (const step of ["connected", "listed", "current"] as const) await answer(page, step);
    await expect(page.getByText("All four are ready for review.")).toBeAttached();
    const live = await where(page, item);
    expect(live.inView).toBe(true);
    expect(Math.abs(live.top - kept.top)).toBeLessThanOrEqual(2);
    await expect(page.getByText("All four are ready for review.")).not.toBeInViewport();
  });

  test("#3090: a chat of hundreds of messages read far back opens at that message, which stays as the older ones are drawn", async ({
    page,
  }) => {
    await reopen(page, true, 0, 0, "&long=1000", { index: 500, offset: -20 });
    expect((await where(page, await keptId(page, 500))).inView).toBe(true);
    // Read in every frame as it is painted. Between two frames the browser can have laid out older
    // messages the chat has yet to make room for: a place read there is one nobody sees.
    await markReadingLine(page);
    await watchReadingLine(page);
    await expect(page.getByTestId("transcript-turn")).toHaveCount(1000, { timeout: 20_000 });
    await settle(page);
    const { samples } = await readingLineSamples(page);
    expect(samples.length).toBeGreaterThan(0);
    expect(Math.max(...samples) - Math.min(...samples)).toBeLessThanOrEqual(4);
  });

  test("F-104: a chat read at its end opens there, and follows what comes live", async ({
    page,
  }) => {
    await reopen(page);
    await answer(page, "connected");
    await answer(page, "listed");
    await answer(page, "current");
    await expect(page.getByText("All four are ready for review.")).toBeInViewport();
  });
});

test.describe("The draft through the restore", () => {
  test.use(contextFor(SIZES[0]!));

  test("F-287 F-003: with no kept words, nothing is sent until the chat's own history answers", async ({
    page,
  }) => {
    await page.addInitScript(() => {
      const seen = new Set<string>();
      (window as unknown as { flashes: Set<string> }).flashes = seen;
      new MutationObserver(() => {
        if (document.querySelector('[aria-label="Loading conversation"]')) seen.add("skeleton");
        // The calm wait is no flash: a warning is.
        if (document.querySelector(".status-strip:not([data-scene])")) seen.add("strip");
      }).observe(document, { subtree: true, childList: true });
    });
    await reopen(page, false);
    // From the kept view on: the fixture's own start is not the app's reopening.
    await page.evaluate(() => (window as unknown as { flashes: Set<string> }).flashes.clear());
    const field = page.getByTestId("composer-input");
    const send = page.getByTestId("send");
    const sent = conversation(page).locator('.msg[data-role="user"]').filter({ hasText: DRAFT });
    const loading = conversation(page).getByRole("heading", { name: "Loading messages…" });
    await field.fill(DRAFT);
    for (const step of ["connected", "listed"] as const) {
      await answer(page, step);
      await field.press("Enter");
      await expect(loading).toBeVisible();
      await expect(send).toBeDisabled();
      await expect(field).toHaveValue(DRAFT);
    }
    await answer(page, "current");
    await expect(loading).toHaveCount(0);
    await expect(send).toBeEnabled();
    await expect(sent).toHaveCount(0);
    await send.click();
    await expect(sent).toHaveCount(1);
    expect(
      await page.evaluate(() => [...(window as unknown as { flashes: Set<string> }).flashes]),
    ).toEqual([]);
  });

  test("F-003: New stays in its place, dimmed, until the machine is live", async ({ page }) => {
    await reopen(page);
    const plus = page.getByTestId("plus");
    // Its neighbour in the bots' heading.
    const search = page
      .getByTestId("plus")
      .locator("..")
      .getByRole("button", { name: /^Sort bots/ });
    await expect(plus).toBeDisabled();
    const [plusAt, searchAt] = [await plus.boundingBox(), await search.boundingBox()];
    await plus.click({ force: true });
    await expect(page.getByTestId("new-bot")).toHaveCount(0);
    for (const step of ["connected", "listed", "current"] as const) await answer(page, step);
    await expect(plus).toBeEnabled();
    expect(await plus.boundingBox()).toEqual(plusAt);
    expect(await search.boundingBox()).toEqual(searchAt);
  });

  test("F-104: a place not yet sent goes to the host when the reader leaves the chat", async ({
    page,
  }) => {
    await reopen(page);
    for (const step of ["connected", "listed", "current"] as const) await answer(page, step);
    await page.getByTestId("transcript").evaluate((scroller) => {
      scroller.scrollTop = 0;
    });
    // Another task at once, before the wait is over.
    await page.getByRole("button", { name: /^Weekly backup check/ }).click();
    const places = await page.evaluate(
      (key) =>
        (
          window as unknown as { clawtrateFixture: { sent: { type: string; key?: string }[] } }
        ).clawtrateFixture.sent.filter((each) => each.type === "keepPlace" && each.key === key),
      KEY,
    );
    expect(places.at(-1)).toMatchObject({ type: "keepPlace", key: KEY });
    expect((places.at(-1) as unknown as { item: string | null }).item).not.toBeNull();
  });

  test("F-287 F-003: nothing is sent until the task is current and Send is pressed, once", async ({
    page,
  }) => {
    await reopen(page);
    const field = page.getByTestId("composer-input");
    const send = page.getByTestId("send");
    const sent = conversation(page).locator('.msg[data-role="user"]').filter({ hasText: DRAFT });
    await field.fill(DRAFT);
    await field.press("Enter");
    await expect(field).toHaveValue(DRAFT);
    // The connection, then the bot list: still nothing sent, and Send still says why.
    for (const step of ["connected", "listed"] as const) {
      await answer(page, step);
      await expect(send).toBeDisabled();
      await expect(send).toHaveAccessibleDescription(HOLD);
      await expect(field).toHaveValue(DRAFT);
      await expect(field).toBeFocused();
    }
    // The task's own read: Send as usual, and still nothing sent by itself.
    await answer(page, "current");
    await expect(send).toBeEnabled();
    await expect(field).not.toHaveAccessibleDescription(HOLD);
    await expect(field).toHaveValue(DRAFT);
    await expect(sent).toHaveCount(0);
    await send.click();
    await expect(sent).toHaveCount(1);
    await expect(field).toHaveValue("");
    // A later drop of the established chat is the usual one: its strip, and nothing sent again.
    await page.evaluate(() =>
      (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.setState((state) => ({
        ...state,
        connection: { ...state.connection, status: "reconnecting", retryAt: null },
      })),
    );
    await expect(page.locator(".status-strip")).toContainText("Connecting to studio…");
    await expect(sent).toHaveCount(1);
  });

  test("F-231: restarting for an update over a kept view, the updater stays in front", async ({
    page,
  }) => {
    await reopen(page, true, 0, 0, "&updates=handing-off");
    await expect(page.getByTestId("restarting")).toBeVisible();
    await expect(conversation(page).locator(".msg").first()).toBeAttached();
  });
});
