// The connection screen on the engine, each of its states its own picture, dark, at 1440: this
// Mac's engine starting, this Mac's engine that didn't start, another machine the host gave up
// on, another machine that let this Mac go (panel 8), and versions that differ. And this computer's
// engine starting on Linux, at 1440 and at phone width.
// None asks for an address or a token, and none says "gateway". The host is the desktop app on
// its engine from its start (`?engine=on`).
import { test, type Page } from "@playwright/test";
import { GIVE_UP_MS, type ClawtrateState } from "../packages/core/src/index.ts";
import {
  contextFor,
  expect,
  hold,
  NOW,
  openFixture,
  OTTO_DISK,
  picture,
  SIZES,
  THEMES,
} from "./fixture.ts";

type Connection = Partial<ClawtrateState["connection"]>;

/**
 * The engine's connection screen before its first bots, with `connection` as the client has it,
 * on This Mac: the browser's own platform is not the scene's.
 */
async function connecting(page: Page, connection: Connection) {
  await openFixture(page, "scene=connecting&engine=on");
  await set(page, { computer: "this Mac", ...connection });
}

/**
 * The app on another machine's bots, which aren't there to show yet (`OtherComputerCover`): no
 * bots or tasks read from it, so the window draws its cover.
 */
async function onOther(page: Page, connection: Connection) {
  await openFixture(
    page,
    `scene=main&${OTTO_DISK}&access=admin&panel=closed&other=connected&engine=on`,
  );
  await set(page, {
    engine: true,
    computer: "studio",
    otherComputer: {
      name: "studio",
      host: "studio.example.net",
      current: true,
      here: "this Mac",
    },
    ...connection,
  });
}

/** The client's state with no bots or tasks read yet, and `connection` as given. */
async function set(page: Page, connection: Connection) {
  await page.evaluate((connection) => {
    const { clawtrateFixture } = window as unknown as {
      clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
    };
    clawtrateFixture.setState((state) => ({
      ...state,
      bots: [],
      tasksByBot: {},
      discovery: { ...state.discovery, tasksRead: null, botsRead: null },
      connection: { ...state.connection, ...connection },
    }));
  }, connection);
}

