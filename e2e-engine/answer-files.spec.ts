// The files a person gave a bot, under the answer that read them (#3867), on the engine with the
// scripted agent: a file its program said it read is named there and opens as the bot has it, an
// answer that read none says nothing, and one removed or changed since says so. The engine is asked
// how they stand only for what is on screen. With CLAWTRATE_REFERENCE_PICTURES set to a folder, each
// place is also saved there: dark at 1440 wide and at phone width, then light at both.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import type { ScriptStep } from "../packages/agents/src/index.ts";
import { startRecordingEngine, type RecordingEngine } from "./recording-engine.ts";
import { seedBot, seedCommand } from "./seed.ts";

const PICTURES = process.env.CLAWTRATE_REFERENCE_PICTURES;
const TRIP = "Trip: Harbour Line.\nDeparts 9:15 AM from platform 4.\n";
/** Enough lines to fill the screen by itself. */
const LONG = Array.from({ length: 80 }, (_, n) => `Packing line ${n + 1}.`).join("\n\n");

/** "Read <names>: <words>" reads those files, then says the words; "Say <words>" only says them. */
function answer(text: string): readonly ScriptStep[] | undefined {
  if (text === "Say it all") return [{ type: "say", pieces: [LONG] }];
  const [, names, words] = /^Read ([^:]+): (.+)$/.exec(text) ?? [];
  if (names === undefined) {
    const said = /^Say (.+)$/.exec(text)?.[1];
    return said === undefined ? undefined : [{ type: "say", pieces: [said] }];
  }
  return [
    ...names.split(" ").map((name, n): ScriptStep => {
      const path = `references/${name}`;
      return {
        type: "work",
        id: `read-${n}`,
        kind: "tool_call",
        title: "Read",
        detail: path,
        status: "completed",
        reads: [path],
      };
    }),
    { type: "say", pieces: [words!] },
  ];
}

let own: RecordingEngine;
test.beforeAll(async () => {
  own = await startRecordingEngine({ answer });
});
test.afterAll(async () => own?.stop());
test.use({ viewport: { width: 1440, height: 900 } });

const lines = (page: Page) => page.getByTestId("answer-files");
const knowledge = (page: Page) => page.getByTestId("knowledge-page");
const row = (page: Page, name: string) =>
  page.getByTestId("knowledge-has").locator(`[data-kind="file"][data-name="${name}"]`);

const give = (botId: string, name: string, text = TRIP) =>
  seedCommand(own.url, (stamp) => ({ type: "addBotReference", botId, name, text, stamp }));
const takeBack = (botId: string, name: string) =>
  seedCommand(own.url, (stamp) => ({ type: "removeBotReference", botId, name, stamp }));

/** The conversation of a new bot named `name`, open. */
async function openBot(page: Page, name: string) {
  await page.goto(own.url);
  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: new RegExp(`^${name}(,|$)`) })
    .click();
}

async function say(page: Page, text: string, reply: string) {
  await page.getByTestId("composer-input").fill(text);
  await page.getByTestId("composer-input").press("Enter");
  await expect(page.getByTestId("transcript").getByText(reply, { exact: true })).toBeVisible();
}

/** Two frames, so the page has drawn what it was just given. */
const drawn = (page: Page) =>
  page.evaluate(
    () => new Promise((frame) => requestAnimationFrame(() => requestAnimationFrame(frame))),
  );

/**
 * The names each check asked the engine about, and the answers to those checks, held until the test
 * lets them go while `hold` is on. Set before the page opens.
 */
async function watchChecks(page: Page) {
  const seen = { asked: [] as string[][], held: [] as (() => void)[], hold: false };
  await page.routeWebSocket(/\/bridge(\?|$)/, (ws) => {
    const server = ws.connectToServer();
    const holding = new Set<string>();
    ws.onMessage((message) => {
      const { id, command: sent } = JSON.parse(String(message)) as {
        id: string;
        command?: { type: string; names?: string[] };
      };
      if (sent?.type === "checkBotReferences") {
        seen.asked.push(sent.names!);
        if (seen.hold) holding.add(id);
      }
      server.send(message);
    });
    server.onMessage((message) => {
      const { type, id } = JSON.parse(String(message)) as { type: string; id?: string };
      if (type === "result" && id !== undefined && holding.delete(id))
        seen.held.push(() => ws.send(message));
      else ws.send(message);
    });
  });
  return seen;
}

