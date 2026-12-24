// A chat link that came before its computer connected, and what the person does meanwhile (#103).
// The page is a real one, with the real message field: what they press and type is what counts.
import { test, type Page } from "@playwright/test";
import type { BotHome, BridgeCommand, ClawtrateState } from "../packages/core/src/index.ts";
import { BUDGET } from "../tools/budget-page.ts";
import {
  contextFor,
  expect,
  openFixture,
  OTTO_DISK,
  settingsPage,
  settle,
  showList,
  SIZES,
} from "./fixture.ts";
import { timesSaid, watchLiveRegions } from "./live-regions.ts";

const STUDIO = "0f1e2d3c-4b5a-4968-8776-655443322110";
const TASK = "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d";
type Window = {
  clawtrateFixture: {
    getState(): ClawtrateState;
    setState(change: (state: ClawtrateState) => ClawtrateState): void;
    invoke(command: BridgeCommand): Promise<unknown>;
    sent: BridgeCommand[];
    openLink(raw: string): void;
  };
  /** Studio or Lab connects, or drops again. */
  machine(id: string, connected: boolean): void;
  clawtrateNotifications: {
    choose(target: {
      gatewayId: string;
      botId: string;
      taskKey: string;
      sessionId: string;
      card: null;
    }): void;
  };
};

/**
 * This Mac in use, with Studio and Lab as the host lists them when the app starts: no engine id
 * and no bots until each connects. Lab is there from the start with `lab`. `more` adds to the
 * fixture's query, and `scene` is the fixture's scene for This Mac.
 */
async function cold(page: Page, lab = false, more = "", scene = "main") {
  await openFixture(page, `scene=${scene}&${OTTO_DISK}&panel=closed&engine=on&access=admin${more}`);
  await page.evaluate(
    ({ STUDIO, TASK, lab }) => {
      const at = window as unknown as Window;
      const fixture = at.clawtrateFixture;
      const state = fixture.getState();
      const bots = state.bots.filter((bot) => bot.id === "otto" || bot.id === "pip");
      const tasksByBot = { otto: state.tasksByBot.otto!, pip: state.tasksByBot.pip! };
      const here: BotHome = {
        id: "here",
        name: "This Mac",
        kind: "here",
        current: true,
        connected: true,
        gatewayId: state.connection.gatewayId,
        bots,
        tasksByBot,
      };
      const other = (id: string, name: string, gatewayId: string): BotHome => ({
        ...here,
        id,
        name,
        kind: "code",
        current: false,
        gatewayId,
        tasksByBot: {
          ...tasksByBot,
          otto: tasksByBot.otto.map((task) =>
            task.key.endsWith("disk-space")
              ? { ...task, key: TASK, title: `${name} storage` }
              : task,
          ),
        },
      });
      const others = [
        other("studio", "Studio", STUDIO),
        other("lab", "Lab", "55555555-5555-4555-8555-555555555555"),
      ];
      const away = (home: BotHome): BotHome => ({
        ...home,
        connected: false,
        gatewayId: null,
        bots: [],
        tasksByBot: {},
      });
      fixture.setState((now) => ({
        ...now,
        bots,
        tasksByBot,
        botHomeId: here.id,
        botHomes: [here, ...others.map((home) => (home.id === "lab" && lab ? home : away(home)))],
        connection: { ...now.connection, engine: true, computer: here.name },
      }));
      at.machine = (id, connected) =>
        fixture.setState((now) => ({
          ...now,
          botHomes: now.botHomes!.map((home) => {
            const whole = others.find((each) => each.id === id && home.id === id);
            if (!whole) return home;
            return connected ? { ...whole, current: home.current } : { ...home, connected };
          }),
        }));
      const { invoke } = fixture;
      fixture.invoke = async (command) => {
        if (command.type !== "useBotHome") return invoke(command);
        fixture.sent.push(command);
        const home = fixture.getState().botHomes!.find((each) => each.id === command.homeId);
        if (!home?.connected) return false;
        fixture.setState((now) => {
          const connection = {
            ...now.connection,
            gatewayId: home.gatewayId!,
            computer: home.name,
            status: "connected" as const,
          };
          const { gatewayId, target, connectedAt } = connection;
          const read = { gatewayId, target, connectedAt };
          return {
            ...now,
            connection,
            discovery: { ...now.discovery, botsRead: read, tasksRead: read },
            botHomes: now.botHomes!.map((each) => ({ ...each, current: each.id === home.id })),
            botHomeId: home.id,
            bots: home.bots,
            tasksByBot: home.tasksByBot,
          };
        });
        return true;
      };
    },
    { STUDIO, TASK, lab },
  );
}

