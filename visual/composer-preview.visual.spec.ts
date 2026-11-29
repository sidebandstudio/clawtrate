// An attached picture's preview on its composer chip (parity F-074, #1242), in the fixture mode:
// which files get one, that it is made from the file on this device, that one that can't be
// drawn is today's chip in the same space, that its memory is let go when the chip is removed,
// its message sent or the conversation left, and that what is sent is unchanged.
import { crc32, deflateSync } from "node:zlib";
import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES, THEMES } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;

/** A PNG of `width` by `height`, each pixel's colour from `paint`; made here, of nothing real. */
function png(width: number, height: number, paint: (x: number, y: number) => number[]): Buffer {
  const rows = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    const start = y * (width * 3 + 1);
    for (let x = 0; x < width; x++) rows.set(paint(x, y), start + 1 + x * 3);
  }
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
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** Sky over sea, with a sun. */
const harbour = png(96, 64, (x, y) =>
  (x - 66) ** 2 + (y - 22) ** 2 < 140 ? [246, 196, 83] : y < 38 ? [126, 178, 221] : [31, 86, 128],
);
/** Green and cream stripes. */
const sketch = png(64, 64, (x) => (Math.floor(x / 8) % 2 ? [233, 222, 196] : [74, 132, 92]));

type FileSpec = { name: string; mimeType: string; buffer: Buffer };
const HARBOUR: FileSpec = { name: "harbour.png", mimeType: "image/png", buffer: harbour };
const SKETCH: FileSpec = { name: "sketch.png", mimeType: "image/png", buffer: sketch };
const NOTES: FileSpec = { name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("notes") };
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

