// The conversation's cards on the engine, and what a message carries to the agent: approvals with
// and without a rule to keep, questions answered, typed and dismissed, a message to another bot and
// a bot made with the engine's own tools, calls of another tool server's tools, a message whose
// agent never ran, and the engine's note ahead of the person's words. This file's own engine
// (gaps-engine.ts) plays the script each message picks; every state is read back from the
// engine's record, through a viewer of the host or a page that reads it fresh.

import { expect, test, type Browser, type Locator, type Page } from "@playwright/test";
import { stopChild } from "../e2e/global-setup.ts";
import { solidPng } from "../packages/core/test/sent-attachments-rows.ts";
import { NOTE_OPEN } from "../packages/engine/src/situation.ts";
import { briefTurnText } from "../packages/engine/src/turns/handoff.ts";
import { answeredAs, answerRow } from "./answers.ts";
import { briefWords } from "./brief-words.ts";
import {
  CODER_LINK,
  doneWith,
  MADE_JOB,
  SPRINKLER,
  startGapsEngine,
  type GapsEngine,
} from "./gaps-engine.ts";
import { cleanUpEngine, engineRecord, startEngineHost } from "./global-setup.ts";
import { seedArchive, seedDelete, seedBot, seedCommand } from "./seed.ts";
import { openMain as viewMain, openViewer, type Viewer } from "./viewer.ts";

let own: GapsEngine;

test.beforeAll(async () => {
  own = await startGapsEngine();
});

test.afterAll(async () => own?.stop());

const HELLO = "Hello from the scripted bot.";
const transcript = (page: Page) => page.getByTestId("transcript");
const said = (page: Page, words: string) => transcript(page).getByText(words, { exact: true });
const userRows = (page: Page) => transcript(page).locator('.msg[data-role="user"]');
const botRow = (page: Page, bot: string) =>
  page.getByTestId("bot-list").getByRole("button", { name: new RegExp(`^${bot}(,|$)`) });

/** The bot's main conversation, opened from its row. */
async function openMain(page: Page, bot: string, url = own.url): Promise<void> {
  await page.goto(url);
  await botRow(page, bot).click();
  // The bot opens where it was left; Main in its tasks is its main conversation.
  await page
    .getByRole("list", { name: `${bot}'s tasks` })
    .getByTestId("main-task")
    .click();
  await expect(page.getByTestId("composer-input")).toBeVisible();
}

async function send(page: Page, text: string): Promise<void> {
  const field = page.getByTestId("composer-input");
  await field.fill(text);
  await field.press("Enter");
}

/** A page of its own that never saw the task live, on the bot's main conversation. */
async function freshPage(browser: Browser, bot: string): Promise<Page> {
  const fresh = await (await browser.newContext()).newPage();
  await openMain(fresh, bot);
  return fresh;
}

/** A viewer of the host holding the bot's main conversation open; its key. */
async function watching(botId: string): Promise<{ viewer: Viewer; key: string }> {
  const viewer = await openViewer(own.url);
  return { viewer, key: await viewMain(viewer, botId) };
}

/** The task `key` as the viewer's engine client folds it from the engine's record. */
const folded = (viewer: Viewer, key: string) => viewer.state().transcripts[key];

/** The answer the engine's record holds for a request: an option's id or the words typed. */
const answerOf = (request: unknown) => (request as { answer?: unknown }).answer ?? null;

