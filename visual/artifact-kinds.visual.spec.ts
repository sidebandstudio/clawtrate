// More kinds of file a bot hands over, open in the Work pane (work-pane.md, section 13; #1370,
// F-307, F-117): a table with its header held at the top, JSON laid out, JSON that doesn't parse
// and JSON nested too deep, an SVG drawn as a picture that runs and loads nothing, a recording
// and a video that play only when asked, at the speed chosen last. Dark, at 1440 and phone width.
// The scene is apps/desktop/src/fixture/bot-kinds.ts, all of it made up.
import { test, type Locator, type Page } from "@playwright/test";
import { KINDS_SVG } from "../apps/desktop/src/fixture/bot-kinds.ts";
import {
  contextFor,
  expect,
  openFixture,
  OTTO_DISK,
  pictureOnly,
  pressRowSettled,
  settle,
  SIZES,
} from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;

const open = (page: Page) =>
  openFixture(page, `scene=artifact-kinds&${OTTO_DISK}&panel=closed`, "dark");
const opener = (page: Page, name: string) =>
  page
    .getByTestId("bot-file")
    .filter({ has: page.getByText(name, { exact: true }) })
    .locator(".bot-file-open");
const reader = (page: Page) => page.getByTestId("artifact-reader");

/** Open `name` in the pane and wait for its body, with nothing hovered or focused. */
async function show(page: Page, name: string, body: string) {
  await pressRowSettled(opener(page, name));
  await expect(reader(page)).toHaveAttribute("data-state", "content");
  await expect(reader(page)).toHaveAttribute("data-body", body);
  await rest(page);
}

async function rest(page: Page) {
  await page.mouse.move(0, 0);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await settle(page);
}

/** The pane's player, once it has read its media's length. */
async function loaded(page: Page) {
  const player = reader(page).locator("audio, video");
  await expect
    .poll(() => player.evaluate((media: HTMLMediaElement) => media.readyState), {
      timeout: 15_000,
    })
    .toBeGreaterThanOrEqual(1);
  return player;
}

/** Give the player a frame of a different shape, drawn here without a device. */
async function frame(video: Locator, width: number, height: number) {
  await video.evaluate(
    (element: HTMLVideoElement, size) => {
      const canvas = document.createElement("canvas");
      canvas.width = size.width;
      canvas.height = size.height;
      element.srcObject = canvas.captureStream();
      canvas.getContext("2d")!.fillRect(0, 0, canvas.width, canvas.height);
    },
    { width, height },
  );
  await expect
    .poll(() => video.evaluate((el: HTMLVideoElement) => [el.videoWidth, el.videoHeight]))
    .toEqual([width, height]);
  return () =>
    video.evaluate((element: HTMLVideoElement) => {
      for (const track of (element.srcObject as MediaStream).getTracks()) track.stop();
    });
}

