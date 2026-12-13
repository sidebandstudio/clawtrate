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

/** The host takes a new task at once; its answer to this window waits for `releaseStart()`. */
const holdStart = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as { clawtrateFixture: Fixture; releaseStart?: () => void };
    const invoke = w.clawtrateFixture.invoke.bind(w.clawtrateFixture);
    w.clawtrateFixture.invoke = (command) => {
      if (command.type !== "createTask") return invoke(command);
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
        .filter({ hasText: "· User" })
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
        page.getByRole("button", { name: "Download usage.png" }).click(),
      ]);
      await expect(page.getByTestId("work-announcer")).toHaveText("Downloaded usage.png");
      await toMachineB(page);
      await expect(page.getByTestId("work-announcer")).toHaveText("");
    });
  });
}
