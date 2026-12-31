// Connect a phone on this Mac's own engine, over the same Wi-Fi, from This Mac's page in Settings ›
// Machines, each panel dark and light at 1440 and at phone width: the Wi-Fi as panel 4, Turning
// on…, the code for the Wi-Fi, the code expired, the phone that joined (panel 2) and Remove's
// question, Sharing with the Wi-Fi's line, and Turn off sharing's question; and each failure dark at
// 1440. Each picture has its own test, so one run writes every missing one. The host is the desktop
// app as this Mac's engine's owner (`?wifi=`, the fixture's `phone-wifi.ts`); every address, code
// and pin is made up.
import { test, type Page } from "@playwright/test";
import type { ClawtrateState } from "../packages/core/src/index.ts";
import {
  contextFor,
  expect,
  hold,
  openFixture,
  OTTO_DISK,
  picture,
  release,
  settingsPage,
  SIZES,
  type Theme,
  THEMES,
} from "./fixture.ts";

/** Settings › Machines › This Mac, its machine page. */
async function computer(page: Page, wifi: string, theme: Theme) {
  await openFixture(page, `scene=main&${OTTO_DISK}&access=admin&panel=closed&wifi=${wifi}`, theme);
  await page.keyboard.press("ControlOrMeta+,");
  const settings = settingsPage(page);
  await expect(settings.first()).toBeVisible();
  await settings
    .getByRole("button", { name: /^Computers/ })
    .first()
    .click();
  await settings.locator('[data-machine="here"] .mh-open').click();
  await expect(settings.getByTestId("machine-page")).toBeVisible();
  return settings;
}

/** Make a code on This Mac's page: the sheet it opens. */
async function sheet(page: Page, wifi: string, theme: Theme) {
  const settings = await computer(page, wifi, theme);
  await settings.getByTestId("this-mac-phone").getByRole("button", { name: "Make a code" }).click();
  const shown = page.getByTestId("this-mac-phone-sheet");
  await expect(shown.getByRole("heading", { name: "Connect a phone or computer" })).toBeVisible();
  return shown;
}

const connectDevice = (page: Page) =>
  page.evaluate(() => {
    const fixture = (window as unknown as { clawtrateFixture: { connectDevice(): void } })
      .clawtrateFixture;
    fixture.connectDevice();
  });

const codeRequests = (page: Page) =>
  page.evaluate(() => {
    const fixture = (window as unknown as { clawtrateFixture: { sent: { type: string }[] } })
      .clawtrateFixture;
    return fixture.sent
      .map(({ type }) => type)
      .filter((type) => type === "phoneWifiCode" || type === "phoneTailscaleCode");
  });

const UNREADABLE =
  "Clawtrate can't read the key your devices check. Restart this computer first. If that doesn't help, make a new key; every device then has to be added again.";