for (const size of [WIDE, PHONE]) {
  test.describe(`artifact kinds ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("#1370: a table file, its first row heading the columns, matches its baseline", async ({
      page,
    }) => {
      await open(page);
      await show(page, "loop-stops.csv", "table");
      await expect(reader(page).locator("thead th")).toHaveText(["stop", "km", "climb_m", "note"]);
      // A quote inside a quoted field, and a line break inside one, read as the file wrote them.
      await expect(reader(page).locator("tbody tr").nth(2).locator("td").nth(3)).toHaveText(
        'Best view, "windy"',
      );
      await expect(page).toHaveScreenshot(`artifact-table-dark-${size.name}.png`);
    });

    test("#1370: JSON laid out and coloured matches its baseline", async ({ page }) => {
      await open(page);
      await show(page, "plan.json", "json");
      await expect(reader(page).locator(".code-view[data-highlighted]")).toBeVisible();
      await expect(reader(page).locator(".code-line").nth(1)).toHaveText(
        /^2\s+"route": "Ridge loop",\s*$/,
      );
      await rest(page);
      await expect(page).toHaveScreenshot(`artifact-json-dark-${size.name}.png`);
    });

    test("#1370: an SVG drawn as a picture matches its baseline", async ({ page }) => {
      await open(page);
      await show(page, "loop-map.svg", "svg");
      const picture = reader(page).locator(".reader-svg img");
      await expect
        .poll(() => picture.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth))
        .toBe(320);
      await rest(page);
      await expect(page).toHaveScreenshot(`artifact-svg-dark-${size.name}.png`);
      // Its More comes with the pointer on it, as any picture's does; on a phone it is there.
      const more = reader(page).locator(".reader-svg .picture-more");
      await expect(more).toHaveCSS("opacity", size.phone ? "1" : "0");
      await picture.hover();
      await expect(more).toHaveCSS("opacity", "1");
    });

    test("#1459: a drawing this device can't draw shows its text under a line that says so", async ({
      page,
    }) => {
      await open(page);
      await show(page, "loop-map.svg", "svg");
      await reader(page)
        .locator(".reader-svg img")
        .evaluate((img) => img.dispatchEvent(new Event("error")));
      await expect(reader(page).getByTestId("artifact-source-only")).toHaveText(
        "This picture couldn't be drawn.",
      );
      await expect(reader(page).locator(".code-view[data-highlighted]")).toContainText("<svg");
      await rest(page);
      await expect(page).toHaveScreenshot(`artifact-svg-undrawn-dark-${size.name}.png`);
    });

    test("#1370 F-117: a recording, with its speed, matches its baseline", async ({ page }) => {
      await open(page);
      await show(page, "trail-tone.wav", "audio");
      await loaded(page);
      await rest(page);
      await expect(page).toHaveScreenshot(`artifact-audio-dark-${size.name}.png`);
    });

    test("#1623: loading and reopening a video keeps the frame and playback speed button in place", async ({
      page,
    }) => {
      await open(page);
      // Measure the new player before the browser reads the local video's dimensions.
      const before = await page.evaluateHandle(() => {
        const seen: number[][] = [];
        let previous: HTMLVideoElement | null = null;
        new MutationObserver((_, observer) => {
          const video = document.querySelector<HTMLVideoElement>(".media-player video");
          if (!video || video === previous) return;
          previous = video;
          const speed = document.querySelector('[data-testid="media-speed"]')!;
          const { width, height, top } = video.getBoundingClientRect();
          seen.push([video.readyState, width, height, speed.getBoundingClientRect().top - top]);
          if (seen.length === 2) observer.disconnect();
        }).observe(document.body, { childList: true, subtree: true });
        return seen;
      });
      await show(page, "ridge-clip.webm", "video");
      const video = await loaded(page);
      const layout = () =>
        video.evaluate((element) => {
          const { width, height, top } = element.getBoundingClientRect();
          const speed = document.querySelector('[data-testid="media-speed"]')!;
          return [width, height, speed.getBoundingClientRect().top - top];
        });
      const loadedSize = await layout();
      await video.evaluate(async (element: HTMLVideoElement) => {
        element.currentTime = element.duration * 0.4;
        await new Promise((done) => element.addEventListener("seeked", done, { once: true }));
      });
      await reader(page).getByRole("button", { name: /^Back/ }).first().click();
      await page
        .getByTestId("sent-in-chat")
        .getByRole("button", { name: /^ridge-clip.webm,/ })
        .click();
      await loaded(page);
      await expect(video).toBeVisible();
      expect(await before.jsonValue()).toEqual([
        [0, ...loadedSize],
        [0, ...loadedSize],
      ]);
      expect(await layout()).toEqual(loadedSize);

      // A portrait frame wider than the pane must still fit without moving the button.
      const stop = await frame(video, 720, 1280);
      await expect(video).toHaveCSS("object-fit", "contain");
      expect(await layout()).toEqual(loadedSize);
      await stop();
    });

    test("#1370 F-117: a video, with its speed, matches its baseline", async ({ page }) => {
      await open(page);
      await show(page, "ridge-clip.webm", "video");
      const video = await loaded(page);
      // All of it is read, so its first frame is drawn, not the player's loading mark.
      await expect
        .poll(() => video.evaluate((media: HTMLMediaElement) => media.readyState), {
          timeout: 15_000,
        })
        .toBe(4);
      // The player takes its loading mark away a moment after that.
      await page.waitForTimeout(2_000);
      await rest(page);
      await expect(page).toHaveScreenshot(`artifact-video-dark-${size.name}.png`);
    });
  });
}

test.describe("artifact kinds states 1440", () => {
  test.use(contextFor(WIDE, "dark"));

  test("#1512: a drawing opened larger has no More, as its menu would be empty", async ({
    page,
  }) => {
    await open(page);
    await show(page, "loop-map.svg", "svg");
    await reader(page).locator(".reader-svg img").click({ button: "right" });
    await expect(page.getByRole("menuitem")).toHaveText(["Open"]);
    await page.getByRole("menuitem", { name: "Open" }).click();
    const view = page.getByTestId("picture-viewer");
    await expect(view.getByRole("button", { name: "Close" })).toBeFocused();
    await expect(view.getByRole("button", { name: "More" })).toHaveCount(0);
    await page.keyboard.press("Shift+F10");
    await expect(page.getByRole("menu")).toHaveCount(0);
  });

  test("#1370: a table past its bounds says how many of how many, and matches its baseline", async ({
    page,
  }) => {
    await open(page);
    await show(page, "readings.csv", "table");
    await expect(reader(page).getByTestId("artifact-cut")).toHaveText(
      "This preview shows the first 499 of 599 rows and 50 of 56 columns, the most it shows; Save and Copy give the whole file.",
    );
    await expect(reader(page).locator("tr")).toHaveCount(500);
    await expect(reader(page).locator("thead th")).toHaveCount(50);
    await expect(reader(page).locator("thead th").first()).toHaveText("reading 1");
    await expect(reader(page).locator("thead th").last()).toHaveText("reading 50");
    await expect(reader(page).locator("tbody tr").first().locator("td")).toHaveCount(50);
    // The picture alone: the text of 500 rows of 50 cells would be a snapshot of 25,000 lines.
    // What it says is held above, by the sentence and the counts.
    await pictureOnly(page).toHaveScreenshot("artifact-table-cut-dark-1440.png");
  });

  test("#1370: JSON that doesn't parse shows as text with no word about it, and matches its baseline", async ({
    page,
  }) => {
    await open(page);
    await show(page, "draft-plan.json", "code");
    await expect(reader(page).getByRole("tablist")).toHaveCount(0);
    await expect(reader(page).getByTestId("artifact-cut")).toHaveCount(0);
    await expect(reader(page).locator(".code-view")).toBeVisible();
    await rest(page);
    await expect(page).toHaveScreenshot("artifact-json-unparsed-dark-1440.png");
  });

  test("#1370: JSON nested too deep shows its source under its sentence, and matches its baseline", async ({
    page,
  }) => {
    await open(page);
    await show(page, "nested.json", "json");
    await expect(reader(page).getByTestId("artifact-source-only")).toHaveText(
      "This file is shown as its source: it nests deeper than 64 levels, more than the preview lays out.",
    );
    await rest(page);
    await expect(page).toHaveScreenshot("artifact-json-deep-dark-1440.png");
  });

  test("F-117: the speed menu matches its baseline", async ({ page }) => {
    await open(page);
    await show(page, "trail-tone.wav", "audio");
    await loaded(page);
    await reader(page).getByRole("button", { name: "Playback speed, 1×" }).click();
    const menu = page.getByRole("menu", { name: "Playback speed" });
    await expect(menu.getByRole("menuitemradio")).toHaveText(["0.5×", "1×", "1.5×", "2×"]);
    await expect(menu.getByRole("menuitemradio", { name: "1×" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await page.mouse.move(0, 0);
    await settle(page);
    await expect(page).toHaveScreenshot("artifact-speed-menu-dark-1440.png");
  });
});

test.describe("artifact kinds behaviour", () => {
  test.use(contextFor(WIDE, "dark"));

  test("#1557: when copying a file open as a table fails, nothing says its text is selected", async ({
    page,
  }) => {
    await open(page);
    await show(page, "loop-stops.csv", "table");
    // Neither of Copy's ways reaches the clipboard.
    await page.evaluate(() => {
      Clipboard.prototype.writeText = () =>
        Promise.reject(new DOMException("Denied", "NotAllowedError"));
      const exec = document.execCommand.bind(document);
      document.execCommand = (command, showUI, value) =>
        command !== "copy" && exec(command, showUI, value);
    });
    await reader(page).getByRole("button", { name: "Copy the text of loop-stops.csv" }).click();
    await expect(page.getByTestId("work-announcer")).toHaveText("Couldn't copy.");
    await expect(reader(page).getByText("Couldn't copy.", { exact: true })).toBeVisible();
    expect(await page.evaluate(() => window.getSelection()?.toString())).toBe("");
  });

  test("#1370: an SVG with a script, an outside picture and an outside stylesheet runs nothing and fetches nothing; inline, the same file would", async ({
    page,
    browser,
  }) => {
    const requests: string[] = [];
    await page.context().route("**/*", (route) => {
      const url = route.request().url();
      if (url.startsWith("http://127.0.0.1:")) return route.continue();
      requests.push(url);
      return route.fulfill({ contentType: "text/plain", body: "reached" });
    });
    await open(page);
    await show(page, "loop-map.svg", "svg");
    const picture = reader(page).locator(".reader-svg img");
    await expect
      .poll(() => picture.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth))
      .toBe(320);
    // Drawn only through an <img> whose address is the bytes the app holds.
    expect(await picture.getAttribute("src")).toMatch(/^data:image\/svg\+xml;base64,/);
    // Its elements are never in the app's document. (Under its message the conversation shows
    // its source as code: text, never elements.)
    await expect(page.locator("svg text, svg image, svg script")).toHaveCount(0);
    expect(await reader(page).innerHTML()).not.toContain("pictures.example");
    // Opened large in the viewer, it is still only an <img>.
    await picture.click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.waitForTimeout(1_000);
    expect(requests).toEqual([]);
    expect(await page.title()).not.toBe("ran");

    // The control: the same file in a document of its own runs its script and fetches.
    const control = await browser.newContext();
    const seen: string[] = [];
    await control.route("**/*", (route) => {
      seen.push(route.request().url());
      return route.fulfill({ contentType: "text/plain", body: "reached" });
    });
    const plain = await control.newPage();
    await plain.setContent(KINDS_SVG.replace(/^<\?xml[^>]*\?>\n/, ""));
    await expect.poll(() => plain.title()).toBe("ran");
    await expect.poll(() => seen.some((url) => url.includes("pictures.example"))).toBe(true);
    await control.close();
  });

  test("#1370: the table's header row stays in view while its body scrolls", async ({ page }) => {
    await open(page);
    await show(page, "readings.csv", "table");
    const box = reader(page).getByTestId("artifact-table");
    const head = box.locator("thead th").first();
    const before = (await head.boundingBox())!;
    await box.evaluate((element) => element.scrollTo(0, 4_000));
    await expect.poll(() => box.evaluate((element) => element.scrollTop)).toBeGreaterThan(1_000);
    const after = (await head.boundingBox())!;
    expect(after.y).toBe(before.y);
    await expect(head).toBeInViewport();
  });

  test("#1623: a wide video keeps its controls above the composer in a short window", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await open(page);
    await show(page, "ridge-clip.webm", "video");
    const video = await loaded(page);
    await reader(page).getByRole("button", { name: "Show in the whole window" }).click();
    const composer = reader(page).locator(".reading-composer");
    await expect(composer).toBeVisible();
    await settle(page);
    const speed = reader(page).getByTestId("media-speed");
    const before = await speed.boundingBox();
    const stop = await frame(video, 1680, 720);
    await expect(video).toBeInViewport({ ratio: 1 });
    await expect(speed).toBeInViewport({ ratio: 1 });
    const after = (await speed.boundingBox())!;
    expect(after).toEqual(before);
    expect(after.y + after.height).toBeLessThanOrEqual((await composer.boundingBox())!.y);
    await speed.click();
    await expect(page.getByRole("menu", { name: "Playback speed" })).toBeInViewport({ ratio: 1 });
    await stop();
  });

  test("F-117: nothing plays until asked; it plays and pauses, its position moves, and the speed chosen is kept for the next one", async ({
    page,
  }) => {
    await open(page);
    await show(page, "trail-tone.wav", "audio");
    const audio = await loaded(page);
    expect(await audio.getAttribute("src")).toMatch(/^data:audio\/wav;base64,/);
    await page.waitForTimeout(500);
    expect(await audio.evaluate((media: HTMLMediaElement) => media.paused)).toBe(true);
    expect(await audio.evaluate((media: HTMLMediaElement) => media.currentTime)).toBe(0);
    expect(await audio.evaluate((media: HTMLMediaElement) => media.duration)).toBeCloseTo(1.5, 1);
    // The position can be moved.
    await audio.evaluate((media: HTMLMediaElement) => (media.currentTime = 0.75));
    await expect
      .poll(() => audio.evaluate((media: HTMLMediaElement) => media.currentTime))
      .toBe(0.75);
    // The speed, from its menu.
    await reader(page).getByRole("button", { name: "Playback speed, 1×" }).click();
    await page.getByRole("menuitemradio", { name: "2×" }).click();
    await expect(reader(page).getByRole("button", { name: "Playback speed, 2×" })).toBeFocused();
    expect(await audio.evaluate((media: HTMLMediaElement) => media.playbackRate)).toBe(2);
    // Plays when asked, and pauses.
    await audio.evaluate((media: HTMLMediaElement) => media.play());
    await expect.poll(() => audio.evaluate((media: HTMLMediaElement) => media.paused)).toBe(false);
    await audio.evaluate((media: HTMLMediaElement) => media.pause());
    expect(await audio.evaluate((media: HTMLMediaElement) => media.paused)).toBe(true);

    // The next one, a video, starts at the speed kept, and doesn't play by itself either.
    await show(page, "ridge-clip.webm", "video");
    const video = await loaded(page);
    expect(await video.getAttribute("src")).toMatch(/^data:video\/webm;base64,/);
    await expect(reader(page).getByRole("button", { name: "Playback speed, 2×" })).toBeVisible();
    expect(await video.evaluate((media: HTMLMediaElement) => media.playbackRate)).toBe(2);
    expect(await video.evaluate((media: HTMLMediaElement) => media.paused)).toBe(true);
    expect(await video.evaluate((media: HTMLMediaElement) => media.autoplay)).toBe(false);
  });
});

test.describe("artifact kinds recording reopened", () => {
  test.use(contextFor(WIDE, "dark"));

  const tone = (page: Page) => reader(page).locator("audio");
  const now = (page: Page) =>
    tone(page).evaluate((media: HTMLMediaElement) => ({
      at: media.currentTime,
      paused: media.paused,
    }));
  const back = async (page: Page) => {
    await reader(page).getByRole("button", { name: /^Back/ }).first().click();
    await expect(reader(page)).toHaveCount(0);
  };
  /** From here on, every position the player shows while it can be seen, frame by frame. */
  const watch = (page: Page) =>
    page.evaluate(() => {
      const seen: number[] = [];
      (window as unknown as { shown: number[] }).shown = seen;
      const frame = () => {
        const media = document.querySelector<HTMLMediaElement>(
          '[data-testid="artifact-reader"] audio',
        );
        if (media && getComputedStyle(media).visibility !== "hidden") seen.push(media.currentTime);
        requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
    });
  const shown = (page: Page) =>
    page.evaluate(() => (window as unknown as { shown: number[] }).shown);
  /** Two positions are the same within a frame: `currentTime` is rounded after a seek. */
  const FRAME = 0.01;
  const near = (actual: number, expected: number) =>
    expect(Math.abs(actual - expected), `${actual} s against ${expected} s`).toBeLessThan(FRAME);
  /**
   * Played at a quarter of its speed from `from`: however long a slow machine takes between steps,
   * the tone (1.5 s, its last tenth the end) moves only a quarter of that, so two seconds' delay
   * moves it half a second. The element's own rate: the app's speed is not changed.
   */
  const playFrom = (page: Page, from: number) =>
    tone(page).evaluate(async (media: HTMLMediaElement, at: number) => {
      media.playbackRate = 0.25;
      media.currentTime = at;
      await new Promise((done) => media.addEventListener("seeked", done, { once: true }));
      await media.play();
    }, from);

  test("F-634: a recording reopens where it was paused or closed, paused, from the conversation and from Sent in chat; played to its end, from the start", async ({
    page,
  }) => {
    await open(page);
    await show(page, "trail-tone.wav", "audio");
    await loaded(page);
    // Played from 0.2 s, then paused: the position kept is the one read as it paused.
    await playFrom(page, 0.2);
    const paused = await tone(page).evaluate((media: HTMLMediaElement) => {
      media.pause();
      return media.currentTime;
    });
    expect(paused).toBeGreaterThanOrEqual(0.2);
    // Short of where the second play starts, on any machine.
    expect(paused).toBeLessThan(0.7);
    await back(page);

    // From its row in the conversation: there, paused, never shown at the start first.
    await watch(page);
    await opener(page, "trail-tone.wav").click();
    await expect.poll(() => shown(page).then((seen) => seen.length)).toBeGreaterThan(5);
    const reopened = await now(page);
    expect(reopened.paused).toBe(true);
    near(reopened.at, paused);
    expect(Math.min(...(await shown(page)))).toBeGreaterThan(paused - FRAME);

    // Closed while it plays: it reopens where it was closed, paused, from Sent in chat too. It
    // plays from 0.8 s, past anywhere the first stopped, and is read just before it closes.
    await playFrom(page, 0.8);
    const playing = await tone(page).evaluate((media: HTMLMediaElement) => ({
      at: media.currentTime,
      paused: media.paused,
    }));
    expect(playing.paused).toBe(false);
    await back(page);
    const row = page
      .getByTestId("sent-in-chat")
      .locator(".file-row")
      .filter({ hasText: "trail-tone.wav" })
      .first();
    await row.click();
    await loaded(page);
    await expect.poll(() => now(page).then((state) => state.at)).toBeGreaterThan(0.8 - FRAME);
    const closed = await now(page);
    expect(closed.paused).toBe(true);
    // Where it was closed: at or past the position read before it closed, never the earlier pause,
    // and short of the end, which would open it from the start.
    expect(closed.at).toBeGreaterThan(playing.at - FRAME);
    expect(closed.at).toBeGreaterThan(paused + 0.1);
    expect(closed.at).toBeLessThan(1.35);

    // Played to its end: it opens from the start.
    await tone(page).evaluate(async (media: HTMLMediaElement) => {
      media.currentTime = 1.2;
      const ended = new Promise((done) => media.addEventListener("ended", done, { once: true }));
      await media.play();
      await ended;
    });
    await back(page);
    await opener(page, "trail-tone.wav").click();
    await loaded(page);
    await page.waitForTimeout(300);
    const restarted = await now(page);
    expect(restarted.paused).toBe(true);
    near(restarted.at, 0);
  });

  test("F-634: a video reopens where it was paused, its frame there from the first", async ({
    page,
  }) => {
    await open(page);
    await show(page, "ridge-clip.webm", "video");
    const video = await loaded(page);
    const length = await video.evaluate((media: HTMLMediaElement) => media.duration);
    expect(Number.isFinite(length)).toBe(true);
    const at = await video.evaluate(async (media: HTMLMediaElement) => {
      media.currentTime = media.duration * 0.4;
      await new Promise((done) => media.addEventListener("seeked", done, { once: true }));
      media.pause();
      return media.currentTime;
    });
    await back(page);
    await opener(page, "ridge-clip.webm").click();
    await loaded(page);
    await expect
      .poll(() =>
        reader(page)
          .locator("video")
          .evaluate((media: HTMLMediaElement) => getComputedStyle(media).visibility),
      )
      .toBe("visible");
    const reopened = await reader(page)
      .locator("video")
      .evaluate((media: HTMLMediaElement) => ({ at: media.currentTime, paused: media.paused }));
    expect(reopened.paused).toBe(true);
    near(reopened.at, at);
  });
});