const link = (page: Page, text = "Check%20the%20backups") =>
  page.evaluate(
    (raw) => (window as unknown as Window).clawtrateFixture.openLink(raw),
    `clawtrate://chat?bot=otto&gateway=${STUDIO}&task=${TASK}&text=${text}`,
  );
const connects = (page: Page, id: string, afterMs = 0) =>
  page.evaluate(
    ({ id, afterMs }) =>
      void setTimeout(() => (window as unknown as Window).machine(id, true), afterMs),
    { id, afterMs },
  );
const drops = (page: Page, id: string) =>
  page.evaluate((id) => (window as unknown as Window).machine(id, false), id);
/** The computers the window was asked to move to, and what was sent to a bot. */
const asked = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as Window).clawtrateFixture.sent.flatMap((command) =>
      command.type === "useBotHome"
        ? [command.homeId]
        : command.type === "sendMessage"
          ? [`${command.key}: ${command.text}`]
          : [],
    ),
  );

const notice = (page: Page) => page.getByTestId("rail-notice");
const openIt = (page: Page) => notice(page).getByRole("button", { name: "Open", exact: true });
const input = (page: Page) => page.locator(".composer-input");
const title = (page: Page) => page.locator(".title-pill");
const row = (page: Page, bot: string, machine: string) =>
  page
    .getByTestId("bot")
    .and(page.getByRole("button", { name: new RegExp(`^${bot}, .*${machine}`) }));
const WAITS = "A link is waiting for its computer.";
const READY = "Open your link's chat on Studio?";

test("#103: a link that waited while nobody touched the window opens by itself, its words unsent", async ({
  page,
}) => {
  await cold(page);
  await input(page).fill("Local draft");
  await link(page);
  await expect(notice(page)).toHaveText(WAITS);
  await connects(page, "studio");
  await expect(title(page)).toHaveAccessibleName(/^Otto, Studio/);
  await expect(input(page)).toHaveValue("Check the backups");
  await expect(notice(page)).toHaveText(/Link text added to your draft\. Nothing was sent\./);
  expect(await asked(page)).toEqual(["studio"]);
  await row(page, "Otto", "This Mac").click();
  await expect(input(page)).toHaveValue("Local draft");
});

test("#103: a sentence typed while a link waits goes to the bot it was written to", async ({
  page,
}) => {
  const sentence = "Please delete the old logs on this Mac today";
  await cold(page);
  await link(page);
  await expect(notice(page)).toHaveText(WAITS);
  // Studio connects partway through the sentence.
  await connects(page, "studio", 600);
  await input(page).click();
  await input(page).pressSequentially(sentence, { delay: 40 });
  await expect(input(page)).toHaveValue(sentence);
  await expect(notice(page)).toContainText(READY);
  await expect(input(page)).toBeFocused();
  await expect(title(page)).toHaveAccessibleName(/^Otto(?!.*Studio)/);
  await page.keyboard.press("Enter");
  await expect(input(page)).toHaveValue("");
  expect(await asked(page)).toEqual([`agent:otto:disk-space: ${sentence}`]);

  // Open takes the link's words to its chat, and the keyboard with them. They wait there, unsent.
  await openIt(page).click();
  await expect(title(page)).toHaveAccessibleName(/^Otto, Studio/);
  await expect(input(page)).toHaveValue("Check the backups");
  await expect(input(page)).toBeFocused();
  await expect(openIt(page)).toHaveCount(0);
  expect(await asked(page)).toEqual([`agent:otto:disk-space: ${sentence}`, "studio"]);
});

const LINKED = "Check the backups";
/** What was sent to a bot, without the task's key. */
const sent = async (page: Page) =>
  (await asked(page)).flatMap((each) => (each.includes(": ") ? [each.replace(/^.*?: /, "")] : []));