const LEADS = /^It leads to homelab on your Wi-Fi\. Expires at .+\.$/;

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone"))
  for (const theme of THEMES) {
    const name = (scene: string) => `this-mac-phone-${scene}-${theme}-${size.name}.png`;
    test.describe(`A phone on the same Wi-Fi, ${theme}, at ${size.name}`, () => {
      test.use(contextFor(size, theme));

      if (theme === "dark") {
        for (const [device, route, command] of [
          ["mac", "wifi=on&tailscale=off", "phoneWifiCode"],
          ["pc", "tailscale=on", "phoneTailscaleCode"],
        ] as const) {
          test(`#8669: Connect a device on ${device} opens one code over the chat even if pressed while making it or showing it`, async ({
            page,
          }) => {
            await openFixture(
              page,
              `scene=main&${OTTO_DISK}&access=admin&panel=closed&${route}`,
              theme,
            );
            await hold(page);
            await connectDevice(page);
            const shown = page.getByTestId("this-mac-phone-sheet");
            await expect(shown).toBeVisible();
            await connectDevice(page);
            await release(page);
            await expect(
              shown.getByRole("img", { name: "QR code of the setup code" }),
            ).toBeVisible();
            await connectDevice(page);
            await expect(shown.getByRole("button", { name: "Copy code" })).toBeVisible();
            await expect(settingsPage(page)).toHaveCount(0);
            await picture(shown, name(`menu-${device}`));
            expect(await codeRequests(page)).toEqual([command]);
            await page.keyboard.press("Escape");
            await expect(shown).toHaveCount(0);
            await connectDevice(page);
            await expect(shown.getByRole("button", { name: "Copy code" })).toBeVisible();
            expect(await codeRequests(page)).toEqual([command, command]);
          });
        }
        test("#8669: a team joining while the menu code is being made closes the sheet and drops the late answer", async ({
          page,
        }) => {
          await openFixture(
            page,
            `scene=main&${OTTO_DISK}&access=admin&panel=closed&wifi=on`,
            theme,
          );
          await hold(page);
          await connectDevice(page);
          const shown = page.getByTestId("this-mac-phone-sheet");
          await expect(shown).toBeVisible();
          await expect.poll(() => codeRequests(page)).toEqual(["phoneWifiCode"]);
          await page.evaluate(() => {
            const { clawtrateFixture } = window as unknown as {
              clawtrateFixture: {
                setState(change: (state: ClawtrateState) => ClawtrateState): void;
              };
            };
            clawtrateFixture.setState((state) => ({
              ...state,
              connection: { ...state.connection, hasTeam: true },
            }));
          });
          await expect(shown).toHaveCount(0);
          await release(page);
          await connectDevice(page);
          await expect(shown).toHaveCount(0);
          expect(await codeRequests(page)).toEqual(["phoneWifiCode"]);
        });
        test("#8669: with sharing off Connect a device waits for Turn on before making a code", async ({
          page,
        }) => {
          await openFixture(
            page,
            `scene=main&${OTTO_DISK}&access=admin&panel=closed&wifi=off`,
            theme,
          );
          await connectDevice(page);
          const shown = page.getByTestId("this-mac-phone-sheet");
          await expect(shown.getByRole("button", { name: "Turn on" })).toBeVisible();
          expect(await codeRequests(page)).toEqual([]);
          await shown.getByRole("button", { name: "Turn on" }).click();
          await expect(shown.getByTestId("phone-leads")).toHaveText(LEADS);
        });
      }

      test("#4654: Your iPhone on Computers, with nothing paired, opens the code sheet in one step, over this Mac's page", async ({
        page,
      }) => {
        await openFixture(page, `scene=main&${OTTO_DISK}&access=admin&panel=closed&wifi=on`, theme);
        // The fixture has a phone paired, whose row opens the list of them instead.
        await page.evaluate(() => {
          type Host = { invoke(command: { type: string }): Promise<unknown> };
          const fixture = (window as unknown as { clawtrateFixture: Host }).clawtrateFixture;
          const invoke = fixture.invoke.bind(fixture);
          fixture.invoke = async (command) => {
            const answer = await invoke(command);
            return command.type === "pairedDevices"
              ? { ...(answer as object), devices: [] }
              : answer;
          };
        });
        await page.keyboard.press("ControlOrMeta+,");
        const settings = settingsPage(page);
        await settings.getByRole("button", { name: "Computers", exact: true }).click();
        await settings.getByRole("button", { name: "Your iPhone", exact: true }).click();
        const shown = page.getByTestId("this-mac-phone-sheet");
        // Only a phone is meant here: nothing of another computer.
        await expect(
          shown.getByRole("heading", { name: "Connect a phone", exact: true }),
        ).toBeVisible();
        await expect(shown.getByTestId("phone-leads")).toHaveText(LEADS);
        await expect(shown.getByTestId("phone-elsewhere")).toHaveCount(0);
        await picture(page, name("your-iphone"));
        await page.keyboard.press("Escape");
        await expect(shown).toBeHidden();
        await expect(settings.getByTestId("machine-page")).toBeVisible();
        await expect(settings.getByRole("heading", { name: /This Mac/ })).toBeVisible();
      });

      test("panel 4: the same Wi-Fi, its line, Turn on and its i", async ({ page }) => {
        const shown = await sheet(page, "off", theme);
        await expect(shown.getByText("It needs a way to reach this Mac.")).toBeVisible();
        const row = shown.getByTestId("wifi-row");
        await expect(row.getByText("On the same Wi-Fi", { exact: true })).toBeVisible();
        await expect(
          row.getByText("Connects when it's on the same Wi-Fi as this Mac."),
        ).toBeVisible();
        await expect(row.getByRole("button", { name: "About On the same Wi-Fi" })).toBeVisible();
        await expect(row.getByRole("button", { name: "Turn on" })).toBeVisible();
        await picture(page, name("wifi"));
      });

      test("Turning on… on the row's button while it turns on", async ({ page }) => {
        const shown = await sheet(page, "off", theme);
        await hold(page);
        await shown.getByRole("button", { name: "Turn on" }).click();
        await expect(shown.getByRole("button", { name: "Turning on…" })).toBeVisible();
        await picture(page, name("turning-on"));
        await release(page);
        await expect(shown.getByTestId("phone-leads")).toHaveText(LEADS);
      });

      test("panel 1: the code for the Wi-Fi, where it leads and when it ends", async ({ page }) => {
        const shown = await sheet(page, "off", theme);
        await shown.getByRole("button", { name: "Turn on" }).click();
        await expect(shown.getByText("Scan this with Clawtrate on your iPhone")).toBeVisible();
        await expect(shown.getByTestId("phone-leads")).toHaveText(LEADS);
        await expect(shown.getByTestId("phone-elsewhere")).toHaveText(
          "For another computer, press Copy code and paste it in Clawtrate there.",
        );
        await expect(shown.getByRole("button", { name: "Copy code" })).toBeVisible();
        await expect(shown.getByRole("button", { name: "Make a new code" })).toBeVisible();
        // Under the line that speaks of it, one under the other or side by side.
        const copy = (await shown.getByRole("button", { name: "Copy code" }).boundingBox())!;
        const again = (await shown.getByRole("button", { name: "Make a new code" }).boundingBox())!;
        expect(copy.y < again.y || (copy.y === again.y && copy.x < again.x)).toBe(true);
        // The pin is in the code alone: never in a word on the sheet.
        await expect(shown).not.toContainText("PICTURESONLY");
        await picture(page, name("wifi-code"));
      });

      test("#5255: a person without the app gets it from the sheet: TestFlight's code in the setup code's place, and back", async ({
        page,
      }) => {
        const shown = await sheet(page, "off", theme);
        await shown.getByRole("button", { name: "Turn on" }).click();
        const setup = shown.getByRole("img", { name: "QR code of the setup code" });
        const download = shown.getByRole("img", { name: "QR code for Clawtrate on TestFlight" });
        await expect(setup).toBeVisible();
        const row = shown.getByTestId("phone-get-app");
        await expect(row.getByRole("link", { name: "Get it on TestFlight" })).toBeVisible();
        await row.getByRole("button", { name: "Show TestFlight code" }).click();
        await expect(download).toBeInViewport({ ratio: 1 });
        await expect(setup).toHaveCount(0);
        const back = row.getByRole("button", { name: "Show setup code" });
        await expect(back).toBeFocused();
        await expect(row).toContainText("Have the app now?");
        await expect(row.getByRole("link")).toHaveCount(0);
        await picture(page, name("get-app"));
        await back.click();
        await expect(setup).toBeVisible();
        await expect(download).toHaveCount(0);
      });

      test("the code expired, with Make a new code", async ({ page }) => {
        const shown = await sheet(page, "expiring", theme);
        await shown.getByRole("button", { name: "Turn on" }).click();
        await expect(shown.getByText("This code has expired.")).toBeVisible();
        await expect(shown.getByRole("button", { name: "Make a new code" })).toBeVisible();
        await picture(page, name("expired"));
      });

      test("panel 2: the phone joined, by itself", async ({ page }) => {
        const shown = await sheet(page, "joined", theme);
        await shown.getByRole("button", { name: "Turn on" }).click();
        await expect(shown.getByText("iPhone is connected")).toBeVisible();
        await expect(
          shown.getByText("It can do everything in Clawtrate on this Mac."),
        ).toBeVisible();
        await expect(shown.getByRole("status")).toContainText(
          "Away from this Wi-Fi it can't reach this Mac.",
        );
        await expect(shown.getByText("If that wasn't yours, remove it.")).toBeVisible();
        await expect(shown.getByRole("button", { name: "Done" })).toBeVisible();
        // The list reads itself again once the phone has joined.
        await expect(page.getByTestId("paired-device")).toContainText("Connected");
        await picture(page, name("joined"));
      });

      test("#3617: a phone that will wait: where to mark it, with the code", async ({ page }) => {
        const shown = await sheet(page, "marks", theme);
        await shown.getByRole("button", { name: "Turn on" }).click();
        await expect(shown.getByTestId("phone-marks")).toHaveText(
          "Once it has joined, open Settings › Computers › homelab on the iPhone and tap Mark as yours.",
        );
        // The longest sheet: its last button is still whole on the screen.
        await expect(shown.getByRole("button", { name: "Show TestFlight code" })).toBeInViewport({
          ratio: 1,
        });
        await picture(page, name("marks"));
      });

      test("#3617: a phone that waits: where to mark it, once it has joined", async ({ page }) => {
        const shown = await sheet(page, "marks-joined", theme);
        await shown.getByRole("button", { name: "Turn on" }).click();
        await expect(shown.getByText("iPhone is connected")).toBeVisible();
        await expect(
          shown.getByText(
            "It shows your bots once it's marked as yours. On the iPhone, open Settings › Computers › homelab and tap Mark as yours.",
          ),
        ).toBeVisible();
        await expect(shown.getByText(/It can do everything/)).toHaveCount(0);
        await expect(
          shown.getByText("Away from this Wi-Fi it can't reach this Mac."),
        ).toBeVisible();
        // The list reads itself again once the phone has joined.
        await expect(page.getByTestId("paired-device")).toContainText("Connected");
        await picture(page, name("marks-joined"));
      });

      test("#4446: only Remove's question shows while it is open; Cancel brings the sheet back, on Remove", async ({
        page,
      }) => {
        const shown = await sheet(page, "joined", theme);
        await shown.getByRole("button", { name: "Turn on" }).click();
        await expect(shown.getByText("iPhone is connected")).toBeVisible();
        await shown.getByRole("button", { name: "Remove" }).click();
        const ask = page.getByTestId("phone-remove");
        await expect(ask.getByRole("button", { name: "Cancel" })).toBeFocused();
        await expect(shown).toBeHidden();
        await ask.getByRole("button", { name: "Cancel" }).click();
        await expect(ask).toHaveCount(0);
        await expect(shown.getByText("iPhone is connected")).toBeVisible();
        await expect(shown.getByRole("button", { name: "Remove" })).toBeFocused();
      });

      test("panel 2's Remove asks first, then removes", async ({ page }) => {
        const shown = await sheet(page, "joined", theme);
        await shown.getByRole("button", { name: "Turn on" }).click();
        await expect(shown.getByText("iPhone is connected")).toBeVisible();
        await shown.getByRole("button", { name: "Remove" }).click();
        const ask = page.getByTestId("phone-remove");
        await expect(ask.getByRole("heading", { name: "Remove iPhone?" })).toBeVisible();
        await expect(
          ask.getByText("It stops working at once and needs a new setup code to connect again."),
        ).toBeVisible();
        // The list reads itself again once the phone has joined.
        await expect(page.getByTestId("paired-device")).toContainText("Connected");
        await picture(page, name("remove"));
        await ask.getByRole("button", { name: "Remove" }).click();
        await expect(shown).toHaveCount(0);
      });

      test("#4551: the engine's key is gone: its words, Make a new key's question, then the code", async ({
        page,
      }) => {
        const shown = await sheet(page, "no-key", theme);
        await expect(shown.getByTestId("wifi-problem")).toHaveText(
          "This computer lost the key your devices check. To add a device or use the local network, make a new key. Devices that check the old one must then be connected again.",
        );
        await expect(shown.getByRole("button", { name: "Try again" })).toHaveCount(0);
        await picture(page, name("no-key"));
        await shown.getByRole("button", { name: "Make a new key" }).click();
        const ask = page.getByRole("alertdialog", { name: "Make a new key?" });
        await expect(ask).toHaveAccessibleDescription(
          "Devices that check the old key stop connecting. Each needs a new setup code.",
        );
        await expect(ask.getByRole("button", { name: "Cancel" })).toBeFocused();
        await picture(page, name("new-key"));
        await ask.getByRole("button", { name: "Make a new key" }).click();
        await expect(ask).toHaveCount(0);
        await expect(shown.getByTestId("phone-leads")).toHaveText(LEADS);
      });

      test("#5752: the engine's key can't be read: Try again is the main button and says that it tried, Make a new key asks first, and the next try makes the code", async ({
        page,
      }) => {
        const shown = await sheet(page, "key-unreadable", theme);
        const why = shown.getByTestId("wifi-problem");
        const again = shown.getByRole("button", { name: "Try again" });
        const newKey = shown.getByRole("button", { name: "Make a new key" });
        await expect(why).toHaveText(UNREADABLE);
        await expect(again).toBeFocused();
        await expect(again).toHaveAttribute("data-variant", "primary");
        await picture(page, name("key-unreadable"));
        await hold(page);
        await page.keyboard.press("Enter");
        await expect(shown.getByRole("button", { name: "Turning on…" })).toBeFocused();
        await expect(newKey).toHaveCount(0);
        await release(page);
        await expect(why).toHaveText(`Tried again, with the same result. ${UNREADABLE}`);
        await expect(again).toBeFocused();
        await picture(page, name("key-tried-again"));
        await newKey.click();
        const ask = page.getByRole("alertdialog", { name: "Make a new key?" });
        await expect(ask.getByRole("button", { name: "Cancel" })).toBeFocused();
        await page.keyboard.press("Enter");
        await expect(ask).toHaveCount(0);
        await expect(newKey).toBeFocused();
        await again.click();
        await expect(shown.getByTestId("phone-leads")).toHaveText(LEADS);
      });

      test("#5752: after Make a new key under Try again, the keyboard is on the button that makes the code", async ({
        page,
      }) => {
        const shown = await sheet(page, "key-unreadable", theme);
        await shown.getByRole("button", { name: "Make a new key" }).click();
        const ask = page.getByRole("alertdialog", { name: "Make a new key?" });
        // The key is made, and the code it then asks for is held.
        await page.evaluate(() => {
          type Host = { invoke(command: { type: string }): Promise<unknown>; hold(): void };
          const fixture = (window as unknown as { clawtrateFixture: Host }).clawtrateFixture;
          const invoke = fixture.invoke.bind(fixture);
          fixture.invoke = (command) => {
            if (command.type === "phoneWifiCode") fixture.hold();
            return invoke(command);
          };
        });
        await ask.getByRole("button", { name: "Make a new key" }).click();
        await expect(ask).toHaveCount(0);
        // The engine listens again by itself once it has a key.
        await expect(shown.getByRole("button", { name: "Making a code…" })).toBeFocused();
        await release(page);
        await expect(shown.getByTestId("phone-leads")).toHaveText(LEADS);
      });

      test("Sharing: the Wi-Fi as its own line, with Turn off sharing…", async ({ page }) => {
        const settings = await computer(page, "on", theme);
        const card = settings.getByTestId("this-mac-sharing");
        await expect(card.getByText("Reachable on your Wi-Fi")).toBeVisible();
        await expect(card.getByText("Devices on the same Wi-Fi as this Mac.")).toBeVisible();
        // The row's name is read whole beside its button, on as many lines as it takes.
        const row = settings.locator("#this-mac-phone-title");
        await expect(row).toHaveText("Connect a phone or computer");
        expect(await row.evaluate((each) => each.scrollWidth <= each.clientWidth)).toBe(true);
        await picture(page, name("sharing"));
      });

      test("Turn off sharing asks first, in the table's words, and takes the Wi-Fi down", async ({
        page,
      }) => {
        const settings = await computer(page, "on", theme);
        await settings.getByRole("button", { name: "Turn off sharing…" }).click();
        const ask = page.getByTestId("sharing-off");
        await expect(ask.getByRole("heading", { name: "Turn off sharing?" })).toBeVisible();
        await expect(
          ask.getByText(
            "Every phone and other app is removed, and this Mac can no longer be reached from them. Each needs a new setup code afterwards.",
          ),
        ).toBeVisible();
        await picture(page, name("sharing-off"));
        await ask.getByRole("button", { name: "Turn off sharing" }).click();
        await expect(settings.getByTestId("this-mac-sharing")).toHaveCount(0);
      });
    });
  }

