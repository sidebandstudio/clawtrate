// F-508: a pasted setup code on the desktop (docs/design/setup.md §13), on the fixture with a
// plainly made-up code. In dark, at 1440 px and the phone: the field with each line the host can
// give, a code marked for full access and one whose address has
// a port included, the connect under way, nothing answering with Try again, a code this computer
// sent to another address, and a code the gateway refused. Then what a person meets: Connect waits
// for a code the host can use, Back and Escape return to the question, a refusal offers another
// code, Try again sends the same code, Another computer offers no code, and what
// was pasted is kept in no page storage. The pairing that waits for approval is the pairing
// screen's own picture; the first screen with its link is `setup.visual.spec.ts`'s.
import { test, type Page } from "@playwright/test";
import { contextFor, expect, hold, openFixture, release, settle, SIZES } from "./fixture.ts";

const PASTED = "made-up-code-for-pictures-only";

type Sent = Array<Record<string, unknown>>;
const sent = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { clawtrateFixture: { sent: Sent } }).clawtrateFixture.sent
      .filter((each) => String(each.type).endsWith("Code"))
      .map(({ type }) => type),
  );

async function pasteScreen(page: Page, code: string) {
  await openFixture(page, `setup=first&code=${code}`, "dark");
  await page.getByRole("button", { name: "Have a setup code?" }).click();
  await expect(page.getByRole("heading", { name: "Use a setup code" })).toBeFocused();
  await page.getByLabel("Setup code").fill(PASTED);
}

const LINES: Record<string, RegExp> = {
  ready: /^Connects to gateway\.example, over an encrypted connection\. Expires at .+\.$/,
  cleartext: /^That address can't be used safely\./,
  expired: /^This code has expired\./,
  invalid: /^That isn't a setup code Clawtrate can use\.$/,
  "full-access":
    /^This code gives full access, which Clawtrate doesn't take\. Ask for a limited code\.$/,
  port: /^Connects to gateway\.example:8443, over an encrypted connection\. Expires at .+\.$/,
};

for (const size of SIZES.filter((each) => each.name === "1440" || each.phone)) {
  test.describe(`${size.name} dark`, () => {
    test.use(contextFor(size, "dark"));

    for (const [code, line] of Object.entries(LINES)) {
      test(`F-508: the field, with what the host found (${code})`, async ({ page }) => {
        await pasteScreen(page, code);
        await expect(page.getByTestId("setup-code-line")).toHaveText(line);
        await settle(page);
        await expect(page).toHaveScreenshot(`setup-code-${code}-dark-${size.name}.png`);
      });
    }

    test("F-508: connecting with the code", async ({ page }) => {
      await pasteScreen(page, "ready");
      await expect(page.getByTestId("setup-code-line")).toHaveText(LINES.ready!);
      await hold(page);
      await page.getByRole("button", { name: "Connect" }).click();
      await expect(
        page.getByRole("heading", { name: "Connecting to gateway.example" }),
      ).toBeVisible();
      await settle(page);
      await expect(page).toHaveScreenshot(`setup-code-connecting-dark-${size.name}.png`);
      await release(page);
    });

    test("F-508: nothing answered, and the same code can be tried again", async ({ page }) => {
      await pasteScreen(page, "unreachable");
      await expect(page.getByTestId("setup-code-line")).toHaveText(LINES.ready!);
      await page.getByRole("button", { name: "Connect" }).click();
      await expect(page.getByTestId("setup-code-failure")).toHaveText(
        "Nothing answered at gateway.example. You can try this code again.",
      );
      await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
      await settle(page);
      await expect(page).toHaveScreenshot(`setup-code-unreachable-dark-${size.name}.png`);
    });

    test("F-508: a code this computer sent to another address", async ({ page }) => {
      await pasteScreen(page, "other-address");
      await expect(page.getByTestId("setup-code-line")).toHaveText(LINES.ready!);
      await page.getByRole("button", { name: "Connect" }).click();
      await expect(page.getByTestId("setup-code-failure")).toHaveText(
        "This code was already sent to another address from this computer. Ask for a fresh one.",
      );
      await expect(page.getByRole("button", { name: "Try again" })).toHaveCount(0);
      await settle(page);
      await expect(page).toHaveScreenshot(`setup-code-other-address-dark-${size.name}.png`);
    });

    test("F-508: a code the gateway refused", async ({ page }) => {
      await pasteScreen(page, "refused");
      await expect(page.getByTestId("setup-code-line")).toHaveText(LINES.ready!);
      await page.getByRole("button", { name: "Connect" }).click();
      await expect(page.getByTestId("setup-code-failure")).toHaveText(
        "This code didn't work. Ask for a fresh one.",
      );
      await settle(page);
      await expect(page).toHaveScreenshot(`setup-code-refused-dark-${size.name}.png`);
    });
  });
}

