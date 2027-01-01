import {
  test,
  expect as baseExpect,
  type Locator,
  type Page,
  type PageAssertionsToHaveScreenshotOptions,
} from "@playwright/test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, sep } from "node:path";
import { STILL_MS } from "../packages/ui/src/cards/still.ts";
import { shortcutKeys } from "../packages/ui/src/shortcut-keys.ts";
import { PICTURES, SYSTEM_RECORDS } from "../playwright.visual.config.ts";

/**
 * `expect` for the visual specs. Its `toHaveScreenshot` compares the accessibility snapshot of
 * what was shot, its words, names and states, exactly, with a `.aria.yml` file under
 * visual/baselines/, and runs the rule checks below. The picture is `CLAWTRATE_VISUAL_PICTURES`'s:
 * unset, none is taken; `capture` saves it under test-results/visual/pictures/ by its name and
 * compares nothing.
 */
export const expect = baseExpect.extend({
  async toHaveScreenshot(
    target: Page | Locator,
    name: string,
    options?: PageAssertionsToHaveScreenshotOptions,
  ) {
    const failures: string[] = [];
    failures.push(...(await bareButtons(target, name)));
    try {
      await takePicture(target, name, options);
    } catch (error) {
      failures.push(error instanceof Error ? error.message : String(error));
    }
    const page = "goto" in target ? target : target.page();
    const breaks = [...(await standardBreaks(page)), ...(await unevenShortcuts(page))];
    if (breaks.length > 0) failures.push(breaks.join("\n"));
    try {
      await matchText("goto" in target ? target.locator("body") : target, name);
    } catch (error) {
      failures.push(error instanceof Error ? error.message : String(error));
    }
    return {
      pass: failures.length === 0,
      name: "toHaveScreenshot",
      message: () => failures.join("\n\n"),
    };
  },
});

/**
 * Breaks of the UI standard (docs/design/standard.md) that a picture can show and a page can
 * measure, checked in every picture. Rule 6: inside a card a value that wraps goes under its
 * name, left-aligned; beside its name it sits at the row's right end on one line.
 */
async function standardBreaks(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const found: string[] = [];
    const values = document.querySelectorAll<HTMLElement>(
      ".facts > div > dd.b-wrap-value, .b-open-body > .b-open-value",
    );
    for (const value of values) {
      const box = value.getBoundingClientRect();
      if (box.width === 0 || box.height === 0) continue;
      const name = value.parentElement?.firstElementChild;
      if (!name || name === value) continue;
      // The lines its words take: text alone, not a field or a button beside it (an Edit).
      const tops = new Set<number>();
      const walker = document.createTreeWalker(value, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (!node.textContent?.trim() || node.parentElement?.closest(".button, input, textarea"))
          continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        for (const rect of range.getClientRects())
          if (rect.width > 0) tops.add(Math.round(rect.top));
      }
      const wraps = tops.size > 1;
      const beside = box.top < name.getBoundingClientRect().bottom - 1;
      if (wraps && beside)
        found.push(
          `rule 6: "${value.textContent?.trim().slice(0, 60)}" wraps beside its name; a value that wraps goes under it, left-aligned`,
        );
      if (wraps && getComputedStyle(value).textAlign === "right")
        found.push(
          `rule 6: "${value.textContent?.trim().slice(0, 60)}" wraps right-aligned; it goes under its name, left-aligned`,
        );
    }
    return found;
  });
}

/** Menus whose shortcuts don't all end on one line at the right, checked by `toHaveScreenshot`. */
export function unevenShortcuts(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    [...document.querySelectorAll(".menu")].flatMap((menu) => {
      const ends = [...menu.querySelectorAll(".menu-hint")]
        .map((hint) => hint.getBoundingClientRect())
        .filter((box) => box.width > 0)
        .map((box) => box.right);
      return Math.max(...ends) - Math.min(...ends) > 0.5
        ? [
            `the shortcuts in the menu "${menu.getAttribute("aria-label")}" end at ${ends.join(", ")}`,
          ]
        : [];
    }),
  );
}

/**
 * `expect` for a picture whose words are not compared (a scene whose text moves between runs):
 * the picture and rule 8's check, as `expect`'s `toHaveScreenshot` without its `.aria.yml`.
 */