test.describe("approvals", () => {
  test("F-163 F-329: an approval with no rule to keep offers Allow and Deny alone; allowed, it is Allowed once in the record, after a reload and on a page that never saw it", async ({
    page,
    browser,
  }) => {
    const botId = await seedBot(own.url, "Kestrel");
    const { viewer, key } = await watching(botId);
    try {
      await openMain(page, "Kestrel");
      await send(page, "A one-off approval, please");
      const approval = page.getByTestId("approval-card");
      await expect(approval).toContainText("Empty the rain barrel?");
      // "Allow" in place of "Allow once", Deny still offered, and no Always allow.
      await expect(approval.locator('.request-actions[data-row="main"] button')).toHaveText([
        "Allow",
        "Deny",
      ]);
      await expect(approval.getByRole("button", { name: "Always allow…" })).toHaveCount(0);
      await approval.getByRole("button", { name: "Allow", exact: true }).click();
      await expect(approval.locator(".tag")).toHaveText("Allowed once");
      await expect(said(page, "The barrel is empty.")).toHaveCount(1);
      // The engine's record: the request answered with the agent's own option.
      await expect
        .poll(() => folded(viewer, key)?.approvals.map((card) => [card.status, card.decision]))
        .toEqual([["allowed", "allow-once"]]);

      // Read again from the record: after a reload, and on a page that never saw it live.
      await page.reload();
      await botRow(page, "Kestrel").click();
      await expect(page.getByTestId("approval-card").locator(".tag")).toHaveText("Allowed once");
      const fresh = await freshPage(browser, "Kestrel");
      await expect(fresh.getByTestId("approval-card").locator(".tag")).toHaveText("Allowed once");
      await expect(fresh.getByTestId("approval-card").getByRole("button")).not.toContainText([
        "Allow",
      ]);
      await fresh.context().close();
    } finally {
      viewer.close();
    }
  });

  test("F-163 F-165: denied: the card says nothing was done, and the record holds the agent's decline", async ({
    page,
  }) => {
    const botId = await seedBot(own.url, "Plover");
    const { viewer, key } = await watching(botId);
    try {
      await openMain(page, "Plover");
      await send(page, "A one-off approval, please");
      const approval = page.getByTestId("approval-card");
      await approval.getByRole("button", { name: "Deny" }).click();
      await expect(approval.locator(".tag")).toHaveText("Denied");
      await approval.locator("summary").first().click();
      await expect(approval).toContainText("Denied. Nothing was done.");
      await expect
        .poll(() => folded(viewer, key)?.approvals.map((card) => answerOf(card.raw)))
        .toEqual([{ optionId: "decline" }]);
    } finally {
      viewer.close();
    }
  });

  test("#4365: words the bot says before it asks never take the card away: with thinking and commands off, an approval shows while it waits and once answered, and a started task's line stays, live and after a reload", async ({
    page,
  }) => {
    await seedBot(own.url, "Lapwing");
    await openMain(page, "Lapwing");
    await send(page, "Say it first, then empty the barrel");
    const approval = transcript(page).getByTestId("approval-card");
    for (const live of [true, false]) {
      if (!live) await openMain(page, "Lapwing");
      await expect(approval).toHaveCount(1);
      await expect(approval).toContainText("Empty the rain barrel?");
      await expect(approval.getByRole("button", { name: "Allow", exact: true })).toBeVisible();
    }
    await approval.getByRole("button", { name: "Allow", exact: true }).click();

    const reply = said(page, "The barrel is empty and noted.");
    const started = transcript(page).getByTestId("started-task-card");
    const top = async (locator: Locator) => (await locator.boundingBox())!.y;
    for (const live of [true, false]) {
      if (!live) await openMain(page, "Lapwing");
      await expect(reply).toHaveCount(1);
      await expect(approval).toHaveCount(1);
      await expect(approval.locator(".tag")).toHaveText("Allowed once");
      await expect(started).toHaveCount(1);
      await expect(started.locator(".started-title")).toHaveText("note the barrel");
      // In the order they came, above the answer.
      expect(await top(approval)).toBeLessThan(await top(started));
      expect(await top(started)).toBeLessThan(await top(reply));
    }
  });

  test("#3705: Always allow: the card asks in words, the bot then runs that exact command without asking, and Remove in Rules brings the card back", async ({
    page,
  }) => {
    const botId = await seedBot(own.url, "Curlew");
    const { viewer, key } = await watching(botId);
    const allowedOf = () => viewer.state().bots.find((bot) => bot.id === botId)?.allowed;
    try {
      await openMain(page, "Curlew");
      await send(page, "A standing approval, please");
      const approval = page.getByTestId("approval-card");
      await expect(approval.getByRole("heading")).toHaveText("Curlew wants to run a command");
      await expect(approval).toContainText(SPRINKLER.reason);
      // The command stands on the card, and Details has it too.
      await expect(approval.locator(".request-asked")).toHaveText(SPRINKLER.command);
      await expect(approval.locator(".request-asked")).toBeVisible();
      const whole = approval.locator(".request-inset code");
      await expect(whole).toBeHidden();
      await approval.getByText("Details", { exact: true }).click();
      await expect(whole).toBeVisible();
      await expect(whole).toHaveText(SPRINKLER.command);
      await expect(approval.locator('.request-actions[data-row="main"] button')).toHaveText([
        "Allow once",
        "Always allow",
        "Don't allow",
      ]);

      await approval.getByRole("button", { name: "Always allow" }).click();
      const line = transcript(page).getByRole("status").filter({ hasText: "was allowed to" });
      await expect(line).toHaveText(
        `Curlew was allowed to run ${SPRINKLER.command} without asking. Rules`,
      );
      await expect(said(page, "The sprinkler ran.")).toHaveCount(1);
      // The agent was answered with its allow-once option; the engine keeps the action.
      await expect
        .poll(() =>
          folded(viewer, key)?.approvals.map((card) => [card.decision, answerOf(card.raw)]),
        )
        .toEqual([["allow-always", { optionId: "accept", always: true }]]);
      await expect.poll(allowedOf).toEqual([{ kind: "command", command: SPRINKLER.command }]);

      // Asked again, it runs without a card.
      await send(page, "A standing approval, please");
      await expect(said(page, "The sprinkler ran.")).toHaveCount(2);
      await expect(transcript(page).getByTestId("approval-card")).toHaveCount(1);

      // Rules lists it in words; Remove has the bot ask again.
      await line.getByRole("button", { name: "Rules" }).click();
      const allowed = page.getByTestId("bot-allowed");
      await expect(allowed.getByRole("listitem")).toHaveText([/^Run a command.*Remove$/u]);
      await expect(allowed.locator(".b-allowed-call")).toHaveText(SPRINKLER.command);
      // The engine says when it was allowed: today, in this test.
      await expect(allowed.locator(".b-allowed-at")).toHaveText(/^\p{L}+ \d+$/u);
      await allowed
        .getByRole("button", { name: `Remove Run a command: ${SPRINKLER.command}` })
        .click();
      await expect.poll(allowedOf).toBeUndefined();
      await send(page, "A standing approval, please");
      await expect(transcript(page).getByTestId("approval-card")).toHaveCount(2);
      // The line above the new card still says only what was allowed then (#6487).
      await expect(line).toHaveText(
        `Curlew was allowed to run ${SPRINKLER.command} without asking. Rules`,
      );
    } finally {
      viewer.close();
    }
  });

  test("#5718: Always allow on a file read covers its folder alone: the bot reads on in there and in its subfolders, and asks again for another folder, for a folder put in its place, and once the permission is removed", async ({
    page,
  }) => {
    const botId = await seedBot(own.url, "Pratincole");
    const { viewer, key } = await watching(botId);
    const allowedOf = () => viewer.state().bots.find((bot) => bot.id === botId)?.allowed;
    const cards = transcript(page).getByTestId("approval-card");
    const read = (folder: string) => send(page, `Read notes in ${folder}`);
    /** The newest card asks for the folder, with the turn held for the answer, and is answered no. */
    const denied = async (count: number, path: string, folder: string) => {
      await expect(cards).toHaveCount(count);
      const card = cards.last();
      await expect(card.locator(".request-asked")).toHaveText(path);
      await expect(said(page, doneWith(folder))).toHaveCount(0);
      await card.getByRole("button", { name: "Don't allow" }).click();
      await expect(card.locator(".tag")).toHaveText("Denied");
      await expect(said(page, doneWith(folder))).toHaveCount(1);
    };
    try {
      await openMain(page, "Pratincole");
      await read("May");
      await expect(cards.getByRole("heading")).toHaveText("Pratincole wants to read notes.txt");
      await expect(cards.locator(".request-asked")).toHaveText("/work/May");
      await expect(cards.locator('.request-actions[data-row="main"] button')).toHaveText([
        "Allow once",
        "Always allow in “May”",
        "Don't allow",
      ]);
      await cards.getByRole("button", { name: "Always allow in “May”" }).click();
      const line = transcript(page).getByRole("status").filter({ hasText: "was allowed to" });
      await expect(line).toHaveText(
        "Pratincole was allowed to read files in /work/May and its subfolders without asking. Rules",
      );
      await expect(said(page, doneWith("May"))).toHaveCount(1);
      await expect.poll(allowedOf).toMatchObject([{ kind: "read_folder", path: "/work/May" }]);

      // In May again, and in a folder inside it: read with no new card.
      await read("May");
      await expect(said(page, doneWith("May"))).toHaveCount(2);
      await read("drafts");
      await expect(said(page, doneWith("drafts"))).toHaveCount(1);
      await expect(cards).toHaveCount(1);

      // The folder beside it, and another folder at May's own path: each asks.
      await read("June");
      await denied(2, "/work/June", "June");
      await read("May again");
      await denied(3, "/work/May", "May again");
      await expect
        .poll(() => folded(viewer, key)?.approvals.map((card) => card.decision))
        .toEqual(["allow-always", "deny", "deny"]);

      // Rules names the one folder; Remove has the bot ask there too.
      await line.getByRole("button", { name: "Rules" }).click();
      const allowed = page.getByTestId("bot-allowed");
      const title = "Read files in this folder and its subfolders";
      await expect(allowed.getByRole("listitem")).toHaveCount(1);
      await expect(allowed.getByRole("listitem")).toContainText(title);
      await expect(allowed.locator(".b-allowed-call")).toHaveText("/work/May");
      await allowed.getByRole("button", { name: `Remove ${title}: /work/May` }).click();
      await expect.poll(allowedOf).toBeUndefined();
      await read("drafts");
      await expect(cards).toHaveCount(4);
    } finally {
      viewer.close();
    }
  });

  test("F-163 F-168: decided from another window: the card shows how it ended and offers nothing", async ({
    page,
  }) => {
    const botId = await seedBot(own.url, "Dunlin");
    const { viewer, key } = await watching(botId);
    try {
      await openMain(page, "Dunlin");
      await send(page, "A one-off approval, please");
      const approval = page.getByTestId("approval-card");
      await expect(approval.getByRole("button", { name: "Allow", exact: true })).toBeVisible();
      // The other window answers the request the engine holds, as its card's Deny does.
      await expect.poll(() => folded(viewer, key)?.approvals.length).toBe(1);
      const approvalId = folded(viewer, key)!.approvals[0]!.id;
      await viewer.call({
        type: "resolveApproval",
        key,
        approvalId,
        decision: "deny",
        expiresInDays: null,
      });
      await expect(approval.locator(".tag")).toHaveText("Denied");
      await expect(approval.getByRole("button", { name: "Allow", exact: true })).toHaveCount(0);
      await expect(approval.getByRole("button", { name: "Deny" })).toHaveCount(0);
    } finally {
      viewer.close();
    }
  });
});

