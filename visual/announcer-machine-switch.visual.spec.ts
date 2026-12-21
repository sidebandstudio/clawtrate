// The hidden live regions across a change of machine (#2652), dark at 1440 and at phone width: on
// a confirmed switch to another engine, nothing said on the one before is left to be read: the
// conversation's region, the note "Show in chat" leaves, and the work pane's are emptied, and a
// late answer to a press made before says nothing. A reconnect, or the same engine at another
// address, keeps what was said, and what is said after it. Every name is made up.
import { test, type Page } from "@playwright/test";
import type { ClawtrateState } from "../packages/core/src/index.ts";
import { contextFor, expect, openFixture, OTTO_DISK, SIZES } from "./fixture.ts";
import { FILES, openRow } from "./files-helpers.ts";
import { spokenLines, watchLiveRegions } from "./live-regions.ts";

type Fixture = {
  setState(change: (state: ClawtrateState) => ClawtrateState): void;
  getState(): ClawtrateState;
  invoke(command: { type: string }): Promise<unknown>;
  sent: { type: string }[];
};

const STARTED = "Started as a new task";
const START_NEW = "ControlOrMeta+Shift+Enter";
const announcer = (page: Page) => page.getByTestId("announcer");
const chatNote = (page: Page) => page.getByTestId("chat-link-announcer");
const field = (page: Page) => page.getByTestId("composer-input");

/** Machine A as the window first saw it, for the way back. */
const keepA = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as { clawtrateFixture: Fixture; machineA?: ClawtrateState };
    w.machineA = w.clawtrateFixture.getState();
  });

/** Machine B connected, as the host's snapshot after its welcome: its own id and address. */
const toMachineB = (page: Page) =>
  page.evaluate(() => {
    (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.setState((state) => ({
      ...state,
      connection: {
        ...state.connection,
        status: "connected",
        gatewayId: "engine-orchard",
        gatewayUrl: "ws://127.0.0.1:54722/ws",
        target: state.connection.target + 101,
      },
    }));
  });

/** Back on machine A, as it was. */
const toMachineA = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as { clawtrateFixture: Fixture; machineA: ClawtrateState };
    w.clawtrateFixture.setState((state) => ({
      ...state,
      connection: { ...w.machineA.connection, target: state.connection.target + 1 },
    }));
  });

const setConnection = (page: Page, change: Partial<ClawtrateState["connection"]>) =>
  page.evaluate((change) => {
    (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.setState((state) => ({
      ...state,
      connection: { ...state.connection, ...change },
    }));
  }, change);

/**
 * The host takes the next new task at once; its answer to this window waits for `releaseStart()`.
 * A new task after it is answered as ever.
 */
const holdStart = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as { clawtrateFixture: Fixture; releaseStart?: () => void };
    const invoke = w.clawtrateFixture.invoke.bind(w.clawtrateFixture);
    let held = false;
    w.clawtrateFixture.invoke = (command) => {
      if (command.type !== "createTask" || held) return invoke(command);
      held = true;
      const answer = invoke(command);
      return new Promise((resolve, reject) => {
        w.releaseStart = () => void answer.then(resolve, reject);
      });
    };
  });
const releaseStart = (page: Page) =>
  page.evaluate(() => (window as unknown as { releaseStart: () => void }).releaseStart());

