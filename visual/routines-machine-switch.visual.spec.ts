// Routines across a change of machine (#2626), through the mounted app: on a confirmed change of
// engine with Routines open, the new machine's Routines home, with nothing of the old one's page,
// editor, filter, run or late read, even where both machines have a routine of the same id. A
// reconnect, or the same engine at another address, keeps the page and never says "deleted";
// "deleted" is said on the owning engine's own word. Nothing is written by any of it.
import type { ClawtrateState, ConnectionState } from "../packages/core/src/index.ts";
import { expect, test, type Page } from "@playwright/test";
import { contextFor, openFixture, SIZES } from "./fixture.ts";
import { onEngine } from "./routines-helpers.ts";

const ADMIN = "scene=main&routines=on&access=admin";
const view = (page: Page) => page.getByTestId("routines-view");
const editor = (page: Page) => page.getByTestId("routine-editor");
const row = (page: Page, name: string) =>
  view(page).getByTestId("routine-row").filter({ hasText: name });
const heading = (page: Page, name: string) => view(page).getByRole("heading", { name });

/** Every routine write the app can ask of the host. */
const WRITES = [
  "createRoutine",
  "updateRoutine",
  "setRoutineEnabled",
  "runRoutineNow",
  "removeRoutine",
];

type Fixture = {
  setState(change: (state: ClawtrateState) => ClawtrateState): void;
  getState(): ClawtrateState;
  sent: { type: string }[];
};

const writes = (page: Page) =>
  page.evaluate(
    (types) =>
      (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.sent
        .map((each) => each.type)
        .filter((type) => types.includes(type)),
    WRITES,
  );

async function openPage(page: Page, name: string, query = ADMIN) {
  await openFixture(page, query);
  await onEngine(page);
  await page.getByRole("button", { name: "Routines", exact: true }).click();
  await expect(view(page)).toBeVisible();
  // Machine A as the window first saw it, for the way back.
  await page.evaluate(() => {
    const w = window as unknown as { clawtrateFixture: Fixture; machineA?: ClawtrateState };
    w.machineA = w.clawtrateFixture.getState();
  });
  await row(page, name).locator(".r-row-main").click();
  await expect(heading(page, name)).toBeVisible();
}

/**
 * Machine B connected, as the host's snapshot after its welcome: its own id and address, and its
 * own routines: "missing" has none of A's ids, "same" has A's "Plan the week" id as its own
 * routine, with its own name and instruction.
 */
const toMachineB = (page: Page, routines: "missing" | "same") =>
  page.evaluate((routines) => {
    const w = window as unknown as { clawtrateFixture: Fixture; machineA: ClawtrateState };
    const week = w.machineA.routines.routines.find((each) => each.id === "routine-week")!;
    const orchard = {
      ...week,
      id: routines === "same" ? week.id : "routine-orchard",
      name: "Water the orchard",
      text: "Check the orchard beds.",
    };
    w.clawtrateFixture.setState((state) => ({
      ...state,
      connection: {
        ...state.connection,
        status: "connected",
        gatewayId: "engine-orchard",
        gatewayUrl: "ws://127.0.0.1:54722/ws",
        target: state.connection.target + 101,
      },
      routines: {
        ...state.routines,
        status: "loaded",
        routines: [orchard],
        omitted: 0,
        removed: null,
        revision: state.routines.revision + 1,
        listedOn: state.routines.listedOn + 101,
      },
    }));
  }, routines);

/** Back on machine A, as it was. */
const toMachineA = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as { clawtrateFixture: Fixture; machineA: ClawtrateState };
    w.clawtrateFixture.setState((state) => ({
      ...state,
      connection: { ...w.machineA.connection, target: state.connection.target + 1 },
      routines: { ...w.machineA.routines, listedOn: state.routines.listedOn + 1 },
    }));
  });

const setConnection = (page: Page, change: Partial<ConnectionState>) =>
  page.evaluate((change) => {
    (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.setState((state) => ({
      ...state,
      connection: { ...state.connection, ...change },
    }));
  }, change);

/** The routines list as the host now holds it, without `id`. */
const without = (page: Page, id: string) =>
  page.evaluate((id) => {
    (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.setState((state) => ({
      ...state,
      routines: {
        ...state.routines,
        routines: state.routines.routines.filter((each) => each.id !== id),
      },
    }));
  }, id);

/** The host takes a delete at once; its reply to this window waits for `releaseDelete()`. */
const holdDeleteReply = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as {
      clawtrateFixture: { invoke: (command: { type: string }) => Promise<unknown> };
      releaseDelete?: () => void;
    };
    const invoke = w.clawtrateFixture.invoke.bind(w.clawtrateFixture);
    w.clawtrateFixture.invoke = (command) => {
      if (command.type !== "removeRoutine") return invoke(command);
      const answer = invoke(command);
      return new Promise((resolve, reject) => {
        w.releaseDelete = () => void answer.then(resolve, reject);
      });
    };
  });