/** The key that is down goes on repeating. */
const repeats = async (page: Page, key: string) => {
  for (let count = 0; count < 3; count++) await page.keyboard.down(key);
  await settle(page);
};
/** The page sees a key's repeats and its release, and no first press, as if that went to another app. */
async function repeatsAlone(page: Page, key: "Enter" | " ", command = false) {
  const enter = key === "Enter";
  const at = { key, code: enter ? key : "Space", windowsVirtualKeyCode: enter ? 13 : 32 };
  const mac = await page.evaluate(() => /Mac/.test(navigator.platform));
  const modifiers = !command ? 0 : mac ? 4 : 2;
  const seen = page.evaluate(
    () =>
      new Promise<boolean>((resolve) =>
        window.addEventListener("keydown", (event) => resolve(event.repeat), {
          capture: true,
          once: true,
        }),
      ),
  );
  await settle(page);
  const cdp = await page.context().newCDPSession(page);
  const text = enter ? "\r" : " ";
  for (let count = 0; count < 3; count++)
    await cdp.send("Input.dispatchKeyEvent", {
      ...at,
      type: "keyDown",
      text,
      autoRepeat: true,
      modifiers,
    });
  await cdp.send("Input.dispatchKeyEvent", { ...at, type: "keyUp", modifiers });
  expect(await seen, "the first key the page sees is a repeat").toBe(true);
}
/** Nothing but `before` was sent, the link's words are still there, and a new Enter sends them. */
async function waitsForANewPress(page: Page, before: string[] = []) {
  await settle(page);
  expect(await sent(page)).toEqual(before);
  await expect(input(page)).toHaveValue(LINKED);
  await input(page).focus();
  await page.keyboard.press("Enter");
  await expect.poll(() => sent(page)).toEqual([...before, LINKED]);
}
/** Studio's chat on screen, opened by a link whose words were then cleared. */
async function onStudio(page: Page) {
  await cold(page);
  await connects(page, "studio");
  await link(page);
  await expect(title(page)).toHaveAccessibleName(/^Otto, Studio/);
  await expect(input(page)).toHaveValue(LINKED);
  await input(page).fill("");
}
/** Moving to another computer takes until `arrive`. */
const slowMove = async (page: Page) => {
  await page.evaluate(() => {
    const at = window as unknown as Window & { arrive(): void };
    const { invoke } = at.clawtrateFixture;
    const arrived = new Promise<void>((resolve) => (at.arrive = resolve));
    at.clawtrateFixture.invoke = async (command) => {
      if (command.type === "useBotHome") await arrived;
      return invoke(command);
    };
  });
  return () => page.evaluate(() => (window as unknown as { arrive(): void }).arrive());
};

test("#103: Enter still held after Open leaves the link's words unsent", async ({ page }) => {
  await cold(page);
  await link(page);
  await expect(notice(page)).toHaveText(WAITS);
  await input(page).click();
  await connects(page, "studio");
  await openIt(page).focus();
  await page.keyboard.down("Enter");
  await expect(input(page)).toHaveValue(LINKED);
  await expect(input(page)).toBeFocused();
  await repeats(page, "Enter");
  await page.keyboard.up("Enter");
  await waitsForANewPress(page);
});

for (const inField of [true, false])
  test(`#103: Enter still held after Open sends nothing when the chat comes later, ${inField ? "with the keyboard in the field" : "with the keyboard elsewhere"}`, async ({
    page,
  }) => {
    await cold(page);
    const arrive = await slowMove(page);
    await link(page);
    await expect(notice(page)).toHaveText(WAITS);
    await input(page).fill("Local draft");
    await connects(page, "studio");
    await openIt(page).focus();
    await page.keyboard.down("Enter");
    await expect(input(page)).toBeFocused();
    await repeats(page, "Enter");
    await expect(input(page)).toHaveValue("Local draft");
    if (!inField) await input(page).blur();
    await arrive();
    await expect(title(page)).toHaveAccessibleName(/^Otto, Studio/);
    await expect(input(page)).toHaveValue(LINKED);
    await expect(input(page)).toBeFocused();
    await repeats(page, "Enter");
    await page.keyboard.up("Enter");
    await waitsForANewPress(page);
  });

test("#103: Enter still held after sending a message leaves a link's words unsent", async ({
  page,
}) => {
  await cold(page);
  await connects(page, "studio");
  await input(page).fill("Mine");
  await page.keyboard.down("Enter");
  await expect.poll(() => sent(page)).toEqual(["Mine"]);
  await link(page);
  await expect(input(page)).toHaveValue(LINKED);
  await expect(input(page)).toBeFocused();
  await repeats(page, "Enter");
  await page.keyboard.up("Enter");
  await waitsForANewPress(page, ["Mine"]);
});