test.describe("questions", () => {
  test("F-112 F-113 F-303: a typed answer is sent as typed; the card leaves for the person's own message under its question, read back from the record after a reload and on a page that never saw it", async ({
    page,
    browser,
  }) => {
    const botId = await seedBot(own.url, "Godwit");
    const { viewer, key } = await watching(botId);
    const QUESTION = "Which trail should I map?";
    try {
      await openMain(page, "Godwit");
      await send(page, "Please pick a trail with me");
      const question = page.getByTestId("question-card");
      await expect(question).toHaveAttribute("data-state", "pending");
      await expect(question.locator(".request-title")).toHaveText(QUESTION);
      await expect(question.getByRole("group").getByRole("button")).toHaveText([
        /Lake loop/,
        /Ridge trail/,
      ]);
      const typed = question.getByPlaceholder("Type your own answer");
      await typed.fill("Coast path");
      await expect(question.getByRole("button", { name: "Send this answer" })).toBeEnabled();
      await typed.press("Enter");
      const reply = said(page, "Mapped the trail you chose.");
      await expect(reply).toHaveCount(1);
      await answeredAs(page, QUESTION, "Coast path");
      // Given while the turn ran: above the reply it led to.
      const top = async (locator: Locator) => (await locator.boundingBox())!.y;
      expect(await top(reply)).toBeGreaterThan(await top(answerRow(page, "Coast path")));
      // The record's answer is the words typed, and its card is settled.
      await expect
        .poll(() =>
          folded(viewer, key)?.items.flatMap((item) =>
            item.answers ? [[item.answers.question, item.blocks]] : [],
          ),
        )
        .toEqual([[QUESTION, [{ kind: "text", text: "Coast path" }]]]);
      expect(
        folded(viewer, key)?.questions.map((card) => [card.status, answerOf(card.raw)]),
      ).toEqual([["answered", { text: "Coast path" }]]);

      await page.reload();
      await botRow(page, "Godwit").click();
      await answeredAs(page, QUESTION, "Coast path");
      const fresh = await freshPage(browser, "Godwit");
      await answeredAs(fresh, QUESTION, "Coast path");
      await fresh.context().close();
    } finally {
      viewer.close();
    }
  });

  test("F-302: dismissed: no answer is sent, the card leaves nothing, the record says it was skipped, and the bot carries on to the end of its turn", async ({
    page,
  }) => {
    const botId = await seedBot(own.url, "Whimbrel");
    const { viewer, key } = await watching(botId);
    try {
      await openMain(page, "Whimbrel");
      await send(page, "Please pick a trail with me");
      const question = page.getByTestId("question-card");
      await expect(question).toHaveAttribute("data-state", "pending");
      await question.getByRole("button", { name: "Dismiss Whimbrel's question" }).click();
      await expect(said(page, "Mapped the trail you chose.")).toHaveCount(1);
      await expect(page.getByTestId("status-line")).toHaveCount(0);
      await expect(question).toHaveCount(0);
      await expect(page.getByTestId("question-quote")).toHaveCount(0);
      await expect(userRows(page)).toHaveCount(1);
      await expect
        .poll(() =>
          folded(viewer, key)?.runs.flatMap((run) =>
            run.closedCards.map((card) => [card.kind, card.reason]),
          ),
        )
        .toEqual([["question", "dismissed"]]);
      expect(
        folded(viewer, key)?.questions.map((card) => [card.status, answerOf(card.raw)]),
      ).toEqual([["dismissed", null]]);
    } finally {
      viewer.close();
    }
  });

  test("#3746: words sent from the message box while the question is open answer it, the box clears, and no second turn runs", async ({
    page,
  }) => {
    const botId = await seedBot(own.url, "Greenshank");
    const { viewer, key } = await watching(botId);
    const QUESTION = "Which trail should I map?";
    try {
      await openMain(page, "Greenshank");
      await send(page, "Please pick a trail with me");
      await expect(page.getByTestId("question-card")).toHaveAttribute("data-state", "pending");
      const field = page.getByTestId("composer-input");
      await expect(field).toHaveAttribute("placeholder", "Type your answer, or pick one above");
      await field.fill("the north one please");
      await expect(page.getByTestId("needs-you").locator(".shelf-text")).toHaveText(
        "Greenshank asked a question. What you type here answers it.",
      );
      await expect(page.getByTestId("send")).toHaveAccessibleName("Send answer");
      await field.press("Enter");
      await expect(field).toHaveValue("");
      await expect(said(page, "Mapped the trail you chose.")).toHaveCount(1);
      await answeredAs(page, QUESTION, "the north one please");
      expect(
        folded(viewer, key)?.questions.map((card) => [card.status, answerOf(card.raw)]),
      ).toEqual([["answered", { text: "the north one please" }]]);
      // Nothing waits behind the answer: one turn in the record, none queued, no second reply.
      await page.waitForTimeout(500);
      expect(folded(viewer, key)?.runs).toHaveLength(1);
      expect(
        folded(viewer, key)?.outbox.filter(
          ({ status }) => status === "queued" || status === "held",
        ),
      ).toEqual([]);
      await expect(said(page, HELLO)).toHaveCount(0);
    } finally {
      viewer.close();
    }
  });

  test("#3735: choosing Queue for one message leaves the question open and Enter answers it again", async ({
    page,
  }) => {
    const botId = await seedBot(own.url, "Wrenbill");
    const { viewer, key } = await watching(botId);
    try {
      await openMain(page, "Wrenbill");
      await send(page, "Please pick a trail with me");
      const card = page.getByTestId("question-card");
      const field = page.getByTestId("composer-input");
      const button = page.getByTestId("send");
      const later = "Pack the compass.";
      await expect(card).toHaveAttribute("data-state", "pending");
      await field.fill(later);
      await expect(button).toHaveAccessibleName("Send answer");
      await page.getByRole("button", { name: "How to send: Answer" }).click();
      await page.getByRole("menuitemradio", { name: "Send when it's done" }).click();
      await expect(button).toHaveAccessibleName("Send when it's done");
      await expect(page.getByTestId("needs-you")).toContainText(
        "Queued messages still run if you stop.",
      );
      await field.press("Enter");
      await expect(field).toHaveValue("");
      const shelf = page.getByTestId("shelf-row");
      await expect(shelf).toHaveCount(1);
      await expect(shelf).toContainText(later);
      await expect(shelf).toContainText("Sends when it's done");
      await expect(card).toHaveAttribute("data-state", "pending");
      await expect(button).toHaveAccessibleName("Send answer");
      await expect
        .poll(() =>
          folded(viewer, key)
            ?.outbox.filter((row) => row.status === "queued")
            .map((row) => row.text),
        )
        .toEqual([later]);
      const answers = () => folded(viewer, key)?.questions.map((q) => [q.status, answerOf(q.raw)]);
      expect(answers()).toEqual([["pending", null]]);
      await expect(said(page, later)).toHaveCount(0);

      await field.fill("Coast path");
      await expect(page.getByRole("button", { name: "How to send: Answer" })).toBeVisible();
      await field.press("Enter");
      await answeredAs(page, "Which trail should I map?", "Coast path");
      await expect(shelf).toHaveCount(0);
      await expect(said(page, later)).toHaveCount(1);
      await expect(said(page, HELLO)).toHaveCount(1);
      await expect.poll(answers).toEqual([["answered", { text: "Coast path" }]]);
      expect(folded(viewer, key)?.runs).toHaveLength(2);
    } finally {
      viewer.close();
    }
  });

  test("#8390: an approval and Stop stay in a narrow window with many waiting messages, files and lines", async ({
    page,
  }) => {
    await seedBot(own.url, "Dunnock");
    await openMain(page, "Dunnock");
    await send(page, "Please ask for one-off approval");
    const allow = page.getByRole("button", { name: "Allow", exact: true });
    const stop = page.getByRole("button", { name: "Stop Dunnock" });
    await expect(allow).toBeVisible();
    const field = page.getByTestId("composer-input");
    const reached = async () => {
      await page.getByTestId("transcript").hover({ position: { x: 20, y: 60 } });
      await page.mouse.wheel(0, 5000);
      for (const control of [allow, stop, field])
        await expect(control).toBeInViewport({ ratio: 1 });
      expect(await field.evaluate((node) => node.getBoundingClientRect().bottom)).toBeLessThan(
        await page.evaluate(() => innerHeight),
      );
    };
    const wide = page.viewportSize()!;
    await page.locator('.composer input[type="file"]').setInputFiles(
      Array.from({ length: 10 }, (_, n) => ({
        name: `research-notes-for-chapter-${n}.txt`,
        mimeType: "text/plain",
        buffer: Buffer.from(`Notes ${n}`),
      })),
    );
    await expect(page.locator(".attachments .chip:not([aria-busy=true])")).toHaveCount(10);
    await field.fill("Pack\n".repeat(14));
    await page.setViewportSize({ width: 400, height: 560 });
    await reached();
    await page.setViewportSize(wide);
    await page.reload();
    await openMain(page, "Dunnock");
    const shelf = page.getByTestId("shelf-row");
    for (let n = 1; n <= 10; n += 1) {
      await field.fill(`Follow up ${n}`);
      await field.press("Enter");
      await expect(shelf).toHaveCount(n);
    }
    await page.setViewportSize({ width: 400, height: 760 });
    await reached();
    await field.fill("The last one");
    await field.press("Enter");
    await expect(shelf).toHaveCount(11);
    await expect(shelf.last()).toBeInViewport({ ratio: 0.9 });
    await reached();
  });

  test("#3735: removing a file after choosing Queue keeps the words out of the answer", async ({
    page,
  }) => {
    const botId = await seedBot(own.url, "Redshank");
    const { viewer, key } = await watching(botId);
    try {
      await openMain(page, "Redshank");
      await send(page, "Please pick a trail with me");
      const card = page.getByTestId("question-card");
      const field = page.getByTestId("composer-input");
      const button = page.getByTestId("send");
      await expect(card).toHaveAttribute("data-state", "pending");
      const later = "Check the map next.";
      await field.fill(later);
      await page.locator('.composer input[type="file"]').setInputFiles({
        name: "map.png",
        mimeType: "image/png",
        buffer: Buffer.from(solidPng(48, 32, [30, 100, 140])),
      });
      await expect(page.locator(".attachments .chip:not([aria-busy=true])")).toHaveCount(1);
      await page.getByRole("button", { name: "How to send: Wait" }).click();
      await page.getByRole("menuitemradio", { name: "Send when it's done" }).click();
      await expect(button).toHaveAccessibleName("Send when it's done");
      await page.getByRole("button", { name: "Remove map.png" }).click();
      await expect(page.locator(".attachments .chip")).toHaveCount(0);
      await expect(button).toHaveAccessibleName("Send when it's done");
      await field.press("Enter");
      await expect(page.getByTestId("shelf-row")).toContainText(later);
      await expect(button).toHaveAccessibleName("Send answer");
      await expect(card).toHaveAttribute("data-state", "pending");
      await expect
        .poll(() =>
          folded(viewer, key)
            ?.outbox.filter((row) => row.status === "queued")
            .map((row) => row.text),
        )
        .toEqual([later]);
      expect(folded(viewer, key)?.questions.map((q) => [q.status, answerOf(q.raw)])).toEqual([
        ["pending", null],
      ]);
      await field.fill("Coast path");
      await field.press("Enter");
      await answeredAs(page, "Which trail should I map?", "Coast path");
      await expect(said(page, later)).toHaveCount(1);
    } finally {
      viewer.close();
    }
  });
});

