// A bot on View only of its engine's Mac (#4657), outside Settings › Computer use: the choice in
// its own settings, the card with which it asks to see the Mac, the card with which it asks for
// control, waiting and settled, and the line of its own change, with Undo and undone. The chat is
// the engine client's fold of a made-up record (packages/engine-client/src/fold/transcript.ts), and
// nothing here reads or asks for a real permission.
import { test, type Page } from "@playwright/test";
import type { Bot, ClawtrateState, Transcript } from "../packages/core/src/index.ts";
import type { AgentRequest, Message, TaskLine } from "../packages/engine/src/wire/frames.ts";
import type { TaskRecord } from "../packages/engine-client/src/fold/record.ts";
import { transcriptOf } from "../packages/engine-client/src/fold/transcript.ts";
import {
  contextFor,
  expect,
  NOW,
  openFixture,
  OTTO_DISK,
  picture,
  pictureOnly,
  settingsPage,
  settle,
  SIZES,
  type Theme,
} from "./fixture.ts";
import { OPEN, TASK, onEngine, type Fixture } from "./link-chips-helpers.ts";

const AT = NOW.getTime();
const TURN = "turn-1";

const message = (fields: Partial<Message> & Pick<Message, "id" | "role" | "text">): Message => ({
  taskId: TASK,
  status: "whole",
  turnId: null,
  fromBot: null,
  commandId: null,
  file: null,
  files: [],
  links: [],
  checkInId: null,
  line: null,
  reactions: [],
  createdAt: AT - 60_000,
  ordinal: 1,
  ...fields,
});

/** Otto's record: what the person asked, with `request`'s card, or the `line` its turn left. */
function record(asked: string, request?: AgentRequest, line?: TaskLine): TaskRecord {
  const waits = request?.status === "open";
  return {
    sequence: 5,
    task: { botId: "otto" } as TaskRecord["task"],
    messages: [
      message({ id: "asked", role: "person", text: asked }),
      ...(line === undefined
        ? []
        : [message({ id: "line", role: "system", text: "", line, ordinal: 2 })]),
    ],
    turns: [
      {
        id: TURN,
        taskId: TASK,
        messageId: "asked",
        status: waits ? "running" : "finished",
        canSteer: false,
        stopRequested: false,
        createdAt: AT - 60_000,
        startedAt: AT - 59_000,
        endedAt: waits ? null : AT - 30_000,
        failureKind: null,
        failureMessage: null,
        resetsAt: null,
        stopReason: null,
        handed: true,
      },
    ],
    items: [],
    requests: request === undefined ? [] : [request],
    earlier: false,
    live: {},
  };
}

const base = { taskId: TASK, turnId: TURN, answer: null, createdAt: AT - 50_000 } as const;
/** The card of a View only bot's screenshot. */
const looks: AgentRequest = {
  ...base,
  id: "look",
  kind: "approval",
  status: "open",
  prompt: "Otto wants to see this Mac",
  action: { kind: "access", computer: "consent", macLevel: "view" },
  options: [
    { id: "allow_run", label: "Allow for this run" },
    { id: "allow_once", label: "Allow for this task" },
    { id: "always_allow", label: "Always allow" },
  ],
};
/** The card with which it asks for control, as the engine makes it (`macControlRequest`). */
const controls = (more: Partial<AgentRequest> = {}): AgentRequest => ({
  ...base,
  id: "control",
  kind: "approval",
  status: "open",
  prompt:
    "Let Otto control this Mac? Otto could click and type on it, not only look. It asks before " +
    "it uses this Mac again.",
  action: { kind: "access", macControl: "asked" },
  options: [
    { id: "give_control", label: "Allow" },
    { id: "decline", label: "Don't allow" },
  ],
  ...more,
});
const answered = (optionId: string, macControl: "asked" | "given") =>
  controls({
    status: "answered",
    answer: { optionId },
    answeredAt: AT - 40_000,
    action: { kind: "access", macControl },
  });

/** The fixture as this Mac's own engine's owner sees it, with Otto as `otto` says. */
const mine = (page: Page, otto: Partial<Bot>) =>
  page.evaluate((otto) => {
    const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
    clawtrateFixture.setState((state) => ({
      ...state,
      connection: { ...state.connection, scopes: ["read", "operate", "manage", "owner"] },
      bots: state.bots.map((bot) => (bot.id === "otto" ? { ...bot, ...otto } : bot)),
    }));
  }, otto);