for (const inField of [true, false])
  test(`#103: Cmd/Ctrl+Enter still held leaves a link's words unsent, ${inField ? "in the field" : "outside the field"}`, async ({
    page,
  }) => {
    await cold(page);
    await connects(page, "studio");
    await input(page).fill("Mine");
    await input(page).blur();
    await page.keyboard.down("ControlOrMeta");
    await page.keyboard.down("Enter");
    await expect.poll(() => sent(page)).toEqual(["Mine"]);
    await link(page);
    await expect(input(page)).toHaveValue(LINKED);
    await expect(input(page)).toBeFocused();
    if (!inField) await input(page).blur();
    await repeats(page, "Enter");
    await page.keyboard.up("Enter");
    expect(await sent(page)).toEqual(["Mine"]);
    await expect(input(page)).toHaveValue(LINKED);
    await page.keyboard.press("Enter");
    await page.keyboard.up("ControlOrMeta");
    await expect.poll(() => sent(page)).toEqual(["Mine", LINKED]);
  });

for (const { name, key, command, place } of [
  { name: "Enter in the field", key: "Enter", command: false, place: "field" },
  { name: "Cmd/Ctrl+Enter outside the field", key: "Enter", command: true, place: "page" },
  { name: "Enter on Send", key: "Enter", command: false, place: "send" },
  { name: "Space on Send", key: " ", command: false, place: "send" },
  { name: "Enter in the How to send menu", key: "Enter", command: false, place: "menu" },
  { name: "Space in the How to send menu", key: " ", command: false, place: "menu" },
] as const)
  test(`#103: repeats with no first press send nothing: ${name}`, async ({ page }) => {
    await onStudio(page);
    await link(page);
    await expect(input(page)).toHaveValue(LINKED);
    await expect(input(page)).toBeFocused();
    if (place === "page") await input(page).blur();
    if (place === "send" || place === "menu") await page.getByTestId("send").focus();
    if (place === "menu") {
      await page.keyboard.press("Shift+F10");
      await expect(page.getByRole("menuitem", { name: "Send", exact: true })).toBeFocused();
    }
    await repeatsAlone(page, key, command);
    await settle(page);
    expect(await sent(page)).toEqual([]);
    await expect(input(page)).toHaveValue(LINKED);
    // The same key pressed anew there sends.
    if (command) await page.keyboard.press("ControlOrMeta+Enter");
    else await page.keyboard.press(key);
    await expect.poll(() => sent(page)).toEqual([LINKED]);
  });

for (const key of ["Enter", "Space"])
  for (const from of ["Send", "the How to send menu"])
    test(`#103: ${key} still held on ${from} leaves a link's words unsent`, async ({ page }) => {
      await onStudio(page);
      await input(page).fill("Mine");
      const send = page.getByTestId("send");
      await send.focus();
      if (from !== "Send") {
        await page.keyboard.press("Shift+F10");
        await expect(page.getByRole("menuitem", { name: "Send", exact: true })).toBeFocused();
      }
      await page.keyboard.down(key);
      // Enter acts as it goes down. Space acts as it is let go, if the keyboard is still there.
      const before = key === "Enter" ? ["Mine"] : [];
      await expect.poll(() => sent(page)).toEqual(before);
      await link(page);
      await expect(input(page)).toHaveValue(key === "Enter" ? LINKED : `Mine\n\n${LINKED}`);
      await expect(input(page)).toBeFocused();
      if (key === "Enter") await repeats(page, key);
      await page.keyboard.up(key);
      await settle(page);
      expect(await sent(page)).toEqual(before);
      await page.keyboard.press("Enter");
      await expect
        .poll(() => sent(page))
        .toEqual(key === "Enter" ? ["Mine", LINKED] : [`Mine\n\n${LINKED}`]);
    });

for (const by of ["mouse", "touch", "screen reader"] as const)
  test(`#5002: a mouse press on Send from before a link's words came sends nothing; a new one by ${by} sends`, async ({
    page,
  }) => {
    await onStudio(page);
    await input(page).fill("Mine");
    const send = page.getByTestId("send");
    const box = (await send.boundingBox())!;
    const middle = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    await page.mouse.move(middle.x, middle.y);
    await page.mouse.down();
    await link(page);
    await expect(input(page)).toHaveValue(`Mine\n\n${LINKED}`);
    await page.mouse.up();
    await settle(page);
    expect(await sent(page)).toEqual([]);
    if (by === "mouse") await send.click();
    else if (by === "touch") {
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [middle] });
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    }
    // A screen reader presses with a click alone: no pointer goes down before it.
    else await send.dispatchEvent("click");
    await expect.poll(() => sent(page)).toEqual([`Mine\n\n${LINKED}`]);
  });

