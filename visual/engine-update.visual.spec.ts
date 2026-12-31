// The engine's own update from the desktop app (F-790): the title bar's "Update Devbox" button and
// its panel, the same card in Settings › Updates, the window's line while the engine restarts, and
// the rail's notice once it is back, at each step the engine's client keeps (`engineupdate=`,
// apps/desktop/src/fixture/engine-update.ts). Devbox's engine is 0.0.9, the app 0.1.0. Dark at 1440
// and at phone width; the strip while the engine restarts and on an ordinary drop in light too.
import type { BridgeCommand } from "../packages/core/src/bridge.ts";
import type { BotHome, ClawtrateState, EngineUpdateState } from "../packages/core/src/types.ts";
import { test, type Locator, type Page } from "@playwright/test";
import {
  contextFor,
  expect,
  moveTarget,
  openFixture,
  OTTO_DISK,
  picture,
  showList,
  SIZES,
  type Theme,
} from "./fixture.ts";

const button = (page: Page) => page.locator(".update-button:visible");
const panel = (page: Page) => page.locator('[data-testid="update-panel"]:popover-open');
const card = (page: Page) => page.locator(".settings-updates .engine-update");
const filled = (surface: ReturnType<typeof panel>) => surface.locator('[data-variant="primary"]');

/** What the engine's update was asked, in order. */
const sent = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { clawtrateFixture: { sent: BridgeCommand[] } }).clawtrateFixture.sent
      .filter((command) => /EngineUpdate$|pdateEngine$/.test(command.type))
      .map((command) => ({ ...command })),
  );

/** The fixture on Devbox's engine at `scene`, with the bots listed on a phone. */
async function open(page: Page, scene: string, theme: Theme = "dark") {
  await openFixture(
    page,
    `scene=main&engine=on&panel=closed&${OTTO_DISK}&updates=nothing-newer&engineupdate=${scene}`,
    theme,
  );
  await showList(page);
}

/** The title bar's panel, opened from its button. */
async function openPanel(page: Page) {
  await button(page).click();
  await expect(panel(page)).toBeVisible();
  return panel(page);
}

/** The command waits under Other ways with its Copy, closed until it is pressed. */
async function otherWays(row: Locator) {
  const copy = row.getByRole("button", { name: "Copy" });
  await expect(row.getByText("~/.local/bin/clawtrate-engine update")).toBeHidden();
  await expect(copy).toHaveCount(0);
  await row.getByText("Other ways", { exact: true }).click();
  await expect(row.getByText("Run this in Terminal on Devbox.")).toBeVisible();
  await expect(row.getByText("~/.local/bin/clawtrate-engine update")).toBeVisible();
  await expect(copy).toBeVisible();
}

/** Settings › Updates, opened by its keys. */
async function openUpdates(page: Page) {
  await page.keyboard.press("ControlOrMeta+,");
  await page.getByRole("button", { name: "Updates", exact: true }).click();
  await expect(page.locator(".settings-updates")).toBeVisible();
  return page.locator(".settings-updates");
}

/** While a wait for the bots can still be ended, the button opens its card as before. */
async function waiting(page: Page) {
  await expect(button(page)).toHaveAccessibleName("Update Devbox");
  await expect(button(page)).not.toHaveAttribute("aria-disabled");
  await expect(panel(page)).toHaveCount(0);
}

/** The button reads "Updating Devbox…" and reopens the in-progress update. */
async function updating(page: Page) {
  await expect(button(page)).toHaveAccessibleName("Updating Devbox…");
  await expect(button(page)).toBeEnabled();
  await expect(button(page)).toHaveAttribute("data-state", "engine-updating");
}

/** What the client reports as the update progresses, with no live engine or wall-clock wait. */
async function report(page: Page, update: EngineUpdateState) {
  await page.evaluate((engineUpdate) => {
    const fixture = (
      window as unknown as {
        clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
      }
    ).clawtrateFixture;
    fixture.setState((state) => ({
      ...state,
      engineUpdate,
      connection: {
        ...state.connection,
        status:
          engineUpdate.phase === "restarting" || engineUpdate.phase === "failed"
            ? "reconnecting"
            : "connected",
        serverVersion:
          engineUpdate.phase === "updated"
            ? engineUpdate.to
            : engineUpdate.phase === "failed"
              ? null
              : state.connection.serverVersion,
      },
    }));
  }, update);
}

/** Hold what the computer answers from reaching the window, or let it through. */
const answers = (page: Page, change: "holdSnapshots" | "releaseSnapshots") =>
  page.evaluate(
    (name) =>
      (
        window as unknown as {
          clawtrateFixture: Record<"holdSnapshots" | "releaseSnapshots", () => void>;
        }
      ).clawtrateFixture[name](),
    change,
  );

