// Pins in a bot's Library, kept on this device: every Library row's pin, the Pinned section at the
// top, "Pinned" in Filter and sort with its empty state, and pins kept across a restart. Pictures
// dark at 1440 and phone width, and light at 1440: a row's pin on hover and on keyboard focus,
// the Pinned section, the filter menu and the empty state. Then the behaviour. The scene is
// apps/desktop/src/fixture/bot-files.ts and files.ts, all of it made up.
import { test, type Page } from "@playwright/test";
import {
  contextFor,
  expect,
  openFixture,
  OTTO_DISK,
  pictureOnly,
  settle,
  SIZES,
  type Theme,
} from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;
const TASK = "agent:otto:disk-space";
const OTHER = "agent:otto:backup-check";
const SCENE = `scene=artifact-earlier&${OTTO_DISK}&panel=open&tab=files&files=loaded`;

const open = async (page: Page, theme: Theme = "dark", query = SCENE) => {
  await openFixture(page, query, theme);
  await expect(
    page.getByRole("searchbox", { name: "Search file names and folders" }),
  ).toBeVisible();
};
const library = (page: Page) => page.locator("#work-tabpanel-files");
const pinned = (page: Page) => page.getByTestId("library-pinned");
const pin = (page: Page, name: string) =>
  library(page).getByRole("button", { name: `Pin ${name}`, exact: true });
const unpin = (page: Page, name: string) =>
  library(page).getByRole("button", { name: `Unpin ${name}`, exact: true });
const scroller = (page: Page) => page.locator(".work-sections");
const stored = (page: Page) =>
  page.evaluate(() =>
    Object.fromEntries(
      Object.keys(localStorage)
        .filter((key) => key.startsWith("clawtrate.libraryPins:"))
        .map((key) => [key, JSON.parse(localStorage.getItem(key)!) as unknown]),
    ),
  );

/** Nothing hovered or focused, the pane drawn. */
async function rest(page: Page) {
  await page.mouse.move(0, 0);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await settle(page);
}

type Fixture = {
  clawtrateFixture: {
    invoke(command: { type: string; key?: string }): Promise<unknown>;
    setState(change: (state: Record<string, unknown>) => Record<string, unknown>): void;
    getState(): Record<string, unknown>;
  };
};

/** The engine confirms the workspace without naming its root. One file is outside it. */
async function engineFiles(page: Page) {
  await page.evaluate(() => {
    const fixture = (window as unknown as Fixture).clawtrateFixture;
    const original = fixture.invoke.bind(fixture);
    fixture.invoke = async (command) => {
      const answer = await original(command);
      if (command.type !== "listTaskFiles") return answer;
      const list = answer as { files: { path: string }[] };
      return {
        ...list,
        root: null,
        folder: { kind: "workspace", sameAsWorkspace: true },
        files: list.files.map((file) =>
          file.path === "inventory.md" ? { ...file, workspacePath: null } : file,
        ),
      };
    };
  });
  await library(page).getByRole("button", { name: "Refresh the file list" }).click();
  await expect(pin(page, "inventory.md")).toHaveAttribute("data-pin", `task:${TASK}:inventory.md`);
}

/** Every command the app sends from now on, by type. */
const recordCommands = (page: Page) =>
  page.evaluate(() => {
    const fixture = (window as unknown as Fixture).clawtrateFixture;
    const sent: string[] = [];
    (window as unknown as { sentCommands: string[] }).sentCommands = sent;
    const original = fixture.invoke.bind(fixture);
    fixture.invoke = (command) => {
      sent.push(command.type);
      return original(command);
    };
  });
const sentCommands = (page: Page) =>
  page.evaluate(() => (window as unknown as { sentCommands: string[] }).sentCommands);

