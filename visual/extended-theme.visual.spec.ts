import { test, type Page } from "@playwright/test";
import type { ClawtrateState } from "../packages/core/src/index.ts";
import {
  contextFor,
  enableExtended,
  expect,
  openFixture,
  reloadFixture,
  OTTO_DISK,
  settingsPage,
  SIZES,
  THEMES,
} from "./fixture.ts";

const scene = `scene=main&${OTTO_DISK}&panel=closed&engine=on`;
const wallpaper = (page: Page) => page.locator(".chat-landscape canvas");
const toggle = (page: Page) => page.getByRole("switch", { name: "Extended theme" });

async function appearance(page: Page) {
  await page.keyboard.press("ControlOrMeta+,");
  await settingsPage(page).getByRole("button", { name: "Appearance", exact: true }).click();
  await expect(toggle(page)).toBeVisible();
}

test("Extended gives both sides room and uses a quieter scene before making replies opaque", async ({
  page,
}) => {
  await enableExtended(page);
  await openFixture(page, scene + "&access=admin");
  await expect(wallpaper(page)).toBeVisible();
  await expect(page.locator(".turn + .turn").first()).toHaveCSS("margin-top", "16px");
  const reply = page.locator('.msg[data-role="assistant"] .bubble').last();
  await expect(reply).toHaveCSS("padding", "10px 15px");
  await expect(reply).toHaveCSS("border-radius", "24px");
  await expect(page.locator('.msg[data-role="user"] .bubble').last()).toHaveCSS(
    "border-radius",
    "24px",
  );
  await expect(page.locator(".composer-box")).toHaveCSS("border-radius", "29px");
  await appearance(page);
  await page.getByRole("button", { name: "Use Iris", exact: true }).click();
  await page.keyboard.press("Escape");
  const layer = page.locator(".chat-landscape");
  await expect(layer).toHaveAttribute("data-contrast", "quiet");
  await expect(layer).toHaveCSS("--scene-tint", "80%");
  await expect(layer).not.toHaveAttribute("data-solid", "");
  // The switch's colour fade is over once its class is gone.
  await expect(page.locator("html")).not.toHaveClass(/(^|\s)ts-switching(\s|$)/);
  await expect(reply).toHaveCSS("background-color", /0.94/);
});

test("the local switch works without Studio, persists and can be undone", async ({ page }) => {
  await enableExtended(page);
  await openFixture(page, scene);
  await expect(wallpaper(page)).toBeVisible();
  await appearance(page);
  await expect(toggle(page)).toBeChecked();
  await expect(toggle(page)).toHaveAccessibleDescription("Wallpaper, chat and sidebars");
  await toggle(page).click();
  await expect(toggle(page)).toHaveAccessibleDescription("Colors only");
  await expect(wallpaper(page)).toHaveCount(0);
  await reloadFixture(page);
  await appearance(page);
  await expect(toggle(page)).not.toBeChecked();
  await toggle(page).click();
  await page.getByRole("button", { name: "Undo extended style", exact: true }).click();
  await expect(toggle(page)).not.toBeChecked();
});

test("switching while designing stops the question and Undo restores the style", async ({
  page,
}) => {
  await enableExtended(page);
  await openFixture(page, scene + "&designer=on");
  await appearance(page);
  const studio = page.getByRole("region", { name: "Studio", exact: true });
  const prompt = studio.getByRole("textbox", { name: "Describe a theme" });
  for (const on of [true, false]) {
    await prompt.fill("a quiet shoreline");
    await prompt.press("Enter");
    await expect(
      studio.getByText(on ? "Designing theme" : "Designing colors", { exact: true }),
    ).toBeVisible();
    await toggle(page).click();
    await expect(studio.getByText("Stopped designing the theme")).toBeVisible();
    await expect(studio.getByRole("button", { name: "Stop creating theme" })).toHaveCount(0);
    await expect(prompt).toHaveValue("a quiet shoreline");
    await expect(toggle(page)).toBeChecked({ checked: !on });
  }
  await studio.getByRole("button", { name: "Undo extended style", exact: true }).click();
  await expect(toggle(page)).not.toBeChecked();
  await studio.getByRole("button", { name: "Undo colors only", exact: true }).click();
  await expect(toggle(page)).toBeChecked();
});