test.describe("what a person meets", () => {
  test.use(contextFor(SIZES[0]!, "dark"));

  test("F-508: Connect waits for a code the host can use; nothing is sent before", async ({
    page,
  }) => {
    await pasteScreen(page, "invalid");
    await expect(page.getByTestId("setup-code-line")).toHaveText(LINES.invalid!);
    const connect = page.getByRole("button", { name: "Connect" });
    await expect(connect).toHaveAttribute("aria-disabled", "true");
    // Pressed anyway: an unavailable Connect sends nothing.
    await connect.click({ force: true });
    await page.getByLabel("Setup code").press("Enter");
    expect((await sent(page)).filter((type) => type === "setupConnectCode")).toEqual([]);
    const stored = await page.evaluate(() =>
      JSON.stringify([{ ...localStorage }, { ...sessionStorage }, document.cookie]),
    );
    // Compared as a boolean, so a failure never prints what was pasted.
    expect(stored.includes(PASTED)).toBe(false);
  });

  test("F-508: Escape and Back return to the question", async ({ page }) => {
    await pasteScreen(page, "ready");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("heading", { name: "Where does OpenClaw run?" })).toBeVisible();
    await page.getByRole("button", { name: "Have a setup code?" }).click();
    await page.getByRole("button", { name: "Back" }).click();
    await expect(page.getByRole("heading", { name: "Where does OpenClaw run?" })).toBeVisible();
  });

  test("F-508: after a refusal, Use another code returns to an empty field", async ({ page }) => {
    await pasteScreen(page, "refused");
    await expect(page.getByTestId("setup-code-line")).toHaveText(LINES.ready!);
    await page.getByRole("button", { name: "Connect" }).click();
    await page.getByRole("button", { name: "Use another code" }).click();
    await expect(page.getByRole("heading", { name: "Use a setup code" })).toBeFocused();
    await expect(page.getByLabel("Setup code")).toHaveValue("");
    expect(await sent(page)).toEqual(
      expect.arrayContaining(["setupReadCode", "setupConnectCode", "setupCancelCode"]),
    );
  });

  test("F-508: after nothing answered, Try again sends the same code and connects", async ({
    page,
  }) => {
    await pasteScreen(page, "unreachable");
    await expect(page.getByTestId("setup-code-line")).toHaveText(LINES.ready!);
    await page.getByRole("button", { name: "Connect" }).click();
    await page.getByRole("button", { name: "Try again" }).click();
    await expect(page.getByTestId("setup")).toHaveCount(0, { timeout: 10_000 });
    expect((await sent(page)).filter((type) => type === "setupConnectCode")).toHaveLength(2);
  });

  test("F-508: Another computer offers no setup code", async ({ page }) => {
    await openFixture(page, "setup=first", "dark");
    await page.getByRole("button", { name: /Another computer/ }).click();
    await expect(page.getByRole("button", { name: "Use Advanced" })).toBeVisible();
    await expect(page.getByRole("button", { name: /setup code/ })).toHaveCount(0);
  });

  test("F-508: a code that connects opens the app", async ({ page }) => {
    await pasteScreen(page, "ready");
    await expect(page.getByTestId("setup-code-line")).toHaveText(LINES.ready!);
    await page.getByRole("button", { name: "Connect" }).click();
    await expect(page.getByTestId("setup")).toHaveCount(0, { timeout: 10_000 });
  });
});
