// What is typed in an app or a page in a chat, once the chat is left (#7990). The app and the page
// keep nothing themselves here: only the frame has the words. Everything in them is made up.
import { expect, test, type Page } from "@playwright/test";
import type { BridgeCommand, ClawtrateState } from "../packages/core/src/index.ts";
import { rail, sent, setState, view } from "./apps-helpers.ts";
import { contextFor, openFixture, OTTO_DISK, picture, SIZES } from "./fixture.ts";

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
async function openApp(page: Page, form = FORM, full = false) {
  // An app keeps the design it opened with, so the form is in place before the chat is opened.
  await openFixture(
    page,
    "scene=main&bot=otto&task=agent:otto:backup-check&access=admin&panel=closed&apps=chat",
  );
  if (full)
    await page.evaluate(() => {
      const { connection } = (window as unknown as FixtureWindow).clawtrateFixture.getState();
      for (let n = 0; n < 200; n++) {
        const id = "waiting-" + n;
        const ops = [{ op: "add", collection: "sets", id, values: { reps: n } }];
        localStorage.setItem(
          "clawtrate.app-writes." + connection.gatewayId + ".app-workouts:" + id,
          JSON.stringify({ id, change: { ops }, refused: "Check this entry." }),
        );
      }
    });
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
  }, form);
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
const watchCopy = (page: Page) =>
  page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          document.body.dataset.copied = text;
        },
      },
    });
  });

const revise = (page: Page) =>
  page.evaluate(() => (window as unknown as FixtureWindow).clawtrateBudgetEdits("revised"));

