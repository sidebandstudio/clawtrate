// Settings › OpenClaw › All OpenClaw settings (#1485): a number typed while the settings are read
// again. The fixture answers the read at once; the page holds that answer until the test lets it
// through, with the values another device left, so it lands while the number is being typed.
// Every value is made up.
import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, SIZES } from "./fixture.ts";

const ADMIN = `scene=main&${OTTO_DISK}&access=admin&version=2026.11.12`;
const FIELD = "all-media-maxSizeMb-control";
const SET = "all-media-maxSizeMb-set";

type HeldRead = { heldRead?: (values: Record<string, number>) => void };

/** Settings, on OpenClaw, on its All OpenClaw settings tab. */
async function allSettings(page: Page) {
  await page.keyboard.press("ControlOrMeta+,");
  const settings = page.getByRole("dialog", { name: "Settings" });
  await settings.getByRole("button", { name: "Gateway", exact: true }).click();
  await settings.getByRole("button", { name: "OpenClaw settings", exact: true }).click();
  await expect(page.getByTestId("all-setting").first()).toBeVisible();
}

/**
 * The part's next read of the settings, held in the page: the fixture is asked at once, and its
 * answer reaches the part only when `letGo` is called, with each named setting at the value given.
 */
async function holdNextRead(page: Page) {
  await page.evaluate(() => {
    type Answer = { rows: Array<{ path: string; value?: unknown }> };
    const fixture = (
      window as unknown as {
        clawtrateFixture: { invoke(command: { type: string }): Promise<unknown> };
      }
    ).clawtrateFixture;
    const invoke = fixture.invoke;
    fixture.invoke = (command) => {
      if (command.type !== "searchGatewaySettings") return invoke(command);
      fixture.invoke = invoke;
      const answer = invoke(command) as Promise<Answer>;
      return new Promise((resolve, reject) => {
        (window as HeldRead).heldRead = (values) =>
          void answer.then(
            (found) =>
              resolve({
                ...found,
                rows: found.rows.map((row) =>
                  row.path in values ? { ...row, value: values[row.path] } : row,
                ),
              }),
            reject,
          );
      });
    };
  });
  return {
    asked: () => expect.poll(() => page.evaluate(() => "heldRead" in window)).toBe(true),
    letGo: (values: Record<string, number>) =>
      page.evaluate((each) => (window as HeldRead).heldRead!(each), values),
  };
}

/** A press on a choice, which reads the settings again once it is answered. */
async function chooseMinimal(page: Page) {
  await page.getByTestId("all-discovery-mdns-mode-control").click();
  await page.getByRole("menuitemradio", { name: "minimal" }).click();
}

/** What the part has sent to change a setting. */
const sentChanges = (page: Page) =>
  page.evaluate(() =>
    (
      window as unknown as { clawtrateFixture: { sent: Array<Record<string, unknown>> } }
    ).clawtrateFixture.sent.filter((each) => each.type === "changeGatewaySetting"),
  );

const MDNS = expect.objectContaining({ path: "discovery.mdns.mode", value: "minimal" });

for (const size of SIZES.filter((each) => each.name === "1440" || each.phone)) {
  test.describe(`${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("F-623: a number typed while the settings are read again goes when the read shows another number: the field shows it, Enter sends nothing, and a number typed over it is sent over it", async ({
      page,
    }) => {
      await openFixture(page, ADMIN);
      await allSettings(page);
      const field = page.getByTestId(FIELD);
      const read = await holdNextRead(page);
      await chooseMinimal(page);
      await read.asked();
      await field.fill("40");
      await expect(page.getByTestId(SET)).toBeVisible();
      // Another device set the number to 30 and the port to 18791 before this read.
      await read.letGo({ "media.maxSizeMb": 30, "gateway.port": 18791 });
      await expect(page.getByTestId("all-gateway-port-value")).toHaveText("18791");
      await field.press("Enter");
      expect(await sentChanges(page)).toEqual([MDNS]);
      await expect(field).toHaveValue("30");
      await expect(field).toBeFocused();
      await expect(page.getByTestId(SET)).toHaveCount(0);
      // A number typed now is typed over 30, and sent so.
      await field.fill("45");
      await page.getByTestId(SET).click();
      expect(await sentChanges(page)).toEqual([
        MDNS,
        expect.objectContaining({
          path: "media.maxSizeMb",
          value: 45,
          shown: { value: 30, set: true },
        }),
      ]);
      await expect(field).toHaveValue("45");
    });

    test("F-623: a search that lands while a number is typed, showing another number, lets the typed number go", async ({
      page,
    }) => {
      await openFixture(page, ADMIN);
      await allSettings(page);
      const field = page.getByTestId(FIELD);
      const read = await holdNextRead(page);
      await page.getByRole("searchbox", { name: "Search OpenClaw's settings" }).fill("media");
      await read.asked();
      await field.fill("40");
      await expect(page.getByTestId(SET)).toBeVisible();
      await read.letGo({ "media.maxSizeMb": 30 });
      await expect(page.getByTestId("all-setting")).toHaveCount(1);
      await field.press("Enter");
      expect(await sentChanges(page)).toEqual([]);
      await expect(field).toHaveValue("30");
      await expect(page.getByTestId(SET)).toHaveCount(0);
    });

    test("F-623: a read that shows the same number keeps what is typed, and Set sends it over that number", async ({
      page,
    }) => {
      await openFixture(page, ADMIN);
      await allSettings(page);
      const field = page.getByTestId(FIELD);
      const read = await holdNextRead(page);
      await chooseMinimal(page);
      await read.asked();
      await field.fill("40");
      // Only the port changed on another device.
      await read.letGo({ "gateway.port": 18791 });
      await expect(page.getByTestId("all-gateway-port-value")).toHaveText("18791");
      await expect(field).toHaveValue("40");
      await expect(field).toBeFocused();
      await page.getByTestId(SET).click();
      expect(await sentChanges(page)).toEqual([
        MDNS,
        expect.objectContaining({
          path: "media.maxSizeMb",
          value: 40,
          shown: { value: 25, set: true },
        }),
      ]);
    });
  });
}
