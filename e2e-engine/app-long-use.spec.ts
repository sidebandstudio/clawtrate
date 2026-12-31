import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { openRecord } from "../packages/engine/src/index.ts";
import { openTask } from "./handed.ts";
import { startRecordingEngine } from "./recording-engine.ts";
import { openSavedApp, seedApp } from "./seed-app.ts";
import { startScriptEngine } from "./script-engine.ts";
import { seedBot, seedCommand, seedTask } from "./seed.ts";

const expenses = {
  ...{ name: "Expenses", icon: "wallet", tint: "green" },
  collections: [
    {
      ...{ key: "costs", label: "Costs", one: "cost" },
      fields: [
        { key: "shop", label: "Shop", type: "text", required: true },
        { key: "price", label: "Price", type: "number", required: true },
        { key: "day", label: "Day", type: "date", required: true },
      ],
    },
  ],
  html: `<button id="add">Add coffee</button><ul></ul><script>
    const costs = app.records("costs");
    const show = () => {
      if (costs.loading) return;
      document.querySelector("ul").innerHTML = costs.items.toReversed().map(({ shop, price, day }) =>
        "<li><span>" + day + "</span> <b>" + shop + "</b> <span>" + price + "</span> <button>Delete</button></li>",
      ).join("");
    };
    costs.subscribe(show);
    document.getElementById("add").onclick = () => costs.add({ shop: "Coffee", price: 4, day: "2026-12-01" });
    show();
  </script>`,
} satisfies Parameters<typeof seedApp>[3];

test("#8781: an app that lists every entry still opens and saves with 2,000 of them", async ({
  page,
}) => {
  const engine = await startScriptEngine();
  try {
    const bot = await seedBot(engine.url, "Pip", "full");
    const task = await seedTask(engine.url, bot, "Money");
    const appId = await seedApp(engine, bot, task, expenses, "saved");
    await engine.drop();
    const record = openRecord(join(engine.home, "record.sqlite"));
    try {
      for (let at = 0; at < 2_000; at += 50) {
        const ops = Array.from({ length: 50 }, (_, i) => ({
          ...{ op: "add", id: `cost-${at + i}`, collection: "costs" },
          values: { shop: "Bakery ".repeat(i % 4 ? 1 : 500), price: 7, day: "2026-10-01" },
        }));
        const id = `costs-${at}`;
        const { receipt } = record.commit({
          ...{ id, kind: "app.write", at: Date.now(), payload: { appId, ops } },
        });
        expect(receipt.error).toBeNull();
      }
    } finally {
      record.close();
    }
    await engine.back();
    const view = await openSavedApp(page, engine.url, "Expenses");
    const rows = view.frameLocator("iframe").getByRole("listitem");
    await expect(rows).toHaveCount(2_000, { timeout: 20_000 });
    await view.frameLocator("iframe").getByRole("button", { name: "Add coffee" }).click();
    await expect(rows.first()).toContainText("Coffee");
    await expect(rows).toHaveCount(2_001);
    await expect(view.getByText("This page stopped working.")).toBeHidden();
  } finally {
    await engine.stop();
  }
});

test("#8833: one press can delete a list of 120 entries", async ({ page }) => {
  const html = `<button id="all">Delete all</button><ul></ul><script>
    const costs = app.records("costs");
    const show = () => document.querySelector("ul").innerHTML = costs.items.map(({ shop }) => "<li>" + shop + "</li>").join("");
    costs.subscribe(show);
    document.getElementById("all").onclick = () => costs.items.forEach(({ id }) => costs.remove(id));
    show();
  </script>`;
  const engine = await startScriptEngine();
  try {
    const bot = await seedBot(engine.url, "Pip", "full");
    const task = await seedTask(engine.url, bot, "Money");
    const appId = await seedApp(engine, bot, task, { ...expenses, html }, "saved");
    await engine.drop();
    const record = openRecord(join(engine.home, "record.sqlite"));
    try {
      for (let at = 0; at < 120; at += 40) {
        const ops = Array.from({ length: 40 }, (_, i) => ({
          ...{ op: "add", id: `cost-${at + i}`, collection: "costs" },
          values: { shop: "Bakery", price: 7, day: "2026-10-01" },
        }));
        const { receipt } = record.commit({
          ...{ id: `costs-${at}`, kind: "app.write", at: Date.now(), payload: { appId, ops } },
        });
        expect(receipt.error).toBeNull();
      }
    } finally {
      record.close();
    }
    await engine.back();
    const view = await openSavedApp(page, engine.url, "Expenses");
    const inside = view.frameLocator("iframe");
    await expect(inside.getByRole("listitem")).toHaveCount(120);
    await inside.getByRole("button", { name: "Delete all" }).click();
    await expect(inside.getByRole("listitem")).toHaveCount(0, { timeout: 20_000 });
  } finally {
    await engine.stop();
  }
});

test("#8782: a saved page that is full says that the last change wasn't saved, until there is room", async ({
  page,
}) => {
  // As a bot writes it: the list grows by one line a day, and a full storage is passed over.
  const html = `<button id="log">Log</button><button id="clear">Clear old</button><output></output><script>
    let days = JSON.parse(localStorage.getItem("days") || "[]");
    const show = () => document.querySelector("output").textContent = days.length + " days";
    const save = () => {
      try { localStorage.setItem("days", JSON.stringify(days)); } catch {}
      localStorage.setItem("last", String(days.length));
      show();
    };
    document.getElementById("log").onclick = () => { days.push("Slept well. ".repeat(1200)); save(); };
    document.getElementById("clear").onclick = () => { days = days.slice(-1); save(); };
    show();
  </script>`;
  const engine = await startRecordingEngine({
    answer: () => [
      { type: "tool", id: "diary", tool: "render_page", input: { html, title: "Diary" } },
      { type: "say", pieces: ["Here."] },
    ],
  });
  try {
    const bot = await seedBot(engine.url, "Pip", "full");
    await seedTask(engine.url, bot, "Sleep");
    await openTask(page, engine.url, "Pip", "Sleep");
    const field = page.getByTestId("composer-input");
    await field.fill("Make a sleep diary");
    await field.press("Enter");
    const sheet = page.getByTestId("interactive-page");
    await sheet.getByRole("button", { name: "Save as app" }).click();
    const card = page.getByTestId("app-card");
    const inside = card.frameLocator("iframe");
    const log = inside.getByRole("button", { name: "Log" });
    const full = card.getByText(
      "Your last change was not saved. This page is full. Delete something in it first.",
    );
    const saved = () =>
      seedCommand<{ values: [string, string][] }>(engine.url, (stamp, state) => ({
        type: "readApp",
        appId: state.apps![0]!.id,
        stamp,
      })).then(({ values }) => JSON.parse(new Map(values).get("days") ?? "[]").length);
    for (const count of [1, 2, 3]) {
      await log.click();
      await expect(inside.locator("output")).toHaveText(`${count} days`);
    }
    await expect.poll(saved).toBe(2);
    await expect(full).toBeVisible();
    await inside.getByRole("button", { name: "Clear old" }).click();
    await expect(full).toBeHidden();
    await expect.poll(saved).toBe(1);
  } finally {
    await engine.stop();
  }
});
