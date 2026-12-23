// Settings on the engine: Advanced's Show thinking and Show commands, this device's own, bring a
// running turn's reasoning and its actions into the conversation at once and stay on after a
// reload, and the turn keeps them in place once it has ended; the
// Turn time limit is the engine's, read back by another page and kept across a restart; the
// theme chosen in the rail's menu is kept on this device from before the page draws; a theme
// chosen in Appearance repaints the whole window and is still chosen after a reload; and a theme
// made there is kept, exports and imports back, and comes back from Delete with Undo.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, test, type Page } from "@playwright/test";
import type { ChildProcess } from "node:child_process";
import { devRunDir } from "../apps/desktop/src/host/runtime.ts";
import { stopChild } from "../e2e/global-setup.ts";
import { cleanUpEngine, engineRecord, startEngineHost } from "./global-setup.ts";
import { startModelEngine, THOUGHT, THOUGHT_REPLY } from "./model-engine.ts";
import { openRunActions } from "./run-actions.ts";
import { seedBot } from "./seed.ts";
import { settingsPage } from "./settings-page.ts";

const URL = process.env.CLAWTRATE_E2E_URL!;
const ROOT = join(import.meta.dirname, "..");

/** Settings, open on a section. */
async function section(page: Page, name: "General" | "Advanced") {
  await page.keyboard.press("ControlOrMeta+,");
  const settings = settingsPage(page);
  await settings.getByRole("button", { name, exact: true }).click();
  return settings;
}
const general = (page: Page) => section(page, "General");
/** Settings, open on Advanced, where Show thinking and Show commands are (#3888). */
const advanced = (page: Page) => section(page, "Advanced");