/** The place as it is now, saved when pictures are asked for: `at` is scrolled into view. */
async function picture(page: Page, name: string, at: Locator) {
  if (!PICTURES) return;
  const size = page.viewportSize()!;
  for (const shade of ["dark", "light"]) {
    await page.evaluate((value) => (document.documentElement.dataset.theme = value), shade);
    for (const [width, height, label] of [
      [size.width, size.height, "1440"],
      [390, 844, "390"],
    ] as const) {
      await page.setViewportSize({ width, height });
      await at.scrollIntoViewIfNeeded();
      await drawn(page);
      await page.screenshot({ path: `${PICTURES}/${name}-${shade}-${label}.png` });
    }
    await page.setViewportSize(size);
  }
  await page.evaluate(() => (document.documentElement.dataset.theme = "dark"));
}

test("#3867: an answer that read a given file names it and opens it as the bot has it, and one that read none says nothing", async ({
  page,
}) => {
  const botId = await seedBot(own.url, "Otto");
  await give(botId, "trip.txt");
  await openBot(page, "Otto");
  await say(page, "Say I didn't look at trip.txt.", "I didn't look at trip.txt.");
  await expect(lines(page)).toHaveCount(0);
  await say(page, "Read trip.txt: It leaves at 9:15 AM.", "It leaves at 9:15 AM.");
  await expect(lines(page)).toHaveCount(1);
  await expect(lines(page)).toHaveText("Read trip.txt");
  await picture(page, "1-read", lines(page));

  await lines(page).getByRole("button", { name: "Open trip.txt" }).click();
  await expect(knowledge(page).getByTestId("knowledge-file")).toContainText(
    "Departs 9:15 AM from platform 4.",
  );
  await expect(
    row(page, "trip.txt").getByRole("button", { name: "Options for trip.txt" }),
  ).toBeFocused();
  await picture(page, "2-opened", knowledge(page).getByTestId("knowledge-file"));

  // Closed and pressed again, with the page already open, it opens again.
  await knowledge(page).getByRole("button", { name: "Close file" }).click();
  await expect(knowledge(page).getByTestId("knowledge-file")).toHaveCount(0);
  await lines(page).getByRole("button", { name: "Open trip.txt" }).click();
  await expect(knowledge(page).getByTestId("knowledge-file")).toBeVisible();
  // Left and opened by hand, the page shows no file.
  await knowledge(page).getByRole("button", { name: "Back to settings" }).click();
  await page
    .getByTestId("work-panel")
    .getByRole("button", { name: /^Knowledge/ })
    .click();
  await expect(row(page, "trip.txt")).toBeVisible();
  await expect(knowledge(page).getByTestId("knowledge-file")).toHaveCount(0);
});

test("#3867: a file removed since says so with nothing to open, and one given again under its name is another file", async ({
  page,
}) => {
  const botId = await seedBot(own.url, "Rosa");
  await give(botId, "trip.txt");
  await openBot(page, "Rosa");
  await say(page, "Read trip.txt: It leaves at 9:15 AM.", "It leaves at 9:15 AM.");
  await lines(page).getByRole("button", { name: "Open trip.txt" }).click();
  // Removed on the page beside the chat: the line follows, with no turn run and no reload.
  await row(page, "trip.txt").getByRole("button", { name: "Options for trip.txt" }).click();
  await row(page, "trip.txt").getByRole("button", { name: "Remove", exact: true }).click();
  await row(page, "trip.txt")
    .getByRole("group", { name: "Remove trip.txt?" })
    .getByRole("button", { name: "Remove file" })
    .click();
  await expect(lines(page)).toHaveText("Read trip.txt. It has since been removed.");
  await expect(lines(page).getByRole("button")).toHaveCount(0);
  await picture(page, "3-removed", lines(page));

  // Given again from another window, and read by the next answer.
  await give(botId, "trip.txt", "Departs at noon.\n");
  await say(page, "Read trip.txt: It leaves at noon.", "It leaves at noon.");
  await expect(lines(page)).toHaveText(["Read trip.txt. It has changed since.", "Read trip.txt"]);
  await expect(lines(page).first().getByRole("button")).toHaveCount(0);
  await expect(lines(page).last().getByRole("button", { name: "Open trip.txt" })).toBeVisible();
  await picture(page, "4-changed", lines(page).last());

  // Written over in the folder outside Clawtrate: the next turn has the lines ask again.
  writeFileSync(join(own.home, "bots", botId, "references", "trip.txt"), "Cancelled.\n");
  await say(page, "Say Anything else?", "Anything else?");
  await expect(lines(page)).toHaveText([
    "Read trip.txt. It has changed since.",
    "Read trip.txt. It has changed since.",
  ]);
});

