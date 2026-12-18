// A person's own moving wallpaper (#3353), attached in Settings › Appearance and set on this device:
// a WebM video plays behind the chat in Full framing; an animated GIF and WebP play in every
// framing; each holds on one frame while Settings or a file in the whole window covers the chat,
// the window is hidden, or less motion, more contrast or Motion Off is asked for, and plays again
// after. A file over a limit is refused with its own line, and an exported theme says it carries a
// still frame. Every check here waits on a mark (`data-playing`) and the video's own state, never
// on a time. The media are made here from ffmpeg's gradients (visual/assets/moving/make.sh).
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

async function setLocally(page: Page) {
  await page.getByRole("button", { name: "Set wallpaper locally" }).click(READ);
  await expect(page.getByText("Saved My wallpaper on this device. No image was sent.")).toBeVisible(
    READ,
  );
  await escapeSettings(page);
  await expect(wall(page)).toHaveAttribute("data-playing", "true", READ);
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

/** Marks the wallpaper's `part`, its video or its picture, and notes if it ever leaves the page. */
const mark = (page: Page, part: string) =>
  wall(page)
    .locator(part)
    .evaluate((element) => {
      const seen = window as unknown as { marked: Element; detached: boolean; watching?: true };
      seen.marked = element;
      seen.detached = false;
      if (seen.watching) return;
      seen.watching = true;
      new MutationObserver(() => {
        if (!seen.marked.isConnected) seen.detached = true;
      }).observe(document.body, { childList: true, subtree: true });
    });

/** Whether the wallpaper's `part` is still the marked element, which never left the page. */
const marked = (page: Page, part: string) =>
  wall(page)
    .locator(part)
    .evaluate((element) => {
      const seen = window as unknown as { marked: Element; detached: boolean };
      return element === seen.marked && !seen.detached;
    });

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
      await mark(page, "video");
      await adjustScene(page, "Motion", "Off");
      await expect(page.locator("html")).toHaveAttribute("data-scene-motion", "still");
      // The wallpaper stays up across the save: the same video, held where it is (#3413).
      expect(await marked(page, "video")).toBe(true);
      await slowed(page, rate, () => held(page));
      // A video plays at its own speed whatever the pace: Lively plays it as Gentle does.
      await adjustScene(page, "Motion", "Lively");
      await expect(page.locator("html")).toHaveAttribute("data-scene-motion", "lively");
      expect(await marked(page, "video")).toBe(true);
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

  for (const rate of [6, 30])
    test(`#3413: a save in Adjust keeps the moving wallpaper up, through two saves in a row, a held frame under less motion and a side framing's still, at ${rate}x`, async ({
      page,
    }) => {
      if (rate === 30) test.slow();
      const html = page.locator("html");
      await install(page, "loop.webm");
      await slowed(page, rate, () => plays(page));
      await mark(page, "video");
      // A second save straight after the first: it plays on, still the same video.
      await adjustScene(page, "Motion", "Off");
      await adjustScene(page, "Motion", "Lively");
      await expect(html).toHaveAttribute("data-scene-motion", "lively");
      expect(await marked(page, "video")).toBe(true);
      await slowed(page, rate, () => plays(page));
      // Under less motion it holds one frame, and a save keeps that same frame.
      await page.emulateMedia({ reducedMotion: "reduce" });
      await slowed(page, rate, () => held(page));
      const at = (await video(page)).time;
      await adjustScene(page, "Motion", "Gentle");
      await expect(html).toHaveAttribute("data-scene-motion", "slow");
      expect(await marked(page, "video")).toBe(true);
      await slowed(page, rate, async () => {
        await held(page);
        expect((await video(page)).time).toBe(at);
      });
      // A side framing shows the still frame, which stays up across a save the same way.
      await page.emulateMedia({ reducedMotion: "no-preference" });
      await adjustScene(page, "Framing", "Left");
      await expect(html).toHaveAttribute("data-scene-frame", "left");
      await mark(page, ":scope > img");
      await adjustScene(page, "Motion", "Off");
      await expect(html).toHaveAttribute("data-scene-motion", "still");
      await slowed(page, rate, async () => {
        await expect(wall(page)).toHaveAttribute("data-playing", "false");
        expect(await marked(page, ":scope > img")).toBe(true);
      });
    });

  for (const rate of [6, 30])
    test(`#3413: back in Full framing after a side one, the video goes on from where it was, not from its start, at ${rate}x`, async ({
      page,
    }) => {
      if (rate === 30) test.slow();
      const html = page.locator("html");
      await install(page, "loop.webm");
      await slowed(page, rate, () => plays(page));
      // Held, so neither video can move on by itself: the new one's place is only what it was given.
      await page.emulateMedia({ reducedMotion: "reduce" });
      await slowed(page, rate, () => held(page));
      const was = (await video(page)).time;
      expect(was).toBeGreaterThan(0);
      await adjustScene(page, "Framing", "Left");
      await expect(html).toHaveAttribute("data-scene-frame", "left");
      await expect(wall(page).locator("video")).toHaveCount(0);
      await adjustScene(page, "Framing", "Full");
      await expect(html).toHaveAttribute("data-scene-frame", "full");
      await slowed(page, rate, async () => {
        await held(page);
        expect((await video(page)).time).toBeGreaterThanOrEqual(was);
      });
    });

  test("#3353: a moving wallpaper is still there after a reload, and plays", async ({ page }) => {
    await install(page, "loop.webm");
    await page.reload();
    await expect(wall(page)).toHaveAttribute("data-motion-wallpaper", "video", READ);
    await expect(wall(page)).toHaveAttribute("data-playing", "true", READ);
    await plays(page);
  });
});