test("the scene sleeps while hidden and stays out of high contrast", async ({ page }) => {
  await enableExtended(page);
  await openFixture(page, scene, "light");
  const art = wallpaper(page);
  await expect(art).toBeVisible();
  const original = await art.elementHandle();
  await appearance(page);
  await expect(art).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(art).toBeVisible();
  expect(await art.evaluate((canvas, earlier) => canvas === earlier, original)).toBe(true);
  const hide = (hidden: boolean) =>
    page.evaluate((value) => {
      Object.defineProperty(document, "hidden", { configurable: true, value });
      document.dispatchEvent(new Event("visibilitychange"));
    }, hidden);
  await hide(true);
  await expect(art).toHaveCount(0);
  await hide(false);
  await expect(art).toBeVisible();
  expect(await art.evaluate((canvas, earlier) => canvas === earlier, original)).toBe(true);
  await page.emulateMedia({ contrast: "more" });
  await expect(art).toHaveCount(0);
  await page.emulateMedia({ contrast: "no-preference" });
  await expect(art).toBeVisible();
});

test("a failed canvas leaves the switch off and the chat usable", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("clawtrate.extended", "off");
    const get = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = new Proxy(get, {
      apply(target, canvas, args) {
        return canvas.width === 1800 ? null : Reflect.apply(target, canvas, args);
      },
    });
  });
  await openFixture(page, scene + "&designer=on");
  await appearance(page);
  await toggle(page).click();
  await expect(page.getByRole("alert")).toHaveText(
    "Studio couldn’t render this wallpaper. Your theme is unchanged. Try a simpler scene or turn Extended theme off.",
  );
  await expect(toggle(page)).not.toBeChecked();
  await expect(wallpaper(page)).toHaveCount(0);
});

test.describe("the Extended switch on a phone", () => {
  test.use(contextFor(SIZES.find((size) => size.name === "phone")!));
  for (const rate of [6, 30]) {
    test(`only the thumb travels and Reduce Motion holds its final pose at ${rate}x CPU`, async ({
      page,
    }) => {
      await enableExtended(page);
      await openFixture(page, scene + "&designer=on");
      await expect(wallpaper(page)).toBeVisible();
      await appearance(page);
      const client = await page.context().newCDPSession(page);
      await client.send("Emulation.setCPUThrottlingRate", { rate });
      const thumb = () =>
        toggle(page)
          .locator(".td-track")
          .evaluate((track) => {
            const css = getComputedStyle(track, "::after");
            return [css.transitionProperty, css.transitionDuration, css.transform];
          });
      await expect(toggle(page)).toHaveAccessibleDescription("Wallpaper, chat and sidebars");
      await expect(page.locator("#td-extended-help")).toBeHidden();
      expect(await thumb()).toEqual(["transform", "0.16s", "matrix(1, 0, 0, 1, 14, 0)"]);
      await page.emulateMedia({ reducedMotion: "reduce" });
      await toggle(page).click();
      expect((await thumb()).slice(1)).toEqual(["0s", "none"]);
      await toggle(page).click();
      expect((await thumb()).slice(1)).toEqual(["0s", "matrix(1, 0, 0, 1, 14, 0)"]);
      expect(
        await page
          .locator(".td-extended")
          .evaluate((el) => el.getAnimations({ subtree: true }).length),
      ).toBe(0);
    });
  }
});

const notice = (page: Page) => page.getByTestId("rail-notice");

test("the transcript and composer paint first, and resize and reload reuse the scene check", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const root = () => document.documentElement.dataset;
    function ready() {
      if (
        document.querySelector<HTMLElement>('[data-testid="transcript"] .msg')?.offsetHeight &&
        document.querySelector<HTMLElement>(".composer-input")?.offsetHeight
      )
        root().chatPaint = "yes";
      else requestAnimationFrame(ready);
    }
    requestAnimationFrame(ready);
    const canvas = HTMLCanvasElement.prototype;
    canvas.getContext = new Proxy(canvas.getContext, {
      apply(target, node, args) {
        if (node.width === 1800 && node.height === 1200) {
          root().firstDraw ??= root().chatPaint ?? "early";
          root().draws = String(Number(root().draws ?? 0) + 1);
        }
        return Reflect.apply(target, node, args);
      },
    });
    const context = CanvasRenderingContext2D.prototype;
    context.getImageData = new Proxy(context.getImageData, {
      apply(target, ctx, args) {
        if (ctx.canvas.width === 1800) root().scans = String(Number(root().scans ?? 0) + 1);
        return Reflect.apply(target, ctx, args);
      },
    });
  });
  await enableExtended(page);
  await openFixture(page, scene + "&access=admin");
  const root = page.locator("html");
  await expect(wallpaper(page)).toBeVisible();
  await expect(root).toHaveAttribute("data-first-draw", "yes");
  await expect(root).toHaveAttribute("data-scans", "1");
  const first = await wallpaper(page).elementHandle();
  for (const width of [1320, 880, 390, 1440]) {
    await page.setViewportSize({ width, height: 850 });
    await page.evaluate(
      () =>
        new Promise<void>((done) =>
          requestAnimationFrame(() => requestAnimationFrame(() => done())),
        ),
    );
    expect(await wallpaper(page).evaluate((node, before) => node === before, first)).toBe(true);
  }
  await expect(root).toHaveAttribute("data-draws", "1");
  await expect(notice(page)).toHaveCount(0);
  await page.reload();
  await expect(wallpaper(page)).toBeVisible();
  await expect(root).toHaveAttribute("data-draws", "1");
  await expect(root).not.toHaveAttribute("data-scans", /.+/);
  await expect(notice(page)).toHaveCount(0);
  await page.evaluate(() => localStorage.setItem("clawtrate.scene-contrast", '["corrupt"]'));
  await page.reload();
  await expect(wallpaper(page)).toBeVisible();
  await expect(root).toHaveAttribute("data-scans", "1");
});

