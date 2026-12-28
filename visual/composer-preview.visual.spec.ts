// An attached picture's thumbnail tile in the composer (parity F-074, #1242), in the fixture
// mode: which files get one, that it is the picture's middle made on this device, that its name
// and size are read rather than printed, Remove on its corner, a row of tiles and chips, that one
// that can't be drawn stays today's chip, that its memory is let go when the tile is removed, its
// message sent or the conversation left, that what is sent is unchanged, and that the thumbnail
// opens the attached picture in the conversation's viewer (#1369).
import { crc32, inflateSync } from "node:zlib";
import { test, type Locator, type Page } from "@playwright/test";
import { bigPicture } from "../packages/core/test/big-picture-fixture.ts";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES, THEMES } from "./fixture.ts";
import type { Fixture } from "./link-chips-helpers.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;

/** A PNG of `width` by `height`, each pixel's colour from `paint`; made here, of nothing real. */
function png(
  width: number,
  height: number,
  encoded: string,
  paint: (x: number, y: number) => number[],
): Buffer {
  const rows = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    const start = y * (width * 3 + 1);
    for (let x = 0; x < width; x++) rows.set(paint(x, y), start + 1 + x * 3);
  }
  // Different zlib versions can compress the same pixels to different sizes.
  // Keep the compressed bytes fixed and check every pixel against the drawing.
  const data = Buffer.from(encoded, "base64");
  if (!inflateSync(data).equals(rows)) throw new Error("The PNG does not match its drawing");
  const chunk = (type: string, data: Buffer) => {
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    out.write(type, 4, "latin1");
    data.copy(out, 8);
    out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header),
    chunk("IDAT", data),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const SKY = [126, 178, 221];
const SEA = [31, 86, 128];
const SUN = [246, 196, 83];
/** Sky over sea, with a sun right of the middle. */
const harbour = png(
  240,
  160,
  `
eJzt0lGNbAUURNFygigS5HTQhAZsYINvJPB4U3TdOb2SJWB/7Lz++AvOyLwAigzNKYbmFENziqE5xdCcYmhOMTSn
GJpTDM0phuYUQ3OKoTnF0JxiaE4xNKcYmlMMzSmG5hRDc4qhOcXQnGJoTjE0pxiaUwzNKYb+Tv7+89cfN6+dMPQ3
8J8+/vCzDf1cX/z4M8829EPVb/6Qpw39OP/Tyh+ytaGf5Q03337a0E/xtpVvb23oR5jcfPJpQ+8Nb773tKHH5jcf
e9rQS/OP7z1t6KX5xIamZn7wyacNvTF/9+rTht6Yj2toaubXHn7a0O82//X204Z+t/mshqZpPquhqZmfev5pQ7/V
fFND0zTf1NDUzB/9hKcN/T7zQQ1N03xQQ9M0H9TQNM0HNTRN80ENTdN8UEPTNB/U0DTNBzU0TfNBDU3TfFBD0zQf
1NA0zQc1NE3zQQ1N03xQQ1M2f/T2zS9Dv9l8U0PTNN/U0JTNTz1888vQ7zef1dA0zWc1NGXzX6/e/DL0yvzakze/
DL0yH9fQlM3fvXfzy9Bb84OP3fwy9NZ8YkNTNv/40s0vQz+Bm4sM/QhubjH0U7i5wtDPYuUvMvTjuPkrDP1QVv45
hn4uN/8EQ38DPv5xhv5OfPyvDM0phuYUQ3OKoTnF0JxiaE4xNKcYmlMMzSmG5pT88tvvcEbmBVCUeQEUZV4ARZkX
QFHmBVCUeQEUZV4ARZkXQFHmBVCUeQEUZV4ARZkXQFHmBVCUeQEUZV4ARZkXQFHmBVCUeQEUZV4ARZkXQFHmBVCU
eQEUZV4ARZkXQFHmBVCUeQEUZV4ARZkXQFHmBVCUeQEUZV4ARZkXQFHmBVCUeQEUZV4ARZkXQFHmBVCUeQEUZV4A
RZkXQFHmBVCUeQEUZV4ARZkXQFHmBVCUeQEUZV4ARZkXQFHmBVCUeQEUZV4ARZkXQFHmBVCUeQEUZV4ARZkXQFHm
BVCUeQEUZV4ARZkXQFHmBVCUeQEUZV4ARf8Ae98MLw==
`,
  (x, y) => ((x - 150) ** 2 + (y - 56) ** 2 < 900 ? SUN : y < 96 ? SKY : SEA),
);
/** Green and cream stripes. */
const sketch = png(
  160,
  160,
  `
eJzt0TENwDAAA8HgK4bCKbTg6F4W5ZAhw+ck7yfrx/Xcy/veuTzuHnecdvg0V+C4K3DcFTjuChx3BY67AsddgeOu
wHFX4LgrcNwVOO4KHHcFjrsCx12B467AcVfguCtw3BU47gocdwWOuwLHXYHjrsBxV+C4K3DcFTjuChx3BY67Asdd
geOuwHFX4LgrcNwVOO4KHHcFjrsCx12B467AcVfguCtw3BU47gocdwWOuwLHXYHjrsBxV+C4K3DcFTjuChx3BY67
AsddgeOuwHFX4LgrcNwVOO4KHHcFjrsCx12B467AcVfguCtw3BU47gocdwWOuwLHXYHjrsBxV+C4K3DcFTjuChx3
BY67AsddgeOuwHFX4LgrcNwVOO4KHHcFjrsCx12B467AcVfguCtw3BU47gocdwWOuwLHXYHjrsBxV+C4K3DcFTju
Chx3BY67AsddgeOuwHFX4LgrcNwVOO4KHHcFjrsCx12B467AcVfguCtw3BU47gocdwWOuwLHXYHjrsBxV+C4K3Dc
FTjuChx3BY67AsddgeOuwHFX4LgrcNwVOO4KHHcFjrsCx12B467AcVfguCtw3BU47gocdwWOuwLHXYHjrsBxV+C4
K3DcFTjuChx3BY67AsddgeOuwHFX4LgrcNwVOO4KHHcFjrsCx90fAzdk2A==
`,
  (x) => (Math.floor(x / 20) % 2 ? [233, 222, 196] : [74, 132, 92]),
);
/** Red on the left, green in the middle square, blue on the right: only green is its middle. */
const bands = png(
  160,
  80,
  `
eJzt0QEJACEUQDHj/BD250IY5mIIz8EabJ2ZK+bbb9nniiVYsGDBggULFpwmOE5wnOA4wXGC4wTHCY4THCc4TnCc
4DjBcYLjBMcJjhMcJzhOcJzgOMFxguMExwmOExwnOE5wnOA4wXGC4wTHCY4THCc4TnCc4DjBcYLjBMcJjhMcJzhO
cJzgOMFxguMExwmOExwnOE5wnOA4wXGC4wTHCY4THCc4TnCc4DjBcYLjBMcJjhMcJzhOcJzgOMFxguMExwmOExwn
OE5w3KXgHwOGlXY=
`,
  (x) => (x < 40 ? [220, 40, 40] : x < 120 ? [40, 200, 60] : [40, 60, 220]),
);

