// Tailscale SSH holding a machine's connection for a check in the browser, dark, at 1440 and at
// phone width: one prompt that names the machine, over the kept chat with a draft typed; Later, the
// status line that opens it again, a retry's check that doesn't; the check that ended; Verify. The
// host is the desktop app on another machine's engine (`?other=`); every name here is made up, and
// the window never holds the check's page.
import { test, type Page } from "@playwright/test";
import type { BridgeCommand, ClawtrateState } from "../packages/core/src/index.ts";
import {
  contextFor,
  expect,
  NOW,
  openFixture,
  OTTO_DISK,
  picture,
  settingsPage,
  SIZES,
} from "./fixture.ts";

const KEY = "agent:otto:disk-space";
const DRAFT = "Can you draft those four?";
const TITLE = "Verify access to studio";
const LINE = "Tailscale needs you to verify access to studio.";

type Fixture = {
  setState(change: (state: ClawtrateState) => ClawtrateState): void;
  sent: BridgeCommand[];
};

/**
 * Studio's engine as a fresh start shows it from its kept view, not yet connected, in one wait,
 * with Tailscale's check as the host says it: waiting, ended, or none.
 */
async function machine(page: Page, check: "waiting" | "ended" | null, attempt = 0) {
  await page.evaluate(
    ({ key, check, wait, at, since }) => {
      const fixture = (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture;
      fixture.setState((state) => ({
        ...state,
        connection: {
          ...state.connection,
          status: "connecting" as const,
          canWrite: false,
          engine: true,
          computer: "studio",
          otherComputer: {
            name: "studio",
            host: "studio.example.net",
            current: true,
            here: "this Mac",
          },
          wait,
          saved: { at, tasks: [key], url: state.connection.gatewayUrl },
          machine: {
            kept: { name: "studio", current: true, revoked: false, removal: null },
            run: null,
            ...(check === null ? {} : { check: { state: check, name: "studio", key: since } }),
          },
        },
      }));
    },
    {
      key: KEY,
      check,
      wait: { since: NOW.getTime() - 20_000, failed: 0 },
      since: NOW.getTime() - 20_000 + attempt,
      at: NOW.getTime() - 5 * 60_000,
    },
  );
}

/** The kept chat with a draft typed, before Tailscale asks for anything. */
async function drafted(page: Page) {
  await openFixture(page, `scene=main&${OTTO_DISK}&access=admin&panel=closed&other=connected`);
  await machine(page, null);
  await page.getByTestId("composer-input").fill(DRAFT);
}

const prompt = (page: Page) => page.getByTestId("tailscale-check");
const statusLine = (page: Page) => page.getByTestId("saved-wait");
const sent = (page: Page, type: BridgeCommand["type"]) =>
  page.evaluate(
    (type) =>
      (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.sent.filter(
        (command) => command.type === type,
      ).length,
    type,
  );

/**
 * This Mac's own bots while an Add of studio over SSH is at its Connect step (nothing kept yet, no
 * wait), or while Connect again tries studio after it let this Mac go: Tailscale's check holds
 * that try.
 */
async function pressed(page: Page, how: "add" | "again", before?: () => Promise<void>) {
  await openFixture(page, `scene=main&${OTTO_DISK}&access=admin&panel=closed&other=connected`);
  await before?.();
  await page.evaluate(
    ({ how, key }) => {
      const fixture = (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture;
      fixture.setState((state) => ({
        ...state,
        connection: {
          ...state.connection,
          machine: {
            kept:
              how === "add"
                ? null
                : { name: "studio", current: false, revoked: true, removal: null },
            run: { name: "studio", step: "connect", status: "running", results: {} },
            check: { state: "waiting", name: "studio", key },
          },
        },
      }));
    },
    { how, key: NOW.getTime() },
  );
}

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`Tailscale's check at ${size.name}`, () => {
    test.use(contextFor(size));

    test("F-716: one prompt names the machine, with Verify with Tailscale and Later, the draft kept", async ({
      page,
    }) => {
      await drafted(page);
      await machine(page, "waiting");
      const dialog = prompt(page);
      await expect(dialog).toBeVisible();
      await expect(dialog.getByRole("heading")).toHaveText(TITLE);
      await expect(dialog).toContainText("Tailscale needs you to verify access to this machine.");
      await expect(dialog.getByRole("button")).toHaveText(["Later", "Verify with Tailscale"]);
      await expect(page.getByTestId("tailscale-check")).toHaveCount(1);
      await picture(page, `tailscale-check-dark-${size.name}.png`);
    });

    test("F-716: a check at Add's Connect step opens the prompt, naming the machine", async ({
      page,
    }) => {
      await pressed(page, "add");
      const dialog = prompt(page);
      await expect(dialog).toBeVisible();
      await expect(dialog.getByRole("heading")).toHaveText(TITLE);
      await expect(dialog.getByRole("button")).toHaveText(["Later", "Verify with Tailscale"]);
      await picture(page, `tailscale-check-add-dark-${size.name}.png`);
      await dialog.getByRole("button", { name: "Verify with Tailscale" }).click();
      expect(await sent(page, "machineVerify")).toBe(1);
    });

    test("F-716: a check at Add's Connect step, with Settings open, opens the prompt over it; Later leaves Settings where it was", async ({
      page,
    }) => {
      const settings = settingsPage(page);
      const title = page.getByTestId("settings").locator("#b-section-title");
      let shown = "";
      await pressed(page, "add", async () => {
        await page.keyboard.press("ControlOrMeta+,");
        await expect(settings.first()).toBeVisible();
        if (!size.phone) shown = (await title.textContent())!.trim();
      });
      const dialog = prompt(page);
      await expect(dialog.getByRole("heading")).toHaveText(TITLE);
      await expect(settings.first()).toBeAttached();
      await dialog.getByRole("button", { name: "Later" }).click();
      await expect(dialog).toHaveCount(0);
      await expect(settings.first()).toBeVisible();
      if (!size.phone) await expect(title).toHaveText(shown);
    });

    test("F-716: a check during Connect again opens the prompt, with no wait", async ({ page }) => {
      await pressed(page, "again");
      await expect(prompt(page).getByRole("heading")).toHaveText(TITLE);
    });

    test("F-716: Later closes it, a retry's check never opens it again, and the status line does", async ({
      page,
    }) => {
      await drafted(page);
      await machine(page, "waiting");
      await prompt(page).getByRole("button", { name: "Later" }).click();
      await expect(prompt(page)).toHaveCount(0);
      await expect(statusLine(page)).toContainText(LINE);
      await expect(statusLine(page).getByRole("button")).toHaveText(["Verify"]);
      // The draft stays, and Send waits for the chat to sync.
      await expect(page.getByTestId("composer-input")).toHaveValue(DRAFT);
      await expect(page.getByTestId("send")).toBeDisabled();
      await picture(page, `tailscale-check-later-dark-${size.name}.png`);

      // A new try in the same wait, with a check of its own: said in the line, no prompt.
      await machine(page, null);
      await expect(statusLine(page)).toHaveCount(0);
      await machine(page, "waiting", 1);
      await expect(statusLine(page)).toContainText(LINE);
      await expect(prompt(page)).toHaveCount(0);

      await statusLine(page).getByRole("button", { name: "Verify" }).click();
      await expect(prompt(page)).toBeVisible();
      expect(await sent(page, "machineVerify")).toBe(0);
      await prompt(page).getByRole("button", { name: "Verify with Tailscale" }).click();
      await expect(prompt(page)).toHaveCount(0);
      expect(await sent(page, "machineVerify")).toBe(1);
      await expect(page.getByTestId("composer-input")).toHaveValue(DRAFT);
    });

    test("F-716: a check that ended offers Try again for a new one, and another machine retires it", async ({
      page,
    }) => {
      await drafted(page);
      await machine(page, "waiting");
      await expect(prompt(page)).toBeVisible();
      await machine(page, "ended");
      const dialog = prompt(page);
      await expect(dialog.getByRole("heading")).toHaveText("Tailscale's check for studio ended");
      await expect(dialog).toContainText("Try again to get a new one.");
      await expect(dialog.getByRole("button")).toHaveText(["Later", "Try again"]);
      await picture(page, `tailscale-check-ended-dark-${size.name}.png`);
      const retries = await sent(page, "retry");
      await dialog.getByRole("button", { name: "Try again" }).click();
      expect(await sent(page, "retry")).toBe(retries);
      const checks = await page.evaluate(() =>
        (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.sent.filter(
          (command) => command.type === "machineRetryCheck",
        ),
      );
      expect(checks).toEqual([
        { type: "machineRetryCheck", name: "studio", key: NOW.getTime() - 20_000 },
      ]);
      expect(await sent(page, "machineVerify")).toBe(0);

      // The host retires the check when the machine changes: the prompt goes with it.
      await machine(page, null);
      await expect(prompt(page)).toHaveCount(0);
    });
  });
}
