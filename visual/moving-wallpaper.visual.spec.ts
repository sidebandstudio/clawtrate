// A person's own moving wallpaper (#3353), attached in Settings › Appearance and set on this device:
// a WebM video plays behind the chat in Full framing; an animated GIF and WebP play in every
// framing; each holds on one frame while Settings or a file in the whole window covers the chat,
// the window is hidden, or less motion, more contrast or Motion Off is asked for, and plays again
// after. A file over a limit is refused with its own line, and an exported theme says it carries a
// still frame. A GIF or WebP of one frame is an ordinary still picture (#3411). Every check here
// waits on a mark (`data-playing`) and the video's own state, never on a time. The media are made
// here from ffmpeg's gradients (visual/assets/moving/make.sh).
import { test, type Page } from "@playwright/test";
import {
  contextFor,
  enableExtended,
  escapeSettings,
  expect,
  openFixture,
  OTTO_DISK,
  settingsPage,
  SIZES,
  type Theme,
} from "./fixture.ts";
import { MIDNIGHT } from "./theme-helpers.ts";

test.beforeEach(async ({ page }) => enableExtended(page));

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;
const scene = `scene=main&${OTTO_DISK}&panel=closed&access=admin&engine=on&designer=on`;
const MEDIA = "visual/assets/moving";
/** Reading and checking a loop takes longer under a throttled CPU. */
const READ = { timeout: 60_000 };

const wall = (page: Page) => page.locator(".conversation > .conversation-wallpaper");
const sheet = (page: Page) => page.getByRole("dialog", { name: "Adjust theme" });

async function appearance(page: Page) {
  await page.keyboard.press("ControlOrMeta+,");
  await settingsPage(page).getByRole("button", { name: "Appearance", exact: true }).click();
  await expect(page.getByRole("button", { name: "Attach image" })).toBeVisible();
}

/** `name` attached in Appearance, from the assets or as `file` made in the check. */
async function attach(page: Page, name: string, file?: { mimeType: string; buffer: Buffer }) {
  await appearance(page);
  const picker = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Attach image" }).click();
  await (await picker).setFiles(file ? { name, ...file } : `${MEDIA}/${name}`);
}

/** `name` attached and set as the wallpaper, Settings closed, and the loop playing. */
async function install(page: Page, name: string, theme: Theme = "dark") {
  await openFixture(page, scene, theme);
  await expect(page.locator(".conversation .chat-landscape canvas")).toBeAttached(READ);
  await attach(page, name);
  await setLocally(page);
}

/** Set as the wallpaper and Settings closed; a moving one waited for until its loop plays. */
async function setLocally(page: Page, moving = true) {
  await page.getByRole("button", { name: "Set wallpaper locally" }).click(READ);
  await expect(page.getByText("Saved My wallpaper on this device. No image was sent.")).toBeVisible(
    READ,
  );
  await escapeSettings(page);
  if (moving) await expect(wall(page)).toHaveAttribute("data-playing", "true", READ);
}

/** The video's own state: whether it is paused, and the moment it is at. */
const video = (page: Page) =>
  wall(page)
    .locator("video")
    .evaluate((element: HTMLVideoElement) => ({
      paused: element.paused,
      time: element.currentTime,
    }));

/** Holding: the mark says so, the video is paused, and it stays on the frame it is on. */
async function held(page: Page) {
  await expect(wall(page).locator("video")).toBeAttached(READ);
  await expect(wall(page)).toHaveAttribute("data-playing", "false");
  await expect.poll(async () => (await video(page)).paused).toBe(true);
  const at = (await video(page)).time;
  // Paused is paused: the same frame on the next look, however long that takes.
  expect((await video(page)).time).toBe(at);
}

/** Playing: the mark says so, and the video moves on from where it was. */
async function plays(page: Page) {
  await expect(wall(page)).toHaveAttribute("data-playing", "true", READ);
  const from = (await video(page)).time;
  await expect.poll(async () => (await video(page)).paused).toBe(false);
  await expect.poll(async () => (await video(page)).time).not.toBe(from);
}