test.describe("a message to another bot", () => {
  test("F-119 F-121 F-124: the agent's message_bot is a Messaged card, live and after a reload; Open lands on the message in the other bot's task, open and focused, and back", async ({
    page,
  }) => {
    await seedBot(own.url, "Sanderling", "full");
    const turnstone = await seedBot(own.url, "Turnstone");
    await openMain(page, "Sanderling");
    await send(page, "Please message Turnstone about the shed key under the pot");
    await expect(said(page, "I messaged Turnstone.")).toHaveCount(1);
    const messaged = page.getByTestId("messaged-card");
    await expect(messaged).toHaveCount(1);
    // The call did not wait: Turnstone's reply came back to this task, so the line says Replied.
    await expect(messaged.locator(":scope > summary")).toHaveAttribute(
      "aria-label",
      "Messaged Turnstone: the shed key under the pot. Replied.",
    );
    // The other bot's agent was given the words, in a task the call started: as Sanderling's
    // brief, in a handoff of its own, which the sender's own text never is.
    await expect
      .poll(() =>
        own.turns.some(
          (turn) =>
            turn.text === briefTurnText &&
            briefWords(turn) === "the shed key under the pot" &&
            turn.context?.includes("The bot Sanderling started this task for you") === true,
        ),
      )
      .toBe(true);

    await page.reload();
    await botRow(page, "Sanderling").click();
    await expect(messaged.locator(":scope > summary")).toHaveAttribute(
      "aria-label",
      "Messaged Turnstone: the shed key under the pot. Replied.",
    );
    await messaged.locator(":scope > summary").click();
    await messaged.getByRole("button", { name: "Open this message in Turnstone's task" }).click();
    // Turnstone's task, the one the engine lists under it, at the message from Sanderling: that
    // card open, in view and focused.
    const received = page.getByTestId("received-card");
    await expect(received).toHaveCount(1);
    await expect(received).toContainText("the shed key under the pot");
    await expect(received).toHaveAttribute("open", "");
    await expect(received.locator(":scope > summary")).toBeFocused();
    await expect(received).toBeInViewport();
    const viewer = await openViewer(own.url);
    try {
      const listed = viewer.state().tasksByBot[turnstone] ?? [];
      expect(listed.filter((task) => task.isMain !== true)).toHaveLength(1);
    } finally {
      viewer.close();
    }
    await received.getByRole("button", { name: "Open this message in Sanderling's task" }).click();
    await expect(messaged).toHaveAttribute("open", "");
  });

  test("F-119 F-124: a Messaged card keeps the send when its task is settled or deleted, live and after a reload", async ({
    page,
  }) => {
    await seedBot(own.url, "Skimmer", "full");
    const recipient = await seedBot(own.url, "Shearwater");
    await openMain(page, "Skimmer");
    await send(page, "Please message Shearwater about the garden gate");
    await expect(said(page, "I messaged Shearwater.")).toBeVisible();
    const card = page.getByTestId("messaged-card");
    const summary = card.locator(":scope > summary");
    await summary.click();
    const open = card.getByRole("button", { name: "Open this message in Shearwater's task" });
    await expect(open).toBeVisible();
    const viewer = await openViewer(own.url);
    const target = () => viewer.state().tasksByBot[recipient]?.find((task) => !task.isMain);
    try {
      await expect.poll(() => target()?.status).toBe("done");
    } finally {
      viewer.close();
    }
    const key = target()!.key;
    const check = async (state: string) => {
      // Its reply came back here before the task went: Replied stays.
      await expect(summary).toHaveAccessibleName("Messaged Shearwater: the garden gate. Replied.");
      await expect(card.getByText(state, { exact: true })).toBeVisible();
      await expect(open).toHaveCount(0);
    };
    const checkAgain = async (state: string) => {
      await check(state);
      await page.reload();
      await botRow(page, "Skimmer").click();
      await summary.click();
      await check(state);
    };
    await seedArchive(own.url, key);
    await checkAgain("Settled");
    await seedCommand(own.url, (stamp) => ({ type: "restoreTask", key, stamp }));
    await expect(open).toBeVisible();
    await seedDelete(own.url, key);
    await checkAgain("No longer there");
  });

  test("F-124 F-587: one turn that starts a task and messages another bot draws each card once, live and from the record, and Open on each goes to its own task", async ({
    page,
  }) => {
    await seedBot(own.url, "Oystercatcher", "full");
    await seedBot(own.url, "Sandpiper");
    await openMain(page, "Oystercatcher");
    await send(
      page,
      "Please start a task to water the beans, then message Sandpiper about the gate latch",
    );
    await expect(said(page, "I started a task and messaged Sandpiper.")).toHaveCount(1);
    const started = transcript(page).getByTestId("started-task-card");
    const messaged = transcript(page).getByTestId("messaged-card");
    for (const live of [true, false]) {
      if (!live) await openMain(page, "Oystercatcher");
      await expect(started).toHaveCount(1);
      await expect(messaged).toHaveCount(1);
      await expect(started.locator(".started-title")).toHaveText("water the beans");
      await expect(messaged.locator(":scope > summary")).toHaveAttribute(
        "aria-label",
        "Messaged Sandpiper: the gate latch. Replied.",
      );
    }

    await started.getByRole("button", { name: "Open water the beans" }).click();
    await expect(
      page.getByRole("button", { name: "Oystercatcher, water the beans. Show details." }),
    ).toBeVisible();

    await openMain(page, "Oystercatcher");
    await messaged.locator(":scope > summary").click();
    await messaged.getByRole("button", { name: "Open this message in Sandpiper's task" }).click();
    const received = page.getByTestId("received-card");
    await expect(received).toContainText("the gate latch");
    await expect(received).toHaveAttribute("open", "");
    await expect(received.locator(":scope > summary")).toBeFocused();
  });

  test("F-122: the other bot asks its own person: its question is answered in its task, and its turn goes on there", async ({
    page,
  }) => {
    await seedBot(own.url, "Avocet", "full");
    await seedBot(own.url, "Shrike");
    await openMain(page, "Avocet");
    await send(page, "Please message Shrike about how to pick a trail for Saturday");
    await expect(said(page, "I messaged Shrike.")).toHaveCount(1);
    const messaged = page.getByTestId("messaged-card");
    // The card opens by itself with the question. Shrike's own task takes the answer too.
    await expect(messaged).toHaveAttribute("open", "");
    await expect(messaged.getByRole("button", { name: /Ridge trail/ })).toBeVisible();
    await messaged.getByRole("button", { name: "Open this message in Shrike's task" }).click();
    await expect(messaged).toHaveCount(0);
    const question = page.getByTestId("question-card");
    await expect(question).toHaveAttribute("data-state", "pending");
    const asked = await question.locator(".request-title").textContent();
    await question.getByRole("button", { name: /Ridge trail/ }).click();
    await answeredAs(page, asked!, "Ridge trail");
    await expect(said(page, "Mapped the trail you chose.")).toHaveCount(1);
  });
});