test.describe("A phone on the same Wi-Fi, when it can't turn on", () => {
  test.use(contextFor(SIZES.find(({ name }) => name === "1440")!));
  const failures = [
    [
      "port-taken",
      "Another program on this Mac is in the way (port 4791). Quit it, or restart this Mac, then press Try again.",
    ],
    [
      "no-network",
      "This Mac isn't on a Wi-Fi or local network right now. Join one, then press Try again.",
    ],
    ["failed", "Clawtrate couldn't turn this on. Press Try again."],
  ] as const;
  for (const [wifi, line] of failures)
    test(`${wifi}: its words, with Try again`, async ({ page }) => {
      const shown = await sheet(page, wifi, "dark");
      await shown.getByRole("button", { name: "Turn on" }).click();
      await expect(shown.getByTestId("wifi-problem")).toHaveText(line);
      await expect(shown.getByRole("button", { name: "Try again" })).toBeVisible();
      await picture(page, `this-mac-phone-${wifi}-dark-1440.png`);
    });
});

test.describe("A phone on the same Wi-Fi, when Remove or Turn off sharing fails", () => {
  for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone"))
    test.describe(`at ${size.name}`, () => {
      test.use(contextFor(size));

      test("Turn off sharing failed: it stays open, says so, with Try again", async ({ page }) => {
        const settings = await computer(page, "sharing-off-fails", "dark");
        await settings.getByRole("button", { name: "Turn off sharing…" }).click();
        const ask = page.getByTestId("sharing-off");
        await ask.getByRole("button", { name: "Turn off sharing" }).click();
        await expect(ask.getByTestId("sharing-off-failed")).toHaveText(
          "Couldn't turn off sharing. It may still be on. Press Try again.",
        );
        await expect(ask.getByRole("button", { name: "Try again" })).toBeVisible();
        await expect(ask.getByRole("button", { name: "Cancel" })).toBeVisible();
        await picture(page, `this-mac-phone-sharing-off-failed-dark-${size.name}.png`);
      });

      test("Remove failed: panel 2 stays open, says so, with Try again", async ({ page }) => {
        const shown = await sheet(page, "remove-fails", "dark");
        await shown.getByRole("button", { name: "Turn on" }).click();
        await expect(shown.getByText("iPhone is connected")).toBeVisible();
        await shown.getByRole("button", { name: "Remove" }).click();
        await page.getByTestId("phone-remove").getByRole("button", { name: "Remove" }).click();
        await expect(shown.getByTestId("phone-remove-failed")).toHaveText(
          "Couldn't remove iPhone. It may still be connected. Press Try again.",
        );
        await expect(shown.getByRole("button", { name: "Try again" })).toBeVisible();
        // The list reads itself again once the phone has joined.
        await expect(page.getByTestId("paired-device")).toContainText("Connected");
        await picture(page, `this-mac-phone-remove-failed-dark-${size.name}.png`);
      });
    });
});