type FileSpec = { name: string; mimeType: string; buffer: Buffer };
const HARBOUR: FileSpec = { name: "harbour.png", mimeType: "image/png", buffer: harbour };
const SKETCH: FileSpec = { name: "sketch.png", mimeType: "image/png", buffer: sketch };
const BANDS: FileSpec = { name: "bands.png", mimeType: "image/png", buffer: bands };
const NOTES: FileSpec = { name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("notes") };
/** 5.5 MiB, 2400 × 800: over what the host hands a viewer whole, under the 6 MB image limit. */
const BANNER: FileSpec = {
  name: "banner.png",
  mimeType: "image/png",
  buffer: Buffer.from(bigPicture("small")),
};
const PLAN: FileSpec = {
  name: "plan.pdf",
  mimeType: "application/pdf",
  buffer: Buffer.alloc(240 * 1024, 37),
};

const open = (page: Page, theme: "light" | "dark" = "dark") =>
  openFixture(page, `scene=composer&${OTTO_DISK}&panel=closed`, theme);
const attach = (page: Page, files: FileSpec[]) =>
  page.locator('.composer input[type="file"]').setInputFiles(files);
const chips = (page: Page) => page.locator(".attachments .chip");
const chip = (page: Page, name: string) => chips(page).filter({ hasText: name });
const tiles = (page: Page) => page.locator(".attachments .chip[data-preview]");
const box = async (locator: Locator) => (await locator.boundingBox())!;
/** The thumbnail's colour at a point, in its own pixels. */
const colourAt = (preview: Locator, x: number, y: number) =>
  preview.evaluate(
    (img: HTMLImageElement, [x, y]) => {
      const canvas = document.createElement("canvas");
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const context = canvas.getContext("2d")!;
      context.drawImage(img, 0, 0);
      return [...context.getImageData(x!, y!, 1, 1).data].slice(0, 3);
    },
    [x, y],
  );
/** Within a lossy encoding's reach of `expected`. */
const near = (actual: number[], expected: number[]) =>
  expect(
    actual.every((value, at) => Math.abs(value - expected[at]!) <= 16),
    `${actual} is near ${expected}`,
  ).toBe(true);

type Bitmaps = { asked: number; made: number; closed: number; running: number; most: number };
/**
 * Every decode the page asks for, each bitmap it makes and closes, from before the app starts; `holdDecodes` keeps the
 * next decodes waiting until `openDecodes`, so a chip can go while its preview is being made.
 */
async function watchBitmaps(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as {
      bitmaps: Bitmaps;
      held: Promise<void> | null;
      holdDecodes: () => void;
      openDecodes: () => void;
    };
    w.bitmaps = { asked: 0, made: 0, closed: 0, running: 0, most: 0 };
    w.held = null;
    const make = window.createImageBitmap.bind(window) as (
      ...args: unknown[]
    ) => Promise<ImageBitmap>;
    window.createImageBitmap = (async (...args: unknown[]) => {
      w.bitmaps.asked++;
      w.bitmaps.most = Math.max(w.bitmaps.most, ++w.bitmaps.running);
      try {
        if (w.held) await w.held;
        const bitmap = await make(...args);
        w.bitmaps.made++;
        return bitmap;
      } finally {
        w.bitmaps.running--;
      }
    }) as typeof createImageBitmap;
    const close = ImageBitmap.prototype.close;
    ImageBitmap.prototype.close = function (this: ImageBitmap) {
      w.bitmaps.closed++;
      close.call(this);
    };
    w.holdDecodes = () => {
      w.held = new Promise((resolve) => {
        w.openDecodes = () => {
          w.held = null;
          resolve();
        };
      });
    };
  });
}
const bitmaps = (page: Page) =>
  page.evaluate(() => (window as unknown as { bitmaps: Bitmaps }).bitmaps);
const holdDecodes = (page: Page) =>
  page.evaluate(() => (window as unknown as { holdDecodes: () => void }).holdDecodes());
const openDecodes = (page: Page) =>
  page.evaluate(() => (window as unknown as { openDecodes: () => void }).openDecodes());
/** Every bitmap decoded is closed, and at least `least` were. */
const allClosed = async (page: Page, least: number) => {
  await expect.poll(async () => (await bitmaps(page)).closed).toBeGreaterThanOrEqual(least);
  const { made, closed } = await bitmaps(page);
  expect(closed).toBe(made);
};

/** Sends are held until `refuseSend`, which refuses the one held. */
const holdSends = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as {
      clawtrateFixture: { invoke: (command: unknown) => Promise<unknown> };
      refuse: () => void;
    };
    const invoke = w.clawtrateFixture.invoke.bind(w.clawtrateFixture);
    w.clawtrateFixture.invoke = (command) =>
      (command as { type: string }).type === "sendMessage"
        ? new Promise((_, reject) => (w.refuse = () => reject(new Error("Not now."))))
        : invoke(command);
  });
const refuseSend = (page: Page) =>
  page.evaluate(() => (window as unknown as { refuse: () => void }).refuse());
const send = async (page: Page) => {
  await expect(page.locator(".attachments .chip[aria-busy=true]")).toHaveCount(0);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(chips(page)).toHaveCount(0);
};

