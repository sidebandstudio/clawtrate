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
/** Saved themes: a pictured copy of Ocean, a colours-only one and two framings. */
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
  saved("iris", "custom-00112233445566aa", "Wide", {
    scene: "alpine",
    look: { ...DEFAULT_LOOK, depth: "quiet" },
    layout: {
      ...DEFAULT_LAYOUT,
      frame: "right",
      shot: "wide",
      leftFocus: 24,
      rightFocus: 71,
      heightFocus: 58,
    },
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
  await pauseFades(page);
  await settled(page, pictured);
}

async function pauseFades(page: Page) {
  // CSS runs on the browser's clock. Under throttle a whole fade can pass between two reads
  // of the same page time. Pause just the wallpaper fades until finishFades advances them.
  await page.addStyleTag({
    content: `.conversation > :is(.wallpaper-hold[data-fading], [data-arriving]) {
      animation-play-state: paused !important;
    }`,
  });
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
    async function throttle(page: Page) {
      if (rate === 1) return;
      test.slow();
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Emulation.setCPUThrottlingRate", { rate });
    }

    // The reload case exercises a slow cold start as well. For each change, slow
    // the page from just before the first action through the last frame.
    async function openForChange(page: Page, theme: string, mode?: string) {
      await open(page, theme, mode);
      await throttle(page);
    }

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
        await openForChange(page, from);
        const seen = await frames(page, () => pick(page, to));
        pictured(seen);
        // It faded: the picture leaving was held, then faded over the one drawn.
        expect(seen.some((each) => each.held && each.fading && each.fadeAnimation)).toBe(true);
      });

    test("#3586: the theme panel's Save on a pictured theme in use repaints it with no frame without a picture", async ({
      page,
    }) => {
      await openForChange(page, "custom-0123456789abcdef");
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
      await openForChange(page, "ocean");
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
      await throttle(page);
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
      await openForChange(page, "ocean", "system");
      for (const scheme of ["light", "dark"] as const)
        pictured(await frames(page, () => page.emulateMedia({ colorScheme: scheme })));
    });

    test("#3586: another window choosing a theme is followed with no frame without a picture", async ({
      page,
    }) => {
      await openForChange(page, "ocean");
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
      await openForChange(page, "ocean");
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
      await openForChange(page, "ocean");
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
      await openForChange(page, "ocean");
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

async function openPhoto(page: Page) {
  test.slow();
  await open(page, "ocean");
  await setPhoto(page, "still.webp", "My wallpaper");
}

async function setPhoto(page: Page, file: string, name: string) {
  await page.keyboard.press("ControlOrMeta+,");
  const settings = settingsPage(page);
  await settings.getByRole("button", { name: "Appearance", exact: true }).click();
  const picker = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Attach image" }).click();
  await (await picker).setFiles("visual/assets/moving/" + file);
  await page.getByRole("button", { name: "Set wallpaper locally" }).click({ timeout: 60_000 });
  await expect(page.getByText(`Saved ${name} on this device. No image was sent.`)).toBeVisible({
    timeout: 60_000,
  });
  await escapeSettings(page);
  await expect(page.locator(".conversation > .conversation-wallpaper")).toBeAttached({
    timeout: 60_000,
  });
  await settled(page, true);
}

test("#3586: a photo wallpaper to a scene and back: a picture in every frame", async ({ page }) => {
  await openPhoto(page);
  pictured(await frames(page, () => pick(page, "Ocean")));
  pictured(await frames(page, () => pick(page, "My wallpaper")));
});

/** Inspect the first frame of a fade, before the outgoing picture is taken away. */
async function startFade(page: Page, name: string) {
  await pick(page, name);
  await atFade(page);
}

async function atFade(page: Page) {
  for (let step = 0; step < 200; step++) {
    await page.clock.runFor(16);
    if ((await look(page)).fadeAnimation) return;
    await settle(page);
  }
  throw new Error("The picture didn't start fading.");
}

for (const [name, value] of [
  ["forced-colors", "active"],
  ["prefers-contrast", "more"],
  ["prefers-reduced-transparency", "reduce"],
] as const) {
  test(`#3586: ${name} keeps a hidden photo out of the chat when it changes themes`, async ({
    page,
  }) => {
    await openPhoto(page);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Emulation.setEmulatedMedia", { features: [{ name, value }] });
    await expect(page.locator(".conversation > .conversation-wallpaper")).toBeHidden();
    await pick(page, "Plain");
    await expect(page.locator(".conversation > .wallpaper-hold")).toBeHidden();
  });
}

async function makeOpaque(page: Page, name: string) {
  // A saved contrast step can be stricter than the still alone needs.
  await page.evaluate((name) => {
    for (const key of ["clawtrate.saved-themes", "clawtrate.theme-settings"]) {
      const themes = JSON.parse(localStorage.getItem(key)!);
      for (const theme of themes) {
        if (!theme.wallpaper || theme.name !== name) continue;
        theme.wallpaperContrast = "opaque";
        if (theme.layout)
          theme.layout = { ...theme.layout, frame: "left", shot: "wide", heightFocus: 61 };
      }
      localStorage.setItem(key, JSON.stringify(themes));
    }
  }, name);
  await page.reload();
  await pauseFades(page);
  await expect(page.locator(".conversation > .conversation-wallpaper")).toHaveAttribute(
    "data-contrast",
    "opaque",
  );
  await settled(page, true);
}
const opacity = (page: Page) =>
  page.evaluate(() => {
    // Let the theme colours settle without finishing the wallpaper animation.
    for (const animation of document.getAnimations())
      if (animation instanceof CSSTransition) animation.finish();
    const ctx = document.createElement("canvas").getContext("2d")!;
    return ['.msg[data-role="assistant"] .bubble', ".composer-box"].map((selector) => {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = getComputedStyle(
        document.querySelector(".conversation " + selector)!,
      ).backgroundColor;
      ctx.fillRect(0, 0, 1, 1);
      return ctx.getImageData(0, 0, 1, 1).data[3]!;
    });
  });

for (const name of ["Ocean", "Plain"])
  test(`#3586: a photo that needs solid text surfaces keeps them over ${name} until it is gone`, async ({
    page,
  }) => {
    await openPhoto(page);
    await makeOpaque(page, "My wallpaper");
    expect(await opacity(page)).toEqual([255, 255]);
    await startFade(page, name);
    expect(await opacity(page)).toEqual([255, 255]);
    await finishFades(page);
    await settled(page, name !== "Plain");
    if (name === "Ocean") expect((await opacity(page)).every((value) => value < 255)).toBe(true);
  });

/** The still crops and wash as the browser paints them. No light or weather. */
const composition = (page: Page, layer: string) =>
  page.locator(".conversation > " + layer).evaluate((element) =>
    [
      ...element.querySelectorAll(
        ".scene-horizon, .scene-periphery, .scene-portrait, .scene-ground, .scene-middle",
      ),
    ]
      .filter((part) => part.checkVisibility())
      .map((part) => {
        const css = getComputedStyle(part);
        const { x, y, width, height } = part.getBoundingClientRect();
        return [
          part.className,
          x,
          y,
          width,
          height,
          css.backgroundSize,
          css.backgroundPosition,
          css.opacity,
          css.maskImage,
          css.backgroundImage.startsWith("url("),
        ];
      }),
  );

for (const width of [390, 1440])
  for (const kind of ["scene", "photo"]) {
    test(`#3586: a framed ${kind} at ${width} keeps its crops as it leaves`, async ({ page }) => {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      if (kind === "scene") await open(page, "custom-00112233445566ff");
      else await openPhoto(page);
      const before = await composition(
        page,
        kind === "scene" ? ".chat-landscape" : ".conversation-wallpaper",
      );
      expect(before.length).toBeGreaterThan(0);
      await startFade(page, "Ocean");
      expect(await composition(page, ".wallpaper-hold")).toEqual(before);
      expect((await look(page)).leavingMoves).toBe(0);
      await finishFades(page);
      await settled(page, true);
      await expect(page.locator(".conversation > .wallpaper-hold")).toBeEmpty();
    });
  }

test("#4073: every crop shares one drawing until the outgoing frame is gone", async ({ page }) => {
  await open(page, "custom-00112233445566ff");
  const drawings = (frame: string) =>
    page
      .locator(".conversation " + frame)
      .evaluate((node) => [
        ...new Set(
          [
            ...node.querySelectorAll<HTMLElement>(
              ".scene-horizon, .scene-periphery, .scene-portrait, .scene-ground, .scene-middle",
            ),
          ].map((item) => item.style.backgroundImage),
        ),
      ]);
  const current = await drawings(".chat-landscape .scene-frame");
  expect(current.map((image) => image.startsWith('url("blob:'))).toEqual([true]);
  const src = current[0]!.slice(5, -2);
  const readable = () =>
    page.evaluate(async (src) => {
      const image = new Image();
      image.src = src;
      return image.decode().then(
        () => image.naturalWidth,
        () => 0,
      );
    }, src);
  await startFade(page, "Ocean");
  expect(await drawings(".wallpaper-hold .scene-still")).toEqual(current);
  expect(await readable()).toBe(1800);
  await finishFades(page);
  await settled(page, true);
  expect(await readable()).toBe(0);
});

test("#3586: while another photo loads, the first keeps its framing and solid surfaces", async ({
  page,
}) => {
  await openPhoto(page);
  await setPhoto(page, "still.gif", "My wallpaper 2");
  await makeOpaque(page, "My wallpaper 2");
  const before = await composition(page, ".conversation-wallpaper");
  expect(before.length).toBeGreaterThan(0);
  // Keep the new file waiting at decode long enough to see what the old one shows.
  await page.evaluate(() => {
    const decode = window.createImageBitmap.bind(window);
    const gate = new Promise<void>((resolve) =>
      window.addEventListener("read-photo", () => resolve(), { once: true }),
    );
    window.createImageBitmap = new Proxy(decode, {
      async apply(target, receiver, args) {
        await gate;
        return Reflect.apply(target, receiver, args);
      },
    });
  });
  await pick(page, "My wallpaper");
  await page.clock.runFor(48);
  await settle(page);
  const leaving = (await look(page)).held ? ".wallpaper-hold" : ".conversation-wallpaper";
  expect(await composition(page, leaving)).toEqual(before);
  expect(await opacity(page)).toEqual([255, 255]);
  await page.evaluate(() => window.dispatchEvent(new Event("read-photo")));
  await atFade(page);
  expect(await composition(page, ".wallpaper-hold")).toEqual(before);
  expect(await opacity(page)).toEqual([255, 255]);
  await finishFades(page);
  await settled(page, true);
  expect((await opacity(page)).every((value) => value < 255)).toBe(true);
});

test("#3586: interrupting a framed fade midway keeps only the last outgoing crops", async ({
  page,
}) => {
  await open(page, "custom-00112233445566ff");
  const first = await composition(page, ".chat-landscape");
  await startFade(page, "Wide");
  expect(await composition(page, ".wallpaper-hold")).toEqual(first);
  const second = await composition(page, ".chat-landscape");
  expect(second.length).toBeGreaterThan(0);
  expect(second).not.toEqual(first);
  const opacity = await page.locator(".conversation > .wallpaper-hold").evaluate((layer) => {
    const fade = layer.getAnimations()[0]!;
    fade.currentTime = Number(fade.effect!.getTiming().duration) / 2;
    return Number(getComputedStyle(layer).opacity);
  });
  expect(opacity).toBeGreaterThan(0);
  expect(opacity).toBeLessThan(1);
  await startFade(page, "Ocean");
  expect(await composition(page, ".wallpaper-hold")).toEqual(second);
  expect(await look(page)).toMatchObject({ pictures: 2, palette: "ocean", leavingMoves: 0 });
  await finishFades(page);
  await settled(page, true);
  await expect(page.locator(".conversation > .wallpaper-hold")).toBeEmpty();
});

test("#3586: requesting more contrast during the fade hides the leaving photo immediately", async ({
  page,
}) => {
  await openPhoto(page);
  await startFade(page, "Ocean");
  const hold = page.locator(".conversation > .wallpaper-hold");
  await expect(hold).toBeVisible();
  await page.emulateMedia({ contrast: "more" });
  await expect(hold).toBeHidden();
});

test.describe("under reduced motion", () => {
  test.use({ reducedMotion: "reduce" });
  for (const [from, to] of [
    ["ocean", "Lagoon"],
    ["ocean", "Framed"],
    ["custom-00112233445566ff", "Wide"],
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
