// Files of one name and one size in the message box (#6484): each says which of them it is, on
// screen and on its Remove, and the one that is kept is the one Send carries.
import { test, type Page } from "@playwright/test";
import { solidPng } from "../packages/core/test/sent-attachments-rows.ts";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES, THEMES } from "./fixture.ts";
import { onEngine, type Fixture } from "./link-chips-helpers.ts";

type Added = { name: string; type: string; bytes: number[]; changed: string };
const text = (name: string, words: string, changed = "2026-11-14T09:14:00-05:00"): Added => ({
  ...{ name, type: "text/plain", changed },
  bytes: [...Buffer.from(words)],
});
const picture = (colour: [number, number, number], changed: string): Added => ({
  ...{ name: "gate.png", type: "image/png", changed },
  bytes: [...solidPng(48, 48, colour)],
});
const EAST = text("map.txt", "East gate open.");
const WEST = text("map.txt", "West gate shut.", "2026-11-15T16:02:00-05:00");
const RED = picture([200, 60, 50], "2026-11-14T09:20:00-05:00");
const BLUE = picture([50, 90, 200], "2026-11-15T16:05:00-05:00");

/** Adds the files as the file window does, each with the time it was last changed. */
const attach = (page: Page, files: Added[]) =>
  page.evaluate((files) => {
    const carried = new DataTransfer();
    for (const { name, type, bytes, changed } of files)
      carried.items.add(
        new File([new Uint8Array(bytes)], name, { type, lastModified: Date.parse(changed) }),
      );
    const input = document.querySelector<HTMLInputElement>('.composer input[type="file"]')!;
    input.files = carried.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }, files);
const open = async (page: Page, theme: "light" | "dark") => {
  await openFixture(page, `scene=composer&${OTTO_DISK}&panel=closed`, theme);
  await onEngine(page);
  // What the host was handed, by the id it gave it.
  await page.evaluate(() => {
    const w = window as unknown as {
      clawtrateFixture: {
        attach(file: { data: ArrayBuffer }): Promise<{ id: string }>;
      };
      handed: Record<string, number[]>;
    };
    w.handed = {};
    const attach = w.clawtrateFixture.attach.bind(w.clawtrateFixture);
    w.clawtrateFixture.attach = async (file) => {
      const info = await attach(file);
      w.handed[info.id] = [...new Uint8Array(file.data)];
      return info;
    };
  });
};
const chips = (page: Page) => page.locator(".composer .attachments .chip");
const held = (page: Page) =>
  expect(page.locator(".composer .attachments .chip[aria-busy=true]")).toHaveCount(0);
const remove = (page: Page, name: string) =>
  page.locator(".composer").getByRole("button", { name: `Remove ${name}`, exact: true });