test.describe("an attached picture's thumbnail", () => {
  test.use(contextFor(WIDE));

  test("F-074: a picture is a 56 px tile of its own middle, made on this device at twice that size before the host has it; its name and size are read and shown on hover, not printed", async ({
    page,
  }) => {
    await watchBitmaps(page);
    await open(page);
    // The host takes the file only when the check says so: the thumbnail can't come from it.
    await page.evaluate(() => {
      const w = window as unknown as {
        clawtrateFixture: { attach: (file: unknown) => Promise<unknown> };
        letHostTake: () => void;
      };
      const attachToHost = w.clawtrateFixture.attach.bind(w.clawtrateFixture);
      w.clawtrateFixture.attach = (file) =>
        new Promise<void>((resolve) => (w.letHostTake = resolve)).then(() => attachToHost(file));
    });
    await attach(page, [HARBOUR]);
    const shown = chip(page, "harbour.png");
    await expect(shown).toHaveAttribute("aria-busy", "true");
    await expect(shown).toHaveAttribute("data-preview", "");
    const preview = shown.getByTestId("chip-preview");
    await expect(preview).toBeVisible();
    expect(await box(shown)).toMatchObject({ width: 56, height: 56 });
    expect(await box(preview)).toMatchObject({ width: 56, height: 56 });
    // One small picture drawn here, at twice the tile's size.
    expect(await preview.getAttribute("src")).toMatch(/^data:image\/webp;base64,/);
    expect(
      await preview.evaluate((img: HTMLImageElement) => [img.naturalWidth, img.naturalHeight]),
    ).toEqual([112, 112]);
    near(await colourAt(preview, 6, 6), SKY);
    near(await colourAt(preview, 6, 106), SEA);
    // The middle square of 240 by 160 starts 40 px in: the sun's centre lands at (77, 39).
    near(await colourAt(preview, 77, 39), SUN);
    // The whole decode and its square are closed once drawn.
    await allClosed(page, 2);
    // Nothing printed on it: no icon, name or size; they are its words for a screen reader.
    await expect(shown.locator(":scope > svg.icon")).toHaveCount(0);
    await expect(shown.locator("b")).toHaveCount(0);
    await expect(preview).toHaveAttribute("alt", "");
    await expect(preview).toHaveAttribute("title", "harbour.png, 814 B");
    // Exactly the chip's words as before, once, after the thumbnail's own button (#1369).
    expect(await shown.ariaSnapshot()).toBe(
      '- listitem:\n  - button "Open harbour.png larger"\n  - text: harbour.png 814 B\n  - button "Remove harbour.png"',
    );
    await page.evaluate(() => (window as unknown as { letHostTake: () => void }).letHostTake());
    await expect(shown).not.toHaveAttribute("aria-busy", "true");
    await expect(preview).toBeVisible();
  });

  test("#3358: a picture over 5 MB is a tile made from the copy the conversation draws, never decoded whole on the page, and opens that copy larger", async ({
    page,
  }) => {
    await watchBitmaps(page);
    await open(page);
    await attach(page, [BANNER]);
    const shown = chip(page, "banner.png");
    await expect(shown).toHaveAttribute("data-preview", "");
    const preview = shown.getByTestId("chip-preview");
    await expect(preview).toBeVisible();
    expect(
      await preview.evaluate((img: HTMLImageElement) => [img.naturalWidth, img.naturalHeight]),
    ).toEqual([112, 112]);
    // The page decodes only the 2048 copy the worker made, and its middle: never the file whole.
    await allClosed(page, 2);
    expect((await bitmaps(page)).asked).toBe(2);
    await opener(page, "banner.png").click();
    const opened = viewer(page).getByRole("img");
    await expect
      .poll(() => opened.evaluate((img: HTMLImageElement) => (img.complete ? img.naturalWidth : 0)))
      .toBe(2048);
    await page.keyboard.press("Escape");
    await expect(viewer(page)).toHaveCount(0);
  });

  test("F-074: a tile is the picture's middle, cropped, never squeezed", async ({ page }) => {
    await open(page);
    await attach(page, [BANDS]);
    const preview = chip(page, "bands.png").getByTestId("chip-preview");
    await expect(preview).toBeVisible();
    for (const [x, y] of [
      [2, 2],
      [109, 2],
      [2, 109],
      [109, 109],
      [56, 56],
    ] as const)
      near(await colourAt(preview, x, y), [40, 200, 60]);
  });

  test("F-074: Remove sits on the tile's top corner with its label, keeps the keyboard order and shows its focus ring", async ({
    page,
  }) => {
    await open(page);
    await attach(page, [HARBOUR, NOTES]);
    const tile = chip(page, "harbour.png");
    await expect(tile.getByTestId("chip-preview")).toBeVisible();
    const remove = tile.getByRole("button", { name: "Remove harbour.png" });
    const [at, button] = [await box(tile), await box(remove)];
    expect(button.x + button.width).toBeCloseTo(at.x + at.width - 4, 0);
    expect(button.y).toBeCloseTo(at.y + 4, 0);
    // In order: the tile's Remove, the chip's, then Attach files, as before.
    await page.getByTestId("composer-input").focus();
    await page.keyboard.press("Shift+Tab");
    await expect(page.getByRole("button", { name: "Attach files" })).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(page.getByRole("button", { name: "Remove notes.txt" })).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(remove).toBeFocused();
    expect(await remove.evaluate((button) => getComputedStyle(button).outlineStyle)).toBe("solid");
    await page.keyboard.press("Enter");
    await expect(chips(page)).toHaveText([/notes\.txt/]);
  });

  test("F-074: a row of a tile and a chip: the chip sits on the tile's middle, and the row is a tile tall only while a picture is there", async ({
    page,
  }) => {
    await open(page);
    const row = page.locator(".attachments .chips");
    await attach(page, [NOTES]);
    expect((await box(row)).height).toBe(28);
    await attach(page, [HARBOUR]);
    await expect(chip(page, "harbour.png").getByTestId("chip-preview")).toBeVisible();
    expect((await box(row)).height).toBe(56);
    const [file, picture] = [
      await box(chip(page, "notes.txt")),
      await box(chip(page, "harbour.png")),
    ];
    expect(file.height).toBe(28);
    expect(file.y + file.height / 2).toBe(picture.y + picture.height / 2);
    await chip(page, "harbour.png").getByRole("button", { name: "Remove harbour.png" }).click();
    expect((await box(row)).height).toBe(28);
  });

  test("F-074: a file that isn't a picture the conversation draws, or one over its 32 MB, keeps today's chip and is never decoded", async ({
    page,
  }) => {
    await watchBitmaps(page);
    await open(page);
    await attach(page, [
      NOTES,
      { name: "drawing.svg", mimeType: "image/svg+xml", buffer: Buffer.from("<svg/>") },
      // Over the most the conversation draws, from a reduced copy or whole.
      { name: "huge.png", mimeType: "image/png", buffer: Buffer.alloc(33_554_433) },
    ]);
    await expect(chips(page)).toHaveCount(3);
    await settle(page);
    for (const name of ["notes.txt", "drawing.svg", "huge.png"]) {
      await expect(chip(page, name)).not.toHaveAttribute("data-preview");
      await expect(chip(page, name).locator(":scope > svg.icon")).toBeVisible();
      await expect(chip(page, name).locator("b")).toHaveText(name);
    }
    await expect(tiles(page)).toHaveCount(0);
    expect(await bitmaps(page)).toMatchObject({ asked: 0, made: 0, closed: 0 });
  });

  test("F-074: a picture that fails to decode is today's chip, with no error", async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await watchBitmaps(page);
    await open(page);
    await attach(page, [
      HARBOUR,
      { name: "broken.png", mimeType: "image/png", buffer: Buffer.from("not a picture at all") },
    ]);
    await expect(chip(page, "harbour.png").getByTestId("chip-preview")).toBeVisible();
    const broken = chip(page, "broken.png");
    await expect(broken).not.toHaveAttribute("data-preview");
    await expect(broken.locator(":scope > svg.icon")).toBeVisible();
    await expect(broken.locator("b")).toHaveText("broken.png");
    await expect(broken.locator("span")).toHaveText("20 B");
    await expect(broken).not.toHaveAttribute("data-tone", "danger");
    expect((await box(broken)).height).toBe(28);
    await expect(page.locator(".composer-shelf [role=alert]")).toHaveCount(0);
    // Its decode was asked for and failed, with nothing left over and nothing thrown.
    await allClosed(page, 2);
    expect((await bitmaps(page)).asked).toBe(3);
    expect(errors).toEqual([]);
  });

  test("F-074: a picture the host couldn't take is today's chip, which says why", async ({
    page,
  }) => {
    await open(page);
    await page.evaluate(() => {
      const fixture = (
        window as unknown as { clawtrateFixture: { attach: (file: unknown) => Promise<unknown> } }
      ).clawtrateFixture;
      fixture.attach = () => Promise.reject(new Error("No room for this file."));
    });
    await attach(page, [HARBOUR]);
    const refused = chip(page, "harbour.png");
    await expect(refused).toHaveAttribute("data-tone", "danger");
    await expect(refused).not.toHaveAttribute("data-preview");
    await expect(refused.locator("span")).toHaveText("No room for this file.");
  });

  test("F-074: a file the host takes while another file's settle renders is handed over once", async ({
    page,
  }) => {
    await open(page);
    await page.evaluate(() => {
      const w = window as unknown as {
        clawtrateFixture: { attach: (file: { name: string }) => Promise<unknown> };
        read: string[];
        handed: string[];
        releasePlan: () => void;
      };
      w.read = [];
      w.handed = [];
      // Each hand-over starts with the composer reading the file, in the same pass that decides it.
      const read = Blob.prototype.arrayBuffer;
      Blob.prototype.arrayBuffer = function (this: Blob) {
        if (this instanceof File) w.read.push(this.name);
        return read.call(this);
      };
      // The host holds the first two files it is handed until each is let go.
      const fixture = w.clawtrateFixture;
      const attachToHost = fixture.attach.bind(fixture);
      const held = new Map<string, () => void>();
      fixture.attach = (file) => {
        w.handed.push(file.name);
        if (w.handed.length > 2) return attachToHost(file);
        return new Promise<void>((resolve) => held.set(file.name, resolve)).then(() =>
          attachToHost(file),
        );
      };
      // The host takes notes.txt the moment plan.pdf's settle is drawn, before the composer's
      // next pass over its files.
      w.releasePlan = () => {
        const plan = [...document.querySelectorAll(".attachments .chip")].find((each) =>
          each.textContent?.includes("plan.pdf"),
        )!;
        new MutationObserver((_, observer) => {
          if (plan.hasAttribute("aria-busy")) return;
          observer.disconnect();
          held.get("notes.txt")!();
        }).observe(plan, { attributes: true });
        held.get("plan.pdf")!();
      };
    });
    const handed = () =>
      page.evaluate(() => (window as unknown as { handed: string[] }).handed.toSorted());
    await attach(page, [PLAN, NOTES]);
    await expect.poll(handed).toEqual(["notes.txt", "plan.pdf"]);
    await page.evaluate(() => (window as unknown as { releasePlan: () => void }).releasePlan());
    await expect(page.locator(".attachments .chip[aria-busy=true]")).toHaveCount(0);
    // A second hand-over would have read its file by now; each file was read, and handed, once.
    expect(
      await page.evaluate(() => (window as unknown as { read: string[] }).read.toSorted()),
    ).toEqual(["notes.txt", "plan.pdf"]);
    expect(await handed()).toEqual(["notes.txt", "plan.pdf"]);
  });

  test("F-074: pictures added together are drawn one at a time, in order; one removed while it waits is never decoded", async ({
    page,
  }) => {
    await watchBitmaps(page);
    await open(page);
    await holdDecodes(page);
    const pictures = ["first", "second", "third"].map((name) => ({
      ...SKETCH,
      name: `${name}.png`,
    }));
    await attach(page, pictures);
    await expect(tiles(page).getByTestId("chip-drawing")).toHaveCount(3);
    // Only the first is being decoded; the others wait their turn.
    expect((await bitmaps(page)).asked).toBe(1);
    await chip(page, "second.png").getByRole("button", { name: "Remove second.png" }).click();
    await openDecodes(page);
    await expect(tiles(page).getByTestId("chip-preview")).toHaveCount(2);
    await expect(tiles(page)).toHaveText([/first\.png/, /third\.png/]);
    await allClosed(page, 4);
    // Two pictures, two bitmaps each, never more than one decode running.
    expect(await bitmaps(page)).toMatchObject({ asked: 4, most: 1 });
  });

  test("F-074: pictures sent before they are drawn, and refused, come back as tiles that are drawn, each from the picture kept for it", async ({
    page,
  }) => {
    await watchBitmaps(page);
    await open(page);
    await holdSends(page);
    await holdDecodes(page);
    await attach(page, [HARBOUR, SKETCH]);
    await send(page);
    await refuseSend(page);
    await expect(tiles(page)).toHaveCount(2);
    // The host already holds both files; the second, still to be drawn, is drawn all the same.
    await openDecodes(page);
    await expect(tiles(page).getByTestId("chip-preview")).toHaveCount(2);
    await allClosed(page, 4);
  });

  test("F-074: a picture whose thumbnail finishes while its send is out, and the send is refused, comes back as its tile with its picture", async ({
    page,
  }) => {
    await watchBitmaps(page);
    await open(page);
    await holdSends(page);
    await holdDecodes(page);
    await attach(page, [HARBOUR]);
    await send(page);
    // Drawn while the send is out, with no tile to go to.
    await openDecodes(page);
    await expect.poll(async () => (await bitmaps(page)).closed).toBe(2);
    await refuseSend(page);
    const back = chip(page, "harbour.png");
    await expect(back).toHaveAttribute("data-preview", "");
    await expect(back.getByTestId("chip-preview")).toBeVisible();
    await allClosed(page, 4);
  });

  test("F-074: two pictures, the first removed while it is decoding: the second is drawn", async ({
    page,
  }) => {
    await watchBitmaps(page);
    await open(page);
    await holdDecodes(page);
    await attach(page, [HARBOUR, SKETCH]);
    await expect(tiles(page).getByTestId("chip-drawing")).toHaveCount(2);
    await chip(page, "harbour.png").getByRole("button", { name: "Remove harbour.png" }).click();
    await openDecodes(page);
    await expect(chip(page, "sketch.png").getByTestId("chip-preview")).toBeVisible();
    await expect(chips(page)).toHaveCount(1);
    await allClosed(page, 4);
  });

  test("F-074: removing a picture's tile lets its thumbnail go, drawn or still being made", async ({
    page,
  }) => {
    await watchBitmaps(page);
    await open(page);
    await attach(page, [HARBOUR]);
    await expect(chip(page, "harbour.png").getByTestId("chip-preview")).toBeVisible();
    await holdDecodes(page);
    await attach(page, [SKETCH]);
    // While it is made, its tile holds the place.
    await expect(chip(page, "sketch.png").getByTestId("chip-drawing")).toBeVisible();
    expect(await box(chip(page, "sketch.png"))).toMatchObject({ width: 56, height: 56 });
    await chip(page, "harbour.png").getByRole("button", { name: "Remove harbour.png" }).click();
    await chip(page, "sketch.png").getByRole("button", { name: "Remove sketch.png" }).click();
    await expect(chips(page)).toHaveCount(0);
    await openDecodes(page);
    // Its bitmaps are closed as they come, and nothing is kept for a tile that is gone.
    await allClosed(page, 4);
    await attach(page, [NOTES]);
    await expect(chips(page)).toHaveText([/notes\.txt/]);
    await expect(tiles(page)).toHaveCount(0);
  });

  test("F-074: sending lets the thumbnails go, and the message is sent as before: each file's bytes, name and type, in order", async ({
    page,
  }) => {
    await watchBitmaps(page);
    await open(page);
    await page.evaluate(() => {
      const w = window as unknown as {
        clawtrateFixture: {
          attach: (file: { name: string; type: string; data: ArrayBuffer }) => Promise<unknown>;
          invoke: (command: unknown) => Promise<unknown>;
        };
        handed: Array<{ name: string; type: string; bytes: number[]; id: string }>;
        sends: unknown[];
      };
      w.handed = [];
      w.sends = [];
      const fixture = w.clawtrateFixture;
      const attachToHost = fixture.attach.bind(fixture);
      const invoke = fixture.invoke.bind(fixture);
      // Each file is read on its own, so the host may take them in any order: each is kept with
      // the id the host gave it.
      fixture.attach = async (file) => {
        const bytes = [...new Uint8Array(file.data)];
        const info = (await attachToHost(file)) as { id: string };
        w.handed.push({ name: file.name, type: file.type, bytes, id: info.id });
        return info;
      };
      fixture.invoke = (command) => {
        if ((command as { type: string }).type === "sendMessage") w.sends.push(command);
        return invoke(command);
      };
    });
    await attach(page, [HARBOUR, NOTES]);
    await expect(chip(page, "harbour.png").getByTestId("chip-preview")).toBeVisible();
    await holdDecodes(page);
    await attach(page, [SKETCH]);
    await expect(page.locator(".attachments .chip[aria-busy=true]")).toHaveCount(0);
    await page.getByTestId("composer-input").fill("Which one?");
    await page.keyboard.press("Enter");
    await expect(chips(page)).toHaveCount(0);
    await openDecodes(page);
    await allClosed(page, 4);
    await expect(tiles(page)).toHaveCount(0);
    const { handed, sends } = await page.evaluate(() => {
      const w = window as unknown as {
        handed: Array<{ name: string; type: string; bytes: number[]; id: string }>;
        sends: unknown[];
      };
      return { handed: w.handed, sends: w.sends };
    });
    // Compared by name, not by when each read finished.
    const byName = new Map(handed.map((file) => [file.name, file]));
    expect(handed).toHaveLength(3);
    const chosen = [HARBOUR, NOTES, SKETCH];
    for (const file of chosen)
      expect(byName.get(file.name)).toMatchObject({
        type: file.mimeType,
        bytes: [...file.buffer],
      });
    expect(sends).toEqual([
      {
        type: "sendMessage",
        key: "agent:otto:disk-space",
        text: "Which one?",
        mode: "auto",
        // The ids the host gave each file, in the order the files were chosen.
        attachmentIds: chosen.map((file) => byName.get(file.name)!.id),
        // The id it goes under, kept with its words until the engine has it (#5864).
        sendId: expect.stringMatching(/^message-send:[0-9a-f]{32}$/),
        kept: true,
        // None is one the engine keeps with the draft already.
        engineFiles: [],
      },
    ]);
    // The message carries the files as before: their names, in order.
    await expect(page.getByTestId("outgoing").getByTestId("sent-files").locator("> *")).toHaveText([
      /harbour\.png/,
      /notes\.txt/,
      /sketch\.png/,
    ]);
  });

  test("F-074: leaving the conversation lets the thumbnails go, drawn or still being made", async ({
    page,
  }) => {
    await watchBitmaps(page);
    await openFixture(page, `gateway=on&scene=composer&${OTTO_DISK}&panel=closed`, "light");
    await attach(page, [HARBOUR, NOTES]);
    await expect(chip(page, "harbour.png").getByTestId("chip-preview")).toBeVisible();
    await holdDecodes(page);
    await attach(page, [SKETCH]);
    await page.getByTestId("task").filter({ hasText: "Weekly backup check" }).click();
    await expect(
      page.getByRole("heading", { level: 1, name: "Weekly backup check" }),
    ).toBeVisible();
    await expect(chips(page)).toHaveCount(0);
    await openDecodes(page);
    await allClosed(page, 4);
    await page.getByTestId("task").filter({ hasText: "Disk almost full" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Disk almost full" })).toBeVisible();
    await expect(chips(page)).toHaveCount(0);
    await expect(tiles(page)).toHaveCount(0);
  });
});

test.describe("an attached picture's thumbnail on a phone", () => {
  test.use(contextFor(PHONE));

  test("F-074: several tiles wrap with a chip, nothing scrolls sideways, and each Remove takes a 44 px touch", async ({
    page,
  }) => {
    await open(page);
    const pictures = ["one", "two", "three", "four", "five", "six"].map((name) => ({
      ...SKETCH,
      name: `${name}.png`,
    }));
    await attach(page, [...pictures, NOTES]);
    await expect(tiles(page).getByTestId("chip-preview")).toHaveCount(6);
    const tops = new Set<number>();
    for (const tile of await tiles(page).all()) {
      const at = await box(tile);
      expect(at).toMatchObject({ width: 56, height: 56 });
      tops.add(at.y);
      expect(
        await tile
          .getByRole("button", { name: /^Remove / })
          .evaluate((button) => getComputedStyle(button, "::after").height),
      ).toBe("44px");
    }
    expect(tops.size).toBeGreaterThan(1);
    expect(
      await page.evaluate(
        () => document.scrollingElement!.scrollWidth <= document.scrollingElement!.clientWidth,
      ),
    ).toBe(true);
  });
});

for (const size of [WIDE, PHONE]) {
  for (const theme of [...THEMES].reverse()) {
    test.describe(`composer picture preview ${size.name} ${theme}`, () => {
      test.use(contextFor(size, theme));
      for (const [scene, files] of [
        ["one", [HARBOUR]],
        ["several", [HARBOUR, NOTES, SKETCH, PLAN]],
      ] as const) {
        test(`F-074: ${scene === "one" ? "one picture" : "several files"} attached in the composer`, async ({
          page,
        }) => {
          await open(page, theme);
          await attach(page, [...files]);
          await expect(page.locator(".attachments .chip[aria-busy=true]")).toHaveCount(0);
          // Every picture's preview drawn before the picture is taken.
          const previews = chips(page).getByTestId("chip-preview");
          await expect(previews).toHaveCount(
            files.filter((file) => file.name.endsWith(".png")).length,
          );
          await expect
            .poll(() =>
              previews.evaluateAll((all) => all.every((img) => (img as HTMLImageElement).complete)),
            )
            .toBe(true);
          await settle(page);
          await expect(page.locator(".composer")).toHaveScreenshot(
            `composer-preview-${scene}-${theme}-${size.name}.png`,
          );
        });
      }
    });
  }
}

// The thumbnail opens the attached picture in the conversation's own viewer (#1369).
const viewer = (page: Page) => page.getByTestId("picture-viewer");
const opener = (page: Page, name: string) =>
  page.getByRole("button", { name: `Open ${name} larger`, exact: true });
/** The attached picture itself, as the viewer draws it: its bytes, not the 112 px thumbnail. */
const harbourAddress = `data:image/png;base64,${harbour.toString("base64")}`;
/** A tile drawn and taken by the host, so the composer no longer holds `file` for it. */
const attachTaken = async (page: Page, files: FileSpec[]) => {
  await attach(page, files);
  await expect(page.locator(".attachments .chip[aria-busy=true]")).toHaveCount(0);
  await expect(tiles(page).getByTestId("chip-drawing")).toHaveCount(0);
};
/** The viewer is open on the attached picture at its own size, its Close focused. */
const showsHarbour = async (page: Page) => {
  await expect(viewer(page)).toBeVisible();
  await expect(viewer(page)).toHaveAttribute("aria-label", "Your picture: harbour.png");
  const picture = viewer(page).locator("img");
  await expect(picture).toHaveAttribute("alt", "Your picture: harbour.png");
  expect(await picture.getAttribute("src")).toBe(harbourAddress);
  await expect
    .poll(() => picture.evaluate((img: HTMLImageElement) => [img.naturalWidth, img.naturalHeight]))
    .toEqual([240, 160]);
  await expect(viewer(page).getByRole("button", { name: "Close" })).toBeFocused();
};
/** Every call the page makes of the host from now on: `invoke`, `send` and `attach`. */
const watchHost = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as {
      clawtrateFixture: Record<string, (...args: unknown[]) => unknown>;
      hostCalls: string[];
    };
    w.hostCalls = [];
    for (const name of ["invoke", "send", "attach"]) {
      const call = w.clawtrateFixture[name]!.bind(w.clawtrateFixture);
      w.clawtrateFixture[name] = (...args: unknown[]) => {
        w.hostCalls.push(`${name} ${(args[0] as { type?: string } | undefined)?.type ?? ""}`);
        return call(...args);
      };
    }
  });