export const pictureOnly = baseExpect.extend({
  async toHaveScreenshot(
    target: Page | Locator,
    name: string,
    options?: PageAssertionsToHaveScreenshotOptions,
  ) {
    const failures = await bareButtons(target, name);
    try {
      await takePicture(target, name, options);
    } catch (error) {
      failures.push(error instanceof Error ? error.message : String(error));
    }
    return {
      pass: failures.length === 0,
      name: "toHaveScreenshot",
      message: () => failures.join("\n\n"),
    };
  },
});

/** The picture `CLAWTRATE_VISUAL_PICTURES` asks for: none, or one saved. */
async function takePicture(
  target: Page | Locator,
  name: string,
  options?: PageAssertionsToHaveScreenshotOptions,
): Promise<void> {
  if (PICTURES === "capture")
    await shoot(target, join(test.info().project.outputDir, "pictures", name), options);
}

async function shoot(
  target: Page | Locator,
  path: string,
  options?: PageAssertionsToHaveScreenshotOptions,
): Promise<void> {
  mkdirSync(dirname(path), { recursive: true });
  const shot = { path, animations: "disabled", caret: "hide", scale: "css" } as const;
  await ("goto" in target
    ? target.screenshot({ ...shot, fullPage: options?.fullPage ?? false })
    : target.screenshot(shot));
}

/**
 * Scenes whose pictures hold a button, not the ordinary one, with no fill of its own on its
 * surface (rule 8 of docs/design/standard.md), each with what is broken. A prefix of the
 * picture's name.
 */
const BARE_BUTTON_SCENES: Record<string, string> = {};

/**
 * Rule 8: a button looks like a button at rest. Every visible `.button` that is not `quiet` has a
 * fill that differs from the surface under it, or a line of its own, as a secondary button on a
 * light screen has (#2817). Colours are compared as they land: each fill from the page down to
 * the element is drawn over the one before, so a transparent or half-transparent fill that lets
 * its surface through counts as that surface, and `color-mix()` and `rgb()` of one grey are the
 * same.
 */
export async function bareButtons(target: Page | Locator, name: string): Promise<string[]> {
  if (Object.keys(BARE_BUTTON_SCENES).some((scene) => name.startsWith(scene))) return [];
  const region = "goto" in target ? target.locator("body") : target;
  const bare = await region.evaluate((root) => {
    const context = document
      .createElement("canvas")
      .getContext("2d", { willReadFrequently: true })!;
    /** The colour drawn where `element` is: its fill and every ancestor's, over a white page. */
    const landed = (element: Element) => {
      const chain: Element[] = [];
      for (let each: Element | null = element; each; each = each.parentElement) chain.unshift(each);
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = "#fff";
      context.fillRect(0, 0, 1, 1);
      for (const each of chain) {
        context.fillStyle = getComputedStyle(each).backgroundColor;
        context.fillRect(0, 0, 1, 1);
      }
      return context.getImageData(0, 0, 1, 1).data.join(",");
    };
    const buttons = [root, ...root.querySelectorAll(".button")].filter(
      (button): button is HTMLElement =>
        button instanceof HTMLElement &&
        button.matches(".button:not([data-variant='quiet'])") &&
        button.checkVisibility({ opacityProperty: true, visibilityProperty: true }),
    );
    /** A ring of the button's own: a shadow whose colour is not fully transparent. */
    const lined = (element: Element) => {
      const shadow = getComputedStyle(element).boxShadow;
      return shadow !== "none" && !/^rgba\([^)]*,\s*0\)/.test(shadow);
    };
    return buttons
      .filter(
        (button) =>
          button.parentElement && landed(button) === landed(button.parentElement) && !lined(button),
      )
      .map((button) => (button.textContent || button.getAttribute("aria-label") || "").trim());
  });
  return bare.map((words) => `${name}: the button "${words}" has no fill on its surface (rule 8).`);
}

// The optional Pictures job reports each text failure but keeps taking the later
// shots in that case. Required visual checks and local captures still stop on it.
const picturesJob = PICTURES === "capture" && !!process.env.CI;
const textExpect = picturesJob ? baseExpect.soft : baseExpect;

/**
 * The text to record, from the first look at it: once it is `expected`, or has stayed the same for
 * twice as long as a new card's buttons are disabled. One that never does is never recorded: the
 * test runs out of time.
 */