/** The commands of kinds that write, sent from `from` on. */
const writesSince = (page: Page, from: number) =>
  page.evaluate(
    (from) =>
      (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.sent
        .slice(from)
        .map((each) => each.type)
        .filter((type) => ["createTask", "sendMessage", "stopRun", "closeSession"].includes(type)),
    from,
  );
const sentCount = (page: Page) =>
  page.evaluate(
    () => (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.sent.length,
  );

/** Two frames: what a change drew, and the announcers' own frame after it. */
const frames = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
  );

/**
 * From now on, the page's animation frames wait: each one asked for is kept, unrun, until
 * `runFrames`; one cancelled meanwhile is dropped, as the browser drops it.
 */
const holdFrames = (page: Page) =>
  page.evaluate(() => {
    type Held = { holding: boolean; frames: Map<number, FrameRequestCallback> };
    const w = window as unknown as { held?: Held };
    const real = window.requestAnimationFrame.bind(window);
    const cancel = window.cancelAnimationFrame.bind(window);
    const held: Held = { holding: true, frames: new Map() };
    w.held = held;
    let next = 1_000_000_000;
    window.requestAnimationFrame = (callback) => {
      if (!held.holding) return real(callback);
      held.frames.set(next, callback);
      return next++;
    };
    window.cancelAnimationFrame = (id) => {
      if (!held.frames.delete(id)) cancel(id);
    };
  });
/** Frames run as ever from now on; those kept stay kept, for `runFrames`. */
const resumeFrames = (page: Page) =>
  page.evaluate(() => {
    (window as unknown as { held: { holding: boolean } }).held.holding = false;
  });
/** The kept frames run, in the order they were asked for; frames run as ever from now on. */
const runFrames = (page: Page) =>
  page.evaluate(() => {
    const { held } = window as unknown as {
      held: { holding: boolean; frames: Map<number, FrameRequestCallback> };
    };
    held.holding = false;
    const kept = [...held.frames.values()];
    held.frames.clear();
    for (const callback of kept) callback(performance.now());
  });
/** What a change set going has been drawn: a turn of the page's own tasks, twice. */
const settle = (page: Page) =>
  page.evaluate(
    () => new Promise<void>((done) => setTimeout(() => setTimeout(() => done(), 0), 0)),
  );

/** A message opened from search: "Opened ‹task›, at the user message of Nov 16". */
const OPENED = "Opened Disk almost full on the media box, at the user message of Nov 16";
async function openFromSearch(page: Page) {
  await page.keyboard.press("ControlOrMeta+K");
  await page.keyboard.type("clear the transcode");
  await page
    .getByTestId("search-palette")
    .getByTestId("search-group-messages")
    .getByRole("option")
    .filter({ hasText: "· You to Otto" })
    .click();
}
const SEARCH = "scene=main&bot=pip&task=agent:pip:week&search=on&access=admin";
/** A file Otto wrote, open in the pane, with its step's "Show in chat". */
const STEP_FILE = `${FILES}&files=loaded&commands=show&search=on&access=admin`;
const SHOWING = "Showing the step in the chat";
async function openStepFile(page: Page) {
  await openRow(page, "disk-2026-11-16.md");
  await expect(page.locator(".reader-source")).toContainText("Written by Otto");
}
const showInChat = (page: Page) =>
  page.locator(".reader-source").getByRole("button", { name: "Show in chat" }).click();

/** A new task started from the message box: the conversation says it once it is confirmed. */
async function startNew(page: Page) {
  await field(page).fill("Look at the printer instead");
  await page.keyboard.press(START_NEW);
}

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`The live regions across a change of machine at ${size.name}`, () => {
    test.use(contextFor(size));

    test("said on A, then B confirmed: the conversation's region and the Show in chat note hold nothing of A; nothing is written", async ({
      page,
    }) => {
      await openFixture(page, "scene=main&bot=pip&task=agent:pip:week&search=on&access=admin");
      await keepA(page);
      // The note: a message opened from search, in its conversation.
      await page.keyboard.press("ControlOrMeta+K");
      await page.keyboard.type("clear the transcode");
      const palette = page.getByTestId("search-palette");
      await palette
        .getByTestId("search-group-messages")
        .getByRole("option")
        .filter({ hasText: "· You to Otto" })
        .click();
      await expect(chatNote(page)).toHaveText(
        "Opened Disk almost full on the media box, at the user message of Nov 16",
      );
      await startNew(page);
      await expect(announcer(page)).toHaveText(STARTED);
      const before = await sentCount(page);
      await toMachineB(page);
      await expect(announcer(page)).toHaveText("");
      await expect(chatNote(page)).toHaveText("");
      await frames(page);
      await expect(announcer(page)).toHaveText("");
      expect(await writesSince(page, before)).toEqual([]);
    });

    test("a new task's answer from A comes after B is confirmed: B's region says nothing of it", async ({
      page,
    }) => {
      await openFixture(page, `scene=main&${OTTO_DISK}&access=admin&panel=closed`);
      await keepA(page);
      await watchLiveRegions(page);
      await holdStart(page);
      await startNew(page);
      await expect(field(page)).toHaveValue("");
      await toMachineB(page);
      await releaseStart(page);
      await frames(page);
      await frames(page);
      await expect(announcer(page)).toHaveText("");
      expect(await spokenLines(page)).not.toContain(STARTED);
    });

    test("A to B to A: what A said before does not come back", async ({ page }) => {
      await openFixture(page, `scene=main&${OTTO_DISK}&access=admin&panel=closed`);
      await keepA(page);
      await watchLiveRegions(page);
      await startNew(page);
      await expect(announcer(page)).toHaveText(STARTED);
      await toMachineB(page);
      await expect(announcer(page)).toHaveText("");
      await toMachineA(page);
      await frames(page);
      await expect(announcer(page)).toHaveText("");
      expect((await spokenLines(page)).filter((words) => words === STARTED)).toHaveLength(1);
    });

    test("a reconnect to A, or A at another address: what was said stays, and what is said after is said", async ({
      page,
    }) => {
      await openFixture(page, `scene=main&${OTTO_DISK}&access=admin&panel=closed`);
      await startNew(page);
      await expect(announcer(page)).toHaveText(STARTED);
      // The same engine at another address: nothing changes.
      const at = await page.evaluate(
        () =>
          (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.getState()
            .connection,
      );
      await setConnection(page, {
        gatewayUrl: "ws://127.0.0.1:54999/ws",
        target: at.target + 1,
      });
      await frames(page);
      await expect(announcer(page)).toHaveText(STARTED);
      // A reconnect to it: said as a reconnect, never emptied.
      await setConnection(page, { status: "reconnecting" });
      await expect(announcer(page)).toHaveText("Reconnecting");
      await setConnection(page, { status: "connected", target: at.target + 2 });
      await expect(announcer(page)).toHaveText("Connected");
      // Said after it, and kept.
      await startNew(page);
      await expect(announcer(page)).toHaveText(STARTED);
      await frames(page);
      await expect(announcer(page)).toHaveText(STARTED);
    });

    test("the work pane's region: said on A, then B confirmed, it holds nothing of A", async ({
      page,
    }) => {
      await openFixture(page, `${FILES}&files=loaded`);
      await openRow(page, "usage.png");
      await Promise.all([
        page.waitForEvent("download"),
        page.getByRole("button", { name: "Save usage.png" }).click(),
      ]);
      await expect(page.getByTestId("work-announcer")).toHaveText("Downloaded usage.png");
      await toMachineB(page);
      await expect(page.getByTestId("work-announcer")).toHaveText("");
    });

    test("a new task's answer from the first A, released after A to B to A, is never said; the second A's own line stays", async ({
      page,
    }) => {
      await openFixture(page, `scene=main&${OTTO_DISK}&access=admin&panel=closed`);
      await keepA(page);
      await holdStart(page);
      await startNew(page);
      await expect(field(page)).toHaveValue("");
      await watchLiveRegions(page);
      await toMachineB(page);
      await toMachineA(page);
      await settle(page);
      // The second A's own: a new task, answered at once.
      await startNew(page);
      await expect(announcer(page)).toHaveText(STARTED);
      await releaseStart(page);
      await frames(page);
      await frames(page);
      await expect(announcer(page)).toHaveText(STARTED);
      expect(await spokenLines(page)).toEqual([STARTED]);
    });

    test("a search's reveal begun on A, its frame after B is confirmed: the note says nothing of A", async ({
      page,
    }) => {
      await openFixture(page, SEARCH);
      await watchLiveRegions(page);
      await holdFrames(page);
      await openFromSearch(page);
      await settle(page);
      await toMachineB(page);
      await settle(page);
      await runFrames(page);
      await frames(page);
      await frames(page);
      await expect(chatNote(page)).toHaveText("");
      expect(await spokenLines(page)).not.toContain(OPENED);
    });

    test("a search's reveal begun on A, A to B to A before its frame: the note says nothing of it", async ({
      page,
    }) => {
      await openFixture(page, SEARCH);
      await keepA(page);
      await watchLiveRegions(page);
      await holdFrames(page);
      await openFromSearch(page);
      await settle(page);
      await toMachineB(page);
      await settle(page);
      await toMachineA(page);
      await settle(page);
      await runFrames(page);
      await frames(page);
      await frames(page);
      await expect(chatNote(page)).toHaveText("");
      expect(await spokenLines(page)).not.toContain(OPENED);
    });

    test("Show in chat pressed on A, its delayed reveal after B is confirmed: the note says nothing of A", async ({
      page,
    }) => {
      await openFixture(page, STEP_FILE);
      await openStepFile(page);
      await watchLiveRegions(page);
      await holdFrames(page);
      await showInChat(page);
      await settle(page);
      await toMachineB(page);
      await settle(page);
      await runFrames(page);
      await frames(page);
      await frames(page);
      await expect(chatNote(page)).toHaveText("");
      expect(await spokenLines(page)).not.toContain(SHOWING);
    });

    test("Show in chat pressed on A, its delayed reveal after B has said its own line: B's line stays", async ({
      page,
    }) => {
      await openFixture(page, STEP_FILE);
      await openStepFile(page);
      await watchLiveRegions(page);
      await holdFrames(page);
      await showInChat(page);
      await settle(page);
      await resumeFrames(page);
      await toMachineB(page);
      await settle(page);
      // B's own line: a message opened from search there.
      await openFromSearch(page);
      await expect(chatNote(page)).toHaveText(OPENED);
      await runFrames(page);
      await frames(page);
      await frames(page);
      await expect(chatNote(page)).toHaveText(OPENED);
      expect(await spokenLines(page)).not.toContain(SHOWING);
    });

    test("a reconnect, or A at another address, while a reveal waits: it is said as ever", async ({
      page,
    }) => {
      await openFixture(page, SEARCH);
      const at = await page.evaluate(
        () =>
          (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.getState()
            .connection,
      );
      // A search's reveal across A at another address.
      await holdFrames(page);
      await openFromSearch(page);
      await settle(page);
      await setConnection(page, { gatewayUrl: "ws://127.0.0.1:54999/ws", target: at.target + 1 });
      await settle(page);
      await runFrames(page);
      await expect(chatNote(page)).toHaveText(OPENED);
      // Again, across a reconnect to it.
      await openFixture(page, SEARCH);
      await holdFrames(page);
      await openFromSearch(page);
      await settle(page);
      await setConnection(page, { status: "reconnecting" });
      await settle(page);
      await setConnection(page, { status: "connected", target: at.target + 2 });
      await settle(page);
      await runFrames(page);
      await expect(chatNote(page)).toHaveText(OPENED);
    });

    test("Show in chat pressed on A, A at another address before its delayed reveal: it is said as ever", async ({
      page,
    }) => {
      await openFixture(page, STEP_FILE);
      await openStepFile(page);
      const at = await page.evaluate(
        () =>
          (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.getState()
            .connection,
      );
      await holdFrames(page);
      await showInChat(page);
      await settle(page);
      await setConnection(page, { gatewayUrl: "ws://127.0.0.1:54999/ws", target: at.target + 1 });
      await settle(page);
      await runFrames(page);
      await expect(chatNote(page)).toHaveText(SHOWING);
    });

    for (const away of [true, false])
      test(`Show in chat pressed on A, ${away ? "B confirmed in the same turn of the page's tasks: nothing of A is said" : "no switch: it is said as ever"}`, async ({
        page,
      }) => {
        await openFixture(page, STEP_FILE);
        await openStepFile(page);
        await watchLiveRegions(page);
        const show = page.locator(".reader-source").getByRole("button", { name: "Show in chat" });
        await expect(show).toBeEnabled();
        // The press, and B's welcome straight after it, before any frame of the page's.
        await show.evaluate((button: HTMLElement, away) => {
          button.click();
          if (!away) return;
          queueMicrotask(() =>
            (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.setState(
              (state) => ({
                ...state,
                connection: {
                  ...state.connection,
                  status: "connected",
                  gatewayId: "engine-orchard",
                  gatewayUrl: "ws://127.0.0.1:54722/ws",
                  target: state.connection.target + 101,
                },
              }),
            ),
          );
        }, away);
        await frames(page);
        await frames(page);
        await frames(page);
        expect((await spokenLines(page)).filter((words) => words === SHOWING)).toEqual(
          away ? [] : [SHOWING],
        );
        await expect(chatNote(page)).toHaveText(away ? "" : SHOWING);
      });

    for (const away of [true, false])
      test(`a message opened from search on A, ${away ? "B confirmed as it lands: nothing of A is said" : "no switch: it is said as ever"}`, async ({
        page,
      }) => {
        await openFixture(page, SEARCH);
        await watchLiveRegions(page);
        await page.keyboard.press("ControlOrMeta+K");
        await page.keyboard.type("clear the transcode");
        const option = page
          .getByTestId("search-palette")
          .getByTestId("search-group-messages")
          .getByRole("option")
          .filter({ hasText: "· You to Otto" });
        await expect(option).toBeVisible();
        // B's welcome straight after the message lands, before the note's frame.
        await page.evaluate((away) => {
          const w = window as unknown as { clawtrateFixture: Fixture; landed?: boolean };
          const watch = new MutationObserver((changes) => {
            if (
              !changes.some((change) => (change.target as HTMLElement).dataset.found !== undefined)
            )
              return;
            w.landed = true;
            watch.disconnect();
            if (!away) return;
            queueMicrotask(() =>
              w.clawtrateFixture.setState((state) => ({
                ...state,
                connection: {
                  ...state.connection,
                  status: "connected",
                  gatewayId: "engine-orchard",
                  gatewayUrl: "ws://127.0.0.1:54722/ws",
                  target: state.connection.target + 101,
                },
              })),
            );
          });
          watch.observe(document, { subtree: true, attributeFilter: ["data-found"] });
        }, away);
        await option.click();
        await page.waitForFunction(() => (window as { landed?: boolean }).landed === true);
        await frames(page);
        await frames(page);
        expect((await spokenLines(page)).filter((words) => words === OPENED)).toEqual(
          away ? [] : [OPENED],
        );
        await expect(chatNote(page)).toHaveText(away ? "" : OPENED);
      });

    test("the work pane's line from A, its frame after A to B to A: never said", async ({
      page,
    }) => {
      await openFixture(page, `${FILES}&files=loaded`);
      await keepA(page);
      await openRow(page, "usage.png");
      await watchLiveRegions(page);
      await holdFrames(page);
      await Promise.all([
        page.waitForEvent("download"),
        page.getByRole("button", { name: "Save usage.png" }).click(),
      ]);
      await settle(page);
      await toMachineB(page);
      await settle(page);
      await toMachineA(page);
      await settle(page);
      await runFrames(page);
      await frames(page);
      await frames(page);
      await expect(page.getByTestId("work-announcer")).toHaveText("");
      expect(await spokenLines(page)).not.toContain("Downloaded usage.png");
    });
  });
}