test("F-628: a bot makes a bot with the person in its main conversation: two question cards, each answer the person's message, Made, Open, and Undo, each read from the engine", async ({
  page,
}) => {
  await seedBot(own.url, "Brambling", "full");
  await openMain(page, "Brambling");
  await send(page, "Please make a bot for the allotment");
  // The bot asks with the engine's own question cards: the name, then what it's for.
  for (const [prompt, answer] of [
    ["What should the new bot be called?", "Bittern"],
    ["What is it for?", MADE_JOB],
  ] as const) {
    const card = page.getByTestId("question-card").filter({ hasText: prompt });
    await expect(card).toHaveAttribute("data-state", "pending");
    await card.getByRole("button", { name: answer }).click();
    await answeredAs(page, prompt, answer);
  }
  const line = page.getByTestId("engine-line").filter({ hasText: "Bittern" });
  await expect(line.getByRole("status")).toContainText("Bittern");
  await expect(said(page, "Bittern is made.")).toHaveCount(1);
  await expect(botRow(page, "Bittern")).toHaveCount(1);
  const viewer = await openViewer(own.url);
  try {
    await expect
      .poll(() => viewer.state().bots.filter((bot) => bot.name === "Bittern").length)
      .toBe(1);

    // Open: the new bot's own conversation.
    await line.getByRole("button", { name: "Open" }).click();
    await expect(page.locator(".title-pill")).toHaveAccessibleName(/^Bittern\b/);
    // Undo, back in Brambling's conversation: Bittern goes, and Undo with it.
    await botRow(page, "Brambling").click();
    await line.getByRole("button", { name: "Undo" }).click();
    await expect(line.getByRole("status")).toContainText("removed");
    await expect(line.getByRole("button", { name: "Undo" })).toHaveCount(0);
    await expect
      .poll(() => viewer.state().bots.filter((bot) => bot.name === "Bittern").length)
      .toBe(0);
    await expect(botRow(page, "Bittern")).toHaveCount(0);
  } finally {
    viewer.close();
  }
});