async function settled(region: Locator, text: string, expected?: string): Promise<string> {
  let since = Date.now();
  while (text !== expected && Date.now() - since < 2 * STILL_MS) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    const now = `${await region.ariaSnapshot()}\n`;
    if (now !== text) [text, since] = [now, Date.now()];
  }
  return text;
}

// Playwright's own toMatchAriaSnapshot writes numbers, times and addresses as patterns, so a
// changed duration or count would still match. This keeps the snapshot verbatim.
async function matchText(region: Locator, name: string): Promise<void> {
  const info = test.info();
  if (info.project.ignoreSnapshots) return;
  const spec = relative(dirname(info.config.configFile!), info.file).split(sep).join("/");
  let path = info.snapshotPath(name, { kind: "screenshot" }).replace(/\.png$/, ".aria.yml");
  if (SYSTEM_RECORDS.includes(spec))
    path = join(dirname(dirname(path)), process.platform, basename(path));
  const actual = `${await region.ariaSnapshot()}\n`;
  const mode = info.config.updateSnapshots;
  const recorded = existsSync(path);
  if (!recorded) {
    if (mode === "all" || mode === "changed" || mode === "missing") {
      writeFileSync(path, await settled(region, actual));
      return;
    }
    // Only an update writes a baseline: one written here would let CI's retry pass.
    await keepActual(path, name, actual);
    const message = `No text snapshot at ${path}. \`pnpm visual:update ${spec}\` writes it.`;
    if (!picturesJob) throw new Error(message);
    baseExpect.soft(recorded, message).toBe(true);
    return;
  }
  const expected = readFileSync(path, "utf8");
  if (actual === expected) return;
  if (mode === "all" || mode === "changed") {
    writeFileSync(path, await settled(region, actual, expected));
    return;
  }
  // Polled, in case the text lags the frame the screenshot settled on.
  let last = actual;
  try {
    await textExpect
      .poll(async () => (last = `${await region.ariaSnapshot()}\n`), {
        message: `the scene's text matches ${path}`,
      })
      .toBe(expected);
  } finally {
    if (last !== expected) await keepActual(path, name, last);
  }
}

/** Pictures uploads only its own directory. Keep the same subfolders as the PNGs. */
async function keepActual(path: string, name: string, actual: string): Promise<void> {
  const info = test.info();
  const file = picturesJob
    ? join(info.project.outputDir, "pictures", name.replace(/\.png$/, "") + "-actual.aria.yml")
    : info.outputPath(basename(path).replace(/\.aria\.yml$/, "-actual.aria.yml"));
  if (picturesJob) mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, actual);
  await info.attach(basename(file), { path: file, contentType: "text/plain" });
}

/** Where the fixture is served: 5341 unless `CLAWTRATE_FIXTURE_PORT` names another. */
export const FIXTURE_PORT = Number(process.env.CLAWTRATE_FIXTURE_PORT ?? 5341);

/** Every fixture page sees the same moment, so row times and stamps are stable. */
export const NOW = new Date("2026-11-16T17:40:00-05:00");

export const OTTO_DISK = "bot=otto&task=agent:otto:disk-space";

export type Size = {
  name: string;
  width: number;
  height: number;
  /** A phone: a coarse pointer, so the app uses its touch sizes. */
  phone?: boolean;
};

export const SIZES: Size[] = [
  { name: "1440", width: 1440, height: 900 },
  { name: "1100", width: 1100, height: 800 },
  { name: "800", width: 800, height: 700 },
  { name: "phone", width: 390, height: 844, phone: true },
];

export const THEMES = ["light", "dark"] as const;
export type Theme = (typeof THEMES)[number];

/** A test that names no theme gets the app's default, dark. */
export function contextFor(size: Size, theme: Theme = "dark") {
  return {
    viewport: { width: size.width, height: size.height },
    deviceScaleFactor: 1,
    isMobile: size.phone === true,
    hasTouch: size.phone === true,
    colorScheme: theme,
  } as const;
}

/** Start a scene with an explicit choice, leaving later changes intact across reloads. */
export async function enableExtended(page: Page) {
  await page.addInitScript(() => {
    if (localStorage.getItem("clawtrate.extended") === null)
      localStorage.setItem("clawtrate.extended", "on");
  });
}

export async function keepWidth(page: Page, key: "readingWidth" | "railWidth", width: string) {
  await page.addInitScript(
    ({ key, width }) => {
      localStorage.setItem("clawtrate." + key, width);
    },
    { key, width },
  );
}