async function chat(
  page: Page,
  held: TaskRecord,
  theme: Theme,
  macLevel: Bot["macLevel"] = "view",
) {
  await openFixture(page, OPEN, theme);
  await onEngine(page);
  await mine(page, { canUseMac: false, ...(macLevel && { macLevel }) });
  await page.evaluate(
    ({ task, folded }) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state: ClawtrateState) => ({
        ...state,
        transcripts: {
          ...state.transcripts,
          [task]: {
            ...state.transcripts[task]!,
            ...folded,
            sessionKey: task,
            runsOn: state.connection.computer,
          } as Transcript,
        },
      }));
    },
    { task: TASK, folded: transcriptOf(TASK, held, AT) },
  );
  return page.getByTestId("transcript");
}

for (const size of SIZES.filter((each) => each.name === "1440" || each.phone)) {
  for (const theme of size.phone ? (["dark"] as const) : (["dark", "light"] as const)) {
    test.describe(`A bot on View only at ${size.name}, ${theme}`, () => {
      test.use({ ...contextFor(size, theme), reducedMotion: "reduce" });
      const name = (state: string) => `mac-level-${state}-${theme}-${size.name}.png`;

      test("#4657: its own settings have the choice under the Mac switch, with the sentence on commands", async ({
        page,
      }) => {
        await openFixture(
          page,
          `scene=main&${OTTO_DISK}&access=admin&panel=open&tab=settings`,
          theme,
        );
        await onEngine(page);
        await mine(page, { canUseMac: true, macLevel: "view" });
        const settings = page.getByTestId("bot-settings");
        const choice = settings.getByRole("radiogroup", { name: "What Otto may do on this Mac" });
        await expect(choice.getByRole("radio", { name: "View only" })).toBeChecked();
        const note = settings.getByText("View only covers the screen.");
        await note.scrollIntoViewIfNeeded();
        await picture(page, name("bot-settings"));
        await mine(page, { macLevel: "control" });
        await expect(choice.getByRole("radio", { name: "View and control" })).toBeChecked();
        await expect(note).toHaveCount(0);
      });

      test("#4657: its card asks to see this Mac, with the buttons the card has", async ({
        page,
      }) => {
        const shown = await chat(page, record("What is on the screen?", looks), theme);
        const card = shown.getByTestId("approval-card");
        await expect(card.getByRole("heading")).toHaveText("Otto wants to see this Mac");
        await expect(card.getByRole("button", { name: /allow/iu })).toHaveText([
          "Allow for this run",
          "Allow for this task",
          "Always allow",
          "Don't allow",
        ]);
        await expect(card.locator(".request-summary")).toHaveText("See this Mac’s screen");
        await expect(card.getByRole("button", { name: "View only" })).toHaveCount(0);
        await picture(card, name("card"));
      });

      test("#6668: its look waits for Accessibility, and the card says why and that it still can't click or type", async ({
        page,
      }) => {
        const waits: AgentRequest = {
          ...looks,
          prompt: "Allow Accessibility for Clawtrate",
          action: { kind: "access", computer: "accessibility" },
          options: [{ id: "allow_once", label: "Open System Settings" }],
        };
        const shown = await chat(page, record("What is on the screen?", waits), theme);
        const card = shown.getByTestId("approval-card");
        const why = card.locator(".request-summary");
        await expect(why).toHaveText(
          "Clawtrate needs this from macOS before Otto can see this Mac’s screen. " +
            "Otto stays on View only and can’t click or type.",
        );
        await expect(card.getByRole("button")).toHaveText(["Open System Settings"]);
        await picture(card, name("accessibility-card"));
        await mine(page, { macLevel: "control" });
        await expect(why).toHaveCount(0);
      });

      for (const [scene, installs] of [
        ["", {}],
        ["-install", { installClawtrate: true, macAccess: "checking" }],
      ] as const) {
        const line = scene === "" ? [] : ["Allow installs Clawtrate on this Mac."];

        test(`#6665: on View and control its card${scene} says, before any press, what it could do and what View only changes`, async ({
          page,
        }) => {
          const uses: AgentRequest = {
            ...looks,
            prompt: "Otto wants to use this Mac",
            action: { kind: "access", computer: "consent", ...installs },
          };
          const held = record("What is on the screen?", uses);
          const shown = await chat(page, held, theme, "control");
          const card = shown.getByTestId("approval-card");
          await expect(card.getByRole("note")).toHaveCount(0);
          await expect(card.locator(".request-summary")).toHaveText([
            "See this Mac’s screen, click and type",
            ...line,
            "View only holds for Otto in every task until you change it. " +
              "It allows nothing by itself: Otto asks again to see the screen.",
          ]);
          await expect(card.locator(".request-actions button")).toHaveText([
            "Allow for this run",
            "Allow for this task",
            "Always allow",
            "Don't allow",
            "View only",
          ]);
          await picture(card, name(`use-card${scene}`));
          await card.getByRole("button", { name: "About this access" }).click();
          await expect(card.getByRole("note")).toContainText("ends when Otto is done.");
          await picture(card, name(`use-card${scene}-info`));
        });
      }

      test("#6665: the card that takes its place on View only still says that a yes installs Clawtrate", async ({
        page,
      }) => {
        const installs = { installClawtrate: true, macAccess: "checking" } as const;
        const asked = { ...looks, action: { ...looks.action!, ...installs } };
        const shown = await chat(page, record("What is on the screen?", asked), theme);
        const card = shown.getByTestId("approval-card");
        await expect(card.locator(".request-summary")).toHaveText([
          "See this Mac’s screen",
          "Allow installs Clawtrate on this Mac.",
        ]);
        await picture(card, name("card-install"));
      });

      test("#4657: asked for more, it puts up a card with Allow and Don't allow", async ({
        page,
      }) => {
        const asked = "You may click there too.";
        const shown = await chat(page, record(asked, controls()), theme);
        const card = shown.getByTestId("approval-card");
        await expect(card.getByRole("button")).toHaveText(["Allow", "Don't allow"]);
        await picture(card, name("control-card"));
      });

      test("#4657: its own change to View only is a line with Undo, and says once it was undone", async ({
        page,
      }) => {
        const line = { kind: "mac-view-only", botId: "otto", changeId: "c1" } as const;
        const asked = "Only look at the screen from now on.";
        let shown = await chat(page, record(asked, undefined, { ...line, undone: false }), theme);
        let said = shown.getByTestId("engine-line");
        await expect(said.getByRole("status")).toHaveText(
          "Otto changed itself to View only in Computer use.",
        );
        await expect(said.getByRole("button")).toHaveText(["Undo"]);
        await picture(said, name("line"));
        shown = await chat(page, record(asked, undefined, { ...line, undone: true }), theme);
        said = shown.getByTestId("engine-line");
        await expect(said.getByRole("status")).toHaveText(
          "Otto is back to View and control in Computer use.",
        );
        await expect(said.getByRole("button")).toHaveCount(0);
      });

      for (const [state, request, tag] of [
        ["given", answered("give_control", "given"), "Allowed"],
        ["kept", answered("decline", "asked"), "Denied"],
        ["closed", controls({ status: "closed" }), "Closed"],
      ] as const)
        test(`#4657: the card for control settled as ${tag} says what the record holds`, async ({
          page,
        }) => {
          const shown = await chat(page, record("You may click there too.", request), theme);
          const card = shown.getByTestId("approval-card");
          await expect(card.locator(".tag")).toHaveText(tag);
          await card.locator("summary").click();
          await expect(card.locator(".request-resolved-body")).toBeVisible();
          await picture(card, name(`control-${state}`));
        });
    });
  }
}