test("#5002: a click on Send that counts as one, with no pointer down before it, sends a link's words", async ({
  page,
}) => {
  await onStudio(page);
  await link(page);
  await expect(input(page)).toHaveValue(LINKED);
  // As some screen readers click: a click of one, with no press here before it.
  await page.getByTestId("send").dispatchEvent("click", { detail: 1 });
  await expect.poll(() => sent(page)).toEqual([LINKED]);
});

test("#103: Enter held on How to send opens its menu and sends nothing", async ({ page }) => {
  await openFixture(page, `scene=run-working&${OTTO_DISK}&panel=closed&engine=on`);
  await input(page).fill("Mine");
  await page.getByRole("button", { name: "How to send: Now" }).focus();
  await page.keyboard.down("Enter");
  const menu = page.getByRole("menu", { name: "How to send" });
  await expect(menu).toBeVisible();
  await repeats(page, "Enter");
  await page.keyboard.up("Enter");
  await settle(page);
  await expect(menu).toBeVisible();
  await expect(input(page)).toHaveValue("Mine");
  expect(await sent(page)).toEqual([]);
});

test("#103: Shift+Enter held adds lines to a link's words, and an input method's Enter sends nothing", async ({
  page,
}) => {
  await onStudio(page);
  await link(page);
  await expect(input(page)).toHaveValue(LINKED);
  await page.keyboard.down("Shift");
  await page.keyboard.down("Enter");
  await page.keyboard.down("Enter");
  await page.keyboard.up("Enter");
  await page.keyboard.up("Shift");
  await expect(input(page)).toHaveValue(`${LINKED}\n\n`);

  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.imeSetComposition", { text: "に", selectionStart: 1, selectionEnd: 1 });
  await cdp.send("Input.dispatchKeyEvent", {
    type: "rawKeyDown",
    key: "Enter",
    code: "Enter",
    windowsVirtualKeyCode: 229,
  });
  await cdp.send("Input.insertText", { text: "に" });
  await settle(page);
  expect(await sent(page)).toEqual([]);
  await expect(input(page)).toHaveValue(`${LINKED}\n\nに`);
  await page.keyboard.press("Enter");
  await expect.poll(() => sent(page)).toEqual([`${LINKED}\n\nに`]);
});

test("#103: Cmd/Ctrl+Enter an input method takes in a quote's comment leaves a link's words unsent", async ({
  page,
}) => {
  await onStudio(page);
  const said = "The backups ran at noon.";
  await page.evaluate(
    ({ TASK, said }) => {
      const fixture = (window as unknown as Window).clawtrateFixture;
      fixture.setState((state) => ({
        ...state,
        connection: { ...state.connection, replyQuotes: true },
        transcripts: {
          ...state.transcripts,
          [TASK]: {
            ...state.transcripts["agent:otto:disk-space"]!,
            runs: [],
            items: [
              {
                id: "said",
                messageId: "said",
                role: "assistant",
                timestamp: Date.now(),
                model: null,
                blocks: [{ kind: "text", text: said, messageId: "said" }],
              },
            ],
          },
        },
      }));
    },
    { TASK, said },
  );
  await link(page);
  await expect(input(page)).toHaveValue(LINKED);
  await page.locator('[data-message="said"] .md p').selectText();
  await page.getByRole("button", { name: "Quote", exact: true }).click();
  const comment = page.getByPlaceholder("Add an optional comment…");
  await expect(comment).toBeFocused();

  const mac = await page.evaluate(() => /Mac/.test(navigator.platform));
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.imeSetComposition", { text: "に", selectionStart: 1, selectionEnd: 1 });
  // 229: the input method took the key. 13: it let the key through while it still composes.
  for (const windowsVirtualKeyCode of [229, 13]) {
    await cdp.send("Input.dispatchKeyEvent", {
      type: "rawKeyDown",
      key: "Enter",
      code: "Enter",
      windowsVirtualKeyCode,
      modifiers: mac ? 4 : 2,
    });
    await settle(page);
    expect(await sent(page)).toEqual([]);
    await expect(input(page)).toHaveValue(LINKED);
    await expect(comment).toHaveValue("に");
  }

  // Pressed anew once the comment is written, it does what it did: nothing in the comment while
  // the draft has words, and outside it the draft goes.
  await cdp.send("Input.insertText", { text: "に" });
  await expect(comment).toHaveValue("に");
  await page.keyboard.press("ControlOrMeta+Enter");
  await settle(page);
  expect(await sent(page)).toEqual([]);
  await expect(comment).toHaveValue("に");
  await comment.blur();
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect.poll(() => sent(page)).toEqual([LINKED]);
});

