// The theme in use changing under the chat: the picture leaving stays until the next one is
// drawn, then they change in one opacity crossfade; under reduced motion it swaps straight. Every
// check steps the page clock one frame at a time across the change and reads each frame: never one
// with no picture between two pictured themes, never more than two pictures or wallpaper canvases,
// nothing moving on the picture leaving, and exactly one picture once it is over. Each fade holds
// its first frame until the check sees it and runs it to its end.
import { test, type Page } from "@playwright/test";
import { THEMES, type Theme as GalleryTheme } from "../packages/ui/src/appearance/themes.ts";
import { savedRecord } from "../packages/ui/src/appearance/theme-file.ts";
import { DEFAULT_LOOK } from "../packages/ui/src/appearance/theme-settings.ts";
import { DEFAULT_LAYOUT } from "../packages/ui/src/appearance/layout.ts";
import {
  contextFor,
  escapeSettings,
  expect,
  NOW,
  OTTO_DISK,
  settingsPage,
  settle,
  SIZES,
} from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const SCENE = `scene=main&${OTTO_DISK}&panel=closed&access=admin&engine=on&designer=on`;
const gallery = (id: string) => THEMES.find((theme) => theme.id === id)!;
const saved = (from: string, id: string, name: string, more: Partial<GalleryTheme> = {}) =>
  savedRecord({ ...gallery(from), id, name, saved: true, ...more });
/** Saved themes: a pictured copy of Ocean, a colours-only one and a framed one. */
const SAVED = [
  saved("ocean", "custom-0123456789abcdef", "Harbour copy", {
    scene: "alpine",
    look: DEFAULT_LOOK,
    alive: gallery("ocean").alive!,
  }),
  saved("iris", "custom-fedcba9876543210", "Plain"),
  saved("lagoon", "custom-00112233445566ff", "Framed", {
    scene: "isle",
    look: DEFAULT_LOOK,
    layout: { ...DEFAULT_LAYOUT, frame: "left" },
  }),
];

test.use(contextFor(WIDE, "dark"));

/** The app on `theme` in use, Extended on, the page clock installed and paused before it loads. */
async function open(page: Page, theme: string, mode = "dark") {
  const pictured = theme !== "custom-fedcba9876543210";
  await page.addInitScript(
    ({ theme, saved }) => {
      if (localStorage.getItem("clawtrate.themes") !== null) return;
      localStorage.setItem("clawtrate.themes", JSON.stringify({ dark: theme, light: theme }));
      localStorage.setItem("clawtrate.extended", "on");
      localStorage.setItem("clawtrate.saved-themes", JSON.stringify(saved));
    },
    { theme, saved: SAVED },
  );
  await page.clock.install({ time: NOW });
  await page.clock.pauseAt(new Date(NOW.getTime() + 1_000));
  await page.goto(`/?${SCENE}&theme=${mode}`);
  await page.locator(".app").waitFor();
  // CSS runs on the browser's clock. Under throttle a whole fade can pass between two reads
  // of the same page time. Pause just the wallpaper fades until finishFades advances them.
  await page.addStyleTag({
    content: `.conversation > :is(.wallpaper-hold[data-fading], [data-arriving]) {
      animation-play-state: paused !important;
    }`,
  });
  await settled(page, pictured);
}