for (const size of SIZES.filter((each) => each.name === "1440" || each.phone)) {
  test.describe(`A task with its own yes to the Mac at ${size.name}`, () => {
    test.use({ ...contextFor(size), reducedMotion: "reduce" });

    test("#7046: the bot's settings say that it asks except in that task, with the way to Computer use's list", async ({
      page,
    }) => {
      const capture = async (scene: string) => {
        await page.mouse.move(0, 0);
        await settle(page);
        await pictureOnly(page).toHaveScreenshot(`mac-task-${scene}-dark-${size.name}.png`);
      };
      await openFixture(page, `scene=main&${OTTO_DISK}&access=admin&panel=open&tab=settings`);
      await onEngine(page);
      await mine(page, { canUseMac: false, macLevel: "control" });
      await page.evaluate((key) => {
        const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
        clawtrateFixture.setState((state: ClawtrateState) => ({
          ...state,
          connection: { ...state.connection, macTaskAccess: true },
          tasksByBot: {
            ...state.tasksByBot,
            otto: state.tasksByBot.otto!.map((each) =>
              each.key === key ? { ...each, mayUseMac: true as const } : each,
            ),
          },
        }));
      }, TASK);
      const settings = page.getByTestId("bot-settings");
      const mac = settings.getByTestId("bot-computer");
      await expect(mac.getByRole("switch", { name: "Can use this Mac" })).not.toBeChecked();
      await expect(mac.getByTestId("bot-computer-line")).toHaveText("Asks, except in 1 task");
      const way = settings.getByRole("button", { name: "Tasks allowed without asking" });
      await way.scrollIntoViewIfNeeded();
      await capture("bot-settings");
      await way.click();
      const list = settingsPage(page).getByTestId("computer-use-tasks");
      await expect(list).toBeInViewport();
      await expect(list).toContainText("Otto may use this Mac in this task.");
      await expect(list.getByRole("button", { name: /^Remove access from / })).toHaveCount(1);
      await capture("list");
    });
  });
}
