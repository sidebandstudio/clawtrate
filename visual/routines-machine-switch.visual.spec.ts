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
  await page
    .getByTestId("routine-editor")
    .getByRole("button", { name: "Runs and details" })
    .click();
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

/** Whether the routines list the window holds now has `id`. */
const hasRoutine = (page: Page, id: string) =>
  page.evaluate(
    (id) =>
      (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture
        .getState()
        .routines.routines.some((each) => each.id === id),
    id,
  );

/** Ask to delete the open routine, leaving the question for the person. */
async function askDelete(page: Page) {
  await view(page).getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Delete…" }).click();
  return page.getByTestId("routine-delete").getByRole("button", { name: "Delete", exact: true });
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

  test("a late runs read from A answers after the change: B's routine of the same id keeps its own runs", async ({
    page,
  }) => {
    await openFixture(page, ADMIN);
    await onEngine(page);
    await page.evaluate(() => {
      const w = window as unknown as {
        clawtrateFixture: Fixture & { invoke: (command: { type: string }) => Promise<unknown> };
        machineA?: ClawtrateState;
        releaseRuns?: () => void;
      };
      w.machineA = w.clawtrateFixture.getState();
      // A answers its runs read at once; this window hears it only on release, and A's answer is
      // told apart from B's by having no runs at all.
      const invoke = w.clawtrateFixture.invoke.bind(w.clawtrateFixture);
      let held = false;
      w.clawtrateFixture.invoke = (command) => {
        const answer = invoke(command);
        if (command.type !== "readRoutineRuns" || held) return answer;
        held = true;
        return new Promise((resolve, reject) => {
          w.releaseRuns = () =>
            void answer.then((runs) => resolve({ ...(runs as object), runs: [] }), reject);
        });
      };
    });
    await page.getByRole("button", { name: "Routines", exact: true }).click();
    await row(page, "Plan the week").locator(".r-row-main").click();
    await page
      .getByTestId("routine-editor")
      .getByRole("button", { name: "Runs and details" })
      .click();
    await expect(heading(page, "Plan the week")).toBeVisible();
    await toMachineB(page, "same");
    await expectHomeWithout(page, "Plan the week");
    // B's routine with the same id, and its own runs.
    await row(page, "Water the orchard").locator(".r-row-main").click();
    await page
      .getByTestId("routine-editor")
      .getByRole("button", { name: "Runs and details" })
      .click();
    await expect(heading(page, "Water the orchard")).toBeVisible();
    const runs = view(page).getByTestId("run-row");
    await expect(runs.first()).toBeVisible();
    const own = await runs.count();
    await page.evaluate(() => (window as unknown as { releaseRuns(): void }).releaseRuns());
    await page.waitForTimeout(300);
    await expect(runs).toHaveCount(own);
    await expect(view(page).getByTestId("no-runs")).toHaveCount(0);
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

  test("#7097: the Mac menu opens Settings after Delete and a refusal waits until the person returns", async ({
    page,
  }) => {
    await openPage(page, "Plan the week", `${ADMIN}&delete=fail`);
    await holdDeleteReply(page);
    const confirm = await askDelete(page);
    const settings = page.getByTestId("settings");
    const fromMenu = () =>
      page.evaluate(() => {
        const host = window as unknown as { windowMenuShortcut(shortcut: KeyboardEventInit): void };
        host.windowMenuShortcut({ key: ",", code: "Comma", metaKey: true });
      });
    await expect(confirm).toBeVisible();
    await page.keyboard.press("ControlOrMeta+,");
    await fromMenu();
    await expect(settings).toHaveCount(0);
    await confirm.click();
    await expect.poll(() => writes(page)).toEqual(["removeRoutine"]);
    const deleting = page.getByRole("button", { name: "Deleting…", exact: true });
    await expect(deleting).toBeDisabled();
    await fromMenu();
    await expect(settings).toBeVisible();
    await expect(page.getByTestId("routine-delete")).toBeHidden();
    await page.evaluate(() => (window as unknown as { releaseDelete(): void }).releaseDelete());
    const reason = page.getByTestId("delete-error");
    await expect(reason).toContainText("missing scope: operator.admin");
    await expect(reason).toBeHidden();
    await page.keyboard.press("Escape");
    await expect(reason).toBeVisible();
    await expect(confirm).toBeEnabled();
    await page.keyboard.press("ControlOrMeta+,");
    await expect(settings).toHaveCount(0);
    expect(await writes(page)).toEqual(["removeRoutine"]);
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
        const confirm = await askDelete(page);
        await confirm.click();
        await expect.poll(() => writes(page)).toEqual(["removeRoutine"]);
        // A has really removed it (the host applies a delete a moment later); only its reply to
        // this window is held.
        await expect.poll(() => hasRoutine(page, "routine-week")).toBe(false);
        await away(page, routines);
        await row(page, "Water the orchard").locator(".r-row-main").click();
        await page
          .getByTestId("routine-editor")
          .getByRole("button", { name: "Runs and details" })
          .click();
        await expect(heading(page, "Water the orchard")).toBeVisible();
        // A's reply comes back now.
        await page.evaluate(() => (window as unknown as { releaseDelete(): void }).releaseDelete());
        await page.waitForTimeout(300);
        await expect(heading(page, "Water the orchard")).toBeVisible();
        // Nothing says it anywhere, live regions included, and B's routine is there.
        await expect(page.getByText("Deleted Plan the week")).toHaveCount(0);
        await expect(view(page).getByTestId("routine-deleted")).toHaveCount(0);
        expect(
          await hasRoutine(page, routines === "same" ? "routine-week" : "routine-orchard"),
        ).toBe(true);
        await view(page).getByRole("button", { name: "Back to routines" }).click();
        await expect(row(page, "Water the orchard")).toHaveCount(1);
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
      // Not connected, nothing writes: the row opens the routine's page.
      await row(page, "Plan the week").locator(".r-row-main").click();
      await expect(heading(page, "Plan the week")).toBeVisible();
      await toMachineB(page, routines);
      await expectHomeWithout(page, "Plan the week");
      await expect(heading(page, "Water the orchard")).toHaveCount(0);
      await expect(row(page, "Water the orchard")).toHaveCount(1);
      expect(await writes(page)).toEqual([]);
    });
  }

  /** A gateway back after a reconnect, its access too, its identity not read again yet. */
  const identityGap = async (page: Page) => {
    await setConnection(page, { status: "reconnecting" });
    await setConnection(page, { status: "connected", gatewayId: null });
  };
  /** Plan the week's page, A having said it was deleted. */
  const deletedOnA = async (page: Page) => {
    await openPage(page, "Plan the week");
    await without(page, "routine-week");
    await expect(view(page).getByTestId("routine-deleted")).toBeVisible();
    await expect(view(page).getByTestId("routine-actions")).toHaveCount(0);
  };

  test("a deletion its own engine said holds through the identity gap after a reconnect, and after it", async ({
    page,
  }) => {
    await deletedOnA(page);
    const gatewayId = (await page.evaluate(
      () => (window as unknown as { machineA: ClawtrateState }).machineA.connection.gatewayId,
    ))!;
    await identityGap(page);
    await expect(view(page).getByTestId("routine-deleted")).toBeVisible();
    await expect(view(page).getByTestId("routine-actions")).toHaveCount(0);
    await setConnection(page, { gatewayId });
    await expect(view(page).getByTestId("routine-deleted")).toBeVisible();
    await expect(view(page).getByTestId("routine-actions")).toHaveCount(0);
    expect(await writes(page)).toEqual([]);
  });

  test("a held deletion goes nowhere else: B's routine of the same id opens whole", async ({
    page,
  }) => {
    await deletedOnA(page);
    await identityGap(page);
    await toMachineB(page, "same");
    await row(page, "Water the orchard").locator(".r-row-main").click();
    await page
      .getByTestId("routine-editor")
      .getByRole("button", { name: "Runs and details" })
      .click();
    await expect(heading(page, "Water the orchard")).toBeVisible();
    await expect(view(page).getByTestId("routine-deleted")).toHaveCount(0);
    await expect(view(page).getByTestId("routine-actions")).toBeVisible();
    expect(await writes(page)).toEqual([]);
  });

  test("a held deletion is that routine's alone: another opened in the gap has no note", async ({
    page,
  }) => {
    await deletedOnA(page);
    await identityGap(page);
    await view(page).getByRole("button", { name: "Back to routines" }).first().click();
    await row(page, "Morning digest").locator(".r-row-main").click();
    await page
      .getByTestId("routine-editor")
      .getByRole("button", { name: "Runs and details" })
      .click();
    await expect(heading(page, "Morning digest")).toBeVisible();
    await expect(view(page).getByTestId("routine-deleted")).toHaveCount(0);
    expect(await writes(page)).toEqual([]);
  });

  test("a held deletion ends when its own engine lists the routine again", async ({ page }) => {
    await deletedOnA(page);
    await identityGap(page);
    await expect(view(page).getByTestId("routine-deleted")).toBeVisible();
    // A answers again, its list holding the routine.
    await page.evaluate(() => {
      const w = window as unknown as { clawtrateFixture: Fixture; machineA: ClawtrateState };
      w.clawtrateFixture.setState((state) => ({
        ...state,
        connection: { ...state.connection, gatewayId: w.machineA.connection.gatewayId },
        routines: { ...w.machineA.routines, listedOn: state.routines.listedOn + 1 },
      }));
    });
    await expect(view(page).getByTestId("routine-deleted")).toHaveCount(0);
    await expect(view(page).getByTestId("routine-actions")).toBeVisible();
    expect(await writes(page)).toEqual([]);
  });

  test("a genuine removal on the routine's own engine says deleted", async ({ page }) => {
    await openPage(page, "Plan the week");
    await without(page, "routine-week");
    await expect(view(page).getByTestId("routine-deleted")).toBeVisible();
    await expect(view(page).getByTestId("routine-actions")).toHaveCount(0);
    expect(await writes(page)).toEqual([]);
  });
});
