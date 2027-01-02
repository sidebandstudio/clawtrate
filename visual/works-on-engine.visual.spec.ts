// Where a bot works, on the engine, against approved baselines, dark, at 1440 and at phone width:
// Works on in a bot's settings, the sheet that moves it to another machine, a bot back with no
// subscription chosen, and a chat while its machine isn't connected or two have connected as it.
// The machines and accounts are made up, as the engine's client folds them
// (packages/engine-client/src/fold/shell.ts); a move's answer is the test's.
import { test, type Page } from "@playwright/test";
import { MAX_WORK_MACHINES } from "../packages/core/src/index.ts";
import type {
  BridgeCommand,
  ClawtrateState,
  GatewayAccount,
  WorkMachine,
} from "../packages/core/src/index.ts";
import {
  contextFor,
  expect,
  NOW,
  openFixture,
  OTTO_DISK,
  picture,
  settle,
  SIZES,
} from "./fixture.ts";

const PANE = `scene=main&${OTTO_DISK}&access=admin&panel=open&tab=settings`;
const CHAT = `scene=main&${OTTO_DISK}&access=admin&panel=closed`;
const SEEN = NOW.getTime() - 9 * 60_000;
const LONG_NAME = "Mac mini on the shelf behind the printer in the back office";

const MACHINES: WorkMachine[] = [
  {
    id: "m-mini",
    name: "Mac mini",
    connected: true,
    canDuplicate: true,
    lastSeenAt: NOW.getTime(),
    agents: [
      { agent: "claude", state: "ready" },
      { agent: "codex", state: "ready" },
    ],
  },
  {
    id: "m-air",
    name: "MacBook Air",
    connected: true,
    canDuplicate: true,
    lastSeenAt: NOW.getTime(),
    agents: [
      { agent: "claude", state: "ready" },
      { agent: "codex", state: "not-signed-in" },
    ],
  },
  { id: "m-pro", name: "Spare laptop", canDuplicate: true, connected: false, lastSeenAt: SEEN },
];

type Fixture = {
  setState(change: (state: ClawtrateState) => ClawtrateState): void;
  invoke(command: BridgeCommand): Promise<unknown>;
};

/**
 * The fixture as the engine's client has it: Otto on this Mac's own Codex, and the machines bots
 * work on. Each `moveBot` is kept in `window.moved`; it is refused with `window.refuse` when set,
 * and otherwise is the record's from then on, as the engine's shell says it after.
 */
async function onEngine(page: Page, change: Partial<ClawtrateState["bots"][number]> = {}) {
  await page.evaluate(
    ({ machines, change }) => {
      const host = window as unknown as {
        clawtrateFixture: Fixture;
        moved: BridgeCommand[];
        refuse: string | null;
      };
      const fixture = host.clawtrateFixture;
      const account = (id: string, title: string): GatewayAccount => ({
        id,
        provider: id.split(":")[0]!,
        label: "Default",
        type: null,
        status: "ok",
        expiresAt: null,
        kind: "subscription",
        made: null,
        keptBy: null,
        logoutSupported: false,
        title,
      });
      const bind = (state: ClawtrateState, provider: string) =>
        state.accounts.bindings
          .filter((each) => each.botId === "otto")
          .map((each) => ({
            ...each,
            primary: `${provider}/default@${provider}:${provider}`,
            provider,
            model: "default",
            account: `${provider}:${provider}`,
            mode: "account" as const,
            fallbacks: null,
            suffixLost: false,
            accountMissing: false,
            effort: null,
            order: null,
            evidence: { ...each.evidence, status: "none" as const, lostAt: null },
            fallbacksUnwritten: false,
          }));
      fixture.setState((state) => ({
        ...state,
        connection: { ...state.connection, engine: true, computer: "this Mac" },
        workMachines: machines,
        bots: state.bots.map((each) =>
          each.id === "otto" ? { ...each, createdAt: 1, botSequence: 1, ...change } : each,
        ),
        accounts: {
          ...state.accounts,
          status: "ready",
          modelsStatus: "ready",
          error: null,
          accounts: [account("codex:codex", "Your ChatGPT plan")],
          models: [
            ["codex", "Codex picks"],
            ["claude", "Claude Code picks"],
          ].map(([provider, name]) => ({
            provider: provider!,
            id: "default",
            name: name!,
            available: true,
            levels: [],
            defaultLevel: null,
            supportsFast: false,
          })),
          bindings: bind(state, "codex"),
        },
      }));
      host.moved = [];
      host.refuse = null;
      const invoke = fixture.invoke.bind(fixture);
      fixture.invoke = async (command) => {
        if (command.type !== "moveBot") return invoke(command);
        host.moved.push(command);
        if (host.refuse !== null) throw new Error(host.refuse);
        const provider = command.account.split(":")[0]!;
        fixture.setState((state) => ({
          ...state,
          bots: state.bots.map((each) => {
            if (each.id !== command.botId) return each;
            const { worksOn: _was, ...rest } = each;
            return command.worksOn === null ? rest : { ...rest, worksOn: command.worksOn };
          }),
          accounts: { ...state.accounts, bindings: bind(state, provider) },
        }));
      };
    },
    { machines: MACHINES, change },
  );
}