/** Deletes the routine whose page is open, from its More menu. */
async function deleteOpen(page: Page) {
  await view(page).getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Delete…" }).click();
  await page
    .getByTestId("routine-delete")
    .getByRole("button", { name: "Delete", exact: true })
    .click();
}

/** Routines left for the conversation, from its page or its home. */
async function closeRoutines(page: Page) {
  const toList = view(page).getByRole("button", { name: "Back to routines" });
  if (await toList.count()) await toList.first().click();
  await view(page).getByRole("button", { name: "Back to conversation" }).click();
  await expect(view(page)).toHaveCount(0);
}

const openRoutines = async (page: Page) => {
  await page.getByRole("button", { name: "Routines", exact: true }).click();
  await expect(view(page)).toBeVisible();
};

/** The new machine's Routines home: the list, with nothing of the page that was open. */
async function expectHomeWithout(page: Page, gone: string) {
  await expect(view(page)).toBeVisible();
  await expect(view(page).getByTestId("new-routine")).toBeVisible();
  await expect(heading(page, gone)).toHaveCount(0);
  await expect(view(page).getByTestId("routine-deleted")).toHaveCount(0);
  await expect(view(page).getByTestId("routine-actions")).toHaveCount(0);
  await expect(editor(page)).toHaveCount(0);
  await expect(view(page).getByText("Plan next week's dinners")).toHaveCount(0);
}

