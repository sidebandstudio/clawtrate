// F-522: the address form, on a host with secure storage, shows the consent line directly
// above Connect for a secure address, with "What this means" (docs/design/setup-effortless.md §2),
// and a full pairing the gateway granted less says so and asks for nothing (§2, §8). In light
// and dark, at 1440 px and the phone; reached by keyboard and named for a screen reader.
import { test } from "@playwright/test";
import { COMPUTER } from "./computer-helpers.ts";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES, THEMES } from "./fixture.ts";

const CONSENT =
  "Full control lets Clawtrate change gateway settings, approve devices and, when the gateway allows it, open a terminal on the computer running OpenClaw.";

for (const size of SIZES.filter((each) => each.name === "1440" || each.phone)) {
  for (const theme of THEMES) {
    test.describe(`${size.name} ${theme}`, () => {
      test.use(contextFor(size, theme));

      test("F-522: the consent line, closed and open", async ({ page }) => {
        await openFixture(page, "scene=connect-full", theme);
        await expect(page.getByTestId("full-control-consent")).toBeVisible();
        await settle(page);
        await expect(page).toHaveScreenshot(`full-control-consent-${theme}-${size.name}.png`);
        await page.getByRole("button", { name: "What this means" }).click();
        await expect(page.locator(".consent-points")).toBeVisible();
        await settle(page);
        await expect(page).toHaveScreenshot(`full-control-what-${theme}-${size.name}.png`);
      });

      test("F-002: a first pairing at a secure address waits for one approval, of all six in plain words", async ({
        page,
      }) => {
        await openFixture(page, "scene=pairing-full", theme);
        const asks = page.getByRole("list", { name: "This device asks to" }).getByRole("listitem");
        await expect(asks).toHaveText([
          "Read bots, tasks and conversations",
          "Send messages and stop runs",
          "Decide what a bot asks to run",
          "Answer a bot's questions",
          "Change the gateway's settings and accounts, install plugins, and run commands on its computer",
          "Approve and remove other devices",
        ]);
        await settle(page);
        await expect(page).toHaveScreenshot(`pairing-full-${theme}-${size.name}.png`);
      });

      test("F-002: a plain ws:// address on another computer is warned about above Connect", async ({
        page,
      }) => {
        await openFixture(page, "scene=connect", theme);
        await page.getByPlaceholder("Gateway address").fill("ws://openclaw-box.lan:18789");
        await expect(page.getByTestId("plain-address-warning")).toBeVisible();
        // Another address than the saved one: what a new pairing asks for, in one grey line.
        await expect(page.getByTestId("asks-read").locator(":scope > p")).toHaveText(
          "A new pairing at this address asks for read access only.",
        );
        await expect(page.getByRole("button", { name: "Connect a gateway" })).toBeVisible();
        await settle(page);
        await expect(page).toHaveScreenshot(`connect-plain-ws-${theme}-${size.name}.png`);
      });

      test("F-002: a plain ws:// Tailscale address keeps the way to full control behind the i", async ({
        page,
      }) => {
        await openFixture(page, "scene=connect-full", theme);
        await page
          .getByPlaceholder("Gateway address")
          .fill("ws://openclaw-box.tail1234.ts.net:18789");
        await expect(page.getByTestId("asks-read")).toBeVisible();
        await expect(page.getByTestId("tailscale-way")).toBeHidden();
        await settle(page);
        await expect(page).toHaveScreenshot(`connect-plain-tailscale-${theme}-${size.name}.png`);
        await page.getByRole("button", { name: "About read access" }).click();
        await expect(page.getByTestId("tailscale-way")).toBeVisible();
        // Whether this device saved a pairing here is unknown: the rule is a new pairing's only.
        await expect(
          page.getByText(
            "For a new pairing over plain ws://, Clawtrate asks only for read access, because the connection isn't protected.",
            { exact: false },
          ),
        ).toBeVisible();
        await settle(page);
        await expect(page).toHaveScreenshot(
          `connect-plain-tailscale-open-${theme}-${size.name}.png`,
        );
      });

      test("F-002: the command behind the i is reached and copied by keyboard", async ({
        page,
      }) => {
        await openFixture(page, "scene=connect-full", theme);
        await page
          .getByPlaceholder("Gateway address")
          .fill("ws://openclaw-box.tail1234.ts.net:18789");
        const about = page.getByRole("button", { name: "About read access" });
        await about.focus();
        const way = page.getByTestId("tailscale-way");
        await expect(way).toBeVisible();
        await page.keyboard.press("Tab");
        const copy = way.getByRole("button", { name: "Copy command" });
        await expect(copy).toBeFocused();
        await page.keyboard.press("Enter");
        await expect(way).toBeVisible();
        // Escape puts the card away and gives focus back to its "i".
        await page.keyboard.press("Escape");
        await expect(way).toBeHidden();
        await expect(about).toBeFocused();
      });

      test("F-002: the card behind the i stays while the pointer copies from it, and until a press below it ends", async ({
        page,
      }) => {
        await openFixture(page, "scene=connect-full", theme);
        await page
          .getByPlaceholder("Gateway address")
          .fill("ws://openclaw-box.tail1234.ts.net:18789");
        await page.getByRole("button", { name: "About read access" }).hover();
        const way = page.getByTestId("tailscale-way");
        const copy = way.getByRole("button", { name: "Copy command" });
        await copy.click();
        // Focus in the card holds it once the pointer has gone.
        await page.mouse.move(0, 0);
        await page.waitForTimeout(500);
        await expect(way).toBeVisible();
        await expect(copy).toBeFocused();
        // A press on the button under the card: the card, and so the button, stay until it ends.
        const connect = page.getByRole("button", { name: "Connect a gateway" });
        const box = (await connect.boundingBox())!;
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await page.mouse.down();
        await page.waitForTimeout(500);
        await expect(way).toBeVisible();
        expect((await connect.boundingBox())!.y).toBe(box.y);
        await page.mouse.up();
        await expect(way).toBeHidden();
      });

      test("F-002: Tab out of the card behind the i puts it away", async ({ page }) => {
        await openFixture(page, "scene=connect-full", theme);
        await page
          .getByPlaceholder("Gateway address")
          .fill("ws://openclaw-box.tail1234.ts.net:18789");
        await page.getByRole("button", { name: "About read access" }).focus();
        const way = page.getByTestId("tailscale-way");
        await page.keyboard.press("Tab");
        await expect(way.getByRole("button", { name: "Copy command" })).toBeFocused();
        await page.keyboard.press("Tab");
        await expect(way).toBeHidden();
      });

      for (const [scene, way] of [
        ["access-plain", false],
        ["access-plain-tailscale", true],
      ] as const)
        test(`F-002: the read-only bar says what Clawtrate asks for at a ws:// address (${scene})`, async ({
          page,
        }) => {
          await openFixture(page, `scene=${scene}&${OTTO_DISK}`, theme);
          const bar = page.getByTestId("access-bar");
          await expect(bar.getByTestId("asks-read").locator(":scope > p")).toHaveText(
            "Clawtrate asks this gateway for read access only.",
          );
          await expect(bar.getByTestId("tailscale-way")).toHaveCount(way ? 1 : 0);
          if (way) {
            await bar.getByRole("button", { name: "About read access" }).click();
            await expect(bar.getByTestId("tailscale-way")).toBeVisible();
          }
          await settle(page);
          await expect(page).toHaveScreenshot(`${scene}-${theme}-${size.name}.png`);
        });
    });
  }
}