/** What the chat shows in this frame. */
const look = (page: Page) =>
  page.evaluate(() => {
    const chat = document.querySelector(".conversation")!;
    const root = document.documentElement;
    const shown = (element: Element | null | undefined) => !!element?.checkVisibility();
    const layer = chat.querySelector(":scope > .chat-landscape");
    const canvas = layer?.querySelector(":scope > canvas");
    // With a layout the picture shows through the frame's sides.
    const framed =
      root.dataset.sceneFrame !== undefined &&
      [
        ...chat.querySelectorAll(
          ":scope > :is(.chat-landscape, .conversation-wallpaper) .scene-frame :is(.scene-middle, .scene-portrait, .scene-ground, .scene-horizon)",
        ),
      ].some((part) => shown(part) && getComputedStyle(part).backgroundImage.includes("url("));
    const photo = chat.querySelector(":scope > .conversation-wallpaper :is(img, video)");
    const hold = chat.querySelector<HTMLElement>(":scope > .wallpaper-hold");
    const held = hold?.firstElementChild;
    const animations = hold?.getAnimations({ subtree: true }) ?? [];
    const leave = animations.find(
      (each) => (each as CSSAnimation).animationName === "wallpaper-leave",
    );
    const pictures = Number(shown(canvas) || shown(photo) || framed) + Number(shown(held));
    return {
      pictures,
      canvases: chat.querySelectorAll(":scope > :is(.chat-landscape, .wallpaper-hold) canvas")
        .length,
      // Light or weather moving on the picture leaving.
      leavingMoves: animations.filter((each) => each !== leave).length,
      held: !!held,
      fading: hold?.dataset.fading !== undefined,
      fadeAnimation: leave !== undefined,
      arriving: !!chat.querySelector(":scope > [data-arriving]"),
      palette: root.dataset.palette,
    };
  });
type Look = Awaited<ReturnType<typeof look>>;

/** Every fade on the wallpaper run to its end: the state it settles in. */
const finishFades = (page: Page) =>
  page.evaluate(() => {
    for (const each of document.querySelectorAll(
      ".conversation > :is(.wallpaper-hold, [data-arriving])",
    ))
      for (const animation of each.getAnimations()) animation.finish();
  });

/**
 * The frames after `act`, read one page-clock frame at a time until nothing is held or arriving
 * and a picture is drawn (or none is coming). A fade that has started is finished, not waited for.
 */
async function frames(page: Page, act: () => Promise<void>, picture = true) {
  const seen: Look[] = [await look(page)];
  await act();
  seen.push(await look(page));
  // A guard against a change that never settles, not a limit on the fade: fades are finished.
  for (let step = 0; step < 200; step++) {
    await page.clock.runFor(16);
    const now = await look(page);
    seen.push(now);
    if (now.fading || now.arriving) await finishFades(page);
    else if (!now.held && (picture ? now.pictures === 1 : true) && step > 2) break;
    // A framed picture is encoded off the page clock. Let the browser paint before advancing
    // that clock again, or the whole second the picture is held can pass during one encoding.
    else if (now.held || !now.pictures) await settle(page);
  }
  return seen;
}
/** The page drawn as it opens: its picture shown, when it has one, and nothing held. */
async function settled(page: Page, picture: boolean) {
  const seen = await frames(page, async () => {}, picture);
  expect(seen.at(-1)!.pictures).toBe(picture ? 1 : 0);
}

/** The theme picker: `name` chosen from it, over the chat. */
async function pick(page: Page, name: string) {
  await page.keyboard.press("ControlOrMeta+Shift+y");
  const option = page.getByRole("option", { name: new RegExp(`^${name}(, Current)?$`) });
  await expect(option).toBeVisible();
  await option.click();
}

/** Between two pictured themes: always a picture, at most two, nothing moving on the one leaving. */
function pictured(seen: Look[]) {
  expect(
    seen.map((each) => each.pictures),
    "pictures in each frame",
  ).not.toContain(0);
  expect(Math.max(...seen.map((each) => each.pictures))).toBeLessThanOrEqual(2);
  expect(Math.max(...seen.map((each) => each.canvases))).toBeLessThanOrEqual(2);
  expect(Math.max(...seen.map((each) => each.leavingMoves))).toBe(0);
  const last = seen.at(-1)!;
  expect(last).toMatchObject({ pictures: 1, held: false, fading: false, arriving: false });
  expect(last.canvases).toBeLessThanOrEqual(1);
}