for (const size of SIZES.filter(({ name }) => name === "1440"))
  test.describe(`forms in a chat, ${size.name}`, () => {
    test.use(contextFor(size));

    for (const reset of ["clears only Note", "replaces Note inside a form"]) {
      for (const result of ["refused", "saved"]) {
        test(`#7993: when Add ${reset}, the first copy stays after the next entry is ${result}`, async ({
          page,
        }) => {
          const replace = reset.startsWith("replaces");
          const { card, inside } = await openApp(
            page,
            `
            ${replace ? "<form>" : '<label>Title<input id="title"></label>'}
            <label id="label">Note<input id="note"></label>
            <button id="save">Add</button><p id="now">Ready</p>
            ${replace ? "</form>" : ""}
            <script>
              let count = 0;
              document.getElementById("save").addEventListener("click", () => {
                const note = document.getElementById("note");
                const title = document.getElementById("title");
                const status = document.getElementById("now");
                const n = ++count;
                app.records("sets").add({ ...(title && {date:title.value}), exercise:note.value })
                  .then(() => status.textContent = "saved " + n, () => status.textContent = "refused " + n);
                if (title) note.value = "";
                else {
                  const next = document.createElement("input");
                  next.id = "note";
                  note.replaceWith(next);
                }
              });
            </script>`,
          );
          if (!replace) await inside.getByLabel("Title").fill("Work");
          const note = inside.getByLabel("Note");
          const copy = card.getByRole("group", { name: /You had typed/ });
          const first = "A".repeat(4001);
          const second = result === "saved" ? "B" : "B".repeat(4001);
          const add = async (words: string, outcome: string) => {
            await note.fill(words);
            await inside.getByText("Add", { exact: true }).click();
            await expect(inside.locator("#now")).toHaveText(outcome);
            await expect(note).toHaveValue("");
          };
          await add(first, "refused 1");
          await expect(copy).toContainText("Note: " + first);
          if (!replace) await expect(inside.getByLabel("Title")).toHaveValue("Work");
          await add(second, result + " 2");
          await expect(copy).toContainText("Note: " + first);
          await expect(copy.locator("b")).toHaveCount(result === "saved" ? 1 : 2);
          if (result === "refused") await expect(copy).toContainText("Note: " + second);
        });
      }
    }

    test("#7993: a styled password stays covered even when the page uncovers it", async ({
      page,
    }) => {
      const { card, inside, draft } = await openApp(
        page,
        `<label>Draft<input id="draft" style="-webkit-text-security:disc"></label>
        <button id="show">Show</button><button id="save">Save</button><p id="now">Ready</p>
        <script>
          const draft = document.getElementById("draft");
          document.getElementById("show").onclick = () => draft.removeAttribute("style");
          document.getElementById("save").onclick = () => app.records("sets").add({ exercise:draft.value, other:{} }).catch(() => {});
        </script>`,
      );
      await draft.fill("covered");
      await inside.getByText("Show").click();
      await expect(draft).toHaveCSS("-webkit-text-security", "none");
      await inside.getByText("Save").click();
      const copy = card.getByRole("group", { name: /You had typed/ });
      await expect(copy).toContainText("Draft: ••••••••");
      await expect(copy).not.toContainText("covered");
    });

    test("#7993: a refused entry can be copied offline before the new design loads", async ({
      page,
    }) => {
      const { card, inside, draft } = await openApp(
        page,
        FORM.replace("await sets.add", "sets.add"),
      );
      await draft.fill("x".repeat(4001));
      await inside.getByText("Save").click();
      await expect(draft).toHaveValue("");
      const copy = card.getByRole("group", { name: /You had typed/ });
      await expect(copy).toBeVisible();
      await toOtherTask(page);
      await setState(page, (state) => ({
        ...state,
        apps: state.apps!.map((app) => ({ ...app, version: 2 })),
        connection: { ...state.connection, status: "reconnecting" },
      }));
      await toOpenTask(page);
      await expect(card.getByText("Not connected")).toBeVisible();
      await expect(card.locator("iframe")).toHaveCount(0);
      await expect(copy).toContainText("x".repeat(4001));
    });

    test("#7993: a copy too large to keep gives a visible warning and leaves no partial text", async ({
      page,
    }) => {
      const { card, inside } = await openApp(
        page,
        `<button id="save">Save</button><p id="now">Ready</p>
        <script>document.getElementById("save").onclick = () => app.records("sets").add({ exercise:"x".repeat(1100000) }).catch(() => {});</script>`,
      );
      await inside.getByText("Save").click();
      await expect(
        card.getByRole("status").filter({ hasText: "There's no room to keep another entry." }),
      ).toBeVisible();
      await expect(card.getByRole("button", { name: "Copy what you typed" })).toHaveCount(0);
    });

    test("#7993: an untouched draft restored in the new design survives Add", async ({ page }) => {
      const { card, inside, draft } = await openApp(
        page,
        `<label>Draft<input id="draft"></label><button id="save">Save</button><p id="now">Ready</p>
        <script>
          const draft = document.getElementById("draft");
          draft.value = JSON.parse(localStorage.getItem("draft:note")) || "";
          draft.addEventListener("input", () => localStorage.setItem("draft:note", JSON.stringify(draft.value)));
          document.getElementById("save").addEventListener("click", () => {
            app.records("sets").add({ exercise: draft.value }).catch(() => {});
            draft.value = "";
            localStorage.removeItem("draft:note");
          });
        </script>`,
      );
      const text = "a".repeat(4001);
      await draft.fill(text);
      await setState(page, (state) => ({
        ...state,
        apps: state.apps!.map((app) => ({ ...app, version: 2 })),
      }));
      await card.getByRole("button", { name: "Switch design" }).click();
      await page.getByRole("alertdialog").getByRole("button", { name: "Switch design" }).click();
      await expect(inside.getByText("New design")).toBeVisible();
      await expect(draft).toHaveValue(text);
      await inside.getByText("Save").click();
      await expect(draft).toHaveValue("");
      await expect(card.getByRole("group", { name: /You had typed/ })).toContainText(
        "Draft: " + text,
      );
    });

    test("#7993: a former step keeps its text, covers styled passwords and leaves unrelated typing alone", async ({
      page,
    }) => {
      const { card, inside, draft } = await openApp(
        page,
        `<div id="step"><label>Draft<input id="draft"></label><label>Code<input style="-webkit-text-security:disc" id="code"></label></div>
        <label>Search<input id="search"></label><button id="next">Next</button><button id="save">Save</button><p id="now">Ready</p>
        <script>
          const draft = document.getElementById("draft"), code = document.getElementById("code");
          document.getElementById("next").addEventListener("click", () => document.getElementById("step").remove());
          document.getElementById("save").addEventListener("click", () => {
            app.records("sets").add({exercise:draft.value, date:code.value, extra:"unseen"}).catch(() => {});
          });
        </script>`,
      );
      const text = "z".repeat(4001);
      await draft.fill(text);
      await inside.getByLabel("Code").fill("hidden code");
      await inside.getByText("Next").click();
      await expect(draft).toHaveCount(0);
      await inside.getByLabel("Search").fill("unrelated");
      await inside.getByText("Save").click();
      const copy = card.getByRole("group", { name: /You had typed/ });
      await expect(copy).toContainText(text);
      await expect(copy).toContainText("Code: ••••••••");
      await expect(copy).not.toContainText(/unrelated|hidden code|unseen/);
      await expect(copy.locator("p span")).toHaveCount(3);
      await watchCopy(page);
      await copy.getByRole("button", { name: "Copy what you typed" }).click();
      await expect(page.locator("body")).toHaveAttribute(
        "data-copied",
        "Draft: " + text + "\nCode: hidden code\nunseen",
      );
    });

    test("#7993: a field saved on each edit keeps one covered copy of the joined text", async ({
      page,
    }) => {
      const { card, inside, draft } = await openApp(
        page,
        `<label>Draft<input id="draft"></label><p id="now">Ready</p>
        <script>
          const draft = document.getElementById("draft");
          let tried = 0;
          draft.addEventListener("input", () => {
            app.records("sets").add({exercise: "Plan: " + draft.value})
              .then(() => document.getElementById("now").textContent = "Saved")
              .catch(() => document.getElementById("now").textContent = String(++tried));
          });
        </script>`,
      );
      const copy = card.getByRole("group", { name: /You had typed/ });
      for (let i = 1; i <= 3; i++) {
        await draft.fill("a".repeat(3994 + i));
        await expect(inside.locator("#now")).toHaveText(String(i));
        await expect(copy).toContainText("One field has more than 4,000 characters.");
        await expect(copy.locator("p span")).toHaveText(["••••••••"]);
      }
      await draft.fill("short");
      await expect(inside.locator("#now")).toHaveText("Saved");
      await expect(copy).toHaveCount(0);
    });

    test("#7993: repeated refusals from one field leave one copy until a shortened save", async ({
      page,
    }) => {
      const { card, inside, draft } = await openApp(
        page,
        `<label>Draft<input id="draft"></label><button id="save">Save</button><p id="now">Ready</p>
        <script>
          document.getElementById("save").addEventListener("click", () => {
            app.records("sets").add({ exercise: document.getElementById("draft").value.trim() }).then(() => document.getElementById("now").textContent="Saved").catch(() => {});
          });
        </script>`,
      );
      const copy = card.getByRole("group", { name: /You had typed/ });
      for (const n of [4001, 4002, 4003, 4000]) {
        await draft.fill("d".repeat(n) + " ");
        await inside.getByText("Save").click();
        if (n > 4000) {
          await expect(copy).toContainText("d".repeat(n));
          await expect(copy.locator("p span")).toHaveCount(1);
        }
      }
      await expect(inside.locator("#now")).toHaveText("Saved");
      await expect(copy).toHaveCount(0);
    });

    test("#7993: a typed number stays with the refused entry until the form saves", async ({
      page,
    }) => {
      const { card, inside, draft } = await openApp(
        page,
        `<label>Draft<input type="number" id="draft"></label><button id="save">Save</button><p id="now">Ready</p>
        <script>
          let first = true;
          document.getElementById("save").addEventListener("click", () => {
            const weight = Number(document.getElementById("draft").value);
            app.records("sets").add({weight, ...(first ? { bad:{} } : {})})
              .then(() => document.getElementById("now").textContent = "Saved").catch(() => {});
            first = false;
          });
        </script>`,
      );
      await draft.fill("8.50");
      await inside.getByText("Save").click();
      const copy = card.getByRole("group", { name: /You had typed/ });
      await expect(copy).toContainText("Draft: 8.5");
      await inside.getByText("Save").click();
      await expect(inside.locator("#now")).toHaveText("Saved");
      await expect(copy).toHaveCount(0);
    });

    for (const [forgot, values] of [
      ["a day", "{ exercise: draft.value, date: soon('2026-01-01') }"],
      ["the note", "{ exercise: soon(draft.value) }"],
    ])
      test(`#8221: an app that forgets to wait for ${forgot} keeps the typed words to copy`, async ({
        page,
      }) => {
        const { card, inside, draft } = await openApp(
          page,
          `<label>Draft<input id="draft"></label><button id="save">Save</button><p id="now">Ready</p>
          <script>
            const draft = document.getElementById("draft");
            const soon = async (value) => value;
            document.getElementById("save").addEventListener("click", () => {
              app.records("sets").add(${values})
                .catch((error) => document.getElementById("now").textContent = error.name);
              draft.value = "";
            });
          </script>`,
        );
        await draft.fill("Sow beans");
        await inside.getByText("Save").click();
        await expect(inside.locator("#now")).toHaveText("TypeError");
        await expect(draft).toHaveValue("");
        const copy = card.getByRole("group", { name: /You had typed/ });
        await expect(copy).toContainText("This app tried to save something it can't.");
        await expect(copy).toContainText("Draft: Sow beans");
        expect(await sent(page, "writeApp")).toEqual([]);
      });

    test("#7993: a full queue keeps an untouched entry and says why it cannot wait", async ({
      page,
    }) => {
      const { card, inside } = await openApp(
        page,
        `<label>Draft<input id="draft" value="Garden"></label><button id="save">Save</button><p id="now">Ready</p>
        <script>
          document.getElementById("save").addEventListener("click", () => {
            const draft = document.getElementById("draft");
            app.records("sets").add({exercise:draft.value}).catch(() => {});
            draft.value = "";
          });
        </script>`,
        true,
      );
      await inside.getByText("Save").click();
      const copy = card.getByRole("group", { name: /You had typed/ });
      await expect(copy).toContainText("Too many entries are waiting to be saved.");
      await expect(copy).toContainText("Draft: Garden");
    });

    test("#7993: Add can clear the form and the refused note stays to copy through chat, Apps and a new design", async ({
      page,
    }) => {
      const form = `<label>Draft<input id="draft"></label><label>Code<input type="password" id="code"></label>
        <button id="save">Save</button><p id="now">Ready</p>
        <script>
          const draft = document.getElementById("draft");
          const code = document.getElementById("code");
          const sets = app.records("sets");
          app.subscribe(() => document.getElementById("now").textContent = sets.items.length ? String(sets.items.length) : "Ready");
          document.getElementById("save").addEventListener("click", () => {
            sets.add({ exercise: draft.value, date: code.value, reps: 1, weight: 1 }).catch(() => {});
            draft.value = code.value = "";
          });
        </script>`;
      const { card, draft, inside } = await openApp(page, form);
      const save = inside.getByRole("button", { name: "Save" });
      const fits = "a".repeat(4000);
      const long = fits + "b";
      await draft.fill(long);
      await inside.getByLabel("Code").fill("hidden words");
      await save.click();
      await expect(draft).toHaveValue("");
      const copy = card.getByRole("group", { name: /You had typed/ });
      await expect(copy).toContainText(
        "One field has more than 4,000 characters. Shorten it and add it again.",
      );
      await expect(copy).toContainText("Code: ••••••••");
      await expect(copy.getByRole("button", { name: "Copy what you typed" })).toBeInViewport();
      await expect(copy).not.toContainText("hidden words");
      await toOtherTask(page);
      await setState(page, (state) => ({
        ...state,
        apps: state.apps!.map((app) => ({ ...app, version: 2 })),
      }));
      await toOpenTask(page);
      await expect(inside.getByText("New design")).toBeVisible();
      await expect(copy).toContainText(long);
      await rail(page).getByRole("button", { name: "Apps", exact: true }).click();
      await view(page).getByRole("button", { name: "Back to conversation" }).click();
      await draft.fill("Newer words");
      await watchCopy(page);
      await copy.getByRole("button", { name: "Copy what you typed" }).click();
      await expect(page.locator("body")).toHaveAttribute(
        "data-copied",
        "Draft: " + long + "\nCode: hidden words",
      );
      await copy.getByRole("button", { name: "Discard" }).click();
      await expect(copy).toHaveCount(0);
      await expect(draft).toHaveValue("Newer words");
      expect(await sent(page, "writeApp")).toEqual([]);
      // Too large for the ordinary reports on each keystroke.
      const pasted = "p".repeat(200001);
      await draft.fill(pasted);
      await save.click();
      await expect
        .poll(async () => (await copy.locator("p span").allTextContents())[0]?.length)
        .toBe(pasted.length + 7);
      await copy.getByRole("button", { name: "Discard" }).click();
      await draft.fill(fits);
      await save.click();
      await expect(inside.locator("#now")).toHaveText("1");
      await toOtherTask(page);
      await toOpenTask(page);
      await expect(inside.locator("#now")).toHaveText("1");
      expect(await sent(page, "writeApp")).toMatchObject([
        { ops: [{ values: { exercise: fits } }] },
      ]);
    });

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

    test("#7947: Open in Apps brings what was typed in the chat, filling its place there, and the chat has it back", async ({
      page,
    }) => {
      const { card, draft } = await openApp(page);
      await draft.fill("Slow squats");
      await mark(page);
      await card.getByRole("button", { name: "Save to Apps" }).click();
      await card.getByRole("button", { name: "Open in Apps" }).click();
      const inApps = view(page).frameLocator("iframe");
      const field = inApps.getByLabel("Draft");
      await expect(field).toHaveValue("Slow squats");
      await expect
        .poll(() =>
          inApps
            .locator("body")
            .evaluate((body) => body.getBoundingClientRect().bottom >= innerHeight - 1),
        )
        .toBe(true);
      await field.fill("Slow squats, twice");
      await view(page).getByRole("button", { name: "Back to apps" }).click();
      await view(page).getByRole("button", { name: "Back to conversation" }).click();
      await expect(draft).toHaveValue("Slow squats, twice");
      await expect(page.locator("iframe[data-first]")).toHaveCount(1);
      // As tall as its page again.
      await expect
        .poll(() => card.locator("iframe").evaluate((frame) => frame.clientHeight))
        .toBeLessThan(400);
      await expect(page.getByRole("alertdialog")).toHaveCount(0);
      expect(await sent(page, "writeApp")).toEqual([]);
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

for (const size of SIZES.filter((each) => each.phone || each.name === "1440"))
  for (const theme of ["dark", "light"] as const)
    test.describe(`refused entry, ${size.name} ${theme}`, () => {
      test.use(contextFor(size, theme));
      test(`#7993: two refusals show their own reasons${size.phone ? "" : theme === "dark" ? " after the session closes and while offline" : " with fresh saved values"}`, async ({
        page,
      }) => {
        await openFixture(page, "scene=main&apps=many", theme);
        if (size.phone) await page.getByRole("button", { name: "Back to bots" }).click();
        await page.evaluate((saved) => {
          const fixture = (window as unknown as FixtureWindow).clawtrateFixture;
          const invoke = fixture.invoke.bind(fixture);
          let opened = 0;
          fixture.invoke = async (command) => {
            const answer = await invoke(command);
            if (saved && command.type === "readApp" && command.appId === "app-workouts")
              return {
                ...(answer as object),
                values: [["visit", opened > 1 ? "Welcome back" : "Welcome"]],
              };
            if (command.type !== "readAppSource") return answer;
            const source =
              command.appId === "app-workouts"
                ? `<style>body{padding:16px}input{margin:0 8px;max-width:44%}</style>
              <p id="visit"></p><label>Exercise<input id="exercise"></label><button id="save">Log set</button>
              <script>
                document.getElementById("visit").textContent = localStorage.getItem("visit") || "${saved ? "Missing" : opened ? "Welcome back" : "Welcome"}";
                const field = document.getElementById("exercise");
                document.getElementById("save").addEventListener("click", () => {
                  const bad = field.value === "Leg press" ? {extra:"a".repeat(4001)} : ${opened++ ? "{}" : "{ extra: {} }"};
                  app.records("sets").add({ exercise: field.value, ...bad }).catch(() => {});
                  field.value = "";
                });
              </script>`
                : "<p>Ready</p>";
            return { ...(answer as object), source };
          };
        }, theme === "light");
        const work = () =>
          rail(page).getByRole("button", { name: "Workouts", exact: true }).click();
        await work();
        const surface = view(page).getByTestId("app-surface").filter({ visible: true });
        const frame = surface.frameLocator("iframe");
        const submit = async (exercise = "Standing calf raises") => {
          await frame.getByLabel("Exercise").fill(exercise);
          await frame.getByRole("button", { name: "Log set" }).click();
          await expect(frame.getByLabel("Exercise")).toHaveValue("");
        };
        await expect(frame.locator("#visit")).toHaveText("Welcome");
        await submit();
        const copy = surface.getByRole("group", { name: /You had typed/ });
        await expect(copy).toContainText("Exercise: Standing calf raises");
        await submit("Leg press");
        await expect(copy.locator("b")).toHaveText([
          "This app tried to save something it can't. Ask its bot to fix it. You had typed:",
          "One field has more than 4,000 characters. Shorten it and add it again. You had typed:",
        ]);
        await expect(copy.locator("p span").last()).toBeInViewport();
        await expect(copy.getByRole("button", { name: "Copy what you typed" })).toBeInViewport();
        await picture(page, `apps-refused-entry-${theme}-${size.name}.png`);
        if (size.phone) return;
        // Two frames stay drawn in Apps. Six more resting sessions push Workouts out.
        for (const name of [
          "Sleep",
          "Trips",
          "Films",
          "Recipes",
          "Gifts",
          "School runs",
          "Budget",
          "Groceries",
        ]) {
          await rail(page).getByRole("button", { name: "Apps", exact: true }).click();
          await view(page)
            .getByRole("button", { name: new RegExp("^" + name + ",") })
            .click();
          await expect(frame.getByText("Ready")).toBeVisible();
          await expect(copy).toHaveCount(0);
        }
        if (theme === "dark") {
          await setState(page, (state) => ({
            ...state,
            connection: { ...state.connection, status: "reconnecting" },
          }));
          await work();
          await expect(surface.getByText("Not connected")).toBeVisible();
          await expect(surface.locator("iframe")).toHaveCount(0);
          await expect(copy).toContainText("Exercise: Standing calf raises");
          await watchCopy(page);
          await copy.getByRole("button", { name: "Copy what you typed" }).click();
          await expect(page.locator("body")).toHaveAttribute(
            "data-copied",
            "Exercise: Standing calf raises\n\nExercise: Leg press\n" + "a".repeat(4001),
          );
          await setState(page, (state) => ({
            ...state,
            connection: { ...state.connection, status: "connected" },
          }));
        } else await work();
        await expect(frame.getByText("Welcome back")).toBeVisible();
        await expect(copy).toContainText("Exercise: Standing calf raises");
        expect(await sent(page, "writeApp")).toEqual([]);
        await submit();
        await expect(copy).not.toContainText("Standing calf raises");
        await expect(copy).toContainText("Leg press");
        expect(await sent(page, "writeApp")).toHaveLength(1);
      });
    });
