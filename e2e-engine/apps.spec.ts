import { startRecordingEngine } from "./recording-engine.ts";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, test, type Page } from "@playwright/test";
import {
  reviewOf,
  type AppActivity,
  type BotDeleteOutcome,
  type BotDeleteRead,
  type BridgeClientMessage,
  type BridgeServerMessage,
} from "../packages/core/src/index.ts";
import { pickFrom } from "../e2e/pick-from.ts";
import { openTask } from "./handed.ts";
import { openSavedApp, seedApp } from "./seed-app.ts";
import { addSetDesign, startScriptEngine, workouts } from "./script-engine.ts";
import { seedBot, seedCommand, seedDelete, seedTask } from "./seed.ts";

// Each design can take 30 s to start a browser and 14 s to check. Wait for the reply
// before looking for the controls the tool makes available.
const designCheck = 30_000 + 14_000;
const reply = { timeout: designCheck + 5_000 };

/**
 * The page's own line to its host, tapped before it opens. While held, the page hears only how an
 * Undo went: nothing of what another device changed, by an update or by reading the list again.
 */
async function holdable(page: Page) {
  const undos = new Set<string>();
  let held: (() => void)[] | undefined;
  await page.routeWebSocket(/\/bridge(\?|$)/, (ws) => {
    const server = ws.connectToServer();
    ws.onMessage((message) => {
      const { id, command } = JSON.parse(String(message)) as BridgeClientMessage;
      if (command.type === "undoAppChange") undos.add(id);
      server.send(message);
    });
    server.onMessage((message) => {
      const said = JSON.parse(String(message)) as BridgeServerMessage;
      const undone = said.type === "result" && undos.has(said.id);
      if (held && !undone) held.push(() => ws.send(message));
      else ws.send(message);
    });
  });
  return {
    hold: () => void (held = []),
    letGo() {
      const sends = held ?? [];
      held = undefined;
      for (const send of sends) send();
    },
  };
}

test("#7490: a new bot in Ask me first uses the guide and shows its first app without a question or approval", async ({
  page,
}) => {
  test.setTimeout(test.info().timeout + designCheck);
  let start = "";
  const engine = await startScriptEngine({
    answer: (_, session) => {
      if (session.permissionMode === "ask") start = session.instructions;
      return undefined;
    },
  });
  try {
    const bot = await seedBot(engine.url, "Pip");
    await seedTask(engine.url, bot, "Exercises");
    await openTask(page, engine.url, "Pip", "Exercises");
    const field = page.getByTestId("composer-input");
    await field.fill("Make a workout tracker");
    await field.press("Enter");
    await expect(page.getByTestId("transcript").getByText("Here’s your tracker.")).toBeVisible(
      reply,
    );
    await expect(
      page.getByTestId("app-card").getByRole("button", { name: "Save to Apps" }),
    ).toBeVisible();
    expect(start).toContain("list_apps with making:true");
    expect(start).toContain("Skip shell commands");
    await expect(page.getByRole("button", { name: "Stop Pip" })).toHaveCount(0);
    // This engine has one turn. Count every request, including ones already answered or closed.
    await engine.drop();
    const db = new DatabaseSync(join(engine.home, "record.sqlite"), { readOnly: true });
    try {
      expect(db.prepare("SELECT status FROM turns").all()).toEqual([{ status: "finished" }]);
      expect(db.prepare("SELECT kind, prompt FROM requests").all()).toEqual([]);
      expect(
        db.prepare("SELECT engine_tool, engine_title, status FROM items ORDER BY ordinal").all(),
      ).toEqual([
        { engine_tool: "list_apps", engine_title: "App guide", status: "completed" },
        { engine_tool: "make_app", engine_title: "Workouts", status: "completed" },
      ]);
    } finally {
      db.close();
    }
  } finally {
    await engine.stop();
  }
});