for (const [size, theme] of [
  [WIDE, "dark"],
  [WIDE, "light"],
  [PHONE, "dark"],
] as const) {
  test.describe(`library pins ${theme} ${size.name}`, () => {
    test.use(contextFor(size, theme));

    if (!size.phone) {
      test("a row's pin on hover matches its baseline", async ({ page }) => {
        await open(page, theme);
        await rest(page);
        await library(page)
          .getByRole("button", { name: /^plan\.json, sent/ })
          .hover();
        await expect(pin(page, "plan.json")).toHaveCSS("opacity", "1");
        await expect(pin(page, "loop-stops.csv")).toHaveCSS("opacity", "0");
        await expect(page).toHaveScreenshot(`library-pin-hover-${theme}-${size.name}.png`);
      });
    }
    test("a row's pin on keyboard focus matches its baseline", async ({ page }) => {
      await open(page, theme);
      await rest(page);
      await library(page)
        .getByRole("button", { name: /^plan\.json, sent/ })
        .focus();
      await page.keyboard.press("Tab");
      await expect(pin(page, "plan.json")).toBeFocused();
      await expect(pin(page, "plan.json")).toHaveCSS("opacity", "1");
      await expect(page).toHaveScreenshot(`library-pin-focus-${theme}-${size.name}.png`);
    });

    test("the Pinned section at the top matches its baseline", async ({ page }) => {
      await open(page, theme);
      await pin(page, "media-box.md").click();
      await pin(page, "plan.json").click();
      await expect(pinned(page).locator(".file-name")).toHaveText(["plan.json", "media-box.md"]);
      await rest(page);
      await expect(page).toHaveScreenshot(`library-pinned-${theme}-${size.name}.png`);
    });

    test("Pinned in Filter and sort matches its baseline", async ({ page }) => {
      await open(page, theme);
      await library(page).getByRole("button", { name: "Filter and sort" }).click();
      await expect(
        page.getByRole("group", { name: "Filter and sort options" }).getByRole("button"),
      ).toHaveText([
        "All files",
        "PDF",
        "Word",
        "Markdown",
        "Pinned",
        "Newest first",
        "Name A to Z",
      ]);
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`library-filter-pinned-${theme}-${size.name}.png`);
    });

    test("No pinned files matches its baseline", async ({ page }) => {
      await open(page, theme);
      await library(page).getByRole("button", { name: "Filter and sort" }).click();
      await page.getByRole("button", { name: "Pinned", exact: true }).click();
      await expect(page.getByTestId("library-no-pins")).toContainText("No pinned files");
      await rest(page);
      await expect(page).toHaveScreenshot(`library-no-pins-${theme}-${size.name}.png`);
    });
  });
}