const moved = (page: Page) =>
  page.evaluate(() => (window as unknown as { moved: BridgeCommand[] }).moved);

/** The machines as the engine's shell says them next. */
const machinesNow = (page: Page, machines: WorkMachine[]) =>
  page.evaluate((machines) => {
    const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
    clawtrateFixture.setState((state) => ({ ...state, workMachines: machines }));
  }, machines);

/**
 * Otto's open chat, its queued message bound to the machine `id` and the run before it over by
 * `SEEN`: cut off, with `cutOff` said of it, or done.
 */
const waitsFor = (page: Page, id: string, cutOff?: string) =>
  page.evaluate(
    ({ at, id, cutOff }) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state) => {
        const key = "agent:otto:disk-space";
        const transcript = state.transcripts[key]!;
        return {
          ...state,
          tasksByBot: {
            ...state.tasksByBot,
            otto: state.tasksByBot.otto!.map((task) =>
              task.key === key ? { ...task, status: "queued" as const, waitsFor: id } : task,
            ),
          },
          transcripts: {
            ...state.transcripts,
            [key]: {
              ...transcript,
              // A message on its way when the connection was lost waits again, or was told.
              items: transcript.items.map(({ steerWaiting: _, ...item }) => item),
              outbox: transcript.outbox.map((message) =>
                message.status === "queued" ? { ...message, waitsFor: id } : message,
              ),
              runs: transcript.runs.map((run) =>
                run.state === "queued"
                  ? run
                  : {
                      ...run,
                      endedAt: at,
                      ...(cutOff === undefined
                        ? { state: "completed" as const }
                        : {
                            state: "failed" as const,
                            error: { kind: "machine-away", message: cutOff },
                          }),
                    },
              ),
            },
          },
        };
      });
    },
    { at: SEEN, id, cutOff },
  );

