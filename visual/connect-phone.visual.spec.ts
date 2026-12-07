// F-506: Connect a phone in Settings › Gateway (docs/design/setup.md §12), on the fixture with a
// made-up code. Each new state in dark, at 1440 px and the phone: what the phone will ask for, the
// code shown with what holding it gives anyone, the devices asking, the loopback screen, an
// address Clawtrate's phone refuses, each failure and the code taken off after an approval; the
// code in light too, where its square is drawn differently; a code taken off after an approval
// elsewhere, and an answer that disagrees with its own code. Then what a person meets: the host is
// asked once, No leaves nothing, the code leaves the screen when it expires, is used, a phone is
// approved here or its use can't be read, Remove it, focus, and the code is kept nowhere in the
// page's storage.
import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, settle, SIZES, type Theme } from "./fixture.ts";

const CODE = "made-up-code-for-pictures-only";

type Sent = Array<Record<string, unknown>>;
const sent = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { clawtrateFixture: { sent: Sent } }).clawtrateFixture.sent
      .filter((each) => each.type === "makePhoneCode" || each.type === "removePhoneCodeDevice")
      .map(({ type, deviceId }) => ({ type, ...(deviceId ? { deviceId } : {}) })),
  );

const phoneDialog = (page: Page) => page.getByRole("dialog", { name: "Connect a phone" });

async function openPhone(page: Page, phone: string, theme: Theme) {
  await openFixture(page, `scene=phone-code&phone=${phone}`, theme);
  await page.keyboard.press("ControlOrMeta+,");
  const settings = page.getByRole("dialog", { name: "Settings" });
  await settings.getByRole("button", { name: "Gateway", exact: true }).click();
  // The Gateway's Phone card: its one button, Show code.
  await settings.getByRole("button", { name: "Show code" }).click();
  const dialog = phoneDialog(page);
  await expect(dialog.getByRole("heading", { name: "Connect a phone" })).toBeFocused();
  return dialog;
}

const make = (dialog: ReturnType<typeof phoneDialog>) =>
  dialog.getByRole("button", { name: /^Make a (new )?code$/ }).click();

