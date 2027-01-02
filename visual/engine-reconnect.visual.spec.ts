// The desktop app on its engine while that engine is away, with what it had loaded kept: the
// open bot at work beside one calm line in place of the strip's warning, the line changing once,
// at 15 seconds, through every try; a chat with nothing kept showing its bot at work; and only once
// the host stopped trying, what stopped it and Try again, which starts a new wait. Reduced motion
// holds the bot still with the same words. A full disk that keeps this Mac's own engine closed is
// said at once, by the computer's name where several are listed. Dark at 1440 and at phone width, and light at 1440.
import { test, type Page } from "@playwright/test";
import { GIVE_UP_MS, type BotHome, type ClawtrateState } from "../packages/core/src/index.ts";
import {
  contextFor,
  expect,
  NOW,
  openFixture,
  OTTO_DISK,
  picture,
  SIZES,
  type Theme,
} from "./fixture.ts";

type Connection = Partial<ClawtrateState["connection"]>;

/**
 * The fixture on homelab's engine, its bots and the open chat read there, while it is away as
 * `connection` says. `scene`: `reconnecting`, or `reconnecting-unloaded`, whose open chat has
 * nothing kept. `query`: more of the fixture's options.
 */
async function away(
  page: Page,
  connection: Connection,
  { scene = "reconnecting", theme = "dark", query = "" } = {},
) {
  await openFixture(page, `scene=${scene}&${OTTO_DISK}&panel=closed${query}`, theme as Theme);
  await page.evaluate((connection) => {
    const { clawtrateFixture } = window as unknown as {
      clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
    };
    clawtrateFixture.setState((state) => ({
      ...state,
      discovery: {
        ...state.discovery,
        botsRead: {
          gatewayId: state.connection.gatewayId,
          target: state.connection.target,
          connectedAt: state.connection.connectedAt,
        },
      },
      connection: {
        ...state.connection,
        engine: true,
        computer: "homelab",
        otherComputer: { name: "homelab", host: "homelab", current: true, here: "this Mac" },
        ...connection,
      },
    }));
  }, connection);
}

/** A wait for homelab that began `waited` ms before the fixture's time, `failed` tries failed. */
const wait = (waited: number, failed: number) => ({ since: NOW.getTime() - waited, failed });
const gaveUp = { ...wait(70_000, 4), gaveUp: { why: "unreachable" as const } };

const strip = (page: Page) => page.getByTestId("status-strip");

/** The wait in the strip: the bot at work and the line, no countdown, and Retry now as before. */
async function waiting(page: Page, line: string) {
  await expect(strip(page).locator("strong")).toHaveText(line);
  await expect(strip(page)).toHaveAttribute("data-scene", "");
  await expect(strip(page).locator(".wait-figure .creature")).toBeVisible();
  await expect(strip(page).getByRole("button")).toHaveText(["Retry now"]);
  await expect(page.getByText(/Can't reach|Reconnecting in/)).toHaveCount(0);
}

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`The engine away at ${size.name}`, () => {
    test.use(contextFor(size));

    test("connecting: the open bot at work, one calm line, and the chat kept", async ({ page }) => {
      await away(page, { status: "reconnecting", wait: wait(0, 0) });
      await waiting(page, "Connecting to homelab…");
      await expect(page.getByTestId("transcript-turn")).not.toHaveCount(0);
      await expect(page.getByTestId("other-screen")).toHaveCount(0);
      // While the connection is lost the rest holds still, but the bot works and the light
      // crosses the line.
      await expect(page.locator(".app")).toHaveAttribute("data-connection", "lost");
      const moving = await strip(page).evaluate((element) =>
        element
          .getAnimations({ subtree: true })
          .filter((animation) => animation.playState === "running")
          .map((animation) => (animation as CSSAnimation).animationName),
      );
      expect(moving).toEqual(expect.arrayContaining(["wait-hop", "shimmer"]));
      expect(moving.some((name) => name.startsWith("av-"))).toBe(true);
      await picture(page, `engine-reconnect-connecting-dark-${size.name}.png`);
    });

    test("15 seconds in, through every try: only the line changes", async ({ page }) => {
      await away(page, { status: "connecting", wait: wait(20_000, 1) });
      await waiting(page, "Still connecting to homelab…");
      await away(page, { status: "reconnecting", wait: wait(50_000, 3) });
      await waiting(page, "Still connecting to homelab…");
      await picture(page, `engine-reconnect-still-dark-${size.name}.png`);
    });

    test("a chat with nothing kept: its bot at work while the strip says the wait", async ({
      page,
    }) => {
      await away(
        page,
        { status: "reconnecting", wait: wait(0, 0) },
        { scene: "reconnecting-unloaded" },
      );
      await waiting(page, "Connecting to homelab…");
      const pane = page.locator(".empty");
      await expect(pane.getByRole("heading")).toHaveText("Loading messages…");
      await expect(pane.locator(".wait-figure .creature")).toBeVisible();
      await expect(page.locator(".skeleton")).toHaveCount(0);
      await picture(page, `engine-reconnect-unloaded-dark-${size.name}.png`);
    });

    test("the host gave up: can't reach it, what to check, and Try again starts a new wait", async ({
      page,
    }) => {
      await away(page, { status: "reconnecting", wait: gaveUp });
      await expect(strip(page)).toContainText("Can't reach homelab");
      await expect(strip(page)).toContainText(
        "Check that homelab is awake with Clawtrate open, and online.",
      );
      await expect(strip(page)).not.toHaveAttribute("data-scene");
      await expect(page.getByTestId("transcript-turn")).not.toHaveCount(0);
      // The rail's foot, where it shows beside the chat.
      if (!size.phone)
        await expect(page.getByRole("button", { name: "homelab" })).toContainText("Not connected");
      await picture(page, `engine-reconnect-gave-up-dark-${size.name}.png`);
      // The fixture's answer held, to look at the new wait.
      await page.evaluate(() =>
        (window as unknown as { clawtrateFixture: { hold(): void } }).clawtrateFixture.hold(),
      );
      await strip(page).getByRole("button", { name: "Try again" }).click();
      await waiting(page, "Connecting to homelab…");
      await page.evaluate(() =>
        (window as unknown as { clawtrateFixture: { release(): void } }).clawtrateFixture.release(),
      );
      // Back: the wait leaves, and the strip catches up as before, to the end.
      await expect(strip(page)).not.toHaveAttribute("data-scene");
      await expect(strip(page)).toContainText("Connected");
      await expect(strip(page)).toContainText("Synced");
    });

    test("reduced motion: the bot holds still, with the same words", async ({ page }) => {
      await away(page, { status: "reconnecting", wait: wait(0, 0) }, { query: "&motion=reduce" });
      await waiting(page, "Connecting to homelab…");
      const moving = await strip(page).evaluate((element) =>
        element.getAnimations({ subtree: true }).map((animation) => animation.playState),
      );
      expect(moving.filter((state) => state === "running")).toEqual([]);
      await picture(page, `engine-reconnect-still-pose-dark-${size.name}.png`);
    });
  });
}

