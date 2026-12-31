// New bot's form, whole and by its own id, through the app's end (#6638), on an engine of its own with
// scripted agents. However often the app ends, it comes back as it was, with its question, permission,
// subscription, model and effort. Two forms that say the same are two: what becomes of one never
// clears the other, and each question is its own bot's. Every name is made up.
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import type { BridgeServerMessage } from "../packages/core/src/index.ts";
import { openRecord } from "../packages/engine/src/index.ts";
import { MODELS, startAcpEngine } from "./opencode-engine.ts";
import { startScriptEngine } from "./script-engine.ts";
import { seedBot } from "./seed.ts";

const ASKED = "List the next two steps.";
const JOB = "Keeps the notes in order.";

/**
 * The page's line to its host: the Create pressed while `lose` is set never reaches the engine, or loses
 * its answer. `unsent`: the page is told that it never went.
 */
async function line(page: Page) {
  const at = {
    ...{ lose: null as "create" | "answer" | "unsent" | null, lost: 0 },
    /** Whether what the next start asks of a Create waits, and what lets each go. */
    ...{ wait: false, waits: [] as (() => void)[] },
  };
  await page.routeWebSocket(/\/bridge(\?|$)/, (ws) => {
    const server = ws.connectToServer();
    const gone = new Set<string>();
    ws.onMessage((message) => {
      const { id, command } = JSON.parse(String(message));
      if (command?.type === "createBot" && at.lose !== null) {
        const { lose } = at;
        at.lose = null;
        at.lost += 1;
        if (lose === "unsent") {
          const error =
            "Clawtrate isn't connected to your bots' computer right now. Try again once it is.";
          return ws.send(JSON.stringify({ type: "result", id, ok: false, error }));
        }
        gone.add(id);
        if (lose === "create") return;
      }
      // The next start asks by the Create's id with no name.
      if (command?.type === "createBot" && command.name.trim() === "" && at.wait)
        return void at.waits.push(() => server.send(message));
      server.send(message);
    });
    server.onMessage((message) => {
      const said = JSON.parse(String(message)) as BridgeServerMessage;
      if (said.type !== "result" || !gone.has(said.id)) ws.send(message);
    });
  });
  return at;
}

const engine = () =>
  startAcpEngine("opencode", "ready", [
    { ...MODELS[0]!, efforts: ["low", "high"] },
    { ...MODELS[1]!, efforts: ["low", "high"] },
  ]);
const parts = (page: Page) => {
  const dialog = page.getByTestId("new-bot");
  return {
    dialog,
    name: dialog.getByRole("textbox", { name: "Name" }),
    job: dialog.getByRole("textbox", { name: "What is it for?" }),
    next: dialog.getByRole("button", { name: "Next", exact: true }),
    account: dialog.locator('[data-value="opencode:opencode"]'),
    model: dialog.getByTestId("model-select"),
    request: dialog.getByRole("textbox", { name: "First request" }),
    ask: dialog.getByRole("radio", { name: "Ask me first" }),
    create: dialog.getByRole("button", { name: "Create and ask" }),
  };
};
const field = (page: Page) => page.getByTestId("composer-input");
const bots = (page: Page, name: RegExp) =>
  page.getByTestId("bot-list").getByRole("button", { name });

/** A bot there already, so New bot isn't first setup. */
async function firstBot(page: Page) {
  await page
    .getByTestId("first-run")
    .getByRole("button", { name: "Set up your first bot" })
    .click();
  const { dialog, name, job } = parts(page);
  await name.fill("Ostrel");
  await job.fill("Keeps the other notes.");
  await dialog.locator('[data-value="codex:codex"]').click();
  await dialog.getByRole("button", { name: "Create bot" }).click();
  await expect(field(page)).toBeVisible();
}
async function openNew(page: Page) {
  await expect(field(page)).toBeVisible();
  await page.keyboard.press("ControlOrMeta+n");
  await expect(parts(page).name).toBeVisible();
}
/** New bot, filled in for `called` on OpenCode's other model, up to its Create. */
async function fill(page: Page, called: string, asks: boolean) {
  const { name, job, next, account, model, request, ask } = parts(page);
  await name.fill(called);
  await job.fill(JOB);
  await next.click();
  await account.click();
  await model.click();
  await page.getByRole("menuitemradio", { name: "bravo/small", exact: true }).click();
  if (asks) await ask.click();
  await request.fill(ASKED);
}
/** New bot as it was filled in. */
async function whole(page: Page, called: string, asks: boolean) {
  const { name, job, next, account, model, request, ask } = parts(page);
  await expect(name).toHaveValue(called);
  await expect(job).toHaveValue(JOB);
  await next.click();
  await expect(account).toBeChecked();
  await expect(model).toHaveAccessibleName(/bravo\/small/);
  await expect(ask).toBeChecked({ checked: asks });
  await expect(request).toHaveValue(ASKED);
}