/** Open the fixture on a scene, with the clock fixed and the fonts loaded. */
export async function openFixture(page: Page, query: string, theme: Theme = "dark"): Promise<void> {
  await page.clock.setFixedTime(NOW);
  await page.goto(`/?${query}&theme=${theme}`);
  await waitForFixture(page);
}

/** The load event can precede the app mounting its keyboard shortcuts. */
export async function reloadFixture(page: Page): Promise<void> {
  await page.reload();
  await waitForFixture(page);
}

async function waitForFixture(page: Page): Promise<void> {
  await page.locator(".app").waitFor();
  await page.evaluate(() => document.fonts.ready);
  await expect
    .poll(() => page.evaluate(() => document.fonts.check('15px "Figtree Variable"')))
    .toBe(true);
  // A decision card in the initial scene takes no press while it arrives (#7286).
  await expect(page.locator("button[data-arriving]")).toHaveCount(0);
}

/**
 * Press a file's row in the transcript, which opens it in the Work pane. A diagram in a message is
 * one line until it draws and a picture after, so the rows under it move as it draws, and a press
 * that began on a row before it moved lands on nothing. So every diagram in the transcript has
 * drawn, or said why it wasn't, and its picture has its size, before the press.
 */
export async function pressFileRow(page: Page, row: Locator): Promise<void> {
  await row.waitFor();
  const transcript = page.getByTestId("transcript");
  await expect(transcript.locator(".md-diagram-drawing")).toHaveCount(0);
  await expect
    .poll(() =>
      transcript
        .locator(".md-diagram img")
        .evaluateAll((all: HTMLImageElement[]) =>
          all.every((img) => img.complete && img.naturalWidth > 0),
        ),
    )
    .toBe(true);
  await row.scrollIntoViewIfNeeded();
  await row.click();
}

/** Every preview in the transcript's view has read its file, so the rows are where they stay. */
const previewsRead = (page: Page) =>
  expect
    .poll(() =>
      page.getByTestId("transcript").evaluate((transcript) => {
        const view = transcript.getBoundingClientRect();
        return [...transcript.querySelectorAll('[aria-busy="true"]')].filter((preview) => {
          const box = preview.getBoundingClientRect();
          return box.bottom > view.top && box.top < view.bottom;
        }).length;
      }),
    )
    .toBe(0);

/**
 * Bring a file's row to the middle of the transcript's view, or to its foot with `block` "end", and
 * leave it there. A preview reads its file only while on screen, drops a read it leaves before the
 * answer, and moves the rows under it when it reads. So a preview above the row that reads after
 * the scroll would leave the row lower, and the end further off, than one that read before it
 * (#4262): the row is placed again once the previews in view have read, until it stays. A row
 * moved past the edge would be scrolled again by a press, and the transcript left somewhere else
 * each time. A check that holds the fixture's answers settles the row first, since a held read
 * never finishes.
 */
export async function settleRow(row: Locator, block: "center" | "end" = "center"): Promise<void> {
  const page = row.page();
  await expect
    .poll(async () => {
      await previewsRead(page);
      return row.evaluate((element, to) => {
        const top = element.getBoundingClientRect().top;
        element.scrollIntoView({ block: to });
        return Math.abs(element.getBoundingClientRect().top - top) < 1;
      }, block);
    })
    .toBe(true);
}

export async function pressRowSettled(
  row: Locator,
  block: "center" | "end" = "center",
): Promise<void> {
  await settleRow(row, block);
  await row.click();
}

// The fixture's answers are held and then let through by the check, not left to a page timer:
// on a loaded machine the check can look too late, or the timer can stay unfired for longer than
// the check waits (#248, #252).
export const hold = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { clawtrateFixture: { hold(): void } }).clawtrateFixture.hold(),
  );
export const release = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { clawtrateFixture: { release(): void } }).clawtrateFixture.release(),
  );

/**
 * Hold the fixture's answers from before the app first draws, until `release`: for an answer the
 * page asks for by itself as it opens, which `hold` after `openFixture` can come too late for
 * (#1716). Call it before `openFixture`. The fixture is held the moment the page sets it on the
 * window, which it does before it draws anything.
 */