for (const rate of [1, 6, 30]) {
  test.describe(`at ${rate}x CPU`, () => {
    test.beforeEach(async ({ page }) => {
      if (rate === 1) return;
      test.slow();
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Emulation.setCPUThrottlingRate", { rate });
    });

    for (const [from, to] of [
      ["ocean", "Lagoon"],
      ["custom-0123456789abcdef", "Lagoon"],
      ["lagoon", "Harbour copy"],
      ["ocean", "Framed"],
      ["custom-00112233445566ff", "Ocean"],
    ] as const)
      test(`#3586: from ${from} to ${to}, the picture leaving stays until the next is drawn and fades out over it`, async ({
        page,
      }) => {
        await open(page, from);
        const seen = await frames(page, () => pick(page, to));
        pictured(seen);
        // It faded: the picture leaving was held, then faded over the one drawn.
        expect(seen.some((each) => each.held && each.fading && each.fadeAnimation)).toBe(true);
      });

    test("#3586: the theme panel's Save on a pictured theme in use repaints it with no frame without a picture", async ({
      page,
    }) => {
      await open(page, "custom-0123456789abcdef");
      await page.keyboard.press("ControlOrMeta+Shift+E");
      const editor = page.getByTestId("theme-panel");
      await expect(editor.getByRole("heading", { name: "Edit theme" })).toBeVisible();
      await editor.getByLabel("Accent color").fill("#d94f8a");
      await settled(page, true);
      const seen = await frames(page, () =>
        editor.getByRole("button", { name: "Save theme" }).click(),
      );
      pictured(seen);
      expect(seen.some((each) => each.held && each.fading && each.fadeAnimation)).toBe(true);
    });

    test("#3586: Customize a copy's Save keeps the picture until the copy's own is drawn", async ({
      page,
    }) => {
      await open(page, "ocean");
      await page.keyboard.press("ControlOrMeta+Shift+E");
      const editor = page.getByTestId("theme-panel");
      await expect(editor.getByRole("heading", { name: "Customize a copy" })).toBeVisible();
      await editor.getByLabel("Accent color").fill("#d94f8a");
      await settled(page, true);
      const seen = await frames(page, () =>
        editor.getByRole("button", { name: "Save theme" }).click(),
      );
      pictured(seen);
      expect(seen.some((each) => each.held && each.fading && each.fadeAnimation)).toBe(true);
    });

    test("#3586: a reload shows the picture as before, with nothing held and no fade", async ({
      page,
    }) => {
      await open(page, "ocean");
      await page.reload();
      await page.locator(".app").waitFor();
      const seen = await frames(page, async () => {});
      expect(
        seen.some((each) => each.held || each.fading || each.fadeAnimation || each.arriving),
      ).toBe(false);
      expect(seen.at(-1)!.pictures).toBe(1);
    });

    test("#3586: light to dark by the system, and back, never shows the chat without its picture", async ({
      page,
    }) => {
      await page.emulateMedia({ colorScheme: "dark" });
      await open(page, "ocean", "system");
      for (const scheme of ["light", "dark"] as const)
        pictured(await frames(page, () => page.emulateMedia({ colorScheme: scheme })));
    });

    test("#3586: another window choosing a theme is followed with no frame without a picture", async ({
      page,
    }) => {
      await open(page, "ocean");
      const other = await page.context().newPage();
      await other.clock.install({ time: NOW });
      await other.goto(`/?${SCENE}&theme=dark`);
      await other.locator(".app").waitFor();
      pictured(await frames(page, () => pick(other, "Lagoon")));
      expect((await look(page)).palette).toBe("lagoon");
      await other.close();
    });

    test("#3586: a second change one frame in ends on the last one chosen, with at most two pictures", async ({
      page,
    }) => {
      await open(page, "ocean");
      const seen = await frames(page, async () => {
        await pick(page, "Lagoon");
        await page.clock.runFor(16);
        await pick(page, "Iris");
      });
      pictured(seen);
      expect(seen.at(-1)!.palette).toBe("iris");
    });

    test("#3586: a second change while the first is fading ends on it, with at most two pictures", async ({
      page,
    }) => {
      await open(page, "ocean");
      await pick(page, "Lagoon");
      const before: Look[] = [];
      for (let step = 0; step < 200; step++) {
        await page.clock.runFor(16);
        const now = await look(page);
        before.push(now);
        if (now.fading && now.fadeAnimation) break;
      }
      expect(before.at(-1)).toMatchObject({ fading: true, fadeAnimation: true });
      const seen = await frames(page, () => pick(page, "Iris"));
      pictured([...before, ...seen]);
      expect(seen.at(-1)!.palette).toBe("iris");
    });

    test("#3586: a pictured theme to a colours-only one: the picture fades out and nothing comes in; and back, it fades in", async ({
      page,
    }) => {
      await open(page, "ocean");
      const out = await frames(page, () => pick(page, "Plain"), false);
      // The picture is there until it fades: no frame without it before the fade starts.
      const fadeStarts = out.findIndex((each) => each.fading && each.fadeAnimation);
      expect(fadeStarts).toBeGreaterThan(0);
      expect(out.slice(0, fadeStarts + 1).map((each) => each.pictures)).not.toContain(0);
      expect(out.at(-1)).toMatchObject({ pictures: 0, held: false, canvases: 0 });
      const back = await frames(page, () => pick(page, "Ocean"));
      expect(back.some((each) => each.arriving)).toBe(true);
      expect(back.at(-1)).toMatchObject({ pictures: 1, held: false, arriving: false });
    });
  });
}