for (const mode of ["dark", "light"] as const) {
  test(`Clawtrate opens plain in ${mode}, the gallery follows its theme and a switch choice survives reload`, async ({
    page,
  }) => {
    await page.addInitScript(() => localStorage.setItem("clawtrate.panel", "closed"));
    await openFixture(page, scene + "&access=admin", mode);
    const root = page.locator("html");
    const choice = () => page.evaluate(() => localStorage.getItem("clawtrate.extended"));
    await expect(page.getByTestId("transcript")).toBeVisible();
    await expect(page.locator(".conversation-wallpaper, .chat-landscape")).toHaveCount(0);
    await expect(root).not.toHaveAttribute("data-look-font", /.+/);
    await expect(page.locator('.msg[data-role="assistant"] .bubble').last()).toHaveCSS(
      "padding",
      "6px 0px",
    );
    await expect(page.locator('.msg[data-role="user"] .bubble').last()).toHaveCSS(
      "padding",
      "9px 14px",
    );
    await expect(page.locator(".composer-box")).toHaveCSS("border-radius", "24px");
    await appearance(page);
    await expect(toggle(page)).not.toBeChecked();
    await expect(toggle(page)).toHaveAccessibleDescription("Colors only");
    await page.getByRole("button", { name: "Use Iris", exact: true }).click();
    await expect(toggle(page)).toBeChecked();
    await page.keyboard.press("Escape");
    await expect(wallpaper(page)).toBeVisible();
    await expect(notice(page)).toHaveCount(0);
    await appearance(page);
    await page.getByRole("button", { name: "Use Clawtrate", exact: true }).click();
    await expect(toggle(page)).not.toBeChecked();
    expect(await choice()).toBeNull();
    await toggle(page).click();
    expect(await choice()).toBe("on");
    await page.reload();
    await expect(wallpaper(page)).toBeVisible();
    await expect(notice(page)).toHaveCount(0);
    expect(await page.evaluate(() => localStorage.getItem("clawtrate.scene-notice"))).toBeNull();
  });
}

async function installPicture(page: Page) {
  const choose = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Attach image" }).click();
  await (await choose).setFiles("assets/brand/logo.png");
  await page.getByRole("button", { name: "Set wallpaper locally" }).click();
  await expect(
    page.getByText("Saved My wallpaper on this device. No image was sent."),
  ).toBeVisible();
}

test("#6374: over a person's own picture, the Context line stands on the date's ground and in the middle", async ({
  page,
}) => {
  await openFixture(page, scene + "&designer=on");
  await appearance(page);
  await installPicture(page);
  await page.keyboard.press("Escape");
  await expect(page.locator(".conversation > .conversation-wallpaper")).toBeVisible();
  const seen = (node: Element) => {
    const { left, width, top, bottom } = node.getBoundingClientRect();
    return {
      ground: getComputedStyle(node).backgroundColor,
      middle: Math.round(left + width / 2),
      top,
      bottom,
    };
  };
  const chat = page.getByTestId("transcript");
  await expect(chat.getByTestId("task-context")).toContainText("Context:");
  const context = await chat.getByTestId("task-context").evaluate(seen);
  const date = await chat.locator(".stamp").first().evaluate(seen);
  expect(date.ground).not.toBe("rgba(0, 0, 0, 0)");
  expect(context.ground).toBe(date.ground);
  expect(Math.abs(context.middle - date.middle)).toBeLessThanOrEqual(1);
  expect(context.bottom).toBeLessThan(date.top);
});