export const holdFromStart = (page: Page) =>
  page.addInitScript(() => {
    let fixture: { hold(): void } | undefined;
    Object.defineProperty(window, "clawtrateFixture", {
      configurable: true,
      enumerable: true,
      get: () => fixture,
      set(value: { hold(): void }) {
        fixture = value;
        value.hold();
      },
    });
  });

/**
 * A picture of the page or of a part of it, with the pointer rested at (0, 0) first, so no row is
 * drawn hovered because of where a click left the pointer. Every picture of Settings › Updates
 * goes through it.
 */
export async function picture(target: Page | Locator, name: string): Promise<void> {
  const page = "mouse" in target ? target : target.page();
  await page.mouse.move(0, 0);
  await settle(page);
  await expect(target).toHaveScreenshot(name);
}

/** Holds the page's `performance.now()` where it is, until `passes` moves it. */
export const holdClock = (page: Page): Promise<void> =>
  page.evaluate(() => {
    const held = performance.now();
    const by = window as unknown as { heldFor: number };
    by.heldFor = 0;
    performance.now = () => held + by.heldFor;
  });
export const passes = (page: Page, ms: number): Promise<void> =>
  page.evaluate((ms) => {
    (window as unknown as { heldFor: number }).heldFor += ms;
  }, ms);

/**
 * Settings as shown: a page in the window, not a dialog. Its list of sections stands in the rail
 * where the bots were, and its section in the main pane where the chat was; this is both. Use
 * `.first()` where one element is wanted (is it shown).
 */
export const settingsPage = (page: Page): Locator =>
  page.getByRole("navigation", { name: "Settings" }).or(page.getByTestId("settings"));

/**
 * Leaves Settings by Escape, as a person would: wide, one press; at phone width, where Escape does
 * what Back does, one press a level, each drawn before the next, until the chats are back (#2849).
 */
export async function escapeSettings(page: Page): Promise<void> {
  const settings = settingsPage(page);
  for (let presses = 0; presses < 4 && (await settings.count()) > 0; presses += 1) {
    await page.keyboard.press("Escape");
    await settle(page);
  }
  await expect(settings).toHaveCount(0);
}

/**
 * Opens every run's actions, with commands shown: they are one block under the run's line, or under
 * the working line while it goes on (#4730).
 */
export async function openRunActions(page: Page): Promise<void> {
  await page.getByTestId("transcript").waitFor();
  await page.evaluate(() => {
    for (const line of document.querySelectorAll<HTMLElement>(
      '.run-line:not([open]):has(> .run-actions) > summary, .status-line[aria-expanded="false"]',
    ))
      line.click();
  });
  await expect(page.locator(".transcript .run-actions").filter({ visible: false })).toHaveCount(0);
}

/**
 * Let layout, ResizeObservers and the follow-to-end logic settle: wait until the browser has
 * drawn two more frames. `page.clock` swaps the page's requestAnimationFrame for a timer that
 * fires whether or not anything was drawn, so a busy runner could reach the screenshot with
 * the last change still unpainted and spend the screenshot's whole timeout waiting for it.
 * waitForFunction's "raf" polling keeps the browser's own: the predicate runs once now and
 * once per frame, so its third run comes two frames later.
 */
export async function settle(page: Page): Promise<void> {
  await page.waitForFunction((seen) => ++seen.runs > 2, { runs: 0 }, { polling: "raf" });
}

/** Names a shortcut, written as the Mac has it, as this browser's system does. */
export async function keysIn(page: Page): Promise<(label: string) => string> {
  const mac = await page.evaluate(() => /Mac/.test(navigator.platform));
  return (label) => shortcutKeys(label, mac);
}

/** The page sees a key's repeats and its release, and no first press, as if that went to another app. */
export async function repeatsAlone(page: Page, key: "Enter" | " ", command = false): Promise<void> {
  const enter = key === "Enter";
  const at = { key, code: enter ? key : "Space", windowsVirtualKeyCode: enter ? 13 : 32 };
  const mac = await page.evaluate(() => /Mac/.test(navigator.platform));
  const modifiers = !command ? 0 : mac ? 4 : 2;
  const seen = page.evaluate(
    () =>
      new Promise<boolean>((resolve) =>
        window.addEventListener("keydown", (event) => resolve(event.repeat), {
          capture: true,
          once: true,
        }),
      ),
  );
  await settle(page);
  const cdp = await page.context().newCDPSession(page);
  const text = enter ? "\r" : " ";
  for (let count = 0; count < 3; count++)
    await cdp.send("Input.dispatchKeyEvent", {
      ...at,
      type: "keyDown",
      text,
      autoRepeat: true,
      modifiers,
    });
  await cdp.send("Input.dispatchKeyEvent", { ...at, type: "keyUp", modifiers });
  expect(await seen, "the first key the page sees is a repeat").toBe(true);
}