/** Nothing on the screen names a gateway, an address or a token. */
async function noGateway(page: Page) {
  await expect(page.locator("body")).not.toContainText(/gateway|token|ws:\/\//i);
}

const VERSION_ERROR = {
  code: "PROTOCOL_MISMATCH",
  message: "",
  hint: null,
  protocol: { gateway: null, client: 1 },
};

for (const size of SIZES.filter(({ name }) => name === "1440")) {
  test.describe(`The engine's connection screen at ${size.name}`, () => {
    test.use(contextFor(size));

    test("this Mac's engine starting: one line, no buttons", async ({ page }) => {
      await connecting(page, { status: "connecting" });
      await expect(page.getByTestId("engine-starting")).toHaveText(
        "Starting Clawtrate on this Mac…",
      );
      await expect(page.getByRole("main").getByRole("button")).toHaveCount(0);
      await noGateway(page);
      await picture(page, `engine-connect-starting-dark-${size.name}.png`);
    });

    test("F-150: another machine the host gave up on: what to check, and Try again", async ({
      page,
    }) => {
      await onOther(page, {
        status: "reconnecting",
        wait: { since: NOW.getTime() - 70_000, failed: 4, gaveUp: { why: "unreachable" } },
      });
      const screen = page.getByTestId("other-screen");
      await expect(screen.getByRole("heading")).toHaveText("Can't reach studio.");
      await expect(screen.getByText("Check that the computer is online.")).toBeVisible();
      await expect(screen.getByRole("button")).toHaveText(["Try again"]);
      await noGateway(page);
      await picture(page, `engine-connect-cant-reach-dark-${size.name}.png`);
    });

    test("another machine that refused this Mac's key: panel 8", async ({ page }) => {
      await onOther(page, {
        status: "error",
        error: { code: "DEVICE_SESSION_ENDED", message: "", hint: null },
      });
      const screen = page.getByTestId("other-screen");
      await expect(screen.getByText("This Mac is no longer connected to studio")).toBeVisible();
      await expect(screen.getByRole("button")).toHaveText(["Paste a setup code"]);
      await noGateway(page);
      await picture(page, `engine-connect-ended-dark-${size.name}.png`);
    });

    test("versions differ: another machine, then this Mac", async ({ page }) => {
      await onOther(page, { status: "error", error: VERSION_ERROR });
      const other = page.getByTestId("engine-version");
      await expect(other.getByRole("heading")).toHaveText("studio runs another version");
      await expect(other).toContainText(
        "Update Clawtrate on both computers, then press Try again.",
      );
      await expect(other.getByRole("button")).toHaveText(["Try again"]);
      await noGateway(page);
      await picture(page, `engine-connect-version-other-dark-${size.name}.png`);

      await connecting(page, { status: "error", error: VERSION_ERROR });
      const here = page.getByTestId("engine-version");
      await expect(here.getByRole("heading")).toHaveText(
        "Clawtrate's engine is from another version",
      );
      await expect(here).toContainText("Quit Clawtrate and open it again.");
      await expect(here.getByRole("button")).toHaveCount(0);
      await noGateway(page);
      await picture(page, `engine-connect-version-dark-${size.name}.png`);
    });
  });
}

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`This Mac's engine didn't start at ${size.name}`, () => {
    test.use(contextFor(size));

    test("F-730: the first failure offers only Try again", async ({ page }) => {
      await connecting(page, {
        status: "error",
        error: {
          code: "AUTH_TOKEN_MISMATCH",
          message: "The engine did not take this app's key.",
          hint: null,
        },
      });
      const failed = page.getByTestId("engine-failed");
      await expect(failed.getByRole("heading")).toHaveText("Couldn't start Clawtrate");
      await expect(page.getByRole("main").getByRole("button")).toHaveText(["Try again"]);
      await expect(failed.locator("details, a")).toHaveCount(0);
      await noGateway(page);
      await picture(page, `engine-connect-failed-dark-${size.name}.png`);
      await expect(failed.getByRole("alert")).toHaveText("Press Try again.");
    });

    test("F-730: after Try again fails, Details gives the latest reason and Troubleshooting opens the docs", async ({
      page,
    }) => {
      await connecting(page, { status: "disconnected" });
      await hold(page);
      const failed = page.getByTestId("engine-failed");
      await failed.getByRole("button", { name: "Try again" }).click();
      await expect(page.getByTestId("engine-starting")).toBeVisible();
      const message = "The engine did not take this app's key.";
      await set(page, {
        status: "error",
        error: { code: "AUTH_TOKEN_MISMATCH", message, hint: null },
      });
      await expect(failed.getByRole("button", { name: "Try again" })).toHaveAttribute(
        "data-variant",
        "primary",
      );
      await expect(failed.getByRole("link", { name: "Troubleshooting" })).toHaveAttribute(
        "href",
        "https://clawtrate.dev/docs/#troubleshooting",
      );
      await expect(failed.getByText(message)).toBeHidden();
      await noGateway(page);
      await picture(page, `engine-connect-retry-dark-${size.name}.png`);
      await failed.getByText("Details").click();
      await expect(failed.getByText(message)).toBeVisible();
      await picture(page, `engine-connect-details-dark-${size.name}.png`);
    });

    test("#1649: after Try again fails, Get help beside Troubleshooting says the engine isn't connected and offers Reconnect", async ({
      page,
    }) => {
      await connecting(page, { status: "disconnected" });
      await hold(page);
      const failed = page.getByTestId("engine-failed");
      await failed.getByRole("button", { name: "Try again" }).click();
      await expect(page.getByTestId("engine-starting")).toBeVisible();
      await set(page, { status: "disconnected" });
      await expect(failed.locator(".actions > *")).toHaveText([
        "Try again",
        "Get help",
        "Troubleshooting",
      ]);
      await failed.getByRole("button", { name: "Get help" }).click();
      const panel = page.getByTestId("get-help-panel");
      await expect(panel.getByTestId("help-engine")).toContainText(
        "Clawtrate isn't connected to your bots' engine.",
      );
      await expect(panel.getByTestId("help-checks").getByRole("listitem")).toHaveCount(1);
      await expect(panel.getByTestId("help-engine-fix")).toHaveText("Reconnect");
      await noGateway(page);
      await picture(page, `engine-connect-help-dark-${size.name}.png`);
      await panel.getByTestId("help-engine-fix").click();
      const sent = await page.evaluate(() =>
        (
          window as unknown as { clawtrateFixture: { sent: Array<{ type: string }> } }
        ).clawtrateFixture.sent.map((command) => command.type),
      );
      expect(sent).toContain("retry");
      // Connecting again starts the app's state afresh, and a failure does so once more: the panel
      // still says what is so, and Check again still answers.
      for (const status of ["connecting", "disconnected"] as const) {
        await page.evaluate(() => {
          const { clawtrateFixture } = window as unknown as {
            clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
          };
          clawtrateFixture.setState((state) => ({ ...state, help: null }));
        });
        await set(page, { status });
        await expect(panel.getByTestId("help-status")).toHaveText(
          status === "connecting" ? "Reconnecting…" : "",
        );
        await expect(panel.getByTestId("help-engine")).toContainText(
          "Clawtrate isn't connected to your bots' engine.",
        );
      }
      await expect(panel.getByTestId("help-check")).toBeEnabled();
    });
  });
}