test.describe("A phone on the same Wi-Fi, with the Wi-Fi already on", () => {
  test.use(contextFor(SIZES.find(({ name }) => name === "1440")!));

  test("Making a code… while the code is made", async ({ page }) => {
    const settings = await computer(page, "on", "dark");
    await hold(page);
    await settings
      .getByTestId("this-mac-phone")
      .getByRole("button", { name: "Make a code" })
      .click();
    await expect(
      settings.getByTestId("this-mac-phone").getByRole("button", { name: "Making a code…" }),
    ).toBeVisible();
    await picture(page, "this-mac-phone-making-code-dark-1440.png");
    await release(page);
    await expect(page.getByTestId("phone-leads")).toHaveText(LEADS);
  });

  test("on and not listening: the sheet opens on the refusal it knows", async ({ page }) => {
    const settings = await computer(page, "not-listening", "dark");
    await settings
      .getByTestId("this-mac-phone")
      .getByRole("button", { name: "Make a code" })
      .click();
    const shown = page.getByTestId("this-mac-phone-sheet");
    await expect(shown.getByTestId("wifi-problem")).toHaveText(
      "Another program on this Mac is in the way (port 4791). Quit it, or restart this Mac, then press Try again.",
    );
    await expect(shown.getByRole("button", { name: "Try again" })).toBeVisible();
    await picture(page, "this-mac-phone-wifi-not-listening-dark-1440.png");
  });

  test("the typed secure address, folded under the Wi-Fi", async ({ page }) => {
    const shown = await sheet(page, "off", "dark");
    const fold = shown.getByRole("button", { name: "Have a secure address?" });
    await expect(fold).toHaveAttribute("aria-expanded", "false");
    await picture(page, "this-mac-phone-address-folded-dark-1440.png");
  });

  test("the typed secure address unfolded, and its code", async ({ page }) => {
    const shown = await sheet(page, "off", "dark");
    const fold = shown.getByRole("button", { name: "Have a secure address?" });
    await fold.click();
    const field = shown.getByRole("textbox", {
      name: "A secure address for this Mac, if you have one",
    });
    await field.fill("https://mac.example.com");
    await expect(
      shown.getByText("It must start with https:// and lead to this Mac."),
    ).toBeVisible();
    await picture(page, "this-mac-phone-address-dark-1440.png");
    await shown.getByTestId("phone-address").getByRole("button", { name: "Make a code" }).click();
    await expect(shown.getByTestId("phone-leads")).toHaveText(
      /^It leads to mac\.example\.com, the address you gave\. Expires at .+\.$/,
    );
  });
});