/**
 * The frame a screenshot is to show is the final one: every font face the page uses is
 * loaded and none is loading, every image is decoded, and the transcript, at its end, and
 * the shelf keep the same geometry for three frames in a row. Text on screen alone does not
 * say so: a font, an image or the follow-to-end scroll can still move what is drawn.
 */
export async function paintedFinal(page: Page): Promise<void> {
  await expect
    .poll(
      () =>
        page.evaluate(async () => {
          await document.fonts.ready;
          const faces = [...document.fonts];
          const used = new Set(
            [...document.querySelectorAll<HTMLElement>("body *")]
              .filter((element) => element.childNodes.length > 0 && element.checkVisibility())
              .map((element) => getComputedStyle(element).fontFamily.split(",")[0]!.trim())
              .map((family) => family.replace(/^["']|["']$/g, "")),
          );
          const loaded = faces.every((face) => face.status !== "loading");
          const usedLoaded = [...used].every(
            (family) =>
              !faces.some((face) => face.family.replace(/^["']|["']$/g, "") === family) ||
              faces.some(
                (face) =>
                  face.family.replace(/^["']|["']$/g, "") === family && face.status === "loaded",
              ),
          );
          const images = await Promise.all(
            [...document.images].map((image) =>
              image
                .decode()
                .then(() => image.complete && image.naturalWidth > 0)
                .catch(() => false),
            ),
          );
          return loaded && usedLoaded && images.every(Boolean);
        }),
      { message: "fonts loaded and images decoded" },
    )
    .toBe(true);
  type Geometry = {
    scrollTop: number | null;
    scrollHeight: number | null;
    clientHeight: number | null;
    shelf: number[][];
  };
  // When the wait times out, keep what each frame looked like so the artifact shows
  // whether the transcript stopped following the end or the shelf kept moving.
  const frames: Geometry[] = [];
  try {
    await expect
      .poll(
        async () => {
          // One sample now and one in each of the next three drawn frames (see settle).
          const handle = await page.waitForFunction(
            (seen: Geometry[]) => {
              const transcript = document.querySelector<HTMLElement>("[data-testid=transcript]");
              const rows = [...document.querySelectorAll("[data-testid=shelf-row]")];
              seen.push({
                scrollTop: transcript ? transcript.scrollTop : null,
                scrollHeight: transcript ? transcript.scrollHeight : null,
                clientHeight: transcript ? transcript.clientHeight : null,
                shelf: rows.map((row) => {
                  const box = row.getBoundingClientRect();
                  return [box.left, box.top, box.width, box.height];
                }),
              });
              return seen.length === 4 && seen;
            },
            [] as Geometry[],
            { polling: "raf" },
          );
          // waitForFunction resolves only once the predicate returns the samples.
          const seen = (await handle.jsonValue()) as Geometry[];
          frames.push(...seen);
          const last = seen[3]!;
          const atEnd =
            last.scrollTop === null ||
            last.scrollHeight! - last.scrollTop - last.clientHeight! <= 1;
          // Record the full boxes, but keep the wait on the original vertical layout.
          const layouts = seen.map(({ shelf, ...transcript }) =>
            JSON.stringify([transcript, shelf.map(([, top, , height]) => [top, height])]),
          );
          return new Set(layouts).size === 1 && atEnd;
        },
        {
          message: "the transcript at its end and the shelf, unchanged for three frames",
          // A drawn frame can take longer than the default assertion timeout.
          // Let the test deadline bound this wait, as it does for settle().
          timeout: 0,
        },
      )
      .toBe(true);
  } catch (error) {
    // A body attachment reaches disk only through the trace, so write the file where
    // the artifact is gathered from and attach it by path.
    const path = test.info().outputPath("painted-final-frames.json");
    writeFileSync(path, JSON.stringify(frames, null, 2));
    await test.info().attach("painted-final-frames", {
      path,
      contentType: "application/json",
    });
    throw error;
  }
}

/** On a phone the conversation covers the list; show the list. */
export async function showList(page: Page): Promise<void> {
  const back = page.getByRole("button", { name: "Back to bots" });
  if (await back.isVisible()) await back.click();
}

const railButton = (page: Page, name: string) =>
  page.getByTestId("bot").and(page.getByRole("button", { name: new RegExp(`^${name}\\b`) }));

export type StateScene = { name: string; query: string; prepare?: (page: Page) => Promise<void> };

/** The states this branch added, for screenshots and the legibility audit. */
export const STATE_SCENES: StateScene[] = [
  {
    name: "rail-pinned",
    query: `scene=main&${OTTO_DISK}&pins=clawtrate-main-bot,otto,pip`,
    prepare: showList,
  },
  { name: "task-states", query: `scene=task-states&${OTTO_DISK}`, prepare: showList },
  {
    name: "hidden-bots",
    query: `scene=main&${OTTO_DISK}&hidden=marlow,quartermaster`,
    prepare: async (page) => {
      await showList(page);
      await page.getByRole("button", { name: /^Hidden bots/ }).click();
    },
  },
  {
    name: "sort-menu",
    query: `scene=main&${OTTO_DISK}&sort=manual`,
    prepare: async (page) => {
      await showList(page);
      await page.getByRole("button", { name: /^Sort bots/ }).click();
      await expect(page.getByRole("menu", { name: "Sort bots" })).toBeVisible();
    },
  },
  {
    name: "bot-menu",
    query: `scene=main&${OTTO_DISK}&sort=manual`,
    prepare: async (page) => {
      await showList(page);
      await railButton(page, "Juniper").focus();
      await page.keyboard.press("Shift+F10");
      await expect(page.getByRole("menu", { name: "Juniper" })).toBeVisible();
    },
  },
  { name: "narrated-week", query: "scene=main&bot=pip&task=agent:pip:week" },
  { name: "neutral-bubbles", query: `scene=main&${OTTO_DISK}&bubbles=neutral` },
  { name: "context-not-reported", query: "scene=main&bot=marlow" },
  {
    name: "find",
    query: `scene=main&${OTTO_DISK}`,
    prepare: async (page) => {
      await page.locator(".transcript").focus();
      await page.keyboard.press("ControlOrMeta+F");
      await page.getByRole("textbox", { name: "Find in conversation" }).fill("disk");
      await page.keyboard.press("Enter");
    },
  },
  { name: "setup-loading-bots", query: "scene=discovering" },
  { name: "disconnected", query: `scene=disconnected&${OTTO_DISK}` },
  {
    name: "settings",
    query: `scene=offline-unreachable&${OTTO_DISK}`,
    prepare: async (page) => {
      await page.keyboard.press("ControlOrMeta+,");
      await expect(settingsPage(page).first()).toBeVisible();
    },
  },
  {
    name: "bot-search",
    query: `scene=main&${OTTO_DISK}`,
    prepare: async (page) => {
      await showList(page);
      await page.keyboard.press("ControlOrMeta+Shift+F");
      await page.getByRole("textbox", { name: "Search bots" }).fill("p");
    },
  },
];

type TargetFixture = {
  clawtrateFixture: {
    setState: (
      change: (state: { connection: { target: number; gatewayId: string | null } }) => {
        connection: { target: number; gatewayId: string | null };
      },
    ) => void;
    sent: Array<Record<string, unknown>>;
  };
};

/**
 * Move the host's target on, as a Connect does, without changing anything else the screen keys
 * its reads on; answers the stamp before (`GatewayStamp`). A dialog open across it must send
 * that one, as it was drawn.
 */
export function moveTarget(page: Page): Promise<{ gatewayId: string | null; target: number }> {
  return page.evaluate(() => {
    let before = { gatewayId: null as string | null, target: 0 };
    (window as unknown as TargetFixture).clawtrateFixture.setState((state) => {
      before = { gatewayId: state.connection.gatewayId, target: state.connection.target };
      return { ...state, connection: { ...state.connection, target: before.target + 1 } };
    });
    return before;
  });
}

/** The stamp the last command of `type` the fixture was sent carried, or null when none was. */
export function sentStamp(page: Page, type: string): Promise<unknown> {
  return page.evaluate(
    (type) =>
      (window as unknown as TargetFixture).clawtrateFixture.sent
        .filter((each) => each.type === type)
        .at(-1)?.stamp ?? null,
    type,
  );
}
