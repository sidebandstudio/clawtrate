// Bots on another computer, each panel of its design, dark, at 1440 and at phone width: the sheet
// from Settings › Machines' Add a machine, with a link pasted and with "Where do I get one?"
// unfolded, the other computer's page with a phone's code, the window while its bots load (opening,
// slow, connected, a new wait after Try again), once the host gave up on it, or once none were
// read, and once it let this Mac go. The host is the desktop app on its engine (`?other=`, the fixture's
// `other-computer.ts`); every address and code is made up.
import { test, type Page } from "@playwright/test";
import type { BotHome, ClawtrateState, FoundMachine } from "../packages/core/src/index.ts";
import {
  contextFor,
  escapeSettings,
  expect,
  NOW,
  openFixture,
  OTTO_DISK,
  picture,
  repeatsAlone,
  settingsPage,
  settle,
  SIZES,
} from "./fixture.ts";

const WORK_INVITATION =
  "Clawtrate-work-1|Studio.local:4567|12345678-1234-4567-8901-123456789abc|pin|" +
  "A".repeat(43) +
  "|PICTURESONLYABCDEFGH";
const LINK = "clawtrate://pair?host=studio.example.net&code=PICTURESONLYABCDEFGH";

/**
 * The fixture on this Mac's engine; `other` puts the app on the other computer's bots. Without
 * `bots` it is an engine of its own: the chat open on this one would stay (#7283).
 */
async function open(page: Page, other?: Partial<ClawtrateState["connection"]>, bots = true) {
  await openFixture(page, `scene=main&${OTTO_DISK}&access=admin&panel=closed&other=connected`);
  await page.evaluate(
    ({ other, bots }) => {
      const { clawtrateFixture } = window as unknown as {
        clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
      };
      clawtrateFixture.setState((state) => ({
        ...state,
        ...(bots ? {} : { bots: [], tasksByBot: {} }),
        discovery: bots ? state.discovery : { ...state.discovery, tasksRead: null, botsRead: null },
        connection: {
          ...state.connection,
          engine: true,
          ...(bots ? {} : { gatewayId: "studio-engine" }),
          computer: other ? "studio" : "this Mac",
          ...(other
            ? {
                otherComputer: {
                  name: "studio",
                  host: "studio.example.net",
                  current: true,
                  here: "this Mac",
                },
                ...other,
              }
            : {}),
        },
      }));
    },
    { other: other ?? null, bots },
  );
}

/** A wait for studio that began `waited` ms before the fixture's time, with `failed` tries failed. */
const wait = (waited: number, failed: number) => ({ since: NOW.getTime() - waited, failed });

