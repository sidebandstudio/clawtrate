// T3 Code in Settings › Connections and its owner's cards, dark, at 1440 and at phone width: its row
// with the switch, beside other rows and alone, on a device that may not turn it, with the way to
// mark that one as the owner's where it can be, and how it is added where it isn't there (apps/desktop/src/fixture/t3code.ts); and the cards that ask before a
// bot reaches it, on the owner's device and on another; and the card in the chat once the engine
// asks what became of the thread, with the message that says so. How that card looks before is in
// cards.visual.spec.ts.
import { test, type Page } from "@playwright/test";
import type { ClawtrateState, Transcript } from "../packages/core/src/index.ts";
import type { AgentRequest } from "../packages/engine/src/wire/frames.ts";
import { message, request, turn, folded } from "../apps/desktop/src/fixture/engine-task.ts";
import {
  contextFor,
  expect,
  NOW,
  openFixture,
  OTTO_DISK,
  picture,
  settingsPage,
  SIZES,
} from "./fixture.ts";
import { OPEN, TASK, onEngine, type Fixture } from "./link-chips-helpers.ts";

const AT = NOW.getTime();
const LINE = "Lets every bot read your T3 Code threads, write in them and start new ones.";
const OWNER_ONLY = "Only the owner can turn this on or off.";

async function connections(page: Page, scene: string, others = "&connections=on&google=mail") {
  await openFixture(
    page,
    `scene=main&${OTTO_DISK}&panel=closed&engine=on${others}&t3code=${scene}`,
  );
  await page.keyboard.press("ControlOrMeta+,");
  await settingsPage(page).getByRole("button", { name: "Connections", exact: true }).click();
  await expect(page.locator("#b-section-title")).toBeVisible();
}

/** What the page asked the engine for about T3 Code. */
const asked = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.sent.flatMap((each) =>
      each.type === "setT3Code" ? [each.on] : [],
    ),
  );

const SWITCH_CARD =
  "Let your bots use T3 Code on studio?\nEvery bot can then read your threads there, write in them and start new ones. You can turn this off under Connections.";
const SEND_CARD =
  "Send a message to the T3 Code thread “Weekly check”?\nIt runs with the access that thread has in T3 Code.";