for (const asks of [true, false])
  test(`#6638: an OpenCode bot that wasn't made is back whole after three starts, and is one bot asked once (${asks ? "asks first" : "works without asking"})`, async ({
    page,
  }) => {
    const own = await engine();
    try {
      const at = await line(page);
      const url = await own.open(page);
      await firstBot(page);
      await openNew(page);
      await fill(page, "Moss", asks);
      at.lose = "create";
      await parts(page).create.click();
      await expect.poll(() => at.lost).toBe(1);
      for (let start = 0; start < 3; start += 1) {
        await page.goto(url);
        await openNew(page);
        await whole(page, "Moss", asks);
      }
      const turned = own.opened.length;
      await parts(page).create.click();
      await expect(page.getByTestId("transcript").locator('.msg[data-role="user"]')).toHaveText([
        ASKED,
      ]);
      await expect(bots(page, /^Moss(,|$)/)).toHaveCount(1);
      await expect
        .poll(() => own.opened.slice(turned))
        .toEqual([
          { agent: "opencode", model: "bravo/small", permissionMode: asks ? "ask" : "full-access" },
        ]);
      await openNew(page);
      await expect(parts(page).name).toHaveValue("");
    } finally {
      await own.close();
    }
  });

for (const typed of ["", "Fern"])
  test(`#6638: New bot opened before the engine said that a bot wasn't made ${typed ? "keeps what is typed in it, and has that form next" : "takes that form once it does"}`, async ({
    page,
  }) => {
    const own = await engine();
    try {
      const at = await line(page);
      const url = await own.open(page);
      await firstBot(page);
      await openNew(page);
      await fill(page, "Moss", true);
      at.lose = "create";
      await parts(page).create.click();
      await expect.poll(() => at.lost).toBe(1);
      at.wait = true;
      await page.goto(url);
      await openNew(page);
      const { name, dialog, create } = parts(page);
      await expect(name).toHaveValue("");
      await expect.poll(() => at.waits.length).toBe(1);
      if (typed) await name.fill(typed);
      at.waits.splice(0).forEach((go) => go());
      if (typed) {
        await expect
          .poll(() => page.evaluate(() => JSON.stringify({ ...localStorage })))
          .not.toContain('\\"create\\":{');
        await expect(name).toHaveValue(typed);
        await name.fill("");
        await dialog.getByRole("button", { name: "Close", exact: true }).click();
        await openNew(page);
      }
      await whole(page, "Moss", true);
      await create.click();
      await expect(bots(page, /^Moss(,|$)/)).toHaveCount(1);
    } finally {
      await own.close();
    }
  });

test("#6638: two bots asked the same, the app ending after each: the first has its question, and the second's form stays whole", async ({
  page,
}) => {
  const own = await engine();
  try {
    const at = await line(page);
    const url = await own.open(page);
    await firstBot(page);
    await openNew(page);
    await fill(page, "Moss", true);
    at.lose = "answer";
    await parts(page).create.click();
    await expect.poll(() => at.lost).toBe(1);
    await expect(bots(page, /^Moss(,|$)/)).toHaveCount(1);
    // The app ends, and another bot is begun with the same job and question.
    await page.goto(url);
    await bots(page, /^Moss(,|$)/).click();
    await expect(field(page)).toHaveValue(ASKED);
    await openNew(page);
    await expect(parts(page).name).toHaveValue("");
    await fill(page, "Fern", false);
    for (let start = 0; start < 3; start += 1) {
      await page.goto(url);
      await bots(page, /^Moss(,|$)/).click();
      await expect(field(page)).toHaveValue(ASKED);
      await openNew(page);
      await whole(page, "Fern", false);
    }
    await parts(page).create.click();
    const said = page.getByTestId("transcript").locator('.msg[data-role="user"]');
    await expect(said).toHaveText([ASKED]);
    await expect(page.locator(".title-pill-name")).toHaveText("Fern");
    await bots(page, /^Moss(,|$)/).click();
    await expect(said).toHaveCount(0);
    await expect(field(page)).toHaveValue(ASKED);
  } finally {
    await own.close();
  }
});

