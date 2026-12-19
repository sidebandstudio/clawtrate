// Settings › Machines on this Mac's engine (panel 9), a machine's page connected, waiting for it
// and no longer connected (panel 8 on it), its phone's code (making one, the shared code sheet
// with the code, the phone that joined and the code expired, and what stopped it), the Remove sheet,
// a failed removal, the removed line with its "i", and a computer added with a
// setup code: its page and its Remove sheet. The host is the desktop app; the machine commands are
// the test's, answered as the host would. Every name and command is made up.
import { test, type Page } from "@playwright/test";
import type { ClawtrateState, EngineAgent } from "../packages/core/src/index.ts";
import {
  contextFor,
  expect,
  NOW,
  openFixture,
  OTTO_DISK,
  picture,
  settingsPage,
  SIZES,
  type Theme,
} from "./fixture.ts";

const ENDED = {
  status: "error",
  error: { code: "DEVICE_SESSION_ENDED", message: "", hint: null },
} as const;

type Change = Partial<ClawtrateState["connection"]>;

/** What the SSH machine's engine lists its bots running on: Claude Code and Codex, both ready. */
const AGENTS: EngineAgent[] = (["claude", "codex"] as const).map((agent) => ({
  agent,
  state: "ready",
  canInstall: true,
  canSignIn: true,
  installCommand: null,
  installing: false,
  installUnfinished: false,
  signingIn: false,
  lastSignIn: null,
}));

/** The app on the machine added over SSH, as the host shows it. */
const onBox = (change: Change = {}): Change => ({
  computer: "homelab",
  otherComputer: { name: "homelab", host: "homelab", current: true, here: "this Mac" },
  machine: { kept: { name: "homelab", current: true, revoked: false, removal: null }, run: null },
  ...change,
});

// The local Windows engine reports "this PC". The remote keeps its SSH name.
const windowsBox = onBox({
  ...ENDED,
  otherComputer: { name: "homelab", host: "homelab", current: true, here: "this PC" },
  machine: { kept: { name: "homelab", current: true, revoked: true, removal: null }, run: null },
});

/** Replay host states from the stream tests. Only a successful Add replaces homelab. */
async function machineRun(
  page: Page,
  name: string,
  phase: "waiting" | "ended" | "pending" | "next" | "done",
) {
  await page.evaluate(
    ({ name, phase, key }) => {
      const fixture = (
        window as unknown as {
          clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
        }
      ).clawtrateFixture;
      const done = phase === "done";
      const ended = phase === "ended";
      const current = done ? name : "homelab";
      fixture.setState((state) => ({
        ...state,
        connection: {
          ...state.connection,
          ...(done ? { status: "connected" as const, error: null } : {}),
          computer: current,
          otherComputer: { name: current, host: current, current: true, here: "this PC" },
          machine: {
            kept: { name: current, current: true, revoked: !done, removal: null },
            run: {
              name,
              step: name === "studio" && phase === "pending" ? "connected" : "connect",
              status: done ? "done" : ended ? "stopped" : "running",
              results: ended ? { connect: { state: "connect-failed", at: "pair" } } : {},
            },
            ...(done || phase === "pending"
              ? {}
              : {
                  check: { name, key, state: ended ? ("ended" as const) : ("waiting" as const) },
                }),
          },
        },
      }));
    },
    { name, phase, key: phase === "next" ? 2 : 1 },
  );
}

async function expectRetry(page: Page, name: string) {
  const commands = await page.evaluate(() =>
    (
      window as unknown as { clawtrateFixture: { sent: { type: string }[] } }
    ).clawtrateFixture.sent.filter((command) =>
      ["machineRetryCheck", "retry", "machineVerify"].includes(command.type),
    ),
  );
  expect(commands).toEqual([{ type: "machineRetryCheck", name, key: 1 }]);
}