type Bitmaps = { asked: number; made: number; closed: number };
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
    w.bitmaps = { asked: 0, made: 0, closed: 0 };
    w.held = null;
    const make = window.createImageBitmap.bind(window) as (
      ...args: unknown[]
    ) => Promise<ImageBitmap>;
    window.createImageBitmap = (async (...args: unknown[]) => {
      w.bitmaps.asked++;
      if (w.held) await w.held;
      const bitmap = await make(...args);
      w.bitmaps.made++;
      return bitmap;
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

test.describe("an attached picture's preview", () => {
  test.use(contextFor(WIDE));

  test("F-074: a picture shows a small preview of itself on its chip, made from the file on this device before the host has it, with its name, size and Remove kept", async ({
    page,
  }) => {
    await watchBitmaps(page);
    await open(page);
    // The host takes the file only when the check says so: the preview can't come from it.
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
    const preview = shown.getByTestId("chip-preview");
    await expect(preview).toBeVisible();
    await expect(shown.locator(":scope > svg.icon")).toHaveCount(0);
    // A small picture drawn here: the middle of the harbour, its sea at the foot.
    expect(await preview.getAttribute("src")).toMatch(/^data:image\/png;base64,/);
    expect(
      await preview.evaluate((img: HTMLImageElement) => [img.naturalWidth, img.naturalHeight]),
    ).toEqual([64, 64]);
    const seaAndSky = await preview.evaluate((img: HTMLImageElement) => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 64;
      const context = canvas.getContext("2d")!;
      context.drawImage(img, 0, 0);
      return [
        [...context.getImageData(4, 60, 1, 1).data],
        [...context.getImageData(4, 4, 1, 1).data],
      ];
    });
    expect(seaAndSky).toEqual([
      [31, 86, 128, 255],
      [126, 178, 221, 255],
    ]);
    // The whole decode and its square are closed once drawn.
    await allClosed(page, 2);
    // The name and size are read with the chip; the picture adds no words of its own.
    await expect(preview).toHaveAttribute("alt", "");
    await expect(shown.locator("b")).toHaveText("harbour.png");
    await expect(shown.locator("span")).toHaveText("1 KB");
    await expect(shown.getByRole("button", { name: "Remove harbour.png" })).toBeVisible();
    await expect(shown).toMatchAriaSnapshot(`
      - listitem:
        - text: harbour.png 1 KB
        - button "Remove harbour.png"
    `);
    await page.evaluate(() => (window as unknown as { letHostTake: () => void }).letHostTake());
    await expect(shown).not.toHaveAttribute("aria-busy", "true");
    await expect(preview).toBeVisible();
  });

  test("F-074: a file that isn't a picture the conversation draws, or one over its 5 MB, keeps today's chip and is never decoded", async ({
    page,
  }) => {
    await watchBitmaps(page);
    await open(page);
    await attach(page, [
      NOTES,
      { name: "drawing.svg", mimeType: "image/svg+xml", buffer: Buffer.from("<svg/>") },
      // Under the 6 MB image limit, so it can be sent, but over what the conversation draws.
      { name: "large.png", mimeType: "image/png", buffer: Buffer.alloc(5_242_881) },
    ]);
    await expect(chips(page)).toHaveCount(3);
    await settle(page);
    for (const name of ["notes.txt", "drawing.svg", "large.png"]) {
      await expect(chip(page, name).getByTestId("chip-preview")).toHaveCount(0);
      await expect(chip(page, name).locator(":scope > svg.icon")).toBeVisible();
      await expect(chip(page, name)).not.toHaveAttribute("data-preview");
    }
    await expect(chip(page, "large.png")).not.toHaveAttribute("data-tone", "danger");
    expect(await bitmaps(page)).toEqual({ asked: 0, made: 0, closed: 0 });
  });

  test("F-074: a picture that fails to decode is today's chip, in the same space, with no error", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await watchBitmaps(page);
    await open(page);
    await attach(page, [
      HARBOUR,
      { name: "broken.png", mimeType: "image/png", buffer: Buffer.from("not a picture at all") },
      NOTES,
    ]);
    await expect(chip(page, "harbour.png").getByTestId("chip-preview")).toBeVisible();
    await allClosed(page, 2);
    await settle(page);
    const broken = chip(page, "broken.png");
    await expect(broken.getByTestId("chip-preview")).toHaveCount(0);
    await expect(broken.locator(":scope > svg.icon")).toBeVisible();
    await expect(broken).not.toHaveAttribute("data-tone", "danger");
    await expect(broken.locator("span")).toHaveText("1 KB");
    // The name starts at the same place on a chip with a preview, one without and a file's.
    const nameAt = (name: string) =>
      chip(page, name).evaluate((li) => {
        const b = li.querySelector("b")!.getBoundingClientRect();
        const box = li.getBoundingClientRect();
        return [Math.round(b.left - box.left), Math.round(box.height)];
      });
    expect(await nameAt("harbour.png")).toEqual(await nameAt("notes.txt"));
    expect(await nameAt("broken.png")).toEqual(await nameAt("notes.txt"));
    await expect(page.locator(".composer-shelf [role=alert]")).toHaveCount(0);
    // Its decode was asked for and failed, with nothing left over and nothing thrown.
    expect((await bitmaps(page)).asked).toBe(3);
    expect(errors).toEqual([]);
  });

  test("F-074: removing a picture's chip lets its preview go, drawn or still being made", async ({
    page,
  }) => {
    await watchBitmaps(page);
    await open(page);
    await attach(page, [HARBOUR]);
    await expect(chip(page, "harbour.png").getByTestId("chip-preview")).toBeVisible();
    await holdDecodes(page);
    await attach(page, [SKETCH]);
    await expect(chips(page)).toHaveCount(2);
    await chip(page, "harbour.png").getByRole("button", { name: "Remove harbour.png" }).click();
    await chip(page, "sketch.png").getByRole("button", { name: "Remove sketch.png" }).click();
    await expect(chips(page)).toHaveCount(0);
    await openDecodes(page);
    // Its bitmaps are closed as they come, and nothing is kept for a chip that is gone.
    await allClosed(page, 4);
    await attach(page, [NOTES]);
    await expect(chips(page)).toHaveText([/notes\.txt/]);
    await expect(page.getByTestId("chip-preview")).toHaveCount(0);
  });

  test("F-074: sending lets the previews go, and the message is sent as before: each file's bytes, name and type, in order", async ({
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
        handed: Array<{ name: string; type: string; bytes: number[] }>;
        sends: unknown[];
      };
      w.handed = [];
      w.sends = [];
      const fixture = w.clawtrateFixture;
      const attachToHost = fixture.attach.bind(fixture);
      const invoke = fixture.invoke.bind(fixture);
      fixture.attach = (file) => {
        w.handed.push({ name: file.name, type: file.type, bytes: [...new Uint8Array(file.data)] });
        return attachToHost(file);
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
    await expect(page.getByTestId("chip-preview")).toHaveCount(0);
    const { handed, sends } = await page.evaluate(() => {
      const w = window as unknown as { handed: unknown[]; sends: unknown[] };
      return { handed: w.handed, sends: w.sends };
    });
    expect(handed).toEqual(
      [HARBOUR, NOTES, SKETCH].map((file) => ({
        name: file.name,
        type: file.mimeType,
        bytes: [...file.buffer],
      })),
    );
    expect(sends).toEqual([
      {
        type: "sendMessage",
        key: "agent:otto:disk-space",
        text: "Which one?",
        mode: "auto",
        attachmentIds: ["file-1", "file-2", "file-3"],
      },
    ]);
    // The message carries the files as before: their names, in order.
    await expect(page.getByTestId("outgoing").getByTestId("sent-files").locator("> *")).toHaveText([
      /harbour\.png/,
      /notes\.txt/,
      /sketch\.png/,
    ]);
  });

  test("F-074: leaving the conversation lets the previews go, drawn or still being made", async ({
    page,
  }) => {
    await watchBitmaps(page);
    await open(page);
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
    await expect(page.getByTestId("chip-preview")).toHaveCount(0);
  });
});

test.describe("an attached picture's preview on a phone", () => {
  test.use(contextFor(PHONE));

  test("F-074: chips with previews stay one chip tall, several wrap as before, and nothing scrolls sideways", async ({
    page,
  }) => {
    await open(page);
    await attach(page, [HARBOUR, NOTES, SKETCH, PLAN]);
    await expect(chips(page).getByTestId("chip-preview")).toHaveCount(2);
    for (const each of await chips(page).all())
      expect(await each.evaluate((li) => li.getBoundingClientRect().height)).toBe(28);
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