const hostCalls = (page: Page) =>
  page.evaluate(() => (window as unknown as { hostCalls: string[] }).hostCalls);

const limitFiles = (page: Page, files: number) =>
  page.evaluate((files) => {
    const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
    clawtrateFixture.setState((state) => ({
      ...state,
      connection: {
        ...state.connection,
        sendLimits: { ...state.connection.sendLimits!, files },
      },
    }));
  }, files);

for (const size of [WIDE, PHONE]) {
  test.describe(`attachment limits at ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("#1394: choosing too many files keeps the whole draft and says how many more fit", async ({
      page,
    }) => {
      await open(page);
      await limitFiles(page, 3);
      const field = page.getByTestId("composer-input");
      await field.fill("Keep my notes");
      await attachTaken(page, [NOTES, PLAN]);
      await watchHost(page);
      await attach(page, [HARBOUR, SKETCH]);
      const alert = page.locator(".composer").getByRole("alert");
      await expect(alert).toHaveText("No files added. You can add 1 more file.");
      await expect(chips(page)).toHaveText([/notes\.txt/, /plan\.pdf/]);
      await expect(field).toHaveValue("Keep my notes");
      await expect(page.getByTestId("send")).toBeEnabled();
      await settle(page);
      expect(await hostCalls(page)).toEqual([]);
      await expect(page.locator(".composer")).toHaveScreenshot(
        `composer-files-limit-dark-${size.name}.png`,
      );

      await attachTaken(page, [HARBOUR]);
      await expect(alert).toHaveCount(0);
      await expect(chips(page)).toHaveCount(3);
      await attach(page, [SKETCH]);
      await expect(alert).toHaveText("No files added. This message is full.");
      await expect(chips(page)).toHaveCount(3);
      await limitFiles(page, 2);
      await field.press("Enter");
      await expect(chips(page)).toHaveCount(3);
      await expect(field).toHaveValue("Keep my notes");
      await expect(page.getByTestId("send")).toBeDisabled();
      await expect(page.locator(".attachments-note")).toHaveText(
        "3 files attached. A message can carry up to 2 files.",
      );

      // Coming back to the previous limit must not repeat the old refusal.
      await limitFiles(page, 3);
      await expect(page.getByTestId("send")).toBeEnabled();
      await expect(alert).toHaveCount(0);
      await attach(page, [SKETCH]);
      await expect(alert).toHaveCount(1);
      await page.getByRole("button", { name: "Remove notes.txt" }).click();
      await expect(alert).toHaveCount(0);
    });
  });
}

test("#1394: a drop or paste over the limit adds nothing, even to an empty message", async ({
  page,
}) => {
  await open(page);
  await limitFiles(page, 30);
  const field = page.getByTestId("composer-input");
  for (const kind of ["drop", "paste"] as const) {
    await field.evaluate((input, kind) => {
      const data = new DataTransfer();
      for (let i = 0; i < 21; i++)
        data.items.add(new File(["note"], `note-${i}.txt`, { type: "text/plain" }));
      input.dispatchEvent(
        kind === "paste"
          ? new ClipboardEvent("paste", { clipboardData: data, bubbles: true })
          : new DragEvent("drop", { dataTransfer: data, bubbles: true }),
      );
    }, kind);
    await expect(page.locator(".composer").getByRole("alert")).toHaveText(
      "No files added. You can add 20 more files.",
    );
    await expect(chips(page)).toHaveCount(0);
    await attachTaken(page, [NOTES]);
    await expect(page.locator(".composer").getByRole("alert")).toHaveCount(0);
    await page.getByRole("button", { name: "Remove notes.txt" }).click();
  }
});

test.describe("an attached picture opens larger", () => {
  test.use(contextFor(WIDE));

  test("#1369: a click on the thumbnail opens the attached picture in the conversation's viewer, and Close, the backdrop and Escape close it", async ({
    page,
  }) => {
    await open(page);
    await attachTaken(page, [HARBOUR]);
    const thumbnail = opener(page, "harbour.png");
    await expect(thumbnail).toHaveAttribute("aria-haspopup", "dialog");
    await thumbnail.click();
    await showsHarbour(page);
    // The conversation's own viewer: one dialog, over the whole app.
    await expect(page.getByRole("dialog")).toHaveCount(1);
    await expect(page.locator(".app > .picture-viewer")).toHaveCount(1);
    await viewer(page).getByRole("button", { name: "Close" }).click();
    await expect(viewer(page)).toHaveCount(0);
    await expect(thumbnail).toBeFocused();
    await thumbnail.click();
    await showsHarbour(page);
    await page.mouse.click(8, 450);
    await expect(viewer(page)).toHaveCount(0);
    await expect(thumbnail).toBeFocused();
    await thumbnail.click();
    await showsHarbour(page);
    await page.keyboard.press("Escape");
    await expect(viewer(page)).toHaveCount(0);
    await expect(thumbnail).toBeFocused();
    // The thumbnail never removes: the picture is still attached, as it was.
    await expect(chips(page)).toHaveCount(1);
    await expect(tiles(page).getByTestId("chip-preview")).toBeVisible();
  });

  test("#1369: Remove still removes and never opens the viewer; the thumbnail never removes", async ({
    page,
  }) => {
    await open(page);
    await attachTaken(page, [HARBOUR, SKETCH]);
    await opener(page, "harbour.png").click();
    await showsHarbour(page);
    await page.keyboard.press("Escape");
    await expect(chips(page)).toHaveCount(2);
    await chip(page, "harbour.png").getByRole("button", { name: "Remove harbour.png" }).click();
    await expect(chips(page)).toHaveText([/sketch\.png/]);
    await expect(viewer(page)).toHaveCount(0);
    // By the keyboard too.
    await chip(page, "sketch.png").getByRole("button", { name: "Remove sketch.png" }).focus();
    await page.keyboard.press("Enter");
    await expect(chips(page)).toHaveCount(0);
    await expect(viewer(page)).toHaveCount(0);
  });

  test("#1369: the thumbnail is a button named for opening the picture; Enter and Space open it, Escape returns the focus to it, and Remove stays its own stop", async ({
    page,
  }) => {
    await open(page);
    await attachTaken(page, [HARBOUR, NOTES]);
    const thumbnail = opener(page, "harbour.png");
    const remove = page.getByRole("button", { name: "Remove harbour.png" });
    // In order, back from the field: Attach files, the chip's Remove, the tile's Remove, then the
    // thumbnail, each a stop of its own.
    await page.getByTestId("composer-input").focus();
    for (const name of ["Attach files", "Remove notes.txt", "Remove harbour.png"]) {
      await page.keyboard.press("Shift+Tab");
      await expect(page.getByRole("button", { name, exact: true })).toBeFocused();
    }
    await page.keyboard.press("Shift+Tab");
    await expect(thumbnail).toBeFocused();
    expect(await thumbnail.evaluate((button) => getComputedStyle(button).outlineStyle)).toBe(
      "solid",
    );
    await page.keyboard.press("Tab");
    await expect(remove).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    for (const key of ["Enter", "Space"]) {
      await expect(thumbnail).toBeFocused();
      await page.keyboard.press(key);
      await showsHarbour(page);
      // Focus stays inside while it is open, as in the conversation: Tab goes round the view's
      // controls, from Close to Fit, and Shift+Tab back to Close.
      const close = viewer(page).getByRole("button", { name: "Close" });
      await expect(close).toBeFocused();
      // The zoom group shows once the picture is laid out.
      await expect(viewer(page).getByRole("button", { name: "Fit" })).toBeVisible();
      await page.keyboard.press("Tab");
      await expect(viewer(page).getByRole("button", { name: "Fit" })).toBeFocused();
      await page.keyboard.press("Shift+Tab");
      await expect(close).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(viewer(page)).toHaveCount(0);
    }
    await expect(thumbnail).toBeFocused();
    await expect(chips(page)).toHaveCount(2);
  });

  test("#1369: opening the picture sends, uploads and reads nothing: it is the file attached on this device", async ({
    page,
  }) => {
    await open(page);
    await attachTaken(page, [HARBOUR]);
    await watchHost(page);
    await opener(page, "harbour.png").click();
    await showsHarbour(page);
    await page.keyboard.press("Escape");
    await expect(viewer(page)).toHaveCount(0);
    expect(await hostCalls(page)).toEqual([]);
  });

  /** From now on a picture's file is read only when `release` lets that press's read go on. */
  const holdReads = (page: Page) =>
    page.evaluate(() => {
      const w = window as unknown as { reads: (() => void)[] };
      w.reads = [];
      const read = Blob.prototype.arrayBuffer;
      Blob.prototype.arrayBuffer = function (this: Blob) {
        return new Promise((resolve) => w.reads.push(() => resolve(read.call(this))));
      };
    });
  const release = (page: Page, press: number) =>
    page.evaluate((press) => {
      (window as unknown as { reads: (() => void)[] }).reads[press]!();
    }, press);

  test("#1394: a removed picture finishing its reads leaves the next refusal until Send", async ({
    page,
  }) => {
    await watchBitmaps(page);
    await open(page);
    await limitFiles(page, 1);
    await holdReads(page);
    await holdDecodes(page);
    await watchHost(page);
    await attach(page, [HARBOUR]);
    await expect.poll(async () => (await bitmaps(page)).asked).toBe(1);
    await page.getByRole("button", { name: "Remove harbour.png" }).click();
    await attach(page, [NOTES, PLAN]);
    const alert = page.locator(".composer").getByRole("alert");
    await expect(alert).toHaveText("No files added. You can add 1 more file.");
    await expect(chips(page)).toHaveCount(0);

    await release(page, 0);
    await expect.poll(() => hostCalls(page)).toContain("send releaseAttachments");
    await openDecodes(page);
    await allClosed(page, 2);
    await settle(page);
    await expect(alert).toHaveCount(1);

    const field = page.getByTestId("composer-input");
    await field.fill("Just the words");
    await send(page);
    await expect(field).toHaveValue("");
    await expect(alert).toHaveCount(0);
  });

  test("#1394: of two pictures pressed before either is read, only the last opens", async ({
    page,
  }) => {
    await open(page);
    await attachTaken(page, [HARBOUR, SKETCH]);
    await holdReads(page);
    await opener(page, "harbour.png").click();
    await opener(page, "sketch.png").click();
    await release(page, 1);
    await expect(viewer(page)).toHaveAttribute("aria-label", "Your picture: sketch.png");
    await release(page, 0);
    await settle(page);
    await expect(viewer(page)).toHaveCount(1);
    await expect(viewer(page)).toHaveAttribute("aria-label", "Your picture: sketch.png");
  });

  test("#1394: a picture closed again stays closed when an earlier press's read ends", async ({
    page,
  }) => {
    await open(page);
    await attachTaken(page, [HARBOUR]);
    await holdReads(page);
    await opener(page, "harbour.png").click();
    await opener(page, "harbour.png").click();
    await release(page, 1);
    await showsHarbour(page);
    await page.keyboard.press("Escape");
    await release(page, 0);
    await settle(page);
    await expect(viewer(page)).toHaveCount(0);
    // A new press opens it as ever.
    await opener(page, "harbour.png").click();
    await release(page, 2);
    await showsHarbour(page);
  });

  test("#1369: a file the app can't draw as a picture keeps today's chip, with nothing to open", async ({
    page,
  }) => {
    await open(page);
    await attach(page, [
      HARBOUR,
      NOTES,
      { name: "large.png", mimeType: "image/png", buffer: Buffer.alloc(5_242_881) },
      { name: "broken.png", mimeType: "image/png", buffer: Buffer.from("not a picture at all") },
    ]);
    await expect(chips(page)).toHaveCount(4);
    await expect(tiles(page)).toHaveCount(1);
    await expect(tiles(page).getByTestId("chip-preview")).toBeVisible();
    for (const name of ["notes.txt", "large.png", "broken.png"]) {
      await expect(chip(page, name).getByRole("button")).toHaveCount(1);
      await expect(chip(page, name).getByRole("button")).toHaveAccessibleName(`Remove ${name}`);
      await chip(page, name).locator("b").click();
      await expect(viewer(page)).toHaveCount(0);
    }
    await expect(page.getByRole("button", { name: /^Open .* larger$/ })).toHaveCount(1);
  });
});

test.describe("an attached picture opens larger on a phone", () => {
  test.use(contextFor(PHONE));

  test("#1369: at phone width a tap opens the picture in the viewer as it is there, and Close puts the focus back", async ({
    page,
  }) => {
    await open(page);
    await attachTaken(page, [HARBOUR]);
    const thumbnail = opener(page, "harbour.png");
    await thumbnail.tap();
    await showsHarbour(page);
    const [shown, view] = [await box(viewer(page).locator("img")), await box(viewer(page))];
    expect(view).toMatchObject({ x: 0, width: 390 });
    expect(shown.x).toBeGreaterThanOrEqual(16);
    expect(shown.x + shown.width).toBeLessThanOrEqual(390 - 16);
    expect(
      await page.evaluate(
        () => document.scrollingElement!.scrollWidth <= document.scrollingElement!.clientWidth,
      ),
    ).toBe(true);
    await viewer(page).getByRole("button", { name: "Close" }).tap();
    await expect(viewer(page)).toHaveCount(0);
    await expect(thumbnail).toBeFocused();
    await expect(chips(page)).toHaveCount(1);
  });

  test("#1369: on a phone a tap anywhere on the picture opens it, even inside Remove's touch area; the disc and the touch area past the tile remove", async ({
    page,
  }) => {
    await open(page);
    await attachTaken(page, [HARBOUR, SKETCH]);
    const tile = await box(chip(page, "harbour.png"));
    const disc = await box(page.getByRole("button", { name: "Remove harbour.png" }));
    // Within 44 px of the disc's middle, so inside Remove's touch area, but on the picture.
    for (const [x, y] of [
      [tile.width / 2, tile.height / 2],
      [disc.x - tile.x - 4, disc.y - tile.y + disc.height + 4],
    ] as const) {
      await page.touchscreen.tap(tile.x + x, tile.y + y);
      await showsHarbour(page);
      await page.keyboard.press("Escape");
      await expect(viewer(page)).toHaveCount(0);
      await expect(chips(page)).toHaveCount(2);
    }
    // Just past the tile's corner, beside the disc: Remove.
    await page.touchscreen.tap(tile.x + tile.width + 2, disc.y + disc.height / 2);
    await expect(chips(page)).toHaveText([/sketch\.png/]);
    await expect(viewer(page)).toHaveCount(0);
    // And the disc itself.
    await chip(page, "sketch.png").getByRole("button", { name: "Remove sketch.png" }).tap();
    await expect(chips(page)).toHaveCount(0);
    await expect(viewer(page)).toHaveCount(0);
  });
});

for (const size of [WIDE, PHONE]) {
  for (const theme of [...THEMES].reverse()) {
    test.describe(`composer picture opens ${size.name} ${theme}`, () => {
      test.use(contextFor(size, theme));

      test("#1369: the thumbnail with keyboard focus", async ({ page }) => {
        await open(page, theme);
        await attachTaken(page, [HARBOUR, NOTES]);
        await page.getByTestId("composer-input").focus();
        for (let stop = 0; stop < 4; stop++) await page.keyboard.press("Shift+Tab");
        await expect(opener(page, "harbour.png")).toBeFocused();
        await settle(page);
        await expect(page.locator(".composer")).toHaveScreenshot(
          `composer-picture-focused-${theme}-${size.name}.png`,
        );
      });

      test("#1394: a picture whose file is gone says so once, and stays attached", async ({
        page,
      }) => {
        await open(page, theme);
        await attachTaken(page, [HARBOUR, NOTES]);
        await page.evaluate(() => {
          Blob.prototype.arrayBuffer = () => Promise.reject(new Error("NotReadableError"));
        });
        await opener(page, "harbour.png").click();
        const said = page.locator(".composer").getByRole("alert");
        await expect(said).toContainText("Couldn't open harbour.png.");
        await opener(page, "harbour.png").click();
        await settle(page);
        await expect(said).toHaveCount(1);
        await expect(viewer(page)).toHaveCount(0);
        await expect(chips(page)).toHaveCount(2);
        await page.mouse.move(0, 0);
        await expect(page.locator(".composer")).toHaveScreenshot(
          `composer-picture-gone-${theme}-${size.name}.png`,
        );
      });

      test("#1369: the viewer open from the message field", async ({ page }) => {
        await open(page, theme);
        await attachTaken(page, [HARBOUR, NOTES]);
        await opener(page, "harbour.png").click();
        await showsHarbour(page);
        await settle(page);
        await expect(page).toHaveScreenshot(`composer-picture-open-${theme}-${size.name}.png`);
      });
    });
  }
}

for (const [size, theme] of [
  [WIDE, "dark"],
  [WIDE, "light"],
  [PHONE, "dark"],
] as const) {
  test.describe(`composer big picture ${size.name} ${theme}`, () => {
    test.use(contextFor(size, theme));

    test("#3358: a 5.5 MiB picture attached is a tile, beside a file's chip", async ({ page }) => {
      await open(page, theme);
      await attachTaken(page, [BANNER, NOTES]);
      await expect(chip(page, "banner.png").getByTestId("chip-preview")).toBeVisible();
      await expect(page.locator(".attachments .chip[aria-busy=true]")).toHaveCount(0);
      await settle(page);
      await expect(page.locator(".composer")).toHaveScreenshot(
        `composer-picture-big-${theme}-${size.name}.png`,
      );
    });
  });
}