/** A wide Mac window, and the smallest one it can be made. */
const WINDOWS = [SIZES[0]!, { name: "900", width: 900, height: 560 }];

for (const theme of THEMES)
  test(`#6384: over a person's own picture in ${theme}, thinking, a failed refresh and what is kept stand on the date's opaque ground, wide and narrow`, async ({
    page,
  }) => {
    await openFixture(page, scene + "&designer=on", theme);
    await appearance(page);
    await installPicture(page);
    const ground = (of: string) =>
      page
        .locator(of)
        .first()
        .evaluate((node) => {
          let opacity = 1;
          for (let at: Element | null = node; at; at = at.parentElement)
            opacity *= Number(getComputedStyle(at).opacity);
          return { color: getComputedStyle(node).backgroundColor, opacity };
        });
    const same = async (of: string, prepare?: () => Promise<void>, use?: () => Promise<void>) => {
      for (const { name, ...size } of WINDOWS)
        await test.step(`${of} at ${name}`, async () => {
          await page.setViewportSize(size);
          await prepare?.();
          await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
          await expect(page.locator(".conversation > .conversation-wallpaper")).toBeVisible();
          await expect(page.locator(of).first()).toBeVisible();
          const date = await ground(".conversation .stamp");
          // Computed colors name an alpha only when it is below one.
          expect(date.color).toMatch(/^rgb\(/);
          expect(date.opacity).toBe(1);
          // A thought fades in as it opens.
          await expect.poll(() => ground(of), of).toEqual(date);
          await use?.();
        });
    };
    await openFixture(page, "scene=run-reasoning&thinking=show&panel=closed&engine=on", theme);
    await same(".status-thought");
    await openFixture(page, "scene=actions-long&thinking=show&panel=closed&engine=on", theme);
    await page.locator(".thought > summary").first().click();
    await same(".thought-body");

    await openFixture(page, scene, theme);
    type State = Pick<ClawtrateState, "transcripts" | "connection">;
    const change = (what: "refresh" | "away") =>
      page.evaluate((what) => {
        const { clawtrateFixture } = window as unknown as {
          clawtrateFixture: { setState(update: (state: State) => State): void };
        };
        clawtrateFixture.setState((state) => ({
          ...state,
          ...(what === "refresh" && {
            transcripts: Object.fromEntries(
              Object.entries(state.transcripts).map(([key, transcript]) => [
                key,
                { ...transcript!, status: "error" as const, error: "No answer." },
              ]),
            ),
          }),
          ...(what === "away" && {
            connection: { ...state.connection, engine: true, status: "reconnecting" as const },
          }),
        }));
      }, what);
    const note = page.locator(".load-note");
    await same(
      ".load-note",
      () => change("refresh"),
      async () => {
        await note.getByRole("button", { name: "Try again" }).click();
        await expect(note).toHaveCount(0);
      },
    );
    await change("away");
    await same(".saved-wait .other-wrap");
  });

test("setting a local picture enables Extended and one Undo restores both the theme and Colors only", async ({
  page,
}) => {
  await openFixture(page, scene + "&designer=on");
  await appearance(page);
  await expect(toggle(page)).not.toBeChecked();
  await installPicture(page);
  await expect(toggle(page)).toBeChecked();
  await page.getByRole("button", { name: "Undo new theme", exact: true }).click();
  await expect(toggle(page)).not.toBeChecked();
  await expect(page.locator("html")).toHaveAttribute("data-palette", "clawtrate");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("transcript")).toBeVisible();
  await expect(page.locator(".conversation-wallpaper, .chat-landscape")).toHaveCount(0);
  await reloadFixture(page);
  await appearance(page);
  await expect(toggle(page)).not.toBeChecked();
});

test("a newer theme in another window retires the wallpaper Undo in Studio", async ({
  page,
  context,
}) => {
  await openFixture(page, scene + "&designer=on");
  await appearance(page);
  await installPicture(page);
  const undo = page.getByRole("button", { name: "Undo new theme", exact: true });
  await expect(undo).toBeVisible();
  const other = await context.newPage();
  await openFixture(other, scene);
  await appearance(other);
  await other.getByRole("button", { name: "Use Ocean", exact: true }).click();
  await page.bringToFront();
  await expect(page.locator("html")).toHaveAttribute("data-palette", "ocean");
  await expect(toggle(page)).toBeChecked();
  await expect(undo).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Use My wallpaper", exact: true })).toBeVisible();
  await other.close();
});