test("#3586: a photo wallpaper to a scene and back: a picture in every frame", async ({ page }) => {
  test.slow();
  await open(page, "ocean");
  await page.keyboard.press("ControlOrMeta+,");
  const settings = settingsPage(page);
  await settings.getByRole("button", { name: "Appearance", exact: true }).click();
  const picker = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Attach image" }).click();
  await (await picker).setFiles("visual/assets/moving/still.webp");
  await page.getByRole("button", { name: "Set wallpaper locally" }).click({ timeout: 60_000 });
  await expect(page.getByText("Saved My wallpaper on this device. No image was sent.")).toBeVisible(
    { timeout: 60_000 },
  );
  await escapeSettings(page);
  await expect(page.locator(".conversation > .conversation-wallpaper")).toBeAttached({
    timeout: 60_000,
  });
  await settled(page, true);
  pictured(await frames(page, () => pick(page, "Ocean")));
  pictured(await frames(page, () => pick(page, "My wallpaper")));
});

test.describe("under reduced motion", () => {
  test.use({ reducedMotion: "reduce" });
  for (const [from, to] of [
    ["ocean", "Lagoon"],
    ["ocean", "Framed"],
  ] as const)
    test(`#3586: from ${from} to ${to} it swaps straight, with no fade and no frame without a picture`, async ({
      page,
    }) => {
      await open(page, from);
      const seen = await frames(page, () => pick(page, to));
      pictured(seen);
      expect(seen.some((each) => each.fading || each.fadeAnimation || each.arriving)).toBe(false);
    });

  test("#3586: a colours-only theme to a pictured one: the picture comes in at once", async ({
    page,
  }) => {
    await open(page, "custom-fedcba9876543210");
    const seen = await frames(page, () => pick(page, "Ocean"));
    expect(seen.some((each) => each.fading || each.fadeAnimation || each.arriving)).toBe(false);
    expect(seen.at(-1)).toMatchObject({ pictures: 1, held: false });
  });
});

test("#3586: with Settings over the chat nothing is held, and closing it shows the new picture", async ({
  page,
}) => {
  await open(page, "ocean");
  await page.keyboard.press("ControlOrMeta+,");
  const settings = settingsPage(page);
  await settings.getByRole("button", { name: "Appearance", exact: true }).click();
  const use = settings.getByRole("button", { name: "Use Lagoon", exact: true });
  await use.scrollIntoViewIfNeeded();
  await use.click();
  expect((await look(page)).held).toBe(false);
  await escapeSettings(page);
  const seen = await frames(page, async () => {});
  expect(seen.some((each) => each.held)).toBe(false);
  expect(seen.at(-1)).toMatchObject({ pictures: 1, palette: "lagoon" });
});