test.describe("library pins behaviour", () => {
  test.use(contextFor(WIDE, "dark"));

  test("pins and unpins by pointer: the pressed state, both names, the row in Pinned and back", async ({
    page,
  }) => {
    await open(page);
    await expect(pinned(page)).toHaveCount(0);
    await expect(pin(page, "media-box.md")).toHaveAttribute("aria-pressed", "false");
    await pin(page, "media-box.md").click();
    await expect(unpin(page, "media-box.md")).toHaveAttribute("aria-pressed", "true");
    await expect(unpin(page, "media-box.md")).toBeFocused();
    // Out of its group into Pinned, the first section.
    await expect(library(page).locator("h3").first()).toHaveText("Pinned");
    await expect(pinned(page).locator(".file-name")).toHaveText(["media-box.md"]);
    await expect(
      library(page).getByRole("list", { name: "Changed in this task" }).locator(".file-name"),
    ).not.toContainText(["media-box.md"]);
    // Shown while pinned, at rest too.
    await rest(page);
    await expect(unpin(page, "media-box.md")).toHaveCSS("opacity", "1");
    await unpin(page, "media-box.md").click();
    await expect(pin(page, "media-box.md")).toHaveAttribute("aria-pressed", "false");
    await expect(pin(page, "media-box.md")).toBeFocused();
    await expect(pinned(page)).toHaveCount(0);
    await expect(
      library(page).getByRole("list", { name: "Changed in this task" }).locator(".file-name"),
    ).toContainText(["media-box.md"]);
  });

  test("pins and unpins by keyboard, focus staying on the pin", async ({ page }) => {
    await open(page);
    await library(page)
      .getByRole("button", { name: /^inventory\.md, / })
      .focus();
    await page.keyboard.press("Tab");
    await expect(pin(page, "inventory.md")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(unpin(page, "inventory.md")).toBeFocused();
    await expect(pinned(page).locator(".file-name")).toHaveText(["inventory.md"]);
    await page.keyboard.press("Space");
    await expect(pin(page, "inventory.md")).toBeFocused();
    await expect(pinned(page)).toHaveCount(0);
  });

  test("the newest pin first, or by name with Name A to Z", async ({ page }) => {
    await open(page);
    for (const name of ["receipts.pdf", "loop-map.svg", "AGENTS.md"]) await pin(page, name).click();
    await expect(pinned(page).locator(".file-name")).toHaveText([
      "AGENTS.md",
      "loop-map.svg",
      "receipts.pdf",
    ]);
    await library(page).getByRole("button", { name: "Filter and sort" }).click();
    await page.getByRole("button", { name: "Name A to Z" }).click();
    await expect(pinned(page).locator(".file-name")).toHaveText([
      "AGENTS.md",
      "loop-map.svg",
      "receipts.pdf",
    ]);
    await library(page).getByRole("button", { name: "Filter and sort" }).click();
    await page.getByRole("button", { name: "Newest first" }).click();
    await unpin(page, "loop-map.svg").click();
    await pin(page, "loop-map.svg").click();
    await expect(pinned(page).locator(".file-name")).toHaveText([
      "loop-map.svg",
      "AGENTS.md",
      "receipts.pdf",
    ]);
  });

  test("pinning a file further down brings the list to its top, focus on its pin", async ({
    page,
  }) => {
    await open(page);
    const row = pin(page, "inventory.md");
    await row.scrollIntoViewIfNeeded();
    await expect.poll(() => scroller(page).evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
    await row.click();
    await expect.poll(() => scroller(page).evaluate((el) => el.scrollTop)).toBe(0);
    await expect(unpin(page, "inventory.md")).toBeFocused();
    await expect(unpin(page, "inventory.md")).toBeInViewport();
  });

  test("a file pinned from the earlier files' fold leaves it for Pinned, and goes back on unpin", async ({
    page,
  }) => {
    await open(page);
    const fold = library(page).getByRole("button", { name: /^\d+ earlier files?$/ });
    await expect(fold).toHaveText("5 earlier files");
    await fold.click();
    const earlier = page.getByTestId("sent-earlier");
    const name = (await earlier.locator(".file-name").first().textContent())!;
    await pin(page, name).click();
    await expect(pinned(page).locator(".file-name")).toHaveText([name]);
    await expect(fold).toHaveText("4 earlier files");
    await expect(earlier.locator(".file-name")).not.toContainText([name]);
    // Unpinned, with the fold closed: it opens, so the row and its focused pin stay in view.
    await fold.click();
    await expect(earlier).toHaveCount(0);
    await unpin(page, name).click();
    await expect(fold).toHaveText("5 earlier files");
    await expect(fold).toHaveAttribute("aria-expanded", "true");
    await expect(earlier.locator(".file-name").first()).toHaveText(name);
    await expect(pin(page, name)).toBeFocused();
  });

  test("the Pinned filter lists exactly the pinned files, and says so when none is", async ({
    page,
  }) => {
    await open(page);
    await pin(page, "receipts.pdf").click();
    await pin(page, "plan.json").click();
    await library(page).getByRole("button", { name: "Filter and sort" }).click();
    await page.getByRole("button", { name: "Pinned", exact: true }).click();
    await expect(library(page).getByRole("button", { name: "Filter and sort" })).toHaveText(
      "Pinned",
    );
    await expect(library(page).locator(".file-list:not(.files-workspace) .file-name")).toHaveText([
      "plan.json",
      "receipts.pdf",
    ]);
    await expect(library(page).getByRole("status")).toHaveText(/^2 of \d+ files$/);
    // With a kind's search: only the pinned among what it finds.
    await library(page)
      .getByRole("searchbox", { name: "Search file names and folders" })
      .fill("plan");
    await expect(library(page).locator(".file-list:not(.files-workspace) .file-name")).toHaveText([
      "plan.json",
    ]);
    await library(page).getByRole("searchbox", { name: "Search file names and folders" }).fill("");
    // Unpinned under the filter: the next pin takes the focus; with none left, the empty state.
    await unpin(page, "plan.json").click();
    await expect(unpin(page, "receipts.pdf")).toBeFocused();
    await unpin(page, "receipts.pdf").click();
    const empty = page.getByTestId("library-no-pins");
    await expect(empty.getByRole("heading")).toHaveText("No pinned files");
    await expect(empty.locator(".empty-mark .icon")).toHaveCount(1);
    await expect(empty.getByRole("button", { name: "Show all files" })).toBeFocused();
    await empty.getByRole("button", { name: "Show all files" }).click();
    await expect(library(page).getByRole("list", { name: "Today" })).toBeVisible();
    await expect(library(page).getByRole("button", { name: "Filter and sort" })).toHaveText("");
  });

  test("pins survive a restart", async ({ page }) => {
    await open(page);
    await pin(page, "media-box.md").click();
    await pin(page, "plan.json").click();
    await page.reload();
    await expect(
      page.getByRole("searchbox", { name: "Search file names and folders" }),
    ).toBeVisible();
    await expect(pinned(page).locator(".file-name")).toHaveText(["plan.json", "media-box.md"]);
    await expect(unpin(page, "plan.json")).toHaveAttribute("aria-pressed", "true");
  });

  test("keeps a pin's file key and time only, under the gateway and the bot", async ({ page }) => {
    await open(page);
    await pin(page, "media-box.md").click();
    await pin(page, "plan.json").click();
    const kept = await stored(page);
    const keys = Object.keys(kept);
    expect(keys).toHaveLength(1);
    expect(keys[0]).toMatch(/^clawtrate\.libraryPins:gateway:[0-9a-f]+:otto$/);
    expect(kept[keys[0]!]).toEqual([
      { key: expect.stringMatching(`^sent:${TASK}:id:artifact_`), at: expect.any(Number) },
      { key: "path:/srv/otto/notes/media-box.md", at: expect.any(Number) },
    ]);
  });

  test("a pin sends nothing to the gateway", async ({ page }) => {
    await open(page, "dark", `gateway=on&${SCENE}`);
    await recordCommands(page);
    await pin(page, "media-box.md").click();
    await pin(page, "plan.json").click();
    await unpin(page, "media-box.md").click();
    await library(page).getByRole("button", { name: "Filter and sort" }).click();
    await page.getByRole("button", { name: "Pinned", exact: true }).click();
    await expect(pinned(page).locator(".file-name")).toHaveText(["plan.json"]);
    expect(await sentCommands(page)).toEqual([]);
  });

  test("keeps at most 100 pins for a bot, dropping the oldest without a word", async ({ page }) => {
    await open(page);
    await pin(page, "media-box.md").click();
    const [key] = Object.keys(await stored(page));
    // 99 more, older than the first, put there as the app keeps them.
    await page.evaluate((key) => {
      const pins = JSON.parse(localStorage.getItem(key!)!) as { key: string; at: number }[];
      for (let i = 0; i < 99; i += 1) pins.push({ key: `path:old/${i}.md`, at: i });
      localStorage.setItem(key!, JSON.stringify(pins));
    }, key);
    await page.reload();
    await expect(unpin(page, "media-box.md")).toBeVisible();
    await pin(page, "plan.json").click();
    const pins = (await stored(page))[key!] as { key: string }[];
    expect(pins).toHaveLength(100);
    expect(pins[0]!.key).toMatch(/^sent:/);
    expect(pins.map((each) => each.key)).not.toContain("path:old/0.md");
    expect(pins.map((each) => each.key)).toContain("path:/srv/otto/notes/media-box.md");
    await expect(page.getByRole("alert")).toHaveCount(0);
  });

  test("a file pinned in one task is pinned in another task that lists it, and never added to one that doesn't", async ({
    page,
  }) => {
    await open(page);
    await pin(page, "media-box.md").click();
    await pin(page, "inventory.md").click();
    // The other task lists media-box.md and not inventory.md.
    await page.evaluate((other) => {
      const fixture = (window as unknown as Fixture).clawtrateFixture;
      const original = fixture.invoke.bind(fixture);
      fixture.invoke = async (command) => {
        const answer = await original(command);
        if (command.type !== "listTaskFiles" || command.key !== other) return answer;
        const list = answer as { files: { path: string }[] };
        return { ...list, files: list.files.filter((file) => file.path !== "inventory.md") };
      };
    }, OTHER);
    await page.getByRole("button", { name: /^Weekly backup check/ }).click();
    await expect(page.getByRole("heading", { name: "Changed in this task" })).toBeVisible();
    await expect(pinned(page).locator(".file-name")).toHaveText(["media-box.md"]);
    await expect(unpin(page, "media-box.md")).toHaveAttribute("aria-pressed", "true");
    await expect(library(page).getByText("inventory.md")).toHaveCount(0);
  });

  test("on the engine a pin follows a workspace file across tasks, while an outside file stays in its task", async ({
    page,
  }) => {
    await open(page);
    await engineFiles(page);
    await pin(page, "media-box.md").click();
    await pin(page, "inventory.md").click();
    await page.getByRole("button", { name: /^Weekly backup check/ }).click();
    await expect(page.getByRole("heading", { name: "Weekly backup check" })).toBeVisible();
    await expect(pin(page, "inventory.md")).toHaveAttribute("aria-pressed", "false");
    await expect(pinned(page).locator(".file-name")).toHaveText(["media-box.md"]);
    await expect(unpin(page, "media-box.md")).toHaveAttribute("aria-pressed", "true");
  });

  test("an old engine pin shows in its task and one press removes it even after another task pinned the file", async ({
    page,
  }) => {
    await open(page);
    await pin(page, "media-box.md").click();
    const [key] = Object.keys(await stored(page));
    const old = { key: `task:${TASK}:notes/media-box.md`, at: 1 };
    await page.evaluate(({ key, old }) => localStorage.setItem(key, JSON.stringify([old])), {
      key: key!,
      old,
    });
    await page.reload();
    await engineFiles(page);
    await expect(unpin(page, "media-box.md")).toHaveAttribute("aria-pressed", "true");
    expect(await stored(page)).toEqual({ [key!]: [old] });
    await page.getByRole("button", { name: /^Weekly backup check/ }).click();
    await expect(page.getByRole("heading", { name: "Weekly backup check" })).toBeVisible();
    await pin(page, "media-box.md").click();
    await page.reload();
    await engineFiles(page);
    await unpin(page, "media-box.md").click();
    await expect(pin(page, "media-box.md")).toBeFocused();
    expect(await stored(page)).toEqual({});
  });

  test("a handed file pinned in one task is not pinned in another task handed the same-named file", async ({
    page,
  }) => {
    await open(page);
    await pin(page, "plan.json").click();
    await expect(unpin(page, "plan.json")).toBeVisible();
    // The other task, then handed the same file, by name, kind and id: its message as it is here.
    type Item = { files?: { name: string }[] };
    type Transcripts = Record<string, { items: Item[] } | undefined>;
    const handed = await page.evaluate(
      (task) =>
        ((window as unknown as Fixture).clawtrateFixture.getState().transcripts as Transcripts)[
          task
        ]!.items.find((item) => item.files?.some((file) => file.name === "plan.json"))!,
      TASK,
    );
    await page.getByRole("button", { name: /^Weekly backup check/ }).click();
    await expect(page.getByRole("heading", { name: "Weekly backup check" })).toBeVisible();
    await expect
      .poll(() =>
        page.evaluate(
          (other) =>
            !!(
              (window as unknown as Fixture).clawtrateFixture.getState().transcripts as Transcripts
            )[other],
          OTHER,
        ),
      )
      .toBe(true);
    await page.evaluate(
      ({ other, handed }) => {
        (window as unknown as Fixture).clawtrateFixture.setState((state) => {
          const all = state.transcripts as Transcripts;
          const there = all[other]!;
          return {
            ...state,
            transcripts: { ...all, [other]: { ...there, items: [...there.items, handed] } },
          };
        });
      },
      { other: OTHER, handed },
    );
    await expect(
      page.locator(".transcript [data-testid='bot-file']").filter({ hasText: "plan.json" }),
    ).not.toHaveCount(0);
    await expect(pin(page, "plan.json")).toHaveAttribute("aria-pressed", "false");
    await expect(pinned(page)).toHaveCount(0);
  });

  test("the Workspace browser has no pins", async ({ page }) => {
    await open(page);
    await library(page)
      .getByRole("button", { name: "Otto's workspace, all files, by folder" })
      .click();
    await expect(page.getByRole("heading", { name: "Otto's workspace" })).toBeVisible();
    await expect(library(page).locator(".file-row").first()).toBeVisible();
    await expect(library(page).locator(".file-pin")).toHaveCount(0);
  });
});

test.describe("library pins at phone width", () => {
  test.use(contextFor(PHONE, "dark"));

  test("every row's pin shows without hover, at a touch size, and pins", async ({ page }) => {
    await open(page);
    await rest(page);
    const first = pin(page, "loop-stops.csv");
    await expect(first).toHaveCSS("opacity", "1");
    const box = (await first.boundingBox())!;
    expect(box.width).toBeGreaterThanOrEqual(40);
    expect(box.height).toBeGreaterThanOrEqual(40);
    await first.tap();
    await expect(pinned(page).locator(".file-name")).toHaveText(["loop-stops.csv"]);
    await expect(unpin(page, "loop-stops.csv")).toBeFocused();
  });
});

for (const size of [WIDE, PHONE]) {
  test.describe(`missing pins at ${size.name}`, () => {
    test.use(contextFor(size, "dark"));
    test("#6741: Pinned names a missing file, checks again and keeps the pin until Unpin", async ({
      page,
    }) => {
      // Here a command removes the file on the next refresh. A reload starts with it back in place.
      await open(page, "dark", `${OTTO_DISK}&panel=open&tab=files&files=commands`);
      await pin(page, "media-box.md").click();
      const panel = library(page);
      const showPinned = async () => {
        await panel.getByRole("button", { name: "Filter and sort" }).click();
        await panel.getByRole("button", { name: "Pinned", exact: true }).click();
      };
      await showPinned();
      const refresh = panel.getByRole("button", { name: "Refresh the file list" });
      const row = pinned(page).locator(".file-row");
      const note = panel.getByTestId("library-pins-missing");
      await refresh.click();
      await expect(row).toContainText("Missing");
      await expect(pinned(page).locator(".file-name")).toHaveText(["media-box.md"]);
      await expect(note).toContainText("media-box.md isn't there now.");
      await rest(page);
      await pictureOnly(page).toHaveScreenshot(`library-pin-missing-dark-${size.name}.png`);
      await recordCommands(page);
      await note.getByRole("button", { name: "Check again" }).click();
      await expect.poll(() => sentCommands(page)).toContain("listTaskFiles");
      await expect(unpin(page, "media-box.md")).toBeVisible();
      await page.reload();
      await expect(unpin(page, "media-box.md")).toBeVisible();
      await expect(row).not.toContainText("Missing");
      await expect(note).toHaveCount(0);
      await showPinned();
      await refresh.click();
      await expect(row).toContainText("Missing");
      await unpin(page, "media-box.md").click();
      await expect(pinned(page)).toHaveCount(0);
      await expect(note).toHaveCount(0);
      await expect(panel.getByTestId("library-no-pins")).toContainText("No pinned files");
      await rest(page);
      await pictureOnly(page).toHaveScreenshot(`library-pin-removed-dark-${size.name}.png`);
      await panel.getByRole("button", { name: "Show all files" }).click();
      await expect(panel.getByRole("button", { name: /pin media-box\.md$/i })).toHaveCount(0);
      await expect(panel.getByRole("alert")).toHaveCount(0);
      await expect.poll(() => stored(page)).toEqual({});
    });
  });
}
