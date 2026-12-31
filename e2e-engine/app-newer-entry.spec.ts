// Two devices change the same entries of an app while one of them is offline (#7302). The other
// device is a viewer of the same host, and the app is the smallest one that edits what it lists.
import { expect, test, type Page, type WebSocketRoute } from "@playwright/test";
import type { AppRecordsPage } from "../packages/core/src/index.ts";
import { openSavedApp, seedApp } from "./seed-app.ts";
import { startScriptEngine } from "./script-engine.ts";
import { seedBot, seedCommand, seedTask } from "./seed.ts";

const HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Reps</title><style>
body{font:16px/1.5 system-ui,sans-serif;background:var(--background);color:var(--foreground)}
main{padding:16px}
button{min-width:44px;min-height:44px;font:inherit;background:var(--foreground);color:var(--background)}
</style></head><body><main>
<button id="only">Monday only</button>
<ul id="list"></ul>
</main><script>
const sets = app.records("sets");
let only = false;
function draw() {
  document.getElementById("list").innerHTML = sets.items
    .filter((set) => !only || set.day === "Monday")
    .map((set) => "<li><p>" + set.day + " " + set.reps + '</p><button data-id="' + set.id + '">One more on ' + set.day + "</button></li>")
    .join("");
}
document.addEventListener("click", (event) => {
  const button = event.target.closest("button");
  if (!button) return;
  if (button.id === "only") {
    only = !only;
    return draw();
  }
  const set = sets.items.find((each) => each.id === button.dataset.id);
  sets.update(set.id, { reps: set.reps + 1 }).catch(() => {});
});
app.subscribe(draw);
draw();
</script></body></html>`;

/** The page's own line to its host, which can be cut while every other viewer keeps theirs. */
async function lineOf(page: Page) {
  let away = false;
  let line: { page: WebSocketRoute; host: WebSocketRoute } | undefined;
  await page.routeWebSocket(/\/bridge(\?|$)/, (ws) => {
    if (away) return void ws.close();
    line = { page: ws, host: ws.connectToServer() };
  });
  return {
    async cut() {
      away = true;
      await line!.host.close();
      await line!.page.close();
    },
    back: () => void (away = false),
  };
}

test("#7302: Try again saves the one change shown and leaves a newer entry that a filter hides", async ({
  page,
}) => {
  const engine = await startScriptEngine();
  try {
    const { url } = engine;
    const line = await lineOf(page);
    const bot = await seedBot(url, "Pip", "full");
    const task = await seedTask(url, bot, "Exercises");
    await seedApp(
      engine,
      bot,
      task,
      {
        name: "Reps",
        icon: "dumbbell",
        tint: "green",
        collections: [
          {
            key: "sets",
            label: "Sets",
            one: "set",
            fields: [
              { key: "day", label: "Day", type: "text", required: true },
              { key: "reps", label: "Reps", type: "number", required: true },
            ],
          },
        ],
        html: HTML,
      },
      "saved",
    );
    const view = await openSavedApp(page, url, "Reps");

    const change = (writeId: string, ops: object[]) =>
      seedCommand(url, (stamp, state) => ({
        ...{ type: "writeApp", appId: state.apps![0]!.id, stamp, writeId, ops },
      }));
    /** The reps of each day, as the engine has them. */
    const saved = async () => {
      const { records } = await seedCommand<AppRecordsPage>(url, (stamp, state) => ({
        ...{ type: "readAppRecords", appId: state.apps![0]!.id, stamp },
      }));
      return Object.fromEntries(records.map(({ values }) => [values.day, values.reps]));
    };
    const add = (id: string, day: string, reps: number) => ({
      ...{ op: "add", id, collection: "sets", values: { day, reps } },
    });
    const taken = { outcome: "taken" };
    expect(
      await change("both-days", [add("set-monday", "Monday", 5), add("set-tuesday", "Tuesday", 8)]),
    ).toEqual(taken);

    const inside = view.frameLocator("iframe");
    await expect(inside.getByText("Monday 5", { exact: true })).toBeVisible();
    await expect(inside.getByText("Tuesday 8", { exact: true })).toBeVisible();

    // Offline here: one more rep on each day, and then only Monday is looked at.
    await line.cut();
    await expect(view.getByText("Not connected")).toBeVisible();
    await inside.getByRole("button", { name: "One more on Monday" }).click();
    await inside.getByRole("button", { name: "One more on Tuesday" }).click();
    await expect(view.getByRole("group", { name: "2 entries waiting" })).toBeVisible();
    await inside.getByRole("button", { name: "Monday only" }).click();
    await expect(inside.getByText("Tuesday 8", { exact: true })).toHaveCount(0);

    // Meanwhile the other device sets both days to something else.
    const set = (id: string, was: number, reps: number) => ({
      ...{ op: "update", id, was: { reps: was }, set: { reps } },
    });
    expect(
      await change("elsewhere", [set("set-monday", 5, 20), set("set-tuesday", 8, 30)]),
    ).toEqual(taken);

    line.back();
    const both = view.getByRole("group", { name: "2 entries not saved" });
    await expect(both).toBeVisible({ timeout: 30_000 });
    expect(await saved()).toEqual({ Monday: 20, Tuesday: 30 });
    await both.getByRole("button", { name: "Try again" }).click();

    // Monday's is in. Tuesday's newer entry stands, and what would replace it is shown first.
    const left = view.getByRole("group", { name: "1 entry not saved" });
    await expect
      .poll(async () => ({ left: await left.count(), ...(await saved()) }))
      .toEqual({ left: 1, Monday: 6, Tuesday: 30 });
    await expect(left).toContainText("Day Tuesday · Reps 30 → 9");
    await left.getByRole("button", { name: "Discard" }).click();
    await expect(left).toHaveCount(0);
    await inside.getByRole("button", { name: "Monday only" }).click();
    await expect(inside.getByText("Tuesday 30", { exact: true })).toBeVisible();
    expect(await saved()).toEqual({ Monday: 6, Tuesday: 30 });
  } finally {
    await engine.stop();
  }
});
