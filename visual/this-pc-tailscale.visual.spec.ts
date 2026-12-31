// Connect a phone With Tailscale on this computer's own engine, from This PC's page in Settings ›
// Computers, where the engine has no local network, and from This Mac's, beside the same Wi-Fi: each
// panel dark and light at 1440 and at phone width (With Tailscale as panel 4, Turning on…, the code
// for the Tailscale name, Sharing with Tailscale's line, and Turn off Tailscale's question), each
// failure dark at 1440 and at phone width, and the keyboard's way through the sheet. The host is the
// desktop app as the engine's owner (`?tailscale=`, the fixture's `phone-wifi.ts`); the name, the
// code and the address are made up.
import { test, type Page } from "@playwright/test";
import {
  contextFor,
  expect,
  hold,
  moveTarget,
  openFixture,
  OTTO_DISK,
  picture,
  release,
  settingsPage,
  SIZES,
  type Theme,
  THEMES,
} from "./fixture.ts";

const WIDTHS = SIZES.filter(({ name }) => name === "1440" || name === "phone");
const PC_NAME = "desk-pc.pictures-only.ts.net";
const MAC_NAME = "homelab.pictures-only.ts.net";

/** This computer's page in Settings › Computers: This PC alone, or This Mac with `wifi`. */
async function computer(page: Page, tailscale: string, theme: Theme, wifi?: string) {
  const mac = wifi === undefined ? "" : `&wifi=${wifi}`;
  await openFixture(
    page,
    `scene=main&${OTTO_DISK}&access=admin&panel=closed&tailscale=${tailscale}${mac}`,
    theme,
  );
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

/** Make a code on the page: the sheet it opens. */
async function sheet(page: Page, tailscale: string, theme: Theme, wifi?: string) {
  const settings = await computer(page, tailscale, theme, wifi);
  await settings.getByTestId("this-mac-phone").getByRole("button", { name: "Make a code" }).click();
  const shown = page.getByTestId("this-mac-phone-sheet");
  await expect(shown.getByRole("heading", { name: "Connect a phone or computer" })).toBeVisible();
  return shown;
}

const leads = (name: string) =>
  new RegExp(`^It leads to ${name.replaceAll(".", "\\.")}, a Tailscale name\\. Expires at .+\\.$`);

type Fixture = {
  sent: { type: string }[];
  setState(change: (state: { connection: { tunnel: object } }) => unknown): void;
};

const sentOf = (page: Page, type: string) =>
  page.evaluate(
    (type) =>
      (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.sent.filter(
        (each) => each.type === type,
      ).length,
    type,
  );

/** The shell can report the route off while the command is still waiting for an answer. */
const showRoute = (page: Page, on: boolean) =>
  page.evaluate((on) => {
    const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
    clawtrateFixture.setState((state) => ({
      ...state,
      connection: { ...state.connection, tunnel: { ...state.connection.tunnel, on } },
    }));
  }, on);

for (const size of WIDTHS)
  for (const theme of THEMES) {
    const name = (scene: string) => `this-pc-tailscale-${scene}-${theme}-${size.name}.png`;
    test.describe(`#2112: With Tailscale on This PC, ${theme}, at ${size.name}`, () => {
      test.use(contextFor(size, theme));

      test("panel 4 is With Tailscale alone, its line, its i, and Turn on", async ({ page }) => {
        const shown = await sheet(page, "off", theme);
        await expect(shown.getByText("It needs a way to reach this PC.")).toBeVisible();
        await expect(shown.getByTestId("wifi-row")).toHaveCount(0);
        const row = shown.getByTestId("tailscale-row");
        await expect(row.getByText("With Tailscale", { exact: true })).toBeVisible();
        await expect(
          row.getByText("Connects from anywhere when it uses Tailscale too."),
        ).toBeVisible();
        await expect(row.getByRole("button", { name: "About With Tailscale" })).toBeVisible();
        await expect(row.getByRole("button", { name: "Turn on", exact: true })).toBeFocused();
        await picture(page, name("offer"));
      });

      test("Turning on… on the row's button while it turns on", async ({ page }) => {
        const shown = await sheet(page, "off", theme);
        await hold(page);
        await shown.getByRole("button", { name: "Turn on" }).click();
        await expect(shown.getByRole("button", { name: "Turning on…" })).toBeVisible();
        await picture(page, name("turning-on"));
        await release(page);
        await expect(shown.getByTestId("phone-leads")).toHaveText(leads(PC_NAME));
      });

      test("the code for the Tailscale name, where it leads and when it ends", async ({ page }) => {
        const shown = await sheet(page, "off", theme);
        await shown.getByRole("button", { name: "Turn on" }).click();
        await expect(shown.getByText("Scan this with Clawtrate on your iPhone")).toBeVisible();
        await expect(shown.getByTestId("phone-leads")).toHaveText(leads(PC_NAME));
        await expect(shown.getByRole("button", { name: "Make a new code" })).toBeVisible();
        await expect(shown).not.toContainText("PICTURESONLY");
        await picture(page, name("code"));
      });

      test("Sharing: Tailscale as its own line, Turn off Tailscale… apart from Turn off sharing…", async ({
        page,
      }) => {
        const settings = await computer(page, "on", theme);
        const card = settings.getByTestId("this-mac-sharing");
        await expect(card.getByText("Reachable with Tailscale")).toBeVisible();
        await expect(card.getByText("Devices on your Tailscale network.")).toBeVisible();
        await expect(card.getByRole("button", { name: "Turn off Tailscale…" })).toBeVisible();
        await expect(card.getByRole("button", { name: "Turn off sharing…" })).toBeVisible();
        await picture(page, name("sharing"));
      });

      test("Turn off Tailscale asks first, then takes only Tailscale's line down", async ({
        page,
      }) => {
        const settings = await computer(page, "on", theme);
        await settings.getByRole("button", { name: "Turn off Tailscale…" }).click();
        const ask = page.getByTestId("tailscale-off");
        await expect(ask.getByRole("heading", { name: "Turn off Tailscale?" })).toBeVisible();
        await expect(
          ask.getByText(
            "Devices that connect with Tailscale can't reach this PC until you turn it on again. They aren't removed.",
          ),
        ).toBeVisible();
        await picture(page, name("off-ask"));
        await ask.getByRole("button", { name: "Turn off", exact: true }).click();
        await expect(ask).toHaveCount(0);
        await expect(settings.getByTestId("this-mac-sharing")).toHaveCount(0);
        await expect(settings.getByTestId("this-mac-phone")).toBeVisible();
      });
    });

    test.describe(`#2112: With Tailscale on This Mac, beside the same Wi-Fi, ${theme}, at ${size.name}`, () => {
      test.use(contextFor(size, theme));
      const mac = (scene: string) => `this-mac-tailscale-${scene}-${theme}-${size.name}.png`;

      test("panel 4 keeps the same Wi-Fi first and filled, With Tailscale grey under it", async ({
        page,
      }) => {
        const shown = await sheet(page, "off", theme, "off");
        await expect(
          shown.getByTestId("wifi-row").getByRole("button", { name: "Turn on" }),
        ).toBeFocused();
        const row = shown.getByTestId("tailscale-row");
        await expect(row.getByRole("button", { name: "Turn on" })).not.toHaveAttribute(
          "data-variant",
          "primary",
        );
        await picture(page, mac("offer"));
      });

      test("the code for the Tailscale name, from With Tailscale's Turn on", async ({ page }) => {
        const shown = await sheet(page, "off", theme, "off");
        await shown.getByTestId("tailscale-row").getByRole("button", { name: "Turn on" }).click();
        await expect(shown.getByTestId("phone-leads")).toHaveText(leads(MAC_NAME));
        await picture(page, mac("code"));
      });

      test("Sharing: the Wi-Fi's and Tailscale's lines, and one Turn off sharing…", async ({
        page,
      }) => {
        const settings = await computer(page, "on", theme, "on");
        const card = settings.getByTestId("this-mac-sharing");
        await expect(card.getByText("Reachable on your Wi-Fi")).toBeVisible();
        await expect(card.getByText("Reachable with Tailscale")).toBeVisible();
        await expect(card.getByRole("button", { name: "Turn off sharing…" })).toHaveCount(1);
        await picture(page, mac("sharing"));
      });
    });
  }

test.describe("#2112: With Tailscale, when it can't turn on", () => {
  const failures = [
    [
      "not-found",
      "Tailscale isn't installed on this PC. Install it and sign in, then press Try again.",
    ],
    ["not-signed-in", "Tailscale on this PC isn't signed in. Sign in, then press Try again."],
    ["not-running", "Tailscale isn't running on this PC. Open it, then press Try again."],
    ["no-https", "HTTPS certificates are off for your Tailscale network."],
    ["version", "Tailscale on this PC is too old. Update it, then press Try again."],
    [
      "no-port",
      "Tailscale on this PC already serves something else on ports 443, 8443 and 10000. Free one, then press Try again.",
    ],
    ["pending", "Tailscale is still adding the address. Press Try again in a moment."],
    ["slow", "Tailscale took too long to answer. Press Try again."],
    ["refused", "Clawtrate on this PC can't use Tailscale right now. Press Try again."],
    ["failed", "Clawtrate couldn't reach Tailscale. Press Try again."],
  ] as const;
  for (const size of WIDTHS)
    test.describe(`at ${size.name}`, () => {
      test.use(contextFor(size));
      for (const [reason, line] of failures)
        test(`${reason}: its words, with Try again`, async ({ page }) => {
          const shown = await sheet(page, reason, "dark");
          const look = ["not-found", "not-signed-in", "not-running", "no-https", "version"];
          // A reason the engine's look already gives opens on it; any other comes with the press.
          if (!look.includes(reason)) await shown.getByRole("button", { name: "Turn on" }).click();
          await expect(shown.getByTestId("tailscale-problem")).toHaveText(line);
          await expect(shown.getByRole("button", { name: "Open Tailscale" })).toHaveCount(
            reason === "no-https" ? 1 : 0,
          );
          await expect(shown.getByRole("button", { name: "Try again" })).toBeVisible();
          await picture(page, `this-pc-tailscale-${reason}-dark-${size.name}.png`);
        });
    });
});

test.describe("#2112: With Tailscale, refused once and then made, and the rest of its ways", () => {
  for (const size of WIDTHS)
    test.describe(`at ${size.name}`, () => {
      test.use(contextFor(size));

      test("Try again after a refusal makes the code, asking once each press", async ({ page }) => {
        const shown = await sheet(page, "retry", "dark");
        await shown.getByRole("button", { name: "Turn on" }).click();
        await expect(shown.getByTestId("tailscale-problem")).toHaveText(
          "Tailscale took too long to answer. Press Try again.",
        );
        await picture(page, `this-pc-tailscale-retry-refused-dark-${size.name}.png`);
        await shown.getByRole("button", { name: "Try again" }).click();
        await expect(shown.getByTestId("phone-leads")).toHaveText(leads(PC_NAME));
        const sent = await page.evaluate(
          () =>
            (
              window as unknown as { clawtrateFixture: { sent: { type: string }[] } }
            ).clawtrateFixture.sent.filter((each) => each.type === "phoneTailscaleCode").length,
        );
        expect(sent).toBe(2);
        await picture(page, `this-pc-tailscale-retry-made-dark-${size.name}.png`);
      });

      test("Make a new code that fails goes back to the ways, with why under Tailscale's row", async ({
        page,
      }) => {
        const shown = await sheet(page, "new-code-fails", "dark");
        await shown.getByRole("button", { name: "Turn on" }).click();
        await expect(shown.getByTestId("phone-leads")).toHaveText(leads(PC_NAME));
        await shown.getByRole("button", { name: "Make a new code" }).click();
        await expect(shown.getByTestId("tailscale-problem")).toHaveText(
          "Tailscale took too long to answer. Press Try again.",
        );
        await expect(shown.getByTestId("phone-leads")).toHaveCount(0);
        await expect(shown.getByRole("button", { name: "Try again" })).toBeVisible();
        await picture(page, `this-pc-tailscale-new-code-failed-dark-${size.name}.png`);
      });

      test("with the engine's key gone, Turn on says so and Make a new key, then makes the code", async ({
        page,
      }) => {
        const shown = await sheet(page, "no-key", "dark");
        await shown.getByRole("button", { name: "Turn on" }).click();
        await expect(shown.getByTestId("tailscale-problem")).toHaveText(
          "This computer lost the key your devices check. To add a device or use the local network, make a new key. Devices that check the old one must then be connected again.",
        );
        await expect(shown.getByRole("button", { name: "Try again" })).toHaveCount(0);
        await picture(page, `this-pc-tailscale-no-key-dark-${size.name}.png`);
        await shown.getByRole("button", { name: "Make a new key" }).click();
        const ask = page.getByTestId("new-key");
        await expect(ask.getByRole("heading", { name: "Make a new key?" })).toBeVisible();
        await ask.getByRole("button", { name: "Make a new key" }).click();
        await expect(shown.getByTestId("phone-leads")).toHaveText(leads(PC_NAME));
        expect(await sentOf(page, "phoneTailscaleCode")).toBe(2);
      });

      test("#5752: with a key that can't be read, Try again is the main button and says that it tried, then makes the code", async ({
        page,
      }) => {
        const words =
          "Clawtrate can't read the key your devices check. Restart this computer first. If that doesn't help, make a new key; every device then has to be added again.";
        const shown = await sheet(page, "key-unreadable", "dark");
        await shown.getByRole("button", { name: "Turn on" }).click();
        const why = shown.getByTestId("tailscale-problem");
        await expect(why).toHaveText(words);
        const again = shown.getByRole("button", { name: "Try again" });
        await expect(again).toBeFocused();
        await expect(again).toHaveAttribute("data-variant", "primary");
        await expect(shown.getByRole("button", { name: "Make a new key" })).toBeVisible();
        await picture(page, `this-pc-tailscale-key-unreadable-dark-${size.name}.png`);
        await again.click();
        await expect(why).toHaveText(`Tried again, with the same result. ${words}`);
        await again.click();
        await expect(shown.getByTestId("phone-leads")).toHaveText(leads(PC_NAME));
        expect(await sentOf(page, "phoneTailscaleCode")).toBe(3);
        expect(await sentOf(page, "engineKeyRenew")).toBe(0);
      });

      test("#5752: on This Mac each way that can't read the key has its own Try again and Make a new key", async ({
        page,
      }) => {
        const shown = await sheet(page, "key-unreadable", "dark", "key-unreadable");
        await shown.getByRole("button", { name: "Turn on, Tailscale" }).click();
        for (const way of ["Wi-Fi", "Tailscale"]) {
          await expect(shown.getByRole("button", { name: `Try again, ${way}` })).toBeVisible();
          await expect(shown.getByRole("button", { name: `Make a new key, ${way}` })).toBeVisible();
        }
        await picture(page, `this-mac-tailscale-key-unreadable-dark-${size.name}.png`);
      });

      test("the phone that joined, and Remove's question", async ({ page }) => {
        const shown = await sheet(page, "joined", "dark");
        await shown.getByRole("button", { name: "Turn on" }).click();
        await expect(shown.getByText("iPhone is connected")).toBeVisible();
        await expect(
          shown.getByText("It can do everything in Clawtrate on this PC."),
        ).toBeVisible();
        // The list reads itself again once the phone has joined.
        await expect(page.getByTestId("paired-device")).toContainText("Connected");
        await picture(page, `this-pc-tailscale-joined-dark-${size.name}.png`);
        await shown.getByRole("button", { name: "Remove" }).click();
        const ask = page.getByTestId("phone-remove");
        await expect(ask.getByRole("heading", { name: "Remove iPhone?" })).toBeVisible();
        await picture(page, `this-pc-tailscale-remove-dark-${size.name}.png`);
        await ask.getByRole("button", { name: "Remove" }).click();
        await expect(shown).toHaveCount(0);
      });

      test("an entry added outside Clawtrate: said so, with no Turn off for it", async ({
        page,
      }) => {
        const settings = await computer(page, "not-ours", "dark");
        const card = settings.getByTestId("this-mac-sharing");
        await expect(
          card.getByText("Added outside Clawtrate, so Clawtrate leaves it on."),
        ).toBeVisible();
        await expect(card.getByRole("button", { name: "Turn off Tailscale…" })).toHaveCount(0);
        await picture(page, `this-pc-tailscale-not-ours-dark-${size.name}.png`);
      });

      test("Turn off Tailscale failed: it stays open, says so, with Try again", async ({
        page,
      }) => {
        const settings = await computer(page, "off-fails", "dark");
        await settings.getByRole("button", { name: "Turn off Tailscale…" }).click();
        const ask = page.getByTestId("tailscale-off");
        await ask.getByRole("button", { name: "Turn off", exact: true }).click();
        await expect(ask.getByTestId("tailscale-off-ended")).toHaveText(
          "Couldn't turn off Tailscale. It may still be on. Press Try again.",
        );
        await expect(ask.getByRole("button", { name: "Try again" })).toBeVisible();
        await expect(ask.getByRole("button", { name: "Cancel" })).toBeVisible();
        await picture(page, `this-pc-tailscale-off-failed-dark-${size.name}.png`);
      });

      test("Turn off Tailscale left an entry changed outside Clawtrate, with Close", async ({
        page,
      }) => {
        const settings = await computer(page, "off-changed", "dark");
        await settings.getByRole("button", { name: "Turn off Tailscale…" }).click();
        const ask = page.getByTestId("tailscale-off");
        await ask.getByRole("button", { name: "Turn off", exact: true }).click();
        await expect(ask.getByTestId("tailscale-off-ended")).toHaveText(
          "The address for this PC was changed outside Clawtrate, so Clawtrate left it as it is.",
        );
        await expect(ask.getByRole("button")).toHaveText(["Close"]);
        await picture(page, `this-pc-tailscale-off-left-dark-${size.name}.png`);
      });

      test("Turn off Tailscale while Tailscale may still add the address: never off, with Close", async ({
        page,
      }) => {
        const pending =
          "Tailscale may still add the address. If it does within two minutes of you turning it on, Clawtrate removes it.";
        const settings = await computer(page, "off-pending", "dark");
        await settings.getByRole("button", { name: "Turn off Tailscale…" }).click();
        const ask = page.getByTestId("tailscale-off");
        await ask.getByRole("button", { name: "Turn off", exact: true }).click();
        await expect(ask.getByTestId("tailscale-off-ended")).toHaveText(pending);
        await expect(ask.getByRole("button")).toHaveText(["Close"]);
        await picture(page, `this-pc-tailscale-off-pending-dark-${size.name}.png`);
        await ask.getByRole("button", { name: "Close" }).click();
        await expect(ask).toHaveCount(0);
        const card = settings.getByTestId("this-mac-sharing");
        await expect(card.getByText("Turning off Tailscale…")).toBeVisible();
        await expect(card.getByText(pending)).toBeVisible();
        await expect(card.getByRole("button", { name: "Turn off Tailscale…" })).toHaveCount(0);
        await picture(page, `this-pc-tailscale-sharing-pending-dark-${size.name}.png`);
      });
    });
});

test.describe("#2112: With Tailscale by keyboard alone", () => {
  test.use(contextFor(SIZES.find(({ name }) => name === "1440")!));

  test("Enter opens the sheet on Turn on, Escape closes it, and focus goes back to Make a code", async ({
    page,
  }) => {
    const settings = await computer(page, "off", "dark");
    const open = settings
      .getByTestId("this-mac-phone")
      .getByRole("button", { name: "Make a code" });
    await open.focus();
    await page.keyboard.press("Enter");
    const shown = page.getByTestId("this-mac-phone-sheet");
    await expect(shown.getByRole("button", { name: "Turn on" })).toBeFocused();
    // Tab stays inside the sheet.
    for (let presses = 0; presses < 6; presses += 1) await page.keyboard.press("Tab");
    expect(await shown.evaluate((dialog) => dialog.contains(document.activeElement))).toBe(true);
    await page.keyboard.press("Escape");
    await expect(shown).toHaveCount(0);
    await expect(open).toBeFocused();
    // Nothing was asked of the host by opening and closing it but a look, from the page and the sheet.
    const asked = await page.evaluate(
      () =>
        (
          window as unknown as { clawtrateFixture: { sent: { type: string }[] } }
        ).clawtrateFixture.sent.filter(
          (each) => each.type.startsWith("phoneTailscale") && each.type !== "phoneTailscaleLook",
        ).length,
    );
    expect(asked).toBe(0);
    expect(await sentOf(page, "phoneTailscaleLook")).toBe(2);
  });

  test("on This Mac, Tab reaches each Turn on by its own method", async ({ page }) => {
    const shown = await sheet(page, "off", "dark", "off");
    const wifi = shown.getByRole("button", { name: "Turn on, Wi-Fi", exact: true });
    const tailscale = shown.getByRole("button", { name: "Turn on, Tailscale", exact: true });
    await expect(wifi).toBeFocused();
    await expect(wifi).toHaveText("Turn on");
    await expect(tailscale).toHaveText("Turn on");
    await page.keyboard.press("Tab");
    await expect(shown.getByRole("button", { name: "About With Tailscale" })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(tailscale).toBeFocused();
    await hold(page);
    await page.keyboard.press("Enter");
    await expect(shown.getByRole("button", { name: "Turning on…, Tailscale" })).toBeFocused();
    await expect(wifi).toHaveAttribute("aria-disabled", "true");
    await release(page);
    await expect(shown.getByTestId("phone-leads")).toHaveText(leads(MAC_NAME));
  });

  test("a second press while Turning on… asks nothing more", async ({ page }) => {
    const shown = await sheet(page, "off", "dark");
    await hold(page);
    const turn = shown.getByRole("button", { name: "Turn on" });
    await turn.click();
    await expect(shown.getByRole("button", { name: "Turning on…" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    await shown.getByRole("button", { name: "Turning on…" }).click({ force: true });
    await release(page);
    await expect(shown.getByTestId("phone-leads")).toHaveText(leads(PC_NAME));
    expect(await sentOf(page, "phoneTailscaleCode")).toBe(1);
  });
});

for (const size of WIDTHS)
  test.describe(`#2112: overlapping phone requests at ${size.name}`, () => {
    test.use(contextFor(size));

    for (const [host, wifi] of [
      ["PC", undefined],
      ["Mac", "off"],
    ] as const)
      for (const press of ["Enter", "click"])
        test(`on This ${host}, ${press} cannot replace a pending Tailscale answer with a typed address`, async ({
          page,
        }) => {
          const shown = await sheet(page, "retry", "dark", wifi);
          await shown.getByRole("button", { name: "Have a secure address?" }).click();
          const field = shown.getByRole("textbox", {
            name: `A secure address for this ${host}, if you have one`,
          });
          await field.fill("https://desk.example.net");
          const make = shown.getByTestId("phone-address").getByRole("button");
          await expect(make).toBeEnabled();
          const row = shown.getByTestId("tailscale-row");
          await hold(page);
          await row.getByRole("button", { name: "Turn on" }).click();
          await expect(row.getByRole("button", { name: "Turning on…" })).toBeVisible();
          if (press === "Enter") await field.press("Enter");
          else await make.click({ force: true });
          expect(await sentOf(page, "phoneAddressCode")).toBe(0);
          await expect(make).toBeDisabled();
          await release(page);
          await expect(shown.getByTestId("tailscale-problem")).toHaveText(
            "Tailscale took too long to answer. Press Try again.",
          );
          await expect(row.getByRole("button", { name: "Try again" })).toBeEnabled();
          await expect(make).toBeEnabled();
          expect(await sentOf(page, "phoneAddressCode")).toBe(0);
          await field.press("Enter");
          await expect(shown.getByTestId("phone-leads")).toContainText("desk.example.net");
          expect(await sentOf(page, "phoneAddressCode")).toBe(1);
          expect(await sentOf(page, "phoneTailscaleCode")).toBe(1);
        });

    test("a reopened sheet can ask for a secure address while Tailscale answers the closed sheet", async ({
      page,
    }) => {
      const shown = await sheet(page, "off", "dark");
      await hold(page);
      await shown.getByRole("button", { name: "Turn on" }).click();
      await page.keyboard.press("Escape");
      await expect(shown).toHaveCount(0);
      await page.getByTestId("this-mac-phone").getByRole("button", { name: "Make a code" }).click();
      await shown.getByRole("button", { name: "Have a secure address?" }).click();
      const field = shown.getByRole("textbox");
      await field.fill("https://desk.example.net");
      await field.press("Enter");
      expect(await sentOf(page, "phoneAddressCode")).toBe(1);
      await release(page);
      await expect(page.getByTestId("tailscale-sharing")).toBeVisible();
      await expect(shown.getByTestId("phone-leads")).toContainText("desk.example.net");
      expect(await sentOf(page, "phoneTailscaleCode")).toBe(1);
      expect(await sentOf(page, "phoneAddressCode")).toBe(1);
    });

    for (const action of ["Try again", "Cancel", "switch target"])
      test(`on This PC, the shell says off before Turn off fails, then ${action}`, async ({
        page,
      }) => {
        const settings = await computer(page, "off-fails-once", "dark");
        const open = settings.getByRole("button", { name: "Turn off Tailscale…" });
        await open.click();
        const ask = page.getByTestId("tailscale-off");
        await hold(page);
        await ask.getByRole("button", { name: "Turn off", exact: true }).click();
        await showRoute(page, false);
        await expect(settings.getByTestId("this-mac-sharing")).toHaveCount(0);
        await expect(ask).toBeVisible();
        if (action === "switch target") {
          await moveTarget(page);
          await expect(ask).toHaveCount(0);
        }
        await release(page);
        if (action !== "switch target") {
          await expect(ask.getByRole("alert")).toHaveText(
            "Couldn't turn off Tailscale. It may still be on. Press Try again.",
          );
          await expect(ask.getByRole("button", { name: "Try again" })).toBeEnabled();
          await ask.getByRole("button", { name: action }).click();
        }
        await expect(ask).toHaveCount(0);
        await expect(settings.getByTestId("this-mac-phone")).toBeVisible();
        expect(await sentOf(page, "phoneTailscaleOff")).toBe(action === "Try again" ? 2 : 1);
        await showRoute(page, true);
        await open.click();
        await expect(ask.getByRole("alert")).toHaveCount(0);
        await expect(ask.getByRole("button", { name: "Turn off", exact: true })).toBeVisible();
      });
  });

for (const size of WIDTHS)
  test.describe(`#5138: Sharing and the sheet look at Tailscale as they open, at ${size.name}`, () => {
    test.use(contextFor(size));
    const CHECKING = "Checking whether Tailscale is on…";
    const SLOW = "Tailscale didn't answer in time, so Clawtrate can't tell whether it's on.";
    const SLOW_ON =
      "Tailscale didn't answer in time, so Clawtrate can't tell whether it's still on.";
    const FAILED = "Clawtrate couldn't reach Tailscale.";

    test("#5138: an address that appeared late shows as on once the page has opened", async ({
      page,
    }) => {
      const settings = await computer(page, "look-late", "dark");
      const card = settings.getByTestId("this-mac-sharing");
      await expect(card.getByText("Reachable with Tailscale")).toBeVisible();
      await expect(card.getByRole("button", { name: "Turn off Tailscale…" })).toBeVisible();
      expect(await sentOf(page, "phoneTailscaleLook")).toBe(1);
      // Only a look: nothing turned on or off.
      expect(await sentOf(page, "phoneTailscaleCode")).toBe(0);
      expect(await sentOf(page, "phoneTailscaleOff")).toBe(0);
    });

    test("#5138: while the look runs long, Sharing says it is checking, then that it took too long", async ({
      page,
    }) => {
      await page.clock.install();
      const settings = await computer(page, "look-slow", "dark");
      const row = settings.getByTestId("tailscale-look");
      await expect(row.getByText("With Tailscale", { exact: true })).toBeVisible();
      await expect(row.getByRole("status")).toHaveText(CHECKING);
      await expect(settings.getByRole("button", { name: "Turn off Tailscale…" })).toHaveCount(0);
      await picture(page, `this-pc-tailscale-look-checking-dark-${size.name}.png`);
      await page.clock.runFor(12_000);
      await expect(row.getByRole("status")).toHaveText(SLOW);
      await picture(page, `this-pc-tailscale-look-slow-dark-${size.name}.png`);
    });

    test("#5138: a look that fails says so on Sharing and on the sheet", async ({ page }) => {
      const settings = await computer(page, "look-fails", "dark");
      await expect(settings.getByTestId("tailscale-look").getByRole("status")).toHaveText(FAILED);
      await picture(page, `this-pc-tailscale-look-failed-dark-${size.name}.png`);
      await settings
        .getByTestId("this-mac-phone")
        .getByRole("button", { name: "Make a code" })
        .click();
      // The engine recorded that its look couldn't read Tailscale: the sheet opens on it, once.
      const shown = page.getByTestId("this-mac-phone-sheet");
      await expect(shown.getByTestId("tailscale-problem")).toHaveText(
        "Clawtrate couldn't reach Tailscale. Press Try again.",
      );
      await expect(shown.getByTestId("tailscale-look")).toHaveCount(0);
      await expect(shown.getByRole("button", { name: "Try again" })).toBeVisible();
      await picture(page, `this-pc-tailscale-sheet-look-failed-dark-${size.name}.png`);
    });

    test("#5138: the sheet says it is checking while its look runs long", async ({ page }) => {
      const shown = await sheet(page, "look-slow", "dark");
      await expect(shown.getByTestId("tailscale-look")).toHaveText(CHECKING);
      await expect(
        shown.getByText("Connects from anywhere when it uses Tailscale too."),
      ).toBeVisible();
      await picture(page, `this-pc-tailscale-sheet-look-checking-dark-${size.name}.png`);
    });

    test("#5138: a failed look's line goes from Sharing once Try again on the sheet turns Tailscale on", async ({
      page,
    }) => {
      const settings = await computer(page, "look-fails", "dark");
      await expect(settings.getByTestId("tailscale-look").getByRole("status")).toHaveText(FAILED);
      await settings
        .getByTestId("this-mac-phone")
        .getByRole("button", { name: "Make a code" })
        .click();
      const shown = page.getByTestId("this-mac-phone-sheet");
      await shown.getByRole("button", { name: "Try again" }).click();
      await expect(shown.getByTestId("phone-leads")).toHaveText(leads(PC_NAME));
      await page.keyboard.press("Escape");
      await expect(shown).toBeHidden();
      const card = settings.getByTestId("this-mac-sharing");
      await expect(card.getByText("Reachable with Tailscale")).toBeVisible();
      await expect(card.getByText("Devices on your Tailscale network.")).toBeVisible();
      await expect(card.getByText(FAILED)).toHaveCount(0);
      await expect(settings.getByTestId("tailscale-look")).toHaveCount(0);
    });

    test("#5138: where Tailscale was on, a look too slow says it can't tell whether it's still on", async ({
      page,
    }) => {
      await page.clock.install();
      const settings = await computer(page, "look-slow-on", "dark");
      const row = settings.getByTestId("tailscale-sharing");
      await expect(row.getByRole("status")).toHaveText(CHECKING);
      await expect(row.getByText("Reachable with Tailscale")).toBeVisible();
      await page.clock.runFor(12_000);
      await expect(row.getByRole("status")).toHaveText(SLOW_ON);
      await expect(row.getByText("With Tailscale", { exact: true })).toBeVisible();
      await expect(row.getByText("Reachable with Tailscale")).toHaveCount(0);
      await expect(row.getByRole("button", { name: "Turn off Tailscale…" })).toBeVisible();
      await picture(page, `this-pc-tailscale-look-slow-on-dark-${size.name}.png`);
    });

    for (const way of ["Make a code", "Your iPhone"] as const)
      test(`#5138: the sheet opened from ${way} on an old reason says it is checking, then shows what its look found`, async ({
        page,
      }) => {
        await openFixture(
          page,
          `scene=main&${OTTO_DISK}&access=admin&panel=closed&tailscale=look-found&paired=none`,
          "dark",
        );
        await page.keyboard.press("ControlOrMeta+,");
        const settings = settingsPage(page);
        await settings
          .getByRole("button", { name: /^Computers/ })
          .first()
          .click();
        // Every look's end waits for the test: the engine still holds its old reason.
        await hold(page);
        if (way === "Your iPhone")
          await settings.getByRole("button", { name: "Your iPhone", exact: true }).click();
        else {
          await settings.locator('[data-machine="here"] .mh-open').click();
          await settings
            .getByTestId("this-mac-phone")
            .getByRole("button", { name: "Make a code" })
            .click();
        }
        const shown = page.getByTestId("this-mac-phone-sheet");
        await expect(shown.getByTestId("tailscale-look")).toHaveText(CHECKING);
        await expect(shown.getByTestId("tailscale-problem")).toHaveCount(0);
        await expect(shown.getByRole("button", { name: "Try again" })).toHaveCount(0);
        await release(page);
        await expect(
          shown.getByText("It's on, so your devices can connect from anywhere with Tailscale."),
        ).toBeVisible();
        await expect(
          shown.getByTestId("tailscale-row").getByRole("button", { name: "Make a code" }),
        ).toBeVisible();
        await expect(shown.getByTestId("tailscale-problem")).toHaveCount(0);
        await expect(shown.getByTestId("tailscale-look")).toHaveCount(0);
        expect(await sentOf(page, "phoneTailscaleCode")).toBe(0);
      });
  });