test("#8638: a reply with no tool call opens the bot's main chat without sending the request again", async ({
  page,
}) => {
  const name = "Dotterel";
  await seedBot(own.url, name);
  await openMain(page, name);
  await page.getByRole("button", { name: `New task with ${name}`, exact: true }).click();
  const current = page
    .getByRole("list", { name: `${name}'s tasks` })
    .locator('[data-testid="task"][aria-current="true"]');
  await expect(current).toHaveCount(1);
  const request = "Please make a new bot without a tool call";
  await send(page, request);
  const button = transcript(page).getByRole("button", { name: `Open chat with ${name}` });
  await expect(button).toHaveCount(1);
  await expect(transcript(page).getByTestId("tool-call")).toHaveCount(0);
  await page.reload();
  await botRow(page, name).click();
  await page
    .getByRole("list", { name: `${name}'s tasks` })
    .getByTestId("task")
    .click();
  await button.click();
  await expect(page.locator(".title-pill")).toHaveAccessibleName(/^Dotterel\b/);
  await expect(current).toHaveCount(0);
  await expect(userRows(page)).toHaveCount(0);
  expect(own.turns.filter((turn) => turn.text === request)).toHaveLength(1);
});

test("F-726: a bot asked for a new bot in another of its tasks makes none, and the failed card opens its main chat", async ({
  page,
}) => {
  await seedBot(own.url, "Chiffchaff");
  // The run line shows only with Show commands on (#3888).
  await openMain(page, "Chiffchaff", `${own.url}&commands=show`);
  await page.getByRole("button", { name: "New task with Chiffchaff", exact: true }).click();
  const current = page
    .getByRole("list", { name: "Chiffchaff's tasks" })
    .locator('[data-testid="task"][aria-current="true"]');
  await expect(current).toHaveCount(1);
  await send(page, "Please make a new bot from this task");
  await expect(said(page, "I can make a new bot only from my main chat.")).toHaveCount(1);
  await expect(botRow(page, "Bittern")).toHaveCount(0);

  // The bot's own tool folds the call under its run's line.
  const line = transcript(page).getByTestId("run-line").last();
  await line.locator(":scope > summary").click();
  const card = transcript(page).locator('[data-testid="tool-call"][data-call="make-here"]');
  await expect(card).toHaveAttribute("data-status", "failed");
  await card.locator(":scope > summary").click();
  await card.getByRole("button", { name: "Open chat with Chiffchaff" }).click();
  await expect(page.locator(".title-pill")).toHaveAccessibleName(/^Chiffchaff\b/);
  await expect(current).toHaveCount(0);
  // Its main chat offers nothing of the kind.
  await expect(page.getByTestId("open-main-chat")).toHaveCount(0);
});