test("#103: pressing another bot while a link waits keeps that bot on screen", async ({ page }) => {
  await cold(page);
  await link(page);
  await expect(notice(page)).toHaveText(WAITS);
  await row(page, "Pip", "This Mac").click();
  await expect(title(page)).toHaveAccessibleName(/^Pip/);
  await connects(page, "studio");
  await expect(openIt(page)).toBeVisible();
  await expect(title(page)).toHaveAccessibleName(/^Pip/);
  expect(await asked(page)).toEqual([]);
});

test("#103: pressing another computer's bot while a link waits goes there, and Open still works from it", async ({
  page,
}) => {
  await cold(page, true);
  await link(page);
  await expect(notice(page)).toHaveText(WAITS);
  await row(page, "Pip", "Lab").click();
  await connects(page, "studio");
  await expect(openIt(page)).toBeVisible();
  await expect(title(page)).toHaveAccessibleName(/^Pip, Lab/);
  expect(await asked(page)).toEqual(["lab"]);
  await openIt(page).click();
  await expect(title(page)).toHaveAccessibleName(/^Otto, Studio/);
  await expect(input(page)).toHaveValue("Check the backups");
  expect(await asked(page)).toEqual(["lab", "studio"]);
});

test("#103: Open pressed once its computer is gone says so and moves nothing", async ({ page }) => {
  await cold(page);
  await link(page);
  await input(page).fill("Local draft");
  await input(page).press("End");
  await connects(page, "studio");
  await expect(openIt(page)).toBeVisible();
  await drops(page, "studio");
  await openIt(page).click();
  await expect(notice(page)).toHaveText("Studio isn't connected, so that chat can't open.");
  await connects(page, "studio");
  await expect(row(page, "Otto", "Studio")).toBeEnabled();
  await expect(input(page)).toHaveValue("Local draft");
  expect(await asked(page)).toEqual([]);
});

test("#103: a waiting link's notice leaves another notice and its Undo in place", async ({
  page,
}) => {
  await cold(page);
  await link(page);
  await page.getByRole("button", { name: "Settle Weekly backup check, This Mac" }).click();
  await expect(notice(page).filter({ hasText: "Undo" })).toBeVisible();
  await connects(page, "studio");
  await expect(openIt(page)).toBeVisible();
  const undo = notice(page).filter({ hasText: "Undo" });
  await expect(undo).toBeVisible();

  // Beside a folded sidebar there is one place for both: Undo keeps it, and Open comes after.
  await page.keyboard.press("ControlOrMeta+b");
  await expect(page.locator('.rail[data-width="pictures"]')).toBeVisible();
  await expect(notice(page)).toHaveCount(1);
  await undo.getByRole("button", { name: "Dismiss notice" }).click();
  await expect(openIt(page)).toBeInViewport({ ratio: 1 });
});

test("#103: a notification chosen while a link waits keeps its chat on screen, and the link is offered", async ({
  page,
}) => {
  await cold(page, false, "&notify=on");
  await link(page);
  await expect(notice(page)).toHaveText(WAITS);
  // Pressed in the system's notifications: the page itself sees no press.
  await page.evaluate(() => {
    const at = window as unknown as Window;
    const state = at.clawtrateFixture.getState();
    const task = state.tasksByBot.pip![0]!;
    at.clawtrateNotifications.choose({
      gatewayId: state.connection.gatewayId!,
      botId: "pip",
      taskKey: task.key,
      sessionId: task.sessionId!,
      card: null,
    });
  });
  await expect(title(page)).toHaveAccessibleName(/^Pip/);
  await connects(page, "studio");
  await expect(openIt(page)).toBeVisible();
  await expect(title(page)).toHaveAccessibleName(/^Pip/);
  expect(await asked(page)).toEqual([]);
});