/** Otto's task with one open card of the engine's for its owner, on a connection with `you`. */
async function ownersCard(page: Page, asks: Partial<AgentRequest>, may: boolean) {
  const transcript = folded(
    TASK,
    "otto",
    {
      messages: [
        message({
          id: "asked",
          role: "person",
          text: "Ask the weekly check thread to skip machines that are asleep.",
          createdAt: AT - 60_000,
          ordinal: 1,
        }),
      ],
      turns: [turn({ id: "turn-1", messageId: "asked", createdAt: AT - 60_000 })],
      requests: [
        request({
          id: "t3code-1",
          turnId: "turn-1",
          kind: "approval",
          prompt: SEND_CARD,
          options: [
            { id: "allow_once", label: "Allow" },
            { id: "decline", label: "Don't allow" },
          ],
          createdAt: AT - 50_000,
          byOwner: true,
          t3Code: "send",
          you: { answer: may, decline: true },
          ...asks,
        }),
      ],
    },
    AT,
  );
  await openFixture(page, OPEN);
  await onEngine(page);
  await page.evaluate(
    ({ task, transcript, may }) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state: ClawtrateState) => ({
        ...state,
        connection: {
          ...state.connection,
          scopes: ["read", "operate", "manage", ...(may ? ["owner"] : [])],
          computer: may ? "this Mac" : "studio",
          canApprove: true,
        },
        transcripts: {
          ...state.transcripts,
          [task]: {
            ...state.transcripts[task]!,
            ...transcript,
            sessionKey: task,
          } as Transcript,
        },
      }));
    },
    { task: TASK, transcript, may },
  );
  return page.getByTestId("transcript").getByTestId("approval-card");
}

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`T3 Code at ${size.name}`, () => {
    test.use(contextFor(size));

    test("#48: its row turns on with one press and one write, beside the other rows", async ({
      page,
    }) => {
      await connections(page, "found");
      await expect(page.getByTestId("settings").getByText(LINE)).toBeVisible();
      const press = page.getByTestId("t3-code-switch");
      await expect(press).not.toBeChecked();
      await press.click();
      await expect(press).toBeChecked();
      expect(await asked(page)).toEqual([true]);
      await picture(page.getByTestId("settings"), `t3-code-row-on-dark-${size.name}.png`);
    });

    test("#48: alone on the page it still has its row", async ({ page }) => {
      await connections(page, "on", "");
      await expect(page.getByTestId("t3-code-switch")).toBeChecked();
      await picture(page.getByTestId("settings"), `t3-code-row-alone-dark-${size.name}.png`);
    });

    test("#48: turned off where T3 Code is gone, its row goes", async ({ page }) => {
      await connections(page, "gone");
      await expect(page.getByRole("link", { name: "Get T3 Code" })).toHaveAttribute(
        "href",
        "https://t3.codes/",
      );
      await page.getByTestId("t3-code-switch").click();
      await expect(page.getByTestId("t3-code-switch")).toHaveCount(0);
      expect(await asked(page)).toEqual([false]);
    });

    test("#48: a device that may not turn it shows how it stands and why", async ({ page }) => {
      await connections(page, "elsewhere");
      const row = page.getByTestId("t3-code");
      await expect(row).toContainText(OWNER_ONLY);
      await expect(row).toContainText("On");
      await expect(page.getByTestId("t3-code-switch")).toHaveCount(0);
      await picture(page.getByTestId("settings"), `t3-code-row-elsewhere-dark-${size.name}.png`);
    });

    test("#9081: T3 Code says when no device can be marked on the computer", async ({ page }) => {
      await connections(page, "elsewhere", "&connections=none");
      await page.evaluate(() => {
        const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
        clawtrateFixture.setState((state: ClawtrateState) => ({
          ...state,
          connection: { ...state.connection, computer: "Studio", noDeviceMark: true },
        }));
      });
      await expect(page.getByTestId("t3-code")).toContainText(
        `${OWNER_ONLY} No device can be marked as yours on Studio yet.`,
      );
      await picture(page.getByTestId("settings"), `t3-code-row-unavailable-dark-${size.name}.png`);
    });

    test("#4146: a device that can be marked as the owner's has the way there, and back, by the keyboard", async ({
      page,
    }) => {
      await openFixture(
        page,
        `scene=main&${OTTO_DISK}&panel=closed&engine=on&other=connected&t3code=elsewhere`,
      );
      await page.evaluate(() => {
        type Host = Fixture & { invoke(command: { type: string }): Promise<unknown> };
        const { clawtrateFixture: fixture } = window as unknown as { clawtrateFixture: Host };
        const invoke = fixture.invoke.bind(fixture);
        fixture.invoke = (command) => {
          const mine = fixture.getState().connection.ownersDevice === true;
          if (command.type === "ownMark")
            return Promise.resolve(mine ? { kind: "mine" } : { kind: "offered", by: "terminal" });
          if (command.type === "lookT3Code" && mine) return Promise.resolve({ found: true });
          return invoke(command);
        };
        fixture.setState((state: ClawtrateState) => ({
          ...state,
          t3Code: false,
          connection: {
            ...state.connection,
            otherComputer: {
              ...{ name: "studio", host: "studio.example.net" },
              ...{ current: true, here: "this Mac" },
            },
          },
        }));
      });
      await page.keyboard.press("ControlOrMeta+,");
      const settings = settingsPage(page);
      await settings.getByRole("button", { name: "Connections", exact: true }).click();
      const row = page.getByTestId("t3-code");
      await expect(row).toContainText(`${OWNER_ONLY} If that's you, mark this Mac as yours first.`);
      const mark = row.getByRole("button", { name: "Mark this Mac as yours" });
      await expect(mark).toHaveText("Mark as yours");
      await picture(page.getByTestId("settings"), `t3-code-row-markable-dark-${size.name}.png`);
      const own = settings.getByTestId("own-mark").getByRole("button");
      await mark.focus();
      await page.keyboard.press("Enter");
      await expect(own).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(mark).toBeFocused();
      // Marked this time: Back leads to the switch it was for.
      await page.keyboard.press("Enter");
      await expect(own).toBeFocused();
      await page.evaluate(() => {
        const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
        clawtrateFixture.setState((state) => ({
          ...state,
          connection: { ...state.connection, ownersDevice: true, marksTold: 1 },
        }));
      });
      await expect(own).toHaveText("Not mine");
      await settings.getByRole("button", { name: "Back to Connections" }).focus();
      await page.keyboard.press("Enter");
      await expect(page.getByTestId("t3-code-switch")).toBeFocused();
      await page.keyboard.press("Space");
      await expect(page.getByTestId("t3-code-switch")).toBeChecked();
    });

    test("#48: where it isn't there it has no row, and Add an app says how it is added", async ({
      page,
    }) => {
      await connections(page, "missing");
      await expect(page.getByTestId("t3-code")).toHaveCount(0);
      await expect(page.getByTestId("t3-code-switch")).toHaveCount(0);
      await page.getByRole("button", { name: "Add app" }).click();
      const dialog = page.getByTestId("connections-add");
      await expect(dialog.getByTestId("t3-code-missing")).toContainText(
        "Clawtrate couldn’t find T3 Code on studio.",
      );
      const get = dialog.getByRole("link", { name: "Get T3 Code" });
      await expect(get).toHaveAttribute("href", "https://t3.codes/");
      await expect(get).toHaveAttribute("target", "_blank");
      await picture(dialog, `t3-code-add-dark-${size.name}.png`);
    });

    for (const [scene, word] of [
      ["t3-working", "Working"],
      ["t3-waiting", "Waiting for you"],
      ["t3-finished", "Finished"],
      ["t3-run-failed", "Failed"],
      ["t3-run-stopped", "Stopped"],
      ["t3-expired", "Sent"],
    ] as const)
      test(`#49: the card of a thread the engine asks about, ${scene}: one word, folded and open`, async ({
        page,
      }) => {
        await openFixture(page, `scene=${scene}`);
        const card = page.getByTestId("t3-card");
        await expect(card.locator("summary .state")).toHaveText(word);
        await expect(card.locator("button, a")).toHaveCount(0);
        await picture(card, `t3-code-${scene}-folded-dark-${size.name}.png`);
        await card.locator("summary").click();
        await picture(card, `t3-code-${scene}-dark-${size.name}.png`);
      });

    test("#49: the news of a thread is a message from T3 Code, with its own mark", async ({
      page,
    }) => {
      await openFixture(page, "scene=t3-heard");
      const line = page.getByTestId("received-card");
      await expect(line.locator("summary")).toContainText("Message from");
      await expect(line.locator(".peer-line-who")).toHaveText("T3 Code");
      await expect(line.locator("summary .agent-mark svg")).toBeVisible();
      await expect(line.locator("summary .avatar")).toHaveCount(0);
      await picture(line, `t3-code-heard-folded-dark-${size.name}.png`);
      await line.locator("summary").click();
      await expect(line).toContainText("a test covers it.");
      await picture(line, `t3-code-heard-dark-${size.name}.png`);
    });

    for (const [name, asks, may] of [
      ["send", { text: "Skip machines that are asleep.\n\nLeave the report as it is." }, true],
      [
        "send-long",
        { text: Array.from({ length: 60 }, (_, at) => `${at + 1}. Skip this one.`).join("\n") },
        true,
      ],
      ["send-elsewhere", { text: "Skip machines that are asleep." }, false],
      [
        "switch",
        {
          prompt: SWITCH_CARD,
          t3Code: undefined,
          options: [
            { id: "allow_once", label: "Allow" },
            { id: "decline", label: "Not now" },
          ],
        },
        true,
      ],
    ] as const)
      test(`#50: the owner's card, ${name}: the question first, then what a yes allows`, async ({
        page,
      }) => {
        const card = await ownersCard(page, asks as Partial<AgentRequest>, may);
        const [question, allows] = (name === "switch" ? SWITCH_CARD : SEND_CARD).split("\n");
        await expect(card.locator(".request-title")).toHaveText(question!);
        await expect(card.getByText(allows!, { exact: true })).toBeVisible();
        await expect(card.locator("[data-decision=allow-once]")).toHaveCount(may ? 1 : 0);
        await expect(card.locator("[data-decision=deny]")).toHaveText(
          name === "switch" ? "Not now" : "Don't allow",
        );
        // What a yes sends is on the card itself, whole, with nothing to open.
        const message = card.getByRole("article", { name: "The message" });
        if ("text" in asks) await expect(message.locator(".mail-body")).toHaveText(asks.text);
        else await expect(message).toHaveCount(0);
        // A long one scrolls inside, so the buttons stay near.
        if (name === "send-long")
          expect(
            await message
              .locator(".mail-body")
              .evaluate((body) => body.scrollHeight > body.clientHeight && body.clientHeight < 500),
          ).toBe(true);
        await expect(card.getByText("Details")).toHaveCount(0);
        await picture(card, `t3-code-card-${name}-dark-${size.name}.png`);
      });
  });
}