test("#6634: a saved app shares entries with its chat and keeps them through a redesign, Undo and an engine restart", async ({
  page,
}) => {
  test.setTimeout(test.info().timeout + 2 * designCheck);
  const transcript = page.getByTestId("transcript");
  const engine = await startScriptEngine();
  try {
    const { url } = engine;
    const bot = await seedBot(url, "Pip", "full");
    const other = await seedBot(url, "June");
    await seedTask(url, bot, "Exercises");
    await openTask(page, url, "Pip", "Exercises");
    const field = page.getByTestId("composer-input");
    const send = async (text: string) => {
      await field.fill(text);
      await field.press("Enter");
    };
    await send("Make a workout tracker");
    await expect(transcript.getByText("Here’s your tracker.")).toBeVisible(reply);
    const card = page.getByTestId("app-card");
    const save = card.getByRole("button", { name: "Save to Apps" });
    await expect(save).toBeVisible();
    await save.click();
    const entry = "Remove Squat 60 kg × 5";
    await card.frameLocator("iframe").getByRole("button", { name: "Log set" }).click();
    const inChat = card.frameLocator("iframe").getByRole("button", { name: entry });
    await expect(inChat).toBeVisible();
    await card.getByRole("button", { name: "Open in Apps" }).click();
    const view = page.getByTestId("apps-view");
    const inside = view.frameLocator("iframe");
    const logged = inside.getByRole("button", { name: entry });
    await expect(logged).toBeVisible();
    await view.getByTestId("app-edit").click();
    await expect(page.getByRole("button", { name: "Remove Workouts" })).toBeVisible();
    await expect(card).toHaveText("Workouts", { useInnerText: true });
    await send("Call it Add set");
    const tag = transcript.getByRole("button", { name: "Workouts", exact: true });
    await expect(tag).toBeVisible();
    await expect(transcript.getByText("You can try the new design now.")).toBeVisible(reply);
    await expect(view.getByText("New design ready")).toBeVisible();
    await expect(inside.getByRole("button", { name: "Log set" })).toBeVisible();
    await view.getByRole("button", { name: "Use it" }).click();
    await expect(inside.getByRole("button", { name: "Add set" })).toBeVisible();
    await expect(logged).toBeVisible();
    await view.getByRole("button", { name: "Back to apps" }).click();
    await view.getByRole("button", { name: "Back to conversation" }).click();
    await expect(view).toHaveCount(0);
    await expect(inChat).toBeVisible();
    await tag.click();
    await expect(logged).toBeVisible();
    const more = async (name: string, item: string) => {
      await view.getByRole("button", { name: `More for ${name}` }).click();
      await page.getByRole("menuitem", { name: item }).click();
    };
    await more("Workouts", "Rename…");
    const look = page.getByTestId("app-look");
    await look.getByLabel("Name", { exact: true }).fill("Training");
    await look.getByRole("button", { name: "Save" }).click();
    await expect(view.getByRole("heading", { name: "Training" })).toBeVisible();
    const pin = view.getByRole("button", { name: "Pin", exact: true });
    await pin.click();
    await expect(pin).toHaveAttribute("aria-pressed", "true");
    await more("Training", "Who can use it…");
    const access = page.getByTestId("app-access");
    const june = access.getByRole("button", { name: /^June/ });
    await expect(june).toContainText("Off");
    await seedCommand(url, (stamp, state) => ({
      type: "setAppAccess",
      appId: state.apps![0]!.id,
      botId: other,
      level: "change",
      stamp,
    }));
    await expect(june).toContainText("Can change");
    await pickFrom(june, "Can read");
    await expect(june).toContainText("Can read");
    await access.getByRole("button", { name: "Close" }).click();
    await more("Training", "Delete…");
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("1 entry");
    await dialog.getByRole("button", { name: "Delete" }).click();
    await view.getByRole("button", { name: "Undo" }).click();
    await page.getByRole("button", { name: "Training", exact: true }).click();
    await expect(logged).toBeVisible();

    await engine.drop();
    await expect(view.getByText("Not connected")).toBeVisible();
    await inside.getByLabel("Reps", { exact: true }).fill("3");
    await inside.getByRole("button", { name: "Add set" }).click();
    const waiting = view.getByRole("group", { name: "1 entry waiting" });
    await expect(waiting).toContainText("Saves when you’re back online");
    await expect(waiting.getByRole("button")).toHaveText("Discard");
    await engine.back();
    await expect(waiting).toHaveCount(0);
    await expect(inside.getByRole("button", { name: "Remove Squat 60 kg × 3" })).toBeVisible();
    await expect(pin).toHaveAttribute("aria-pressed", "true", { timeout: 30000 });
    await expect(logged).toBeVisible();
    await more("Training", "Who can use it…");
    await expect(june).toContainText("Can read");
    await access.getByRole("button", { name: "Close" }).click();
    await view.getByTestId("app-edit").click();
    await field.fill("Add a timer");
    await seedCommand(url, (stamp, state) => ({
      type: "removeApp",
      appId: state.apps![0]!.id,
      stamp,
    }));
    await expect(page.getByTestId("composer").getByText("App unavailable")).toBeVisible();
    await expect(field).toBeFocused();
    await field.press("Enter");
    await expect(page.getByText("That app is no longer available.", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Remove app", exact: true }).click();
    await expect(field).toHaveValue("Add a timer");
  } finally {
    await engine.stop();
  }
});

test("#6634: seven entries survive trying and restoring both designs, undoing a removal and restoring the app", async ({
  page,
}) => {
  const engine = await startScriptEngine();
  try {
    const { url } = engine;
    const bot = await seedBot(url, "Pip", "full");
    const task = await seedTask(url, bot, "Exercises");
    await seedApp(engine, bot, task, workouts(), addSetDesign());
    const line = await holdable(page);
    const view = await openSavedApp(page, url, "Workouts");
    const inside = view.locator("iframe:visible").contentFrame();
    const entries = inside.getByRole("button", { name: /^Remove Squat/ });
    const more = async (name: string) => {
      await view.getByRole("button", { name: "More for Workouts" }).click();
      await page.getByRole("menuitem", { name }).click();
    };
    for (let count = 1; count <= 7; count++) {
      await inside.getByRole("button", { name: "Log set" }).click();
      await expect(entries).toHaveCount(count);
    }
    await view.getByRole("button", { name: "Use it" }).click();
    await expect(inside.getByRole("button", { name: "Add set" })).toBeVisible();
    const history = page.getByTestId("app-history");
    for (const name of ["Log set", "Add set"]) {
      await expect(entries).toHaveCount(7);
      await more("Designs…");
      await expect(history.getByText("Current")).toBeVisible();
      await history.getByRole("button", { name: "Preview" }).click();
      await expect(inside.getByRole("button", { name })).toBeVisible();
      await expect(entries).toHaveCount(7);
      await entries.first().click();
      await expect(entries).toHaveCount(6);
      await view.getByRole("button", { name: "Use this design" }).click();
      await expect(inside.getByRole("button", { name })).toBeVisible();
      await expect(entries).toHaveCount(7);
    }
    await entries.first().click();
    await expect(entries).toHaveCount(6);
    await more("What changed…");
    const undo = history.getByRole("button", { name: "Undo" });
    await expect(undo.first()).toHaveAccessibleDescription(/^Removed Squat/);
    await undo.first().click();
    await expect(undo.first()).toHaveAccessibleDescription(/^Restored Squat/);
    await expect(history.getByRole("status")).toHaveText("Restored Squat");
    await expect(undo).toHaveCount(7);
    const { changes } = await seedCommand<AppActivity>(url, (stamp, state) => ({
      type: "readAppActivity",
      appId: state.apps![0]!.id,
      stamp,
    }));
    // The list here doesn't show another device's edit yet, so its first Undo is the restored set's.
    line.hold();
    expect(
      await seedCommand(url, (stamp, state) => ({
        type: "writeApp",
        appId: state.apps![0]!.id,
        stamp,
        writeId: "another-edit",
        ops: [{ op: "update", id: changes[0]!.recordId, was: { reps: 5 }, set: { reps: 6 } }],
      })),
    ).toMatchObject({ outcome: "taken" });
    await undo.first().click();
    await expect(history.getByRole("alert")).toContainText("That entry changed since.");
    line.letGo();
    await expect(history.getByText("Changed Squat")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(entries).toHaveCount(7);
    await more("Export…");
    for (const format of ["JSON", "CSV"]) {
      const download = page.waitForEvent("download");
      await history.getByRole("button", { name: `Save ${format}` }).click();
      const text = await readFile(await (await download).path(), "utf8");
      if (format === "JSON") {
        const { records } = JSON.parse(text);
        expect(records).toHaveLength(7);
        expect(records).toMatchObject(
          Array.from({ length: 7 }, () => ({ values: { unit: "kg" } })),
        );
      } else expect(text.match(/"Squat"/g)).toHaveLength(7);
    }
    await page.keyboard.press("Escape");
    await more("Delete…");
    await page.getByRole("dialog").getByRole("button", { name: "Delete" }).click();
    await view.getByRole("button", { name: "Recently deleted" }).click();
    await history.getByRole("button", { name: "Restore" }).click();
    await expect(history.getByText("Restored Workouts")).toBeVisible();
    await page.keyboard.press("Escape");
    await view.getByRole("button", { name: /^Workouts,/ }).click();
    await expect(entries).toHaveCount(7);
  } finally {
    await engine.stop();
  }
});

test("#7342: a device that doesn't say apps will go deletes none: the chat and the bot stay, and the app keeps its entry until the person is told and deletes it", async ({
  page,
}) => {
  let app = "";
  const engine = await startScriptEngine({
    answer: () => [
      { type: "tool", id: "show-workouts", tool: "read_app", input: { app, show: true } },
    ],
  });
  try {
    const { url } = engine;
    const botId = await seedBot(url, "Pip", "full");
    const task = await seedTask(url, botId, "Exercises");
    app = await seedApp(engine, botId, task, workouts(), "unsaved");
    await openTask(page, url, "Pip", "Exercises");
    const field = page.getByTestId("composer-input");
    await field.fill("Show my workout tracker");
    await field.press("Enter");
    const inside = page.getByTestId("app-card").frameLocator("iframe");
    const entry = inside.getByRole("button", { name: "Remove Squat 60 kg × 5" });
    await inside.getByRole("button", { name: "Log set" }).click();
    await expect(entry).toBeVisible();

    // An app from before the warning sends no count of the apps it named. Its delete of the chat is
    // refused, and the app is there on a page that reads it fresh.
    const why = "Update Clawtrate on this device to see what will be deleted.";
    await expect(seedDelete(url, task)).rejects.toThrow(why);
    await openTask(page, url, "Pip", "Exercises");
    await expect(entry).toBeVisible();

    // The same for its bot, folder and all: it never leaves the list, and the question gets the number.
    const read = await seedCommand<BotDeleteRead>(url, () => ({ type: "readBotDelete", botId }));
    const { reviewedApps: _, ...reviewed } = reviewOf(read);
    const outcome = await seedCommand<BotDeleteOutcome>(url, (stamp) => ({
      type: "deleteBot",
      botId,
      stamp,
      deleteFiles: true,
      reviewed,
      typed: read.confirm.text,
    }));
    expect(outcome).toMatchObject({
      ...{ kind: "changed", reason: "apps" },
      read: { listed: true, unsavedApps: 1 },
    });
    await openTask(page, url, "Pip", "Exercises");
    await expect(entry).toBeVisible();

    // Here the question says the app goes too, and only then does Delete take the chat.
    const row = page
      .getByRole("list", { name: "Pip's tasks" })
      .getByTestId("task")
      .filter({ hasText: "Exercises" });
    await row.focus();
    await page.keyboard.press("Shift+F10");
    await page.getByRole("menuitem", { name: "Delete…" }).click();
    const dialog = page.getByRole("dialog", { name: "Delete “Exercises”?" });
    await expect(dialog).toContainText(
      "1 app made here that you haven't saved goes too, with everything kept in it. Saved apps stay in Apps.",
    );
    await expect(entry).toBeVisible();
    await dialog.getByRole("button", { name: "Delete" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(row).toHaveCount(0);
  } finally {
    await engine.stop();
  }
});

test("#7032: the packing list keeps ten ticks from another device and a draft stays through Open in Apps", async ({
  page,
  browser,
}) => {
  const html = `<input id="note" aria-label="Note"><button>Save note</button><button id="redraw">Redraw</button><div></div><script>
    let field = document.querySelector("input");
    document.getElementById("redraw").onclick = () => {
      const next = field.cloneNode();
      next.value = field.value;
      next.setAttribute("data-redrawn", "yes");
      field.replaceWith(next);
      field = next;
    };
    field.value = localStorage.getItem("note") || "";
    document.querySelector("button").onclick = () => localStorage.setItem("note",field.value);
    const items = JSON.parse(localStorage.getItem("items") || "null") || Array(11).fill(false);
    localStorage.setItem("items", JSON.stringify(items));
    items.forEach((packed, i) => {
      const box = document.createElement("input");
      box.type = "checkbox";
      box.checked = packed;
      box.setAttribute("aria-label", "Item " + i);
      box.addEventListener(i === 0 ? "click" : "change", () => {
        items[i] = box.checked;
        localStorage.setItem("items", JSON.stringify(items));
      });
      document.querySelector("div").appendChild(box);
    });
  </script>`;
  const engine = await startRecordingEngine({
    answer: () => [
      { type: "tool", id: "pack", tool: "render_page", input: { html, title: "Packing list" } },
      { type: "say", pieces: ["Here."] },
    ],
  });
  const other = await browser.newPage();
  try {
    const { url } = engine;
    const bot = await seedBot(url, "Pip", "full");
    await seedTask(url, bot, "Trip");
    await openTask(page, url, "Pip", "Trip");
    const field = page.getByTestId("composer-input");
    await field.fill("Make a packing list");
    await field.press("Enter");
    const sheet = page.getByTestId("interactive-page");
    await expect(sheet.frameLocator("iframe").getByRole("checkbox")).toHaveCount(11);
    await sheet.getByRole("button", { name: "Save as app" }).click();
    await openTask(other, url, "Pip", "Trip");
    const first = page.getByTestId("app-card").frameLocator("iframe");
    const second = other.getByTestId("app-card").frameLocator("iframe");
    const note = first.getByRole("textbox");
    const stays = page.getByText("Another device changed this page.");
    const drops = page
      .getByRole("status")
      .filter({ hasText: "This page changed on another device." })
      .getByText("Refreshing replaces what you entered in “Note”.");
    const changed = stays.or(drops);
    const refresh = page.getByRole("button", { name: "Refresh", exact: true });
    await note.fill("Still typing");
    for (let i = 0; i < 10; i++) await second.getByRole("checkbox").nth(i).check();
    const saved = () =>
      seedCommand<{ values: [string, string][] }>(url, (stamp, state) => ({
        type: "readApp",
        appId: state.apps![0]!.id,
        stamp,
      })).then(({ values }) => new Map(values));
    const items = async () => JSON.parse((await saved()).get("items")!);
    await expect.poll(items).toEqual([...Array(10).fill(true), false]);
    await expect(note).toHaveValue("Still typing");
    await expect(drops).toBeVisible();
    await first.getByText("Redraw").click();
    await expect(note).toHaveAttribute("data-redrawn", "yes");
    await expect(note).toHaveValue("Still typing");
    await expect(changed).toBeVisible();
    await expect(first.locator("input:checked")).toHaveCount(0);
    await first.getByRole("checkbox").last().check();
    await expect.poll(items).toEqual(Array(11).fill(true));
    await expect(second.locator("input:checked")).toHaveCount(11);
    await expect(note).toHaveValue("Still typing");
    await first.getByText("Save note").click();
    await expect(stays).toBeVisible();
    await expect(
      page.getByText("What you typed and didn't save goes when you refresh."),
    ).toBeVisible();
    await refresh.click();
    await expect(changed).toBeHidden();
    await expect(first.locator("input:checked")).toHaveCount(11);
    await expect(note).toHaveValue("Still typing");

    await expect(second.getByRole("textbox")).toHaveValue("Still typing");
    await note.fill("Discard this");
    await second.getByRole("checkbox").first().uncheck();
    await expect(drops).toBeVisible();
    const open = page.getByTestId("app-card").getByRole("button", { name: "Open in Apps" });
    const ask = page.getByRole("alertdialog", { name: "Open in Apps?" });
    const apps = page.getByTestId("apps-view");
    for (const [words, line] of [
      ["Discard this", drops],
      ["", stays],
    ] as const) {
      if (!words) {
        await note.clear();
        await expect(note).toBeFocused();
        await expect(line).toBeVisible();
        await note.blur();
      }
      await open.click();
      await apps.getByRole("button", { name: "Back to apps" }).click();
      await apps.getByRole("button", { name: "Back to conversation" }).click();
      await expect(ask).toBeHidden();
      await expect(note).toHaveValue(words);
      await expect(line).toBeVisible();
    }
    await refresh.click();
    await expect(changed).toBeHidden();
    await expect(first.locator("input:checked")).toHaveCount(10);
    await expect(note).toHaveValue("Still typing");
    await note.fill("Mine");
    await second.getByRole("textbox").fill("Theirs");
    await second.getByText("Save note").click();
    await expect.poll(async () => (await saved()).get("note")).toBe("Theirs");
    await first.getByText("Save note").click();
    const review = page.getByRole("group", { name: "1 entry not saved" });
    await expect(review).toContainText(
      "Try again replaces the saved values shown here with yours.",
    );
    await expect(review).toContainText("note · Theirs → Mine");
    await expect(note).toHaveValue("Mine");
    await review.getByRole("button", { name: "Try again" }).click();
    await expect.poll(async () => (await saved()).get("note")).toBe("Mine");
    await expect(review).toBeHidden();
    await refresh.click();
    await expect(changed).toBeHidden();
    await open.click();
    await expect(
      page.getByTestId("apps-view").frameLocator("iframe").getByRole("textbox"),
    ).toHaveValue("Mine");
    await expect(ask).toBeHidden();
  } finally {
    await other.close();
    await engine.stop();
  }
});