test("F-522: the consent line sits directly above Connect, and only for a secure address", async ({
  page,
}) => {
  await openFixture(page, "scene=connect-full", "dark");
  const consent = page.getByTestId("full-control-consent");
  await expect(consent.locator(".consent-line")).toHaveText(`${CONSENT} What this means`);
  // Nothing between it and the button.
  const next = await consent.evaluate((el) => el.nextElementSibling?.className);
  expect(next).toBe("actions");
  const address = page.getByPlaceholder("Gateway address");
  for (const url of ["ws://gateway.example", "wss://127.0.0.1:18789", "wss://localhost"]) {
    await address.fill(url);
    await expect(consent).toHaveCount(0);
  }
  await address.fill("wss://gateway.example.net");
  await expect(page.getByTestId("full-control-consent")).toBeVisible();
});

test("F-522: What this means opens and closes from the keyboard, and says whether it is open", async ({
  page,
}) => {
  await openFixture(page, "scene=connect-full", "dark");
  const more = page.getByRole("button", { name: "What this means" });
  const points = page.locator(".consent-points");
  await expect(more).toHaveAttribute("aria-expanded", "false");
  await expect(points).toBeHidden();
  await expect(more).toHaveAttribute("aria-controls", (await points.getAttribute("id"))!);
  // From the token field, the next stop is the link, then Connect.
  await page.getByPlaceholder("Gateway token, for pairing").focus();
  await page.keyboard.press("Tab");
  await expect(more).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(more).toHaveAttribute("aria-expanded", "true");
  await expect(points.getByRole("listitem")).toHaveCount(5);
  await expect(points).toContainText(
    "If this device is lost, remove it from another admin connection.",
  );
  await page.keyboard.press("Space");
  await expect(more).toHaveAttribute("aria-expanded", "false");
  await expect(points).toBeHidden();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Connect a gateway" })).toBeFocused();
});

