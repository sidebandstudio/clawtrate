// "Add pi to your computers?" (#3873), asked by a bot on another computer, dark at 1440 and at phone
// width: an add, a removal of each kind, its row in "Needs you", and the line after one that didn't
// work. Then what it never does: answer at a key, or open over what the person is doing. The host is
// the fixture's, and the test says what the app would; every name is made up.
import { test, type Page } from "@playwright/test";
import type { BridgeCommand, ClawtrateState, ComputerAsks } from "../packages/core/src/index.ts";
import {
  contextFor,
  expect,
  NOW,
  openFixture,
  OTTO_DISK,
  picture,
  repeatsAlone,
  settle,
  SIZES,
} from "./fixture.ts";

const MINUTE = 60_000;
const WAITS = {
  ...{ id: "ask-1", from: "mini-2" },
  ...{ askedAt: NOW.getTime() - MINUTE, expiresAt: NOW.getTime() + 9 * MINUTE },
};
const ADD = { ...WAITS, what: "add", name: "pi", address: "pi.example" } as const;
const SSH = { ...WAITS, what: "remove", name: "pi", kind: "ssh" } as const;
const CODE = { ...SSH, kind: "code" } as const;
const FROM = "A bot on mini-2 asks for this. If you didn't ask it to, don't allow it.";

type Fixture = {
  sent: BridgeCommand[];
  invoke(command: { type: string }): Promise<unknown>;
  setState(change: (state: ClawtrateState) => ClawtrateState): void;
};
type Told = Window & { clawtrateFixture: Fixture };

/** What the app says a bot on another computer asks for. */
const says = (page: Page, computerAsks: ComputerAsks = {}) =>
  page.evaluate(
    (computerAsks) =>
      (window as unknown as Told).clawtrateFixture.setState((state) => ({
        ...state,
        computerAsks,
      })),
    computerAsks,
  );
/** Each answer the window sent. */
const answers = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as Told).clawtrateFixture.sent.filter(
      ({ type }) => type === "answerComputerAsk",
    ),
  );

/** A chat on studio's engine, whose app takes every answer. */
async function open(page: Page) {
  await openFixture(page, `scene=main&${OTTO_DISK}&access=admin&panel=closed`, "dark");
  await page.evaluate(() => {
    const { clawtrateFixture: fixture } = window as unknown as Told;
    const invoke = fixture.invoke.bind(fixture);
    fixture.invoke = (command) => {
      if (command.type !== "answerComputerAsk") return invoke(command);
      fixture.sent.push(command as BridgeCommand);
      return Promise.resolve({ kind: "answered" });
    };
    fixture.setState((state) => ({
      ...state,
      connection: { ...state.connection, engine: true, computer: "studio" },
    }));
  });
  return {
    question: page.getByTestId("computer-question"),
    row: page.getByTestId("rail-computer"),
    composer: page.getByTestId("composer-input"),
  };
}

/** The list of bots, which an open chat covers at phone width. */
async function showList(page: Page) {
  const back = page.getByRole("button", { name: "Back to bots" });
  if (await back.isVisible()) await back.click();
}
/** Moves the page's own time by `ms`, so a press comes when a test says and not when it is slow. */
const shift = (page: Page, ms: number) =>
  page.evaluate((ms) => {
    const now = performance.now.bind(performance);
    performance.now = () => now() + ms;
  }, ms);

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  const name = (scene: string) => `computer-question-${scene}-dark-${size.name}.png`;

  test.describe(`a change to the computers a bot elsewhere asks for, at ${size.name}`, () => {
    test.use(contextFor(size));

    for (const [scene, ask, title, facts, yes] of [
      [
        "add",
        ADD,
        "Add pi to your computers?",
        [
          "Clawtrate connects to pi over SSH, and installs itself there if it isn't yet.",
          "Address: pi.example",
        ],
        "Allow",
      ],
      [
        "remove-ssh",
        SSH,
        "Remove Clawtrate from pi?",
        [
          "Clawtrate and its bots stop there, including any bot that's working. They can't be reached from any phone or computer any more. The bots, their files and any accounts you connected stay on pi.",
          "This can't be undone, but adding pi again brings its bots back.",
        ],
        "Remove",
      ],
      [
        "remove-code",
        CODE,
        "Take pi off your computers?",
        [
          "Its bots keep working there. Clawtrate no longer shows them.",
          "This can't be undone, but you can add pi again with a new code.",
        ],
        "Remove",
      ],
    ] as const)
      test(`#3873: the question opens by itself and says who asks and what a yes does, ${scene}`, async ({
        page,
      }) => {
        const { question } = await open(page);
        await says(page, { ask });
        await expect(question.getByRole("heading")).toHaveText(title);
        await expect(question.locator("p")).toHaveText([FROM, ...facts]);
        await expect(question.getByRole("button")).toHaveText(["", "Don't allow", yes]);
        await picture(page, name(scene));
        await shift(page, MINUTE);
        await question.getByRole("button", { name: yes, exact: true }).click();
        await expect(question).toHaveCount(0);
        expect(await answers(page)).toEqual([
          { type: "answerComputerAsk", askId: "ask-1", yes: true },
        ]);
      });

    test("#3873: closed, its row stays first in Needs you, with who asks and the minutes left, and opens it again", async ({
      page,
    }) => {
      const { question, row } = await open(page);
      await says(page, { ask: ADD });
      await question.getByRole("button", { name: "Close" }).click();
      await expect(question).toHaveCount(0);
      expect(await answers(page)).toEqual([]);
      await showList(page);
      await expect(row).toHaveText("Add a computer?Asked on mini-2· 9 minutes left");
      await picture(page, name("row"));
      await row.click();
      await expect(question.getByRole("heading")).toHaveText("Add pi to your computers?");
    });

    test("#3873: a change that was allowed and didn't work says so in the sidebar until it is put away", async ({
      page,
    }) => {
      const { question } = await open(page);
      await showList(page);
      await says(page, { notDone: { id: "ask-1", what: "add", name: "pi", why: "reach" } });
      const line = page.getByTestId("computer-notice");
      await expect(line).toHaveText("pi wasn't added. Connecting to it over SSH didn't work.");
      await expect(question).toHaveCount(0);
      await expect(page.getByRole("status").filter({ hasText: "pi wasn't added." })).toHaveCount(1);
      await picture(page, name("not-done"));
      await line.getByRole("button", { name: "Dismiss" }).click();
      await expect(line).toHaveCount(0);
    });
  });
}

