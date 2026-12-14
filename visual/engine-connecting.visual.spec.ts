// The connection screen on the engine, each of its states its own picture, dark, at 1440: this
// Mac's engine starting, this Mac's engine that didn't start, another machine still connecting
// after a long wait, another machine that let this Mac go (panel 8), and versions that differ.
// None asks for an address or a token, and none says "gateway". The host is the desktop app on
// its engine from its start (`?engine=on`).
import { test, type Page } from "@playwright/test";
import type { ClawtrateState } from "../packages/core/src/index.ts";
import { contextFor, expect, NOW, openFixture, OTTO_DISK, picture, SIZES } from "./fixture.ts";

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

    test("this Mac's engine didn't start: Try again", async ({ page }) => {
      await connecting(page, {
        status: "error",
        error: { code: "AUTH_TOKEN_MISMATCH", message: "", hint: null },
      });
      const failed = page.getByTestId("engine-failed");
      await expect(failed.getByRole("heading")).toHaveText("Couldn't start Clawtrate");
      await expect(failed).toContainText("Press Try again.");
      await expect(page.getByRole("main").getByRole("button")).toHaveText(["Try again"]);
      await noGateway(page);
      await picture(page, `engine-connect-failed-dark-${size.name}.png`);
    });

    test("F-150: another machine still connecting after a long wait: what to check, and Try now", async ({
      page,
    }) => {
      await onOther(page, {
        status: "reconnecting",
        wait: { since: NOW.getTime() - 3 * 60_000, failed: 2 },
      });
      const screen = page.getByTestId("other-screen");
      await expect(screen.getByRole("heading")).toHaveText("Still connecting to studio…");
      await expect(screen.getByText("Check that the machine is online.")).toBeVisible();
      await expect(screen.getByRole("button")).toHaveText(["Try now"]);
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
      await expect(other).toContainText("Update Clawtrate there, then press Try again.");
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