test("F-522: a full pairing granted read, write, approvals and questions is offered admin and device access nowhere", async ({
  page,
}) => {
  await openFixture(
    page,
    `scene=access-narrowed&${OTTO_DISK}&access=write&panel=open&tab=settings`,
    "dark",
  );
  // Bot settings' admin bar says so and asks for nothing.
  const admin = page.getByTestId("admin-bar");
  await expect(admin).toContainText("OpenClaw granted less than full control.");
  await expect(admin.getByRole("button", { name: /Request/ })).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+,");
  const settings = page.getByRole("dialog", { name: "Settings" });
  // Nor do Accounts' admin bar and Machines' device bar.
  await settings.getByRole("button", { name: "Accounts", exact: true }).click();
  await expect(settings.getByTestId("admin-bar")).toContainText(
    "OpenClaw granted less than full control.",
  );
  await expect(settings.getByRole("button", { name: /Request/ })).toHaveCount(0);
  await settings.getByRole("button", { name: "Computer", exact: true }).click();
  await expect(settings.getByRole("heading", { name: "Computer", level: 3 })).toBeVisible();
  await expect(settings.getByTestId("device-bar")).toHaveText(
    "OpenClaw granted less than full control.",
  );
  await expect(settings.getByRole("button", { name: /Request/ })).toHaveCount(0);
});

// Each place a read-only connection is offered "Request access", opened as a full pairing (`full=1`).
const ASKS: Array<[string, string, string]> = [
  ["an approval card", "scene=approval-readonly", "approval-card"],
  ["a question card", "scene=question-readonly", "question-card"],
  ["the transcript's waiting note", `scene=read-wait&${OTTO_DISK}&panel=closed`, "read-only-wait"],
  ["the Computer tab", `${COMPUTER}&computer=watching&access=read`, "computer-readonly"],
];
for (const [where, query, testId] of ASKS) {
  test(`F-522: a full pairing the gateway granted less is offered no request for more in ${where}`, async ({
    page,
  }) => {
    await openFixture(page, `${query}&full=1`, "light");
    await expect(page.getByTestId(testId)).toBeVisible();
    await expect(page.getByRole("button", { name: "Request access" })).toHaveCount(0);
  });
}