test.describe("This Mac's own engine away", () => {
  test.use(contextFor(SIZES.find(({ name }) => name === "1440")!));

  /** This Mac's engine, as `connection` says it, with no wait of the host's; its disk full only where it says so. */
  const thisMac = (page: Page, connection: Connection) =>
    page.evaluate((connection) => {
      const { clawtrateFixture } = window as unknown as {
        clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
      };
      clawtrateFixture.setState((state) => {
        const { diskFull: _, ...was } = state.connection;
        const engine = { engine: true, computer: "this Mac" } as const;
        return { ...state, connection: { ...was, ...engine, ...connection } };
      });
    }, connection);

  test("still connecting once the window has seen it away for 15 seconds, through every try; a new wait after it was back", async ({
    page,
  }) => {
    await page.clock.install({ time: NOW });
    await openFixture(page, `scene=main&access=read&${OTTO_DISK}&panel=closed`);
    const dot = page.locator(".rail-footer .status-dot");
    await expect(dot).toHaveAttribute("data-status", "connected");
    await thisMac(page, { status: "reconnecting", retryAt: null });
    await waiting(page, "Connecting to this Mac…");
    // It tries by itself: grey (#5515).
    await expect(dot).toHaveAttribute("data-status", "busy");
    await page.clock.runFor(14_000);
    await thisMac(page, { status: "connecting" });
    await waiting(page, "Connecting to this Mac…");
    await page.clock.runFor(1_500);
    await waiting(page, "Still connecting to this Mac…");
    await thisMac(page, { status: "reconnecting" });
    await waiting(page, "Still connecting to this Mac…");
    // Back, then away again: a new wait.
    await thisMac(page, { status: "connected", connectedAt: NOW.getTime() + 20_000 });
    await expect(strip(page)).not.toHaveAttribute("data-scene");
    await thisMac(page, { status: "reconnecting" });
    await waiting(page, "Connecting to this Mac…");
  });

  for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
    test.describe(`at ${size.name}`, () => {
      test.use(contextFor(size));

      test("away five minutes: it stopped responding, with Restart engine, which starts a new wait", async ({
        page,
      }) => {
        await page.clock.install({ time: NOW });
        await openFixture(page, `scene=main&access=read&${OTTO_DISK}&panel=closed`);
        await thisMac(page, { status: "reconnecting", retryAt: null });
        await page.clock.runFor(GIVE_UP_MS - 1_000);
        await waiting(page, "Still connecting to this Mac…");
        await page.clock.runFor(1_000);
        await expect(strip(page)).toContainText(
          size.phone ? "Engine stopped responding" : "Clawtrate's engine stopped responding",
        );
        // The bot of the wait fades where it stood, and the dot is back.
        await page.clock.runFor(300);
        await expect(strip(page).locator(".status-dot")).toBeVisible();
        await expect(strip(page)).not.toHaveAttribute("data-scene");
        await expect(strip(page).getByRole("button")).toHaveText(["Restart engine"]);
        await expect(page.locator(".rail-footer .status-dot")).toHaveAttribute(
          "data-status",
          "error",
        );
        if (!size.phone)
          await expect(page.getByRole("button", { name: /^This Mac/ })).toContainText(
            "Not responding",
          );
        await expect(page.getByTestId("transcript-turn")).not.toHaveCount(0);
        await picture(page, `engine-reconnect-this-mac-stopped-dark-${size.name}.png`);
        // The existing restart, at once: a new wait from the press, and then the engine is back.
        // The fixture's answer held, to look at the new wait before it ends.
        await page.evaluate(() =>
          (window as unknown as { clawtrateFixture: { hold(): void } }).clawtrateFixture.hold(),
        );
        await strip(page).getByRole("button", { name: "Restart engine" }).click();
        await waiting(page, "Connecting to this Mac…");
        await page.evaluate(() =>
          (
            window as unknown as { clawtrateFixture: { release(): void } }
          ).clawtrateFixture.release(),
        );
        await page.clock.runFor(1_000);
        await expect(page.locator(".app")).not.toHaveAttribute("data-connection", "lost");
        await expect(page.locator('[data-testid="status-strip"][data-scene]')).toHaveCount(0);
      });

      test("#8836: a full disk: what helps and Try again at once, the unsent words kept, and all as before once there is room", async ({
        page,
      }) => {
        await openFixture(page, `scene=main&${OTTO_DISK}&panel=closed`);
        const box = page.getByTestId("composer-input");
        await box.fill("Not sent yet");
        await thisMac(page, { status: "reconnecting", retryAt: null, diskFull: true });
        await expect(strip(page).locator("strong")).toHaveText("The disk is full");
        await expect(strip(page)).toContainText(
          "Make some room and your bots come back by themselves.",
        );
        await expect(strip(page)).not.toHaveAttribute("data-scene");
        await expect(strip(page).getByRole("button")).toHaveText(["Try again"]);
        // Over the message box.
        const waits = page.locator(".saved-wait");
        await expect(waits).toHaveText("This bot can't answer until the disk has room.");
        await expect(box).toHaveText("Not sent yet");
        await expect(box).toBeEditable();
        await expect(page.getByTestId("transcript-turn")).not.toHaveCount(0);
        await picture(page, `engine-reconnect-disk-full-dark-${size.name}.png`);

        // One of several computers: which one it is.
        await page.evaluate(() => {
          const { clawtrateFixture } = window as unknown as {
            clawtrateFixture: {
              setState(change: (state: ClawtrateState) => ClawtrateState): void;
            };
          };
          clawtrateFixture.setState((state) => {
            const here: BotHome = {
              ...{ id: "here", name: "This Mac", kind: "here", current: true, connected: false },
              gatewayId: state.connection.gatewayId,
              ...{ bots: state.bots, tasksByBot: state.tasksByBot },
            };
            const studio: BotHome = {
              ...{ id: "studio", name: "Studio", kind: "code", current: false, connected: true },
              ...{ gatewayId: "studio-engine", bots: state.bots.slice(0, 1), tasksByBot: {} },
            };
            return { ...state, botHomeId: here.id, botHomes: [here, studio] };
          });
        });
        await expect(strip(page).locator("strong")).toHaveText("The disk is full on this Mac");
        await picture(page, `engine-reconnect-disk-full-several-dark-${size.name}.png`);

        // Try again asks for a start at once, and the line says it connects meanwhile.
        await page.evaluate(() =>
          (window as unknown as { clawtrateFixture: { hold(): void } }).clawtrateFixture.hold(),
        );
        await strip(page).getByRole("button", { name: "Try again" }).click();
        // The host's own answer to it: it tries.
        await thisMac(page, { status: "reconnecting" });
        await expect(strip(page).locator("strong")).toHaveText("Connecting to this Mac…");
        await expect(waits).toHaveText("Can't reach this bot's computer right now.");
        await page.evaluate(() =>
          (
            window as unknown as { clawtrateFixture: { release(): void } }
          ).clawtrateFixture.release(),
        );
        await thisMac(page, { status: "connected", connectedAt: NOW.getTime() });
        await expect(page.getByText("The disk is full")).toHaveCount(0);
        await expect(box).toHaveText("Not sent yet");
        await expect(box).toBeEditable();
      });
    });
  }
});

test.describe("The engine away, light", () => {
  test.use(
    contextFor(
      SIZES.find(({ name }) => name === "1440")!,
      "light",
    ),
  );

  test("connecting, light: the open bot at work and one calm line", async ({ page }) => {
    await away(page, { status: "reconnecting", wait: wait(0, 0) }, { theme: "light" });
    await waiting(page, "Connecting to homelab…");
    await picture(page, `engine-reconnect-connecting-light-1440.png`);
  });
});
