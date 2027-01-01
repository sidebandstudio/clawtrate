// A bot team's open chat (#4322), where every bot on the team reads what is said: each answer whole
// under its bot's name, who works, the lead's closing answer, "@", what a bot asks the person, a bot
// that can't answer, a late answer, Stop, an empty chat, and the way there from a chat through the
// lead. Pip leads Otto and Marlow; the chat is the engine client's fold of its events
// (`open-chat-helpers.ts`). Wide and at phone width, dark and light.
import { test, type Page } from "@playwright/test";
import type { BridgeCommand, ClawtrateState } from "../packages/core/src/index.ts";
import type { StoredEvent, Task } from "../packages/engine/src/wire/frames.ts";
import { applyEvents, fromSnapshot } from "../packages/engine-client/src/fold/record.ts";
import { transcriptOf } from "../packages/engine-client/src/fold/transcript.ts";
import {
  contextFor,
  expect,
  NOW,
  picture,
  pictureOnly,
  settle,
  showList,
  SIZES,
} from "./fixture.ts";
import type { Fixture } from "./link-chips-helpers.ts";
import {
  openTeamChat,
  PLAY_BOTS,
  showScene,
  TASK,
  TEAM,
  taskIdOf,
  TeamPlay,
  type ShowOptions,
} from "./open-chat-helpers.ts";
import { SCENES, SIX, sixClosing, sixWorking, type SceneName } from "./open-chat-scenes.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.name === "phone")!;
const HERE = { bots: SIX, team: SIX.map(({ id }) => id) };
/** Back through the places opened, by the system's own keys (F-625). */
const BACK = process.platform === "darwin" ? "Meta+[" : "Alt+ArrowLeft";

const open = (page: Page, name: SceneName, options?: ShowOptions) =>
  openTeamChat(page, SCENES[name]().scene(), options);
const then = (page: Page, name: SceneName, options?: ShowOptions) =>
  showScene(page, SCENES[name]().scene(), options);

const chat = (page: Page) => page.getByTestId("transcript");
const said = (page: Page, bot: string) => chat(page).getByRole("article", { name: bot });
const band = (page: Page) => page.getByTestId("team-band");
const box = (page: Page) => page.getByTestId("composer-input");
const heard = (page: Page) => page.getByTestId("announcer");
const sent = (page: Page, type: BridgeCommand["type"]) =>
  page.evaluate(
    (type) =>
      (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.sent.filter(
        (each) => each.type === type,
      ),
    type,
  );
const reads = (page: Page) =>
  page.evaluate(
    () => (window as unknown as { teamReads: { count: Record<string, number> } }).teamReads.count,
  );
/** From now on, everything the chat's live region is given to say. */
const listen = (page: Page) =>
  page.evaluate(() => {
    const host = window as unknown as { spoken: string[]; listening?: MutationObserver };
    const region = document.querySelector('[data-testid="announcer"]')!;
    host.listening?.disconnect();
    host.spoken = [];
    host.listening = new MutationObserver(() => host.spoken.push(region.textContent!.trim()));
    host.listening.observe(region, { childList: true, characterData: true, subtree: true });
  });
const spoken = (page: Page) =>
  page.evaluate(() => (window as unknown as { spoken: string[] }).spoken);
/** The bot also has a task that has nothing to do with the chat, which waits for the person. */
const waitsElsewhere = (page: Page, botId: string) =>
  page.evaluate((botId) => {
    const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
    clawtrateFixture.setState((state) => {
      const [like, ...rest] = state.tasksByBot[botId]!;
      const own = { ...like!, key: `agent:${botId}:own`, title: "Its own", status: "waiting" };
      const tasks = [own as typeof like & object, like!, ...rest];
      return { ...state, tasksByBot: { ...state.tasksByBot, [botId]: tasks } };
    });
  }, botId);
/** An answer waits for a yes to post it in Slack, in a task of the bot's that is done itself. */
const slackWaits = (page: Page, botId: string) =>
  page.evaluate((botId) => {
    const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
    clawtrateFixture.setState((state) => {
      const [like, ...rest] = state.tasksByBot[botId]!;
      const own: typeof like & object = {
        ...{ ...like!, key: `agent:${botId}:slack`, title: "From Slack", status: "done" },
        serviceWaits: [{ seq: 1, stands: "post", service: "slack", place: "#desk", at: 1 }],
      };
      return { ...state, tasksByBot: { ...state.tasksByBot, [botId]: [own, like!, ...rest] } };
    });
  }, botId);
/** A bot in no team, its name longer than a row of a phone has room for. */
const OUTSIDE = { id: "juniper", name: "Juniper the Neighborhood Research Helper" };
/** "@" lists every other bot by its id, as the engine's client answers it. */
const listsBots = (page: Page) =>
  page.evaluate(() => {
    type Asked = { type: string; trigger?: string; query?: string };
    const { clawtrateFixture } = window as unknown as {
      clawtrateFixture: Fixture & { invoke(command: Asked): Promise<unknown> };
    };
    const original = clawtrateFixture.invoke.bind(clawtrateFixture);
    clawtrateFixture.invoke = async (command) => {
      if (command.type !== "readComposerMenu" || command.trigger !== "@") return original(command);
      const typed = (command.query ?? "").toLowerCase();
      return clawtrateFixture
        .getState()
        .bots.filter(({ id, name }) => id !== "pip" && name.toLowerCase().includes(typed))
        .map(({ id, name }) => ({
          ...{ kind: "bot", name, description: null, insert: `@${name}`, botId: id },
        }));
    };
  });
/** The team with these bots from now on, the first of them its lead. */
const teamNow = (page: Page, botIds: string[], chatKey: string | null = null) =>
  page.evaluate(
    ({ botIds, chatKey }) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state) => ({
        ...state,
        botTeams: state.botTeams!.map((team) => ({
          ...{ ...team, leadBotId: botIds[0]!, chatKey, revision: team.revision + 1 },
          members: botIds.map((botId) => ({ botId, role: "" })),
        })),
      }));
    },
    { botIds, chatKey },
  );
/** The bot is deleted: it leaves the app with its tasks, and its team keeps the name it had. */
const deleted = (page: Page, botId: string, name: string) =>
  page.evaluate(
    ({ botId, name }) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state) => ({
        ...state,
        bots: state.bots.filter((bot) => bot.id !== botId),
        tasksByBot: { ...state.tasksByBot, [botId]: [] },
        botTeams: state.botTeams!.map((team) => ({
          ...team,
          members: team.members.map((each) =>
            each.botId === botId ? { ...each, removed: name } : each,
          ),
        })),
      }));
    },
    { botId, name },
  );
/** The engine's connection or team, changed as the client would set it. */
const change = (page: Page, what: "other-route" | "older") =>
  page.evaluate((what) => {
    const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
    clawtrateFixture.setState((state: ClawtrateState) =>
      what === "older"
        ? { ...state, connection: { ...state.connection, botTeamOpen: false } }
        : {
            ...state,
            botTeams: state.botTeams!.map((team) => ({
              ...team,
              route: "open" as const,
              chatKey: null,
            })),
          },
    );
  }, what);

/**
 * The task Pip's request opened for a bot: the run of that request, with its `answer`, then a later
 * run of the person's, so the end of the task is not the answer.
 */