async function chooseMachine(page: Page, name: string) {
  const tab = page.getByTestId("bot-settings");
  await tab.getByTestId("works-on").click();
  await page.getByRole("menuitemradio", { name: new RegExp(`^${name}`) }).click();
  const sheet = page.getByTestId("move-bot");
  await expect(sheet).toBeVisible();
  return sheet;
}

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`Works on, on the engine, at ${size.name}`, () => {
    test.use(contextFor(size));

    test("F-046: Works on lists each machine with its state; with one subscription there it is chosen already, and Move moves the bot from the next message", async ({
      page,
    }) => {
      await openFixture(page, PANE);
      await onEngine(page);
      const tab = page.getByTestId("bot-settings");
      const group = tab.getByRole("region", { name: "Where it works" });
      await expect(group.getByTestId("works-on")).toHaveAccessibleName("Works on: This Mac");
      await expect(group.locator('[data-bs="subscription"]')).toContainText("Codex");
      await tab.getByTestId("works-on").click();
      const menu = page.getByRole("menu");
      for (const [name, note] of [
        ["This Mac", "Your bots live here"],
        ["Mac mini", "Connected"],
        ["MacBook Air", "Connected"],
        ["Spare laptop", "Last seen 5:31 PM"],
      ])
        await expect(
          menu.getByRole("menuitemradio", { name: new RegExp(`^${name}`) }),
        ).toContainText(note!);
      await picture(page, `works-on-menu-dark-${size.name}.png`);
      await page.keyboard.press("Escape");
      const sheet = await chooseMachine(page, "MacBook Air");
      await expect(sheet.getByRole("heading")).toHaveText("Move Otto to MacBook Air?");
      await expect(sheet).toContainText(
        "From your next message, also in the chats it has, Otto works on MacBook Air on the subscription you choose, and its working files stay on this Mac.",
      );
      // Codex isn't signed in there: only Claude Code is listed, and it is chosen.
      const choices = sheet.getByRole("radio");
      await expect(choices).toHaveCount(1);
      await expect(choices.first()).toContainText("Claude Code");
      await expect(choices.first()).toContainText("Signed in on MacBook Air");
      await expect(choices.first()).toHaveAttribute("aria-checked", "true");
      const move = sheet.getByTestId("move-bot-confirm");
      await expect(move).toHaveText("Move to MacBook Air");
      await expect(move).toBeEnabled();
      await picture(page, `works-on-move-one-dark-${size.name}.png`);
      await move.click();
      await expect(sheet).toHaveCount(0);
      expect(await moved(page)).toEqual([
        expect.objectContaining({ botId: "otto", worksOn: "m-air", account: "claude:claude" }),
      ]);
      await expect(group.getByTestId("moved-note")).toHaveText(
        "Otto works on MacBook Air from your next message",
      );
      await expect(group.getByTestId("works-on")).toHaveAccessibleName("Works on: MacBook Air");
      const runsOn = group.locator('[data-bs="subscription"]');
      await expect(runsOn).toContainText("Claude Code");
      await expect(runsOn).toContainText("Signed in on MacBook Air");
      // That computer's models aren't known yet: the line under the menu comes a moment later.
      await expect(tab.getByTestId("models-unknown")).toHaveText(
        "MacBook Air's models aren't known here yet. These are this Mac's.",
      );
      await picture(page, `works-on-moved-dark-${size.name}.png`);
    });

    test("#8362: Move says the bot's skills and the files it was given stay where they are", async ({
      page,
    }) => {
      await openFixture(page, `${PANE}&skills=own`);
      await onEngine(page);
      await page.evaluate(() =>
        (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.invoke({
          type: "addBotReference",
          botId: "otto",
          name: "guide.md",
          text: "Check the backup.",
          stamp: { gatewayId: null, target: 0 },
        }),
      );
      const sheet = await chooseMachine(page, "MacBook Air");
      await expect(sheet).toContainText(
        "Its skills and the files you gave it stay where they are.",
      );
      await picture(page, `works-on-move-files-dark-${size.name}.png`);
    });

    test("F-046: with several subscriptions there none is chosen, and Move stays off until one is picked; one that hasn't said takes no move", async ({
      page,
    }) => {
      await openFixture(page, PANE);
      await onEngine(page);
      // Connected, but it hasn't said what is signed in there yet: that isn't said to be nothing.
      const [mini, ...rest] = MACHINES;
      const { agents: _unsaid, ...unsaid } = mini!;
      await machinesNow(page, [unsaid, ...rest]);
      const sheet = await chooseMachine(page, "Mac mini");
      const choices = sheet.getByRole("radio");
      await expect(sheet.locator(".b-hint")).toHaveText(
        "Mac mini hasn't said what is signed in there",
      );
      await expect(choices).toHaveCount(0);
      await expect(sheet.getByTestId("move-bot-confirm")).toBeDisabled();
      await machinesNow(page, MACHINES);
      await expect(choices).toHaveCount(2);
      // Codex is signed in there as it is here, and still nothing is chosen for it by its name.
      for (const each of await choices.all())
        await expect(each).toHaveAttribute("aria-checked", "false");
      const move = sheet.getByTestId("move-bot-confirm");
      await expect(move).toBeDisabled();
      await picture(page, `works-on-move-several-dark-${size.name}.png`);
      await choices.filter({ hasText: "Codex" }).click();
      await expect(choices.filter({ hasText: "Codex" })).toHaveAttribute("aria-checked", "true");
      await expect(move).toBeEnabled();
      await move.click();
      expect(await moved(page)).toEqual([
        expect.objectContaining({ worksOn: "m-mini", account: "codex:codex" }),
      ]);
    });

    test("F-046: a choice that goes away before the move leaves the bot where it was, and the sheet says why", async ({
      page,
    }) => {
      await openFixture(page, PANE);
      await onEngine(page);
      const sheet = await chooseMachine(page, "Mac mini");
      const move = sheet.getByTestId("move-bot-confirm");
      await sheet.getByRole("radio", { name: /Claude Code/ }).click();
      await expect(move).toBeEnabled();
      // Claude Code signs out there before Move.
      const [mini, ...rest] = MACHINES;
      await machinesNow(page, [
        {
          ...mini!,
          agents: [
            { agent: "claude", state: "not-signed-in" },
            { agent: "codex", state: "ready" },
          ],
        },
        ...rest,
      ]);
      await expect(sheet.getByRole("radio")).toHaveCount(1);
      // A state, said plainly: nothing went wrong.
      await expect(sheet.getByRole("alert")).toHaveCount(0);
      await expect(sheet.locator(".b-hint")).toHaveText(
        "Claude Code isn't signed in on Mac mini, so it can't run this bot",
      );
      // Nothing is chosen in its place, though one is left.
      await expect(sheet.getByRole("radio")).toHaveAttribute("aria-checked", "false");
      await expect(move).toBeDisabled();
      await picture(page, `works-on-move-gone-dark-${size.name}.png`);
      // The machine stops being connected as Move goes: the engine refuses, and nothing moves.
      await sheet.getByRole("radio", { name: /Codex/ }).click();
      await expect(move).toBeEnabled();
      await page.evaluate(() => {
        (window as unknown as { refuse: string }).refuse =
          "Mac mini isn't connected, so Otto stayed where it was.";
      });
      await move.click();
      await expect(sheet.getByRole("alert")).toHaveText(
        "Mac mini isn't connected, so Otto stayed where it was.",
      );
      const { agents: _gone, ...away } = mini!;
      await machinesNow(page, [{ ...away, connected: false }, ...rest]);
      await expect(sheet.getByRole("radio")).toHaveCount(0);
      // One line says it, and it is no alert.
      await expect(sheet.locator(".b-hint, [role=alert]")).toHaveText([
        "Mac mini isn't connected · last seen 5:40 PM",
      ]);
      await expect(sheet.locator(".b-hint")).toHaveCount(1);
      await expect(move).toBeDisabled();
      await picture(page, `works-on-move-away-dark-${size.name}.png`);
      await sheet.getByRole("button", { name: "Close" }).click();
      await expect(sheet).toHaveCount(0);
      await expect(page.getByTestId("bot-settings").getByTestId("works-on")).toHaveAccessibleName(
        "Works on: This Mac",
      );
    });

    test("#2535: where the engine runs no bots elsewhere, Works on is only on a bot set to work there, for the way back", async ({
      page,
    }) => {
      await openFixture(page, PANE);
      await onEngine(page, { worksOn: "m-air" });
      await page.evaluate(() =>
        (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.setState(
          ({ botsElsewhere: _was, ...state }) => state,
        ),
      );
      const tab = page.getByTestId("bot-settings");
      await tab.getByTestId("works-on").click();
      await expect(page.getByRole("menuitemradio")).toHaveCount(2);
      await page.getByRole("menuitemradio", { name: /^This Mac/ }).click();
      const sheet = page.getByTestId("move-bot");
      await sheet.getByRole("button", { name: "Move to this Mac" }).click();
      await expect(sheet).toHaveCount(0);
      // Back here, nothing offers another computer; the keyboard stays on the page.
      await expect(tab.getByTestId("works-on")).toHaveCount(0);
      await expect(tab.getByRole("button", { name: /^Runs on/ })).toBeVisible();
      await expect(tab.getByRole("heading", { name: "Model", exact: true })).toBeFocused();
    });

    test("F-046: a bot with no subscription confirmed here says so in its chats, with Choose…, and sending stays off", async ({
      page,
    }) => {
      await openFixture(page, CHAT);
      await onEngine(page, { needsSubscription: true });
      // What the engine wrote in its chat as it came back.
      const back =
        "Otto is back on this Mac. Its instructions, memory and routines may have been changed on Spare laptop. Check them before you choose a subscription.";
      await page.evaluate((text) => {
        const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
        clawtrateFixture.setState((state) => {
          const [key, transcript] = Object.entries(state.transcripts).find(([, each]) =>
            each.items.some((item) =>
              JSON.stringify(item.blocks).includes("The disk is now at 61%"),
            ),
          )!;
          const item = {
            ...{ id: "back", messageId: "back", role: "system" as const, model: null },
            timestamp: transcript.items.at(-1)!.timestamp,
            blocks: [{ kind: "text" as const, text }],
          };
          const items = [...transcript.items, item];
          return {
            ...state,
            transcripts: { ...state.transcripts, [key]: { ...transcript, items } },
          };
        });
      }, back);
      await expect(page.getByTestId("transcript")).toContainText(back);
      const line = page.getByTestId("needs-subscription-line");
      await expect(line).toContainText("Otto needs a subscription on this Mac before it can work");
      await page.getByTestId("composer").locator("textarea").fill("Check the disks again.");
      await expect(page.getByTestId("send")).toBeDisabled();
      await picture(page, `works-on-needs-subscription-dark-${size.name}.png`);
      await line.getByRole("button", { name: "Choose…" }).click();
      // Its Runs on sheet, open, with what it was left on not chosen for it.
      const sheet = page.getByTestId("runs-on");
      await expect(sheet).toBeVisible();
      await expect(sheet.getByRole("radio", { name: /^Codex/ })).toHaveAttribute(
        "aria-checked",
        "false",
      );
    });

    test("#2531: a bot whose move here hasn't ended, from a computer that isn't connected, says how to go on when a subscription is chosen, and Delete says it may be the only full copy", async ({
      page,
    }) => {
      await openFixture(page, CHAT);
      await onEngine(page, { needsSubscription: true, arriving: true, isDefault: false });
      // The engine's own refusal (`arrivingAwayLine` in packages/engine/src/turns/commands.ts).
      const why =
        "Spare laptop can't be reached. Finish moving Otto when it's back. If it's gone for good, remove it, then choose a subscription for Otto.";
      await page.evaluate((why) => {
        const { clawtrateFixture: fixture } = window as unknown as { clawtrateFixture: Fixture };
        const invoke = fixture.invoke.bind(fixture);
        fixture.invoke = async (command) => {
          if (command.type === "changeBotAccount") throw new Error(why);
          return invoke(command);
        };
      }, why);
      await page
        .getByTestId("needs-subscription-line")
        .getByRole("button", { name: "Choose…" })
        .click();
      const sheet = page.getByTestId("runs-on");
      await sheet.getByRole("radio", { name: /^Codex/ }).click();
      await expect(sheet.getByRole("alert")).toHaveText(why);
      await expect(sheet).not.toContainText("from your next message");
      await picture(page, `works-on-arriving-away-dark-${size.name}.png`);
      await sheet.getByRole("button", { name: "Close" }).click();
      await expect(sheet).toHaveCount(0);

      await page.getByRole("button", { name: "Delete bot…" }).click();
      const dialog = page.getByTestId("delete-bot");
      const lead = dialog.locator("#b-delete-lead");
      await expect(lead).toHaveText(
        "This may be the only full copy of Otto. You can undo this for a few seconds after you delete Otto.",
      );
      await picture(page, `works-on-arriving-delete-dark-${size.name}.png`);
      // With its folder the bot goes for good.
      await dialog.getByRole("checkbox", { name: "Also remove this bot's folder" }).check();
      await expect(lead).toHaveText(
        "This may be the only full copy of Otto. Deleting it can't be undone.",
      );
      await picture(page, `works-on-arriving-delete-folder-dark-${size.name}.png`);
    });

    test("#7086: deleting a bot says its working files on another computer stay, with its folder kept or not", async ({
      page,
    }) => {
      await openFixture(page, PANE);
      await onEngine(page, { worksOn: "m-air", isDefault: false });
      await page.getByRole("button", { name: "Delete bot…" }).click();
      const dialog = page.getByTestId("delete-bot");
      const there = dialog
        .getByTestId("delete-stays")
        .getByText("Its working files on MacBook Air");
      await expect(there).toBeVisible();
      await dialog.getByRole("checkbox", { name: "Also remove this bot's folder" }).check();
      await expect(there).toBeVisible();
    });

    test("#2532: a chat whose computer disconnected has a grey mark in the bot list until it is opened, not a failed run's", async ({
      page,
    }) => {
      await openFixture(page, CHAT);
      await onEngine(page, { worksOn: "m-pro" });
      await page.evaluate(() => {
        const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
        clawtrateFixture.setState((state) => ({
          ...state,
          tasksByBot: {
            ...state.tasksByBot,
            otto: state.tasksByBot.otto!.map((task) =>
              task.title === "Weekly backup check"
                ? { ...task, status: "failed" as const, cutOff: true as const }
                : task,
            ),
          },
        }));
      });
      if (size.phone) await page.getByRole("button", { name: "Back to bots" }).click();
      const task = page.getByRole("button", {
        name: "Weekly backup check, disconnected",
        exact: true,
      });
      if (size.phone && !(await task.isVisible()))
        await page.getByRole("button", { name: "Otto's chats" }).click();
      await expect(task.locator(".glyph")).toHaveAttribute("data-state", "stopped");
      await picture(page, `works-on-disconnected-list-dark-${size.name}.png`);
    });

    test("#4485 F-046: a chat distinguishes a disconnected computer from a removed one and explains how to recover a waiting message", async ({
      page,
    }) => {
      await openFixture(page, `scene=run-queued&${OTTO_DISK}&panel=closed`);
      await onEngine(page, { worksOn: "m-pro" });
      await waitsFor(
        page,
        "m-pro",
        "Spare laptop disconnected. We couldn't confirm how this run ended. Check what Otto did before you send it again.",
      );
      const strip = page.getByTestId("status-strip");
      await expect(strip).toContainText("Spare laptop isn't connected");
      await expect(strip).toContainText("last seen 5:31 PM");
      await expect(strip.getByRole("button")).toHaveCount(0);
      await expect(page.getByTestId("shelf-row")).toContainText("Sends when Spare laptop is back");
      await expect(page.getByTestId("cut-off-note")).toHaveText(
        "Spare laptop disconnected. We couldn't confirm how this run ended. Check what Otto did before you send it again.",
      );
      if (size.name === "1440")
        await expect(page.locator('[data-key="agent:otto:disk-space"] .task-mark')).toHaveText(
          "Waiting",
        );
      await picture(page, `works-on-away-chat-dark-${size.name}.png`);

      const row = page.getByTestId("shelf-row");
      const here = MACHINES[0]!;
      await machinesNow(
        page,
        Array.from({ length: MAX_WORK_MACHINES }, (_, i) => ({
          ...here,
          id: String(i),
        })),
      );
      await expect(row).toContainText("Sends when it's done");
      await machinesNow(page, [{ ...here, id: "m-pro" }]);
      await expect(row).toContainText("Sends when it's done");
      await row.getByRole("button", { name: "Tell it now" }).focus();
      await machinesNow(page, []);
      const why =
        "That computer is no longer in your list. Edit this message to send it where the bot works now, or cancel it.";
      await expect(row.getByRole("status")).toHaveText(why);
      const edit = row.getByRole("button", { name: "Edit" });
      await expect(edit).toBeFocused();
      await expect(edit).toHaveAccessibleDescription(why);
      await expect(row.getByRole("button")).toHaveText(["Edit", "Cancel"]);
      await edit.blur();
      await picture(page, `works-on-removed-chat-dark-${size.name}.png`);
    });

    test("#9564: a message that waits for a computer with a long name says in full that it goes once that is back", async ({
      page,
    }) => {
      await openFixture(page, `scene=run-queued&${OTTO_DISK}&panel=closed`);
      await onEngine(page, { worksOn: "m-pro" });
      await waitsFor(page, "m-pro");
      const name = "The spare laptop in the garden room upstairs";
      await machinesNow(page, [{ ...MACHINES[2]!, name }]);
      const says = page.getByTestId("shelf-row").locator("b");
      await expect(says).toHaveText(`Sends when ${name} is back`);
      await settle(page);
      expect(
        await says.evaluate((each) => {
          const line = document.createRange();
          line.selectNodeContents(each);
          const end = [...line.getClientRects()].at(-1)!;
          const box = each.closest(".shelf-text")!.getBoundingClientRect();
          return end.right <= box.right && end.bottom <= box.bottom;
        }),
        "its end is in sight",
      ).toBe(true);
      await expect(page.getByTestId("shelf-row").getByRole("button")).toHaveText([
        "Edit",
        "Cancel",
      ]);
    });

    test("#2531: a chat whose bot works on a computer two have connected as says so and where to choose one, and its message waits", async ({
      page,
    }) => {
      await openFixture(page, `scene=run-queued&${OTTO_DISK}&access=admin&panel=closed`);
      await onEngine(page, { worksOn: "m-mini" });
      await waitsFor(page, "m-mini");
      const strip = page.getByTestId("status-strip");
      for (const connected of [false, true]) {
        await machinesNow(page, [{ ...MACHINES[0]!, connected, twoConnected: true }]);
        await expect(strip).toHaveText(
          "Two computers have connected as Mac mini, so Otto waits. Choose one in Settings › Computers.",
        );
        await expect(page.getByTestId("shelf-row")).toContainText("Waiting for Mac mini");
        if (size.name === "1440")
          await expect(page.locator('[data-key="agent:otto:disk-space"] .task-mark')).toHaveText(
            "Waiting",
          );
      }
      await expect(strip.getByRole("button")).toHaveCount(0);
      await picture(page, `works-on-two-chat-dark-${size.name}.png`);
    });

    test("#2531: the line on two computers shows whole on as many rows as it needs, and the chat scrolls clear of it", async ({
      page,
    }) => {
      const strip = page.getByTestId("status-strip");
      const chat = page.getByTestId("transcript");
      const first = chat.getByText("The media box has been slow all evening.");
      const toEnd = () =>
        chat.evaluate((each) => each.scrollHeight - each.scrollTop - each.clientHeight);
      /** The strip's rows and the room at its ends, and where the chat shows whole under it. */
      const drawn = async () => {
        await settle(page);
        return strip.evaluate((each) => {
          const box = each.getBoundingClientRect();
          const words = document.createRange();
          words.selectNodeContents(each.querySelector("strong")!);
          const lines = [...words.getClientRects()];
          const scroller = document.querySelector<HTMLElement>(".transcript")!;
          const top = scroller.getBoundingClientRect().top;
          return {
            rows: new Set(lines.map((line) => Math.round(line.top))).size,
            height: Math.round(box.height),
            cut: [each, ...each.querySelectorAll<HTMLElement>(".status-strip-text, strong")].some(
              (part) =>
                part.scrollWidth > part.clientWidth || part.scrollHeight > part.clientHeight,
            ),
            left: each.firstElementChild!.getBoundingClientRect().left - box.left,
            right: box.right - Math.max(...lines.map((line) => line.right)),
            bottom: box.bottom,
            clear: top + Number.parseFloat(getComputedStyle(scroller).scrollPaddingTop),
          };
        });
      };
      await openFixture(page, `scene=run-queued&${OTTO_DISK}&access=admin&panel=closed`);
      await onEngine(page, { worksOn: "m-mini" });
      await waitsFor(page, "m-mini");
      for (const { name, rows } of [
        { name: "Mac mini", rows: size.phone ? 2 : 1 },
        { name: LONG_NAME, rows: size.phone ? 3 : 1 },
      ]) {
        await chat.evaluate((each) => each.scrollTo(0, each.scrollHeight));
        await machinesNow(page, [{ ...MACHINES[0]!, name, twoConnected: true }]);
        await expect(strip).toHaveText(
          `Two computers have connected as ${name}, so Otto waits. Choose one in Settings › Computers.`,
        );
        const whole = await drawn();
        expect(whole).toMatchObject({ rows, cut: false });
        expect(whole.left).toBeCloseTo(13, 0);
        expect(whole.right).toBeGreaterThanOrEqual(12.5);
        if (rows === 1) expect(whole.right).toBeCloseTo(13, 0);
        expect(whole.clear - whole.bottom).toBeCloseTo(10, 0);
        // A chat at its end stays there, and its first message scrolls clear of the line.
        expect(await toEnd()).toBeLessThanOrEqual(1);
        if (name === LONG_NAME) await picture(page, `works-on-two-long-chat-dark-${size.name}.png`);
        await chat.evaluate((each) => each.scrollTo(0, 0));
        await settle(page);
        for (const each of [chat.locator(".task-line"), first])
          expect((await each.boundingBox())!.y).toBeGreaterThanOrEqual(whole.clear - 1);
        // Find brings its match there too.
        await chat.evaluate((each) => each.scrollTo(0, each.scrollHeight));
        await chat.focus();
        await page.keyboard.press("ControlOrMeta+F");
        await page.getByRole("textbox", { name: "Find in conversation" }).fill("slow all evening");
        await expect(page.getByTestId("find-bar").getByRole("status")).toHaveText("1 of 1");
        await settle(page);
        await expect(first).toBeInViewport();
        expect((await first.boundingBox())!.y).toBeGreaterThanOrEqual(whole.clear - 1);
        await page.keyboard.press("Escape");
      }
      // Beside the work pane the chat is narrower, and the line takes the rows it needs there.
      if (!size.phone) {
        await page.getByRole("button", { name: "Show work panel" }).click();
        await expect.poll(async () => (await drawn()).rows).toBe(2);
        const beside = await drawn();
        expect(beside.cut).toBe(false);
        expect(beside.right).toBeGreaterThanOrEqual(12.5);
        expect(beside.clear - beside.bottom).toBeCloseTo(10, 0);
        // Find left it a little above its end, where "Jump to latest" hangs on a row of height.
        await chat.evaluate((each) => each.scrollTo(0, each.scrollHeight));
        await picture(page, `works-on-two-long-pane-dark-${size.name}.png`);
      }
      // Any other line stays on its one row, the chat keeps its usual room, and what is read there
      // stays where it was.
      const read = chat.getByText("The usual suspects on a media box, largest first:");
      await read.evaluate((each) => each.scrollIntoView({ block: "center" }));
      await settle(page);
      const place = (await read.boundingBox())!.y;
      await machinesNow(page, [{ ...MACHINES[0]!, connected: false }]);
      await expect(strip).toContainText("Mac mini isn't connected");
      const other = await drawn();
      expect(other).toMatchObject({ rows: 1, height: 34 });
      expect(other.clear - other.bottom).toBeCloseTo(10, 0);
      expect(Math.abs((await read.boundingBox())!.y - place)).toBeLessThanOrEqual(1);
    });

    test("#2531: Works on, Runs on and the sheet that moves a bot say that two computers have connected as one, and Move stays off", async ({
      page,
    }) => {
      await openFixture(page, PANE);
      await onEngine(page, { worksOn: "m-air" });
      await machinesNow(
        page,
        MACHINES.map((each) => ({ ...each, twoConnected: true as const })),
      );
      const tab = page.getByTestId("bot-settings");
      await expect(tab.locator('[data-bs="subscription"]')).toContainText(
        "Two computers have connected as MacBook Air",
      );
      // That computer's models aren't known yet: the line under the menu comes a moment later.
      await expect(tab.getByTestId("models-unknown")).toBeVisible();
      await tab.getByTestId("works-on").click();
      for (const { name } of MACHINES)
        await expect(page.getByRole("menuitemradio", { name: new RegExp(`^${name}`) })).toHaveText(
          `${name}Two computers have connected as ${name}`,
        );
      await picture(page, `works-on-two-menu-dark-${size.name}.png`);
      await page.keyboard.press("Escape");
      const sheet = await chooseMachine(page, "Mac mini");
      await expect(sheet.locator(".b-hint")).toHaveText("Two computers have connected as Mac mini");
      await expect(sheet.getByRole("radio")).toHaveCount(0);
      await expect(sheet.getByTestId("move-bot-confirm")).toBeDisabled();
      await picture(page, `works-on-two-move-dark-${size.name}.png`);
    });
  });
}