test.describe("Routines across a change of machine", () => {
  test.use(contextFor(SIZES.find((each) => each.name === "1440")!));

  test("A to B to A: each machine's own Routines home; no old page, editor or filter", async ({
    page,
  }) => {
    await openPage(page, "Plan the week");
    // An editor open on A's routine, words typed into it.
    await view(page).getByTestId("routine-actions").getByRole("button", { name: "Edit" }).click();
    await expect(editor(page)).toBeVisible();
    await editor(page).getByLabel("Name").fill("Plan the week, typed on A");

    await toMachineB(page, "missing");
    await expectHomeWithout(page, "Plan the week");
    await expect(row(page, "Water the orchard")).toHaveCount(1);
    await expect(row(page, "Plan the week")).toHaveCount(0);

    await toMachineA(page);
    await expectHomeWithout(page, "Plan the week");
    await expect(row(page, "Plan the week")).toHaveCount(1);
    await expect(page.getByText("Plan the week, typed on A")).toHaveCount(0);
    expect(await writes(page)).toEqual([]);
  });

  test("B holding a routine of the same id: B's own home, not A's page or B's routine", async ({
    page,
  }) => {
    await openPage(page, "Plan the week");
    await toMachineB(page, "same");
    await expectHomeWithout(page, "Plan the week");
    await expect(heading(page, "Water the orchard")).toHaveCount(0);
    await expect(row(page, "Water the orchard")).toHaveCount(1);
    expect(await writes(page)).toEqual([]);
  });

  test("a late read from A answers after the change: nothing of it shows on B", async ({
    page,
  }) => {
    await openPage(page, "Plan the week", `${ADMIN}&routinehold=routine-week`);
    await toMachineB(page, "same");
    await expectHomeWithout(page, "Plan the week");
    await page.evaluate(() =>
      (window as unknown as { releaseRoutineReads(): void }).releaseRoutineReads(),
    );
    await page.waitForTimeout(300);
    await expectHomeWithout(page, "Plan the week");
    await expect(view(page).getByTestId("run-list")).toHaveCount(0);
    await expect(view(page).getByTestId("run-row")).toHaveCount(0);
    expect(await writes(page)).toEqual([]);
  });

  test("a reconnect, or the same engine at another address, keeps the page and never says deleted", async ({
    page,
  }) => {
    await openPage(page, "Plan the week");
    const at = await page.evaluate(
      () =>
        (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.getState().connection,
    );
    await setConnection(page, { status: "reconnecting" });
    // A list without it, while away, is not the engine's word.
    await without(page, "routine-week");
    await expect(heading(page, "Plan the week")).toBeVisible();
    await expect(view(page).getByTestId("routine-deleted")).toHaveCount(0);
    // Back: the same engine on another port, its list with the routine again.
    await page.evaluate(
      ({ at }) => {
        const w = window as unknown as { clawtrateFixture: Fixture; machineA: ClawtrateState };
        w.clawtrateFixture.setState((state) => ({
          ...state,
          connection: {
            ...state.connection,
            status: "connected",
            gatewayId: at.gatewayId,
            gatewayUrl: "ws://127.0.0.1:61234/ws",
            target: at.target + 7,
          },
          routines: { ...w.machineA.routines, listedOn: state.routines.listedOn + 1 },
        }));
      },
      { at },
    );
    await expect(heading(page, "Plan the week")).toBeVisible();
    await expect(view(page).getByTestId("routine-actions")).toBeVisible();
    await expect(view(page).getByTestId("routine-deleted")).toHaveCount(0);
    expect(await writes(page)).toEqual([]);
  });

  /**
   * Ways Routines leaves the screen while A's delete is out and its confirmation waits (a person
   * can't close it then), B confirming meanwhile: a notification opening a conversation, and
   * Settings opened with its shortcut.
   */
  const LEAVES = {
    "left for a conversation a notification opened": async (
      page: Page,
      routines: "missing" | "same",
    ) => {
      await page.evaluate(() => {
        const w = window as unknown as {
          clawtrateFixture: Fixture;
          clawtrateNotifications: { choose(target: unknown): void };
        };
        const state = w.clawtrateFixture.getState();
        const task = state.tasksByBot["otto"]![0]!;
        w.clawtrateNotifications.choose({
          gatewayId: state.connection.gatewayId,
          botId: "otto",
          taskKey: task.key,
          sessionId: task.sessionId ?? "",
          card: null,
        });
      });
      await expect(view(page)).toHaveCount(0);
      await toMachineB(page, routines);
      await openRoutines(page);
    },
    "covered by Settings while B confirms": async (page: Page, routines: "missing" | "same") => {
      await page.keyboard.press("ControlOrMeta+,");
      await expect(page.getByTestId("settings")).toBeVisible();
      await toMachineB(page, routines);
      await page.keyboard.press("Escape");
      await expect(page.getByTestId("settings")).toHaveCount(0);
      if (!(await view(page).count())) await openRoutines(page);
    },
  };
  for (const [leave, away] of Object.entries(LEAVES)) {
    for (const routines of ["missing", "same"] as const) {
      test(`a delete's reply from A after Routines was ${leave}, a routine on B opened: one delete, nothing on B (B ${routines === "same" ? "with" : "missing"} the id)`, async ({
        page,
      }) => {
        await openPage(page, "Plan the week", `${ADMIN}&notify=on`);
        await holdDeleteReply(page);
        await deleteOpen(page);
        await expect.poll(() => writes(page)).toEqual(["removeRoutine"]);
        await away(page, routines);
        await row(page, "Water the orchard").locator(".r-row-main").click();
        await expect(heading(page, "Water the orchard")).toBeVisible();
        // A's reply comes back now.
        await page.evaluate(() => (window as unknown as { releaseDelete(): void }).releaseDelete());
        await page.waitForTimeout(300);
        await expect(heading(page, "Water the orchard")).toBeVisible();
        // Nothing says it anywhere, live regions included.
        await expect(page.getByText("Deleted Plan the week")).toHaveCount(0);
        expect(await writes(page)).toEqual(["removeRoutine"]);
      });
    }
  }

  for (const routines of ["missing", "same"] as const) {
    test(`Routines opened while A reconnects, one of A's routines chosen, then B confirms: B's own home (B ${routines === "same" ? "with" : "missing"} the id)`, async ({
      page,
    }) => {
      await openPage(page, "Plan the week");
      await closeRoutines(page);
      // A is away at the same target, its list kept; Routines is opened from it.
      await setConnection(page, { status: "reconnecting" });
      await openRoutines(page);
      await row(page, "Plan the week").locator(".r-row-main").click();
      await expect(heading(page, "Plan the week")).toBeVisible();
      await toMachineB(page, routines);
      await expectHomeWithout(page, "Plan the week");
      await expect(heading(page, "Water the orchard")).toHaveCount(0);
      await expect(row(page, "Water the orchard")).toHaveCount(1);
      expect(await writes(page)).toEqual([]);
    });
  }

  test("a genuine removal on the routine's own engine says deleted", async ({ page }) => {
    await openPage(page, "Plan the week");
    await without(page, "routine-week");
    await expect(view(page).getByTestId("routine-deleted")).toBeVisible();
    await expect(view(page).getByTestId("routine-actions")).toHaveCount(0);
    expect(await writes(page)).toEqual([]);
  });
});
