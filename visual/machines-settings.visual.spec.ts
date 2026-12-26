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
        // One its SSH settings name, so Add computer goes to that name first (#5715).
        machinesFound: [
          { name: "attic", names: ["attic"], from: ["ssh"], windows: false, online: null },
        ],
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
  await page.keyboard.press("ControlOrMeta+,");
  const settings = settingsPage(page);
  await settings
    .getByRole("button", { name: /^Computers/ })
    .first()
    .click();
  await expect(settings.getByRole("heading", { name: "Computers" })).toBeVisible();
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
        await expect(here).toContainText("This device");
        await expect(settings.getByRole("button", { name: "Add computer" })).toBeVisible();
        // The fixture's engine has an iPhone paired: the row names it.
        await expect(settings.getByTestId("settings-your-phone")).toContainText("iPhonePaired");
        await picture(page, name("here"));
      });

      test("#3725: get the iPhone beta without making a setup code", async ({ page }) => {
        const settings = await open(page, theme);
        const link = settings.getByRole("link", { name: "Get the iPhone app on TestFlight" });
        await expect(link).toHaveAttribute("href", "https://testflight.apple.com/join/eHGeScRV");
        await expect(link).toHaveAttribute("target", "_blank");
        await link.click({ trial: true });
        const button = settings.getByRole("button", { name: "Show QR code" });
        await expect(button).toHaveAttribute("aria-expanded", "false");
        await button.click();
        const code = settings.getByRole("img", { name: "QR code for Clawtrate on TestFlight" });
        await expect(code).toBeVisible();
        await expect(page.getByRole("img", { name: "QR code of the setup code" })).toHaveCount(0);
        await expect(settings.getByTestId("machine-page")).toHaveCount(0);
        await code.scrollIntoViewIfNeeded();
        await picture(page, name("iphone"));
        await settings.getByRole("button", { name: "Hide QR code" }).click();
        await expect(code).toHaveCount(0);
        await expect(button).toHaveAttribute("aria-expanded", "false");
      });

      test("an SSH machine where the bots live, and This Mac with Switch on its page", async ({
        page,
      }) => {
        const settings = await open(page, theme, onBox());
        const box = settings.locator('[data-machine="ssh"]');
        await expect(box).toContainText("homelabYour bots");
        await expect(box).toContainText("SSH · ");
        await expect(box).toContainText("Connected");
        const here = settings.locator('[data-machine="here"]');
        await expect(here.getByRole("button", { name: "Switch" })).toHaveCount(0);
        await picture(page, name("ssh"));
        await machinePage(page, settings, "here");
        await expect(settings.getByTestId("machine-page").getByRole("button")).toHaveText([
          "Switch",
        ]);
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

      if (theme === "dark") {
        /** As a press just connected to another Clawtrate on homelab than the one known. */
        const another = async (page: Page, was?: string) => {
          await page.evaluate((was) => {
            const { clawtrateFixture } = window as unknown as {
              clawtrateFixture: {
                setState(change: (state: ClawtrateState) => ClawtrateState): void;
              };
            };
            clawtrateFixture.setState((state) => ({
              ...state,
              newEngine: { id: "engine-1", name: "homelab", ...(was && { was }) },
            }));
          }, was);
          const notice = page.getByTestId("rail-notice");
          await expect(notice).toContainText(
            "Clawtrate on homelab isn't the one this Mac knew, so its bots and chats may be different.",
          );
          return notice;
        };

        test("#5462: a computer whose Clawtrate has changed is said on its page until it is dismissed", async ({
          page,
        }) => {
          const settings = await open(page, theme, onBox());
          await machinePage(page, settings, "ssh");
          const notice = await another(page);
          await picture(page, name("new-engine"));
          await notice.getByRole("button", { name: "Dismiss notice" }).click();
          await expect(notice).toHaveCount(0);
        });

        test("#5462: a computer whose Clawtrate has changed is said beside the chat", async ({
          page,
        }) => {
          await openFixture(
            page,
            `scene=main&${OTTO_DISK}&access=admin&panel=closed&other=connected`,
            theme,
          );
          await another(page);
          await picture(page, name("new-engine-chat"));
        });

        test("#5762: a message for the Clawtrate before is offered for copying beside the chat", async ({
          page,
        }) => {
          await openFixture(
            page,
            `scene=main&${OTTO_DISK}&access=admin&panel=closed&other=connected`,
            theme,
          );
          await page.evaluate(() => {
            const text =
              "Water the roses and the beans before noon, then write down how much each bed got.\n" +
              "If it rains, leave the beans and look at the tomatoes instead. They were yellow on Monday, and the north bed was dry.";
            const send = { id: "send-1", at: 1, text, handTo: null, emptied: true };
            localStorage.setItem(
              "clawtrate.draft-sending.engine:before|t1|send-1",
              JSON.stringify({ ...send, chips: [], tasks: [], files: [], quotes: [] }),
            );
          });
          const notice = await another(page, "before");
          await expect(notice).toContainText("This Clawtrate doesn't have this message.");
          await picture(page, name("new-engine-words"));
          await notice.getByRole("button", { name: "Copy" }).click();
          await expect(notice).toHaveCount(0);
        });
      }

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
            "Your other devices can't reach homelab yet. Check that Tailscale is on and signed in on homelab, then press Try again.",
            "Try again",
          ],
          ["not-installed", "Clawtrate isn't installed on homelab any more.", "Install again"],
          [
            "not-running",
            "Clawtrate isn't running on homelab. Press Try again to start it there.",
            "Try again",
          ],
          ["phone-code-failed", "Couldn't make a code. Press Try again.", "Try again"],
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

      test("#3744: the SSH machine's page while its engine restarts on its own update: said so, with nothing to press", async ({
        page,
      }) => {
        const wait = { since: NOW.getTime() - 20_000, failed: 1 };
        const settings = await open(page, theme, onBox({ status: "reconnecting", wait }));
        await page.evaluate(() => {
          const fixture = (
            window as unknown as {
              clawtrateFixture: {
                setState(change: (state: ClawtrateState) => ClawtrateState): void;
              };
            }
          ).clawtrateFixture;
          fixture.setState((state) => ({ ...state, engineUpdate: { phase: "restarting" } }));
        });
        await machinePage(page, settings, "ssh");
        const card = settings.getByTestId("other-waiting");
        await expect(card.getByRole("status")).toHaveText("Restarting Clawtrate on homelab…");
        await expect(card.getByRole("button")).toHaveCount(0);
        await picture(page, name("ssh-restarting"));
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
          "Can't reach homelab.Check that the computer is online.",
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

      test("Remove: what it does, then Remove", async ({ page }) => {
        const settings = await open(page, theme, onBox());
        await machinePage(page, settings, "ssh");
        const sheet = await removeSheet(page, settings, /^Remove Clawtrate from homelab/);
        await expect(
          sheet.getByRole("heading", { name: "Remove Clawtrate from homelab?" }),
        ).toBeVisible();
        await picture(page, name("remove"));
      });

      for (const at of ["reach", "running", "program"]) {
        test(`a removal that failed at ${at}`, async ({ page }) => {
          const settings = await open(page, theme, onBox(), { state: "remove-failed", at });
          await machinePage(page, settings, "ssh");
          const sheet = await removeSheet(page, settings, /^Remove Clawtrate from homelab/);
          await sheet.getByRole("button", { name: "Remove", exact: true }).click();
          await expect(
            sheet.getByText(
              {
                reach: "Couldn't reach homelab to remove Clawtrate.",
                running:
                  "Couldn't remove Clawtrate from homelab. It's still installed there, and your bots keep running.",
                program:
                  "Clawtrate was stopped on homelab but couldn't be deleted. Bots there aren't running.",
              }[at]!,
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

      test("#5139: removed while Tailscale may keep its address, its i open", async ({ page }) => {
        const settings = await open(page, theme, onBox(), {
          state: "removed",
          lingering: "off",
          lingerOffCommand: null,
          tailscaleOffCommands: ["tailscale serve --https=443 --set-path=/ off"],
        });
        await machinePage(page, settings, "ssh");
        const sheet = await removeSheet(page, settings, /^Remove Clawtrate from homelab/);
        await sheet.getByRole("button", { name: "Remove", exact: true }).click();
        await expect(sheet).toHaveCount(0);
        const line = settings.getByTestId("machine-removed");
        await expect(line).toContainText(
          "Removed Clawtrate from homelab. Your bots and their files stay there, and its address on Tailscale may too.",
        );
        await line.getByRole("button", { name: /^About/ }).click();
        await expect(
          settings.getByText(
            "If the address is still there, it points to a port Clawtrate no longer uses. To remove it, run this on homelab:",
          ),
        ).toBeVisible();
        await expect(
          settings.getByText("tailscale serve --https=443 --set-path=/ off"),
        ).toBeVisible();
        await expect(settings.getByText(/Lingering/)).toHaveCount(0);
        await picture(page, name("removed-tailscale"));
      });

      test("#5139: removed with lingering on too: the address comes first, then lingering", async ({
        page,
      }) => {
        const settings = await open(page, theme, onBox(), {
          state: "removed",
          lingering: "on",
          lingerOffCommand: "loginctl disable-linger sam",
          tailscaleOffCommands: ["tailscale serve --https=443 --set-path=/ off"],
        });
        await machinePage(page, settings, "ssh");
        const sheet = await removeSheet(page, settings, /^Remove Clawtrate from homelab/);
        await sheet.getByRole("button", { name: "Remove", exact: true }).click();
        await expect(sheet).toHaveCount(0);
        const line = settings.getByTestId("machine-removed");
        await line.getByRole("button", { name: /^About/ }).click();
        await expect(line).toContainText(
          /If the address is still there.*tailscale serve.*Lingering stays on.*loginctl disable-linger sam/s,
        );
        await picture(page, name("removed-tailscale-lingering"));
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
    await settings.getByRole("button", { name: /^Add computer/ }).click();
    await settings.getByRole("button", { name: /^Set up over SSH/ }).click();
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
    await settings.getByRole("button", { name: /^Set up over SSH/ }).click();
    await expect(run.getByText("Connecting over SSH…")).toBeVisible();
    await page.keyboard.press("Escape");
    await setRun(page, "stopped");
    await settings.getByRole("button", { name: /^Set up over SSH/ }).click();
    await expect(run.getByRole("heading", { name: "Can't reach homelab." })).toBeVisible();
  });
});
