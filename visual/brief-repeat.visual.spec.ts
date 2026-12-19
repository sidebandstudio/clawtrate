// Repeat this brief: under the newest brief in its chat, the offer, the card that turns it into a
// brief routine for the brief's own bot, and the line once it is on, on the fixture's briefs
// (`briefs=on`, `fixture/briefs.ts`). A retry keeps the create's id until its outcome is known.
// A chat with a brief routine, on or paused, is offered nothing more. The page clock is held
// before every load.
import { test, type Page } from "@playwright/test";
import type {
  BridgeCommand,
  ClawtrateState,
  Routine,
  TranscriptItem,
} from "../packages/core/src/index.ts";
import { expect, NOW, type Theme } from "./fixture.ts";

const SCENE = "briefs=on&access=admin&routines=on&bot=marlow&task=agent:marlow:main";
const CHAT = "agent:marlow:main";

const SIZES = [
  { name: "1440", width: 1440, height: 1100 },
  { name: "phone", width: 390, height: 844 },
] as const;

type Fixture = {
  getState(): ClawtrateState;
  setState(change: (state: ClawtrateState) => ClawtrateState): void;
  sent: BridgeCommand[];
};

async function holdClock(page: Page) {
  await page.clock.install({ time: new Date(NOW.getTime() - 60_000) });
  await page.clock.pauseAt(NOW);
}

async function run(page: Page, ms: number) {
  for (let left = ms; left > 0; left -= 20) await page.clock.runFor(Math.min(20, left));
}

/** A change to the fixture's state, in the page. */
async function change(page: Page, kind: string, arg: unknown = null) {
  await page.evaluate(
    ({ kind, arg, chat }) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state) => {
        const routines = state.routines.routines;
        const put = (next: Routine[]) => ({
          ...state,
          routines: { ...state.routines, routines: next },
        });
        const items = (change: (items: TranscriptItem[]) => TranscriptItem[]) => ({
          ...state,
          transcripts: {
            ...state.transcripts,
            [chat]: { ...state.transcripts[chat]!, items: change(state.transcripts[chat]!.items) },
          },
        });
        const started = (fields: object) => ({
          ...state,
          tasksByBot: {
            ...state.tasksByBot,
            marlow: state.tasksByBot.marlow!.map((task) =>
              task.key === chat ? { ...task, ...fields } : task,
            ),
          },
        });
        switch (kind) {
          case "no-routine":
            return put(routines.filter((each) => each.purpose !== "brief"));
          case "edited":
            return put(
              routines.map((each) =>
                each.purpose === "brief" ? { ...each, change: "later" } : each,
              ),
            );
          case "paused":
            // Paused on the Routines page, or on another device.
            return put(
              routines.map((each) =>
                each.purpose === "brief" ? { ...each, enabled: false, nextRunAt: null } : each,
              ),
            );
          case "no-guards":
            return { ...state, connection: { ...state.connection, routineGuards: false } };
          case "reattach":
            return {
              ...state,
              connection: {
                ...state.connection,
                target: state.connection.target + 1,
                hello: state.connection.hello + 1,
              },
            };
          case "another-engine":
            return { ...state, connection: { ...state.connection, gatewayId: "another" } };
          case "flag-off":
            // An engine from before: its brief routines can't name their chat.
            return { ...state, connection: { ...state.connection, briefRoutines: false } };
          case "own-bot-started":
            return started({
              startedBy: { botId: "marlow", fromKey: "agent:marlow:errands" },
              startedByBot: "marlow",
            });
          case "other-bot-started":
            // Only the fact that a bot started it: the started-from line is its own bot's.
            return started({ startedByBot: "otto" });
          case "brief-last":
            // Nothing after the newest brief: the card is the chat's last thing.
            return items((all) =>
              all.slice(0, all.findIndex((item) => item.messageId === "brief-monday") + 1),
            );
          case "away":
            return { ...state, connection: { ...state.connection, status: "connecting" as const } };
          case "message": {
            // A message after the newest brief: the person's, or a bot's reply; long to scroll past.
            const [role, n, long] = arg as ["user" | "assistant", number, boolean];
            const brief = state.transcripts[chat]!.items.find(
              (item) => item.messageId === "brief-monday",
            )!;
            const id = `after-${n}`;
            const text = long ? "Notes for later. ".repeat(400).trim() : "Thanks, noted.";
            const item: TranscriptItem = {
              id,
              role,
              timestamp: brief.timestamp! + n * 60_000,
              blocks: [{ kind: "text", text, messageId: id }],
              model: null,
              messageId: id,
            };
            return items((all) => [...all, item]);
          }
          case "drop-message":
            // A row that leaves the page: a waiting row replaced, say.
            return items((all) => all.filter((item) => item.id !== `after-${String(arg)}`));
          case "long":
            return {
              ...state,
              bots: state.bots.map((bot) =>
                bot.id === "marlow" ? { ...bot, name: String(arg) } : bot,
              ),
            };
        }
        return state;
      });
    },
    { kind, arg, chat: CHAT },
  );
}

async function open(
  page: Page,
  theme: Theme,
  size: { name: string; width: number; height: number },
  extra = "",
) {
  await page.setViewportSize({ width: size.width, height: size.height });
  await holdClock(page);
  await page.goto(`/?${SCENE}&theme=${theme}${extra}`);
  await page.locator(".app").waitFor();
  await page.evaluate(() => document.fonts.ready);
  await run(page, 400);
  await expect(page.getByTestId("brief").first()).toBeVisible();
}

const repeat = (page: Page) => page.getByTestId("repeat");
const card = (page: Page) => page.getByTestId("repeat-card");
const notice = (page: Page) => page.getByTestId("rail-notice");

/** Bring the area under the newest brief into view, its end at the bottom of the transcript. */
async function toRepeat(page: Page) {
  await repeat(page).evaluate((element) => element.scrollIntoView({ block: "end" }));
  await run(page, 300);
}