test("#103: a link to what waits that comes while a chat link waits opens what waits, and the chat link never opens", async ({
  page,
}) => {
  await cold(page, false, "&waits=reply");
  await link(page);
  await expect(notice(page)).toHaveText(WAITS);
  await page.evaluate(() =>
    (window as unknown as Window).clawtrateFixture.openLink("clawtrate://open"),
  );
  await expect(notice(page)).toHaveCount(0);
  const card = page.getByTestId("transcript").getByTestId("service-card");
  await expect(card).toBeInViewport();
  await expect(card.locator(":focus")).toHaveCount(1);
  await connects(page, "studio");
  await expect(row(page, "Otto", "Studio")).toBeEnabled();
  await settle(page);
  await expect(title(page)).toHaveAccessibleName(/^Otto(?!.*Studio)/);
  await expect(notice(page)).toHaveCount(0);
  expect(await asked(page)).toEqual([]);
});

/** The budget page Otto published in the chat on screen, and its switch. */
const budget = (page: Page) =>
  page
    .getByTestId("interactive-page")
    .frameLocator("iframe")
    .getByRole("switch", { name: BUDGET.toggle });

test("#103: a press in a bot's page while a link waits keeps that page on screen, and the link is offered", async ({
  page,
}) => {
  await cold(page, false, "", "page-budget");
  await expect(budget(page)).not.toBeChecked();
  await link(page);
  await expect(notice(page)).toHaveText(WAITS);
  // The press is in the page's own frame: the window around it sees no press.
  await budget(page).click();
  await expect(budget(page)).toBeChecked();
  await connects(page, "studio");
  await expect(openIt(page)).toBeVisible();
  await expect(title(page)).toHaveAccessibleName(/^Otto(?!.*Studio)/);
  await expect(budget(page)).toBeChecked();
  expect(await asked(page)).toEqual([]);
});

test("#103: typing in a bot's page that had the keyboard before a link came keeps that page on screen", async ({
  page,
}) => {
  await cold(page, false, "", "page-budget");
  await budget(page).focus();
  await link(page);
  await expect(notice(page)).toHaveText(WAITS);
  await connects(page, "studio", 600);
  await page.keyboard.press("Space");
  await expect(budget(page)).toBeChecked();
  await expect(openIt(page)).toBeVisible();
  await expect(title(page)).toHaveAccessibleName(/^Otto(?!.*Studio)/);
  await expect(budget(page)).toBeChecked();
  await expect(budget(page)).toBeFocused();
  expect(await asked(page)).toEqual([]);
});

test("#103: a link's wait and its offer are each said once", async ({ page }) => {
  await cold(page);
  await watchLiveRegions(page);
  await link(page);
  await expect(notice(page)).toHaveText(WAITS);
  await input(page).click();
  await connects(page, "studio");
  await expect(openIt(page)).toBeVisible();
  await settle(page);
  expect(await timesSaid(page, WAITS)).toBe(1);
  expect(await timesSaid(page, READY)).toBe(1);
});

test.describe("Beside a Work drawer", () => {
  test.use(contextFor(SIZES.find((size) => size.name === "800")!));

  test("#103: a notification chosen under Settings over the Work drawer closes both, and the waiting link is offered", async ({
    page,
  }) => {
    await cold(page, false, "&notify=on");
    await page.getByRole("button", { name: "Show work panel" }).first().click();
    const work = page.getByRole("dialog", { name: "Work" });
    await expect(work).toBeVisible();
    await page.keyboard.press("ControlOrMeta+,");
    await expect(settingsPage(page).first()).toBeVisible();
    await link(page);
    await expect(notice(page)).toHaveText(WAITS);
    // Pressed in the system's notifications: the page itself sees no press.
    await page.evaluate(() => {
      const at = window as unknown as Window;
      const state = at.clawtrateFixture.getState();
      const task = state.tasksByBot.pip![0]!;
      at.clawtrateNotifications.choose({
        gatewayId: state.connection.gatewayId!,
        botId: "pip",
        taskKey: task.key,
        sessionId: task.sessionId!,
        card: null,
      });
    });
    await expect(settingsPage(page)).toHaveCount(0);
    await expect(title(page)).toHaveAccessibleName(/^Pip/);
    await expect(work).toBeHidden();
    await expect(page.locator("#bots-rail")).not.toHaveAttribute("inert", "");
    await connects(page, "studio");
    await expect(openIt(page)).toBeVisible();
    await settle(page);
    await expect(title(page)).toHaveAccessibleName(/^Pip/);
    await expect(work).toBeHidden();
    expect(await asked(page)).toEqual([]);
  });

  test("#103: a link offered under the Work drawer is said once, as the drawer closes", async ({
    page,
  }) => {
    await cold(page);
    await page.getByRole("button", { name: "Show work panel" }).first().click();
    const work = page.getByRole("dialog", { name: "Work" });
    await expect(work).toBeVisible();
    await watchLiveRegions(page);
    await link(page);
    await expect(notice(page)).toHaveText(WAITS);
    await work.click({ position: { x: 20, y: 120 } });
    await connects(page, "studio");
    await expect(notice(page)).toContainText(READY);
    await settle(page);
    // The sidebar is inert under the drawer: nothing there can be heard.
    expect(await timesSaid(page, WAITS)).toBe(0);
    expect(await timesSaid(page, READY)).toBe(0);
    await work.getByRole("button", { name: "Close work panel" }).click();
    await expect(work).toBeHidden();
    await expect.poll(() => timesSaid(page, READY)).toBe(1);
    await settle(page);
    expect(await timesSaid(page, READY)).toBe(1);
    expect(await asked(page)).toEqual([]);
  });
});

