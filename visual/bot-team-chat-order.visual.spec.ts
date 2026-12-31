// The engine can answer botTeam.chat before its list reaches Settings, or after it.
// Keep the fixture's own result and task, and deliver each independently.
import { test, type Page } from "@playwright/test";
import type { BridgeCommand, Task } from "../packages/core/src/index.ts";
import {
  contextFor,
  escapeSettings,
  expect,
  openFixture,
  OTTO_DISK,
  settle,
  SIZES,
} from "./fixture.ts";
import type { Fixture } from "./link-chips-helpers.ts";

test.use(contextFor(SIZES.find((size) => size.name === "1440")!));

const example = "Compare two flats.";
const draft = "Keep this in Otto's own chat.";
const homes = "team-homes";
const release = "team-release";
const box = (page: Page) => page.getByTestId("composer-input");
const teams = (page: Page) => page.getByTestId("bot-teams");

type Listing = "complete" | "missing task" | "wrong members" | "wrong team";

type ChatFixture = Fixture & {
  holdSnapshots(): void;
  releaseSnapshots(): void;
  invoke(command: BridgeCommand): Promise<unknown>;
};

async function choose(page: Page, name: string) {
  await teams(page).getByTestId("choose-team").click();
  await page.getByRole("menuitemradio", { name }).click();
  await expect(teams(page).locator("#sp-team-name")).toHaveText(name);
}

async function start(page: Page, action: "Try in chat" | "Open chat" = "Try in chat") {
  await openFixture(page, `scene=main&${OTTO_DISK}&access=admin&panel=closed&engine=on&teams=many`);
  await box(page).fill(draft);
  const gate = await page.evaluateHandle((example) => {
    const { clawtrateFixture: fixture } = window as unknown as { clawtrateFixture: ChatFixture };
    fixture.setState((state) => ({
      ...state,
      botTeams: state.botTeams!.map((team) =>
        team.id === "team-homes" ? { ...team, name: "Homes", example } : team,
      ),
    }));
    const ready = Promise.withResolvers<Task>();
    const result = Promise.withResolvers<void>();
    const invoke = fixture.invoke;
    fixture.invoke = async (command) => {
      if (command.type !== "openBotTeamChat") return invoke(command);
      fixture.invoke = invoke;
      fixture.holdSnapshots();
      const opened = (await invoke(command)) as { key: string; botId: string };
      // Withhold just this chat. Other changes must still reach the page while it waits.
      fixture.setState((state) => {
        const { key, botId } = opened;
        const tasks = state.tasksByBot[botId]!;
        ready.resolve(tasks.find((task) => task.key === key)!);
        return {
          ...state,
          botTeams: state.botTeams!.map((team) =>
            team.id === command.teamId ? { ...team, chatKey: null } : team,
          ),
          tasksByBot: { ...state.tasksByBot, [botId]: tasks.filter((task) => task.key !== key) },
        };
      });
      fixture.releaseSnapshots();
      await result.promise;
      return opened;
    };
    return {
      ready: ready.promise,
      answer: () => result.resolve(),
      lose: () =>
        result.reject(Object.assign(new Error("No confirmation"), { name: "OutcomeUnknownError" })),
      publish: async (listing: Listing) => {
        const task = await ready.promise;
        const { botId, key, teamChat } = task;
        const listed =
          listing === "wrong members"
            ? { ...task, teamChat: { ...teamChat!, botIds: [botId, "otto", "otto"] } }
            : listing === "wrong team"
              ? { ...task, teamChat: { ...teamChat!, teamId: "team-release" } }
              : task;
        fixture.setState((state) => ({
          ...state,
          botTeams: state.botTeams!.map((team) =>
            team.id === teamChat!.teamId ? { ...team, chatKey: key } : team,
          ),
          tasksByBot: {
            ...state.tasksByBot,
            [botId]: [
              ...(listing === "missing task" ? [] : [listed]),
              ...state.tasksByBot[botId]!.filter((each) => each.key !== key),
            ],
          },
        }));
      },
    };
  }, example);
  await page.keyboard.press("ControlOrMeta+,");
  await page
    .getByRole("navigation", { name: "Settings" })
    .getByRole("button", { name: "Bot teams", exact: true })
    .click();
  await teams(page).getByRole("button", { name: action, exact: true }).click();
  const task = await gate.evaluate((held) => held.ready);
  expect(task).toMatchObject({
    botId: "pip",
    teamChat: { teamId: homes, route: "lead", botIds: ["pip", "otto", "marlow"] },
  });
  return {
    key: task.key,
    answer: () => gate.evaluate((held) => held.answer()),
    lose: () => gate.evaluate((held) => held.lose()),
    publish: (listing: Listing = "complete") =>
      gate.evaluate((held, value) => held.publish(value), listing),
  };
}