const sentOf = (page: Page, reads = false) =>
  page.evaluate(
    (reads) =>
      (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.sent.filter((each) =>
        (reads ? /BriefRoutine|removeRoutine|readBotRoutines/ : /BriefRoutine|removeRoutine/).test(
          each.type,
        ),
      ),
    reads,
  );
const writes = async (page: Page) => (await sentOf(page)).map((each) => each.type);

/** Where the newest brief's head and the transcript's scroll are, to the pixel. */
const place = (page: Page) =>
  page.evaluate(() => {
    const briefs = document.querySelectorAll('[data-testid="brief"]');
    const head = briefs[briefs.length - 1]!.getBoundingClientRect();
    const scroller = document.querySelector<HTMLElement>('[data-testid="transcript"]')!;
    return { head: Math.round(head.top), scrollTop: Math.round(scroller.scrollTop) };
  });

/** The transcript at its very end, as a person who scrolled down to the card's buttons has it. */
async function toEnd(page: Page) {
  await page.getByTestId("transcript").evaluate((element) => {
    element.scrollTop = element.scrollHeight;
    element.dispatchEvent(new Event("scroll"));
  });
  await run(page, 200);
}

/** A press from the keyboard where the control is, so nothing scrolls it into view first. */
async function pressInPlace(page: Page, name: string) {
  await card(page)
    .getByRole("button", { name, exact: true })
    .evaluate((button: HTMLElement) => button.focus({ preventScroll: true }));
  await page.keyboard.press("Enter");
}

/** Undo in the notice, pressed from the keyboard where it is. */
async function undo(page: Page) {
  await notice(page)
    .getByRole("button", { name: "Undo" })
    .evaluate((button: HTMLElement) => button.focus({ preventScroll: true }));
  await page.keyboard.press("Enter");
  await run(page, 400);
}

async function openCard(page: Page) {
  await page.getByRole("button", { name: "Repeat this brief" }).click();
  await run(page, 300);
  await expect(card(page)).toBeVisible();
}

/** Turn on, then its read, its write and any read after it answered. */
async function turnOn(page: Page) {
  await card(page).getByRole("button", { name: "Turn on" }).click();
  await run(page, 1_000);
}

/** Whether the room the card took is kept under the line. */
const kept = (page: Page) => page.evaluate(() => document.querySelector(".rrepeat-room") !== null);

/** What is past the right edge of `box`'s element, by class. */
const pastEdge = (page: Page, testId: string) =>
  page.getByTestId(testId).evaluate((element) => {
    const right = element.getBoundingClientRect().right;
    return [...element.querySelectorAll<HTMLElement>("*")]
      .filter((each) => each.getBoundingClientRect().right > right + 0.5)
      .map((each) => each.className || each.tagName);
  });

test.describe("Repeat this brief", () => {
  test("the offer opens the card filled from this brief, and Turn on reads first and writes once", async ({
    page,
  }) => {
    await open(page, "dark", SIZES[0]);
    await change(page, "no-routine");
    await expect(page.getByTestId("repeat-offer")).toHaveText(
      "Want this brief every weekday?Repeat this brief",
    );
    await openCard(page);
    // The brief's own bot, as plain text: no bot is chosen here.
    await expect(card(page).getByTestId("repeat-bot")).toHaveText("Marlow");
    await expect(card(page).getByRole("combobox", { name: "Bot" })).toHaveCount(0);
    await expect(card(page).getByText("This chat", { exact: true })).toBeVisible();
    await expect(card(page).getByRole("button", { name: "Monday" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(card(page).getByRole("button", { name: "Saturday" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    await expect(card(page).getByTestId("repeat-first")).toHaveText(
      "First brief tomorrow at 1:40 PM New York, from Marlow to this chat and your phone.",
    );
    await turnOn(page);
    expect((await sentOf(page, true)).map((each) => each.type)).toEqual([
      "readBotRoutines",
      "createBriefRoutine",
    ]);
    expect((await sentOf(page))[0]).toMatchObject({
      type: "createBriefRoutine",
      input: {
        botId: "marlow",
        name: "Marlow's brief",
        text: "Write my brief.",
        schedule: { kind: "cron", expr: "40 13 * * 1-5", tz: "America/New_York" },
        target: "other",
        deliver: { chat: true, phone: true },
        taskId: CHAT,
      },
    });
    await expect(page.getByTestId("repeat-on")).toHaveText(
      "Marlow sends this brief weekdays at 1:40 PM New York. Next: Tomorrow.",
    );
    // No Edit here: changes go through the Routines page.
    await expect(page.getByTestId("repeat-on").getByRole("button")).toHaveCount(0);
    await expect(notice(page)).toContainText("Repeats weekdays. Next brief tomorrow at 1:40 PM.");
    // Undo removes what was made, and the offer comes back.
    await notice(page).getByRole("button", { name: "Undo" }).click();
    await run(page, 400);
    expect(await writes(page)).toEqual(["createBriefRoutine", "removeRoutine"]);
    await expect(page.getByTestId("repeat-offer")).toBeVisible();
  });

  test("an Undo that doesn't go through says so, with its reason or that the brief still repeats", async ({
    page,
  }) => {
    for (const [mode, words] of [
      ["fail", "Couldn't undo: missing scope: operator.admin"],
      ["silent", "Couldn't undo. The brief still repeats."],
    ] as const) {
      await open(page, "dark", SIZES[0], `&delete=${mode}`);
      await change(page, "no-routine");
      await openCard(page);
      await turnOn(page);
      await undo(page);
      await run(page, 200);
      await expect(notice(page)).toHaveText(new RegExp(`^${words.replace(/[.]/g, "\\.")}`));
      await expect(page.getByTestId("repeat-on")).toBeVisible();
    }
  });

  test("a chat with a brief routine on shows its line, with nothing to press", async ({ page }) => {
    await open(page, "dark", SIZES[0]);
    await toRepeat(page);
    await expect(page.getByTestId("repeat-on")).toHaveText(
      "Marlow sends this brief weekdays at 7:30 AM New York. Next: Tomorrow.",
    );
    await expect(repeat(page).getByRole("button")).toHaveCount(0);
  });

  test("a chat with a brief routine paused is offered nothing, and nothing is drawn", async ({
    page,
  }) => {
    await open(page, "dark", SIZES[0]);
    await change(page, "paused");
    await toRepeat(page);
    await expect(repeat(page)).toBeHidden();
    await expect(repeat(page)).toBeEmpty();
  });

  test("a routine paused on the Routines page while the card is open takes the card away", async ({
    page,
  }) => {
    await open(page, "dark", SIZES[0]);
    await change(page, "no-routine");
    await openCard(page);
    // Made, then paused, elsewhere: the chat has a brief routine.
    await page.evaluate(() => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state) => ({
        ...state,
        routines: {
          ...state.routines,
          routines: [
            ...state.routines.routines,
            {
              ...state.routines.routines[0]!,
              id: "routine-brief-paused",
              name: "Marlow's brief",
              purpose: "brief",
              enabled: false,
              nextRunAt: null,
              sharedSessionKey: "agent:marlow:main",
              schedule: { kind: "cron", expr: "30 7 * * 1-5", tz: "America/New_York" },
            } as Routine,
          ],
        },
      }));
    });
    await run(page, 100);
    await expect(card(page)).toHaveCount(0);
    await expect(repeat(page)).toBeEmpty();
    expect(await writes(page)).toEqual([]);
  });

  test("an engine whose brief routines can't name their chat is offered no card", async ({
    page,
  }) => {
    await open(page, "dark", SIZES[0]);
    await change(page, "flag-off");
    await toRepeat(page);
    // The line of the routine that is on still shows, from the record.
    await expect(page.getByTestId("repeat-on")).toContainText("Marlow sends this brief weekdays");
    await change(page, "no-routine");
    await expect(page.getByTestId("repeat-offer")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Repeat this brief" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Phone notification" })).toHaveCount(0);
    expect(await sentOf(page, true)).toEqual([]);
  });

  for (const [kind, who] of [
    ["own-bot-started", "its own bot"],
    ["other-bot-started", "another bot"],
  ] as const)
    test(`a chat ${who} started is filled in as the bot's chat, and keeps its offer`, async ({
      page,
    }) => {
      await open(page, "dark", SIZES[0]);
      await change(page, "no-routine");
      await change(page, kind);
      await openCard(page);
      await expect(card(page).getByText("Marlow's chat", { exact: true })).toBeVisible();
      await expect(card(page).getByText("This chat", { exact: true })).toHaveCount(0);
      await expect(card(page).getByTestId("repeat-first")).toHaveText(
        "First brief tomorrow at 1:40 PM New York, from Marlow to Marlow's chat and your phone.",
      );
      await turnOn(page);
      const sent = await sentOf(page);
      expect(sent.map((each) => each.type)).toEqual(["createBriefRoutine"]);
      expect((sent[0] as { input: object }).input).not.toHaveProperty("taskId");
      await expect(page.getByTestId("repeat-offer")).toBeVisible();
      await expect(notice(page)).toContainText(
        "Repeats weekdays. Next brief tomorrow at 1:40 PM in Marlow's chat.",
      );
    });

  test("nothing leaves the card or the line at 390 px with the longest names", async ({ page }) => {
    const longest = "Marlow-the-Morning-Briefing-Bot-For-Everything";
    for (const started of [false, true]) {
      await open(page, "dark", SIZES[1]);
      await change(page, "no-routine");
      await change(page, "long", longest);
      if (started) await change(page, "own-bot-started");
      await openCard(page);
      for (const day of ["Saturday", "Sunday"])
        await card(page).getByRole("button", { name: day }).click();
      await card(page).getByLabel("Time zone").selectOption("America/Bahia_Banderas");
      if (started) await expect(card(page)).toContainText(`${longest}'s chat`);
      expect(await pastEdge(page, "repeat-card")).toEqual([]);
      await turnOn(page);
      expect(await pastEdge(page, "repeat")).toEqual([]);
    }
  });

  const creates = async (page: Page) =>
    (await sentOf(page)).filter((each) => each.type === "createBriefRoutine");
  const briefList = (page: Page) =>
    page.evaluate(() =>
      (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture
        .getState()
        .routines.routines.filter((each) => each.purpose === "brief"),
    );
  const unanswered = async (page: Page, mode: string, setup?: string) => {
    await open(page, "dark", SIZES[0], `&briefon=${mode}`);
    await change(page, "no-routine");
    if (setup) await change(page, setup);
    await openCard(page);
    await turnOn(page);
    await expect(card(page).getByTestId("repeat-first")).toContainText("Not confirmed.");
    expect(await writes(page)).toEqual(["createBriefRoutine"]);
    const id = (await creates(page))[0]!.commandId;
    expect(id).toBeTruthy();
    return id;
  };

  for (const mode of ["lost", "lost-twice"])
    test(`#3606: retrying Turn on after ${mode === "lost" ? "one lost request" : "two lost requests"} uses one id and the latest choices`, async ({
      page,
    }) => {
      const id = await unanswered(page, mode);
      if (mode === "lost-twice") {
        await turnOn(page);
        await expect(card(page).getByTestId("repeat-first")).toContainText("Not confirmed.");
        expect((await creates(page)).map((each) => each.commandId)).toEqual([id, id]);
      }
      await card(page).getByLabel("Time", { exact: true }).fill("07:30");
      await turnOn(page);
      await expect(notice(page).getByRole("button", { name: "Undo" })).toBeVisible();
      await expect(notice(page)).toContainText("Next brief tomorrow at 7:30 AM.");
      const sent = await creates(page);
      expect(sent.map((each) => each.commandId)).toEqual(mode === "lost" ? [id, id] : [id, id, id]);
      expect(await writes(page)).toHaveLength(sent.length);
      expect(await briefList(page)).toMatchObject([{ schedule: { expr: "30 7 * * 1-5" } }]);
    });

  for (const mode of ["omitted", "removed", "removed-twice"])
    test(`#3606: a confirmed create missing from the list is checked by id (${mode})`, async ({
      page,
    }) => {
      const id = await unanswered(page, mode);
      await run(page, 1_000);
      await turnOn(page);
      if (mode === "removed-twice") {
        await run(page, 400);
        await expect(card(page).getByTestId("repeat-first")).toContainText(
          "Couldn't turn it on: it was deleted.",
        );
        expect(await briefList(page)).toHaveLength(0);
      } else {
        await expect(notice(page)).toContainText("Repeats weekdays.");
        await expect(notice(page).getByRole("button", { name: "Undo" })).toBeVisible();
        expect(await briefList(page)).toMatchObject([
          { id: mode === "omitted" ? "routine-brief-1" : "routine-brief-2" },
        ]);
      }
      const sent = await creates(page);
      expect(sent.slice(0, 2).map((each) => each.commandId)).toEqual([id, id]);
      expect(sent).toHaveLength(mode === "omitted" ? 2 : 3);
      if (mode !== "omitted") {
        expect(sent[2]!.commandId).toBeTruthy();
        expect(sent[2]!.commandId).not.toBe(id);
      }
      expect(await writes(page)).toHaveLength(sent.length);
    });

  for (const [mode, started] of [
    ["edited", "person"],
    ["edited", "bot"],
    ["omitted-edit", "bot"],
    ["edited-before-read", "bot"],
  ] as const)
    test(`#3606: a confirmed create shows a later edit without Undo (${mode}, ${started} started the chat)`, async ({
      page,
    }) => {
      const setup = started === "bot" ? "own-bot-started" : undefined;
      if (mode === "edited-before-read") {
        await open(page, "dark", SIZES[0], `&briefon=${mode}`);
        await change(page, "no-routine");
        await change(page, "own-bot-started");
        await openCard(page);
      } else {
        await unanswered(page, mode, setup);
        await run(page, 1_000);
      }
      await turnOn(page);
      const place = started === "bot" ? " in Marlow's chat" : "";
      await expect(notice(page)).toHaveText(
        `Repeats every day. Next brief tomorrow at 7:30 AM${place}.`,
      );
      await expect(card(page)).toHaveCount(0);
      await expect(notice(page).getByRole("button", { name: "Undo" })).toHaveCount(0);
      expect(await briefList(page)).toMatchObject([{ id: "routine-brief-1", change: "later" }]);
      const sent = await creates(page);
      const id = sent[0]!.commandId;
      expect(sent.map((each) => each.commandId)).toEqual(mode === "omitted-edit" ? [id, id] : [id]);
      expect(await writes(page)).toHaveLength(sent.length);
    });

  for (const mode of ["plain", "once"])
    test(`#3606: Turn on leaves a routine changed to ${mode} alone and clears the retry`, async ({
      page,
    }) => {
      const id = await unanswered(page, mode);
      await run(page, 1_000);
      await turnOn(page);
      await expect(notice(page)).toHaveText("Couldn't turn it on: it changed meanwhile.");
      await expect(card(page)).toHaveCount(0);
      await expect(page.getByTestId("repeat-on")).toHaveCount(0);
      expect(await writes(page)).toEqual(["createBriefRoutine"]);
      if (mode === "once") {
        // A one-time brief still holds its chat until it is removed.
        await expect(repeat(page).getByRole("button", { name: "Repeat this brief" })).toHaveCount(
          0,
        );
        expect(await briefList(page)).toMatchObject([{ schedule: { kind: "at" } }]);
        await change(page, "no-routine");
      }
      await openCard(page);
      await turnOn(page);
      const sent = await creates(page);
      expect(sent).toHaveLength(2);
      expect(sent[1]!.commandId).toBeTruthy();
      expect(sent[1]!.commandId).not.toBe(id);
      await expect(notice(page).getByRole("button", { name: "Undo" })).toBeVisible();
    });

  test("#3606: retrying Turn on without receipt support recovers one routine without Undo", async ({
    page,
  }) => {
    const id = await unanswered(page, "unlisted", "no-guards");
    await run(page, 1_000);
    await turnOn(page);
    await expect(notice(page)).toContainText("Repeats weekdays.");
    await expect(notice(page).getByRole("button", { name: "Undo" })).toHaveCount(0);
    expect((await creates(page)).map((each) => each.commandId)).toEqual([id, id]);
    expect(await briefList(page)).toHaveLength(1);
  });

  for (const mode of ["unlisted", "omitted"])
    test(`#3606: reattaching to the same engine keeps the bot chat's pending create (${mode})`, async ({
      page,
    }) => {
      const id = await unanswered(page, mode, "own-bot-started");
      await run(page, 1_000);
      await change(page, "reattach");
      await card(page).getByRole("button", { name: "Phone notification" }).click();
      await turnOn(page);
      const sent = await creates(page);
      expect(sent.map((each) => each.commandId)).toEqual(mode === "omitted" ? [id, id] : [id]);
      expect(sent[0]!.input.taskId).toBeUndefined();
      const edit = (await sentOf(page)).at(-1);
      expect(edit).toMatchObject({
        type: "updateBriefRoutine",
        ifChange: "routine-brief-1",
        stamp: { target: sent[0]!.stamp.target + 1 },
      });
      expect(await briefList(page)).toMatchObject([
        { id: "routine-brief-1", deliver: { phone: false } },
      ]);
      await expect(notice(page).getByRole("button", { name: "Undo" })).toBeVisible();
    });

  for (const field of ["phone", "time"])
    test(`#3606: on an older engine a retry warns when the ${field} choice was not saved`, async ({
      page,
    }) => {
      const id = await unanswered(page, "unlisted", "no-guards");
      await run(page, 1_000);
      if (field === "phone")
        await card(page).getByRole("button", { name: "Phone notification" }).click();
      else await card(page).getByLabel("Time", { exact: true }).fill("07:30");
      await turnOn(page);
      expect((await creates(page)).map((each) => each.commandId)).toEqual([id, id]);
      expect(await writes(page)).toEqual(["createBriefRoutine", "createBriefRoutine"]);
      expect(await briefList(page)).toMatchObject([
        { schedule: { expr: "40 13 * * 1-5" }, deliver: { phone: true } },
      ]);
      await expect(notice(page)).toHaveAttribute("role", "alert");
      await expect(notice(page)).toHaveText(
        "Marlow's brief was already on, so your changes weren't saved. Make them in Routines.",
      );
      await expect(notice(page).getByRole("button", { name: "Undo" })).toHaveCount(0);
      await expect(page.getByTestId("repeat-on")).toContainText("1:40 PM");
    });

  test("#3606: retrying Turn on after a refusal starts a new create", async ({ page }) => {
    const id = await unanswered(page, "retry-refused");
    await turnOn(page);
    await expect(card(page).getByTestId("repeat-first")).toContainText(
      "Couldn't turn it on: Marlow isn't ready yet.",
    );
    expect((await creates(page)).map((each) => each.commandId)).toEqual([id, id]);
    await turnOn(page);
    await expect(notice(page)).toContainText("Repeats weekdays.");
    const sent = await creates(page);
    expect(sent).toHaveLength(3);
    expect(sent[2]!.commandId).toBeTruthy();
    expect(sent[2]!.commandId).not.toBe(id);
  });

  test("#3606: retrying Turn on after switching engines starts a new create", async ({ page }) => {
    const id = await unanswered(page, "lost");
    await change(page, "another-engine");
    await expect(card(page)).toBeVisible();
    await turnOn(page);
    await expect(notice(page)).toContainText("Repeats weekdays.");
    const sent = await creates(page);
    expect(sent).toHaveLength(2);
    expect(sent[1]!.stamp.gatewayId).toBe("another");
    expect(sent[1]!.commandId).toBeTruthy();
    expect(sent[1]!.commandId).not.toBe(id);
  });

  test("#3606: Turn on reports a change already in the read back without Undo", async ({
    page,
  }) => {
    await open(page, "dark", SIZES[0], "&briefon=changed");
    await change(page, "no-routine");
    await openCard(page);
    await turnOn(page);
    await expect(page.getByTestId("repeat-on")).toContainText("every day at 7:30 AM");
    await expect(notice(page)).toHaveText("Repeats every day. Next brief tomorrow at 7:30 AM.");
    await expect(notice(page).getByRole("button", { name: "Undo" })).toHaveCount(0);
    expect(await writes(page)).toEqual(["createBriefRoutine"]);
  });

  test("Not confirmed reads again, and the one that landed is shown by the record, never made twice", async ({
    page,
  }) => {
    await open(page, "dark", SIZES[0], "&briefon=unknown");
    await change(page, "no-routine");
    await openCard(page);
    await turnOn(page);
    await expect(card(page).getByTestId("repeat-first")).toHaveText(
      "Not confirmed. The engine didn't answer in time.",
    );
    await run(page, 1_000);
    await expect(card(page)).toHaveCount(0);
    await expect(page.getByTestId("repeat-on")).toContainText(
      "Marlow sends this brief weekdays at 1:40 PM New York.",
    );
    expect(await writes(page)).toEqual(["createBriefRoutine"]);
  });

  for (const started of ["person", "bot"])
    test(`#3606: a lost answer never claims a matching routine in a chat a ${started} started`, async ({
      page,
    }) => {
      await open(page, "dark", SIZES[0], "&briefon=other");
      await change(page, "no-routine");
      if (started === "bot") await change(page, "own-bot-started");
      await openCard(page);
      await turnOn(page);
      await expect(page.getByTestId("repeat-on")).toContainText(
        "Marlow sends this brief weekdays at 1:40 PM New York.",
      );
      await expect(card(page)).toHaveCount(0);
      await expect(notice(page)).toHaveCount(0);
      await expect(repeat(page).getByRole("button", { name: "Undo" })).toHaveCount(0);
      expect(await writes(page)).toEqual(["createBriefRoutine"]);
    });

  for (const edit of [false, true])
    for (const race of [false, true])
      test(`#3606: a change ${race ? "as Undo is pressed" : "before Undo"} protects the routine after ${edit ? "an edit" : "Turn on"}`, async ({
        page,
      }) => {
        await open(page, "dark", SIZES[0], edit ? "&briefon=unlisted" : "");
        await change(page, "no-routine");
        await openCard(page);
        await turnOn(page);
        if (edit) {
          await expect(card(page).getByTestId("repeat-first")).toContainText("Not confirmed.");
          await run(page, 1_000);
          await card(page).getByLabel("Time", { exact: true }).fill("07:30");
          await turnOn(page);
        }
        const button = notice(page).getByRole("button", { name: "Undo" });
        await expect(button).toBeVisible();
        if (race) await button.click();
        await change(page, "edited");
        await run(page, 400);
        await expect(button).toHaveCount(0);
        if (race)
          await expect(notice(page)).toHaveText("Couldn't undo: the routine has changed since.");
        else await expect(notice(page)).toHaveCount(0);
        await expect(page.getByTestId("repeat-on")).toContainText(edit ? "7:30 AM" : "1:40 PM");
      });

  test("#3606: after Not confirmed, Turn on with the same choices writes nothing and shows the one that landed", async ({
    page,
  }) => {
    await open(page, "dark", SIZES[0], "&briefon=unlisted");
    await change(page, "no-routine");
    await openCard(page);
    await turnOn(page);
    await expect(card(page).getByTestId("repeat-first")).toContainText("Not confirmed.");
    // It landed, not listed here yet.
    await run(page, 1_000);
    await expect(card(page)).toBeVisible();
    await turnOn(page);
    expect(await writes(page)).toEqual(["createBriefRoutine"]);
    await expect(card(page)).toHaveCount(0);
    await expect(page.getByTestId("repeat-on")).toContainText("weekdays at 1:40 PM New York.");
    await expect(notice(page)).toContainText("Repeats weekdays.");
    const create = (await sentOf(page))[0]!;
    expect(create).toHaveProperty("commandId", expect.any(String));
    const reads = await page.evaluate(() =>
      (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.sent.filter(
        (each) => each.type === "readRoutineCreate",
      ),
    );
    expect(reads.at(-1)).toMatchObject({ commandId: (create as { commandId: string }).commandId });
    await undo(page);
    expect((await sentOf(page))[1]).toMatchObject({
      type: "removeRoutine",
      ifChange: "routine-brief-1",
    });
  });

  test("#3606: after Not confirmed, Turn on with other choices saves them onto the one that landed, with Undo", async ({
    page,
  }) => {
    await open(page, "dark", SIZES[0], "&briefon=unlisted");
    await change(page, "no-routine");
    await openCard(page);
    await turnOn(page);
    await run(page, 1_000);
    await card(page).getByLabel("Time", { exact: true }).fill("07:30");
    await turnOn(page);
    const sent = await sentOf(page);
    expect(sent.map((each) => each.type)).toEqual(["createBriefRoutine", "updateBriefRoutine"]);
    expect(sent[1]).toMatchObject({ ifChange: "routine-brief-1" });
    const edit = (sent[1] as { edit: Record<string, unknown> }).edit;
    expect(Object.keys(edit)).toEqual(["schedule"]);
    expect(edit.schedule).toMatchObject({ kind: "cron", expr: "30 7 * * 1-5" });
    await expect(notice(page)).toContainText("Next brief tomorrow at 7:30 AM.");
    // Undo puts back what had landed.
    await notice(page).getByRole("button", { name: "Undo" }).click();
    await run(page, 400);
    const back = (await sentOf(page))[2] as { type: string; edit: Record<string, unknown> };
    expect(back).toMatchObject({ type: "updateBriefRoutine", ifChange: "edit-2" });
    expect(Object.keys(back.edit)).toEqual(["schedule"]);
    expect(back.edit.schedule).toMatchObject({ kind: "cron", expr: "40 13 * * 1-5" });
  });

  test("a refused Turn on keeps the card, and one made elsewhere meanwhile is shown", async ({
    page,
  }) => {
    for (const [refusal, words] of [
      ["refuse", "Couldn't turn it on: Marlow isn't ready yet."],
      ["archived", "Couldn't turn it on: That chat is archived."],
    ] as const) {
      await open(page, "dark", SIZES[0], `&briefon=${refusal}`);
      await change(page, "no-routine");
      await openCard(page);
      await turnOn(page);
      await expect(card(page).getByTestId("repeat-first")).toHaveText(words);
      await expect(card(page).getByRole("button", { name: "Monday" })).toHaveAttribute(
        "aria-pressed",
        "true",
      );
    }
    await open(page, "dark", SIZES[0], "&briefon=taken");
    await change(page, "no-routine");
    await openCard(page);
    await turnOn(page);
    await expect(card(page)).toHaveCount(0);
    await expect(page.getByTestId("repeat-on")).toContainText("Marlow sends this brief weekdays");
    await expect(repeat(page).getByRole("button")).toHaveCount(0);
    expect(await writes(page)).toEqual(["createBriefRoutine"]);
  });

  test("the machine away at Turn on keeps the card's choices and holds Turn on", async ({
    page,
  }) => {
    await open(page, "dark", SIZES[0]);
    await change(page, "no-routine");
    await openCard(page);
    await card(page).getByRole("button", { name: "Saturday" }).click();
    await change(page, "away");
    await run(page, 100);
    await expect(card(page).getByRole("button", { name: "Turn on" })).toBeDisabled();
    await expect(card(page).getByRole("button", { name: "Saturday" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(card(page)).not.toContainText("Can't reach");
  });

  test("closing the card moves nothing, and Escape closes it", async ({ page }) => {
    await open(page, "dark", SIZES[0]);
    await change(page, "no-routine");
    await openCard(page);
    await toEnd(page);
    const before = await place(page);
    await page.keyboard.press("Escape");
    await run(page, 300);
    await expect(card(page)).toHaveCount(0);
    expect(await place(page)).toEqual(before);
    await expect(page.getByRole("button", { name: "Repeat this brief" })).toBeFocused();
  });
});

// The card as the chat's last thing: the chat is held at its end, so the room the card took stays
// under the line until none of it is in view, the person sends a message, or the chat follows one.
test.describe("the room, with the card last", () => {
  for (const motion of ["no-preference", "reduce"] as const)
    for (const how of ["at the end", "just above it", "pressed twice", "Escape", "Undo"] as const)
      test(`Turn on ${how}, ${motion === "reduce" ? "reduced motion" : "full motion"}: one write, and nothing moves`, async ({
        page,
      }) => {
        await page.emulateMedia({ reducedMotion: motion });
        await open(page, "dark", SIZES[0]);
        await change(page, "no-routine");
        await change(page, "brief-last");
        await change(page, "brief-last");
        await change(page, "brief-last");
        await openCard(page);
        if (how !== "just above it") await toEnd(page);
        const before = await place(page);
        await pressInPlace(page, "Turn on");
        await run(page, 100);
        // Pressed again while its read is answered, or Escape then: still one write.
        if (how === "pressed twice") await pressInPlace(page, "Turn on");
        if (how === "Escape") await page.keyboard.press("Escape");
        await run(page, 800);
        await expect(page.getByTestId("repeat-on")).toBeVisible();
        await expect(card(page)).toHaveCount(0);
        expect(await place(page)).toEqual(before);
        expect(await writes(page)).toEqual(["createBriefRoutine"]);
        await expect(notice(page)).toContainText("Repeats weekdays.");
        if (how !== "Undo") return;
        // Undo right after: the offer is back where the line was, and still nothing moves.
        await undo(page);
        await expect(page.getByTestId("repeat-offer")).toBeVisible();
        expect(await place(page)).toEqual(before);
      });

  test("the room goes once the person scrolls up from it, moving nothing", async ({ page }) => {
    await open(page, "dark", SIZES[0]);
    await change(page, "no-routine");
    await change(page, "brief-last");
    await openCard(page);
    await toEnd(page);
    await turnOn(page);
    expect(await kept(page)).toBe(true);
    const [seen, released] = await page.getByTestId("transcript").evaluate((element) => {
      const head = () => {
        const briefs = document.querySelectorAll('[data-testid="brief"]');
        return Math.round(briefs[briefs.length - 1]!.getBoundingClientRect().top);
      };
      element.scrollTop -= 700;
      const before = head();
      element.dispatchEvent(new Event("scroll"));
      return [before, head()];
    });
    await run(page, 100);
    expect(await kept(page)).toBe(false);
    expect(released).toBe(seen);
    expect((await place(page)).head).toBe(seen);
  });

  test("the room goes when the person sends a message, or the chat follows one to its end", async ({
    page,
  }) => {
    for (const role of ["user", "assistant"] as const) {
      await open(page, "dark", SIZES[0]);
      await change(page, "no-routine");
      await change(page, "brief-last");
      await change(page, "brief-last");
      await openCard(page);
      await toEnd(page);
      await turnOn(page);
      expect(await kept(page)).toBe(true);
      await change(page, "message", [role, 1, false]);
      await run(page, 200);
      expect(await kept(page), role).toBe(false);
    }
  });

  test("a message the chat doesn't follow leaves the room as it is", async ({ page }) => {
    await open(page, "dark", SIZES[0]);
    await change(page, "no-routine");
    await change(page, "brief-last");
    await openCard(page);
    await toEnd(page);
    await turnOn(page);
    // A little up from the end, the room still in view: a bot's reply arrives below.
    await page.getByTestId("transcript").evaluate((element) => {
      element.scrollTop -= 60;
      element.dispatchEvent(new Event("scroll"));
    });
    await run(page, 100);
    const before = await place(page);
    await change(page, "message", ["assistant", 1, false]);
    await run(page, 200);
    expect(await kept(page)).toBe(true);
    expect(await place(page)).toEqual(before);
  });
});

// Messages after the card: they rise under the line, whether or not the view is at the chat's end,
// and what is left of the room goes to the chat's end, under the last message. The page keeps its
// height at the press, so nothing above the line moves.
test.describe("the room, with messages after the card", () => {
  /** The brief's head, the line, the next message, and the scroll range, as drawn now. */
  const drawn = (page: Page) =>
    page.evaluate(() => {
      const scroller = document.querySelector<HTMLElement>('[data-testid="transcript"]')!;
      const box = document.querySelector<HTMLElement>('[data-testid="repeat"]')!;
      const briefs = document.querySelectorAll('[data-testid="brief"]');
      let row: Element | null = box;
      while (row && row.parentElement !== scroller.firstElementChild) row = row.parentElement;
      const next = row!.nextElementSibling!;
      // Where what takes the card's place ends, drawn without the room it holds.
      const held = box.style.minHeight;
      box.style.minHeight = "";
      const filled = box.getBoundingClientRect().bottom;
      box.style.minHeight = held;
      return {
        head: Math.round(briefs[briefs.length - 1]!.getBoundingClientRect().top),
        box: Math.round(box.getBoundingClientRect().top),
        boxBottom: Math.round(box.getBoundingClientRect().bottom),
        filled: Math.round(filled),
        next: Math.round(next.getBoundingClientRect().top),
        end: scroller.scrollHeight - scroller.clientHeight,
        scrollTop: Math.round(scroller.scrollTop),
      };
    });
  /** Every rise to its end at once, so what is checked is where it ends, never how far it ran. */
  const risen = (page: Page) =>
    page.evaluate(() => {
      for (const each of document.getAnimations())
        if (each.effect?.getComputedTiming().endTime !== Infinity) each.finish();
    });

  for (const motion of ["no-preference", "reduce"] as const)
    for (const [view, many] of [
      ["at the end", false],
      ["at the end", true],
      ["not at the end", false],
      ["not at the end", true],
    ] as const)
      for (const undoing of view === "at the end" && !many ? [false, true] : [false])
        test(`Turn on ${view}, ${many ? "many messages" : "the chat's exchange"} after: they rise under the line and nothing above moves, ${motion === "reduce" ? "reduced motion" : "full motion"}${undoing ? ", Undo right after" : ""}`, async ({
          page,
        }) => {
          await page.emulateMedia({ reducedMotion: motion });
          await open(page, "dark", SIZES[0]);
          await change(page, "no-routine");
          if (many)
            for (let n = 1; n <= 6; n++) await change(page, "message", ["user", n, n === 6]);
          await run(page, 300);
          await toRepeat(page);
          await openCard(page);
          if (view === "at the end") await toEnd(page);
          const was = await drawn(page);
          await pressInPlace(page, "Turn on");
          await run(page, 1_000);
          await expect(page.getByTestId("repeat-on")).toBeVisible();
          await risen(page);
          const now = await drawn(page);
          // Nothing above moves; the line takes the card's top; the page keeps its height.
          expect(now.head).toBe(was.head);
          expect(now.box).toBe(was.box);
          expect(now.scrollTop).toBe(was.scrollTop);
          // The room left at the chat's end: kept while any of it can be in view, the scroll range
          // as it was; already out of view below many messages, it has gone at once.
          if (view === "not at the end" && many) {
            expect(await kept(page)).toBe(false);
            expect(now.end).toBeLessThan(was.end);
          } else {
            expect(await kept(page)).toBe(true);
            expect(now.end).toBe(was.end);
          }
          // The next message sits right under the line and its notice, as it sat under the card.
          expect(now.next - now.filled).toBe(was.next - was.boxBottom);
          expect(await writes(page)).toEqual(["createBriefRoutine"]);
          if (!undoing) return;
          await undo(page);
          await expect(page.getByTestId("repeat-offer")).toBeVisible();
          await risen(page);
          const back = await drawn(page);
          expect(back.head).toBe(was.head);
          expect(back.next - back.filled).toBe(was.next - was.boxBottom);
        });

  test("the room left at the chat's end goes once out of view, and nothing moves", async ({
    page,
  }) => {
    await open(page, "dark", SIZES[0]);
    await change(page, "no-routine");
    await run(page, 300);
    await toRepeat(page);
    await openCard(page);
    await toEnd(page);
    await pressInPlace(page, "Turn on");
    await run(page, 1_000);
    await risen(page);
    expect(await kept(page)).toBe(true);
    const before = await drawn(page);
    await page.getByTestId("transcript").evaluate((element) => {
      element.scrollTop -= 600;
      element.dispatchEvent(new Event("scroll"));
    });
    await run(page, 100);
    expect(await kept(page)).toBe(false);
    const after = await drawn(page);
    expect(after.head - before.head).toBe(600);
    expect(after.next - after.filled).toBe(before.next - before.filled);
  });
});

// The mark that holds the chat's end while the room is kept: it leaves the chat's floor to the chat,
// never holds more room under the last row than the card left, and lets go by the rows on the page.
test.describe("the chat's end while the room is kept", () => {
  /**
   * The room the mark holds under the chat's last drawn row: from the content's end down to the
   * mark, none once the mark is gone. The chat's own floor is the chat's, as with no room kept.
   */
  const blank = (page: Page) =>
    page.evaluate(() => {
      const scroller = document.querySelector<HTMLElement>('[data-testid="transcript"]')!;
      const mark = scroller.querySelector(":scope > .rrepeat-room");
      if (!mark) return 0;
      const end = scroller.firstElementChild!.getBoundingClientRect().bottom;
      return Math.max(0, Math.round(mark.getBoundingClientRect().bottom - end));
    });
  const floor = (page: Page) =>
    page.evaluate(
      () => document.querySelector<HTMLElement>(".transcript-floor")?.style.top ?? null,
    );
  const up = (page: Page, by: number) =>
    page.getByTestId("transcript").evaluate((element, by) => {
      element.scrollTop -= by;
      element.dispatchEvent(new Event("scroll"));
    }, by);

  test("the floor moves as it does with no room kept", async ({ page }) => {
    const steps = async (room: boolean) => {
      await open(page, "dark", SIZES[0]);
      await change(page, "no-routine");
      await change(page, "brief-last");
      if (room) {
        await openCard(page);
        await toEnd(page);
        await pressInPlace(page, "Turn on");
        await run(page, 1_000);
        expect(await kept(page)).toBe(true);
      } else await toEnd(page);
      // At the end the floor is where the end was put; more than the near-end distance up from it,
      // it goes back to the top, the room still in view.
      const atEnd = await floor(page);
      await up(page, 150);
      await run(page, 100);
      return [atEnd !== "0px", await floor(page)] as const;
    };
    expect(await steps(false)).toEqual([true, "0px"]);
    expect(await steps(true)).toEqual([true, "0px"]);
  });

  for (const after of [false, true])
    for (const how of ["the pane widening", "a fold above closing"] as const)
      test(`the room never grows when the chat above gets shorter: ${how}, ${after ? "messages after the card" : "the card last"}`, async ({
        page,
      }) => {
        await open(
          page,
          "dark",
          how === "the pane widening" ? { name: "narrow", width: 760, height: 1100 } : SIZES[0],
        );
        await change(page, "no-routine");
        if (!after) await change(page, "brief-last");
        if (how === "a fold above closing") {
          // A row's sources open above, to close once the room is kept.
          await page
            .getByRole("article", { name: "Monday brief" })
            .getByTestId("brief-row")
            .nth(1)
            .click();
          await run(page, 300);
        }
        await openCard(page);
        await toEnd(page);
        await pressInPlace(page, "Turn on");
        await run(page, 1_000);
        await page.evaluate(() => {
          for (const each of document.getAnimations())
            if (each.effect?.getComputedTiming().endTime !== Infinity) each.finish();
        });
        const pressed = await blank(page);
        expect(pressed).toBeGreaterThan(0);
        if (how === "the pane widening") await page.setViewportSize({ width: 1440, height: 1100 });
        else
          await page
            .getByRole("article", { name: "Monday brief" })
            .getByTestId("brief-row")
            .nth(1)
            .click();
        await run(page, 300);
        // Read once the chat has seen its new size, as the mark does: never taller than at the press.
        await expect.poll(() => blank(page)).toBeLessThanOrEqual(pressed);
        await page.screenshot();
        expect(await blank(page)).toBeLessThanOrEqual(pressed);
      });

  test("a row that leaves the page doesn't hold the room: it goes once out of view", async ({
    page,
  }) => {
    await open(page, "dark", SIZES[0]);
    await change(page, "no-routine");
    await change(page, "message", ["user", 1, false]);
    await run(page, 300);
    await toRepeat(page);
    await openCard(page);
    await toEnd(page);
    await pressInPlace(page, "Turn on");
    await run(page, 1_000);
    expect(await kept(page)).toBe(true);
    await change(page, "drop-message", 1);
    await run(page, 200);
    // Every rise to its end at once, so the check reads where they end, never how far they ran.
    await page.evaluate(() => {
      for (const each of document.getAnimations())
        if (each.effect?.getComputedTiming().endTime !== Infinity) each.finish();
    });
    await up(page, 700);
    await run(page, 100);
    expect(await kept(page)).toBe(false);
  });
});