test("F-551: by default a running turn shows no thinking and no action card; Show thinking and Show commands in Advanced bring them in at once, stay on after a reload, and an ended turn keeps them in place", async ({
  page,
}) => {
  // An engine of this check's own, whose agent reasons and runs a command, then waits.
  const engine = await startModelEngine({});
  try {
    await seedBot(engine.url, "Heather");
    await page.goto(engine.url);
    const transcript = page.getByTestId("transcript");
    const open = () =>
      page
        .getByTestId("bot-list")
        .getByRole("button", { name: /^Heather(,|$)/ })
        .click();
    await open();
    const composer = page.getByTestId("composer-input");
    await composer.fill("Please think about the beds, then wait");
    await composer.press("Enter");
    await expect.poll(() => engine.waiting()).toBe(1);
    await expect(page.getByTestId("status-line")).toBeVisible();

    const thoughts = transcript.locator("details.thought");
    const cards = transcript.locator('details.card.action[data-call="command-1"]');
    await expect(thoughts).toHaveCount(0);
    await expect(cards).toHaveCount(0);

    // Show thinking brings the reasoning in at once, as a Thought line.
    let settings = await advanced(page);
    const thinking = settings.getByRole("switch", { name: "Show thinking" });
    const commands = settings.getByRole("switch", { name: "Show commands" });
    await expect(thinking).toHaveAttribute("aria-checked", "false");
    await expect(commands).toHaveAttribute("aria-checked", "false");
    await thinking.click();
    await expect(thinking).toHaveAttribute("aria-checked", "true");
    await page.keyboard.press("Escape");
    await expect(settings).toHaveCount(0);
    await expect(thoughts).toHaveCount(1);
    await expect(transcript.getByText(THOUGHT, { exact: true })).toHaveCount(1);
    await expect(cards).toHaveCount(0);

    // Show commands brings the action in as its own card, in the turn's line (#4730), and the
    // reasoning before it goes inside.
    const withThought = async () => {
      await openRunActions(page);
      await expect(cards).toHaveCount(1);
      if ((await cards.getAttribute("open")) === null)
        await cards.locator(":scope > summary").click();
      await expect(cards.locator('details.thought[data-place="card"]')).toHaveCount(1);
      await expect(thoughts).toHaveCount(1);
    };
    settings = await advanced(page);
    await commands.click();
    await expect(commands).toHaveAttribute("aria-checked", "true");
    await page.keyboard.press("Escape");
    await expect(settings).toHaveCount(0);
    await openRunActions(page);
    await expect(cards.locator(":scope > summary")).toHaveAccessibleName(/^Ran ls beds\b/);
    await withThought();

    // Both are this device's, and kept: on after a reload, with the turn drawn as they say.
    await page.reload();
    await open();
    await withThought();
    settings = await advanced(page);
    await expect(settings.getByRole("switch", { name: "Show thinking" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await expect(settings.getByRole("switch", { name: "Show commands" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await page.keyboard.press("Escape");

    // The turn goes on to its reply, and its reasoning stays inside the action it led to, also
    // after a reload, when the page has only the engine's record of the ended turn.
    engine.release();
    await expect(transcript.getByText(THOUGHT_REPLY, { exact: true })).toHaveCount(1);
    await expect(page.getByTestId("status-line")).toHaveCount(0);
    await withThought();
    await page.reload();
    await open();
    await expect(transcript.getByText(THOUGHT_REPLY, { exact: true })).toHaveCount(1);
    await withThought();
  } finally {
    await engine.close();
  }
});

/** The turn limit the engine's record holds, read once its host has stopped. */
function keptLimit(run: string): number | null {
  const path = join(devRunDir(ROOT, `e2e-${run}-engine`), "engine", "record.sqlite");
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const row = db.prepare("SELECT turn_limit_minutes FROM settings WHERE id = 1").get() as
      | { turn_limit_minutes: number }
      | undefined;
    return row?.turn_limit_minutes ?? null;
  } finally {
    db.close();
  }
}

test("F-100: the Turn time limit set in General is the engine's: another page reads it, the engine keeps it, and it is there after a restart", async ({
  page,
  browser,
}) => {
  test.setTimeout(90_000);
  // An engine of this check's own: the limit is every turn's on it, and it is started twice.
  const record = engineRecord();
  const staticDir = process.env.CLAWTRATE_E2E_STATIC!;
  let child: ChildProcess | null = null;
  try {
    let host = await startEngineHost(record, staticDir);
    child = host.child;
    await page.goto(host.url);
    await expect(page.getByTestId("plus")).toBeVisible();
    let settings = await general(page);
    const field = settings.getByRole("spinbutton", { name: "Stop a reply that runs longer than" });
    await expect(field).toHaveValue("50");
    await field.fill("7");
    await field.press("Enter");

    // Another device's page reads the engine's limit.
    const other = await browser.newPage();
    try {
      await other.goto(host.url);
      await expect(other.getByTestId("plus")).toBeVisible();
      const theirs = await general(other);
      await expect(
        theirs.getByRole("spinbutton", { name: "Stop a reply that runs longer than" }),
      ).toHaveValue("7");
    } finally {
      await other.close();
    }

    // The engine's record has it once the host has stopped, and a fresh start reads it.
    await page.goto("about:blank");
    await stopChild(child);
    child = null;
    expect(keptLimit(record.run)).toBe(7);
    host = await startEngineHost(record, staticDir);
    child = host.child;
    await page.goto(host.url);
    await expect(page.getByTestId("plus")).toBeVisible();
    settings = await general(page);
    await expect(
      settings.getByRole("spinbutton", { name: "Stop a reply that runs longer than" }),
    ).toHaveValue("7");
  } finally {
    if (child) await stopChild(child);
    cleanUpEngine(record);
  }
});

test("light or dark chosen in Settings › Appearance is kept on this device across a reload, and the rail's menu holds none", async ({
  page,
}) => {
  // The web host opens dark on a light system when nothing has been chosen.
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto(URL);
  const html = page.locator("html");
  const scheme = () => page.evaluate(() => getComputedStyle(document.documentElement).colorScheme);
  const stored = () => page.evaluate(() => localStorage.getItem("clawtrate.theme"));
  const trigger = page.locator(".rail-footer .gateway-pill");
  await expect(trigger).toBeVisible();
  expect(await scheme()).toBe("dark");
  // The rail's menu opens from the keyboard, with no theme in it.
  const menu = page.getByRole("menu", { name: "Computer and settings" });
  for (const key of ["ArrowUp", "ArrowDown"]) {
    await trigger.focus();
    await page.keyboard.press(key);
    await expect(menu.getByRole("menuitem").first()).toBeFocused();
    await expect(menu.getByRole("menuitemradio")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(trigger).toBeFocused();
  }

  const mode = async (label: "Light" | "Dark") => {
    await page.keyboard.press("ControlOrMeta+,");
    const settings = settingsPage(page);
    await settings.getByRole("button", { name: "Appearance", exact: true }).click();
    return settings.getByRole("radiogroup", { name: "Appearance" }).getByRole("radio", {
      name: label,
    });
  };
  for (const [label, theme] of [
    ["Light", "light"],
    ["Dark", "dark"],
  ] as const) {
    await (await mode(label)).click();
    await expect(html).toHaveAttribute("data-theme", theme);
    expect(await stored()).toBe(theme);
    await page.reload();
    await expect(trigger).toBeVisible();
    await expect(html).toHaveAttribute("data-theme", theme);
    expect(await scheme()).toBe(theme);
    await expect(await mode(label)).toBeChecked();
    await page.keyboard.press("Escape");
  }
});

test("a theme chosen in Settings › Appearance repaints the whole window and is still chosen after a reload", async ({
  page,
}) => {
  await page.goto(URL);
  const trigger = page.locator(".rail-footer .gateway-pill");
  await expect(trigger).toBeVisible();
  const html = page.locator("html");
  const colours = () =>
    page.evaluate(() => ({
      ground: getComputedStyle(document.documentElement).getPropertyValue("--bg").trim(),
      rail: getComputedStyle(document.querySelector(".rail-footer")!.closest(".rail")!)
        .backgroundColor,
    }));
  // A switch fades the colours for a moment; each is read once the fade's class is gone.
  const settled = () => expect(html).not.toHaveClass(/(^|\s)ts-switching(\s|$)/);
  const before = await colours();
  expect(before.ground).toBe("#101112");

  const open = async () => {
    await page.keyboard.press("ControlOrMeta+,");
    const settings = settingsPage(page);
    await settings.getByRole("button", { name: "Appearance", exact: true }).click();
    return settings;
  };
  let settings = await open();
  await settings.getByRole("button", { name: "Use Ocean", exact: true }).click();
  await expect(html).toHaveAttribute("data-palette", "ocean");
  await expect(settings.getByRole("button", { name: "Use Ocean", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  // The page and the rail behind Settings both took the theme's colours.
  await settled();
  const chosen = await colours();
  expect(chosen.ground).not.toBe(before.ground);
  expect(chosen.rail).not.toBe(before.rail);

  await page.reload();
  await expect(trigger).toBeVisible();
  await expect(html).toHaveAttribute("data-palette", "ocean");
  expect(await colours()).toEqual(chosen);
  settings = await open();
  await expect(settings.getByRole("button", { name: "Use Ocean", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  // Light keeps the theme: its light colours, and still after a reload.
  await page
    .getByRole("radiogroup", { name: "Appearance" })
    .getByRole("radio", { name: "Light" })
    .click();
  await expect(html).toHaveAttribute("data-theme", "light");
  await settled();
  const light = await colours();
  expect(light.ground).not.toBe(chosen.ground);
  await page.reload();
  await expect(trigger).toBeVisible();
  await expect(html).toHaveAttribute("data-theme", "light");
  await expect(html).toHaveAttribute("data-palette", "ocean");
  expect(await colours()).toEqual(light);
});

test("F-774: a theme made in Add theme is kept across a reload, exports and imports back as the same theme, and Delete has Undo", async ({
  page,
}) => {
  await page.goto(URL);
  const trigger = page.locator(".rail-footer .gateway-pill");
  await expect(trigger).toBeVisible();
  const html = page.locator("html");
  const open = async () => {
    await page.keyboard.press("ControlOrMeta+,");
    const settings = settingsPage(page);
    await settings.getByRole("button", { name: "Appearance", exact: true }).click();
    return settings;
  };
  let settings = await open();
  await settings.getByRole("button", { name: "Add theme" }).click();
  let dialog = page.getByRole("dialog", { name: "Add theme" });
  await dialog.getByRole("textbox", { name: "Theme name" }).fill("Harbour");
  await dialog.getByLabel("Background color").fill("#0e1a26");
  await dialog.getByLabel("Accent color").fill("#e0b040");
  await dialog.getByRole("button", { name: "Save theme" }).click();
  await expect(settings.getByRole("status").filter({ hasText: "Saved Harbour" })).toBeVisible();
  const id = await html.getAttribute("data-palette");
  expect(id).toMatch(/^custom-[0-9a-f]{16}$/);
  const ground = () =>
    page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--bg").trim());
  const chosen = await ground();
  expect(chosen).toBe("#0e1a26");

  await page.reload();
  await expect(trigger).toBeVisible();
  await expect(html).toHaveAttribute("data-palette", id!);
  expect(await ground()).toBe(chosen);

  // Export, then import the same file: a second theme with the same colours.
  settings = await open();
  const card = (name: string) =>
    settings
      .getByRole("listitem")
      .filter({ has: page.getByRole("button", { name: `Use ${name}`, exact: true }) });
  await card("Harbour").getByRole("button", { name: "Options for Harbour" }).click();
  const download = page.waitForEvent("download");
  await page.getByRole("menuitem", { name: "Export JSON" }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe("harbour.json");
  const text = readFileSync((await file.path())!, "utf8");
  expect(JSON.parse(text)).toMatchObject({ version: 1, name: "Harbour", appearance: "dark" });
  await settings.getByRole("button", { name: "Import theme" }).click();
  dialog = page.getByRole("dialog", { name: "Import theme" });
  await dialog.getByRole("textbox", { name: "Theme JSON" }).fill(text);
  await dialog.getByRole("button", { name: "Import and apply" }).click();
  await expect(
    settings.getByRole("status").filter({ hasText: "Imported Harbour 2." }),
  ).toBeVisible();
  await expect(
    card("Harbour 2").getByRole("button", { name: "Use Harbour 2", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  expect(await ground()).toBe(chosen);

  // Delete asks nothing; the mode it was used for goes back to Clawtrate, and Undo brings both back.
  await card("Harbour 2").getByRole("button", { name: "Options for Harbour 2" }).click();
  await page.getByRole("menuitem", { name: "Delete theme" }).click();
  await expect(card("Harbour 2")).toHaveCount(0);
  await expect(html).toHaveAttribute("data-palette", "clawtrate");
  const removed = settings.getByRole("status").filter({ hasText: "Removed Harbour 2" });
  await removed.getByRole("button", { name: "Undo" }).click();
  await expect(card("Harbour 2")).toHaveCount(1);
  await expect(html).not.toHaveAttribute("data-palette", "clawtrate");
  expect(await ground()).toBe(chosen);
});