test("a picture wins over a scene, Colors only hides both, and removing the picture restores the scene", async ({
  page,
}) => {
  await openFixture(page, scene);
  await appearance(page);
  await installPicture(page);
  const picture = page.locator(".conversation-wallpaper img");
  await expect(picture).toHaveAttribute("src", /^data:image/);
  await toggle(page).click();
  await expect(picture).toHaveCount(0);
  await toggle(page).click();
  await expect(picture).toHaveAttribute("src", /^data:image/);
  await page.evaluate(() => {
    const key = "clawtrate.saved-themes";
    const themes = JSON.parse(localStorage.getItem(key)!);
    themes[0].scene = "aurora";
    localStorage.setItem(key, JSON.stringify(themes));
  });
  await page.reload();
  // A local picture is saved framed in full: the frame shows it, the picture element stays behind.
  await expect(page.locator(".conversation-wallpaper > .scene-frame")).toBeVisible();
  await expect(picture).toBeHidden();
  await expect(wallpaper(page)).toHaveCount(0);
  await expect(notice(page)).toHaveCount(0);
  await appearance(page);
  await toggle(page).click();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("transcript")).toBeVisible();
  await expect(page.locator(".conversation-wallpaper, .chat-landscape")).toHaveCount(0);
  await appearance(page);
  await toggle(page).click();
  // Reopen the same theme without its local picture in either copy of its settings.
  await page.evaluate(() => {
    for (const key of ["clawtrate.saved-themes", "clawtrate.theme-settings"]) {
      const themes = JSON.parse(localStorage.getItem(key)!);
      delete themes[0].wallpaper;
      delete themes[0].wallpaperContrast;
      localStorage.setItem(key, JSON.stringify(themes));
    }
  });
  await page.reload();
  // The scene keeps the theme's Full framing.
  await expect(page.locator(".chat-landscape > .scene-frame")).toBeVisible();
  await expect(wallpaper(page)).toBeAttached();
  await expect(picture).toHaveCount(0);
  await expect(notice(page)).toHaveCount(0);
});

test("a scene comes back when Settings hides and reveals it in one observer delivery", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const Observer = window.IntersectionObserver;
    window.IntersectionObserver = class extends Observer {
      constructor(report: IntersectionObserverCallback, options?: IntersectionObserverInit) {
        super((entries, observer) => {
          const last = entries.at(-1);
          if (last?.isIntersecting && last.target.matches(".chat-landscape")) {
            report([{ ...last, isIntersecting: false }, last], observer);
          } else report(entries, observer);
        }, options);
      }
    };
  });
  await enableExtended(page);
  await openFixture(page, scene);
  await expect(wallpaper(page)).toBeVisible();
});

test("Undo removes the local picture and shows the previous theme's scene again", async ({
  page,
}) => {
  await openFixture(page, scene + "&designer=on");
  await appearance(page);
  await page.getByRole("button", { name: "Use Iris", exact: true }).click();
  await installPicture(page);
  await page.keyboard.press("Escape");
  await expect(page.locator(".conversation-wallpaper > .scene-frame")).toBeVisible();
  await expect(page.locator(".chat-landscape")).toHaveCount(0);
  await appearance(page);
  await page.getByRole("button", { name: "Undo new theme", exact: true }).click();
  await expect(toggle(page)).toBeChecked();
  await page.keyboard.press("Escape");
  await expect(page.locator("html")).toHaveAttribute("data-palette", "iris");
  await expect(page.locator(".conversation-wallpaper")).toHaveCount(0);
  await expect(wallpaper(page)).toBeVisible();
  await expect(page.locator(".chat-landscape")).toHaveAttribute("data-contrast", "quiet");
});

for (const mode of ["light", "dark"] as const) {
  test(`Sundown and Downtown keep a checked scene behind the chat in ${mode} mode`, async ({
    page,
  }) => {
    await openFixture(page, scene, mode);
    for (const name of ["Sundown", "Downtown"]) {
      await appearance(page);
      await page.getByRole("button", { name: `Use ${name}`, exact: true }).click();
      await page.keyboard.press("Escape");
      await expect(page.locator("html")).toHaveAttribute("data-palette", name.toLowerCase());
      await expect(wallpaper(page)).toBeVisible();
      await expect(page.locator(".chat-landscape")).toHaveAttribute("data-contrast", "original");
    }
  });
}