function theirTask(botId: string, request: string, answer: string, nth = 1) {
  const taskId = taskIdOf(botId, nth);
  const at = NOW.getTime() - 30 * 60_000;
  const task: Task = {
    ...{ id: taskId, botId, title: "Asked in Real estate", status: "idle", waitingFor: null },
    ...{ agentSessionId: null, agentSubscription: null, titleSource: "person", pinned: false },
    ...{ unread: false, archivedAt: null, isMain: false, model: null, effort: null, fast: null },
    ...{ fastUnavailable: false, createdAt: at, updatedAt: at, lastSequence: 0 },
    startedBy: { botId: "pip", taskId: TASK, depth: 1 },
  };
  const run = (turnId: string, ordinal: number, text: string, reply: string, from = {}) =>
    [
      [
        "message.sent",
        { messageId: `${turnId}:in`, role: "person", text, ordinal, startsTurn: turnId, ...from },
      ],
      ["turn.began", { turnId, canSteer: false }],
      [
        "bot.message",
        { messageId: `${turnId}:out`, turnId, text: reply, status: "whole", ordinal: ordinal + 1 },
      ],
      ["turn.ended", { turnId, status: "finished" }],
    ] as const;
  const events = [
    ...run(`${taskId}:turn`, 1, request, answer, { fromBot: "pip" }),
    ...run(`${taskId}:later`, 3, "Thanks.", "Glad it helped."),
  ].map(([kind, payload], n): StoredEvent => ({
    ...{ sequence: n + 1, eventId: `${taskId}:${n}`, commandId: `${taskId}:${n}`, taskId, kind },
    ...{ occurredAt: at + n * 1000, payload },
  }));
  const empty = fromSnapshot({
    ...{ t: "task.snapshot", taskId, sequence: 0, task },
    ...{ messages: [], turns: [], items: [], requests: [], earlier: false },
  });
  return transcriptOf(taskId, applyEvents(empty, events), NOW.getTime(), undefined, PLAY_BOTS, {});
}

for (const size of [WIDE, PHONE]) {
  test.describe(`an earlier team chat ${size.name} dark`, () => {
    test.use(contextFor(size, "dark"));

    test("#6796: a named team's chat has the same heading and sidebar label", async ({ page }) => {
      await open(page, "closing");
      const heading = page.getByTestId("team-heading");
      await expect(heading.locator(".title-pill-name")).toHaveText(TEAM);
      await expect(heading).toHaveAccessibleName(`${TEAM}, Pip leads. Who can see this?`);
      await showList(page);
      const row = page.locator(`[data-testid="task"][data-key="${TASK}"]`);
      await expect(row).toHaveAccessibleName(TEAM);
      await expect(row.locator(".task-title")).toHaveText(TEAM);
      await pictureOnly(page).toHaveScreenshot(`bot-team-name-dark-${size.name}.png`);
    });

    test("#6796: after a rename the old name opens and writes to the other team only", async ({
      page,
    }) => {
      await open(page, "closing");
      const renamed = "Tours";
      const other = "agent:pip:second";
      const heading = page.getByTestId("team-heading");
      const sheet = page.getByTestId("who-can-see");
      const check = async (name: string, teamName = name) => {
        await expect(heading.locator(".title-pill-name")).toHaveText(name);
        await expect(heading).toHaveAccessibleName(`${name}, Pip leads. Who can see this?`);
        await expect(chat(page).locator("h1")).toHaveText(name);
        await heading.click();
        await expect(sheet.getByRole("list")).toHaveAccessibleName(`Bots in ${teamName}`);
        await expect(sheet.getByText(`Bots in ${teamName}`, { exact: true })).toBeVisible();
        await sheet.getByRole("button", { name: "Done" }).click();
      };
      await expect(heading.locator(".title-pill-name")).toHaveText(TEAM);
      /** As the engine records it: the chat's title, and the team's name when that changed. */
      const record = (title: string, name?: string) =>
        page.evaluate(
          ({ key, title, name }) => {
            const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
            clawtrateFixture.setState((state) => ({
              ...state,
              botTeams: state.botTeams!.map((team) =>
                name && team.chatKey === key
                  ? { ...team, name, revision: team.revision + 1 }
                  : team,
              ),
              tasksByBot: {
                ...state.tasksByBot,
                pip: state.tasksByBot.pip!.map((task) =>
                  task.key === key ? { ...task, title } : task,
                ),
              },
            }));
          },
          { key: TASK, title, name },
        );
      await record(renamed, renamed);
      await check(renamed);
      await page.evaluate(
        ({ key, other, name, empty }) => {
          const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
          clawtrateFixture.setState((state) => {
            const team = state.botTeams![0]!;
            const second = { ...team, id: "second", name, chatKey: other, revision: 1 };
            const tasks = state.tasksByBot.pip!;
            const first = tasks.find((task) => task.key === key)!;
            const next = {
              ...first,
              key: other,
              title: name,
              teamChat: { ...first.teamChat!, teamId: second.id },
            };
            return {
              ...state,
              botTeams: [second, team],
              tasksByBot: { ...state.tasksByBot, pip: [next, ...tasks] },
              transcripts: { ...state.transcripts, [other]: { ...empty, sessionKey: other } },
            };
          });
        },
        { key: TASK, other, name: TEAM, empty: SCENES.empty().scene().transcript },
      );
      await showList(page);
      const row = (name: string) =>
        page.getByTestId("task").and(page.getByRole("button", { name, exact: true }));
      for (const [name, key] of [
        [TEAM, other],
        [renamed, TASK],
      ] as const) {
        await expect(row(name)).toHaveAttribute("data-key", key);
        await expect(row(name).locator(".task-title")).toHaveText(name);
      }
      await pictureOnly(page).toHaveScreenshot(`bot-team-renamed-dark-${size.name}.png`);
      await row(TEAM).click();
      await check(TEAM);
      await box(page).fill("Check the price.");
      await box(page).press("Enter");
      await expect.poll(() => sent(page, "sendMessage")).toMatchObject([{ key: other }]);
      await showList(page);
      await row(renamed).click();
      await check(renamed);
      await box(page).fill("Check the tour time.");
      await box(page).press("Enter");
      await expect
        .poll(() => sent(page, "sendMessage"))
        .toMatchObject([
          { key: other, text: "Check the price." },
          { key: TASK, text: "Check the tour time." },
        ]);
      // A name the person typed is the chat's, and the sheet still says which team it is.
      const typed = "Friday tours";
      await record(typed);
      await check(typed, renamed);
      await showList(page);
      await expect(row(typed)).toHaveAttribute("data-key", TASK);
      await pictureOnly(page).toHaveScreenshot(`bot-team-typed-dark-${size.name}.png`);
      await row(typed).click({ button: "right" });
      await page.getByRole("menuitem", { name: /^Delete/ }).click();
      await expect(page.getByRole("dialog", { name: `Delete “${typed}”?` })).toBeVisible();
      await page.getByRole("button", { name: "Cancel" }).last().click();
    });

    test("#6676: after a swap the shortcut and sidebar keep each chat's history and draft separate", async ({
      page,
    }) => {
      await open(page, "closing", {
        bots: [...PLAY_BOTS, { id: "reed", name: "Reed" }],
        team: ["pip", "otto", "marlow"],
      });
      const earlier = "Check the price again.";
      const current = "Ask about a second tour.";
      await box(page).fill(earlier);
      await page.evaluate(
        ({ key, empty }) => {
          const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
          clawtrateFixture.setState((state) => {
            const old = state.tasksByBot.pip!.find((task) => task.key === key)!;
            const chatKey = "agent:pip:current";
            const botIds = ["pip", "reed", "marlow"];
            const team = state.botTeams![0]!;
            const now = {
              ...old,
              key: chatKey,
              teamChat: { ...old.teamChat!, botIds },
            };
            return {
              ...state,
              botTeams: [
                {
                  ...team,
                  chatKey,
                  revision: team.revision + 1,
                  members: botIds.map((botId) => ({ botId, role: "" })),
                },
              ],
              tasksByBot: { ...state.tasksByBot, pip: [now, ...state.tasksByBot.pip!] },
              transcripts: { ...state.transcripts, [chatKey]: { ...empty, sessionKey: chatKey } },
            };
          });
        },
        { key: TASK, empty: SCENES.empty().scene().transcript },
      );
      const notice = page.getByTestId("team-switched");
      const prompt = page.getByTestId("team-receives");
      const go = notice.getByRole("button", { name: "Open current chat" });
      await expect(notice).toContainText(
        "This chat still has Pip, Otto and Marlow. The team now has Pip, Reed and Marlow.",
      );
      await expect(prompt).toContainText("Otto and Marlow may still see them.");
      await expect(box(page)).toHaveValue(earlier);
      await go.click();
      await expect(page.getByTestId("team-first")).toBeVisible();
      await expect(box(page)).toHaveValue("");
      await expect(prompt).toHaveCount(0);
      await expect(chat(page)).not.toContainText("14 Willow Lane");
      await box(page).fill(current);
      await showList(page);
      const row = (name: string) =>
        page.getByTestId("task").and(page.getByRole("button", { name, exact: true }));
      const oldName = `${TEAM} · Pip, Otto and Marlow`;
      const newName = `${TEAM} · Pip, Reed and Marlow`;
      const heading = page.getByTestId("team-heading");
      for (const name of [oldName, newName]) {
        await expect(row(name).locator(".task-title")).toHaveText(name);
      }
      await pictureOnly(page).toHaveScreenshot(`bot-team-names-dark-${size.name}.png`);
      await row(oldName).click();
      await expect(heading.locator(".title-pill-name")).toHaveText(oldName);
      await expect(heading).toHaveAccessibleName(`${oldName}, Pip leads. Who can see this?`);
      await expect(chat(page)).toContainText("Is 14 Willow Lane worth a tour?");
      await expect(box(page)).toHaveValue(earlier);
      await expect(prompt).toBeInViewport();
      await go.scrollIntoViewIfNeeded();
      await expect(go).toBeInViewport();
      await pictureOnly(page).toHaveScreenshot(`bot-team-earlier-dark-${size.name}.png`);
      await go.click();
      await expect(heading.locator(".title-pill-name")).toHaveText(newName);
      await expect(heading).toHaveAccessibleName(`${newName}, Pip leads. Who can see this?`);
      await expect(box(page)).toHaveValue(current);
      await expect(prompt).toHaveCount(0);
      // A draft can also be all an earlier chat has.
      await teamNow(page, ["pip", "otto", "marlow"], TASK);
      await expect(notice).toContainText("This chat still has Pip, Reed and Marlow.");
      await expect(box(page)).toHaveValue(current);
      await go.click();
      await expect(box(page)).toHaveValue(earlier);
      await expect(prompt).toHaveCount(0);
      expect(await sent(page, "sendMessage")).toEqual([]);
      await page.keyboard.press("ControlOrMeta+K");
      const palette = page.getByTestId("search-palette");
      await palette.getByRole("combobox", { name: "Search" }).fill(TEAM);
      for (const name of [oldName, newName]) {
        await expect(palette.getByRole("option").filter({ hasText: name })).toBeVisible();
      }
    });

    test("#6677: a populated Team chat still names the helpers who may see the draft after a switch to Through the lead", async ({
      page,
    }) => {
      await open(page, "closing");
      await box(page).fill("Ask about Saturday.");
      await page.evaluate(() => {
        const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
        clawtrateFixture.setState((state) => ({
          ...state,
          botTeams: state.botTeams!.map((team) => ({
            ...team,
            revision: team.revision + 1,
            route: "lead" as const,
            chatKey: null,
          })),
        }));
      });
      const notice = page.getByTestId("team-switched");
      await expect(notice).toContainText("Any bot in this chat may still see messages here.");
      await expect(page.getByTestId("team-receives")).toContainText(
        "Otto and Marlow may still see them.",
      );
      await expect(box(page)).toHaveValue("Ask about Saturday.");
      const go = notice.getByRole("button", { name: "Open current chat" });
      await go.scrollIntoViewIfNeeded();
      await pictureOnly(page).toHaveScreenshot(`bot-team-shares-dark-${size.name}.png`);
      await go.click();
      await expect
        .poll(() => sent(page, "openBotTeamChat"))
        .toMatchObject([{ teamId: "team-homes" }]);
      expect(await sent(page, "sendMessage")).toEqual([]);
    });
  });
}