async function commands(page: Page, ...ids: string[]) {
  const sent = await page.evaluate(() =>
    (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.sent.filter(
      ({ type }) =>
        type.startsWith("send") ||
        ["openBotTeamChat", "newTask", "newMainTask", "createTask"].includes(type),
    ),
  );
  expect(sent).toMatchObject(ids.map((teamId) => ({ type: "openBotTeamChat", teamId })));
}

async function waiting(page: Page) {
  await settle(page);
  await expect(teams(page).getByTestId("try-in-chat")).toBeDisabled();
  await expect(teams(page).getByTestId("open-team-chat")).toBeDisabled();
  await expect(teams(page).getByTestId("rail-notice")).toHaveCount(0);
}

async function stayed(page: Page) {
  await settle(page);
  await expect(teams(page)).toBeVisible();
  await escapeSettings(page);
  await expect(box(page)).toHaveValue(draft);
  await commands(page, homes);
}

for (const action of ["Try in chat", "Open chat"] as const) {
  for (const first of ["result", "membership"] as const) {
    test(`#6517: ${action} opens Homes once with the ${first} first and sends nothing`, async ({
      page,
    }) => {
      const chat = await start(page, action);
      if (first === "result") await chat.answer();
      else await chat.publish();
      await waiting(page);
      if (first === "result") await chat.publish();
      else await chat.answer();

      await expect(page.getByTestId("settings")).toHaveCount(0);
      await expect(page.locator('[data-testid="task"][aria-current="true"]')).toHaveAttribute(
        "data-key",
        chat.key,
      );
      const heading = page.getByTestId("team-heading");
      await expect(heading).toHaveAccessibleName(/Homes, Pip leads/);
      await expect(box(page)).toBeFocused();
      await expect(box(page)).toHaveValue(action === "Try in chat" ? example : "");
      await heading.click();
      await expect(page.getByRole("list", { name: "Bots in Homes" }).locator("bdi")).toHaveText([
        "Pip",
        "Otto",
        "Marlow",
      ]);
      await commands(page, homes);
    });
  }
}

test("#6517: a late Homes chat cannot replace Release check or put its example there", async ({
  page,
}) => {
  const chat = await start(page);
  await chat.answer();
  await waiting(page);
  await choose(page, "Release check");
  await teams(page).getByTestId("open-team-chat").click();
  const heading = page.getByTestId("team-heading");
  await expect(heading).toHaveAccessibleName(/Release check, Otto leads/);
  await expect(box(page)).toHaveValue("");
  await box(page).fill("Check the release notes.");
  await chat.publish();
  await settle(page);
  await expect(heading).toHaveAccessibleName(/Release check, Otto leads/);
  await expect(box(page)).toHaveValue("Check the release notes.");
  await commands(page, homes, release);
});

for (const change of [
  "losing management access",
  "changing homes",
  "editing the team profile",
  "changing a bot’s role",
  "switching teams and back",
  "leaving Settings",
] as const) {
  test(`#6517: ${change} while Homes is opening cancels Try in chat`, async ({ page }) => {
    const chat = await start(page);
    await chat.answer();
    await waiting(page);
    if (change === "leaving Settings") {
      await escapeSettings(page);
    } else if (change === "switching teams and back") {
      await choose(page, "Release check");
      await choose(page, "Homes");
    } else {
      await page.evaluate((change) => {
        const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
        clawtrateFixture.setState((state) => {
          if (change === "losing management access")
            return { ...state, connection: { ...state.connection, canManage: false } };
          if (change === "changing homes") return { ...state, botHomeId: "another-home" };
          return {
            ...state,
            botTeams: state.botTeams!.map((team) =>
              team.id !== "team-homes"
                ? team
                : {
                    ...team,
                    ...(change === "editing the team profile"
                      ? { goal: "A different goal." }
                      : {
                          members: team.members.map((member) =>
                            member.botId === "otto"
                              ? { ...member, role: "Choose the tour dates." }
                              : member,
                          ),
                        }),
                  },
            ),
          };
        });
      }, change);
    }
    await settle(page);
    await chat.publish();
    if (change === "changing homes") {
      // The previous draft belongs to the original home.
      await settle(page);
      await expect(teams(page)).toBeVisible();
      await commands(page, homes);
    } else if (change !== "leaving Settings") await stayed(page);
    else {
      await settle(page);
      await expect(box(page)).toHaveValue(draft);
      await commands(page, homes);
    }
  });
}

test("#6517: restoring access before the chat answer does not revive an earlier Try in chat", async ({
  page,
}) => {
  const chat = await start(page);
  for (const canManage of [false, true]) {
    await page.evaluate((canManage) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state) => ({
        ...state,
        connection: { ...state.connection, canManage },
      }));
    }, canManage);
    await settle(page);
  }
  await chat.publish();
  await chat.answer();
  await expect(teams(page).getByRole("alert")).toBeVisible();
  await stayed(page);
});

for (const failure of [
  "missing list",
  "missing task",
  "wrong members",
  "wrong team",
  "unconfirmed result",
] as const) {
  test(`#6517: Homes stays in Settings after a failed open (${failure})`, async ({ page }) => {
    const chat = await start(page);
    if (failure === "unconfirmed result") {
      await chat.publish();
      await chat.lose();
    } else {
      await chat.answer();
      await waiting(page);
      if (failure !== "missing list") await chat.publish(failure);
    }
    await expect(teams(page).getByRole("alert")).toBeVisible({ timeout: 10_000 });
    await expect(teams(page).getByTestId("try-in-chat")).toBeEnabled();
    if (failure !== "unconfirmed result") await chat.publish();
    await stayed(page);
  });
}