/** The app on a computer added with a setup code. */
const onCode: Change = {
  computer: "studio",
  otherComputer: { name: "studio", host: "studio.example.net", current: true, here: "this Mac" },
};

/** A phone's code from homelab's engine, for pictures only, good for five minutes or already over. */
const PHONE_LINK = "clawtrate://pair?host=homelab.example.com&code=PICTURESONLYABCDEFGH";
const CODE_ID = "code-pictures";
const made = (expiresAtMs = NOW.getTime() + 5 * 60_000) => ({
  kind: "made",
  link: PHONE_LINK,
  expiresAtMs,
  host: "homelab.example.com",
  codeId: CODE_ID,
});
/** The phone that joins with it, as homelab's engine says it. */
const JOINED = { codeId: CODE_ID, deviceId: "device-iphone", name: "iPhone" };

/**
 * This Mac's engine with `change` on its connection, and the machine commands answered here:
 * Remove with `removal`, a phone's code with `phone` ("wait" never answers; a code with
 * `joins` is followed by the phone that joined with it). Settings opens on Machines.
 */
async function open(
  page: Page,
  theme: Theme,
  change: Change = {},
  removal: unknown = null,
  phone: unknown = null,
  joins = false,
) {
  await openFixture(
    page,
    `scene=main&${OTTO_DISK}&access=admin&panel=closed&other=connected`,
    theme,
  );
  await page.evaluate(
    ({ change, removal, phone, joins, joined, agents }) => {
      const host = window as unknown as {
        clawtrateFixture: {
          invoke(command: { type: string }): Promise<unknown>;
          send(command: { type: string }): Promise<unknown>;
          setState(change: (state: ClawtrateState) => ClawtrateState): void;
        };
      };
      const fixture = host.clawtrateFixture;
      const answers: Record<string, unknown> = {
        machinesFound: [],
        machineRemove: removal,
        machineForget: undefined,
        machineUse: undefined,
        machineAdd: undefined,
        machineConnectAgain: undefined,
        otherComputerPhoneCode: phone,
        machinePhoneRemove: { kind: "removed" },
      };
      const invoke = fixture.invoke.bind(fixture);
      const send = fixture.send.bind(fixture);
      // Removed, or forgotten here: the app is back on this Mac, and the machine is gone.
      const gone = () =>
        fixture.setState((state) => {
          const { otherComputer: _, machine: __, ...connection } = state.connection;
          return { ...state, connection: { ...connection, computer: "this Mac" } };
        });
      fixture.invoke = (command) => {
        if (!(command.type in answers)) return invoke(command);
        if (command.type === "otherComputerPhoneCode" && phone === "wait")
          return new Promise(() => {});
        // The phone joins a moment after its code is shown, as homelab's engine says it.
        if (command.type === "otherComputerPhoneCode" && joins)
          setTimeout(
            () =>
              fixture.setState((state) => ({
                ...state,
                connection: { ...state.connection, joined },
              })),
            50,
          );
        if (
          command.type === "machineRemove" &&
          (removal as { state?: string })?.state === "removed"
        )
          gone();
        return Promise.resolve(answers[command.type]);
      };
      fixture.send = (command) => {
        if (!(command.type in answers)) return send(command);
        if (command.type === "machineForget") gone();
        return Promise.resolve();
      };
      fixture.setState((state) => ({
        ...state,
        connection: { ...state.connection, engine: true, computer: "this Mac", ...change },
        // The SSH machine's engine lists what its bots run on.
        ...(change.machine ? { engineAgents: agents } : {}),
      }));
    },
    { change, removal, phone, joins, joined: JOINED, agents: AGENTS },
  );
  return openMachines(page);
}

async function openMachines(page: Page) {
  await page.keyboard.press("ControlOrMeta+,");
  const settings = settingsPage(page);
  await settings
    .getByRole("button", { name: /^Machines/ })
    .first()
    .click();
  await expect(settings.getByRole("heading", { name: "Machines" })).toBeVisible();
  return settings;
}