for (const [size, theme] of [
  [WIDE, "dark"],
  [WIDE, "light"],
  [PHONE, "dark"],
  [PHONE, "light"],
] as const) {
  const shot = (page: Page, name: string) =>
    picture(page, `bot-team-open-chat-${name}-${theme}-${size.name}.png`);

  test.describe(`a team's open chat ${size.name} ${theme}`, () => {
    test.use(contextFor(size, theme));

    test("#4322: one line says who works, and opens to where each bot stands", async ({ page }) => {
      await open(page, "working", { theme });
      await expect(chat(page)).toContainText("Pip asked Otto and Marlow");
      await expect(band(page)).toContainText("Otto and Marlow are working");
      await shot(page, "working");
      await then(page, "oneAnswered");
      await expect(said(page, "Marlow")).toContainText("Friday is taken all day.");
      await expect(band(page)).toContainText("Otto is working. Marlow has answered");
      await band(page).getByRole("button").click();
      await expect(band(page).getByRole("listitem")).toHaveText([
        /^Pip\s*Lead\s*Waiting for Otto$/,
        /^Otto\s*Working$/,
        /^Marlow\s*Answered 5:39 PM$/,
      ]);
      await shot(page, "who-works");
    });

    test("#4322: the lead's closing answer is in a box that names who else answered, each a way to that answer", async ({
      page,
    }) => {
      await open(page, "closing", { theme });
      const closing = said(page, "Pip");
      await expect(closing).toHaveCount(1);
      await expect(closing).toHaveAttribute("data-closing", "");
      await expect(closing).toContainText("Also answered");
      await expect(band(page)).toHaveCount(0);
      await shot(page, "closing");
      await closing.getByRole("button", { name: "Go to Marlow's answer" }).click();
      await expect(said(page, "Marlow").getByRole("heading").first()).toBeFocused();
      await expect(said(page, "Marlow")).toBeInViewport();
    });

    if (theme === "dark")
      test("#6681: an opened request says who asked it and whom it asked, above the asker's words", async ({
        page,
      }) => {
        await open(page, "closing", { theme });
        const asked = page.getByTestId("team-asked");
        await asked.locator("summary").press("Enter");
        const requests = asked.getByRole("listitem");
        await expect(requests).toHaveCount(2);
        for (const [i, bot, words] of [
          [0, "Otto", "Is $620,000 a fair price for 14 Willow Lane?"],
          [1, "Marlow", "When can 14 Willow Lane be toured this week?"],
        ] as const) {
          await expect(requests.nth(i).locator(".exchange-meta > b")).toHaveText("Pip");
          await expect(requests.nth(i).getByText(`asked ${bot}`, { exact: true })).toBeVisible();
          await expect(requests.nth(i)).toContainText(words);
        }
        await page.mouse.move(0, 0);
        await settle(page);
        await pictureOnly(page).toHaveScreenshot(`bot-team-request-dark-${size.name}.png`);
        await expect(said(page, "Otto")).toContainText("$608,000 to $624,000 is a fair range.");
        await expect(said(page, "Marlow")).toContainText("Friday is taken all day.");
      });

    if (theme === "dark")
      test("#6683: two short answers of one bot each open their own task, and the way back is to this chat and its draft", async ({
        page,
      }) => {
        const BLUE = { nth: 1, ask: "How many blue labels are left?", answer: "42 blue labels." };
        const GREEN = {
          nth: 2,
          ask: "How many green labels are left?",
          answer: "61 green labels.",
        };
        const DRAFT = "Order more of the blue ones.";
        const play = new TeamPlay(PLAY_BOTS)
          .you("How many labels are left?")
          .wait(20)
          .asks({ otto: BLUE.ask })
          .asks({ otto: GREEN.ask })
          .ends()
          .wait(30)
          .answers("otto", GREEN.answer)
          .ends();
        const theirs = Object.fromEntries(
          [BLUE, GREEN].map(({ nth, ask, answer }) => [
            taskIdOf("otto", nth),
            theirTask("otto", ask, answer, nth),
          ]),
        );
        await openTeamChat(page, { ...play.scene(), theirs }, { theme });
        const rows = said(page, "Otto");
        const wayFrom = (row: number) =>
          rows.nth(row).getByRole("button", { name: "Open in Otto", exact: true });
        await expect(rows).toHaveCount(1);
        await box(page).fill(DRAFT);
        // The other answer comes with the keyboard on this one's link, which keeps it.
        await wayFrom(0).focus();
        play.wait(30).answers("otto", BLUE.answer, { nth: BLUE.nth });
        play.wait(10).says("There are enough for this week.");
        await showScene(page, { ...play.scene(), theirs }, { theme });
        await expect(rows).toHaveCount(2);
        await expect(wayFrom(0)).toBeFocused();
        await expect(box(page)).toHaveValue(DRAFT);
        await box(page).focus();
        await page.mouse.move(0, 0);
        await settle(page);
        await pictureOnly(page).toHaveScreenshot(`bot-team-short-answers-dark-${size.name}.png`);

        // The second request was answered first.
        for (const [by, back] of [
          ["click", "ControlOrMeta+BracketLeft"],
          ["Enter", BACK],
          ["Enter", "the card"],
        ] as const)
          for (const [row, mine, other] of [
            [0, GREEN, BLUE],
            [1, BLUE, GREEN],
          ] as const) {
            await expect(rows.nth(row)).toContainText(mine.answer);
            if (by === "click") await wayFrom(row).click();
            else await wayFrom(row).press("Enter");
            const arrival = page.getByTestId("received-card");
            await expect(arrival).toContainText(mine.ask);
            await expect(chat(page)).toContainText(mine.answer);
            await expect(chat(page)).not.toContainText(other.answer);
            await expect(box(page)).toHaveValue("");
            if (back === "the card") {
              await arrival.locator("summary").click();
              await arrival
                .getByRole("button", { name: "Open this message in Pip's task" })
                .click();
            } else await page.keyboard.press(back);
            await expect(rows).toHaveCount(2);
            await expect(box(page)).toHaveValue(DRAFT);
            // On the link of that very answer, not the other's with the same words.
            await expect(wayFrom(row)).toBeFocused();
            await expect(wayFrom(row)).toBeInViewport({ ratio: 1 });
          }

        // Once a task is gone its answer stays, with no way there; the other's still has one.
        await page.evaluate(
          (gone) => {
            const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
            clawtrateFixture.setState((state) => ({
              ...state,
              tasksByBot: {
                ...state.tasksByBot,
                otto: state.tasksByBot.otto!.filter((task) => task.key !== gone),
              },
            }));
          },
          taskIdOf("otto", BLUE.nth),
        );
        await expect(wayFrom(1)).toHaveCount(0);
        await expect(rows.nth(1)).toContainText(BLUE.answer);
        await expect(wayFrom(0)).toHaveCount(1);

        // The lead's closing answer still leads to the answer in this chat.
        const jump = said(page, "Pip").getByRole("button", { name: "Go to Otto's answer" });
        await jump.last().press("Enter");
        await expect(rows.getByRole("heading").and(page.locator(":focus"))).toHaveCount(1);
        await expect(box(page)).toHaveValue(DRAFT);
      });

    test("#4322: a message that names a bot goes to that bot alone, and the box says so first", async ({
      page,
    }) => {
      await open(page, "closing", { theme });
      await box(page).focus();
      await page.keyboard.type("How many bathrooms does it have? @");
      await expect(page.getByTestId("composer-menu-row")).toHaveText([
        /^@Pip\s*Leads, and answers when nobody is named/,
        /^@Otto\s*Only Otto answers/,
        /^@Marlow\s*Only Marlow answers/,
      ]);
      await shot(page, "at");
      await page.keyboard.type("ot");
      await page.keyboard.press("Enter");
      await expect(page.getByTestId("hand-to")).toHaveText(
        "Only Otto answers. Any bot on the team may see messages here.",
      );
      await expect(page.getByTestId("send")).toHaveAccessibleName("Send to Otto");
      await expect(box(page)).toHaveValue("How many bathrooms does it have? ");
      await shot(page, "named");
      await page.keyboard.press("Enter");
      await expect
        .poll(() => sent(page, "sendMessage"))
        .toMatchObject([{ key: TASK, text: "How many bathrooms does it have?", handTo: "otto" }]);
      await then(page, "namedAnswered");
      await expect(chat(page)).toContainText(/@Otto\s*How many bathrooms does No\. 21 have\?/);
      await expect(said(page, "Otto").last()).toContainText("One, on the first floor.");
      // Nobody else took part: no second box.
      await expect(chat(page).locator("[data-closing]")).toHaveCount(1);
      await shot(page, "named-answered");
    });

    test("#4322: what two bots ask is answered in the chat, each in its own task", async ({
      page,
    }) => {
      await open(page, "needs", { theme });
      await expect(band(page)).toContainText("Otto and Marlow need you");
      await expect(said(page, "Otto").getByTestId("approval-card")).toBeVisible();
      await expect(said(page, "Marlow")).toContainText("Which day suits you for the tour?");
      await shot(page, "needs");
      await said(page, "Otto").locator('[data-decision="allow-once"]').click();
      await expect
        .poll(() => sent(page, "resolveApproval"))
        .toMatchObject([{ key: taskIdOf("otto"), decision: "allow-once" }]);
      await then(page, "oneSettled");
      await expect(said(page, "Otto")).toContainText("Allowed once");
      await expect(band(page)).toContainText("Marlow needs you. Otto is working");
      await shot(page, "one-settled");
      await said(page, "Marlow").getByRole("button", { name: "Saturday at 10:00 AM" }).click();
      await expect
        .poll(() => sent(page, "answerQuestion"))
        .toMatchObject([{ key: taskIdOf("marlow") }]);
    });

    test("#4322: a bot whose plan is used up says so, the lead goes on, and a late answer names its request", async ({
      page,
    }) => {
      await open(page, "usedUp", { theme });
      await expect(said(page, "Marlow")).toContainText("Claude Code is used up until 7:20 PM.");
      await expect(band(page)).toContainText("Otto is working. Marlow couldn't answer");
      await shot(page, "used-up");
      await then(page, "withoutOne");
      await expect(said(page, "Pip")).toContainText("Marlow didn't answer.");
      await then(page, "late");
      await expect(said(page, "Marlow").last()).toContainText("Late, to what Pip asked at 5:00 PM");
      // Only the last closing answer has the box.
      await expect(chat(page).locator("[data-closing]")).toHaveCount(1);
      await expect(chat(page).locator("[data-closing]")).toContainText("Now there's a time");
      await shot(page, "late");
    });

    test("#4322: Stop all names the bots it asked and reports their confirmed stops", async ({
      page,
    }) => {
      await open(page, "beforeStop", { theme });
      const stop = page.getByTestId("stop");
      await expect(stop).toHaveText("Stop all");
      await expect(stop).toHaveAccessibleName("Stop everyone in Real estate");
      await expect(page.getByTestId("send")).toBeHidden();
      await stop.click();
      await expect
        .poll(() => sent(page, "stopBotTeam"))
        .toEqual([{ type: "stopBotTeam", key: TASK }]);
      await expect(box(page)).toBeFocused();
      await then(page, "stopped");
      await expect(page.getByTestId("team-stopped").getByRole("listitem")).toHaveText([
        "PipStopped after 30s",
        "OttoStopped while waiting",
        "MarlowHad answered at 5:38 PM",
      ]);
      await expect(page.getByTestId("approval-card")).toHaveCount(0);
      await expect(stop).toHaveCount(0);
      await expect(heard(page)).toContainText("Pip stopped. Otto stopped.");
      // Its own line says it: the lead's run has none beside it.
      await expect(chat(page).getByText("Completed actions are not undone.")).toHaveCount(1);
      await shot(page, "stopped");
    });

    test("#4322: a bot stopped in its own task is said to be stopped, in its place", async ({
      page,
    }) => {
      await open(page, "named", { theme });
      await expect(band(page)).toContainText("Otto is working");
      await then(page, "stoppedThere");
      const words = "Otto's run for this message was stopped before it replied.";
      await expect(said(page, "Otto").last()).toContainText(words);
      await expect(heard(page)).toHaveText(words);
      await expect(band(page)).toHaveCount(0);
      await shot(page, "stopped-there");
    });

    if (theme === "dark")
      test("#6682: a deleted helper keeps its name, marked removed, on the request it was stopped in, and Undo brings the plain name back", async ({
        page,
      }) => {
        await open(page, "stoppedThere", { theme });
        await deleted(page, "otto", "Otto");
        await expect(chat(page)).toContainText("Pip asked Otto (removed) and Marlow");
        const ended = said(page, "Otto (removed)").last();
        const stopped = "run for this message was stopped before it replied.";
        await expect(ended).toContainText(`Otto (removed)'s ${stopped}`);
        await expect(chat(page)).not.toContainText("A removed bot");
        await expect(ended).toBeInViewport();
        await page.mouse.move(0, 0);
        await settle(page);
        await pictureOnly(page).toHaveScreenshot(`bot-team-removed-dark-${size.name}.png`);
        // As Undo puts it back: named as before, and still stopped.
        await then(page, "stoppedThere");
        await expect(chat(page)).toContainText("Pip asked Otto and Marlow");
        await expect(said(page, "Otto").last()).toContainText(`Otto's ${stopped}`);
        await expect(chat(page)).not.toContainText("(removed)");
      });

    test("#4322: a reader above has the way to the end while bots work, clear of the line that says who does", async ({
      page,
    }) => {
      const play = SCENES.long().wait(300).you("And how old is its roof?");
      play.asks({ otto: "When was the roof last done?", marlow: "Who can look at it?" }).ends();
      await openTeamChat(page, play.scene(), { theme });
      await expect(band(page)).toContainText("Otto and Marlow are working");
      await chat(page).evaluate((element) => (element.scrollTop = 0));
      const pill = page.getByTestId("jump-latest");
      await expect(pill).toHaveText("Jump to latest");
      const line = band(page).locator(".team-roll");
      const clear = async () => {
        const [above, below] = [(await pill.boundingBox())!, (await line.boundingBox())!];
        return below.y - (above.y + above.height);
      };
      await expect.poll(clear).toBeGreaterThanOrEqual(0);
      // A click on the line while it still moves in would scroll the chat to reach it.
      await line.evaluate((element) =>
        Promise.all(element.getAnimations().map((each) => each.finished)),
      );
      await line.getByRole("button").click();
      await expect(line.getByRole("listitem")).toHaveCount(3);
      await expect.poll(clear).toBeGreaterThanOrEqual(0);
      await page.keyboard.press("Escape");
      await pill.click();
      await expect(pill).toHaveCount(0);
      await expect(chat(page).getByText("And how old is its roof?")).toBeInViewport();
    });

    test('#6678 #6679: "@" says which bots are outside the team, and the box and Send name the one chosen', async ({
      page,
    }) => {
      const bots = [...PLAY_BOTS, OUTSIDE];
      await open(page, "closing", { theme, route: "lead", bots, team: ["pip", "otto", "marlow"] });
      await listsBots(page);
      const composer = page.getByTestId("composer");
      const row = (name: string) => page.locator(`.composer-menu-row[data-name="${name}"]`);
      const goesTo = async (name: string) => {
        await expect(box(page)).toHaveAccessibleName(`Message ${name}`);
        await expect(page.getByTestId("send")).toHaveAccessibleName(`Send to ${name}`);
      };
      await goesTo("Pip");
      await box(page).focus();
      await page.keyboard.type("@");
      await expect(row("Otto")).toHaveText(/^@Otto\s*Bot$/);
      await expect(row(OUTSIDE.name)).toHaveText(/^@Juniper .* Helper\s*Not in this team$/);
      // Neither the name nor the mark is cut, or runs into the other.
      const [name, mark] = [".composer-menu-name", ".composer-menu-tag"].map((each) =>
        row(OUTSIDE.name).locator(each),
      );
      for (const part of [name!, mark!])
        expect(await part.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
      const [left, right] = [(await name!.boundingBox())!, (await mark!.boundingBox())!];
      expect(left.x + left.width).toBeLessThanOrEqual(right.x);
      await picture(composer, `bot-team-outside-at-${theme}-${size.name}.png`);
      await page.keyboard.type("juniper the");
      await expect(page.getByTestId("composer-menu-row")).toHaveCount(1);
      await page.keyboard.press("Enter");
      await expect(page.getByTestId("hand-to")).toContainText(
        `${OUTSIDE.name} isn't in this team. Only this message goes to ${OUTSIDE.name}.`,
      );
      await goesTo(OUTSIDE.name);
      await picture(composer, `bot-team-outside-chosen-${theme}-${size.name}.png`);
      await page.getByRole("button", { name: "Send to Pip instead" }).last().click();
      await goesTo("Pip");
    });

    test("#4322: an empty Team chat says who answers, and a chat through the lead leads there", async ({
      page,
    }) => {
      await open(page, "empty", { theme });
      await expect(chat(page)).toContainText("Decide whether a listing is worth a tour");
      await expect(page.getByTestId("team-first")).toHaveText(
        "Pip answers, or the bot you name with @. Any bot on the team may see messages here.",
      );
      await shot(page, "empty");
      await then(page, "closing", { route: "lead" });
      await expect(page.getByTestId("team-switched")).toHaveCount(0);
      await change(page, "other-route");
      await expect(page.getByTestId("team-switched")).toContainText(
        "In this chat, your messages still go to Pip by default. Start a message with @ to send just that message to another bot. Any bot on the team may see messages in the Team chat. It starts empty.",
      );
      await shot(page, "switched");
      await page.getByRole("button", { name: "Open Team chat" }).click();
      await expect
        .poll(() => sent(page, "openBotTeamChat"))
        .toMatchObject([{ teamId: "team-homes" }]);
    });

    if (theme === "dark")
      test("#6763: each folded reply opens its own bot's answer at its own run, though the answers came back in the other order", async ({
        page,
      }) => {
        const ASKED = {
          otto: "Is $620,000 a fair price for 14 Willow Lane? Compare it with homes sold nearby.",
          marlow: "When can 14 Willow Lane be toured this week?",
        };
        const PRICES = "$608,000 to $624,000 is a fair range.";
        const TIMES = "Thursday at 5:30 PM or Saturday at 10:00 AM.";
        const DRAFT = "Can we see it after work?";
        const scene = SCENES.closing().scene();
        const theirs = Object.fromEntries(
          (["otto", "marlow"] as const).map((botId) => {
            const entry = scene.entries.find((each) => each.botId === botId)!;
            if (entry.kind !== "answer") throw new Error(`${botId} has no answer`);
            return [taskIdOf(botId), theirTask(botId, ASKED[botId], entry.text)];
          }),
        );
        await openTeamChat(page, { ...scene, theirs }, { theme, route: "lead" });
        await change(page, "other-route");
        await expect(page.getByTestId("team-switched")).toBeVisible();
        const lines = page.getByTestId("messaged-card");
        const summaries = lines.locator(":scope > summary");
        const received = page.getByTestId("received-card");
        // Asked Otto, then Marlow; Marlow answered first.
        const asked = [/^Messaged Otto: .* Replied\.$/, /^Messaged Marlow: .* Replied\.$/];
        for (const [at, name] of asked.entries())
          await expect(summaries.nth(at)).toHaveAccessibleName(name);
        await expect(received.locator(".peer-line-who")).toHaveText(["Marlow", "Otto"]);
        await box(page).fill(DRAFT);

        for (const by of ["click", "Enter"] as const)
          for (const [at, botId, name, answer, others] of [
            [0, "otto", "Otto", PRICES, TIMES],
            [1, "marlow", "Marlow", TIMES, PRICES],
          ] as const) {
            const line = lines.nth(at);
            const open = page.getByRole("button", { name: `Open this message in ${name}'s task` });
            await expect(line).not.toHaveAttribute("open", "");
            await expect(open).toHaveCount(1);
            if (by === "click") await open.click();
            else {
              await summaries.nth(at).focus();
              await page.keyboard.press("Tab");
              await expect(open).toBeFocused();
              await page.keyboard.press("Enter");
            }
            // That bot's task, at the run of this request, with its answer and not the other's.
            await expect(received).toHaveCount(1);
            await expect(received).toHaveAttribute("data-run-id", `${taskIdOf(botId)}:turn`);
            await expect(received).toHaveAttribute("open", "");
            await expect(received).toContainText(ASKED[botId]);
            await expect(received.locator(":scope > summary")).toBeFocused();
            const replies = chat(page).locator('.msg[data-role="assistant"]');
            await expect(replies).toHaveCount(2);
            await expect(replies.first()).toContainText(answer);
            await expect(chat(page)).not.toContainText(others);
            await expect(box(page)).toHaveValue("");

            if (by === "click")
              await received
                .getByRole("button", { name: "Open this message in Pip's task" })
                .click();
            else await page.keyboard.press("ControlOrMeta+BracketLeft");
            await expect(box(page)).toHaveValue(DRAFT);
            await expect(line).toHaveAttribute("open", "");
            await expect(open).toHaveCount(1);
            await expect(open).toBeFocused();
            await summaries.nth(at).press("Space");
          }
      });

    test("#4322: six bots with long names are named whole, at work and in the closing answer", async ({
      page,
    }) => {
      const whole = async () => {
        const cut = await page
          .locator(".team-said bdi, .team-band bdi, .team-list bdi")
          .evaluateAll((all) =>
            all.filter((each) => each.scrollWidth > each.clientWidth + 1 && each.clientWidth > 0),
          );
        expect(cut).toEqual([]);
        expect(
          await chat(page).evaluate((element) => element.scrollWidth - element.clientWidth),
        ).toBe(0);
      };
      await openTeamChat(page, sixWorking().scene(), { theme, ...HERE });
      await expect(band(page)).toContainText(
        "Cleo Reads Every Contract Twice needs you. Otto of Nearby Home Prices and 2 more are working. Marlow, Tours and Calendars has answered",
      );
      await shot(page, "six-working");
      await band(page).getByRole("button").click();
      await expect(band(page).getByRole("listitem")).toHaveCount(6);
      await whole();
      await shot(page, "six-who-works");
      await showScene(page, sixClosing().scene(), HERE);
      await expect(chat(page).locator("[data-closing]")).toContainText(
        "Basil, Inspections and Repairs didn't answer.",
      );
      await whole();
      await shot(page, "six-closing");
    });

    test("#4322: an answer keeps its picture and its file, read from its bot's own task", async ({
      page,
    }) => {
      await open(page, "files", { theme });
      await chat(page).evaluate((element) => (element.scrollTop = 0));
      await expect(said(page, "Otto").getByRole("img")).toBeVisible();
      await expect(said(page, "Otto")).toContainText("nearby-sales.csv");
      await shot(page, "files");
      const keys = await page.evaluate(() =>
        (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.sent.flatMap((each) =>
          each.type === "readChatPicture" ? [each.key] : [],
        ),
      );
      expect(new Set(keys)).toEqual(new Set([taskIdOf("otto")]));
    });
  });
}

test.describe("a team's open chat", () => {
  test.use(contextFor(WIDE));

  test("#4322: by keyboard the line opens and closes, and a bot in it is the way to its answer", async ({
    page,
  }) => {
    await open(page, "oneAnswered");
    const line = band(page).getByRole("button").last();
    await line.focus();
    await page.keyboard.press("Enter");
    await expect(line).toHaveAttribute("aria-expanded", "true");
    await page.keyboard.press("Escape");
    await expect(line).toHaveAttribute("aria-expanded", "false");
    await expect(line).toBeFocused();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Shift+Tab");
    await expect(
      band(page)
        .getByRole("button", { name: /Marlow/ })
        .first(),
    ).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(said(page, "Marlow").getByRole("heading").first()).toBeFocused();
    await expect(line).toHaveAttribute("aria-expanded", "false");
  });

  test("#4322: a screen reader hears what changed, once, and never the whole team again", async ({
    page,
  }) => {
    await open(page, "justSent");
    await expect(band(page)).toBeVisible();
    await then(page, "working");
    await expect(heard(page)).toContainText("Pip asked Otto and Marlow.");
    await then(page, "oneAnswered");
    await expect(heard(page)).toContainText("Marlow has answered. Otto is still working.");
    await then(page, "closing");
    await expect(heard(page)).toContainText("Pip has answered, after");
  });

  test("#4322: an answer that comes while the reader is above keeps their place, and a press goes to it", async ({
    page,
  }) => {
    await openTeamChat(page, SCENES.long().scene());
    await chat(page).evaluate((element) => (element.scrollTop = 0));
    const first = chat(page).getByText("Is 14 Willow Lane worth a tour?");
    await expect(first).toBeInViewport();
    const before = (await first.boundingBox())!.y;
    const more = SCENES.long()
      .wait(300)
      .you("And how old is its roof?")
      .wait(5)
      .asks({ otto: "When was the roof last done?" })
      .ends()
      .wait(30)
      .answers("otto", "In 2009, by the listing of that year.", { actions: 3 })
      .wait(5)
      .says("It's from 2009. Ask for the invoice.");
    await showScene(page, more.scene());
    const pill = page.getByTestId("jump-latest");
    await expect(pill).toHaveText("Pip has answered");
    expect((await first.boundingBox())!.y).toBe(before);
    await pill.click();
    await expect(said(page, "Pip").last()).toBeInViewport();
    await expect(said(page, "Pip").last().getByRole("heading").first()).toBeFocused();
  });

  test("#4322: over a wallpaper every bot's words stand on a surface of their own", async ({
    page,
  }) => {
    await open(page, "closing", { wallpaper: true });
    await expect(page.locator(".chat-landscape canvas")).toBeVisible();
    const see = (of: string) =>
      chat(page)
        .locator(of)
        .evaluateAll((all) => all.map((each) => getComputedStyle(each).backgroundColor));
    const clear = "rgba(0, 0, 0, 0)";
    // Otto's and Marlow's, the box of Pip's, and what Pip asked.
    const surfaces = [
      ...(await see(".team-body:not(:has(> .team-closing))")),
      ...(await see(".team-closing")),
      ...(await see(".team-asked > summary")),
    ];
    expect(surfaces).toHaveLength(4);
    expect(surfaces).not.toContain(clear);
    // One surface each, not one within another.
    expect(new Set(await see(".team-body .bubble"))).toEqual(new Set([clear]));
    await then(page, "needs");
    expect(await see(".team-body:has(.card)")).toEqual([clear, clear]);
    expect(await see(".team-body:has(.card) > .team-meta")).not.toContain(clear);
  });

  test("#4322: what the lead asked stands before the words it said after", async ({ page }) => {
    await open(page, "long");
    const rows = await chat(page)
      .locator(".team-asked, .team-said")
      .evaluateAll((all) => all.map((each) => each.textContent));
    const asked = rows.findIndex(
      (row) => row?.includes("Pip asked Otto") && !row.includes("Marlow"),
    );
    expect(rows[asked + 1]).toContain("Otto is listing them.");
  });

  test("#8012: Find opens the matching team answer and shows the words beyond Show all", async ({
    page,
  }) => {
    await open(page, "long");
    const answer = said(page, "Otto").last();
    await expect(answer.getByRole("button", { name: "Show all of Otto's answer" })).toBeVisible();
    await box(page).fill("Keep this draft");
    await box(page).press("ControlOrMeta+f");
    const field = page.getByRole("textbox", { name: "Find in conversation" });
    await field.fill("closest match");
    await expect(
      answer.getByRole("button", { name: "Show less of Otto's answer" }),
    ).toHaveAttribute("aria-expanded", "true");
    await expect(answer.getByText("No. 21 is the closest match.")).toBeInViewport();
    await expect(field).toBeFocused();
    await answer.getByRole("button", { name: "Show less of Otto's answer" }).click();
    await settle(page);
    // Find goes on looking as the chat changes. It doesn't open again what was folded since.
    await expect(answer.getByRole("button", { name: "Show all of Otto's answer" })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    await field.press("Escape");
    await expect(box(page)).toHaveValue("Keep this draft");
  });

  test("#8012: Search opens the matching team answer and shows the words beyond Show all", async ({
    page,
  }) => {
    await open(page, "long");
    const answer = said(page, "Otto").last();
    await expect(answer.getByRole("button", { name: "Show all of Otto's answer" })).toBeVisible();
    await box(page).fill("Keep this draft");
    await page.keyboard.press("ControlOrMeta+K");
    const palette = page.getByTestId("search-palette");
    await palette.getByRole("combobox", { name: "Search" }).fill("closest match");
    await palette
      .getByTestId("search-group-messages")
      .getByRole("option")
      .filter({ hasText: "closest match" })
      .click();
    await expect(palette).toHaveCount(0);
    await expect(answer).toHaveAttribute("data-found", "ring");
    await expect(
      answer.getByRole("button", { name: "Show less of Otto's answer" }),
    ).toHaveAttribute("aria-expanded", "true");
    await expect(answer.getByText("No. 21 is the closest match.")).toBeInViewport();
    await expect(box(page)).toHaveValue("Keep this draft");
  });

  test("#4322: a long answer shows its start, and all of it on a press, which keeps the reader's place", async ({
    page,
  }) => {
    await open(page, "long");
    const all = chat(page).getByRole("button", { name: "Show all of Otto's answer" });
    await expect(all).toHaveAttribute("aria-expanded", "false");
    const name = said(page, "Otto").last().locator(".team-meta");
    const before = (await name.boundingBox())!.y;
    await all.press("Enter");
    const less = chat(page).getByRole("button", { name: "Show less of Otto's answer" });
    await expect(less).toBeFocused();
    expect((await name.boundingBox())!.y).toBe(before);
    await chat(page).evaluate((element) => (element.scrollTop = element.scrollHeight));
    await expect(chat(page).getByText("No. 21 is the closest match.")).toBeInViewport();
    await less.press("Enter");
    await expect(all).toBeFocused();
    await expect(all).toBeInViewport({ ratio: 1 });
  });

  test("#4322: what the lead asked opens in place at the chat's end, its line clear of the heading", async ({
    page,
  }) => {
    await open(page, "closing");
    const line = page.getByTestId("team-asked").locator("summary");
    await line.click();
    await expect(page.getByTestId("team-asked")).toHaveAttribute("open", "");
    await expect(
      chat(page).getByText("When can 14 Willow Lane be toured this week?"),
    ).toBeVisible();
    const heading = (await page.getByTestId("team-heading").boundingBox())!;
    await expect
      .poll(async () => (await line.boundingBox())!.y)
      .toBeGreaterThanOrEqual(heading.y + heading.height);
  });

  test("#4322: a bot that wasn't given what was said is told of in the engine's words", async ({
    page,
  }) => {
    await open(page, "notGiven");
    await expect(chat(page)).toContainText(
      "Otto wasn't given what was said here: it joined the team after this chat began.",
    );
  });

  test("#6678: an earlier Team chat marks the lead and the helper that left the team, and still says what each does there", async ({
    page,
  }) => {
    await open(page, "closing");
    await teamNow(page, ["marlow", "ada"]);
    await box(page).focus();
    await page.keyboard.type("@");
    await expect(page.getByTestId("composer-menu-row")).toHaveText([
      /^@Pip\s*Not in this team\. Still leads here, and answers when nobody is named/,
      /^@Otto\s*Not in this team\. Only Otto answers/,
      /^@Marlow\s*Only Marlow answers/,
    ]);
  });

  test('#4322: with a skill chosen, "@" is the list of every chat, and the message goes to the lead', async ({
    page,
  }) => {
    await open(page, "closing");
    await box(page).focus();
    await page.keyboard.type("/weather");
    await expect(page.getByTestId("composer-menu-row")).toHaveCount(1);
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("token-chip")).toHaveCount(1);
    await page.keyboard.type("on the day of the tour @ot");
    const rows = page.getByTestId("composer-menu-row");
    await expect(rows.first()).toContainText("@Otto");
    await expect(page.getByTestId("composer-menu")).not.toContainText("Only Otto answers");
    await page.keyboard.press("Enter");
    await expect(box(page)).toHaveValue(/on the day of the tour @Otto/);
    await expect(page.getByTestId("send")).toHaveAccessibleName("Send to Pip");
  });

  test("#4322: an approval answered by keyboard leaves focus on its bot's name, there and once it is settled", async ({
    page,
  }) => {
    await open(page, "needs");
    const name = said(page, "Otto").getByRole("heading").first();
    const allow = said(page, "Otto").locator('[data-decision="allow-once"]');
    await expect(allow).toBeEnabled();
    await allow.focus();
    await page.keyboard.press("Enter");
    await expect(said(page, "Otto").locator("[data-decision]")).toHaveCount(0);
    await expect(name).toBeFocused();
    await then(page, "oneSettled");
    await expect(said(page, "Otto")).toContainText("Allowed once");
    await expect(name).toBeFocused();
  });

  test("#4322: a team's bot that waits in another task is announced, and one that waits here is told of once", async ({
    page,
  }) => {
    await open(page, "working");
    await expect(band(page)).toBeVisible();
    await listen(page);
    await then(page, "needs");
    await expect.poll(() => spoken(page)).toEqual(["Otto needs you. Marlow needs you."]);
    await then(page, "working");
    await listen(page);
    await waitsElsewhere(page, "otto");
    await expect.poll(() => spoken(page)).toEqual(["Otto needs you"]);
  });

  test("#4322: a card from Slack in another task of a team's bot is announced and in Needs you, beside what the chat asks", async ({
    page,
  }) => {
    const slack = page.getByTestId("rail-need").filter({ hasText: "#desk" });
    await open(page, "working");
    await expect(band(page)).toBeVisible();
    await listen(page);
    await then(page, "needs");
    await expect.poll(() => spoken(page)).toEqual(["Otto needs you. Marlow needs you."]);
    // All they wait for was asked from this chat: nothing more is said.
    await expect(slack).toHaveCount(0);
    await listen(page);
    await slackWaits(page, "otto");
    await expect.poll(() => spoken(page)).toEqual(["Otto needs you"]);
    await expect(slack).toHaveCount(1);
    await expect(said(page, "Otto").getByTestId("approval-card")).toBeVisible();
  });

  test("#4322: a message kept for a bot that is gone shows nobody else's face beside Send", async ({
    page,
  }) => {
    await open(page, "closing");
    await box(page).focus();
    await page.keyboard.type("How many bathrooms does it have? @ot");
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("composer-answers")).toHaveCount(1);
    await page.evaluate(() => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state) => ({
        ...state,
        bots: state.bots.filter((bot) => bot.id !== "otto"),
      }));
    });
    await expect(page.getByTestId("send")).toHaveAccessibleName("Send to Otto");
    await expect(page.getByTestId("composer-answers")).toHaveCount(0);
  });

  test("#4322: a Stop that found the lead waiting for the person says no more than that", async ({
    page,
  }) => {
    const play = () => new TeamPlay(PLAY_BOTS).you("Is it worth a tour?").wait(30);
    await openTeamChat(page, play().stop("waiting").scene());
    await expect(page.getByTestId("team-stopped").getByRole("listitem")).toHaveText([
      "PipStopped while waiting",
    ]);
  });

  test("#4322: what changed while a read failed is read", async ({ page }) => {
    await open(page, "working");
    await expect.poll(() => reads(page)).toEqual({ readTeamAsked: 1, readTeamEntries: 1 });
    await page.evaluate(() => {
      const host = window as unknown as {
        clawtrateFixture: { invoke(command: { type: string }): Promise<unknown> };
        failRead?: () => void;
      };
      const invoke = host.clawtrateFixture.invoke;
      host.clawtrateFixture.invoke = (command) => {
        if (command.type !== "readTeamAsked") return invoke(command);
        host.clawtrateFixture.invoke = invoke;
        return new Promise((_, reject) => {
          host.failRead = () => reject(new Error("The engine is busy."));
        });
      };
    });
    const failRead = () =>
      page.evaluate(() => {
        const { failRead } = window as unknown as { failRead?: () => void };
        failRead?.();
        return failRead !== undefined;
      });
    const out = () =>
      page.evaluate(() => (window as unknown as { failRead?: () => void }).failRead !== undefined);
    await then(page, "oneAnswered");
    await expect.poll(out).toBe(true);
    // The last change there is comes while that read is out.
    await then(page, "closing");
    await expect(chat(page)).toContainText("Offer less than they ask.");
    await expect(band(page)).toBeVisible();
    await failRead();
    await expect(band(page)).toHaveCount(0);
    await expect(chat(page).locator("[data-closing]")).toHaveCount(1);
    // Nothing else changed: it isn't read again.
    expect((await reads(page)).readTeamAsked).toBe(2);
  });

  test("#4322: a request answered somewhere else is settled here", async ({ page }) => {
    await open(page, "needs");
    await expect(page.getByTestId("approval-card")).toHaveCount(1);
    await then(page, "oneSettled");
    await expect(said(page, "Otto")).toContainText("Allowed once");
    await expect(said(page, "Otto").locator("[data-decision]")).toHaveCount(0);
  });

  test("#4322: what changed is read once, and nothing is read while nothing does", async ({
    page,
  }) => {
    await open(page, "working");
    await expect.poll(() => reads(page)).toEqual({ readTeamAsked: 1, readTeamEntries: 1 });
    await then(page, "oneAnswered");
    await expect(said(page, "Marlow")).toContainText("Friday is taken all day.");
    await expect.poll(() => reads(page)).toEqual({ readTeamAsked: 2, readTeamEntries: 2 });
    // Something else in the app changes: this chat reads nothing.
    await page.evaluate(() => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state) => ({ ...state, bots: [...state.bots] }));
    });
    await box(page).fill("Something typed meanwhile");
    await expect(page.getByTestId("send")).toBeEnabled();
    expect(await reads(page)).toEqual({ readTeamAsked: 2, readTeamEntries: 2 });
  });

  test("#4322: with commands shown, what the lead does is under a line of its own, while it works and after", async ({
    page,
  }) => {
    const play = () =>
      new TeamPlay(PLAY_BOTS)
        .you("Is 14 Willow Lane worth a tour?")
        .does("sort sales.csv")
        .asks({ otto: "Is $620,000 a fair price?" });
    const line = chat(page).locator(".status-line");
    await openTeamChat(page, play().scene());
    await expect(band(page)).toContainText("Otto");
    await expect(line).toHaveCount(0);
    await page.evaluate(() => localStorage.setItem("clawtrate.commands", "show"));
    await openTeamChat(page, play().scene());
    await expect(line).toHaveAttribute("aria-expanded", "false");
    await line.click();
    await expect(chat(page).locator(".run-actions")).toContainText("sort sales.csv");
    await showScene(page, play().ends().scene());
    await expect(line).toHaveCount(0);
    await expect(chat(page).locator(".run-line .run-actions")).toContainText("sort sales.csv");
  });

  test("#4322: nothing moves for someone who asked for less motion", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await open(page, "oneAnswered");
    await expect(band(page)).toBeVisible();
    const moving = await band(page).evaluate((element) =>
      element
        .getAnimations({ subtree: true })
        .filter((each) => Number(each.effect?.getComputedTiming().duration) > 1)
        .map((each) => (each as CSSAnimation).animationName),
    );
    expect(moving).toEqual([]);
  });

  test("#4322: a chat through the lead, and one on an engine without open chats, stay as they were", async ({
    page,
  }) => {
    await open(page, "closing", { route: "lead" });
    await expect(page.getByTestId("messaged-card")).toHaveCount(2);
    await expect(page.locator(".team-said, .team-band, .composer-answers")).toHaveCount(0);
    await expect(page.getByTestId("send")).toHaveAccessibleName("Send to Pip");
    await box(page).focus();
    await page.keyboard.type("@");
    await expect(page.getByTestId("composer-menu-row").first()).toBeVisible();
    await expect(page.getByTestId("composer-menu")).not.toContainText("Leads, and answers");
    await change(page, "older");
    await expect(page.getByTestId("messaged-card")).toHaveCount(2);
    expect(await reads(page)).toEqual({});
  });

  test("#4322: a team of two reads as well, and a bot not asked is said to be", async ({
    page,
  }) => {
    const play = new TeamPlay(PLAY_BOTS, "pip", 2)
      .you("Is 14 Willow Lane worth a tour?")
      .wait(10)
      .asks({ otto: "Is $620,000 a fair price?" })
      .ends();
    await openTeamChat(page, play.scene());
    await band(page).getByRole("button").click();
    await expect(band(page).getByRole("listitem")).toHaveText([
      /^Pip\s*Lead\s*Waiting for Otto$/,
      /^Otto\s*Working$/,
      /^Marlow\s*Not asked$/,
    ]);
  });
});