/** The files of the last message sent, as the host was handed them. */
const sentBytes = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as {
      clawtrateFixture: Fixture;
      handed: Record<string, number[]>;
    };
    const sent = w.clawtrateFixture.sent.filter((each) => each.type === "sendMessage");
    return sent.at(-1)!.attachmentIds.map((id) => w.handed[id]);
  });

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  for (const theme of THEMES) {
    test.describe(`files of one name at ${size.name}, ${theme}`, () => {
      test.use(contextFor(size, theme));

      test("#6484: Send keeps equal-size copies in order with exact sizes after removing the middle copy", async ({
        page,
      }) => {
        await open(page, theme);
        const name = "trail-map-for-the-west-ridge-and-all-the-lakes-around-the-old-camp.txt";
        const first = text(name, "West");
        const last = text(name, "East");
        await attach(page, [first, text(name, "Skip"), text("one.txt", "x"), last]);
        await held(page);
        await remove(page, `${name}, 2 of 3`).click();
        await page.getByTestId("send").click();
        const rows = page.getByTestId("outgoing").getByTestId("sent-file");
        await expect(rows).toHaveText([`${name}1 of 2 · 4 B`, "one.txt1 B", `${name}2 of 2 · 4 B`]);
        expect(await sentBytes(page)).toEqual([first.bytes, [120], last.bytes]);
        for (const row of await rows.all()) {
          expect(await row.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
        }
      });

      test("#6484: two files of one name and size say which is which, small ones their exact bytes, and Send carries the one that stays", async ({
        page,
      }) => {
        await open(page, theme);
        await attach(page, [
          EAST,
          WEST,
          text("empty.txt", ""),
          text("edge.txt", "x".repeat(1023)),
          text("full.txt", "x".repeat(1024)),
        ]);
        await held(page);
        const others = ["empty.txt0 B", "edge.txt1023 B", "full.txt1 KB"];
        await expect(chips(page)).toHaveText([
          "map.txt1 of 2 · Changed Nov 14, 9:14 AM15 B",
          "map.txt2 of 2 · Changed Nov 15, 4:02 PM15 B",
          ...others,
        ]);
        // Whole, also where the box is narrow.
        const box = (await page.locator(".composer .attachments").boundingBox())!;
        for (const part of await page.locator(".composer .attachments .chip > *").all()) {
          const at = (await part.boundingBox())!;
          expect(at.x).toBeGreaterThanOrEqual(box.x);
          expect(at.x + at.width).toBeLessThanOrEqual(box.x + box.width);
        }
        await settle(page);
        await expect(page).toHaveScreenshot(`same-name-files-${theme}-${size.name}.png`);

        // By keyboard: from the first one's Remove to the second's, and back to the words.
        await remove(page, "map.txt, 1 of 2 · Changed Nov 14, 9:14 AM").focus();
        await page.keyboard.press("Tab");
        await expect(remove(page, "map.txt, 2 of 2 · Changed Nov 15, 4:02 PM")).toBeFocused();
        await page.keyboard.press("Enter");
        await expect(chips(page)).toHaveText(["map.txt15 B", ...others]);
        await expect(page.getByTestId("composer-input")).toBeFocused();
        await expect(page.getByText("Removed map.txt, 2 of 2", { exact: true })).toHaveCount(1);
        await expect(remove(page, "map.txt")).toHaveCount(1);

        await page.getByTestId("send").click();
        await expect(chips(page)).toHaveCount(0);
        await expect(page.getByTestId("outgoing").getByTestId("sent-file")).toHaveText([
          "map.txt15 B",
          ...others,
        ]);
        expect((await sentBytes(page))[0]).toEqual(EAST.bytes);
        expect((await sentBytes(page)).map((bytes) => bytes!.length)).toEqual([15, 0, 1023, 1024]);
      });

      test("#6484: two pictures of one name say which is which on the tile, its larger view and its Remove", async ({
        page,
      }) => {
        await open(page, theme);
        await attach(page, [RED, BLUE]);
        await held(page);
        const tiles = page.locator(".composer .attachments .chip[data-preview]");
        await expect(tiles).toHaveCount(2);
        await expect(tiles.getByTestId("chip-preview")).toHaveCount(2);
        await expect(tiles.locator(".chip-place")).toHaveText(["1 of 2", "2 of 2"]);
        for (const tile of await tiles.all()) {
          const [at, place] = [await tile.boundingBox(), tile.locator(".chip-place")];
          expect(at).toMatchObject({ width: 56, height: 56 });
          const on = (await place.boundingBox())!;
          expect(on.x + on.width).toBeLessThanOrEqual(at!.x + 56);
          expect(on.height).toBeLessThanOrEqual(20);
        }
        await settle(page);
        await expect(page).toHaveScreenshot(`same-name-pictures-${theme}-${size.name}.png`);

        // A press on its place is one on the picture.
        const at = (await tiles.nth(1).locator(".chip-place").boundingBox())!;
        await page.mouse.click(at.x + at.width / 2, at.y + at.height / 2);
        await expect(
          page.getByRole("dialog", { name: "Your picture: gate.png, 2 of 2" }),
        ).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(
          page.getByRole("button", { name: "Open gate.png, 2 of 2 larger", exact: true }),
        ).toBeFocused();

        await remove(page, "gate.png, 1 of 2 · Changed Nov 14, 9:20 AM").focus();
        await page.keyboard.press("Space");
        await expect(tiles).toHaveCount(1);
        await expect(tiles.locator(".chip-place")).toHaveCount(0);
        await expect(remove(page, "gate.png")).toHaveCount(1);
        await page.getByTestId("send").click();
        await expect(chips(page)).toHaveCount(0);
        expect(await sentBytes(page)).toEqual([BLUE.bytes]);
      });
    });
  }
}

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone"))
  test.describe(`long and refused files of one name at ${size.name}`, () => {
    test.use(contextFor(size));

    test("#6484: a long name gives way before what tells it apart, and a refused twin still says why", async ({
      page,
    }) => {
      await open(page, "dark");
      await page.evaluate(() => {
        const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
        const sendLimits = { imageBytes: 4096, fileBytes: 4096, payloadBytes: 1 << 20, files: 20 };
        clawtrateFixture.setState((state) => ({
          ...state,
          connection: { ...state.connection, sendLimits },
        }));
      });
      const long = "Trail map for the whole northern ridge, checked twice before the last walk.txt";
      await attach(page, [
        { ...EAST, name: long },
        { ...WEST, name: long },
        text("beds.txt", "x".repeat(5000)),
        text("beds.txt", "Beans", "2026-11-15T16:02:00-05:00"),
      ]);
      await held(page);
      await expect(chips(page)).toHaveText([
        /1 of 2.*15 B$/,
        /2 of 2.*15 B$/,
        /1 of 2.*5 KB\. Files can be up to 4 KB\.$/,
        /2 of 2.*5 B$/,
      ]);
      const box = (await page.locator(".composer .attachments").boundingBox())!;
      for (const chip of await chips(page).all()) {
        const [at, last] = [(await chip.boundingBox())!, chip.locator(".chip-remove")];
        const end = (await last.boundingBox())!;
        expect(at.x + at.width).toBeLessThanOrEqual(box.x + box.width);
        // Remove ends the chip: nothing is empty behind it, and nothing sticks out.
        expect(Math.abs(at.x + at.width - 4 - (end.x + end.width))).toBeLessThanOrEqual(1);
      }
      for (const at of [0, 1, 3]) {
        const exact = chips(page).nth(at).locator("span").last();
        expect((await exact.boundingBox())!.height, "a size stands on one line").toBeLessThan(24);
        const name = chips(page).nth(at).locator("b");
        expect((await name.boundingBox())!.width).toBeGreaterThan(40);
      }
      await expect(page.getByTestId("send")).toBeDisabled();
    });
  });