/** A machine's page, from its row. */
async function machinePage(page: Page, settings: ReturnType<Page["getByRole"]>, kind: string) {
  await settings.locator(`[data-machine="${kind}"] .mh-open`).click();
  await expect(settings.getByTestId("machine-page")).toBeVisible();
}

/** Remove…, from the machine's page. */
async function removeSheet(page: Page, settings: ReturnType<Page["getByRole"]>, label: RegExp) {
  await settings.getByRole("button", { name: label }).click();
  const sheet = page.getByTestId("machine-remove");
  await expect(sheet).toBeVisible();
  return sheet;
}

for (const theme of ["dark", "light"] as const) {
  for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
    const name = (scene: string) => `machines-${scene}-${theme}-${size.name}.png`;

    test.describe(`Settings › Machines, ${theme}, at ${size.name}`, () => {
      test.use(contextFor(size, theme));

      test("This Mac only: where the bots live, Add a machine, and a phone", async ({ page }) => {
        const settings = await open(page, theme);
        const here = settings.locator('[data-machine="here"]');
        await expect(here).toContainText("This MacYour bots");
        await expect(here).toContainText("Bots here work while this Mac is on.");
        await expect(settings.getByText("Over SSH, or with a setup code")).toBeVisible();
        await expect(settings.getByText("Connect a phone to this Mac")).toBeVisible();
        await picture(page, name("here"));
      });

      test("an SSH machine where the bots live, and This Mac with Switch", async ({ page }) => {
        const settings = await open(page, theme, onBox());
        const box = settings.locator('[data-machine="ssh"]');
        await expect(box).toContainText("homelabYour bots");
        await expect(box).toContainText("Over SSH");
        await expect(box).toContainText("Connected");
        await expect(
          settings.locator('[data-machine="here"]').getByRole("button", { name: "Switch" }),
        ).toBeVisible();
        await picture(page, name("ssh"));
      });

      test("the SSH machine's page, connected", async ({ page }) => {
        const settings = await open(page, theme, onBox());
        await machinePage(page, settings, "ssh");
        await expect(settings.getByText("Connected · over SSH")).toBeVisible();
        await expect(settings.getByRole("button", { name: "What your bots run on" })).toBeVisible();
        await expect(
          settings.getByRole("button", { name: "Remove Clawtrate from homelab…" }),
        ).toBeVisible();
        await picture(page, name("ssh-page"));
      });

      /** The SSH machine's page with its phone's code asked for, answered with `phone`. */
      const phonePage = async (page: Page, phone: unknown, joins = false) => {
        const settings = await open(page, theme, onBox(), null, phone, joins);
        await machinePage(page, settings, "ssh");
        const card = settings.getByTestId("machine-phone");
        await card.getByRole("button", { name: "Make a code" }).click();
        return card;
      };
      const sheetOf = (page: Page) => page.getByTestId("machine-phone-sheet");
      const darkWide = theme === "dark" && size.name === "1440";

      if (theme === "dark") {
        test("the SSH machine's phone: panel 1, the code it made, leading to its Tailscale name", async ({
          page,
        }) => {
          await phonePage(page, made());
          const sheet = sheetOf(page);
          await expect(sheet.getByText("Scan this with Clawtrate on your iPhone")).toBeVisible();
          await expect(sheet.getByTestId("phone-leads")).toHaveText(
            /^It leads to homelab\.example\.com, a Tailscale name\. Expires at .+\.$/,
          );
          await expect(sheet.getByRole("button", { name: "Copy code" })).toBeVisible();
          await expect(sheet.getByRole("button", { name: "Make a new code" })).toBeVisible();
          // The code is in its QR and Copy code alone: no link on the sheet or the row.
          await expect(page.getByText(/clawtrate:\/\//)).toHaveCount(0);
          await picture(page, name("ssh-phone-code"));
        });

        test("the SSH machine's phone: panel 2, the phone that joined with that code", async ({
          page,
        }) => {
          await phonePage(page, made(), true);
          const sheet = sheetOf(page);
          await expect(sheet.getByText("iPhone is connected")).toBeVisible();
          await expect(sheet.getByRole("button", { name: "Remove" })).toBeVisible();
          await expect(sheet.getByRole("button", { name: "Done" })).toBeVisible();
          await picture(page, name("ssh-phone-joined"));
          // Remove asks first, then removes it on homelab and closes the sheet.
          await sheet.getByRole("button", { name: "Remove" }).click();
          await page.getByTestId("phone-remove").getByRole("button", { name: "Remove" }).click();
          await expect(sheet).toHaveCount(0);
        });
      }

      if (darkWide) {
        test("the SSH machine's phone: making a code", async ({ page }) => {
          const card = await phonePage(page, "wait");
          await expect(card.getByRole("button", { name: "Making a code…" })).toHaveAttribute(
            "aria-disabled",
            "true",
          );
          await picture(page, name("ssh-phone-waiting"));
        });

        test("the SSH machine's phone: the code expired", async ({ page }) => {
          await phonePage(page, made(NOW.getTime()));
          const sheet = sheetOf(page);
          await expect(sheet.getByText("This code has expired.")).toBeVisible();
          await expect(sheet.getByRole("button", { name: "Make a new code" })).toBeVisible();
          await expect(sheet.getByText("Scan this with Clawtrate on your iPhone")).toHaveCount(0);
          await picture(page, name("ssh-phone-expired"));
        });

        for (const [state, line, button] of [
          [
            "no-phone",
            "Your phone can't reach homelab yet. Check that Tailscale is on and signed in on homelab, then press Try again.",
            "Try again",
          ],
          ["not-installed", "Clawtrate isn't installed on homelab any more.", "Install again"],
          [
            "not-running",
            "Clawtrate isn't running on homelab. Press Try again to start it there.",
            "Try again",
          ],
          [
            "phone-code-failed",
            "Couldn't make a code for your phone. Press Try again.",
            "Try again",
          ],
        ] as const)
          test(`the SSH machine's phone: ${state}`, async ({ page }) => {
            const card = await phonePage(page, { kind: "refused", state, at: "pair" });
            await expect(card.getByTestId("machine-phone-stop")).toHaveText(line);
            await expect(card.getByRole("button", { name: button })).toBeVisible();
            await expect(sheetOf(page)).toHaveCount(0);
            await picture(page, name(`ssh-phone-${state}`));
          });
      }

      test("F-150: the SSH machine's page while it waits: the wait's words, and Try now", async ({
        page,
      }) => {
        const wait = { since: NOW.getTime() - 3 * 60_000, failed: 2 };
        const settings = await open(page, theme, onBox({ status: "reconnecting", wait }));
        await machinePage(page, settings, "ssh");
        const card = settings.getByTestId("other-waiting");
        await expect(card.getByRole("status")).toHaveText("Still connecting to homelab…");
        await expect(card.getByRole("button", { name: "Try now" })).toBeVisible();
        await expect(settings.getByText(/Can't reach/)).toHaveCount(0);
      });

      test("F-150: the SSH machine's page once the host gave up: what to check, and Try again", async ({
        page,
      }) => {
        const wait = {
          since: NOW.getTime() - 70_000,
          failed: 4,
          gaveUp: { why: "unreachable" as const },
        };
        const settings = await open(page, theme, onBox({ status: "reconnecting", wait }));
        await machinePage(page, settings, "ssh");
        const card = settings.getByTestId("other-waiting");
        await expect(card.getByRole("status")).toHaveText(
          "Can't reach homelab.Check that the machine is online.",
        );
        await expect(card.getByRole("button", { name: "Try again" })).toBeVisible();
        await picture(page, name("ssh-unreachable"));
      });

      test("the SSH machine's page, not connected", async ({ page }) => {
        const settings = await open(page, theme, onBox(ENDED));
        await machinePage(page, settings, "ssh");
        await expect(
          settings.getByText("This Mac is no longer connected to homelab"),
        ).toBeVisible();
        await expect(
          settings.getByText("It was removed there, or went unused for 30 days.", { exact: true }),
        ).toBeVisible();
        await expect(settings.getByRole("button", { name: "Connect again" })).toBeVisible();
        await picture(page, name("ssh-ended"));
      });

      test("F-716: the SSH machine's page, not connected, once Connect again's check ended: Try again asks again", async ({
        page,
      }) => {
        const settings = await open(page, theme, windowsBox);
        await machinePage(page, settings, "ssh");
        const card = settings.getByTestId("other-ended");
        // Connect again's try waits on Tailscale's check: the prompt opens by itself, once.
        await machineRun(page, "homelab", "waiting");
        const prompt = page.getByTestId("tailscale-check");
        await expect(prompt.getByRole("heading")).toHaveText("Verify access to homelab");
        await prompt.getByRole("button", { name: "Later" }).click();
        await expect(card).toContainText("Tailscale needs you to verify access to homelab.");
        await expect(card.getByRole("button")).toHaveText(["Verify"]);

        // Its code ran out with the check unanswered: the page offers a new try, no stale page.
        await machineRun(page, "homelab", "ended");
        await expect(prompt).toHaveCount(0);
        await expect(card).toContainText("Tailscale's check for homelab ended");
        await expect(card.getByRole("button")).toHaveText(["Try again"]);
        // The host answers the retry with Connect again, which makes a new code.
        await expect(card).toContainText("This PC is no longer connected to homelab");
        await card.getByRole("button", { name: "Try again" }).click();
        await expectRetry(page, "homelab");
        await machineRun(page, "homelab", "pending");
        await expect(card).toContainText("Connecting to homelab");
        await expect(card).not.toContainText("removed");
        const pending = card.getByRole("button");
        await expect(pending).toBeDisabled();
        await expect(pending).toBeFocused();
        await page.keyboard.press("Enter");
        await expectRetry(page, "homelab");
        await machineRun(page, "homelab", "next");
        await expect(prompt.getByRole("heading")).toHaveText("Verify access to homelab");
        await page.keyboard.press("Escape");
        await expect(prompt).toHaveCount(0);
        await expect(card.getByRole("button", { name: "Verify" })).toBeFocused();
        await machineRun(page, "homelab", "done");
        await expect(card).toHaveCount(0);
        await openMachines(page);
        await expect(settings.locator('[data-machine="ssh"]')).toContainText("homelabYour bots");
        await expect(settings.getByTestId("machine-state")).toContainText("Connected");
      });

      test("F-716: Add retries studio's own check while homelab is current", async ({ page }) => {
        const settings = await open(page, theme, windowsBox);
        const current = settings.locator('[data-machine="ssh"]');
        await expect(current).toContainText("homelabYour bots");
        await settings.getByRole("button", { name: /^Add a machine/ }).click();
        const add = page.getByTestId("add-machine");
        await add.getByRole("textbox").fill("studio");
        await add.getByRole("button", { name: "Add", exact: true }).click();
        const run = page.getByTestId("machine-run");
        await expect(run).toBeVisible();
        await machineRun(page, "studio", "waiting");
        const prompt = page.getByTestId("tailscale-check");
        await expect(prompt.getByRole("heading")).toHaveText("Verify access to studio");
        await prompt.getByRole("button", { name: "Later" }).click();
        await run.getByRole("button", { name: "Verify" }).click();
        await expect(prompt).toBeVisible();
        await machineRun(page, "studio", "ended");
        await expect(prompt.getByRole("heading")).toHaveText("Tailscale's check for studio ended");
        await page.keyboard.press("Escape");
        await expect(run.getByRole("heading")).toHaveText("Tailscale's check for studio ended");
        await expect(run.getByRole("heading")).toBeFocused();
        await run.getByRole("button", { name: "Try again" }).click();
        await expectRetry(page, "studio");
        await machineRun(page, "studio", "pending");
        await expect(run.getByRole("heading")).toBeFocused();
        await expect(run).toContainText("Connecting over SSH");
        await expect(run).toContainText("studio");
        await expect(run).not.toContainText("removed");
        await expect(current).toContainText("homelabYour bots");
        await machineRun(page, "studio", "next");
        await expect(prompt.getByRole("heading")).toHaveText("Verify access to studio");
        await machineRun(page, "studio", "done");
        await expect(prompt).toHaveCount(0);
        await expect(run).toHaveCount(0);
        await openMachines(page);
        await expect(current).toContainText("studioYour bots");
        await expect(current).toContainText("Connected");
        await expect(current).not.toContainText("homelab");
      });

      test("Remove: what it does, then Remove", async ({ page }) => {
        const settings = await open(page, theme, onBox());
        await machinePage(page, settings, "ssh");
        const sheet = await removeSheet(page, settings, /^Remove Clawtrate from homelab/);
        await expect(
          sheet.getByRole("heading", { name: "Remove Clawtrate from homelab?" }),
        ).toBeVisible();
        await picture(page, name("remove"));
      });

      for (const at of ["reach", "running"]) {
        test(`a removal that failed at ${at}`, async ({ page }) => {
          const settings = await open(page, theme, onBox(), { state: "remove-failed", at });
          await machinePage(page, settings, "ssh");
          const sheet = await removeSheet(page, settings, /^Remove Clawtrate from homelab/);
          await sheet.getByRole("button", { name: "Remove", exact: true }).click();
          await expect(
            sheet.getByText(
              at === "reach"
                ? "Couldn't reach homelab to remove Clawtrate."
                : "Couldn't remove Clawtrate from homelab. It's still installed there, and your bots keep running.",
            ),
          ).toBeVisible();
          await expect(sheet.getByRole("button", { name: "Try again" })).toBeVisible();
          await expect(
            sheet.getByRole("button", { name: "Only remove it from this Mac", exact: true }),
          ).toBeVisible();
          await picture(page, name(`remove-failed-${at}`));
        });
      }

      test("removed: the line at the top of Machines, its i open", async ({ page }) => {
        const settings = await open(page, theme, onBox(), {
          state: "removed",
          lingering: "on",
          lingerOffCommand: "loginctl disable-linger sam",
        });
        await machinePage(page, settings, "ssh");
        const sheet = await removeSheet(page, settings, /^Remove Clawtrate from homelab/);
        await sheet.getByRole("button", { name: "Remove", exact: true }).click();
        await expect(sheet).toHaveCount(0);
        await expect(settings.locator('[data-machine="ssh"]')).toHaveCount(0);
        const line = settings.getByTestId("machine-removed");
        await expect(line).toContainText(
          "Removed Clawtrate from homelab. Your bots and their files stay there.",
        );
        await line.getByRole("button", { name: /^About/ }).click();
        await expect(settings.getByText("loginctl disable-linger sam")).toBeVisible();
        await picture(page, name("removed"));
      });

      test("a computer added with a setup code: its page", async ({ page }) => {
        const settings = await open(page, theme, onCode);
        await machinePage(page, settings, "code");
        await expect(settings.getByText("Connected · with a setup code")).toBeVisible();
        await expect(settings.getByRole("button", { name: "Make a code" })).toBeVisible();
        await expect(
          settings.getByRole("button", { name: "Remove studio from this Mac…" }),
        ).toBeVisible();
        await picture(page, name("code-page"));
      });

      if (theme === "dark") {
        test("F-150: a computer added with a setup code whose Try now stopped says to remove and add it again", async ({
          page,
        }) => {
          const settings = await open(page, theme, {
            ...onCode,
            status: "error",
            error: { code: "MALFORMED", message: "", hint: null },
            retryAt: null,
            wait: { since: NOW.getTime(), failed: 0, stopped: true },
          });
          await machinePage(page, settings, "code");
          const card = settings.getByTestId("other-waiting");
          await expect(card.getByRole("status")).toHaveText(
            "Couldn't connect to studio.Remove it and add it again with a new setup code.",
          );
          await expect(card.getByRole("button")).toHaveCount(0);
          await expect(
            settings.getByRole("button", { name: "Remove studio from this Mac…" }),
          ).toBeVisible();
          await picture(page, name("code-stopped"));
        });
      }

      test("a computer added with a setup code: its Remove sheet", async ({ page }) => {
        const settings = await open(page, theme, onCode);
        await machinePage(page, settings, "code");
        const sheet = await removeSheet(page, settings, /^Remove studio from this Mac/);
        await expect(
          sheet.getByRole("heading", { name: "Remove studio from this Mac?" }),
        ).toBeVisible();
        await expect(
          sheet.getByText("Clawtrate and your bots keep running on studio."),
        ).toBeVisible();
        await picture(page, name("code-remove"));
      });
    });
  }
}

test.describe("Settings › Machines › Add a machine, dark, at 1440", () => {
  test.use(
    contextFor(
      SIZES.find(({ name }) => name === "1440")!,
      "dark",
    ),
  );

  const setRun = (page: Page, status: "running" | "stopped") =>
    page.evaluate((status) => {
      const { clawtrateFixture } = window as unknown as {
        clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
      };
      clawtrateFixture.setState((state) => ({
        ...state,
        connection: {
          ...state.connection,
          machine: {
            kept: null,
            run: {
              name: "homelab",
              step: "connected",
              status,
              results: status === "stopped" ? { reach: { state: "unreachable" } } : {},
            },
          },
        },
      }));
    }, status);
  const addHomelab = async (page: Page) => {
    const settings = await open(page, "dark");
    await settings.getByRole("button", { name: /^Add a machine/ }).click();
    const sheet = page.getByTestId("add-machine");
    await sheet.getByRole("textbox").fill("homelab");
    await sheet.getByRole("button", { name: "Add" }).click();
    return settings;
  };

  test("a setup that stopped goes back to Add a machine, with the name still in it, by Back or Escape", async ({
    page,
  }) => {
    await addHomelab(page);
    await setRun(page, "stopped");
    const run = page.getByTestId("machine-run");
    await expect(run.getByRole("heading", { name: "Can't reach homelab." })).toBeVisible();
    await picture(page, "machines-add-stopped-dark-1440.png");
    await run.getByRole("button", { name: "Back" }).click();
    await expect(run).toHaveCount(0);
    const field = page.getByTestId("add-machine").getByRole("textbox");
    await expect(field).toHaveValue("homelab");
    await page.getByTestId("add-machine").getByRole("button", { name: "Add" }).click();
    await expect(run.getByRole("heading", { name: "Can't reach homelab." })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(field).toHaveValue("homelab");
  });

  test("Back while a setup runs closes Add a machine; opening it again shows that setup, and once it stopped, why", async ({
    page,
  }) => {
    const settings = await addHomelab(page);
    await setRun(page, "running");
    const run = page.getByTestId("machine-run");
    await picture(page, "machines-add-running-dark-1440.png");
    await run.getByRole("button", { name: "Back" }).click();
    await expect(run).toHaveCount(0);
    await expect(page.getByTestId("add-machine")).toHaveCount(0);
    await settings.getByRole("button", { name: /^Add a machine/ }).click();
    await expect(run.getByText("Connecting over SSH…")).toBeVisible();
    await page.keyboard.press("Escape");
    await setRun(page, "stopped");
    await settings.getByRole("button", { name: /^Add a machine/ }).click();
    await expect(run.getByRole("heading", { name: "Can't reach homelab." })).toBeVisible();
  });
});