/** A Scene choice saved through Adjust, on the wallpaper's own saved theme. */
async function adjustScene(page: Page, row: string, value: string) {
  await appearance(page);
  await page.getByRole("button", { name: "Adjust", exact: true }).click(READ);
  await sheet(page).getByRole("button", { name: "Scene", exact: true }).click();
  await sheet(page)
    .getByRole("group", { name: row, exact: true })
    .getByRole("button", { name: value, exact: true })
    .click();
  await sheet(page).getByRole("button", { name: "Save", exact: true }).click();
  await expect(sheet(page)).toHaveCount(0);
  await escapeSettings(page);
}

const hide = (page: Page, hidden: boolean) =>
  page.evaluate((value) => {
    Object.defineProperty(document, "hidden", { configurable: true, get: () => value });
    document.dispatchEvent(new Event("visibilitychange"));
  }, hidden);

for (const [size, theme, file] of [
  [WIDE, "dark", "loop.webm"],
  [WIDE, "light", "loop.gif"],
  [PHONE, "dark", "loop.webp"],
] as const) {
  test.describe(`moving wallpaper ${theme} ${size.name}`, () => {
    test.use(contextFor(size, theme));

    test(`#3353: sending only the words keeps ${file} ready to set locally`, async ({ page }) => {
      await openFixture(page, scene, theme);
      await attach(page, file);
      const card = page.getByRole("region", { name: "Studio", exact: true });
      const preview = card.getByText("Wallpaper preview", { exact: true });
      await expect(preview).toBeVisible(READ);
      const words = "midnight blue with soft gold accents";
      const box = card.getByRole("textbox", { name: "Describe a theme" });
      await box.fill(words);
      await box.press("Enter");
      await expect(card.getByRole("button", { name: "Stop creating theme" })).toBeVisible();
      const request = await page.evaluate((theme) => {
        const { clawtrateDesigner } = window as unknown as {
          clawtrateDesigner: { request(): unknown; answer(value: unknown): void };
        };
        const sent = clawtrateDesigner.request();
        clawtrateDesigner.answer(theme);
        return sent;
      }, MIDNIGHT);
      expect(request).toMatchObject({ type: "askAgent", prompt: words });
      expect(request).not.toHaveProperty("images");
      await expect(card.getByText("Created and saved Midnight Gold.")).toBeVisible();
      await expect(preview).toBeVisible();
      await setLocally(page);
    });

    test(`#3353: a video plays behind the chat, in ${theme}, and matches its baseline`, async ({
      page,
    }) => {
      await install(page, "loop.webm", theme);
      await expect(wall(page)).toHaveAttribute("data-motion-wallpaper", "video");
      await plays(page);
      await page.mouse.move(0, 0);
      await expect(page).toHaveScreenshot(`moving-video-${theme}-${size.name}.png`);
    });

    test(`#3353: a held video shows the frame it is on, in ${theme}, and matches its baseline`, async ({
      page,
    }) => {
      await install(page, "loop.webm", theme);
      await page.emulateMedia({ reducedMotion: "reduce" });
      await held(page);
      await page.mouse.move(0, 0);
      await expect(page).toHaveScreenshot(`moving-held-${theme}-${size.name}.png`);
    });

    test(`#3353: a file over a limit is refused with its line, in ${theme}, and matches its baseline`, async ({
      page,
    }) => {
      await openFixture(page, scene, theme);
      await attach(page, "short.webm");
      await expect(page.getByRole("alert")).toHaveText(
        "This video is shorter than 2 seconds. Try another video.",
        READ,
      );
      await expect(page.getByRole("button", { name: "Set wallpaper locally" })).toHaveCount(0);
      await page.mouse.move(0, 0);
      await expect(page).toHaveScreenshot(`moving-refused-short-${theme}-${size.name}.png`);
    });

    test(`#3353: an exported theme says it carries a still frame, in ${theme}, and matches its baseline`, async ({
      page,
    }) => {
      await install(page, "loop.webm", theme);
      await appearance(page);
      const settings = settingsPage(page);
      const card = settings.getByRole("listitem").filter({ hasText: "My wallpaper" });
      await card.getByRole("button", { name: "Options for My wallpaper" }).click();
      const downloading = page.waitForEvent("download");
      await page.getByRole("menuitem", { name: "Export JSON" }).click();
      const file = await downloading;
      await expect(settings.locator(".ap-notice")).toHaveText(
        "Downloaded my-wallpaper.json. Its wallpaper is saved as a still frame.",
      );
      // The file carries the still frame as its photo, and nothing of the moving file.
      const text = await (await import("node:fs/promises")).readFile(await file.path(), "utf8");
      expect(JSON.parse(text)).toMatchObject({ photo: expect.stringMatching(/^data:image\//) });
      expect(text).not.toContain("wallpaperMotion");
      // Held under the pointer, the notice stays while it is pictured, whatever the pace.
      const notice = settings.locator(".ap-notice");
      await notice.hover();
      await expect(notice).toContainText("Its wallpaper is saved as a still frame.");
      await expect(page).toHaveScreenshot(`moving-export-${theme}-${size.name}.png`);
    });
  });
}

for (const theme of ["dark", "light"] as const)
  test.describe(`moving wallpaper attach ${theme} 1440`, () => {
    test.use(contextFor(WIDE, theme));

    test(`#3353: a video attached offers only a local wallpaper, in ${theme}, and matches its baseline`, async ({
      page,
    }) => {
      await openFixture(page, scene, theme);
      await appearance(page);
      await expect(page.getByRole("button", { name: "Attach image" })).toHaveAttribute(
        "title",
        "Add a picture or a short video",
      );
      await attach(page, "loop.webm");
      await expect(page.getByText("Videos and animated pictures stay on this device.")).toBeVisible(
        READ,
      );
      await expect(page.getByRole("button", { name: "Set wallpaper locally" })).toBeVisible();
      await expect(page.getByText("Match colors")).toHaveCount(0);
      await expect(page.getByText(/with the model/)).toHaveCount(0);
      // Nothing to send: the question box asks for words, as with nothing attached.
      await expect(page.getByPlaceholder("Use this reference or add directions…")).toHaveCount(0);
      await page.mouse.move(0, 0);
      await expect(page).toHaveScreenshot(`moving-attach-${theme}-1440.png`);
    });
  });

test.describe("moving wallpaper refusals dark 1440", () => {
  test.use(contextFor(WIDE, "dark"));

  for (const [name, line, made] of [
    ["long.webm", "This video is longer than 20 seconds. Try another video.", undefined],
    ["wide.webm", "This video is larger than 1080p. Try another video.", undefined],
    ["many.gif", "This picture has more than 300 frames. Try another picture.", undefined],
    [
      "large.webm",
      "This video is larger than 24 MB. Try another video.",
      // A WebM's header, then more bytes than a video may hold: refused before it is read.
      {
        mimeType: "video/webm",
        buffer: Buffer.concat([
          Buffer.from([0x1a, 0x45, 0xdf, 0xa3]),
          Buffer.alloc(24 * 1024 * 1024 + 16),
        ]),
      },
    ],
    [
      "large.gif",
      "This picture is larger than 8 MB. Try another picture.",
      {
        mimeType: "image/gif",
        buffer: Buffer.concat([Buffer.from("GIF89a"), Buffer.alloc(8 * 1024 * 1024 + 16)]),
      },
    ],
  ] as const)
    test(`#3353: ${name} is refused with its own line and matches its baseline`, async ({
      page,
    }) => {
      await openFixture(page, scene);
      await attach(page, name, made);
      await expect(page.getByRole("alert")).toHaveText(line, READ);
      await expect(page.getByRole("button", { name: "Set wallpaper locally" })).toHaveCount(0);
      await page.mouse.move(0, 0);
      await expect(page).toHaveScreenshot(
        `moving-refused-${name.replace(/\.\w+$/, "")}-${name.split(".")[1]}-dark-1440.png`,
      );
    });
});

test.describe("moving wallpaper behaviour", () => {
  test.use(contextFor(WIDE, "dark"));

  test("#3353: words with a local video attached send to a model that takes no pictures", async ({
    page,
  }) => {
    // Claude Code's model here takes words only.
    await openFixture(page, `${scene}&designerimages=off`);
    await attach(page, "loop.webm");
    const card = page.getByRole("region", { name: "Studio", exact: true });
    await expect(card.getByText("Wallpaper preview", { exact: true })).toBeVisible(READ);
    const send = card.getByRole("button", { name: /Apply and save theme|Create and save/ });
    const words = "midnight blue with soft gold accents";
    await card.getByRole("textbox", { name: "Describe a theme" }).fill(words);
    // The video is never sent, so nothing stands in the way of the words.
    await expect(card.getByText(/can’t receive image references/)).toHaveCount(0);
    await expect(send).toBeEnabled();
    await send.click();
    await expect(card.getByRole("button", { name: "Stop creating theme" })).toBeVisible();
    const request = await page.evaluate(() =>
      (
        window as unknown as { clawtrateDesigner: { request(): unknown } }
      ).clawtrateDesigner.request(),
    );
    expect(request).toMatchObject({ type: "askAgent", prompt: words });
    expect(request).not.toHaveProperty("images");
  });

  /**
   * The CPU slowed `rate` times while `step` runs, and back to full speed after: only the holds and
   * plays a check proves are slowed, never the install, Settings or a save around them.
   */
  const slowed = async (page: Page, rate: number, step: () => Promise<void>) => {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate });
    try {
      await step();
    } finally {
      await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
      await cdp.detach();
    }
  };

  for (const rate of [6, 30]) {
    test(`#3353: a video holds while Settings covers the chat and in a hidden window, and plays again after, at ${rate}x`, async ({
      page,
    }) => {
      if (rate === 30) test.slow();
      await install(page, "loop.webm");
      await slowed(page, rate, () => plays(page));
      await appearance(page);
      await slowed(page, rate, () => held(page));
      await escapeSettings(page);
      await slowed(page, rate, () => plays(page));
      await slowed(page, rate, async () => {
        await hide(page, true);
        await held(page);
        await hide(page, false);
        await plays(page);
      });
    });

    test(`#3353: a video holds under less motion and more contrast, and plays again after, at ${rate}x`, async ({
      page,
    }) => {
      if (rate === 30) test.slow();
      await install(page, "loop.webm");
      await slowed(page, rate, async () => {
        await plays(page);
        await page.emulateMedia({ reducedMotion: "reduce" });
        await held(page);
        await page.emulateMedia({ reducedMotion: "no-preference", contrast: "more" });
        await held(page);
        // More contrast shows no wallpaper at all, as for a still one.
        await expect(wall(page)).toBeHidden();
        await page.emulateMedia({ reducedMotion: "no-preference", contrast: "no-preference" });
        await plays(page);
      });
    });

    test(`#3353: a video holds while the Mac runs hot, never for less, at ${rate}x`, async ({
      page,
    }) => {
      if (rate === 30) test.slow();
      await install(page, "loop.webm");
      // The Mac running hot holds it; a fair state, like battery, never does.
      const thermal = (state: string) =>
        page.evaluate(
          (value) =>
            (window as unknown as { clawtrateThermal(s: string): void }).clawtrateThermal(value),
          state,
        );
      await slowed(page, rate, async () => {
        await plays(page);
        await thermal("serious");
        await held(page);
        await thermal("fair");
        await plays(page);
        await thermal("critical");
        await held(page);
        await thermal("nominal");
        await plays(page);
      });
    });

    test(`#3353: Motion Off holds a video and Lively plays it at its own speed, at ${rate}x`, async ({
      page,
    }) => {
      if (rate === 30) test.slow();
      await install(page, "loop.webm");
      await adjustScene(page, "Motion", "Off");
      await expect(page.locator("html")).toHaveAttribute("data-scene-motion", "still");
      // The wallpaper is read again after the save: back before its hold is checked.
      await expect(wall(page).locator("video")).toBeAttached(READ);
      await slowed(page, rate, () => held(page));
      // A video plays at its own speed whatever the pace: Lively plays it as Gentle does.
      await adjustScene(page, "Motion", "Lively");
      await expect(page.locator("html")).toHaveAttribute("data-scene-motion", "lively");
      await expect(wall(page).locator("video")).toBeAttached(READ);
      await slowed(page, rate, () => plays(page));
      expect(
        await wall(page)
          .locator("video")
          .evaluate((v: HTMLVideoElement) => v.playbackRate),
      ).toBe(1);
    });
  }

  test("#3353: a video holds while a file in the whole window covers the chat", async ({
    page,
  }) => {
    await install(page, "loop.webm");
    // The same saved wallpaper, in a scene with a file to show in the whole window.
    await page.goto(
      `/?scene=artifact-pane&${OTTO_DISK}&panel=closed&access=admin&engine=on&designer=on&theme=dark`,
    );
    await expect(wall(page)).toHaveAttribute("data-playing", "true", READ);
    await plays(page);
    await page.locator(".bot-file-open").first().click();
    await page
      .getByTestId("artifact-reader")
      .getByRole("button", { name: "Show in the whole window" })
      .click();
    await expect(page.locator(".shell")).toHaveAttribute("data-wide", "true");
    await held(page);
    await page.keyboard.press("Escape");
    await expect(page.locator(".shell")).not.toHaveAttribute("data-wide", "true");
    await plays(page);
  });

  test("#3353: a video moves only in Full framing: a side framing shows its still frame", async ({
    page,
  }) => {
    await install(page, "loop.webm");
    await expect(page.locator("html")).toHaveAttribute("data-scene-frame", "full");
    await expect(wall(page).locator(".scene-horizon > video")).toBeVisible();
    await adjustScene(page, "Framing", "Left");
    await expect(page.locator("html")).toHaveAttribute("data-scene-frame", "left");
    await expect(wall(page)).toHaveAttribute("data-playing", "false");
    await expect(wall(page).locator("video")).toHaveCount(0);
    // The crops show the still frame the theme keeps.
    await expect
      .poll(() =>
        wall(page).evaluate((element) =>
          element.closest<HTMLElement>(".conversation")!.style.getPropertyValue("--scene-picture"),
        ),
      )
      .toMatch(/^url\("data:image\//);
  });

  for (const name of ["loop.gif", "loop.webp"])
    test(`#3353: ${name} moves in a side framing and shows its still frame held`, async ({
      page,
    }) => {
      await install(page, name);
      await expect(wall(page)).toHaveAttribute("data-motion-wallpaper", "picture");
      await adjustScene(page, "Framing", "Right");
      await expect(page.locator("html")).toHaveAttribute("data-scene-frame", "right");
      const picture = () =>
        wall(page).evaluate((element) =>
          element.closest<HTMLElement>(".conversation")!.style.getPropertyValue("--scene-picture"),
        );
      // Playing, the crops show the moving picture itself; held, its still frame.
      await expect(wall(page)).toHaveAttribute("data-playing", "true");
      await expect.poll(picture).toMatch(/^url\("blob:/);
      await page.emulateMedia({ reducedMotion: "reduce" });
      await expect(wall(page)).toHaveAttribute("data-playing", "false");
      await expect.poll(picture).toMatch(/^url\("data:image\//);
      await page.emulateMedia({ reducedMotion: "no-preference" });
      await expect.poll(picture).toMatch(/^url\("blob:/);
    });

  // A GIF or WebP of one frame is a picture like a PNG (#3411): its frames decide, never its
  // name or the type it claims. Set, it neither moves nor holds.
  const STILLS = [
    ["still.gif", "still.gif", "image/gif"],
    ["still.webp", "still.webp", "image/webp"],
    ["still.gif", "still.png", "image/png"],
    ["still.webp", "still.jpg", "image/jpeg"],
  ] as const;
  const stillFile = async (name: string, claims: string) => ({
    mimeType: claims,
    buffer: await (await import("node:fs/promises")).readFile(`${MEDIA}/${name}`),
  });
  /** Studio offers it as a picture: nothing about it says it moves or stays on this device. */
  async function offeredStill(page: Page) {
    const card = page.getByRole("region", { name: "Studio", exact: true });
    await expect(card.locator(".td-reference img")).toBeVisible(READ);
    await expect(card.getByText("Videos and animated pictures stay on this device.")).toHaveCount(
      0,
    );
    await expect(card.getByText("Wallpaper preview", { exact: true })).toHaveCount(0);
  }
  /** The wallpaper as the page has it, read in one look. */
  const drawn = (page: Page) =>
    wall(page).evaluate((element) => ({
      moving: element.getAttribute("data-motion-wallpaper"),
      playing: element.getAttribute("data-playing"),
      videos: element.querySelectorAll("video").length,
      picture: element.querySelector("img")?.getAttribute("src")?.slice(0, 22) ?? null,
    }));
  const stillDrawn = {
    moving: null,
    playing: null,
    videos: 0,
    picture: expect.stringMatching(/^data:image\/(png|jpeg);/),
  };

  for (const rate of [6, 30])
    for (const [name, as, claims] of STILLS)
      test(`#3411: ${name} named ${as} and claiming ${claims} is set as a still wallpaper that neither moves nor holds, at ${rate}x`, async ({
        page,
      }) => {
        if (rate === 30) test.slow();
        await openFixture(page, scene);
        await expect(page.locator(".conversation .chat-landscape canvas")).toBeAttached(READ);
        await attach(page, as, await stillFile(name, claims));
        await offeredStill(page);
        await setLocally(page, false);
        await slowed(page, rate, async () => {
          await expect.poll(() => drawn(page)).toEqual(stillDrawn);
          // Less motion has nothing to hold.
          await page.emulateMedia({ reducedMotion: "reduce" });
          expect(await drawn(page)).toEqual(stillDrawn);
        });
      });

  // Sent with words, a still GIF or WebP goes to the model as any reference picture does: its
  // one frame, drawn again as a PNG (#3411).
  for (const [name, as, claims] of STILLS)
    test(`#3411: ${name} named ${as} and claiming ${claims} goes with the words as a PNG reference`, async ({
      page,
    }) => {
      await openFixture(page, scene);
      await attach(page, as, await stillFile(name, claims));
      await offeredStill(page);
      const card = page.getByRole("region", { name: "Studio", exact: true });
      const words = "midnight blue with soft gold accents";
      const box = card.getByRole("textbox", { name: "Describe a theme" });
      await box.fill(words);
      await box.press("Enter");
      await expect(card.getByRole("button", { name: "Stop creating theme" })).toBeVisible();
      const request = (await page.evaluate(() =>
        (
          window as unknown as { clawtrateDesigner: { request(): unknown } }
        ).clawtrateDesigner.request(),
      )) as { type: string; prompt: string; images?: string[] };
      expect(request).toMatchObject({ type: "askAgent", prompt: words });
      // One picture, the reference: a PNG's own signature.
      expect(request.images).toEqual([expect.stringMatching(/^iVBORw0KGgo/)]);
    });

  // An animated GIF or WebP is only ever a local wallpaper: nothing of it goes with the words,
  // even to a model that takes pictures (#3411).
  for (const name of ["loop.gif", "loop.webp"])
    test(`#3411: words with an animated ${name} attached go without it`, async ({ page }) => {
      await openFixture(page, scene);
      await attach(page, name);
      const card = page.getByRole("region", { name: "Studio", exact: true });
      await expect(card.getByText("Wallpaper preview", { exact: true })).toBeVisible(READ);
      const words = "midnight blue with soft gold accents";
      const box = card.getByRole("textbox", { name: "Describe a theme" });
      await box.fill(words);
      await box.press("Enter");
      await expect(card.getByRole("button", { name: "Stop creating theme" })).toBeVisible();
      const request = await page.evaluate(() =>
        (
          window as unknown as { clawtrateDesigner: { request(): unknown } }
        ).clawtrateDesigner.request(),
      );
      expect(request).toMatchObject({ type: "askAgent", prompt: words });
      expect(request).not.toHaveProperty("images");
    });

  // A GIF or WebP is told still or moving a window at a time, before either limit, so a file over
  // one is never read whole for that, and each gets its own line (#3411). The page records the size
  // of every read of a file's bytes from the moment the file is chosen.
  const MiB = 1024 * 1024;
  const STILL_LARGE = "Choose an image under 12 MB.";
  const MOVING_LARGE = "This picture is larger than 8 MB. Try another picture.";
  const recordReads = () => {
    const sizes: number[] = [];
    const read = Blob.prototype.arrayBuffer;
    Blob.prototype.arrayBuffer = function (this: Blob) {
      sizes.push(this.size);
      return read.call(this);
    };
    Object.assign(window, { reads: () => sizes.splice(0) });
  };
  const reads = (page: Page) =>
    page.evaluate(() => (window as unknown as { reads(): number[] }).reads());
  /** `name` with bytes after its end, `total` bytes in all. */
  const padded = async (name: string, total: number) => {
    const bytes = await (await import("node:fs/promises")).readFile(`${MEDIA}/${name}`);
    return {
      mimeType: `image/${name.split(".")[1]}`,
      buffer: Buffer.concat([bytes, Buffer.alloc(total - bytes.length)]),
    };
  };
  for (const [name, total, line] of [
    ["still.gif", 13 * MiB, STILL_LARGE],
    ["still.webp", 13 * MiB, STILL_LARGE],
    ["loop.gif", 13 * MiB, MOVING_LARGE],
    ["loop.webp", 13 * MiB, MOVING_LARGE],
    ["loop.webp", 9 * MiB, MOVING_LARGE],
  ] as const)
    test(`#3411: ${name} made ${total / MiB} MB is refused with its own line, read only a window at a time`, async ({
      page,
    }) => {
      await page.addInitScript(recordReads);
      await openFixture(page, scene);
      const file = await padded(name, total);
      await appearance(page);
      await reads(page);
      const picker = page.waitForEvent("filechooser");
      await page.getByRole("button", { name: "Attach image" }).click();
      await (await picker).setFiles({ name, ...file });
      await expect(page.getByRole("alert")).toHaveText(line, READ);
      const sizes = await reads(page);
      expect(Math.max(...sizes)).toBeLessThanOrEqual(64 * 1024);
      expect(sizes.reduce((sum, each) => sum + each, 0)).toBeLessThanOrEqual(2 * 64 * 1024 + 16);
    });

  // Between the two limits a still one is a picture like any other: it isn't held to the moving
  // picture's 8 MB.
  test("#3411: a still GIF of 9 MB is offered as a picture", async ({ page }) => {
    await openFixture(page, scene);
    await attach(page, "still.gif", await padded("still.gif", 9 * MiB));
    await offeredStill(page);
    await expect(page.getByRole("alert")).toHaveCount(0);
  });

  // The model that takes words only counts a still GIF or WebP as it counts a PNG (#3411):
  // nothing goes until the picture is removed.
  for (const [name, from] of [
    ["logo.png", "assets/brand"],
    ["still.gif", MEDIA],
    ["still.webp", MEDIA],
  ] as const)
    test(`#3411: a ${name} with words for a model that takes no pictures can't be sent`, async ({
      page,
    }) => {
      await openFixture(page, `${scene}&designerimages=off`);
      const { readFile } = await import("node:fs/promises");
      const type = `image/${name.split(".")[1]}`;
      await attach(page, name, { mimeType: type, buffer: await readFile(`${from}/${name}`) });
      const card = page.getByRole("region", { name: "Studio", exact: true });
      await expect(card.locator(".td-reference img")).toBeVisible(READ);
      await card
        .getByRole("textbox", { name: "Describe a theme" })
        .fill("midnight blue with soft gold accents");
      const send = card.getByRole("button", { name: /Apply and save theme|Create and save/ });
      await expect(send).toBeDisabled();
      await card.getByRole("button", { name: "Remove image" }).click();
      await expect(send).toBeEnabled();
    });

  // An imported theme's photo may be a still GIF or WebP (#3411); a theme file never carries a
  // moving one, so an animated photo is refused as before.
  for (const [name, takes] of [
    ["still.gif", true],
    ["still.webp", true],
    ["loop.gif", false],
    ["loop.webp", false],
  ] as const)
    test(`#3411: a theme imported with ${name} as its photo ${takes ? "sets it as a still wallpaper" : "is refused"}`, async ({
      page,
    }) => {
      await openFixture(page, scene);
      await expect(page.locator(".conversation .chat-landscape canvas")).toBeAttached(READ);
      await appearance(page);
      const { readFile } = await import("node:fs/promises");
      const type = `image/${name.split(".")[1]}`;
      const photo = `data:${type};base64,${(await readFile(`${MEDIA}/${name}`)).toString("base64")}`;
      await settingsPage(page).getByRole("button", { name: "Add theme" }).click();
      const dialog = page.getByRole("dialog", { name: "Add theme" });
      await dialog.getByRole("button", { name: "Import JSON" }).click();
      await dialog
        .getByRole("textbox", { name: "Theme JSON" })
        .fill(JSON.stringify({ version: 1, name: "Still sky", colors: { accent: "#abc" }, photo }));
      await dialog.getByRole("button", { name: "Import and apply" }).click();
      if (!takes) {
        await expect(dialog.getByText("Choose a readable PNG or JPEG image.")).toBeVisible(READ);
        return;
      }
      await expect(dialog).toHaveCount(0, READ);
      await escapeSettings(page);
      await expect.poll(() => drawn(page)).toEqual(stillDrawn);
    });

  test("#3353: a moving wallpaper is still there after a reload, and plays", async ({ page }) => {
    await install(page, "loop.webm");
    await page.reload();
    await expect(wall(page)).toHaveAttribute("data-motion-wallpaper", "video", READ);
    await expect(wall(page)).toHaveAttribute("data-playing", "true", READ);
    await plays(page);
  });
});