test.describe("A phone on the same Wi-Fi, on and not listening, on the Sharing card", () => {
  for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone"))
    test.describe(`at ${size.name}`, () => {
      test.use(contextFor(size));

      test("it says so in grey, with why, and Try again", async ({ page }) => {
        const settings = await computer(page, "not-listening", "dark");
        const card = settings.getByTestId("this-mac-sharing");
        await expect(card.getByText("Not reachable on your Wi-Fi right now.")).toBeVisible();
        await expect(
          card.getByText(
            "Another program on this Mac is in the way (port 4791). Quit it, or restart this Mac, then press Try again.",
          ),
        ).toBeVisible();
        await expect(card.getByRole("button", { name: "Try again" })).toBeVisible();
        await picture(page, `this-mac-phone-sharing-not-listening-dark-${size.name}.png`);
      });

      test("#4551: its key can't be read: Make a new key, by hand where the engine can't move it, and the Wi-Fi is on again", async ({
        page,
      }) => {
        const settings = await computer(page, "key-by-hand", "dark");
        const card = settings.getByTestId("this-mac-sharing");
        await expect(
          card.getByText(
            "Clawtrate can't read the key your devices check. Restart this computer first. If that doesn't help, make a new key; every device then has to be added again.",
          ),
        ).toBeVisible();
        await picture(page, `this-mac-phone-sharing-key-unreadable-dark-${size.name}.png`);
        await card.getByRole("button", { name: "Make a new key" }).click();
        const ask = page.getByRole("alertdialog", { name: "Make a new key?" });
        await ask.getByRole("button", { name: "Make a new key" }).click();
        await expect(ask.getByTestId("new-key-stop")).toHaveText(
          "Clawtrate can't move the old key. Its file or folder may be locked.",
        );
        const copy = ask.getByRole("button", { name: "Copy command" });
        await expect(copy).toBeHidden();
        await picture(page, `this-mac-phone-new-key-by-hand-dark-${size.name}.png`);
        await ask.getByText("Other ways", { exact: true }).click();
        await expect(copy).toBeVisible();
        await ask.getByRole("button", { name: "Try again" }).click();
        await expect(ask).toHaveCount(0);
        await expect(card.getByText("Reachable on your Wi-Fi")).toBeVisible();
      });

      test("#5752: its key can't be read: Try again says that it tried, and the Wi-Fi is on once the key can be read", async ({
        page,
      }) => {
        const settings = await computer(page, "key-unreadable", "dark");
        const card = settings.getByTestId("this-mac-sharing");
        await expect(card.getByRole("button")).toHaveText([
          "Try again",
          "Make a new key",
          "Turn off sharing…",
        ]);
        const again = card.getByRole("button", { name: "Try again" });
        await again.click();
        await expect(
          card.getByRole("alert").getByText(`Tried again, with the same result. ${UNREADABLE}`),
        ).toBeVisible();
        await expect(again).toBeFocused();
        await picture(page, `this-mac-phone-sharing-key-tried-again-dark-${size.name}.png`);
        await again.click();
        // The button is gone: the keyboard is on the line that says it is on.
        await expect(card.getByText("Reachable on your Wi-Fi")).toBeFocused();
      });
    });
});