test.describe("calls of another tool server's tools", () => {
  const steps = (page: Page) => transcript(page).getByTestId("tool-call");
  const step = (page: Page, call: string) =>
    transcript(page).locator(`[data-testid="tool-call"][data-call="${call}"]`);

  /**
   * The latest turn's line, opened. These checks show commands, since only then does a finished
   * turn draw its line (#3888), which opens to its steps (#4730).
   */
  async function openLastRun(page: Page) {
    const line = transcript(page).getByTestId("run-line").last();
    if ((await line.getAttribute("open")) === null) await line.locator(":scope > summary").click();
    await expect(line).toHaveAttribute("open", "");
  }

  /** A listed step, opened: its readable view. */
  async function openStep(page: Page, call: string) {
    await step(page, call).locator(":scope > summary").click();
    return step(page, call);
  }

  test("F-132 F-138 F-314: a call with a link is an ordinary step, live and after a reload, and an error result is an ordinary failed step", async ({
    page,
  }) => {
    await seedBot(own.url, "Wryneck");
    await openMain(page, "Wryneck", `${own.url}&commands=show`);
    await send(page, "Please call the coder");
    await expect(said(page, "The coder has it.")).toHaveCount(1);
    for (const reloaded of [false, true]) {
      if (reloaded) {
        await page.reload();
        await botRow(page, "Wryneck").click();
      }
      await openLastRun(page);
      await expect(steps(page)).toHaveCount(1);
      await expect(step(page, "coder-send")).not.toHaveAttribute(
        "data-status",
        /^(running|failed|unknown)$/,
      );
      await expect(page.getByTestId("t3-card")).toHaveCount(0);
      await expect(page.getByTestId("messaged-card")).toHaveCount(0);
      await expect(await openStep(page, "coder-send")).toContainText(CODER_LINK);
    }

    await send(page, "Now a failing call");
    await expect(said(page, "The checks didn't start.")).toHaveCount(1);
    await openLastRun(page);
    await expect(step(page, "coder-checks")).toHaveAttribute("data-status", "failed");
    await expect(await openStep(page, "coder-checks")).toContainText("the checks could not start");
    await expect(page.getByTestId("t3-card")).toHaveCount(0);
  });

  test("F-134: #2611 a slow call ends as an ordinary step, and a call stopped mid-way shows as a stopped step, live and after a reload", async ({
    page,
  }) => {
    await seedBot(own.url, "Siskin");
    await openMain(page, "Siskin", `${own.url}&commands=show`);
    await send(page, "Please make a slow call");
    // Let go once the agent's script has reached its pause, with its call running.
    await expect.poll(() => own.pausing()).toBe(1);
    own.release();
    await expect(said(page, "The checks passed.")).toHaveCount(1);
    await openLastRun(page);
    const slow = step(page, "coder-slow");
    await expect(slow).toHaveCount(1);
    await expect(slow).not.toHaveAttribute("data-status", /^(running|failed|unknown)$/);
    await expect(await openStep(page, "coder-slow")).toContainText("All 12 checks passed.");
    await expect(page.getByTestId("t3-card")).toHaveCount(0);

    // Stopped while its call runs, before it said anything: the call is a stopped step, and the
    // run line counts it as shown.
    await send(page, "Please make a long call");
    await expect.poll(() => own.pausing()).toBe(1);
    const stop = page.getByRole("button", { name: "Stop Siskin" });
    await stop.click();
    await expect(page.getByRole("status").filter({ hasText: /^Stopped$/ })).toBeVisible();
    for (const reloaded of [false, true]) {
      if (reloaded) {
        await page.reload();
        await botRow(page, "Siskin").click();
      }
      await expect(
        transcript(page).getByTestId("run-line").last().locator(":scope > summary"),
      ).toHaveAttribute("aria-label", /^Stopped( after [^·]+)? · 1 action · 1 stopped$/);
      await openLastRun(page);
      await expect(step(page, "coder-watch")).toHaveAttribute("data-status", "stopped");
      await expect(page.getByTestId("t3-card")).toHaveCount(0);
      await expect(page.getByTestId("messaged-card")).toHaveCount(0);
    }
  });
});

test.describe("a message whose agent never ran", () => {
  test("F-480: it says so under the message, after a reload and on a page that never saw it; Try again sends it once more, the reply comes, and the message shows once", async ({
    page,
    browser,
  }) => {
    const botId = await seedBot(own.url, "Garganey");
    const { viewer, key } = await watching(botId);
    try {
      await openMain(page, "Garganey");
      own.failOpenings(1);
      await send(page, "Say hello");
      const line = page.getByTestId("turn-error");
      await expect(line).toHaveCount(1);
      await expect(line).toHaveAttribute("data-not-run", /.+/);
      await expect(line.getByRole("button", { name: "Try again" })).toBeVisible();
      // The record: the turn failed before its message reached the agent's program.
      await expect
        .poll(() => folded(viewer, key)?.runs.map((run) => [run.state, run.reportedStartAt]))
        .toEqual([["failed", null]]);

      await page.reload();
      await botRow(page, "Garganey").click();
      await expect(page.getByTestId("turn-error")).toHaveAttribute("data-not-run", /.+/);
      const fresh = await freshPage(browser, "Garganey");
      await expect(fresh.getByTestId("turn-error")).toHaveAttribute("data-not-run", /.+/);

      await page.getByTestId("turn-error").getByRole("button", { name: "Try again" }).click();
      for (const each of [page, fresh]) {
        await expect(said(each, HELLO)).toHaveCount(1);
        await expect(each.getByTestId("turn-error")).toHaveCount(0);
        await expect(userRows(each)).toHaveText(["Say hello"]);
      }
      await expect
        .poll(() => folded(viewer, key)?.runs.map((run) => run.state))
        .toEqual(["completed"]);
      await fresh.context().close();
    } finally {
      viewer.close();
    }
  });

  test("F-480: #988 the same failure twice: the card says so, and Try again sends the picture again", async ({
    page,
  }) => {
    await seedBot(own.url, "Smew");
    await openMain(page, "Smew");
    own.failOpenings(2);
    await send(page, "Check this first.");
    const failures = page.getByTestId("turn-error");
    await expect(failures).toHaveCount(1);
    const shot = Buffer.from(solidPng(48, 32, [220, 40, 40]));
    await page
      .locator('.composer input[type="file"]')
      .setInputFiles([{ name: "recovery.png", mimeType: "image/png", buffer: shot }]);
    await expect(page.locator(".attachments .chip:not([aria-busy=true])")).toHaveCount(1);
    await send(page, "Check this picture.");
    await expect(failures).toHaveCount(2);
    await expect(failures.last()).toContainText(
      "This happened on the previous attempt too. Sending again is unlikely to help.",
    );
    const before = own.turns.length;
    await failures.last().getByRole("button", { name: "Try again" }).click();
    await expect.poll(() => own.turns.length).toBe(before + 1);
    const given = own.turns.at(-1)!;
    expect(given.text).toBe("Check this picture.");
    expect(given.files.map((file) => file.name)).toEqual(["recovery.png"]);
    await expect(said(page, HELLO)).toHaveCount(1);
  });
});

