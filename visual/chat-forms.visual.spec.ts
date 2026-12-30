// What is typed in an app or a page in a chat, once the chat is left (#7990). The app and the page
// keep nothing themselves here: only the frame has the words. Everything in them is made up.
import { expect, test, type Page } from "@playwright/test";
import type { BridgeCommand, ClawtrateState } from "../packages/core/src/index.ts";
import { rail, sent, setState, view } from "./apps-helpers.ts";
import { contextFor, openFixture, OTTO_DISK, SIZES } from "./fixture.ts";

type FixtureWindow = {
  clawtrateBudgetEdits(answer: string): void;
  clawtrateFixture: {
    getState(): ClawtrateState;
    setState(change: (state: ClawtrateState) => ClawtrateState): void;
    invoke(command: BridgeCommand): Promise<unknown>;
  };
};

const FORM = `<label>Draft<input id="draft"></label><button id="save">Save</button><p id="now"></p>
<script>
  const sets = app.records("sets");
  const draft = document.getElementById("draft");
  document.getElementById("save").addEventListener("click", async () => {
    await sets.add({ exercise: draft.value, date: "2026-01-01", reps: 1, weight: 1 });
    draft.value = "";
  });
  app.subscribe(() => {
    const set = sets.items[0];
    document.getElementById("now").textContent = set ? set.reps + " at " + set.weight : "Ready";
    if (set && set.reps === 7 && set.weight === 60) sets.update(set, { weight: set.reps * 10 });
  });
</script>`;

/** The chat Otto made an app in, with a form that keeps nothing. */
async function openApp(page: Page) {
  // An app keeps the design it opened with, so the form is in place before the chat is opened.
  await openFixture(
    page,
    "scene=main&bot=otto&task=agent:otto:backup-check&access=admin&panel=closed&apps=chat",
  );
  await page.evaluate((form) => {
    const fixture = (window as unknown as FixtureWindow).clawtrateFixture;
    const invoke = fixture.invoke.bind(fixture);
    fixture.invoke = async (command) => {
      if (command.type === "readAppSource" && command.n === 2)
        return { n: 2, source: "<p>New design</p>" + form, collections: [] };
      const answer = await invoke(command);
      if (command.type === "readAppChanges")
        document.body.dataset.read = String((answer as { changed: number }).changed);
      return command.type === "readAppSource" ? { ...(answer as object), source: form } : answer;
    };
  }, FORM);
  await toOpenTask(page);
  const card = page.getByTestId("app-card");
  const inside = card.frameLocator("iframe");
  await expect(inside.locator("#now")).toHaveText("Ready");
  return { card, inside, draft: inside.getByLabel("Draft") };
}
const task = (page: Page, name: RegExp) =>
  page.getByTestId("task-list").getByRole("button", { name }).first();
const toOtherTask = (page: Page) => task(page, /weekly backup check/i).click();
const toOpenTask = (page: Page) => task(page, /disk almost full|solar system/i).click();
const bot = (page: Page, name: string) =>
  page.getByTestId("bot").and(page.getByRole("button", { name: new RegExp(`^${name}\\b`) }));
const away = (page: Page) => page.locator(".kept-pages iframe");
const mark = (page: Page) =>
  page.locator(".kept-page iframe").evaluate((frame) => frame.setAttribute("data-first", ""));
const STARTED_OVER = "This form started over. You had typed:";
const note = (page: Page) => page.getByRole("group", { name: STARTED_OVER });

/** A page with a field of its own, which keeps nothing. */
async function openPage(page: Page, scene = "page-budget") {
  await openFixture(page, `scene=${scene}&${OTTO_DISK}&access=admin&panel=closed`);
  await page.evaluate(() => {
    const fixture = (window as unknown as FixtureWindow).clawtrateFixture;
    const invoke = fixture.invoke.bind(fixture);
    fixture.invoke = async (command) => {
      const answer = await invoke(command);
      if (command.type !== "readChatFile") return answer;
      const read = answer as { bytes: number; transfer: { data: string } };
      const more =
        '<label>Idea<textarea id="idea"></textarea></label><label>Door code<input type="password"></label>';
      const data = btoa(atob(read.transfer.data).replace(/(<\/body>|$)/, more + "$1"));
      return { ...read, bytes: read.bytes + more.length, transfer: { ...read.transfer, data } };
    };
  });
  await toOtherTask(page);
  await toOpenTask(page);
  const sheet = page.getByTestId("interactive-page");
  const inside = sheet.frameLocator("iframe");
  return { sheet, idea: inside.getByLabel("Idea"), code: inside.getByLabel("Door code") };
}
/** One edit goes to the bot, whose answer is a new version of the page. */
async function sendEdit(page: Page) {
  const sheet = page.getByTestId("interactive-page");
  await sheet.getByRole("button", { name: "Mark an edit" }).click();
  await sheet.frameLocator("iframe").locator("#title").click();
  await sheet.getByRole("textbox", { name: /^Describe the edit: / }).fill("Shorter, please.");
  await sheet.getByRole("button", { name: "Add edit" }).click();
  await sheet.getByRole("button", { name: "Apply 1 edit" }).click();
}
const revise = (page: Page) =>
  page.evaluate(() => (window as unknown as FixtureWindow).clawtrateBudgetEdits("revised"));