test("#3867: past three files the rest open in place, each once and in the order read, and the keyboard goes on from there", async ({
  page,
}) => {
  const botId = await seedBot(own.url, "Milo");
  const names = ["trip.txt", "seat.txt", "hotel.txt", "ferry.txt", "museum.txt"];
  for (const name of names) await give(botId, name, `${name}\n`);
  await openBot(page, "Milo");
  await say(page, `Read ${names.join(" ")} trip.txt: All planned.`, "All planned.");
  await expect(lines(page)).toHaveText("Read trip.txt, seat.txt, hotel.txt and 2 more");
  await picture(page, "5-more", lines(page));
  await lines(page).getByRole("button", { name: "and 2 more" }).click();
  await expect(lines(page)).toHaveText(`Read ${names.join(", ")}`);
  await expect(lines(page).getByRole("button", { name: "Open ferry.txt" })).toBeFocused();
  await expect(knowledge(page)).toHaveCount(0);
  await picture(page, "6-all", lines(page));

  // The file pressed is the one that opens, not the first.
  await lines(page).getByRole("button", { name: "Open hotel.txt" }).click();
  await expect(knowledge(page).getByTestId("knowledge-file")).toHaveCount(1);
  await expect(row(page, "hotel.txt").getByTestId("knowledge-file").locator("pre")).toHaveText(
    "hotel.txt",
  );
  await expect(
    row(page, "hotel.txt").getByRole("button", { name: "Options for hotel.txt" }),
  ).toBeFocused();

  // One gone among them has its own line; the rest stay to open.
  await takeBack(botId, "seat.txt");
  await say(page, "Say Anything else?", "Anything else?");
  await expect(lines(page).getByRole("paragraph")).toHaveText([
    "Read trip.txt, hotel.txt, ferry.txt, museum.txt",
    "Read seat.txt. It has since been removed.",
  ]);
  await picture(page, "7-one-removed", lines(page));
});

test("#3867: files still there come first and alone are counted, and those removed share one sentence", async ({
  page,
}) => {
  const botId = await seedBot(own.url, "Vera");
  const first = ["trip.txt", "seat.txt", "hotel.txt"];
  const next = ["ferry.txt", "museum.txt", "map.txt"];
  for (const name of [...first, ...next, "boat.txt"]) await give(botId, name);
  await openBot(page, "Vera");
  await say(page, `Read ${[...first, ...next].join(" ")} boat.txt: All planned.`, "All planned.");
  await expect(lines(page)).toHaveText("Read trip.txt, seat.txt, hotel.txt and 4 more");
  for (const name of first) await takeBack(botId, name);
  await say(page, "Say Anything else?", "Anything else?");
  await expect(lines(page).getByRole("paragraph")).toHaveText([
    "Read ferry.txt, museum.txt, map.txt and 1 more",
    "Read trip.txt, seat.txt and hotel.txt. They have since been removed.",
  ]);
  await picture(page, "9-first-three-gone", lines(page));

  // One left, and more gone than one sentence names.
  for (const name of next) await takeBack(botId, name);
  await say(page, "Say Is that all?", "Is that all?");
  await expect(lines(page).getByRole("paragraph")).toHaveText([
    "Read boat.txt",
    "Read trip.txt, seat.txt, hotel.txt, ferry.txt, museum.txt and 1 more. They have since been removed.",
  ]);
  // None left: nothing is offered, and only what is gone is said.
  await takeBack(botId, "boat.txt");
  await say(page, "Say That is all.", "That is all.");
  await expect(lines(page).getByRole("paragraph")).toHaveText([
    "Read trip.txt, seat.txt, hotel.txt, ferry.txt, museum.txt and 2 more. They have since been removed.",
  ]);
  await expect(lines(page).getByRole("button")).toHaveCount(0);
});