/** Chromium's user agent on Linux, as the Linux app's window and a browser there send it. */
const LINUX_AGENT =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone"))
  test.describe(`This computer's engine starting on Linux at ${size.name}`, () => {
    test.use({ ...contextFor(size), userAgent: LINUX_AGENT });

    test("#6985: the Linux app's first screen says Starting Clawtrate on this computer, as a browser there does", async ({
      page,
    }) => {
      // The Linux app: its host says its system, and its engine hasn't named its computer yet.
      await openFixture(page, "scene=connecting&engine=on&platform=linux");
      const starting = page.getByTestId("engine-starting");
      await expect(starting).toHaveText("Starting Clawtrate on this computer…");
      await expect(page.getByRole("main").getByRole("button")).toHaveCount(0);
      await noGateway(page);
      await picture(page, `engine-connect-starting-linux-dark-${size.name}.png`);
      // A browser on Linux, whose host says no system, goes by its user agent.
      await openFixture(page, "scene=connecting&engine=on");
      await expect(starting).toHaveText("Starting Clawtrate on this computer…");
    });
  });

for (const theme of THEMES)
  for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
    test.describe(`This Mac's engine not answering, ${theme}, at ${size.name}`, () => {
      test.use(contextFor(size, theme));

      test("starting for five minutes, then it stopped responding, with Restart engine, which starts a new wait", async ({
        page,
      }) => {
        await page.clock.install({ time: NOW });
        await openFixture(page, "scene=connecting&engine=on", theme);
        await set(page, { computer: "this Mac", status: "connecting" });
        const starting = page.getByTestId("engine-starting");
        await expect(starting).toHaveText("Starting Clawtrate on this Mac…");
        await page.clock.runFor(GIVE_UP_MS - 1_000);
        await expect(starting).toBeVisible();
        await page.clock.runFor(1_000);
        const stopped = page.getByTestId("engine-stopped");
        // The state in full, in fewer words at phone width, as the strip says it.
        const [said, unsaid] = size.phone
          ? [".strip-short", ".strip-long"]
          : [".strip-long", ".strip-short"];
        await expect(stopped.locator(said)).toBeVisible();
        await expect(stopped.locator(said)).toHaveText(
          size.phone ? "Engine stopped responding" : "Clawtrate's engine stopped responding",
        );
        await expect(stopped.locator(unsaid)).toBeHidden();
        await expect(page.getByRole("main").getByRole("button")).toHaveText(["Restart engine"]);
        await noGateway(page);
        await picture(page, `engine-connect-stopped-${theme}-${size.name}.png`);
        // The strip's own restart: the engine starts again at once, and a new wait with it.
        await stopped.getByRole("button", { name: "Restart engine" }).click();
        await expect(page.getByTestId("engine-starting")).toHaveText(
          "Starting Clawtrate on this Mac…",
        );
        await expect(page.getByTestId("engine-stopped")).toHaveCount(0);
      });
    });
  }