/** The loader where a chat would be: its title and line, the rail foot's word, and no warning. */
async function loading(page: Page, title: string, line: string, foot: string) {
  const screen = page.getByTestId("other-screen");
  await expect(page.getByRole("button", { name: "studio" })).toContainText(foot);
  await expect(screen.getByRole("status")).toHaveText(title + line);
  await expect(screen.getByRole("heading")).toHaveText(title);
  await expect(page.getByText(/Can't reach|No bots/).filter({ visible: true })).toHaveCount(0);
  // The app's frame stays, and the keyboard stays where it was.
  await expect(page.getByRole("button", { name: /^Settings/ })).toBeVisible();
  await expect(screen.locator(":focus")).toHaveCount(0);
  return screen;
}

async function computer(page: Page) {
  await page.keyboard.press("ControlOrMeta+,");
  const settings = settingsPage(page);
  await expect(settings.first()).toBeVisible();
  await settings
    .getByRole("button", { name: /^Computers/ })
    .first()
    .click();
  return settings;
}

/** The other computers this one's SSH settings and Tailscale name. */
const finds = (page: Page, found: FoundMachine[]) =>
  page.evaluate((found) => {
    const { clawtrateFixture } = window as unknown as {
      clawtrateFixture: { invoke(command: { type: string }): Promise<unknown> };
    };
    const invoke = clawtrateFixture.invoke.bind(clawtrateFixture);
    clawtrateFixture.invoke = (command) =>
      command.type === "machinesFound" ? Promise.resolve(found) : invoke(command);
  }, found);

/** Add a machine › Set up over SSH, then Have a setup code?: the sheet that pastes one. */
async function pasteSheet(page: Page) {
  const settings = await computer(page);
  await settings.getByRole("button", { name: /^Add computer/ }).click();
  await settings.getByRole("button", { name: /^Set up over SSH/ }).click();
  await page
    .getByTestId("add-machine")
    .getByRole("button", { name: /^Have a setup code/ })
    .click();
  return settings;
}

test.describe("Bots on another computer, with a key held", () => {
  test.use(contextFor(SIZES.find(({ name }) => name === "1440")!));

  test("#5578: Enter held since a setup link was opened elsewhere connects to nothing, and a new Enter connects once", async ({
    page,
  }) => {
    await open(page);
    const asked = () =>
      page.evaluate(() => {
        const { clawtrateFixture } = window as unknown as {
          clawtrateFixture: { sent: { type: string }[] };
        };
        return clawtrateFixture.sent.filter(({ type }) => type === "otherComputerConnect").length;
      });
    await page.evaluate((link) => {
      const { clawtrateFixture } = window as unknown as {
        clawtrateFixture: { openLink(link: string): void };
      };
      clawtrateFixture.openLink(link);
    }, LINK);
    const sheet = page.getByTestId("other-computer");
    const code = sheet.getByRole("textbox", { name: "Setup code" });
    await expect(code).toHaveValue(LINK);
    await expect(code).toBeFocused();
    await expect(sheet.getByText("It leads to studio.example.net")).toBeVisible();
    await repeatsAlone(page, "Enter");
    await settle(page);
    expect(await asked()).toBe(0);
    await expect(sheet).toBeVisible();
    await page.keyboard.press("Enter");
    await expect.poll(asked).toBe(1);
    await expect(sheet).toHaveCount(0);
  });
});

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`Bots on another computer at ${size.name}`, () => {
    test.use(contextFor(size));

    test("#8679: pasting a work invitation waits for this Mac’s consent and never pairs a device", async ({
      page,
    }) => {
      await open(page);
      const invitation = WORK_INVITATION;
      await page.evaluate((invitation) => {
        const host = window as unknown as {
          workJoins: number;
          clawtrateFixture: {
            joinWork: (value: string) => Promise<string>;
            pasteSetupLink: () => Promise<string>;
          };
        };
        host.workJoins = 0;
        host.clawtrateFixture.pasteSetupLink = async () => invitation;
        host.clawtrateFixture.joinWork = async (value) => {
          host.workJoins++;
          return value === invitation ? "joined" : "failed";
        };
      }, invitation);
      const counts = () =>
        page.evaluate(() => {
          const host = window as unknown as {
            workJoins: number;
            clawtrateFixture: { sent: { type: string }[] };
          };
          return [
            host.workJoins,
            host.clawtrateFixture.sent.filter(
              ({ type }) => type === "otherComputerConnect" || type === "otherComputerRead",
            ).length,
          ];
        });
      await pasteSheet(page);
      const sheet = page.getByTestId("other-computer");
      await sheet.getByRole("textbox", { name: "Setup code" }).fill(invitation);
      const consent = page.getByTestId("work-consent");
      await expect(consent.getByRole("heading")).toHaveText(
        "Let bots from Studio work on this Mac?",
      );
      await expect(consent).toBeFocused();
      await repeatsAlone(page, "Enter");
      await expect(consent).not.toContainText("PICTURESONLY");
      expect(await counts()).toEqual([0, 0]);
      await picture(page, `work-consent-dark-${size.name}.png`);
      await consent.getByRole("button", { name: "Cancel" }).click();
      await expect(consent).toHaveCount(0);
      expect(await counts()).toEqual([0, 0]);
      await page
        .getByTestId("add-machine")
        .getByRole("button", { name: /^Have a setup code/ })
        .click();
      await sheet.getByRole("button", { name: "Paste", exact: true }).click();
      await consent.getByRole("button", { name: "Let bots work here" }).click();
      await expect(consent.getByRole("heading")).toHaveText("This Mac joined Studio.");
      expect(await counts()).toEqual([1, 0]);
      await picture(page, `work-joined-dark-${size.name}.png`);
      await consent.getByRole("button", { name: "Done" }).click();
      await expect(consent).toHaveCount(0);
    });

    test("#8679: a pending departure outside the app explains why the work code must wait", async ({
      page,
    }) => {
      await open(page);
      await page.evaluate(() => {
        const { clawtrateFixture } = window as unknown as {
          clawtrateFixture: { joinWork: () => Promise<string> };
        };
        clawtrateFixture.joinWork = async () => "leaving";
      });
      await pasteSheet(page);
      await page
        .getByTestId("other-computer")
        .getByRole("textbox", { name: "Setup code" })
        .fill(WORK_INVITATION);
      const consent = page.getByTestId("work-consent");
      await consent.getByRole("button", { name: "Let bots work here" }).click();
      await expect(consent).toContainText(
        "This Mac is still leaving another computer. Try again once that computer is on and connected.",
      );
      await picture(page, `work-leaving-dark-${size.name}.png`);
      await consent.getByRole("button", { name: "Done" }).click();
      await expect(consent).toHaveCount(0);
    });

    test("2: a pasted link says where it leads before anything connects", async ({ page }) => {
      await open(page);
      await pasteSheet(page);
      const sheet = page.getByTestId("other-computer");
      await expect(
        sheet.getByRole("heading", { name: "Connect to another computer" }),
      ).toBeVisible();
      await sheet.getByRole("textbox", { name: "Setup code" }).fill(LINK);
      await expect(
        sheet.getByText("It leads to studio.example.net, over an encrypted connection."),
      ).toBeVisible();
      await picture(page, `other-computer-sheet-dark-${size.name}.png`);
    });

    test("#4446: only the setup code's sheet shows while it is open; closing it brings Add a computer back as it was", async ({
      page,
    }) => {
      await open(page);
      const settings = await computer(page);
      await settings.getByRole("button", { name: /^Add computer/ }).click();
      await settings.getByRole("button", { name: /^Set up over SSH/ }).click();
      const add = page.getByTestId("add-machine");
      await add.getByRole("textbox").fill("homelab");
      const way = add.getByRole("button", { name: /^Have a setup code/ });
      const place = await add.boundingBox();
      const code = page.getByTestId("other-computer");
      const closes = [
        () => page.keyboard.press("Escape"),
        () => code.getByRole("button", { name: "Close" }).click(),
      ];
      for (const close of closes) {
        await way.click();
        await expect(code.getByRole("textbox", { name: "Setup code" })).toBeFocused();
        await expect(add).toBeHidden();
        await expect(page.getByRole("dialog", { name: "Add a computer" })).toHaveCount(0);
        // One scrim, not two: the window behind is as dim as it was.
        expect(
          await add.evaluate((sheet) => getComputedStyle(sheet, "::backdrop").visibility),
        ).toBe("hidden");
        await close();
        await expect(code).toHaveCount(0);
        await expect(add).toBeVisible();
        await expect(add.getByRole("textbox")).toHaveValue("homelab");
        await expect(way).toBeFocused();
        expect(await add.boundingBox()).toEqual(place);
      }
    });

    test("#5423: a code for the same Wi-Fi says macOS may ask, then what to check, with System Settings where macOS may be the cause", async ({
      page,
    }) => {
      const host = encodeURIComponent("studio.local:4791");
      const link = `clawtrate://pair?host=${host}&code=PICTURESONLYABCDEFGH&pin=${"A".repeat(43)}`;
      const problems = [
        [
          "lan-away",
          "Check that it's awake with Clawtrate open, and on the same Wi-Fi as this Mac.",
        ],
        ["lan-held-back", "macOS may be blocking Clawtrate on your local network."],
      ] as const;
      for (const [other, reason] of problems) {
        await openFixture(page, `scene=main&${OTTO_DISK}&access=admin&panel=closed&other=${other}`);
        await pasteSheet(page);
        const sheet = page.getByTestId("other-computer");
        await sheet.getByRole("textbox", { name: "Setup code" }).fill(link);
        await expect(sheet.getByTestId("other-asks")).toHaveText(
          "If this Mac asks to find devices on local networks, choose Allow.",
        );
        if (other === "lan-away")
          await picture(page, `other-computer-lan-asks-dark-${size.name}.png`);
        await sheet.getByRole("button", { name: "Connect", exact: true }).click();
        await expect(sheet.getByRole("alert")).toContainText(reason);
        await expect(sheet.getByTestId("other-asks")).toHaveCount(0);
        await expect(sheet.getByRole("button", { name: "Open Local Network" })).toHaveCount(
          other === "lan-held-back" ? 1 : 0,
        );
        await picture(page, `other-computer-${other}-dark-${size.name}.png`);
      }
    });

    test("#4364: a pasted code for a newer Clawtrate says to update", async ({ page }) => {
      await open(page);
      await pasteSheet(page);
      const sheet = page.getByTestId("other-computer");
      const field = sheet.getByRole("textbox", { name: "Setup code" });
      await field.fill("clawtrate://enroll?v=9");
      await expect(sheet.getByRole("alert")).toHaveText(
        "This code needs a newer Clawtrate. Update Clawtrate, then try again.",
      );
      // Today's code in its place is read as ever.
      await field.fill(LINK);
      await expect(sheet.getByRole("alert")).toHaveCount(0);
      await expect(sheet.getByTestId("other-leads")).toBeVisible();
    });

    test("#8669: Where do I get one on Windows names the tray", async ({ page }) => {
      await open(page);
      await page.evaluate(() => {
        const { clawtrateFixture } = window as unknown as {
          clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
        };
        clawtrateFixture.setState((state) => ({
          ...state,
          connection: {
            ...state.connection,
            computer: "this PC",
            ...(state.connection.otherComputer && {
              otherComputer: { ...state.connection.otherComputer, here: "this PC" },
            }),
          },
        }));
      });
      await pasteSheet(page);
      const sheet = page.getByTestId("other-computer");
      await sheet.getByRole("button", { name: "Where do I get one?" }).click();
      await expect(
        sheet.getByText(
          "On that computer, click Clawtrate in the tray, then Connect a device. For a team, an Owner can choose that computer in Settings › Computers and click Make a code.",
        ),
      ).toBeVisible();
      await picture(sheet, `other-computer-where-pc-dark-${size.name}.png`);
    });

    test("#5452: 3: Where do I get one? says where Clawtrate makes one, then SSH, and has the command under Other ways", async ({
      page,
    }) => {
      await open(page);
      await pasteSheet(page);
      const sheet = page.getByTestId("other-computer");
      await sheet.getByRole("button", { name: "Where do I get one?" }).click();
      await expect(sheet.getByText("Clawtrate is open on that computer")).toBeVisible();
      const command = sheet.getByText("clawtrate-engine pair");
      await expect(command).toBeHidden();
      // No heading is cut off beside its button.
      for (const title of await sheet.locator(".other-where .settings-card-title").all())
        expect(await title.evaluate((each) => each.scrollWidth <= each.clientWidth)).toBe(true);
      await picture(page, `other-computer-where-dark-${size.name}.png`);
      await sheet.getByText("Other ways", { exact: true }).click();
      await expect(command).toBeVisible();
      await picture(sheet, `other-computer-where-ways-dark-${size.name}.png`);
    });

    test("#5715: with no other computer known, Add computer starts with the code and where to get it, and Over SSH goes on to its name", async ({
      page,
    }) => {
      await open(page);
      await finds(page, []);
      const settings = await computer(page);
      const button = settings.getByRole("button", { name: /^Add computer/ });
      const row = settings.getByRole("button", { name: /^Set up over SSH/ });
      await button.click();
      await row.click();
      const sheet = page.getByTestId("other-computer");
      await expect(sheet.getByRole("heading", { name: "Add a computer" })).toBeVisible();
      await expect(sheet.getByRole("textbox", { name: "Setup code" })).toBeFocused();
      await expect(sheet.getByText("Where to get the code")).toBeInViewport({ ratio: 1 });
      await expect(page.getByTestId("add-machine")).toHaveCount(0);
      await picture(page, `add-computer-code-dark-${size.name}.png`);
      // The code as it is read, with the place to get one still there.
      await sheet.getByRole("textbox", { name: "Setup code" }).fill(LINK);
      await expect(sheet.getByTestId("other-leads")).toContainText("studio.example.net");
      await expect(sheet.getByRole("button", { name: "Connect", exact: true })).toBeEnabled();

      await sheet.getByRole("button", { name: /^Over SSH/ }).click();
      await expect(sheet).toHaveCount(0);
      const add = page.getByTestId("add-machine");
      await expect(add.getByRole("textbox")).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(add).toHaveCount(0);
      await expect(row).toBeFocused();
    });

    for (const from of ["ssh", "tailscale"] as const)
      test(`#5715: where ${from === "ssh" ? "the SSH settings name" : "Tailscale names"} another computer, Add computer asks for its name first`, async ({
        page,
      }) => {
        await open(page);
        await finds(page, [
          { name: "attic", names: ["attic"], from: [from], windows: false, online: null },
        ]);
        const settings = await computer(page);
        await settings.getByRole("button", { name: /^Add computer/ }).click();
        await settings.getByRole("button", { name: /^Set up over SSH/ }).click();
        const add = page.getByTestId("add-machine");
        await expect(add.getByRole("textbox")).toBeFocused();
        await expect(add.getByRole("button", { name: /^Have a setup code/ })).toBeVisible();
        await expect(page.getByTestId("other-computer")).toHaveCount(0);
      });

    test("#5452: Connect over SSH goes back to Add a computer where the sheet stood over it, its name kept", async ({
      page,
    }) => {
      await open(page);
      const settings = await computer(page);
      await settings.getByRole("button", { name: /^Add computer/ }).click();
      await settings.getByRole("button", { name: /^Set up over SSH/ }).click();
      const add = page.getByTestId("add-machine");
      await add.getByRole("textbox").fill("homelab");
      await add.getByRole("button", { name: /^Have a setup code/ }).click();
      const sheet = page.getByTestId("other-computer");
      await sheet.getByRole("button", { name: "Where do I get one?" }).click();
      await sheet.getByRole("button", { name: "Connect over SSH" }).click();
      await expect(sheet).toHaveCount(0);
      await expect(add).toHaveCount(1);
      await expect(add.getByRole("textbox")).toHaveValue("homelab");
      // Once the closed sheet has given the keyboard back too.
      await page.evaluate(
        () =>
          new Promise<void>((done) =>
            requestAnimationFrame(() => requestAnimationFrame(() => done())),
          ),
      );
      await expect(add.getByRole("textbox")).toBeFocused();
    });

    test("#5452: Connect over SSH opens Add a computer from a link's sheet, and setting one up starts there", async ({
      page,
    }) => {
      await open(page);
      await page.evaluate((link) => {
        const { clawtrateFixture } = window as unknown as {
          clawtrateFixture: { openLink(link: string): void };
        };
        clawtrateFixture.openLink(link);
      }, LINK);
      const sheet = page.getByTestId("other-computer");
      await sheet.getByRole("button", { name: "Where do I get one?" }).click();
      await sheet.getByRole("button", { name: "Connect over SSH" }).click();
      await expect(sheet).toHaveCount(0);
      const add = page.getByTestId("add-machine");
      await expect(add.getByRole("textbox")).toBeFocused();
      await add.getByRole("textbox").fill("homelab");
      await add.getByRole("button", { name: "Add", exact: true }).click();
      await expect(page.getByTestId("machine-run")).toBeVisible();
    });

    test("#5649: Settings opened over Add a computer shows, and the sheet is back with what was typed once it closes; opened from Settings, the sheet shows over it", async ({
      page,
    }) => {
      await open(page);
      const overSsh = async () => {
        await page.evaluate((link) => {
          const { clawtrateFixture } = window as unknown as {
            clawtrateFixture: { openLink(link: string): void };
          };
          clawtrateFixture.openLink(link);
        }, LINK);
        const sheet = page.getByTestId("other-computer");
        await sheet.getByRole("button", { name: "Where do I get one?" }).click();
        await sheet.getByRole("button", { name: "Connect over SSH" }).click();
        await expect(sheet).toHaveCount(0);
      };
      await overSsh();
      const add = page.getByTestId("add-machine");
      await add.getByRole("textbox").fill("homelab");
      await page.keyboard.press("ControlOrMeta+,");
      const settings = settingsPage(page);
      await expect(settings.first()).toBeVisible();
      await expect(add).toBeHidden();
      await settings
        .getByRole("button", { name: /^Computers/ })
        .first()
        .click();
      await escapeSettings(page);
      await expect(add).toBeVisible();
      await expect(add.getByRole("textbox")).toHaveValue("homelab");
      await expect(add.getByRole("textbox")).toBeFocused();
      await add.getByRole("button", { name: "Close" }).click();
      await expect(add).toHaveCount(0);

      await page.keyboard.press("ControlOrMeta+,");
      await expect(settings.first()).toBeVisible();
      await overSsh();
      await expect(add).toBeVisible();
      await expect(add.getByRole("textbox")).toBeFocused();
    });

    test("#5452: a setup left while it ran opens again once it failed, from a link's sheet and from Settings, until that is closed", async ({
      page,
    }) => {
      await open(page);
      await page.evaluate(() => {
        const { clawtrateFixture } = window as unknown as {
          clawtrateFixture: { invoke(command: { type: string }): Promise<unknown> };
        };
        const invoke = clawtrateFixture.invoke.bind(clawtrateFixture);
        clawtrateFixture.invoke = (command) =>
          command.type === "machinesFound" ? Promise.resolve([]) : invoke(command);
      });
      const run = (status: "running" | "stopped", results: object = {}) =>
        page.evaluate(
          (run) => {
            const { clawtrateFixture } = window as unknown as {
              clawtrateFixture: {
                setState(change: (state: ClawtrateState) => ClawtrateState): void;
              };
            };
            clawtrateFixture.setState((state) => ({
              ...state,
              connection: { ...state.connection, machine: { kept: null, run: run as never } },
            }));
          },
          { name: "homelab", step: "connected", status, results },
        );
      const overSsh = async () => {
        await page.evaluate((link) => {
          const { clawtrateFixture } = window as unknown as {
            clawtrateFixture: { openLink(link: string): void };
          };
          clawtrateFixture.openLink(link);
        }, LINK);
        const sheet = page.getByTestId("other-computer");
        await sheet.getByRole("button", { name: "Where do I get one?" }).click();
        await sheet.getByRole("button", { name: "Connect over SSH" }).click();
        await expect(sheet).toHaveCount(0);
      };
      const add = page.getByTestId("add-machine");
      const setup = page.getByTestId("machine-run");
      const failed = setup.getByRole("heading", { name: "Can't reach homelab." });
      const leave = async () => {
        await run("running");
        await setup.getByRole("button", { name: "Back" }).click();
        await expect(setup).toHaveCount(0);
        await run("stopped", { reach: { state: "unreachable" } });
      };

      await overSsh();
      await add.getByRole("textbox").fill("homelab");
      await add.getByRole("button", { name: "Add", exact: true }).click();
      await leave();
      await overSsh();
      await expect(failed).toBeVisible();
      // Back from there is the form with its name; closed there, the next one starts empty.
      await setup.getByRole("button", { name: "Back" }).click();
      await expect(add.getByRole("textbox")).toHaveValue("homelab");
      await page.keyboard.press("Escape");
      await expect(add).toHaveCount(0);
      await overSsh();
      await expect(add.getByRole("textbox")).toHaveValue("");

      // Left here, it opens in Settings too.
      await add.getByRole("textbox").fill("homelab");
      await add.getByRole("button", { name: "Add", exact: true }).click();
      await leave();
      const settings = await computer(page);
      await settings.getByRole("button", { name: /^Add computer/ }).click();
      await settings.getByRole("button", { name: /^Set up over SSH/ }).click();
      await expect(failed).toBeVisible();
    });

    test("Connect pressed: the app works with that computer's bots, and Settings says which", async ({
      page,
    }) => {
      await open(page);
      const settings = await pasteSheet(page);
      const sheet = page.getByTestId("other-computer");
      await sheet.getByRole("textbox", { name: "Setup code" }).fill(LINK);
      await sheet.getByRole("button", { name: "Connect" }).click();
      await expect(sheet).toHaveCount(0);
      // Add a machine closes with it, as a finished setup over SSH does (#2627), and the keyboard
      // goes back to Add a machine, where it came from.
      await expect(page.getByTestId("add-machine")).toHaveCount(0);
      await expect(settings.locator('[data-machine="code"]')).toContainText("studioYour bots");
      await expect(settings.getByRole("button", { name: /^Add computer/ })).toBeFocused();
    });

    test("#4401: added, with its bots still on their way: the sheet says so and never that it failed, offers Retry once it is offline, and closes once they are here", async ({
      page,
    }) => {
      await open(page);
      /** `studio` listed beside this Mac, as the host says it goes on. */
      const studio = (now: Partial<BotHome>) =>
        page.evaluate((now) => {
          const { clawtrateFixture } = window as unknown as {
            clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
          };
          clawtrateFixture.setState((state) => ({
            ...state,
            botHomeId: "home-here",
            botHomes: [
              {
                id: "home-here",
                name: "this Mac",
                kind: "here",
                current: true,
                connected: true,
                gatewayId: state.connection.gatewayId,
                bots: state.bots,
                tasksByBot: state.tasksByBot,
              },
              {
                id: "home-studio",
                name: "studio",
                kind: "code",
                current: false,
                connected: false,
                bots: [],
                tasksByBot: {},
                ...now,
              },
            ],
          }));
        }, now);
      await studio({ connecting: true });
      await pasteSheet(page);
      await page.evaluate(() => {
        const host = window as unknown as {
          pressed: { type: string }[];
          clawtrateFixture: {
            invoke(command: { type: string }): Promise<unknown>;
            send(command: { type: string }): unknown;
          };
        };
        const { invoke, send } = host.clawtrateFixture;
        host.pressed = [];
        host.clawtrateFixture.invoke = (command) => {
          if (command.type !== "otherComputerConnect") return invoke(command);
          host.pressed.push({ type: command.type });
          return Promise.resolve({ kind: "added", name: "studio", homeId: "home-studio" });
        };
        host.clawtrateFixture.send = (command) => {
          if (command.type !== "retryBotHome") return send(command);
          host.pressed.push(command);
        };
      });
      const pressed = () =>
        page.evaluate(() => (window as unknown as { pressed: unknown[] }).pressed);
      const sheet = page.getByTestId("other-computer");
      const code = sheet.getByRole("textbox", { name: "Setup code" });
      const connect = sheet.getByRole("button", { name: "Connect", exact: true });
      const retry = sheet.getByRole("button", { name: "Retry studio" });
      await code.fill(LINK);
      await connect.click();
      await expect(sheet.getByRole("status")).toHaveText(
        "studio was added. Its bots are still loading.",
      );
      await expect(sheet.getByRole("alert")).toHaveCount(0);
      await expect(retry).toHaveCount(0);
      // Its code is used up: Connect waits for another.
      await expect(connect).toHaveAttribute("aria-disabled", "true");
      await code.press("Enter");
      expect(await pressed()).toEqual([{ type: "otherComputerConnect" }]);
      await picture(page, `other-computer-added-dark-${size.name}.png`);

      await studio({});
      await expect(sheet.getByRole("status")).toHaveText("studio was added, but it's offline now.");
      await expect(sheet.getByRole("alert")).toHaveCount(0);
      await picture(page, `other-computer-added-offline-dark-${size.name}.png`);
      await retry.click();
      expect(await pressed()).toEqual([
        { type: "otherComputerConnect" },
        { type: "retryBotHome", homeId: "home-studio" },
      ]);

      // That computer ended the session: the way on is a new code, pasted here.
      await studio({ ended: true });
      await expect(sheet.getByRole("status")).toHaveText(
        "studio was added, but it's no longer connected. To use it again, paste a new setup code.",
      );
      await expect(retry).toHaveCount(0);
      await picture(page, `other-computer-added-ended-dark-${size.name}.png`);
      await sheet.getByRole("button", { name: "Paste a setup code" }).click();
      await expect(code).toHaveValue("");
      await expect(code).toBeFocused();
      await expect(sheet.getByRole("status")).toBeEmpty();

      // Its bots are here: the sheet closes, and Add a computer under it, as after any code.
      await studio({ connecting: true });
      await code.fill(LINK);
      await connect.click();
      await expect(sheet.getByRole("status")).toHaveText(
        "studio was added. Its bots are still loading.",
      );
      await studio({ connected: true });
      await expect(sheet).toHaveCount(0);
      await expect(page.getByTestId("add-machine")).toHaveCount(0);
    });

    test("4: its page, connected, with a phone's code there", async ({ page }) => {
      await open(page, { status: "connected" });
      const settings = await computer(page);
      await settings.locator('[data-machine="code"] .mh-open').click();
      await expect(settings.getByText("Connected · with a setup code")).toBeVisible();
      await picture(page, `other-computer-connected-dark-${size.name}.png`);
      await settings.getByRole("button", { name: "Make a code" }).click();
      await expect(settings.getByRole("button", { name: "Copy code" })).toBeVisible();
      await picture(page, `other-computer-phone-code-dark-${size.name}.png`);
    });

    test("F-003: opening it: its bots loading, with no warning and no button", async ({ page }) => {
      await open(page, { status: "connecting", wait: wait(0, 0) }, false);
      const screen = await loading(
        page,
        "Loading your bots",
        "Connecting to studio…",
        "Connecting…",
      );
      await expect(screen.getByRole("button")).toHaveCount(0);
      await picture(page, `other-computer-loading-opening-dark-${size.name}.png`);
    });

    test("F-003: slow: after 15 seconds only the line changes", async ({ page }) => {
      await open(page, { status: "reconnecting", wait: wait(20_000, 1) }, false);
      const screen = await loading(
        page,
        "Loading your bots",
        "Still connecting to studio…",
        "Connecting…",
      );
      await expect(screen.getByRole("button")).toHaveCount(0);
      await picture(page, `other-computer-loading-slow-dark-${size.name}.png`);
    });

    test("F-003: connected: the dot turns mint until the first list comes", async ({ page }) => {
      await open(page, { status: "connected" }, false);
      const screen = await loading(page, "Loading your bots", "Connected to studio", "Connected");
      await expect(screen.locator('.settings-card-dot[data-tone="ok"]')).toBeVisible();
      await picture(page, `other-computer-loading-connected-dark-${size.name}.png`);
    });

    test("F-150: a long wait with failed tries stays a calm wait while the host still tries", async ({
      page,
    }) => {
      await open(page, { status: "reconnecting", wait: wait(3 * 60_000, 5) }, false);
      const screen = await loading(
        page,
        "Loading your bots",
        "Still connecting to studio…",
        "Connecting…",
      );
      await expect(screen.getByRole("button")).toHaveCount(0);
    });

    test("F-150: once the host gave up: it can't reach it, what to check, and Try again", async ({
      page,
    }) => {
      await open(
        page,
        { status: "reconnecting", wait: { ...wait(70_000, 4), gaveUp: { why: "unreachable" } } },
        false,
      );
      const screen = page.getByTestId("other-screen");
      await expect(screen.getByRole("status")).toHaveText(
        "Can't reach studio.Check that studio is awake with Clawtrate open, and online.",
      );
      await expect(screen.getByRole("heading")).toHaveText("Can't reach studio.");
      // One thing to do, which takes no focus; no way back to an empty Mac here.
      await expect(screen.getByRole("button")).toHaveText(["Try again"]);
      await expect(screen.locator(":focus")).toHaveCount(0);
      // The bots are there, out of sight: the rail says nothing of them.
      await expect(page.getByTestId("bot-list")).not.toContainText("No bots");
      const foot = page.getByRole("button", { name: "studio" });
      await expect(foot).toContainText("Not connected");
      await picture(page, `other-computer-cant-reach-dark-${size.name}.png`);
      // Try again: a new wait, from the press, held to look at it.
      await page.evaluate(() =>
        (window as unknown as { clawtrateFixture: { hold(): void } }).clawtrateFixture.hold(),
      );
      await screen.getByRole("button", { name: "Try again" }).click();
      await expect(screen.getByRole("status")).toHaveText("Loading your botsConnecting to studio…");
      await expect(screen.getByRole("button")).toHaveCount(0);
      await expect(page.getByRole("button", { name: "studio" })).toContainText("Connecting…");
      await picture(page, `other-computer-loading-trying-dark-${size.name}.png`);
    });

    test("#5423: once the host gave up on a computer on the same Wi-Fi: what to check, and System Settings where macOS may be the cause", async ({
      page,
    }) => {
      const lost = (heldBack: boolean) => ({
        status: "reconnecting" as const,
        otherComputer: {
          name: "studio",
          host: "studio.local:4791",
          current: true,
          here: "this Mac",
          lan: true as const,
        },
        wait: {
          ...wait(70_000, 4),
          gaveUp: { why: "unreachable" as const, ...(heldBack && { heldBack: true as const }) },
        },
      });
      await open(page, lost(false), false);
      const screen = page.getByTestId("other-screen");
      await expect(screen.getByRole("status")).toHaveText(
        "Can't reach studio.Check that it's awake with Clawtrate open, and on the same Wi-Fi as this Mac.",
      );
      await expect(screen.getByRole("button")).toHaveText(["Try again"]);
      await open(page, lost(true), false);
      await expect(screen.getByRole("status")).toContainText(
        "macOS may be blocking Clawtrate on your local network.",
      );
      await expect(screen.getByRole("button")).toHaveText(["Try again", "Open Local Network"]);
      await picture(page, `other-computer-lan-cant-reach-dark-${size.name}.png`);
      // The same on its page.
      const settings = await computer(page);
      await settings.locator('[data-machine="code"] .mh-open').click();
      const card = settings.getByTestId("other-waiting");
      await expect(card.getByRole("button", { name: "Open Local Network" })).toBeVisible();
      await expect(card.getByRole("button", { name: "Try again" })).toBeVisible();
      await picture(page, `other-computer-lan-page-dark-${size.name}.png`);
      // And over a chat that is kept.
      await open(page, lost(true));
      const strip = page.getByTestId("status-strip");
      await expect(strip).toContainText("macOS may be blocking Clawtrate on your local network.");
      await expect(strip.getByRole("button")).toHaveText(["Open Local Network", "Try again"]);
      await picture(page, `other-computer-lan-strip-dark-${size.name}.png`);
    });

    test("F-150: over SSH, a computer whose key is gone from this Mac waits for the person's OK, with Connect", async ({
      page,
    }) => {
      await open(
        page,
        {
          status: "reconnecting",
          otherComputer: { name: "studio", host: "studio", current: true, here: "this Mac" },
          wait: { ...wait(2_000, 1), gaveUp: { why: "host-unknown" } },
          machine: {
            kept: { name: "studio", current: true, revoked: false, removal: null },
            list: [
              {
                id: "home-studio",
                target: "studio",
                name: "studio",
                current: true,
                revoked: false,
                removal: null,
              },
            ],
            run: null,
          },
        },
        false,
      );
      const screen = page.getByTestId("other-screen");
      await expect(screen.locator(".settings-card-title")).toHaveText(
        "studio is waiting for your OK.",
      );
      await expect(screen).toContainText(
        "Press Connect to check that it's still the same computer.",
      );
      await expect(screen.getByRole("button")).toHaveText(["Connect"]);
      await picture(page, `other-computer-host-unknown-dark-${size.name}.png`);

      // Connect tries it, and that run stops at its key: the window asks, with its own words.
      const key = { type: "ssh-ed25519", fingerprint: `SHA256:${"mK4x7Qe".repeat(6)}w` };
      await page.evaluate((key) => {
        const { clawtrateFixture: host } = window as unknown as {
          clawtrateFixture: {
            invoke(command: { type: string; by?: string }): Promise<unknown>;
            setState(change: (state: ClawtrateState) => ClawtrateState): void;
          };
        };
        const invoke = host.invoke.bind(host);
        host.invoke = async (command) => {
          if (command.type !== "machineConnectAgain") return invoke(command);
          const failed = { state: "host-unknown", key };
          host.setState((state) => {
            const machine = state.connection.machine!;
            const list = machine.list!.map((each) => ({ ...each, failed }));
            const run = {
              ...{ name: "studio", step: "connect", status: "stopped" as const, by: command.by! },
              ...{ again: true as const, results: { connect: failed } },
            };
            return {
              ...state,
              connection: { ...state.connection, machine: { ...machine, list, run } },
            };
          });
          return { state: "started" };
        };
      }, key);
      await screen.getByRole("button", { name: "Connect" }).click();
      const dialog = page.getByTestId("trust-computer");
      await expect(dialog.getByRole("heading")).toHaveText("Connect to studio again?");
      await expect(dialog.getByRole("button")).toHaveText(["Cancel", "Connect"]);
      await picture(page, `other-computer-trust-again-dark-${size.name}.png`);
      // Cancelled, it still waits for the OK, said once.
      await dialog.getByRole("button", { name: "Cancel" }).click();
      await expect(dialog).toHaveCount(0);
      await expect(screen.getByRole("button")).toHaveText(["Connect"]);
      await expect(screen).not.toContainText("isn't connected yet");
    });

    test("#7174: a saved computer keeps its SSH name and user when the sign-in is refused", async ({
      page,
    }) => {
      const target = "sam@homelab";
      const kept = { name: "studio", current: true, revoked: false, removal: null };
      await open(
        page,
        {
          status: "reconnecting",
          otherComputer: { name: "studio", host: target, current: true, here: "this Mac" },
          wait: { ...wait(2_000, 1), gaveUp: { why: "sign-in-failed" } },
          machine: { kept, list: [{ ...kept, id: "home-studio", target }], run: null },
        },
        false,
      );
      const screen = page.getByTestId("other-screen");
      await expect(screen).toContainText("studio refused the sign-in.");
      await expect(screen).not.toContainText(
        "Clawtrate has to be running on that computer already.",
      );
      await expect(screen.locator(".command code")).toBeHidden();
      await screen.getByRole("button", { name: "Check name and user" }).click();
      await expect(page.getByTestId("add-machine").getByRole("textbox")).toHaveValue(target);
      await page.keyboard.press("Escape");
      const settings = await computer(page);
      await settings.locator('[data-machine="ssh"] .mh-open').click();
      const card = settings.getByTestId("other-waiting");
      await expect(card).toContainText("studio refused the sign-in.");
      await expect(card).not.toContainText("Clawtrate has to be running on that computer already.");
      await expect(card.locator(".command code")).toBeHidden();
      await card.getByText("Other ways").click();
      await expect(card.locator(".command code")).toHaveText(`ssh ${target}`);
      await card.getByRole("button", { name: "Connect with a code" }).click();
      await expect(page.getByTestId("other-computer").getByRole("textbox")).toBeVisible();
    });

    test("#6053 #7501: a locked SSH key on Windows offers a code and Check again in the window and Settings, its command behind Other ways", async ({
      page,
    }) => {
      await open(
        page,
        {
          status: "reconnecting",
          otherComputer: { name: "studio", host: "studio", current: true, here: "this PC" },
          wait: { ...wait(2_000, 1), gaveUp: { why: "sign-in-failed", passphrase: true } },
          machine: {
            kept: { name: "studio", current: true, revoked: false, removal: null },
            run: null,
          },
        },
        false,
      );
      const steps = async (card: ReturnType<Page["getByTestId"]>) => {
        await expect(card).toContainText("Your SSH key for studio is locked");
        await expect(card).not.toContainText(
          "Clawtrate has to be running on that computer already.",
        );
        await expect(card.locator(".other-actions").getByRole("button")).toHaveText([
          "Connect with a code",
          "Check again",
        ]);
        await expect(card.locator(".command code")).toBeHidden();
      };
      const screen = page.getByTestId("other-screen");
      await steps(screen);
      await picture(page, `other-computer-passphrase-dark-${size.name}.png`);
      await screen.getByText("Other ways").click();
      await expect(screen.locator(".command code")).toHaveText(
        "Get-Service ssh-agent | Set-Service -StartupType Automatic; Start-Service ssh-agent",
      );
      const settings = await computer(page);
      await settings.locator('[data-machine="ssh"] .mh-open').click();
      const card = settings.getByTestId("other-waiting");
      await steps(card);
      await picture(page, `other-computer-passphrase-page-dark-${size.name}.png`);
      await card.getByRole("button", { name: "Check again" }).click();
      await expect(card.getByText("Other ways")).toHaveCount(0);
    });

    test("#5442: over SSH, a computer that shows another key while the app reconnects is a clear stop, and an open chat stays as it was", async ({
      page,
    }) => {
      const result = { state: "ssh-failed", hostKey: true, forget: "ssh-keygen -R studio" };
      const stopped = {
        status: "reconnecting" as const,
        otherComputer: { name: "studio", host: "studio", current: true, here: "this Mac" },
        wait: { ...wait(2_000, 1), gaveUp: { why: "other-key" as const, result } },
        machine: {
          kept: { name: "studio", current: true, revoked: false, removal: null },
          run: null,
        },
      };
      await open(page, stopped, false);
      const screen = page.getByTestId("other-screen");
      await expect(screen.locator(".settings-card-title")).toHaveText("This may not be studio.");
      await expect(screen.getByRole("button")).toHaveText(["Try again"]);
      await expect(screen.getByRole("group")).toHaveText(/^Other ways/);
      await picture(page, `other-computer-other-key-dark-${size.name}.png`);

      // With its bots read, an open chat and the words not sent yet stay, and its line says it.
      await open(page, { status: "connected" });
      const composer = page.getByTestId("composer-input");
      await composer.fill("Not sent yet");
      await page.evaluate((stopped) => {
        const { clawtrateFixture } = window as unknown as {
          clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
        };
        clawtrateFixture.setState((state) => ({
          ...state,
          connection: { ...state.connection, ...stopped },
        }));
      }, stopped);
      await expect(page.getByTestId("status-strip")).toContainText("This may not be studio");
      await expect(composer).toHaveText("Not sent yet");
      await picture(page, `other-computer-other-key-chat-dark-${size.name}.png`);
    });

    test("F-150: when Try now cannot start a fresh connection, it says to remove and add it again", async ({
      page,
    }) => {
      await open(
        page,
        {
          status: "error",
          error: { code: "MALFORMED", message: "", hint: null },
          retryAt: null,
          wait: { ...wait(0, 0), stopped: true },
        },
        false,
      );
      const screen = await loading(
        page,
        "Couldn't connect to studio.",
        "Remove it and add it again with a new setup code.",
        "Not connected",
      );
      await expect(screen.getByRole("button")).toHaveText(["Open computer settings"]);
      await picture(page, `other-computer-stopped-dark-${size.name}.png`);
      await screen.getByRole("button", { name: "Open computer settings" }).click();
      const settings = settingsPage(page);
      await expect(settings.getByTestId("machine-page")).toBeVisible();
      await expect(
        settings.getByRole("button", { name: "Remove studio from this Mac…" }),
      ).toBeVisible();
    });

    test("F-150: an open chat stays through a later reconnect: no cover over it", async ({
      page,
    }) => {
      await open(page, { status: "reconnecting", wait: wait(3 * 60_000, 2) });
      await expect(page.getByTestId("other-screen")).toHaveCount(0);
      await expect(page.getByRole("region", { name: "Transcript" })).toBeVisible();
    });

    test("F-003: none read there: the first run's view, with no setup steps", async ({ page }) => {
      await open(page, { status: "connected" }, false);
      await page.evaluate(() => {
        const { clawtrateFixture } = window as unknown as {
          clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
        };
        clawtrateFixture.setState((state) => ({
          ...state,
          discovery: {
            ...state.discovery,
            status: "ready",
            botsRead: {
              gatewayId: state.connection.gatewayId,
              target: state.connection.target,
              connectedAt: state.connection.connectedAt,
            },
          },
        }));
      });
      await expect(page.getByTestId("other-screen")).toHaveCount(0);
      await expect(page.getByRole("heading", { name: "Set up your first bot" })).toBeVisible();
      await picture(page, `other-computer-no-bots-dark-${size.name}.png`);
    });

    test("6: no longer connected, with one button: a new code", async ({ page }) => {
      await open(page, {
        status: "error",
        error: { code: "DEVICE_SESSION_ENDED", message: "", hint: null },
      });
      const screen = page.getByTestId("other-screen");
      await expect(screen.getByText("This Mac is no longer connected to studio")).toBeVisible();
      await expect(screen.getByRole("button", { name: "Paste a setup code" })).toBeFocused();
      await expect(screen.getByRole("button")).toHaveCount(1);
      const foot = page.getByRole("button", { name: "studio" });
      await expect(foot).toContainText("Not connected");
      await expect(foot.locator(".status-dot")).toHaveAttribute("data-status", "error");
      await expect(page.getByTestId("bot-list")).not.toContainText("No bots");
      await expect(page.getByRole("button", { name: /^Settings/ })).toBeVisible();
      await picture(page, `other-computer-ended-dark-${size.name}.png`);
    });

    test("a used code reads the design's words", async ({ page }) => {
      await openFixture(page, `scene=main&${OTTO_DISK}&access=admin&panel=closed&other=used`);
      await page.evaluate(() => {
        const { clawtrateFixture } = window as unknown as {
          clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
        };
        clawtrateFixture.setState((state) => ({
          ...state,
          connection: { ...state.connection, engine: true, computer: "this Mac" },
        }));
      });
      await pasteSheet(page);
      const sheet = page.getByTestId("other-computer");
      await sheet.getByRole("textbox", { name: "Setup code" }).fill(LINK);
      await sheet.getByRole("button", { name: "Connect" }).click();
      await expect(
        sheet.getByText(
          "This code couldn't be used. It may have expired or been used already. On that computer, click Clawtrate in the menu bar, then Connect a device. For a team, an Owner can choose that computer in Settings › Computers and click Make a code.",
        ),
      ).toBeVisible();
      await picture(page, `other-computer-used-dark-${size.name}.png`);
    });
  });
}