for (const [says, mossAsks, fernAsks] of [
  ["with a question in each", ASKED, "Sort the seed packets."],
  ["with no question", "", ""],
] as const)
  test(`#6638: a bot whose Create never went is whole after two starts, whatever bot a suggestion made meanwhile (${says})`, async ({
    page,
  }) => {
    const ask = "Suggest a bot for the seeds.";
    const own = await startScriptEngine({
      answer: ({ text }) =>
        text === ask
          ? [
              {
                type: "tool",
                id: "make",
                tool: "make_bot",
                input: { name: "Fern", job: "Sorts seeds." },
              },
              { type: "say", pieces: ["Here it is."] },
            ]
          : undefined,
    });
    try {
      // A chat that has read mail only suggests a bot.
      const pip = await seedBot(own.url, "Pip", "full");
      await own.drop();
      const record = openRecord(join(own.home, "record.sqlite"));
      record.markGmailRead(pip, record.view((state) => state.mainTask(pip))!.id);
      record.close();
      await own.back();
      const at = await line(page);
      await page.goto(own.url);
      await bots(page, /^Pip(,|$)/).click();
      await field(page).fill(ask);
      await field(page).press("Enter");
      const card = page.getByTestId("bot-proposal");
      await expect(card.getByRole("heading")).toHaveText("New bot: Fern");

      const { dialog, name, job, next, request, ask: asks } = parts(page);
      const codex = dialog.locator('[data-value="codex:codex"]');
      const create = dialog.getByTestId("create");
      await openNew(page);
      await name.fill("Moss");
      await job.fill(JOB);
      await next.click();
      await codex.click();
      await asks.click();
      await request.fill(mossAsks);
      at.lose = "unsent";
      await create.click();
      await expect.poll(() => at.lost).toBe(1);
      await expect(dialog).toContainText(
        "Clawtrate isn't connected to your bots' computer right now. Try again once it is.",
      );
      await dialog.getByRole("button", { name: "Close", exact: true }).click();

      await card.getByRole("button", { name: "Set it up" }).click();
      await expect(name).toHaveValue("Fern");
      await next.click();
      await codex.click();
      await request.fill(fernAsks);
      await create.click();
      await expect(dialog).toHaveCount(0);
      await expect(page.locator(".title-pill-name")).toHaveText("Fern");
      const said = page.getByTestId("transcript").locator('.msg[data-role="user"]');
      await expect(said).toHaveText(fernAsks ? [fernAsks] : []);
      // Its engine has the question before the app ends.
      const had = [ask, ...(fernAsks ? [fernAsks] : [])];
      await expect.poll(() => own.turns.map(({ text }) => text)).toEqual(had);

      for (let start = 0; start < 2; start += 1) {
        await page.goto(own.url);
        await bots(page, /^Fern(,|$)/).click();
        await openNew(page);
        await expect(name).toHaveValue("Moss");
        await expect(job).toHaveValue(JOB);
        await next.click();
        await expect(codex).toBeChecked();
        await expect(asks).toBeChecked();
        await expect(request).toHaveValue(mossAsks);
        await dialog.getByRole("button", { name: "Close", exact: true }).click();
        // Moss's words are nowhere in Fern's chat.
        await expect(field(page)).toHaveValue("");
        await expect(said).toHaveText(fernAsks ? [fernAsks] : []);
      }
      await expect(bots(page, /^Moss(,|$)/)).toHaveCount(0);
      expect(own.turns.map(({ text }) => text)).toEqual(had);
    } finally {
      await own.stop();
    }
  });