for (const size of SIZES.filter(({ name }) => name === "1440"))
  test.describe(`forms in a chat, ${size.name}`, () => {
    test.use(contextFor(size));

    for (const way of ["Apps", "another bot's chat"])
      test(`#7990: words typed in an app in a chat are there after a visit to ${way}`, async ({
        page,
      }) => {
        const { draft, inside } = await openApp(page);
        await draft.fill("Slow squats");
        await mark(page);
        for (const visit of [1, 2]) {
          if (way === "Apps") {
            await rail(page).getByRole("button", { name: "Apps", exact: true }).click();
            await expect(view(page)).toBeVisible();
          } else {
            await bot(page, "Pip").click();
            await expect(page.locator(".title-pill")).toHaveAccessibleName(/^Pip\b/);
          }
          await expect(away(page), `visit ${visit}`).toHaveCount(1);
          await expect(away(page)).toBeHidden();
          if (way === "Apps")
            await view(page).getByRole("button", { name: "Back to conversation" }).click();
          else {
            await bot(page, "Otto").click();
            await toOpenTask(page);
          }
          await expect(draft).toHaveValue("Slow squats");
          await expect(away(page)).toHaveCount(0);
          await expect(page.locator("iframe[data-first]")).toHaveCount(1);
        }
        await expect(page.getByRole("alertdialog")).toHaveCount(0);
        expect(await sent(page, "writeApp")).toEqual([]);
        await inside.getByRole("button", { name: "Save" }).click();
        await expect(draft).toHaveValue("");
        expect(await sent(page, "writeApp")).toMatchObject([
          { ops: [{ op: "add", values: { exercise: "Slow squats" } }] },
        ]);
        // Saved, the form has nothing to keep, and a frame isn't held for it.
        await toOtherTask(page);
        await expect(page.locator(".kept-page iframe")).toHaveCount(0);
      });

    test("#7990: a hidden app writes nothing and has the records as they are now on return", async ({
      page,
    }) => {
      const { draft, inside } = await openApp(page);
      await draft.fill("Keep this");
      await toOtherTask(page);
      await expect(away(page)).toHaveCount(1);
      // Another device adds a set, then corrects it. Shown, the app answers the first with a write.
      const change = (n: number, reps: number) =>
        page.evaluate(
          async ({ n, reps }) => {
            const fixture = (window as unknown as FixtureWindow).clawtrateFixture;
            const { gatewayId, target } = fixture.getState().connection;
            const values = { exercise: "Squat", date: "2026-01-01", reps, weight: 60 };
            await fixture.invoke({
              ...{ type: "writeApp", appId: "app-workouts", writeId: `remote-${n}` },
              stamp: { gatewayId: gatewayId!, target },
              ops: [
                n === 1
                  ? { op: "add", id: "remote-set", collection: "sets", values }
                  : { op: "update", id: "remote-set", was: {}, set: { reps } },
              ],
            });
          },
          { n, reps },
        );
      await change(1, 7);
      await expect(page.locator("body")).toHaveAttribute("data-read", "1");
      await change(2, 9);
      await expect(page.locator("body")).toHaveAttribute("data-read", "2");
      await toOpenTask(page);
      await expect(inside.locator("#now")).toHaveText("9 at 60");
      await expect(draft).toHaveValue("Keep this");
      expect(await sent(page, "writeApp")).toHaveLength(2);
      await change(3, 7);
      await expect(inside.locator("#now")).toHaveText("7 at 70");
      expect(await sent(page, "writeApp")).toHaveLength(4);
    });

    test("#7990: an app the bot changed meanwhile comes back in the design it was typed in, and offers the new one", async ({
      page,
    }) => {
      const { card, draft, inside } = await openApp(page);
      await draft.fill("Slow squats");
      await toOtherTask(page);
      await setState(page, (state) => ({
        ...state,
        apps: state.apps!.map((app) => ({ ...app, version: 2 })),
      }));
      await toOpenTask(page);
      await expect(draft).toHaveValue("Slow squats");
      // The form is short: its frame leaves the bar under it free to press.
      await expect(card.getByText("New design ready")).toBeVisible();
      await card.getByRole("button", { name: "Switch design" }).click();
      await page.getByRole("alertdialog").getByRole("button", { name: "Switch design" }).click();
      await expect(inside.getByText("New design")).toBeVisible();
      await expect(draft).toHaveValue("");
      // The person gave the words up: nothing brings them back.
      await expect(note(page)).toHaveCount(0);
      await toOtherTask(page);
      await expect(page.locator(".kept-page iframe")).toHaveCount(0);
    });

    test("#7990: an app that is removed takes its hidden form with it", async ({ page }) => {
      const { draft } = await openApp(page);
      await draft.fill("Slow squats");
      await toOtherTask(page);
      await expect(away(page)).toHaveCount(1);
      await setState(page, (state) => ({ ...state, apps: [] }));
      await expect(away(page)).toHaveCount(0);
    });

    test("#7990: words typed in a page in a chat are there on return, and Restart page still clears them", async ({
      page,
    }) => {
      const { sheet, idea } = await openPage(page);
      await idea.fill("Plant beans");
      await toOtherTask(page);
      await expect(away(page)).toHaveCount(1);
      await toOpenTask(page);
      await expect(idea).toHaveValue("Plant beans");
      await sheet.getByRole("button", { name: "Restart page" }).click();
      await expect(idea).toHaveValue("");
      await expect(note(page)).toHaveCount(0);
    });

    test("#7990: a page the bot revised meanwhile gives back what was typed, to copy or discard", async ({
      page,
    }) => {
      const { idea, code } = await openPage(page);
      await sendEdit(page);
      await idea.fill("Plant beans");
      await code.fill("tulip-42");
      await toOtherTask(page);
      await expect(away(page)).toHaveCount(1);
      await revise(page);
      await toOpenTask(page);
      await expect(note(page)).toContainText("Idea: Plant beans");
      // A password is there to copy, and never stands in plain letters.
      await expect(note(page)).toContainText("Door code: ••••••••");
      await expect(page.getByText("tulip-42")).toHaveCount(0);
      await expect(idea).toHaveValue("");
      await toOtherTask(page);
      await toOpenTask(page);
      await expect(note(page).getByRole("button", { name: "Copy what you typed" })).toBeVisible();
      await note(page).getByRole("button", { name: "Discard" }).click();
      await expect(note(page)).toHaveCount(0);
    });

    test("#7990: a revised page keeps what is typed in it as its first version loads or isn't loaded", async ({
      page,
    }) => {
      const { idea } = await openPage(page);
      await sendEdit(page);
      await revise(page);
      // With both loaded, the page is drawn in its first version's row, which this one points to.
      const revisedHere = page.locator(".page-revised-note");
      await expect(revisedHere).toHaveCount(1);
      const showFirst = (shown: boolean) =>
        page.evaluate((shown) => {
          const w = window as unknown as FixtureWindow & { all?: ClawtrateState["transcripts"] };
          const key = "agent:otto:disk-space";
          w.all ??= w.clawtrateFixture.getState().transcripts;
          const all = w.all[key]!;
          const items = shown ? all.items : all.items.slice(-1);
          w.clawtrateFixture.setState((state) => ({
            ...state,
            transcripts: { ...state.transcripts, [key]: { ...all, items } },
          }));
        }, shown);
      await showFirst(false);
      await expect(revisedHere).toHaveCount(0);
      await idea.fill("Plant beans");
      for (const shown of [true, false]) {
        await showFirst(shown);
        await expect(revisedHere).toHaveCount(shown ? 1 : 0);
        await expect(idea).toHaveValue("Plant beans");
        await expect(away(page)).toHaveCount(0);
      }
      await expect(note(page)).toHaveCount(0);
    });

    test("#7990: a file run in the chat that couldn't stay shows what was typed under its still preview", async ({
      page,
    }) => {
      await page.addInitScript(() => {
        Reflect.deleteProperty(Element.prototype, "moveBefore");
      });
      const { idea } = await openPage(page, "page-static");
      await page.getByRole("button", { name: "Run in chat" }).click();
      await idea.fill("Plant beans");
      await toOtherTask(page);
      await toOpenTask(page);
      await expect(page.getByRole("button", { name: "Run in chat" })).toBeVisible();
      await expect(note(page)).toContainText("Idea: Plant beans");
      await note(page).getByRole("button", { name: "Discard" }).click();
      await expect(note(page)).toHaveCount(0);
    });

    test("#7990: a browser that can't move a form asks before Apps, and gives the words back after a chat", async ({
      page,
    }) => {
      await page.addInitScript(() => {
        Reflect.deleteProperty(Element.prototype, "moveBefore");
      });
      const { card, draft } = await openApp(page);
      await draft.fill("Slow squats");
      await card.getByRole("button", { name: "Save to Apps" }).click();
      await card.getByRole("button", { name: "Open in Apps" }).click();
      await page.getByRole("button", { name: "Keep editing" }).click();
      await expect(draft).toHaveValue("Slow squats");
      await toOtherTask(page);
      await toOpenTask(page);
      await expect(note(page)).toContainText("Draft: Slow squats");
      await expect(draft).toHaveValue("");
    });
  });