test("F-282: #666 #743 the agent's copy of a message has the engine's note ahead of the words, from the main conversation, New task and Start as new task; the person sees what they typed; a command the agent offers goes as written with no note", async ({
  page,
}) => {
  await seedBot(own.url, "Twite");
  await openMain(page, "Twite");
  const words = "Where are you today, Twite?";
  await send(page, words);
  await expect(said(page, HELLO)).toHaveCount(1);
  const given = own.turns.find((turn) => turn.text === words);
  expect(given?.context).toContain(NOTE_OPEN);
  expect(given?.command).toBeFalsy();
  // What the person sees is the words alone, as typed, and after a reload too.
  await expect(userRows(page)).toHaveText([words]);
  await page.reload();
  await botRow(page, "Twite").click();
  await expect(userRows(page)).toHaveText([words]);
  await expect(transcript(page)).not.toContainText("clawtrate-note");

  // A command the agent offers: given as written, with no note ahead of it.
  const composer = page.getByTestId("composer-input");
  await composer.click();
  await page.keyboard.type("/stat");
  const rows = page.getByRole("listbox", { name: "Skills and commands" }).getByRole("option");
  await expect(rows).toHaveCount(1);
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("token-chip")).toContainText("/status");
  await page.keyboard.press("Enter");
  await expect.poll(() => own.turns.at(-1)?.text).toBe("/status");
  expect(own.turns.at(-1)?.command).toBe(true);
  expect(own.turns.at(-1)?.context).toBeUndefined();
  await expect(said(page, HELLO)).toHaveCount(2);

  // A task's first message, from New task and from Start as new task, has the note too.
  await page.getByRole("button", { name: "New task with Twite", exact: true }).click();
  await expect(
    page
      .getByRole("list", { name: "Twite's tasks" })
      .locator('[data-testid="task"][aria-current="true"]'),
  ).toHaveCount(1);
  await send(page, "First words for a new task");
  await expect.poll(() => own.turns.at(-1)?.text).toBe("First words for a new task");
  expect(own.turns.at(-1)?.context).toContain(NOTE_OPEN);
  await expect(userRows(page)).toHaveText(["First words for a new task"]);

  await botRow(page, "Twite").click();
  await composer.fill("Started apart from the rest");
  await composer.press("Shift+ControlOrMeta+Enter");
  await expect.poll(() => own.turns.at(-1)?.text).toBe("Started apart from the rest");
  expect(own.turns.at(-1)?.context).toContain(NOTE_OPEN);
});

test("F-107: #592 the host restarted under an open page: the page says the connection is lost, recovers by itself, then nothing says offline, and a message sends and is answered", async ({
  page,
  context,
}) => {
  // A host of its own on a port it keeps, written to a run record of its own.
  const record = engineRecord();
  const staticDir = process.env.CLAWTRATE_E2E_STATIC!;
  let host: Awaited<ReturnType<typeof startEngineHost>> | null = null;
  try {
    host = await startEngineHost(record, staticDir);
    const port = Number(new URL(host.url).port);
    await seedBot(host.url, "Pochard");
    await page.clock.install();
    await openMain(page, "Pochard", host.url);
    await send(page, "Say hello");
    await expect(said(page, HELLO)).toHaveCount(1);

    // From before the stop: each change of the connection, and anything that says offline or
    // reconnecting while it is up.
    await page.evaluate(() => {
      const seen = { states: ["up"], offlineWhileUp: [] as string[] };
      (window as unknown as { seen: typeof seen }).seen = seen;
      const look = () => {
        const lost = document.querySelector('.app[data-connection="lost"]') !== null;
        const state = lost ? "lost" : "up";
        if (seen.states.at(-1) !== state) seen.states.push(state);
        if (lost) return;
        const strip = document.querySelector('[data-testid="status-strip"]')?.textContent;
        const placeholder = document
          .querySelector('[data-testid="composer-input"]')
          ?.getAttribute("placeholder");
        for (const words of [strip, placeholder])
          if (words && /^(Offline|Reconnecting|Connecting to|Still connecting)/.test(words))
            seen.offlineWhileUp.push(words);
      };
      new MutationObserver(look).observe(document.body, {
        subtree: true,
        childList: true,
        attributes: true,
        characterData: true,
      });
    });
    const seen = () =>
      page.evaluate(
        () => (window as unknown as { seen: { states: string[]; offlineWhileUp: string[] } }).seen,
      );

    await stopChild(host.child);
    host = null;
    // Lost: the page says so while no host answers.
    await expect(page.locator('.app[data-connection="lost"]')).toHaveCount(1);
    host = await startEngineHost(record, staticDir, { port });
    const token = new URL(host.url).searchParams.get("token")!;
    await context.addCookies([
      { name: "clawtrate_access", value: token, url: new URL(host.url).origin },
    ]);

    // A slow restart can leave the next automatic retry up to ten seconds
    // away. Advance the page's clock once the new host can answer it.
    await page.clock.fastForward(10_000);
    await expect(page.locator('.app[data-connection="lost"]')).toHaveCount(0);
    await expect(page.getByTestId("status-strip")).toHaveCount(0);
    const composer = page.getByTestId("composer-input");
    await expect(composer).not.toHaveAttribute("placeholder", /Offline|Reconnecting/);
    await expect(page.getByText(/Offline\. Messages send|Reconnecting\. Last seen/)).toHaveCount(0);
    await send(page, "Say hello again");
    await expect(said(page, HELLO)).toHaveCount(2);
    await expect(userRows(page)).toHaveText(["Say hello", "Say hello again"]);
    await expect(page.getByText("Sends when reconnected")).toHaveCount(0);
    // Up, lost once, then up again; and while up, nothing ever said offline.
    expect(await seen()).toEqual({ states: ["up", "lost", "up"], offlineWhileUp: [] });
  } finally {
    if (host) await stopChild(host.child);
    cleanUpEngine(record);
  }
});

test("F-054: tasks made one after another, more than eight, each run their first message to its reply", async () => {
  const botId = await seedBot(own.url, "Shoveler");
  const keys: string[] = [];
  for (let made = 1; made <= 9; made += 1) {
    const { key } = await seedCommand<{ key: string }>(own.url, () => ({
      type: "createTask",
      botId,
      text: "Say hello",
      label: `Made ${made}`,
    }));
    keys.push(key);
  }
  expect(new Set(keys).size).toBe(9);
  // Each read by a viewer of its own: a view holds only a few tasks open at once.
  for (const key of keys) {
    const viewer = await openViewer(own.url);
    try {
      await viewer.call({ type: "openSession", key });
      await expect
        .poll(() => folded(viewer, key)?.runs.map((run) => run.state))
        .toEqual(["completed"]);
    } finally {
      viewer.close();
    }
  }
});