for (const size of SIZES.filter((each) => each.name === "1440" || each.phone)) {
  test.describe(`${size.name} dark`, () => {
    test.use(contextFor(size, "dark"));

    test("F-506: before a code is made, what the phone will ask for", async ({ page }) => {
      const dialog = await openPhone(page, "made", "dark");
      await expect(dialog.getByText("The phone will ask to")).toBeVisible();
      await settle(page);
      await expect(page).toHaveScreenshot(`phone-offer-dark-${size.name}.png`);
    });

    test("F-506: the code, with when it expires, where it leads and what holding it means", async ({
      page,
    }) => {
      const dialog = await openPhone(page, "made", "dark");
      await make(dialog);
      await expect(dialog.getByText(CODE)).toBeVisible();
      await settle(page);
      await expect(page).toHaveScreenshot(`phone-code-dark-${size.name}.png`);
    });

    test("F-506: the phone asks while the code is shown, and a device asking for more", async ({
      page,
    }) => {
      const dialog = await openPhone(page, "asking", "dark");
      await make(dialog);
      await expect(dialog.getByRole("heading", { name: "Devices asking" })).toBeVisible();
      await settle(page);
      await expect(page).toHaveScreenshot(`phone-asking-dark-${size.name}.png`);
    });

    test("F-506: a gateway that listens only on its own computer", async ({ page }) => {
      const dialog = await openPhone(page, "loopback", "dark");
      await make(dialog);
      await expect(dialog.getByTestId("phone-loopback")).toBeVisible();
      await settle(page);
      await expect(page).toHaveScreenshot(`phone-loopback-dark-${size.name}.png`);
      // The command and the --profile line, behind the "i".
      await dialog.getByRole("button", { name: "About Tailscale Serve" }).click();
      await expect(dialog.getByRole("button", { name: "Copy command" })).toBeVisible();
      await settle(page);
      await expect(page).toHaveScreenshot(`phone-loopback-open-dark-${size.name}.png`);
    });

    test("F-506: the gateway refused to make a code", async ({ page }) => {
      const dialog = await openPhone(page, "refused", "dark");
      await make(dialog);
      await expect(dialog.getByTestId("phone-error")).toBeVisible();
      await settle(page);
      await expect(page).toHaveScreenshot(`phone-refused-dark-${size.name}.png`);
    });

    test("F-506: a code that let a device in by itself", async ({ page }) => {
      const dialog = await openPhone(page, "used", "dark");
      await make(dialog);
      await expect(dialog.getByTestId("phone-used")).toBeVisible({ timeout: 15_000 });
      await settle(page);
      await expect(page).toHaveScreenshot(`phone-used-dark-${size.name}.png`);
    });

    test("F-506: no code for an address Clawtrate's phone refuses", async ({ page }) => {
      const dialog = await openPhone(page, "unusable", "dark");
      await make(dialog);
      await expect(dialog.getByTestId("phone-unusable")).toBeVisible();
      await settle(page);
      await expect(page).toHaveScreenshot(`phone-unusable-dark-${size.name}.png`);
    });

    test("F-506: the code taken off once the phone is approved here", async ({ page }) => {
      const dialog = await openPhone(page, "asking", "dark");
      await make(dialog);
      await dialog.getByRole("button", { name: /Pat's iPhone/ }).click();
      const sheet = page.getByRole("dialog", { name: "A device is asking to use this gateway" });
      await sheet.getByRole("button", { name: "Code K 7 Q F, 2 M X A", exact: true }).click();
      await expect(dialog.getByTestId("phone-approved")).toBeVisible();
      await settle(page);
      await expect(page).toHaveScreenshot(`phone-approved-dark-${size.name}.png`);
    });

    test("F-506: the code taken off once a device is approved elsewhere", async ({ page }) => {
      const dialog = await openPhone(page, "elsewhere", "dark");
      await make(dialog);
      await expect(dialog.getByTestId("phone-approved-elsewhere")).toBeVisible();
      await expect(dialog.getByLabel("QR code of the setup code")).toHaveCount(0);
      await settle(page);
      await expect(page).toHaveScreenshot(`phone-approved-elsewhere-dark-${size.name}.png`);
    });

    test("F-506: no code when the gateway's answer disagrees with its own code", async ({
      page,
    }) => {
      const dialog = await openPhone(page, "mismatch", "dark");
      await make(dialog);
      await expect(dialog.getByTestId("phone-mismatch")).toBeVisible();
      await settle(page);
      await expect(page).toHaveScreenshot(`phone-mismatch-dark-${size.name}.png`);
    });

    test("F-506: a code that expired", async ({ page }) => {
      const dialog = await openPhone(page, "expiring", "dark");
      await make(dialog);
      await expect(dialog.getByTestId("phone-expired")).toBeVisible({ timeout: 15_000 });
      await settle(page);
      await expect(page).toHaveScreenshot(`phone-expired-dark-${size.name}.png`);
    });
  });

  test.describe(`${size.name} light`, () => {
    test.use(contextFor(size, "light"));

    test("F-506: the code in light, dark squares on a light ground", async ({ page }) => {
      const dialog = await openPhone(page, "made", "light");
      await make(dialog);
      await expect(dialog.getByText(CODE)).toBeVisible();
      await settle(page);
      await expect(page).toHaveScreenshot(`phone-code-light-${size.name}.png`);
    });
  });
}

test.describe("what a person meets", () => {
  test.use(contextFor(SIZES[0]!, "dark"));

  test("F-506: the host is asked once per press; No leaves the offer with no code", async ({
    page,
  }) => {
    const dialog = await openPhone(page, "cancelled", "dark");
    await make(dialog);
    await expect(dialog.getByRole("button", { name: "Make a code" })).toBeVisible();
    await expect(dialog.getByLabel("QR code of the setup code")).toHaveCount(0);
    expect(await sent(page)).toEqual([{ type: "makePhoneCode" }]);
  });

  test("F-506: the code is on screen only while it is open, and kept in no page storage", async ({
    page,
  }) => {
    const dialog = await openPhone(page, "made", "dark");
    await make(dialog);
    await expect(dialog.getByLabel("QR code of the setup code")).toBeVisible();
    await expect(dialog.getByText(CODE)).toBeVisible();
    // Copy puts nothing on the clipboard by itself; the code is in no storage of the page.
    const stored = await page.evaluate(() =>
      JSON.stringify([{ ...localStorage }, { ...sessionStorage }, document.cookie]),
    );
    expect(stored).not.toContain(CODE);
    await dialog.getByRole("button", { name: "Done" }).click();
    await expect(phoneDialog(page)).toHaveCount(0);
    // Focus returns to the button that opened it; opening again starts with no code.
    const button = page.getByRole("button", { name: "Show code" });
    await expect(button).toBeFocused();
    await button.click();
    await expect(phoneDialog(page).getByText(CODE)).toHaveCount(0);
    await expect(phoneDialog(page).getByRole("button", { name: "Make a code" })).toBeVisible();
  });

  test("F-506: an expired code leaves the screen, and Make a new code asks again", async ({
    page,
  }) => {
    const dialog = await openPhone(page, "expiring", "dark");
    await make(dialog);
    await expect(dialog.getByText(CODE)).toBeVisible();
    await expect(dialog.getByText("This code has expired.")).toBeVisible({ timeout: 15_000 });
    await expect(dialog.getByText(CODE)).toHaveCount(0);
    await expect(dialog.getByRole("heading", { name: "Connect a phone" })).toBeFocused();
    await make(dialog);
    await expect(dialog.getByText(CODE)).toBeVisible();
    expect(await sent(page)).toEqual([{ type: "makePhoneCode" }, { type: "makePhoneCode" }]);
  });

  test("F-506: a code that let a device in leaves the screen, names it, and Remove it removes that device", async ({
    page,
  }) => {
    const dialog = await openPhone(page, "used", "dark");
    await make(dialog);
    await expect(
      dialog.getByText("This code let in Spare tablet (reported) without your approval."),
    ).toBeVisible({ timeout: 15_000 });
    await expect(dialog.getByText(CODE)).toHaveCount(0);
    await dialog.getByRole("button", { name: "Remove it" }).click();
    await expect(dialog.getByText("Removed. That device can no longer connect.")).toBeVisible();
    expect(await sent(page)).toEqual([
      { type: "makePhoneCode" },
      { type: "removePhoneCodeDevice", deviceId: "fixture-let-in" },
    ]);
  });

  test("F-506: a code whose use can't be read leaves the screen, saying so", async ({ page }) => {
    const dialog = await openPhone(page, "unreadable", "dark");
    await make(dialog);
    await expect(dialog.getByText(CODE)).toBeVisible();
    await expect(
      dialog.getByText(
        "Clawtrate can no longer tell whether this code was used, so it isn't shown any more.",
      ),
    ).toBeVisible({ timeout: 20_000 });
    await expect(dialog.getByText(CODE)).toHaveCount(0);
    await expect(dialog.getByLabel("QR code of the setup code")).toHaveCount(0);
  });

  test("F-506: the phone's request opens the approve sheet with its codes; one asking for more has no button", async ({
    page,
  }) => {
    const dialog = await openPhone(page, "asking", "dark");
    await make(dialog);
    await expect(
      dialog.getByText("Work laptop (reported). Asks for more than this code allows"),
    ).toBeVisible();
    await expect(dialog.getByRole("button", { name: /Work laptop/ })).toHaveCount(0);
    await dialog.getByRole("button", { name: /Pat's iPhone/ }).click();
    const sheet = page.getByRole("dialog", { name: "A device is asking to use this gateway" });
    await expect(sheet.getByText("Pat's iPhone (reported)")).toBeVisible();
    await expect(sheet.getByRole("button", { name: /^Code / })).toHaveCount(4);
    await page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);
    await expect(dialog.getByText(CODE)).toBeVisible();
    // Approved here by its code: the code leaves the screen, which offers another.
    await dialog.getByRole("button", { name: /Pat's iPhone/ }).click();
    await sheet.getByRole("button", { name: "Code K 7 Q F, 2 M X A", exact: true }).click();
    await expect(dialog.getByText("The phone is connected.")).toBeVisible();
    await expect(dialog.getByText(CODE)).toHaveCount(0);
    await expect(dialog.getByLabel("QR code of the setup code")).toHaveCount(0);
    await expect(dialog.getByRole("button", { name: "Make a new code" })).toBeVisible();
  });
});