test.describe("a change to the computers a bot elsewhere asks for, in one pane", () => {
  test.use(contextFor(SIZES.find(({ name }) => name === "phone")!));

  test("#3873: over an open chat or Routines, why a change didn't work shows there, and in the list once that is back", async ({
    page,
  }) => {
    const { composer } = await open(page);
    const line = page.getByTestId("computer-notice");
    const list = page.getByRole("navigation", { name: "Bots" });
    await says(page, { notDone: { id: "ask-1", what: "add", name: "pi", why: "reach" } });
    await expect(list).toBeHidden();
    await expect(line).toHaveCount(1);
    await expect(line).toBeInViewport({ ratio: 1 });
    await expect(line).toHaveText("pi wasn't added. Connecting to it over SSH didn't work.");
    await expect(composer).toBeInViewport({ ratio: 1 });
    await showList(page);
    await expect(line).toHaveCount(1);
    await expect(line).toBeInViewport({ ratio: 1 });
    await list.getByRole("button", { name: "Routines", exact: true }).click();
    await expect(list).toBeHidden();
    await expect(line).toHaveCount(1);
    await expect(line).toBeInViewport({ ratio: 1 });
    await line.getByRole("button", { name: "Dismiss" }).click();
    await expect(line).toHaveCount(0);
  });
});

test.describe("a change to the computers a bot elsewhere asks for", () => {
  test.use(contextFor(SIZES.find(({ name }) => name === "1440")!));

  test("#3873: no key someone is about to press says yes: the keyboard starts on the question, and Enter never allows", async ({
    page,
  }) => {
    const { question, row, composer } = await open(page);
    await composer.focus();
    await says(page, { ask: SSH });
    await expect(question).toBeFocused();
    await expect(question).toHaveAttribute("role", "alertdialog");
    await expect(question).toHaveAccessibleDescription(/^A bot on mini-2 asks for this\./);
    await shift(page, MINUTE);
    await page.keyboard.press("Enter");
    await page.keyboard.press("Space");
    for (let tabs = 0; tabs < 3; tabs += 1) await page.keyboard.press("Tab");
    const remove = question.getByRole("button", { name: "Remove", exact: true });
    await expect(remove).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(question).toBeVisible();
    expect(await answers(page)).toEqual([]);
    await page.keyboard.press("Escape");
    await expect(question).toHaveCount(0);
    await expect(composer).toBeFocused();
    await expect(row).toHaveCount(1);
    // A person who reached the button with the keyboard can still press it.
    await row.click();
    await shift(page, MINUTE);
    await remove.focus();
    await page.keyboard.press("Space");
    await expect(question).toHaveCount(0);
    expect(await answers(page)).toMatchObject([{ askId: "ask-1", yes: true }]);
  });

  test("#5578: a held Enter or Space allows no change to the computers, and a new Space does", async ({
    page,
  }) => {
    const { question } = await open(page);
    await says(page, { ask: ADD });
    await expect(question).toBeVisible();
    await shift(page, MINUTE);
    await question.getByRole("button", { name: "Allow", exact: true }).focus();
    for (const key of ["Enter", " "] as const) await repeatsAlone(page, key);
    await settle(page);
    expect(await answers(page)).toEqual([]);
    await page.keyboard.press("Space");
    await expect.poll(() => answers(page)).toMatchObject([{ askId: "ask-1", yes: true }]);
  });

  test("#3873: while the person types, or soon after a no, only its row comes; its notification opens it", async ({
    page,
  }) => {
    const { question, row, composer } = await open(page);
    await composer.pressSequentially("Water the");
    // Typed just now, however slow the test is.
    await shift(page, -MINUTE);
    await says(page, { ask: ADD });
    await expect(row).toHaveCount(1);
    await expect(question).toHaveCount(0);
    await says(page, { ask: { ...ADD, chosen: true } });
    await expect(question).toBeVisible();
    await says(page);
    await expect(question).toHaveCount(0);
    await expect(page.getByTestId("computer-notice")).toHaveText(
      "The bot isn't waiting for that any more.",
    );
    await composer.blur();
    await says(page, { ask: { ...ADD, id: "ask-2", quiet: true } });
    await expect(row).toHaveCount(1);
    await expect(question).toHaveCount(0);
  });
});