test.describe("In one pane", () => {
  test.use(contextFor(SIZES.find((size) => size.phone)!));

  test("#103: the waiting link and its Open show over a chat, where the sidebar isn't drawn", async ({
    page,
  }) => {
    await cold(page);
    await showList(page);
    await row(page, "Pip", "This Mac").click();
    await expect(input(page)).toBeVisible();
    await link(page);
    await expect(notice(page)).toBeVisible();
    await expect(notice(page)).toHaveText(WAITS);
    await input(page).fill("Hello Pip");
    await input(page).press("End");
    await connects(page, "studio");
    await expect(openIt(page)).toBeInViewport({ ratio: 1 });
    await expect(input(page)).toHaveValue("Hello Pip");
    await openIt(page).click();
    await expect(input(page)).toHaveValue("Check the backups");
    expect(await asked(page)).toEqual(["studio"]);
  });

  test("#4977: over a chat, a link's wait is said once, and its offer once as Work closes", async ({
    page,
  }) => {
    await cold(page);
    await showList(page);
    await row(page, "Pip", "This Mac").click();
    await expect(input(page)).toBeVisible();
    await watchLiveRegions(page);
    // Whenever the page changes, a shadow over the chat that holds no notice, as while a held link
    // turns from its wait into its offer.
    await page.evaluate(() => {
      const at = window as unknown as { emptyShadows: number };
      at.emptyShadows = 0;
      const NOTICE = '[data-testid="rail-notice"]';
      new MutationObserver(() => {
        for (const float of document.querySelectorAll("body > div"))
          if (getComputedStyle(float).position === "fixed")
            for (const box of [float, ...float.querySelectorAll("*")])
              if (
                getComputedStyle(box).boxShadow !== "none" &&
                !box.closest(NOTICE) &&
                !box.querySelector(NOTICE)
              )
                at.emptyShadows += 1;
      }).observe(document.body, { subtree: true, childList: true });
    });
    await link(page);
    await expect(notice(page)).toHaveText(WAITS);
    await expect.poll(() => timesSaid(page, WAITS)).toBe(1);
    await page.getByRole("button", { name: "Show work panel" }).first().click();
    const work = page.getByRole("dialog", { name: "Work" });
    await expect(work).toBeVisible();
    await connects(page, "studio");
    await expect(notice(page)).toContainText(READY);
    await settle(page);
    expect(await timesSaid(page, READY), "not under Work").toBe(0);
    await work.getByRole("button", { name: "Close work panel" }).click();
    await expect(work).toBeHidden();
    // Somewhere a screen reader reaches: not in the sidebar, which isn't drawn beside a chat.
    await expect(page.getByRole("status").filter({ hasText: READY })).toHaveCount(1);
    await expect.poll(() => timesSaid(page, READY)).toBe(1);
    await settle(page);
    expect(await timesSaid(page, WAITS)).toBe(1);
    expect(await timesSaid(page, READY)).toBe(1);
    expect(await asked(page)).toEqual([]);
    expect(
      await page.evaluate(() => (window as unknown as { emptyShadows: number }).emptyShadows),
    ).toBe(0);
  });
});