test("#3867: a file opened from an answer starts at the top of the view, with no animation under reduced motion", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const scrolls: unknown[] = ((window as unknown as { scrolls: unknown[] }).scrolls = []);
    const scroll = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (how) {
      if (this.matches(".kn-item")) scrolls.push((how as ScrollIntoViewOptions).behavior);
      scroll.call(this, how);
    };
  });
  /** How far the file's row starts below the top of what it scrolls in. */
  const below = () =>
    row(page, "trip.txt").evaluate((element) => {
      let pane = element.parentElement!;
      while (!/auto|scroll/.test(getComputedStyle(pane).overflowY)) pane = pane.parentElement!;
      return Math.abs(
        Math.round(element.getBoundingClientRect().top - pane.getBoundingClientRect().top),
      );
    });
  const botId = await seedBot(own.url, "Hugo");
  await give(botId, "trip.txt");
  for (const [reducedMotion, behavior] of [
    ["no-preference", "smooth"],
    ["reduce", "instant"],
  ] as const) {
    await page.emulateMedia({ reducedMotion });
    await openBot(page, "Hugo");
    if (behavior === "smooth")
      await say(page, "Read trip.txt: It leaves at 9:15 AM.", "It leaves at 9:15 AM.");
    await lines(page).getByRole("button", { name: "Open trip.txt" }).click();
    await expect(knowledge(page).getByTestId("knowledge-file")).toBeVisible();
    await expect.poll(below).toBeLessThanOrEqual(1);
    expect(
      await page.evaluate(() => (window as unknown as { scrolls: unknown[] }).scrolls),
    ).toEqual([behavior]);
  }
});

test("#3867: nothing is offered until the engine says how a file stands, and only the files on screen are asked about", async ({
  page,
}) => {
  const botId = await seedBot(own.url, "Nell");
  for (const name of ["early.txt", "late.txt"]) await give(botId, name);
  const checks = await watchChecks(page);
  await openBot(page, "Nell");
  await say(page, "Read early.txt: The early one.", "The early one.");
  await page.getByTestId("composer-input").fill("Say it all");
  await page.getByTestId("composer-input").press("Enter");
  await expect(page.getByTestId("transcript").getByText("Packing line 80.")).toBeVisible();
  await say(page, "Read late.txt: The late one.", "The late one.");
  await expect(lines(page).last().getByRole("button", { name: "Open late.txt" })).toBeVisible();

  // Opened again at its end: the older answer is far above, and its file isn't asked about.
  checks.asked.length = 0;
  checks.hold = true;
  await page.reload();
  await expect.poll(() => checks.held.length).toBeGreaterThan(0);
  await expect(
    page.getByTestId("transcript").getByText("The late one.", { exact: true }),
  ).toBeVisible();
  await expect(lines(page).last()).toBeHidden();
  await expect(page.getByRole("button", { name: "Open late.txt" })).toHaveCount(0);
  checks.hold = false;
  for (const release of checks.held.splice(0)) release();
  await expect(lines(page).last().getByRole("button", { name: "Open late.txt" })).toBeVisible();
  expect(checks.asked.flat()).not.toContain("early.txt");

  // Scrolled to, it is asked about, alone.
  checks.asked.length = 0;
  await page
    .getByTestId("transcript")
    .getByText("The early one.", { exact: true })
    .scrollIntoViewIfNeeded();
  await expect(lines(page).first().getByRole("button", { name: "Open early.txt" })).toBeVisible();
  expect(checks.asked.flat()).toContain("early.txt");
  expect(checks.asked.flat()).not.toContain("late.txt");
});

test("#3867: two answers on screen that read the same files ask once, naming each file once", async ({
  page,
}) => {
  const botId = await seedBot(own.url, "Iris");
  for (const name of ["trip.txt", "seat.txt"]) await give(botId, name);
  const checks = await watchChecks(page);
  await openBot(page, "Iris");
  await say(page, "Read trip.txt: First.", "First.");
  await say(page, "Read trip.txt seat.txt: Second.", "Second.");
  await expect(lines(page).last().getByRole("button")).toHaveCount(2);
  // The run over, and what its end had them ask sent.
  await expect(page.getByRole("button", { name: "Stop Iris" })).toHaveCount(0);
  await drawn(page);
  checks.asked.length = 0;
  // Another file, given on the page beside the chat: both lines ask again, together.
  await lines(page).first().getByRole("button", { name: "Open trip.txt" }).click();
  await knowledge(page)
    .locator('input[type="file"]')
    .setInputFiles({ name: "new.txt", mimeType: "text/plain", buffer: Buffer.from("New.\n") });
  await knowledge(page).getByRole("button", { name: "Add to Iris" }).click();
  await expect(row(page, "new.txt")).toBeVisible();
  await expect.poll(() => checks.asked.length).toBe(1);
  expect(checks.asked[0]!.toSorted()).toEqual(["seat.txt", "trip.txt"]);
});