test.describe("Settings over a Team chat that is still opening", () => {
  test.use(contextFor(WIDE));

  test("#6517: opening Settings cancels Open Team chat, and what is typed there stays", async ({
    page,
  }) => {
    await open(page, "closing", { route: "lead" });
    await change(page, "other-route");
    const gate = await page.evaluateHandle(() => {
      const { clawtrateFixture: fixture } = window as unknown as {
        clawtrateFixture: Fixture & { invoke(command: BridgeCommand): Promise<unknown> };
      };
      fixture.setState((state) => ({
        ...state,
        connection: { ...state.connection, canManage: true, canOperate: true },
      }));
      const held = Promise.withResolvers<void>();
      const invoke = fixture.invoke;
      fixture.invoke = async (command) => {
        const answer = await invoke(command);
        if (command.type === "openBotTeamChat") await held.promise;
        return answer;
      };
      return { release: () => held.resolve() };
    });
    await page.getByRole("button", { name: "Open Team chat" }).click();
    await expect.poll(() => sent(page, "openBotTeamChat")).toHaveLength(1);
    await page.keyboard.press("ControlOrMeta+,");
    await page
      .getByRole("navigation", { name: "Settings" })
      .getByRole("button", { name: "Bot teams", exact: true })
      .click();
    await page.getByRole("button", { name: "New team", exact: true }).click();
    const name = page.getByRole("textbox", { name: "Team name" });
    await name.fill("Trips next spring");
    await gate.evaluate((held) => held.release());
    await settle(page);
    await expect(page.getByTestId("settings")).toBeVisible();
    await expect(name).toHaveValue("Trips next spring");
  });
});

test.describe("a file in an answer", () => {
  test.use(contextFor(WIDE));

  test("#7158: a file another bot sent opens beside the team's chat", async ({ page }) => {
    await open(page, "files");
    await said(page, "Otto")
      .getByRole("button", { name: /^nearby-sales\.csv.*Open in the Work pane/ })
      .click();
    const reader = page.getByTestId("artifact-reader");
    await expect(reader.getByRole("heading", { name: "nearby-sales.csv" }).first()).toBeVisible();
    await expect(page.getByTestId("team-heading")).toBeVisible();
  });
});
