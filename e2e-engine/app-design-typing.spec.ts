// Another device chooses an app's new design while something is typed here (#7316). The other device
// is a viewer of the same host. The app keeps nothing of what is typed by itself, so the words are
// only where the person typed them.
import { expect, test } from "@playwright/test";
import type { AppRecordsPage } from "../packages/core/src/index.ts";
import { openTask } from "./handed.ts";
import { openSavedApp, seedApp } from "./seed-app.ts";
import { startScriptEngine } from "./script-engine.ts";
import { seedBot, seedCommand, seedTask } from "./seed.ts";

const html = (
  add: string,
) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Jobs</title><style>
body{font:16px/1.5 system-ui,sans-serif;background:var(--background);color:var(--foreground)}
main{padding:16px}
label,input{display:block;font:inherit}
input,button{box-sizing:border-box;width:100%;min-height:44px}
button{font:inherit;background:var(--foreground);color:var(--background)}
</style></head><body><main>
<label for="job">Job</label><input id="job">
<button id="add">${add}</button>
<ul id="list"></ul>
</main><script>
const jobs = app.records("jobs");
const job = document.getElementById("job");
function draw() {
  document.getElementById("list").innerHTML = jobs.items
    .map((each) => "<li>" + each.text + "</li>")
    .join("");
}
document.getElementById("add").addEventListener("click", () => {
  if (!job.value) return;
  jobs.add({ text: job.value }).catch(() => {});
  job.value = "";
});
app.subscribe(draw);
draw();
</script></body></html>`;

const jobs: Parameters<typeof seedApp>[3] = {
  name: "Jobs",
  icon: "leaf",
  tint: "green",
  collections: [
    {
      key: "jobs",
      label: "Jobs",
      one: "job",
      fields: [{ key: "text", label: "Job", type: "text", required: true }],
    },
  ],
  html: html("Add job"),
};

test("#7316: words typed in an app stay when another device chooses its new design, which opens once they are saved", async ({
  page,
}) => {
  const engine = await startScriptEngine();
  try {
    const { url } = engine;
    const bot = await seedBot(url, "Pip", "full");
    const task = await seedTask(url, bot, "Garden");
    const app = await seedApp(engine, bot, task, jobs, {
      note: "Call it Keep job.",
      html: html("Keep job"),
    });
    const kept = async () => {
      let version = 0;
      let proposed: number | null = null;
      const { records } = await seedCommand<AppRecordsPage>(url, (stamp, state) => {
        ({ version, proposed } = state.apps!.find(({ id }) => id === app)!);
        return { type: "readAppRecords", appId: app, stamp };
      });
      return { version, proposed, jobs: records.map(({ values }) => values.text) };
    };
    expect(await kept()).toEqual({ version: 1, proposed: 2, jobs: [] });
    const view = await openSavedApp(page, url, "Jobs");
    const inside = view.frameLocator("iframe");
    const field = inside.getByLabel("Job", { exact: true });
    await field.click();
    await page.keyboard.type("Water the");
    await expect(field).toHaveValue("Water the");
    await expect(view.getByRole("button", { name: "Use it" })).toBeVisible();

    // The other device chooses the design that waits.
    await seedCommand(url, (stamp) => ({
      ...{ type: "useAppVersion", appId: app, n: 2, proposalOnly: true, stamp },
    }));
    await expect(view.getByRole("button", { name: "Use it" })).toHaveCount(0);
    // It is offered here, or without the repair it is here already and the words are gone.
    const offer = view.getByRole("button", { name: "Switch design" });
    const next = inside.getByRole("button", { name: "Keep job" });
    await expect.poll(async () => (await offer.count()) + (await next.count())).toBe(1);
    await expect(field).toHaveValue("Water the");
    await expect(offer).toBeVisible();
    await expect(field).toBeFocused();
    await page.keyboard.type(" beans");
    await expect(field).toHaveValue("Water the beans");

    // Finished in the design it was begun in, it is saved, and then the new one opens by itself.
    await inside.getByRole("button", { name: "Add job" }).click();
    await expect(next).toBeVisible();
    await expect(offer).toHaveCount(0);
    await expect(inside.getByText("Water the beans", { exact: true })).toBeVisible();
    expect(await kept()).toEqual({ version: 2, proposed: null, jobs: ["Water the beans"] });
  } finally {
    await engine.stop();
  }
});

test("#7855: Open in Apps brings the form from the chat, gives it back on the way back and leaves a different unfinished entry in Apps alone", async ({
  page,
}) => {
  // This check needs the card make_app hands over in the chat. Allow for its design check.
  const check = 30_000 + 14_000;
  test.setTimeout(test.info().timeout + check);
  const engine = await startScriptEngine({
    answer: () => [
      { type: "tool", id: "make-jobs", tool: "make_app", input: jobs },
      { type: "say", pieces: ["Here’s your list."] },
    ],
  });
  try {
    const { url } = engine;
    const bot = await seedBot(url, "Pip", "full");
    await seedTask(url, bot, "Garden");
    await openTask(page, url, "Pip", "Garden");
    const composer = page.getByTestId("composer-input");
    await composer.fill("Make a job list");
    await composer.press("Enter");
    await expect(page.getByTestId("transcript").getByText("Here’s your list.")).toBeVisible({
      timeout: check + 5_000,
    });
    const card = page.getByTestId("app-card");
    await card.getByRole("button", { name: "Save to Apps" }).click();
    const open = card.getByRole("button", { name: "Open in Apps" });
    const chat = card.frameLocator("iframe").getByLabel("Job");
    const view = page.getByTestId("apps-view");
    const apps = view.frameLocator("iframe").getByLabel("Job");
    await chat.fill("Water the beans");
    await open.click();
    await expect(apps).toHaveValue("Water the beans");
    await apps.fill("Water the peas");
    const back = async () => {
      await view.getByRole("button", { name: "Back to apps" }).click();
      await view.getByRole("button", { name: "Back to conversation" }).click();
    };
    await back();
    await expect(chat).toHaveValue("Water the peas");

    // With nothing unfinished in the chat, Apps has a form of its own.
    await chat.fill("");
    await open.click();
    await expect(apps).toHaveValue("");
    await apps.fill("Prune roses");
    await back();
    await expect(chat).toHaveValue("");

    const wide = page.viewportSize()!;
    await page.setViewportSize({ width: 390, height: 844 });
    await chat.fill("Buy seeds");
    await open.click();
    const ask = page.getByRole("alertdialog", { name: "Open in Apps?" });
    await expect(ask).toContainText(
      "The form in Apps has other unsaved changes. What you typed here stays in this chat.",
    );
    await ask.getByRole("button", { name: "Keep editing" }).click();
    await expect(chat).toHaveValue("Buy seeds");
    await open.click();
    await ask.getByRole("button", { name: "Open in Apps" }).click();
    await expect(apps).toHaveValue("Prune roses");
    await page.setViewportSize(wide);
    await back();
    await expect(chat).toHaveValue("Buy seeds");
    const { records } = await seedCommand<AppRecordsPage>(url, (stamp, state) => ({
      type: "readAppRecords",
      appId: state.apps![0]!.id,
      stamp,
    }));
    expect(records).toEqual([]);
  } finally {
    await engine.stop();
  }
});