/** An ordinary drop of Devbox's engine, with no update under way: its wait begins now. */
async function dropped(page: Page) {
  await page.evaluate(() => {
    const fixture = (
      window as unknown as {
        clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
      }
    ).clawtrateFixture;
    fixture.setState(({ engineUpdate: _, ...state }) => ({
      ...state,
      connection: {
        ...state.connection,
        status: "reconnecting",
        retryAt: null,
        wait: { since: Date.now(), failed: 0 },
      },
    }));
  });
}

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone"))
  test.describe(`${size.name} dark`, () => {
    test.use(contextFor(size, "dark"));
    const shot = (scene: string) => `engine-update/${scene}-${size.name}-dark.png`;

    test("F-790: ready: Update Clawtrate on Devbox, in one grey sentence", async ({ page }) => {
      await open(page, "ready");
      await expect(button(page)).toHaveAccessibleName("Update Devbox");
      const surface = await openPanel(page);
      await expect(surface).toContainText("Clawtrate 0.1.0 is available for Devbox");
      await expect(surface.locator("small")).toHaveText([
        "Updating restarts Clawtrate on Devbox. This usually takes about a minute. With a long chat history it can take longer.",
      ]);
      await expect(surface.getByRole("button")).toHaveText(["Update Clawtrate on Devbox"]);
      await expect(filled(surface)).toHaveText(["Update Clawtrate on Devbox"]);
      await picture(surface, shot("ready"));
      await surface.getByRole("button", { name: "Update Clawtrate on Devbox" }).click();
      expect(await sent(page)).toEqual([{ type: "updateEngine" }]);
      await updating(page);
      await expect(surface.locator(".engine-update")).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(button(page)).toBeFocused();
    });

    test("#5484: a long computer name is cut at the end of the button, and whole in the title", async ({
      page,
    }) => {
      const name = "workstation-under-the-stairs-in-the-old-garden-house-by-the-lake";
      await open(page, "ready");
      const surface = await openPanel(page);
      await page.evaluate((computer) => {
        const { clawtrateFixture } = window as unknown as {
          clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
        };
        clawtrateFixture.setState((state) => ({
          ...state,
          connection: { ...state.connection, computer },
        }));
      }, name);
      await expect(surface.locator(".settings-card-title")).toHaveText(
        `Clawtrate 0.1.0 is available for ${name}`,
      );
      const update = surface.getByRole("button", { name: `Update Clawtrate on ${name}` });
      await expect(update).toBeVisible();
      const words = update.locator("span");
      expect(await words.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
      expect(await words.evaluate((el) => getComputedStyle(el).textOverflow)).toBe("ellipsis");
      expect(await surface.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    });

    test("#3652: follow a repair, reopen it, and only light the car on a confirmed restart", async ({
      page,
    }) => {
      await open(page, "ready");
      const surface = await openPanel(page);
      await expect(surface.locator(".engine-scene")).toHaveCount(0);
      await surface.getByRole("button", { name: "Update Clawtrate on Devbox" }).click();
      const art = surface.locator(".engine-scene");
      const wrench = art.locator('[id$="-wrench"]');
      await expect(art).toHaveAttribute("aria-hidden", "true");
      await expect(wrench).toBeVisible();
      const before = await wrench.getAttribute("transform");
      await expect.poll(() => wrench.getAttribute("transform")).not.toBe(before);
      await page.emulateMedia({ reducedMotion: "reduce" });
      await expect(wrench).toHaveAttribute("transform", / 289 145\)$/);
      await expect(art.locator("text")).toHaveText("0.0.9");
      await picture(surface, shot("repair"));
      await page.keyboard.press("Escape");
      await expect(page.locator(".engine-scene")).toHaveCount(0);
      await expect(button(page)).toBeFocused();
      await openPanel(page);
      await expect(wrench).toBeVisible();
      await report(page, { phase: "restarting" });
      await expect(art).toHaveAttribute("data-phase", "restarting");
      const lights = art.locator('[id$="-lights"]');
      await expect(lights).toHaveAttribute("opacity", "0");
      await picture(surface, shot("starter"));
      await report(page, { phase: "updated", from: "0.0.9", to: "0.1.0" });
      await expect(art).toHaveAttribute("data-phase", "updated");
      await expect(button(page)).toHaveAccessibleName("Devbox updated");
      await expect(art.locator("text")).toHaveText("0.1.0");
      await expect(lights).toHaveAttribute("opacity", "0.86");
      await expect(surface.getByRole("status")).toHaveText("Clawtrate on Devbox updated to 0.1.0.");
      await picture(surface, shot("repaired"));
      await page.keyboard.press("Escape");
      await expect(button(page)).toHaveCount(0);
      await expect(page.getByTestId("engine-updated")).toBeVisible();
      expect(await sent(page)).toEqual([{ type: "updateEngine" }, { type: "dismissEngineUpdate" }]);
    });

    test("#3652: Settings keeps the confirmed result only for the machine that updated", async ({
      page,
    }) => {
      await open(page, "restarting");
      await openUpdates(page);
      await expect(card(page).locator(".engine-scene svg")).toBeVisible();
      await report(page, { phase: "updated", from: "0.0.9", to: "0.1.0" });
      await expect(card(page).getByRole("status")).toHaveText(
        "Clawtrate on Devbox updated to 0.1.0.",
      );
      await expect.poll(() => sent(page)).toEqual([{ type: "dismissEngineUpdate" }]);
      await moveTarget(page);
      await expect(card(page)).toHaveCount(0);
    });

    test("#3652: a missing engine still has its failure and retry, without celebrating", async ({
      page,
    }) => {
      await page.emulateMedia({ reducedMotion: "reduce" });
      await open(page, "restarting");
      const surface = await openPanel(page);
      await report(page, { phase: "failed", reason: "not-running", asked: true });
      await expect(surface.locator(".engine-scene")).toHaveAttribute("data-phase", "failed");
      await expect(surface.locator('[id$="-lights"]')).toHaveAttribute("opacity", "0");
      await expect(surface.locator('[id$="-oops"]')).toHaveAttribute("opacity", "1");
      await expect(surface.getByRole("status")).toContainText("hasn't come back after 25 minutes");
      await picture(surface, shot("timed-out"));
      await page.keyboard.press("Escape");
      await openPanel(page);
      await expect(surface.getByRole("button", { name: "Try again" })).toBeVisible();
      await expect(page.getByTestId("engine-updated")).toHaveCount(0);
      expect(await sent(page)).toEqual([]);
    });

    test("F-790: bots working: update when Otto finishes, or now", async ({ page }) => {
      await open(page, "working");
      const surface = await openPanel(page);
      await expect(surface.locator("small")).toHaveText([
        "Otto is working, so updating now stops it.",
      ]);
      await expect(surface.getByRole("button")).toHaveText([
        "Update when it finishes",
        "Update now",
      ]);
      await expect(filled(surface)).toHaveText(["Update when it finishes"]);
      await picture(surface, shot("working"));
      // Keyboard activation still closes the panel and returns focus to the title bar.
      await surface.getByRole("button", { name: "Update when it finishes" }).press("Enter");
      expect(await sent(page)).toEqual([{ type: "updateEngine" }]);
      await waiting(page);
      await expect(button(page)).toBeFocused();
    });

    for (const [app, offer] of [
      ["nothing-newer", "only the engine update"],
      ["offered", "both updates"],
    ] as const)
      test(`#6489: pressing twice with ${offer} keeps the wait open over the sidebar`, async ({
        page,
      }) => {
        await openFixture(
          page,
          `scene=main&engine=on&panel=closed&${OTTO_DISK}&updates=${app}&engineupdate=working`,
        );
        await showList(page);
        const surface = await openPanel(page);
        const defer = surface.getByRole("button", { name: "Update when it finishes" });
        await defer.scrollIntoViewIfNeeded();
        const { x, y, width, height } = (await defer.boundingBox())!;
        const point = { x: x + width * 0.35, y: y + height * 0.68 };
        const press = () =>
          size.phone ? page.touchscreen.tap(point.x, point.y) : page.mouse.click(point.x, point.y);
        const railActions = () =>
          page.evaluate(() =>
            (
              window as unknown as { clawtrateFixture: { sent: BridgeCommand[] } }
            ).clawtrateFixture.sent.filter(({ type }) =>
              ["newTask", "createBot", "openSession", "renameTask"].includes(type),
            ),
          );
        const before = await railActions();

        // Press the original coordinates again without reopening or finding another button.
        await press();
        await expect.poll(() => sent(page)).toEqual([{ type: "updateEngine" }]);
        await press();
        expect(await railActions()).toEqual(before);
        await expect(page.getByRole("dialog", { name: "New bot" })).toHaveCount(0);
        await expect(surface).toContainText("updates once Otto finishes");
        expect(
          await surface.evaluate(
            (el, p) => el.contains(document.elementFromPoint(p.x, p.y)),
            point,
          ),
        ).toBe(true);
        expect(await sent(page)).toEqual([{ type: "updateEngine" }]);
        await surface.getByRole("button", { name: "Cancel" }).click();
        await expect(button(page)).toBeFocused();
        expect((await sent(page)).slice(0, 2)).toEqual([
          { type: "updateEngine" },
          { type: "dismissEngineUpdate" },
        ]);
      });

    test("#6489: pressing the same spot again keeps the update waiting for Otto", async ({
      page,
    }) => {
      await open(page, "working");
      await openUpdates(page);
      const row = card(page);
      const defer = row.getByRole("button", { name: "Update when it finishes" });
      await defer.scrollIntoViewIfNeeded();
      const { x, y, width, height } = (await defer.boundingBox())!;
      const press = (across: number, down: number) =>
        size.phone
          ? page.touchscreen.tap(x + width * across, y + height * down)
          : page.mouse.click(x + width * across, y + height * down);

      // Separate presses can both have click detail 1 when the target changes.
      await press(0.5, 0.28);
      const now = row.getByRole("button", { name: "Update now" });
      const cancel = row.getByRole("button", { name: "Cancel" });
      await expect(cancel).toBeVisible();
      await press(0.5, 0.28);
      expect(await sent(page)).toEqual([{ type: "updateEngine" }]);
      await expect(row).toContainText("updates once Otto finishes");

      // A second bot starts while we wait. Even if the title wraps, both actions
      // must stay clear of the whole area where the person chose to wait.
      await page.evaluate(() => {
        const { clawtrateFixture } = window as unknown as {
          clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
        };
        clawtrateFixture.setState((state) => ({
          ...state,
          tasksByBot: {
            ...state.tasksByBot,
            pip: state.tasksByBot.pip!.map((task, index) =>
              index === 0 ? { ...task, status: "queued" } : task,
            ),
          },
        }));
      });
      await expect(row).toContainText("Otto and Pip finish");
      for (const choice of [now, cancel])
        expect((await choice.boundingBox())!.x).toBeGreaterThanOrEqual(x + width);
      await press(0.1, 0.15);
      await press(0.9, 0.5);
      expect(await sent(page)).toEqual([{ type: "updateEngine" }]);
      await now.click();
      expect(await sent(page)).toEqual([
        { type: "updateEngine" },
        { type: "updateEngine", now: true },
      ]);
    });

    test("#6489: repeating Enter after deferring leaves the wait in place until Cancel", async ({
      page,
    }) => {
      await open(page, "working");
      await openUpdates(page);
      const row = card(page);
      await row.getByRole("button", { name: "Update when it finishes" }).press("Enter");
      await expect(row).toBeFocused();
      await page.keyboard.press("Enter");
      expect(await sent(page)).toEqual([{ type: "updateEngine" }]);
      await row.getByRole("button", { name: "Cancel" }).press("Space");
      expect((await sent(page)).slice(0, 2)).toEqual([
        { type: "updateEngine" },
        { type: "dismissEngineUpdate" },
      ]);
    });

    for (const by of ["pointer", "Enter", "Space"] as const)
      test(`#6560: two ${by} presses before the computer answers only ask it to wait for Otto`, async ({
        page,
      }) => {
        await open(page, "working");
        await openUpdates(page);
        const row = card(page);
        const defer = row.getByRole("button", { name: "Update when it finishes" });
        const press = () =>
          by !== "pointer" ? defer.press(by) : size.phone ? defer.tap() : defer.click();
        await answers(page, "holdSnapshots");
        await press();
        await expect.poll(() => sent(page)).toEqual([{ type: "updateEngine" }]);
        // With no answer yet, the card still offers the same choice.
        await expect(defer).toBeEnabled();
        await press();
        // Both ask to wait, never to update now. The engine's client makes one update of them
        // (packages/engine-client/test/engine-update.test.ts).
        await expect
          .poll(() => sent(page))
          .toEqual([{ type: "updateEngine" }, { type: "updateEngine" }]);
        await answers(page, "releaseSnapshots");
        await expect(row).toContainText("updates once Otto finishes");
        await expect(row.getByRole("button")).toHaveText(["Update now", "Cancel"]);
        expect(await sent(page)).toHaveLength(2);
      });

    test("#6560: Enter pressed twice in the panel before the computer answers asks once", async ({
      page,
    }) => {
      await open(page, "working");
      const surface = await openPanel(page);
      await answers(page, "holdSnapshots");
      await surface.getByRole("button", { name: "Update when it finishes" }).press("Enter");
      await expect(button(page)).toBeFocused();
      // The first press closed the panel, so the second opens it again.
      await page.keyboard.press("Enter");
      await expect(surface).toBeVisible();
      await answers(page, "releaseSnapshots");
      await expect(surface).toContainText("updates once Otto finishes");
      expect(await sent(page)).toEqual([{ type: "updateEngine" }]);
    });

    test("F-790: waiting: the button opens the wait, with Update now and Cancel", async ({
      page,
    }) => {
      await open(page, "waiting");
      await waiting(page);
      let surface = await openPanel(page);
      await expect(surface.locator(".settings-card-title")).toHaveText([
        "Clawtrate on Devbox updates once Otto finishes.",
      ]);
      await expect(surface.getByRole("button")).toHaveText(["Update now", "Cancel"]);
      await expect(filled(surface)).toHaveCount(0);
      await picture(surface, shot("waiting"));
      await surface.getByRole("button", { name: "Cancel" }).click();
      await expect(button(page)).toBeFocused();
      surface = await openPanel(page);
      await expect(surface).toContainText("Clawtrate 0.1.0 is available for Devbox");
      // With the wait put away, the engine is asked again before Update now is offered.
      await expect(surface.getByRole("button", { name: "Update now" })).toBeVisible();
      const [first, ...after] = await sent(page);
      expect(first).toEqual({ type: "dismissEngineUpdate" });
      expect(after.map(({ type }) => type)).toContain("checkEngineUpdate");
      expect(after.every(({ type }) => type === "checkEngineUpdate")).toBe(true);
      await surface.getByRole("button", { name: "Update now" }).click();
      expect((await sent(page)).at(-1)).toEqual({ type: "updateEngine", now: true });
      await updating(page);
      await expect(surface.locator(".engine-scene svg")).toBeVisible();
      await page.keyboard.press("Escape");
      // Settings › Updates shows the same card.
      await openUpdates(page);
      await expect(card(page)).toContainText("Updating Clawtrate on Devbox…");
    });

    for (const [app, label] of [
      ["offered", "Download"],
      ["ready", "Restart"],
    ] as const)
      test(`#6922: Enter pressed three times on the wait never presses the app's own ${label}`, async ({
        page,
      }) => {
        await openFixture(
          page,
          `scene=main&engine=on&panel=closed&${OTTO_DISK}&updates=${app}&engineupdate=working`,
        );
        await showList(page);
        const surface = await openPanel(page);
        const own = surface.getByRole("button", { name: label, exact: true });
        await expect(own).toBeFocused();
        await surface.getByRole("button", { name: "Update when it finishes" }).press("Enter");
        await expect(surface).toHaveCount(0);
        await expect(button(page)).toBeFocused();
        await page.keyboard.press("Enter");
        await expect(surface).toBeFocused();
        await expect(surface).toHaveAccessibleName("Clawtrate 0.2.0");
        await page.keyboard.press("Enter");
        await expect(surface).toContainText("updates once Otto finishes");
        // Pressed, it would have closed the panel and gone on to its next step.
        await expect(own).toBeVisible();
        expect(await sent(page)).toEqual([{ type: "updateEngine" }]);
        await page.keyboard.press("Tab");
        await expect(own).toBeFocused();

        // Opened at any other time, the panel starts on the app's own button.
        await page.keyboard.press("Escape");
        await expect(button(page)).toBeFocused();
        await page.keyboard.press("Enter");
        await expect(own).toBeFocused();
      });

    test("older: an engine without the calls is asked, and the command is under Other ways", async ({
      page,
    }) => {
      await open(page, "older");
      await expect(button(page)).toHaveAccessibleName("Update Devbox");
      const surface = await openPanel(page);
      const row = surface.locator(".engine-update");
      await expect(row.locator(".settings-card-title")).toHaveText(
        "Clawtrate 0.0.9 on Devbox is older than this app (0.1.0)",
      );
      const line = "Clawtrate on Devbox is too old to update from the app.";
      await expect(row.getByRole("status").locator("small")).toHaveText([line]);
      await expect(row.getByRole("button")).toHaveCount(0);
      await picture(surface, shot("older"));
      await otherWays(row);
      await picture(surface, shot("older-other-ways"));
      // Settings › Updates says the same, and nothing but the check was ever sent.
      await page.keyboard.press("Escape");
      await openUpdates(page);
      await expect(card(page).getByRole("status").locator("small")).toHaveText([line]);
      await expect(card(page).getByRole("button")).toHaveCount(0);
      await otherWays(card(page));
      const types = (await sent(page)).map(({ type }) => type);
      expect(types).toContain("checkEngineUpdate");
      expect(types.every((type) => type === "checkEngineUpdate")).toBe(true);
    });

    test("#5412: older, over SSH: the update goes over SSH, and with a bot at work only Update now is there", async ({
      page,
    }) => {
      for (const [scene, line, press] of [
        [
          "older-ssh",
          "Updating restarts Clawtrate on Devbox. This usually takes about a minute. With a long chat history it can take longer.",
          "Update Clawtrate on Devbox",
        ],
        ["older-ssh-working", "Otto is working, so updating now stops it.", "Update now"],
      ] as const) {
        await open(page, scene);
        const surface = await openPanel(page);
        const row = surface.locator(".engine-update");
        await expect(row.locator(".settings-card-title")).toHaveText(
          "Clawtrate 0.0.9 on Devbox is older than this app (0.1.0)",
        );
        await expect(row.getByRole("status").locator("small")).toHaveText([line]);
        await expect(row.getByRole("button")).toHaveText([press]);
        await expect(filled(surface)).toHaveText([press]);
        await expect(row.getByText("Other ways")).toHaveCount(0);
        await picture(surface, shot(scene));
        await row.getByRole("button", { name: press }).click();
        expect((await sent(page)).at(-1)).toEqual({
          type: "machineUpdateEngine",
          homeId: "devbox-1",
          // Told whom it stops.
          ...(press === "Update now" && { stops: true }),
        });
        await updating(page);
      }
    });

    test("#5412: over SSH: says that signing in failed, or that no answer came, with Try again and the command under Other ways", async ({
      page,
    }) => {
      for (const [scene, line] of [
        ["ssh-sign-in", "Clawtrate couldn't sign in to Devbox over SSH."],
        ["ssh-no-answer", "Clawtrate couldn't get an answer from Devbox."],
      ] as const) {
        await open(page, scene);
        const surface = await openPanel(page);
        const row = surface.locator(".engine-update");
        await expect(row.locator(".settings-card-title")).toHaveText(
          "Couldn't update Clawtrate on Devbox.",
        );
        await expect(row.getByRole("status").locator("small")).toHaveText([
          line,
          "Otto is working, so updating now stops it.",
        ]);
        await expect(row.getByRole("button")).toHaveText(["Try again"]);
        await picture(surface, shot(scene));
        await otherWays(row);
        await row.getByRole("button", { name: "Try again" }).click();
        expect((await sent(page)).at(-1)).toEqual({
          type: "machineUpdateEngine",
          homeId: "devbox-1",
          stops: true,
        });
      }
    });

    test("#5412: over SSH: a different Clawtrate there is said, with nothing to press", async ({
      page,
    }) => {
      await open(page, "ssh-other");
      const surface = await openPanel(page);
      const row = surface.locator(".engine-update");
      await expect(row.getByRole("status")).toHaveText(
        "A different Clawtrate answers on Devbox now, so this Mac didn't update it.",
      );
      await expect(row.getByRole("button")).toHaveCount(0);
      await expect(row.getByText("Other ways")).toHaveCount(0);
      await picture(surface, shot("ssh-other"));
    });

    test("#5412: over SSH: says that bots starting now are stopped while an engine updates that can't wait", async ({
      page,
    }) => {
      await open(page, "ssh-updating");
      const surface = await openPanel(page);
      const row = surface.locator(".engine-update");
      await expect(row.getByRole("status").locator("small")).toHaveText([
        "Downloading and checking the new version.",
        "Bots that start working now are stopped when Clawtrate restarts on Devbox.",
      ]);
      await expect(row.getByRole("button")).toHaveCount(0);
      await picture(surface, shot("ssh-updating"));
    });

    test("#5412: over SSH: says that neither version started, with Try again and the command under Other ways", async ({
      page,
    }) => {
      await open(page, "ssh-down");
      const surface = await openPanel(page);
      const row = surface.locator(".engine-update");
      await expect(row.locator(".settings-card-title")).toHaveText(
        "Clawtrate on Devbox didn't start again after the update.",
      );
      await expect(row.getByRole("status").locator("small")).toHaveText([
        "Its bots and chats are still there. Clawtrate keeps looking for it.",
        "If its disk is full, make some room first.",
      ]);
      await expect(row.getByRole("button")).toHaveText(["Try again"]);
      await picture(surface, shot("ssh-down"));
      const again = row.getByRole("button", { name: "Try again" });
      // Where it stands once the panel is all the way in.
      await surface.evaluate((el) => Promise.all(el.getAnimations().map((each) => each.finished)));
      const place = await again.boundingBox();
      await otherWays(row);
      // It says that once, above the button, which stays where it was.
      await expect(row.getByText("If its disk is full")).toHaveCount(1);
      expect(await again.boundingBox()).toEqual(place);
      await expect(row.getByText("~/.local/bin/clawtrate-engine update")).toBeVisible();
      await picture(surface, shot("ssh-down-ways"));
    });

    test("#5484: over SSH: an update that still runs there is said as the reason, not as a failure", async ({
      page,
    }) => {
      await open(page, "ssh-busy");
      const surface = await openPanel(page);
      const row = surface.locator(".engine-update");
      await expect(row.locator(".settings-card-title")).toHaveText(
        "Clawtrate on Devbox isn't answering yet.",
      );
      await expect(row.getByRole("status").locator("small")).toHaveText([
        "An install or update is still running there.",
      ]);
      await expect(row.getByRole("button")).toHaveText(["Try again"]);
      await expect(row.getByText("Other ways")).toHaveCount(0);
      await picture(surface, shot("ssh-busy"));
    });

    test("#5412: over SSH: an engine that isn't back is looked for, with nothing to press, and its version shows once it answers", async ({
      page,
    }) => {
      await open(page, "ssh-not-back");
      const surface = await openPanel(page);
      const row = surface.locator(".engine-update");
      await expect(row.locator(".settings-card-title")).toHaveText(
        "Clawtrate on Devbox isn't answering yet.",
      );
      await expect(row.getByRole("status").locator("small")).toHaveText([
        "Clawtrate keeps looking for it. Check that Devbox is on and online.",
      ]);
      await expect(row.getByRole("button")).toHaveCount(0);
      await expect(row.getByText("Other ways")).toHaveCount(0);
      await picture(surface, shot("ssh-not-back"));
      await report(page, { phase: "updated", from: "0.0.9", to: "0.1.0" });
      await expect(row.getByRole("status")).toHaveText("Clawtrate on Devbox updated to 0.1.0.");
    });

    test("F-790: updating: busy, with nothing to press", async ({ page }) => {
      await open(page, "updating");
      await updating(page);
      await openUpdates(page);
      await expect(card(page)).toHaveAttribute("aria-busy", "true");
      await expect(card(page)).toContainText("Updating Clawtrate on Devbox…");
      await expect(card(page)).toContainText("Downloading and checking the new version.");
      await expect(card(page).locator(".engine-scene svg")).toBeVisible();
      await expect(card(page).getByRole("button")).toHaveCount(0);
      await picture(page.locator(".settings-updates"), shot("updating"));
    });

    test("F-790: restarting: the button and the window's line say that Clawtrate restarts there", async ({
      page,
    }) => {
      await open(page, "restarting");
      await updating(page);
      await expect(page.locator(".gateway-pill:visible")).toContainText("Restarting…");
      if (size.phone) {
        await picture(page, shot("restarting-list"));
        await page
          .getByTestId("bot")
          .and(page.getByRole("button", { name: /^Otto\b/ }))
          .click();
      }
      const strip = page.getByTestId("status-strip");
      await expect(strip.locator("strong")).toHaveText("Restarting Clawtrate on Devbox…");
      await expect(strip).toHaveAttribute("data-tone", "busy");
      // The client tries again every second by itself: nothing to press.
      await expect(strip.getByRole("button")).toHaveCount(0);
      await expect(page.getByText(/Can't reach|Reconnecting in/)).toHaveCount(0);
      await picture(page, shot("restarting"));
      await openUpdates(page);
      await expect(card(page)).toHaveAttribute("aria-busy", "true");
      await expect(card(page)).toContainText("Restarting Clawtrate on Devbox…");
      await expect(card(page).locator(".engine-scene svg")).toBeVisible();
      await picture(page.locator(".settings-updates"), shot("restarting-updates"));
    });

    test("#5984: a long restart says that it may take a while, over the chat, in the panel and on Updates", async ({
      page,
    }) => {
      const line =
        "This is taking longer than usual. With a long chat history it can take up to 25 minutes. Your chats are safe.";
      await open(page, "restarting-long");
      const surface = await openPanel(page);
      const row = surface.locator(".engine-update");
      await expect(row.locator(".settings-card-title")).toHaveText(
        "Restarting Clawtrate on Devbox…",
      );
      await expect(row.getByRole("status").locator("small")).toHaveText([line]);
      await expect(row.getByRole("button")).toHaveCount(0);
      await picture(surface, shot("restarting-long-panel"));
      await page.keyboard.press("Escape");
      // `surface` matches the panel only while it is open, not as it fades.
      await expect(page.locator('[data-testid="update-panel"]:visible')).toHaveCount(0);
      if (size.phone)
        await page
          .getByTestId("bot")
          .and(page.getByRole("button", { name: /^Otto\b/ }))
          .click();
      const strip = page.getByTestId("status-strip");
      await expect(strip.locator("strong")).toHaveText("Restarting Clawtrate on Devbox…");
      await expect(strip).toContainText(line);
      await expect(strip.getByRole("button")).toHaveCount(0);
      // The whole line shows, inside the conversation, with nothing cut off.
      expect(
        await strip.evaluate((el) => {
          const pill = el.getBoundingClientRect();
          const around = el.closest(".conversation")!.getBoundingClientRect();
          const words = [...el.querySelectorAll(".status-strip-text, .status-strip-text > *")];
          return (
            pill.left >= around.left &&
            pill.right <= around.right &&
            words.every(
              (each) =>
                each.scrollWidth <= each.clientWidth + 1 &&
                each.scrollHeight <= each.clientHeight + 1,
            )
          );
        }),
      ).toBe(true);
      await picture(page, shot("restarting-long"));
      await openUpdates(page);
      await expect(card(page)).toHaveAttribute("aria-busy", "true");
      await expect(card(page).getByRole("status").locator("small")).toHaveText([line]);
      await picture(page.locator(".settings-updates"), shot("restarting-long-updates"));
    });

    test("F-790: updated: the rail says so, and the button is gone", async ({ page }) => {
      await open(page, "updated");
      const notice = page.getByTestId("engine-updated");
      await expect(notice).toHaveText("Clawtrate on Devbox updated to 0.1.0.");
      await expect(button(page)).toHaveCount(0);
      // The update's end is put away once shown: the notice keeps its words.
      expect(await sent(page)).toEqual([{ type: "dismissEngineUpdate" }]);
      await picture(page, shot("updated"));
      await notice.getByRole("button", { name: "Dismiss" }).click();
      await expect(notice).toHaveCount(0);
    });

    test("#4658: an engine that is the newest there is offers no update in the title bar, and a check made from its panel says so there", async ({
      page,
    }) => {
      const current = { phase: "current", current: "0.0.9" } as const;
      await open(page, "ready");
      const surface = await openPanel(page);
      await expect(surface).toBeFocused();
      await report(page, current);
      const row = surface.locator(".engine-update");
      await expect(row.locator(".settings-card-title")).toHaveText(
        "Clawtrate on Devbox is on 0.0.9, the newest release.",
      );
      await expect(row.locator("small")).toHaveText("A newer one isn't out yet.");
      await expect(row.getByRole("button")).toHaveCount(0);
      await page.keyboard.press("Escape");
      await expect(button(page)).toHaveCount(0);
      // Settings › Updates goes by the same: its row alone, and nothing over it says otherwise.
      const updates = await openUpdates(page);
      await expect(updates.getByTestId("updates-computer-state")).toHaveText(
        "No newer version yet",
      );
      await expect(button(page)).toHaveCount(0);
    });

    test("#5519: a check that failed says it couldn't check, with why, and Try again only checks again", async ({
      page,
    }) => {
      await open(page, "check-no-feed");
      const surface = await openPanel(page);
      const row = surface.locator(".engine-update");
      await expect(row.locator(".settings-card-title")).toHaveText(
        "Couldn't check for updates on Devbox.",
      );
      await expect(row.getByRole("status").locator("small")).toHaveText([
        "Couldn't reach the update server.",
      ]);
      await expect(row.getByRole("button")).toHaveText(["Try again"]);
      await picture(surface, shot("check-no-feed"));
      await row.getByRole("button", { name: "Try again" }).click();
      expect(await sent(page)).toEqual([{ type: "checkEngineUpdate" }]);
      // Answered in the open panel, which offers the update and starts none.
      await expect(row.getByRole("button")).toHaveText(["Update when it finishes", "Update now"]);
    });

    for (const [scene, title, line, buttons] of [
      [
        "installed",
        "0.1.0 is installed. Clawtrate on Devbox starts on it the next time it restarts.",
        null,
        [],
      ],
      [
        "rolled-back",
        "The new version didn't start, so Devbox went back to 0.0.9.",
        null,
        ["Try again"],
      ],
      [
        "no-feed",
        "Couldn't update Clawtrate on Devbox.",
        "Couldn't reach the update server.",
        ["Try again"],
      ],
      [
        "cut-off",
        "Couldn't update Clawtrate on Devbox.",
        "The update on Devbox was cut off. Try again to finish it.",
        ["Try again"],
      ],
      [
        "no-room",
        "Couldn't update Clawtrate on Devbox.",
        [
          "There isn't enough free space on Devbox to back up your data before the update. Free up about 2 GB, then try again.",
          "Devbox still runs the version it had.",
        ],
        ["Try again"],
      ],
      [
        "disk-full",
        "Couldn't update Clawtrate on Devbox.",
        [
          "There isn't enough free space on Devbox for the update. Make some room, then try again.",
          "Devbox still runs the version it had.",
        ],
        ["Try again"],
      ],
      [
        "unfinished",
        "Couldn't update Clawtrate on Devbox.",
        "An earlier update on Devbox isn't finished. Try again in a minute.",
        ["Try again"],
      ],
      [
        "unexpected",
        "Couldn't update Clawtrate on Devbox.",
        "Something went wrong while updating Devbox. Try again in a minute.",
        ["Try again"],
      ],
      [
        "not-available",
        "Couldn't update Clawtrate on Devbox.",
        "Clawtrate on Devbox is too old to update from the app.",
        [],
      ],
      [
        "not-supported",
        "Couldn't update Clawtrate on Devbox.",
        "Devbox can't update Clawtrate from the app.",
        [],
      ],
      [
        "root",
        "Couldn't update Clawtrate on Devbox.",
        "Clawtrate runs as an administrator account on Devbox, so it can't update itself.",
        [],
      ],
      [
        "not-packaged",
        "Couldn't update Clawtrate on Devbox.",
        "Clawtrate on Devbox wasn't installed from a release, so update it the way it was installed.",
        [],
      ],
    ] as const)
      test(`F-790: ${scene}: says how it ended and what is left to do`, async ({ page }) => {
        await open(page, scene);
        await expect(button(page)).toHaveAccessibleName("Update Devbox");
        const surface = await openPanel(page);
        const row = surface.locator(".engine-update");
        await expect(row.locator(".settings-card-title")).toHaveText(title);
        // One grey sentence at most; what holds all the same is a line of its own under it.
        await expect(row.getByRole("status").locator("small")).toHaveText(
          line === null ? [] : [line].flat(),
        );
        await expect(row.getByRole("button")).toHaveText([...buttons]);
        await expect(filled(surface)).toHaveText([...buttons]);
        await picture(surface, shot(scene));
        if (scene === "not-available" || scene === "not-supported") await otherWays(row);
        if (buttons.length === 0) return;
        await row.getByRole("button", { name: "Try again" }).click();
        // Otto is at work: Try again waits for him, as Update when it finishes does.
        expect(await sent(page)).toEqual([{ type: "updateEngine" }]);
        await waiting(page);
      });
  });

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone"))
  for (const theme of ["dark", "light"] as const)
    test.describe(`${size.name} ${theme}: the strip`, () => {
      test.use(contextFor(size, theme));
      const shot = (scene: string) => `engine-update/strip-${scene}-${size.name}-${theme}.png`;

      test("#3744: nothing to press while the engine restarts on its update, and Retry now on an ordinary drop", async ({
        page,
      }) => {
        await open(page, "restarting", theme);
        if (size.phone)
          await page
            .getByTestId("bot")
            .and(page.getByRole("button", { name: /^Otto\b/ }))
            .click();
        const strip = page.getByTestId("status-strip");
        await expect(strip.locator("strong")).toHaveText("Restarting Clawtrate on Devbox…");
        await expect(strip).toHaveAttribute("data-tone", "busy");
        await expect(strip).toHaveAttribute("data-scene", "");
        await expect(strip.getByRole("button")).toHaveCount(0);
        await picture(page, shot("restarting"));
        await dropped(page);
        await expect(strip.locator("strong")).toHaveText("Connecting to Devbox…");
        await expect(strip).toHaveAttribute("data-tone", "busy");
        await expect(strip.getByRole("button")).toHaveText(["Retry now"]);
        await picture(page, shot("drop"));
      });
    });

/** Another computer beside Devbox, so its row stands under the update's card. */
async function withHomelab(page: Page) {
  await page.evaluate(() => {
    const { clawtrateFixture } = window as unknown as {
      clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
    };
    const home = (id: string, change: Partial<BotHome>): BotHome => ({
      ...{ id, name: id, kind: "code", current: false, connected: true },
      ...{ gatewayId: `${id}-engine`, bots: [], tasksByBot: {} },
      ...change,
    });
    clawtrateFixture.setState((state) => ({
      ...state,
      botHomeId: "Devbox",
      botHomes: [
        home("Devbox", {
          current: true,
          gatewayId: state.connection.gatewayId,
          bots: state.bots,
          tasksByBot: state.tasksByBot,
        }),
        home("homelab", { kind: "ssh", engineVersion: "0.0.9" }),
      ],
      connection: {
        ...state.connection,
        otherComputer: { name: "Devbox", host: "devbox.example", current: true, here: "this Mac" },
      },
    }));
  });
}

for (const size of SIZES)
  test.describe(`${size.name} dark: another computer under the update`, () => {
    test.use(contextFor(size, "dark"));

    for (const up of [2, 6, 12])
      test(`#6489: a second press ${up}px above the button's lower edge opens nothing`, async ({
        page,
      }) => {
        await open(page, "working");
        await withHomelab(page);
        await openUpdates(page);
        const row = card(page);
        const other = page.getByTestId("updates-other-computer");
        const defer = row.getByRole("button", { name: "Update when it finishes" });
        await defer.scrollIntoViewIfNeeded();
        const { x, y, width, height } = (await defer.boundingBox())!;
        const next = (await other.boundingBox())!.y;
        const tall = (await row.boundingBox())!.height;
        const point = { x: x + width / 2, y: y + height - up };
        const press = () =>
          size.phone ? page.touchscreen.tap(point.x, point.y) : page.mouse.click(point.x, point.y);

        await press();
        const cancel = row.getByRole("button", { name: "Cancel" });
        await expect(cancel).toBeVisible();
        // On a phone the two buttons stand one above the other, so the card grows instead.
        expect((await row.boundingBox())!.height).toBeGreaterThanOrEqual(tall);
        const after = (await other.boundingBox())!.y;
        if (size.phone) expect(after).toBeGreaterThanOrEqual(next);
        else expect(after).toBeCloseTo(next, 1);
        // What the second press lands on: the card, and nothing in it to press.
        expect(
          await row.evaluate((el, p) => {
            const hit = document.elementFromPoint(p.x, p.y);
            return el.contains(hit) && !hit?.closest("button");
          }, point),
        ).toBe(true);
        await press();
        await expect(page.locator("#b-section-title")).toHaveText("Updates");
        await expect(row).toContainText("updates once Otto finishes");
        expect(await sent(page)).toEqual([{ type: "updateEngine" }]);

        // Pressed on purpose, the row and the buttons still answer at once.
        await cancel.click();
        await expect(defer).toBeVisible();
        expect((await sent(page))[1]).toEqual({ type: "dismissEngineUpdate" });
        await other.click();
        await expect(page.locator("#b-section-title")).toContainText("homelab");
      });
  });

test("#3652: with app release notes in a short window the engine action and repair stay reachable", async ({
  page,
}) => {
  await page.setViewportSize({ width: 667, height: 320 });
  await openFixture(
    page,
    `scene=main&engine=on&panel=closed&${OTTO_DISK}&updates=offered&track=nightly&engineupdate=ready`,
  );
  await showList(page);
  const surface = await openPanel(page);
  const download = surface.getByRole("button", { name: "Download" });
  await expect(download).toBeVisible();
  await surface.getByRole("button", { name: "Update Clawtrate on Devbox" }).click();
  const row = surface.locator(".engine-update");
  await expect(row.locator(".engine-scene svg")).toBeVisible();
  await expect(row.getByRole("status")).toBeInViewport({ ratio: 0.99 });
  await expect(filled(surface)).toHaveText(["Download"]);
  expect(await sent(page)).toEqual([{ type: "updateEngine" }]);
});
